const TRACKING_PARAMS = new Set(['fbclid', 'gclid', 'ref', 'mc_cid', 'mc_eid'])

/**
 * The identity of a listing: lower-case host without `www.`, no tracking
 * parameters, sorted query, no hash and no trailing slash.
 */
export function normalizeListingUrl(input: string): string {
  const url = new URL(input.trim())
  url.protocol = 'https:'
  url.hostname = url.hostname.toLowerCase().replace(/^www\./, '')
  url.hash = ''
  url.port = ''
  const kept = [...url.searchParams.entries()]
    .filter(([k]) => !k.toLowerCase().startsWith('utm_') && !TRACKING_PARAMS.has(k.toLowerCase()))
    .sort(([a, av], [b, bv]) => (a === b ? av.localeCompare(bv) : a.localeCompare(b)))
  url.search = ''
  for (const [k, v] of kept) url.searchParams.append(k, v)
  if (url.pathname.length > 1 && url.pathname.endsWith('/')) {
    url.pathname = url.pathname.replace(/\/+$/, '')
  }
  const out = url.toString()
  // The root path always serialises as "/"; drop it so "a.com" and "a.com/" match.
  return url.pathname === '/' ? out.replace('/' + url.search, url.search) : out
}

export function hostOf(input: string): string {
  return new URL(input.trim()).hostname.toLowerCase().replace(/^www\./, '')
}
