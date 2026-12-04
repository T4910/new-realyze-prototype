import { ConvexError } from 'convex/values'

const API = 'https://api.paystack.co'

export function paystackSecret() {
  const key = process.env.PAYSTACK_SECRET_KEY
  if (!key) {
    throw new ConvexError({
      code: 'NOT_CONFIGURED',
      message: 'Payments are not set up yet: set PAYSTACK_SECRET_KEY on the Convex deployment',
    })
  }
  return key
}

/** Lower-case hex HMAC-SHA512 of the raw body: what Paystack sends in `x-paystack-signature`. */
export async function signBody(secret: string, body: string) {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-512' },
    false,
    ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(body))
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export type PaystackResult<T> = { ok: true; data: T } | { ok: false; message: string }

/** One Paystack API call. Network and API errors come back as data; a missing key throws NOT_CONFIGURED. */
export async function paystackPost<T>(path: string, body: object): Promise<PaystackResult<T>> {
  const secret = paystackSecret()
  let res: Response
  try {
    res = await fetch(`${API}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    })
  } catch (e) {
    return { ok: false, message: `Paystack unreachable: ${(e as Error).message}` }
  }
  const json = (await res.json().catch(() => null)) as {
    status?: boolean
    message?: string
    data?: T
  } | null
  if (!res.ok || !json?.status || !json.data) {
    return { ok: false, message: json?.message ?? `Paystack error ${res.status}` }
  }
  return { ok: true, data: json.data }
}

/** The card details Paystack returns with a successful charge. */
export type PaystackAuthorization = {
  authorization_code: string
  last4: string
  brand: string
  reusable: boolean
}
