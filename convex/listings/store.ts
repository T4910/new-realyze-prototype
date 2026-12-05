import { v } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import { internalMutation } from '../_generated/server'
import type { MutationCtx } from '../_generated/server'
import { scheduleScoring, scoringFieldsChanged } from '../duplicates'
import { notifyWatchers } from '../lib/notify'
import { keyOf, listingSearchText, volatileChanged } from '../shared/listing'
import type { ExtractedCard, ExtractedListing } from '../shared/listing'
import { hostOf, normalizeListingUrl } from '../shared/url'
import {
  vExtractedListing,
  vListingType,
  vLocation,
  vPrice,
  vPropertyType,
  vSearchParams,
} from '../validators'

export const RAW_PAGE_BYTES = 'rawPageBytes'

function locationKeys(location: ExtractedListing['location']) {
  return {
    cityKey: keyOf(location.city),
    areaKey: keyOf(location.area),
    countryKey: keyOf(location.country),
  }
}

/**
 * Records the listing's volatile fields. When it changed from an earlier
 * version, everyone watching it is notified.
 */
async function snapshot(
  ctx: MutationCtx,
  listing: Doc<'listings'>,
  at: number,
  before?: Doc<'listings'>,
) {
  await ctx.db.insert('listingSnapshots', {
    listingId: listing._id,
    at,
    price: listing.price,
    status: listing.status,
    availability: listing.availability,
  })
  if (before) await notifyWatchers(ctx, before, listing)
}

/**
 * Inserts or updates the listing for a scraped details page, keyed by its
 * normalised URL. Writes a snapshot when the listing is new or a volatile field
 * (price, status, availability) changed. Stable fields are simply overwritten.
 */
export async function upsertListingFromDetail(
  ctx: MutationCtx,
  rawUrl: string,
  data: ExtractedListing,
  now = Date.now(),
): Promise<{ listingId: Id<'listings'>; created: boolean; changed: boolean }> {
  const url = normalizeListingUrl(rawUrl)
  const fields = {
    ...data,
    ...locationKeys(data.location),
    searchText: listingSearchText(data),
    lastScrapedAt: now,
    detailScrapedAt: now,
  }
  const existing = await ctx.db
    .query('listings')
    .withIndex('by_url', (q) => q.eq('url', url))
    .unique()

  if (!existing) {
    const listingId = await ctx.db.insert('listings', {
      url,
      siteHost: hostOf(url),
      firstSeenAt: now,
      ...fields,
    })
    await snapshot(ctx, (await ctx.db.get(listingId))!, now)
    await scheduleScoring(ctx, listingId)
    return { listingId, created: true, changed: true }
  }

  const changed = volatileChanged(existing, data)
  await ctx.db.patch(existing._id, fields)
  const updated = (await ctx.db.get(existing._id))!
  if (changed) await snapshot(ctx, updated, now, existing)
  if (scoringFieldsChanged(existing, updated)) await scheduleScoring(ctx, existing._id)
  return { listingId: existing._id, created: false, changed }
}

/**
 * Inserts or updates a listing seen as a card on a results page. A card shows
 * less than a details page, so an existing listing only gets its price
 * refreshed and its missing fields filled; richer detail data is kept.
 */
export async function upsertListingFromCard(
  ctx: MutationCtx,
  card: ExtractedCard,
  now = Date.now(),
): Promise<{ listingId: Id<'listings'>; created: boolean; changed: boolean }> {
  const url = normalizeListingUrl(card.url)
  const existing = await ctx.db
    .query('listings')
    .withIndex('by_url', (q) => q.eq('url', url))
    .unique()

  if (!existing) {
    const data: ExtractedListing = {
      title: card.title,
      description: null,
      price: card.price,
      bedrooms: card.bedrooms,
      bathrooms: card.bathrooms,
      location: card.location,
      propertyType: card.propertyType,
      listingType: card.listingType,
      status: 'active',
      availability: null,
      images: card.imageUrl ? [card.imageUrl] : [],
      amenities: [],
      contact: { name: null, phone: null, email: null },
      listedDate: null,
    }
    const listingId = await ctx.db.insert('listings', {
      url,
      siteHost: hostOf(url),
      ...data,
      ...locationKeys(data.location),
      searchText: listingSearchText(data),
      firstSeenAt: now,
      lastScrapedAt: now,
    })
    await snapshot(ctx, (await ctx.db.get(listingId))!, now)
    await scheduleScoring(ctx, listingId)
    return { listingId, created: true, changed: true }
  }

  // A card only proves the price and that the listing is still up.
  const next = { price: card.price, status: 'active' as const, availability: existing.availability }
  const changed = volatileChanged(existing, next)
  await ctx.db.patch(existing._id, {
    price: card.price,
    status: 'active',
    lastScrapedAt: now,
    bedrooms: existing.bedrooms ?? card.bedrooms,
    bathrooms: existing.bathrooms ?? card.bathrooms,
    images: existing.images.length ? existing.images : card.imageUrl ? [card.imageUrl] : [],
  })
  const updated = (await ctx.db.get(existing._id))!
  if (changed) await snapshot(ctx, updated, now, existing)
  if (scoringFieldsChanged(existing, updated)) await scheduleScoring(ctx, existing._id)
  return { listingId: existing._id, created: false, changed }
}

/**
 * Keeps one raw page per listing or search page: stores the new file, deletes
 * the previous one, and keeps the running byte total in step.
 *
 * Eviction ages a raw page by `lastAccessedAt`. A search page is only scraped
 * because someone searched, so a save counts as a view. A listing is also
 * re-scraped by re-checks nobody looks at, so its raw page keeps the listing's
 * last real view, or failing that the time its first raw page was saved.
 */
export async function replaceRawPage(
  ctx: MutationCtx,
  owner: { listingId: Id<'listings'> } | { searchPageId: Id<'searchPages'> },
  storageId: Id<'_storage'>,
  size: number,
  now = Date.now(),
) {
  const previous =
    'listingId' in owner
      ? await ctx.db
          .query('rawPages')
          .withIndex('by_listing', (q) => q.eq('listingId', owner.listingId))
          .collect()
      : await ctx.db
          .query('rawPages')
          .withIndex('by_searchPage', (q) => q.eq('searchPageId', owner.searchPageId))
          .collect()
  let lastAccessedAt = now
  if ('listingId' in owner) {
    const listing = await ctx.db.get(owner.listingId)
    const firstSaved = previous.reduce<number | undefined>(
      (t, row) => (t === undefined ? row.lastAccessedAt : Math.min(t, row.lastAccessedAt)),
      undefined,
    )
    lastAccessedAt = listing?.lastAccessedAt ?? firstSaved ?? now
  }
  let delta = size
  for (const row of previous) {
    await ctx.storage.delete(row.storageId)
    await ctx.db.delete(row._id)
    delta -= row.size
  }
  await ctx.db.insert('rawPages', { ...owner, storageId, size, lastAccessedAt })
  await addToCounter(ctx, RAW_PAGE_BYTES, delta)
}

export async function addToCounter(ctx: MutationCtx, name: string, delta: number) {
  const row = await ctx.db
    .query('counters')
    .withIndex('by_name', (q) => q.eq('name', name))
    .unique()
  if (row) await ctx.db.patch(row._id, { value: row.value + delta })
  else await ctx.db.insert('counters', { name, value: delta })
}

export const saveDetail = internalMutation({
  args: {
    url: v.string(),
    data: vExtractedListing,
    raw: v.optional(v.object({ storageId: v.id('_storage'), size: v.number() })),
  },
  handler: async (ctx, { url, data, raw }) => {
    const now = Date.now()
    const result = await upsertListingFromDetail(ctx, url, data, now)
    if (raw)
      await replaceRawPage(ctx, { listingId: result.listingId }, raw.storageId, raw.size, now)
    return result
  },
})

const vCard = v.object({
  url: v.string(),
  title: v.string(),
  price: vPrice,
  bedrooms: v.union(v.number(), v.null()),
  bathrooms: v.union(v.number(), v.null()),
  location: vLocation,
  propertyType: vPropertyType,
  listingType: vListingType,
  imageUrl: v.union(v.string(), v.null()),
})

/**
 * Saves a scraped results page: upserts each card as a listing and records the
 * page under its search key with the listing ids in page order.
 */
export const saveSearchPage = internalMutation({
  args: {
    key: v.string(),
    siteHost: v.string(),
    url: v.string(),
    params: vSearchParams,
    cards: v.array(vCard),
    raw: v.optional(v.object({ storageId: v.id('_storage'), size: v.number() })),
  },
  handler: async (ctx, { key, siteHost, url, params, cards, raw }) => {
    const now = Date.now()
    const listingIds: Id<'listings'>[] = []
    for (const card of cards) {
      let cardHost: string
      try {
        cardHost = hostOf(card.url)
      } catch {
        continue // the model returned something that isn't a URL
      }
      if (cardHost !== siteHost) continue // ads and links to other sites
      const { listingId } = await upsertListingFromCard(ctx, card, now)
      if (!listingIds.includes(listingId)) listingIds.push(listingId)
    }
    const existing = await ctx.db
      .query('searchPages')
      .withIndex('by_key_site', (q) => q.eq('key', key).eq('siteHost', siteHost))
      .unique()
    const searchPageId = existing
      ? (await ctx.db.patch(existing._id, { url, params, listingIds, scrapedAt: now }),
        existing._id)
      : await ctx.db.insert('searchPages', {
          key,
          siteHost,
          url,
          params,
          listingIds,
          scrapedAt: now,
        })
    if (raw) await replaceRawPage(ctx, { searchPageId }, raw.storageId, raw.size, now)
    return { searchPageId, listingIds }
  },
})

/** A details page that returned 404/410: keep the listing, mark it removed. */
export const markRemoved = internalMutation({
  args: { url: v.string() },
  handler: async (ctx, { url }) => {
    const listing = await ctx.db
      .query('listings')
      .withIndex('by_url', (q) => q.eq('url', normalizeListingUrl(url)))
      .unique()
    if (!listing || listing.status === 'removed') return
    const now = Date.now()
    await ctx.db.patch(listing._id, { status: 'removed', lastScrapedAt: now })
    await snapshot(ctx, (await ctx.db.get(listing._id))!, now, listing)
  },
})
