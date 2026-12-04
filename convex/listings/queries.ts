import { v } from 'convex/values'
import type { Doc } from '../_generated/dataModel'
import { query } from '../_generated/server'
import type { QueryCtx } from '../_generated/server'

/** Most cards one call returns; the properties panel pages through more. */
export const MAX_CARDS = 100

async function firstSnapshot(ctx: QueryCtx, listingId: Doc<'listings'>['_id']) {
  return await ctx.db
    .query('listingSnapshots')
    .withIndex('by_listing', (q) => q.eq('listingId', listingId))
    .first()
}

async function sourceCount(ctx: QueryCtx, l: Doc<'listings'>) {
  if (!l.groupId) return 1
  const members = await ctx.db
    .query('listings')
    .withIndex('by_group', (q) => q.eq('groupId', l.groupId))
    .take(50)
  return Math.max(1, members.length)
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
  sources: number
}

async function toCard(ctx: QueryCtx, l: Doc<'listings'>): Promise<ListingCard> {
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
    for (const id of ids.slice(0, MAX_CARDS)) {
      const l = await ctx.db.get(id)
      if (l) out.push(await toCard(ctx, l))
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
