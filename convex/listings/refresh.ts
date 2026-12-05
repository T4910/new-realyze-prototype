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
import { loadScraperKey, userScraperFor } from '../credentials'
import type { ScrapeProvider } from '../validators'
import type { ScrapeListingResult } from './pipeline'
import { failureForUser } from './pipeline'

/**
 * Manual refresh of one listing:
 * - One-hour cooldown per listing, shared by everyone: inside it nothing is
 *   scraped or charged and the current data stands.
 * - 20 free refreshes per user per UTC day, then 0.1 credits each (ledger kind `refresh`).
 * - A failed scrape gives back whatever the refresh used (credits or a free refresh).
 * - With the user's own key for the site's provider, their key pays: nothing
 *   is charged or counted, but the cooldown still applies.
 * - Disabled sites are never refreshed.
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
  | { status: 'site_disabled' }
  | {
      status: 'claimed'
      userId: Id<'users'>
      url: string
      day: string
      chargeId: Id<'creditLedger'> | null
      /** Whether it used one of today's free refreshes. */
      countedFree: boolean
      /** Set when the user's own scraper key pays: nothing is charged or counted. */
      keyProvider: ScrapeProvider | null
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
    const site = await ctx.db
      .query('siteConfigs')
      .withIndex('by_host', (q) => q.eq('host', listing.siteHost))
      .unique()
    if (!site?.enabled) return { status: 'site_disabled' }

    const day = utcDay(now)
    const keyProvider = await userScraperFor(ctx, user._id, listing.siteHost)
    if (keyProvider) {
      await ctx.db.patch(listingId, { lastRefreshedAt: now })
      return {
        status: 'claimed',
        userId: user._id,
        url: listing.url,
        day,
        chargeId: null,
        countedFree: false,
        keyProvider,
        previousRefreshedAt: listing.lastRefreshedAt ?? null,
      }
    }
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
      countedFree: true,
      keyProvider: null,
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
    countedFree: v.boolean(),
    previousRefreshedAt: v.union(v.number(), v.null()),
  },
  handler: async (ctx, { listingId, day, chargeId, countedFree, previousRefreshedAt }) => {
    const user = await requireUser(ctx)
    const usage = countedFree ? await usageRow(ctx, user._id, day) : null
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
  | { status: 'refreshed'; changed: boolean; charged: boolean; ownKey: boolean }
  | { status: 'removed'; charged: boolean }
  | { status: 'failed'; reason: string; providersLink?: string }

export const refresh = action({
  args: { listingId: v.id('listings') },
  handler: async (ctx, { listingId }): Promise<RefreshResult> => {
    const claimed: RefreshClaim = await ctx.runMutation(internal.listings.refresh.claim, {
      listingId,
    })
    if (claimed.status === 'cooldown') return claimed
    if (claimed.status === 'site_disabled') {
      return { status: 'failed', reason: 'This site is not refreshed right now.' }
    }
    const release = () =>
      ctx.runMutation(internal.listings.refresh.release, {
        listingId,
        day: claimed.day,
        chargeId: claimed.chargeId,
        countedFree: claimed.countedFree,
        previousRefreshedAt: claimed.previousRefreshedAt,
      })
    const userKey = claimed.keyProvider
      ? await loadScraperKey(ctx, claimed.userId, claimed.keyProvider)
      : undefined
    if (claimed.keyProvider && !userKey) {
      await release()
      return { status: 'failed', reason: 'Your scraper key could not be read. Save it again.' }
    }
    const charged = claimed.chargeId !== null
    const ownKey = !!userKey
    const result: ScrapeListingResult = await scrapeListingJob(ctx, claimed.url, {
      requestedBy: claimed.userId,
      userKey,
    })
    if (result.ok) return { status: 'refreshed', changed: result.changed, charged, ownKey }
    // A page that is gone is a real answer: the listing is now marked removed.
    if (result.error.kind === 'not_found') return { status: 'removed', charged }
    await release()
    const explained = failureForUser(result.error, ownKey ? claimed.keyProvider : null)
    if (explained) {
      return {
        status: 'failed',
        // Credits are given back by `release`; a user's own key is their provider's to bill.
        reason: ownKey ? explained.reason : `${explained.reason} Nothing was charged.`,
        providersLink: explained.providersLink,
      }
    }
    return {
      status: 'failed',
      reason: result.error.configuration
        ? 'Refreshing is not available right now.'
        : ownKey
          ? 'The site could not be reached with your scraper key. Try again later.'
          : 'The site could not be reached. Nothing was charged; try again later.',
    }
  },
})
