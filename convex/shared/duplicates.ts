export type DuplicateCandidate = {
  title: string
  price: { amount: number | null; currency: string }
  bedrooms?: number | null
  bathrooms?: number | null
  propertyType: string
  location: { city?: string | null; area?: string | null }
  contact?: { phone?: string | null }
  images: string[]
  siteHost: string
}

export const DUPLICATE_THRESHOLD = 0.6

const tokens = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .replace(/[^a-z0-9 ]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length > 1),
  )

function jaccard(a: Set<string>, b: Set<string>) {
  if (!a.size && !b.size) return 0
  let inter = 0
  for (const t of a) if (b.has(t)) inter++
  return inter / (a.size + b.size - inter)
}

const digits = (s?: string | null) => (s ? s.replace(/\D/g, '').slice(-10) : '')
const norm = (s?: string | null) => (s ? s.trim().toLowerCase() : '')

/**
 * Rule-based duplicate score in [0, 1] with the reasons that contributed.
 * Hard mismatches (different bedrooms, type, city, or price > 15% apart)
 * cap the score low. Image hashing is a later follow-up.
 */
export function scoreDuplicatePair(a: DuplicateCandidate, b: DuplicateCandidate) {
  const reasons: string[] = []
  let score = 0

  if (a.propertyType !== b.propertyType) return { score: 0, reasons: ['different property type'] }
  if (a.bedrooms != null && b.bedrooms != null && a.bedrooms !== b.bedrooms)
    return { score: 0, reasons: ['different bedrooms'] }
  if (
    norm(a.location.city) &&
    norm(b.location.city) &&
    norm(a.location.city) !== norm(b.location.city)
  )
    return { score: 0, reasons: ['different city'] }

  if (a.price.amount != null && b.price.amount != null && a.price.currency === b.price.currency) {
    const diff =
      Math.abs(a.price.amount - b.price.amount) / Math.max(a.price.amount, b.price.amount, 1)
    if (diff > 0.15) return { score: 0.05, reasons: ['price more than 15% apart'] }
    if (diff <= 0.05) {
      score += 0.3
      reasons.push('price within 5%')
    } else score += 0.1
  }
  if (a.bedrooms != null && a.bedrooms === b.bedrooms) {
    score += 0.1
    reasons.push('same bedrooms')
  }
  if (a.bathrooms != null && a.bathrooms === b.bathrooms) {
    score += 0.05
    reasons.push('same bathrooms')
  }
  if (norm(a.location.area) && norm(a.location.area) === norm(b.location.area)) {
    score += 0.15
    reasons.push('same area')
  }
  const sim = jaccard(tokens(a.title), tokens(b.title))
  if (sim >= 0.5) {
    score += 0.2 * sim
    reasons.push(`similar title (${Math.round(sim * 100)}%)`)
  }
  const pa = digits(a.contact?.phone)
  if (pa && pa === digits(b.contact?.phone)) {
    score += 0.25
    reasons.push('same contact phone')
  }
  const imgs = new Set(a.images)
  if (b.images.some((i) => imgs.has(i))) {
    score += 0.3
    reasons.push('shared image')
  }
  if (a.siteHost === b.siteHost) score -= 0.1 // same-site reposts are less likely the cross-portal case we want
  return { score: Math.max(0, Math.min(1, Number(score.toFixed(3)))), reasons }
}

/**
 * Largest listing group. Confirming a pair that would join groups past this is
 * refused, and readers of a group's sources read this many.
 */
export const MAX_GROUP_SIZE = 100
