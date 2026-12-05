import { createFileRoute } from '@tanstack/react-router'
import {
  chatParamsFromRequest,
  generateMessageId,
  normalizeToUIMessage,
  toServerSentEventsResponse,
} from '@tanstack/ai'
import type { ModelMessage, StreamChunk, UIMessage } from '@tanstack/ai'
import { ConvexHttpClient } from 'convex/browser'
import { ConvexError } from 'convex/values'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { getToken } from '#/lib/auth-server'
import { PROVIDER_INFO } from '../../../convex/shared/providers'
import type { ChatKey } from '../../../convex/credentials'
import {
  ChatNotConfigured,
  HISTORY_LIMIT,
  chatSecret,
  ourKeyConfigured,
  runAgent,
  toStorable,
} from '#/server/agent'
import type { TurnCallbacks } from '#/server/agent'
import { errorStream, withKeyFallback } from '#/server/keyFallback'
import { explainErrors, ourKeyError, ownKeyError } from '#/server/chatErrors'

export const Route = createFileRoute('/api/chat')({
  server: { handlers: { POST: ({ request }) => handleChat(request) } },
})

/**
 * 501 rather than 503: the chat client retries 503s, and a missing setting
 * won't fix itself between retries.
 */
const NOT_CONFIGURED = 501

const json = (status: number, code: string, message: string) =>
  Response.json({ error: { code, message } }, { status })

function messageText(m: UIMessage | ModelMessage): string {
  if ('parts' in m) return m.parts.flatMap((p) => (p.type === 'text' ? [p.content] : [])).join('\n')
  if (typeof m.content === 'string') return m.content
  return (m.content ?? []).flatMap((p) => (p.type === 'text' ? [p.content] : [])).join('\n')
}

/** Maps Convex errors from starting a turn to HTTP responses; 402 means not enough credits. */
function turnErrorResponse(error: unknown) {
  if (error instanceof ConvexError) {
    const { code, message } = error.data as { code: string; message: string }
    const status =
      code === 'INSUFFICIENT_CREDITS'
        ? 402
        : code === 'UNAUTHENTICATED'
          ? 401
          : code === 'NOT_FOUND'
            ? 404
            : code === 'BAD_REQUEST'
              ? 400
              : 500
    return json(status, code, message)
  }
  console.error('[chat] could not start the turn:', error)
  return json(500, 'INTERNAL', 'Could not start the reply. Try again.')
}

export async function handleChat(request: Request) {
  const token = await getToken()
  if (!token) return json(401, 'UNAUTHENTICATED', 'Sign in required')
  let secret: string
  try {
    secret = chatSecret()
  } catch (error) {
    if (error instanceof ChatNotConfigured)
      return json(NOT_CONFIGURED, 'NOT_CONFIGURED', error.message)
    throw error
  }
  const convexUrl = process.env.VITE_CONVEX_URL ?? import.meta.env.VITE_CONVEX_URL
  if (!convexUrl) return json(NOT_CONFIGURED, 'NOT_CONFIGURED', 'Set VITE_CONVEX_URL in .env.local')

  const params = await chatParamsFromRequest(request)
  const conversationId = params.forwardedProps.conversationId
  if (typeof conversationId !== 'string') {
    return json(400, 'BAD_REQUEST', 'conversationId is required')
  }
  const last = params.messages.at(-1)
  if (!last || last.role !== 'user')
    return json(400, 'BAD_REQUEST', 'The last message must be the user’s')

  const convex = new ConvexHttpClient(convexUrl)
  convex.setAuth(token)
  const id = conversationId as Id<'conversations'>

  // The user's own AI key answers unless they chose to continue on credits.
  let userKey: ChatKey | null = null
  if (params.forwardedProps.payWith !== 'credits') {
    try {
      userKey = await convex.action(api.credentials.chatKey, { secret })
    } catch (error) {
      // Not knowing whether they have a key, or their policy: charge nothing.
      console.error('[chat] could not read the user’s AI key:', error)
      return json(500, 'INTERNAL', 'Could not read your AI key settings. Try again.')
    }
  }
  if (userKey?.status === 'unusable') {
    // Handled like a key that failed before replying, before anything is saved.
    const label = PROVIDER_INFO[userKey.provider].label
    if (userKey.onFailure === 'ask' || !ourKeyConfigured()) {
      return toServerSentEventsResponse(
        errorStream({
          type: 'RUN_ERROR',
          timestamp: Date.now(),
          code: 'KEY_FAILED',
          message: `Your ${label} key can't be used right now. Save it again in Providers.`,
        } as StreamChunk),
      )
    }
    console.error(`[chat] the user's ${label} key can't be used; continuing on credits`)
    userKey = null
  }
  if (!userKey && !ourKeyConfigured()) {
    return json(
      NOT_CONFIGURED,
      'NOT_CONFIGURED',
      new ChatNotConfigured('ANTHROPIC_API_KEY').message,
    )
  }

  let turn: { messageId: Id<'messages'> }
  try {
    turn = await convex.mutation(api.chat.beginTurn, {
      secret,
      conversationId: id,
      text: messageText(last),
      // Stored as a UI message so the chat re-hydrates the same way it streamed.
      uiMessage: toStorable(normalizeToUIMessage(last, generateMessageId)),
      payWith: userKey ? 'user_key' : 'credits',
    })
  } catch (error) {
    return turnErrorResponse(error)
  }

  const abortController = new AbortController()
  request.signal.addEventListener('abort', () => abortController.abort())
  const base = {
    convex,
    messages: params.messages.slice(-HISTORY_LIMIT),
    threadId: conversationId,
    abortController,
  }
  const onFinish: TurnCallbacks['onFinish'] = async (reply) => {
    await convex.mutation(api.chat.finishTurn, { secret, conversationId: id, ...reply })
  }
  // Refunds a charged turn; for a turn on the user's key it only hides the message.
  const giveBack = () => convex.mutation(api.chat.refundTurn, { secret, messageId: turn.messageId })
  const onCredits: TurnCallbacks = {
    onFinish,
    onError: async (error) => {
      console.error('[chat] the model call on our key failed:', error)
      await giveBack()
    },
  }
  // A turn on our key; its failures are explained without the provider's own words.
  const onOurKey = () => explainErrors(runAgent({ ...base, callbacks: onCredits }), ourKeyError)

  if (!userKey) return toServerSentEventsResponse(onOurKey(), { abortController })

  const key = userKey
  const label = PROVIDER_INFO[key.provider].label
  const ownKeyStream = runAgent({
    ...base,
    userKey: key,
    // Failures are handled by `withKeyFallback` below.
    callbacks: { onFinish, onError: async () => undefined },
  })
  const stream = withKeyFallback(ownKeyStream, {
    beforeReply: async (failure) => {
      console.error(`[chat] the user's ${label} key failed:`, failure.message)
      const ask = async (code: string, message: string) => {
        await giveBack()
        return errorStream({ ...failure, code, message })
      }
      if (key.onFailure === 'ask' || !ourKeyConfigured()) {
        return ask('KEY_FAILED', ownKeyError(label, failure))
      }
      try {
        await convex.mutation(api.chat.chargeTurn, { secret, messageId: turn.messageId })
      } catch (error) {
        const code =
          error instanceof ConvexError ? (error.data as { code: string }).code : 'INTERNAL'
        return ask(
          code === 'INSUFFICIENT_CREDITS' ? 'INSUFFICIENT_CREDITS' : 'KEY_FAILED',
          code === 'INSUFFICIENT_CREDITS'
            ? `${ownKeyError(label, failure)} You don't have enough credits to continue without it.`
            : ownKeyError(label, failure),
        )
      }
      return onOurKey()
    },
    afterReply: async (failure) => {
      console.error(`[chat] the user's ${label} key failed mid-reply:`, failure.message)
      await giveBack()
    },
  })
  // A failure mid-reply on their key still says which key and why.
  const explained = explainErrors(stream, (failure) => ({
    code: 'KEY_FAILED',
    message: ownKeyError(label, failure),
  }))
  return toServerSentEventsResponse(explained, { abortController })
}
