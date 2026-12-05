import { internal } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { findPack } from '../shared/pricing'

/** A pending auto top-up younger than this blocks another one. */
const AUTO_TOPUP_GUARD_MS = 15 * 60 * 1000

export const newReference = (kind: 'purchase' | 'auto_topup') =>
  `rz_${kind === 'purchase' ? 'p' : 'a'}_${crypto.randomUUID().replace(/-/g, '')}`

/**
 * Whether to top a user up after a debit left them at `balanceAfter`, and
 * schedules it. Called from `applyCredit` on every debit.
 */
export async function maybeScheduleAutoTopup(
  ctx: MutationCtx,
  user: Doc<'users'>,
  balanceAfter: number,
) {
  const auto = user.autoTopup
  if (!auto?.enabled || !user.paystackAuthorization?.reusable || user.deletedAt) return false
  if (balanceAfter >= auto.threshold) return false
  const pack = findPack(auto.packId)
  if (!pack) return false
  // The newest pending auto top-up, however many other payments came after it.
  const inFlight = await ctx.db
    .query('payments')
    .withIndex('by_user_kind_status', (q) =>
      q.eq('userId', user._id).eq('kind', 'auto_topup').eq('status', 'pending'),
    )
    .order('desc')
    .first()
  if (inFlight && Date.now() - inFlight._creationTime < AUTO_TOPUP_GUARD_MS) return false
  const reference = newReference('auto_topup')
  await ctx.db.insert('payments', {
    userId: user._id,
    reference,
    packId: auto.packId,
    credits: pack.credits,
    amountKobo: pack.priceKobo,
    kind: 'auto_topup',
    status: 'pending',
  })
  await ctx.scheduler.runAfter(0, internal.payments.chargeAutoTopup, { reference })
  return true
}
