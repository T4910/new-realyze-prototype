import { describe, expect, it } from 'vite-plus/test'
import { internal } from '../_generated/api'
import { newTest } from '../test.setup'
import { cardData, listingData } from './fixtures'
import { RAW_PAGE_BYTES } from './store'

const URL_A = 'https://www.propertypro.ng/property/1/?utm_source=x'

async function counts(t: ReturnType<typeof newTest>) {
  return t.run(async (ctx) => ({
    listings: (await ctx.db.query('listings').collect()).length,
    snapshots: (await ctx.db.query('listingSnapshots').collect()).length,
  }))
}

describe('saveDetail', () => {
  it('creates one listing and one snapshot for identical data saved twice', async () => {
    const t = newTest()
    const first = await t.mutation(internal.listings.store.saveDetail, {
      url: URL_A,
      data: listingData(),
    })
    const second = await t.mutation(internal.listings.store.saveDetail, {
      url: URL_A,
      data: listingData(),
    })
    expect(first).toMatchObject({ created: true, changed: true })
    expect(second).toMatchObject({ listingId: first.listingId, created: false, changed: false })
    expect(await counts(t)).toEqual({ listings: 1, snapshots: 1 })
    await t.run(async (ctx) => {
      const listing = await ctx.db.get(first.listingId)
      expect(listing).toMatchObject({
        url: 'https://propertypro.ng/property/1',
        siteHost: 'propertypro.ng',
        cityKey: 'lagos',
        areaKey: 'lekki phase 1',
      })
      expect(listing?.searchText).toContain('Lekki Phase 1')
      expect(listing?.detailScrapedAt).toBeTypeOf('number')
    })
  })

  it('writes a second snapshot when the price changes', async () => {
    const t = newTest()
    await t.mutation(internal.listings.store.saveDetail, { url: URL_A, data: listingData() })
    const changed = await t.mutation(internal.listings.store.saveDetail, {
      url: URL_A,
      data: listingData({
        price: { amount: 42_000_000, currency: 'NGN', period: 'total', raw: '₦42m' },
      }),
    })
    expect(changed.changed).toBe(true)
    expect(await counts(t)).toEqual({ listings: 1, snapshots: 2 })
  })

  it('writes no snapshot when only a stable field changes', async () => {
    const t = newTest()
    await t.mutation(internal.listings.store.saveDetail, { url: URL_A, data: listingData() })
    await t.mutation(internal.listings.store.saveDetail, {
      url: URL_A,
      data: listingData({ description: 'Now with a new kitchen.' }),
    })
    expect(await counts(t)).toEqual({ listings: 1, snapshots: 1 })
  })

  it('writes a snapshot when the status changes', async () => {
    const t = newTest()
    await t.mutation(internal.listings.store.saveDetail, { url: URL_A, data: listingData() })
    await t.mutation(internal.listings.store.saveDetail, {
      url: URL_A,
      data: listingData({ status: 'sold' }),
    })
    expect(await counts(t)).toEqual({ listings: 1, snapshots: 2 })
  })
})

describe('saveSearchPage', () => {
  it('upserts cards from the site only and caches the page under its key', async () => {
    const t = newTest()
    const res = await t.mutation(internal.listings.store.saveSearchPage, {
      key: '{"city":"lagos"}',
      siteHost: 'propertypro.ng',
      url: 'https://propertypro.ng/search',
      params: { city: 'lagos' },
      cards: [
        cardData(),
        cardData({ url: 'https://propertypro.ng/property/2', title: 'Duplex' }),
        cardData({ url: 'https://ads.example.com/promo' }),
        cardData({ url: 'not a url' }),
        cardData(), // the same card twice on a page
      ],
    })
    expect(res.listingIds).toHaveLength(2)
    expect(await counts(t)).toEqual({ listings: 2, snapshots: 2 })
    await t.run(async (ctx) => {
      const page = await ctx.db.get(res.searchPageId)
      expect(page).toMatchObject({
        key: '{"city":"lagos"}',
        siteHost: 'propertypro.ng',
        listingIds: res.listingIds,
      })
    })
  })

  it('keeps richer detail data when a card is seen again, and tracks price changes', async () => {
    const t = newTest()
    const detail = await t.mutation(internal.listings.store.saveDetail, {
      url: 'https://propertypro.ng/property/1',
      data: listingData(),
    })
    await t.mutation(internal.listings.store.saveSearchPage, {
      key: 'k',
      siteHost: 'propertypro.ng',
      url: 'https://propertypro.ng/search',
      params: {},
      cards: [
        cardData({
          price: { amount: 40_000_000, currency: 'NGN', period: 'total', raw: '₦40m' },
          // Cards are terser than the details page; none of these may overwrite it.
          title: '3 Bed Flat',
          bedrooms: 2,
          propertyType: 'other',
          location: { country: null, region: null, city: 'Lagos', area: 'Lekki', raw: 'Lekki' },
        }),
      ],
    })
    await t.run(async (ctx) => {
      const listing = await ctx.db.get(detail.listingId)
      expect(listing?.price.amount).toBe(40_000_000)
      expect(listing?.description).toBe('Serviced flat with 24h power.')
      expect(listing?.bathrooms).toBe(4)
      expect(listing?.images).toHaveLength(2)
      expect(listing).toMatchObject({
        title: '3 Bedroom Flat',
        bedrooms: 3,
        propertyType: 'apartment',
        areaKey: 'lekki phase 1',
      })
    })
    expect(await counts(t)).toEqual({ listings: 1, snapshots: 2 })
  })
})

describe('raw pages', () => {
  it('keeps one raw page per listing and the byte counter in step', async () => {
    const t = newTest()
    const store = (text: string) =>
      t.run(async (ctx) => {
        const blob = new Blob([text])
        return { storageId: await ctx.storage.store(blob), size: blob.size }
      })
    const first = await store('a'.repeat(100))
    const res = await t.mutation(internal.listings.store.saveDetail, {
      url: URL_A,
      data: listingData(),
      raw: first,
    })
    const second = await store('b'.repeat(40))
    await t.mutation(internal.listings.store.saveDetail, {
      url: URL_A,
      data: listingData(),
      raw: second,
    })
    await t.run(async (ctx) => {
      const rows = await ctx.db
        .query('rawPages')
        .withIndex('by_listing', (q) => q.eq('listingId', res.listingId))
        .collect()
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ storageId: second.storageId, size: 40 })
      expect(await ctx.storage.get(first.storageId)).toBeNull()
      const counter = await ctx.db
        .query('counters')
        .withIndex('by_name', (q) => q.eq('name', RAW_PAGE_BYTES))
        .unique()
      expect(counter?.value).toBe(40)
    })
  })
})

describe('search page raw pages', () => {
  it('replaces the raw page of a search page and keeps the counter in step', async () => {
    const t = newTest()
    const page = (text: string) =>
      t.run(async (ctx) => {
        const blob = new Blob([text])
        return { storageId: await ctx.storage.store(blob), size: blob.size }
      })
    const args = {
      key: 'k',
      siteHost: 'propertypro.ng',
      url: 'https://propertypro.ng/search',
      params: {},
      cards: [cardData()],
    }
    const first = await page('x'.repeat(70))
    const res = await t.mutation(internal.listings.store.saveSearchPage, { ...args, raw: first })
    const second = await page('y'.repeat(30))
    await t.mutation(internal.listings.store.saveSearchPage, { ...args, raw: second })
    await t.run(async (ctx) => {
      const rows = await ctx.db
        .query('rawPages')
        .withIndex('by_searchPage', (q) => q.eq('searchPageId', res.searchPageId))
        .collect()
      expect(rows).toHaveLength(1)
      expect(rows[0].storageId).toBe(second.storageId)
      expect(await ctx.storage.get(first.storageId)).toBeNull()
      const counter = await ctx.db
        .query('counters')
        .withIndex('by_name', (q) => q.eq('name', RAW_PAGE_BYTES))
        .unique()
      expect(counter?.value).toBe(30)
    })
  })
})

describe('markRemoved', () => {
  it('marks a known listing removed with a snapshot, and ignores unknown URLs', async () => {
    const t = newTest()
    const { listingId } = await t.mutation(internal.listings.store.saveDetail, {
      url: URL_A,
      data: listingData(),
    })
    await t.mutation(internal.listings.store.markRemoved, {
      url: 'https://propertypro.ng/property/1',
    })
    await t.mutation(internal.listings.store.markRemoved, {
      url: 'https://propertypro.ng/property/404',
    })
    const listing = await t.run((ctx) => ctx.db.get(listingId))
    expect(listing?.status).toBe('removed')
    expect(await counts(t)).toEqual({ listings: 1, snapshots: 2 })
  })
})
