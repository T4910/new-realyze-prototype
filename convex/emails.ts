import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { internalMutation } from './_generated/server'
import type { MutationCtx } from './_generated/server'
import { appUrl, deliverEmail, escapeHtml } from './lib/email'
import { withDefaults, isDigestDue } from './shared/notifications'

/** Pending rows one digest call scans before handing on to the next call. */
const DIGEST_SCAN_PAGE = 1000
/** Most notifications one digest email lists; the rest follow in more emails straight away. */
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
      const user = await ctx.db.get(userId)
      if (!user || user.deletedAt) {
        await dropPending(ctx, userId)
        continue
      }
      const settings = withDefaults(user.notificationSettings)
      const due =
        settings.cadence === 'instant' || isDigestDue(settings, now, user.lastDigestSentAt)
      // An earlier digest whose later emails didn't all go out is finished
      // whether or not a new one is due.
      const unfinished = user.digestRestUpTo
      if (!due && unfinished === undefined) continue
      let upTo = unfinished ?? 0
      if (due) {
        // Everything pending now belongs to this digest; later updates wait for the next.
        const newest = await ctx.db
          .query('notifications')
          .withIndex('by_user_email', (q) => q.eq('userId', userId).eq('email', 'pending'))
          .order('desc')
          .first()
        if (newest) upTo = Math.max(upTo, newest._creationTime)
      }
      // Oldest first, so an unfinished digest's updates go before newer ones.
      const batch = await sendBatch(ctx, user, upTo)
      if (batch === 'failed') return { sent } // email is down: try again next hour
      if (batch === 'none') {
        // Already sent earlier in this run.
        if (unfinished !== undefined) await ctx.db.patch(userId, { digestRestUpTo: undefined })
        continue
      }
      if (due && settings.cadence !== 'instant') {
        await ctx.db.patch(userId, { lastDigestSentAt: now })
      }
      // More than one email's worth: the rest follows straight away.
      // `digestRestUpTo` marks it unfinished until the last email goes, so a
      // failure is picked up again by the next hourly run.
      if (batch === 'more') {
        await ctx.db.patch(userId, { digestRestUpTo: upTo })
        await ctx.scheduler.runAfter(0, internal.emails.sendDigestRest, { userId, upTo })
      } else if (unfinished !== undefined) {
        await ctx.db.patch(userId, { digestRestUpTo: undefined })
      }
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

/**
 * The rest of a digest that had more than `DIGEST_MAX_ITEMS` updates: sends the
 * user's pending notifications from before the digest, one email per batch.
 */
export const sendDigestRest = internalMutation({
  args: { userId: v.id('users'), upTo: v.number() },
  handler: async (ctx, { userId, upTo }) => {
    const user = await ctx.db.get(userId)
    if (!user || user.deletedAt || user.digestRestUpTo !== upTo) return
    // On a delivery failure `digestRestUpTo` stays, and the hourly run resumes it.
    await sendRest(ctx, user, upTo)
  },
})

/** Sends the next batch of an unfinished digest; schedules the one after, or marks it done. */
async function sendRest(ctx: MutationCtx, user: Doc<'users'>, upTo: number) {
  const batch = await sendBatch(ctx, user, upTo)
  if (batch === 'failed') return batch
  if (batch === 'more') {
    await ctx.scheduler.runAfter(0, internal.emails.sendDigestRest, { userId: user._id, upTo })
  } else {
    await ctx.db.patch(user._id, { digestRestUpTo: undefined })
  }
  return batch
}

/**
 * Emails a user up to `DIGEST_MAX_ITEMS` of their pending notifications
 * created up to `upTo`, oldest first, and marks them sent. Says whether more
 * are left.
 */
async function sendBatch(
  ctx: MutationCtx,
  user: Doc<'users'>,
  upTo: number,
): Promise<'none' | 'done' | 'more' | 'failed'> {
  const items = await ctx.db
    .query('notifications')
    .withIndex('by_user_email', (q) =>
      q.eq('userId', user._id).eq('email', 'pending').lte('_creationTime', upTo),
    )
    .take(DIGEST_MAX_ITEMS + 1)
  if (!items.length) return 'none'
  const batch = items.slice(0, DIGEST_MAX_ITEMS)
  const ok = await deliverEmail(ctx, { to: user.email, ...notificationEmail(batch) })
  if (!ok) return 'failed'
  for (const n of batch) await ctx.db.patch(n._id, { email: 'sent' })
  return items.length > DIGEST_MAX_ITEMS ? 'more' : 'done'
}

/** A deleted account's pending emails will never go: mark them so. */
async function dropPending(ctx: MutationCtx, userId: Id<'users'>) {
  const rows = await ctx.db
    .query('notifications')
    .withIndex('by_user_email', (q) => q.eq('userId', userId).eq('email', 'pending'))
    .take(DIGEST_MAX_ITEMS)
  for (const n of rows) await ctx.db.patch(n._id, { email: 'none' })
}
