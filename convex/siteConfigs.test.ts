import { describe, expect, it } from 'vite-plus/test'
import { api, internal } from './_generated/api'
import { cardData, listingData } from './listings/fixtures'
import {
  DEFAULT_HARD_LIMIT_MS,
  DEFAULT_LISTING_TTL_MS,
  DEFAULT_SEARCH_TTL_MS,
  freshnessOf,
  resolveTtls,
} from './shared/freshness'
import { searchParamsKey } from './shared/searchParams'
import { newTest, signedIn } from './test.setup'

const HOUR = 60 * 60 * 1000
const HOST = 'propertypro.ng'

async function setup() {
  const t = newTest()
  await t.mutation(internal.siteConfigs.seedSites, {})
  return t
}

async function patchSite(t: ReturnType<typeof newTest>, patch: object) {
  await t.run(async (ctx) => {
    const site = await ctx.db
      .query('siteConfigs')
      .withIndex('by_host', (q) => q.eq('host', HOST))
      .unique()
    await ctx.db.patch(site!._id, patch)
  })
}

describe('freshness windows', () => {
  it('fall back to the ADR defaults for fields a site leaves unset', () => {
    expect(resolveTtls(null)).toEqual({
      listingTtlMs: 24 * HOUR,
      hardLimitMs: 7 * 24 * HOUR,
      searchTtlMs: 6 * HOUR,
    })
    expect(resolveTtls({ listingTtlMs: 2 * HOUR })).toEqual({
      listingTtlMs: 2 * HOUR,
      hardLimitMs: DEFAULT_HARD_LIMIT_MS,
      searchTtlMs: DEFAULT_SEARCH_TTL_MS,
    })
  })

  it('freshness follows the site windows when given', () => {
    const now = Date.now()
    expect(freshnessOf(now - 3 * HOUR, now)).toBe('fresh')
    expect(freshnessOf(now - 3 * HOUR, now, { listingTtlMs: 2 * HOUR })).toBe('aging')
    expect(freshnessOf(now - 3 * HOUR, now, { listingTtlMs: HOUR, hardLimitMs: 2 * HOUR })).toBe(
      'stale',
    )
  })

  it("a cached search page is fresh for the site's searchTtlMs when set, 6 hours otherwise", async () => {
    const t = await setup()
    const { as } = await signedIn(t)
    const params = { city: 'lagos', country: 'nigeria' }
    await t.mutation(internal.listings.store.saveSearchPage, {
      key: searchParamsKey(params),
      siteHost: HOST,
      url: 'https://propertypro.ng/property-for-sale/in/lagos',
      params,
      cards: [cardData()],
    })
    await t.run(async (ctx) => {
      const page = await ctx.db.query('searchPages').first()
      await ctx.db.patch(page!._id, { scrapedAt: Date.now() - 3 * HOUR })
    })
    const fresh = async () =>
      (await as.query(api.search.searchListings, { params })).sources.find((s) => s.site === HOST)
        ?.fresh

    expect(await fresh()).toBe(true)
    await patchSite(t, { searchTtlMs: 2 * HOUR })
    expect(await fresh()).toBe(false)
  })

  it('cards and the listing page carry the site windows, or the defaults', async () => {
    const t = await setup()
    const { listingId } = await t.mutation(internal.listings.store.saveDetail, {
      url: 'https://propertypro.ng/property/1',
      data: listingData(),
    })
    const cardTtls = async () =>
      (await t.query(api.listings.queries.cards, { ids: [listingId] }))[0].ttls

    expect(await cardTtls()).toEqual({
      listingTtlMs: DEFAULT_LISTING_TTL_MS,
      hardLimitMs: DEFAULT_HARD_LIMIT_MS,
    })

    await patchSite(t, { listingTtlMs: 6 * HOUR, hardLimitMs: 48 * HOUR })
    expect(await cardTtls()).toEqual({ listingTtlMs: 6 * HOUR, hardLimitMs: 48 * HOUR })
    const page = await t.query(api.listings.queries.page, { id: listingId })
    expect(page?.ttls).toEqual({ listingTtlMs: 6 * HOUR, hardLimitMs: 48 * HOUR })
    expect(page?.sources[0].ttls).toEqual({ listingTtlMs: 6 * HOUR, hardLimitMs: 48 * HOUR })
  })
})

describe('recordOutcome', () => {
  it('blocks that switch a site to its fallback still count towards back-off', async () => {
    const t = await setup()
    const record = (provider: 'firecrawl' | 'brightdata', outcome: 'blocked' | 'failure') =>
      t.mutation(internal.siteConfigs.recordOutcome, { host: HOST, provider, outcome })
    await record('firecrawl', 'blocked')
    expect((await record('firecrawl', 'blocked')).switchedToFallback).toBe(true)
    for (let i = 0; i < 3; i++) await record('brightdata', 'failure')
    const site = await t.query(internal.siteConfigs.getByHost, { host: HOST })
    expect(site).toMatchObject({ consecutiveFailures: 5, useFallback: true })
    expect(site!.backoffUntil).toBeGreaterThan(Date.now())
  })
})
