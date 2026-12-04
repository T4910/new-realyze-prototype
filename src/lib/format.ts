import { CREDIT_UNITS } from '../../convex/shared/pricing'

export const credits = (units: number) =>
  (units / CREDIT_UNITS).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })

export function money(amount: number | null, currency: string, period?: string) {
  if (amount == null) return 'Price on request'
  let s: string
  try {
    s = new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency,
      currencyDisplay: 'narrowSymbol',
      maximumFractionDigits: 0,
      notation: amount >= 10_000_000 ? 'compact' : 'standard',
    }).format(amount)
  } catch {
    s = `${currency} ${amount.toLocaleString()}`
  }
  return period && period !== 'total' ? `${s}/${period}` : s
}

export const dateTime = (ts: number) =>
  new Date(ts).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
