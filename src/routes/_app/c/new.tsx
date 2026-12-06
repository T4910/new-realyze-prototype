import { useState } from 'react'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useConvexMutation } from '@convex-dev/react-query'
import { api } from '../../../../convex/_generated/api'
import { Composer } from '#/components/chat/Composer'
import { setPendingMessage } from '#/lib/chat/pending'

export const Route = createFileRoute('/_app/c/new')({ component: NewChat })

export const SUGGESTED_PROMPTS = [
  '3 bedroom flat for rent in Lekki, Lagos under ₦10m a year',
  'Duplexes for sale in Abuja with at least 4 bedrooms',
  'Studio apartments to rent in Yaba',
  'Land for sale in Ibeju-Lekki under ₦50m',
]

function NewChat() {
  const navigate = useNavigate()
  const create = useConvexMutation(api.chat.createConversation)
  const [error, setError] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)

  const start = async (text: string) => {
    setError(null)
    setStarting(true)
    try {
      const id = await create({ firstMessage: text })
      setPendingMessage(id, text)
      await navigate({ to: '/c/$conversationId', params: { conversationId: id } })
    } catch {
      setError('Could not start the chat. Check your connection and try again.')
      setStarting(false)
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center gap-8 px-4 py-10 md:px-8">
        <div>
          <h1 className="font-display m-0 text-3xl font-semibold md:text-4xl">
            What are you looking for?
          </h1>
          <p className="muted mt-2 mb-0">
            Describe the place you want. Realyze searches its index first and checks property sites
            live when it needs to.
          </p>
        </div>
        <div>
          <Composer onSend={start} busy={starting} autoFocus />
          {error && (
            <p role="alert" className="mt-2 mb-0 text-sm text-[var(--stale)]">
              {error}
            </p>
          )}
        </div>
        <div>
          <p className="m-0 mb-2 text-xs font-medium text-[var(--ink-faint)]">Try one of these</p>
          <ul className="m-0 grid list-none gap-2 p-0 sm:grid-cols-2">
            {SUGGESTED_PROMPTS.map((p) => (
              <li key={p}>
                <button
                  type="button"
                  className="btn h-full w-full justify-start px-3 py-2.5 text-left whitespace-normal text-[var(--ink-soft)]"
                  disabled={starting}
                  onClick={() => void start(p)}
                >
                  {p}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  )
}
