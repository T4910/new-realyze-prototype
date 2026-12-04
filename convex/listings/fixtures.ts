import type { ExtractedCard, ExtractedListing } from '../shared/listing'

/** Test data shared by listing tests. */
export function listingData(overrides: Partial<ExtractedListing> = {}): ExtractedListing {
  return {
    title: '3 Bedroom Flat',
    description: 'Serviced flat with 24h power.',
    price: { amount: 45_000_000, currency: 'NGN', period: 'total', raw: '₦45,000,000' },
    bedrooms: 3,
    bathrooms: 4,
    location: {
      country: 'Nigeria',
      region: 'Lagos',
      city: 'Lagos',
      area: 'Lekki Phase 1',
      raw: 'Lekki Phase 1, Lagos',
    },
    propertyType: 'apartment',
    listingType: 'sale',
    status: 'active',
    availability: null,
    images: ['https://img.site.ng/1.jpg', 'https://img.site.ng/2.jpg'],
    amenities: ['Pool', 'Gym'],
    contact: { name: 'Agent', phone: '+234 800 000 0001', email: null },
    listedDate: null,
    ...overrides,
  }
}

export function cardData(overrides: Partial<ExtractedCard> = {}): ExtractedCard {
  return {
    url: 'https://propertypro.ng/property/1',
    title: '3 Bedroom Flat',
    price: { amount: 45_000_000, currency: 'NGN', period: 'total', raw: '₦45m' },
    bedrooms: 3,
    bathrooms: null,
    location: { country: null, region: 'Lagos', city: 'Lagos', area: 'Lekki', raw: 'Lekki, Lagos' },
    propertyType: 'apartment',
    listingType: 'sale',
    imageUrl: 'https://img.site.ng/card.jpg',
    ...overrides,
  }
}
