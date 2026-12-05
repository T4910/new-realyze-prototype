import { v } from 'convex/values'
import { internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import { internalAction } from '../_generated/server'
import type { ActionCtx } from '../_generated/server'
import { searchParamsKey } from '../shared/searchParams'
import type { SearchParams } from '../shared/searchParams'
import { hostOf } from '../shared/url'
import { ScrapeError, fetchPage } from '../scraping/fetchPage'
import { vScrapeProvider, vSearchParams } from '../validators'
import type { ScrapeProvider } from '../validators'
import { PROVIDER_INFO } from '../shared/providers'
import {
  ExtractionNotConfigured,
  OurAiDown,
  OwnAiKeyFailed,
  assertExtractionConfigured,
  extractListing,
  extractSearchPage,
} from './extract'
import type { AiKeyLoader } from './extract'

const vUserKey = v.optional(
  v.object({ provider: vScrapeProvider, apiKey: v.string(), zone: v.optional(v.string()) }),
)

export type PipelineError = { kind: string; message: string; configuration: boolean }

/** A failure in words the user can act on, with a link to Providers when a key would help. */
export type FailureForUser = { reason: string; providersLink?: string }

const SCRAPER_KINDS = ['provider_error', 'rate_limited', 'timeout']

/**
 * Explains a failed scrape when one of the user's keys, or a key they could
 * add, is involved; null for other failures (the site itself), which callers
 * word themselves. `ownScraper` is the provider of the user's scraper key, when
 * it was used.
 */
export function failureForUser(
  error: PipelineError,
  ownScraper: ScrapeProvider | null,
): FailureForUser | null {
  if (error.kind === 'our_ai_down' || error.kind === 'extraction_not_configured') {
    return {
      reason: "Our AI provider isn't working right now, so the page couldn't be read.",
      providersLink: 'Add your own AI key',
    }
  }
  if (error.kind === 'own_ai_key_failed') {
    return {
      reason: `${error.message} The page couldn't be read.`,
      providersLink: 'Check your AI key',
    }
  }
  if (!SCRAPER_KINDS.includes(error.kind)) return null
  if (!ownScraper) {
    return {
      reason: "Our scraping provider isn't working right now.",
      providersLink: 'Add your own scraper key',
    }
  }
  // The provider's own errors name it; the scraped site's errors don't.
  if (!error.message.startsWith(ownScraper)) return null
  const label = PROVIDER_INFO[ownScraper].label
  const reason = error.configuration
    ? `${label} rejected your key, or your ${label} account is out of credit.`
    : error.kind === 'rate_limited'
      ? `Your ${label} key hit its rate limit. Try again in a few minutes.`
      : error.kind === 'timeout'
        ? `${label} took too long to respond. Try again later.`
        : `${label} failed: ${error.message
            .slice(ownScraper.length)
            .replace(/^[:\s]+/, '')
            .slice(0, 200)}`
  return { reason, providersLink: 'Check your scraper key' }
}

export type ScrapeListingResult =
  | { ok: true; listingId: Id<'listings'>; created: boolean; changed: boolean }
  | { ok: false; error: PipelineError }

export type ScrapeSearchPageResult =
  | { ok: true; searchPageId: Id<'searchPages'>; listingIds: Id<'listings'>[] }
  | { ok: false; error: PipelineError }

function asPipelineError(error: unknown): PipelineError {
  if (error instanceof ScrapeError) {
    return { kind: error.kind, message: error.message, configuration: error.configuration }
  }
  if (error instanceof ExtractionNotConfigured) {
    return { kind: 'extraction_not_configured', message: error.message, configuration: true }
  }
  if (error instanceof OurAiDown) {
    return { kind: 'our_ai_down', message: error.message, configuration: !error.transient }
  }
  if (error instanceof OwnAiKeyFailed) {
    return { kind: 'own_ai_key_failed', message: error.message, configuration: true }
  }
  if (error instanceof StoreFailed) {
    return { kind: 'store_failed', message: error.message, configuration: false }
  }
  return {
    kind: 'extraction_failed',
    message: (error as Error)?.message ?? String(error),
    configuration: false,
  }
}

async function storeRaw(ctx: ActionCtx, markdown: string) {
  const blob = new Blob([markdown], { type: 'text/markdown' })
  const storageId = await ctx.storage.store(blob)
  return { storageId, size: blob.size }
}

/** Saving failed after a successful extraction. */
class StoreFailed extends Error {
  constructor(cause: unknown) {
    super(`Saving the extracted page failed: ${(cause as Error)?.message ?? cause}`)
    this.name = 'StoreFailed'
  }
}

/**
 * Stores the raw page, then saves. If saving fails, the stored file is deleted
 * so no blob is left without a `rawPages` row to track it.
 */
async function saveWithRaw<T>(
  ctx: ActionCtx,
  markdown: string,
  save: (raw: { storageId: Id<'_storage'>; size: number }) => Promise<T>,
): Promise<T> {
  const raw = await storeRaw(ctx, markdown)
  try {
    return await save(raw)
  } catch (error) {
    await ctx.storage.delete(raw.storageId)
    throw new StoreFailed(error)
  }
}

type UserKey = { provider: ScrapeProvider; apiKey: string; zone?: string }

/**
 * Scrapes one listing details page, extracts it and saves it.
 * A page that is gone (404/410) marks a known listing as removed.
 * Callers go through scrape jobs (scraping/jobs.ts), which add de-duplication and retries.
 */
export async function runScrapeListing(
  ctx: ActionCtx,
  url: string,
  userKey?: UserKey,
  aiKey?: AiKeyLoader,
): Promise<ScrapeListingResult> {
  try {
    // Before scraping, so a missing key doesn't spend a provider call.
    await assertExtractionConfigured(aiKey)
  } catch (error) {
    return { ok: false, error: asPipelineError(error) }
  }
  let page
  try {
    page = await fetchPage(ctx, url, { userKey })
  } catch (error) {
    if (error instanceof ScrapeError && error.kind === 'not_found') {
      await ctx.runMutation(internal.listings.store.markRemoved, { url })
    }
    return { ok: false, error: asPipelineError(error) }
  }
  try {
    const data = await extractListing(page.finalUrl, page.markdown, aiKey)
    const saved: { listingId: Id<'listings'>; created: boolean; changed: boolean } =
      await saveWithRaw(ctx, page.markdown, (raw) =>
        ctx.runMutation(internal.listings.store.saveDetail, { url, data, raw }),
      )
    return { ok: true, ...saved }
  } catch (error) {
    return { ok: false, error: asPipelineError(error) }
  }
}

/** Scrapes one search results page, extracts its cards and caches it under the search key. */
export async function runScrapeSearchPage(
  ctx: ActionCtx,
  url: string,
  params: SearchParams,
  userKey?: UserKey,
  aiKey?: AiKeyLoader,
): Promise<ScrapeSearchPageResult> {
  try {
    await assertExtractionConfigured(aiKey)
    const page = await fetchPage(ctx, url, { userKey })
    const { listings } = await extractSearchPage(page.finalUrl, page.markdown, aiKey)
    const saved: { searchPageId: Id<'searchPages'>; listingIds: Id<'listings'>[] } =
      await saveWithRaw(ctx, page.markdown, (raw) =>
        ctx.runMutation(internal.listings.store.saveSearchPage, {
          key: searchParamsKey(params),
          siteHost: hostOf(url),
          url,
          params,
          cards: listings,
          raw,
        }),
      )
    return { ok: true, ...saved }
  } catch (error) {
    return { ok: false, error: asPipelineError(error) }
  }
}

/** One listing scrape without a job, for admin tools and tests. */
export const scrapeListing = internalAction({
  args: { url: v.string(), userKey: vUserKey },
  handler: (ctx, { url, userKey }): Promise<ScrapeListingResult> =>
    runScrapeListing(ctx, url, userKey),
})

/** One search-page scrape without a job, for admin tools and tests. */
export const scrapeSearchPage = internalAction({
  args: { url: v.string(), params: vSearchParams, userKey: vUserKey },
  handler: (ctx, { url, params, userKey }): Promise<ScrapeSearchPageResult> =>
    runScrapeSearchPage(ctx, url, params, userKey),
})
