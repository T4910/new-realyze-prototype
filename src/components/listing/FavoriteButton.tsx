import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { convexQuery, useConvexMutation } from '@convex-dev/react-query'
import { Bell, BellRing, Heart } from 'lucide-react'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'

/**
 * Watches or unwatches a listing (a favorite): ♡ on cards and in the panel,
 * "Watch" on the listing page. Watched listings are re-checked and changes
 * show on the dashboard. Only rendered for signed-in users.
 */
export function FavoriteButton({
  listingId,
  title,
  variant = 'icon',
}: {
  listingId: Id<'listings'>
  title: string
  variant?: 'icon' | 'watch'
}) {
  const watched = useQuery(convexQuery(api.favorites.watchedIds, {}))
  const isWatched = watched.data?.includes(listingId) ?? false
  const add = useConvexMutation(api.favorites.add)
  const remove = useConvexMutation(api.favorites.remove)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function toggle() {
    setBusy(true)
    setError(null)
    try {
      await (isWatched ? remove({ listingId }) : add({ listingId }))
    } catch (e) {
      setError(
        (e as { data?: { message?: string } }).data?.message ?? 'Could not update. Try again.',
      )
    } finally {
      setBusy(false)
    }
  }

  const label = isWatched ? `Stop watching ${title}` : `Watch ${title}`
  const hint =
    error ??
    (isWatched ? 'Watching: changes show on your dashboard' : 'Watch for price and status changes')

  if (variant === 'watch') {
    return (
      <button
        type="button"
        className="btn btn-sm"
        aria-pressed={isWatched}
        disabled={busy || watched.isPending}
        onClick={toggle}
        title={hint}
      >
        {isWatched ? <BellRing size={14} aria-hidden /> : <Bell size={14} aria-hidden />}
        {isWatched ? 'Watching' : 'Watch'}
      </button>
    )
  }
  return (
    <button
      type="button"
      className="btn btn-ghost btn-icon"
      aria-label={label}
      aria-pressed={isWatched}
      disabled={busy || watched.isPending}
      onClick={toggle}
      title={hint}
    >
      <Heart
        size={15}
        fill={isWatched ? 'currentColor' : 'none'}
        className={isWatched ? 'text-[var(--accent)]' : undefined}
      />
    </button>
  )
}
