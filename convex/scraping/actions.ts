import { v } from 'convex/values'
import { internalAction } from '../_generated/server'
import { vScrapeProvider } from '../validators'
import { ScrapeError, fetchPage } from './fetchPage'

/**
 * Fetches one page through the site's provider. Internal: callers are scrape
 * jobs, the trial and admin tools. Errors come back as data so the caller can
 * react to the kind.
 */
export const fetchPageInternal = internalAction({
  args: {
    url: v.string(),
    provider: v.optional(vScrapeProvider),
    userKey: v.optional(
      v.object({ provider: vScrapeProvider, apiKey: v.string(), zone: v.optional(v.string()) }),
    ),
  },
  handler: async (ctx, { url, provider, userKey }) => {
    try {
      const page = await fetchPage(ctx, url, { provider, userKey })
      return { ok: true as const, page }
    } catch (error) {
      if (error instanceof ScrapeError) {
        return {
          ok: false as const,
          error: { kind: error.kind, message: error.message, configuration: error.configuration },
        }
      }
      throw error
    }
  },
})
