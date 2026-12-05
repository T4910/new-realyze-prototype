import { chat } from '@tanstack/ai'
import { createAnthropicChat } from '@tanstack/ai-anthropic'
import { extractedListingSchema, extractedSearchPageSchema } from '../shared/listing'
import type { ExtractedListing, ExtractedSearchPage } from '../shared/listing'
import { classifyFailure, ownKeyError } from '../shared/aiFailure'
import type { FailureKind, ModelFailure } from '../shared/aiFailure'
import { PROVIDER_INFO } from '../shared/providers'
import { userKeyAdapter } from '../lib/aiAdapters'
import type { UserAiKey } from '../lib/aiAdapters'

/**
 * Structured extraction with TanStack AI. Runs on our server key
 * (ANTHROPIC_API_KEY), so the shared catalogue is read the same way whoever
 * triggered the scrape. When ours is missing or our provider fails (no
 * credit, key rejected, overloaded), it runs on the requesting user's own AI
 * key instead, if they saved one.
 */

const DEFAULT_MODEL = 'claude-haiku-5-5'
/** Pages are trimmed to keep extraction cheap; listing details sit near the top. */
const MAX_PAGE_CHARS = 60_000

/** No key to extract with: ours isn't set and the user has none. */
export class ExtractionNotConfigured extends Error {
  constructor() {
    super('Extraction is not configured: set ANTHROPIC_API_KEY on the Convex deployment')
    this.name = 'ExtractionNotConfigured'
  }
}

/** Our AI provider failed and the user has no AI key to use instead. */
export class OurAiDown extends Error {
  /** Worth retrying later (overloaded, rate limited), unlike a rejected key or no credit. */
  readonly transient: boolean
  constructor(cause: unknown, transient: boolean) {
    super(`Our AI provider failed: ${messageOf(cause)}`)
    this.name = 'OurAiDown'
    this.transient = transient
  }
}

/** The user's own AI key failed; `message` is written for the user. */
export class OwnAiKeyFailed extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OwnAiKeyFailed'
  }
}

/** Loads the requesting user's AI key, only when it is needed. */
export type AiKeyLoader = () => Promise<UserAiKey | undefined>

const messageOf = (error: unknown) => (error as Error)?.message ?? String(error)

/** A thrown model error as a failure to classify: SDK errors carry the HTTP status. */
function failureOf(error: unknown): ModelFailure {
  const status = (error as { status?: unknown })?.status
  return {
    message: messageOf(error),
    code: typeof status === 'number' ? String(status) : undefined,
  }
}

/** Remembers the loaded key, so it is decrypted at most once per scrape. */
export function onceKey(load: AiKeyLoader | undefined): AiKeyLoader {
  let loaded: Promise<UserAiKey | undefined> | undefined
  return () => (loaded ??= load ? load() : Promise.resolve(undefined))
}

/** Throws ExtractionNotConfigured when there is no key at all, so callers can check before scraping. */
export async function assertExtractionConfigured(userKey?: AiKeyLoader) {
  if (process.env.ANTHROPIC_API_KEY) return
  if (!(await userKey?.())) throw new ExtractionNotConfigured()
}

function ourModel() {
  // An empty EXTRACTION_MODEL counts as unset.
  return (process.env.EXTRACTION_MODEL || DEFAULT_MODEL) as typeof DEFAULT_MODEL
}

/** Runs one extraction on our key, then on the user's own key if our provider failed. */
async function withAdapter<T>(
  run: (
    adapter: ReturnType<typeof createAnthropicChat> | ReturnType<typeof userKeyAdapter>,
  ) => Promise<T>,
  userKey: AiKeyLoader | undefined,
): Promise<T> {
  const ourKey = process.env.ANTHROPIC_API_KEY
  let ours: { error: unknown; kind: FailureKind } | undefined
  if (ourKey) {
    try {
      return await run(createAnthropicChat(ourModel(), ourKey))
    } catch (error) {
      const kind = classifyFailure(failureOf(error))
      // A page the model couldn't read would fail on any key.
      if (kind === 'other' || kind === 'too_long') throw error
      ours = { error, kind }
    }
  }
  const key = await userKey?.()
  if (!key) {
    if (!ours) throw new ExtractionNotConfigured()
    throw new OurAiDown(ours.error, ours.kind === 'busy' || ours.kind === 'rate_limit')
  }
  try {
    return await run(userKeyAdapter(key, DEFAULT_MODEL))
  } catch (error) {
    throw new OwnAiKeyFailed(ownKeyError(PROVIDER_INFO[key.provider].label, failureOf(error)))
  }
}

const LISTING_PROMPT = `You extract one property listing from a scraped web page (markdown).
Rules:
- Only use facts on the page. Use null when a field isn't shown; never guess.
- price.amount is a plain number in the listed currency (e.g. "₦45m" -> 45000000). Use null for "price on request".
- price.period is "total" for a sale price, otherwise the rent period.
- propertyType: pick the closest value from the list; use "other" if none fits.
- status: "active" unless the page says sold, let/rented, under offer, or that the listing was removed.
- images: absolute URLs of property photos only (no logos, icons or agent avatars), at most 20.
- Keep the description as written, without marketing boilerplate from the site.`

const SEARCH_PROMPT = `You extract the listing cards from a scraped property search results page (markdown).
Rules:
- One entry per property card, in page order. Skip ads, featured agents and links to other sites.
- url must be the absolute URL of that card's details page.
- Only use facts shown on the card; use null when a field isn't shown.
- price.amount is a plain number (e.g. "₦45m" -> 45000000), null for "price on request".
- propertyType: closest value from the list, "other" if none fits.`

function pageMessage(url: string, markdown: string) {
  return `Page URL: ${url}\n\n---\n${markdown.slice(0, MAX_PAGE_CHARS)}`
}

export async function extractListing(
  url: string,
  markdown: string,
  userKey?: AiKeyLoader,
): Promise<ExtractedListing> {
  const result = await withAdapter(
    (adapter) =>
      chat({
        adapter,
        // One-shot calls; the thread id only labels the run in TanStack AI's events.
        threadId: `extract-listing-${crypto.randomUUID()}`,
        systemPrompts: [LISTING_PROMPT],
        messages: [{ role: 'user', content: pageMessage(url, markdown) }],
        outputSchema: extractedListingSchema,
      }),
    userKey,
  )
  return extractedListingSchema.parse(result)
}

export async function extractSearchPage(
  url: string,
  markdown: string,
  userKey?: AiKeyLoader,
): Promise<ExtractedSearchPage> {
  const result = await withAdapter(
    (adapter) =>
      chat({
        adapter,
        threadId: `extract-search-${crypto.randomUUID()}`,
        systemPrompts: [SEARCH_PROMPT],
        messages: [{ role: 'user', content: pageMessage(url, markdown) }],
        outputSchema: extractedSearchPageSchema,
      }),
    userKey,
  )
  return extractedSearchPageSchema.parse(result)
}
