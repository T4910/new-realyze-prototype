import { useState } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import { convexQuery } from '@convex-dev/react-query'
import { useQuery } from '@tanstack/react-query'
import type { UIMessage } from '@tanstack/ai-react'
import { api } from '../../../../convex/_generated/api'
import type { Id } from '../../../../convex/_generated/dataModel'
import { ChatView } from '#/components/chat/ChatView'
import { pendingMessage } from '#/lib/chat/pending'

export const Route = createFileRoute('/_app/c/$conversationId')({ component: Conversation })

function Conversation() {
  const { conversationId } = Route.useParams()
  // Keyed so switching conversations starts a fresh chat client.
  return <ConversationLoader key={conversationId} id={conversationId as Id<'conversations'>} />
}

function ConversationLoader({ id }: { id: Id<'conversations'> }) {
  const convo = useQuery(convexQuery(api.conversations.get, { conversationId: id }))
  const history = useQuery({
    ...convexQuery(api.chat.messages, { conversationId: id }),
    enabled: !!convo.data,
  })
  // Read once: the chat keeps its own messages from here on, live updates would reset it.
  const [first] = useState(() => pendingMessage(id))
  const [initial, setInitial] = useState<UIMessage[] | null>(null)
  const [unanswered, setUnanswered] = useState(false)
  if (initial === null && history.data && convo.data) {
    const messages = history.data.map((m) => m.uiMessage as UIMessage)
    // The first send failed before it was saved: show what was typed, to send again.
    if (messages.length === 0 && !first && convo.data.firstMessage) {
      messages.push({
        id: `unsent-${id}`,
        role: 'user',
        parts: [{ type: 'text', content: convo.data.firstMessage }],
      })
    }
    setInitial(messages)
    setUnanswered(messages.length > history.data.length || history.data.at(-1)?.unanswered === true)
  }

  if (convo.isError || history.isError) {
    return <Centered>Could not load this chat. Check your connection and refresh.</Centered>
  }
  if (convo.data === null) {
    return (
      <Centered>
        This chat doesn't exist.{' '}
        <Link to="/c/new" className="font-bold underline">
          Start a new one
        </Link>
      </Centered>
    )
  }
  if (!initial) return <Centered>Loading…</Centered>
  return (
    <ChatView
      conversationId={id}
      initialMessages={initial}
      firstMessage={first}
      unanswered={unanswered}
    />
  )
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="muted grid flex-1 place-items-center p-8 text-center">{children}</div>
}
