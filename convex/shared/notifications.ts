export const NOTIFICATION_KINDS = [
  'price_drop',
  'price_rise',
  'status_change',
  'removed',
  'back_on_market',
  'low_credits',
] as const
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number]
/** Kinds a change to a listing can produce (everything but account notices). */
export const LISTING_CHANGE_KINDS = [
  'price_drop',
  'price_rise',
  'status_change',
  'removed',
  'back_on_market',
] as const satisfies readonly NotificationKind[]
export type ListingChangeKind = (typeof LISTING_CHANGE_KINDS)[number]

export const NOTIFICATION_LABELS: Record<NotificationKind, string> = {
  price_drop: 'Price drop',
  price_rise: 'Price rise',
  status_change: 'Sold / let',
  removed: 'Taken down',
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
    removed: true,
    back_on_market: true,
    low_credits: true,
  },
  email: {
    price_drop: true,
    price_rise: false,
    status_change: true,
    removed: false,
    back_on_market: false,
    low_credits: false,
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

type ChangeSide = {
  title: string
  price: { amount: number | null; currency: string }
  status: 'active' | 'under_offer' | 'removed' | 'sold' | 'let'
}

export type ListingChange = {
  kind: ListingChangeKind
  title: string
  body: string
}

const GONE = new Set(['removed', 'sold', 'let'])
const GONE_LABEL = { removed: 'was taken down', sold: 'was sold', let: 'was let' } as const

function formatAmount(amount: number, currency: string) {
  try {
    return new Intl.NumberFormat('en', {
      style: 'currency',
      currency,
      currencyDisplay: 'narrowSymbol',
      maximumFractionDigits: 0,
    }).format(amount)
  } catch {
    return `${currency} ${amount.toLocaleString('en')}`
  }
}

/**
 * The notifications a change between two versions of a listing produces: a
 * price drop or rise (same currency only), the listing going (sold, let or
 * removed), or coming back on the market.
 */
export function listingChanges(before: ChangeSide, after: ChangeSide): ListingChange[] {
  const out: ListingChange[] = []
  const a = before.price
  const b = after.price
  if (a.amount != null && b.amount != null && a.currency === b.currency && a.amount !== b.amount) {
    const from = formatAmount(a.amount, a.currency)
    const to = formatAmount(b.amount, b.currency)
    out.push(
      b.amount < a.amount
        ? {
            kind: 'price_drop',
            title: `Price drop: ${after.title}`,
            body: `Now ${to}, down from ${from}.`,
          }
        : {
            kind: 'price_rise',
            title: `Price rise: ${after.title}`,
            body: `Now ${to}, up from ${from}.`,
          },
    )
  }
  if (before.status !== after.status) {
    if (GONE.has(after.status) && !GONE.has(before.status)) {
      const what = GONE_LABEL[after.status as keyof typeof GONE_LABEL]
      out.push({
        kind: after.status === 'removed' ? 'removed' : 'status_change',
        title: `${after.title} ${what}`,
        body: `The listing ${what}.`,
      })
    } else if (GONE.has(before.status) && !GONE.has(after.status)) {
      out.push({
        kind: 'back_on_market',
        title: `Back on the market: ${after.title}`,
        body: 'The listing is available again.',
      })
    }
  }
  return out
}

/** Stored settings, which may predate a kind. */
export type StoredNotificationSettings = Omit<NotificationSettings, 'inApp' | 'email'> & {
  inApp: Partial<Record<NotificationKind, boolean>>
  email: Partial<Record<NotificationKind, boolean>>
}

/** A user's settings with every kind present: kinds added later take their default. */
export function withDefaults(stored: StoredNotificationSettings | undefined): NotificationSettings {
  if (!stored) return DEFAULT_NOTIFICATION_SETTINGS
  return {
    ...stored,
    inApp: { ...DEFAULT_NOTIFICATION_SETTINGS.inApp, ...stored.inApp },
    email: { ...DEFAULT_NOTIFICATION_SETTINGS.email, ...stored.email },
  }
}
