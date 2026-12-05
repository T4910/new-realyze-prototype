import { describe, expect, it } from 'vite-plus/test'
import { api, internal } from './_generated/api'
import { listingData } from './listings/fixtures'
import { freshnessOf } from './shared/freshness'
import { PROVIDER_PRICE_PER_PAGE_USD } from './shared/pricing'
import { newTest, signedIn } from './test.setup'

const HOUR = 60 * 60 * 1000
type T = ReturnType<typeof newTest>

async function admin(t: T) {
  const { userId, as } = await signedIn(t, 'admin')
  await t.run((ctx) => ctx.db.patch(userId, { role: 'admin' }))
  return as
}

async function site(t: T, host: string) {
  return await t.run(async (ctx) => {
    const s = await ctx.db
      .query('siteConfigs')
      .withIndex('by_host', (q) => q.eq('host', host))
      .unique()
    return s!._id
  })
}

describe('admin access', () => {
  it('every admin query and mutation throws for a non-admin user', async () => {
    const t = newTest()
    await t.mutation(internal.siteConfigs.seedSites, {})
    const siteId = await site(t, 'propertypro.ng')
    const save = (n: number) =>
      t.mutation(internal.listings.store.saveDetail, {
        url: `https://propertypro.ng/property/${n}`,
        data: listingData(),
      })
    const [a, b] = [(await save(1)).listingId, (await save(2)).listingId]
    const pairId = await t.run((ctx) =>
      ctx.db.insert('listingDuplicates', {
        listingA: a < b ? a : b,
        listingB: a < b ? b : a,
        score: 0.9,
        reasons: [],
        status: 'suggested',
        yes: 0,
        no: 0,
      }),
    )
    const { as: user } = await signedIn(t, 'plain')
    const anon = t

    const calls: [string, (c: typeof user) => Promise<unknown>][] = [
      ['sites', (c) => c.query(api.admin.sites, {})],
      ['recentJobs', (c) => c.query(api.admin.recentJobs, {})],
      ['duplicatePairs', (c) => c.query(api.admin.duplicatePairs, { status: 'suggested' })],
      ['storage', (c) => c.query(api.admin.storage, {})],
      ['scrapingSpend', (c) => c.query(api.admin.scrapingSpend, {})],
      ['updateSite', (c) => c.mutation(api.admin.updateSite, { siteId, enabled: false })],
      [
        'adminDecide',
        (c) => c.mutation(api.duplicates.adminDecide, { pairId, status: 'rejected' }),
      ],
    ]
    for (const [name, call] of calls) {
      await expect(call(user), `${name} as a user`).rejects.toThrow(/Admins only/)
      await expect(call(anon as never), `${name} signed out`).rejects.toThrow(/Sign in required/)
    }
    // Nothing changed.
    const s = await t.run((ctx) => ctx.db.get(siteId))
    expect(s?.enabled).toBe(true)
    const pair = await t.run((ctx) => ctx.db.get(pairId))
    expect(pair?.status).toBe('suggested')

    const as = await admin(t)
    await expect(as.query(api.admin.sites, {})).resolves.toBeInstanceOf(Array)
  })
})

describe('site edits', () => {
  it('a TTL set on the admin page is what the listing page and freshness use', async () => {
    const t = newTest()
    await t.mutation(internal.siteConfigs.seedSites, {})
    const as = await admin(t)
    const siteId = await site(t, 'propertypro.ng')
    const { listingId } = await t.mutation(internal.listings.store.saveDetail, {
      url: 'https://propertypro.ng/property/1',
      data: listingData(),
    })
    const scrapedAt = Date.now() - 2 * HOUR

    await t.run((ctx) => ctx.db.patch(listingId, { lastScrapedAt: scrapedAt }))
    const before = await t.query(api.listings.queries.page, { id: listingId })
    expect(freshnessOf(scrapedAt, Date.now(), before!.ttls)).toBe('fresh')

    await as.mutation(api.admin.updateSite, { siteId, listingTtlMs: HOUR })
    const after = await t.query(api.listings.queries.page, { id: listingId })
    expect(after!.ttls.listingTtlMs).toBe(HOUR)
    expect(freshnessOf(scrapedAt, Date.now(), after!.ttls)).toBe('aging')

    const row = (await as.query(api.admin.sites, {})).find((s) => s._id === siteId)!
    expect(row.ttls.listingTtlMs).toBe(HOUR)
    expect(row.custom.listingTtlMs).toBe(true)

    // null goes back to the default.
    await as.mutation(api.admin.updateSite, { siteId, listingTtlMs: null })
    const reset = await t.query(api.listings.queries.page, { id: listingId })
    expect(freshnessOf(scrapedAt, Date.now(), reset!.ttls)).toBe('fresh')
  })

  it('rejects windows under 15 minutes and a hard limit under the listing window', async () => {
    const t = newTest()
    await t.mutation(internal.siteConfigs.seedSites, {})
    const as = await admin(t)
    const siteId = await site(t, 'propertypro.ng')
    await expect(
      as.mutation(api.admin.updateSite, { siteId, searchTtlMs: 60_000 }),
    ).rejects.toThrow(/15 minutes/)
    await expect(
      as.mutation(api.admin.updateSite, {
        siteId,
        listingTtlMs: 48 * HOUR,
        hardLimitMs: 24 * HOUR,
      }),
    ).rejects.toThrow(/hard limit/)
  })

  it('resetting the fallback clears it and any back-off', async () => {
    const t = newTest()
    await t.mutation(internal.siteConfigs.seedSites, {})
    const as = await admin(t)
    const siteId = await site(t, 'propertypro.ng')
    await t.run((ctx) =>
      ctx.db.patch(siteId, {
        useFallback: true,
        consecutiveFailures: 6,
        backoffUntil: Date.now() + HOUR,
      }),
    )
    await as.mutation(api.admin.updateSite, { siteId, resetFallback: true })
    const s = await t.run((ctx) => ctx.db.get(siteId))
    expect(s).toMatchObject({ useFallback: false, consecutiveFailures: 0 })
    expect(s?.backoffUntil).toBeUndefined()
  })
})

describe('scraping health and spend', () => {
  it('success rates and spend come from logged attempts; user-key pages cost us nothing', async () => {
    const t = newTest()
    await t.mutation(internal.siteConfigs.seedSites, {})
    const as = await admin(t)
    const record = (
      outcome: 'success' | 'blocked' | 'failure',
      payer: 'system' | 'user_key' = 'system',
    ) =>
      t.mutation(internal.siteConfigs.recordOutcome, {
        host: 'propertypro.ng',
        provider: 'firecrawl',
        outcome,
        payer,
      })
    await record('success')
    await record('success')
    await record('failure')
    await record('success', 'user_key')

    const row = (await as.query(api.admin.sites, {})).find((s) => s.host === 'propertypro.ng')!
    expect(row.attempts24h).toBe(4)
    expect(row.rate24h).toBeCloseTo(0.75)
    expect(row.rate7d).toBeCloseTo(0.75)

    const spend = await as.query(api.admin.scrapingSpend, {})
    const firecrawl = spend.rows.find((r) => r.provider === 'firecrawl')!
    expect(firecrawl.pages).toBe(2)
    expect(firecrawl.usd).toBeCloseTo(2 * PROVIDER_PRICE_PER_PAGE_USD.firecrawl)
    expect(spend.totalUsd).toBeCloseTo(firecrawl.usd)
  })

  it('lists failed jobs first', async () => {
    const t = newTest()
    const as = await admin(t)
    await t.run(async (ctx) => {
      const job = (key: string, status: 'failed' | 'succeeded') =>
        ctx.db.insert('scrapeJobs', {
          key,
          kind: 'listing',
          url: `https://propertypro.ng/${key}`,
          siteHost: 'propertypro.ng',
          status,
          attempts: 1,
          payer: 'system',
          finishedAt: Date.now(),
        })
      await job('ok-1', 'succeeded')
      await job('bad', 'failed')
      await job('ok-2', 'succeeded')
    })
    const jobs = await as.query(api.admin.recentJobs, {})
    expect(jobs.map((j) => j.status)).toEqual(['failed', 'succeeded', 'succeeded'])
  })

  it('a job that just finished is listed even behind many newer-created ones', async () => {
    const t = newTest()
    const as = await admin(t)
    const now = Date.now()
    await t.run(async (ctx) => {
      const job = (key: string, updatedAt: number) =>
        ctx.db.insert('scrapeJobs', {
          key,
          kind: 'listing',
          url: `https://propertypro.ng/${key}`,
          siteHost: 'propertypro.ng',
          status: 'succeeded',
          attempts: 1,
          payer: 'system',
          finishedAt: updatedAt,
          updatedAt,
        })
      await job('old-but-just-ran', now)
      for (let i = 0; i < 35; i++) await job(`newer-${i}`, now - HOUR - i)
    })
    const jobs = await as.query(api.admin.recentJobs, {})
    expect(jobs[0].url).toBe('https://propertypro.ng/old-but-just-ran')
  })

  it('shows unread admin alerts until one is dismissed', async () => {
    const t = newTest()
    const as = await admin(t)
    const alertId = await t.run((ctx) =>
      ctx.db.insert('notifications', {
        audience: 'admin',
        kind: 'admin_alert',
        title: 'Raw page storage is still over 80%',
        body: 'Raise the budget.',
        showInApp: true,
        email: 'none',
      }),
    )
    expect((await as.query(api.admin.alerts, {})).map((a) => a._id)).toEqual([alertId])
    const { as: user } = await signedIn(t, 'plain')
    await expect(user.query(api.admin.alerts, {})).rejects.toThrow()
    await expect(user.mutation(api.admin.dismissAlert, { alertId })).rejects.toThrow()

    await as.mutation(api.admin.dismissAlert, { alertId })
    expect(await as.query(api.admin.alerts, {})).toEqual([])
  })
})
