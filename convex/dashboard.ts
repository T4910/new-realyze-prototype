import { paginationOptsValidator } from 'convex/server'
import { v } from 'convex/values'
import { mutation, query } from './_generated/server'
import { requireUser } from './lib/auth'
import { utcDay } from './lib/time'
import { MAX_FAVORITES } from './favorites'
import { INACTIVE_STATUSES } from './shared/listing'
import { FREE_REFRESHES_PER_DAY } from './shared/pricing'
import { vNotificationKind } from './validators'

const WEEK = 7 * 24 * 60 * 60 * 1000
/** Unread notifications marked read per call. */
const MARK_READ_BATCH = 500
/** Price drops counted exactly; above this the card shows "999+". */
export const PRICE_DROP_COUNT_LIMIT = 999

/** The dashboard's stat cards. */
export const stats = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx)
    const now = Date.now()
    const favs = await ctx.db
      .query('favorites')
      .withIndex('by_user', (q) => q.eq('userId', user._id))
      .take(MAX_FAVORITES)
    let gone = 0
    for (const f of favs) {
      const l = await ctx.db.get(f.listingId)
      if (l && INACTIVE_STATUSES.includes(l.status)) gone++
    }
    // Read through the kind index, so other notifications never crowd drops out.
    const drops = await ctx.db
      .query('notifications')
      .withIndex('by_user_kind', (q) =>
        q
          .eq('userId', user._id)
          .eq('kind', 'price_drop')
          .gte('_creationTime', now - WEEK),
      )
      .take(PRICE_DROP_COUNT_LIMIT + 1)
    const usage = await ctx.db
      .query('refreshUsage')
      .withIndex('by_user_day', (q) => q.eq('userId', user._id).eq('day', utcDay(now)))
      .unique()
    return {
      watching: favs.length,
      priceDropsThisWeek: Math.min(drops.length, PRICE_DROP_COUNT_LIMIT),
      /** True when there were more than `PRICE_DROP_COUNT_LIMIT`. */
      priceDropsCapped: drops.length > PRICE_DROP_COUNT_LIMIT,
      gone,
      freeRefreshesLeft: Math.max(0, FREE_REFRESHES_PER_DAY - (usage?.count ?? 0)),
    }
  },
})

/** The change feed: the viewer's in-app notifications, newest first, optionally one kind. */
export const feed = query({
  args: { paginationOpts: paginationOptsValidator, kind: v.optional(vNotificationKind) },
  handler: async (ctx, { paginationOpts, kind }) => {
    const user = await requireUser(ctx)
    const page = await ctx.db
      .query('notifications')
      .withIndex('by_user', (q) => q.eq('userId', user._id))
      .order('desc')
      .filter((q) =>
        kind
          ? q.and(q.eq(q.field('showInApp'), true), q.eq(q.field('kind'), kind))
          : q.eq(q.field('showInApp'), true),
      )
      .paginate(paginationOpts)
    return {
      ...page,
      page: page.page.map((n) => ({
        _id: n._id,
        at: n._creationTime,
        kind: n.kind,
        title: n.title,
        body: n.body,
        listingId: n.listingId ?? null,
        read: n.readAt !== undefined,
      })),
    }
  },
})

/** Marks the viewer's unread in-app notifications read. */
export const markAllRead = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx)
    const unread = await ctx.db
      .query('notifications')
      .withIndex('by_user_inapp_unread', (q) =>
        q.eq('userId', user._id).eq('showInApp', true).eq('readAt', undefined),
      )
      .take(MARK_READ_BATCH)
    const now = Date.now()
    for (const n of unread) await ctx.db.patch(n._id, { readAt: now })
    return unread.length
  },
})
