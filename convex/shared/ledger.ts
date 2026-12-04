import type { LedgerKind } from '../validators'
import { CREDIT_UNITS } from './pricing'

export const LEDGER_KIND_LABEL: Record<LedgerKind, string> = {
  welcome: 'Welcome credits',
  chat: 'Chat message',
  refresh: 'Refresh',
  recheck: 'Re-check',
  purchase: 'Purchase',
  auto_topup: 'Auto top-up',
  admin_adjustment: 'Adjustment',
  refund: 'Refund',
}

export type CsvLedgerRow = {
  at: number
  kind: LedgerKind
  delta: number
  balanceAfter: number
  description: string
}

/** Quotes a CSV field when needed, and defuses spreadsheet formulas. */
function field(value: string) {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

const units = (n: number) => (n / CREDIT_UNITS).toFixed(2)

/** The activity log as CSV: one line per row given, in order, after a header. */
export function ledgerCsv(rows: CsvLedgerRow[]) {
  const lines = [['Date (UTC)', 'Type', 'Description', 'Credits', 'Balance after'].join(',')]
  for (const r of rows) {
    lines.push(
      [
        new Date(r.at).toISOString(),
        field(LEDGER_KIND_LABEL[r.kind]),
        field(r.description),
        units(r.delta),
        units(r.balanceAfter),
      ].join(','),
    )
  }
  return `${lines.join('\r\n')}\r\n`
}
