export const NOTIFICATION_KINDS = [
  'price_drop',
  'price_rise',
  'status_change',
  'back_on_market',
  'low_credits',
] as const
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number]

export const NOTIFICATION_LABELS: Record<NotificationKind, string> = {
  price_drop: 'Price drop',
  price_rise: 'Price rise',
  status_change: 'Sold / let / removed',
  back_on_market: 'Back on the market',
  low_credits: 'Low credits',
}

export const EMAIL_CADENCES = ['instant', 'daily', 'weekly', 'monthly'] as const
export type EmailCadence = (typeof EMAIL_CADENCES)[number]

export type NotificationSettings = {
  inApp: Record<NotificationKind, boolean>
  email: Record<NotificationKind, boolean>
  cadence: EmailCadence
  /** Hour of day (0-23, UTC offset applied by `timezoneOffsetMinutes`). */
  hour: number
  /** 0 = Sunday. Used for weekly. */
  weekday: number
  timezoneOffsetMinutes: number
}

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  inApp: {
    price_drop: true,
    price_rise: true,
    status_change: true,
    back_on_market: true,
    low_credits: true,
  },
  email: {
    price_drop: true,
    price_rise: false,
    status_change: true,
    back_on_market: false,
    low_credits: true,
  },
  cadence: 'daily',
  hour: 8,
  weekday: 1,
  timezoneOffsetMinutes: 60, // West Africa Time
}

/**
 * Whether a digest is due at `now` for these settings, given when the last one
 * was sent. Digests go out at the chosen local hour: every day, on the chosen
 * weekday, or on the 1st of the month.
 */
export function isDigestDue(s: NotificationSettings, now: number, lastSentAt: number | undefined) {
  if (s.cadence === 'instant') return false
  const local = new Date(now + s.timezoneOffsetMinutes * 60_000)
  if (local.getUTCHours() !== s.hour) return false
  if (s.cadence === 'weekly' && local.getUTCDay() !== s.weekday) return false
  if (s.cadence === 'monthly' && local.getUTCDate() !== 1) return false
  // Never send twice within the same window.
  const minGap = { daily: 20, weekly: 6 * 24, monthly: 27 * 24 }[s.cadence] * 3_600_000
  return lastSentAt === undefined || now - lastSentAt >= minGap
}

/** Whole hours 0–23 and weekdays 0–6; fractional values would never match the hourly digest check. */
export function isValidDigestTime(s: Pick<NotificationSettings, 'hour' | 'weekday'>) {
  return (
    Number.isInteger(s.hour) &&
    s.hour >= 0 &&
    s.hour <= 23 &&
    Number.isInteger(s.weekday) &&
    s.weekday >= 0 &&
    s.weekday <= 6
  )
}
