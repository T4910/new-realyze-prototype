import { useState } from 'react'
import { Link, createFileRoute, redirect } from '@tanstack/react-router'
import { authClient } from '#/lib/auth-client'
import { safeRedirectPath } from '#/lib/redirect'
import { Logo } from '#/components/ui/Logo'

export const Route = createFileRoute('/sign-in')({
  validateSearch: (s: Record<string, unknown>) => ({ redirect: safeRedirectPath(s.redirect) }),
  beforeLoad: ({ context, search }) => {
    if (context.isAuthenticated) throw redirect({ to: search.redirect ?? '/c/new' })
  },
  component: SignIn,
})

const NETWORK_ERROR = 'Could not reach the server. Check your connection and try again.'

// Dev/test-only password sign-in, shown when the deployment allows it.
const DEV_LOGIN = import.meta.env.VITE_DEV_PASSWORD_LOGIN === 'true'

function SignIn() {
  const { redirect: to } = Route.useSearch()
  // Validated again here so every sign-in path only ever gets a same-site path.
  const callbackURL = safeRedirectPath(to) ?? '/c/new'
  const [error, setError] = useState<string | null>(null)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  // Explicit mode: a wrong password must say so, not fall through to sign-up.
  const [mode, setMode] = useState<'sign-in' | 'sign-up'>('sign-in')

  return (
    <main className="backdrop grid min-h-dvh place-items-center px-4 py-10">
      <div className="w-full max-w-sm">
        <Link to="/" className="mb-8 inline-flex no-underline" aria-label="Realyze home">
          <Logo size="lg" />
        </Link>
        <h1 className="font-display m-0 text-3xl font-semibold">Sign in</h1>
        <p className="muted mt-2 mb-7">
          Search listings, watch homes and get told when they change. New accounts get 2 free
          credits, enough for 4 messages.
        </p>
        <button
          type="button"
          className="btn btn-lg w-full"
          onClick={async () => {
            setError(null)
            try {
              const res = await authClient.signIn.social({ provider: 'google', callbackURL })
              if (res.error) setError(res.error.message ?? 'Google sign-in is not configured')
            } catch {
              setError(NETWORK_ERROR)
            }
          }}
        >
          <GoogleIcon /> Continue with Google
        </button>
        {DEV_LOGIN && (
          <form
            className="mt-6 space-y-2 border-t border-[var(--line)] pt-5 text-left"
            onSubmit={async (e) => {
              e.preventDefault()
              setError(null)
              try {
                const res =
                  mode === 'sign-in'
                    ? await authClient.signIn.email({ email, password })
                    : await authClient.signUp.email({ email, password, name: email.split('@')[0] })
                if (res.error) setError(res.error.message ?? 'Sign-in failed')
                else window.location.href = callbackURL
              } catch {
                setError(NETWORK_ERROR)
              }
            }}
          >
            <p className="muted m-0 text-xs font-medium">Test sign-in, not shown in production</p>
            <input
              className="input"
              type="email"
              placeholder="Email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
            <input
              className="input"
              type="password"
              placeholder="Password (8+ chars)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={8}
            />
            <button type="submit" className="btn btn-primary w-full">
              {mode === 'sign-in' ? 'Sign in' : 'Create test account'}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm w-full"
              onClick={() => {
                setError(null)
                setMode(mode === 'sign-in' ? 'sign-up' : 'sign-in')
              }}
            >
              {mode === 'sign-in'
                ? 'Need a test account? Create one'
                : 'Have a test account? Sign in'}
            </button>
          </form>
        )}
        {error && (
          <p className="mt-3 text-sm text-[var(--stale)]" role="alert">
            {error}
          </p>
        )}
      </div>
    </main>
  )
}

function GoogleIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden>
      <path
        fill="#FFC107"
        d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"
      />
      <path
        fill="#FF3D00"
        d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"
      />
      <path
        fill="#4CAF50"
        d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"
      />
      <path
        fill="#1976D2"
        d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"
      />
    </svg>
  )
}
