import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { decryptSecret, encryptSecret, toBase64 } from './lib/crypto'
import { listingData } from './listings/fixtures'
import { CHAT_MESSAGE_COST, WELCOME_CREDITS } from './shared/pricing'
import { keyFailureAction } from './shared/providers'
import { newTest, signedIn } from './test.setup'
import type { CredentialProvider } from './validators'

vi.mock('./listings/extract', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./listings/extract')>()
  return { ...actual, extractListing: vi.fn(async () => listingData()) }
})

const SECRET = 'test-chat-secret'
const PAGE = `# Listing\n\n${'A spacious flat with a pool and gym. '.repeat(20)}`
const URL = 'https://propertypro.ng/property/1'
const HOUR = 60 * 60 * 1000

const saved = { ...process.env }
beforeEach(() => {
  process.env.CREDENTIALS_MASTER_KEY = toBase64(new Uint8Array(32).fill(7))
  process.env.CHAT_SERVER_SECRET = SECRET
  process.env.FIRECRAWL_API_KEY = 'fc-ours'
  process.env.ANTHROPIC_API_KEY = 'sk-ours'
  // Flags from a developer's .env.local must not change what these tests see.
  delete process.env.OPENROUTER_ENABLED
  delete process.env.OPENAI_CHATGPT_CLIENT_ID
})
afterEach(() => {
  vi.unstubAllGlobals()
  process.env = { ...saved }
})

type T = ReturnType<typeof newTest>

/** Stores a key for a user the way `saveApiKey` does, without the provider check. */
async function addKey(t: T, userId: Id<'users'>, provider: CredentialProvider, apiKey: string) {
  const { ciphertext, iv } = await encryptSecret(JSON.stringify({ apiKey }))
  await t.mutation(internal.credentials.store, {
    userId,
    provider,
    kind: 'api_key',
    ciphertext,
    iv,
    last4: apiKey.slice(-4),
  })
}

function stubFirecrawl() {
  const fn = vi.fn(
    async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(
        JSON.stringify({ success: true, data: { markdown: PAGE, metadata: { statusCode: 200 } } }),
      ),
  )
  vi.stubGlobal('fetch', fn)
  return fn
}

const authOf = (call: unknown[]) =>
  new Headers((call[1] as RequestInit | undefined)?.headers).get('Authorization')

describe('encryption', () => {
  it('encrypt → decrypt round-trips, with a fresh IV each time', async () => {
    const a = await encryptSecret('sk-ant-secret-1234')
    const b = await encryptSecret('sk-ant-secret-1234')
    expect(a.ciphertext).not.toContain('secret')
    expect(a.iv).not.toBe(b.iv)
    expect(await decryptSecret(a.ciphertext, a.iv)).toBe('sk-ant-secret-1234')
  })

  it('saving a key checks it with the provider; no query returns ciphertext or iv', async () => {
    const t = newTest()
    const { userId, as } = await signedIn(t)
    const verify = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', verify)
    await expect(
      as.action(api.credentials.saveApiKey, { provider: 'anthropic', apiKey: ' sk-ant-abcd9876 ' }),
    ).resolves.toEqual({ last4: '9876' })
    expect(verify).toHaveBeenCalledTimes(1)

    const row = await t.run((ctx) =>
      ctx.db
        .query('providerCredentials')
        .withIndex('by_user_provider', (q) => q.eq('userId', userId).eq('provider', 'anthropic'))
        .unique(),
    )
    expect(JSON.parse(await decryptSecret(row!.ciphertext, row!.iv))).toEqual({
      apiKey: 'sk-ant-abcd9876',
    })

    const outputs = JSON.stringify([
      await as.query(api.credentials.list, {}),
      await as.query(api.users.viewer, {}),
    ])
    expect(outputs).not.toContain(row!.ciphertext)
    expect(outputs).not.toContain(row!.iv)
    expect(outputs).not.toContain('ciphertext')
    expect(outputs).not.toContain('sk-ant-abcd9876')
    const list = await as.query(api.credentials.list, {})
    expect(list.providers.find((p) => p.provider === 'anthropic')?.connected?.last4).toBe('9876')
    expect(list.chatProvider).toBe('anthropic')
  })

  it('a key the provider rejects is not saved', async () => {
    const t = newTest()
    const { as } = await signedIn(t)
    vi.stubGlobal('fetch', async () => new Response('nope', { status: 401 }))
    await expect(
      as.action(api.credentials.saveApiKey, { provider: 'openai', apiKey: 'sk-bad' }),
    ).rejects.toThrow(/did not accept/)
    expect(await t.run((ctx) => ctx.db.query('providerCredentials').collect())).toEqual([])
  })

  it('every provider is "coming soon" without a master key, OpenRouter without its flag, and ChatGPT always', async () => {
    const t = newTest()
    const { as } = await signedIn(t)
    const available = async () =>
      Object.fromEntries(
        (await as.query(api.credentials.list, {})).providers.map((p) => [p.provider, p.available]),
      )
    expect((await available()).chatgpt).toBe(false)
    expect((await available()).openrouter).toBe(false)
    expect((await available()).openai).toBe(true)
    process.env.OPENROUTER_ENABLED = 'true'
    process.env.OPENAI_CHATGPT_CLIENT_ID = 'client-id'
    expect((await available()).openrouter).toBe(true)
    expect((await available()).chatgpt).toBe(false)
    delete process.env.CREDENTIALS_MASTER_KEY
    expect(Object.values(await available()).every((a) => a === false)).toBe(true)
  })
})

describe('OpenRouter connect (PKCE)', () => {
  const CALLBACK = 'http://localhost:3000/connect/openrouter'

  function stubOpenRouter(key = 'sk-or-v1-abcd1234') {
    const fn = vi.fn(async (url: string | globalThis.URL | Request, init?: RequestInit) => {
      const href = String(url instanceof Request ? url.url : url)
      if (href === 'https://openrouter.ai/api/v1/auth/keys') {
        return Response.json({ key, body: init?.body })
      }
      return Response.json({ data: {} }) // the key check
    })
    vi.stubGlobal('fetch', fn)
    return fn
  }

  async function start(as: Awaited<ReturnType<typeof signedIn>>['as']) {
    const { url } = await as.action(api.credentials.startOpenRouterConnect, {
      callbackUrl: CALLBACK,
    })
    const auth = new globalThis.URL(url)
    const callback = new globalThis.URL(auth.searchParams.get('callback_url')!)
    return { auth, state: callback.searchParams.get('state')! }
  }

  it('exchanges the code with the stored verifier, saves the key, and the state works once', async () => {
    process.env.OPENROUTER_ENABLED = 'true'
    const t = newTest()
    const { as } = await signedIn(t)
    const { auth, state } = await start(as)
    expect(auth.origin + auth.pathname).toBe('https://openrouter.ai/auth')
    expect(auth.searchParams.get('code_challenge_method')).toBe('S256')
    expect(auth.searchParams.get('key_label')).toBe('Realyze')

    const fetchMock = stubOpenRouter()
    expect(
      await as.action(api.credentials.finishOpenRouterConnect, { state, code: 'c0de' }),
    ).toEqual({
      last4: '1234',
    })
    const exchange = fetchMock.mock.calls.find(
      (c) => c[0] === 'https://openrouter.ai/api/v1/auth/keys',
    )!
    const sent = JSON.parse(exchange[1]!.body as string)
    expect(sent).toMatchObject({ code: 'c0de', code_challenge_method: 'S256' })
    // The verifier hashes to the challenge sent at the start.
    const digest = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sent.code_verifier)),
    )
    const challenge = btoa(String.fromCharCode(...digest))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
    expect(challenge).toBe(auth.searchParams.get('code_challenge'))
    const providers = (await as.query(api.credentials.list, {})).providers
    expect(providers.find((p) => p.provider === 'openrouter')?.connected).toMatchObject({
      last4: '1234',
    })

    // Replaying the same callback fails.
    await expect(
      as.action(api.credentials.finishOpenRouterConnect, { state, code: 'c0de' }),
    ).rejects.toThrow(/expired/)
  })

  it('refuses another user’s state and an expired one', async () => {
    process.env.OPENROUTER_ENABLED = 'true'
    const t = newTest()
    const { as } = await signedIn(t, 'auth-1')
    const { as: other } = await signedIn(t, 'auth-2')
    const fetchMock = stubOpenRouter()

    const { state } = await start(as)
    await expect(
      other.action(api.credentials.finishOpenRouterConnect, { state, code: 'x' }),
    ).rejects.toThrow(/expired/)

    const second = await start(as)
    await t.run(async (ctx) => {
      const row = (await ctx.db.query('oauthStates').collect())[0]
      await ctx.db.patch(row._id, { createdAt: Date.now() - 24 * HOUR })
    })
    await expect(
      as.action(api.credentials.finishOpenRouterConnect, { state: second.state, code: 'x' }),
    ).rejects.toThrow(/expired/)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(await t.run((ctx) => ctx.db.query('providerCredentials').collect())).toEqual([])
  })
})

describe('chat on the user’s own AI key', () => {
  async function conversation(as: Awaited<ReturnType<typeof signedIn>>['as']) {
    return await as.mutation(api.chat.createConversation, { firstMessage: 'Flats in Lekki' })
  }
  const begin = (
    as: Awaited<ReturnType<typeof signedIn>>['as'],
    conversationId: Id<'conversations'>,
    payWith: 'credits' | 'user_key',
  ) =>
    as.mutation(api.chat.beginTurn, {
      secret: SECRET,
      conversationId,
      text: 'Flats in Lekki',
      uiMessage: { id: 'm1', role: 'user', parts: [] },
      payWith,
    })

  it('the chat server gets the decrypted key and the failure rule; the turn charges nothing', async () => {
    const t = newTest()
    const { userId, as } = await signedIn(t)
    await addKey(t, userId, 'openai', 'sk-user-1111')
    expect(await as.action(api.credentials.chatKey, { secret: SECRET })).toEqual({
      status: 'ready',
      provider: 'openai',
      apiKey: 'sk-user-1111',
      onFailure: 'use_credits',
    })
    await expect(as.action(api.credentials.chatKey, { secret: 'wrong' })).rejects.toThrow()

    const convo = await conversation(as)
    const { balance } = await begin(as, convo, 'user_key')
    expect(balance).toBe(WELCOME_CREDITS)
    const ledger = await t.run((ctx) => ctx.db.query('creditLedger').collect())
    expect(ledger.filter((r) => r.kind === 'chat')).toEqual([])
  })

  it('a turn can only be paid with a key the user has', async () => {
    const t = newTest()
    const { as } = await signedIn(t)
    const convo = await conversation(as)
    await expect(begin(as, convo, 'user_key')).rejects.toThrow(/No AI key/)
  })

  it('a failing key with fallback_to_credits charges the turn once and keeps the message', async () => {
    const t = newTest()
    const { userId, as } = await signedIn(t)
    await addKey(t, userId, 'anthropic', 'sk-ant-user')
    const convo = await conversation(as)
    const { messageId } = await begin(as, convo, 'user_key')
    await as.mutation(api.chat.chargeTurn, { secret: SECRET, messageId })
    await as.mutation(api.chat.chargeTurn, { secret: SECRET, messageId })
    const { credits, message } = await t.run(async (ctx) => ({
      credits: (await ctx.db.get(userId))!.credits,
      message: (await ctx.db.get(messageId))!,
    }))
    expect(credits).toBe(WELCOME_CREDITS - CHAT_MESSAGE_COST)
    expect(message.chargeId).toBeDefined()
    expect(await as.query(api.chat.messages, { conversationId: convo })).toHaveLength(1)
  })

  it('a failing key with stop asks the user: nothing charged, and the message is kept as unanswered', async () => {
    const t = newTest()
    const { userId, as } = await signedIn(t)
    await addKey(t, userId, 'gemini', 'AIza-user')
    await as.mutation(api.users.updateKeyFailurePolicy, { policy: 'stop' })
    const key = await as.action(api.credentials.chatKey, { secret: SECRET })
    expect(key?.onFailure).toBe('ask')

    const convo = await conversation(as)
    const { messageId } = await begin(as, convo, 'user_key')
    // The chat server answers "ask": the message is marked unanswered.
    await as.mutation(api.chat.refundTurn, { secret: SECRET, messageId })
    expect(await as.query(api.chat.messages, { conversationId: convo })).toMatchObject([
      { role: 'user', unanswered: true },
    ])
    const credits = await t.run(async (ctx) => (await ctx.db.get(userId))!.credits)
    expect(credits).toBe(WELCOME_CREDITS)
    // "Continue on credits" sends it again, charged, and the first copy is hidden.
    await begin(as, convo, 'credits')
    expect(
      (await as.query(api.chat.messages, { conversationId: convo })).map((m) => m.unanswered),
    ).toEqual([false])
    expect(await t.run(async (ctx) => (await ctx.db.get(userId))!.credits)).toBe(
      WELCOME_CREDITS - CHAT_MESSAGE_COST,
    )
  })

  it('a key that no longer decrypts is reported unusable with the user’s policy, not as no key', async () => {
    const t = newTest()
    const { userId, as } = await signedIn(t)
    await addKey(t, userId, 'openai', 'sk-user-1111')
    await t.run((ctx) => ctx.db.patch(userId, { onKeyFailure: 'stop' }))
    // The master key is rotated without re-encrypting the saved keys.
    process.env.CREDENTIALS_MASTER_KEY = toBase64(new Uint8Array(32).fill(9))
    expect(await as.action(api.credentials.chatKey, { secret: SECRET })).toEqual({
      status: 'unusable',
      provider: 'openai',
      onFailure: 'ask',
    })
    await t.run((ctx) => ctx.db.patch(userId, { onKeyFailure: 'fallback_to_credits' }))
    expect(await as.action(api.credentials.chatKey, { secret: SECRET })).toMatchObject({
      status: 'unusable',
      onFailure: 'use_credits',
    })
  })

  it('no AI key at all is null: the turn is on credits', async () => {
    const t = newTest()
    const { as } = await signedIn(t)
    expect(await as.action(api.credentials.chatKey, { secret: SECRET })).toBeNull()
  })

  it('keyFailureAction: ChatGPT plans always ask', () => {
    expect(keyFailureAction('anthropic', 'fallback_to_credits')).toBe('use_credits')
    expect(keyFailureAction('anthropic', 'stop')).toBe('ask')
    expect(keyFailureAction('chatgpt', 'fallback_to_credits')).toBe('ask')
  })

  it('the preferred AI key wins when connected', async () => {
    const t = newTest()
    const { userId, as } = await signedIn(t)
    await addKey(t, userId, 'anthropic', 'sk-ant-a')
    await addKey(t, userId, 'openai', 'sk-o')
    expect((await as.query(api.credentials.list, {})).chatProvider).toBe('anthropic')
    await as.mutation(api.credentials.setPreferredChatProvider, { provider: 'openai' })
    expect((await as.action(api.credentials.chatKey, { secret: SECRET }))?.provider).toBe('openai')
    await as.mutation(api.credentials.remove, { provider: 'openai' })
    expect((await as.action(api.credentials.chatKey, { secret: SECRET }))?.provider).toBe(
      'anthropic',
    )
  })
})

describe('scraping on the user’s own key', () => {
  async function setup() {
    const t = newTest()
    await t.mutation(internal.siteConfigs.seedSites, {})
    const { userId, as } = await signedIn(t)
    const { listingId } = await t.mutation(internal.listings.store.saveDetail, {
      url: URL,
      data: listingData(),
    })
    await t.run(async (ctx) => {
      await ctx.db.patch(listingId, { detailScrapedAt: Date.now() - 2 * HOUR })
      // Past the free refreshes, so a refresh on credits would be charged.
      await ctx.db.insert('refreshUsage', {
        userId,
        day: new Date().toISOString().slice(0, 10),
        count: 20,
      })
    })
    await addKey(t, userId, 'firecrawl', 'fc-user-5555')
    return { t, userId, as, listingId }
  }

  it('a refresh with the user’s scraper key charges nothing, uses their key, and keeps the cooldown', async () => {
    const { t, userId, as, listingId } = await setup()
    const fetch = stubFirecrawl()
    const res = await as.action(api.listings.refresh.refresh, { listingId })
    expect(res).toMatchObject({ status: 'refreshed', charged: false, ownKey: true })
    expect(fetch.mock.calls.map(authOf)).toContain('Bearer fc-user-5555')
    expect(fetch.mock.calls.map(authOf)).not.toContain('Bearer fc-ours')

    const { credits, ledger, attempts } = await t.run(async (ctx) => ({
      credits: (await ctx.db.get(userId))!.credits,
      ledger: await ctx.db.query('creditLedger').collect(),
      attempts: await ctx.db.query('scrapeAttempts').collect(),
    }))
    expect(credits).toBe(WELCOME_CREDITS)
    expect(ledger.filter((r) => r.kind === 'refresh')).toEqual([])
    expect(attempts.map((a) => a.payer)).toEqual(['user_key'])

    // The cooldown still applies.
    expect(await as.action(api.listings.refresh.refresh, { listingId })).toMatchObject({
      status: 'cooldown',
    })
    expect(fetch.mock.calls.length).toBe(1)
  })

  it('a user key for a disabled site is refused: nothing fetched or charged', async () => {
    const { t, userId, as, listingId } = await setup()
    await t.run(async (ctx) => {
      const site = await ctx.db
        .query('siteConfigs')
        .withIndex('by_host', (q) => q.eq('host', 'propertypro.ng'))
        .unique()
      await ctx.db.patch(site!._id, { enabled: false })
    })
    const fetch = stubFirecrawl()
    const res = await as.action(api.listings.refresh.refresh, { listingId })
    expect(res.status).toBe('failed')
    expect(fetch).not.toHaveBeenCalled()
    const live = await as.action(api.search.liveSearch, {
      secret: SECRET,
      site: 'propertypro.ng',
      params: { city: 'Lagos' },
    })
    expect(live.ok).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
    const { credits, listing } = await t.run(async (ctx) => ({
      credits: (await ctx.db.get(userId))!.credits,
      listing: (await ctx.db.get(listingId))!,
    }))
    expect(credits).toBe(WELCOME_CREDITS)
    expect(listing.lastRefreshedAt).toBeUndefined()
  })

  it('a key for a provider the site does not use pays for nothing: the refresh is charged as usual', async () => {
    const { t, userId, as, listingId } = await setup()
    await as.mutation(api.credentials.remove, { provider: 'firecrawl' })
    await addKey(t, userId, 'scrapingbee', 'sb-user')
    stubFirecrawl()
    const res = await as.action(api.listings.refresh.refresh, { listingId })
    expect(res).toMatchObject({ status: 'refreshed', charged: true, ownKey: false })
  })

  it('a re-check with the user’s scraper key charges nothing and never pauses for credits', async () => {
    const { t, userId, as, listingId } = await setup()
    await as.mutation(api.favorites.add, { listingId })
    await t.run(async (ctx) => {
      await ctx.db.patch(userId, { credits: 0 })
      await ctx.db.patch(listingId, { lastScrapedAt: Date.now() - 3 * 24 * HOUR })
      const fav = await ctx.db.query('favorites').first()
      await ctx.db.patch(fav!._id, { nextCheckAt: Date.now() - 1000 })
    })
    const fetch = stubFirecrawl()
    const favoriteId = await t.run(async (ctx) => (await ctx.db.query('favorites').first())!._id)
    await t.action(internal.recheck.recheckListing, { listingId, favoriteIds: [favoriteId] })
    expect(fetch.mock.calls.map(authOf)).toContain('Bearer fc-user-5555')
    const { fav, ledger } = await t.run(async (ctx) => ({
      fav: (await ctx.db.get(favoriteId))!,
      ledger: await ctx.db.query('creditLedger').collect(),
    }))
    expect(fav.paused).toBeFalsy()
    expect(ledger.filter((r) => r.kind === 'recheck')).toEqual([])
  })
})
