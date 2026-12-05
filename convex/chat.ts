import { ConvexError, v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import { mutation, query } from './_generated/server'
import type { QueryCtx } from './_generated/server'
import { requireUser } from './lib/auth'
import { applyCredit } from './lib/credits'
import { requireServerSecret } from './lib/serverSecret'
import { MAX_MESSAGE_CHARS } from './shared/chat'
import { isAiProvider } from './shared/providers'
import { CHAT_MESSAGE_COST } from './shared/pricing'

/**
 * A chat turn, as the `/api/chat` server route runs it:
 * 1. `beginTurn` charges the message and stores it (refused when the balance is too low),
 *    or, when the user's own AI key answers, stores it without a charge.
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
      firstMessage: firstMessage.slice(0, MAX_MESSAGE_CHARS),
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
    /** `user_key`: the user's own AI key answers, so nothing is charged now. */
    payWith: v.optional(v.union(v.literal('credits'), v.literal('user_key'))),
  },
  handler: async (ctx, { secret, conversationId, text, uiMessage, payWith = 'credits' }) => {
    requireServerSecret(secret)
    const user = await requireUser(ctx)
    await ownConversation(ctx, user, conversationId)
    if (!text.trim()) throw new ConvexError({ code: 'BAD_REQUEST', message: 'Empty message' })
    if (text.length > MAX_MESSAGE_CHARS) {
      throw new ConvexError({ code: 'BAD_REQUEST', message: 'Message is too long' })
    }
    if (payWith === 'user_key') {
      const keys = await ctx.db
        .query('providerCredentials')
        .withIndex('by_user_provider', (q) => q.eq('userId', user._id))
        .collect()
      if (!keys.some((k) => isAiProvider(k.provider))) {
        throw new ConvexError({ code: 'BAD_REQUEST', message: 'No AI key saved' })
      }
      const messageId = await ctx.db.insert('messages', {
        conversationId,
        role: 'user',
        uiMessage,
        text,
        listingIds: [],
        paidWithKey: true,
      })
      await ctx.db.patch(conversationId, { updatedAt: Date.now() })
      return { messageId, balance: user.credits }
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

/**
 * Charges a turn that started on the user's own key, when that key failed and
 * the reply continues on our key. Once per message.
 */
export const chargeTurn = mutation({
  args: { secret: v.string(), messageId: v.id('messages') },
  handler: async (ctx, { secret, messageId }) => {
    requireServerSecret(secret)
    const user = await requireUser(ctx)
    const message = await ctx.db.get(messageId)
    if (!message || message.role !== 'user') {
      throw new ConvexError({ code: 'NOT_FOUND', message: 'Message not found' })
    }
    await ownConversation(ctx, user, message.conversationId)
    if (message.chargeId || !message.paidWithKey) return null
    // The fallback reply answers this message, so it is no longer hidden.
    // Throws INSUFFICIENT_CREDITS before anything changes.
    const charge = await applyCredit(ctx, user._id, -CHAT_MESSAGE_COST, 'chat', 'Chat message')
    await ctx.db.patch(messageId, {
      chargeId: charge.ledgerId,
      paidWithKey: false,
      refunded: undefined,
    })
    return charge.balanceAfter
  },
})

/**
 * Gives back the charge for a turn whose model call failed, once per message.
 * Either way the message is marked, so the chat hides it (the retry stores it again).
 */
export const refundTurn = mutation({
  args: { secret: v.string(), messageId: v.id('messages') },
  handler: async (ctx, { secret, messageId }) => {
    requireServerSecret(secret)
    const user = await requireUser(ctx)
    const message = await ctx.db.get(messageId)
    if (!message || message.role !== 'user' || message.refunded) return null
    await ownConversation(ctx, user, message.conversationId)
    // Paid with the user's own key: nothing to give back, but hide the unanswered message.
    if (message.paidWithKey && !message.chargeId) {
      await ctx.db.patch(messageId, { refunded: true })
      return null
    }
    if (!message.chargeId) return null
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
    // A refunded message got no reply (the model failed). Once resent, the
    // retry stored it again, so it is hidden; the last one, never resent, shows
    // with `unanswered` so the chat can offer to send it again.
    return rows
      .filter((m, i) => !m.refunded || (i === rows.length - 1 && m.role === 'user'))
      .map((m) => ({
        _id: m._id,
        role: m.role,
        uiMessage: m.uiMessage,
        listingIds: m.listingIds,
        searchSummary: m.searchSummary,
        unanswered: !!m.refunded,
      }))
  },
})
