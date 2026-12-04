/**
 * Email + password sign-in is a dev/test escape hatch. It needs the explicit
 * flag AND a SITE_URL on localhost, so a production deployment that inherits
 * the flag still stays Google-only.
 */
export function isDevPasswordLoginAllowed(env: { DEV_PASSWORD_LOGIN?: string; SITE_URL?: string }) {
  if (env.DEV_PASSWORD_LOGIN !== 'true' || !env.SITE_URL) return false
  try {
    const host = new URL(env.SITE_URL).hostname
    return host === 'localhost' || host === '127.0.0.1'
  } catch {
    return false
  }
}
