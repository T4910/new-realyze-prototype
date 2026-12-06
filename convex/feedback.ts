import { ConvexError, v } from 'convex/values'
import { mutation, query } from './_generated/server'
import type { QueryCtx } from './_generated/server'
import type { Id } from './_generated/dataModel'
import { getViewer, requireUser } from './lib/auth'
import { appUrl, deliverEmail, escapeHtml } from './lib/email'
import {
  FEEDBACK_EMAIL,
  FEEDBACK_PER_WEEK,
  FEEDBACK_WINDOW_MS,
  MAX_FEEDBACK_CHARS,
} from './shared/feedback'

/**
 * How many more messages the user can send in the rolling 7-day window, and
 * when the next one frees up once they have used them all.
 */
async function allowanceOf(ctx: QueryCtx, userId: Id<'users'>, now: number) {
  const recent = await ctx.db
    .query('feedback')
    .withIndex('by_user', (q) => q.eq('userId', userId).gt('createdAt', now - FEEDBACK_WINDOW_MS))
    .take(FEEDBACK_PER_WEEK)
  const remaining = FEEDBACK_PER_WEEK - recent.length
  // Oldest first: the oldest message in the window is the next to drop out of it.
  return { remaining, nextAt: remaining > 0 ? null : recent[0].createdAt + FEEDBACK_WINDOW_MS }
}

/** The signed-in user's feedback allowance, for the dialog. */
export const allowance = query({
  args: {},
  handler: async (ctx) => {
    const user = await getViewer(ctx)
    return user ? await allowanceOf(ctx, user._id, Date.now()) : null
  },
})

/**
 * Stores a user's feedback and emails it to the maintainer, with the user's
 * address as reply-to. The row is kept even when email isn't configured.
 */
export const send = mutation({
  args: { message: v.string(), page: v.optional(v.string()) },
  handler: async (ctx, { message, page }) => {
    const user = await requireUser(ctx)
    const text = message.trim()
    if (!text) throw new ConvexError({ code: 'BAD_REQUEST', message: 'Write something first.' })
    if (text.length > MAX_FEEDBACK_CHARS) {
      throw new ConvexError({
        code: 'BAD_REQUEST',
        message: `Keep it under ${MAX_FEEDBACK_CHARS.toLocaleString()} characters.`,
      })
    }
    const now = Date.now()
    const { remaining } = await allowanceOf(ctx, user._id, now)
    if (remaining <= 0) {
      throw new ConvexError({
        code: 'RATE_LIMITED',
        message: `You've sent ${FEEDBACK_PER_WEEK} messages this week. Email ${FEEDBACK_EMAIL} directly instead.`,
      })
    }
    const where = page?.slice(0, 300)
    const emailed = await deliverEmail(ctx, {
      to: FEEDBACK_EMAIL,
      replyTo: [user.email],
      subject: `Realyze feedback from ${user.name ?? user.email}`,
      html: [
        `<p><strong>From:</strong> ${escapeHtml(user.name ? `${user.name} <${user.email}>` : user.email)}</p>`,
        where ? `<p><strong>Page:</strong> ${escapeHtml(appUrl() + where)}</p>` : '',
        `<p style="white-space:pre-wrap">${escapeHtml(text)}</p>`,
      ].join('\n'),
    })
    await ctx.db.insert('feedback', {
      userId: user._id,
      message: text,
      page: where,
      emailed,
      createdAt: now,
    })
    return { emailed }
  },
})
