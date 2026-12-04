import { ConvexError } from 'convex/values'

/**
 * Functions that only the app's own chat server may call (they charge, refund
 * or scrape on our keys) take the shared `CHAT_SERVER_SECRET`, as well as the
 * signed-in user's identity. A user calling them directly from the browser
 * cannot supply it.
 */
export function requireServerSecret(given: string) {
  const expected = process.env.CHAT_SERVER_SECRET
  if (!expected) {
    throw new ConvexError({
      code: 'NOT_CONFIGURED',
      message: 'Chat is not configured: set CHAT_SERVER_SECRET on the Convex deployment',
    })
  }
  if (!timingSafeEqual(given, expected)) {
    throw new ConvexError({ code: 'FORBIDDEN', message: 'Not allowed' })
  }
}

export function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}
