import { useEffect, useState } from 'react'
import { Link, createFileRoute } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { convexQuery, useConvexMutation } from '@convex-dev/react-query'
import { useAction, usePaginatedQuery } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { ArrowUpRight, RefreshCw, X } from 'lucide-react'
import { api } from '../../../convex/_generated/api'
import { formatAgo } from '../../../convex/shared/freshness'
import { NOTIFICATION_KINDS, NOTIFICATION_LABELS } from '../../../convex/shared/notifications'
import type { NotificationKind } from '../../../convex/shared/notifications'
import { CHECK_FREQUENCIES, RECHECK_COST } from '../../../convex/shared/pricing'
import type { CheckFrequency } from '../../../convex/shared/pricing'
import { useNow } from '#/components/chat/useListingCards'
import { credits, money } from '#/lib/format'

export const Route = createFileRoute('/_app/dashboard')({ component: Dashboard })

type Favorite = FunctionReturnType<typeof api.favorites.list>[number]

const FREQUENCY_LABEL: Record<CheckFrequency, string> = {
  none: 'Never',
  '6h': 'Every 6 hours',
  '12h': 'Every 12 hours',
  '24h': 'Daily',
  '72h': 'Every 3 days',
  '7d': 'Weekly',
}

const STATUS_LABEL = {
  active: 'Active',
  under_offer: 'Under offer',
  removed: 'Removed',
  sold: 'Sold',
  let: 'Let',
} as const

function Dashboard() {
  const markAllRead = useConvexMutation(api.dashboard.markAllRead)
  // Opening the dashboard reads the feed, which clears the sidebar's unread badge.
  useEffect(() => {
    void markAllRead({}).catch(() => undefined)
  }, [markAllRead])

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-8 p-6 max-sm:p-4">
      <h1 className="m-0 text-2xl font-bold">Dashboard</h1>
      <Stats />
      <Favorites />
      <Feed />
    </div>
  )
}

function Stats() {
  const { data } = useQuery(convexQuery(api.dashboard.stats, {}))
  const cards = [
    ['Watching', data?.watching],
    [
      'Price drops this week',
      data && (data.priceDropsCapped ? `${data.priceDropsThisWeek}+` : data.priceDropsThisWeek),
    ],
    ['Gone', data?.gone],
    ['Free refreshes left', data?.freeRefreshesLeft],
  ] as const
  return (
    <div className="grid grid-cols-4 gap-3 max-md:grid-cols-2">
      {cards.map(([label, value]) => (
        <div key={label} className="panel p-4">
          <p className="muted m-0 text-xs">{label}</p>
          <p className="m-0 text-2xl font-bold tabular-nums">{value ?? '–'}</p>
        </div>
      ))}
    </div>
  )
}

function Favorites() {
  const { data, isPending, isError } = useQuery(convexQuery(api.favorites.list, {}))
  const now = useNow()
  return (
    <section>
      <h2 className="m-0 mb-3 text-lg font-bold">Watched listings</h2>
      {isPending ? (
        <p className="muted">Loading…</p>
      ) : isError ? (
        <p className="text-[var(--stale)]" role="alert">
          Could not load your watched listings.
        </p>
      ) : data.length === 0 ? (
        <p className="muted">
          Nothing watched yet. Tap ♡ on a listing in a chat, or Watch on a listing page.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="table w-full text-sm">
            <thead>
              <tr>
                <th>Listing</th>
                <th className="text-right">Price</th>
                <th>Status</th>
                <th>Checked</th>
                <th>Re-check</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.map((f) => (
                <FavoriteRow key={f.listingId} f={f} now={now} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

function FavoriteRow({ f, now }: { f: Favorite; now: number }) {
  const setFrequency = useConvexMutation(api.favorites.setFrequency)
  const remove = useConvexMutation(api.favorites.remove)
  const refresh = useAction(api.listings.refresh.refresh)
  const [note, setNote] = useState<string | null>(null)
  const [providersLink, setProvidersLink] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const before = f.firstPrice?.amount
  const current = f.price.amount
  const change =
    before != null && current != null && before !== current
      ? Math.round(((current - before) / before) * 100)
      : null
  const coolingDown = now < f.cooldownEndsAt

  async function run(fn: () => Promise<unknown>) {
    setBusy(true)
    setNote(null)
    setProvidersLink(null)
    try {
      await fn()
    } catch (e) {
      setNote((e as { data?: { message?: string } }).data?.message ?? 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <tr>
      <td className="min-w-56">
        <Link to="/listings/$id" params={{ id: f.listingId }} className="font-semibold">
          {f.title}
        </Link>
        <p className="muted m-0 text-xs">
          {f.siteHost}
          {f.otherSites.length > 0 && ` · also on ${f.otherSites.join(', ')}`}
        </p>
        {f.paused && (
          <p className="m-0 text-xs text-[var(--stale)]">
            Re-checks paused{f.pausedReason === 'low_credits' ? ': not enough credits' : ''}. Pick a
            frequency to resume.
          </p>
        )}
        {note && (
          <p className="m-0 text-xs" role="status">
            {note}
            {providersLink && (
              <>
                {' '}
                <Link to="." search={{ settings: 'providers' }} className="font-bold underline">
                  {providersLink}
                </Link>
              </>
            )}
          </p>
        )}
      </td>
      <td className="text-right whitespace-nowrap tabular-nums">
        {money(f.price.amount, f.price.currency, f.price.period)}
        {change !== null && (
          <span
            className="ml-2 text-xs font-bold"
            style={{ color: change < 0 ? 'var(--drop)' : 'var(--rise)' }}
          >
            {change < 0 ? '▼' : '▲'} {Math.abs(change) || '<1'}%
          </span>
        )}
      </td>
      <td className={f.gone ? 'text-[var(--stale)]' : undefined}>{STATUS_LABEL[f.status]}</td>
      <td className="whitespace-nowrap">{formatAgo(f.lastScrapedAt, now)}</td>
      <td>
        <label className="sr-only" htmlFor={`freq-${f.listingId}`}>
          Re-check frequency for {f.title}
        </label>
        <select
          id={`freq-${f.listingId}`}
          className="input py-1 text-sm"
          style={{ width: 'auto' }}
          value={f.paused ? '' : f.checkFrequency}
          disabled={busy}
          onChange={(e) =>
            run(() =>
              setFrequency({
                listingId: f.listingId,
                checkFrequency: e.target.value as CheckFrequency,
              }),
            )
          }
        >
          {f.paused && (
            <option value="" disabled>
              Paused
            </option>
          )}
          {CHECK_FREQUENCIES.map((c) => (
            <option key={c} value={c}>
              {FREQUENCY_LABEL[c]}
              {c !== 'none' && ` · up to ${credits(RECHECK_COST[c])}`}
            </option>
          ))}
        </select>
      </td>
      <td>
        <div className="flex gap-1">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-label={`Refresh ${f.title}`}
            title={coolingDown ? 'Checked recently' : 'Refresh now'}
            disabled={busy || coolingDown}
            onClick={() =>
              run(async () => {
                const res = await refresh({ listingId: f.listingId })
                setProvidersLink(res.status === 'failed' ? (res.providersLink ?? null) : null)
                setNote(
                  res.status === 'refreshed'
                    ? res.changed
                      ? 'Updated.'
                      : 'No changes.'
                    : res.status === 'failed'
                      ? res.reason
                      : res.status === 'removed'
                        ? 'No longer on the site.'
                        : 'Checked recently.',
                )
              })
            }
          >
            <RefreshCw size={15} />
          </button>
          <a
            className="btn btn-ghost btn-sm"
            href={f.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Open ${f.title} on ${f.siteHost}`}
          >
            <ArrowUpRight size={15} />
          </a>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-label={`Stop watching ${f.title}`}
            disabled={busy}
            onClick={() => run(() => remove({ listingId: f.listingId }))}
          >
            <X size={15} />
          </button>
        </div>
      </td>
    </tr>
  )
}

function Feed() {
  const [kind, setKind] = useState<NotificationKind | ''>('')
  const { results, status, loadMore } = usePaginatedQuery(
    api.dashboard.feed,
    { kind: kind || undefined },
    { initialNumItems: 20 },
  )
  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="m-0 mr-auto text-lg font-bold">Changes</h2>
        <label className="sr-only" htmlFor="feed-kind">
          Filter changes
        </label>
        <select
          id="feed-kind"
          className="input py-1 text-sm"
          style={{ width: 'auto' }}
          value={kind}
          onChange={(e) => setKind(e.target.value as NotificationKind | '')}
        >
          <option value="">All changes</option>
          {NOTIFICATION_KINDS.map((k) => (
            <option key={k} value={k}>
              {NOTIFICATION_LABELS[k]}
            </option>
          ))}
        </select>
      </div>
      {status === 'LoadingFirstPage' ? (
        <p className="muted">Loading…</p>
      ) : results.length === 0 ? (
        <p className="muted">
          No changes yet. Watched listings report price and status changes here.
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {results.map((n) => (
            <li key={n._id} className="panel flex flex-col gap-0.5 p-3">
              <div className="flex items-baseline gap-2">
                <span className="badge">
                  {NOTIFICATION_LABELS[n.kind as NotificationKind] ?? n.kind}
                </span>
                <span className="muted ml-auto text-xs">{formatAgo(n.at)}</span>
              </div>
              <p className="m-0 font-semibold">{n.title}</p>
              <p className="muted m-0 text-sm">{n.body}</p>
              {n.listingId && (
                <Link
                  to="/listings/$id"
                  params={{ id: n.listingId }}
                  className="self-start text-sm"
                >
                  View the listing
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
      {status === 'CanLoadMore' && (
        <button type="button" className="btn btn-sm mt-3" onClick={() => loadMore(20)}>
          Load more
        </button>
      )}
    </section>
  )
}
