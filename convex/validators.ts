import { v } from 'convex/values'
import { LISTING_STATUSES, LISTING_TYPES, PRICE_PERIODS, PROPERTY_TYPES } from './shared/listing'
import { CHECK_FREQUENCIES } from './shared/pricing'
import { EMAIL_CADENCES, LISTING_CHANGE_KINDS, NOTIFICATION_KINDS } from './shared/notifications'

const literals = <T extends string>(xs: readonly T[]) => v.union(...xs.map((x) => v.literal(x)))

export const vPropertyType = literals(PROPERTY_TYPES)
export const vListingType = literals(LISTING_TYPES)
export const vListingStatus = literals(LISTING_STATUSES)
export const vPricePeriod = literals(PRICE_PERIODS)
export const vCheckFrequency = literals(CHECK_FREQUENCIES)
export const vNotificationKind = literals(NOTIFICATION_KINDS)
export const vListingChangeKind = literals(LISTING_CHANGE_KINDS)
export const vEmailCadence = literals(EMAIL_CADENCES)

export const SCRAPE_PROVIDERS = ['firecrawl', 'brightdata', 'scrapingbee'] as const
export type ScrapeProvider = (typeof SCRAPE_PROVIDERS)[number]
export const vScrapeProvider = literals(SCRAPE_PROVIDERS)

export const CREDENTIAL_PROVIDERS = [
  'openai',
  'anthropic',
  'gemini',
  'openrouter',
  'chatgpt',
  'firecrawl',
  'brightdata',
  'scrapingbee',
] as const
export type CredentialProvider = (typeof CREDENTIAL_PROVIDERS)[number]
export const vCredentialProvider = literals(CREDENTIAL_PROVIDERS)

export const LEDGER_KINDS = [
  'welcome',
  'chat',
  'refresh',
  'recheck',
  'purchase',
  'auto_topup',
  'admin_adjustment',
  'refund',
] as const
export type LedgerKind = (typeof LEDGER_KINDS)[number]
export const vLedgerKind = literals(LEDGER_KINDS)

export const vPrice = v.object({
  amount: v.union(v.number(), v.null()),
  currency: v.string(),
  period: vPricePeriod,
  raw: v.string(),
})

export const vLocation = v.object({
  country: v.union(v.string(), v.null()),
  region: v.union(v.string(), v.null()),
  city: v.union(v.string(), v.null()),
  area: v.union(v.string(), v.null()),
  raw: v.string(),
})

export const vExtractedListing = v.object({
  title: v.string(),
  description: v.union(v.string(), v.null()),
  price: vPrice,
  bedrooms: v.union(v.number(), v.null()),
  bathrooms: v.union(v.number(), v.null()),
  location: vLocation,
  propertyType: vPropertyType,
  listingType: vListingType,
  status: vListingStatus,
  availability: v.union(v.string(), v.null()),
  images: v.array(v.string()),
  amenities: v.array(v.string()),
  contact: v.object({
    name: v.union(v.string(), v.null()),
    phone: v.union(v.string(), v.null()),
    email: v.union(v.string(), v.null()),
  }),
  listedDate: v.union(v.string(), v.null()),
})

const kindFlags = v.object({
  price_drop: v.boolean(),
  price_rise: v.boolean(),
  status_change: v.boolean(),
  /** Added later: settings saved before it fall back to the default. */
  removed: v.optional(v.boolean()),
  back_on_market: v.boolean(),
  low_credits: v.boolean(),
})

export const vNotificationSettings = v.object({
  inApp: kindFlags,
  email: kindFlags,
  cadence: vEmailCadence,
  hour: v.number(),
  weekday: v.number(),
  timezoneOffsetMinutes: v.number(),
})

export const vSearchParams = v.object({
  site: v.optional(v.string()),
  country: v.optional(v.string()),
  city: v.optional(v.string()),
  area: v.optional(v.string()),
  propertyType: v.optional(vPropertyType),
  listingType: v.optional(vListingType),
  minBedrooms: v.optional(v.number()),
  maxBedrooms: v.optional(v.number()),
  minPrice: v.optional(v.number()),
  maxPrice: v.optional(v.number()),
  currency: v.optional(v.string()),
})

/** A duplicate pair's status. */
export const vPairStatus = v.union(
  v.literal('suggested'),
  v.literal('confirmed'),
  v.literal('rejected'),
)
