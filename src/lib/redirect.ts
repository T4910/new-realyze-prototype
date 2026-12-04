/**
 * A post-login destination that can only stay on this site: a path (with
 * optional query and hash) that resolves to the same origin. Anything else,
 * including `//evil.com` and `/\evil.com`, becomes undefined.
 */
export function safeRedirectPath(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.startsWith('/')) return undefined
  if (value.startsWith('//') || value.startsWith('/\\')) return undefined
  const base = 'http://realyze.local'
  let url: URL
  try {
    url = new URL(value, base)
  } catch {
    return undefined
  }
  if (url.origin !== base) return undefined
  return `${url.pathname}${url.search}${url.hash}`
}
