// @vitest-environment happy-dom
/**
 * The Activity table's CSV export: it exports the filter shown, not an earlier
 * one, downloads the file through a link, and says when rows were cut.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { getFunctionName } from 'convex/server'
import { ledgerCsv } from '../../../convex/shared/ledger'

type Row = Parameters<typeof ledgerCsv>[0][number]

const row = (id: string, kind: Row['kind'], delta: number): Row =>
  ({
    _id: id,
    at: Date.UTC(2026, 11, 1),
    kind,
    description: `${kind} ${id}`,
    delta,
    balanceAfter: 1000,
  }) as Row

const data = vi.hoisted(() => ({
  exports: [] as { name: string; args: Record<string, unknown> }[],
  exportResult: { rows: [] as unknown[], truncated: false },
  loadMore: vi.fn(),
}))

vi.mock('convex/react', () => ({
  usePaginatedQuery: (_ref: unknown, args: { kind?: string }) => ({
    results: [row(`r-${args.kind ?? 'all'}`, (args.kind ?? 'chat') as Row['kind'], -50)],
    status: 'CanLoadMore',
    loadMore: data.loadMore,
  }),
  useConvex: () => ({
    query: (ref: unknown, args: Record<string, unknown>) => {
      data.exports.push({ name: getFunctionName(ref as never), args })
      return Promise.resolve(data.exportResult)
    },
  }),
}))
// The summary at the top isn't under test here.
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ isPending: true }) }))
vi.mock('@convex-dev/react-query', () => ({ convexQuery: () => ({}) }))

const { CreditsTab } = await import('./CreditsTab')

const downloads: { href: string; download: string; csv: Promise<string> }[] = []
const blobs = new Map<string, Blob>()

beforeEach(() => {
  data.exports.length = 0
  data.exportResult = { rows: [row('a', 'chat', -50), row('b', 'chat', -50)], truncated: false }
  downloads.length = 0
  blobs.clear()
  let n = 0
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    const url = `blob:test/${++n}`
    blobs.set(url, blob as Blob)
    return url
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push({
      href: this.href,
      download: this.download,
      csv: blobs.get(this.href)!.text(),
    })
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('credits activity export', () => {
  it('after loading more and switching type, exports the type shown and downloads it', async () => {
    render(<CreditsTab />)
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    expect(data.loadMore).toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Filter by type'), { target: { value: 'chat' } })
    fireEvent.click(screen.getByRole('button', { name: /Export CSV/ }))
    await waitFor(() => expect(downloads).toHaveLength(1))
    expect(data.exports).toEqual([{ name: 'credits:exportActivity', args: { kind: 'chat' } }])
    expect(downloads[0].download).toMatch(/^realyze-credits-chat-\d{4}-\d{2}-\d{2}\.csv$/)
    expect(await downloads[0].csv).toBe(ledgerCsv(data.exportResult.rows as Row[]))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('all types exports with no filter', async () => {
    render(<CreditsTab />)
    fireEvent.change(screen.getByLabelText('Filter by type'), { target: { value: 'chat' } })
    fireEvent.change(screen.getByLabelText('Filter by type'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: /Export CSV/ }))
    await waitFor(() => expect(downloads).toHaveLength(1))
    expect(data.exports[0].args).toEqual({ kind: undefined })
    expect(downloads[0].download).toMatch(/^realyze-credits-\d{4}-/)
  })

  it('says when the export was cut short', async () => {
    data.exportResult.truncated = true
    render(<CreditsTab />)
    fireEvent.click(screen.getByRole('button', { name: /Export CSV/ }))
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Only the latest 10,000 rows were exported.',
    )
    expect(downloads).toHaveLength(1)
  })
})
