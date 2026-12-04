import { describe, expect, it } from 'vite-plus/test'
import { isValidDigestTime } from './notifications'

describe('isValidDigestTime', () => {
  it('accepts whole hours and weekdays in range', () => {
    expect(isValidDigestTime({ hour: 0, weekday: 0 })).toBe(true)
    expect(isValidDigestTime({ hour: 23, weekday: 6 })).toBe(true)
  })
  it.each([
    { hour: 8.5, weekday: 1 },
    { hour: 8, weekday: 1.5 },
    { hour: 24, weekday: 1 },
    { hour: -1, weekday: 1 },
    { hour: 8, weekday: 7 },
  ])('rejects %o', (t) => {
    expect(isValidDigestTime(t)).toBe(false)
  })
})
