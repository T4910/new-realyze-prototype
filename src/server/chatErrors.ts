/**
 * Turns a model call's failure into words the user can act on. Providers
 * report failures as a status code and their own text, which can say
 * something misleading (our account's "credit balance is too low" reads like
 * the user's credits), so it never reaches the user as is when our key failed.
 */

/** A `RUN_ERROR` chunk's fields we read. */
export type ModelFailure = { message?: string; code?: string }

export type FailureKind = 'rejected' | 'billing' | 'rate_limit' | 'busy' | 'too_long' | 'other'

/** Codes the chat UI knows; every error the server sends uses one. */
export const CHAT_ERROR_CODES = [
  'KEY_FAILED',
  'INSUFFICIENT_CREDITS',
  'SERVICE_UNAVAILABLE',
  'BUSY',
  'TOO_LONG',
  'REPLY_FAILED',
] as const
export type ChatErrorCode = (typeof CHAT_ERROR_CODES)[number]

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

const NOT_CHARGED = "You weren't charged."

/** What to tell the user when the model failed on our key (a message paid with credits). */
export function ourKeyError(failure: ModelFailure): { code: ChatErrorCode; message: string } {
  switch (classifyFailure(failure)) {
    case 'rejected':
    case 'billing':
      return {
        code: 'SERVICE_UNAVAILABLE',
        message: `Chat is unavailable right now because of a problem on our side, not with your account. ${NOT_CHARGED} Please try again later.`,
      }
    case 'rate_limit':
    case 'busy':
      return {
        code: 'BUSY',
        message: `The AI service is busy right now. ${NOT_CHARGED} Wait a moment and try again.`,
      }
    case 'too_long':
      return {
        code: 'TOO_LONG',
        message: `This chat has grown too long for the AI to read. ${NOT_CHARGED} Start a new chat to keep going.`,
      }
    case 'other':
      return { code: 'REPLY_FAILED', message: `The reply failed. ${NOT_CHARGED}` }
  }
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

/**
 * Rewrites the stream's model errors into one of our codes and messages.
 * Errors already in our words (an earlier step wrote them) and a user's stop
 * pass through.
 */
export async function* explainErrors<C extends { type: string }>(
  stream: AsyncIterable<C>,
  explain: (failure: ModelFailure) => { code: string; message: string },
): AsyncGenerator<C> {
  for await (const chunk of stream) {
    if (chunk.type !== 'RUN_ERROR') {
      yield chunk
      continue
    }
    const failure = chunk as C & ModelFailure
    if (
      failure.code === 'aborted' ||
      (CHAT_ERROR_CODES as readonly string[]).includes(failure.code ?? '')
    ) {
      yield chunk
      continue
    }
    yield { ...chunk, ...explain(failure) }
  }
}
