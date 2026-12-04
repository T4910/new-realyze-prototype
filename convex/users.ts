import { v } from 'convex/values'
import { internalMutation, mutation, query } from './_generated/server'
import { getViewer, requireUser } from './lib/auth'
import { ensureUserRecord } from './lib/users'
import { DEFAULT_NOTIFICATION_SETTINGS } from './shared/notifications'
import { FREE_REFRESHES_PER_DAY } from './shared/pricing'
import { vNotificationSettings } from './validators'
import { utcDay } from './lib/time'

/** Called by the Better Auth `user.onCreate` trigger; exposed for tests and backfills. */
export const ensureUser = internalMutation({
  args: {
    authId: v.string(),
    email: v.string(),
    name: v.optional(v.string()),
    image: v.optional(v.string()),
  },
  handler: (ctx, args) => ensureUserRecord(ctx, args),
})

/** The signed-in user, with defaults filled in. Null when signed out. */
export const viewer = query({
  args: {},
  handler: async (ctx) => {
    const user = await getViewer(ctx)
    if (!user) return null
    const usage = await ctx.db
      .query('refreshUsage')
      .withIndex('by_user_day', (q) => q.eq('userId', user._id).eq('day', utcDay(Date.now())))
      .unique()
    const unread = await ctx.db
      .query('notifications')
      .withIndex('by_user_unread', (q) => q.eq('userId', user._id).eq('readAt', undefined))
      .filter((q) => q.eq(q.field('showInApp'), true))
      .take(100)
    return {
      _id: user._id,
      email: user.email,
      name: user.name,
      image: user.image,
      role: user.role,
      credits: user.credits,
      createdAt: user.createdAt,
      notificationSettings: user.notificationSettings ?? DEFAULT_NOTIFICATION_SETTINGS,
      autoTopup: user.autoTopup ?? null,
      savedCard: user.paystackAuthorization
        ? { last4: user.paystackAuthorization.last4, brand: user.paystackAuthorization.brand }
        : null,
      onKeyFailure: user.onKeyFailure ?? 'fallback_to_credits',
      freeRefreshesUsed: Math.min(usage?.count ?? 0, FREE_REFRESHES_PER_DAY),
      freeRefreshesPerDay: FREE_REFRESHES_PER_DAY,
      unreadNotifications: unread.length,
    }
  },
})

export const updateNotificationSettings = mutation({
  args: { settings: vNotificationSettings },
  handler: async (ctx, { settings }) => {
    const user = await requireUser(ctx)
    if (settings.hour < 0 || settings.hour > 23 || settings.weekday < 0 || settings.weekday > 6) {
      throw new Error('Invalid digest time')
    }
    await ctx.db.patch(user._id, { notificationSettings: settings })
  },
})

export const updateKeyFailurePolicy = mutation({
  args: { policy: v.union(v.literal('fallback_to_credits'), v.literal('stop')) },
  handler: async (ctx, { policy }) => {
    const user = await requireUser(ctx)
    await ctx.db.patch(user._id, { onKeyFailure: policy })
  },
})

/** Deletes the user's app data. The Better Auth account is removed by the client afterwards. */
export const deleteMyData = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx)
    const tables = ['favorites', 'notifications', 'providerCredentials', 'refreshUsage'] as const
    for (const table of tables) {
      const rows = await ctx.db
        .query(table)
        .filter((q) => q.eq(q.field('userId'), user._id))
        .collect()
      for (const r of rows) await ctx.db.delete(r._id)
    }
    const convos = await ctx.db
      .query('conversations')
      .withIndex('by_user_updated', (q) => q.eq('userId', user._id))
      .collect()
    for (const c of convos) {
      const msgs = await ctx.db
        .query('messages')
        .withIndex('by_conversation', (q) => q.eq('conversationId', c._id))
        .collect()
      for (const m of msgs) await ctx.db.delete(m._id)
      await ctx.db.delete(c._id)
    }
    const votes = await ctx.db
      .query('duplicateVotes')
      .filter((q) => q.eq(q.field('userId'), user._id))
      .collect()
    for (const vote of votes) await ctx.db.delete(vote._id)
    // The ledger and payments are kept for accounting, detached from a deleted user record.
    await ctx.db.patch(user._id, {
      email: `deleted+${user._id}@realyze.invalid`,
      name: undefined,
      image: undefined,
    })
  },
})
