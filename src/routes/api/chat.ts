import { createFileRoute } from '@tanstack/react-router'
import {
  chatParamsFromRequest,
  generateMessageId,
  normalizeToUIMessage,
  toServerSentEventsResponse,
} from '@tanstack/ai'
import type { ModelMessage, UIMessage } from '@tanstack/ai'
import { ConvexHttpClient } from 'convex/browser'
import { ConvexError } from 'convex/values'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { getToken } from '#/lib/auth-server'
import { ChatNotConfigured, HISTORY_LIMIT, chatConfig, runAgent, toStorable } from '#/server/agent'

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
    secret = chatConfig().secret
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

  let turn: { messageId: Id<'messages'> }
  try {
    turn = await convex.mutation(api.chat.beginTurn, {
      secret,
      conversationId: id,
      text: messageText(last),
      // Stored as a UI message so the chat re-hydrates the same way it streamed.
      uiMessage: toStorable(normalizeToUIMessage(last, generateMessageId)),
    })
  } catch (error) {
    return turnErrorResponse(error)
  }

  const abortController = new AbortController()
  request.signal.addEventListener('abort', () => abortController.abort())
  const stream = runAgent({
    convex,
    messages: params.messages.slice(-HISTORY_LIMIT),
    threadId: conversationId,
    abortController,
    callbacks: {
      onFinish: async (reply) => {
        await convex.mutation(api.chat.finishTurn, { secret, conversationId: id, ...reply })
      },
      onError: async (error) => {
        console.error('[chat] the model call failed:', error)
        await convex.mutation(api.chat.refundTurn, { secret, messageId: turn.messageId })
      },
    },
  })
  return toServerSentEventsResponse(stream, { abortController })
}
