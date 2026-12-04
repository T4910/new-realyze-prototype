import { ConvexError } from 'convex/values'
import type { Doc } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'

/**
 * The signed-in app user, or null. The JWT subject is the Better Auth user id.
 */
export async function getViewer(ctx: QueryCtx): Promise<Doc<'users'> | null> {
  const identity = await ctx.auth.getUserIdentity()
  if (!identity) return null
  return await ctx.db
    .query('users')
    .withIndex('by_authId', (q) => q.eq('authId', identity.subject))
    .unique()
}

export async function requireUser(ctx: QueryCtx): Promise<Doc<'users'>> {
  const user = await getViewer(ctx)
  if (!user) throw new ConvexError({ code: 'UNAUTHENTICATED', message: 'Sign in required' })
  return user
}

export async function requireAdmin(ctx: QueryCtx): Promise<Doc<'users'>> {
  const user = await requireUser(ctx)
  if (user.role !== 'admin') throw new ConvexError({ code: 'FORBIDDEN', message: 'Admins only' })
  return user
}
