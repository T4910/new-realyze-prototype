import { Link, createFileRoute } from '@tanstack/react-router'
import { Bell, Clock, Search } from 'lucide-react'

export const Route = createFileRoute('/')({ component: Landing })

function Landing() {
  const { isAuthenticated } = Route.useRouteContext()
  const cta = isAuthenticated ? '/c/new' : '/sign-in'
  return (
    <main className="mx-auto max-w-5xl px-4 py-16">
      <header className="mb-16 flex items-center justify-between">
        <span className="font-display text-2xl font-bold">Realyze</span>
        <Link to={cta} className="btn">
          {isAuthenticated ? 'Open app' : 'Sign in'}
        </Link>
      </header>
      <section className="max-w-3xl">
        <h1 className="font-display mb-4 text-5xl leading-tight font-bold">
          Ask for a home. Get listings from every portal, with how fresh they are.
        </h1>
        <p className="muted mb-8 text-lg">
          Realyze searches property sites for you, keeps an index of everything it finds, and tells
          you when the price or status of a home you’re watching changes.
        </p>
        <Link to={cta} className="btn btn-primary px-5 py-3 text-base">
          Start searching
        </Link>
      </section>
      <section className="mt-16 grid gap-4 sm:grid-cols-3">
        {[
          {
            icon: <Search size={18} />,
            title: 'One search, many sites',
            body: 'Results from the index first, then live checks where data is stale.',
          },
          {
            icon: <Clock size={18} />,
            title: 'Always “as of”',
            body: 'Every price shows when it was last checked, with one-click refresh.',
          },
          {
            icon: <Bell size={18} />,
            title: 'Watch homes',
            body: 'Price drops and sold/let changes, in the app or by email.',
          },
        ].map((f) => (
          <div key={f.title} className="panel p-5">
            <div className="badge mb-3">{f.icon}</div>
            <h2 className="mt-0 mb-1 text-base font-bold">{f.title}</h2>
            <p className="muted m-0 text-sm">{f.body}</p>
          </div>
        ))}
      </section>
    </main>
  )
}
