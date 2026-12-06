import type { Doc } from '../../../convex/_generated/dataModel'
import { money } from '#/lib/format'

type Point = { at: number; price: Doc<'listings'>['price']; status: Doc<'listings'>['status'] }

const STATUS: Record<Point['status'], string> = {
  active: 'Listed',
  under_offer: 'Under offer',
  sold: 'Sold',
  let: 'Let',
  removed: 'Removed',
}

/** Each recorded change, newest first, with the move from the previous price. */
export function PriceHistory({ points }: { points: Point[] }) {
  if (points.length === 0) return <p className="muted text-sm">No history yet.</p>
  const rows = points.map((p, i) => {
    const prev = points[i - 1]
    const a = prev?.price.amount
    const b = p.price.amount
    const delta =
      a != null && b != null && a !== b && prev?.price.currency === p.price.currency ? b - a : null
    return { ...p, delta }
  })
  return (
    <ol className="m-0 list-none space-y-2 p-0">
      {rows.reverse().map((r) => (
        <li key={r.at} className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
          <span className="muted">
            {new Date(r.at).toLocaleDateString(undefined, { dateStyle: 'medium' })}
          </span>
          <span className="flex items-baseline gap-2">
            <span className="font-semibold">
              {money(r.price.amount, r.price.currency, r.price.period)}
            </span>
            {r.delta !== null && (
              <span
                className="text-xs font-semibold"
                style={{ color: r.delta < 0 ? 'var(--drop)' : 'var(--rise)' }}
              >
                {r.delta < 0 ? '▼' : '▲'} {money(Math.abs(r.delta), r.price.currency)}
              </span>
            )}
            <span className="muted text-xs">{STATUS[r.status]}</span>
          </span>
        </li>
      ))}
    </ol>
  )
}
