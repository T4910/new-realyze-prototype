import { ConvexError } from 'convex/values'
import type { Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import type { LedgerKind } from '../validators'
import { maybeScheduleAutoTopup } from './autoTopup'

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
  if (delta < 0) await maybeScheduleAutoTopup(ctx, user, balanceAfter)
  return { balanceAfter, ledgerId }
}
