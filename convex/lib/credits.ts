import { ConvexError } from 'convex/values'
import type { Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import type { LedgerKind } from '../validators'
import { maybeScheduleAutoTopup } from './autoTopup'
import { utcDay } from './time'

export class InsufficientCredits extends ConvexError<{
  code: 'INSUFFICIENT_CREDITS'
  message: string
}> {
  constructor() {
    super({ code: 'INSUFFICIENT_CREDITS', message: 'Not enough credits' })
  }
}

/**
 * The only way to change a balance. Writes the ledger row in the same
 * mutation and refuses a debit that would go below zero. A debit that leaves
 * the balance under the user's auto top-up threshold schedules a top-up.
 */
export async function applyCredit(
  ctx: MutationCtx,
  userId: Id<'users'>,
  delta: number,
  kind: LedgerKind,
  description: string,
  refId?: string,
) {
  if (!Number.isInteger(delta)) throw new Error('Credit deltas are integer hundredths')
  const user = await ctx.db.get(userId)
  if (!user) throw new ConvexError({ code: 'NOT_FOUND', message: 'User not found' })
  const balanceAfter = user.credits + delta
  if (balanceAfter < 0) throw new InsufficientCredits()
  await ctx.db.patch(userId, { credits: balanceAfter })
  const ledgerId = await ctx.db.insert('creditLedger', {
    userId,
    delta,
    balanceAfter,
    kind,
    description,
    refId,
  })
  await recordSpend(ctx, userId, delta, kind, refId)
  if (delta < 0) await maybeScheduleAutoTopup(ctx, user, balanceAfter)
  return { balanceAfter, ledgerId }
}

export const SPEND_KINDS = ['chat', 'refresh', 'recheck'] as const
export type SpendKind = (typeof SPEND_KINDS)[number]
export const isSpendKind = (k: string): k is SpendKind =>
  (SPEND_KINDS as readonly string[]).includes(k)

/** The kind of charge a refund reverses, or null when it can't be traced. */
export async function refundedKind(
  ctx: QueryCtx,
  userId: Id<'users'>,
  refId: string | undefined,
): Promise<SpendKind | null> {
  if (!refId) return null
  const id = ctx.db.normalizeId('creditLedger', refId)
  const charge = id ? await ctx.db.get(id) : null
  return charge && charge.userId === userId && isSpendKind(charge.kind) ? charge.kind : null
}

/** Keeps `dailySpend` in step with a ledger row: charges add, refunds subtract. */
async function recordSpend(
  ctx: MutationCtx,
  userId: Id<'users'>,
  delta: number,
  kind: LedgerKind,
  refId: string | undefined,
) {
  const spendKind = isSpendKind(kind)
    ? kind
    : kind === 'refund'
      ? await refundedKind(ctx, userId, refId)
      : null
  if (!spendKind) return
  await addDailySpend(ctx, userId, utcDay(Date.now()), spendKind, -delta)
}

export async function addDailySpend(
  ctx: MutationCtx,
  userId: Id<'users'>,
  day: string,
  kind: SpendKind,
  amount: number,
) {
  const row = await ctx.db
    .query('dailySpend')
    .withIndex('by_user_day_kind', (q) => q.eq('userId', userId).eq('day', day).eq('kind', kind))
    .unique()
  if (row) await ctx.db.patch(row._id, { amount: row.amount + amount })
  else await ctx.db.insert('dailySpend', { userId, day, kind, amount })
}
