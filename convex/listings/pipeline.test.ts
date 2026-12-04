import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { internal } from '../_generated/api'
import { newTest } from '../test.setup'
import { extractListing } from './extract'
import { cardData, listingData } from './fixtures'

// The model call is the only part replaced; scraping, storage and saving run for real.
vi.mock('./extract', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./extract')>()
  return {
    ...actual,
    extractListing: vi.fn(async () => listingData()),
    extractSearchPage: vi.fn(async () => ({
      listings: [cardData(), cardData({ url: 'https://propertypro.ng/property/2' })],
    })),
  }
})

const PAGE = `# Listing\n\n${'A spacious flat with a pool and gym. '.repeat(20)}`

const savedAnthropicKey = process.env.ANTHROPIC_API_KEY
beforeEach(() => {
  process.env.FIRECRAWL_API_KEY = 'fc-test'
  // The model call itself is mocked; the key only has to be present.
  process.env.ANTHROPIC_API_KEY = 'sk-test'
})
afterEach(() => {
  vi.unstubAllGlobals()
  delete process.env.FIRECRAWL_API_KEY
  if (savedAnthropicKey === undefined) delete process.env.ANTHROPIC_API_KEY
  else process.env.ANTHROPIC_API_KEY = savedAnthropicKey
})

function stubFirecrawl(statusCode = 200) {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({ success: true, data: { markdown: PAGE, metadata: { statusCode } } }),
        ),
    ),
  )
}

async function seeded() {
  const t = newTest()
  await t.mutation(internal.siteConfigs.seedSites, {})
  return t
}

describe('scrapeListing', () => {
  it('scrapes, extracts, stores the raw page and saves the listing', async () => {
    const t = await seeded()
    stubFirecrawl()
    const res = await t.action(internal.listings.pipeline.scrapeListing, {
      url: 'https://propertypro.ng/property/1',
    })
    expect(res).toMatchObject({ ok: true, created: true })
    await t.run(async (ctx) => {
      expect(await ctx.db.query('listings').collect()).toHaveLength(1)
      const raw = await ctx.db.query('rawPages').collect()
      expect(raw).toHaveLength(1)
      expect(await (await ctx.storage.get(raw[0].storageId))?.text()).toBe(PAGE)
    })
  })

  it('marks a known listing removed when its page is gone', async () => {
    const t = await seeded()
    stubFirecrawl()
    await t.action(internal.listings.pipeline.scrapeListing, {
      url: 'https://propertypro.ng/property/1',
    })
    stubFirecrawl(404)
    const res = await t.action(internal.listings.pipeline.scrapeListing, {
      url: 'https://propertypro.ng/property/1',
    })
    expect(res).toMatchObject({ ok: false, error: { kind: 'not_found' } })
    const listing = await t.run((ctx) => ctx.db.query('listings').first())
    expect(listing?.status).toBe('removed')
  })
})

describe('scrapeListing errors', () => {
  it('reports missing extraction setup without spending a scrape', async () => {
    const t = await seeded()
    stubFirecrawl()
    delete process.env.ANTHROPIC_API_KEY
    const res = await t.action(internal.listings.pipeline.scrapeListing, {
      url: 'https://propertypro.ng/property/1',
    })
    expect(res).toMatchObject({
      ok: false,
      error: { kind: 'extraction_not_configured', configuration: true },
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('maps a failed extraction and stores nothing', async () => {
    const t = await seeded()
    stubFirecrawl()
    vi.mocked(extractListing).mockRejectedValueOnce(new Error('model returned invalid JSON'))
    const res = await t.action(internal.listings.pipeline.scrapeListing, {
      url: 'https://propertypro.ng/property/1',
    })
    expect(res).toMatchObject({
      ok: false,
      error: { kind: 'extraction_failed', configuration: false },
    })
    await t.run(async (ctx) => {
      expect(await ctx.db.query('listings').collect()).toHaveLength(0)
      expect(await ctx.db.query('rawPages').collect()).toHaveLength(0)
      expect(await ctx.db.system.query('_storage').collect()).toHaveLength(0)
    })
  })

  it('passes a blocked scrape through with its kind', async () => {
    const t = await seeded()
    stubFirecrawl(403)
    const res = await t.action(internal.listings.pipeline.scrapeListing, {
      url: 'https://propertypro.ng/property/1',
    })
    expect(res).toMatchObject({ ok: false, error: { kind: 'blocked', configuration: false } })
  })
})

describe('scrapeSearchPage', () => {
  it('caches the results under the normalised search key', async () => {
    const t = await seeded()
    stubFirecrawl()
    const res = await t.action(internal.listings.pipeline.scrapeSearchPage, {
      url: 'https://propertypro.ng/property-for-sale/in/lagos',
      params: { city: '  Lagos ', propertyType: 'apartment' },
    })
    expect(res).toMatchObject({ ok: true })
    await t.run(async (ctx) => {
      const page = await ctx.db.query('searchPages').first()
      expect(page?.key).toBe('{"city":"lagos","propertyType":"apartment"}')
      expect(page?.listingIds).toHaveLength(2)
    })
  })
})
