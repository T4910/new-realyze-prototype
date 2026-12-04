import { internal } from './_generated/api'
import { httpAction } from './_generated/server'
import { signBody } from './lib/paystack'
import { timingSafeEqual } from './lib/serverSecret'

/** Largest webhook body accepted; Paystack events are a few KB. */
const MAX_BODY_BYTES = 256 * 1024

type ChargeEvent = {
  event?: string
  data?: {
    reference?: string
    amount?: number
    status?: string
    authorization?: {
      authorization_code?: string
      last4?: string
      brand?: string
      reusable?: boolean
    }
  }
}

/**
 * Paystack webhook. Verifies `x-paystack-signature` (HMAC-SHA512 of the raw
 * body with our secret key) before reading anything, then credits a
 * `charge.success` once by its reference. Always answers 200 to a verified
 * event so Paystack doesn't retry ones we deliberately ignore.
 */
export const paystackWebhook = httpAction(async (ctx, req) => {
  const secret = process.env.PAYSTACK_SECRET_KEY
  if (!secret) return new Response('Payments not configured', { status: 501 })
  const body = await req.text()
  if (body.length > MAX_BODY_BYTES) return new Response('Too large', { status: 413 })
  const given = req.headers.get('x-paystack-signature') ?? ''
  if (!timingSafeEqual(given.toLowerCase(), await signBody(secret, body))) {
    return new Response('Invalid signature', { status: 401 })
  }

  let event: ChargeEvent
  try {
    event = JSON.parse(body) as ChargeEvent
  } catch {
    return new Response('Bad JSON', { status: 400 })
  }
  const data = event.data
  if (event.event === 'charge.success' && data?.reference && typeof data.amount === 'number') {
    const a = data.authorization
    await ctx.runMutation(internal.payments.applyChargeSuccess, {
      reference: data.reference,
      amountKobo: data.amount,
      authorization:
        a?.authorization_code && a.last4 && a.brand
          ? {
              authorization_code: a.authorization_code,
              last4: a.last4,
              brand: a.brand,
              reusable: a.reusable === true,
            }
          : undefined,
    })
  }
  return new Response(null, { status: 200 })
})
