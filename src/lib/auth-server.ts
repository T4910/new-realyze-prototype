import { convexBetterAuthReactStart } from '@convex-dev/better-auth/react-start'

type AuthServer = ReturnType<typeof convexBetterAuthReactStart>
let instance: AuthServer | undefined

/**
 * Created on first use, not at import, so a missing setting only breaks auth
 * calls (with a clear message) instead of every server render.
 */
function authServer(): AuthServer {
  if (instance) return instance
  const convexUrl = process.env.VITE_CONVEX_URL ?? import.meta.env.VITE_CONVEX_URL
  const convexSiteUrl = process.env.VITE_CONVEX_SITE_URL ?? import.meta.env.VITE_CONVEX_SITE_URL
  if (!convexUrl) throw new Error('Auth is not configured: set VITE_CONVEX_URL in .env.local')
  if (!convexSiteUrl)
    throw new Error('Auth is not configured: set VITE_CONVEX_SITE_URL in .env.local')
  instance = convexBetterAuthReactStart({ convexUrl, convexSiteUrl })
  return instance
}

export const handler: AuthServer['handler'] = (request) => authServer().handler(request)

/** The Convex JWT for the current request, or undefined when signed out or auth is unconfigured. */
export async function getToken(): Promise<string | undefined> {
  try {
    return (await authServer().getToken()) ?? undefined
  } catch (error) {
    console.error('[auth] could not read the session token:', (error as Error).message)
    return undefined
  }
}

/** Authenticated Convex calls from server code: `getAuthServer().fetchAuthQuery(api.x, args)`. */
export const getAuthServer = authServer
