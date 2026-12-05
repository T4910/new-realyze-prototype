import { chat, maxIterations, modelMessagesToUIMessages, toolDefinition } from '@tanstack/ai'
import type { ModelMessage, UIMessage } from '@tanstack/ai'
import { createAnthropicChat } from '@tanstack/ai-anthropic'
import { createGeminiChat } from '@tanstack/ai-gemini'
import { createOpenaiChat } from '@tanstack/ai-openai'
import { openaiCompatibleText } from '@tanstack/ai-openai/compatible'
import type { ConvexHttpClient } from 'convex/browser'
import { z } from 'zod'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import type { AiProvider } from '../../convex/shared/providers'
import { searchParamsSchema } from '../../convex/shared/searchParams'
import { TOOL, turnResults } from '#/lib/chat/turn-results'

const DEFAULT_CHAT_MODEL = 'claude-sonnet-5-5'
/** Tool rounds per turn: search, a couple of live sites, a detail look-up, then the answer. */
const MAX_ITERATIONS = 6
/** Earlier messages sent back to the model; older ones are dropped. */
export const HISTORY_LIMIT = 40

const SYSTEM_PROMPT = `You are Realyze, an assistant that finds property listings for sale or rent.

How to search:
1. Turn the request into search parameters (city, area, country, property type, buy or rent, bedrooms, price and currency). Use the city's or area's plain name.
2. Always call ${TOOL.searchListings} first. It searches our index of listings already collected.
3. Call ${TOOL.scrapeSearchPage} for a site only when the index has fewer than 5 good matches or that site's results for this search are not fresh, and the site has liveSearchAvailable. Check at most 2 sites per message.
4. Use ${TOOL.getListing} when the user asks about one listing in detail.

How to answer:
- The app shows listing cards under your reply, so don't repeat every listing. Summarise what was found in a few sentences and point out the best matches by title, with their price and area.
- Only mention listings the tools returned. Never invent listings, prices or links.
- Say how fresh the results are when it matters (hoursSinceChecked).
- If nothing matches, say so and suggest how to widen the search.
- Keep replies short and plain. Use markdown lists sparingly. Never output raw JSON.`

export class ChatNotConfigured extends Error {
  constructor(name: string) {
    super(`Chat is not configured: set ${name} in .env.local`)
    this.name = 'ChatNotConfigured'
  }
}

export function chatSecret() {
  const secret = process.env.CHAT_SERVER_SECRET
  if (!secret) throw new ChatNotConfigured('CHAT_SERVER_SECRET')
  return secret
}

/** Whether chat on credits (our own Anthropic key) is set up. */
export const ourKeyConfigured = () => !!process.env.ANTHROPIC_API_KEY

export function chatConfig() {
  const secret = chatSecret()
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) throw new ChatNotConfigured('ANTHROPIC_API_KEY')
  const model = (process.env.CHAT_MODEL || DEFAULT_CHAT_MODEL) as typeof DEFAULT_CHAT_MODEL
  return { apiKey, secret, model }
}

/** A user's own AI key for one turn. */
export type UserAiKey = { provider: AiProvider; apiKey: string }

/** Models used with users' own keys. */
const USER_KEY_MODELS = {
  anthropic: DEFAULT_CHAT_MODEL,
  openai: 'gpt-5.5',
  gemini: 'gemini-3.5-flash',
  openrouter: 'openrouter/auto',
} as const

function adapterFor(key: UserAiKey | undefined) {
  if (!key) {
    const { apiKey, model } = chatConfig()
    return createAnthropicChat(model, apiKey)
  }
  switch (key.provider) {
    case 'anthropic':
      return createAnthropicChat(USER_KEY_MODELS.anthropic, key.apiKey)
    case 'openai':
      return createOpenaiChat(USER_KEY_MODELS.openai, key.apiKey)
    case 'gemini':
      return createGeminiChat(USER_KEY_MODELS.gemini, key.apiKey)
    case 'openrouter':
      return openaiCompatibleText(USER_KEY_MODELS.openrouter, {
        name: 'openrouter',
        baseURL: 'https://openrouter.ai/api/v1',
        apiKey: key.apiKey,
        api: 'chat-completions',
      })
    case 'chatgpt':
      // Sign in with ChatGPT is not available yet, so no key is ever saved for it.
      throw new Error('ChatGPT plans are not supported yet')
  }
}

/** Convex values can't hold Dates, undefined or `_`-prefixed keys from the wire; JSON round-trip them. */
export const toStorable = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

function tools(convex: ConvexHttpClient, secret: string) {
  const searchListings = toolDefinition({
    name: TOOL.searchListings,
    description:
      'Search the index of listings already collected. Returns matches (newest first) and, per site, whether this search has fresh cached results and whether a live search is available.',
    inputSchema: z.object({ params: searchParamsSchema }),
  }).server(async ({ params }) => convex.query(api.search.searchListings, { params }))

  const scrapeSearchPage = toolDefinition({
    name: TOOL.scrapeSearchPage,
    description:
      'Run the search live on one site (by host, e.g. propertypro.ng) and add what it finds to the index. Slow and costly: use only when the index is thin or stale.',
    inputSchema: z.object({ site: z.string(), params: searchParamsSchema }),
  }).server(async ({ site, params }) =>
    convex.action(api.search.liveSearch, { secret, site, params }),
  )

  const getListing = toolDefinition({
    name: TOOL.getListing,
    description: "Get one listing's full details by its id.",
    inputSchema: z.object({ id: z.string() }),
  }).server(async ({ id }) => {
    const listing = await convex.query(api.listings.queries.get, { id: id as Id<'listings'> })
    if (!listing) return { found: false }
    const { _id, _creationTime: _created, groupId: _group, ...rest } = listing
    return { found: true, id: _id, ...rest }
  })

  return [searchListings, scrapeSearchPage, getListing]
}

/** Folds the assistant messages a turn produced into one UI message for storage. */
export function assistantMessage(newMessages: ReadonlyArray<ModelMessage>): UIMessage | null {
  const ui = modelMessagesToUIMessages([...newMessages]).filter((m) => m.role === 'assistant')
  if (!ui.length) return null
  return { ...ui[0], parts: ui.flatMap((m) => m.parts) }
}

export type TurnCallbacks = {
  onFinish: (reply: {
    uiMessage: UIMessage
    text: string
    listingIds: Id<'listings'>[]
    searchSummary?: { fromIndex: number; liveSites: { site: string; count: number; ok: boolean }[] }
  }) => Promise<void>
  onError: (error: unknown) => Promise<void>
}

export function runAgent(opts: {
  convex: ConvexHttpClient
  messages: Parameters<typeof chat>[0]['messages']
  threadId: string
  abortController: AbortController
  callbacks: TurnCallbacks
  /** The user's own AI key; without it the turn runs on ours. */
  userKey?: UserAiKey
}) {
  const secret = chatSecret()
  const adapter = adapterFor(opts.userKey)
  const save = async (ctx: { messages: ReadonlyArray<ModelMessage>; messageCount: number }) => {
    const message = assistantMessage(ctx.messages.slice(ctx.messageCount))
    if (!message) return
    const results = turnResults(message.parts)
    const searched = message.parts.some(
      (p) =>
        p.type === 'tool-call' &&
        (p.name === TOOL.searchListings || p.name === TOOL.scrapeSearchPage),
    )
    await opts.callbacks.onFinish({
      uiMessage: toStorable(message),
      text: message.parts.flatMap((p) => (p.type === 'text' ? [p.content] : [])).join('\n'),
      listingIds: results.listingIds,
      searchSummary: searched
        ? {
            fromIndex: results.fromIndex,
            liveSites: results.liveSites.map(({ site, count, ok }) => ({ site, count, ok })),
          }
        : undefined,
    })
  }
  return chat({
    adapter,
    messages: opts.messages,
    threadId: opts.threadId,
    systemPrompts: [SYSTEM_PROMPT],
    tools: tools(opts.convex, secret),
    agentLoopStrategy: maxIterations(MAX_ITERATIONS),
    abortController: opts.abortController,
    middleware: [
      {
        onFinish: (ctx) => save(ctx),
        // A stopped reply keeps what was written so far; the message was still answered.
        onAbort: (ctx) => save(ctx),
        onError: (_ctx, info) => opts.callbacks.onError(info.error),
      },
    ],
  })
}
