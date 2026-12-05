import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { applyCredit } from './lib/credits'
import { CREDIT_PACKS, WELCOME_CREDITS } from './shared/pricing'
import { newTest, signedIn } from './test.setup'

const SECRET = 'sk_test_webhook'
const PACK = CREDIT_PACKS[0]

beforeEach(() => {
  process.env.PAYSTACK_SECRET_KEY = SECRET
})
afterEach(() => {
  delete process.env.PAYSTACK_SECRET_KEY
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

type T = ReturnType<typeof newTest>

const sign = (body: string, secret = SECRET) =>
  createHmac('sha512', secret).update(body).digest('hex')

function chargeSuccess(reference: string, amount = PACK.priceKobo) {
  return JSON.stringify({
    event: 'charge.success',
    data: {
      reference,
      amount,
      status: 'success',
      authorization: {
        authorization_code: 'AUTH_abc',
        last4: '4081',
        brand: 'visa',
        reusable: true,
      },
    },
  })
}

const webhook = (t: T, body: string, signature = sign(body)) =>
  t.fetch('/paystack/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-paystack-signature': signature },
    body,
  })

async function pendingPurchase(t: T) {
  const { userId, as } = await signedIn(t)
  const reference = 'rz_p_test1'
  await t.mutation(internal.payments.createPending, {
    userId,
    packId: PACK.id,
    reference,
    kind: 'purchase',
  })
  return { userId, as, reference }
}

const balance = (t: T, userId: Id<'users'>) =>
  t.run(async (ctx) => (await ctx.db.get(userId))!.credits)
const payment = (t: T, reference: string) =>
  t.run((ctx) =>
    ctx.db
      .query('payments')
      .withIndex('by_reference', (q) => q.eq('reference', reference))
      .unique(),
  )

describe('Paystack webhook', () => {
  it('rejects a bad signature with 401 and changes nothing', async () => {
    const t = newTest()
    const { userId, reference } = await pendingPurchase(t)
    const body = chargeSuccess(reference)

    expect((await webhook(t, body, sign(body, 'wrong-secret'))).status).toBe(401)
    expect((await webhook(t, body, '')).status).toBe(401)
    // A body changed after signing fails too.
    expect((await webhook(t, chargeSuccess(reference, 1), sign(body))).status).toBe(401)

    expect(await balance(t, userId)).toBe(WELCOME_CREDITS)
    expect((await payment(t, reference))?.status).toBe('pending')
  })

  it('credits the same charge.success once, however often it arrives', async () => {
    const t = newTest()
    const { userId, reference } = await pendingPurchase(t)
    const body = chargeSuccess(reference)

    expect((await webhook(t, body)).status).toBe(200)
    expect((await webhook(t, body)).status).toBe(200)
    expect(await balance(t, userId)).toBe(WELCOME_CREDITS + PACK.credits)
    const purchases = await t.run((ctx) =>
      ctx.db
        .query('creditLedger')
        .withIndex('by_user_kind', (q) => q.eq('userId', userId).eq('kind', 'purchase'))
        .collect(),
    )
    expect(purchases).toHaveLength(1)
    expect(purchases[0].refId).toBe(reference)
    expect(await payment(t, reference)).toMatchObject({ status: 'success' })
    // The reusable card is kept for auto top-up.
    const user = await t.run((ctx) => ctx.db.get(userId))
    expect(user?.paystackAuthorization).toMatchObject({
      code: 'AUTH_abc',
      last4: '4081',
      reusable: true,
    })
  })

  it('ignores a charge for less than the pack price, and unknown references', async () => {
    const t = newTest()
    const { userId, reference } = await pendingPurchase(t)
    expect((await webhook(t, chargeSuccess(reference, 100))).status).toBe(200)
    expect((await webhook(t, chargeSuccess('rz_p_unknown'))).status).toBe(200)
    expect(await balance(t, userId)).toBe(WELCOME_CREDITS)
    expect((await payment(t, reference))?.status).toBe('failed')
  })

  it('answers 501 when payments are not configured', async () => {
    delete process.env.PAYSTACK_SECRET_KEY
    const t = newTest()
    const body = chargeSuccess('x')
    expect((await webhook(t, body)).status).toBe(501)
  })
})

describe('auto top-up', () => {
  async function withCard(t: T, enabled: boolean) {
    const { userId, as } = await signedIn(t)
    await t.run((ctx) =>
      ctx.db.patch(userId, {
        paystackAuthorization: {
          code: 'AUTH_abc',
          email: 'a@x.com',
          last4: '4081',
          brand: 'visa',
          reusable: true,
        },
      }),
    )
    await as.mutation(api.payments.setAutoTopup, { enabled, packId: PACK.id, threshold: 100 })
    return { userId, as }
  }

  const scheduled = (t: T) =>
    t.run(async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect()).map((f) => f.name),
    )

  it('is scheduled when a debit takes the balance below the threshold', async () => {
    const t = newTest()
    const { userId } = await withCard(t, true)
    // 2.00 → 1.50: still above 1.00, nothing happens.
    await t.run((ctx) => applyCredit(ctx, userId, -50, 'chat', 'chat'))
    expect(await scheduled(t)).toEqual([])
    // 1.50 → 0.50: below the threshold.
    await t.run((ctx) => applyCredit(ctx, userId, -100, 'chat', 'chat'))
    expect(await scheduled(t)).toEqual(['payments:chargeAutoTopup'])
    // Another debit while that top-up is pending doesn't start a second one.
    await t.run((ctx) => applyCredit(ctx, userId, -10, 'refresh', 'refresh'))
    expect(await scheduled(t)).toHaveLength(1)
    const pending = await t.run((ctx) => ctx.db.query('payments').collect())
    expect(pending).toMatchObject([{ kind: 'auto_topup', status: 'pending', packId: PACK.id }])
  })

  it('is not scheduled when auto top-up is off', async () => {
    const t = newTest()
    const { userId } = await withCard(t, false)
    await t.run((ctx) => applyCredit(ctx, userId, -150, 'chat', 'chat'))
    expect(await scheduled(t)).toEqual([])
    expect(await t.run((ctx) => ctx.db.query('payments').collect())).toEqual([])
  })

  it('charges the saved card and credits once, even when the webhook follows', async () => {
    vi.useFakeTimers()
    const t = newTest()
    const { userId } = await withCard(t, true)
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const { reference, amount } = JSON.parse(init.body as string)
      return new Response(
        JSON.stringify({ status: true, data: { status: 'success', amount, reference } }),
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    await t.run((ctx) => applyCredit(ctx, userId, -150, 'chat', 'chat'))
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(fetchMock.mock.calls[0][0]).toContain('/transaction/charge_authorization')
    expect(await balance(t, userId)).toBe(WELCOME_CREDITS - 150 + PACK.credits)

    const [p] = await t.run((ctx) => ctx.db.query('payments').collect())
    expect((await webhook(t, chargeSuccess(p.reference))).status).toBe(200)
    expect(await balance(t, userId)).toBe(WELCOME_CREDITS - 150 + PACK.credits)
  })

  it('newer checkout attempts do not hide a pending top-up', async () => {
    const t = newTest()
    const { userId } = await withCard(t, true)
    await t.run((ctx) => applyCredit(ctx, userId, -150, 'chat', 'chat'))
    await t.run(async (ctx) => {
      for (let i = 0; i < 6; i++) {
        await ctx.db.insert('payments', {
          userId,
          reference: `rz_p_later${i}`,
          packId: PACK.id,
          credits: PACK.credits,
          amountKobo: PACK.priceKobo,
          kind: 'purchase',
          status: 'pending',
        })
      }
    })
    await t.run((ctx) => applyCredit(ctx, userId, -10, 'chat', 'chat'))
    expect(await scheduled(t)).toEqual(['payments:chargeAutoTopup'])
  })

  it('does not charge a queued top-up once the user switches it off', async () => {
    vi.useFakeTimers()
    const t = newTest()
    const { userId, as } = await withCard(t, true)
    const fetchMock = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)
    await t.run((ctx) => applyCredit(ctx, userId, -150, 'chat', 'chat'))
    await as.mutation(api.payments.setAutoTopup, {
      enabled: false,
      packId: PACK.id,
      threshold: 100,
    })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(fetchMock).not.toHaveBeenCalled()
    const [p] = await t.run((ctx) => ctx.db.query('payments').collect())
    expect(p).toMatchObject({ kind: 'auto_topup', status: 'failed' })
  })

  it('needs a saved card to turn on', async () => {
    const t = newTest()
    const { as } = await signedIn(t)
    await expect(
      as.mutation(api.payments.setAutoTopup, { enabled: true, packId: PACK.id, threshold: 100 }),
    ).rejects.toThrow('Buy a pack')
  })
})

describe('initializePayment', () => {
  it('records a pending payment and returns the checkout URL', async () => {
    const t = newTest()
    const { as, userId } = await signedIn(t)
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            status: true,
            data: { authorization_url: 'https://checkout.paystack.com/x' },
          }),
        ),
    )
    vi.stubGlobal('fetch', fetchMock)
    const res = await as.action(api.payments.initializePayment, { packId: PACK.id })
    expect(res).toEqual({ authorizationUrl: 'https://checkout.paystack.com/x' })
    const sentBody = JSON.parse(
      (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string,
    )
    expect(sentBody).toMatchObject({ amount: PACK.priceKobo, email: 'auth-1@example.com' })
    const rows = await t.run((ctx) => ctx.db.query('payments').collect())
    expect(rows).toMatchObject([
      {
        userId,
        status: 'pending',
        kind: 'purchase',
        reference: sentBody.reference,
        authorizationUrl: 'https://checkout.paystack.com/x',
      },
    ])
  })
})

describe('initializePayment without Paystack', () => {
  it('fails clearly and records nothing', async () => {
    delete process.env.PAYSTACK_SECRET_KEY
    const t = newTest()
    const { as } = await signedIn(t)
    await expect(as.action(api.payments.initializePayment, { packId: PACK.id })).rejects.toThrow(
      'NOT_CONFIGURED',
    )
    expect(await t.run((ctx) => ctx.db.query('payments').collect())).toEqual([])
  })
})
