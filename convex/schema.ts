import { defineSchema, defineTable } from 'convex/server'
import { v } from 'convex/values'
import {
  vCheckFrequency,
  vCredentialProvider,
  vExtractedListing,
  vLedgerKind,
  vListingStatus,
  vNotificationKind,
  vNotificationSettings,
  vPairStatus,
  vPrice,
  vScrapeProvider,
  vSearchParams,
} from './validators'

export default defineSchema({
  /** App users. `authId` is the Better Auth user id (the JWT subject). */
  users: defineTable({
    authId: v.string(),
    email: v.string(),
    name: v.optional(v.string()),
    image: v.optional(v.string()),
    role: v.union(v.literal('user'), v.literal('admin')),
    /** Integer hundredths of a credit. Only changed by `applyCredit`. */
    credits: v.number(),
    createdAt: v.number(),
    conversationCount: v.number(),
    notificationSettings: v.optional(vNotificationSettings),
    lastDigestSentAt: v.optional(v.number()),
    /** Set while a digest of more than one email is still being sent: its cutoff. */
    digestRestUpTo: v.optional(v.number()),
    autoTopup: v.optional(
      v.object({ enabled: v.boolean(), packId: v.string(), threshold: v.number() }),
    ),
    paystackAuthorization: v.optional(
      v.object({
        code: v.string(),
        email: v.string(),
        last4: v.string(),
        brand: v.string(),
        reusable: v.boolean(),
      }),
    ),
    onKeyFailure: v.optional(v.union(v.literal('fallback_to_credits'), v.literal('stop'))),
    preferredChatProvider: v.optional(vCredentialProvider),
    /** Set when the account was deleted; the row is kept, anonymised, for the ledger. */
    deletedAt: v.optional(v.number()),
  })
    .index('by_authId', ['authId'])
    .index('by_email', ['email']),

  creditLedger: defineTable({
    userId: v.id('users'),
    delta: v.number(),
    balanceAfter: v.number(),
    kind: vLedgerKind,
    description: v.string(),
    refId: v.optional(v.string()),
  })
    .index('by_user', ['userId'])
    .index('by_user_kind', ['userId', 'kind'])
    .index('by_ref', ['refId']),

  /**
   * Net credits spent per user, UTC day and kind (chat, refresh, re-check),
   * kept by `applyCredit`: charges add, refunds subtract from the kind they
   * reverse. The usage summary reads these instead of the ledger.
   */
  dailySpend: defineTable({
    userId: v.id('users'),
    /** UTC day, YYYY-MM-DD. */
    day: v.string(),
    kind: v.union(v.literal('chat'), v.literal('refresh'), v.literal('recheck')),
    amount: v.number(),
  }).index('by_user_day_kind', ['userId', 'day', 'kind']),

  refreshUsage: defineTable({
    userId: v.id('users'),
    /** UTC day, YYYY-MM-DD. */
    day: v.string(),
    count: v.number(),
  }).index('by_user_day', ['userId', 'day']),

  conversations: defineTable({
    userId: v.id('users'),
    title: v.string(),
    /** What the chat was started with, shown again if it was never saved as a message (its send failed). */
    firstMessage: v.optional(v.string()),
    updatedAt: v.number(),
  }).index('by_user_updated', ['userId', 'updatedAt']),

  messages: defineTable({
    conversationId: v.id('conversations'),
    role: v.union(v.literal('user'), v.literal('assistant')),
    /** The TanStack AI UI message, kept as-is for re-hydrating the chat. */
    uiMessage: v.any(),
    text: v.string(),
    listingIds: v.array(v.id('listings')),
    /** On a user message: the ledger row that paid for the turn, and whether it was refunded. */
    chargeId: v.optional(v.id('creditLedger')),
    refunded: v.optional(v.boolean()),
    /** On a user message: the user's own AI key paid (no credits), until a fallback charged it. */
    paidWithKey: v.optional(v.boolean()),
    searchSummary: v.optional(
      v.object({
        fromIndex: v.number(),
        liveSites: v.array(v.object({ site: v.string(), count: v.number(), ok: v.boolean() })),
      }),
    ),
  }).index('by_conversation', ['conversationId']),

  listings: defineTable({
    url: v.string(),
    siteHost: v.string(),
    ...vExtractedListing.fields,
    cityKey: v.optional(v.string()),
    areaKey: v.optional(v.string()),
    countryKey: v.optional(v.string()),
    searchText: v.string(),
    firstSeenAt: v.number(),
    lastScrapedAt: v.number(),
    /** When the details page itself was last scraped; unset for listings only seen on a results page. */
    detailScrapedAt: v.optional(v.number()),
    lastRefreshedAt: v.optional(v.number()),
    lastAccessedAt: v.optional(v.number()),
    groupId: v.optional(v.id('listingGroups')),
  })
    .index('by_url', ['url'])
    .index('by_site', ['siteHost'])
    .index('by_group', ['groupId'])
    .index('by_city_type', ['cityKey', 'propertyType'])
    .index('by_status_city', ['status', 'cityKey'])
    .searchIndex('search_text', {
      searchField: 'searchText',
      filterFields: ['status', 'propertyType', 'listingType', 'cityKey', 'countryKey', 'siteHost'],
    }),

  /** Change-only history of a listing's volatile fields. */
  listingSnapshots: defineTable({
    listingId: v.id('listings'),
    at: v.number(),
    price: vPrice,
    status: vListingStatus,
    availability: v.union(v.string(), v.null()),
  }).index('by_listing', ['listingId', 'at']),

  searchPages: defineTable({
    key: v.string(),
    siteHost: v.string(),
    params: vSearchParams,
    url: v.string(),
    listingIds: v.array(v.id('listings')),
    scrapedAt: v.number(),
  }).index('by_key_site', ['key', 'siteHost']),

  scrapeJobs: defineTable({
    /** Normalised listing URL, or `search:<siteHost>:<paramsKey>`. */
    key: v.string(),
    kind: v.union(v.literal('listing'), v.literal('search')),
    url: v.string(),
    siteHost: v.string(),
    status: v.union(
      v.literal('queued'),
      v.literal('running'),
      v.literal('succeeded'),
      v.literal('failed'),
    ),
    attempts: v.number(),
    /** Bumped each time a finished job starts again; retries and results from an older run are ignored. */
    run: v.optional(v.number()),
    nextAttemptAt: v.optional(v.number()),
    provider: v.optional(vScrapeProvider),
    /** Whose quota pays: our keys or the requesting user's own scraper key. */
    payer: v.union(v.literal('system'), v.literal('user_key')),
    requestedBy: v.optional(v.id('users')),
    searchParams: v.optional(vSearchParams),
    error: v.optional(v.object({ kind: v.string(), message: v.string() })),
    listingId: v.optional(v.id('listings')),
    searchPageId: v.optional(v.id('searchPages')),
    /** Whether the last successful listing scrape changed a volatile field. */
    changed: v.optional(v.boolean()),
    startedAt: v.optional(v.number()),
    finishedAt: v.optional(v.number()),
    /** Last time the job changed status; orders the admin's recent jobs. */
    updatedAt: v.optional(v.number()),
  })
    .index('by_key', ['key'])
    .index('by_status_updated', ['status', 'updatedAt'])
    .index('by_site', ['siteHost']),

  siteConfigs: defineTable({
    host: v.string(),
    name: v.string(),
    country: v.string(),
    enabled: v.boolean(),
    provider: vScrapeProvider,
    fallbackProvider: v.optional(vScrapeProvider),
    /** `{query}`-style template for a results page; see scraping/sites.ts. */
    searchUrlTemplate: v.optional(v.string()),
    listingTtlMs: v.optional(v.number()),
    hardLimitMs: v.optional(v.number()),
    searchTtlMs: v.optional(v.number()),
    consecutiveBlocks: v.number(),
    consecutiveFailures: v.number(),
    useFallback: v.boolean(),
    backoffUntil: v.optional(v.number()),
    lastScrapedAt: v.optional(v.number()),
  }).index('by_host', ['host']),

  /** One row per scrape attempt, for the admin page's success rates and spend. Kept 31 days. */
  scrapeAttempts: defineTable({
    siteHost: v.string(),
    provider: vScrapeProvider,
    outcome: v.union(v.literal('success'), v.literal('blocked'), v.literal('failure')),
    /** Whose quota paid: ours, or the user's own scraper key. */
    payer: v.union(v.literal('system'), v.literal('user_key')),
  })
    .index('by_site', ['siteHost'])
    .index('by_provider', ['provider']),

  rawPages: defineTable({
    listingId: v.optional(v.id('listings')),
    searchPageId: v.optional(v.id('searchPages')),
    storageId: v.id('_storage'),
    size: v.number(),
    /** Last time the listing page was viewed, or creation time. */
    lastAccessedAt: v.number(),
  })
    .index('by_listing', ['listingId'])
    .index('by_searchPage', ['searchPageId'])
    .index('by_lastAccessed', ['lastAccessedAt']),

  /** Named running totals, e.g. raw page bytes. */
  counters: defineTable({ name: v.string(), value: v.number() }).index('by_name', ['name']),

  favorites: defineTable({
    userId: v.id('users'),
    listingId: v.id('listings'),
    checkFrequency: vCheckFrequency,
    nextCheckAt: v.optional(v.number()),
    lastCheckedAt: v.optional(v.number()),
    paused: v.boolean(),
    pausedReason: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_listing', ['userId', 'listingId'])
    .index('by_listing', ['listingId'])
    .index('by_due', ['paused', 'nextCheckAt']),

  notifications: defineTable({
    userId: v.optional(v.id('users')),
    /** Admin notifications have no user and `audience: 'admin'`. */
    audience: v.union(v.literal('user'), v.literal('admin')),
    kind: v.union(vNotificationKind, v.literal('admin_alert')),
    listingId: v.optional(v.id('listings')),
    title: v.string(),
    body: v.string(),
    readAt: v.optional(v.number()),
    showInApp: v.boolean(),
    email: v.union(v.literal('none'), v.literal('pending'), v.literal('sent')),
  })
    .index('by_user', ['userId'])
    .index('by_user_inapp_unread', ['userId', 'showInApp', 'readAt'])
    .index('by_email', ['email'])
    .index('by_user_email', ['userId', 'email'])
    .index('by_user_kind', ['userId', 'kind'])
    .index('by_audience_read', ['audience', 'readAt']),

  listingDuplicates: defineTable({
    /** `listingA` < `listingB` by id string, so each pair is stored once. */
    listingA: v.id('listings'),
    listingB: v.id('listings'),
    score: v.number(),
    reasons: v.array(v.string()),
    status: vPairStatus,
    yes: v.number(),
    no: v.number(),
    decidedAt: v.optional(v.number()),
    overriddenBy: v.optional(v.id('users')),
    /**
     * 2 once `yes`/`no` are exact running counts. Pairs from before (counted
     * from at most 5,000 votes) are recounted before a vote changes them.
     */
    countsVersion: v.optional(v.number()),
    /**
     * While an older pair is being recounted in batches: the creation time of
     * the last vote counted, and the totals so far. Votes until then change
     * these, not `yes`/`no`, and the status waits for the result.
     */
    recount: v.optional(v.object({ after: v.number(), yes: v.number(), no: v.number() })),
    /**
     * Votes were removed and the status they reached not yet applied
     * (`redecide` will). Each removal advances it from the last.
     */
    pendingStatus: v.optional(vPairStatus),
  })
    .index('by_pair', ['listingA', 'listingB'])
    .index('by_listingA_status', ['listingA', 'status'])
    .index('by_listingB_status', ['listingB', 'status'])
    .index('by_status', ['status']),

  duplicateVotes: defineTable({
    pairId: v.id('listingDuplicates'),
    userId: v.id('users'),
    same: v.boolean(),
    eligible: v.boolean(),
    /** When an ineligible vote's account was last checked; least recent is checked first. */
    checkedAt: v.optional(v.number()),
  })
    .index('by_pair_user', ['pairId', 'userId'])
    .index('by_pair_waiting', ['pairId', 'eligible', 'checkedAt'])
    .index('by_pair', ['pairId'])
    .index('by_user', ['userId']),

  listingGroups: defineTable({ size: v.number() }),

  payments: defineTable({
    userId: v.id('users'),
    reference: v.string(),
    packId: v.string(),
    credits: v.number(),
    amountKobo: v.number(),
    kind: v.union(v.literal('purchase'), v.literal('auto_topup')),
    status: v.union(v.literal('pending'), v.literal('success'), v.literal('failed')),
    authorizationUrl: v.optional(v.string()),
    paidAt: v.optional(v.number()),
  })
    .index('by_reference', ['reference'])
    .index('by_user', ['userId'])
    .index('by_user_kind_status', ['userId', 'kind', 'status']),

  providerCredentials: defineTable({
    userId: v.id('users'),
    provider: vCredentialProvider,
    kind: v.union(v.literal('api_key'), v.literal('oauth')),
    ciphertext: v.string(),
    iv: v.string(),
    last4: v.string(),
    verifiedAt: v.optional(v.number()),
    /** OAuth access-token expiry, when known. */
    expiresAt: v.optional(v.number()),
  }).index('by_user_provider', ['userId', 'provider']),

  /** PKCE verifiers for in-flight OAuth connects (OpenRouter, ChatGPT). */
  oauthStates: defineTable({
    userId: v.id('users'),
    provider: vCredentialProvider,
    state: v.string(),
    codeVerifier: v.string(),
    createdAt: v.number(),
  })
    .index('by_state', ['state'])
    .index('by_user', ['userId']),

  /** Messages sent with the sidebar's Feedback button; each is also emailed to the maintainer. */
  feedback: defineTable({
    userId: v.id('users'),
    message: v.string(),
    /** The page the user was on, for context. */
    page: v.optional(v.string()),
    emailed: v.boolean(),
    createdAt: v.number(),
  }).index('by_user', ['userId', 'createdAt']),
})
