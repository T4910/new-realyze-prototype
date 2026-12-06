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
import { Notice, Page, PageSection } from '#/components/ui/Page'
import { Skeleton } from '#/components/ui/Skeleton'
import { credits, money } from '#/lib/format'
import { preload, q } from '#/lib/preload'

export const Route = createFileRoute('/_app/dashboard')({
  loader: ({ context }) =>
    preload(context.queryClient, [q(api.dashboard.stats, {}), q(api.favorites.list, {})]),
  component: Dashboard,
})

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
    <Page title="Dashboard" description="The homes you watch, and what changed.">
      <Stats />
      <Favorites />
      <Feed />
    </Page>
  )
}

function Stats() {
  const { data, isError } = useQuery(convexQuery(api.dashboard.stats, {}))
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
    <dl className="panel m-0 grid grid-cols-2 overflow-hidden lg:grid-cols-4">
      {cards.map(([label, value], i) => (
        <div
          key={label}
          className={`flex flex-col gap-1 p-4 sm:p-5 ${i % 2 ? 'border-l border-[var(--line)]' : ''} ${i >= 2 ? 'max-lg:border-t max-lg:border-[var(--line)] lg:border-l lg:border-[var(--line)]' : ''}`}
        >
          <dt className="muted text-xs sm:text-sm">{label}</dt>
          <dd className="m-0 text-2xl font-semibold tabular-nums sm:text-3xl">
            {value ?? (isError ? '–' : <Skeleton className="my-1.5 h-6 w-10" />)}
          </dd>
        </div>
      ))}
    </dl>
  )
}

/** Watched listings: a table from xl up, stacked rows below it. Header and rows share these columns. */
const FAV_COLUMNS =
  'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 xl:grid-cols-[minmax(0,1fr)_8.5rem_6.5rem_6rem_14rem_6.5rem]'

function Favorites() {
  const { data, isPending, isError } = useQuery(convexQuery(api.favorites.list, {}))
  const now = useNow()
  return (
    <PageSection title="Watched listings">
      {isPending ? (
        <div className="panel divide-y divide-[var(--line)]" role="status" aria-label="Loading">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex items-center gap-4 p-4">
              <div className="flex flex-1 flex-col gap-2">
                <Skeleton className="h-4 w-1/2" />
                <Skeleton className="h-3 w-1/4" />
              </div>
              <Skeleton className="h-8 w-40 max-sm:hidden" />
            </div>
          ))}
        </div>
      ) : isError ? (
        <Notice tone="error">
          Could not load your watched listings. Refresh the page to try again.
        </Notice>
      ) : data.length === 0 ? (
        <Notice>
          Nothing watched yet. Tap ♡ on a listing in a chat, or Watch on a listing page.
        </Notice>
      ) : (
        <div className="panel">
          <div
            className={`${FAV_COLUMNS} border-b border-[var(--line)] px-4 py-2.5 text-xs font-medium text-[var(--ink-faint)] max-xl:hidden`}
            aria-hidden
          >
            <span>Listing</span>
            <span className="text-right">Price</span>
            <span>Status</span>
            <span>Checked</span>
            <span>Re-check</span>
            <span />
          </div>
          <ul className="m-0 list-none divide-y divide-[var(--line)] p-0">
            {data.map((f) => (
              <FavoriteRow key={f.listingId} f={f} now={now} />
            ))}
          </ul>
        </div>
      )}
    </PageSection>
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

  const price = (
    <>
      <span className="font-medium">{money(f.price.amount, f.price.currency, f.price.period)}</span>
      {change !== null && (
        <span
          className="ml-1.5 text-xs font-semibold"
          style={{ color: change < 0 ? 'var(--drop)' : 'var(--rise)' }}
        >
          {change < 0 ? '▼' : '▲'} {Math.abs(change) || '<1'}%
        </span>
      )}
    </>
  )
  const status = (
    <span className={f.gone ? 'text-[var(--stale)]' : undefined}>{STATUS_LABEL[f.status]}</span>
  )

  return (
    <li className={`${FAV_COLUMNS} px-4 py-3.5 text-sm`}>
      <div className="col-span-2 min-w-0 xl:col-span-1">
        <Link
          to="/listings/$id"
          params={{ id: f.listingId }}
          className="block truncate font-medium text-[var(--ink)] no-underline hover:text-[var(--accent-strong)]"
          title={f.title}
        >
          {f.title}
        </Link>
        <p className="muted m-0 truncate text-xs">
          {f.siteHost}
          {f.otherSites.length > 0 && `, also on ${f.otherSites.join(', ')}`}
        </p>
        {f.paused && (
          <p className="m-0 mt-1 text-xs text-[var(--stale)]">
            Re-checks paused{f.pausedReason === 'low_credits' ? ': not enough credits' : ''}. Pick a
            frequency to resume.
          </p>
        )}
        {note && (
          <p className="m-0 mt-1 text-xs" role="status">
            {note}
            {providersLink && (
              <>
                {' '}
                <Link to="." search={{ settings: 'providers' }} className="font-semibold underline">
                  {providersLink}
                </Link>
              </>
            )}
          </p>
        )}
      </div>
      <p className="col-span-2 m-0 flex flex-wrap items-baseline gap-x-3 gap-y-1 tabular-nums xl:hidden">
        <span>{price}</span>
        <span className="muted">{status}</span>
        <span className="muted">Checked {formatAgo(f.lastScrapedAt, now)}</span>
      </p>
      <span className="text-right whitespace-nowrap tabular-nums max-xl:hidden">{price}</span>
      <span className="max-xl:hidden">{status}</span>
      <span className="muted whitespace-nowrap max-xl:hidden">
        {formatAgo(f.lastScrapedAt, now)}
      </span>
      <div className="min-w-0">
        <label className="sr-only" htmlFor={`freq-${f.listingId}`}>
          Re-check frequency for {f.title}
        </label>
        <select
          id={`freq-${f.listingId}`}
          className="input min-h-8 py-1 text-[13px] max-sm:w-full sm:max-w-56 xl:max-w-none"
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
              {c !== 'none' && `, up to ${credits(RECHECK_COST[c])}`}
            </option>
          ))}
        </select>
      </div>
      <div className="flex justify-end gap-0.5">
        <button
          type="button"
          className="btn btn-ghost btn-icon"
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
          <RefreshCw size={15} className={busy ? 'animate-spin' : undefined} />
        </button>
        <a
          className="btn btn-ghost btn-icon"
          href={f.url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Open ${f.title} on ${f.siteHost}`}
          title={`Open on ${f.siteHost}`}
        >
          <ArrowUpRight size={15} />
        </a>
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          aria-label={`Stop watching ${f.title}`}
          title="Stop watching"
          disabled={busy}
          onClick={() => run(() => remove({ listingId: f.listingId }))}
        >
          <X size={15} />
        </button>
      </div>
    </li>
  )
}

function Feed() {
  const [kind, setKind] = useState<NotificationKind | ''>('')
  const { results, status, loadMore } = usePaginatedQuery(
    api.dashboard.feed,
    { kind: kind || undefined },
    { initialNumItems: 20 },
  )
  const now = useNow()
  return (
    <PageSection
      title="Changes"
      actions={
        <>
          <label className="sr-only" htmlFor="feed-kind">
            Filter changes
          </label>
          <select
            id="feed-kind"
            className="input min-h-8 w-auto py-1 text-[13px]"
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
        </>
      }
    >
      {status === 'LoadingFirstPage' ? (
        <div className="panel divide-y divide-[var(--line)]" role="status" aria-label="Loading">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex flex-col gap-2 p-4">
              <Skeleton className="h-4 w-20" />
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-3 w-1/2" />
            </div>
          ))}
        </div>
      ) : results.length === 0 ? (
        <Notice>
          {kind
            ? 'No changes of this kind yet.'
            : 'No changes yet. Watched listings report price and status changes here.'}
        </Notice>
      ) : (
        <ul className="panel m-0 list-none divide-y divide-[var(--line)] p-0">
          {results.map((n) => (
            <li key={n._id} className="flex flex-col gap-1 p-4">
              <div className="flex items-center gap-2">
                <span className="badge">
                  {NOTIFICATION_LABELS[n.kind as NotificationKind] ?? n.kind}
                </span>
                <span className="ml-auto text-xs text-[var(--ink-faint)]">
                  {formatAgo(n.at, now)}
                </span>
              </div>
              <p className="m-0 font-medium">{n.title}</p>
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
      {(status === 'CanLoadMore' || status === 'LoadingMore') && (
        <button
          type="button"
          className="btn btn-sm self-start"
          disabled={status === 'LoadingMore'}
          onClick={() => loadMore(20)}
        >
          {status === 'LoadingMore' ? 'Loading…' : 'Load more'}
        </button>
      )}
    </PageSection>
  )
}
