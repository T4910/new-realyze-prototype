/**
 * Turns a model call's failure into words the user can act on. Providers
 * report failures as a status code and their own text, which can say
 * something misleading (our account's "credit balance is too low" reads like
 * the user's credits), so it never reaches the user as is when our key failed.
 */

import { classifyFailure, ownKeyError } from '../../convex/shared/aiFailure'
import type { ModelFailure } from '../../convex/shared/aiFailure'

export { classifyFailure, ownKeyError }
export type { FailureKind, ModelFailure } from '../../convex/shared/aiFailure'

/** Codes the chat UI knows; every error the server sends uses one. */
export const CHAT_ERROR_CODES = [
  'KEY_FAILED',
  'INSUFFICIENT_CREDITS',
  'SERVICE_UNAVAILABLE',
  'TOO_LONG',
  'REPLY_FAILED',
] as const
export type ChatErrorCode = (typeof CHAT_ERROR_CODES)[number]

const NOT_CHARGED = "You weren't charged."

/**
 * What to tell the user when the model failed on our key (a message paid with
 * credits). Any failure of our AI provider points to the user's own key, which
 * works while ours is down.
 */
export function ourKeyError(failure: ModelFailure): { code: ChatErrorCode; message: string } {
  switch (classifyFailure(failure)) {
    case 'rejected':
    case 'billing':
    case 'rate_limit':
    case 'busy':
      return {
        code: 'SERVICE_UNAVAILABLE',
        message: `Our AI provider isn't working right now. ${NOT_CHARGED}`,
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
