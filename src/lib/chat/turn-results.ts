import type { Id } from '../../../convex/_generated/dataModel'

/** Tool names shared by the agent (server) and the chat UI. */
export const TOOL = {
  searchListings: 'searchListings',
  scrapeSearchPage: 'scrapeSearchPage',
  getListing: 'getListing',
} as const

export type LiveSite = {
  site: string
  count: number
  ok: boolean
  cached?: boolean
  reason?: string
}

export type TurnResults = {
  /** Every listing the turn found, index results first, without repeats. */
  listingIds: Id<'listings'>[]
  fromIndex: number
  liveSites: LiveSite[]
}

type Part = {
  type: string
  id?: string
  name?: string
  output?: unknown
  toolCallId?: string
  content?: unknown
}

function parseOutput(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}

/**
 * Reads what an assistant message's tool calls found. The chat UI uses it on
 * the streaming message and the server uses it on the stored one, so the
 * "Searched" line and the cards always agree.
 */
export function turnResults(parts: ReadonlyArray<Part>): TurnResults {
  // Live tool calls carry `output`; messages rebuilt from model history carry a
  // separate `tool-result` part instead.
  const resultsById = new Map<string, unknown>()
  for (const p of parts) {
    if (p.type === 'tool-result' && p.toolCallId) {
      resultsById.set(p.toolCallId, parseOutput(p.content))
    }
  }
  const calls = parts.flatMap((p) => {
    if (p.type !== 'tool-call') return []
    const out = p.output !== undefined ? parseOutput(p.output) : resultsById.get(p.id ?? '')
    return out && typeof out === 'object'
      ? [{ name: p.name, out: out as Record<string, unknown> }]
      : []
  })

  const listingIds: Id<'listings'>[] = []
  const seen = new Set<string>()
  const add = (list: unknown) => {
    if (!Array.isArray(list)) return
    for (const id of list) {
      if (typeof id === 'string' && !seen.has(id)) {
        seen.add(id)
        listingIds.push(id as Id<'listings'>)
      }
    }
  }

  for (const c of calls) if (c.name === TOOL.searchListings) add(c.out.listingIds)
  const fromIndex = listingIds.length
  const liveSites: LiveSite[] = []
  for (const c of calls) {
    if (c.name !== TOOL.scrapeSearchPage || typeof c.out.site !== 'string') continue
    add(c.out.listingIds)
    liveSites.push({
      site: c.out.site,
      ok: c.out.ok === true,
      count: Array.isArray(c.out.listingIds) ? c.out.listingIds.length : 0,
      ...(c.out.cached === true ? { cached: true } : {}),
      ...(typeof c.out.reason === 'string' ? { reason: c.out.reason } : {}),
    })
  }
  return { listingIds, fromIndex, liveSites }
}

/** Whether the message ran a search at all (so the "Searched" line is shown). */
export function didSearch(parts: ReadonlyArray<Part>) {
  return parts.some(
    (p) =>
      p.type === 'tool-call' &&
      (p.name === TOOL.searchListings || p.name === TOOL.scrapeSearchPage),
  )
}

/** "9 from index · 2 sites checked live". */
export function searchedLine(r: TurnResults): string {
  const bits = [`${r.fromIndex} from index`]
  if (r.liveSites.length) {
    bits.push(`${r.liveSites.length} site${r.liveSites.length === 1 ? '' : 's'} checked live`)
  }
  return bits.join(' · ')
}
