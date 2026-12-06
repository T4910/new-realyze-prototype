import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { api } from './_generated/api'
import { FEEDBACK_EMAIL, FEEDBACK_PER_WEEK, FEEDBACK_WINDOW_MS } from './shared/feedback'
import { newTest, signedIn } from './test.setup'

type Email = { to: string; subject: string; html: string; replyTo?: string[] }
const sent: Email[] = []
vi.mock('./lib/email', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./lib/email')>()),
  deliverEmail: vi.fn(async (_ctx: unknown, msg: Email) => {
    sent.push(msg)
    return true
  }),
}))

afterEach(() => {
  sent.length = 0
})

describe('feedback', () => {
  it('is stored and emailed to the maintainer, with the user as reply-to', async () => {
    const t = newTest()
    const { as } = await signedIn(t)
    expect(
      await as.mutation(api.feedback.send, { message: ' The <map> is wrong ', page: '/c/new' }),
    ).toEqual({ emailed: true })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ to: FEEDBACK_EMAIL, replyTo: ['auth-1@example.com'] })
    // The user's text is escaped, not run as HTML.
    expect(sent[0].html).toContain('The &lt;map&gt; is wrong')
    const rows = await t.run((ctx) => ctx.db.query('feedback').collect())
    expect(rows).toMatchObject([{ message: 'The <map> is wrong', page: '/c/new', emailed: true }])
  })

  it('refuses an empty message', async () => {
    const { as } = await signedIn(newTest())
    await expect(as.mutation(api.feedback.send, { message: '   ' })).rejects.toThrow(
      'Write something first.',
    )
    expect(sent).toHaveLength(0)
  })

  it(`allows ${FEEDBACK_PER_WEEK} messages in any 7 days, then points to email`, async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const start = Date.now()
    const { as } = await signedIn(newTest())
    for (let i = 0; i < FEEDBACK_PER_WEEK; i++) {
      await as.mutation(api.feedback.send, { message: `note ${i}` })
      vi.setSystemTime(Date.now() + 1000)
    }
    expect(await as.query(api.feedback.allowance, {})).toEqual({
      remaining: 0,
      nextAt: start + FEEDBACK_WINDOW_MS,
    })
    await expect(as.mutation(api.feedback.send, { message: 'one more' })).rejects.toThrow(
      `Email ${FEEDBACK_EMAIL} directly instead.`,
    )
    expect(sent).toHaveLength(FEEDBACK_PER_WEEK)

    // A week after the first message, one slot frees up.
    vi.setSystemTime(start + FEEDBACK_WINDOW_MS + 1)
    expect(await as.query(api.feedback.allowance, {})).toMatchObject({ remaining: 1 })
    await as.mutation(api.feedback.send, { message: 'next week' })
    vi.useRealTimers()
  })

  it('needs a signed-in user', async () => {
    await expect(newTest().mutation(api.feedback.send, { message: 'hi' })).rejects.toThrow(
      'Sign in required',
    )
  })
})
