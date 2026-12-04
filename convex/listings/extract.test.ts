import { afterEach, describe, expect, it } from 'vite-plus/test'

const saved = process.env.ANTHROPIC_API_KEY
afterEach(() => {
  if (saved === undefined) delete process.env.ANTHROPIC_API_KEY
  else process.env.ANTHROPIC_API_KEY = saved
})

describe('extraction configuration', () => {
  it('imports without a key and fails clearly when used', async () => {
    delete process.env.ANTHROPIC_API_KEY
    const mod = await import('./extract')
    await expect(mod.extractListing('https://site.ng/1', '# page')).rejects.toThrow(
      'Extraction is not configured: set ANTHROPIC_API_KEY',
    )
    await expect(mod.extractSearchPage('https://site.ng/s', '# page')).rejects.toBeInstanceOf(
      mod.ExtractionNotConfigured,
    )
  })
})
