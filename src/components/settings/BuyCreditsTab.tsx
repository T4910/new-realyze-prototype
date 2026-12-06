import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { convexQuery, useConvexMutation } from '@convex-dev/react-query'
import { useAction } from 'convex/react'
import { api } from '../../../convex/_generated/api'
import {
  CHAT_MESSAGE_COST,
  CREDIT_PACKS,
  CREDIT_UNITS,
  LOW_CREDITS_THRESHOLD,
  RECHECK_COST,
  REFRESH_COST,
} from '../../../convex/shared/pricing'
import { errorCode } from '#/lib/convex-error'
import { credits, dateTime } from '#/lib/format'

const naira = (kobo: number) =>
  new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    maximumFractionDigits: 0,
  }).format(kobo / 100)

const THRESHOLDS = [0.5, 1, 2, 5, 10].map((c) => c * CREDIT_UNITS)

const errorMessage = (e: unknown, fallback: string) =>
  (e as { data?: { message?: string } }).data?.message ?? fallback

export function BuyCreditsTab() {
  return (
    <div className="space-y-6">
      <h3 className="m-0 text-lg font-semibold">Buy credits</h3>
      <Packs />
      <AutoTopup />
      <Prices />
      <Receipts />
    </div>
  )
}

function Packs() {
  const initialize = useAction(api.payments.initializePayment)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function buy(packId: string) {
    setBusy(packId)
    setError(null)
    try {
      const { authorizationUrl } = await initialize({ packId })
      window.location.assign(authorizationUrl)
    } catch (e) {
      setError(
        errorCode(e) === 'NOT_CONFIGURED'
          ? 'Payments are not available right now. Try again later.'
          : errorMessage(e, 'Could not start the payment. Try again.'),
      )
      setBusy(null)
    }
  }

  return (
    <section>
      <div className="grid grid-cols-3 gap-3 max-sm:grid-cols-1">
        {CREDIT_PACKS.map((p) => (
          <div key={p.id} className="panel flex flex-col gap-2 p-4">
            <p className="m-0 text-xl font-semibold">{credits(p.credits)} credits</p>
            <p className="muted m-0 text-sm">{p.label.split(' · ')[1] ?? ' '}</p>
            <button
              type="button"
              className="btn btn-primary mt-auto"
              disabled={busy !== null}
              onClick={() => buy(p.id)}
            >
              {busy === p.id ? 'Opening checkout…' : `Pay ${naira(p.priceKobo)}`}
            </button>
          </div>
        ))}
      </div>
      <p className="muted mb-0 text-xs">
        Card payments go through Paystack. Credits arrive as soon as it confirms the payment.
      </p>
      {error && (
        <p className="mb-0 text-sm text-[var(--stale)]" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}

function AutoTopup() {
  const viewer = useQuery(convexQuery(api.users.viewer, {}))
  const setAutoTopup = useConvexMutation(api.payments.setAutoTopup)
  const removeCard = useConvexMutation(api.payments.removeSavedCard)
  const [error, setError] = useState<string | null>(null)
  const v = viewer.data
  if (!v) return null
  const current = v.autoTopup ?? {
    enabled: false,
    packId: CREDIT_PACKS[0].id,
    threshold: LOW_CREDITS_THRESHOLD,
  }

  async function save(next: Partial<typeof current>) {
    setError(null)
    try {
      await setAutoTopup({ ...current, ...next })
    } catch (e) {
      setError(errorMessage(e, 'Could not save. Try again.'))
    }
  }

  return (
    <section className="panel space-y-3 p-4">
      <h4 className="m-0 font-semibold">Auto top-up</h4>
      {v.savedCard ? (
        <p className="muted m-0 text-sm">
          Saved card: {v.savedCard.brand} ending {v.savedCard.last4}.{' '}
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => removeCard({})}>
            Remove
          </button>
        </p>
      ) : (
        <p className="muted m-0 text-sm">
          Buy a pack with a card first. Auto top-up charges that card.
        </p>
      )}
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={current.enabled}
          disabled={!v.savedCard}
          onChange={(e) => save({ enabled: e.target.checked })}
        />
        Top up automatically
      </label>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span>When my balance falls below</span>
        <select
          aria-label="Top-up threshold"
          className="input py-1"
          style={{ width: 'auto' }}
          value={current.threshold}
          onChange={(e) => save({ threshold: Number(e.target.value) })}
        >
          {THRESHOLDS.map((t) => (
            <option key={t} value={t}>
              {credits(t)}
            </option>
          ))}
        </select>
        <span>buy</span>
        <select
          aria-label="Top-up pack"
          className="input py-1"
          style={{ width: 'auto' }}
          value={current.packId}
          onChange={(e) => save({ packId: e.target.value })}
        >
          {CREDIT_PACKS.map((p) => (
            <option key={p.id} value={p.id}>
              {credits(p.credits)} credits ({naira(p.priceKobo)})
            </option>
          ))}
        </select>
      </div>
      {error && (
        <p className="m-0 text-sm text-[var(--stale)]" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}

function Prices() {
  const rows: [string, number][] = [
    ['Chat message', CHAT_MESSAGE_COST],
    ['Refresh, after 20 free a day', REFRESH_COST],
    ['Re-check every 6 hours', RECHECK_COST['6h']],
    ['Re-check every 12 hours', RECHECK_COST['12h']],
    ['Re-check daily, every 3 days or weekly', RECHECK_COST['24h']],
  ]
  return (
    <section>
      <h4 className="m-0 mb-2 text-sm font-semibold">Prices</h4>
      <table className="table w-full text-sm">
        <tbody>
          {rows.map(([label, cost]) => (
            <tr key={label}>
              <td>{label}</td>
              <td className="text-right tabular-nums">{credits(cost)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted mb-0 text-xs">
        A re-check is free when the listing was checked recently anyway.
      </p>
    </section>
  )
}

const STATUS_LABEL = { pending: 'Pending', success: 'Paid', failed: 'Failed' } as const

function Receipts() {
  const { data } = useQuery(convexQuery(api.payments.receipts, {}))
  if (!data?.length) return null
  return (
    <section>
      <h4 className="m-0 mb-2 text-sm font-semibold">Receipts</h4>
      <div className="overflow-x-auto">
        <table className="table w-full text-sm">
          <thead>
            <tr>
              <th>Date</th>
              <th>Pack</th>
              <th className="text-right">Amount</th>
              <th>Status</th>
              <th>Reference</th>
            </tr>
          </thead>
          <tbody>
            {data.map((p) => (
              <tr key={p._id}>
                <td className="whitespace-nowrap">{dateTime(p.at)}</td>
                <td>
                  {credits(p.credits)} credits{p.kind === 'auto_topup' ? ' (auto)' : ''}
                </td>
                <td className="text-right tabular-nums">{naira(p.amountKobo)}</td>
                <td>{STATUS_LABEL[p.status]}</td>
                <td className="font-mono text-xs">{p.reference}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}
