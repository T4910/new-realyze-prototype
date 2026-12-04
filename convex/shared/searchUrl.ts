import type { SearchParams } from './searchParams'

const slug = (s: string | undefined) =>
  s
    ? s
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
    : ''

/**
 * Fills a site's results-page template from normalised search params.
 * Placeholders: `{listingType}` (`sale` unless `rent` was asked for), `{city}`,
 * `{area}`, `{propertyType}`, `{minBedrooms}`, `{maxBedrooms}`, `{minPrice}`,
 * `{maxPrice}`. Path segments and query parameters left empty are dropped, so
 * `/in/{city}/{area}` with no area becomes `/in/lagos`.
 */
export function buildSearchUrl(template: string, params: SearchParams): string {
  const values: Record<string, string> = {
    listingType: params.listingType ?? 'sale',
    city: slug(params.city),
    area: slug(params.area),
    propertyType: slug(params.propertyType),
    minBedrooms: params.minBedrooms?.toString() ?? '',
    maxBedrooms: params.maxBedrooms?.toString() ?? '',
    minPrice: params.minPrice?.toString() ?? '',
    maxPrice: params.maxPrice?.toString() ?? '',
  }
  const filled = template.replace(/\{(\w+)\}/g, (_, name: string) => {
    if (!(name in values)) throw new Error(`Unknown search URL placeholder {${name}}`)
    return encodeURIComponent(values[name])
  })
  const url = new URL(filled)
  url.pathname = url.pathname.replace(/\/{2,}/g, '/').replace(/(.)\/$/, '$1')
  const empty = [...url.searchParams.entries()].filter(([, v]) => !v).map(([k]) => k)
  for (const k of empty) url.searchParams.delete(k)
  return url.toString()
}
