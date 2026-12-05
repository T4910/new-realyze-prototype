import { describe, expect, it } from 'vite-plus/test'
import { failureForUser } from './pipeline'

const err = (kind: string, message: string, configuration = false) => ({
  kind,
  message,
  configuration,
})

describe('failureForUser', () => {
  it('names the user’s scraper provider and what went wrong', () => {
    expect(
      failureForUser(
        err('provider_error', 'firecrawl rejected our key or has no credits (402): x', true),
        'firecrawl',
      ),
    ).toEqual({
      reason: 'Firecrawl rejected your key, or your Firecrawl account is out of credit.',
      providersLink: 'Check your scraper key',
    })
    expect(
      failureForUser(err('rate_limited', 'scrapingbee rate limit (429)'), 'scrapingbee'),
    ).toMatchObject({
      reason: 'Your ScrapingBee key hit its rate limit. Try again in a few minutes.',
    })
    expect(
      failureForUser(err('provider_error', 'firecrawl: scrape failed'), 'firecrawl'),
    ).toMatchObject({ reason: 'Firecrawl failed: scrape failed' })
  })

  it('leaves the site’s own errors to the caller', () => {
    expect(
      failureForUser(err('rate_limited', 'site rate-limited firecrawl'), 'firecrawl'),
    ).toBeNull()
    expect(failureForUser(err('blocked', 'site refused firecrawl with 403'), null)).toBeNull()
  })

  it('passes on the user’s own AI key failure', () => {
    expect(
      failureForUser(
        err('own_ai_key_failed', 'Your OpenAI account is out of credit or over its quota.', true),
        null,
      ),
    ).toEqual({
      reason: "Your OpenAI account is out of credit or over its quota. The page couldn't be read.",
      providersLink: 'Check your AI key',
    })
  })
})
