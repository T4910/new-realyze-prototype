import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { convexQuery, useConvexMutation } from '@convex-dev/react-query'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { money } from '#/lib/format'

/**
 * Pairs the scorer thinks may be the same property on another site. Anyone
 * can see them; signed-in users vote, and the votes decide whether search
 * shows the two as one result.
 */
export function PossibleDuplicates({
  listingId,
  signedIn,
  returnTo,
}: {
  listingId: Id<'listings'>
  signedIn: boolean
  returnTo: string
}) {
  const { data } = useQuery(convexQuery(api.duplicates.forListing, { listingId }))
  const vote = useConvexMutation(api.duplicates.vote)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (!data?.pairs.length) return null

  async function cast(pairId: Id<'listingDuplicates'>, same: boolean) {
    setBusy(pairId)
    setError(null)
    try {
      await vote({ pairId, same })
    } catch {
      setError('Could not save your vote. Try again.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="flex flex-col gap-2">
      <h2 className="muted m-0 text-xs font-bold tracking-wide uppercase">Possible duplicates</h2>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {data.pairs.map((p) => (
          <li key={p.pairId} className="panel flex flex-col gap-2 p-3 text-sm">
            <div className="flex items-start gap-3">
              {p.other.image && (
                <img
                  src={p.other.image}
                  alt=""
                  className="h-12 w-16 shrink-0 rounded object-cover"
                />
              )}
              <div className="min-w-0">
                <Link to="/listings/$id" params={{ id: p.other._id }} className="font-semibold">
                  {p.other.title}
                </Link>
                <p className="muted m-0 text-xs">
                  {p.other.siteHost} ·{' '}
                  {money(p.other.price.amount, p.other.price.currency, p.other.price.period)}
                  {p.status === 'confirmed' && ' · confirmed as the same property'}
                </p>
                <p className="muted m-0 text-xs">
                  Why: {p.reasons.join(', ') || 'similar details'}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs">Same property?</span>
              {signedIn ? (
                <>
                  {([true, false] as const).map((same) => (
                    <button
                      key={String(same)}
                      type="button"
                      className={`btn btn-sm ${p.myVote === same ? 'btn-primary' : ''}`}
                      aria-pressed={p.myVote === same}
                      disabled={busy === p.pairId}
                      onClick={() => cast(p.pairId, same)}
                    >
                      {same ? 'Same' : 'Different'}
                    </button>
                  ))}
                </>
              ) : (
                <Link to="/sign-in" search={{ redirect: returnTo }} className="btn btn-sm">
                  Sign in to vote
                </Link>
              )}
              <span className="muted ml-auto text-xs tabular-nums">
                {p.yes} same · {p.no} different
              </span>
            </div>
          </li>
        ))}
      </ul>
      {signedIn && !data.canVoteWithEffect && (
        <p className="muted m-0 text-xs">
          Your vote is saved, but it counts once your account is a day old and you have started a
          chat.
        </p>
      )}
      {error && (
        <p className="m-0 text-xs text-[var(--stale)]" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
