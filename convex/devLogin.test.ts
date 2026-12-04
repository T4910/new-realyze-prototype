import { describe, expect, it } from 'vite-plus/test'
import { isDevPasswordLoginAllowed } from './lib/devLogin'

describe('isDevPasswordLoginAllowed', () => {
  it('needs the flag and a localhost SITE_URL', () => {
    expect(
      isDevPasswordLoginAllowed({ DEV_PASSWORD_LOGIN: 'true', SITE_URL: 'http://localhost:3000' }),
    ).toBe(true)
    expect(
      isDevPasswordLoginAllowed({ DEV_PASSWORD_LOGIN: 'true', SITE_URL: 'http://127.0.0.1:3000' }),
    ).toBe(true)
  })

  it('stays off in production even when the flag is inherited', () => {
    expect(
      isDevPasswordLoginAllowed({ DEV_PASSWORD_LOGIN: 'true', SITE_URL: 'https://realyze.app' }),
    ).toBe(false)
    expect(isDevPasswordLoginAllowed({ DEV_PASSWORD_LOGIN: 'true' })).toBe(false)
    expect(
      isDevPasswordLoginAllowed({ DEV_PASSWORD_LOGIN: 'false', SITE_URL: 'http://localhost:3000' }),
    ).toBe(false)
    expect(isDevPasswordLoginAllowed({ SITE_URL: 'http://localhost:3000' })).toBe(false)
  })
})
