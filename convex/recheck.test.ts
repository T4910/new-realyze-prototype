import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { listingData } from './listings/fixtures'
import { RECHECK_COST, WELCOME_CREDITS } from './shared/pricing'
import type { CheckFrequency } from './shared/pricing'
import { WATCHER_BATCH } from './lib/notify'
import { newTest, signedIn } from './test.setup'

vi.mock('./listings/extract', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./listings/extract')>()
  return { ...actual, extractListing: vi.fn(async () => listingData()) }
})

const URL_1 = 'https://propertypro.ng/property/1'
const PAGE = `# Listing\n\n${'A spacious flat with a pool and gym. '.repeat(20)}`
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

const savedAnthropicKey = process.env.ANTHROPIC_API_KEY
beforeEach(() => {
  process.env.FIRECRAWL_API_KEY = 'fc-test'
  process.env.ANTHROPIC_API_KEY = 'sk-test'
})
afterEach(() => {
  vi.unstubAllGlobals()
  delete process.env.FIRECRAWL_API_KEY
  if (savedAnthropicKey === undefined) delete process.env.ANTHROPIC_API_KEY
  else process.env.ANTHROPIC_API_KEY = savedAnthropicKey
})

function stubFirecrawl(statusCode = 200) {
  const fetchMock = vi.fn(
    async () =>
      new Response(
        JSON.stringify({ success: true, data: { markdown: PAGE, metadata: { statusCode } } }),
      ),
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

type T = ReturnType<typeof newTest>

async function setup() {
  const t = newTest()
  await t.mutation(internal.siteConfigs.seedSites, {})
  const { listingId } = await t.mutation(internal.listings.store.saveDetail, {
    url: URL_1,
    data: listingData(),
  })
  return { t, listingId }
}

/** A user watching the listing at `frequency`, with the re-check due now. */
async function watcher(
  t: T,
  listingId: Id<'listings'>,
  authId = 'auth-1',
  frequency: CheckFrequency = '24h',
) {
  const { userId, as } = await signedIn(t, authId)
  await as.mutation(api.favorites.add, { listingId })
  if (frequency !== '24h')
    await as.mutation(api.favorites.setFrequency, { listingId, checkFrequency: frequency })
  const favoriteId = await t.run(async (ctx) => {
    const f = await ctx.db
      .query('favorites')
      .withIndex('by_user_listing', (q) => q.eq('userId', userId).eq('listingId', listingId))
      .unique()
    await ctx.db.patch(f!._id, { nextCheckAt: Date.now() - 1 })
    return f!._id
  })
  return { userId, as, favoriteId }
}

const ageListing = (t: T, listingId: Id<'listings'>, ms: number) =>
  t.run((ctx) => ctx.db.patch(listingId, { lastScrapedAt: Date.now() - ms }))

const credits = (t: T, userId: Id<'users'>) =>
  t.run(async (ctx) => (await ctx.db.get(userId))!.credits)
const ledgerKinds = (t: T, userId: Id<'users'>) =>
  t.run(async (ctx) =>
    (
      await ctx.db
        .query('creditLedger')
        .withIndex('by_user', (q) => q.eq('userId', userId))
        .collect()
    ).map((r) => [r.kind, r.delta] as const),
  )

describe('re-checks', () => {
  it('a re-check of a fresh listing charges nothing and does not scrape', async () => {
    const { t, listingId } = await setup()
    const { userId, favoriteId } = await watcher(t, listingId)
    const fetchMock = stubFirecrawl()

    await t.action(internal.recheck.recheckListing, { listingId, favoriteIds: [favoriteId] })
    expect(await credits(t, userId)).toBe(WELCOME_CREDITS)
    expect(fetchMock).not.toHaveBeenCalled()
    const fav = await t.run((ctx) => ctx.db.get(favoriteId))
    expect(fav!.lastCheckedAt).toBeDefined()
    expect(fav!.nextCheckAt! - Date.now()).toBeGreaterThan(23 * 60 * 60 * 1000)
  })

  it.each([
    ['6h', 4],
    ['12h', 7],
    ['24h', 13],
  ] as const)(
    'a %s re-check scrapes a listing %ih old, though the site still counts it fresh',
    async (frequency, hours) => {
      const { t, listingId } = await setup()
      const { userId, favoriteId } = await watcher(t, listingId, 'auth-1', frequency)
      await ageListing(t, listingId, hours * HOUR)
      const fetchMock = stubFirecrawl()

      await t.action(internal.recheck.recheckListing, { listingId, favoriteIds: [favoriteId] })
      expect(await credits(t, userId)).toBe(WELCOME_CREDITS - RECHECK_COST[frequency])
      expect(fetchMock).toHaveBeenCalledTimes(1)
    },
  )

  it('a 6h re-check reuses a scrape from 2h ago', async () => {
    const { t, listingId } = await setup()
    const { userId, favoriteId } = await watcher(t, listingId, 'auth-1', '6h')
    await ageListing(t, listingId, 2 * HOUR)
    const fetchMock = stubFirecrawl()

    await t.action(internal.recheck.recheckListing, { listingId, favoriteIds: [favoriteId] })
    expect(await credits(t, userId)).toBe(WELCOME_CREDITS)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(['6h', '12h', '24h', '72h', '7d'] as const)(
    'a due re-check at %s charges its price and scrapes',
    async (frequency) => {
      const { t, listingId } = await setup()
      const { userId, favoriteId } = await watcher(t, listingId, 'auth-1', frequency)
      await ageListing(t, listingId, 2 * DAY)
      const fetchMock = stubFirecrawl()

      await t.action(internal.recheck.recheckListing, { listingId, favoriteIds: [favoriteId] })
      expect(await credits(t, userId)).toBe(WELCOME_CREDITS - RECHECK_COST[frequency])
      expect(fetchMock).toHaveBeenCalledTimes(1)
    },
  )

  it('charges only the first watcher; the others find the listing fresh', async () => {
    const { t, listingId } = await setup()
    const a = await watcher(t, listingId, 'auth-1')
    const b = await watcher(t, listingId, 'auth-2')
    await ageListing(t, listingId, 2 * DAY)
    const fetchMock = stubFirecrawl()

    await t.action(internal.recheck.recheckListing, {
      listingId,
      favoriteIds: [a.favoriteId, b.favoriteId],
    })
    expect(await credits(t, a.userId)).toBe(WELCOME_CREDITS - RECHECK_COST['24h'])
    expect(await credits(t, b.userId)).toBe(WELCOME_CREDITS)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('refunds a re-check whose scrape failed', async () => {
    const { t, listingId } = await setup()
    const { userId, favoriteId } = await watcher(t, listingId)
    await ageListing(t, listingId, 2 * DAY)
    stubFirecrawl(500)

    await t.action(internal.recheck.recheckListing, { listingId, favoriteIds: [favoriteId] })
    expect(await credits(t, userId)).toBe(WELCOME_CREDITS)
    expect(await ledgerKinds(t, userId)).toEqual([
      ['welcome', WELCOME_CREDITS],
      ['recheck', -RECHECK_COST['24h']],
      ['refund', RECHECK_COST['24h']],
    ])
  })

  it('an empty balance pauses the favorite and creates a low_credits notification', async () => {
    const { t, listingId } = await setup()
    const { userId, as, favoriteId } = await watcher(t, listingId)
    await t.run((ctx) => ctx.db.patch(userId, { credits: 0 }))
    await ageListing(t, listingId, 2 * DAY)
    const fetchMock = stubFirecrawl()

    await t.action(internal.recheck.recheckListing, { listingId, favoriteIds: [favoriteId] })
    expect(fetchMock).not.toHaveBeenCalled()
    const fav = await t.run((ctx) => ctx.db.get(favoriteId))
    expect(fav).toMatchObject({ paused: true, pausedReason: 'low_credits' })
    expect(fav!.nextCheckAt).toBeUndefined()
    const feed = await as.query(api.dashboard.feed, {
      paginationOpts: { numItems: 10, cursor: null },
    })
    expect(feed.page.map((n) => n.kind)).toEqual(['low_credits'])

    // Picking a frequency resumes it.
    await as.mutation(api.favorites.setFrequency, { listingId, checkFrequency: '24h' })
    expect(await t.run((ctx) => ctx.db.get(favoriteId))).toMatchObject({ paused: false })
  })

  it('takes due favorites once, grouped by listing, and leaves the rest', async () => {
    const { t, listingId } = await setup()
    const a = await watcher(t, listingId, 'auth-1')
    const b = await watcher(t, listingId, 'auth-2')
    // A favorite on "none" and a paused one are never due.
    const c = await watcher(t, listingId, 'auth-3', 'none')
    await t.run((ctx) => ctx.db.patch(c.favoriteId, { nextCheckAt: undefined }))

    const groups = await t.mutation(internal.recheck.takeDue, {})
    expect(groups).toEqual([{ listingId, favoriteIds: [a.favoriteId, b.favoriteId] }])
    expect(await t.mutation(internal.recheck.takeDue, {})).toEqual([])
  })
})

describe('change notifications', () => {
  it('a price drop on a favorited listing notifies each watcher', async () => {
    const { t, listingId } = await setup()
    const a = await watcher(t, listingId, 'auth-1')
    const b = await watcher(t, listingId, 'auth-2')
    const other = await signedIn(t, 'auth-3') // not watching

    const price = listingData().price
    await t.mutation(internal.listings.store.saveDetail, {
      url: URL_1,
      data: listingData({ price: { ...price, amount: price.amount! - 1_000_000 } }),
    })
    for (const as of [a.as, b.as]) {
      const feed = await as.query(api.dashboard.feed, {
        paginationOpts: { numItems: 10, cursor: null },
      })
      expect(feed.page.map((n) => n.kind)).toEqual(['price_drop'])
      expect(feed.page[0].listingId).toBe(listingId)
    }
    const none = await other.as.query(api.dashboard.feed, {
      paginationOpts: { numItems: 10, cursor: null },
    })
    expect(none.page).toEqual([])

    const stats = await a.as.query(api.dashboard.stats, {})
    expect(stats).toMatchObject({ watching: 1, priceDropsThisWeek: 1, gone: 0 })
  })

  it('a sold listing notifies, and the emailed kinds wait for the digest', async () => {
    const { t, listingId } = await setup()
    const { as } = await watcher(t, listingId)
    await t.mutation(internal.listings.store.saveDetail, {
      url: URL_1,
      data: listingData({ status: 'sold' }),
    })
    const rows = await t.run((ctx) => ctx.db.query('notifications').collect())
    expect(rows).toHaveLength(1)
    // Default settings: sold/let is emailed (daily digest) and shown in the app.
    expect(rows[0]).toMatchObject({ kind: 'status_change', showInApp: true, email: 'pending' })
    expect((await as.query(api.dashboard.stats, {})).gone).toBe(1)
  })

  it('a taken-down listing shows in the app but is not emailed by default', async () => {
    const { t, listingId } = await setup()
    await watcher(t, listingId)
    await t.mutation(internal.listings.store.saveDetail, {
      url: URL_1,
      data: listingData({ status: 'removed' }),
    })
    const rows = await t.run((ctx) => ctx.db.query('notifications').collect())
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ kind: 'removed', showInApp: true, email: 'none' })
  })

  it('notifies every watcher of a listing with more than one batch of them', async () => {
    const { t, listingId } = await setup()
    const WATCHERS = WATCHER_BATCH * 2 + 5
    await t.run(async (ctx) => {
      for (let i = 0; i < WATCHERS; i++) {
        const userId = await ctx.db.insert('users', {
          authId: `bulk-${i}`,
          email: `bulk-${i}@example.com`,
          role: 'user',
          credits: 0,
          createdAt: 0,
          conversationCount: 0,
        })
        await ctx.db.insert('favorites', {
          userId,
          listingId,
          checkFrequency: '24h',
          paused: false,
          createdAt: 0,
        })
      }
    })
    vi.useFakeTimers()
    const price = listingData().price
    await t.mutation(internal.listings.store.saveDetail, {
      url: URL_1,
      data: listingData({ price: { ...price, amount: price.amount! - 1_000_000 } }),
    })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    vi.useRealTimers()
    const rows = await t.run((ctx) => ctx.db.query('notifications').collect())
    expect(rows.filter((n) => n.kind === 'price_drop')).toHaveLength(WATCHERS)
    expect(new Set(rows.map((n) => n.userId)).size).toBe(WATCHERS)
  })

  it('counts this week’s price drops however many other notifications there are', async () => {
    const t = newTest()
    const { userId, as } = await signedIn(t)
    await t.run(async (ctx) => {
      const n = (kind: 'status_change' | 'price_drop') =>
        ctx.db.insert('notifications', {
          userId,
          audience: 'user',
          kind,
          title: kind,
          body: '',
          showInApp: true,
          email: 'none',
        })
      for (let i = 0; i < 1_000; i++) await n('status_change')
      await n('price_drop')
    })
    expect((await as.query(api.dashboard.stats, {})).priceDropsThisWeek).toBe(1)
  })

  it('opening the dashboard marks every unread notification read, past one batch', async () => {
    vi.useFakeTimers()
    const t = newTest()
    const { userId, as } = await signedIn(t)
    await t.run(async (ctx) => {
      for (let i = 0; i < 501; i++) {
        await ctx.db.insert('notifications', {
          userId,
          audience: 'user',
          kind: 'price_drop',
          title: 't',
          body: '',
          showInApp: true,
          email: 'none',
        })
      }
    })
    await as.mutation(api.dashboard.markAllRead, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    vi.useRealTimers()
    const unread = await t.run(async (ctx) =>
      (await ctx.db.query('notifications').collect()).filter((n) => n.readAt === undefined),
    )
    expect(unread).toEqual([])
  })
})
