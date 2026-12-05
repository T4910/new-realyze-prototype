import { paginationOptsValidator } from 'convex/server'
import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { internalMutation, query } from './_generated/server'
import type { QueryCtx } from './_generated/server'
import { requireUser } from './lib/auth'
import { SPEND_KINDS, addDailySpend, isSpendKind, refundedKind } from './lib/credits'
import type { SpendKind } from './lib/credits'
import { startOfUtcMonth, utcDay } from './lib/time'
import { FREE_REFRESHES_PER_DAY } from './shared/pricing'
import { vLedgerKind } from './validators'
import type { LedgerKind } from './validators'

const DAY = 24 * 60 * 60 * 1000
/** The spending chart covers today and the 29 UTC days before it. */
const SPENDING_DAYS = 30
/** Rows one CSV export returns. */
export const EXPORT_LIMIT = 10_000
/** Ledger rows one `rebuildDailySpend` run reads before scheduling the next. */
const REBUILD_BATCH = 1000

/** The Credits & usage tab's header: balance, this month's use and today's free refreshes. */
export const summary = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx)
    const now = Date.now()
    const monthStart = utcDay(startOfUtcMonth(now))
    const windowStart = utcDay(now - (SPENDING_DAYS - 1) * DAY)
    // At most two months of days times three kinds: exact, with no ledger scan.
    const days = await ctx.db
      .query('dailySpend')
      .withIndex('by_user_day_kind', (q) =>
        q.eq('userId', user._id).gte('day', monthStart < windowStart ? monthStart : windowStart),
      )
      .collect()
    const sum = (from: string) => {
      const spent: Record<SpendKind, number> = { chat: 0, refresh: 0, recheck: 0 }
      for (const d of days) if (d.day >= from) spent[d.kind] += d.amount
      return spent
    }
    const month = sum(monthStart)
    const last30 = sum(windowStart)
    const usage = await ctx.db
      .query('refreshUsage')
      .withIndex('by_user_day', (q) => q.eq('userId', user._id).eq('day', utcDay(now)))
      .unique()

    return {
      balance: user.credits,
      usedThisMonth: SPEND_KINDS.reduce((total, k) => total + month[k], 0),
      freeRefreshesUsed: Math.min(usage?.count ?? 0, FREE_REFRESHES_PER_DAY),
      freeRefreshesPerDay: FREE_REFRESHES_PER_DAY,
      spending: SPEND_KINDS.map((kind) => ({ kind, amount: last30[kind] })),
    }
  },
})

/**
 * Rebuilds a user's `dailySpend` from their ledger, for data written before
 * the table existed. Run once per user; it pages through the ledger.
 *
 * The first call clears the totals and fixes a cutoff. Pages only add ledger
 * rows from before it; anything later was already added by `applyCredit`
 * after the clear, so charges made while the rebuild runs count once.
 */
export const rebuildDailySpend = internalMutation({
  args: {
    userId: v.id('users'),
    cursor: v.optional(v.union(v.string(), v.null())),
    cutoff: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const { userId } = args
    let { cutoff, cursor } = args
    if (!cursor || cutoff === undefined) {
      // A fresh start (also for a continuation without a cutoff: start over).
      cursor = null
      const old = await ctx.db
        .query('dailySpend')
        .withIndex('by_user_day_kind', (q) => q.eq('userId', userId))
        .collect()
      for (const row of old) await ctx.db.delete(row._id)
      // The newest ledger row now: creation times have fractions of a
      // millisecond, so `Date.now()` alone could fall just before it.
      const newest = await ctx.db
        .query('creditLedger')
        .withIndex('by_user', (q) => q.eq('userId', userId))
        .order('desc')
        .first()
      cutoff = Math.max(Date.now(), newest?._creationTime ?? 0)
    }
    const before = cutoff
    const page = await ctx.db
      .query('creditLedger')
      .withIndex('by_user', (q) => q.eq('userId', userId).lte('_creationTime', before))
      .paginate({ cursor, numItems: REBUILD_BATCH })
    for (const row of page.page) {
      const kind = isSpendKind(row.kind)
        ? row.kind
        : row.kind === 'refund'
          ? await refundedKind(ctx, userId, row.refId)
          : null
      if (kind) await addDailySpend(ctx, userId, utcDay(row._creationTime), kind, -row.delta)
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.credits.rebuildDailySpend, {
        userId,
        cursor: page.continueCursor,
        cutoff,
      })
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
