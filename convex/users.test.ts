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

describe('account deletion', () => {
  it('detaches the user from the login and purges app data, keeping the ledger', async () => {
    const t = newTest()
    const userId = await t.mutation(internal.users.ensureUser, {
      authId: 'gone',
      email: 'gone@example.com',
    })
    await t.run(async (ctx) => {
      const convo = await ctx.db.insert('conversations', { userId, title: 'x', updatedAt: 1 })
      for (let i = 0; i < 150; i++) {
        await ctx.db.insert('messages', {
          conversationId: convo,
          role: 'user',
          uiMessage: {},
          text: 'hi',
          listingIds: [],
        })
      }
      await ctx.db.insert('refreshUsage', { userId, day: '2026-12-04', count: 3 })
      await ctx.db.patch(userId, {
        paystackAuthorization: {
          code: 'AUTH_x',
          email: 'gone@example.com',
          last4: '4081',
          brand: 'visa',
          reusable: true,
        },
        autoTopup: { enabled: true, packId: 'pack_10', threshold: 100 },
      })
      await ctx.db.insert('oauthStates', {
        userId,
        provider: 'openrouter',
        state: 's',
        codeVerifier: 'v',
        createdAt: 1,
      })
      const { markUserDeleted } = await import('./lib/users')
      await markUserDeleted(ctx, 'gone')
    })
    await t.finishAllScheduledFunctions(() => {})

    const { api } = await import('./_generated/api')
    expect(await t.withIdentity({ subject: 'gone' }).query(api.users.viewer, {})).toBeNull()
    await t.run(async (ctx) => {
      expect(await ctx.db.query('messages').collect()).toHaveLength(0)
      expect(await ctx.db.query('conversations').collect()).toHaveLength(0)
      expect(await ctx.db.query('refreshUsage').collect()).toHaveLength(0)
      expect(await ctx.db.query('creditLedger').collect()).toHaveLength(1)
      const user = await ctx.db.get(userId)
      expect(user?.email).toBe(`deleted+${userId}@realyze.invalid`)
      expect(user?.deletedAt).toBeTypeOf('number')
      expect(user?.paystackAuthorization).toBeUndefined()
      expect(user?.autoTopup).toBeUndefined()
      expect(await ctx.db.query('oauthStates').collect()).toHaveLength(0)
    })
  })
})

describe('account deletion and duplicate votes', () => {
  it('removes the user’s eligible votes from each pair’s tally', async () => {
    const t = newTest()
    const userId = await t.mutation(internal.users.ensureUser, {
      authId: 'voter',
      email: 'voter@example.com',
    })
    const pairId = await t.run(async (ctx) => {
      const base = {
        siteHost: 'a.ng',
        title: 't',
        description: null,
        price: { amount: 1, currency: 'NGN', period: 'total' as const, raw: '1' },
        bedrooms: 1,
        bathrooms: 1,
        location: { country: null, region: null, city: null, area: null, raw: '' },
        propertyType: 'apartment' as const,
        listingType: 'sale' as const,
        status: 'active' as const,
        availability: null,
        images: [],
        amenities: [],
        contact: { name: null, phone: null, email: null },
        listedDate: null,
        searchText: 't',
        firstSeenAt: 1,
        lastScrapedAt: 1,
      }
      const a = await ctx.db.insert('listings', { ...base, url: 'https://a.ng/1' })
      const b = await ctx.db.insert('listings', { ...base, url: 'https://a.ng/2' })
      const pair = await ctx.db.insert('listingDuplicates', {
        listingA: a,
        listingB: b,
        score: 0.8,
        reasons: [],
        status: 'suggested',
        yes: 3,
        no: 1,
        countsVersion: 2,
      })
      await ctx.db.insert('duplicateVotes', { pairId: pair, userId, same: true, eligible: true })
      const { markUserDeleted } = await import('./lib/users')
      await markUserDeleted(ctx, 'voter')
      return pair
    })
    await t.finishAllScheduledFunctions(() => {})
    await t.run(async (ctx) => {
      expect(await ctx.db.get(pairId)).toMatchObject({ yes: 2, no: 1 })
      expect(await ctx.db.query('duplicateVotes').collect()).toHaveLength(0)
    })
  })
})

describe('updateNotificationSettings', () => {
  it('rejects a fractional digest hour', async () => {
    const t = newTest()
    await t.mutation(internal.users.ensureUser, { authId: 'n', email: 'n@example.com' })
    const { api } = await import('./_generated/api')
    const { DEFAULT_NOTIFICATION_SETTINGS } = await import('./shared/notifications')
    await expect(
      t.withIdentity({ subject: 'n' }).mutation(api.users.updateNotificationSettings, {
        settings: { ...DEFAULT_NOTIFICATION_SETTINGS, hour: 8.5 },
      }),
    ).rejects.toThrow('Invalid digest time')
  })
})
