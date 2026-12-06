import { ArrowUpRight, Bath, BedDouble } from 'lucide-react'
import type { ListingCard as Card } from '../../../convex/listings/queries'
import { formatAgo, freshnessOf } from '../../../convex/shared/freshness'
import type { FreshnessConfig } from '../../../convex/shared/freshness'
import type { PropertyType } from '../../../convex/shared/listing'
import { FavoriteButton } from '#/components/listing/FavoriteButton'
import { Skeleton } from '#/components/ui/Skeleton'
import { money } from '#/lib/format'

const FRESHNESS_LABEL = {
  // Windows are per site (24 hours and 7 days by default), so labels don't name a period.
  fresh: 'Recently checked',
  aging: 'Due for a re-check',
  stale: 'Out of date',
}
export const TYPE_LABEL: Record<PropertyType, string> = {
  apartment: 'Apartment',
  house: 'House',
  duplex: 'Duplex',
  bungalow: 'Bungalow',
  terrace: 'Terrace',
  penthouse: 'Penthouse',
  studio: 'Studio',
  room: 'Room',
  land: 'Land',
  commercial: 'Commercial',
  office: 'Office',
  shop: 'Shop',
  warehouse: 'Warehouse',
  other: 'Property',
}

export function PriceChange({ card }: { card: Card }) {
  const before = card.firstPrice?.amount
  const now = card.price.amount
  if (before == null || now == null || before === now) return null
  const pct = Math.round(((now - before) / before) * 100)
  const down = now < before
  return (
    <span
      className="text-xs font-semibold"
      style={{ color: down ? 'var(--drop)' : 'var(--rise)' }}
      title={`Was ${money(before, card.firstPrice!.currency, card.firstPrice!.period)}`}
    >
      {down ? '▼' : '▲'} {Math.abs(pct) || '<1'}%
    </span>
  )
}

export function FreshnessDot({
  lastScrapedAt,
  now,
  ttls,
}: {
  lastScrapedAt: number
  now: number
  /** The site's freshness windows; the defaults when left out. */
  ttls?: FreshnessConfig
}) {
  const f = freshnessOf(lastScrapedAt, now, ttls)
  return (
    <span
      className="inline-block size-2 shrink-0 rounded-full"
      style={{ background: `var(--${f})` }}
      role="img"
      aria-label={`${FRESHNESS_LABEL[f]} (${formatAgo(lastScrapedAt, now)})`}
      title={`${FRESHNESS_LABEL[f]} · ${formatAgo(lastScrapedAt, now)}`}
    />
  )
}

export function ListingCard({
  card,
  now,
  onOpen,
}: {
  card: Card
  now: number
  /** Opens the listing's compact view. */
  onOpen?: () => void
}) {
  const place = [card.area, card.city].filter(Boolean).join(', ') || card.locationRaw
  return (
    <article className="panel group relative flex min-w-0 flex-col overflow-hidden transition-colors hover:border-[var(--line-strong)]">
      <div className="relative aspect-[4/3] bg-[var(--panel-muted)]">
        {card.image ? (
          <img
            src={card.image}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            className="size-full object-cover"
          />
        ) : (
          <div className="muted grid size-full place-items-center text-xs">No photo</div>
        )}
        {card.sources > 1 && (
          <span className="absolute top-2 left-2 rounded-md bg-black/60 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm">
            {card.sources} sources
          </span>
        )}
      </div>
      <div className="flex flex-1 flex-col gap-1 p-3">
        <div className="flex items-center gap-2">
          <FreshnessDot lastScrapedAt={card.lastScrapedAt} now={now} ttls={card.ttls} />
          {onOpen ? (
            <button
              type="button"
              onClick={onOpen}
              className="truncate text-left text-sm font-semibold after:absolute after:inset-0 group-hover:text-[var(--accent-strong)]"
              title={card.title}
            >
              {card.title}
            </button>
          ) : (
            <span className="truncate text-sm font-semibold" title={card.title}>
              {card.title}
            </span>
          )}
        </div>
        <p className="muted m-0 truncate text-xs">{place}</p>
        <div className="flex items-baseline gap-2">
          <span className="font-semibold tabular-nums">
            {money(card.price.amount, card.price.currency, card.price.period)}
          </span>
          <PriceChange card={card} />
        </div>
        {/* Two fixed lines at every width, so the card's height (and its skeleton's) never changes. */}
        <div className="muted flex flex-col gap-1 text-xs">
          <span className="flex h-4 items-center gap-3 overflow-hidden whitespace-nowrap">
            {card.bedrooms != null && (
              <span className="inline-flex items-center gap-1">
                <BedDouble size={13} aria-hidden /> {card.bedrooms} bed
              </span>
            )}
            {card.bathrooms != null && (
              <span className="inline-flex items-center gap-1">
                <Bath size={13} aria-hidden /> {card.bathrooms} bath
              </span>
            )}
          </span>
          <span className="block h-4 truncate">
            {TYPE_LABEL[card.propertyType]} {card.listingType === 'rent' ? 'for rent' : 'for sale'}
          </span>
        </div>
        <div className="mt-auto flex items-center justify-between pt-2">
          <span className="muted truncate text-[11px]">{card.siteHost}</span>
          <div className="relative z-10 flex gap-1">
            <FavoriteButton listingId={card._id} title={card.title} />
            <a
              className="btn btn-ghost btn-icon"
              href={card.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Open on ${card.siteHost}`}
              title={`Open on ${card.siteHost}`}
            >
              <ArrowUpRight size={15} />
            </a>
          </div>
        </div>
      </div>
    </article>
  )
}

/** Holds a card's place, at the card's size, while it loads. */
export function ListingCardSkeleton() {
  return (
    <div className="panel flex min-w-0 flex-col overflow-hidden" aria-hidden>
      <Skeleton className="aspect-[4/3] rounded-none" />
      <div className="flex flex-1 flex-col gap-1 p-3">
        <Line height="h-5" bar="h-3.5 w-4/5" />
        <Line height="h-4" bar="h-3 w-1/2" />
        <Line height="h-6" bar="h-4 w-2/5" />
        <Line height="h-4" bar="h-3 w-3/4" />
        <Line height="h-4" bar="h-3 w-1/4" />
        <div className="mt-auto flex items-center justify-between pt-2">
          <Skeleton className="h-3 w-1/3" />
          <Skeleton className="h-[30px] w-16" />
        </div>
      </div>
    </div>
  )
}

/** One line of text's height, with a shorter bar inside it. */
function Line({ height, bar }: { height: string; bar: string }) {
  return (
    <span className={`flex items-center ${height}`}>
      <Skeleton className={bar} />
    </span>
  )
}
