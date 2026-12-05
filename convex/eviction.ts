import { v } from 'convex/values'
import { internal } from './_generated/api'
import { internalMutation } from './_generated/server'
import type { MutationCtx } from './_generated/server'
import { RAW_PAGE_BYTES, addToCounter } from './listings/store'

const DAY = 24 * 60 * 60 * 1000
const DEFAULT_BUDGET_BYTES = 5 * 1024 ** 3
/** Eviction starts above this share of the budget. */
export const START_SHARE = 0.8
/** Eviction stops once usage is below this share. */
export const TARGET_SHARE = 0.7
/** The two stages, in days unviewed: the older pages go first. */
export const STAGES = [60, 30] as const
/** Raw pages one run deletes before handing over to the next. */
export const EVICT_BATCH = 200

/** The raw page budget from `RAW_PAGE_BUDGET_BYTES`, 5 GB when unset or invalid. */
export function rawPageBudget() {
  const n = Number(process.env.RAW_PAGE_BUDGET_BYTES)
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_BUDGET_BYTES
}

async function rawPageUsage(ctx: MutationCtx) {
  const row = await ctx.db
    .query('counters')
    .withIndex('by_name', (q) => q.eq('name', RAW_PAGE_BYTES))
    .unique()
  return row?.value ?? 0
}

export type EvictionResult =
  | { status: 'under_budget'; usage: number }
  | { status: 'done'; usage: number; deleted: number }
  | { status: 'continuing'; usage: number; deleted: number }
  | { status: 'still_high'; usage: number; deleted: number }

/**
 * Daily: frees raw page storage when usage passes 80% of the budget.
 *
 * Deletes pages unviewed for over 60 days, oldest view first, until usage is
 * below 70%; if that runs out, does the same for pages unviewed for over 30
 * days. Pages viewed within 30 days are never deleted. Each run deletes at
 * most `EVICT_BATCH` pages and schedules the next. If usage is still above
 * 80% when both stages run out, it alerts the admins.
 */
export const run = internalMutation({
  args: { stage: v.optional(v.number()) },
  handler: async (ctx, args): Promise<EvictionResult> => {
    const budget = rawPageBudget()
    let usage = await rawPageUsage(ctx)
    const stageIndex = args.stage ?? 0
    if (args.stage === undefined && usage <= budget * START_SHARE) {
      return { status: 'under_budget', usage }
    }
    const target = budget * TARGET_SHARE
    const cutoff = Date.now() - STAGES[stageIndex] * DAY
    const rows = await ctx.db
      .query('rawPages')
      .withIndex('by_lastAccessed', (q) => q.lt('lastAccessedAt', cutoff))
      .take(EVICT_BATCH)

    let deleted = 0
    let freed = 0
    for (const row of rows) {
      if (usage - freed < target) break
      await ctx.storage.delete(row.storageId)
      await ctx.db.delete(row._id)
      freed += row.size
      deleted++
    }
    if (freed) await addToCounter(ctx, RAW_PAGE_BYTES, -freed)
    usage -= freed

    if (usage < target) return { status: 'done', usage, deleted }
    if (rows.length === EVICT_BATCH) {
      await ctx.scheduler.runAfter(0, internal.eviction.run, { stage: stageIndex })
      return { status: 'continuing', usage, deleted }
    }
    if (stageIndex + 1 < STAGES.length) {
      await ctx.scheduler.runAfter(0, internal.eviction.run, { stage: stageIndex + 1 })
      return { status: 'continuing', usage, deleted }
    }
    if (usage > budget * START_SHARE) {
      // One unread alert at a time: a daily run while it is still up adds no more.
      const open = await ctx.db
        .query('notifications')
        .withIndex('by_audience_read', (q) => q.eq('audience', 'admin').eq('readAt', undefined))
        .filter((q) => q.eq(q.field('kind'), 'admin_alert'))
        .first()
      if (open) return { status: 'still_high', usage, deleted }
      await ctx.db.insert('notifications', {
        audience: 'admin',
        kind: 'admin_alert',
        title: 'Raw page storage is still over 80%',
        body: `Raw pages use ${gb(usage)} of the ${gb(budget)} budget after evicting every page unviewed for over 30 days. Raise RAW_PAGE_BUDGET_BYTES or free space.`,
        showInApp: true,
        email: 'none',
      })
      return { status: 'still_high', usage, deleted }
    }
    return { status: 'done', usage, deleted }
  },
})

const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(2)} GB`
