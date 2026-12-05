import { ConvexError } from 'convex/values'

/**
 * AES-256-GCM for users' provider keys. The master key is 32 random bytes,
 * base64, in `CREDENTIALS_MASTER_KEY` on the Convex deployment, e.g.
 * `openssl rand -base64 32`. Each secret gets a fresh 12-byte IV.
 */

const IV_BYTES = 12

export function credentialsConfigured() {
  return masterKeyBytes() !== null
}

function masterKeyBytes() {
  const raw = process.env.CREDENTIALS_MASTER_KEY
  if (!raw) return null
  try {
    const bytes = fromBase64(raw)
    return bytes.length === 32 ? bytes : null
  } catch {
    return null
  }
}

async function masterKey() {
  const bytes = masterKeyBytes()
  if (!bytes) {
    throw new ConvexError({
      code: 'NOT_CONFIGURED',
      message: 'Saving your own keys is not available right now.',
    })
  }
  return await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

export function toBase64(bytes: Uint8Array) {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}

export function fromBase64(s: string) {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
}

export async function encryptSecret(plaintext: string) {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    await masterKey(),
    new TextEncoder().encode(plaintext),
  )
  return { ciphertext: toBase64(new Uint8Array(data)), iv: toBase64(iv) }
}

export async function decryptSecret(ciphertext: string, iv: string) {
  const data = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(iv) },
    await masterKey(),
    fromBase64(ciphertext),
  )
  return new TextDecoder().decode(data)
}

/** URL-safe base64 without padding, for PKCE. */
export const base64Url = (bytes: Uint8Array) =>
  toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

export async function pkcePair() {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)))
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return { verifier, challenge: base64Url(new Uint8Array(digest)) }
}
