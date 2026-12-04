import { describe, expect, it } from 'vite-plus/test'
import { hostOf, normalizeListingUrl } from './url'

describe('normalizeListingUrl', () => {
  it.each([
    ['https://example.com/', 'https://example.com'],
    ['https://example.com', 'https://example.com'],
    ['http://WWW.Example.com/flat/12/', 'https://example.com/flat/12'],
    ['https://example.com/flat/12#gallery', 'https://example.com/flat/12'],
    ['https://example.com/flat?utm_source=x&b=2&a=1&fbclid=z', 'https://example.com/flat?a=1&b=2'],
    ['https://example.com/?ref=tw&id=9', 'https://example.com?id=9'],
    ['https://example.com:8443/flat', 'https://example.com:8443/flat'],
    ['https://example.com:443/flat', 'https://example.com/flat'],
    ['  https://example.com/a//  ', 'https://example.com/a'],
  ])('%s → %s', (input, expected) => {
    expect(normalizeListingUrl(input)).toBe(expected)
  })

  it('gives the same key for equivalent URLs', () => {
    expect(normalizeListingUrl('https://www.site.ng/p/1/?b=2&a=1&utm_medium=email')).toBe(
      normalizeListingUrl('http://site.ng/p/1?a=1&b=2'),
    )
  })

  it('hostOf strips www and lower-cases', () => {
    expect(hostOf('https://WWW.Site.NG/x')).toBe('site.ng')
  })
})
