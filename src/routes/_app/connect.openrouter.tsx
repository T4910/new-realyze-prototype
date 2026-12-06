import { useEffect, useRef, useState } from 'react'
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { useAction } from 'convex/react'
import { ConvexError } from 'convex/values'
import { api } from '../../../convex/_generated/api'

/** OpenRouter sends the user back here with `code`; the state rides in our callback URL. */
export const Route = createFileRoute('/_app/connect/openrouter')({
  validateSearch: (search: Record<string, unknown>) => ({
    code: typeof search.code === 'string' ? search.code : undefined,
    state: typeof search.state === 'string' ? search.state : undefined,
  }),
  component: ConnectOpenRouter,
})

function ConnectOpenRouter() {
  const { code, state } = Route.useSearch()
  const finish = useAction(api.credentials.finishOpenRouterConnect)
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(
    code && state ? null : 'This sign-in link is incomplete.',
  )
  // Codes are single-use: exchange once, even under Strict Mode's double effects.
  const started = useRef(false)

  useEffect(() => {
    if (!code || !state || started.current) return
    started.current = true
    finish({ code, state })
      .then(() => navigate({ to: '/dashboard', search: { settings: 'providers' }, replace: true }))
      .catch((e: unknown) =>
        setError(
          e instanceof ConvexError
            ? ((e.data as { message?: string }).message ?? 'Could not connect OpenRouter.')
            : 'Could not connect OpenRouter.',
        ),
      )
  }, [code, state, finish, navigate])

  return (
    <div className="mx-auto max-w-md p-8">
      <h1 className="mt-0 text-xl font-semibold">Connecting OpenRouter</h1>
      {error ? (
        <p role="alert" className="text-[var(--stale)]">
          {error}{' '}
          <Link
            to="/dashboard"
            search={{ settings: 'providers' }}
            className="font-semibold underline"
          >
            Back to providers
          </Link>
        </p>
      ) : (
        <p className="muted">Saving your OpenRouter key…</p>
      )}
    </div>
  )
}
