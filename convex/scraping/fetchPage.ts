import type { ActionCtx } from '../_generated/server'
import { internal } from '../_generated/api'
import { hostOf } from '../shared/url'
import type { ScrapeProvider } from '../validators'
import { ScrapeError, scrapeWithProvider } from './providers'
import type { FetchedPage } from './providers'

export { ScrapeError }
export type { FetchedPage }

export type FetchPageOptions = {
  /** A user's own key for the chosen provider (slice 13). Otherwise our env key is used. */
  apiKey?: string
  /** Force a provider instead of the site's configured one. */
  provider?: ScrapeProvider
}

/**
 * Fetches one page as markdown through the site's scraping provider.
 *
 * - Refuses hosts that are not an enabled site, before any network call.
 * - Uses the site's provider, or its fallback once the site has switched.
 * - Records the outcome on the site; if this result switches the site to its
 *   fallback, retries once with the fallback straight away.
 */
export async function fetchPage(
  ctx: ActionCtx,
  url: string,
  opts: FetchPageOptions = {},
): Promise<FetchedPage> {
  const host = hostOf(url)
  const site = await ctx.runQuery(internal.siteConfigs.getByHost, { host })
  if (!site || !site.enabled) {
    throw new ScrapeError('blocked', `${host} is not an enabled site`)
  }

  const provider: ScrapeProvider =
    opts.provider ??
    (site.useFallback && site.fallbackProvider ? site.fallbackProvider : site.provider)

  try {
    // Firecrawl has no Nigerian exit IPs; the fallbacks scrape from the site's own country.
    const country = provider === 'firecrawl' ? undefined : site.country
    const page = await scrapeWithProvider(url, { provider, apiKey: opts.apiKey, country })
    await ctx.runMutation(internal.siteConfigs.recordOutcome, {
      host,
      provider,
      outcome: 'success',
    })
    return page
  } catch (error) {
    if (!(error instanceof ScrapeError)) throw error
    // A missing key is our configuration problem, not a signal about the site.
    if (error.configuration) throw error
    const outcome = error.kind === 'blocked' ? 'blocked' : 'failure'
    const { switchedToFallback } = await ctx.runMutation(internal.siteConfigs.recordOutcome, {
      host,
      provider,
      outcome,
    })
    if (switchedToFallback && site.fallbackProvider && !opts.provider) {
      // The user's key is for the primary provider, so the retry uses ours.
      return await fetchPage(ctx, url, { provider: site.fallbackProvider })
    }
    throw error
  }
}
