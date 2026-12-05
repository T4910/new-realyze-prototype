import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { applyCredit } from './lib/credits'
import { ledgerCsv } from './shared/ledger'
import { WELCOME_CREDITS } from './shared/pricing'
import { newTest, signedIn } from './test.setup'
import type { LedgerKind } from './validators'

type T = ReturnType<typeof newTest>

afterEach(() => {
  vi.useRealTimers()
})

const apply = (t: T, userId: Id<'users'>, delta: number, kind: LedgerKind, refId?: string) =>
  t.run((ctx) => applyCredit(ctx, userId, delta, kind, `${kind} ${delta}`, refId))

const ledger = (t: T, userId: Id<'users'>) =>
  t.run((ctx) =>
    ctx.db
      .query('creditLedger')
      .withIndex('by_user', (q) => q.eq('userId', userId))
      .collect(),
  )

const balance = (t: T, userId: Id<'users'>) =>
  t.run(async (ctx) => (await ctx.db.get(userId))!.credits)

describe('applyCredit', () => {
  it('refuses a debit that would go below zero, and leaves no ledger row', async () => {
    const t = newTest()
    const { userId } = await signedIn(t)
    const before = await ledger(t, userId)

    await expect(apply(t, userId, -(WELCOME_CREDITS + 1), 'chat')).rejects.toThrow(
      'Not enough credits',
    )
    expect(await balance(t, userId)).toBe(WELCOME_CREDITS)
    expect(await ledger(t, userId)).toHaveLength(before.length)

    // Spending exactly the balance is allowed.
    await apply(t, userId, -WELCOME_CREDITS, 'chat')
    expect(await balance(t, userId)).toBe(0)
  })

  it('keeps the balance equal to the sum of the ledger after mixed charges', async () => {
    const t = newTest()
    const { userId } = await signedIn(t)
    const { ledgerId: chat } = await apply(t, userId, -50, 'chat')
    await apply(t, userId, -10, 'refresh')
    await apply(t, userId, 50, 'refund', chat)
    await apply(t, userId, 1000, 'purchase')
    await apply(t, userId, -5, 'recheck')
    await apply(t, userId, -25, 'admin_adjustment')
    await apply(t, userId, 500, 'auto_topup')
    await expect(apply(t, userId, -100_000, 'chat')).rejects.toThrow()

    const rows = await ledger(t, userId)
    const sum = rows.reduce((s, r) => s + r.delta, 0)
    expect(await balance(t, userId)).toBe(sum)
    expect(sum).toBe(WELCOME_CREDITS - 50 - 10 + 50 + 1000 - 5 - 25 + 500)
    // Every row's balanceAfter is the running sum up to it.
    let running = 0
    for (const r of rows) {
      running += r.delta
      expect(r.balanceAfter).toBe(running)
    }
  })

  it('refuses a fractional delta', async () => {
    const t = newTest()
    const { userId } = await signedIn(t)
    await expect(apply(t, userId, -0.5, 'chat')).rejects.toThrow('integer')
  })
})

describe('Credits & usage', () => {
  it('summarises the balance and net spending per kind', async () => {
    const t = newTest()
    const { userId, as } = await signedIn(t)
    const { ledgerId: refunded } = await apply(t, userId, -50, 'chat')
    await apply(t, userId, -50, 'chat')
    await apply(t, userId, 50, 'refund', refunded)
    await apply(t, userId, -10, 'refresh')

    const s = await as.query(api.credits.summary, {})
    expect(s.balance).toBe(WELCOME_CREDITS - 60)
    expect(s.usedThisMonth).toBe(60)
    expect(s.spending).toEqual([
      { kind: 'chat', amount: 50 },
      { kind: 'refresh', amount: 10 },
      { kind: 'recheck', amount: 0 },
    ])
  })

  it('counts every charge, however many there are (no ledger scan cap)', async () => {
    const t = newTest()
    const { userId, as } = await signedIn(t)
    const n = 5_200
    await t.run(async (ctx) => {
      await ctx.db.patch(userId, { credits: 1_000_000 })
      for (let i = 0; i < n; i++) await applyCredit(ctx, userId, -1, 'refresh', 'Refresh')
    })
    const s = await as.query(api.credits.summary, {})
    expect(s.usedThisMonth).toBe(n)
    expect(s.spending.find((x) => x.kind === 'refresh')?.amount).toBe(n)
  }, 30_000)

  it('rebuilds daily spending from the ledger for older data', async () => {
    const t = newTest()
    const { userId, as } = await signedIn(t)
    const { ledgerId } = await apply(t, userId, -50, 'chat')
    await apply(t, userId, 50, 'refund', ledgerId)
    await apply(t, userId, -10, 'recheck')
    const before = await as.query(api.credits.summary, {})
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query('dailySpend').collect()) await ctx.db.delete(row._id)
    })
    expect((await as.query(api.credits.summary, {})).usedThisMonth).toBe(0)
    await t.mutation(internal.credits.rebuildDailySpend, { userId })
    expect(await as.query(api.credits.summary, {})).toEqual(before)
  })

  it('a charge made while the rebuild is running counts once', async () => {
    vi.useFakeTimers()
    const t = newTest()
    const { userId, as } = await signedIn(t)
    const n = 1_500 // more than one rebuild page
    await t.run(async (ctx) => {
      await ctx.db.patch(userId, { credits: 1_000_000 })
      for (let i = 0; i < n; i++) await applyCredit(ctx, userId, -1, 'chat', 'Chat')
    })
    vi.advanceTimersByTime(1000)
    await t.mutation(internal.credits.rebuildDailySpend, { userId }) // first page only
    vi.advanceTimersByTime(1000)
    await apply(t, userId, -1, 'chat') // between pages
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await as.query(api.credits.summary, {})).usedThisMonth).toBe(n + 1)
  }, 30_000)

  it('pages the activity log newest first and filters by kind', async () => {
    const t = newTest()
    const { userId, as } = await signedIn(t)
    for (let i = 0; i < 3; i++) await apply(t, userId, -10, 'refresh')
    await apply(t, userId, -50, 'chat')

    const first = await as.query(api.credits.activity, {
      paginationOpts: { numItems: 2, cursor: null },
    })
    expect(first.page.map((r) => r.kind)).toEqual(['chat', 'refresh'])
    expect(first.isDone).toBe(false)

    const refreshes = await as.query(api.credits.activity, {
      paginationOpts: { numItems: 10, cursor: null },
      kind: 'refresh',
    })
    expect(refreshes.page).toHaveLength(3)
    expect(refreshes.page.every((r) => r.kind === 'refresh')).toBe(true)
  })

  it('exports exactly the filtered rows as CSV', async () => {
    const t = newTest()
    const { userId, as } = await signedIn(t)
    await apply(t, userId, -10, 'refresh')
    await apply(t, userId, -50, 'chat')
    await apply(t, userId, -10, 'refresh')
    // Another user's rows never appear.
    const other = await signedIn(t, 'auth-2')
    await apply(t, other.userId, -10, 'refresh')

    const { rows, truncated } = await as.query(api.credits.exportActivity, { kind: 'refresh' })
    expect(truncated).toBe(false)
    const csv = ledgerCsv(rows)
    const lines = csv.trimEnd().split('\r\n')
    expect(lines[0]).toBe('Date (UTC),Type,Description,Credits,Balance after')
    expect(lines.slice(1)).toEqual(
      rows.map(
        (r) =>
          `${new Date(r.at).toISOString()},Refresh,refresh -10,-0.10,${(r.balanceAfter / 100).toFixed(2)}`,
      ),
    )
    expect(lines).toHaveLength(3)

    const all = await as.query(api.credits.exportActivity, {})
    expect(all.rows).toHaveLength(4) // welcome + three charges
  })

  it('needs a signed-in user', async () => {
    const t = newTest()
    await expect(t.query(api.credits.summary, {})).rejects.toThrow()
  })
})

describe('ledgerCsv', () => {
  it('quotes commas and quotes, and defuses formulas', () => {
    const csv = ledgerCsv([
      {
        at: 0,
        kind: 'admin_adjustment',
        delta: 100,
        balanceAfter: 100,
        description: 'Say "hi", ok',
      },
      { at: 0, kind: 'admin_adjustment', delta: 100, balanceAfter: 200, description: '=SUM(A1)' },
    ])
    const [, a, b] = csv.trimEnd().split('\r\n')
    expect(a).toContain('"Say ""hi"", ok"')
    expect(b).toContain(",'=SUM(A1),")
  })
})
