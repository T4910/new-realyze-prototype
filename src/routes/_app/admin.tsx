import { useState } from 'react'
import { Link, createFileRoute } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { convexQuery, useConvexMutation } from '@convex-dev/react-query'
import type { FunctionReturnType } from 'convex/server'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { formatAgo } from '../../../convex/shared/freshness'
import { useNow } from '#/components/chat/useListingCards'
import { dateTime, money } from '#/lib/format'

export const Route = createFileRoute('/_app/admin')({ component: Admin })

const HOUR = 60 * 60 * 1000

function Admin() {
  const { data: viewer, isPending } = useQuery(convexQuery(api.users.viewer, {}))
  if (isPending) return <p className="muted p-6">Loading…</p>
  if (viewer?.role !== 'admin') {
    return (
      <div className="p-6">
        <h1 className="mt-0 text-2xl font-bold">Admin</h1>
        <p className="muted">Only admins can open this page.</p>
      </div>
    )
  }
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-8 p-6 max-sm:p-4">
      <h1 className="m-0 text-2xl font-bold">Admin</h1>
      <Alerts />
      <div className="grid grid-cols-2 gap-4 max-md:grid-cols-1">
        <Storage />
        <Spend />
      </div>
      <Sites />
      <Duplicates />
      <Jobs />
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="m-0 mb-3 text-lg font-bold">{title}</h2>
      {children}
    </section>
  )
}

function Alerts() {
  const { data } = useQuery(convexQuery(api.admin.alerts, {}))
  const dismiss = useConvexMutation(api.admin.dismissAlert)
  if (!data?.length) return null
  return (
    <div className="flex flex-col gap-2" role="alert">
      {data.map((a) => (
        <div key={a._id} className="panel flex items-start gap-3 border-l-4 border-l-amber-500 p-4">
          <div className="flex-1">
            <p className="m-0 font-semibold">{a.title}</p>
            <p className="muted m-0 mt-1 text-sm">{a.body}</p>
            <p className="muted m-0 mt-1 text-xs">{dateTime(a.at)}</p>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void dismiss({ alertId: a._id })}
          >
            Dismiss
          </button>
        </div>
      ))}
    </div>
  )
}

const pct = (n: number | null) => (n === null ? '–' : `${Math.round(n * 100)}%`)
const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(2)} GB`

function Storage() {
  const { data } = useQuery(convexQuery(api.admin.storage, {}))
  const share = data ? data.usedBytes / data.budgetBytes : 0
  return (
    <div className="panel p-4">
      <h2 className="m-0 mb-2 text-base font-bold">Raw page storage</h2>
      {data ? (
        <>
          <p className="m-0 text-2xl font-bold tabular-nums">
            {gb(data.usedBytes)}{' '}
            <span className="muted text-sm font-normal">of {gb(data.budgetBytes)}</span>
          </p>
          <div className="mt-2 h-2 rounded-full bg-[var(--line)]" aria-hidden>
            <div
              className={`h-2 rounded-full ${share > data.evictAt ? 'bg-[var(--stale)]' : 'bg-[var(--accent)]'}`}
              style={{ width: `${Math.min(100, share * 100)}%` }}
            />
          </div>
          <p className="muted m-0 mt-2 text-xs">
            {pct(share)} used. Eviction starts above {pct(data.evictAt)}.
          </p>
        </>
      ) : (
        <p className="muted m-0">Loading…</p>
      )}
    </div>
  )
}

function Spend() {
  const { data } = useQuery(convexQuery(api.admin.scrapingSpend, {}))
  return (
    <div className="panel p-4">
      <h2 className="m-0 mb-2 text-base font-bold">Scraping spend, last 30 days</h2>
      {data ? (
        <table className="table w-full text-sm">
          <thead>
            <tr>
              <th>Provider</th>
              <th className="text-right">Pages</th>
              <th className="text-right">Per page</th>
              <th className="text-right">Cost</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r) => (
              <tr key={r.provider}>
                <td>{r.provider}</td>
                <td className="text-right tabular-nums">
                  {r.pages.toLocaleString()}
                  {r.truncated && '+'}
                </td>
                <td className="text-right tabular-nums">${r.pricePerPage.toFixed(4)}</td>
                <td className="text-right tabular-nums">${r.usd.toFixed(2)}</td>
              </tr>
            ))}
            <tr>
              <td colSpan={3} className="font-semibold">
                Total
              </td>
              <td className="text-right font-semibold tabular-nums">${data.totalUsd.toFixed(2)}</td>
            </tr>
          </tbody>
        </table>
      ) : (
        <p className="muted m-0">Loading…</p>
      )}
    </div>
  )
}

type Site = FunctionReturnType<typeof api.admin.sites>[number]

function Sites() {
  const { data, isPending } = useQuery(convexQuery(api.admin.sites, {}))
  const now = useNow()
  return (
    <Section title="Sites">
      {isPending ? (
        <p className="muted">Loading…</p>
      ) : !data?.length ? (
        <p className="muted">No sites configured.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="table w-full text-sm">
            <thead>
              <tr>
                <th>Site</th>
                <th>Last scraped</th>
                <th className="text-right">24h</th>
                <th className="text-right">7d</th>
                <th>Provider</th>
                <th>State</th>
                <th>Listing TTL (h)</th>
                <th>Hard limit (h)</th>
                <th>Search TTL (h)</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.map((s) => (
                <SiteRow key={siteRowKey(s)} site={s} now={now} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  )
}

/** Keyed by the saved windows too, so a row's inputs reset when they change. */
const siteRowKey = (s: Site) =>
  `${s._id}:${s.ttls.listingTtlMs}:${s.ttls.hardLimitMs}:${s.ttls.searchTtlMs}`

type TtlKey = 'listingTtlMs' | 'hardLimitMs' | 'searchTtlMs'
const TTL_KEYS: TtlKey[] = ['listingTtlMs', 'hardLimitMs', 'searchTtlMs']
const TTL_LABEL: Record<TtlKey, string> = {
  listingTtlMs: 'listing TTL',
  hardLimitMs: 'hard limit',
  searchTtlMs: 'search TTL',
}
const hours = (ms: number) => String(Math.round((ms / HOUR) * 100) / 100)

function SiteRow({ site, now }: { site: Site; now: number }) {
  const update = useConvexMutation(api.admin.updateSite)
  const initial = Object.fromEntries(TTL_KEYS.map((k) => [k, hours(site.ttls[k])])) as Record<
    TtlKey,
    string
  >
  const [draft, setDraft] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const dirty = TTL_KEYS.some((k) => draft[k] !== initial[k])

  async function run(args: Omit<Parameters<typeof update>[0], 'siteId'>) {
    setSaving(true)
    setError(null)
    try {
      await update({ siteId: site._id, ...args })
    } catch (e) {
      const data = (e as { data?: { message?: string } }).data
      setError(data?.message ?? 'Could not save.')
    } finally {
      setSaving(false)
    }
  }

  function saveTtls() {
    const args: Partial<Record<TtlKey, number>> = {}
    for (const k of TTL_KEYS) {
      if (draft[k] === initial[k]) continue
      const n = Number(draft[k])
      if (!Number.isFinite(n) || n <= 0) return setError('Enter hours as a number above 0.')
      args[k] = Math.round(n * HOUR)
    }
    void run(args)
  }

  const state = !site.enabled
    ? 'Disabled'
    : site.backoffUntil
      ? `Backing off until ${dateTime(site.backoffUntil)}`
      : site.useFallback
        ? 'On fallback'
        : 'OK'

  return (
    <>
      <tr>
        <td>
          <span className="font-semibold">{site.name}</span>
          <br />
          <span className="muted text-xs">{site.host}</span>
        </td>
        <td className="whitespace-nowrap">
          {site.lastScrapedAt ? formatAgo(site.lastScrapedAt, now) : 'Never'}
        </td>
        <td className="text-right tabular-nums" title={`${site.attempts24h} attempts`}>
          {pct(site.rate24h)}
        </td>
        <td
          className="text-right tabular-nums"
          title={
            site.rate7dSampled
              ? `Newest ${site.attempts7d} attempts only`
              : `${site.attempts7d} attempts`
          }
        >
          {pct(site.rate7d)}
          {site.rate7dSampled && <span className="muted"> (sampled)</span>}
        </td>
        <td className="whitespace-nowrap">
          {site.useFallback && site.fallbackProvider ? (
            <>
              <s className="muted">{site.provider}</s> {site.fallbackProvider}
            </>
          ) : (
            <>
              {site.provider}
              {site.fallbackProvider && <span className="muted"> → {site.fallbackProvider}</span>}
            </>
          )}
        </td>
        <td className={`whitespace-nowrap ${state === 'OK' ? '' : 'text-[var(--stale)]'}`}>
          {state}
        </td>
        {TTL_KEYS.map((k) => (
          <td key={k}>
            <input
              className="input py-1 text-sm tabular-nums"
              style={{ width: '5.5rem' }}
              inputMode="decimal"
              aria-label={`${site.host} ${TTL_LABEL[k]} in hours`}
              value={draft[k]}
              onChange={(e) => setDraft({ ...draft, [k]: e.target.value })}
            />
            {site.custom[k] && (
              <button
                type="button"
                className="btn btn-ghost btn-sm px-1 text-xs"
                title="Back to the default"
                disabled={saving}
                onClick={() => void run({ [k]: null })}
              >
                default
              </button>
            )}
          </td>
        ))}
        <td className="whitespace-nowrap">
          <div className="flex gap-1">
            {dirty && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={saving}
                onClick={saveTtls}
              >
                Save
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm"
              disabled={saving}
              onClick={() => void run({ enabled: !site.enabled })}
            >
              {site.enabled ? 'Disable' : 'Enable'}
            </button>
            {(site.useFallback || site.backoffUntil) && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={saving}
                onClick={() => void run({ resetFallback: true })}
              >
                Reset
              </button>
            )}
          </div>
        </td>
      </tr>
      {error && (
        <tr>
          <td colSpan={10} className="text-xs text-[var(--stale)]" role="alert">
            {site.host}: {error}
          </td>
        </tr>
      )}
    </>
  )
}

const PAIR_STATUSES = ['suggested', 'confirmed', 'rejected'] as const
type PairStatus = (typeof PAIR_STATUSES)[number]
const PAIR_LABEL: Record<PairStatus, string> = {
  suggested: 'Open',
  confirmed: 'Confirmed',
  rejected: 'Rejected',
}

function Duplicates() {
  const [status, setStatus] = useState<PairStatus>('suggested')
  const { data, isPending } = useQuery(convexQuery(api.admin.duplicatePairs, { status }))
  const decide = useConvexMutation(api.duplicates.adminDecide)
  const [busy, setBusy] = useState<Id<'listingDuplicates'> | null>(null)

  async function set(pairId: Id<'listingDuplicates'>, next: PairStatus) {
    setBusy(pairId)
    try {
      await decide({ pairId, status: next })
    } finally {
      setBusy(null)
    }
  }

  return (
    <Section title="Duplicate pairs">
      <div className="mb-3 flex gap-1" role="tablist">
        {PAIR_STATUSES.map((s) => (
          <button
            key={s}
            type="button"
            role="tab"
            aria-selected={status === s}
            className={`btn btn-sm ${status === s ? 'btn-primary' : ''}`}
            onClick={() => setStatus(s)}
          >
            {PAIR_LABEL[s]}
          </button>
        ))}
      </div>
      {isPending ? (
        <p className="muted">Loading…</p>
      ) : !data?.length ? (
        <p className="muted">No {PAIR_LABEL[status].toLowerCase()} pairs.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="table w-full text-sm">
            <thead>
              <tr>
                <th>Listing A</th>
                <th>Listing B</th>
                <th className="text-right">Score</th>
                <th className="text-right">Votes</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.map((p) => (
                <tr key={p._id}>
                  {[p.a, p.b].map((l) => (
                    <td key={l._id}>
                      <Link to="/listings/$id" params={{ id: l._id }}>
                        {l.title}
                      </Link>
                      <br />
                      <span className="muted text-xs">
                        {l.siteHost}
                        {l.price && ` · ${money(l.price.amount, l.price.currency, l.price.period)}`}
                      </span>
                    </td>
                  ))}
                  <td className="text-right tabular-nums" title={p.reasons.join(', ')}>
                    {pct(p.score)}
                  </td>
                  <td className="text-right whitespace-nowrap tabular-nums">
                    {p.yes} same · {p.no} different
                    {p.overridden && <span className="muted block text-xs">admin decided</span>}
                  </td>
                  <td className="whitespace-nowrap">
                    <div className="flex gap-1">
                      {status !== 'confirmed' && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={busy === p._id}
                          onClick={() => void set(p._id, 'confirmed')}
                        >
                          Confirm
                        </button>
                      )}
                      {status !== 'rejected' && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={busy === p._id}
                          onClick={() => void set(p._id, 'rejected')}
                        >
                          Reject
                        </button>
                      )}
                      {p.overridden && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={busy === p._id}
                          onClick={() => void set(p._id, 'suggested')}
                        >
                          Let votes decide
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  )
}

function Jobs() {
  const { data, isPending } = useQuery(convexQuery(api.admin.recentJobs, {}))
  const now = useNow()
  return (
    <Section title="Recent scrape jobs">
      {isPending ? (
        <p className="muted">Loading…</p>
      ) : !data?.length ? (
        <p className="muted">No scrape jobs yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="table w-full text-sm">
            <thead>
              <tr>
                <th>When</th>
                <th>Status</th>
                <th>Site</th>
                <th>URL</th>
                <th className="text-right">Tries</th>
                <th>Provider</th>
                <th>Error</th>
              </tr>
            </thead>
            <tbody>
              {data.map((j) => (
                <tr key={j._id}>
                  <td className="whitespace-nowrap">{formatAgo(j.at, now)}</td>
                  <td className={j.status === 'failed' ? 'text-[var(--stale)]' : ''}>{j.status}</td>
                  <td>{j.siteHost}</td>
                  <td className="max-w-[18rem] truncate" title={j.url}>
                    {j.listingId ? (
                      <Link to="/listings/$id" params={{ id: j.listingId }}>
                        {j.kind === 'search' ? 'Search page' : j.url}
                      </Link>
                    ) : (
                      j.url
                    )}
                  </td>
                  <td className="text-right tabular-nums">{j.attempts}</td>
                  <td>
                    {j.provider ?? '–'}
                    {j.payer === 'user_key' && <span className="muted text-xs"> (user key)</span>}
                  </td>
                  <td className="max-w-[16rem] truncate" title={j.error?.message}>
                    {j.error ? `${j.error.kind}: ${j.error.message}` : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  )
}
