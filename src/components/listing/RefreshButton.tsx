import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useAction } from 'convex/react'
import { convexQuery } from '@convex-dev/react-query'
import { useQuery } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { errorCode } from '#/lib/convex-error'
import { useNow } from '#/components/chat/useListingCards'

function minutesLeft(until: number, now: number) {
  return Math.max(1, Math.ceil((until - now) / 60_000))
}

/**
 * Refresh for signed-in users: one-hour cooldown per listing, 20 free a day,
 * then 0.1 credits. Signed-out visitors get a sign-in link instead.
 */
export function RefreshButton({
  listingId,
  cooldownEndsAt,
  signedIn,
  returnTo,
}: {
  listingId: Id<'listings'>
  cooldownEndsAt: number
  signedIn: boolean
  returnTo: string
}) {
  const now = useNow(30_000)
  const refresh = useAction(api.listings.refresh.refresh)
  const viewer = useQuery({ ...convexQuery(api.users.viewer, {}), enabled: signedIn })
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<React.ReactNode>(null)

  if (!signedIn) {
    return (
      <Link to="/sign-in" search={{ redirect: returnTo }} className="btn btn-sm">
        <RefreshCw size={14} aria-hidden /> Sign in to refresh
      </Link>
    )
  }

  const coolingDown = now < cooldownEndsAt
  const freeLeft = viewer.data
    ? viewer.data.freeRefreshesPerDay - viewer.data.freeRefreshesUsed
    : null
  const costHint =
    freeLeft === null ? null : freeLeft > 0 ? `${freeLeft} free today` : '0.1 credits'

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        className="btn btn-sm"
        disabled={busy || coolingDown}
        title={
          coolingDown
            ? `Checked recently. Refresh again in ${minutesLeft(cooldownEndsAt, now)} min.`
            : undefined
        }
        onClick={async () => {
          setBusy(true)
          setMessage(null)
          try {
            const res = await refresh({ listingId })
            if (res.status === 'refreshed') {
              setMessage(
                res.changed
                  ? 'Updated with the latest details.'
                  : 'No changes since the last check.',
              )
            } else if (res.status === 'removed') {
              setMessage('This listing is no longer on the site.')
            } else if (res.status === 'cooldown') {
              setMessage('Someone just refreshed this. Showing the latest data.')
            } else if (res.providersLink) {
              setMessage(
                <>
                  {res.reason}{' '}
                  <Link
                    to="/c/new"
                    search={{ settings: 'providers' }}
                    className="font-semibold underline"
                  >
                    {res.providersLink}
                  </Link>
                </>,
              )
            } else {
              setMessage(res.reason)
            }
          } catch (error) {
            setMessage(
              errorCode(error) === 'INSUFFICIENT_CREDITS' ? (
                <>
                  Not enough credits.{' '}
                  <Link
                    to="/c/new"
                    search={{ settings: 'buy' }}
                    className="font-semibold underline"
                  >
                    Buy credits
                  </Link>
                </>
              ) : (
                'Could not refresh. Check your connection and try again.'
              ),
            )
          } finally {
            setBusy(false)
          }
        }}
      >
        <RefreshCw size={14} className={busy ? 'animate-spin' : ''} aria-hidden />
        {busy
          ? 'Refreshing…'
          : coolingDown
            ? `Refresh in ${minutesLeft(cooldownEndsAt, now)}m`
            : 'Refresh'}
      </button>
      {costHint && !coolingDown && <span className="muted text-xs">{costHint}</span>}
      {message && (
        <span className="text-xs" role="status">
          {message}
        </span>
      )}
    </div>
  )
}
