import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { internalMutation } from './_generated/server'
import { appUrl, deliverEmail, escapeHtml } from './lib/email'
import { withDefaults, isDigestDue } from './shared/notifications'

/** Pending rows one digest call scans before handing on to the next call. */
const DIGEST_SCAN_PAGE = 1000
/** Most notifications one digest email lists; the rest go in the next one. */
const DIGEST_MAX_ITEMS = 500

/** The email body for one or more notifications, with links back to the app. */
export function notificationEmail(notifications: Doc<'notifications'>[]) {
  const base = appUrl()
  const items = notifications
    .map((n) => {
      const link = n.listingId
        ? `<br><a href="${base}/listings/${n.listingId}">View the listing</a>`
        : ''
      return `<li style="margin-bottom:12px"><strong>${escapeHtml(n.title)}</strong><br>${escapeHtml(n.body)}${link}</li>`
    })
    .join('')
  const subject =
    notifications.length === 1
      ? notifications[0].title
      : `${notifications.length} updates on your watched listings`
  const html = `<div style="font-family:sans-serif;line-height:1.5">
<ul style="padding-left:18px">${items}</ul>
<p style="color:#666;font-size:13px">You get these emails because of your Realyze notification settings.
<a href="${base}/?settings=notifications">Change what you get</a>.</p>
</div>`
  return { subject, html }
}

/** Sends one notification by email straight away, for users on `instant` timing. */
export const sendInstant = internalMutation({
  args: { notificationId: v.id('notifications') },
  handler: async (ctx, { notificationId }): Promise<void> => {
    const n = await ctx.db.get(notificationId)
    if (!n || n.email !== 'pending' || !n.userId) return
    const user = await ctx.db.get(n.userId)
    if (!user || user.deletedAt) return
    const settings = withDefaults(user.notificationSettings)
    if (settings.cadence !== 'instant') return // the digest picks it up
    const sent = await deliverEmail(ctx, { to: user.email, ...notificationEmail([n]) })
    if (sent) await ctx.db.patch(n._id, { email: 'sent' })
  },
})

/**
 * Hourly: sends each user whose digest is due one email with all their
 * pending notifications, oldest first, and marks them sent. Users on
 * `instant` timing get anything still pending (sent while email was down).
 * Without email configured nothing is marked, so nothing is lost.
 *
 * Pending rows are read a page at a time, and each due user's rows are then
 * read through their own index, so a pile of pending rows for users who are
 * not due yet never hides a user who is. Later pages run as scheduled calls.
 */
export const sendDigests = internalMutation({
  args: { cursor: v.optional(v.string()), now: v.optional(v.number()) },
  handler: async (ctx, args): Promise<{ sent: number }> => {
    const now = args.now ?? Date.now()
    const page = await ctx.db
      .query('notifications')
      .withIndex('by_email', (q) => q.eq('email', 'pending'))
      .paginate({ cursor: args.cursor ?? null, numItems: DIGEST_SCAN_PAGE })
    const seen = new Set<Id<'users'>>()
    let sent = 0
    for (const row of page.page) {
      if (row.audience !== 'user' || !row.userId || seen.has(row.userId)) continue
      const userId = row.userId
      seen.add(userId)
      const items = await ctx.db
        .query('notifications')
        .withIndex('by_user_email', (q) => q.eq('userId', userId).eq('email', 'pending'))
        .take(DIGEST_MAX_ITEMS)
      if (!items.length) continue // already sent earlier in this run
      const user = await ctx.db.get(userId)
      if (!user || user.deletedAt) {
        for (const n of items) await ctx.db.patch(n._id, { email: 'none' })
        continue
      }
      const settings = withDefaults(user.notificationSettings)
      const due =
        settings.cadence === 'instant' || isDigestDue(settings, now, user.lastDigestSentAt)
      if (!due) continue
      const ok = await deliverEmail(ctx, { to: user.email, ...notificationEmail(items) })
      if (!ok) return { sent } // email is down: try again next hour
      for (const n of items) await ctx.db.patch(n._id, { email: 'sent' })
      if (settings.cadence !== 'instant') await ctx.db.patch(userId, { lastDigestSentAt: now })
      sent++
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.emails.sendDigests, {
        cursor: page.continueCursor,
        now,
      })
    }
    return { sent }
  },
})
