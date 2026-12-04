import { afterEach, describe, expect, it } from 'vite-plus/test'
import { internal } from './_generated/api'
import { newTest } from './test.setup'

afterEach(() => {
  delete process.env.ADMIN_EMAILS
})

describe('ensureUser', () => {
  it('creates the user with 2 welcome credits and one ledger row, once', async () => {
    const t = newTest()
    const args = { authId: 'auth-1', email: 'a@example.com', name: 'A' }
    const first = await t.mutation(internal.users.ensureUser, args)
    const second = await t.mutation(internal.users.ensureUser, args)
    expect(second).toEqual(first)

    await t.run(async (ctx) => {
      const users = await ctx.db.query('users').collect()
      expect(users).toHaveLength(1)
      expect(users[0]).toMatchObject({ credits: 200, role: 'user', conversationCount: 0 })
      const ledger = await ctx.db.query('creditLedger').collect()
      expect(ledger).toHaveLength(1)
      expect(ledger[0]).toMatchObject({ kind: 'welcome', delta: 200, balanceAfter: 200 })
    })
  })

  it('makes emails in ADMIN_EMAILS admins, case-insensitively', async () => {
    process.env.ADMIN_EMAILS = 'Boss@Example.com, other@example.com'
    const t = newTest()
    const adminId = await t.mutation(internal.users.ensureUser, {
      authId: 'a',
      email: 'boss@example.com',
    })
    const userId = await t.mutation(internal.users.ensureUser, {
      authId: 'b',
      email: 'pleb@example.com',
    })
    await t.run(async (ctx) => {
      expect((await ctx.db.get(adminId))?.role).toBe('admin')
      expect((await ctx.db.get(userId))?.role).toBe('user')
    })
  })
})

describe('viewer', () => {
  it('is null when signed out and returns defaults when signed in', async () => {
    const t = newTest()
    const { api } = await import('./_generated/api')
    expect(await t.query(api.users.viewer, {})).toBeNull()
    await t.mutation(internal.users.ensureUser, { authId: 'auth-9', email: 'v@example.com' })
    const viewer = await t.withIdentity({ subject: 'auth-9' }).query(api.users.viewer, {})
    expect(viewer).toMatchObject({
      email: 'v@example.com',
      credits: 200,
      freeRefreshesUsed: 0,
      freeRefreshesPerDay: 20,
      unreadNotifications: 0,
    })
    expect(viewer?.notificationSettings.cadence).toBe('daily')
  })
})
