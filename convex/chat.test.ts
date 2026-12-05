import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import { api } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { newTest, signedIn } from './test.setup'

const secret = 'test-server-secret'
beforeEach(() => {
  process.env.CHAT_SERVER_SECRET = secret
})
afterEach(() => {
  delete process.env.CHAT_SERVER_SECRET
})

const uiMessage = (text: string) => ({
  id: 'm1',
  role: 'user',
  parts: [{ type: 'text', content: text }],
})

async function setup(credits?: number) {
  const t = newTest()
  const user = await signedIn(t)
  if (credits !== undefined) await t.run((ctx) => ctx.db.patch(user.userId, { credits }))
  const conversationId = await user.as.mutation(api.chat.createConversation, {
    firstMessage: '3 bed flat in Lekki',
  })
  return { t, ...user, conversationId }
}

function turn(conversationId: Id<'conversations'>, text = '3 bed flat in Lekki') {
  return { secret, conversationId, text, uiMessage: uiMessage(text) }
}

async function chatLedger(t: ReturnType<typeof newTest>) {
  return t.run(async (ctx) =>
    (await ctx.db.query('creditLedger').collect()).filter((r) => r.kind !== 'welcome'),
  )
}

describe('beginTurn', () => {
  it('charges exactly 0.5 credits with one ledger row', async () => {
    const { t, as, userId, conversationId } = await setup()
    const res = await as.mutation(api.chat.beginTurn, turn(conversationId))
    expect(res.balance).toBe(150)
    const ledger = await chatLedger(t)
    expect(ledger).toHaveLength(1)
    expect(ledger[0]).toMatchObject({ kind: 'chat', delta: -50, balanceAfter: 150, userId })
    await t.run(async (ctx) => {
      expect((await ctx.db.get(userId))?.credits).toBe(150)
      const message = await ctx.db.get(res.messageId)
      expect(message).toMatchObject({ role: 'user', chargeId: ledger[0]._id })
    })
  })

  it('refuses when the balance is below 0.5 and stores nothing', async () => {
    const { t, as, userId, conversationId } = await setup(40)
    await expect(as.mutation(api.chat.beginTurn, turn(conversationId))).rejects.toThrow(
      'Not enough credits',
    )
    expect(await chatLedger(t)).toHaveLength(0)
    await t.run(async (ctx) => {
      expect((await ctx.db.get(userId))?.credits).toBe(40)
      expect(await ctx.db.query('messages').collect()).toHaveLength(0)
    })
  })

  it('allows a turn that takes the balance to exactly zero', async () => {
    const { as, conversationId } = await setup(50)
    const res = await as.mutation(api.chat.beginTurn, turn(conversationId))
    expect(res.balance).toBe(0)
  })

  it('refuses callers without the server secret', async () => {
    const { t, as, conversationId } = await setup()
    await expect(
      as.mutation(api.chat.beginTurn, { ...turn(conversationId), secret: 'guess' }),
    ).rejects.toThrow('Not allowed')
    expect(await chatLedger(t)).toHaveLength(0)
  })

  it("refuses another user's conversation", async () => {
    const { t, conversationId } = await setup()
    const other = await signedIn(t, 'auth-2')
    await expect(other.as.mutation(api.chat.beginTurn, turn(conversationId))).rejects.toThrow(
      'Conversation not found',
    )
  })
})

describe('finishTurn and refundTurn', () => {
  it('stores the reply with its listing IDs', async () => {
    const { as, conversationId } = await setup()
    await as.mutation(api.chat.beginTurn, turn(conversationId))
    await as.mutation(api.chat.finishTurn, {
      secret,
      conversationId,
      uiMessage: { id: 'a1', role: 'assistant', parts: [{ type: 'text', content: 'Found none' }] },
      text: 'Found none',
      listingIds: [],
      searchSummary: { fromIndex: 0, liveSites: [{ site: 'propertypro.ng', count: 0, ok: true }] },
    })
    const history = await as.query(api.chat.messages, { conversationId })
    expect(history.map((m) => m.role)).toEqual(['user', 'assistant'])
    expect(history[1].searchSummary?.liveSites).toHaveLength(1)
  })

  it('refunds a failed turn once, keeping its message as unanswered', async () => {
    const { t, as, userId, conversationId } = await setup()
    const { messageId } = await as.mutation(api.chat.beginTurn, turn(conversationId))
    expect(await as.mutation(api.chat.refundTurn, { secret, messageId })).toBe(200)
    expect(await as.mutation(api.chat.refundTurn, { secret, messageId })).toBeNull()
    const ledger = await chatLedger(t)
    expect(ledger.map((r) => [r.kind, r.delta])).toEqual([
      ['chat', -50],
      ['refund', 50],
    ])
    const user = await t.run((ctx) => ctx.db.get(userId))
    expect(user?.credits).toBe(200)
    expect(await as.query(api.chat.messages, { conversationId })).toMatchObject([
      { role: 'user', unanswered: true },
    ])
  })

  it('hides a failed message once it was sent again', async () => {
    const { as, conversationId } = await setup()
    const { messageId } = await as.mutation(api.chat.beginTurn, turn(conversationId))
    await as.mutation(api.chat.refundTurn, { secret, messageId })
    await as.mutation(api.chat.beginTurn, turn(conversationId))
    const history = await as.query(api.chat.messages, { conversationId })
    expect(history.map((m) => m.unanswered)).toEqual([false])
  })
})

describe('createConversation', () => {
  it('keeps the first message in full, for a send that failed before it was saved', async () => {
    const { as } = await setup()
    const long = `Flats in Lekki ${'with parking '.repeat(10)}`
    const conversationId = await as.mutation(api.chat.createConversation, { firstMessage: long })
    const convo = await as.query(api.conversations.get, { conversationId })
    expect(convo?.firstMessage).toBe(long)
    expect(convo?.title.length).toBeLessThan(long.length)
  })
})
