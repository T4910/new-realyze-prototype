import { Link } from '@tanstack/react-router'
import type { FunctionReturnType } from 'convex/server'
import { ArrowUpRight, Bell, Mail, Phone } from 'lucide-react'
import type { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { formatAgo } from '../../../convex/shared/freshness'
import { FreshnessDot, TYPE_LABEL } from '#/components/chat/ListingCard'
import { useNow } from '#/components/chat/useListingCards'
import { money } from '#/lib/format'
import { FavoriteButton } from './FavoriteButton'
import { Gallery } from './Gallery'
import { PossibleDuplicates } from './PossibleDuplicates'
import { PriceHistory } from './PriceHistory'
import { RefreshButton } from './RefreshButton'

export type ListingPage = NonNullable<FunctionReturnType<typeof api.listings.queries.page>>

const STATUS_LABEL = {
  active: 'Active',
  under_offer: 'Under offer',
  sold: 'Sold',
  let: 'Let',
  removed: 'Removed from the site',
} as const

/** Watching (price and status alerts) arrives with favorites; signed-out visitors are asked to sign in. */
function WatchButton({
  signedIn,
  returnTo,
  listingId,
  title,
}: {
  signedIn: boolean
  returnTo: string
  listingId: Id<'listings'>
  title: string
}) {
  if (!signedIn) {
    return (
      <Link to="/sign-in" search={{ redirect: returnTo }} className="btn btn-sm">
        <Bell size={14} aria-hidden /> Sign in to watch
      </Link>
    )
  }
  return <FavoriteButton listingId={listingId} title={title} variant="watch" />
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="muted m-0 text-xs font-bold tracking-wide uppercase">{title}</h2>
      {children}
    </section>
  )
}

/**
 * A listing's details. The full page and the compact view in the properties
 * panel share it; `compact` trims the long sections.
 */
export function ListingDetails({
  data,
  compact = false,
  signedIn,
  returnTo,
}: {
  data: ListingPage
  compact?: boolean
  signedIn: boolean
  returnTo: string
}) {
  const now = useNow()
  const { listing: l, ttls, history, sources, cooldownEndsAt } = data
  const first = history[0]?.price
  const priceChange =
    first && first.amount != null && l.price.amount != null && first.currency === l.price.currency
      ? l.price.amount - first.amount
      : 0
  const facts: [string, string | null][] = [
    ['Bedrooms', l.bedrooms?.toString() ?? null],
    ['Bathrooms', l.bathrooms?.toString() ?? null],
    ['Type', TYPE_LABEL[l.propertyType]],
    ['For', l.listingType === 'rent' ? 'Rent' : 'Sale'],
    ['Status', STATUS_LABEL[l.status]],
    ['Available', l.availability],
    ['Listed', l.listedDate],
  ]
  const contact = l.contact

  return (
    <article className="flex flex-col gap-5">
      <Gallery images={compact ? l.images.slice(0, 6) : l.images} title={l.title} />

      <header className="flex flex-col gap-2">
        <h1 className={`m-0 font-bold ${compact ? 'text-lg' : 'font-display text-3xl'}`}>
          {l.title}
        </h1>
        <p className="muted m-0 text-sm">{l.location.raw}</p>
        <div className="flex flex-wrap items-baseline gap-3">
          <span className="text-2xl font-bold">
            {money(l.price.amount, l.price.currency, l.price.period)}
          </span>
          {priceChange !== 0 && first && (
            <span
              className="text-sm font-bold"
              style={{ color: priceChange < 0 ? 'var(--drop)' : 'var(--rise)' }}
            >
              {priceChange < 0 ? '▼' : '▲'} {money(Math.abs(priceChange), l.price.currency)} since
              first seen
            </span>
          )}
        </div>
        <span className="muted inline-flex items-center gap-2 text-xs">
          <FreshnessDot lastScrapedAt={l.lastScrapedAt} now={now} ttls={ttls} />
          Updated {formatAgo(l.lastScrapedAt, now)}
        </span>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <RefreshButton
            listingId={l._id}
            cooldownEndsAt={cooldownEndsAt}
            signedIn={signedIn}
            returnTo={returnTo}
          />
          <WatchButton signedIn={signedIn} returnTo={returnTo} listingId={l._id} title={l.title} />
          <a className="btn btn-sm" href={l.url} target="_blank" rel="noopener noreferrer">
            <ArrowUpRight size={14} aria-hidden /> View on {l.siteHost}
          </a>
        </div>
      </header>

      <dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
        {facts
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <div key={k}>
              <dt className="muted text-xs">{k}</dt>
              <dd className="m-0 font-semibold">{v}</dd>
            </div>
          ))}
      </dl>

      {l.description && (
        <Section title="Description">
          <p className={`m-0 text-sm whitespace-pre-line ${compact ? 'line-clamp-6' : ''}`}>
            {l.description}
          </p>
        </Section>
      )}

      {l.amenities.length > 0 && (
        <Section title="Amenities">
          <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
            {l.amenities.map((a) => (
              <li key={a} className="rounded-full bg-[var(--accent-soft)] px-3 py-1 text-xs">
                {a}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {(contact.name || contact.phone || contact.email) && (
        <Section title="Contact">
          <div className="flex flex-col gap-1 text-sm">
            {contact.name && <span className="font-semibold">{contact.name}</span>}
            {contact.phone && (
              <a
                className="inline-flex items-center gap-2 underline"
                href={`tel:${contact.phone.replace(/[^\d+]/g, '')}`}
              >
                <Phone size={13} aria-hidden /> {contact.phone}
              </a>
            )}
            {contact.email && (
              <a
                className="inline-flex items-center gap-2 underline"
                href={`mailto:${contact.email}`}
              >
                <Mail size={13} aria-hidden /> {contact.email}
              </a>
            )}
          </div>
        </Section>
      )}

      <Section title={`Sources (${sources.length})`}>
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {sources.map((s) => (
            <li key={s._id} className="flex items-center justify-between gap-3 text-sm">
              <span className="flex min-w-0 items-center gap-2">
                <FreshnessDot lastScrapedAt={s.lastScrapedAt} now={now} ttls={s.ttls} />
                <a
                  className="truncate underline"
                  href={s.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {s.siteHost}
                </a>
              </span>
              <span className="shrink-0 font-semibold">
                {money(s.price.amount, s.price.currency, s.price.period)}
              </span>
            </li>
          ))}
        </ul>
      </Section>

      <PossibleDuplicates listingId={l._id} signedIn={signedIn} returnTo={returnTo} />

      <Section title="Price history">
        <PriceHistory points={history} />
      </Section>
    </article>
  )
}
