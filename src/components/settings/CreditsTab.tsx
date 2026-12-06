import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { convexQuery } from '@convex-dev/react-query'
import { useConvex, usePaginatedQuery } from 'convex/react'
import { Download } from 'lucide-react'
import { Skeleton } from '#/components/ui/Skeleton'
import { api } from '../../../convex/_generated/api'
import { LEDGER_KIND_LABEL, ledgerCsv } from '../../../convex/shared/ledger'
import { LEDGER_KINDS } from '../../../convex/validators'
import type { LedgerKind } from '../../../convex/validators'
import { credits, dateTime } from '#/lib/format'

const PAGE_SIZE = 25

const SPENDING_LABEL: Partial<Record<LedgerKind, string>> = {
  chat: 'Chat messages',
  refresh: 'Refreshes',
  recheck: 'Re-checks',
}

export function CreditsTab() {
  const summaryQuery = useQuery(convexQuery(api.credits.summary, {}))
  const s = summaryQuery.data

  return (
    <div className="space-y-6">
      <h3 className="m-0 text-lg font-semibold">Credits & usage</h3>
      {summaryQuery.isPending ? (
        <div role="status" aria-label="Loading your credits" className="flex flex-col gap-6">
          <div className="grid grid-cols-3 gap-3 max-sm:grid-cols-1">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-[66px] rounded-[10px]" />
            ))}
          </div>
          <Skeleton className="h-20 w-full" />
        </div>
      ) : summaryQuery.isError || !s ? (
        <p className="text-[var(--stale)]" role="alert">
          Could not load your credits. Close settings and try again.
        </p>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-3 max-sm:grid-cols-1">
            <Stat label="Balance" value={credits(s.balance)} />
            <Stat label="Used this month" value={credits(s.usedThisMonth)} />
            <Stat
              label="Free refreshes today"
              value={`${s.freeRefreshesUsed} / ${s.freeRefreshesPerDay}`}
            />
          </div>
          <Spending spending={s.spending} />
        </>
      )}
      <Activity />
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="panel p-3">
      <p className="muted m-0 text-xs">{label}</p>
      <p className="m-0 text-xl font-semibold tabular-nums">{value}</p>
    </div>
  )
}

function Spending({ spending }: { spending: { kind: LedgerKind; amount: number }[] }) {
  const max = Math.max(...spending.map((x) => x.amount), 1)
  return (
    <section>
      <h4 className="m-0 mb-2 text-sm font-semibold">Spending, last 30 days</h4>
      <ul className="m-0 list-none space-y-2 p-0">
        {spending.map(({ kind, amount }) => (
          <li key={kind} className="grid grid-cols-[7rem_1fr_4rem] items-center gap-3 text-sm">
            <span>{SPENDING_LABEL[kind] ?? LEDGER_KIND_LABEL[kind]}</span>
            <span className="h-2 rounded-full bg-[var(--line)]" aria-hidden>
              <span
                className="block h-2 rounded-full bg-[var(--accent)]"
                style={{ width: `${(amount / max) * 100}%` }}
              />
            </span>
            <span className="text-right tabular-nums">{credits(amount)}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function Activity() {
  const [kind, setKind] = useState<LedgerKind | ''>('')
  const filter = kind || undefined
  const { results, status, loadMore } = usePaginatedQuery(
    api.credits.activity,
    { kind: filter },
    { initialNumItems: PAGE_SIZE },
  )
  const convex = useConvex()
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)

  async function exportCsv() {
    setExporting(true)
    setExportError(null)
    try {
      const { rows, truncated } = await convex.query(api.credits.exportActivity, { kind: filter })
      const blob = new Blob([ledgerCsv(rows)], { type: 'text/csv;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `realyze-credits${filter ? `-${filter}` : ''}-${new Date().toISOString().slice(0, 10)}.csv`
      a.click()
      URL.revokeObjectURL(url)
      if (truncated) setExportError('Only the latest 10,000 rows were exported.')
    } catch {
      setExportError('Could not export. Try again.')
    } finally {
      setExporting(false)
    }
  }

  return (
    <section>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h4 className="m-0 mr-auto text-sm font-semibold">Activity</h4>
        <label className="sr-only" htmlFor="ledger-kind">
          Filter by type
        </label>
        <select
          id="ledger-kind"
          className="input py-1 text-sm"
          style={{ width: 'auto' }}
          value={kind}
          onChange={(e) => setKind(e.target.value as LedgerKind | '')}
        >
          <option value="">All types</option>
          {LEDGER_KINDS.map((k) => (
            <option key={k} value={k}>
              {LEDGER_KIND_LABEL[k]}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn btn-sm"
          onClick={exportCsv}
          disabled={exporting || results.length === 0}
        >
          <Download size={14} /> {exporting ? 'Exporting…' : 'Export CSV'}
        </button>
      </div>
      {exportError && (
        <p className="mt-0 text-sm text-[var(--stale)]" role="alert">
          {exportError}
        </p>
      )}
      {status === 'LoadingFirstPage' ? (
        <div role="status" aria-label="Loading activity" className="flex flex-col gap-2">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-9 w-full" />
          ))}
        </div>
      ) : results.length === 0 ? (
        <p className="muted text-sm">No activity{filter ? ' of this type' : ''} yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="table w-full text-sm">
            <thead>
              <tr>
                <th>Date</th>
                <th>Type</th>
                <th>Description</th>
                <th className="text-right">Credits</th>
                <th className="text-right">Balance</th>
              </tr>
            </thead>
            <tbody>
              {results.map((r) => (
                <tr key={r._id}>
                  <td className="whitespace-nowrap">{dateTime(r.at)}</td>
                  <td className="whitespace-nowrap">{LEDGER_KIND_LABEL[r.kind]}</td>
                  <td>{r.description}</td>
                  <td
                    className={`text-right tabular-nums ${r.delta < 0 ? 'text-rise' : 'text-drop'}`}
                  >
                    {r.delta > 0 ? '+' : ''}
                    {credits(r.delta)}
                  </td>
                  <td className="text-right tabular-nums">{credits(r.balanceAfter)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {status === 'CanLoadMore' && (
        <button type="button" className="btn btn-sm mt-3" onClick={() => loadMore(PAGE_SIZE)}>
          Load more
        </button>
      )}
      {status === 'LoadingMore' && <p className="muted text-sm">Loading…</p>}
    </section>
  )
}
