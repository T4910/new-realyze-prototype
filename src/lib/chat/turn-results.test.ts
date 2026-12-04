import { describe, expect, it } from 'vite-plus/test'
import { didSearch, searchedLine, turnResults } from './turn-results'

const parts = [
  {
    type: 'tool-call',
    id: 'a',
    name: 'searchListings',
    output: { listingIds: ['l1', 'l2'], total: 2 },
  },
  { type: 'tool-call', id: 'b', name: 'scrapeSearchPage', arguments: '{}' },
  {
    type: 'tool-result',
    toolCallId: 'b',
    content: JSON.stringify({ ok: true, site: 'propertypro.ng', listingIds: ['l2', 'l3'] }),
  },
  {
    type: 'tool-call',
    id: 'c',
    name: 'scrapeSearchPage',
    output: { ok: false, site: 'naijahouses.com', reason: 'Live search is not set up' },
  },
  { type: 'text', content: 'Here they are' },
]

describe('turnResults', () => {
  it('collects index results first, then live ones, without repeats', () => {
    const r = turnResults(parts)
    expect(r.listingIds).toEqual(['l1', 'l2', 'l3'])
    expect(r.fromIndex).toBe(2)
    expect(r.liveSites).toEqual([
      { site: 'propertypro.ng', ok: true, count: 2 },
      { site: 'naijahouses.com', ok: false, count: 0, reason: 'Live search is not set up' },
    ])
  })

  it('summarises the search in one line', () => {
    expect(searchedLine(turnResults(parts))).toBe('2 from index · 2 sites checked live')
    expect(searchedLine(turnResults(parts.slice(0, 1)))).toBe('2 from index')
  })

  it('knows when a message did not search', () => {
    expect(didSearch([{ type: 'text', content: 'Hi' }])).toBe(false)
    expect(didSearch(parts)).toBe(true)
  })
})
