import type { QueryClient } from '@tanstack/react-query'
import { convexQuery } from '@convex-dev/react-query'
import type { FunctionArgs, FunctionReference } from 'convex/server'

type AnyQuery = FunctionReference<'query'>

/** One Convex query for `preload`: the function and its arguments. */
export const q = <F extends AnyQuery>(fn: F, args: FunctionArgs<F>) => ({ fn, args })

/**
 * Loads a page's queries before it renders, so it opens with its data instead
 * of a loading state. Convex keeps them live afterwards. A failed query is left
 * for the page to show, never thrown from the loader.
 */
export async function preload(queryClient: QueryClient, queries: { fn: AnyQuery; args: object }[]) {
  await Promise.allSettled(
    queries.map(({ fn, args }) => queryClient.ensureQueryData(convexQuery(fn, args as never))),
  )
}
