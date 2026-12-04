import { internal } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { DEFAULT_NOTIFICATION_SETTINGS, listingChanges } from '../shared/notifications'
import type { NotificationKind } from '../shared/notifications'

/** Most watchers notified for one change; far above any real listing. */
const MAX_WATCHERS = 1000

/**
 * Creates a notification for a user, as their settings ask: shown in the app,
 * emailed, both or neither. An emailed one on the `instant` timing is sent
 * straight away; the others wait for the digest.
 */
export async function notifyUser(
  ctx: MutationCtx,
  user: Doc<'users'>,
  n: { kind: NotificationKind; title: string; body: string; listingId?: Id<'listings'> },
) {
  if (user.deletedAt) return null
  const settings = user.notificationSettings ?? DEFAULT_NOTIFICATION_SETTINGS
  const showInApp = settings.inApp[n.kind]
  const email = settings.email[n.kind]
  if (!showInApp && !email) return null
  const id = await ctx.db.insert('notifications', {
    userId: user._id,
    audience: 'user',
    ...n,
    showInApp,
    email: email ? 'pending' : 'none',
  })
  if (email && settings.cadence === 'instant') {
    await ctx.scheduler.runAfter(0, internal.emails.sendInstant, { notificationId: id })
  }
  return id
}

/** Notifies everyone watching a listing about a change to it. */
export async function notifyWatchers(
  ctx: MutationCtx,
  before: Doc<'listings'>,
  after: Doc<'listings'>,
) {
  const changes = listingChanges(before, after)
  if (!changes.length) return
  const favorites = await ctx.db
    .query('favorites')
    .withIndex('by_listing', (q) => q.eq('listingId', after._id))
    .take(MAX_WATCHERS)
  for (const fav of favorites) {
    const user = await ctx.db.get(fav.userId)
    if (!user) continue
    for (const change of changes) await notifyUser(ctx, user, { ...change, listingId: after._id })
  }
}
