/**
 * Sorts a model call's failure by what the user can do about it. Providers
 * report failures as a status code and their own text; both are checked.
 */

/** A failure's fields we read: a `RUN_ERROR` chunk, or an error thrown by a model call. */
export type ModelFailure = { message?: string; code?: string }

export type FailureKind = 'rejected' | 'billing' | 'rate_limit' | 'busy' | 'too_long' | 'other'

const has = (code: string | undefined, ...codes: string[]) => !!code && codes.includes(code)

export function classifyFailure({ message = '', code }: ModelFailure): FailureKind {
  // Before rate limits: OpenAI reports a spent quota as a 429.
  if (
    has(code, '402', 'insufficient_quota') ||
    /credit balance|insufficient.?quota|exceeded your current quota|billing|payment required|out of credits/i.test(
      message,
    )
  ) {
    return 'billing'
  }
  if (
    has(code, '401', '403') ||
    /invalid.{0,10}api.?key|incorrect api key|api key not valid|authentication|unauthori[sz]ed|permission/i.test(
      message,
    )
  ) {
    return 'rejected'
  }
  if (has(code, '429') || /rate.?limit|too many requests/i.test(message)) return 'rate_limit'
  if (
    has(code, 'context_overflow') ||
    /context (window|length)|prompt is too long|too many tokens|maximum context/i.test(message)
  ) {
    return 'too_long'
  }
  if (
    has(code, '500', '502', '503', '504', '529') ||
    /overloaded|unavailable|timed? ?out|ECONNRESET|ECONNREFUSED|fetch failed|network/i.test(message)
  ) {
    return 'busy'
  }
  return 'other'
}

/** What to tell the user when their own key failed. Their key, so the provider's reason can show. */
export function ownKeyError(label: string, failure: ModelFailure): string {
  switch (classifyFailure(failure)) {
    case 'rejected':
      return `${label} rejected your key. It may have been revoked or mistyped.`
    case 'billing':
      return `Your ${label} account is out of credit or over its quota.`
    case 'rate_limit':
      return `Your ${label} key hit its rate limit.`
    case 'busy':
      return `${label} is busy or unreachable right now.`
    case 'too_long':
      return `This chat has grown too long for ${label} to read. Start a new chat to keep going.`
    case 'other':
      return `Your ${label} key failed${failure.message ? `: ${failure.message.slice(0, 200)}` : '.'}`
  }
}
