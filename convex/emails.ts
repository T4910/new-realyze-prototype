import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import { internalMutation } from './_generated/server'
import { appUrl, deliverEmail, escapeHtml } from './lib/email'
import { DEFAULT_NOTIFICATION_SETTINGS, isDigestDue } from './shared/notifications'

/** Pending emails one digest run reads; the rest wait for the next hour. */
const DIGEST_SCAN_LIMIT = 1000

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
    const settings = user.notificationSettings ?? DEFAULT_NOTIFICATION_SETTINGS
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
 */
export const sendDigests = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ sent: number }> => {
    const now = Date.now()
    const pending = await ctx.db
      .query('notifications')
      .withIndex('by_email', (q) => q.eq('email', 'pending'))
      .take(DIGEST_SCAN_LIMIT)
    const byUser = new Map<Id<'users'>, Doc<'notifications'>[]>()
    for (const n of pending) {
      if (n.audience !== 'user' || !n.userId) continue
      byUser.set(n.userId, [...(byUser.get(n.userId) ?? []), n])
    }
    let sent = 0
    for (const [userId, items] of byUser) {
      const user = await ctx.db.get(userId)
      if (!user || user.deletedAt) {
        for (const n of items) await ctx.db.patch(n._id, { email: 'none' })
        continue
      }
      const settings = user.notificationSettings ?? DEFAULT_NOTIFICATION_SETTINGS
      const due =
        settings.cadence === 'instant' || isDigestDue(settings, now, user.lastDigestSentAt)
      if (!due) continue
      const ok = await deliverEmail(ctx, { to: user.email, ...notificationEmail(items) })
      if (!ok) return { sent }
      for (const n of items) await ctx.db.patch(n._id, { email: 'sent' })
      if (settings.cadence !== 'instant') await ctx.db.patch(userId, { lastDigestSentAt: now })
      sent++
    }
    return { sent }
  },
})
