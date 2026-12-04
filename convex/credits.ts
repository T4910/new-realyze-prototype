import { paginationOptsValidator } from 'convex/server'
import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import { query } from './_generated/server'
import type { QueryCtx } from './_generated/server'
import { requireUser } from './lib/auth'
import { startOfUtcMonth, utcDay } from './lib/time'
import { FREE_REFRESHES_PER_DAY } from './shared/pricing'
import { vLedgerKind } from './validators'
import type { LedgerKind } from './validators'

const DAY = 24 * 60 * 60 * 1000
const SPENDING_DAYS = 30
/** Ledger rows read for the summary; far above a month of normal use. */
const SUMMARY_SCAN_LIMIT = 5000
/** Rows one CSV export returns. */
export const EXPORT_LIMIT = 10_000

/** Kinds that spend credits. Refunds count against the kind of the charge they reverse. */
const SPEND_KINDS = ['chat', 'refresh', 'recheck'] as const
type SpendKind = (typeof SPEND_KINDS)[number]
const isSpendKind = (k: LedgerKind): k is SpendKind =>
  (SPEND_KINDS as readonly string[]).includes(k)

async function rowsSince(ctx: QueryCtx, userId: Id<'users'>, since: number) {
  return await ctx.db
    .query('creditLedger')
    .withIndex('by_user', (q) => q.eq('userId', userId).gte('_creationTime', since))
    .take(SUMMARY_SCAN_LIMIT)
}

/** The kind of charge a refund reverses, or null when it can't be traced. */
async function refundedKind(ctx: QueryCtx, row: Doc<'creditLedger'>, userId: Id<'users'>) {
  if (!row.refId) return null
  const id = ctx.db.normalizeId('creditLedger', row.refId)
  const charge = id ? await ctx.db.get(id) : null
  return charge && charge.userId === userId && isSpendKind(charge.kind) ? charge.kind : null
}

/**
 * Net spending per kind: charges minus the refunds that reversed them.
 * Exported for tests.
 */
export async function spendingByKind(
  ctx: QueryCtx,
  userId: Id<'users'>,
  rows: Doc<'creditLedger'>[],
) {
  const spent: Record<SpendKind, number> = { chat: 0, refresh: 0, recheck: 0 }
  for (const row of rows) {
    if (isSpendKind(row.kind)) spent[row.kind] += -row.delta
    else if (row.kind === 'refund') {
      const kind = await refundedKind(ctx, row, userId)
      if (kind) spent[kind] -= row.delta
    }
  }
  return spent
}

/** The Credits & usage tab's header: balance, this month's use and today's free refreshes. */
export const summary = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx)
    const now = Date.now()
    const monthStart = startOfUtcMonth(now)
    const windowStart = Math.min(monthStart, now - SPENDING_DAYS * DAY)
    const rows = await rowsSince(ctx, user._id, windowStart)

    const month = await spendingByKind(
      ctx,
      user._id,
      rows.filter((r) => r._creationTime >= monthStart),
    )
    const last30 = await spendingByKind(
      ctx,
      user._id,
      rows.filter((r) => r._creationTime >= now - SPENDING_DAYS * DAY),
    )
    const usage = await ctx.db
      .query('refreshUsage')
      .withIndex('by_user_day', (q) => q.eq('userId', user._id).eq('day', utcDay(now)))
      .unique()

    return {
      balance: user.credits,
      usedThisMonth: SPEND_KINDS.reduce((sum, k) => sum + month[k], 0),
      freeRefreshesUsed: Math.min(usage?.count ?? 0, FREE_REFRESHES_PER_DAY),
      freeRefreshesPerDay: FREE_REFRESHES_PER_DAY,
      spending: SPEND_KINDS.map((kind) => ({ kind, amount: last30[kind] })),
    }
  },
})

const activityRow = (r: Doc<'creditLedger'>) => ({
  _id: r._id,
  at: r._creationTime,
  kind: r.kind,
  delta: r.delta,
  balanceAfter: r.balanceAfter,
  description: r.description,
})

export type ActivityRow = ReturnType<typeof activityRow>

function activityQuery(ctx: QueryCtx, userId: Id<'users'>, kind: LedgerKind | undefined) {
  return kind
    ? ctx.db
        .query('creditLedger')
        .withIndex('by_user_kind', (q) => q.eq('userId', userId).eq('kind', kind))
        .order('desc')
    : ctx.db
        .query('creditLedger')
        .withIndex('by_user', (q) => q.eq('userId', userId))
        .order('desc')
}

/** The activity log, newest first, optionally one kind only. */
export const activity = query({
  args: { paginationOpts: paginationOptsValidator, kind: v.optional(vLedgerKind) },
  handler: async (ctx, { paginationOpts, kind }) => {
    const user = await requireUser(ctx)
    const page = await activityQuery(ctx, user._id, kind).paginate(paginationOpts)
    return { ...page, page: page.page.map(activityRow) }
  },
})

/** Every row the activity log shows for the filter, for the CSV export (newest first). */
export const exportActivity = query({
  args: { kind: v.optional(vLedgerKind) },
  handler: async (ctx, { kind }) => {
    const user = await requireUser(ctx)
    const rows = await activityQuery(ctx, user._id, kind).take(EXPORT_LIMIT + 1)
    return {
      rows: rows.slice(0, EXPORT_LIMIT).map(activityRow),
      truncated: rows.length > EXPORT_LIMIT,
    }
  },
})
