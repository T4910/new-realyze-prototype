import { v } from 'convex/values'
import { query } from './_generated/server'
import { getViewer } from './lib/auth'

/** The signed-in user's conversations, newest first. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const user = await getViewer(ctx)
    if (!user) return []
    const rows = await ctx.db
      .query('conversations')
      .withIndex('by_user_updated', (q) => q.eq('userId', user._id))
      .order('desc')
      .take(100)
    return rows.map((c) => ({ _id: c._id, title: c.title, updatedAt: c.updatedAt }))
  },
})

export const get = query({
  args: { conversationId: v.id('conversations') },
  handler: async (ctx, { conversationId }) => {
    const user = await getViewer(ctx)
    const convo = await ctx.db.get(conversationId)
    if (!user || !convo || convo.userId !== user._id) return null
    return {
      _id: convo._id,
      title: convo.title,
      firstMessage: convo.firstMessage,
      updatedAt: convo.updatedAt,
    }
  },
})
