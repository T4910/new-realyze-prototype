/**
 * `runAgent` stores the reply through `callbacks.onFinish`, both when the turn
 * finishes and when the user stops it, with the text and cards the user saw.
 * The model call itself is replaced: this checks the hand-off, not the model.
 */
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import type { ModelMessage } from '@tanstack/ai'

type Middleware = {
  onFinish: (ctx: { messages: ModelMessage[]; messageCount: number }) => Promise<void>
  onAbort: (ctx: { messages: ModelMessage[]; messageCount: number }) => Promise<void>
  onError: (ctx: unknown, info: { error: unknown }) => Promise<void>
}
const captured = vi.hoisted(() => ({ middleware: [] as unknown[] }))
vi.mock('@tanstack/ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/ai')>()),
  chat: (opts: { middleware: unknown[] }) => {
    captured.middleware = opts.middleware
    return (async function* () {})()
  },
}))

const { runAgent } = await import('./agent')

const user: ModelMessage = { role: 'user', content: 'Flats in Lekki' }
const toolCall: ModelMessage = {
  role: 'assistant',
  content: null,
  toolCalls: [
    {
      id: 't1',
      type: 'function',
      function: { name: 'searchListings', arguments: '{}' },
    },
  ],
}
const toolResult: ModelMessage = {
  role: 'tool',
  toolCallId: 't1',
  content: JSON.stringify({ listingIds: ['l1', 'l2'] }),
}
const answer: ModelMessage = { role: 'assistant', content: 'Two flats in Lekki.' }

function start() {
  const callbacks = {
    onFinish: vi.fn(async () => undefined),
    onError: vi.fn(async () => undefined),
  }
  runAgent({
    convex: {} as never,
    messages: [user],
    threadId: 'c1',
    abortController: new AbortController(),
    callbacks,
  })
  return { callbacks, middleware: captured.middleware[0] as Middleware }
}

beforeEach(() => {
  process.env.CHAT_SERVER_SECRET = 's3cret'
  process.env.ANTHROPIC_API_KEY = 'sk-test'
})

describe('runAgent', () => {
  it('a finished turn hands its reply, cards and search summary to onFinish once', async () => {
    const { callbacks, middleware } = start()
    await middleware.onFinish({ messages: [user, toolCall, toolResult, answer], messageCount: 1 })
    expect(callbacks.onFinish).toHaveBeenCalledTimes(1)
    expect(callbacks.onFinish.mock.calls[0]).toEqual([
      expect.objectContaining({
        text: 'Two flats in Lekki.',
        listingIds: ['l1', 'l2'],
        searchSummary: { fromIndex: 2, liveSites: [] },
      }),
    ])
  })

  it('a stopped turn still stores what was written', async () => {
    const { callbacks, middleware } = start()
    await middleware.onAbort({ messages: [user, answer], messageCount: 1 })
    expect(callbacks.onFinish.mock.calls[0]).toEqual([
      expect.objectContaining({ text: 'Two flats in Lekki.', listingIds: [] }),
    ])
  })

  it('a model failure goes to onError, not onFinish', async () => {
    const { callbacks, middleware } = start()
    const error = new Error('overloaded')
    await middleware.onError({}, { error })
    expect(callbacks.onError).toHaveBeenCalledWith(error)
    expect(callbacks.onFinish).not.toHaveBeenCalled()
  })
})
