import { ArrowUpRight, Bath, BedDouble, Heart } from 'lucide-react'
import type { ListingCard as Card } from '../../../convex/listings/queries'
import { formatAgo, freshnessOf } from '../../../convex/shared/freshness'
import type { FreshnessConfig } from '../../../convex/shared/freshness'
import type { PropertyType } from '../../../convex/shared/listing'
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
      className="text-xs font-bold"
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
    <article className="panel relative flex min-w-0 flex-col overflow-hidden">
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
          <span className="absolute top-2 left-2 rounded-full bg-black/60 px-2 py-0.5 text-[11px] font-bold text-white">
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
              className="truncate text-left text-sm font-bold hover:underline after:absolute after:inset-0"
              title={card.title}
            >
              {card.title}
            </button>
          ) : (
            <span className="truncate text-sm font-bold" title={card.title}>
              {card.title}
            </span>
          )}
        </div>
        <p className="muted m-0 truncate text-xs">{place}</p>
        <div className="flex items-baseline gap-2">
          <span className="font-bold">
            {money(card.price.amount, card.price.currency, card.price.period)}
          </span>
          <PriceChange card={card} />
        </div>
        <div className="muted flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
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
          <span>{TYPE_LABEL[card.propertyType]}</span>
          <span>· {card.listingType === 'rent' ? 'For rent' : 'For sale'}</span>
        </div>
        <div className="mt-auto flex items-center justify-between pt-2">
          <span className="muted truncate text-[11px]">{card.siteHost}</span>
          <div className="relative z-10 flex gap-1">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled
              title="Saving listings arrives with favorites"
              aria-label="Save listing (coming soon)"
            >
              <Heart size={15} />
            </button>
            <a
              className="btn btn-ghost btn-sm"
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
