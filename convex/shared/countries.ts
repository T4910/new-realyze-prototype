/** ISO codes for the countries our seeded portals cover, by the names people use. */
const NAMES: Record<string, string> = {
  nigeria: 'NG',
  'united kingdom': 'GB',
  uk: 'GB',
  england: 'GB',
  scotland: 'GB',
  wales: 'GB',
  'great britain': 'GB',
  france: 'FR',
  'united states': 'US',
  usa: 'US',
  us: 'US',
  america: 'US',
}

/** The ISO 3166-1 alpha-2 code for a country name or code, or undefined when unknown. */
export function countryCode(country: string | undefined): string | undefined {
  if (!country) return undefined
  const k = country.trim().toLowerCase()
  if (/^[a-z]{2}$/.test(k)) return k === 'uk' ? 'GB' : k.toUpperCase()
  return NAMES[k]
}
