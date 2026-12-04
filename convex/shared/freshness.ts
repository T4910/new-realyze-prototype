const HOUR = 60 * 60 * 1000

export const DEFAULT_LISTING_TTL_MS = 24 * HOUR
export const DEFAULT_HARD_LIMIT_MS = 7 * 24 * HOUR
export const DEFAULT_SEARCH_TTL_MS = 6 * HOUR

export type Freshness = 'fresh' | 'aging' | 'stale'

export type FreshnessConfig = {
  listingTtlMs?: number
  hardLimitMs?: number
  searchTtlMs?: number
}

export function resolveTtls(config: FreshnessConfig | null | undefined) {
  return {
    listingTtlMs: config?.listingTtlMs ?? DEFAULT_LISTING_TTL_MS,
    hardLimitMs: config?.hardLimitMs ?? DEFAULT_HARD_LIMIT_MS,
    searchTtlMs: config?.searchTtlMs ?? DEFAULT_SEARCH_TTL_MS,
  }
}

/**
 * Green while the volatile fields are within the TTL, amber until the hard
 * limit, red after that.
 */
export function freshnessOf(
  lastScrapedAt: number,
  now: number,
  config?: FreshnessConfig | null,
): Freshness {
  const { listingTtlMs, hardLimitMs } = resolveTtls(config)
  const age = now - lastScrapedAt
  if (age < listingTtlMs) return 'fresh'
  if (age < hardLimitMs) return 'aging'
  return 'stale'
}

export function isListingFresh(
  lastScrapedAt: number,
  now: number,
  config?: FreshnessConfig | null,
) {
  return now - lastScrapedAt < resolveTtls(config).listingTtlMs
}

export function formatAgo(ts: number, now = Date.now()) {
  const s = Math.max(0, Math.round((now - ts) / 1000))
  if (s < 60) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.round(m / 60)
  if (h < 48) return `${h}h ago`
  return `${Math.round(h / 24)}d ago`
}
