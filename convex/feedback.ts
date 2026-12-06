import { ConvexError, v } from 'convex/values'
import { mutation } from './_generated/server'
import { requireUser } from './lib/auth'
import { appUrl, deliverEmail, escapeHtml } from './lib/email'
import { FEEDBACK_EMAIL, FEEDBACK_PER_HOUR, MAX_FEEDBACK_CHARS } from './shared/feedback'

const HOUR = 60 * 60 * 1000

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
    const recent = await ctx.db
      .query('feedback')
      .withIndex('by_user', (q) => q.eq('userId', user._id).gt('createdAt', now - HOUR))
      .take(FEEDBACK_PER_HOUR)
    if (recent.length >= FEEDBACK_PER_HOUR) {
      throw new ConvexError({
        code: 'RATE_LIMITED',
        message: `You've sent ${FEEDBACK_PER_HOUR} messages in the last hour. Try again later, or email ${FEEDBACK_EMAIL}.`,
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
