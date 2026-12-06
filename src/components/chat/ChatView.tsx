import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { fetchServerSentEvents, useChat } from '@tanstack/ai-react'
import type { UIMessage } from '@tanstack/ai-react'
import { Streamdown } from 'streamdown'
import type { Id } from '../../../convex/_generated/dataModel'
import { clearPendingMessage } from '#/lib/chat/pending'
import { TOOL, didSearch, turnResults } from '#/lib/chat/turn-results'
import { Composer } from './Composer'
import { ListingCard, ListingCardSkeleton } from './ListingCard'
import { PropertiesPanel } from './PropertiesPanel'
import type { PanelState } from './PropertiesPanel'
import { SearchedLine } from './SearchedLine'
import { useListingCards, useNow } from './useListingCards'

const INLINE_CARDS = 3

type Part = UIMessage['parts'][number]

export function ChatView({
  conversationId,
  initialMessages,
  firstMessage,
  unanswered = false,
}: {
  conversationId: Id<'conversations'>
  initialMessages: UIMessage[]
  /** Sent once on mount: the message typed on the new-chat page. */
  firstMessage?: string
  /** The last of `initialMessages` is the user's, and got no reply (its send failed). */
  unanswered?: boolean
}) {
  const [panel, setPanel] = useState<PanelState | null>(null)
  const [failure, setFailure] = useState<ChatFailure>({})
  // Offered until the user sends anything.
  const [offerResend, setOfferResend] = useState(unanswered)
  // After the user's own key failed and they chose to continue on credits.
  const [onCredits, setOnCredits] = useState(false)
  const forwardedProps = useMemo(
    () => (onCredits ? { conversationId, payWith: 'credits' } : { conversationId }),
    [conversationId, onCredits],
  )
  const { messages, sendMessage, isLoading, error, stop, reload } = useChat({
    // Never re-send automatically: every request is a charged message. (Reconnects
    // also need event ids, which our server never sends.)
    connection: fetchServerSentEvents('/api/chat', { reconnect: { maxAttempts: 0 } }),
    threadId: conversationId,
    initialMessages,
    forwardedProps,
    // The hook's `error` keeps neither the HTTP status nor a stream error's code.
    onError: (e) => {
      const { status, code } = e as { status?: number; code?: string }
      // No response at all, or the connection dropped mid-reply.
      const lost = e.name === 'StreamReadError' || e instanceof TypeError
      setFailure({ status, code, lost })
    },
    // One message on credits; the next tries the user's key again.
    onFinish: () => setOnCredits(false),
  })
  // Resend once `forwardedProps` carries the switch to credits.
  const [retryOnCredits, setRetryOnCredits] = useState(false)
  useEffect(() => {
    if (!retryOnCredits || !onCredits) return
    setRetryOnCredits(false)
    void reload()
  }, [retryOnCredits, onCredits, reload])

  // Deferred a tick: React's Strict Mode mounts, unmounts and remounts, and a
  // request sent from the first mount would be aborted with it.
  const sentFirst = useRef(false)
  useEffect(() => {
    if (!firstMessage || sentFirst.current) return
    const timer = setTimeout(() => {
      sentFirst.current = true
      clearPendingMessage(conversationId)
      void sendMessage(firstMessage)
    }, 0)
    return () => clearTimeout(timer)
  }, [conversationId, firstMessage, sendMessage])

  // Follow new messages only while the reader is at the bottom; scrolling up to
  // read an earlier reply stops the jump until they scroll back down.
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  useLayoutEffect(() => {
    const el = scroller.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }, [messages, isLoading])

  const closePanel = useCallback(() => setPanel(null), [])

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div
          ref={scroller}
          className="flex min-h-0 flex-1 flex-col overflow-y-auto"
          onScroll={(e) => {
            const el = e.currentTarget
            pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
          }}
        >
          <ol className="mx-auto m-0 flex w-full max-w-3xl flex-1 list-none flex-col gap-7 px-4 pt-6 pb-6 md:px-8 md:pt-10">
            {messages.map((m, i) => (
              <li key={m.id}>
                {m.role === 'user' ? (
                  <UserMessage message={m} />
                ) : (
                  <AssistantMessage
                    message={m}
                    streaming={isLoading && i === messages.length - 1}
                    onOpenPanel={setPanel}
                  />
                )}
              </li>
            ))}
            {isLoading && messages.at(-1)?.role === 'user' && (
              <li className="muted flex items-center gap-2 text-sm" aria-live="polite">
                <span className="thinking" aria-hidden />
                Thinking…
              </li>
            )}
          </ol>
          <div className="sticky bottom-0 px-3 pb-3 md:px-8 md:pb-4">
            <div className="mx-auto w-full max-w-3xl">
              {offerResend && !error && !isLoading && messages.at(-1)?.role === 'user' && (
                <p role="status" className="glass mb-2 px-3 py-2 text-sm">
                  This message didn't get a reply. You weren't charged.{' '}
                  <button
                    type="button"
                    className="font-semibold text-[var(--accent-strong)] underline"
                    onClick={() => {
                      setOfferResend(false)
                      void reload()
                    }}
                  >
                    Send it again
                  </button>
                </p>
              )}
              {error && (
                <ChatError
                  failure={failure}
                  message={error.message}
                  onRetry={() => void reload()}
                  onContinueOnCredits={() => {
                    setOnCredits(true)
                    setRetryOnCredits(true)
                  }}
                />
              )}
              <Composer
                onSend={(t) => {
                  setOfferResend(false)
                  pinned.current = true
                  return sendMessage(t)
                }}
                onStop={stop}
                busy={isLoading}
                autoFocus
              />
              <p className="mt-1.5 mb-0 text-center text-[11px] text-[var(--ink-faint)]">
                Each message costs 0.5 credits.
              </p>
            </div>
          </div>
        </div>
      </div>
      {panel && <PropertiesPanel state={panel} onChange={setPanel} onClose={closePanel} />}
    </div>
  )
}

function textOf(parts: Part[]) {
  return parts.flatMap((p) => (p.type === 'text' ? [p.content] : [])).join('\n')
}

function UserMessage({ message }: { message: UIMessage }) {
  return (
    <div className="ml-auto w-fit max-w-[85%] rounded-lg rounded-br-sm border border-[var(--line)] bg-[var(--raised)] px-3.5 py-2 text-[15px] whitespace-pre-wrap shadow-[var(--shadow)]">
      {textOf(message.parts)}
    </div>
  )
}

/** What the agent is doing right now, from its last unfinished tool call. */
function activity(parts: Part[]): string | null {
  const done = new Set(parts.flatMap((p) => (p.type === 'tool-result' ? [p.toolCallId] : [])))
  const running = [...parts]
    .reverse()
    .find(
      (p): p is Extract<Part, { type: 'tool-call' }> =>
        p.type === 'tool-call' && p.output === undefined && !done.has(p.id),
    )
  if (!running) return null
  if (running.name === TOOL.searchListings) return 'Searching the index…'
  if (running.name === TOOL.scrapeSearchPage) {
    const site = (running.input as { site?: string } | undefined)?.site
    return site ? `Checking ${site} live…` : 'Checking a site live…'
  }
  if (running.name === TOOL.getListing) return 'Reading the listing…'
  return 'Working…'
}

function AssistantMessage({
  message,
  streaming,
  onOpenPanel,
}: {
  message: UIMessage
  streaming: boolean
  onOpenPanel: (state: PanelState) => void
}) {
  const results = useMemo(() => turnResults(message.parts), [message.parts])
  const text = textOf(message.parts)
  const doing = streaming ? activity(message.parts) : null
  return (
    <div className="flex flex-col gap-2">
      {didSearch(message.parts) && <SearchedLine results={results} />}
      {doing && (
        <p className="muted m-0 text-sm" aria-live="polite">
          {doing}
        </p>
      )}
      {text && (
        <div className="prose prose-sm max-w-none text-[15px] leading-relaxed text-[var(--ink)] dark:prose-invert prose-a:text-[var(--accent-strong)]">
          <Streamdown isAnimating={streaming}>{text}</Streamdown>
        </div>
      )}
      {results.listingIds.length > 0 && (
        <InlineCards
          ids={results.listingIds}
          onOpen={(openId) => onOpenPanel({ ids: results.listingIds, openId })}
        />
      )}
    </div>
  )
}

function InlineCards({
  ids,
  onOpen,
}: {
  ids: Id<'listings'>[]
  /** Opens the panel on one listing, or on the list with null. */
  onOpen: (id: Id<'listings'> | null) => void
}) {
  const first = useMemo(() => ids.slice(0, INLINE_CARDS), [ids])
  const { data: cards } = useListingCards(first)
  const now = useNow()
  return (
    <div className="flex flex-col gap-2">
      <div className="@container">
        <div className="grid gap-3 @sm:grid-cols-2 @xl:grid-cols-3">
          {cards
            ? cards.map((c) => (
                <ListingCard key={c._id} card={c} now={now} onOpen={() => onOpen(c._id)} />
              ))
            : first.map((id) => <ListingCardSkeleton key={id} />)}
        </div>
      </div>
      <button type="button" className="btn btn-sm self-start" onClick={() => onOpen(null)}>
        View all {ids.length}
      </button>
    </div>
  )
}

type ChatFailure = { status?: number; code?: string; lost?: boolean }

/** Stream error codes whose message the server wrote for the user. */
const SERVER_EXPLAINED = new Set(['REPLY_FAILED'])

function TryAgain({ onRetry, lower = false }: { onRetry: () => void; lower?: boolean }) {
  return (
    <button type="button" className="font-semibold underline" onClick={onRetry}>
      {lower ? 'try again' : 'Try again'}
    </button>
  )
}

/** A link to Settings → Providers, where the user adds their own key. */
function AddOwnKey({ children }: { children: React.ReactNode }) {
  return (
    <Link
      to="."
      search={(s) => ({ ...s, settings: 'providers' as const })}
      className="font-semibold underline"
    >
      {children}
    </Link>
  )
}

function ChatError({
  failure: { status, code, lost },
  message,
  onRetry,
  onContinueOnCredits,
}: {
  failure: ChatFailure
  message: string
  onRetry: () => void
  onContinueOnCredits: () => void
}) {
  let body: React.ReactNode
  if (code === 'KEY_FAILED') {
    body = (
      <>
        {message}{' '}
        <button type="button" className="font-semibold underline" onClick={onContinueOnCredits}>
          Continue on credits
        </button>{' '}
        or check the key in{' '}
        <Link
          to="."
          search={(s) => ({ ...s, settings: 'providers' as const })}
          className="font-semibold underline"
        >
          Providers
        </Link>
        .
      </>
    )
  } else if (status === 402 || code === 'INSUFFICIENT_CREDITS') {
    body = (
      <>
        You're out of credits.{' '}
        <Link
          to="."
          search={(s) => ({ ...s, settings: 'buy' as const })}
          className="font-semibold underline"
        >
          Buy credits
        </Link>{' '}
        to keep chatting.
      </>
    )
  } else if (code === 'TOO_LONG') {
    body = (
      <>
        {message}{' '}
        <Link to="/c/new" className="font-semibold underline">
          New chat
        </Link>
      </>
    )
  } else if (code === 'SERVICE_UNAVAILABLE') {
    // Our AI provider is down; the user's own key still works.
    body = (
      <>
        {message} Keep chatting by <AddOwnKey>adding your own AI key</AddOwnKey>, or{' '}
        <TryAgain onRetry={onRetry} lower /> later.
      </>
    )
  } else if (code && SERVER_EXPLAINED.has(code)) {
    // The server wrote these for the user (see src/server/chatErrors.ts).
    body = (
      <>
        {message} <TryAgain onRetry={onRetry} />
      </>
    )
  } else if (status === 401) {
    body = 'Your session has ended. Sign in again to keep chatting.'
  } else if (status === 501) {
    body = (
      <>
        Our AI provider isn't available right now. You can chat with{' '}
        <AddOwnKey>your own AI key</AddOwnKey> instead.
      </>
    )
  } else if (status === 404) {
    body = 'This chat no longer exists. Start a new one from the sidebar.'
  } else if (status !== undefined && status >= 500) {
    body = (
      <>
        Something went wrong on our side. <TryAgain onRetry={onRetry} />
      </>
    )
  } else if (lost) {
    body = (
      <>
        Lost the connection to Realyze. Check your internet, then{' '}
        <TryAgain onRetry={onRetry} lower />.
      </>
    )
  } else {
    body = (
      <>
        The reply failed. <TryAgain onRetry={onRetry} />
      </>
    )
  }
  return (
    <p role="alert" className="glass mb-2 px-3 py-2 text-sm text-[var(--stale)]">
      {body}
    </p>
  )
}
