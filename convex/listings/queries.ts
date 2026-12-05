import { v } from 'convex/values'
import type { Doc } from '../_generated/dataModel'
import { mutation, query } from '../_generated/server'
import type { QueryCtx } from '../_generated/server'
import { resolveTtls } from '../shared/freshness'
import type { FreshnessConfig } from '../shared/freshness'
import { MAX_GROUP_SIZE } from '../shared/duplicates'
import { cooldownEndsAt } from './refresh'

/** Most cards one call returns; the properties panel pages through more. */
export const MAX_CARDS = 100

async function firstSnapshot(ctx: QueryCtx, listingId: Doc<'listings'>['_id']) {
  return await ctx.db
    .query('listingSnapshots')
    .withIndex('by_listing', (q) => q.eq('listingId', listingId))
    .first()
}

/**
 * A site's freshness windows, from `siteConfigs` with the ADR defaults filled
 * in. Cached per query, since a page of cards repeats the same few sites.
 */
function siteTtls(ctx: QueryCtx) {
  const cache = new Map<string, Promise<FreshnessConfig>>()
  return (host: string) => {
    let ttls = cache.get(host)
    if (!ttls) {
      ttls = ctx.db
        .query('siteConfigs')
        .withIndex('by_host', (q) => q.eq('host', host))
        .unique()
        .then((site) => {
          const { listingTtlMs, hardLimitMs } = resolveTtls(site)
          return { listingTtlMs, hardLimitMs }
        })
      cache.set(host, ttls)
    }
    return ttls
  }
}

async function sourceCount(ctx: QueryCtx, l: Doc<'listings'>) {
  if (!l.groupId) return 1
  // The group row keeps its size, however many members it has.
  const group = await ctx.db.get(l.groupId)
  return Math.max(1, group?.size ?? 1)
}

export type ListingCard = {
  _id: Doc<'listings'>['_id']
  url: string
  siteHost: string
  title: string
  image: string | null
  area: string | null
  city: string | null
  locationRaw: string
  price: Doc<'listings'>['price']
  /** The price in the first snapshot, when it differs from today's. */
  firstPrice: Doc<'listings'>['price'] | null
  bedrooms: number | null
  bathrooms: number | null
  propertyType: Doc<'listings'>['propertyType']
  listingType: Doc<'listings'>['listingType']
  status: Doc<'listings'>['status']
  lastScrapedAt: number
  /** The site's freshness windows, for the freshness dot. */
  ttls: FreshnessConfig
  sources: number
}

async function toCard(
  ctx: QueryCtx,
  l: Doc<'listings'>,
  ttlsOf: ReturnType<typeof siteTtls>,
): Promise<ListingCard> {
  const first = await firstSnapshot(ctx, l._id)
  const priceChanged =
    !!first &&
    first.price.currency === l.price.currency &&
    first.price.amount !== l.price.amount &&
    first.price.amount != null &&
    l.price.amount != null
  return {
    _id: l._id,
    url: l.url,
    siteHost: l.siteHost,
    title: l.title,
    image: l.images[0] ?? null,
    area: l.location.area,
    city: l.location.city,
    locationRaw: l.location.raw,
    price: l.price,
    firstPrice: priceChanged ? first.price : null,
    bedrooms: l.bedrooms,
    bathrooms: l.bathrooms,
    propertyType: l.propertyType,
    listingType: l.listingType,
    status: l.status,
    lastScrapedAt: l.lastScrapedAt,
    ttls: await ttlsOf(l.siteHost),
    sources: await sourceCount(ctx, l),
  }
}

/**
 * Cards for listing IDs, in the order given. Chats and the properties panel
 * keep only IDs, so a card always shows the listing as it is now. Public:
 * listings are shared catalogue data.
 */
export const cards = query({
  args: { ids: v.array(v.id('listings')) },
  handler: async (ctx, { ids }) => {
    const out: ListingCard[] = []
    const ttlsOf = siteTtls(ctx)
    for (const id of ids.slice(0, MAX_CARDS)) {
      const l = await ctx.db.get(id)
      if (l) out.push(await toCard(ctx, l, ttlsOf))
    }
    return out
  },
})

/** One listing's details, for the agent's `getListing` tool and the listing page. */
export const get = query({
  args: { id: v.id('listings') },
  handler: async (ctx, { id }) => {
    const l = await ctx.db.get(id)
    if (!l) return null
    const { searchText: _searchText, ...listing } = l
    return listing
  },
})

/** Price history points shown on the listing page, newest last. */
const HISTORY_LIMIT = 100
/** Every source of the largest group fits. */
const MAX_SOURCES = MAX_GROUP_SIZE

/**
 * Everything the public listing page shows: the listing, every source in its
 * duplicate group, price history and when it can next be refreshed.
 */
export const page = query({
  args: { id: v.id('listings') },
  handler: async (ctx, { id }) => {
    const l = await ctx.db.get(id)
    if (!l) return null
    const { searchText: _searchText, ...listing } = l
    const history = (
      await ctx.db
        .query('listingSnapshots')
        .withIndex('by_listing', (q) => q.eq('listingId', id))
        .order('desc')
        .take(HISTORY_LIMIT)
    )
      .reverse()
      .map((s) => ({ at: s.at, price: s.price, status: s.status }))
    // The very first snapshot, which the history above drops once it is long.
    const first = await ctx.db
      .query('listingSnapshots')
      .withIndex('by_listing', (q) => q.eq('listingId', id))
      .first()
    const members = l.groupId
      ? await ctx.db
          .query('listings')
          .withIndex('by_group', (q) => q.eq('groupId', l.groupId))
          .take(MAX_SOURCES)
      : [l]
    const ttlsOf = siteTtls(ctx)
    const sources = await Promise.all(
      members.map(async (m) => ({
        _id: m._id,
        siteHost: m.siteHost,
        url: m.url,
        price: m.price,
        status: m.status,
        lastScrapedAt: m.lastScrapedAt,
        ttls: await ttlsOf(m.siteHost),
      })),
    )
    return {
      listing,
      ttls: await ttlsOf(l.siteHost),
      history,
      firstPrice: first?.price ?? null,
      sources,
      cooldownEndsAt: cooldownEndsAt(l),
    }
  },
})

/** Views closer together than this don't write again. */
const VIEW_WRITE_INTERVAL_MS = 10 * 60 * 1000

/**
 * A view of the listing page: the only thing that sets `lastAccessedAt`, on the
 * listing and its raw page (which keeps the raw page from being evicted).
 * Public, since signed-out visitors view listings too.
 */
export const recordView = mutation({
  args: { id: v.id('listings') },
  handler: async (ctx, { id }) => {
    const l = await ctx.db.get(id)
    if (!l) return
    const now = Date.now()
    if (l.lastAccessedAt && now - l.lastAccessedAt < VIEW_WRITE_INTERVAL_MS) return
    await ctx.db.patch(id, { lastAccessedAt: now })
    const raw = await ctx.db
      .query('rawPages')
      .withIndex('by_listing', (q) => q.eq('listingId', id))
      .first()
    if (raw) await ctx.db.patch(raw._id, { lastAccessedAt: now })
  },
})
