import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { internal } from '../_generated/api'
import { listingData } from '../listings/fixtures'
import { newTest } from '../test.setup'
import {
  JOB_MAX_ATTEMPTS,
  SITE_FAILURES_BEFORE_BACKOFF,
  jobRetryDelayMs,
  siteBackoffMs,
} from './backoff'

// The model call is the only part replaced; scraping, storage and saving run for real.
vi.mock('../listings/extract', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../listings/extract')>()
  return { ...actual, extractListing: vi.fn(async () => listingData()) }
})

const URL_1 = 'https://propertypro.ng/property/1'
const PAGE = `# Listing\n\n${'A spacious flat with a pool and gym. '.repeat(20)}`

const savedAnthropicKey = process.env.ANTHROPIC_API_KEY
beforeEach(() => {
  process.env.FIRECRAWL_API_KEY = 'fc-test'
  process.env.ANTHROPIC_API_KEY = 'sk-test'
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  delete process.env.FIRECRAWL_API_KEY
  if (savedAnthropicKey === undefined) delete process.env.ANTHROPIC_API_KEY
  else process.env.ANTHROPIC_API_KEY = savedAnthropicKey
})

/** Firecrawl answers each call with the next page status (500 = provider error, 404 = gone). */
function stubFirecrawl(statuses: number[]) {
  const fetchMock = vi.fn(async () => {
    const statusCode = statuses.shift() ?? 200
    return new Response(
      JSON.stringify({ success: true, data: { markdown: PAGE, metadata: { statusCode } } }),
    )
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

async function seeded() {
  const t = newTest()
  await t.mutation(internal.siteConfigs.seedSites, {})
  return t
}

const jobs = (t: ReturnType<typeof newTest>) => t.run((ctx) => ctx.db.query('scrapeJobs').collect())

async function patchSite(t: ReturnType<typeof newTest>, host: string, patch: object) {
  await t.run(async (ctx) => {
    const site = await ctx.db
      .query('siteConfigs')
      .withIndex('by_host', (q) => q.eq('host', host))
      .unique()
    await ctx.db.patch(site!._id, patch)
  })
}

/** Runs the retries due within `ms` (plus a second of slack for the clock moving during the test). */
async function runDue(t: ReturnType<typeof newTest>, ms: number) {
  vi.advanceTimersByTime(ms + 1000)
  await t.finishInProgressScheduledFunctions()
}

/** Whole seconds, so a millisecond of clock movement doesn't matter. */
const secs = (ms: number) => Math.round(ms / 1000)

const listingClaim = (url: string) => ({ kind: 'listing', url, payer: 'system' }) as const

describe('scrape jobs', () => {
  it('two concurrent requests for one URL produce one job', async () => {
    const t = await seeded()
    const [a, b] = await Promise.all([
      t.mutation(internal.scraping.jobs.claim, listingClaim(URL_1)),
      // Same listing once normalised: tracking parameter, www and a trailing slash.
      t.mutation(
        internal.scraping.jobs.claim,
        listingClaim('https://www.propertypro.ng/property/1/?utm_source=x'),
      ),
    ])
    expect([a.status, b.status].sort()).toEqual(['claimed', 'joined'])
    const rows = await jobs(t)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ key: URL_1, status: 'running', attempts: 1 })
    expect(a.status !== 'skipped' && b.status !== 'skipped' && a.jobId === b.jobId).toBe(true)
  })

  it('a second request waits for the running job and shares its result', async () => {
    const t = await seeded()
    const fetchMock = stubFirecrawl([200])
    const first = await t.mutation(internal.scraping.jobs.claim, listingClaim(URL_1))
    if (first.status !== 'claimed') throw new Error('expected a claim')

    const waiting = t.action(internal.scraping.jobs.requestListing, { url: URL_1 })
    const { listingId } = await t.mutation(internal.listings.store.saveDetail, {
      url: URL_1,
      data: listingData(),
    })
    await t.mutation(internal.scraping.jobs.complete, {
      jobId: first.jobId,
      run: first.run,
      attempt: first.attempt,
      result: { ok: true, listingId, changed: true },
    })
    expect(await waiting).toEqual({ ok: true, listingId, created: false, changed: true })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('a retry left over from an earlier run never starts a later run of the same job', async () => {
    const t = await seeded()
    const fail = {
      ok: false as const,
      error: { kind: 'provider_error', message: 'x', configuration: false },
    }
    // Run 0 fails its first attempt and queues a retry.
    const a = await t.mutation(internal.scraping.jobs.claim, listingClaim(URL_1))
    if (a.status !== 'claimed') throw new Error('expected a claim')
    await t.mutation(internal.scraping.jobs.complete, {
      jobId: a.jobId,
      run: a.run,
      attempt: a.attempt,
      result: fail,
    })
    // A request runs the queued job straight away and it finishes (a page that is gone).
    const b = await t.mutation(internal.scraping.jobs.claim, listingClaim(URL_1))
    if (b.status !== 'claimed') throw new Error('expected a claim')
    await t.mutation(internal.scraping.jobs.complete, {
      jobId: b.jobId,
      run: b.run,
      attempt: b.attempt,
      result: { ok: false, error: { kind: 'not_found', message: 'gone', configuration: false } },
    })
    // Run 1 starts, fails attempt 1 and queues its own retry.
    const c = await t.mutation(internal.scraping.jobs.claim, listingClaim(URL_1))
    if (c.status !== 'claimed') throw new Error('expected a claim')
    expect(c.run).toBe(a.run + 1)
    await t.mutation(internal.scraping.jobs.complete, {
      jobId: c.jobId,
      run: c.run,
      attempt: c.attempt,
      result: fail,
    })
    // Run 0's old timer fires: it must not start run 1 early.
    expect(
      await t.mutation(internal.scraping.jobs.startRetry, {
        jobId: a.jobId,
        run: a.run,
        after: a.attempt,
      }),
    ).toBeNull()
    expect((await jobs(t))[0]).toMatchObject({ status: 'queued', run: c.run, attempts: 1 })
  })

  it('reuses the row for a URL once its job has finished', async () => {
    const t = await seeded()
    stubFirecrawl([200, 200])
    expect(await t.action(internal.scraping.jobs.requestListing, { url: URL_1 })).toMatchObject({
      ok: true,
    })
    expect(await t.action(internal.scraping.jobs.requestListing, { url: URL_1 })).toMatchObject({
      ok: true,
    })
    const rows = await jobs(t)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ status: 'succeeded', attempts: 1, changed: false })
    expect(rows[0].listingId).toBeDefined()
  })

  it('retries a failed job with a growing delay, then gives up', async () => {
    vi.useFakeTimers()
    const t = await seeded()
    const fetchMock = stubFirecrawl([500, 500, 500, 500, 500])

    const start = Date.now()
    const res = await t.action(internal.scraping.jobs.requestListing, { url: URL_1 })
    expect(res).toMatchObject({ ok: false, error: { kind: 'provider_error' } })
    let [job] = await jobs(t)
    expect(job).toMatchObject({ status: 'queued', attempts: 1 })
    const delays = [secs(job.nextAttemptAt! - start)]
    for (let attempt = 2; attempt <= JOB_MAX_ATTEMPTS; attempt++) {
      await runDue(t, delays.at(-1)! * 1000)
      ;[job] = await jobs(t)
      expect(job.attempts).toBe(attempt)
      if (attempt < JOB_MAX_ATTEMPTS) {
        expect(job.status).toBe('queued')
        delays.push(secs(job.nextAttemptAt! - Date.now()))
      }
    }
    expect(job).toMatchObject({ status: 'failed', error: { kind: 'provider_error' } })
    expect(fetchMock).toHaveBeenCalledTimes(JOB_MAX_ATTEMPTS)
    // Each wait doubles.
    expect(delays).toEqual([30, 60, 120])
    expect(delays.map((d) => d * 1000)).toEqual([1, 2, 3].map(jobRetryDelayMs))
  })

  it('does not retry a page that is gone', async () => {
    const t = await seeded()
    stubFirecrawl([404])
    const res = await t.action(internal.scraping.jobs.requestListing, { url: URL_1 })
    expect(res).toMatchObject({ ok: false, error: { kind: 'not_found' } })
    const [job] = await jobs(t)
    expect(job).toMatchObject({ status: 'failed', attempts: 1 })
  })

  it('a request runs a job waiting on its retry straight away', async () => {
    vi.useFakeTimers()
    const t = await seeded()
    const fetchMock = stubFirecrawl([500, 200])
    await t.action(internal.scraping.jobs.requestListing, { url: URL_1 })
    expect((await jobs(t))[0].status).toBe('queued')

    expect(await t.action(internal.scraping.jobs.requestListing, { url: URL_1 })).toMatchObject({
      ok: true,
    })
    // The retry scheduled by the first failure finds the job done and does nothing.
    await runDue(t, jobRetryDelayMs(1))
    const [job] = await jobs(t)
    expect(job).toMatchObject({ status: 'succeeded', attempts: 2 })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})

describe('site back-off', () => {
  it('puts a site in back-off after repeated failures, and a success ends it', async () => {
    const t = await seeded()
    const host = 'propertypro.ng'
    for (let i = 0; i < SITE_FAILURES_BEFORE_BACKOFF - 1; i++) {
      await t.mutation(internal.siteConfigs.recordOutcome, {
        host,
        provider: 'firecrawl',
        outcome: 'failure',
      })
    }
    const site = () => t.query(internal.siteConfigs.getByHost, { host })
    expect((await site())?.backoffUntil).toBeUndefined()

    const before = Date.now()
    await t.mutation(internal.siteConfigs.recordOutcome, {
      host,
      provider: 'firecrawl',
      outcome: 'failure',
    })
    const until = (await site())!.backoffUntil!
    expect(until - before).toBeGreaterThanOrEqual(siteBackoffMs(SITE_FAILURES_BEFORE_BACKOFF))

    // Each further failure doubles the pause.
    expect(siteBackoffMs(SITE_FAILURES_BEFORE_BACKOFF + 1)).toBe(
      2 * siteBackoffMs(SITE_FAILURES_BEFORE_BACKOFF),
    )

    await t.mutation(internal.siteConfigs.recordOutcome, {
      host,
      provider: 'firecrawl',
      outcome: 'success',
    })
    expect((await site())?.consecutiveFailures).toBe(0)
    expect((await site())?.backoffUntil).toBeUndefined()
  })

  it('skips a site in back-off without scraping or creating a job', async () => {
    const t = await seeded()
    await patchSite(t, 'propertypro.ng', { backoffUntil: Date.now() + 60_000 })
    const fetchMock = stubFirecrawl([200])
    const res = await t.action(internal.scraping.jobs.requestListing, { url: URL_1 })
    expect(res).toMatchObject({ ok: false, error: { kind: 'site_backoff' } })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(await jobs(t)).toHaveLength(0)
  })

  it('fails a scheduled retry when its site has gone into back-off', async () => {
    vi.useFakeTimers()
    const t = await seeded()
    const fetchMock = stubFirecrawl([500])
    await t.action(internal.scraping.jobs.requestListing, { url: URL_1 })
    await patchSite(t, 'propertypro.ng', { backoffUntil: Date.now() + 60 * 60_000 })

    await runDue(t, jobRetryDelayMs(1))
    const [job] = await jobs(t)
    expect(job).toMatchObject({ status: 'failed', attempts: 1, error: { kind: 'site_backoff' } })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('fetchPage refuses a site in back-off', async () => {
    const t = await seeded()
    await patchSite(t, 'propertypro.ng', { backoffUntil: Date.now() + 60_000 })
    const fetchMock = stubFirecrawl([200])
    const res = await t.action(internal.scraping.actions.fetchPageInternal, { url: URL_1 })
    expect(res).toMatchObject({ ok: false, error: { kind: 'site_backoff' } })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
