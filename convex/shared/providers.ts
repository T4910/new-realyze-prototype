import type { CredentialProvider } from '../validators'

export type ProviderKind = 'ai' | 'scraper'

export const PROVIDER_INFO: Record<
  CredentialProvider,
  { label: string; kind: ProviderKind; connect: 'api_key' | 'oauth'; keyHint?: string }
> = {
  anthropic: { label: 'Anthropic', kind: 'ai', connect: 'api_key', keyHint: 'sk-ant-…' },
  openai: { label: 'OpenAI', kind: 'ai', connect: 'api_key', keyHint: 'sk-…' },
  gemini: { label: 'Google Gemini', kind: 'ai', connect: 'api_key', keyHint: 'AIza…' },
  openrouter: { label: 'OpenRouter', kind: 'ai', connect: 'oauth' },
  chatgpt: { label: 'ChatGPT plan', kind: 'ai', connect: 'oauth' },
  firecrawl: { label: 'Firecrawl', kind: 'scraper', connect: 'api_key', keyHint: 'fc-…' },
  brightdata: { label: 'Bright Data', kind: 'scraper', connect: 'api_key' },
  scrapingbee: { label: 'ScrapingBee', kind: 'scraper', connect: 'api_key' },
}

/** Chat uses the user's preferred AI key, or else the first connected one in this order. */
export const AI_PROVIDER_ORDER = ['anthropic', 'openai', 'gemini', 'openrouter', 'chatgpt'] as const
export type AiProvider = (typeof AI_PROVIDER_ORDER)[number]

export const isAiProvider = (p: CredentialProvider): p is AiProvider =>
  PROVIDER_INFO[p].kind === 'ai'

export type KeyFailurePolicy = 'fallback_to_credits' | 'stop'

/**
 * What to do when a user's AI key fails before the reply starts. A ChatGPT
 * plan that hits its cap always asks first, whatever the setting.
 */
export function keyFailureAction(provider: AiProvider, policy: KeyFailurePolicy) {
  return provider === 'chatgpt' || policy === 'stop' ? 'ask' : 'use_credits'
}

/** The last four characters shown for a saved key. */
export const last4 = (secret: string) => secret.trim().slice(-4)
