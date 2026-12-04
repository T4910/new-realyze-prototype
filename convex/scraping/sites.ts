import type { ScrapeProvider } from '../validators'

export type SiteSeed = {
  host: string
  name: string
  country: string
  enabled: boolean
  provider: ScrapeProvider
  fallbackProvider?: ScrapeProvider
  /** Results-page URL; see `buildSearchUrl` in shared/searchUrl.ts for the placeholders. */
  searchUrlTemplate?: string
}

/**
 * The portals the old Realyze agent prioritised. The US portals start
 * disabled: their terms forbid scraping and they run heavy anti-bot defences.
 * Bright Data is the default fallback; ScrapingBee covers sites Bright Data's
 * compliance rules refuse (set per site by an admin).
 */
export const SITE_SEEDS: SiteSeed[] = [
  {
    host: 'nigeriapropertycentre.com',
    name: 'Nigeria Property Centre',
    country: 'NG',
    enabled: true,
    provider: 'firecrawl',
    fallbackProvider: 'brightdata',
    searchUrlTemplate: 'https://nigeriapropertycentre.com/for-{listingType}/{city}/{area}',
  },
  {
    host: 'propertypro.ng',
    name: 'PropertyPro',
    country: 'NG',
    enabled: true,
    provider: 'firecrawl',
    fallbackProvider: 'brightdata',
    searchUrlTemplate: 'https://propertypro.ng/property-for-{listingType}/in/{city}/{area}',
  },
  {
    host: 'naijahouses.com',
    name: 'NaijaHouses',
    country: 'NG',
    enabled: true,
    provider: 'firecrawl',
    fallbackProvider: 'brightdata',
  },
  {
    host: 'rightmove.co.uk',
    name: 'Rightmove',
    country: 'GB',
    enabled: true,
    provider: 'firecrawl',
    fallbackProvider: 'brightdata',
  },
  {
    host: 'zoopla.co.uk',
    name: 'Zoopla',
    country: 'GB',
    enabled: true,
    provider: 'firecrawl',
    fallbackProvider: 'brightdata',
  },
  {
    host: 'leboncoin.fr',
    name: 'leboncoin',
    country: 'FR',
    enabled: true,
    provider: 'firecrawl',
    fallbackProvider: 'brightdata',
  },
  {
    host: 'seloger.com',
    name: 'SeLoger',
    country: 'FR',
    enabled: true,
    provider: 'firecrawl',
    fallbackProvider: 'brightdata',
  },
  {
    host: 'zillow.com',
    name: 'Zillow',
    country: 'US',
    enabled: false,
    provider: 'firecrawl',
    fallbackProvider: 'brightdata',
  },
  {
    host: 'realtor.com',
    name: 'Realtor.com',
    country: 'US',
    enabled: false,
    provider: 'firecrawl',
    fallbackProvider: 'brightdata',
  },
  {
    host: 'redfin.com',
    name: 'Redfin',
    country: 'US',
    enabled: false,
    provider: 'firecrawl',
    fallbackProvider: 'brightdata',
  },
]

/** Consecutive `blocked` results on the primary provider before a site switches to its fallback. */
export const BLOCKS_BEFORE_FALLBACK = 2
