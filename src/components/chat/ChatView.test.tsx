// @vitest-environment happy-dom
/**
 * The chat as rendered, against a fake `/api/chat`: a failed request is never
 * re-sent on its own (each request is a charged message), "Continue on
 * credits" resends once with `payWith: 'credits'` for that message only, and
 * at most three listing cards show inline.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { UIMessage } from '@tanstack/ai-react'
import type { Id } from '../../../convex/_generated/dataModel'

vi.mock('@tanstack/react-router', () => ({
  // The href shows which settings tab a link opens.
  Link: ({
    children,
    search,
  }: {
    children: React.ReactNode
    search?: (s: object) => { settings?: string }
  }) => <a href={`?settings=${search?.({}).settings ?? ''}`}>{children}</a>,
}))
vi.mock('streamdown', () => ({
  Streamdown: ({ children }: { children: string }) => <div>{children}</div>,
}))
vi.mock('./useListingCards', () => ({
  useListingCards: (ids: string[]) => ({ data: ids.map((_id) => ({ _id })) }),
  useNow: () => 0,
}))
vi.mock('./ListingCard', () => ({
  ListingCard: ({ card }: { card: { _id: string } }) => (
    <div data-testid="listing-card">{card._id}</div>
  ),
}))
vi.mock('./PropertiesPanel', () => ({ PropertiesPanel: () => null }))
vi.mock('./SearchedLine', () => ({ SearchedLine: () => null }))

const { ChatView } = await import('./ChatView')

const conversationId = 'c1' as Id<'conversations'>
type Body = { forwardedProps?: Record<string, unknown>; messages: { role: string }[] }

/** Each request takes the next queued response; `bodies` records what was sent. */
const server = { bodies: [] as Body[], responses: [] as (() => Response)[] }

const sse =
  (...events: Record<string, unknown>[]) =>
  () =>
    new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), {
      headers: { 'Content-Type': 'text/event-stream' },
    })
const reply = (text: string) => {
  const runId = `r${Math.random()}`
  return sse(
    { type: 'RUN_STARTED', threadId: conversationId, runId },
    { type: 'TEXT_MESSAGE_START', messageId: `a-${runId}`, role: 'assistant' },
    { type: 'TEXT_MESSAGE_CONTENT', messageId: `a-${runId}`, delta: text },
    { type: 'TEXT_MESSAGE_END', messageId: `a-${runId}` },
    { type: 'RUN_FINISHED', threadId: conversationId, runId },
  )
}
const keyFailed = sse(
  { type: 'RUN_STARTED', threadId: conversationId, runId: 'kf' },
  {
    type: 'RUN_ERROR',
    runId: 'kf',
    code: 'KEY_FAILED',
    message: 'Your OpenAI key failed: invalid api key.',
  },
)

beforeEach(() => {
  server.bodies.length = 0
  server.responses.length = 0
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    server.bodies.push(JSON.parse(init?.body as string) as Body)
    const next = server.responses.shift()
    return next ? next() : new Response('no response queued', { status: 500 })
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function send(text: string) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: text } })
  fireEvent.submit(screen.getByRole('textbox').closest('form')!)
}

describe('chat view', () => {
  it('"Continue on credits" resends the failed message once on credits, then goes back to the key', async () => {
    server.responses.push(keyFailed, reply('On credits: 3 flats'), reply('Back on your key'))
    render(<ChatView conversationId={conversationId} initialMessages={[]} />)
    send('Flats in Lekki')
    await screen.findByText(/Your OpenAI key failed/)
    expect(server.bodies).toHaveLength(1)
    expect(server.bodies[0].forwardedProps).toEqual({ conversationId })

    fireEvent.click(screen.getByRole('button', { name: 'Continue on credits' }))
    await screen.findByText('On credits: 3 flats')
    expect(server.bodies).toHaveLength(2)
    expect(server.bodies[1].forwardedProps).toEqual({ conversationId, payWith: 'credits' })
    expect(server.bodies[1].messages.filter((m) => m.role === 'user')).toHaveLength(1)

    send('Any with parking?')
    await screen.findByText('Back on your key')
    expect(server.bodies).toHaveLength(3)
    expect(server.bodies[2].forwardedProps).toEqual({ conversationId })
  })

  it('a failed request is not sent again unless the user asks', async () => {
    // 503 is a status the client may retry on its own; it must not, as our
    // server sends no event ids to resume from (see chatRoute.test).
    server.responses.push(() => new Response('busy', { status: 503 }), reply('Second try'))
    render(<ChatView conversationId={conversationId} initialMessages={[]} />)
    send('Flats in Lekki')
    await screen.findByRole('button', { name: 'Try again' })
    await new Promise((r) => setTimeout(r, 300))
    expect(server.bodies).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByText('Second try')
    expect(server.bodies).toHaveLength(2)
  })

  it('when our AI provider is down, points to adding your own key', async () => {
    server.responses.push(
      sse(
        { type: 'RUN_STARTED', threadId: conversationId, runId: 'b' },
        {
          type: 'RUN_ERROR',
          runId: 'b',
          code: 'SERVICE_UNAVAILABLE',
          message: "Our AI provider isn't working right now. You weren't charged.",
        },
      ),
    )
    render(<ChatView conversationId={conversationId} initialMessages={[]} />)
    send('Flats in Lekki')
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain("Our AI provider isn't working right now.")
    const link = screen.getByText('adding your own AI key')
    expect(link.getAttribute('href')).toBe('?settings=providers')
    expect(alert.textContent).toContain(
      'Keep chatting by adding your own AI key, or try again later.',
    )
    expect(screen.getByRole('button', { name: 'try again' })).toBeTruthy()
  })

  it('a chat too long to read points to a new chat', async () => {
    server.responses.push(
      sse(
        { type: 'RUN_STARTED', threadId: conversationId, runId: 't' },
        {
          type: 'RUN_ERROR',
          runId: 't',
          code: 'TOO_LONG',
          message: 'This chat has grown too long.',
        },
      ),
    )
    render(<ChatView conversationId={conversationId} initialMessages={[]} />)
    send('Flats in Lekki')
    await screen.findByText(/This chat has grown too long/)
    expect(screen.getByText('New chat')).toBeTruthy()
  })

  it('a reopened chat whose message got no reply offers to send it again', async () => {
    server.responses.push(reply('3 flats found'))
    const unsent = {
      id: 'u1',
      role: 'user',
      parts: [{ type: 'text', content: 'Flats in Lekki' }],
    } as UIMessage
    render(<ChatView conversationId={conversationId} initialMessages={[unsent]} unanswered />)
    expect(screen.getByText('Flats in Lekki')).toBeTruthy()
    expect(server.bodies).toEqual([])

    fireEvent.click(screen.getByRole('button', { name: 'Send it again' }))
    await screen.findByText('3 flats found')
    expect(server.bodies).toHaveLength(1)
    expect(server.bodies[0].messages.filter((m) => m.role === 'user')).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Send it again' })).toBeNull()
  })

  it('a network failure says so', async () => {
    vi.mocked(globalThis.fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    render(<ChatView conversationId={conversationId} initialMessages={[]} />)
    send('Flats in Lekki')
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Lost the connection to Realyze',
    )
  })

  it('shows at most three cards inline, and a link to all of them', () => {
    const ids = ['l1', 'l2', 'l3', 'l4', 'l5']
    const found = {
      id: 'a1',
      role: 'assistant',
      parts: [
        {
          type: 'tool-call',
          id: 't1',
          name: 'searchListings',
          arguments: '{}',
          state: 'input-complete',
          output: { listingIds: ids },
        },
        { type: 'text', content: 'Here are five.' },
      ],
    } as unknown as UIMessage
    render(<ChatView conversationId={conversationId} initialMessages={[found]} />)
    expect(screen.getAllByTestId('listing-card').map((c) => c.textContent)).toEqual([
      'l1',
      'l2',
      'l3',
    ])
    expect(screen.getByRole('button', { name: 'View all 5' })).toBeTruthy()
    expect(server.bodies).toEqual([])
  })
})
