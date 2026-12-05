import { ConvexError, v } from 'convex/values'
import type { Doc } from './_generated/dataModel'
import { internal } from './_generated/api'
import { internalMutation, mutation, query } from './_generated/server'
import { getViewer, requireUser } from './lib/auth'
import { WATCHER_BATCH, notifyWatcher } from './lib/notify'
import { cooldownEndsAt } from './listings/refresh'
import { INACTIVE_STATUSES } from './shared/listing'
import { CHECK_INTERVAL_MS, DEFAULT_CHECK_FREQUENCY } from './shared/pricing'
import type { CheckFrequency } from './shared/pricing'
import { vCheckFrequency, vListingChangeKind } from './validators'

/** Favorites one user can have. */
export const MAX_FAVORITES = 500

export function nextCheckAt(frequency: CheckFrequency, from: number) {
  return frequency === 'none' ? undefined : from + CHECK_INTERVAL_MS[frequency]
}

async function own(ctx: Parameters<typeof requireUser>[0], listingId: Doc<'listings'>['_id']) {
  const user = await requireUser(ctx)
  const fav = await ctx.db
    .query('favorites')
    .withIndex('by_user_listing', (q) => q.eq('userId', user._id).eq('listingId', listingId))
    .unique()
  return { user, fav }
}

/** Watches a listing. Idempotent; re-checks start on the default frequency. */
export const add = mutation({
  args: { listingId: v.id('listings') },
  handler: async (ctx, { listingId }) => {
    const { user, fav } = await own(ctx, listingId)
    if (fav) return fav._id
    if (!(await ctx.db.get(listingId))) {
      throw new ConvexError({ code: 'NOT_FOUND', message: 'Listing not found' })
    }
    const count = (
      await ctx.db
        .query('favorites')
        .withIndex('by_user', (q) => q.eq('userId', user._id))
        .take(MAX_FAVORITES)
    ).length
    if (count >= MAX_FAVORITES) {
      throw new ConvexError({
        code: 'TOO_MANY_FAVORITES',
        message: `You can watch up to ${MAX_FAVORITES} listings`,
      })
    }
    const now = Date.now()
    return await ctx.db.insert('favorites', {
      userId: user._id,
      listingId,
      checkFrequency: DEFAULT_CHECK_FREQUENCY,
      nextCheckAt: nextCheckAt(DEFAULT_CHECK_FREQUENCY, now),
      paused: false,
      createdAt: now,
    })
  },
})

export const remove = mutation({
  args: { listingId: v.id('listings') },
  handler: async (ctx, { listingId }) => {
    const { fav } = await own(ctx, listingId)
    if (fav) await ctx.db.delete(fav._id)
  },
})

/** Changes how often a favorite is re-checked. Also resumes a paused one. */
export const setFrequency = mutation({
  args: { listingId: v.id('listings'), checkFrequency: vCheckFrequency },
  handler: async (ctx, { listingId, checkFrequency }) => {
    const { fav } = await own(ctx, listingId)
    if (!fav) throw new ConvexError({ code: 'NOT_FOUND', message: 'Not watching this listing' })
    await ctx.db.patch(fav._id, {
      checkFrequency,
      nextCheckAt: nextCheckAt(checkFrequency, fav.lastCheckedAt ?? Date.now()),
      paused: false,
      pausedReason: undefined,
    })
  },
})

/** The IDs of listings the viewer watches, for ♡ states. Empty when signed out. */
export const watchedIds = query({
  args: {},
  handler: async (ctx) => {
    const user = await getViewer(ctx)
    if (!user) return []
    const favs = await ctx.db
      .query('favorites')
      .withIndex('by_user', (q) => q.eq('userId', user._id))
      .take(MAX_FAVORITES)
    return favs.map((f) => f.listingId)
  },
})

/** The dashboard's favorites table, newest first. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx)
    const favs = await ctx.db
      .query('favorites')
      .withIndex('by_user', (q) => q.eq('userId', user._id))
      .order('desc')
      .take(MAX_FAVORITES)
    const rows = []
    for (const f of favs) {
      const l = await ctx.db.get(f.listingId)
      if (!l) continue
      const first = await ctx.db
        .query('listingSnapshots')
        .withIndex('by_listing', (q) => q.eq('listingId', l._id))
        .first()
      const otherSites = l.groupId
        ? (
            await ctx.db
              .query('listings')
              .withIndex('by_group', (q) => q.eq('groupId', l.groupId))
              .take(20)
          )
            .filter((m) => m._id !== l._id)
            .map((m) => m.siteHost)
        : []
      rows.push({
        listingId: l._id,
        title: l.title,
        url: l.url,
        siteHost: l.siteHost,
        image: l.images[0] ?? null,
        price: l.price,
        firstPrice:
          first &&
          first.price.currency === l.price.currency &&
          first.price.amount !== l.price.amount
            ? first.price
            : null,
        status: l.status,
        gone: INACTIVE_STATUSES.includes(l.status),
        lastScrapedAt: l.lastScrapedAt,
        cooldownEndsAt: cooldownEndsAt(l),
        lastCheckedAt: f.lastCheckedAt ?? null,
        checkFrequency: f.checkFrequency,
        paused: f.paused,
        pausedReason: f.pausedReason ?? null,
        otherSites: [...new Set(otherSites)],
      })
    }
    return rows
  },
})

/** Notifies a listing's watchers in pages, for a listing with more than one batch of them. */
export const notifyWatchersBatch = internalMutation({
  args: {
    listingId: v.id('listings'),
    changes: v.array(v.object({ kind: vListingChangeKind, title: v.string(), body: v.string() })),
    cursor: v.union(v.string(), v.null()),
  },
  handler: async (ctx, { listingId, changes, cursor }) => {
    const page = await ctx.db
      .query('favorites')
      .withIndex('by_listing', (q) => q.eq('listingId', listingId))
      .paginate({ cursor, numItems: WATCHER_BATCH })
    for (const fav of page.page) await notifyWatcher(ctx, fav, changes)
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.favorites.notifyWatchersBatch, {
        listingId,
        changes,
        cursor: page.continueCursor,
      })
    }
  },
})
