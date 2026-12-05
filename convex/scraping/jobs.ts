import { v } from 'convex/values'
import { internal } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import { internalAction, internalMutation, internalQuery } from '../_generated/server'
import type { ActionCtx } from '../_generated/server'
import { runScrapeListing, runScrapeSearchPage } from '../listings/pipeline'
import { onceKey } from '../listings/extract'
import { loadAiKey } from '../credentials'
import type {
  PipelineError,
  ScrapeListingResult,
  ScrapeSearchPageResult,
} from '../listings/pipeline'
import { searchParamsKey } from '../shared/searchParams'
import type { SearchParams } from '../shared/searchParams'
import { hostOf, normalizeListingUrl } from '../shared/url'
import { vSearchParams } from '../validators'
import type { ScrapeProvider } from '../validators'
import {
  JOB_MAX_ATTEMPTS,
  JOB_POLL_MS,
  JOB_STALE_MS,
  JOB_WAIT_MS,
  jobRetryDelayMs,
} from './backoff'

/**
 * Scrape jobs: one row per URL (or per search page), so a URL never has two
 * scrapes in flight.
 *
 * - A request for a URL whose job is running waits for that job instead of
 *   starting another. A request for a job waiting on a retry runs it now.
 * - A failure that may pass (timeout, rate limit, provider error, a block)
 *   is retried in the background with exponential back-off, up to
 *   JOB_MAX_ATTEMPTS attempts. Configuration problems, pages that are gone
 *   and sites in back-off are not retried.
 * - Retries only run on our keys: a user's own key is never stored on the job.
 */

type UserKey = { provider: ScrapeProvider; apiKey: string; zone?: string }

export type JobOptions = { requestedBy?: Id<'users'>; userKey?: UserKey }

/** The job key: the normalised listing URL, or `search:<siteHost>:<paramsKey>`. */
export function jobKey(
  req: { kind: 'listing'; url: string } | { kind: 'search'; url: string; params: SearchParams },
) {
  if (req.kind === 'listing') return normalizeListingUrl(req.url)
  return `search:${hostOf(req.url)}:${searchParamsKey(req.params)}`
}

const NOT_RETRIED = new Set(['not_found', 'site_backoff', 'extraction_not_configured'])

export function isRetryable(error: PipelineError) {
  return !error.configuration && !NOT_RETRIED.has(error.kind)
}

const vPipelineError = v.object({
  kind: v.string(),
  message: v.string(),
  configuration: v.boolean(),
})

const vJobResult = v.union(
  v.object({
    ok: v.literal(true),
    listingId: v.optional(v.id('listings')),
    searchPageId: v.optional(v.id('searchPages')),
    changed: v.optional(v.boolean()),
  }),
  v.object({ ok: v.literal(false), error: vPipelineError }),
)

export type JobClaim =
  | { status: 'skipped'; error: PipelineError }
  | { status: 'joined'; jobId: Id<'scrapeJobs'> }
  | { status: 'claimed'; jobId: Id<'scrapeJobs'>; attempt: number; run: number }

/**
 * Claims the job for a URL, or joins the one already running. Runs in one
 * transaction, so two concurrent requests for a URL produce one job.
 */
export const claim = internalMutation({
  args: {
    kind: v.union(v.literal('listing'), v.literal('search')),
    url: v.string(),
    searchParams: v.optional(vSearchParams),
    payer: v.union(v.literal('system'), v.literal('user_key')),
    requestedBy: v.optional(v.id('users')),
  },
  handler: async (ctx, args): Promise<JobClaim> => {
    let key: string
    let siteHost: string
    try {
      siteHost = hostOf(args.url)
      key =
        args.kind === 'search'
          ? jobKey({ kind: 'search', url: args.url, params: args.searchParams ?? {} })
          : jobKey({ kind: 'listing', url: args.url })
    } catch {
      return skipped('provider_error', `not a valid URL: ${args.url.slice(0, 200)}`)
    }

    const site = await ctx.db
      .query('siteConfigs')
      .withIndex('by_host', (q) => q.eq('host', siteHost))
      .unique()
    if (!site || !site.enabled) return skipped('blocked', `${siteHost} is not an enabled site`)
    const now = Date.now()
    if (site.backoffUntil && site.backoffUntil > now) {
      return skipped('site_backoff', `${siteHost} is paused after repeated failures`)
    }

    const job = await ctx.db
      .query('scrapeJobs')
      .withIndex('by_key', (q) => q.eq('key', key))
      .unique()
    if (job?.status === 'running' && now - (job.startedAt ?? 0) < JOB_STALE_MS) {
      return { status: 'joined', jobId: job._id }
    }

    const fields = {
      kind: args.kind,
      url: args.url,
      siteHost,
      status: 'running' as const,
      payer: args.payer,
      requestedBy: args.requestedBy,
      searchParams: args.searchParams,
      startedAt: now,
      updatedAt: now,
      nextAttemptAt: undefined,
      finishedAt: undefined,
      error: undefined,
    }
    if (job) {
      // A job waiting on a retry (or abandoned) is run now and keeps its attempt count;
      // a finished one starts a new run of attempts.
      const finished = job.status === 'succeeded' || job.status === 'failed'
      const attempt = finished ? 1 : job.attempts + 1
      const run = (job.run ?? 0) + (finished ? 1 : 0)
      await ctx.db.patch(job._id, { ...fields, attempts: attempt, run })
      return { status: 'claimed', jobId: job._id, attempt, run }
    }
    const jobId = await ctx.db.insert('scrapeJobs', { key, ...fields, attempts: 1, run: 0 })
    return { status: 'claimed', jobId, attempt: 1, run: 0 }
  },
})

function skipped(kind: string, message: string): JobClaim {
  return { status: 'skipped', error: { kind, message, configuration: false } }
}

/**
 * Records the result of one attempt. A retryable failure puts the job back in
 * the queue and schedules the next attempt. Ignored if another request has
 * taken the job over since this attempt started.
 */
export const complete = internalMutation({
  args: { jobId: v.id('scrapeJobs'), run: v.number(), attempt: v.number(), result: vJobResult },
  handler: async (ctx, { jobId, run, attempt, result }) => {
    const job = await ctx.db.get(jobId)
    if (!job || job.status !== 'running' || (job.run ?? 0) !== run || job.attempts !== attempt) {
      return null
    }
    const now = Date.now()
    if (result.ok) {
      await ctx.db.patch(jobId, {
        status: 'succeeded',
        listingId: result.listingId,
        searchPageId: result.searchPageId,
        changed: result.changed,
        error: undefined,
        finishedAt: now,
        updatedAt: now,
      })
      return null
    }
    const error = { kind: result.error.kind, message: result.error.message.slice(0, 500) }
    if (job.payer === 'system' && attempt < JOB_MAX_ATTEMPTS && isRetryable(result.error)) {
      const delay = jobRetryDelayMs(attempt)
      await ctx.db.patch(jobId, {
        status: 'queued',
        error,
        nextAttemptAt: now + delay,
        updatedAt: now,
      })
      await ctx.scheduler.runAfter(delay, internal.scraping.jobs.retry, {
        jobId,
        run,
        after: attempt,
      })
      return { retryAt: now + delay }
    }
    await ctx.db.patch(jobId, { status: 'failed', error, finishedAt: now, updatedAt: now })
    return null
  },
})

/**
 * Starts a scheduled retry, unless the job has moved on (a request ran it
 * already, or a later run of it started) or its site went into back-off,
 * which fails it.
 */
export const startRetry = internalMutation({
  args: { jobId: v.id('scrapeJobs'), run: v.number(), after: v.number() },
  handler: async (ctx, { jobId, run, after }) => {
    const job = await ctx.db.get(jobId)
    if (!job || job.status !== 'queued' || (job.run ?? 0) !== run || job.attempts !== after) {
      return null
    }
    const site = await ctx.db
      .query('siteConfigs')
      .withIndex('by_host', (q) => q.eq('host', job.siteHost))
      .unique()
    const now = Date.now()
    if (!site || !site.enabled || (site.backoffUntil && site.backoffUntil > now)) {
      await ctx.db.patch(jobId, {
        status: 'failed',
        error: { kind: 'site_backoff', message: `${job.siteHost} is paused; retry skipped` },
        nextAttemptAt: undefined,
        finishedAt: now,
        updatedAt: now,
      })
      return null
    }
    const attempt = job.attempts + 1
    await ctx.db.patch(jobId, {
      status: 'running',
      attempts: attempt,
      startedAt: now,
      updatedAt: now,
      nextAttemptAt: undefined,
    })
    return { ...job, attempts: attempt }
  },
})

export const retry = internalAction({
  args: { jobId: v.id('scrapeJobs'), run: v.number(), after: v.number() },
  handler: async (ctx, args) => {
    const job = await ctx.runMutation(internal.scraping.jobs.startRetry, args)
    if (!job) return
    const result =
      job.kind === 'search'
        ? await runScrapeSearchPage(
            ctx,
            job.url,
            job.searchParams ?? {},
            undefined,
            aiKeyOf(ctx, job.requestedBy),
          )
        : await runScrapeListing(ctx, job.url, undefined, aiKeyOf(ctx, job.requestedBy))
    await ctx.runMutation(internal.scraping.jobs.complete, {
      jobId: job._id,
      run: args.run,
      attempt: job.attempts,
      result: toJobResult(result),
    })
  },
})

export const get = internalQuery({
  args: { jobId: v.id('scrapeJobs') },
  handler: async (ctx, { jobId }) => {
    const job = await ctx.db.get(jobId)
    if (!job) return null
    const page = job.searchPageId ? await ctx.db.get(job.searchPageId) : null
    return { job, listingIds: page?.listingIds ?? [] }
  },
})

function toJobResult(result: ScrapeListingResult | ScrapeSearchPageResult) {
  if (!result.ok) return { ok: false as const, error: result.error }
  if ('listingId' in result) {
    return { ok: true as const, listingId: result.listingId, changed: result.changed }
  }
  return { ok: true as const, searchPageId: result.searchPageId }
}

type Waited =
  | { ok: true; job: Doc<'scrapeJobs'>; listingIds: Id<'listings'>[] }
  | { ok: false; error: PipelineError }

/** Waits for another request's running job to finish. */
async function waitForJob(ctx: ActionCtx, jobId: Id<'scrapeJobs'>): Promise<Waited> {
  const deadline = Date.now() + JOB_WAIT_MS
  for (;;) {
    const found = await ctx.runQuery(internal.scraping.jobs.get, { jobId })
    if (!found) return waitError('provider_error', 'The scrape job disappeared')
    const { job, listingIds } = found
    if (job.status === 'succeeded') return { ok: true, job, listingIds }
    // Queued means the attempt we waited on failed and a retry is scheduled.
    if (job.status === 'failed' || job.status === 'queued') {
      return waitError(job.error?.kind ?? 'provider_error', job.error?.message ?? 'Scrape failed')
    }
    if (Date.now() > deadline) return waitError('timeout', 'Timed out waiting for the scrape')
    await new Promise((resolve) => setTimeout(resolve, JOB_POLL_MS))
  }
}

function waitError(kind: string, message: string): Waited {
  return { ok: false, error: { kind, message, configuration: false } }
}

/** The requesting user's AI key, loaded only if our AI fails to read the page. */
const aiKeyOf = (ctx: ActionCtx, userId: Id<'users'> | undefined) =>
  onceKey(userId ? () => loadAiKey(ctx, userId) : undefined)

const payerOf = (opts: JobOptions) => (opts.userKey ? ('user_key' as const) : ('system' as const))

/** Scrapes a listing details page through its job, or waits for the job already running. */
export async function scrapeListingJob(
  ctx: ActionCtx,
  url: string,
  opts: JobOptions = {},
): Promise<ScrapeListingResult> {
  const claimed: JobClaim = await ctx.runMutation(internal.scraping.jobs.claim, {
    kind: 'listing',
    url,
    payer: payerOf(opts),
    requestedBy: opts.requestedBy,
  })
  if (claimed.status === 'skipped') return { ok: false, error: claimed.error }
  if (claimed.status === 'joined') {
    const waited = await waitForJob(ctx, claimed.jobId)
    if (!waited.ok) return waited
    if (!waited.job.listingId) return { ok: false, error: missingResult() }
    return {
      ok: true,
      listingId: waited.job.listingId,
      created: false,
      changed: waited.job.changed ?? false,
    }
  }
  const result = await runScrapeListing(ctx, url, opts.userKey, aiKeyOf(ctx, opts.requestedBy))
  await ctx.runMutation(internal.scraping.jobs.complete, {
    jobId: claimed.jobId,
    run: claimed.run,
    attempt: claimed.attempt,
    result: toJobResult(result),
  })
  return result
}

/** Scrapes a search results page through its job, or waits for the job already running. */
export async function scrapeSearchPageJob(
  ctx: ActionCtx,
  url: string,
  params: SearchParams,
  opts: JobOptions = {},
): Promise<ScrapeSearchPageResult> {
  const claimed: JobClaim = await ctx.runMutation(internal.scraping.jobs.claim, {
    kind: 'search',
    url,
    searchParams: params,
    payer: payerOf(opts),
    requestedBy: opts.requestedBy,
  })
  if (claimed.status === 'skipped') return { ok: false, error: claimed.error }
  if (claimed.status === 'joined') {
    const waited = await waitForJob(ctx, claimed.jobId)
    if (!waited.ok) return waited
    if (!waited.job.searchPageId) return { ok: false, error: missingResult() }
    return { ok: true, searchPageId: waited.job.searchPageId, listingIds: waited.listingIds }
  }
  const result = await runScrapeSearchPage(
    ctx,
    url,
    params,
    opts.userKey,
    aiKeyOf(ctx, opts.requestedBy),
  )
  await ctx.runMutation(internal.scraping.jobs.complete, {
    jobId: claimed.jobId,
    run: claimed.run,
    attempt: claimed.attempt,
    result: toJobResult(result),
  })
  return result
}

function missingResult(): PipelineError {
  return {
    kind: 'provider_error',
    message: 'The scrape finished without a result',
    configuration: false,
  }
}

/** Scrapes a listing through its job on our keys, for crons and admin tools. */
export const requestListing = internalAction({
  args: { url: v.string(), requestedBy: v.optional(v.id('users')) },
  handler: (ctx, { url, requestedBy }): Promise<ScrapeListingResult> =>
    scrapeListingJob(ctx, url, { requestedBy }),
})

/** Scrapes a search page through its job on our keys, for crons and admin tools. */
export const requestSearchPage = internalAction({
  args: { url: v.string(), params: vSearchParams, requestedBy: v.optional(v.id('users')) },
  handler: (ctx, { url, params, requestedBy }): Promise<ScrapeSearchPageResult> =>
    scrapeSearchPageJob(ctx, url, params, { requestedBy }),
})
