import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { DEFAULT_NOTIFICATION_SETTINGS } from './shared/notifications'
import type { NotificationSettings } from './shared/notifications'
import { newTest, signedIn } from './test.setup'

const sent: { to: string; subject: string; html: string }[] = []
/** Emails after this many sent fail, until it is set back to null. */
const delivery = { failFrom: null as number | null }
vi.mock('./lib/email', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/email')>()
  return {
    ...actual,
    deliverEmail: vi.fn(
      async (_ctx: unknown, msg: { to: string; subject: string; html: string }) => {
        if (delivery.failFrom !== null && sent.length >= delivery.failFrom) return false
        sent.push(msg)
        return true
      },
    ),
  }
})

afterEach(() => {
  sent.length = 0
  delivery.failFrom = null
  vi.useRealTimers()
})

type T = ReturnType<typeof newTest>

async function userWith(t: T, settings: Partial<NotificationSettings>, authId = 'auth-1') {
  const { userId } = await signedIn(t, authId)
  await t.run((ctx) =>
    ctx.db.patch(userId, {
      notificationSettings: { ...DEFAULT_NOTIFICATION_SETTINGS, ...settings },
    }),
  )
  return userId
}

const pending = (t: T, userId: Id<'users'>, n: number) =>
  t.run(async (ctx) => {
    for (let i = 0; i < n; i++) {
      await ctx.db.insert('notifications', {
        userId,
        audience: 'user',
        kind: 'price_drop',
        title: `Price drop ${i}`,
        body: 'Now cheaper.',
        showInApp: true,
        email: 'pending',
      })
    }
  })

const emailStates = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query('notifications').collect()).map((n) => n.email))

// 2026-12-07 is a Monday. With a UTC+1 offset, 07:00 UTC is 08:00 local.
const MONDAY_8AM_LOCAL = Date.UTC(2026, 11, 7, 7, 0)
const HOUR = 60 * 60 * 1000

describe('digest emails', () => {
  it("groups a user's pending notifications into one email at their chosen time and marks them sent", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(MONDAY_8AM_LOCAL - HOUR)
    const t = newTest()
    const userId = await userWith(t, { cadence: 'daily', hour: 8, timezoneOffsetMinutes: 60 })
    await pending(t, userId, 3)

    // An hour early: nothing goes out.
    expect(await t.mutation(internal.emails.sendDigests, {})).toEqual({ sent: 0 })
    expect(sent).toHaveLength(0)

    vi.setSystemTime(MONDAY_8AM_LOCAL)
    expect(await t.mutation(internal.emails.sendDigests, {})).toEqual({ sent: 1 })
    expect(sent).toHaveLength(1)
    expect(sent[0].to).toBe('auth-1@example.com')
    expect(sent[0].subject).toBe('3 updates on your watched listings')
    expect(sent[0].html).toContain('Price drop 2')
    expect(sent[0].html).toContain('/?settings=notifications')
    expect(await emailStates(t)).toEqual(['sent', 'sent', 'sent'])

    // A new notification in the same hour waits for tomorrow.
    await pending(t, userId, 1)
    vi.setSystemTime(MONDAY_8AM_LOCAL + 5 * 60 * 1000)
    expect(await t.mutation(internal.emails.sendDigests, {})).toEqual({ sent: 0 })
    vi.setSystemTime(MONDAY_8AM_LOCAL + 24 * HOUR)
    expect(await t.mutation(internal.emails.sendDigests, {})).toEqual({ sent: 1 })
  })

  it('weekly digests go out only on the chosen weekday', async () => {
    vi.useFakeTimers()
    const t = newTest()
    const userId = await userWith(t, {
      cadence: 'weekly',
      weekday: 2,
      hour: 8,
      timezoneOffsetMinutes: 60,
    })
    await pending(t, userId, 2)

    vi.setSystemTime(MONDAY_8AM_LOCAL)
    expect(await t.mutation(internal.emails.sendDigests, {})).toEqual({ sent: 0 })
    vi.setSystemTime(MONDAY_8AM_LOCAL + 24 * HOUR) // Tuesday
    expect(await t.mutation(internal.emails.sendDigests, {})).toEqual({ sent: 1 })
  })

  it('sends separate emails per user', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(MONDAY_8AM_LOCAL)
    const t = newTest()
    const a = await userWith(t, { cadence: 'daily', hour: 8, timezoneOffsetMinutes: 60 }, 'auth-1')
    const b = await userWith(t, { cadence: 'daily', hour: 8, timezoneOffsetMinutes: 60 }, 'auth-2')
    await pending(t, a, 2)
    await pending(t, b, 1)
    expect(await t.mutation(internal.emails.sendDigests, {})).toEqual({ sent: 2 })
    expect(sent.map((m) => m.to).sort()).toEqual(['auth-1@example.com', 'auth-2@example.com'])
  })

  it('instant timing emails each notification as it is created', async () => {
    vi.useFakeTimers()
    const t = newTest()
    const userId = await userWith(t, { cadence: 'instant' })
    await t.run(async (ctx) => {
      const { notifyUser } = await import('./lib/notify')
      await notifyUser(ctx, (await ctx.db.get(userId))!, {
        kind: 'price_drop',
        title: 'Price drop: Flat',
        body: 'Now cheaper.',
      })
    })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(sent.map((m) => m.subject)).toEqual(['Price drop: Flat'])
    expect(await emailStates(t)).toEqual(['sent'])
  })

  it('respects per-kind settings: neither in the app nor by email creates nothing', async () => {
    const t = newTest()
    const userId = await userWith(t, {
      inApp: { ...DEFAULT_NOTIFICATION_SETTINGS.inApp, price_rise: false },
      email: { ...DEFAULT_NOTIFICATION_SETTINGS.email, price_rise: false },
    })
    const ids = await t.run(async (ctx) => {
      const { notifyUser } = await import('./lib/notify')
      const user = (await ctx.db.get(userId))!
      return [
        await notifyUser(ctx, user, { kind: 'price_rise', title: 'Rise', body: '' }),
        await notifyUser(ctx, user, { kind: 'back_on_market', title: 'Back', body: '' }),
      ]
    })
    expect(ids[0]).toBeNull()
    const rows = await t.run((ctx) => ctx.db.query('notifications').collect())
    // Back on the market: in the app by default, not emailed.
    expect(rows.map((r) => [r.kind, r.showInApp, r.email])).toEqual([
      ['back_on_market', true, 'none'],
    ])
  })
})

describe('digest paging', () => {
  it('a pile of not-yet-due pending rows does not hide a user whose digest is due', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(MONDAY_8AM_LOCAL)
    const t = newTest()
    // Monthly, and already sent this month: not due.
    const monthly = await userWith(
      t,
      { cadence: 'monthly', hour: 8, timezoneOffsetMinutes: 60 },
      'auth-1',
    )
    await t.run((ctx) => ctx.db.patch(monthly, { lastDigestSentAt: MONDAY_8AM_LOCAL - HOUR }))
    await pending(t, monthly, 1_100)
    const daily = await userWith(
      t,
      { cadence: 'daily', hour: 8, timezoneOffsetMinutes: 60 },
      'auth-2',
    )
    await pending(t, daily, 2)

    await t.mutation(internal.emails.sendDigests, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(sent.map((m) => m.to)).toEqual(['auth-2@example.com'])
    const dailyRows = await t.run((ctx) =>
      ctx.db
        .query('notifications')
        .withIndex('by_user_email', (q) => q.eq('userId', daily))
        .collect(),
    )
    expect(dailyRows.map((n) => n.email)).toEqual(['sent', 'sent'])
  })

  it('a digest with more updates than one email holds sends the rest straight away', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(MONDAY_8AM_LOCAL)
    const t = newTest()
    const userId = await userWith(t, { cadence: 'daily', hour: 8, timezoneOffsetMinutes: 60 })
    await pending(t, userId, 501)
    await t.mutation(internal.emails.sendDigests, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(sent).toHaveLength(2)
    expect((await emailStates(t)).filter((e) => e === 'pending')).toEqual([])
  })

  it('a digest whose later email fails is finished by the next hourly run', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(MONDAY_8AM_LOCAL)
    const t = newTest()
    const userId = await userWith(t, { cadence: 'daily', hour: 8, timezoneOffsetMinutes: 60 })
    await pending(t, userId, 501)
    delivery.failFrom = 1 // the first email goes, the second fails
    await t.mutation(internal.emails.sendDigests, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await emailStates(t)).filter((e) => e === 'pending')).toHaveLength(1)

    delivery.failFrom = null
    vi.setSystemTime(MONDAY_8AM_LOCAL + HOUR)
    await t.mutation(internal.emails.sendDigests, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await emailStates(t)).filter((e) => e === 'pending')).toEqual([])
    expect(sent).toHaveLength(2)
    expect(
      await t.run(async (ctx) => (await ctx.db.get(userId))!.digestRestUpTo ?? null),
    ).toBeNull()
  })

  it('finishing an unfinished digest in a due hour also sends what came since', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(MONDAY_8AM_LOCAL)
    const t = newTest()
    const userId = await userWith(t, { cadence: 'daily', hour: 8, timezoneOffsetMinutes: 60 })
    await pending(t, userId, 501)
    delivery.failFrom = 1
    await t.mutation(internal.emails.sendDigests, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    vi.setSystemTime(MONDAY_8AM_LOCAL + HOUR)
    await pending(t, userId, 1) // a newer update, for tomorrow's digest
    await t.mutation(internal.emails.sendDigests, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await emailStates(t)).filter((e) => e === 'pending')).toHaveLength(2)

    delivery.failFrom = null
    vi.setSystemTime(MONDAY_8AM_LOCAL + 24 * HOUR)
    await t.mutation(internal.emails.sendDigests, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await emailStates(t)).filter((e) => e === 'pending')).toEqual([])
  })
})
