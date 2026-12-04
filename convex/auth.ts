import { createClient } from '@convex-dev/better-auth'
import type { AuthFunctions, GenericCtx } from '@convex-dev/better-auth'
import { convex } from '@convex-dev/better-auth/plugins'
import { betterAuth } from 'better-auth/minimal'
import { components, internal } from './_generated/api'
import type { DataModel } from './_generated/dataModel'
import authConfig from './auth.config'
import { ensureUserRecord } from './lib/users'

const authFunctions: AuthFunctions = internal.auth

export const authComponent = createClient<DataModel>(components.betterAuth, {
  authFunctions,
  triggers: {
    user: {
      // Create the app `users` row (welcome credits, admin role) in the same
      // transaction as the Better Auth user.
      onCreate: async (ctx, doc) => {
        await ensureUserRecord(ctx, {
          authId: doc._id,
          email: doc.email,
          name: doc.name ?? undefined,
          image: doc.image ?? undefined,
        })
      },
      onUpdate: async (ctx, newDoc) => {
        const user = await ctx.db
          .query('users')
          .withIndex('by_authId', (q) => q.eq('authId', newDoc._id))
          .unique()
        if (user) {
          await ctx.db.patch(user._id, {
            email: newDoc.email,
            name: newDoc.name ?? undefined,
            image: newDoc.image ?? undefined,
          })
        }
      },
    },
  },
})

export const { onCreate, onUpdate, onDelete } = authComponent.triggersApi()

export const createAuth = (ctx: GenericCtx<DataModel>) => {
  const googleClientId = process.env.GOOGLE_CLIENT_ID
  const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET
  return betterAuth({
    baseURL: process.env.SITE_URL,
    database: authComponent.adapter(ctx),
    // Google is the only sign-in method in production. Email + password is a
    // dev/test-only escape hatch, enabled with DEV_PASSWORD_LOGIN=true on a
    // non-production deployment so the app can be exercised without OAuth.
    emailAndPassword: {
      enabled: process.env.DEV_PASSWORD_LOGIN === 'true',
      requireEmailVerification: false,
    },
    socialProviders:
      googleClientId && googleClientSecret
        ? { google: { clientId: googleClientId, clientSecret: googleClientSecret } }
        : {},
    plugins: [convex({ authConfig })],
  })
}
