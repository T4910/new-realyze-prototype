import { describe, expect, it } from 'vite-plus/test'
import { buildSearchUrl } from './searchUrl'

const T = 'https://propertypro.ng/property-for-{listingType}/in/{city}/{area}?beds={minBedrooms}'

describe('buildSearchUrl', () => {
  it.each([
    [
      { city: 'lagos', area: 'lekki phase 1' },
      'https://propertypro.ng/property-for-sale/in/lagos/lekki-phase-1',
    ],
    [
      { city: 'abuja', listingType: 'rent' as const },
      'https://propertypro.ng/property-for-rent/in/abuja',
    ],
    [{ city: 'lagos', minBedrooms: 3 }, 'https://propertypro.ng/property-for-sale/in/lagos?beds=3'],
    [{}, 'https://propertypro.ng/property-for-sale/in'],
  ])('fills %j', (params, expected) => {
    expect(buildSearchUrl(T, params)).toBe(expected)
  })

  it('rejects an unknown placeholder', () => {
    expect(() => buildSearchUrl('https://x.ng/{q}', {})).toThrow('{q}')
  })
})
