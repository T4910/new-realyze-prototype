import { useEffect, useRef } from 'react'
import { X } from 'lucide-react'
import type { Id } from '../../../convex/_generated/dataModel'
import { ListingCard } from './ListingCard'
import { useListingCards, useNow } from './useListingCards'

/**
 * Every listing a reply found. A side panel next to the chat on wide screens,
 * full screen on small ones. Loads cards from the IDs, never from copied data.
 */
export function PropertiesPanel({ ids, onClose }: { ids: Id<'listings'>[]; onClose: () => void }) {
  const { data: cards, isPending, isError } = useListingCards(ids)
  const now = useNow()
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    closeRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <aside
      aria-label="Properties found"
      className="fixed inset-0 z-40 flex flex-col bg-[var(--bg)] lg:static lg:z-auto lg:w-[440px] lg:shrink-0 lg:border-l lg:border-[var(--line)]"
    >
      <header className="flex items-center justify-between border-b border-[var(--line)] px-4 py-3">
        <h2 className="m-0 text-base font-bold">
          Properties <span className="muted font-normal">({ids.length})</span>
        </h2>
        <button
          ref={closeRef}
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={onClose}
          aria-label="Close properties"
        >
          <X size={16} />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-4">
        {isPending && <p className="muted text-sm">Loading listings…</p>}
        {isError && <p className="text-sm text-[var(--stale)]">Could not load these listings.</p>}
        {cards && cards.length === 0 && (
          <p className="muted text-sm">These listings are no longer available.</p>
        )}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1">
          {cards?.map((c) => (
            <ListingCard key={c._id} card={c} now={now} />
          ))}
        </div>
      </div>
    </aside>
  )
}
