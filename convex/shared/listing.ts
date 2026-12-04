import { z } from 'zod'

export const PROPERTY_TYPES = [
  'apartment',
  'house',
  'duplex',
  'bungalow',
  'terrace',
  'penthouse',
  'studio',
  'room',
  'land',
  'commercial',
  'office',
  'shop',
  'warehouse',
  'other',
] as const
export type PropertyType = (typeof PROPERTY_TYPES)[number]

export const LISTING_TYPES = ['sale', 'rent', 'shortlet', 'unknown'] as const
export type ListingType = (typeof LISTING_TYPES)[number]

export const LISTING_STATUSES = ['active', 'under_offer', 'removed', 'sold', 'let'] as const
export type ListingStatus = (typeof LISTING_STATUSES)[number]
/** Statuses that keep a listing out of new searches. */
export const INACTIVE_STATUSES: ListingStatus[] = ['removed', 'sold', 'let']

export const PRICE_PERIODS = ['total', 'year', 'month', 'week', 'day'] as const

export const priceSchema = z.object({
  amount: z
    .number()
    .nonnegative()
    .nullable()
    .describe('Numeric price, null when "price on request"'),
  currency: z.string().length(3).describe('ISO 4217 code, e.g. NGN, USD, GBP'),
  period: z.enum(PRICE_PERIODS).describe('"total" for a sale price, otherwise the rent period'),
  raw: z.string().describe('The price exactly as written on the page'),
})

export const locationSchema = z.object({
  country: z.string().nullable(),
  region: z.string().nullable().describe('State or region, e.g. Lagos'),
  city: z.string().nullable(),
  area: z.string().nullable().describe('Neighbourhood, e.g. Lekki Phase 1'),
  raw: z.string(),
})

/** What extraction produces from one listing details page. */
export const extractedListingSchema = z.object({
  title: z.string(),
  description: z.string().nullable(),
  price: priceSchema,
  bedrooms: z.number().int().nonnegative().nullable(),
  bathrooms: z.number().int().nonnegative().nullable(),
  location: locationSchema,
  propertyType: z.enum(PROPERTY_TYPES),
  listingType: z.enum(LISTING_TYPES),
  status: z
    .enum(LISTING_STATUSES)
    .describe('"active" unless the page says sold, let, under offer or removed'),
  availability: z.string().nullable().describe('e.g. "Available now", "From March"'),
  images: z.array(z.string()).describe('Absolute image URLs'),
  amenities: z.array(z.string()),
  contact: z.object({
    name: z.string().nullable(),
    phone: z.string().nullable(),
    email: z.string().nullable(),
  }),
  listedDate: z.string().nullable().describe('ISO date when the advert was posted, if shown'),
})
export type ExtractedListing = z.infer<typeof extractedListingSchema>

/**
 * What extraction produces from a search results page: one card per listing,
 * with whatever the card shows. Fields a card doesn't show are null; they are
 * filled in when the details page is scraped.
 */
export const extractedCardSchema = z.object({
  url: z.string().describe('Absolute URL of the listing details page'),
  title: z.string(),
  price: priceSchema,
  bedrooms: z.number().int().nonnegative().nullable(),
  bathrooms: z.number().int().nonnegative().nullable(),
  location: locationSchema,
  propertyType: z.enum(PROPERTY_TYPES),
  listingType: z.enum(LISTING_TYPES),
  imageUrl: z.string().nullable(),
})
export type ExtractedCard = z.infer<typeof extractedCardSchema>

export const extractedSearchPageSchema = z.object({
  listings: z.array(extractedCardSchema),
})
export type ExtractedSearchPage = z.infer<typeof extractedSearchPageSchema>

export type VolatileFields = {
  price: { amount: number | null; currency: string; period: string }
  status: ListingStatus
  availability: string | null
}

export function volatileChanged(a: VolatileFields, b: VolatileFields) {
  return (
    a.price.amount !== b.price.amount ||
    a.price.currency !== b.price.currency ||
    a.price.period !== b.price.period ||
    a.status !== b.status ||
    (a.availability ?? null) !== (b.availability ?? null)
  )
}

/** Lower-cased, trimmed, single-spaced. Used for filter keys. */
export const keyOf = (s: string | null | undefined) =>
  s ? s.trim().toLowerCase().replace(/\s+/g, ' ') : undefined

/** The text the full-text search index matches against. */
export function listingSearchText(l: {
  title: string
  description?: string | null
  location: { raw: string; area?: string | null; city?: string | null; region?: string | null }
  propertyType: string
  listingType: string
  amenities?: string[]
}) {
  return [
    l.title,
    l.location.area,
    l.location.city,
    l.location.region,
    l.location.raw,
    l.propertyType,
    l.listingType,
    ...(l.amenities ?? []),
    l.description?.slice(0, 2000),
  ]
    .filter(Boolean)
    .join(' \n')
}
