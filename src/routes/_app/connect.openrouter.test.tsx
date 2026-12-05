// @vitest-environment happy-dom
/**
 * The page OpenRouter sends the user back to: it exchanges the code once, even
 * under Strict Mode, then goes to Providers; a refusal or a broken link says so.
 */
import { StrictMode } from 'react'
import type { ComponentType } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { ConvexError } from 'convex/values'

const page = vi.hoisted(() => ({
  search: {} as { code?: string; state?: string },
  finish: vi.fn<(args: { code: string; state: string }) => Promise<unknown>>(),
  navigate: vi.fn(),
}))

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  // The router plugin turns `component` into a lazily loaded split chunk.
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  createFileRoute: () => (options: { component: ComponentType }) => ({
    ...options,
    useSearch: () => page.search,
  }),
  useNavigate: () => page.navigate,
  Link: ({ children }: { children: React.ReactNode }) => <a href="/dashboard">{children}</a>,
}))
vi.mock('convex/react', () => ({ useAction: () => page.finish }))

const { Route } = await import('./connect.openrouter')
const Page = (Route as unknown as { component: ComponentType & { preload: () => Promise<void> } })
  .component
// Load the split chunk up front, so a render never waits on it.
await Page.preload()

function show() {
  render(
    <StrictMode>
      <Page />
    </StrictMode>,
  )
}

beforeEach(() => {
  page.search = { code: 'c0de', state: 'st4te' }
  page.finish.mockReset()
  page.navigate.mockReset()
})
afterEach(cleanup)

describe('OpenRouter return page', () => {
  it('exchanges the code once, with its state, then opens Providers', async () => {
    page.finish.mockResolvedValue(null)
    show()
    await waitFor(() => expect(page.navigate).toHaveBeenCalled())
    expect(page.finish.mock.calls).toEqual([[{ code: 'c0de', state: 'st4te' }]])
    expect(page.navigate).toHaveBeenCalledWith({
      to: '/dashboard',
      search: { settings: 'providers' },
      replace: true,
    })
  })

  it('shows why a refused exchange failed and stays put', async () => {
    page.finish.mockRejectedValue(
      new ConvexError({ code: 'BAD_STATE', message: 'This sign-in link has expired.' }),
    )
    show()
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      expect.stringContaining('This sign-in link has expired.'),
    )
    expect(page.navigate).not.toHaveBeenCalled()
  })

  it('a link without its state exchanges nothing', () => {
    page.search = { code: 'c0de' }
    show()
    expect(screen.getByRole('alert').textContent).toContain('This sign-in link is incomplete.')
    expect(page.finish).not.toHaveBeenCalled()
  })
})
