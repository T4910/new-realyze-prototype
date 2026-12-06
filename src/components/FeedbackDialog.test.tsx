// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ConvexError } from 'convex/values'

const send = vi.fn()
vi.mock('convex/react', () => ({ useMutation: () => send }))
vi.mock('@tanstack/react-router', () => ({ useLocation: () => ({ pathname: '/dashboard' }) }))

// happy-dom's dialogs don't open as modals; these stand in.
Object.assign(HTMLDialogElement.prototype, {
  showModal(this: HTMLDialogElement) {
    this.open = true
  },
  close(this: HTMLDialogElement) {
    this.open = false
  },
})

const { FeedbackDialog } = await import('./FeedbackDialog')

afterEach(() => {
  cleanup()
  send.mockReset()
})

function write(text: string) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
}

describe('feedback dialog', () => {
  it('sends the message with the current page, then thanks the user', async () => {
    send.mockResolvedValue({ emailed: true })
    render(<FeedbackDialog open onClose={() => {}} />)
    expect(screen.getByRole('link', { name: 'ttaiwo4910@gmail.com' }).getAttribute('href')).toBe(
      'mailto:ttaiwo4910@gmail.com',
    )
    write('Search is slow')
    await screen.findByText(/Your message was sent/)
    expect(send).toHaveBeenCalledWith({ message: 'Search is slow', page: '/dashboard' })
  })

  it('shows why it could not send, and keeps the text', async () => {
    send.mockRejectedValue(new ConvexError({ code: 'RATE_LIMITED', message: 'Try again later.' }))
    render(<FeedbackDialog open onClose={() => {}} />)
    write('Search is slow')
    expect((await screen.findByRole('alert')).textContent).toBe('Try again later.')
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Search is slow')
  })
})
