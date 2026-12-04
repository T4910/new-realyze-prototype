import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { internal } from '../_generated/api'
import { newTest } from '../test.setup'

const PAGE = `# Listing\n\n${'Detailed description of the property. '.repeat(20)}`

beforeEach(() => {
  process.env.FIRECRAWL_API_KEY = 'fc-test'
  process.env.BRIGHTDATA_API_TOKEN = 'bd-test'
  process.env.BRIGHTDATA_ZONE = 'zone'
})
afterEach(() => {
  vi.unstubAllGlobals()
  for (const k of ['FIRECRAWL_API_KEY', 'BRIGHTDATA_API_TOKEN', 'BRIGHTDATA_ZONE'])
    delete process.env[k]
})

/** Firecrawl answers with the next status in `firecrawlStatuses` (403 = blocked); Bright Data always succeeds. */
function stubProviders(firecrawlStatuses: number[]) {
  const hits: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.includes('firecrawl')) {
        hits.push('firecrawl')
        const statusCode = firecrawlStatuses.shift() ?? 200
        return new Response(
          JSON.stringify({ success: true, data: { markdown: PAGE, metadata: { statusCode } } }),
        )
      }
      hits.push('brightdata')
      return new Response(`<h1>Listing</h1><p>${'Detailed description. '.repeat(30)}</p>`, {
        headers: { 'x-brd-status-code': '200' },
      })
    }),
  )
  return hits
}

async function seeded() {
  const t = newTest()
  await t.mutation(internal.siteConfigs.seedSites, {})
  return t
}

const site = (t: Awaited<ReturnType<typeof seeded>>, host: string) =>
  t.query(internal.siteConfigs.getByHost, { host })

describe('fetchPage', () => {
  it('refuses a host that is not an enabled site before any network call', async () => {
    const t = await seeded()
    const hits = stubProviders([])
    const disabled = await t.action(internal.scraping.actions.fetchPageInternal, {
      url: 'https://www.zillow.com/homedetails/1',
    })
    const unknown = await t.action(internal.scraping.actions.fetchPageInternal, {
      url: 'https://random.example/x',
    })
    expect(disabled).toMatchObject({ ok: false, error: { kind: 'blocked' } })
    expect(unknown).toMatchObject({ ok: false, error: { kind: 'blocked' } })
    expect(hits).toEqual([])
  })

  it('switches a site to its fallback after two consecutive blocks, and retries with it', async () => {
    const t = await seeded()
    const hits = stubProviders([403, 403])
    const url = 'https://propertypro.ng/property/1'

    const first = await t.action(internal.scraping.actions.fetchPageInternal, { url })
    expect(first).toMatchObject({ ok: false, error: { kind: 'blocked' } })
    expect(await site(t, 'propertypro.ng')).toMatchObject({
      consecutiveBlocks: 1,
      useFallback: false,
    })

    const second = await t.action(internal.scraping.actions.fetchPageInternal, { url })
    expect(second).toMatchObject({ ok: true, page: { provider: 'brightdata' } })
    expect(hits).toEqual(['firecrawl', 'firecrawl', 'brightdata'])
    expect(await site(t, 'propertypro.ng')).toMatchObject({
      consecutiveBlocks: 0,
      useFallback: true,
    })

    // Later fetches go straight to the fallback.
    await t.action(internal.scraping.actions.fetchPageInternal, { url })
    expect(hits.at(-1)).toBe('brightdata')
  })

  it('resets the block count after one success', async () => {
    const t = await seeded()
    stubProviders([403, 200, 403])
    const url = 'https://nigeriapropertycentre.com/for-sale/1'
    await t.action(internal.scraping.actions.fetchPageInternal, { url })
    await t.action(internal.scraping.actions.fetchPageInternal, { url })
    expect(await site(t, 'nigeriapropertycentre.com')).toMatchObject({
      consecutiveBlocks: 0,
      useFallback: false,
    })
    await t.action(internal.scraping.actions.fetchPageInternal, { url })
    expect(await site(t, 'nigeriapropertycentre.com')).toMatchObject({
      consecutiveBlocks: 1,
      useFallback: false,
    })
  })

  it('does not count a missing key against the site', async () => {
    const t = await seeded()
    delete process.env.FIRECRAWL_API_KEY
    stubProviders([])
    const res = await t.action(internal.scraping.actions.fetchPageInternal, {
      url: 'https://propertypro.ng/p/2',
    })
    expect(res).toMatchObject({ ok: false, error: { kind: 'provider_error', configuration: true } })
    expect(await site(t, 'propertypro.ng')).toMatchObject({
      consecutiveBlocks: 0,
      consecutiveFailures: 0,
    })
  })
})

describe('fetchPage edge cases', () => {
  it('a non-block failure breaks a run of blocks', async () => {
    const t = await seeded()
    stubProviders([403, 500, 403])
    const url = 'https://propertypro.ng/p/9'
    for (let i = 0; i < 3; i++) await t.action(internal.scraping.actions.fetchPageInternal, { url })
    expect(await site(t, 'propertypro.ng')).toMatchObject({
      consecutiveBlocks: 1,
      useFallback: false,
    })
  })

  it('counts blocks as failures on a site without a fallback', async () => {
    const t = await seeded()
    await t.run(async (ctx) => {
      const s = await ctx.db
        .query('siteConfigs')
        .withIndex('by_host', (q) => q.eq('host', 'propertypro.ng'))
        .unique()
      await ctx.db.patch(s!._id, { fallbackProvider: undefined })
    })
    stubProviders([403, 403, 403])
    const url = 'https://propertypro.ng/p/10'
    for (let i = 0; i < 3; i++) await t.action(internal.scraping.actions.fetchPageInternal, { url })
    expect(await site(t, 'propertypro.ng')).toMatchObject({
      consecutiveFailures: 3,
      useFallback: false,
    })
  })

  it('returns a structured error for a malformed URL', async () => {
    const t = await seeded()
    const res = await t.action(internal.scraping.actions.fetchPageInternal, { url: 'not a url' })
    expect(res).toMatchObject({ ok: false, error: { kind: 'provider_error' } })
  })

  it('never sends a user key to a different provider', async () => {
    const t = await seeded()
    const auth: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        auth.push(
          `${url.includes('firecrawl') ? 'firecrawl' : 'brightdata'}:${(init.headers as Record<string, string>).Authorization}`,
        )
        if (url.includes('firecrawl')) {
          return new Response(
            JSON.stringify({
              success: true,
              data: { markdown: PAGE, metadata: { statusCode: 403 } },
            }),
          )
        }
        return new Response(`<p>${'Detailed description. '.repeat(30)}</p>`, {
          headers: { 'x-brd-status-code': '200' },
        })
      }),
    )
    const userKey = { provider: 'firecrawl' as const, apiKey: 'user-fc' }
    const url = 'https://propertypro.ng/p/11'
    await t.action(internal.scraping.actions.fetchPageInternal, { url, userKey })
    await t.action(internal.scraping.actions.fetchPageInternal, { url, userKey })
    expect(auth).toEqual([
      'firecrawl:Bearer user-fc',
      'firecrawl:Bearer user-fc',
      'brightdata:Bearer bd-test',
    ])
  })
})

describe('seedSites', () => {
  it('seeds the portals once, with the US portals disabled', async () => {
    const t = newTest()
    expect(await t.mutation(internal.siteConfigs.seedSites, {})).toBe(10)
    expect(await t.mutation(internal.siteConfigs.seedSites, {})).toBe(0)
    for (const host of ['zillow.com', 'realtor.com', 'redfin.com']) {
      expect(await site(t, host)).toMatchObject({ enabled: false })
    }
    expect(await site(t, 'nigeriapropertycentre.com')).toMatchObject({
      enabled: true,
      provider: 'firecrawl',
      fallbackProvider: 'brightdata',
    })
  })
})
