import { ConvexError, v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { internalMutation, mutation, query } from './_generated/server'
import type { MutationCtx, QueryCtx } from './_generated/server'
import { getViewer, requireAdmin, requireUser } from './lib/auth'
import { DUPLICATE_THRESHOLD, MAX_GROUP_SIZE, scoreDuplicatePair } from './shared/duplicates'
import type { DuplicateCandidate } from './shared/duplicates'

/**
 * Possible duplicates across portals. Listings are never merged: a confirmed
 * pair only puts both into one `listingGroups` cluster, which search shows as
 * one card with every source. Decisions come from user votes; admins can
 * override.
 */

/** Same-city, same-type listings scored against a new or changed one. */
const CANDIDATE_LIMIT = 200
/** Eligible votes needed before a pair is decided. */
export const VOTES_TO_DECIDE = 20
/** Agreement needed to decide a pair. */
export const DECIDE_AGREEMENT = 0.75
/** A decided pair reopens when agreement with its decision falls below this. */
export const REOPEN_AGREEMENT = 0.6
/** Votes only count from accounts at least this old that have chatted. */
const MIN_ACCOUNT_AGE_MS = 24 * 60 * 60 * 1000
export { MAX_GROUP_SIZE }

const candidateOf = (l: Doc<'listings'>): DuplicateCandidate => ({
  title: l.title,
  price: l.price,
  bedrooms: l.bedrooms,
  bathrooms: l.bathrooms,
  propertyType: l.propertyType,
  location: { city: l.location.city, area: l.location.area },
  contact: { phone: l.contact.phone },
  images: l.images,
  siteHost: l.siteHost,
})

/** Whether a field duplicate scoring reads changed between two versions of a listing. */
export function scoringFieldsChanged(a: Doc<'listings'>, b: Doc<'listings'>) {
  return (
    a.title !== b.title ||
    a.price.amount !== b.price.amount ||
    a.price.currency !== b.price.currency ||
    a.bedrooms !== b.bedrooms ||
    a.bathrooms !== b.bathrooms ||
    a.propertyType !== b.propertyType ||
    a.cityKey !== b.cityKey ||
    a.areaKey !== b.areaKey ||
    a.contact.phone !== b.contact.phone ||
    // Scoring compares every image, so any change to the list counts.
    a.images.length !== b.images.length ||
    a.images.some((url, i) => url !== b.images[i])
  )
}

/** Orders a pair so each is stored once. */
const ordered = (x: Id<'listings'>, y: Id<'listings'>): [Id<'listings'>, Id<'listings'>] =>
  x < y ? [x, y] : [y, x]

async function pairOf(ctx: QueryCtx, x: Id<'listings'>, y: Id<'listings'>) {
  const [a, b] = ordered(x, y)
  return await ctx.db
    .query('listingDuplicates')
    .withIndex('by_pair', (q) => q.eq('listingA', a).eq('listingB', b))
    .unique()
}

/**
 * Scores a new or changed listing against same-city, same-type listings and
 * records pairs at or above the threshold as `suggested`. Existing pairs keep
 * their votes and status; only their score is updated.
 */
export const scoreListing = internalMutation({
  args: { listingId: v.id('listings') },
  handler: async (ctx, { listingId }) => {
    const listing = await ctx.db.get(listingId)
    if (!listing) return 0
    const candidates = await ctx.db
      .query('listings')
      .withIndex('by_city_type', (q) =>
        q.eq('cityKey', listing.cityKey).eq('propertyType', listing.propertyType),
      )
      .order('desc')
      .take(CANDIDATE_LIMIT)
    let suggested = 0
    for (const other of candidates) {
      if (other._id === listing._id) continue
      const { score, reasons } = scoreDuplicatePair(candidateOf(listing), candidateOf(other))
      const existing = await pairOf(ctx, listing._id, other._id)
      if (existing) {
        await ctx.db.patch(existing._id, { score, reasons })
        continue
      }
      if (score < DUPLICATE_THRESHOLD) continue
      const [a, b] = ordered(listing._id, other._id)
      await ctx.db.insert('listingDuplicates', {
        listingA: a,
        listingB: b,
        score,
        reasons,
        status: 'suggested',
        yes: 0,
        no: 0,
        countsVersion: COUNTS_VERSION,
      })
      suggested++
    }
    return suggested
  },
})

/** Schedules duplicate scoring for a listing that is new or whose scored fields changed. */
export async function scheduleScoring(ctx: MutationCtx, listingId: Id<'listings'>) {
  await ctx.scheduler.runAfter(0, internal.duplicates.scoreListing, { listingId })
}

export function isEligibleVoter(user: Doc<'users'>, now: number) {
  return now - user.createdAt >= MIN_ACCOUNT_AGE_MS && user.conversationCount > 0 && !user.deletedAt
}

type PairStatus = Doc<'listingDuplicates'>['status']

/**
 * The status votes give a pair: decided at 20 eligible votes with 75%
 * agreement; a decided pair reopens below 60% agreement with its decision
 * (and may then be decided the other way). Exported for tests.
 */
export function statusFromVotes(current: PairStatus, yes: number, no: number): PairStatus {
  const total = yes + no
  let status = current
  if (status !== 'suggested') {
    const agreeing = status === 'confirmed' ? yes : no
    if (total === 0 || agreeing / total < REOPEN_AGREEMENT) status = 'suggested'
  }
  if (status === 'suggested' && total >= VOTES_TO_DECIDE) {
    if (yes / total >= DECIDE_AGREEMENT) status = 'confirmed'
    else if (no / total >= DECIDE_AGREEMENT) status = 'rejected'
  }
  return status
}

/** Pairs at this version keep exact running counts. */
const COUNTS_VERSION = 2
/** Votes one recount step reads. */
const RECOUNT_BATCH = 2000
/** Pairs one `recountVoteTotals` page starts recounts for. */
const RECOUNT_PAIRS_PAGE = 50

/** Starts recounting an older pair's votes in batches, unless one is running or it is exact. */
async function startRecount(ctx: MutationCtx, pair: Doc<'listingDuplicates'>) {
  if (pair.countsVersion === COUNTS_VERSION || pair.recount) return
  await ctx.db.patch(pair._id, { recount: { after: -1, yes: 0, no: 0 } })
  await ctx.scheduler.runAfter(0, internal.duplicates.recountStep, { pairId: pair._id })
}

/**
 * Counts the next batch of an older pair's votes, oldest first. When it has
 * counted them all, the totals become exact running counts and the status is
 * decided from them (an admin override still stands).
 */
export const recountStep = internalMutation({
  args: { pairId: v.id('listingDuplicates') },
  handler: async (ctx, { pairId }) => {
    const pair = await ctx.db.get(pairId)
    if (!pair?.recount) return
    const { after } = pair.recount
    let { yes, no } = pair.recount
    const votes = await ctx.db
      .query('duplicateVotes')
      .withIndex('by_pair', (q) => q.eq('pairId', pairId).gt('_creationTime', after))
      .take(RECOUNT_BATCH)
    for (const vote of votes) {
      if (!vote.eligible) continue
      if (vote.same) yes++
      else no++
    }
    if (votes.length === RECOUNT_BATCH) {
      await ctx.db.patch(pairId, { recount: { after: votes.at(-1)!._creationTime, yes, no } })
      await ctx.scheduler.runAfter(0, internal.duplicates.recountStep, { pairId })
      return
    }
    await ctx.db.patch(pairId, { yes, no, countsVersion: COUNTS_VERSION, recount: undefined })
    if (!pair.overriddenBy) await setStatus(ctx, pair, statusFromVotes(pair.status, yes, no))
  },
})

/**
 * One-off, after deploying running counts: starts a recount for every older
 * pair. Each recount runs in its own batches.
 */
export const recountVoteTotals = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db
      .query('listingDuplicates')
      .paginate({ cursor: cursor ?? null, numItems: RECOUNT_PAIRS_PAGE })
    for (const pair of page.page) await startRecount(ctx, pair)
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.duplicates.recountVoteTotals, {
        cursor: page.continueCursor,
      })
    }
  },
})

/**
 * Where a vote's change is counted. An exact pair: its totals. A pair being
 * recounted: the recount's totals, for votes it has already passed (later
 * ones it reads as they are). An older pair not yet recounted: nowhere, as
 * its recount will read every vote.
 */
function tallyOf(pair: Doc<'listingDuplicates'>) {
  const exact = pair.countsVersion === COUNTS_VERSION
  const totals = exact ? { yes: pair.yes, no: pair.no } : pair.recount ? { ...pair.recount } : null
  return {
    totals,
    exact,
    add(vote: { same: boolean; _creationTime?: number }, by: 1 | -1) {
      if (!totals) return
      if (
        !exact &&
        (vote._creationTime === undefined || vote._creationTime > pair.recount!.after)
      ) {
        return
      }
      if (vote.same) totals.yes += by
      else totals.no += by
    },
  }
}

/**
 * Deletes a vote (its account is being deleted) and takes it off whichever
 * totals counted it: the pair's, or a running recount's if it already passed
 * the vote. A pair with exact totals is then decided again, in a scheduled call.
 */
export async function removeVote(ctx: MutationCtx, vote: Doc<'duplicateVotes'>) {
  await ctx.db.delete(vote._id)
  const pair = await ctx.db.get(vote.pairId)
  if (!pair || !vote.eligible) return
  const tally = tallyOf(pair)
  tally.add(vote, -1)
  if (!tally.totals) return
  if (!tally.exact) {
    await ctx.db.patch(pair._id, { recount: { ...pair.recount!, ...tally.totals } })
    return
  }
  // Deciding can rebuild a whole group: in its own transaction, so a batch of
  // deleted votes never adds up several rebuilds. Until then `pendingStatus`
  // holds the status the votes have reached, advanced by each removal, and a
  // vote starts from it rather than from `status`.
  const owed = statusFromVotes(pair.pendingStatus ?? pair.status, tally.totals.yes, tally.totals.no)
  await ctx.db.patch(pair._id, { ...tally.totals, pendingStatus: owed })
  await ctx.scheduler.runAfter(0, internal.duplicates.redecide, { pairId: pair._id })
}

/** Applies the status a pair's votes reached while votes were removed. */
export const redecide = internalMutation({
  args: { pairId: v.id('listingDuplicates') },
  handler: async (ctx, { pairId }) => {
    const pair = await ctx.db.get(pairId)
    const owed = pair?.pendingStatus
    if (!pair || !owed) return // a vote, an admin or an earlier call applied it
    await ctx.db.patch(pairId, { pendingStatus: undefined })
    if (pair.overriddenBy || pair.countsVersion !== COUNTS_VERSION) return
    await setStatus(ctx, pair, owed)
  },
})

/** Waiting (ineligible) votes re-checked per vote on a pair. */
const RECHECK_BATCH = 100

/**
 * Saves one user's vote and applies it to the pair's counts, which are kept
 * exact however many votes there are. Votes saved while their account was too
 * new wait; each vote re-checks the `RECHECK_BATCH` least recently checked of
 * them, and counts any whose account now qualifies. Returns the new exact
 * totals, or null while an older pair's recount runs (the recount decides).
 */
async function countVote(
  ctx: MutationCtx,
  pair: Doc<'listingDuplicates'>,
  userId: Id<'users'>,
  same: boolean,
  eligible: boolean,
) {
  const now = Date.now()
  // Totals saved before running counts may have missed votes: recount them all.
  await startRecount(ctx, pair)
  const current = (await ctx.db.get(pair._id))!
  const tally = tallyOf(current)
  const existing = await ctx.db
    .query('duplicateVotes')
    .withIndex('by_pair_user', (q) => q.eq('pairId', pair._id).eq('userId', userId))
    .unique()
  if (existing) {
    if (existing.eligible) tally.add(existing, -1)
    if (eligible) tally.add({ same, _creationTime: existing._creationTime }, 1)
    await ctx.db.patch(existing._id, { same, eligible, checkedAt: now })
  } else {
    await ctx.db.insert('duplicateVotes', {
      pairId: pair._id,
      userId,
      same,
      eligible,
      checkedAt: now,
    })
    // A new vote comes after everything a recount has passed, so it reads it.
    if (eligible && tally.exact) tally.add({ same }, 1)
  }

  const waiting = await ctx.db
    .query('duplicateVotes')
    .withIndex('by_pair_waiting', (q) => q.eq('pairId', pair._id).eq('eligible', false))
    .take(RECHECK_BATCH)
  for (const vote of waiting) {
    if (vote.userId === userId) continue // just handled above
    const voter = await ctx.db.get(vote.userId)
    if (voter && isEligibleVoter(voter, now)) {
      await ctx.db.patch(vote._id, { eligible: true, checkedAt: now })
      tally.add(vote, 1)
    } else {
      await ctx.db.patch(vote._id, { checkedAt: now })
    }
  }
  if (!tally.totals) return null
  if (tally.exact) {
    await ctx.db.patch(pair._id, tally.totals)
    return tally.totals
  }
  await ctx.db.patch(pair._id, { recount: { ...current.recount!, ...tally.totals } })
  return null
}

/**
 * Moves a pair to `status` and regroups. Returns false, changing nothing,
 * when confirming it would join groups into one over `MAX_GROUP_SIZE`.
 */
async function setStatus(ctx: MutationCtx, pair: Doc<'listingDuplicates'>, status: PairStatus) {
  if (status === pair.status) return true
  if (status === 'confirmed' && !(await fitsOneGroup(ctx, pair))) {
    console.warn(
      `Pair ${pair._id} not confirmed: the group would exceed ${MAX_GROUP_SIZE} listings`,
    )
    // Left open rather than stuck on an old rejection; groups stay as they are.
    if (pair.status === 'rejected') {
      await ctx.db.patch(pair._id, { status: 'suggested', decidedAt: undefined })
    }
    return false
  }
  await ctx.db.patch(pair._id, {
    status,
    decidedAt: status === 'suggested' ? undefined : Date.now(),
  })
  // Entering or leaving `confirmed` changes which listings are grouped.
  if (status === 'confirmed' || pair.status === 'confirmed') {
    await rebuildGroups(ctx, [pair.listingA, pair.listingB])
  }
  return true
}

/** Whether confirming a pair keeps the group it makes within `MAX_GROUP_SIZE`. */
async function fitsOneGroup(ctx: QueryCtx, pair: Doc<'listingDuplicates'>) {
  const a = await component(ctx, pair.listingA)
  if (!a.complete) return false
  if (a.ids.includes(pair.listingB)) return true
  const b = await component(ctx, pair.listingB)
  return b.complete && a.ids.length + b.ids.length <= MAX_GROUP_SIZE
}

/**
 * Votes on whether a pair is the same property. One vote per user per pair,
 * which can be changed. Votes from ineligible accounts are kept but not counted.
 */
export const vote = mutation({
  args: { pairId: v.id('listingDuplicates'), same: v.boolean() },
  handler: async (ctx, { pairId, same }) => {
    const user = await requireUser(ctx)
    const pair = await ctx.db.get(pairId)
    if (!pair) throw new ConvexError({ code: 'NOT_FOUND', message: 'Pair not found' })
    const eligible = isEligibleVoter(user, Date.now())
    const totals = await countVote(ctx, pair, user._id, same, eligible)
    // An admin's decision stands until an admin clears it; a recount decides when it ends.
    if (totals && !pair.overriddenBy) {
      // A status still owed for removed votes is where this vote starts from.
      const before = pair.pendingStatus ?? pair.status
      if (pair.pendingStatus) await ctx.db.patch(pairId, { pendingStatus: undefined })
      await setStatus(ctx, pair, statusFromVotes(before, totals.yes, totals.no))
    }
    return { eligible }
  },
})

/** An admin decision. `suggested` clears an override and hands the pair back to the votes. */
export const adminDecide = mutation({
  args: {
    pairId: v.id('listingDuplicates'),
    status: v.union(v.literal('suggested'), v.literal('confirmed'), v.literal('rejected')),
  },
  handler: async (ctx, { pairId, status }) => {
    const admin = await requireAdmin(ctx)
    const pair = await ctx.db.get(pairId)
    if (!pair) throw new ConvexError({ code: 'NOT_FOUND', message: 'Pair not found' })
    if (status === 'suggested') {
      // Handed back, the votes decide afresh, so no decision is owed.
      await ctx.db.patch(pairId, { overriddenBy: undefined, pendingStatus: undefined })
      if (pair.countsVersion !== COUNTS_VERSION) {
        // Older totals may be short: reopen it and let the recount decide.
        await setStatus(ctx, pair, 'suggested')
        await startRecount(ctx, pair)
        return
      }
      await setStatus(ctx, pair, statusFromVotes('suggested', pair.yes, pair.no))
      return
    }
    if (status === 'confirmed' && pair.status !== 'confirmed' && !(await fitsOneGroup(ctx, pair))) {
      throw new ConvexError({
        code: 'GROUP_TOO_LARGE',
        message: `Confirming this pair would make a group of more than ${MAX_GROUP_SIZE} listings`,
      })
    }
    await ctx.db.patch(pairId, { overriddenBy: admin._id, pendingStatus: undefined })
    await setStatus(ctx, pair, status)
  },
})

/** Listings joined to `id` by confirmed pairs (read through status indexes, so suggestions never crowd them out). */
async function confirmedNeighbours(ctx: QueryCtx, id: Id<'listings'>) {
  const [asA, asB] = await Promise.all([
    ctx.db
      .query('listingDuplicates')
      .withIndex('by_listingA_status', (q) => q.eq('listingA', id).eq('status', 'confirmed'))
      .take(MAX_GROUP_SIZE),
    ctx.db
      .query('listingDuplicates')
      .withIndex('by_listingB_status', (q) => q.eq('listingB', id).eq('status', 'confirmed'))
      .take(MAX_GROUP_SIZE),
  ])
  return [...asA.map((p) => p.listingB), ...asB.map((p) => p.listingA)]
}

/**
 * The listings connected to `start` through confirmed pairs, itself included.
 * `complete` is false when the walk passed `MAX_GROUP_SIZE` and stopped.
 */
async function component(ctx: QueryCtx, start: Id<'listings'>) {
  const seen = new Set<Id<'listings'>>([start])
  const queue = [start]
  while (queue.length) {
    for (const next of await confirmedNeighbours(ctx, queue.shift()!)) {
      if (seen.has(next)) continue
      if (seen.size >= MAX_GROUP_SIZE) return { ids: [...seen], complete: false }
      seen.add(next)
      queue.push(next)
    }
  }
  return { ids: [...seen], complete: true }
}

/**
 * Recomputes the groups around some listings from the confirmed pairs, so
 * groups are always the transitive closure: A–B plus B–C is one group of
 * three, and dropping B–C splits C out. Group rows that end up empty are deleted.
 */
export async function rebuildGroups(ctx: MutationCtx, seeds: Id<'listings'>[]) {
  const done = new Set<Id<'listings'>>()
  const touchedGroups = new Set<Id<'listingGroups'>>()
  // A group id goes to one component only, so a split really separates.
  const claimed = new Set<Id<'listingGroups'>>()
  for (const seed of seeds) {
    if (done.has(seed)) continue
    const { ids, complete } = await component(ctx, seed)
    // `setStatus` refuses merges past the cap, so this means the data is off:
    // fail the whole change rather than save half a group.
    if (!complete)
      throw new Error(`Duplicate group around ${seed} is over ${MAX_GROUP_SIZE} listings`)
    ids.forEach((id) => done.add(id))
    const members = (await Promise.all(ids.map((id) => ctx.db.get(id)))).filter(
      (m): m is Doc<'listings'> => m !== null,
    )
    members.forEach((m) => m.groupId && touchedGroups.add(m.groupId))

    if (members.length < 2) {
      for (const m of members) if (m.groupId) await ctx.db.patch(m._id, { groupId: undefined })
      continue
    }
    // Keep the group most members already share, so IDs stay stable, unless
    // another component of this rebuild already kept it.
    const counts = new Map<Id<'listingGroups'>, number>()
    for (const m of members) {
      if (m.groupId && !claimed.has(m.groupId)) {
        counts.set(m.groupId, (counts.get(m.groupId) ?? 0) + 1)
      }
    }
    const reuse = [...counts].sort((x, y) => y[1] - x[1])[0]?.[0]
    const groupId = reuse ?? (await ctx.db.insert('listingGroups', { size: members.length }))
    claimed.add(groupId)
    if (reuse) await ctx.db.patch(reuse, { size: members.length })
    for (const m of members) if (m.groupId !== groupId) await ctx.db.patch(m._id, { groupId })
  }
  for (const groupId of touchedGroups) {
    const left = await ctx.db
      .query('listings')
      .withIndex('by_group', (q) => q.eq('groupId', groupId))
      .take(MAX_GROUP_SIZE + 1)
    if (left.length < 2) {
      for (const m of left) await ctx.db.patch(m._id, { groupId: undefined })
      if (await ctx.db.get(groupId)) await ctx.db.delete(groupId)
    } else {
      await ctx.db.patch(groupId, { size: left.length })
    }
  }
}

/**
 * Possible duplicates of a listing, for its page: open and confirmed pairs,
 * with the viewer's vote. Public; voting needs sign-in.
 */
export const forListing = query({
  args: { listingId: v.id('listings') },
  handler: async (ctx, { listingId }) => {
    const viewer = await getViewer(ctx)
    // Each open status read on its own, so rejected pairs never use up the limit.
    const side = (status: 'suggested' | 'confirmed') =>
      Promise.all([
        ctx.db
          .query('listingDuplicates')
          .withIndex('by_listingA_status', (q) => q.eq('listingA', listingId).eq('status', status))
          .take(50),
        ctx.db
          .query('listingDuplicates')
          .withIndex('by_listingB_status', (q) => q.eq('listingB', listingId).eq('status', status))
          .take(50),
      ])
    const pairs = (await Promise.all([side('confirmed'), side('suggested')]))
      .flat(2)
      .sort((x, y) => y.score - x.score)
      .slice(0, 10)
    const out = []
    for (const p of pairs) {
      const other = await ctx.db.get(p.listingA === listingId ? p.listingB : p.listingA)
      if (!other) continue
      const mine = viewer
        ? await ctx.db
            .query('duplicateVotes')
            .withIndex('by_pair_user', (q) => q.eq('pairId', p._id).eq('userId', viewer._id))
            .unique()
        : null
      out.push({
        pairId: p._id,
        status: p.status,
        score: p.score,
        reasons: p.reasons,
        yes: p.yes,
        no: p.no,
        other: {
          _id: other._id,
          title: other.title,
          siteHost: other.siteHost,
          price: other.price,
          image: other.images[0] ?? null,
        },
        myVote: mine ? mine.same : null,
      })
    }
    return {
      pairs: out,
      canVoteWithEffect: viewer ? isEligibleVoter(viewer, Date.now()) : false,
      votesToDecide: VOTES_TO_DECIDE,
    }
  },
})
