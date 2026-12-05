import type { CredentialProvider } from '../validators'

export type KeyCheck = { ok: true } | { ok: false; reason: 'invalid' | 'unreachable' }

/** A cheap, free call that only succeeds with a working key. */
function checkRequest(provider: CredentialProvider, apiKey: string, zone?: string) {
  const bearer = { Authorization: `Bearer ${apiKey}` }
  switch (provider) {
    case 'openai':
      return new Request('https://api.openai.com/v1/models', { headers: bearer })
    case 'anthropic':
      return new Request('https://api.anthropic.com/v1/models', {
        headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      })
    case 'gemini':
      return new Request('https://generativelanguage.googleapis.com/v1beta/models', {
        headers: { 'x-goog-api-key': apiKey },
      })
    case 'openrouter':
      return new Request('https://openrouter.ai/api/v1/key', { headers: bearer })
    case 'firecrawl':
      return new Request('https://api.firecrawl.dev/v1/team/credit-usage', { headers: bearer })
    case 'brightdata':
      return new Request(`https://api.brightdata.com/zone?zone=${encodeURIComponent(zone ?? '')}`, {
        headers: bearer,
      })
    case 'scrapingbee':
      return new Request(
        `https://app.scrapingbee.com/api/v1/usage?api_key=${encodeURIComponent(apiKey)}`,
      )
    case 'chatgpt':
      return null
  }
}

/**
 * Checks a key with the provider when it is saved. 401, 403 and 404 (an
 * unknown Bright Data zone) mean the key is wrong; anything else that isn't
 * a success means we couldn't tell.
 */
export async function verifyProviderKey(
  provider: CredentialProvider,
  apiKey: string,
  zone?: string,
): Promise<KeyCheck> {
  const request = checkRequest(provider, apiKey, zone)
  if (!request) return { ok: false, reason: 'invalid' }
  try {
    const res = await fetch(request, { signal: AbortSignal.timeout(10_000) })
    if (res.ok) return { ok: true }
    return [401, 403, 404].includes(res.status)
      ? { ok: false, reason: 'invalid' }
      : { ok: false, reason: 'unreachable' }
  } catch {
    return { ok: false, reason: 'unreachable' }
  }
}
