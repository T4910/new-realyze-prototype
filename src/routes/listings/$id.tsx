import { useEffect } from 'react'
import { Link, createFileRoute } from '@tanstack/react-router'
import { convexQuery, useConvexMutation } from '@convex-dev/react-query'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft } from 'lucide-react'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { ListingDetails, ListingDetailsSkeleton } from '#/components/listing/ListingDetails'
import { Logo } from '#/components/ui/Logo'
import ThemeToggle from '#/components/ThemeToggle'

/** Public: anyone with the link can see a listing; refresh and watch ask for sign-in. */
export const Route = createFileRoute('/listings/$id')({
  loader: async ({ context, params }) => {
    // Rendered on the server for link previews; a malformed id simply shows "not found".
    await context.queryClient
      .ensureQueryData(convexQuery(api.listings.queries.page, { id: params.id as Id<'listings'> }))
      .catch(() => null)
  },
  head: () => ({ meta: [{ title: 'Listing · Realyze' }] }),
  component: ListingPageRoute,
})

function ListingPageRoute() {
  const { id } = Route.useParams()
  const { isAuthenticated } = Route.useRouteContext()
  const listingId = id as Id<'listings'>
  const page = useQuery(convexQuery(api.listings.queries.page, { id: listingId }))
  const recordView = useConvexMutation(api.listings.queries.recordView)

  useEffect(() => {
    recordView({ id: listingId }).catch(() => {
      // A view that isn't recorded only affects storage clean-up; never bother the visitor.
    })
  }, [listingId, recordView])

  useEffect(() => {
    if (page.data) document.title = `${page.data.listing.title} · Realyze`
  }, [page.data])

  return (
    <div className="backdrop min-h-dvh">
      <header className="mx-auto flex max-w-4xl items-center justify-between px-4 py-4 sm:px-6">
        <Link
          to={isAuthenticated ? '/c/new' : '/'}
          className="inline-flex items-center gap-2 text-[var(--ink-soft)] no-underline hover:text-[var(--ink)]"
          aria-label={isAuthenticated ? 'Back to Realyze' : 'Realyze home'}
        >
          <ArrowLeft size={16} aria-hidden />
          <Logo />
        </Link>
        <div className="flex items-center gap-2">
          <ThemeToggle />
          {!isAuthenticated && (
            <Link to="/sign-in" search={{ redirect: `/listings/${id}` }} className="btn btn-sm">
              Sign in
            </Link>
          )}
        </div>
      </header>
      <main className="mx-auto max-w-4xl px-4 pb-16 sm:px-6">
        {page.isPending ? (
          <ListingDetailsSkeleton />
        ) : page.isError || !page.data ? (
          <div className="panel p-8 text-center">
            <p className="m-0 font-semibold">This listing isn't in our index.</p>
            <p className="muted mt-1 text-sm">
              The link may be wrong, or the listing was never collected.
            </p>
          </div>
        ) : (
          <ListingDetails
            data={page.data}
            signedIn={isAuthenticated}
            returnTo={`/listings/${id}`}
          />
        )}
      </main>
    </div>
  )
}
