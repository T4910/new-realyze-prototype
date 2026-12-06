import { Resend } from '@convex-dev/resend'
import { components } from '../_generated/api'
import type { MutationCtx } from '../_generated/server'

let resend: Resend | null = null

/** Whether email can be sent: needs RESEND_API_KEY and EMAIL_FROM. */
export const emailConfigured = () => !!process.env.RESEND_API_KEY && !!process.env.EMAIL_FROM

/**
 * Queues one email through the Resend component. Returns false, sending
 * nothing, when email isn't configured, so callers can leave the work pending.
 * `RESEND_TEST_MODE=false` is needed to reach real addresses.
 */
export async function deliverEmail(
  ctx: MutationCtx,
  msg: { to: string; subject: string; html: string; replyTo?: string[] },
) {
  if (!emailConfigured()) return false
  resend ??= new Resend(components.resend, {
    testMode: process.env.RESEND_TEST_MODE !== 'false',
  })
  await resend.sendEmail(ctx, { from: process.env.EMAIL_FROM!, ...msg })
  return true
}

/** The app's public URL for links in emails. */
export const appUrl = () => (process.env.SITE_URL ?? 'http://localhost:3000').replace(/\/+$/, '')

export function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;',
  )
}
