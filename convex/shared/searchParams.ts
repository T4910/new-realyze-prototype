import { z } from 'zod'
import { LISTING_TYPES, PROPERTY_TYPES, keyOf } from './listing'

/** The normalised parameters a search is cached under. */
export const searchParamsSchema = z.object({
  site: z.string().optional().describe('Host of one site, e.g. nigeriapropertycentre.com'),
  country: z.string().optional(),
  city: z.string().optional(),
  area: z.string().optional(),
  propertyType: z.enum(PROPERTY_TYPES).optional(),
  listingType: z.enum(LISTING_TYPES).optional().describe('"sale" to buy, "rent" to rent'),
  minBedrooms: z.number().int().optional(),
  maxBedrooms: z.number().int().optional(),
  minPrice: z.number().optional(),
  maxPrice: z.number().optional(),
  currency: z.string().optional(),
})
export type SearchParams = z.infer<typeof searchParamsSchema>

export function normalizeSearchParams(p: SearchParams): SearchParams {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(p)) {
    if (v === undefined || v === null) continue
    if (typeof v === 'string') {
      const s = k === 'currency' ? v.trim().toUpperCase() : keyOf(v)
      if (s) out[k] = s
    } else out[k] = v
  }
  if (typeof out.site === 'string') out.site = (out.site as string).replace(/^www\./, '')
  return out as SearchParams
}

/**
 * A stable key for a search: the canonical JSON of the normalised params with
 * sorted keys. Two searches that mean the same thing get the same key.
 * `site` is left out: search pages and scrape jobs already record the site on
 * their own, so a search run on one site and the same search across all sites
 * share a key.
 */
export function searchParamsKey(p: SearchParams): string {
  const { site: _site, ...n } = normalizeSearchParams(p) as Record<string, unknown>
  const sorted = Object.keys(n)
    .sort()
    .map((k) => [k, n[k]])
  return JSON.stringify(Object.fromEntries(sorted))
}
