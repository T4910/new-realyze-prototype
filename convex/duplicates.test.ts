import { describe, expect, it, vi } from 'vite-plus/test'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { MAX_GROUP_SIZE, statusFromVotes } from './duplicates'
import { listingData } from './listings/fixtures'
import type { ExtractedListing } from './shared/listing'
import { newTest, signedIn } from './test.setup'

type T = ReturnType<typeof newTest>
const DAY = 24 * 60 * 60 * 1000

async function listing(t: T, url: string, data: Partial<ExtractedListing> = {}) {
  const { listingId } = await t.mutation(internal.listings.store.saveDetail, {
    url,
    data: listingData(data),
  })
  return listingId
}

/** `n` signed-in users; eligible ones are over a day old and have chatted. */
async function voters(t: T, n: number, eligible = true, prefix = 'v') {
  const out = []
  for (let i = 0; i < n; i++) {
    const { userId, as } = await signedIn(t, `${prefix}-${i}`)
    if (eligible) {
      await t.run((ctx) =>
        ctx.db.patch(userId, { createdAt: Date.now() - 2 * DAY, conversationCount: 1 }),
      )
    }
    out.push(as)
  }
  return out
}

async function pairBetween(t: T, a: Id<'listings'>, b: Id<'listings'>) {
  return await t.run(async (ctx) => {
    const [x, y] = a < b ? [a, b] : [b, a]
    const p = await ctx.db
      .query('listingDuplicates')
      .withIndex('by_pair', (q) => q.eq('listingA', x).eq('listingB', y))
      .unique()
    return p!
  })
}

/** Two listings for the same flat on two portals, scored into a suggested pair. */
async function suggestedPair(t: T) {
  const a = await listing(t, 'https://propertypro.ng/property/1')
  const b = await listing(t, 'https://nigeriapropertycentre.com/for-sale/flat-1')
  await t.mutation(internal.duplicates.scoreListing, { listingId: b })
  return { a, b, pair: await pairBetween(t, a, b) }
}

async function castVotes(
  t: T,
  pairId: Id<'listingDuplicates'>,
  yes: number,
  no: number,
  prefix = 'v',
) {
  const users = await voters(t, yes + no, true, prefix)
  for (let i = 0; i < users.length; i++) {
    await users[i].mutation(api.duplicates.vote, { pairId, same: i < yes })
  }
  return users
}

/**
 * `n` eligible voters on a pair saved before running counts (the first
 * `same` said Same), with stored totals that missed most of them and a
 * recount ready to start.
 */
async function bulkLegacyVotes(t: T, pairId: Id<'listingDuplicates'>, n: number, same: number) {
  return await t.run(async (ctx) => {
    const out: Id<'users'>[] = []
    for (let i = 0; i < n; i++) {
      const userId = await ctx.db.insert('users', {
        authId: `bulk-${i}`,
        email: `bulk-${i}@example.com`,
        role: 'user',
        credits: 0,
        createdAt: Date.now() - 2 * DAY,
        conversationCount: 1,
      })
      await ctx.db.insert('duplicateVotes', { pairId, userId, same: i < same, eligible: true })
      out.push(userId)
    }
    await ctx.db.patch(pairId, {
      yes: same,
      no: 0,
      countsVersion: undefined,
      recount: { after: -1, yes: 0, no: 0 },
    })
    return out
  })
}

const status = (t: T, pairId: Id<'listingDuplicates'>) =>
  t.run(async (ctx) => (await ctx.db.get(pairId))!.status)

describe('duplicate suggestions', () => {
  it('scoring a new listing suggests a pair with a near-identical one', async () => {
    const t = newTest()
    const { pair } = await suggestedPair(t)
    expect(pair).toMatchObject({ status: 'suggested', yes: 0, no: 0 })
    expect(pair.score).toBeGreaterThanOrEqual(0.6)
  })

  it('saving a new listing schedules scoring', async () => {
    const t = newTest()
    await listing(t, 'https://propertypro.ng/property/1')
    const names = await t.run(async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect()).map((f) => f.name),
    )
    expect(names).toContain('duplicates:scoreListing')
  })

  it('a change to any image, not just the first, schedules scoring again', async () => {
    const t = newTest()
    const url = 'https://propertypro.ng/property/1'
    await listing(t, url, { images: ['https://img.site.ng/1.jpg', 'https://img.site.ng/2.jpg'] })
    await t.run(async (ctx) => {
      for (const f of await ctx.db.system.query('_scheduled_functions').collect()) {
        await ctx.scheduler.cancel(f._id)
      }
    })
    await listing(t, url, {
      images: ['https://img.site.ng/1.jpg', 'https://img.site.ng/shared.jpg'],
    })
    const pending = await t.run(async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect())
        .filter((f) => f.state.kind === 'pending')
        .map((f) => f.name),
    )
    expect(pending).toContain('duplicates:scoreListing')
  })

  it('a group card and page count and list every source', async () => {
    const t = newTest()
    const seed = await listing(t, 'https://propertypro.ng/property/seed')
    const size = 60
    const ids = await t.run(async (ctx) => {
      const { _id, _creationTime, ...base } = (await ctx.db.get(seed))!
      const groupId = await ctx.db.insert('listingGroups', { size })
      const out: Id<'listings'>[] = []
      for (let i = 0; i < size; i++) {
        out.push(await ctx.db.insert('listings', { ...base, url: `https://g.ng/${i}`, groupId }))
      }
      return out
    })
    const [card] = await t.query(api.listings.queries.cards, { ids: [ids[0]] })
    expect(card.sources).toBe(size)
    const page = await t.query(api.listings.queries.page, { id: ids[0] })
    expect(page!.sources).toHaveLength(size)
  })
})

describe('duplicate voting', () => {
  it('ignores votes from ineligible accounts', async () => {
    const t = newTest()
    const { pair } = await suggestedPair(t)
    const fresh = await voters(t, 25, false, 'new')
    for (const as of fresh) await as.mutation(api.duplicates.vote, { pairId: pair._id, same: true })
    const after = await t.run((ctx) => ctx.db.get(pair._id))
    expect(after).toMatchObject({ status: 'suggested', yes: 0, no: 0 })
  })

  it('a vote saved while the account was too new counts once it qualifies', async () => {
    const t = newTest()
    const { pair } = await suggestedPair(t)
    const { userId, as } = await signedIn(t, 'young')
    await as.mutation(api.duplicates.vote, { pairId: pair._id, same: true })
    expect(await t.run(async (ctx) => (await ctx.db.get(pair._id))!.yes)).toBe(0)

    await t.run((ctx) =>
      ctx.db.patch(userId, { createdAt: Date.now() - 2 * DAY, conversationCount: 1 }),
    )
    // Someone else's vote retallies the pair.
    const [other] = await voters(t, 1, true, 'other')
    await other.mutation(api.duplicates.vote, { pairId: pair._id, same: false })
    expect(await t.run((ctx) => ctx.db.get(pair._id))).toMatchObject({ yes: 1, no: 1 })
  })

  it('20 votes at 75% or more confirm the pair and group the listings', async () => {
    const t = newTest()
    const { a, b, pair } = await suggestedPair(t)
    await castVotes(t, pair._id, 15, 5)
    expect(await status(t, pair._id)).toBe('confirmed')
    const [la, lb] = await t.run((ctx) => Promise.all([ctx.db.get(a), ctx.db.get(b)]))
    expect(la!.groupId).toBeDefined()
    expect(la!.groupId).toBe(lb!.groupId)
  })

  it('20 votes at 70% leave it open', async () => {
    const t = newTest()
    const { pair } = await suggestedPair(t)
    await castVotes(t, pair._id, 14, 6)
    expect(await status(t, pair._id)).toBe('suggested')
  })

  it('changing votes so agreement drops below 60% reopens a confirmed pair', async () => {
    const t = newTest()
    const { a, pair } = await suggestedPair(t)
    const users = await castVotes(t, pair._id, 16, 4)
    expect(await status(t, pair._id)).toBe('confirmed')

    // 16–4 → 13–7 (65%): still confirmed. → 11–9 (55%): reopened.
    for (const as of users.slice(0, 3))
      await as.mutation(api.duplicates.vote, { pairId: pair._id, same: false })
    expect(await status(t, pair._id)).toBe('confirmed')
    for (const as of users.slice(3, 5))
      await as.mutation(api.duplicates.vote, { pairId: pair._id, same: false })
    expect(await status(t, pair._id)).toBe('suggested')
    expect((await t.run((ctx) => ctx.db.get(a)))!.groupId).toBeUndefined()
  })

  it('counts stay exact past thousands of votes, so a big confirmed pair can still reopen', async () => {
    const t = newTest()
    const { pair } = await suggestedPair(t)
    // As if 9,999 eligible votes were already counted: 60.006% agreement.
    await t.run((ctx) =>
      ctx.db.patch(pair._id, { status: 'confirmed', yes: 6000, no: 3999, countsVersion: 2 }),
    )
    const [first, second] = await voters(t, 2, true, 'late')
    await first.mutation(api.duplicates.vote, { pairId: pair._id, same: false })
    expect(await t.run((ctx) => ctx.db.get(pair._id))).toMatchObject({
      status: 'confirmed', // 6000 / 10000 is not below 60%
      yes: 6000,
      no: 4000,
    })
    await second.mutation(api.duplicates.vote, { pairId: pair._id, same: false })
    expect(await t.run((ctx) => ctx.db.get(pair._id))).toMatchObject({
      status: 'suggested',
      no: 4001,
    })
    // Changing a vote moves it between the counts rather than adding one.
    await second.mutation(api.duplicates.vote, { pairId: pair._id, same: true })
    expect(await t.run((ctx) => ctx.db.get(pair._id))).toMatchObject({ yes: 6001, no: 4000 })
  })

  /** A pair saved before running counts: totals that missed some eligible votes. */
  async function legacyPair(
    t: T,
    same: number,
    different: number,
    stored: { yes: number; no: number },
  ) {
    const { pair } = await suggestedPair(t)
    const users = await voters(t, same + different, true, 'old')
    await t.run(async (ctx) => {
      // Vote rows as the old code saved them, without going through `vote`.
      const ids = await Promise.all(
        users.map(
          async (_, i) =>
            (await ctx.db.query('users').collect()).find((u) => u.authId === `old-${i}`)!._id,
        ),
      )
      for (let i = 0; i < ids.length; i++) {
        await ctx.db.insert('duplicateVotes', {
          pairId: pair._id,
          userId: ids[i],
          same: i < same,
          eligible: true,
        })
      }
      await ctx.db.patch(pair._id, { status: 'confirmed', ...stored, countsVersion: undefined })
    })
    return { pairId: pair._id, users }
  }

  it('an older pair is recounted from every vote when it next gets a vote', async () => {
    const t = newTest()
    // 3 Same and 3 Different, but the stored totals missed one Different.
    const { pairId } = await legacyPair(t, 3, 3, { yes: 3, no: 2 })
    vi.useFakeTimers()
    const [late] = await voters(t, 1, true, 'late')
    await late.mutation(api.duplicates.vote, { pairId, same: true })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    vi.useRealTimers()
    expect(await t.run((ctx) => ctx.db.get(pairId))).toMatchObject({
      yes: 4,
      no: 3,
      countsVersion: 2,
    })
  })

  it('changing a vote the old totals missed never makes a count negative', async () => {
    const t = newTest()
    const { pairId, users } = await legacyPair(t, 2, 1, { yes: 2, no: 0 })
    vi.useFakeTimers()
    await users[2].mutation(api.duplicates.vote, { pairId, same: true })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    vi.useRealTimers()
    expect(await t.run((ctx) => ctx.db.get(pairId))).toMatchObject({ yes: 3, no: 0 })
  })

  it('a recount runs in batches, and votes changed while it runs are counted once', async () => {
    const t = newTest()
    const { pair } = await suggestedPair(t)
    const n = 2_500 // more than one recount batch
    const ids = await bulkLegacyVotes(t, pair._id, n, 1500)
    vi.useFakeTimers()
    await t.mutation(internal.duplicates.recountStep, { pairId: pair._id }) // first batch only
    // While it runs: a counted vote flips, a not-yet-counted one flips, and a new one arrives.
    await t
      .withIdentity({ subject: 'bulk-0' })
      .mutation(api.duplicates.vote, { pairId: pair._id, same: false })
    await t
      .withIdentity({ subject: `bulk-${n - 1}` })
      .mutation(api.duplicates.vote, { pairId: pair._id, same: true })
    const [late] = await voters(t, 1, true, 'late')
    await late.mutation(api.duplicates.vote, { pairId: pair._id, same: true })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    vi.useRealTimers()
    expect(ids).toHaveLength(n)
    // Same: 1,500 - 1 + 1 + 1; Different: 1,000 + 1 - 1.
    expect(await t.run((ctx) => ctx.db.get(pair._id))).toMatchObject({
      yes: 1501,
      no: 1000,
      countsVersion: 2,
    })
    expect((await t.run((ctx) => ctx.db.get(pair._id)))!.recount).toBeUndefined()
  })

  it('a vote deleted with its account during a recount is not counted', async () => {
    const t = newTest()
    const { pair } = await suggestedPair(t)
    const n = 2_100
    const ids = await bulkLegacyVotes(t, pair._id, n, 1500)
    vi.useFakeTimers()
    await t.mutation(internal.duplicates.recountStep, { pairId: pair._id }) // counts the first 2,000
    // A counted Same voter and a not-yet-counted Different voter delete their accounts.
    for (const userId of [ids[0], ids[n - 1]]) {
      await t.run((ctx) => ctx.db.patch(userId, { deletedAt: Date.now() }))
      await t.mutation(internal.users.purgeUserData, { userId })
    }
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    vi.useRealTimers()
    expect(await t.run((ctx) => ctx.db.get(pair._id))).toMatchObject({
      yes: 1499,
      no: 599,
      countsVersion: 2,
    })
  })

  it('deleting an account re-decides each pair it voted on in its own transaction', async () => {
    const t = newTest()
    const seed = await listing(t, 'https://propertypro.ng/property/seed')
    const voter = await t.mutation(internal.users.ensureUser, {
      authId: 'leaver',
      email: 'l@x.com',
    })
    // A fully linked group of 6; the voter backed 4 of its confirmed pairs, at 12 to 8.
    const pairIds = await t.run(async (ctx) => {
      const { _id, _creationTime, ...base } = (await ctx.db.get(seed))!
      const groupId = await ctx.db.insert('listingGroups', { size: 6 })
      const ids: Id<'listings'>[] = []
      for (let i = 0; i < 6; i++) {
        ids.push(await ctx.db.insert('listings', { ...base, url: `https://d.ng/${i}`, groupId }))
      }
      const backed: Id<'listingDuplicates'>[] = []
      for (let i = 0; i < 6; i++) {
        for (let j = i + 1; j < 6; j++) {
          const [a, b] = ids[i] < ids[j] ? [ids[i], ids[j]] : [ids[j], ids[i]]
          const mine = backed.length < 4
          const pairId = await ctx.db.insert('listingDuplicates', {
            listingA: a,
            listingB: b,
            score: 0.9,
            reasons: [],
            status: 'confirmed',
            yes: mine ? 12 : 0,
            no: mine ? 8 : 0,
            countsVersion: 2,
          })
          if (mine) {
            await ctx.db.insert('duplicateVotes', {
              pairId,
              userId: voter,
              same: true,
              eligible: true,
            })
            backed.push(pairId)
          }
        }
      }
      await ctx.db.patch(voter, { deletedAt: Date.now() })
      return backed
    })
    vi.useFakeTimers()
    await t.mutation(internal.users.purgeUserData, { userId: voter })
    // The purge only moved the counts; each decision waits for its own call.
    for (const id of pairIds) {
      expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({
        yes: 11,
        no: 8,
        status: 'confirmed',
      })
    }
    const scheduled = await t.run(async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect()).filter(
        (f) => f.name === 'duplicates:redecide',
      ),
    )
    expect(scheduled).toHaveLength(4)
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    vi.useRealTimers()
    for (const id of pairIds) expect(await status(t, id)).toBe('suggested') // 11 of 19 is under 60%
  })

  it('a vote before the scheduled re-decision still gets the reopening it owed', async () => {
    const t = newTest()
    const { pair } = await suggestedPair(t)
    const leaver = await t.mutation(internal.users.ensureUser, {
      authId: 'leaver',
      email: 'l@x.com',
    })
    await t.run(async (ctx) => {
      await ctx.db.patch(pair._id, { status: 'confirmed', yes: 12, no: 8, countsVersion: 2 })
      await ctx.db.insert('duplicateVotes', {
        pairId: pair._id,
        userId: leaver,
        same: true,
        eligible: true,
      })
      await ctx.db.patch(leaver, { deletedAt: Date.now() })
    })
    vi.useFakeTimers()
    await t.mutation(internal.users.purgeUserData, { userId: leaver }) // 11 to 8: must reopen
    // A Same vote lands before `redecide` runs: 12 to 8 does not decide a reopened pair.
    const [late] = await voters(t, 1, true, 'late')
    await late.mutation(api.duplicates.vote, { pairId: pair._id, same: true })
    expect(await status(t, pair._id)).toBe('suggested')
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    vi.useRealTimers()
    expect(await t.run((ctx) => ctx.db.get(pair._id))).toMatchObject({
      status: 'suggested',
      yes: 12,
      no: 8,
    })
  })

  it('two account deletions before the re-decision keep the reopening the first owed', async () => {
    const t = newTest()
    const { pair } = await suggestedPair(t)
    const [leaveSame, leaveDifferent] = await Promise.all(
      ['same', 'diff'].map((id) =>
        t.mutation(internal.users.ensureUser, { authId: id, email: `${id}@x.com` }),
      ),
    )
    await t.run(async (ctx) => {
      await ctx.db.patch(pair._id, { status: 'confirmed', yes: 12, no: 8, countsVersion: 2 })
      for (const [userId, same] of [
        [leaveSame, true],
        [leaveDifferent, false],
      ] as const) {
        await ctx.db.insert('duplicateVotes', { pairId: pair._id, userId, same, eligible: true })
        await ctx.db.patch(userId, { deletedAt: Date.now() })
      }
    })
    vi.useFakeTimers()
    await t.mutation(internal.users.purgeUserData, { userId: leaveSame }) // 11 to 8: must reopen
    await t.mutation(internal.users.purgeUserData, { userId: leaveDifferent }) // 11 to 7: too few to decide
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    vi.useRealTimers()
    const after = await t.run((ctx) => ctx.db.get(pair._id))
    expect(after).toMatchObject({ status: 'suggested', yes: 11, no: 7 })
    expect(after!.pendingStatus ?? null).toBeNull()
  })

  it('the one-off recount fixes older totals and the decisions made on them', async () => {
    vi.useFakeTimers()
    const t = newTest()
    // 12 Same, 9 Different: 57% agreement, so a confirmed pair must reopen.
    const { pairId } = await legacyPair(t, 12, 9, { yes: 12, no: 7 })
    await t.mutation(internal.duplicates.recountVoteTotals, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    vi.useRealTimers()
    expect(await t.run((ctx) => ctx.db.get(pairId))).toMatchObject({
      yes: 12,
      no: 9,
      status: 'suggested',
      countsVersion: 2,
    })
  })

  it('one vote per user: voting again changes it', async () => {
    const t = newTest()
    const { pair } = await suggestedPair(t)
    const [as] = await voters(t, 1)
    await as.mutation(api.duplicates.vote, { pairId: pair._id, same: true })
    await as.mutation(api.duplicates.vote, { pairId: pair._id, same: false })
    expect(await t.run((ctx) => ctx.db.get(pair._id))).toMatchObject({ yes: 0, no: 1 })
  })

  it('an admin decision overrides the votes until cleared', async () => {
    const t = newTest()
    const { pair } = await suggestedPair(t)
    const { userId, as: admin } = await signedIn(t, 'admin')
    await t.run((ctx) => ctx.db.patch(userId, { role: 'admin' }))
    await admin.mutation(api.duplicates.adminDecide, { pairId: pair._id, status: 'rejected' })
    await castVotes(t, pair._id, 20, 0)
    expect(await status(t, pair._id)).toBe('rejected')
    await admin.mutation(api.duplicates.adminDecide, { pairId: pair._id, status: 'suggested' })
    expect(await status(t, pair._id)).toBe('confirmed')

    const [user] = await voters(t, 1, true, 'plain')
    await expect(
      user.mutation(api.duplicates.adminDecide, { pairId: pair._id, status: 'rejected' }),
    ).rejects.toThrow()
  })

  it('statusFromVotes covers the thresholds', () => {
    expect(statusFromVotes('suggested', 19, 0)).toBe('suggested')
    expect(statusFromVotes('suggested', 15, 5)).toBe('confirmed')
    expect(statusFromVotes('suggested', 5, 15)).toBe('rejected')
    expect(statusFromVotes('confirmed', 12, 8)).toBe('confirmed')
    expect(statusFromVotes('confirmed', 11, 9)).toBe('suggested')
    // Reopened and then decided the other way in one step.
    expect(statusFromVotes('confirmed', 5, 15)).toBe('rejected')
  })
})

describe('listing groups', () => {
  async function confirm(t: T, x: Id<'listings'>, y: Id<'listings'>) {
    const [a, b] = x < y ? [x, y] : [y, x]
    const pairId = await t.run((ctx) =>
      ctx.db.insert('listingDuplicates', {
        listingA: a,
        listingB: b,
        score: 0.9,
        reasons: [],
        status: 'suggested',
        yes: 0,
        no: 0,
      }),
    )
    const { userId, as } = await signedIn(t, `admin-${pairId}`)
    await t.run((ctx) => ctx.db.patch(userId, { role: 'admin' }))
    await as.mutation(api.duplicates.adminDecide, { pairId, status: 'confirmed' })
    return { pairId, admin: as }
  }

  const groups = (t: T, ids: Id<'listings'>[]) =>
    t.run(async (ctx) =>
      Promise.all(ids.map(async (id) => (await ctx.db.get(id))!.groupId ?? null)),
    )

  it('A–B plus B–C is one group of three; rejecting B–C splits C out', async () => {
    const t = newTest()
    const a = await listing(t, 'https://propertypro.ng/property/a')
    const b = await listing(t, 'https://nigeriapropertycentre.com/b')
    const c = await listing(t, 'https://naijahouses.com/c')
    await confirm(t, a, b)
    const bc = await confirm(t, b, c)

    const [ga, gb, gc] = await groups(t, [a, b, c])
    expect(ga).not.toBeNull()
    expect(new Set([ga, gb, gc]).size).toBe(1)
    expect((await t.run((ctx) => ctx.db.get(ga!)))!.size).toBe(3)

    await bc.admin.mutation(api.duplicates.adminDecide, { pairId: bc.pairId, status: 'rejected' })
    const [ga2, gb2, gc2] = await groups(t, [a, b, c])
    expect(ga2).toBe(gb2)
    expect(ga2).not.toBeNull()
    expect(gc2).toBeNull()
    expect((await t.run((ctx) => ctx.db.get(ga2!)))!.size).toBe(2)
  })

  it('rejecting the bridge of A–B–C–D leaves two separate groups', async () => {
    const t = newTest()
    const a = await listing(t, 'https://propertypro.ng/property/a')
    const b = await listing(t, 'https://nigeriapropertycentre.com/b')
    const c = await listing(t, 'https://naijahouses.com/c')
    const d = await listing(t, 'https://privateproperty.ng/d')
    await confirm(t, a, b)
    const bc = await confirm(t, b, c)
    await confirm(t, c, d)
    expect(new Set(await groups(t, [a, b, c, d])).size).toBe(1)

    await bc.admin.mutation(api.duplicates.adminDecide, { pairId: bc.pairId, status: 'rejected' })
    const [ga, gb, gc, gd] = await groups(t, [a, b, c, d])
    expect(ga).toBe(gb)
    expect(gc).toBe(gd)
    expect(ga).not.toBeNull()
    expect(gc).not.toBeNull()
    expect(ga).not.toBe(gc)
    const sizes = await t.run(async (ctx) => [
      (await ctx.db.get(ga!))!.size,
      (await ctx.db.get(gc!))!.size,
    ])
    expect(sizes).toEqual([2, 2])
  })

  it('a confirmed pair behind many suggestions still joins the group', async () => {
    const t = newTest()
    const a = await listing(t, 'https://propertypro.ng/property/a')
    const b = await listing(t, 'https://nigeriapropertycentre.com/b')
    const c = await listing(t, 'https://naijahouses.com/c')
    await confirm(t, a, b)
    // 150 open suggestions on b, inserted before the b–c confirmation.
    await t.run(async (ctx) => {
      const src = (await ctx.db.get(b))!
      const { _id, _creationTime, ...rest } = src
      for (let i = 0; i < 150; i++) {
        const other = await ctx.db.insert('listings', {
          ...rest,
          url: `https://x.ng/${i}`,
          groupId: undefined,
        })
        const [x, y] = b < other ? [b, other] : [other, b]
        await ctx.db.insert('listingDuplicates', {
          listingA: x,
          listingB: y,
          score: 0.7,
          reasons: [],
          status: 'suggested',
          yes: 0,
          no: 0,
        })
      }
    })
    await confirm(t, b, c)
    const [ga, gb, gc] = await groups(t, [a, b, c])
    expect(ga).not.toBeNull()
    expect(new Set([ga, gb, gc]).size).toBe(1)
  })

  it('refuses to confirm a pair that would make a group over the cap, changing nothing', async () => {
    const t = newTest()
    const seed = await listing(t, 'https://propertypro.ng/property/seed')
    const half = MAX_GROUP_SIZE / 2 + 10
    // Two valid groups of `half` listings, each a chain of confirmed pairs.
    const [first, second] = await t.run(async (ctx) => {
      const { _id, _creationTime, ...base } = (await ctx.db.get(seed))!
      const chain = async (prefix: string) => {
        const groupId = await ctx.db.insert('listingGroups', { size: half })
        const ids: Id<'listings'>[] = []
        for (let i = 0; i < half; i++) {
          ids.push(
            await ctx.db.insert('listings', {
              ...base,
              url: `https://x.ng/${prefix}${i}`,
              groupId,
            }),
          )
        }
        for (let i = 1; i < half; i++) {
          const [a, b] = ids[i - 1] < ids[i] ? [ids[i - 1], ids[i]] : [ids[i], ids[i - 1]]
          await ctx.db.insert('listingDuplicates', {
            listingA: a,
            listingB: b,
            score: 0.9,
            reasons: [],
            status: 'confirmed',
            yes: 0,
            no: 0,
          })
        }
        return ids
      }
      return [await chain('a'), await chain('b')]
    })
    const [x, y] = first[0] < second[0] ? [first[0], second[0]] : [second[0], first[0]]
    const bridge = await t.run((ctx) =>
      ctx.db.insert('listingDuplicates', {
        listingA: x,
        listingB: y,
        score: 0.9,
        reasons: [],
        status: 'suggested',
        yes: 0,
        no: 0,
      }),
    )
    const { userId, as } = await signedIn(t, 'admin-cap')
    await t.run((ctx) => ctx.db.patch(userId, { role: 'admin' }))
    await expect(
      as.mutation(api.duplicates.adminDecide, { pairId: bridge, status: 'confirmed' }),
    ).rejects.toThrow(/more than/)
    expect(await status(t, bridge)).toBe('suggested')
    expect(new Set(await groups(t, first)).size).toBe(1)
    expect(new Set(await groups(t, second)).size).toBe(1)
    expect((await groups(t, first))[0]).not.toBe((await groups(t, second))[0])
  })

  it('handing an over-cap rejected pair back to confirming votes leaves it open, not rejected', async () => {
    const t = newTest()
    const seed = await listing(t, 'https://propertypro.ng/property/seed')
    const half = MAX_GROUP_SIZE / 2 + 10
    const ends = await t.run(async (ctx) => {
      const { _id, _creationTime, ...base } = (await ctx.db.get(seed))!
      const heads: Id<'listings'>[] = []
      for (const prefix of ['a', 'b']) {
        const groupId = await ctx.db.insert('listingGroups', { size: half })
        let prev: Id<'listings'> | null = null
        for (let i = 0; i < half; i++) {
          const id = await ctx.db.insert('listings', {
            ...base,
            url: `https://x.ng/${prefix}${i}`,
            groupId,
          })
          if (prev) {
            const [a, b] = prev < id ? [prev, id] : [id, prev]
            await ctx.db.insert('listingDuplicates', {
              listingA: a,
              listingB: b,
              score: 0.9,
              reasons: [],
              status: 'confirmed',
              yes: 0,
              no: 0,
            })
          } else heads.push(id)
          prev = id
        }
      }
      return heads
    })
    const [x, y] = ends[0] < ends[1] ? [ends[0], ends[1]] : [ends[1], ends[0]]
    const bridge = await t.run((ctx) =>
      ctx.db.insert('listingDuplicates', {
        listingA: x,
        listingB: y,
        score: 0.9,
        reasons: [],
        status: 'suggested',
        yes: 0,
        no: 0,
        countsVersion: 2,
      }),
    )
    const { userId, as: adminAs } = await signedIn(t, 'admin-cap')
    await t.run((ctx) => ctx.db.patch(userId, { role: 'admin' }))
    await adminAs.mutation(api.duplicates.adminDecide, { pairId: bridge, status: 'rejected' })
    await castVotes(t, bridge, 20, 0)
    expect(await status(t, bridge)).toBe('rejected') // the override holds
    await adminAs.mutation(api.duplicates.adminDecide, { pairId: bridge, status: 'suggested' })
    const after = (await t.run((ctx) => ctx.db.get(bridge)))!
    expect(after).toMatchObject({ status: 'suggested', yes: 20 })
    expect(after.overriddenBy ?? null).toBeNull()
  })

  it('search collapses a group into one result', async () => {
    const t = newTest()
    await t.mutation(internal.siteConfigs.seedSites, {})
    const a = await listing(t, 'https://propertypro.ng/property/a')
    const b = await listing(t, 'https://nigeriapropertycentre.com/b')
    const { as } = await signedIn(t, 'searcher')
    const search = () => as.query(api.search.searchListings, { params: { city: 'Lagos' } })
    expect((await search()).listingIds).toHaveLength(2)

    await confirm(t, a, b)
    const res = await search()
    expect(res.listingIds).toHaveLength(1)
    const [card] = await t.query(api.listings.queries.cards, { ids: res.listingIds })
    expect(card.sources).toBe(2)
  })
})

describe('possible duplicates on the listing page', () => {
  it('rejected pairs never hide an open suggestion', async () => {
    const t = newTest()
    const { a, b, pair } = await suggestedPair(t)
    const target = a < b ? a : b // the listing that is `listingA` in its pairs
    await t.run(async (ctx) => {
      const { _id, _creationTime, ...base } = (await ctx.db.get(target))!
      for (let i = 0; i < 60; i++) {
        const other = await ctx.db.insert('listings', { ...base, url: `https://r.ng/${i}` })
        const [x, y] = target < other ? [target, other] : [other, target]
        await ctx.db.insert('listingDuplicates', {
          listingA: x,
          listingB: y,
          score: 0.95,
          reasons: [],
          status: 'rejected',
          yes: 0,
          no: 0,
        })
      }
    })
    const shown = await t.query(api.duplicates.forListing, { listingId: target })
    expect(shown.pairs.map((p) => p.pairId)).toEqual([pair._id])
  })
})
