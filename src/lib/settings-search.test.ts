import { describe, expect, it } from 'vite-plus/test'
import { validateAppSearch } from './settings-search'

describe('validateAppSearch', () => {
  it('accepts known settings tabs and drops anything else', () => {
    expect(validateAppSearch({ settings: 'credits' })).toEqual({ settings: 'credits' })
    expect(validateAppSearch({ settings: 'nope' })).toEqual({})
    expect(validateAppSearch({})).toEqual({})
  })
})
