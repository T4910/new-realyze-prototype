import { v } from 'convex/values'
import { internalMutation, internalQuery } from './_generated/server'
import type { MutationCtx } from './_generated/server'
import { siteBackoffMs } from './scraping/backoff'
import { BLOCKS_BEFORE_FALLBACK, SITE_SEEDS } from './scraping/sites'
import { vScrapeProvider } from './validators'
import type { ScrapeProvider } from './validators'

export const getByHost = internalQuery({
  args: { host: v.string() },
  handler: (ctx, { host }) =>
    ctx.db
      .query('siteConfigs')
      .withIndex('by_host', (q) => q.eq('host', host))
      .unique(),
})

/** Inserts any seed site that doesn't exist yet. Never overwrites admin edits. */
export const seedSites = internalMutation({
  args: {},
  handler: async (ctx) => {
    let inserted = 0
    for (const seed of SITE_SEEDS) {
      const existing = await ctx.db
        .query('siteConfigs')
        .withIndex('by_host', (q) => q.eq('host', seed.host))
        .unique()
      if (existing) {
        // Fill in a search template added to the seeds later; never replace one an admin set.
        if (!existing.searchUrlTemplate && seed.searchUrlTemplate) {
          await ctx.db.patch(existing._id, { searchUrlTemplate: seed.searchUrlTemplate })
        }
        continue
      }
      await ctx.db.insert('siteConfigs', {
        ...seed,
        consecutiveBlocks: 0,
        consecutiveFailures: 0,
        useFallback: false,
      })
      inserted++
    }
    return inserted
  },
})

export type ScrapeOutcome = 'success' | 'blocked' | 'failure'

/**
 * Records one scrape result for a site, and logs the attempt.
 * - Two `blocked` results in a row on the primary provider switch the site to
 *   its fallback provider (sticky until an admin resets it).
 * - Any success resets both counters and ends any back-off.
 * - Other failures count towards back-off: from the fifth in a row the site is
 *   skipped until `backoffUntil`, for longer with each further failure.
 * Returns whether this result switched the site to its fallback.
 */
export async function recordSiteOutcome(
  ctx: MutationCtx,
  host: string,
  provider: ScrapeProvider,
  outcome: ScrapeOutcome,
  payer: 'system' | 'user_key' = 'system',
) {
  await ctx.db.insert('scrapeAttempts', { siteHost: host, provider, outcome, payer })
  const site = await ctx.db
    .query('siteConfigs')
    .withIndex('by_host', (q) => q.eq('host', host))
    .unique()
  if (!site) return { switchedToFallback: false }

  if (outcome === 'success') {
    await ctx.db.patch(site._id, {
      consecutiveBlocks: 0,
      consecutiveFailures: 0,
      backoffUntil: undefined,
      lastScrapedAt: Date.now(),
    })
    return { switchedToFallback: false }
  }

  // Every failure, blocks included, counts towards back-off.
  const failures = site.consecutiveFailures + 1
  const backoff = siteBackoffMs(failures)
  const failurePatch = {
    consecutiveFailures: failures,
    ...(backoff ? { backoffUntil: Date.now() + backoff } : {}),
  }

  // Blocks also count towards switching while on the primary provider and a
  // fallback exists. Any other failure breaks the run of consecutive blocks.
  if (
    outcome === 'blocked' &&
    provider === site.provider &&
    !site.useFallback &&
    site.fallbackProvider
  ) {
    const blocks = site.consecutiveBlocks + 1
    const switchNow = blocks >= BLOCKS_BEFORE_FALLBACK
    await ctx.db.patch(site._id, {
      ...failurePatch,
      consecutiveBlocks: switchNow ? 0 : blocks,
      useFallback: switchNow,
    })
    return { switchedToFallback: switchNow }
  }

  await ctx.db.patch(site._id, {
    ...failurePatch,
    ...(outcome === 'failure' ? { consecutiveBlocks: 0 } : {}),
  })
  return { switchedToFallback: false }
}

export const recordOutcome = internalMutation({
  args: {
    host: v.string(),
    provider: vScrapeProvider,
    outcome: v.union(v.literal('success'), v.literal('blocked'), v.literal('failure')),
    payer: v.optional(v.union(v.literal('system'), v.literal('user_key'))),
  },
  handler: (ctx, { host, provider, outcome, payer }) =>
    recordSiteOutcome(ctx, host, provider, outcome, payer),
})
