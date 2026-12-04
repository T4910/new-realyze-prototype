const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

/** Attempts a scrape job gets in total, the first one included. */
export const JOB_MAX_ATTEMPTS = 4
const JOB_RETRY_BASE_MS = 30 * SECOND
const JOB_RETRY_MAX_MS = 30 * MINUTE

/** Delay before the next attempt after `attempts` failed ones: 30s, 1m, 2m … capped at 30m. */
export function jobRetryDelayMs(attempts: number) {
  return Math.min(JOB_RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1), JOB_RETRY_MAX_MS)
}

/** Consecutive failures on a site before it is put in back-off. */
export const SITE_FAILURES_BEFORE_BACKOFF = 5
const SITE_BACKOFF_BASE_MS = 15 * MINUTE
const SITE_BACKOFF_MAX_MS = 24 * HOUR

/**
 * How long a site is skipped after `failures` consecutive failures, or 0 below
 * the threshold: 15m at the threshold, doubling with each further failure, capped at a day.
 */
export function siteBackoffMs(failures: number) {
  if (failures < SITE_FAILURES_BEFORE_BACKOFF) return 0
  return Math.min(
    SITE_BACKOFF_BASE_MS * 2 ** (failures - SITE_FAILURES_BEFORE_BACKOFF),
    SITE_BACKOFF_MAX_MS,
  )
}

/** A running job older than this is treated as abandoned (its action died) and can be taken over. */
export const JOB_STALE_MS = 10 * MINUTE

/** How long a caller waits on another request's in-flight job before giving up. */
export const JOB_WAIT_MS = 90 * SECOND
export const JOB_POLL_MS = 1 * SECOND
