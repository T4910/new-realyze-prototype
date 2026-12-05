import { loadScraperKey, userScraperFor } from './credentials'
import type { ScrapeProvider } from './validators'
import { ConvexError, v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { action, internalQuery, query } from './_generated/server'
import type { QueryCtx } from './_generated/server'
import type { ScrapeSearchPageResult } from './listings/pipeline'
import { failureForUser } from './listings/pipeline'
import type { PipelineError } from './listings/pipeline'
import { getViewer, requireUser } from './lib/auth'
import { requireServerSecret } from './lib/serverSecret'
import { scrapeSearchPageJob } from './scraping/jobs'
import { countryCode } from './shared/countries'
import { resolveTtls } from './shared/freshness'
import type { ListingStatus } from './shared/listing'
import { normalizeSearchParams, searchParamsKey } from './shared/searchParams'
import type { SearchParams } from './shared/searchParams'
import { buildSearchUrl } from './shared/searchUrl'
import { vSearchParams } from './validators'

/** Statuses a search can return; removed, sold and let listings are kept but never shown. */
const SEARCHABLE: ListingStatus[] = ['active', 'under_offer']
/** Rows read per status before filtering. Bounded so a query never scans the catalogue. */
const SCAN_LIMIT = 300
export const MAX_RESULTS = 50

/** What the model sees about a listing. The UI loads cards from the IDs instead. */
export type ListingSummary = {
  id: Id<'listings'>
  title: string
  price: string
  location: string
  bedrooms: number | null
  bathrooms: number | null
  propertyType: string
  listingType: string
  site: string
  hoursSinceChecked: number
}

export function summarize(l: Doc<'listings'>, now: number): ListingSummary {
  return {
    id: l._id,
    title: l.title,
    price:
      l.price.raw ||
      (l.price.amount == null ? 'Price on request' : `${l.price.currency} ${l.price.amount}`),
    location: l.location.raw,
    bedrooms: l.bedrooms,
    bathrooms: l.bathrooms,
    propertyType: l.propertyType,
    listingType: l.listingType,
    site: l.siteHost,
    hoursSinceChecked: Math.round((now - l.lastScrapedAt) / 3_600_000),
  }
}

export function matches(l: Doc<'listings'>, p: SearchParams) {
  if (!SEARCHABLE.includes(l.status)) return false
  if (p.site && l.siteHost !== p.site) return false
  if (p.country && l.countryKey && l.countryKey !== p.country) return false
  if (p.city && l.cityKey !== p.city) return false
  // Area names vary ("Lekki" vs "Lekki Phase 1"); fall back to the full text when no area was extracted.
  if (p.area && !(l.areaKey ?? l.searchText.toLowerCase()).includes(p.area)) return false
  if (p.propertyType && l.propertyType !== p.propertyType) return false
  if (p.listingType && l.listingType !== p.listingType) return false
  if (p.minBedrooms != null && (l.bedrooms == null || l.bedrooms < p.minBedrooms)) return false
  if (p.maxBedrooms != null && (l.bedrooms == null || l.bedrooms > p.maxBedrooms)) return false
  if (p.currency && l.price.currency.toUpperCase() !== p.currency) return false
  const amount = l.price.amount
  if (p.minPrice != null && (amount == null || amount < p.minPrice)) return false
  if (p.maxPrice != null && (amount == null || amount > p.maxPrice)) return false
  return true
}

async function candidates(ctx: QueryCtx, p: SearchParams) {
  const rows: Doc<'listings'>[] = []
  for (const status of SEARCHABLE) {
    if (p.city) {
      rows.push(
        ...(await ctx.db
          .query('listings')
          .withIndex('by_status_city', (q) => q.eq('status', status).eq('cityKey', p.city))
          .order('desc')
          .take(SCAN_LIMIT)),
      )
    } else if (p.area) {
      rows.push(
        ...(await ctx.db
          .query('listings')
          .withSearchIndex('search_text', (q) =>
            q.search('searchText', p.area!).eq('status', status),
          )
          .take(SCAN_LIMIT)),
      )
    } else {
      rows.push(
        ...(await ctx.db
          .query('listings')
          .withIndex('by_status_city', (q) => q.eq('status', status))
          .order('desc')
          .take(SCAN_LIMIT)),
      )
    }
  }
  return rows
}

/**
 * Indexed listings matching the params, newest first, one per duplicate group.
 */
export async function findIndexedListings(
  ctx: QueryCtx,
  params: SearchParams,
  limit = MAX_RESULTS,
) {
  const p = normalizeSearchParams(params)
  const seenGroups = new Set<string>()
  const out: Doc<'listings'>[] = []
  const rows = (await candidates(ctx, p)).sort((a, b) => b.lastScrapedAt - a.lastScrapedAt)
  for (const l of rows) {
    if (!matches(l, p)) continue
    if (l.groupId) {
      if (seenGroups.has(l.groupId)) continue
      seenGroups.add(l.groupId)
    }
    out.push(l)
  }
  return { total: out.length, listings: out.slice(0, limit) }
}

export type SiteSource = {
  site: string
  name: string
  /** When this exact search was last run live on the site, if ever. */
  cachedAt: number | null
  /** The cached results are within the site's search TTL (6 hours by default). */
  fresh: boolean
  liveSearchAvailable: boolean
}

/** The sites this search could cover, and whether each has fresh cached results. */
async function siteSources(ctx: QueryCtx, p: SearchParams, now: number): Promise<SiteSource[]> {
  const key = searchParamsKey(p)
  let sites: Doc<'siteConfigs'>[]
  if (p.site) {
    const site = await ctx.db
      .query('siteConfigs')
      .withIndex('by_host', (q) => q.eq('host', p.site!))
      .unique()
    sites = site ? [site] : []
  } else {
    const code = countryCode(p.country)
    sites = (await ctx.db.query('siteConfigs').take(100)).filter(
      (s) => s.enabled && (!code || s.country === code),
    )
  }
  const out: SiteSource[] = []
  for (const s of sites) {
    const page = await ctx.db
      .query('searchPages')
      .withIndex('by_key_site', (q) => q.eq('key', key).eq('siteHost', s.host))
      .unique()
    out.push({
      site: s.host,
      name: s.name,
      cachedAt: page?.scrapedAt ?? null,
      fresh: !!page && now - page.scrapedAt < resolveTtls(s).searchTtlMs,
      liveSearchAvailable: s.enabled && !!s.searchUrlTemplate,
    })
  }
  return out
}

/** The agent's first stop: the global index, plus which sites have fresh cached results. */
export const searchListings = query({
  args: { params: vSearchParams },
  handler: async (ctx, { params }) => {
    await requireUser(ctx)
    const now = Date.now()
    const p = normalizeSearchParams(params)
    const { total, listings } = await findIndexedListings(ctx, p)
    return {
      key: searchParamsKey(p),
      total,
      listingIds: listings.map((l) => l._id),
      listings: listings.map((l) => summarize(l, now)),
      sources: await siteSources(ctx, p, now),
    }
  },
})

export const liveSearchContext = internalQuery({
  args: { site: v.string(), params: vSearchParams },
  handler: async (ctx, { site, params }) => {
    const user = await getViewer(ctx)
    const config = await ctx.db
      .query('siteConfigs')
      .withIndex('by_host', (q) => q.eq('host', site.replace(/^www\./, '').toLowerCase()))
      .unique()
    const key = searchParamsKey(params)
    const page = config
      ? await ctx.db
          .query('searchPages')
          .withIndex('by_key_site', (q) => q.eq('key', key).eq('siteHost', config.host))
          .unique()
      : null
    return { userId: user?._id ?? null, config, page }
  },
})

export const userScraperForSite = internalQuery({
  args: { userId: v.id('users'), siteHost: v.string() },
  handler: (ctx, { userId, siteHost }) => userScraperFor(ctx, userId, siteHost),
})

export const summaries = internalQuery({
  args: { ids: v.array(v.id('listings')) },
  handler: async (ctx, { ids }) => {
    const now = Date.now()
    const rows = await Promise.all(ids.slice(0, MAX_RESULTS).map((id) => ctx.db.get(id)))
    return rows.filter((l) => l !== null).map((l) => summarize(l, now))
  },
})

export type LiveSearchResult =
  | {
      ok: true
      site: string
      cached: boolean
      count: number
      listingIds: Id<'listings'>[]
      listings: ListingSummary[]
    }
  | { ok: false; site: string; reason: string }

/**
 * Why a live search failed, for the chat model to pass on. When one of the
 * user's keys (or one they could add) is involved, it says so and where to fix it.
 */
function liveSearchReason(
  siteName: string,
  error: PipelineError,
  ownScraper: ScrapeProvider | null,
): string {
  const explained = failureForUser(error, ownScraper)
  if (!explained) return `${siteName} could not be searched (${error.kind})`
  const fix = explained.providersLink
    ? ` Tell the user they can fix this in Settings → Providers (${explained.providersLink.toLowerCase()}).`
    : ''
  return `${siteName} couldn't be searched live. ${explained.reason}${fix}`
}

/**
 * A live search on one site, for the agent's `scrapeSearchPage` tool. Returns
 * the cached page while it is fresh. Only the chat server can call it (it
 * spends our scraping quota). The scrape runs as a job, so concurrent chats
 * asking for the same search share one scrape.
 */
export const liveSearch = action({
  args: { secret: v.string(), site: v.string(), params: vSearchParams },
  handler: async (ctx, { secret, site, params }): Promise<LiveSearchResult> => {
    requireServerSecret(secret)
    const p = normalizeSearchParams(params)
    const { userId, config, page } = await ctx.runQuery(internal.search.liveSearchContext, {
      site,
      params: p,
    })
    if (!userId) throw new ConvexError({ code: 'UNAUTHENTICATED', message: 'Sign in required' })
    if (!config || !config.enabled) {
      return { ok: false, site, reason: `${site} is not a site we search` }
    }
    const now = Date.now()
    if (page && now - page.scrapedAt < resolveTtls(config).searchTtlMs) {
      const listings = await ctx.runQuery(internal.search.summaries, { ids: page.listingIds })
      return {
        ok: true,
        site: config.host,
        cached: true,
        count: page.listingIds.length,
        listingIds: page.listingIds,
        listings,
      }
    }
    if (!config.searchUrlTemplate) {
      return {
        ok: false,
        site: config.host,
        reason: `Live search is not set up for ${config.name} yet`,
      }
    }
    const siteParams = { ...p, site: config.host }
    // The user's own scraper key pays for their live searches when it fits the site.
    const keyProvider: ScrapeProvider | null = await ctx.runQuery(
      internal.search.userScraperForSite,
      { userId, siteHost: config.host },
    )
    const userKey = keyProvider ? await loadScraperKey(ctx, userId, keyProvider) : undefined
    const result: ScrapeSearchPageResult = await scrapeSearchPageJob(
      ctx,
      buildSearchUrl(config.searchUrlTemplate, siteParams),
      siteParams,
      { requestedBy: userId, userKey },
    )
    if (!result.ok) {
      return {
        ok: false,
        site: config.host,
        reason: liveSearchReason(config.name, result.error, userKey ? keyProvider : null),
      }
    }
    const listings = await ctx.runQuery(internal.search.summaries, { ids: result.listingIds })
    return {
      ok: true,
      site: config.host,
      cached: false,
      count: result.listingIds.length,
      listingIds: result.listingIds,
      listings,
    }
  },
})
