import { afterEach, describe, expect, it } from 'vite-plus/test'
import { newTest } from './test.setup'

const saved = process.env.BETTER_AUTH_SECRET
afterEach(() => {
  if (saved === undefined) delete process.env.BETTER_AUTH_SECRET
  else process.env.BETTER_AUTH_SECRET = saved
})

describe('http router without auth configuration', () => {
  it('imports without constructing Better Auth', async () => {
    delete process.env.BETTER_AUTH_SECRET
    await expect(import('./http')).resolves.toHaveProperty('default')
  })

  it('reports the missing secret on an auth request', async () => {
    delete process.env.BETTER_AUTH_SECRET
    const t = newTest()
    const res = await t.fetch('/api/auth/get-session', { method: 'GET' }).catch((e: Error) => e)
    const message = res instanceof Error ? res.message : await res.text()
    expect(message).toContain('BETTER_AUTH_SECRET')
  })
})
