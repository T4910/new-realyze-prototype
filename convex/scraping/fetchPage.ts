import type { ActionCtx } from '../_generated/server'
import { internal } from '../_generated/api'
import { hostOf } from '../shared/url'
import type { ScrapeProvider } from '../validators'
import { ScrapeError, scrapeWithProvider } from './providers'
import type { FetchedPage } from './providers'

export { ScrapeError }
export type { FetchedPage }

export type FetchPageOptions = {
  /**
   * A user's own key (slice 13). Only used when the provider chosen for this
   * site is the key's provider; otherwise our env key is used, so a key is
   * never sent to a different provider.
   */
  userKey?: { provider: ScrapeProvider; apiKey: string; zone?: string }
  /** Force a provider instead of the site's configured one. */
  provider?: ScrapeProvider
}

/**
 * Fetches one page as markdown through the site's scraping provider.
 *
 * - Refuses hosts that are not an enabled site, or a site in back-off, before
 *   any network call.
 * - Uses the site's provider, or its fallback once the site has switched.
 * - Records the outcome on the site; if this result switches the site to its
 *   fallback, retries once with the fallback straight away.
 */
export async function fetchPage(
  ctx: ActionCtx,
  url: string,
  opts: FetchPageOptions = {},
): Promise<FetchedPage> {
  let host: string
  try {
    host = hostOf(url)
  } catch {
    throw new ScrapeError('provider_error', `not a valid URL: ${url.slice(0, 200)}`)
  }
  const site = await ctx.runQuery(internal.siteConfigs.getByHost, { host })
  if (!site || !site.enabled) {
    throw new ScrapeError('blocked', `${host} is not an enabled site`)
  }
  if (site.backoffUntil && site.backoffUntil > Date.now()) {
    throw new ScrapeError(
      'site_backoff',
      `${host} is paused after repeated failures until ${new Date(site.backoffUntil).toISOString()}`,
    )
  }

  const provider: ScrapeProvider =
    opts.provider ??
    (site.useFallback && site.fallbackProvider ? site.fallbackProvider : site.provider)

  try {
    // Firecrawl has no Nigerian exit IPs; the fallbacks scrape from the site's own country.
    const country = provider === 'firecrawl' ? undefined : site.country
    const userKey = opts.userKey?.provider === provider ? opts.userKey : undefined
    const page = await scrapeWithProvider(url, {
      provider,
      apiKey: userKey?.apiKey,
      zone: userKey?.zone,
      country,
    })
    await ctx.runMutation(internal.siteConfigs.recordOutcome, {
      host,
      provider,
      outcome: 'success',
      payer: userKey ? 'user_key' : 'system',
    })
    return page
  } catch (error) {
    if (!(error instanceof ScrapeError)) throw error
    // A missing key is our configuration problem, not a signal about the site.
    if (error.configuration) throw error
    const outcome = error.kind === 'blocked' ? 'blocked' : 'failure'
    const usedUserKey = opts.userKey?.provider === provider
    const { switchedToFallback } = await ctx.runMutation(internal.siteConfigs.recordOutcome, {
      host,
      provider,
      outcome,
      payer: usedUserKey ? 'user_key' : 'system',
    })
    if (switchedToFallback && site.fallbackProvider && !opts.provider) {
      // A user key only applies when it matches the fallback provider.
      return await fetchPage(ctx, url, { provider: site.fallbackProvider, userKey: opts.userKey })
    }
    throw error
  }
}
