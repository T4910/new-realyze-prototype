import { ChevronRight, Database, Globe } from 'lucide-react'
import type { TurnResults } from '#/lib/chat/turn-results'
import { searchedLine } from '#/lib/chat/turn-results'

/** "Searched · 9 from index · 2 sites checked live", expanding to each source. */
export function SearchedLine({ results }: { results: TurnResults }) {
  return (
    <details className="group my-1 text-xs">
      <summary className="muted inline-flex cursor-pointer list-none items-center gap-1 select-none [&::-webkit-details-marker]:hidden">
        <ChevronRight size={13} className="transition-transform group-open:rotate-90" aria-hidden />
        Searched · {searchedLine(results)}
      </summary>
      <ul className="muted m-0 mt-1 list-none space-y-1 pl-5">
        <li className="flex items-center gap-2">
          <Database size={12} aria-hidden /> Index: {results.fromIndex} listing
          {results.fromIndex === 1 ? '' : 's'}
        </li>
        {results.liveSites.map((s) => (
          <li key={s.site} className="flex items-center gap-2">
            <Globe size={12} aria-hidden />
            <span>
              {s.site}:{' '}
              {s.ok
                ? `${s.count} listing${s.count === 1 ? '' : 's'}${s.cached ? ' (cached)' : ' (live)'}`
                : (s.reason ?? 'failed')}
            </span>
          </li>
        ))}
      </ul>
    </details>
  )
}
