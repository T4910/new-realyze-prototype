import { Link, createFileRoute } from '@tanstack/react-router'
import { FEEDBACK_EMAIL } from '../../convex/shared/feedback'
import { Logo } from '#/components/ui/Logo'

export const Route = createFileRoute('/')({ component: Landing })

function Landing() {
  const { isAuthenticated } = Route.useRouteContext()
  const cta = isAuthenticated ? '/c/new' : '/sign-in'
  return (
    <div className="backdrop flex min-h-dvh flex-col">
      <header className="mx-auto flex w-full max-w-5xl items-center justify-between px-5 py-5 sm:px-8">
        <Logo size="lg" />
        <Link to={cta} className="btn">
          {isAuthenticated ? 'Open app' : 'Sign in'}
        </Link>
      </header>
      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col justify-center px-5 pt-10 pb-28 sm:px-8">
        <h1 className="font-display m-0 max-w-[14ch] text-5xl leading-[1.02] font-semibold sm:text-7xl">
          Ask for a home. Get every listing.
        </h1>
        <p className="muted mt-6 mb-0 max-w-[52ch] text-lg leading-relaxed">
          Realyze searches property sites for you, shows how fresh each price is, and tells you when
          a home you watch changes.
        </p>
        <div className="mt-9 flex flex-wrap items-center gap-3">
          <Link to={cta} className="btn btn-primary btn-lg">
            Start searching
          </Link>
          <a href={`mailto:${FEEDBACK_EMAIL}`} className="btn btn-lg">
            Email us
          </a>
        </div>
        {!isAuthenticated && (
          <p className="mt-5 mb-0 text-sm text-[var(--ink-faint)]">
            Sign in with Google and get 2 free credits, enough for 4 messages.
          </p>
        )}
      </main>
    </div>
  )
}
