import { describe, expect, it } from 'vite-plus/test'
import { DUPLICATE_THRESHOLD, scoreDuplicatePair } from './duplicates'
import type { DuplicateCandidate } from './duplicates'

const base: DuplicateCandidate = {
  title: '3 Bedroom Flat with Pool in Lekki Phase 1',
  price: { amount: 45_000_000, currency: 'NGN' },
  bedrooms: 3,
  bathrooms: 4,
  propertyType: 'apartment',
  location: { city: 'Lagos', area: 'Lekki Phase 1' },
  contact: { phone: '+234 803 123 4567' },
  images: ['https://img.example/a.jpg'],
  siteHost: 'propertypro.ng',
}
const other = (o: Partial<DuplicateCandidate>): DuplicateCandidate => ({
  ...base,
  siteHost: 'nigeriapropertycentre.com',
  ...o,
})

describe('scoreDuplicatePair', () => {
  it('scores a near-identical pair on another site high, with every reason', () => {
    const { score, reasons } = scoreDuplicatePair(
      base,
      other({
        title: '3 Bedroom Flat with Pool, Lekki Phase 1',
        price: { amount: 44_000_000, currency: 'NGN' },
        contact: { phone: '08031234567' },
      }),
    )
    expect(score).toBeGreaterThanOrEqual(0.9)
    expect(reasons).toEqual(
      expect.arrayContaining([
        'price within 5%',
        'same bedrooms',
        'same bathrooms',
        'same area',
        'same contact phone',
        'shared image',
      ]),
    )
  })

  it('scores clearly different listings zero', () => {
    expect(scoreDuplicatePair(base, other({ bedrooms: 4 }))).toEqual({
      score: 0,
      reasons: ['different bedrooms'],
    })
    expect(scoreDuplicatePair(base, other({ propertyType: 'duplex' })).score).toBe(0)
    expect(scoreDuplicatePair(base, other({ location: { city: 'Abuja', area: null } })).score).toBe(
      0,
    )
    expect(
      scoreDuplicatePair(base, other({ price: { amount: 60_000_000, currency: 'NGN' } })).score,
    ).toBeLessThan(0.1)
  })

  const lookalike = {
    title: 'Lovely three bed apartment',
    images: ['https://img.example/b.jpg'],
    contact: { phone: null },
  }

  it('a borderline pair (same specs and area, price 8% apart, nothing shared) stays under the threshold', () => {
    const { score } = scoreDuplicatePair(
      base,
      other({ ...lookalike, price: { amount: 41_400_000, currency: 'NGN' } }),
    )
    expect(score).toBeGreaterThan(0.3)
    expect(score).toBeLessThan(DUPLICATE_THRESHOLD)
  })

  it('the same specs, area and price reach the threshold, so users get to vote', () => {
    expect(scoreDuplicatePair(base, other(lookalike)).score).toBe(DUPLICATE_THRESHOLD)
  })

  it('a shared photo tips a borderline pair over the threshold', () => {
    const { score, reasons } = scoreDuplicatePair(
      base,
      other({ title: 'Lovely three bed apartment', contact: { phone: null } }),
    )
    expect(score).toBeGreaterThanOrEqual(DUPLICATE_THRESHOLD)
    expect(reasons).toContain('shared image')
  })

  it('is symmetric', () => {
    const b = other({ price: { amount: 43_500_000, currency: 'NGN' }, bathrooms: 3 })
    expect(scoreDuplicatePair(base, b)).toEqual(scoreDuplicatePair(b, base))
  })
})
