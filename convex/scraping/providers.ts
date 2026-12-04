import { NodeHtmlMarkdown } from 'node-html-markdown'
import type { ScrapeProvider } from '../validators'

/**
 * Provider adapters behind one interface. Each turns a URL into markdown or
 * throws a ScrapeError whose `kind` the rest of the system reacts to:
 * - `blocked`: the site refused us (anti-bot, captcha, 401/403 from the target)
 * - `not_found`: the page is gone (404/410), which usually means the listing was removed
 * - `rate_limited`: slow down (provider or target 429)
 * - `timeout`: the request took too long
 * - `provider_error`: anything else on the provider's side
 * - `site_backoff`: the site is paused after repeated failures (raised by fetchPage, never sent)
 * `configuration: true` marks our own setup problems (missing or rejected key,
 * no credits); those never count against the site.
 */

export type ScrapeErrorKind =
  | 'blocked'
  | 'not_found'
  | 'rate_limited'
  | 'timeout'
  | 'provider_error'
  | 'site_backoff'

export class ScrapeError extends Error {
  readonly kind: ScrapeErrorKind
  readonly configuration: boolean
  readonly status?: number

  constructor(
    kind: ScrapeErrorKind,
    message: string,
    opts: { configuration?: boolean; status?: number } = {},
  ) {
    super(message)
    this.name = 'ScrapeError'
    this.kind = kind
    this.configuration = opts.configuration ?? false
    this.status = opts.status
  }
}

export type FetchedPage = {
  markdown: string
  finalUrl: string
  statusCode: number
  provider: ScrapeProvider
}

export type ProviderOptions = {
  provider: ScrapeProvider
  /** A user's own key; otherwise the provider's env key is used. */
  apiKey?: string
  /** ISO 3166-1 alpha-2 country to scrape from, when the provider supports it. */
  country?: string
  /** Bright Data zone for a user's own token; defaults to BRIGHTDATA_ZONE. */
  zone?: string
  timeoutMs?: number
  /** Injected in tests. Defaults to the global fetch. */
  fetchImpl?: typeof fetch
}

const DEFAULT_TIMEOUT_MS = 60_000
const BRIGHTDATA_TIMEOUT_MS = 180_000

export async function scrapeWithProvider(url: string, opts: ProviderOptions): Promise<FetchedPage> {
  const doFetch = opts.fetchImpl ?? fetch
  // Bright Data's unlocker can take minutes, so it gets a longer default.
  const timeoutMs =
    opts.timeoutMs ?? (opts.provider === 'brightdata' ? BRIGHTDATA_TIMEOUT_MS : DEFAULT_TIMEOUT_MS)
  try {
    switch (opts.provider) {
      case 'firecrawl':
        return await firecrawl(url, opts, doFetch, timeoutMs)
      case 'brightdata':
        return await brightdata(url, opts, doFetch, timeoutMs)
      case 'scrapingbee':
        return await scrapingbee(url, opts, doFetch, timeoutMs)
    }
  } catch (error) {
    if (error instanceof ScrapeError) throw error
    const name = (error as Error)?.name
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new ScrapeError('timeout', `${opts.provider} timed out after ${timeoutMs}ms`)
    }
    throw new ScrapeError(
      'provider_error',
      `${opts.provider} request failed: ${(error as Error)?.message ?? error}`,
    )
  }
}

function requireKey(provider: ScrapeProvider, given: string | undefined, envName: string) {
  const key = given ?? process.env[envName]
  if (!key) {
    throw new ScrapeError(
      'provider_error',
      `${provider} is not configured: set ${envName} on the Convex deployment`,
      {
        configuration: true,
      },
    )
  }
  return key
}

/** Maps the scraped page's own HTTP status to an error, or null when it is usable. */
export function targetStatusError(status: number, provider: ScrapeProvider): ScrapeError | null {
  if (status >= 200 && status < 400) return null
  if (status === 404 || status === 410)
    return new ScrapeError('not_found', `page returned ${status}`, { status })
  if (status === 429)
    return new ScrapeError('rate_limited', `site rate-limited ${provider}`, { status })
  if (status === 401 || status === 403 || status === 451 || status === 503) {
    return new ScrapeError('blocked', `site refused ${provider} with ${status}`, { status })
  }
  return new ScrapeError('provider_error', `page returned ${status}`, { status })
}

const BLOCK_PAGE_PATTERNS = [
  /captcha/i,
  /just a moment(?:\.\.\.|…)/i,
  /verify you are (a )?human/i,
  /access denied/i,
  /are you a robot/i,
  /cf-chl|cloudflare ray id/i,
  /pardon our interruption/i,
]

/**
 * A 200 page can still be an interstitial. Short pages matching a known
 * challenge phrase are treated as blocked; long pages that merely mention a
 * word like "captcha" are not.
 */
export function looksBlocked(markdown: string) {
  const text = markdown.trim()
  if (text.length === 0) return true
  if (text.length > 4000) return false
  return BLOCK_PAGE_PATTERNS.some((p) => p.test(text))
}

function finish(
  markdown: string,
  finalUrl: string,
  statusCode: number,
  provider: ScrapeProvider,
): FetchedPage {
  if (looksBlocked(markdown)) {
    throw new ScrapeError('blocked', `${provider} returned a challenge or empty page`, {
      status: statusCode,
    })
  }
  return { markdown, finalUrl, statusCode, provider }
}

/** Errors from the provider's own API (not the target site). */
function providerHttpError(provider: ScrapeProvider, status: number, detail: string) {
  if (status === 401 || status === 402) {
    return new ScrapeError(
      'provider_error',
      `${provider} rejected our key or has no credits (${status}): ${detail}`,
      {
        configuration: true,
        status,
      },
    )
  }
  if (status === 429)
    return new ScrapeError('rate_limited', `${provider} rate limit (${status})`, { status })
  if (status === 408)
    return new ScrapeError('timeout', `${provider} timed out (${status})`, { status })
  return new ScrapeError('provider_error', `${provider} error ${status}: ${detail}`, { status })
}

async function safeText(res: Response) {
  try {
    return (await res.text()).slice(0, 300)
  } catch {
    return ''
  }
}

// ── Firecrawl: POST https://api.firecrawl.dev/v2/scrape ─────────────────────
async function firecrawl(
  url: string,
  opts: ProviderOptions,
  doFetch: typeof fetch,
  timeoutMs: number,
) {
  const key = requireKey('firecrawl', opts.apiKey, 'FIRECRAWL_API_KEY')
  const res = await doFetch('https://api.firecrawl.dev/v2/scrape', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      url,
      formats: ['markdown'],
      timeout: timeoutMs,
      ...(opts.country ? { location: { country: opts.country.toUpperCase() } } : {}),
    }),
    signal: AbortSignal.timeout(timeoutMs + 5_000),
  })
  if (!res.ok) throw providerHttpError('firecrawl', res.status, await safeText(res))

  const body = (await res.json()) as {
    success?: boolean
    error?: string
    data?: {
      markdown?: string
      metadata?: { url?: string; sourceURL?: string; statusCode?: number; error?: string | null }
    }
  }
  if (!body.success || !body.data) {
    throw new ScrapeError('provider_error', `firecrawl: ${body.error ?? 'scrape failed'}`)
  }
  const meta = body.data.metadata ?? {}
  const status = meta.statusCode ?? 200
  const statusError = targetStatusError(status, 'firecrawl')
  if (statusError) throw statusError
  return finish(body.data.markdown ?? '', meta.url ?? meta.sourceURL ?? url, status, 'firecrawl')
}

// ── Bright Data Web Unlocker (direct API): POST https://ub.api.brightdata.com/request ──
const htmlToMarkdown = (html: string) => NodeHtmlMarkdown.translate(html)

async function brightdata(
  url: string,
  opts: ProviderOptions,
  doFetch: typeof fetch,
  timeoutMs: number,
) {
  const token = requireKey('brightdata', opts.apiKey, 'BRIGHTDATA_API_TOKEN')
  const zone = requireKey('brightdata', opts.zone, 'BRIGHTDATA_ZONE')
  const res = await doFetch('https://ub.api.brightdata.com/request', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      zone,
      url,
      format: 'raw',
      ...(opts.country ? { country: opts.country.toLowerCase() } : {}),
    }),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (res.status === 403) {
    throw new ScrapeError(
      'provider_error',
      `brightdata refused the request: ${await safeText(res)}`,
      {
        configuration: true,
        status: 403,
      },
    )
  }
  if (!res.ok) throw providerHttpError('brightdata', res.status, await safeText(res))

  const targetStatus = Number(res.headers.get('x-brd-status-code') ?? 200)
  const errorCode = res.headers.get('x-brd-error-code')
  const errorMessage = res.headers.get('x-brd-error') ?? ''
  if (errorCode === 'reject_block') {
    throw new ScrapeError('blocked', `brightdata could not unlock the page: ${errorMessage}`, {
      status: targetStatus,
    })
  }
  if (errorCode === 'http_status') {
    // "response status was rejected: <STATUS> status code"
    const rejected = Number(/(\d{3})/.exec(errorMessage)?.[1] ?? targetStatus)
    throw (
      targetStatusError(rejected, 'brightdata') ?? new ScrapeError('provider_error', errorMessage)
    )
  }
  if (errorCode) throw new ScrapeError('provider_error', `brightdata ${errorCode}: ${errorMessage}`)
  const statusError = targetStatusError(targetStatus, 'brightdata')
  if (statusError) throw statusError

  const html = await res.text()
  return finish(htmlToMarkdown(html), url, targetStatus, 'brightdata')
}

// ── ScrapingBee: GET https://app.scrapingbee.com/api/v1 ─────────────────────
async function scrapingbee(
  url: string,
  opts: ProviderOptions,
  doFetch: typeof fetch,
  timeoutMs: number,
) {
  const key = requireKey('scrapingbee', opts.apiKey, 'SCRAPINGBEE_API_KEY')
  const params = new URLSearchParams({
    url,
    render_js: 'true',
    premium_proxy: 'true',
    return_page_markdown: 'true',
    timeout: String(Math.min(timeoutMs, 140_000)),
  })
  if (opts.country) params.set('country_code', opts.country.toLowerCase())
  const res = await doFetch(`https://app.scrapingbee.com/api/v1?${params}`, {
    headers: { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(Math.min(timeoutMs, 140_000) + 5_000),
  })

  // The scraped page's own status, when ScrapingBee reports it.
  const initialHeader = res.headers.get('spb-initial-status-code')
  const initial = initialHeader ? Number(initialHeader) : res.status

  if (res.status === 404 || res.status === 410) {
    throw new ScrapeError('not_found', `page returned ${res.status}`, { status: res.status })
  }
  if (res.status === 500) {
    // ScrapingBee could not scrape, or the target returned a status it doesn't
    // pass through. Use the target's status when reported, else treat as blocked.
    const fromTarget = initialHeader ? targetStatusError(initial, 'scrapingbee') : null
    throw (
      fromTarget ??
      new ScrapeError('blocked', 'scrapingbee could not scrape the page', { status: 500 })
    )
  }
  if (res.status === 403) {
    // Account banned, or the request was redirected to a destination ScrapingBee blocks.
    throw new ScrapeError(
      'provider_error',
      `scrapingbee refused the request: ${await safeText(res)}`,
      {
        configuration: true,
        status: 403,
      },
    )
  }
  if (!res.ok) throw providerHttpError('scrapingbee', res.status, await safeText(res))
  const statusError = targetStatusError(initial, 'scrapingbee')
  if (statusError) throw statusError

  const body = await res.text()
  // If markdown output isn't applied, ScrapingBee returns HTML; convert it ourselves.
  const markdown = body.trimStart().startsWith('<') ? htmlToMarkdown(body) : body
  return finish(markdown, res.headers.get('spb-resolved-url') ?? url, initial, 'scrapingbee')
}
