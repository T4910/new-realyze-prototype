/**
 * Prices and limits. Credits are stored as integer hundredths ("cents") so
 * sums never drift: 0.5 credits is 50, 0.1 credits is 10.
 */

export const CREDIT_UNITS = 100

export const WELCOME_CREDITS = 2 * CREDIT_UNITS
export const CHAT_MESSAGE_COST = 0.5 * CREDIT_UNITS
export const REFRESH_COST = 0.1 * CREDIT_UNITS
export const FREE_REFRESHES_PER_DAY = 20
export const REFRESH_COOLDOWN_MS = 60 * 60 * 1000
export const LOW_CREDITS_THRESHOLD = 1 * CREDIT_UNITS

export const CHECK_FREQUENCIES = ['none', '6h', '12h', '24h', '72h', '7d'] as const
export type CheckFrequency = (typeof CHECK_FREQUENCIES)[number]
export const DEFAULT_CHECK_FREQUENCY: CheckFrequency = '24h'

const HOUR = 60 * 60 * 1000
export const CHECK_INTERVAL_MS: Record<Exclude<CheckFrequency, 'none'>, number> = {
  '6h': 6 * HOUR,
  '12h': 12 * HOUR,
  '24h': 24 * HOUR,
  '72h': 72 * HOUR,
  '7d': 7 * 24 * HOUR,
}

/** Price per scheduled re-check. Shorter intervals cost more per check. */
export const RECHECK_COST: Record<Exclude<CheckFrequency, 'none'>, number> = {
  '6h': 10,
  '12h': 8,
  '24h': 5,
  '72h': 5,
  '7d': 5,
}

export type CreditPack = { id: string; credits: number; priceKobo: number; label: string }

/** Credit packs sold through Paystack, priced in naira (kobo = naira × 100). */
export const CREDIT_PACKS: CreditPack[] = [
  { id: 'pack_10', credits: 10 * CREDIT_UNITS, priceKobo: 5_000_00, label: '10 credits' },
  {
    id: 'pack_50',
    credits: 50 * CREDIT_UNITS,
    priceKobo: 22_500_00,
    label: '50 credits · save 10%',
  },
  {
    id: 'pack_120',
    credits: 120 * CREDIT_UNITS,
    priceKobo: 48_000_00,
    label: '120 credits · save 20%',
  },
]

export const findPack = (id: string) => CREDIT_PACKS.find((p) => p.id === id)

/** Scraping provider cost per successful page in US dollars, for the admin spend view. */
export const PROVIDER_PRICE_PER_PAGE_USD = {
  firecrawl: 0.001,
  brightdata: 0.0015,
  scrapingbee: 0.0025,
} as const

export const formatCredits = (units: number) => (units / CREDIT_UNITS).toFixed(2)
