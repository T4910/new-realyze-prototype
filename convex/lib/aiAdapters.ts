import { createAnthropicChat } from '@tanstack/ai-anthropic'
import { createGeminiChat } from '@tanstack/ai-gemini'
import { createOpenaiChat } from '@tanstack/ai-openai'
import { openaiCompatibleText } from '@tanstack/ai-openai/compatible'
import type { AiProvider } from '../shared/providers'

/** A user's own AI key. */
export type UserAiKey = { provider: AiProvider; apiKey: string }

/** Models used with users' own keys; Anthropic's is chosen by the caller. */
const USER_KEY_MODELS = {
  openai: 'gpt-5.5',
  gemini: 'gemini-3.5-flash',
  openrouter: 'openrouter/auto',
} as const

/**
 * Who is calling, for OpenRouter: it names the app on the user's keys and
 * activity ("Realyze" rather than "An app"). The referer is our site's URL.
 */
export function openRouterAttribution(): Record<string, string> {
  const site = process.env.SITE_URL || process.env.VITE_SITE_URL
  return { ...(site ? { 'HTTP-Referer': site } : {}), 'X-OpenRouter-Title': 'Realyze' }
}

/** A TanStack AI adapter for a user's own key. */
export function userKeyAdapter(
  key: UserAiKey,
  anthropicModel: 'claude-sonnet-5-5' | 'claude-haiku-5-5',
) {
  switch (key.provider) {
    case 'anthropic':
      return createAnthropicChat(anthropicModel, key.apiKey)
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
        defaultHeaders: openRouterAttribution(),
      })
    case 'chatgpt':
      // Sign in with ChatGPT is not available yet, so no key is ever saved for it.
      throw new Error('ChatGPT plans are not supported yet')
  }
}
