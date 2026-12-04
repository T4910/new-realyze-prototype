import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Id, TableNames } from './_generated/dataModel'
import { internalMutation, mutation, query } from './_generated/server'
import { getViewer, requireUser } from './lib/auth'
import { ensureUserRecord } from './lib/users'
import { DEFAULT_NOTIFICATION_SETTINGS, isValidDigestTime } from './shared/notifications'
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
      .withIndex('by_user_inapp_unread', (q) =>
        q.eq('userId', user._id).eq('showInApp', true).eq('readAt', undefined),
      )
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
    if (!isValidDigestTime(settings)) throw new Error('Invalid digest time')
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

const PURGE_BATCH = 100

/**
 * Deletes a deleted user's app data in bounded batches, rescheduling itself
 * until nothing is left. Ledger rows and payments are kept for accounting.
 */
export const purgeUserData = internalMutation({
  args: { userId: v.id('users') },
  handler: async (ctx, { userId }) => {
    let deleted = 0
    const take = () => PURGE_BATCH - deleted
    const drop = async (rows: { _id: Id<TableNames> }[]) => {
      for (const r of rows) await ctx.db.delete(r._id)
      deleted += rows.length
    }

    await drop(
      await ctx.db
        .query('favorites')
        .withIndex('by_user', (q) => q.eq('userId', userId))
        .take(take()),
    )
    if (take() > 0)
      await drop(
        await ctx.db
          .query('notifications')
          .withIndex('by_user', (q) => q.eq('userId', userId))
          .take(take()),
      )
    if (take() > 0)
      await drop(
        await ctx.db
          .query('providerCredentials')
          .withIndex('by_user_provider', (q) => q.eq('userId', userId))
          .take(take()),
      )
    if (take() > 0)
      await drop(
        await ctx.db
          .query('refreshUsage')
          .withIndex('by_user_day', (q) => q.eq('userId', userId))
          .take(take()),
      )
    if (take() > 0)
      await drop(
        await ctx.db
          .query('oauthStates')
          .withIndex('by_user', (q) => q.eq('userId', userId))
          .take(take()),
      )
    if (take() > 0) {
      // Remove the user's votes and keep each pair's stored tally in step.
      const votes = await ctx.db
        .query('duplicateVotes')
        .withIndex('by_user', (q) => q.eq('userId', userId))
        .take(take())
      for (const vote of votes) {
        const pair = vote.eligible ? await ctx.db.get(vote.pairId) : null
        if (pair) {
          await ctx.db.patch(
            pair._id,
            vote.same ? { yes: Math.max(0, pair.yes - 1) } : { no: Math.max(0, pair.no - 1) },
          )
        }
      }
      await drop(votes)
    }
    while (take() > 0) {
      const convo = await ctx.db
        .query('conversations')
        .withIndex('by_user_updated', (q) => q.eq('userId', userId))
        .first()
      if (!convo) break
      const msgs = await ctx.db
        .query('messages')
        .withIndex('by_conversation', (q) => q.eq('conversationId', convo._id))
        .take(take())
      await drop(msgs)
      if (msgs.length === 0 || take() > 0) {
        const left = await ctx.db
          .query('messages')
          .withIndex('by_conversation', (q) => q.eq('conversationId', convo._id))
          .first()
        if (!left) await drop([convo])
      }
    }

    if (deleted >= PURGE_BATCH) {
      await ctx.scheduler.runAfter(0, internal.users.purgeUserData, { userId })
    }
  },
})
