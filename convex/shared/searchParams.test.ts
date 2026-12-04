import { describe, expect, it } from 'vite-plus/test'
import { searchParamsKey } from './searchParams'

describe('searchParamsKey', () => {
  it('omits blank and whitespace-only fields', () => {
    expect(searchParamsKey({ city: '   ' })).toBe(searchParamsKey({}))
    expect(searchParamsKey({ city: '', area: ' ' })).toBe('{}')
  })

  it('is the same whatever the key order', () => {
    expect(searchParamsKey({ city: 'lagos', propertyType: 'apartment', minBedrooms: 3 })).toBe(
      searchParamsKey({ minBedrooms: 3, propertyType: 'apartment', city: 'lagos' }),
    )
  })

  it('ignores case and extra whitespace in locations', () => {
    expect(searchParamsKey({ city: '  Lagos ', area: 'Lekki   Phase 1' })).toBe(
      searchParamsKey({ city: 'lagos', area: 'lekki phase 1' }),
    )
  })

  it('upper-cases the currency and drops www. from the site', () => {
    expect(searchParamsKey({ currency: 'ngn', site: 'www.propertypro.ng' })).toBe(
      searchParamsKey({ currency: 'NGN', site: 'propertypro.ng' }),
    )
  })

  it('tells different searches apart', () => {
    expect(searchParamsKey({ city: 'lagos' })).not.toBe(searchParamsKey({ city: 'abuja' }))
  })
})
