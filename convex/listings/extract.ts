import { chat } from '@tanstack/ai'
import { createAnthropicChat } from '@tanstack/ai-anthropic'
import { extractedListingSchema, extractedSearchPageSchema } from '../shared/listing'
import type { ExtractedListing, ExtractedSearchPage } from '../shared/listing'

/**
 * Structured extraction with TanStack AI. Always runs on our server key
 * (ANTHROPIC_API_KEY), never a user's key: its output goes into the shared
 * catalogue, so it must be consistent whoever triggered the scrape.
 */

const DEFAULT_MODEL = 'claude-haiku-5-5'
/** Pages are trimmed to keep extraction cheap; listing details sit near the top. */
const MAX_PAGE_CHARS = 60_000

export class ExtractionNotConfigured extends Error {
  constructor() {
    super('Extraction is not configured: set ANTHROPIC_API_KEY on the Convex deployment')
    this.name = 'ExtractionNotConfigured'
  }
}

/** Throws ExtractionNotConfigured when there is no key, so callers can check before scraping. */
export function assertExtractionConfigured() {
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) throw new ExtractionNotConfigured()
  return apiKey
}

function adapter() {
  const apiKey = assertExtractionConfigured()
  // An empty EXTRACTION_MODEL counts as unset.
  const model = (process.env.EXTRACTION_MODEL || DEFAULT_MODEL) as typeof DEFAULT_MODEL
  return createAnthropicChat(model, apiKey)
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

export async function extractListing(url: string, markdown: string): Promise<ExtractedListing> {
  const result = await chat({
    adapter: adapter(),
    // One-shot calls; the thread id only labels the run in TanStack AI's events.
    threadId: `extract-listing-${crypto.randomUUID()}`,
    systemPrompts: [LISTING_PROMPT],
    messages: [{ role: 'user', content: pageMessage(url, markdown) }],
    outputSchema: extractedListingSchema,
  })
  return extractedListingSchema.parse(result)
}

export async function extractSearchPage(
  url: string,
  markdown: string,
): Promise<ExtractedSearchPage> {
  const result = await chat({
    adapter: adapter(),
    threadId: `extract-search-${crypto.randomUUID()}`,
    systemPrompts: [SEARCH_PROMPT],
    messages: [{ role: 'user', content: pageMessage(url, markdown) }],
    outputSchema: extractedSearchPageSchema,
  })
  return extractedSearchPageSchema.parse(result)
}
