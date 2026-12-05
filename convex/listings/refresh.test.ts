import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { api, internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import { utcDay } from '../lib/time'
import { newTest, signedIn } from '../test.setup'
import { listingData } from './fixtures'
import { OurAiDown, extractListing } from './extract'

vi.mock('./extract', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./extract')>()
  return { ...actual, extractListing: vi.fn(async () => listingData()) }
})

const PAGE = `# Listing\n\n${'A spacious flat with a pool and gym. '.repeat(20)}`
const URL = 'https://propertypro.ng/property/1'
const HOUR = 60 * 60 * 1000

const saved = { ...process.env }
beforeEach(() => {
  process.env.FIRECRAWL_API_KEY = 'fc-test'
  process.env.ANTHROPIC_API_KEY = 'sk-test'
})
afterEach(() => {
  vi.unstubAllGlobals()
  process.env = { ...saved }
})

function stubFirecrawl(httpStatus = 200) {
  const fn = vi.fn(async () =>
    httpStatus === 200
      ? new Response(
          JSON.stringify({
            success: true,
            data: { markdown: PAGE, metadata: { statusCode: 200 } },
          }),
        )
      : new Response('upstream error', { status: httpStatus }),
  )
  vi.stubGlobal('fetch', fn)
  return fn
}

/** A seeded site, a signed-in user and a listing last checked two hours ago. */
async function setup({ credits, freeUsed }: { credits?: number; freeUsed?: number } = {}) {
  const t = newTest()
  await t.mutation(internal.siteConfigs.seedSites, {})
  const { userId, as } = await signedIn(t)
  const { listingId } = await t.mutation(internal.listings.store.saveDetail, {
    url: URL,
    data: listingData(),
  })
  await t.run(async (ctx) => {
    await ctx.db.patch(listingId, { detailScrapedAt: Date.now() - 2 * HOUR })
    if (credits !== undefined) await ctx.db.patch(userId, { credits })
    if (freeUsed !== undefined) {
      await ctx.db.insert('refreshUsage', { userId, day: utcDay(Date.now()), count: freeUsed })
    }
  })
  return { t, as, userId, listingId }
}

async function state(
  t: ReturnType<typeof newTest>,
  userId: Id<'users'>,
  listingId: Id<'listings'>,
) {
  return t.run(async (ctx) => ({
    credits: (await ctx.db.get(userId))!.credits,
    refreshLedger: (await ctx.db.query('creditLedger').collect()).filter((r) =>
      ['refresh', 'refund'].includes(r.kind),
    ),
    usage: (await ctx.db.query('refreshUsage').first())?.count ?? 0,
    listing: (await ctx.db.get(listingId))!,
  }))
}

describe('refresh', () => {
  it('scrapes once, then returns the current data free within the hour', async () => {
    const { t, as, userId, listingId } = await setup()
    const fetch = stubFirecrawl()
    expect(await as.action(api.listings.refresh.refresh, { listingId })).toMatchObject({
      status: 'refreshed',
      charged: false,
    })
    expect(fetch).toHaveBeenCalledTimes(1)

    const second = await as.action(api.listings.refresh.refresh, { listingId })
    expect(second.status).toBe('cooldown')
    expect(fetch).toHaveBeenCalledTimes(1)
    const s = await state(t, userId, listingId)
    expect(s).toMatchObject({ credits: 200, usage: 1, refreshLedger: [] })
  })

  it('makes the first 20 refreshes of the day free and charges 0.1 credits for the 21st', async () => {
    const { t, as, userId, listingId } = await setup({ freeUsed: 20 })
    stubFirecrawl()
    expect(await as.action(api.listings.refresh.refresh, { listingId })).toMatchObject({
      status: 'refreshed',
      charged: true,
    })
    const s = await state(t, userId, listingId)
    expect(s.credits).toBe(190)
    expect(s.usage).toBe(21)
    expect(s.refreshLedger).toHaveLength(1)
    expect(s.refreshLedger[0]).toMatchObject({ kind: 'refresh', delta: -10, balanceAfter: 190 })
  })

  it('refuses a paid refresh when the balance is too low, without scraping', async () => {
    const { t, as, userId, listingId } = await setup({ freeUsed: 20, credits: 5 })
    const fetch = stubFirecrawl()
    await expect(as.action(api.listings.refresh.refresh, { listingId })).rejects.toThrow(
      'Not enough credits',
    )
    expect(fetch).not.toHaveBeenCalled()
    const s = await state(t, userId, listingId)
    expect(s).toMatchObject({ credits: 5, usage: 20, refreshLedger: [] })
    expect(s.listing.lastRefreshedAt).toBeUndefined()
  })

  it('gives back the charge and the cooldown when the scrape fails', async () => {
    const { t, as, userId, listingId } = await setup({ freeUsed: 20 })
    stubFirecrawl(500)
    expect((await as.action(api.listings.refresh.refresh, { listingId })).status).toBe('failed')
    const s = await state(t, userId, listingId)
    expect(s.credits).toBe(200)
    expect(s.usage).toBe(20)
    expect(s.refreshLedger.map((r) => [r.kind, r.delta])).toEqual([
      ['refresh', -10],
      ['refund', 10],
    ])
    expect(s.listing.lastRefreshedAt).toBeUndefined()
  })

  it("when our scraping provider is down, suggests the user's own key", async () => {
    const { as, listingId } = await setup()
    stubFirecrawl(402)
    const res = await as.action(api.listings.refresh.refresh, { listingId })
    expect(res).toEqual({
      status: 'failed',
      reason: "Our scraping provider isn't working right now. Nothing was charged.",
      providersLink: 'Add your own scraper key',
    })
  })

  it("when our AI can't read the page and the user has no AI key, suggests adding one", async () => {
    const { as, listingId } = await setup()
    stubFirecrawl()
    vi.mocked(extractListing).mockRejectedValueOnce(new OurAiDown(new Error('no credit'), false))
    const res = await as.action(api.listings.refresh.refresh, { listingId })
    expect(res).toMatchObject({ status: 'failed', providersLink: 'Add your own AI key' })
  })

  it('needs a signed-in user', async () => {
    const { t, listingId } = await setup()
    stubFirecrawl()
    await expect(t.action(api.listings.refresh.refresh, { listingId })).rejects.toThrow(
      'Sign in required',
    )
  })
})

describe('lastAccessedAt', () => {
  it('is set by a page view, and not by search or refresh', async () => {
    const { t, as, userId, listingId } = await setup()
    stubFirecrawl()
    await as.query(api.search.searchListings, { params: { city: 'lagos' } })
    await as.action(api.listings.refresh.refresh, { listingId })
    expect((await state(t, userId, listingId)).listing.lastAccessedAt).toBeUndefined()

    await t.mutation(api.listings.queries.recordView, { id: listingId })
    const viewed = (await state(t, userId, listingId)).listing.lastAccessedAt
    expect(viewed).toBeTypeOf('number')
    const raw = await t.run((ctx) => ctx.db.query('rawPages').first())
    expect(raw?.lastAccessedAt).toBe(viewed)
  })
})

describe('page', () => {
  it('is public and returns history and sources', async () => {
    const { t, listingId } = await setup()
    await t.mutation(internal.listings.store.saveDetail, {
      url: URL,
      data: listingData({
        price: { amount: 40_000_000, currency: 'NGN', period: 'total', raw: '₦40m' },
      }),
    })
    const page = await t.query(api.listings.queries.page, { id: listingId })
    expect(page?.history.map((h) => h.price.amount)).toEqual([45_000_000, 40_000_000])
    expect(page?.sources).toHaveLength(1)
    expect(page?.listing).not.toHaveProperty('searchText')
  })

  it('keeps the very first price after the history passes 100 snapshots', async () => {
    const { t, listingId } = await setup()
    await t.run(async (ctx) => {
      const { _id, _creationTime, ...first } = (await ctx.db.query('listingSnapshots').first())!
      for (let i = 1; i <= 120; i++) {
        await ctx.db.insert('listingSnapshots', {
          ...first,
          at: first.at + i,
          price: { ...first.price, amount: 50_000_000 + i },
        })
      }
    })
    const page = await t.query(api.listings.queries.page, { id: listingId })
    expect(page?.history).toHaveLength(100)
    expect(page?.firstPrice?.amount).toBe(listingData().price.amount)
  })
})
