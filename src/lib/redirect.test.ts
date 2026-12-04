import { describe, expect, it } from 'vite-plus/test'
import { safeRedirectPath } from './redirect'

describe('safeRedirectPath', () => {
  it.each([
    ['/c/new', '/c/new'],
    ['/dashboard?settings=credits#x', '/dashboard?settings=credits#x'],
    ['/listings/abc', '/listings/abc'],
  ])('keeps same-site path %s', (input, expected) => {
    expect(safeRedirectPath(input)).toBe(expected)
  })

  it.each([
    '//evil.com',
    '/\\evil.com',
    'https://evil.com',
    'evil.com',
    '',
    undefined,
    42,
    '/\t/evil.com',
  ])('rejects %s', (input) => {
    expect(safeRedirectPath(input)).toBeUndefined()
  })
})
