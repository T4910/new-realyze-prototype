import { ConvexError, v } from 'convex/values'
import { internal } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import { action, internalMutation } from '../_generated/server'
import type { MutationCtx } from '../_generated/server'
import { requireUser } from '../lib/auth'
import { applyCredit } from '../lib/credits'
import { utcDay } from '../lib/time'
import { FREE_REFRESHES_PER_DAY, REFRESH_COOLDOWN_MS, REFRESH_COST } from '../shared/pricing'
import { scrapeListingJob } from '../scraping/jobs'
import type { ScrapeListingResult } from './pipeline'

/**
 * Manual refresh of one listing:
 * - One-hour cooldown per listing, shared by everyone: inside it nothing is
 *   scraped or charged and the current data stands.
 * - 20 free refreshes per user per UTC day, then 0.1 credits each (ledger kind `refresh`).
 * - A failed scrape gives back whatever the refresh used (credits or a free refresh).
 */

/** When the listing was last read from its details page or refreshed. */
export function lastCheckedAt(l: Doc<'listings'>) {
  return Math.max(l.detailScrapedAt ?? 0, l.lastRefreshedAt ?? 0)
}

export function cooldownEndsAt(l: Doc<'listings'>) {
  const last = lastCheckedAt(l)
  return last ? last + REFRESH_COOLDOWN_MS : 0
}

async function usageRow(ctx: MutationCtx, userId: Id<'users'>, day: string) {
  return await ctx.db
    .query('refreshUsage')
    .withIndex('by_user_day', (q) => q.eq('userId', userId).eq('day', day))
    .unique()
}

export type RefreshClaim =
  | { status: 'cooldown'; cooldownEndsAt: number }
  | {
      status: 'claimed'
      userId: Id<'users'>
      url: string
      day: string
      chargeId: Id<'creditLedger'> | null
      previousRefreshedAt: number | null
    }

/**
 * Checks the cooldown, takes a free refresh or charges for one, and starts the
 * cooldown, all in one transaction so two clicks can't both scrape.
 */
export const claim = internalMutation({
  args: { listingId: v.id('listings') },
  handler: async (ctx, { listingId }): Promise<RefreshClaim> => {
    const user = await requireUser(ctx)
    const listing = await ctx.db.get(listingId)
    if (!listing) throw new ConvexError({ code: 'NOT_FOUND', message: 'Listing not found' })
    const now = Date.now()
    const ends = cooldownEndsAt(listing)
    if (now < ends) return { status: 'cooldown', cooldownEndsAt: ends }

    const day = utcDay(now)
    const usage = await usageRow(ctx, user._id, day)
    const used = usage?.count ?? 0
    let chargeId: Id<'creditLedger'> | null = null
    if (used >= FREE_REFRESHES_PER_DAY) {
      // Throws INSUFFICIENT_CREDITS before anything changes.
      const charge = await applyCredit(
        ctx,
        user._id,
        -REFRESH_COST,
        'refresh',
        `Refresh: ${listing.title}`,
        listing._id,
      )
      chargeId = charge.ledgerId
    }
    if (usage) await ctx.db.patch(usage._id, { count: used + 1 })
    else await ctx.db.insert('refreshUsage', { userId: user._id, day, count: 1 })
    await ctx.db.patch(listingId, { lastRefreshedAt: now })
    return {
      status: 'claimed',
      userId: user._id,
      url: listing.url,
      day,
      chargeId,
      previousRefreshedAt: listing.lastRefreshedAt ?? null,
    }
  },
})

/** Undoes a claim whose scrape failed: refunds or returns the free refresh, and lifts the cooldown. */
export const release = internalMutation({
  args: {
    listingId: v.id('listings'),
    day: v.string(),
    chargeId: v.union(v.id('creditLedger'), v.null()),
    previousRefreshedAt: v.union(v.number(), v.null()),
  },
  handler: async (ctx, { listingId, day, chargeId, previousRefreshedAt }) => {
    const user = await requireUser(ctx)
    const usage = await usageRow(ctx, user._id, day)
    if (usage && usage.count > 0) await ctx.db.patch(usage._id, { count: usage.count - 1 })
    if (chargeId) {
      const charge = await ctx.db.get(chargeId)
      if (charge && charge.userId === user._id && charge.kind === 'refresh') {
        await applyCredit(
          ctx,
          user._id,
          -charge.delta,
          'refund',
          'Refund: refresh failed',
          charge._id,
        )
      }
    }
    await ctx.db.patch(listingId, { lastRefreshedAt: previousRefreshedAt ?? undefined })
  },
})

export type RefreshResult =
  | { status: 'cooldown'; cooldownEndsAt: number }
  | { status: 'refreshed'; changed: boolean; charged: boolean }
  | { status: 'removed'; charged: boolean }
  | { status: 'failed'; reason: string }

export const refresh = action({
  args: { listingId: v.id('listings') },
  handler: async (ctx, { listingId }): Promise<RefreshResult> => {
    const claimed: RefreshClaim = await ctx.runMutation(internal.listings.refresh.claim, {
      listingId,
    })
    if (claimed.status === 'cooldown') return claimed
    const charged = claimed.chargeId !== null
    const result: ScrapeListingResult = await scrapeListingJob(ctx, claimed.url, {
      requestedBy: claimed.userId,
    })
    if (result.ok) return { status: 'refreshed', changed: result.changed, charged }
    // A page that is gone is a real answer: the listing is now marked removed.
    if (result.error.kind === 'not_found') return { status: 'removed', charged }
    await ctx.runMutation(internal.listings.refresh.release, {
      listingId,
      day: claimed.day,
      chargeId: claimed.chargeId,
      previousRefreshedAt: claimed.previousRefreshedAt,
    })
    return {
      status: 'failed',
      reason: result.error.configuration
        ? 'Refreshing is not available right now.'
        : 'The site could not be reached. Nothing was charged; try again later.',
    }
  },
})
