import { ConvexError, v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import { internalMutation, mutation, query } from './_generated/server'
import { rawPageBudget, START_SHARE } from './eviction'
import { requireAdmin } from './lib/auth'
import { RAW_PAGE_BYTES } from './listings/store'
import { resolveTtls } from './shared/freshness'
import { PROVIDER_PRICE_PER_PAGE_USD } from './shared/pricing'
import { SCRAPE_PROVIDERS } from './validators'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** Attempts one site's rates read; enough for any site we scrape. */
const RATE_SCAN_LIMIT = 5000
/** Attempts per provider the spend estimate reads before saying it is a lower bound. */
const SPEND_SCAN_LIMIT = 10_000
/** How long scrape attempts are kept. */
const ATTEMPT_RETENTION_MS = 31 * DAY
const PRUNE_BATCH = 1000
/** Shortest TTL an admin can set, so a typo can't make every page stale. */
export const MIN_TTL_MS = 15 * MINUTE

function rate(rows: Doc<'scrapeAttempts'>[]) {
  if (!rows.length) return null
  return rows.filter((r) => r.outcome === 'success').length / rows.length
}

/** The sites table: scraping health and the editable freshness windows. */
export const sites = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx)
    const now = Date.now()
    const configs = await ctx.db.query('siteConfigs').collect()
    const out = []
    for (const s of configs) {
      const week = await ctx.db
        .query('scrapeAttempts')
        .withIndex('by_site', (q) => q.eq('siteHost', s.host).gte('_creationTime', now - 7 * DAY))
        .order('desc')
        .take(RATE_SCAN_LIMIT)
      const day = week.filter((r) => r._creationTime >= now - DAY)
      out.push({
        _id: s._id,
        host: s.host,
        name: s.name,
        enabled: s.enabled,
        provider: s.provider,
        fallbackProvider: s.fallbackProvider ?? null,
        useFallback: s.useFallback,
        lastScrapedAt: s.lastScrapedAt ?? null,
        backoffUntil: s.backoffUntil && s.backoffUntil > now ? s.backoffUntil : null,
        consecutiveFailures: s.consecutiveFailures,
        rate24h: rate(day),
        attempts24h: day.length,
        rate7d: rate(week),
        attempts7d: week.length,
        /** The 7-day rate covers only the newest `RATE_SCAN_LIMIT` attempts. */
        rate7dSampled: week.length === RATE_SCAN_LIMIT,
        ttls: resolveTtls(s),
        custom: {
          listingTtlMs: s.listingTtlMs !== undefined,
          hardLimitMs: s.hardLimitMs !== undefined,
          searchTtlMs: s.searchTtlMs !== undefined,
        },
      })
    }
    return out.sort((a, b) => a.host.localeCompare(b.host))
  },
})

const vTtl = v.optional(v.union(v.number(), v.null()))

/**
 * Edits a site. A TTL of `null` goes back to the default. Switching the
 * primary provider back on also clears the sticky fallback and any back-off.
 */
export const updateSite = mutation({
  args: {
    siteId: v.id('siteConfigs'),
    enabled: v.optional(v.boolean()),
    listingTtlMs: vTtl,
    hardLimitMs: vTtl,
    searchTtlMs: vTtl,
    resetFallback: v.optional(v.boolean()),
  },
  handler: async (ctx, { siteId, enabled, resetFallback, ...ttls }) => {
    await requireAdmin(ctx)
    const site = await ctx.db.get(siteId)
    if (!site) throw new ConvexError({ code: 'NOT_FOUND', message: 'Site not found' })
    const patch: Partial<Doc<'siteConfigs'>> = {}
    for (const [key, value] of Object.entries(ttls) as [keyof typeof ttls, number | null][]) {
      if (value === undefined) continue
      if (value !== null && (!Number.isFinite(value) || value < MIN_TTL_MS)) {
        throw new ConvexError({
          code: 'INVALID',
          message: 'Each window must be 15 minutes or more',
        })
      }
      patch[key] = value ?? undefined
    }
    const next = resolveTtls({ ...site, ...patch })
    if (next.hardLimitMs < next.listingTtlMs) {
      throw new ConvexError({
        code: 'INVALID',
        message: 'The hard limit must be at least the listing window',
      })
    }
    if (enabled !== undefined) patch.enabled = enabled
    if (resetFallback) {
      Object.assign(patch, {
        useFallback: false,
        consecutiveBlocks: 0,
        consecutiveFailures: 0,
        backoffUntil: undefined,
      })
    }
    await ctx.db.patch(siteId, patch)
  },
})

/** Unread admin alerts (such as raw page storage staying high), newest first. */
export const alerts = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx)
    const rows = await ctx.db
      .query('notifications')
      .withIndex('by_audience_read', (q) => q.eq('audience', 'admin').eq('readAt', undefined))
      .order('desc')
      .take(20)
    return rows.map((n) => ({ _id: n._id, title: n.title, body: n.body, at: n._creationTime }))
  },
})

/** Marks an admin alert read, which takes it off the admin page. */
export const dismissAlert = mutation({
  args: { alertId: v.id('notifications') },
  handler: async (ctx, { alertId }) => {
    await requireAdmin(ctx)
    const n = await ctx.db.get(alertId)
    if (!n || n.audience !== 'admin') {
      throw new ConvexError({ code: 'NOT_FOUND', message: 'Alert not found' })
    }
    if (!n.readAt) await ctx.db.patch(alertId, { readAt: Date.now() })
  },
})

/** Recent scrape jobs, failures first, then the rest, newest first within each. */
export const recentJobs = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx)
    const byStatus = (status: Doc<'scrapeJobs'>['status'], n: number) =>
      ctx.db
        .query('scrapeJobs')
        .withIndex('by_status_updated', (q) => q.eq('status', status))
        .order('desc')
        .take(n)
    const [failed, running, queued, succeeded] = await Promise.all([
      byStatus('failed', 30),
      byStatus('running', 10),
      byStatus('queued', 10),
      byStatus('succeeded', 30),
    ])
    const when = (j: Doc<'scrapeJobs'>) =>
      j.updatedAt ?? j.finishedAt ?? j.startedAt ?? j._creationTime
    const newest = (a: Doc<'scrapeJobs'>, b: Doc<'scrapeJobs'>) => when(b) - when(a)
    return [...failed.sort(newest), ...[...running, ...queued, ...succeeded].sort(newest)].map(
      (j) => ({
        _id: j._id,
        kind: j.kind,
        url: j.url,
        siteHost: j.siteHost,
        status: j.status,
        attempts: j.attempts,
        provider: j.provider ?? null,
        payer: j.payer,
        error: j.error ?? null,
        at: when(j),
        listingId: j.listingId ?? null,
      }),
    )
  },
})

const PAIR_STATUSES = ['suggested', 'confirmed', 'rejected'] as const

/** Duplicate pairs of one status with both listings and the vote counts. */
export const duplicatePairs = query({
  args: { status: v.union(...PAIR_STATUSES.map((s) => v.literal(s))) },
  handler: async (ctx, { status }) => {
    await requireAdmin(ctx)
    const pairs = await ctx.db
      .query('listingDuplicates')
      .withIndex('by_status', (q) => q.eq('status', status))
      .order('desc')
      .take(100)
    const side = async (id: Doc<'listingDuplicates'>['listingA']) => {
      const l = await ctx.db.get(id)
      return l
        ? { _id: l._id, title: l.title, siteHost: l.siteHost, price: l.price }
        : { _id: id, title: '(deleted listing)', siteHost: '', price: null }
    }
    const out = []
    for (const p of pairs) {
      out.push({
        _id: p._id,
        status: p.status,
        score: p.score,
        reasons: p.reasons,
        yes: p.yes,
        no: p.no,
        overridden: !!p.overriddenBy,
        a: await side(p.listingA),
        b: await side(p.listingB),
      })
    }
    return out
  },
})

/** Raw page storage against the budget. */
export const storage = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx)
    const counter = await ctx.db
      .query('counters')
      .withIndex('by_name', (q) => q.eq('name', RAW_PAGE_BYTES))
      .unique()
    return { usedBytes: counter?.value ?? 0, budgetBytes: rawPageBudget(), evictAt: START_SHARE }
  },
})

/**
 * Successful pages we paid for over 30 days, per provider, times each
 * provider's price per page. Pages scraped with a user's own key are not ours.
 */
export const scrapingSpend = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx)
    const since = Date.now() - 30 * DAY
    const rows = []
    for (const provider of SCRAPE_PROVIDERS) {
      const attempts = await ctx.db
        .query('scrapeAttempts')
        .withIndex('by_provider', (q) => q.eq('provider', provider).gte('_creationTime', since))
        .take(SPEND_SCAN_LIMIT)
      const pages = attempts.filter((a) => a.payer === 'system' && a.outcome === 'success').length
      const pricePerPage = PROVIDER_PRICE_PER_PAGE_USD[provider]
      rows.push({
        provider,
        pages,
        pricePerPage,
        usd: pages * pricePerPage,
        truncated: attempts.length === SPEND_SCAN_LIMIT,
      })
    }
    return { rows, totalUsd: rows.reduce((s, r) => s + r.usd, 0) }
  },
})

/** Daily: deletes scrape attempts older than 31 days, in batches. */
export const pruneScrapeAttempts = internalMutation({
  args: {},
  handler: async (ctx): Promise<number> => {
    const old = await ctx.db
      .query('scrapeAttempts')
      .withIndex('by_creation_time', (q) =>
        q.lt('_creationTime', Date.now() - ATTEMPT_RETENTION_MS),
      )
      .take(PRUNE_BATCH)
    for (const row of old) await ctx.db.delete(row._id)
    if (old.length === PRUNE_BATCH) {
      await ctx.scheduler.runAfter(0, internal.admin.pruneScrapeAttempts, {})
    }
    return old.length
  },
})
