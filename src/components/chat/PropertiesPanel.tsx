import { useEffect, useRef } from 'react'
import { Link } from '@tanstack/react-router'
import { convexQuery } from '@convex-dev/react-query'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, ArrowUpRight, Maximize2, X } from 'lucide-react'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { FavoriteButton } from '#/components/listing/FavoriteButton'
import { ListingDetails, ListingDetailsSkeleton } from '#/components/listing/ListingDetails'
import { ListingCard, ListingCardSkeleton } from './ListingCard'
import { useListingCards, useNow } from './useListingCards'

export type PanelState = { ids: Id<'listings'>[]; openId: Id<'listings'> | null }

/**
 * Every listing a reply found, and a compact view of one of them. A side panel
 * next to the chat on wide screens, full screen on small ones. Cards load from
 * the IDs, never from copied data.
 */
export function PropertiesPanel({
  state,
  onChange,
  onClose,
}: {
  state: PanelState
  onChange: (state: PanelState) => void
  onClose: () => void
}) {
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    closeRef.current?.focus()
  }, [state.openId])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // Esc steps back from a listing to the list, then closes.
      if (state.openId) onChange({ ...state, openId: null })
      else onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [state, onChange, onClose])

  return (
    <aside
      aria-label="Properties found"
      className="fixed inset-0 z-40 flex flex-col bg-[var(--bg-side)] lg:static lg:z-auto lg:w-[420px] lg:shrink-0 lg:border-l lg:border-[var(--line)] xl:w-[460px]"
    >
      {state.openId ? (
        <CompactListing
          id={state.openId}
          closeRef={closeRef}
          onBack={() => onChange({ ...state, openId: null })}
        />
      ) : (
        <>
          <header className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--line)] px-4">
            <h2 className="m-0 text-sm font-semibold">
              Properties <span className="muted font-normal">({state.ids.length})</span>
            </h2>
            <button
              ref={closeRef}
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={onClose}
              aria-label="Close properties"
            >
              <X size={16} />
            </button>
          </header>
          <CardList ids={state.ids} onOpen={(openId) => onChange({ ...state, openId })} />
        </>
      )}
    </aside>
  )
}

function CardList({
  ids,
  onOpen,
}: {
  ids: Id<'listings'>[]
  onOpen: (id: Id<'listings'>) => void
}) {
  const { data: cards, isPending, isError } = useListingCards(ids)
  const now = useNow()
  return (
    <div className="min-h-0 flex-1 overflow-auto p-4">
      {isError && <p className="text-sm text-[var(--stale)]">Could not load these listings.</p>}
      {cards && cards.length === 0 && (
        <p className="muted text-sm">These listings are no longer available.</p>
      )}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1">
        {isPending
          ? ids.slice(0, 4).map((id) => <ListingCardSkeleton key={id} />)
          : cards?.map((c) => (
              <ListingCard key={c._id} card={c} now={now} onOpen={() => onOpen(c._id)} />
            ))}
      </div>
    </div>
  )
}

function CompactListing({
  id,
  onBack,
  closeRef,
}: {
  id: Id<'listings'>
  onBack: () => void
  closeRef: React.RefObject<HTMLButtonElement | null>
}) {
  const page = useQuery(convexQuery(api.listings.queries.page, { id }))
  const listing = page.data?.listing
  const url = listing?.url
  return (
    <>
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[var(--line)] px-2">
        <button ref={closeRef} type="button" className="btn btn-ghost btn-sm" onClick={onBack}>
          <ArrowLeft size={16} aria-hidden /> Back
        </button>
        <div className="flex items-center gap-1">
          {listing && <FavoriteButton listingId={listing._id} title={listing.title} />}
          {url && (
            <a
              className="btn btn-ghost btn-icon"
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Open on the original site"
              title="Open on the original site"
            >
              <ArrowUpRight size={15} />
            </a>
          )}
          <Link
            to="/listings/$id"
            params={{ id }}
            className="btn btn-ghost btn-icon"
            aria-label="Open the full listing page"
            title="Open the full listing page"
          >
            <Maximize2 size={15} />
          </Link>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-4">
        {page.isPending && <ListingDetailsSkeleton compact />}
        {(page.isError || page.data === null) && (
          <p className="muted text-sm">This listing is no longer available.</p>
        )}
        {page.data && (
          <ListingDetails data={page.data} compact signedIn returnTo={`/listings/${id}`} />
        )}
      </div>
    </>
  )
}
