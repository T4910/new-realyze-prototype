import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { api, internal } from './_generated/api'
import { cardData, listingData } from './listings/fixtures'
import type { ExtractedListing } from './shared/listing'
import { searchParamsKey } from './shared/searchParams'
import { newTest, signedIn } from './test.setup'

vi.mock('./listings/extract', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./listings/extract')>()
  return { ...actual, extractSearchPage: vi.fn(async () => ({ listings: [cardData()] })) }
})

const savedEnv = { ...process.env }
afterEach(() => {
  vi.unstubAllGlobals()
  process.env = { ...savedEnv }
})

type T = ReturnType<typeof newTest>

async function save(t: T, path: string, data: Partial<ExtractedListing> = {}) {
  const { listingId } = await t.mutation(internal.listings.store.saveDetail, {
    url: `https://propertypro.ng/property/${path}`,
    data: listingData(data),
  })
  return listingId
}

async function setup() {
  const t = newTest()
  await t.mutation(internal.siteConfigs.seedSites, {})
  const { as } = await signedIn(t)
  return { t, as }
}

describe('searchListings', () => {
  it('returns matching indexed listings and leaves out removed, sold and let ones', async () => {
    const { t, as } = await setup()
    const active = await save(t, 'active')
    const offer = await save(t, 'offer', { status: 'under_offer' })
    await save(t, 'sold', { status: 'sold' })
    await save(t, 'let', { status: 'let' })
    await save(t, 'removed', { status: 'removed' })
    await save(t, 'abuja', {
      location: { ...listingData().location, city: 'Abuja', area: 'Maitama' },
    })

    const res = await as.query(api.search.searchListings, { params: { city: ' LAGOS ' } })
    expect(new Set(res.listingIds)).toEqual(new Set([active, offer]))
    expect(res.total).toBe(2)
    expect(res.listings[0]).toMatchObject({ title: '3 Bedroom Flat', site: 'propertypro.ng' })
  })

  it('applies the type, bedroom and price filters', async () => {
    const { t, as } = await setup()
    const flat = await save(t, 'flat')
    await save(t, 'house', { propertyType: 'house' })
    await save(t, 'small', { bedrooms: 1 })
    await save(t, 'dear', {
      price: { amount: 90_000_000, currency: 'NGN', period: 'total', raw: '₦90m' },
    })
    await save(t, 'rent', { listingType: 'rent' })

    const res = await as.query(api.search.searchListings, {
      params: {
        city: 'Lagos',
        propertyType: 'apartment',
        listingType: 'sale',
        minBedrooms: 2,
        maxPrice: 50_000_000,
        currency: 'ngn',
      },
    })
    expect(res.listingIds).toEqual([flat])
  })

  it('finds listings by area without a city', async () => {
    const { t, as } = await setup()
    const lekki = await save(t, 'lekki')
    await save(t, 'ikeja', {
      location: { ...listingData().location, area: 'Ikeja GRA', raw: 'Ikeja GRA, Lagos' },
    })
    const res = await as.query(api.search.searchListings, { params: { area: 'lekki' } })
    expect(res.listingIds).toEqual([lekki])
  })

  it('reports a cached search page as fresh for 6 hours', async () => {
    const { t, as } = await setup()
    const params = { city: 'lagos', country: 'nigeria' }
    await t.mutation(internal.listings.store.saveSearchPage, {
      key: searchParamsKey(params),
      siteHost: 'propertypro.ng',
      url: 'https://propertypro.ng/property-for-sale/in/lagos',
      params,
      cards: [cardData()],
    })
    const sources = async () =>
      (await as.query(api.search.searchListings, { params: { city: 'Lagos', country: 'Nigeria' } }))
        .sources
    const pp = (await sources()).find((s) => s.site === 'propertypro.ng')
    expect(pp).toMatchObject({ fresh: true, liveSearchAvailable: true })
    // Only Nigerian sites are offered for a Nigerian search.
    expect((await sources()).some((s) => s.site === 'rightmove.co.uk')).toBe(false)

    await t.run(async (ctx) => {
      const page = await ctx.db.query('searchPages').first()
      await ctx.db.patch(page!._id, { scrapedAt: Date.now() - 7 * 60 * 60 * 1000 })
    })
    expect((await sources()).find((s) => s.site === 'propertypro.ng')?.fresh).toBe(false)
  })

  it('needs a signed-in user', async () => {
    const t = newTest()
    await expect(t.query(api.search.searchListings, { params: {} })).rejects.toThrow(
      'Sign in required',
    )
  })

  it('a live search fills the cache that the index search and the next live search read', async () => {
    const { as } = await setup()
    process.env.CHAT_SERVER_SECRET = 'secret'
    process.env.FIRECRAWL_API_KEY = 'fc-test'
    process.env.ANTHROPIC_API_KEY = 'sk-test'
    const PAGE = `# Results\n\n${'Flats for rent in Lagos. '.repeat(20)}`
    const fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            success: true,
            data: { markdown: PAGE, metadata: { statusCode: 200 } },
          }),
        ),
    )
    vi.stubGlobal('fetch', fetch)
    const params = { city: 'Lagos', country: 'Nigeria' }
    const live = () =>
      as.action(api.search.liveSearch, { secret: 'secret', site: 'www.propertypro.ng', params })

    expect(await live()).toMatchObject({ ok: true, cached: false, count: 1 })
    expect(fetch).toHaveBeenCalledTimes(1)

    const { sources } = await as.query(api.search.searchListings, { params })
    expect(sources.find((x) => x.site === 'propertypro.ng')?.fresh).toBe(true)
    expect(await live()).toMatchObject({ ok: true, cached: true, count: 1 })
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
