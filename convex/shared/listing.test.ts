import { describe, expect, it } from 'vite-plus/test'
import { listingData } from '../listings/fixtures'
import { extractedListingSchema, volatileChanged } from './listing'

describe('extractedListingSchema', () => {
  it('accepts a full listing and a price on request', () => {
    expect(extractedListingSchema.safeParse(listingData()).success).toBe(true)
    const onRequest = listingData({
      price: { amount: null, currency: 'NGN', period: 'total', raw: 'Price on request' },
    })
    expect(extractedListingSchema.safeParse(onRequest).success).toBe(true)
  })

  it('rejects an unknown property type and fractional bedrooms', () => {
    expect(
      extractedListingSchema.safeParse({ ...listingData(), propertyType: 'castle' }).success,
    ).toBe(false)
    expect(extractedListingSchema.safeParse({ ...listingData(), bedrooms: 2.5 }).success).toBe(
      false,
    )
  })
})

describe('volatileChanged', () => {
  it('only looks at price, status and availability', () => {
    const a = listingData()
    expect(volatileChanged(a, listingData({ title: 'New title' }))).toBe(false)
    expect(volatileChanged(a, listingData({ availability: 'From March' }))).toBe(true)
    expect(volatileChanged(a, listingData({ price: { ...a.price, raw: '₦45m' } }))).toBe(false)
    expect(volatileChanged(a, listingData({ price: { ...a.price, period: 'year' } }))).toBe(true)
  })
})
