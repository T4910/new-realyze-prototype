import { ConvexError, v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { action, internalMutation, internalQuery, mutation, query } from './_generated/server'
import type { ActionCtx, QueryCtx } from './_generated/server'
import { getViewer, requireUser } from './lib/auth'
import { credentialsConfigured, decryptSecret, encryptSecret, pkcePair } from './lib/crypto'
import { requireServerSecret } from './lib/serverSecret'
import { verifyProviderKey } from './lib/verifyKey'
import {
  AI_PROVIDER_ORDER,
  PROVIDER_INFO,
  isAiProvider,
  keyFailureAction,
  last4,
} from './shared/providers'
import type { AiProvider } from './shared/providers'
import { openRouterAttribution } from './lib/aiAdapters'
import type { UserAiKey } from './lib/aiAdapters'
import { CREDENTIAL_PROVIDERS, vCredentialProvider } from './validators'
import type { CredentialProvider, ScrapeProvider } from './validators'

/**
 * Users' own provider keys. Keys are encrypted (AES-GCM) in actions and only
 * decrypted in actions; no query ever returns `ciphertext` or `iv`, and the
 * client only sees the last four characters.
 */

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000
const MAX_KEY_CHARS = 500

/** The stored plaintext: the key, plus the zone for Bright Data. */
type Secret = { apiKey: string; zone?: string }

/** Whether a provider can be connected on this deployment ("coming soon" otherwise). */
export function providerAvailable(provider: CredentialProvider) {
  if (!credentialsConfigured()) return false
  // Sign in with ChatGPT is not built yet (OpenAI approves apps one by one),
  // so it stays "coming soon" whatever is configured.
  if (provider === 'chatgpt') return false
  if (provider === 'openrouter') return process.env.OPENROUTER_ENABLED === 'true'
  return true
}

async function rowsOf(ctx: QueryCtx, userId: Id<'users'>) {
  return await ctx.db
    .query('providerCredentials')
    .withIndex('by_user_provider', (q) => q.eq('userId', userId))
    .collect()
}

/** The Providers tab: what is connected (last four only), what can be, and the settings. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx)
    const rows = await rowsOf(ctx, user._id)
    return {
      providers: CREDENTIAL_PROVIDERS.map((provider) => {
        const row = rows.find((r) => r.provider === provider)
        return {
          provider,
          available: providerAvailable(provider),
          connected: row
            ? {
                kind: row.kind,
                last4: row.last4,
                verifiedAt: row.verifiedAt ?? null,
                connectedAt: row._creationTime,
              }
            : null,
        }
      }),
      chatProvider: chatProviderOf(user, rows),
      preferredChatProvider: user.preferredChatProvider ?? null,
      onKeyFailure: user.onKeyFailure ?? 'fallback_to_credits',
    }
  },
})

/** The AI provider chat would use: the preferred one if connected, else the first in order. */
function chatProviderOf(user: Doc<'users'>, rows: Doc<'providerCredentials'>[]): AiProvider | null {
  const connected = new Set(rows.map((r) => r.provider))
  const preferred = user.preferredChatProvider
  if (preferred && isAiProvider(preferred) && connected.has(preferred)) return preferred
  return AI_PROVIDER_ORDER.find((p) => connected.has(p)) ?? null
}

export const setPreferredChatProvider = mutation({
  args: { provider: v.union(vCredentialProvider, v.null()) },
  handler: async (ctx, { provider }) => {
    const user = await requireUser(ctx)
    if (provider && !isAiProvider(provider)) {
      throw new ConvexError({ code: 'BAD_REQUEST', message: 'Not an AI provider' })
    }
    await ctx.db.patch(user._id, { preferredChatProvider: provider ?? undefined })
  },
})

export const viewerId = internalQuery({
  args: {},
  handler: async (ctx) => (await getViewer(ctx))?._id ?? null,
})

export const store = internalMutation({
  args: {
    userId: v.id('users'),
    provider: vCredentialProvider,
    kind: v.union(v.literal('api_key'), v.literal('oauth')),
    ciphertext: v.string(),
    iv: v.string(),
    last4: v.string(),
  },
  handler: async (ctx, { userId, provider, ...fields }) => {
    const existing = await ctx.db
      .query('providerCredentials')
      .withIndex('by_user_provider', (q) => q.eq('userId', userId).eq('provider', provider))
      .unique()
    const row = { ...fields, verifiedAt: Date.now() }
    if (existing) await ctx.db.patch(existing._id, row)
    else await ctx.db.insert('providerCredentials', { userId, provider, ...row })
  },
})

async function saveVerified(
  ctx: ActionCtx,
  userId: Id<'users'>,
  provider: CredentialProvider,
  kind: 'api_key' | 'oauth',
  secret: Secret,
) {
  const { ciphertext, iv } = await encryptSecret(JSON.stringify(secret))
  await ctx.runMutation(internal.credentials.store, {
    userId,
    provider,
    kind,
    ciphertext,
    iv,
    last4: last4(secret.apiKey),
  })
}

async function requireViewerId(ctx: ActionCtx) {
  const userId = await ctx.runQuery(internal.credentials.viewerId, {})
  if (!userId) throw new ConvexError({ code: 'UNAUTHENTICATED', message: 'Sign in required' })
  return userId
}

/** Verifies a key with the provider, then stores it encrypted. */
export const saveApiKey = action({
  args: { provider: vCredentialProvider, apiKey: v.string(), zone: v.optional(v.string()) },
  handler: async (ctx, { provider, apiKey, zone }): Promise<{ last4: string }> => {
    const userId = await requireViewerId(ctx)
    if (PROVIDER_INFO[provider].connect !== 'api_key') {
      throw new ConvexError({ code: 'BAD_REQUEST', message: 'Connect this provider by signing in' })
    }
    if (!providerAvailable(provider)) {
      throw new ConvexError({ code: 'NOT_CONFIGURED', message: 'This provider is coming soon' })
    }
    const key = apiKey.trim()
    const zoneName = zone?.trim() || undefined
    if (!key || key.length > MAX_KEY_CHARS) {
      throw new ConvexError({ code: 'BAD_REQUEST', message: 'Enter the key' })
    }
    if (provider === 'brightdata' && !zoneName) {
      throw new ConvexError({ code: 'BAD_REQUEST', message: 'Enter your Bright Data zone' })
    }
    const check = await verifyProviderKey(provider, key, zoneName)
    if (!check.ok) {
      throw new ConvexError({
        code: 'KEY_REJECTED',
        message:
          check.reason === 'invalid'
            ? `${PROVIDER_INFO[provider].label} did not accept this key.`
            : `Could not reach ${PROVIDER_INFO[provider].label} to check the key. Try again.`,
      })
    }
    await saveVerified(ctx, userId, provider, 'api_key', { apiKey: key, zone: zoneName })
    return { last4: last4(key) }
  },
})

export const remove = mutation({
  args: { provider: vCredentialProvider },
  handler: async (ctx, { provider }) => {
    const user = await requireUser(ctx)
    const row = await ctx.db
      .query('providerCredentials')
      .withIndex('by_user_provider', (q) => q.eq('userId', user._id).eq('provider', provider))
      .unique()
    if (row) await ctx.db.delete(row._id)
  },
})

// ---------------------------------------------------------------- OpenRouter

export const createOAuthState = internalMutation({
  args: { userId: v.id('users'), provider: vCredentialProvider, codeVerifier: v.string() },
  handler: async (ctx, { userId, provider, codeVerifier }) => {
    // One in-flight connect per user: drop older ones.
    const old = await ctx.db
      .query('oauthStates')
      .withIndex('by_user', (q) => q.eq('userId', userId))
      .collect()
    for (const row of old) await ctx.db.delete(row._id)
    const state = crypto.randomUUID()
    await ctx.db.insert('oauthStates', {
      userId,
      provider,
      state,
      codeVerifier,
      createdAt: Date.now(),
    })
    return state
  },
})

export const takeOAuthState = internalMutation({
  args: { state: v.string(), userId: v.id('users') },
  handler: async (ctx, { state, userId }) => {
    const row = await ctx.db
      .query('oauthStates')
      .withIndex('by_state', (q) => q.eq('state', state))
      .unique()
    if (!row) return null
    await ctx.db.delete(row._id)
    if (row.userId !== userId || Date.now() - row.createdAt > OAUTH_STATE_TTL_MS) return null
    return { provider: row.provider, codeVerifier: row.codeVerifier }
  },
})

/**
 * Starts OpenRouter's PKCE sign-in. `callbackUrl` is the app's
 * `/connect/openrouter` page; the state rides in its query string.
 */
export const startOpenRouterConnect = action({
  args: { callbackUrl: v.string() },
  handler: async (ctx, { callbackUrl }): Promise<{ url: string }> => {
    const userId = await requireViewerId(ctx)
    if (!providerAvailable('openrouter')) {
      throw new ConvexError({ code: 'NOT_CONFIGURED', message: 'This provider is coming soon' })
    }
    const { verifier, challenge } = await pkcePair()
    const state = await ctx.runMutation(internal.credentials.createOAuthState, {
      userId,
      provider: 'openrouter',
      codeVerifier: verifier,
    })
    const callback = new URL(callbackUrl)
    callback.searchParams.set('state', state)
    const url = new URL('https://openrouter.ai/auth')
    url.searchParams.set('callback_url', callback.toString())
    url.searchParams.set('code_challenge', challenge)
    url.searchParams.set('code_challenge_method', 'S256')
    // Names the key in the user's OpenRouter account.
    url.searchParams.set('key_label', 'Realyze')
    return { url: url.toString() }
  },
})

/** Exchanges OpenRouter's code for a key and stores it. */
export const finishOpenRouterConnect = action({
  args: { state: v.string(), code: v.string() },
  handler: async (ctx, { state, code }): Promise<{ last4: string }> => {
    const userId = await requireViewerId(ctx)
    const pending = await ctx.runMutation(internal.credentials.takeOAuthState, { state, userId })
    if (!pending || pending.provider !== 'openrouter') {
      throw new ConvexError({ code: 'BAD_REQUEST', message: 'This sign-in link has expired' })
    }
    const res = await fetch('https://openrouter.ai/api/v1/auth/keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...openRouterAttribution() },
      body: JSON.stringify({
        code,
        code_verifier: pending.codeVerifier,
        code_challenge_method: 'S256',
      }),
    })
    const body = (await res.json().catch(() => null)) as { key?: string } | null
    if (!res.ok || !body?.key) {
      throw new ConvexError({ code: 'KEY_REJECTED', message: 'OpenRouter did not return a key' })
    }
    await saveVerified(ctx, userId, 'openrouter', 'oauth', { apiKey: body.key })
    return { last4: last4(body.key) }
  },
})

// ------------------------------------------------------------ using the keys

export const credentialRow = internalQuery({
  args: { userId: v.id('users'), provider: vCredentialProvider },
  handler: (ctx, { userId, provider }) =>
    ctx.db
      .query('providerCredentials')
      .withIndex('by_user_provider', (q) => q.eq('userId', userId).eq('provider', provider))
      .unique(),
})

/** Decrypts one of a user's keys, in an action. Null when there is none or it can't be read. */
export async function loadUserKey(
  ctx: ActionCtx,
  userId: Id<'users'>,
  provider: CredentialProvider,
): Promise<Secret | null> {
  const row: Doc<'providerCredentials'> | null = await ctx.runQuery(
    internal.credentials.credentialRow,
    { userId, provider },
  )
  if (!row || !credentialsConfigured()) return null
  try {
    return JSON.parse(await decryptSecret(row.ciphertext, row.iv)) as Secret
  } catch {
    return null
  }
}

/** A scraper key in the shape `fetchPage` takes. */
export async function loadScraperKey(
  ctx: ActionCtx,
  userId: Id<'users'>,
  provider: ScrapeProvider,
) {
  const secret = await loadUserKey(ctx, userId, provider)
  return secret ? { provider, apiKey: secret.apiKey, zone: secret.zone } : undefined
}

/**
 * The scraper key provider a user's key would pay with on a site: the site's
 * current provider, when the user has a key for it and the site is enabled.
 * Used inside mutations, which decide whether to charge.
 */
export async function userScraperFor(
  ctx: QueryCtx,
  userId: Id<'users'>,
  siteHost: string,
): Promise<ScrapeProvider | null> {
  if (!credentialsConfigured()) return null
  const site = await ctx.db
    .query('siteConfigs')
    .withIndex('by_host', (q) => q.eq('host', siteHost))
    .unique()
  if (!site || !site.enabled) return null
  const provider = site.useFallback && site.fallbackProvider ? site.fallbackProvider : site.provider
  const row = await ctx.db
    .query('providerCredentials')
    .withIndex('by_user_provider', (q) => q.eq('userId', userId).eq('provider', provider))
    .unique()
  return row ? provider : null
}

/** The AI provider a user's own key would answer with: their chat choice. */
export const aiProviderFor = internalQuery({
  args: { userId: v.id('users') },
  handler: async (ctx, { userId }): Promise<AiProvider | null> => {
    const user = await ctx.db.get(userId)
    return user ? chatProviderOf(user, await rowsOf(ctx, userId)) : null
  },
})

/**
 * A user's own AI key, decrypted, for reading pages when our AI is down.
 * Undefined when they have none, or it can't be used.
 */
export async function loadAiKey(
  ctx: ActionCtx,
  userId: Id<'users'>,
): Promise<UserAiKey | undefined> {
  const provider: AiProvider | null = await ctx.runQuery(internal.credentials.aiProviderFor, {
    userId,
  })
  if (!provider || !providerAvailable(provider)) return undefined
  const secret = await loadUserKey(ctx, userId, provider)
  return secret ? { provider, apiKey: secret.apiKey } : undefined
}

export const chatKeyContext = internalQuery({
  args: {},
  handler: async (ctx) => {
    const user = await getViewer(ctx)
    if (!user) return null
    const rows = await rowsOf(ctx, user._id)
    return {
      userId: user._id,
      provider: chatProviderOf(user, rows),
      policy: user.onKeyFailure ?? 'fallback_to_credits',
    }
  },
})

export type ChatKey =
  | {
      status: 'ready'
      provider: AiProvider
      apiKey: string
      /** What to do if the key fails before the reply starts. */
      onFailure: 'use_credits' | 'ask'
    }
  | {
      /**
       * The user chose a key that can't be used now: it no longer decrypts
       * (the master key changed) or its provider has been switched off. The
       * chat treats it like a key that failed, under the same policy.
       */
      status: 'unusable'
      provider: AiProvider
      onFailure: 'use_credits' | 'ask'
    }

/**
 * The signed-in user's AI key for a chat turn, decrypted. Only the chat server
 * can call it. Null when the user has no AI key, so the turn is on credits.
 */
export const chatKey = action({
  args: { secret: v.string() },
  handler: async (ctx, { secret }): Promise<ChatKey | null> => {
    requireServerSecret(secret)
    const context = await ctx.runQuery(internal.credentials.chatKeyContext, {})
    if (!context?.provider) return null
    const onFailure = keyFailureAction(context.provider, context.policy)
    const key = providerAvailable(context.provider)
      ? await loadUserKey(ctx, context.userId, context.provider)
      : null
    if (!key) return { status: 'unusable', provider: context.provider, onFailure }
    return { status: 'ready', provider: context.provider, apiKey: key.apiKey, onFailure }
  },
})
