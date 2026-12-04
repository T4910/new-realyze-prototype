import { ConvexError, v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import { mutation, query } from './_generated/server'
import type { QueryCtx } from './_generated/server'
import { requireUser } from './lib/auth'
import { applyCredit } from './lib/credits'
import { requireServerSecret } from './lib/serverSecret'
import { MAX_MESSAGE_CHARS } from './shared/chat'
import { CHAT_MESSAGE_COST } from './shared/pricing'

/**
 * A chat turn, as the `/api/chat` server route runs it:
 * 1. `beginTurn` charges the message and stores it (refused when the balance is too low).
 * 2. The model runs with the agent tools.
 * 3. `finishTurn` stores the reply, or `refundTurn` gives the credits back if the model failed.
 * Steps 1 and 3 take the server secret, so a browser can't skip the charge or refund itself.
 */

const TITLE_CHARS = 60

const vSearchSummary = v.object({
  fromIndex: v.number(),
  liveSites: v.array(v.object({ site: v.string(), count: v.number(), ok: v.boolean() })),
})

async function ownConversation(ctx: QueryCtx, user: Doc<'users'>, id: Id<'conversations'>) {
  const convo = await ctx.db.get(id)
  if (!convo || convo.userId !== user._id) {
    throw new ConvexError({ code: 'NOT_FOUND', message: 'Conversation not found' })
  }
  return convo
}

function titleFrom(text: string) {
  const t = text.trim().replace(/\s+/g, ' ')
  return t.length > TITLE_CHARS ? `${t.slice(0, TITLE_CHARS - 1)}…` : t || 'New chat'
}

/** Starts an empty conversation; the first message is sent to it straight after. */
export const createConversation = mutation({
  args: { firstMessage: v.string() },
  handler: async (ctx, { firstMessage }) => {
    const user = await requireUser(ctx)
    const now = Date.now()
    const id = await ctx.db.insert('conversations', {
      userId: user._id,
      title: titleFrom(firstMessage),
      updatedAt: now,
    })
    await ctx.db.patch(user._id, { conversationCount: user.conversationCount + 1 })
    return id
  },
})

export const beginTurn = mutation({
  args: {
    secret: v.string(),
    conversationId: v.id('conversations'),
    text: v.string(),
    uiMessage: v.any(),
  },
  handler: async (ctx, { secret, conversationId, text, uiMessage }) => {
    requireServerSecret(secret)
    const user = await requireUser(ctx)
    await ownConversation(ctx, user, conversationId)
    if (!text.trim()) throw new ConvexError({ code: 'BAD_REQUEST', message: 'Empty message' })
    if (text.length > MAX_MESSAGE_CHARS) {
      throw new ConvexError({ code: 'BAD_REQUEST', message: 'Message is too long' })
    }
    // Throws INSUFFICIENT_CREDITS before anything is stored.
    const charge = await applyCredit(ctx, user._id, -CHAT_MESSAGE_COST, 'chat', 'Chat message')
    const messageId = await ctx.db.insert('messages', {
      conversationId,
      role: 'user',
      uiMessage,
      text,
      listingIds: [],
      chargeId: charge.ledgerId,
    })
    await ctx.db.patch(conversationId, { updatedAt: Date.now() })
    return { messageId, balance: charge.balanceAfter }
  },
})

export const finishTurn = mutation({
  args: {
    secret: v.string(),
    conversationId: v.id('conversations'),
    uiMessage: v.any(),
    text: v.string(),
    listingIds: v.array(v.id('listings')),
    searchSummary: v.optional(vSearchSummary),
  },
  handler: async (ctx, { secret, conversationId, ...reply }) => {
    requireServerSecret(secret)
    const user = await requireUser(ctx)
    await ownConversation(ctx, user, conversationId)
    await ctx.db.insert('messages', { conversationId, role: 'assistant', ...reply })
    await ctx.db.patch(conversationId, { updatedAt: Date.now() })
  },
})

/** Gives back the charge for a turn whose model call failed. Only once per message. */
export const refundTurn = mutation({
  args: { secret: v.string(), messageId: v.id('messages') },
  handler: async (ctx, { secret, messageId }) => {
    requireServerSecret(secret)
    const user = await requireUser(ctx)
    const message = await ctx.db.get(messageId)
    if (!message || message.role !== 'user' || !message.chargeId || message.refunded) return null
    await ownConversation(ctx, user, message.conversationId)
    const charge = await ctx.db.get(message.chargeId)
    if (!charge) return null
    await ctx.db.patch(messageId, { refunded: true })
    const refund = await applyCredit(
      ctx,
      user._id,
      -charge.delta,
      'refund',
      'Refund: the assistant could not reply',
      charge._id,
    )
    return refund.balanceAfter
  },
})

/** A conversation's messages, oldest first, for re-hydrating the chat. */
export const messages = query({
  args: { conversationId: v.id('conversations') },
  handler: async (ctx, { conversationId }) => {
    const user = await requireUser(ctx)
    await ownConversation(ctx, user, conversationId)
    const rows = await ctx.db
      .query('messages')
      .withIndex('by_conversation', (q) => q.eq('conversationId', conversationId))
      .take(500)
    // A refunded message got no reply (the model failed); the retry stored it again.
    return rows
      .filter((m) => !m.refunded)
      .map((m) => ({
        _id: m._id,
        role: m.role,
        uiMessage: m.uiMessage,
        listingIds: m.listingIds,
        searchSummary: m.searchSummary,
      }))
  },
})
