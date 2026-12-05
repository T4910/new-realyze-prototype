import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { EVICT_BATCH } from './eviction'
import { listingData } from './listings/fixtures'
import { RAW_PAGE_BYTES, replaceRawPage } from './listings/store'
import { newTest } from './test.setup'

const DAY = 24 * 60 * 60 * 1000
/** A budget of 1000 bytes: eviction starts above 800 and stops below 700. */
const BUDGET = 1000

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubEnv('RAW_PAGE_BUDGET_BYTES', String(BUDGET))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

type T = ReturnType<typeof newTest>

/** Adds a search page raw page of `size` bytes, last viewed `daysAgo` days ago. */
async function addPage(t: T, size: number, daysAgo: number, key: string) {
  return await t.run(async (ctx) => {
    const searchPageId = await ctx.db.insert('searchPages', {
      key,
      siteHost: 'propertypro.ng',
      url: `https://propertypro.ng/search/${key}`,
      params: {},
      listingIds: [],
      scrapedAt: Date.now(),
    })
    const storageId = await ctx.storage.store(new Blob(['x'.repeat(size)]))
    await replaceRawPage(ctx, { searchPageId }, storageId, size, Date.now() - daysAgo * DAY)
    return searchPageId
  })
}

async function evict(t: T) {
  await t.mutation(internal.eviction.run, {})
  await t.finishAllScheduledFunctions(vi.runAllTimers)
}

async function state(t: T) {
  const s = await t.run(async (ctx) => {
    const pages = await ctx.db.query('rawPages').collect()
    const counter = await ctx.db
      .query('counters')
      .withIndex('by_name', (q) => q.eq('name', RAW_PAGE_BYTES))
      .unique()
    const alerts = await ctx.db
      .query('notifications')
      .withIndex('by_audience_read', (q) => q.eq('audience', 'admin'))
      .collect()
    return {
      owners: pages.map((p) => p.searchPageId ?? null),
      sum: pages.reduce((s, p) => s + p.size, 0),
      counter: counter?.value ?? 0,
      alerts: alerts.length,
    }
  })
  return { ...s, owners: new Set<Id<'searchPages'> | null>(s.owners) }
}

describe('raw page eviction', () => {
  it('deletes nothing at or under 80% of the budget', async () => {
    const t = newTest()
    await addPage(t, 400, 90, 'a')
    await addPage(t, 400, 90, 'b')
    await evict(t)
    const s = await state(t)
    expect(s.owners.size).toBe(2)
    expect(s.alerts).toBe(0)
  })

  it('deletes pages unviewed for over 60 days, oldest first, and stops below 70%', async () => {
    const t = newTest()
    const oldest = await addPage(t, 100, 120, 'oldest')
    const older = await addPage(t, 100, 90, 'older')
    const old = await addPage(t, 100, 70, 'old')
    const recentish = await addPage(t, 100, 45, 'recentish')
    const fresh = await addPage(t, 500, 1, 'fresh')
    // 900 bytes: over 80%. Removing the two oldest reaches 700, the third 600.
    await evict(t)
    const s = await state(t)
    expect(s.owners.has(oldest)).toBe(false)
    expect(s.owners.has(older)).toBe(false)
    expect(s.owners.has(old)).toBe(false)
    expect(s.owners.has(recentish)).toBe(true)
    expect(s.owners.has(fresh)).toBe(true)
    expect(s.counter).toBe(600)
  })

  it('runs the 30-day stage only when the 60-day stage is not enough', async () => {
    const t = newTest()
    const stale = await addPage(t, 100, 90, 'stale')
    const mid1 = await addPage(t, 100, 50, 'mid1')
    const mid2 = await addPage(t, 100, 40, 'mid2')
    const fresh = await addPage(t, 550, 2, 'fresh')
    // 850 bytes. The 60-day stage frees 100 (750, still ≥ 70%), so the 30-day
    // stage deletes the older of the two 30–60 day pages and stops at 650.
    await evict(t)
    const s = await state(t)
    expect(s.owners.has(stale)).toBe(false)
    expect(s.owners.has(mid1)).toBe(false)
    expect(s.owners.has(mid2)).toBe(true)
    expect(s.owners.has(fresh)).toBe(true)
    expect(s.counter).toBe(650)
  })

  it('never deletes pages viewed within 30 days, and alerts the admins when usage stays high', async () => {
    const t = newTest()
    const old = await addPage(t, 100, 100, 'old')
    const recent = await addPage(t, 450, 29, 'recent')
    const today = await addPage(t, 400, 0, 'today')
    await evict(t)
    const s = await state(t)
    expect(s.owners.has(old)).toBe(false)
    expect(s.owners.has(recent)).toBe(true)
    expect(s.owners.has(today)).toBe(true)
    expect(s.counter).toBe(850)
    expect(s.alerts).toBe(1)

    // Still high the next day: the unread alert stands, no second one.
    vi.advanceTimersByTime(DAY)
    await evict(t)
    expect((await state(t)).alerts).toBe(1)
  })

  it('a re-scrape nobody looks at does not make an old raw page look viewed', async () => {
    const t = newTest()
    const save = async () => {
      const storageId = await t.run((ctx) => ctx.storage.store(new Blob(['x'.repeat(100)])))
      return await t.mutation(internal.listings.store.saveDetail, {
        url: 'https://propertypro.ng/property/1',
        data: listingData(),
        raw: { storageId, size: 100 },
      })
    }
    const { listingId } = await save()
    const viewedAt = Date.now() - 70 * DAY
    await t.run((ctx) => ctx.db.patch(listingId, { lastAccessedAt: viewedAt }))
    await save() // a re-check today
    const rows = await t.run((ctx) => ctx.db.query('rawPages').collect())
    expect(rows.map((r) => r.lastAccessedAt)).toEqual([viewedAt])

    // Never viewed: the first save's time is kept across re-scrapes.
    const t2 = newTest()
    const firstSave = Date.now()
    const storage1 = await t2.run((ctx) => ctx.storage.store(new Blob(['x'])))
    await t2.mutation(internal.listings.store.saveDetail, {
      url: 'https://propertypro.ng/property/2',
      data: listingData(),
      raw: { storageId: storage1, size: 1 },
    })
    vi.advanceTimersByTime(40 * DAY)
    const storage2 = await t2.run((ctx) => ctx.storage.store(new Blob(['x'])))
    await t2.mutation(internal.listings.store.saveDetail, {
      url: 'https://propertypro.ng/property/2',
      data: listingData(),
      raw: { storageId: storage2, size: 1 },
    })
    const rows2 = await t2.run((ctx) => ctx.db.query('rawPages').collect())
    expect(rows2.map((r) => r.lastAccessedAt)).toEqual([firstSave])
  })

  it('viewing a listing keeps its raw page from being evicted', async () => {
    const t = newTest()
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob(['x'.repeat(500)])))
    const { listingId } = await t.mutation(internal.listings.store.saveDetail, {
      url: 'https://propertypro.ng/property/1',
      data: listingData(),
      raw: { storageId, size: 500 },
    })
    await addPage(t, 400, 90, 'other')
    vi.advanceTimersByTime(200 * DAY)
    await t.mutation(api.listings.queries.recordView, { id: listingId })
    await evict(t)
    const pages = await t.run((ctx) => ctx.db.query('rawPages').collect())
    expect(pages.map((p) => p.listingId ?? null)).toEqual([listingId])
  })

  it('works through more pages than one run deletes, keeping the counter equal to the sum of sizes', async () => {
    const t = newTest()
    const n = EVICT_BATCH + 50
    await t.run(async (ctx) => {
      for (let i = 0; i < n; i++) {
        const searchPageId = await ctx.db.insert('searchPages', {
          key: `p${i}`,
          siteHost: 'propertypro.ng',
          url: `https://propertypro.ng/search/p${i}`,
          params: {},
          listingIds: [],
          scrapedAt: Date.now(),
        })
        const storageId = await ctx.storage.store(new Blob(['x']))
        await replaceRawPage(ctx, { searchPageId }, storageId, 4, Date.now() - (100 + i) * DAY)
      }
    })
    // 1000 bytes of old pages: at 100%, eviction deletes until below 700.
    let s = await state(t)
    expect(s.counter).toBe(s.sum)
    await evict(t)
    s = await state(t)
    expect(s.counter).toBe(s.sum)
    expect(s.counter).toBeLessThan(BUDGET * 0.7)
    expect(s.counter).toBeGreaterThanOrEqual(BUDGET * 0.7 - 4)
  })
})
