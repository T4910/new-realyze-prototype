/**
 * The `/api/chat` handler end to end over HTTP, with Convex, auth and the model
 * replaced: status codes, which turn mutations run (and so what is charged),
 * and what the stream says when the user's own key can't answer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'

type Chunk = { type: string; [k: string]: unknown }

const auth = vi.hoisted(() => ({ token: 'jwt' as string | null }))
vi.mock('#/lib/auth-server', () => ({ getToken: async () => auth.token }))

/** Convex calls by function name; each test sets what they return. */
const convex = vi.hoisted(() => ({
  handlers: {} as Record<string, (args: Record<string, unknown>) => unknown>,
  calls: [] as { name: string; args: Record<string, unknown> }[],
}))
vi.mock('convex/browser', () => ({
  ConvexHttpClient: class {
    setAuth() {}
    private call(ref: unknown, args: Record<string, unknown>) {
      const name = getFunctionName(ref as never)
      convex.calls.push({ name, args })
      const handler = convex.handlers[name]
      if (!handler) throw new Error(`unexpected call to ${name}`)
      return Promise.resolve().then(() => handler(args))
    }
    action(ref: unknown, args: Record<string, unknown>) {
      return this.call(ref, args)
    }
    mutation(ref: unknown, args: Record<string, unknown>) {
      return this.call(ref, args)
    }
  },
}))

/** Each `runAgent` call takes the next script; `userKey` says which key it ran on. */
const agent = vi.hoisted(() => ({
  scripts: [] as Chunk[][],
  runs: [] as { userKey?: unknown }[],
}))
vi.mock('#/server/agent', () => {
  class ChatNotConfigured extends Error {
    constructor(name: string) {
      super(`Set ${name}`)
    }
  }
  return {
    HISTORY_LIMIT: 40,
    ChatNotConfigured,
    chatSecret: () => {
      if (!process.env.CHAT_SERVER_SECRET) throw new ChatNotConfigured('CHAT_SERVER_SECRET')
      return process.env.CHAT_SERVER_SECRET
    },
    ourKeyConfigured: () => !!process.env.ANTHROPIC_API_KEY,
    toStorable: <T>(v: T) => v,
    // Like the real one, hands the reply to `onFinish` when the run finishes.
    runAgent: (opts: {
      userKey?: unknown
      callbacks: { onFinish: (reply: Record<string, unknown>) => Promise<void> }
    }) => {
      agent.runs.push({ userKey: opts.userKey })
      const script = agent.scripts.shift() ?? []
      return (async function* () {
        yield* script
        if (script.some((c) => c.type === 'RUN_FINISHED')) {
          const text = script.flatMap((c) => (c.type === 'TEXT_MESSAGE_CONTENT' ? [c.delta] : []))
          await opts.callbacks.onFinish({ uiMessage: {}, text: text.join(''), listingIds: [] })
        }
      })()
    },
  }
})

const { handleChat } = await import('#/routes/api/chat')

const started: Chunk = { type: 'RUN_STARTED', threadId: 'c1', runId: 'r1' }
const text: Chunk = { type: 'TEXT_MESSAGE_CONTENT', messageId: 'a1', delta: 'Here are flats' }
const finished: Chunk = { type: 'RUN_FINISHED', threadId: 'c1', runId: 'r1' }
const failed: Chunk = { type: 'RUN_ERROR', message: 'invalid api key', code: '401' }

function request(forwardedProps: Record<string, unknown> = { conversationId: 'c1' }) {
  return new Request('http://localhost/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      threadId: 'c1',
      runId: 'r1',
      messages: [{ id: 'u1', role: 'user', content: 'Flats in Lekki' }],
      tools: [],
      context: [],
      forwardedProps,
    }),
  })
}

/** The SSE body's events, parsed. */
async function events(res: Response): Promise<Chunk[]> {
  const body = await res.text()
  return body
    .split('\n')
    .filter((l) => l.startsWith('data: '))
    .map((l) => l.slice(6))
    .filter((d) => d !== '[DONE]')
    .map((d) => JSON.parse(d) as Chunk)
}

const called = (name: string) => convex.calls.filter((c) => c.name === name)

const saved = { ...process.env }
beforeEach(() => {
  auth.token = 'jwt'
  process.env.CHAT_SERVER_SECRET = 's3cret'
  process.env.VITE_CONVEX_URL = 'http://127.0.0.1:3210'
  process.env.ANTHROPIC_API_KEY = 'sk-ours'
  convex.calls.length = 0
  convex.handlers = {
    'credentials:chatKey': () => null,
    'chat:beginTurn': () => ({ messageId: 'm1', balance: 150 }),
    'chat:finishTurn': () => null,
    'chat:refundTurn': () => null,
    'chat:chargeTurn': () => null,
  }
  agent.scripts.length = 0
  agent.runs.length = 0
})
afterEach(() => {
  process.env = { ...saved }
})

describe('/api/chat', () => {
  it('answers 401 without a session and starts nothing', async () => {
    auth.token = null
    const res = await handleChat(request())
    expect(res.status).toBe(401)
    expect(convex.calls).toEqual([])
  })

  it('answers 501 when the chat server secret is missing', async () => {
    delete process.env.CHAT_SERVER_SECRET
    const res = await handleChat(request())
    expect(res.status).toBe(501)
    expect(await res.json()).toMatchObject({ error: { code: 'NOT_CONFIGURED' } })
  })

  it('answers 402 when the user cannot pay, and runs no model', async () => {
    convex.handlers['chat:beginTurn'] = () => {
      throw new ConvexError({ code: 'INSUFFICIENT_CREDITS', message: 'Not enough credits' })
    }
    const res = await handleChat(request())
    expect(res.status).toBe(402)
    expect(agent.runs).toEqual([])
  })

  it('with no key of their own, one credit turn streams on our key', async () => {
    agent.scripts.push([started, text, finished])
    const res = await handleChat(request())
    expect(res.status).toBe(200)
    expect((await events(res)).map((e) => e.type)).toEqual([
      'RUN_STARTED',
      'TEXT_MESSAGE_CONTENT',
      'RUN_FINISHED',
    ])
    expect(called('chat:beginTurn').map((c) => c.args.payWith)).toEqual(['credits'])
    expect(agent.runs).toEqual([{ userKey: undefined }])
    expect(called('chat:chargeTurn')).toEqual([])
  })

  it('sends no event ids, so a dropped stream is never re-requested (and charged) by the client', async () => {
    agent.scripts.push([started, text, finished])
    const body = await (await handleChat(request())).text()
    expect(body).toContain('data: ')
    expect(body.split('\n').filter((l) => l.startsWith('id:'))).toEqual([])
  })

  it('stores the finished reply once', async () => {
    agent.scripts.push([started, text, finished])
    await events(await handleChat(request()))
    expect(called('chat:finishTurn')).toEqual([
      {
        name: 'chat:finishTurn',
        args: expect.objectContaining({
          secret: 's3cret',
          conversationId: 'c1',
          text: 'Here are flats',
        }),
      },
    ])
  })

  it('a key that fails before replying, under fallback, charges once and answers on our key', async () => {
    convex.handlers['credentials:chatKey'] = () => ({
      status: 'ready',
      provider: 'openai',
      apiKey: 'sk-user',
      onFailure: 'use_credits',
    })
    agent.scripts.push([started, failed], [started, text, finished])
    const res = await handleChat(request())
    const types = (await events(res)).map((e) => e.type)
    expect(types).toContain('TEXT_MESSAGE_CONTENT')
    expect(types).not.toContain('RUN_ERROR')
    expect(called('chat:beginTurn').map((c) => c.args.payWith)).toEqual(['user_key'])
    expect(called('chat:chargeTurn')).toHaveLength(1)
    expect(called('chat:refundTurn')).toEqual([])
    expect(agent.runs.map((r) => (r.userKey ? 'user' : 'ours'))).toEqual(['user', 'ours'])
  })

  it('a key that fails before replying, under stop, asks: nothing charged, the message handed back', async () => {
    convex.handlers['credentials:chatKey'] = () => ({
      status: 'ready',
      provider: 'openai',
      apiKey: 'sk-user',
      onFailure: 'ask',
    })
    agent.scripts.push([started, failed])
    const res = await handleChat(request())
    const out = await events(res)
    expect(out.at(-1)).toMatchObject({
      type: 'RUN_ERROR',
      code: 'KEY_FAILED',
      message: 'OpenAI rejected your key. It may have been revoked or mistyped.',
    })
    expect(called('chat:chargeTurn')).toEqual([])
    expect(called('chat:refundTurn')).toHaveLength(1)
    expect(agent.runs).toHaveLength(1)
  })

  it('an unusable key under stop asks before anything is saved or charged', async () => {
    convex.handlers['credentials:chatKey'] = () => ({
      status: 'unusable',
      provider: 'openai',
      onFailure: 'ask',
    })
    const res = await handleChat(request())
    expect(await events(res)).toMatchObject([{ type: 'RUN_ERROR', code: 'KEY_FAILED' }])
    expect(called('chat:beginTurn')).toEqual([])
    expect(agent.runs).toEqual([])
  })

  it('an unusable key under fallback goes on credits', async () => {
    convex.handlers['credentials:chatKey'] = () => ({
      status: 'unusable',
      provider: 'openai',
      onFailure: 'use_credits',
    })
    agent.scripts.push([started, text, finished])
    await events(await handleChat(request()))
    expect(called('chat:beginTurn').map((c) => c.args.payWith)).toEqual(['credits'])
    expect(agent.runs).toEqual([{ userKey: undefined }])
  })

  it('if the key lookup fails, nothing is charged', async () => {
    convex.handlers['credentials:chatKey'] = () => {
      throw new Error('network')
    }
    const res = await handleChat(request())
    expect(res.status).toBe(500)
    expect(called('chat:beginTurn')).toEqual([])
  })

  it("our key failing says it's our problem and refunds, without the provider's words", async () => {
    agent.scripts.push([
      started,
      {
        type: 'RUN_ERROR',
        code: '400',
        message: 'Your credit balance is too low to access the Anthropic API.',
      },
    ])
    const out = await events(await handleChat(request()))
    expect(out.at(-1)).toMatchObject({ type: 'RUN_ERROR', code: 'SERVICE_UNAVAILABLE' })
    expect(String(out.at(-1)?.message)).not.toContain('credit balance')
  })

  it('"Continue on credits" skips the key lookup and pays with credits', async () => {
    agent.scripts.push([started, text, finished])
    await events(await handleChat(request({ conversationId: 'c1', payWith: 'credits' })))
    expect(called('credentials:chatKey')).toEqual([])
    expect(called('chat:beginTurn').map((c) => c.args.payWith)).toEqual(['credits'])
  })
})
