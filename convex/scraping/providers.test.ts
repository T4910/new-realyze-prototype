import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { ScrapeError, looksBlocked, scrapeWithProvider } from './providers'

const LONG_PAGE = `# 3 bedroom flat in Lekki\n\n${'Spacious, serviced, with 24h power. '.repeat(20)}`

type Call = { url: string; init: RequestInit }

function mockFetch(response: Response) {
  const calls: Call[] = []
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: url instanceof Request ? url.url : url.toString(), init: init ?? {} })
    return response
  }) as unknown as typeof fetch
  return { fetchImpl, calls }
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
const text = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers })

async function kindOf(p: Promise<unknown>) {
  try {
    await p
  } catch (e) {
    expect(e).toBeInstanceOf(ScrapeError)
    return { kind: (e as ScrapeError).kind, configuration: (e as ScrapeError).configuration }
  }
  throw new Error('expected a ScrapeError')
}

beforeEach(() => {
  process.env.FIRECRAWL_API_KEY = 'fc-test'
  process.env.BRIGHTDATA_API_TOKEN = 'bd-test'
  process.env.BRIGHTDATA_ZONE = 'unlocker_zone'
  process.env.SCRAPINGBEE_API_KEY = 'sb-test'
})
afterEach(() => {
  for (const k of [
    'FIRECRAWL_API_KEY',
    'BRIGHTDATA_API_TOKEN',
    'BRIGHTDATA_ZONE',
    'SCRAPINGBEE_API_KEY',
  ])
    delete process.env[k]
})

describe('firecrawl', () => {
  it('posts a v2 markdown scrape with a bearer key and reads metadata', async () => {
    const { fetchImpl, calls } = mockFetch(
      json({
        success: true,
        data: { markdown: LONG_PAGE, metadata: { url: 'https://site.ng/final', statusCode: 200 } },
      }),
    )
    const page = await scrapeWithProvider('https://site.ng/p/1', {
      provider: 'firecrawl',
      fetchImpl,
    })
    expect(page).toMatchObject({
      finalUrl: 'https://site.ng/final',
      statusCode: 200,
      provider: 'firecrawl',
    })
    expect(calls[0].url).toBe('https://api.firecrawl.dev/v2/scrape')
    expect(calls[0].init.method).toBe('POST')
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer fc-test')
    expect(JSON.parse(calls[0].init.body as string)).toMatchObject({
      url: 'https://site.ng/p/1',
      formats: ['markdown'],
    })
  })

  it('prefers a user key over the env key', async () => {
    const { fetchImpl, calls } = mockFetch(
      json({ success: true, data: { markdown: LONG_PAGE, metadata: {} } }),
    )
    await scrapeWithProvider('https://site.ng/p/1', {
      provider: 'firecrawl',
      apiKey: 'user-key',
      fetchImpl,
    })
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer user-key')
  })

  it.each([
    [
      json({ success: true, data: { markdown: LONG_PAGE, metadata: { statusCode: 404 } } }),
      'not_found',
      false,
    ],
    [
      json({ success: true, data: { markdown: 'x', metadata: { statusCode: 403 } } }),
      'blocked',
      false,
    ],
    [
      json({
        success: true,
        data: { markdown: 'Just a moment...', metadata: { statusCode: 200 } },
      }),
      'blocked',
      false,
    ],
    [json({ error: 'Request rate limit exceeded.' }, 429), 'rate_limited', false],
    [json({ success: false, code: 'SCRAPE_TIMEOUT' }, 408), 'timeout', false],
    [json({ success: false, code: 'insufficient_credits' }, 402), 'provider_error', true],
    [json({ success: false, error: 'Unauthorized' }, 401), 'provider_error', true],
    [json({ success: false, code: 'UNKNOWN_ERROR' }, 500), 'provider_error', false],
  ])('maps %#', async (response, kind, configuration) => {
    const { fetchImpl } = mockFetch(response as Response)
    expect(
      await kindOf(scrapeWithProvider('https://site.ng/p/1', { provider: 'firecrawl', fetchImpl })),
    ).toEqual({
      kind,
      configuration,
    })
  })

  it('fails as a configuration error when no key is set', async () => {
    delete process.env.FIRECRAWL_API_KEY
    const { fetchImpl } = mockFetch(json({}))
    expect(
      await kindOf(scrapeWithProvider('https://site.ng/p/1', { provider: 'firecrawl', fetchImpl })),
    ).toEqual({
      kind: 'provider_error',
      configuration: true,
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('maps an aborted request to timeout', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new DOMException('timed out', 'TimeoutError')
    }) as unknown as typeof fetch
    expect(
      await kindOf(scrapeWithProvider('https://site.ng/p/1', { provider: 'firecrawl', fetchImpl })),
    ).toEqual({
      kind: 'timeout',
      configuration: false,
    })
  })
})

describe('brightdata', () => {
  it('posts zone, url and raw format, and converts HTML to markdown', async () => {
    const html = `<html><body><h1>3 bedroom flat</h1><p>${'Lovely flat. '.repeat(30)}</p></body></html>`
    const { fetchImpl, calls } = mockFetch(text(html, 200, { 'x-brd-status-code': '200' }))
    const page = await scrapeWithProvider('https://site.ng/p/1', {
      provider: 'brightdata',
      country: 'NG',
      fetchImpl,
    })
    expect(calls[0].url).toBe('https://ub.api.brightdata.com/request')
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer bd-test')
    expect(JSON.parse(calls[0].init.body as string)).toEqual({
      zone: 'unlocker_zone',
      url: 'https://site.ng/p/1',
      format: 'raw',
      country: 'ng',
    })
    expect(page.markdown).toContain('# 3 bedroom flat')
    expect(page.provider).toBe('brightdata')
  })

  it.each([
    [
      { 'x-brd-status-code': '502', 'x-brd-error-code': 'reject_block', 'x-brd-error': 'blocked' },
      200,
      'blocked',
      false,
    ],
    [
      {
        'x-brd-status-code': '502',
        'x-brd-error-code': 'http_status',
        'x-brd-error': 'response status was rejected: 404 status code',
      },
      200,
      'not_found',
      false,
    ],
    [
      {
        'x-brd-status-code': '502',
        'x-brd-error-code': 'http_status',
        'x-brd-error': 'response status was rejected: 429 status code',
      },
      200,
      'rate_limited',
      false,
    ],
    [{}, 401, 'provider_error', true],
    [{}, 403, 'provider_error', true],
    [{}, 429, 'rate_limited', false],
  ])('maps %#', async (headers, status, kind, configuration) => {
    const { fetchImpl } = mockFetch(text('', status, headers as Record<string, string>))
    expect(
      await kindOf(
        scrapeWithProvider('https://site.ng/p/1', { provider: 'brightdata', fetchImpl }),
      ),
    ).toEqual({
      kind,
      configuration,
    })
  })
})

describe('scrapingbee', () => {
  it('requests rendered markdown through premium proxies with a bearer key', async () => {
    const { fetchImpl, calls } = mockFetch(
      text(LONG_PAGE, 200, {
        'spb-initial-status-code': '200',
        'spb-resolved-url': 'https://site.ng/final',
      }),
    )
    const page = await scrapeWithProvider('https://site.ng/p/1', {
      provider: 'scrapingbee',
      country: 'NG',
      fetchImpl,
    })
    const requested = new URL(calls[0].url)
    expect(requested.origin + requested.pathname).toBe('https://app.scrapingbee.com/api/v1')
    expect(Object.fromEntries(requested.searchParams)).toMatchObject({
      url: 'https://site.ng/p/1',
      render_js: 'true',
      premium_proxy: 'true',
      return_page_markdown: 'true',
      country_code: 'ng',
    })
    expect(requested.searchParams.has('api_key')).toBe(false)
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer sb-test')
    expect(page).toMatchObject({
      finalUrl: 'https://site.ng/final',
      statusCode: 200,
      markdown: LONG_PAGE,
    })
  })

  it.each([
    [404, {}, 'not_found', false],
    [500, { 'spb-initial-status-code': '403' }, 'blocked', false],
    [500, {}, 'blocked', false],
    [429, {}, 'rate_limited', false],
    [401, {}, 'provider_error', true],
    [200, { 'spb-initial-status-code': '410' }, 'not_found', false],
  ])('maps %#', async (status, headers, kind, configuration) => {
    const { fetchImpl } = mockFetch(text('', status, headers as Record<string, string>))
    expect(
      await kindOf(
        scrapeWithProvider('https://site.ng/p/1', { provider: 'scrapingbee', fetchImpl }),
      ),
    ).toEqual({
      kind,
      configuration,
    })
  })
})

describe('looksBlocked', () => {
  it('flags empty and short challenge pages but not long listings', () => {
    expect(looksBlocked('')).toBe(true)
    expect(looksBlocked('Please complete the CAPTCHA to continue')).toBe(true)
    expect(looksBlocked('Just a moment…')).toBe(true)
    expect(looksBlocked('Just a moment...')).toBe(true)
    expect(looksBlocked(LONG_PAGE)).toBe(false)
    expect(looksBlocked(`${LONG_PAGE.repeat(10)} protected by reCAPTCHA`)).toBe(false)
  })
})
