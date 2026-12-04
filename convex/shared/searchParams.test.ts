import { describe, expect, it } from 'vite-plus/test'
import { searchParamsKey } from './searchParams'

describe('searchParamsKey', () => {
  it('omits blank and whitespace-only fields', () => {
    expect(searchParamsKey({ city: '   ' })).toBe(searchParamsKey({}))
    expect(searchParamsKey({ city: '', area: ' ' })).toBe('{}')
  })
})
