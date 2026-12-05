import { ConvexError, v } from 'convex/values'
import { internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import {
  action,
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
} from './_generated/server'
import type { QueryCtx } from './_generated/server'
import { getViewer, requireUser } from './lib/auth'
import { applyCredit } from './lib/credits'
import { appUrl } from './lib/email'
import { paystackPost, paystackSecret } from './lib/paystack'
import type { PaystackAuthorization } from './lib/paystack'
import { newReference } from './lib/autoTopup'
import { CREDIT_UNITS, findPack } from './shared/pricing'

/** Auto top-up thresholds users can pick, in credit units: 0.5 to 50 credits. */
const MIN_THRESHOLD = CREDIT_UNITS / 2
const MAX_THRESHOLD = 50 * CREDIT_UNITS

const vAuthorization = v.object({
  authorization_code: v.string(),
  last4: v.string(),
  brand: v.string(),
  reusable: v.boolean(),
})

export const viewerForPayment = internalQuery({
  args: {},
  handler: async (ctx) => {
    const user = await getViewer(ctx)
    return user ? { _id: user._id, email: user.email } : null
  },
})

export const createPending = internalMutation({
  args: {
    userId: v.id('users'),
    packId: v.string(),
    reference: v.string(),
    kind: v.union(v.literal('purchase'), v.literal('auto_topup')),
  },
  handler: async (ctx, { userId, packId, reference, kind }) => {
    const pack = findPack(packId)
    if (!pack) throw new ConvexError({ code: 'BAD_REQUEST', message: 'Unknown credit pack' })
    return await ctx.db.insert('payments', {
      userId,
      reference,
      packId,
      credits: pack.credits,
      amountKobo: pack.priceKobo,
      kind,
      status: 'pending',
    })
  },
})

export const setAuthorizationUrl = internalMutation({
  args: { paymentId: v.id('payments'), url: v.string() },
  handler: (ctx, { paymentId, url }) => ctx.db.patch(paymentId, { authorizationUrl: url }),
})

export const markFailed = internalMutation({
  args: { reference: v.string() },
  handler: async (ctx, { reference }) => {
    const p = await byReference(ctx, reference)
    if (p && p.status === 'pending') await ctx.db.patch(p._id, { status: 'failed' })
  },
})

async function byReference(ctx: Pick<QueryCtx, 'db'>, reference: string) {
  return await ctx.db
    .query('payments')
    .withIndex('by_reference', (q) => q.eq('reference', reference))
    .unique()
}

/**
 * Starts a card payment for a credit pack: records a pending payment, asks
 * Paystack for a checkout page, and returns its URL. The credits arrive with
 * the `charge.success` webhook.
 */
export const initializePayment = action({
  args: { packId: v.string() },
  handler: async (ctx, { packId }): Promise<{ authorizationUrl: string }> => {
    const user = await ctx.runQuery(internal.payments.viewerForPayment, {})
    if (!user) throw new ConvexError({ code: 'UNAUTHENTICATED', message: 'Sign in required' })
    const pack = findPack(packId)
    if (!pack) throw new ConvexError({ code: 'BAD_REQUEST', message: 'Unknown credit pack' })
    // Before recording anything, so a missing key leaves no stray pending payment.
    paystackSecret()
    const reference = newReference('purchase')
    const paymentId: Id<'payments'> = await ctx.runMutation(internal.payments.createPending, {
      userId: user._id,
      packId,
      reference,
      kind: 'purchase',
    })
    const res = await paystackPost<{ authorization_url: string }>('/transaction/initialize', {
      email: user.email,
      amount: pack.priceKobo,
      currency: 'NGN',
      reference,
      callback_url: `${appUrl()}/dashboard?settings=buy`,
      metadata: { packId, kind: 'purchase' },
    })
    if (!res.ok) {
      await ctx.runMutation(internal.payments.markFailed, { reference })
      throw new ConvexError({
        code: 'PAYMENT_FAILED',
        message: 'Could not start the payment. Try again.',
      })
    }
    await ctx.runMutation(internal.payments.setAuthorizationUrl, {
      paymentId,
      url: res.data.authorization_url,
    })
    return { authorizationUrl: res.data.authorization_url }
  },
})

export type ChargeOutcome = 'credited' | 'duplicate' | 'unknown_reference' | 'amount_mismatch'

/**
 * Credits a successful charge exactly once, keyed by its reference, and saves
 * a reusable card for auto top-up. Called by the webhook and by auto top-up.
 */
export const applyChargeSuccess = internalMutation({
  args: {
    reference: v.string(),
    amountKobo: v.number(),
    authorization: v.optional(vAuthorization),
  },
  handler: async (ctx, { reference, amountKobo, authorization }): Promise<ChargeOutcome> => {
    const payment = await byReference(ctx, reference)
    if (!payment) return 'unknown_reference'
    if (payment.status === 'success') return 'duplicate'
    if (amountKobo < payment.amountKobo) {
      await ctx.db.patch(payment._id, { status: 'failed' })
      return 'amount_mismatch'
    }
    const pack = findPack(payment.packId)
    await applyCredit(
      ctx,
      payment.userId,
      payment.credits,
      payment.kind,
      `${payment.kind === 'auto_topup' ? 'Auto top-up' : 'Purchase'}: ${pack?.label ?? payment.packId}`,
      reference,
    )
    await ctx.db.patch(payment._id, { status: 'success', paidAt: Date.now() })
    if (authorization?.reusable) {
      const user = await ctx.db.get(payment.userId)
      if (user && !user.deletedAt) {
        await ctx.db.patch(user._id, {
          paystackAuthorization: {
            code: authorization.authorization_code,
            email: user.email,
            last4: authorization.last4,
            brand: authorization.brand,
            reusable: true,
          },
        })
      }
    }
    return 'credited'
  },
})

export const autoTopupDetails = internalQuery({
  args: { reference: v.string() },
  handler: async (ctx, { reference }) => {
    const payment = await byReference(ctx, reference)
    if (!payment || payment.status !== 'pending') return null
    const user = await ctx.db.get(payment.userId)
    const card = user?.paystackAuthorization
    if (!user || user.deletedAt || !card?.reusable || !findPack(payment.packId)) return null
    // Switched off since the top-up was queued: the user no longer agrees to the charge.
    if (payment.kind === 'auto_topup' && !user.autoTopup?.enabled) return null
    return { email: card.email, code: card.code, amountKobo: payment.amountKobo }
  },
})

/** Charges the saved card for an auto top-up. The credits come from the charge result (and the webhook, idempotently). */
export const chargeAutoTopup = internalAction({
  args: { reference: v.string() },
  handler: async (ctx, { reference }): Promise<void> => {
    const details = await ctx.runQuery(internal.payments.autoTopupDetails, { reference })
    if (!details) {
      await ctx.runMutation(internal.payments.markFailed, { reference })
      return
    }
    let res
    try {
      res = await paystackPost<{
        status: string
        amount: number
        authorization?: PaystackAuthorization
      }>('/transaction/charge_authorization', {
        authorization_code: details.code,
        email: details.email,
        amount: details.amountKobo,
        reference,
      })
    } catch {
      res = { ok: false as const, message: 'not configured' }
    }
    if (res.ok && res.data.status === 'success') {
      await ctx.runMutation(internal.payments.applyChargeSuccess, {
        reference,
        amountKobo: res.data.amount,
      })
    } else if (!res.ok || res.data.status === 'failed') {
      await ctx.runMutation(internal.payments.markFailed, { reference })
    }
    // Other statuses (e.g. send_otp) wait for the webhook.
  },
})

/** Turns auto top-up on or off and sets the pack and threshold. */
export const setAutoTopup = mutation({
  args: { enabled: v.boolean(), packId: v.string(), threshold: v.number() },
  handler: async (ctx, { enabled, packId, threshold }) => {
    const user = await requireUser(ctx)
    if (!findPack(packId))
      throw new ConvexError({ code: 'BAD_REQUEST', message: 'Unknown credit pack' })
    if (!Number.isInteger(threshold) || threshold < MIN_THRESHOLD || threshold > MAX_THRESHOLD) {
      throw new ConvexError({
        code: 'BAD_REQUEST',
        message: 'Pick a threshold between 0.5 and 50 credits',
      })
    }
    if (enabled && !user.paystackAuthorization?.reusable) {
      throw new ConvexError({
        code: 'NO_SAVED_CARD',
        message: 'Buy a pack with a card first; auto top-up charges that card.',
      })
    }
    await ctx.db.patch(user._id, { autoTopup: { enabled, packId, threshold } })
  },
})

/** Forgets the saved card, which also turns auto top-up off. */
export const removeSavedCard = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx)
    await ctx.db.patch(user._id, {
      paystackAuthorization: undefined,
      autoTopup: user.autoTopup ? { ...user.autoTopup, enabled: false } : undefined,
    })
  },
})

/** The viewer's payments, newest first. */
export const receipts = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx)
    const rows = await ctx.db
      .query('payments')
      .withIndex('by_user', (q) => q.eq('userId', user._id))
      .order('desc')
      .take(50)
    return rows
      .filter((p) => p.status !== 'pending' || p.kind === 'purchase')
      .map((p) => ({
        _id: p._id,
        at: p.paidAt ?? p._creationTime,
        reference: p.reference,
        label: findPack(p.packId)?.label ?? p.packId,
        credits: p.credits,
        amountKobo: p.amountKobo,
        kind: p.kind,
        status: p.status,
      }))
  },
})
