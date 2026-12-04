import { useEffect, useState } from 'react'
import { convexQuery } from '@convex-dev/react-query'
import { useQuery } from '@tanstack/react-query'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'

/** Live cards for listing IDs: a card changes as soon as its listing does. */
export function useListingCards(ids: Id<'listings'>[]) {
  return useQuery({ ...convexQuery(api.listings.queries.cards, { ids }), enabled: ids.length > 0 })
}

/** The current time, ticking every minute, for freshness dots. */
export function useNow(intervalMs = 60_000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(t)
  }, [intervalMs])
  return now
}
