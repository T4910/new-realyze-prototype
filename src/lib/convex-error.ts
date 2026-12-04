import { ConvexError } from 'convex/values'

/** The `code` of a ConvexError thrown by our functions, if it is one. */
export function errorCode(error: unknown): string | undefined {
  if (error instanceof ConvexError) {
    const data = error.data as { code?: unknown } | undefined
    return typeof data?.code === 'string' ? data.code : undefined
  }
  return undefined
}
