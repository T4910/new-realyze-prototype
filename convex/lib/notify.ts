import { internal } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { withDefaults, listingChanges } from '../shared/notifications'
import type { ListingChange, NotificationKind } from '../shared/notifications'

/** Watchers notified in the mutation that saw the change; more go in scheduled batches. */
export const WATCHER_BATCH = 200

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
  const settings = withDefaults(user.notificationSettings)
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

/**
 * Notifies everyone watching a listing about a change to it. Up to
 * `WATCHER_BATCH` watchers are notified straight away; a listing with more is
 * handed to `favorites.notifyWatchersBatch`, which pages through them all.
 */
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
    .take(WATCHER_BATCH + 1)
  if (favorites.length > WATCHER_BATCH) {
    await ctx.scheduler.runAfter(0, internal.favorites.notifyWatchersBatch, {
      listingId: after._id,
      changes,
      cursor: null,
    })
    return
  }
  for (const fav of favorites) await notifyWatcher(ctx, fav, changes)
}

export async function notifyWatcher(
  ctx: MutationCtx,
  fav: Doc<'favorites'>,
  changes: ListingChange[],
) {
  const user = await ctx.db.get(fav.userId)
  if (!user) return
  for (const change of changes) await notifyUser(ctx, user, { ...change, listingId: fav.listingId })
}
