import { useState } from 'react'
import { useLocation } from '@tanstack/react-router'
import { useMutation, useQuery } from 'convex/react'
import { ConvexError } from 'convex/values'
import { api } from '../../convex/_generated/api'
import { FEEDBACK_EMAIL, FEEDBACK_PER_WEEK, MAX_FEEDBACK_CHARS } from '../../convex/shared/feedback'
import { dateTime } from '#/lib/format'
import { Dialog } from './ui/Dialog'

type Sent = { emailed: boolean }

/** A form for complaints, bugs and ideas, emailed to the maintainer. */
export function FeedbackDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const send = useMutation(api.feedback.send)
  const allowance = useQuery(api.feedback.allowance, open ? {} : 'skip')
  const { pathname } = useLocation()
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState<Sent | null>(null)

  const close = () => {
    onClose()
    // Start fresh next time, once a message went through.
    if (sent) {
      setSent(null)
      setMessage('')
    }
    setError(null)
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Send feedback"
      className="w-[min(520px,calc(100vw-32px))]"
    >
      <div className="space-y-3 p-5">
        {sent ? (
          <>
            <p className="m-0">
              {sent.emailed
                ? 'Thanks. Your message was sent, and replies will come to your email.'
                : "Thanks. Your message was saved, but email isn't set up on this server, so it wasn't emailed."}
            </p>
            <button type="button" className="btn" onClick={close}>
              Close
            </button>
          </>
        ) : allowance?.remaining === 0 ? (
          <>
            <p className="m-0">
              You've sent {FEEDBACK_PER_WEEK} messages this week, the most the form takes. Email{' '}
              <a href={`mailto:${FEEDBACK_EMAIL}`} className="font-semibold underline">
                {FEEDBACK_EMAIL}
              </a>{' '}
              directly instead.
            </p>
            {allowance.nextAt && (
              <p className="muted m-0 text-xs">
                You can use the form again after {dateTime(allowance.nextAt)}.
              </p>
            )}
          </>
        ) : (
          <form
            className="space-y-3"
            onSubmit={async (e) => {
              e.preventDefault()
              setBusy(true)
              setError(null)
              try {
                setSent(await send({ message, page: pathname }))
              } catch (err) {
                setError(
                  err instanceof ConvexError
                    ? ((err.data as { message?: string }).message ?? 'Could not send. Try again.')
                    : 'Could not send. Check your connection and try again.',
                )
              } finally {
                setBusy(false)
              }
            }}
          >
            <label className="block space-y-1">
              <span className="text-sm">
                Tell us what went wrong, what's confusing, or what you'd like Realyze to do.
              </span>
              <textarea
                className="input min-h-36 w-full resize-y"
                value={message}
                maxLength={MAX_FEEDBACK_CHARS}
                onChange={(e) => setMessage(e.target.value)}
                autoFocus
                required
              />
            </label>
            {error && (
              <p role="alert" className="m-0 text-sm text-[var(--stale)]">
                {error}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="muted m-0 text-xs">
                {allowance &&
                  `${allowance.remaining} of ${FEEDBACK_PER_WEEK} messages left this week. `}
                Prefer email? Write to{' '}
                <a href={`mailto:${FEEDBACK_EMAIL}`} className="underline">
                  {FEEDBACK_EMAIL}
                </a>
                .
              </p>
              <button type="submit" className="btn" disabled={busy || !message.trim()}>
                {busy ? 'Sending…' : 'Send'}
              </button>
            </div>
          </form>
        )}
      </div>
    </Dialog>
  )
}
