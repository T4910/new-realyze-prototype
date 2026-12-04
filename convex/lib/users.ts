import type { MutationCtx } from '../_generated/server'
import { WELCOME_CREDITS } from '../shared/pricing'

export function isAdminEmail(email: string) {
  const list = (process.env.ADMIN_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
  return list.includes(email.trim().toLowerCase())
}

/**
 * Creates the app user for a Better Auth user on first sign-in: 2 welcome
 * credits with a `welcome` ledger row, and the admin role for emails in
 * `ADMIN_EMAILS`. Idempotent: returns the existing row on later calls.
 */
export async function ensureUserRecord(
  ctx: MutationCtx,
  a: { authId: string; email: string; name?: string; image?: string },
) {
  const existing = await ctx.db
    .query('users')
    .withIndex('by_authId', (q) => q.eq('authId', a.authId))
    .unique()
  if (existing) return existing._id

  const userId = await ctx.db.insert('users', {
    authId: a.authId,
    email: a.email,
    name: a.name,
    image: a.image,
    role: isAdminEmail(a.email) ? 'admin' : 'user',
    credits: WELCOME_CREDITS,
    createdAt: Date.now(),
    conversationCount: 0,
  })
  await ctx.db.insert('creditLedger', {
    userId,
    delta: WELCOME_CREDITS,
    balanceAfter: WELCOME_CREDITS,
    kind: 'welcome',
    description: 'Welcome credits',
  })
  return userId
}
