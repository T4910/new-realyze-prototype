import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { internalAction, internalMutation } from './_generated/server'
import { nextCheckAt } from './favorites'
import { applyCredit } from './lib/credits'
import { notifyUser } from './lib/notify'
import { scrapeListingJob } from './scraping/jobs'
import { loadScraperKey, userScraperFor } from './credentials'
import type { ScrapeProvider } from './validators'
import { resolveTtls } from './shared/freshness'
import type { FreshnessConfig } from './shared/freshness'
import { CHECK_INTERVAL_MS, RECHECK_COST } from './shared/pricing'
import type { CheckFrequency } from './shared/pricing'

/**
 * Scheduled re-checks of favorites (every 15 minutes, see crons.ts):
 * - A favorite whose listing was scraped recently enough (see
 *   `recheckFreshMs`) is re-checked for free, without scraping.
 * - Otherwise the re-check costs its frequency's price, then scrapes. A
 *   failed scrape refunds it.
 * - With too few credits the favorite is paused and the user notified.
 * Favorites of one listing are handled together, so after the first paid
 * scrape the others find the listing fresh.
 */

/** Favorites taken per run. The rest stay due for the next run. */
const BATCH = 100
/** A taken favorite isn't taken again for this long, in case its run dies. */
const LEASE_MS = 15 * 60 * 1000

/**
 * How recent a scrape must be for a re-check to reuse it instead of scraping.
 * Half the favorite's interval, so a 6-hour watch really scrapes about every
 * 6 hours (its own last scrape is always older than that by the next check),
 * while a scrape by another watcher a moment ago is still reused. Never longer
 * than the site's listing TTL.
 */
export function recheckFreshMs(
  frequency: Exclude<CheckFrequency, 'none'>,
  site?: FreshnessConfig | null,
) {
  return Math.min(resolveTtls(site).listingTtlMs, CHECK_INTERVAL_MS[frequency] / 2)
}

type DueGroup = { listingId: Id<'listings'>; favoriteIds: Id<'favorites'>[] }

export const takeDue = internalMutation({
  args: {},
  handler: async (ctx): Promise<DueGroup[]> => {
    const now = Date.now()
    const due = await ctx.db
      .query('favorites')
      .withIndex('by_due', (q) =>
        q.eq('paused', false).gt('nextCheckAt', 0).lte('nextCheckAt', now),
      )
      .take(BATCH)
    const groups = new Map<Id<'listings'>, Id<'favorites'>[]>()
    for (const f of due) {
      await ctx.db.patch(f._id, { nextCheckAt: now + LEASE_MS })
      groups.set(f.listingId, [...(groups.get(f.listingId) ?? []), f._id])
    }
    return [...groups].map(([listingId, favoriteIds]) => ({ listingId, favoriteIds }))
  },
})

export const runDue = internalAction({
  args: {},
  handler: async (ctx): Promise<number> => {
    const groups: DueGroup[] = await ctx.runMutation(internal.recheck.takeDue, {})
    for (const g of groups) await ctx.scheduler.runAfter(0, internal.recheck.recheckListing, g)
    return groups.length
  },
})

export type RecheckClaim =
  | { status: 'skipped' | 'fresh' | 'paused' }
  | { status: 'charged'; url: string; userId: Id<'users'>; chargeId: Id<'creditLedger'> }
  | { status: 'own_key'; url: string; userId: Id<'users'>; provider: ScrapeProvider }

export const claim = internalMutation({
  args: { favoriteId: v.id('favorites') },
  handler: async (ctx, { favoriteId }): Promise<RecheckClaim> => {
    const fav = await ctx.db.get(favoriteId)
    if (!fav || fav.paused) return { status: 'skipped' }
    const now = Date.now()
    if (fav.checkFrequency === 'none') {
      await ctx.db.patch(fav._id, { nextCheckAt: undefined })
      return { status: 'skipped' }
    }
    const [listing, user] = await Promise.all([ctx.db.get(fav.listingId), ctx.db.get(fav.userId)])
    if (!listing || !user || user.deletedAt) {
      await ctx.db.delete(fav._id)
      return { status: 'skipped' }
    }
    const site = await ctx.db
      .query('siteConfigs')
      .withIndex('by_host', (q) => q.eq('host', listing.siteHost))
      .unique()
    const checked = {
      lastCheckedAt: now,
      nextCheckAt: nextCheckAt(fav.checkFrequency, now),
    }
    if (now - listing.lastScrapedAt < recheckFreshMs(fav.checkFrequency, site)) {
      await ctx.db.patch(fav._id, checked)
      return { status: 'fresh' }
    }
    // The user's own scraper key pays: no charge, and never paused for credits.
    const keyProvider = await userScraperFor(ctx, user._id, listing.siteHost)
    if (keyProvider) {
      await ctx.db.patch(fav._id, checked)
      return { status: 'own_key', url: listing.url, userId: user._id, provider: keyProvider }
    }
    const cost = RECHECK_COST[fav.checkFrequency]
    if (user.credits < cost) {
      await ctx.db.patch(fav._id, {
        paused: true,
        pausedReason: 'low_credits',
        nextCheckAt: undefined,
      })
      await notifyUser(ctx, user, {
        kind: 'low_credits',
        title: 'Re-checks paused: not enough credits',
        body: `We paused re-checks of "${listing.title}". Buy credits, then pick a frequency on your dashboard to resume.`,
        listingId: listing._id,
      })
      return { status: 'paused' }
    }
    const { ledgerId } = await applyCredit(
      ctx,
      user._id,
      -cost,
      'recheck',
      `Re-check (${fav.checkFrequency}): ${listing.title}`.slice(0, 200),
      fav._id,
    )
    await ctx.db.patch(fav._id, checked)
    return { status: 'charged', url: listing.url, userId: user._id, chargeId: ledgerId }
  },
})

/** Gives back a re-check's charge once, after its scrape failed. */
export const refund = internalMutation({
  args: { chargeId: v.id('creditLedger') },
  handler: async (ctx, { chargeId }) => {
    const charge = await ctx.db.get(chargeId)
    if (!charge || charge.kind !== 'recheck') return
    const already = await ctx.db
      .query('creditLedger')
      .withIndex('by_ref', (q) => q.eq('refId', chargeId))
      .first()
    if (already) return
    await applyCredit(
      ctx,
      charge.userId,
      -charge.delta,
      'refund',
      'Refund: re-check failed',
      chargeId,
    )
  },
})

export const recheckListing = internalAction({
  args: { listingId: v.id('listings'), favoriteIds: v.array(v.id('favorites')) },
  handler: async (ctx, { favoriteIds }): Promise<void> => {
    for (const favoriteId of favoriteIds) {
      const claimed: RecheckClaim = await ctx.runMutation(internal.recheck.claim, { favoriteId })
      if (claimed.status === 'own_key') {
        const userKey = await loadScraperKey(ctx, claimed.userId, claimed.provider)
        if (!userKey) continue
        const result = await scrapeListingJob(ctx, claimed.url, {
          requestedBy: claimed.userId,
          userKey,
        })
        if (result.ok || result.error.kind === 'not_found') continue
        return
      }
      if (claimed.status !== 'charged') continue
      const result = await scrapeListingJob(ctx, claimed.url, { requestedBy: claimed.userId })
      // A page that is gone is a real answer (the listing is now removed).
      if (result.ok || result.error.kind === 'not_found') continue
      await ctx.runMutation(internal.recheck.refund, { chargeId: claimed.chargeId })
      // The site is failing: leave the others for the next run (their lease expires).
      return
    }
  },
})
