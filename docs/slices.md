# Build slices

The implementation plan for [ADR 0001](./adr/0001-global-listing-index.md). Each slice lists what it delivers and the **acceptance criteria** a reviewer checks it against. Terms follow [GLOSSARY.md](../GLOSSARY.md).

## Ground rules for every slice

- **Stack.** TanStack Start file routes, Convex as the database and backend, TanStack Query through `@convex-dev/react-query`, TanStack AI for chat and extraction, Tailwind for the UI.
- **Checks that must pass:** `pnpm exec tsc --noEmit`, `pnpm exec tsc --noEmit -p convex`, `vp lint`, `vp fmt --check` and `vp test`.
- **Tests.** Convex logic is tested with `convex-test` under `convex/**/*.test.ts`. Pure helpers are tested next to their source: `src/**/*.test.ts` for frontend helpers, and `convex/**/*.test.ts` for helpers shared with the backend (for example `convex/shared/`).
- **Configuration.**
  - External services (Google OAuth, Anthropic, Firecrawl, Bright Data, ScrapingBee, Resend, Paystack) are read from environment variables. They are listed in `.env.example`, and in `docs/env.md` with where each one is set (the Convex dashboard or `.env.local`).
  - Code must not crash at import time when a key is missing. It fails with a clear error only when that feature is used.
- **No secrets in the repo.**
- **Credits.** Every movement of credits is a row in `creditLedger`, and `users.credits` is only changed alongside a ledger row in the same mutation.

## Slice 1: auth, users, schema and app shell

Delivers:

- Better Auth through `@convex-dev/better-auth`, with Google as the only social provider.
- The `api/auth/$` route.
- A `users` table, linked to the auth user by `authId`, with `role: 'user' | 'admin'`, `credits` (integer hundredths of a credit, so 0.5 credits is stored as 50), `createdAt` and per-user settings (notification settings, auto top-up, key-failure policy).
- A dev/test-only email + password sign-in, enabled by `DEV_PASSWORD_LOGIN=true` on the Convex deployment and `VITE_DEV_PASSWORD_LOGIN=true` in `.env.local`, so the app can be exercised without Google OAuth credentials. Production stays Google-only.
- On first sign-in:
  - Create the `users` row.
  - Grant 2 welcome credits, with a ledger row of kind `welcome`.
  - Set `role` to `admin` when the email is listed in the `ADMIN_EMAILS` Convex environment variable, which is comma-separated and case-insensitive.
- The **full Convex schema** for every table in the ADR, so later slices only add functions.
- The app shell:
  - A left sidebar with "New chat", the list of conversations, the credits balance, and links to Dashboard and Settings.
  - A sign-in page.
  - Signed-out users are sent to sign-in on every route except `/`, `/sign-in` and `/listings/$id`.
- The settings dialog, opened with `?settings=<tab>`. Its tabs are `account`, `credits`, `buy`, `notifications` and `providers`. Each tab is a placeholder until its slice.
- The template demo routes and components (`src/routes/demo`, `demo-*`, guitars, todos and products) are removed.

Acceptance:

1. `convex/schema.ts` defines all of these tables: `users`, `creditLedger`, `conversations`, `messages`, `listings`, `listingSnapshots`, `searchPages`, `scrapeJobs`, `siteConfigs`, `rawPages`, `favorites`, `notifications`, `listingDuplicates`, `duplicateVotes`, `listingGroups`, `refreshUsage`, `payments`, `providerCredentials`, `counters` (running totals such as raw-page bytes) and `oauthStates` (PKCE state for OAuth connects). Each has the indexes its queries use.
2. A test shows that the first `ensureUser` call for a new auth user creates a `users` row with 2 credits and one `welcome` ledger row, and that a second call creates neither.
3. A test shows that an email in `ADMIN_EMAILS` gets `role: 'admin'`, and that other emails get `user`.
4. `?settings=credits` opens the dialog on the Credits tab. Closing the dialog removes the parameter.
5. No `demo` route or file remains.

## Slice 2: `fetchPage` and the provider trial

Delivers:

- `convex/scraping/providers.ts`: `scrapeWithProvider(url, { provider, apiKey?, country? })`, which returns `{ markdown, finalUrl, statusCode, provider }` or throws a typed `ScrapeError` with `kind: 'blocked' | 'not_found' | 'rate_limited' | 'timeout' | 'provider_error'`. `configuration: true` marks our own setup problems (missing or rejected key, no credits), which never count against a site.
- Firecrawl (`POST /v2/scrape`), Bright Data Web Unlocker (`POST ub.api.brightdata.com/request`, HTML converted to markdown) and ScrapingBee (`GET /api/v1` with `return_page_markdown`) behind that one interface. A short page matching a known challenge phrase ("Just a moment…", captcha) counts as `blocked`.
- `convex/scraping/fetchPage.ts`: `fetchPage(ctx, url, { userKey?, provider? })` (a user key is only used when it is for the provider chosen for the site) for Convex actions. It picks the site's configured provider, or the fallback after two `blocked` errors in a row for that site, records each outcome on the site, and retries once with the fallback when that switch happens. Firecrawl has no Nigerian exit IPs, so the site's country is only passed to the fallbacks.
- `scripts/scrape-trial.ts`:
  - Takes a JSON file of sites and URLs and fetches about 20 pages per site with each provider that has a key.
  - Writes success rates and failure kinds to `docs/scrape-trial.md`.
  - It needs real keys, so running it is a manual step for the user.
- A seed list of `siteConfigs` (`npx convex run siteConfigs:seedSites`, idempotent) for the portals named in the old agent's tasks config. `zillow.com`, `realtor.com` and `redfin.com` are seeded with `enabled: false`.

Acceptance:

1. Unit tests with a mocked `fetch` cover each provider's request shape and the mapping of its errors to `ScrapeError` kinds.
2. A test shows that a site falls back to its configured fallback provider after two consecutive `blocked` results, and that one success resets the count.
3. `fetchPage` refuses a URL whose host is not an enabled site, by throwing `ScrapeError` of kind `blocked` before any network call.
4. The trial script exists, documents how to run it, and has not been run (no keys).

## Slice 3: extraction into listings, snapshots and raw pages

Delivers:

- `convex/shared/listing.ts` (shared with the app): the Zod schema from the ADR (price, rooms, location, property type enum, images, amenities, contact, listed date, raw text, status), a smaller card schema for search results, and `volatileChanged`.
- `normalizeListingUrl(url)`: lower-cases the host, removes `www.`, removes tracking parameters (`utm_*`, `fbclid`, `gclid`, `ref`), sorts the remaining query parameters, and removes the trailing slash and the hash.
- An extraction action that uses TanStack AI structured output with that schema, on our server key, never a user's key.
- `convex/listings/store.ts`: `saveDetail` (the `upsertListing` of this slice), `saveSearchPage` and `markRemoved`:
  - Inserts or updates the listing by normalised URL.
  - Writes a `listingSnapshots` row only when a volatile field (price amount, currency or period, status, availability) changed, or when the listing is new.
  - Sets `lastScrapedAt`, and `detailScrapedAt` when the full page was read.
- Search-page extraction: a results page becomes a list of listing URLs plus partial fields (cards). A card never overwrites richer detail fields; it only updates price and status and fills blanks. Cards from other hosts are dropped.
- `convex/listings/pipeline.ts`: internal actions `scrapeListing` and `scrapeSearchPage` that run fetch → extract → store. A `not_found` page marks a known listing removed.
- The extraction model is `EXTRACTION_MODEL` (default `claude-haiku-5-5`).
- Raw markdown is stored in Convex file storage, with a `rawPages` row (`storageId`, `size`, `listingId` or `searchPageId`, `lastAccessedAt`). One raw page is kept per owner, and a `rawPageBytes` counter tracks total size for the slice 11 storage budget.

Acceptance:

1. A table-driven test for `normalizeListingUrl`.
2. Tests show that `upsertListing`:
   - Called twice with identical data, creates one listing and one snapshot.
   - Called with a changed price, creates a second snapshot.
   - Called with a changed description only, creates no new snapshot.
3. A test shows the schema rejects an unknown property type and accepts a price with an `amount` of null (price on request).
4. Extraction does not run at import time and errors clearly when `ANTHROPIC_API_KEY` is missing.

## Slice 4: agent tools and the chat UI

Delivers:

- A chat server route at `/api/chat`:
  - Requires a session.
  - Charges 0.5 credits per user message, through a ledger row of kind `chat`, before calling the model. A user's own AI key skips the charge in slice 13.
  - Refuses with HTTP 402 when the balance is below 0.5.
- Conversation and message persistence in Convex.
- Agent tools:
  - `searchListings(params)`:
    - Searches the index first.
    - Its params are the normalised search parameters from the ADR (site, country, city or area, property type, bedroom range, price range, currency, buy or rent).
    - It returns listing IDs plus a `sources` summary.
    - It treats a cached `searchPages` row for the same parameter hash as fresh for 6 hours, or the site's own setting.
  - `scrapeSearchPage(site, params)`: a live search on one site. It goes through `scrapeJobs` (slice 6) and caches the result under the parameter hash.
  - `getListing(id)`.
- `searchParamsKey(params)`: a stable hash of the sorted, normalised parameters. The same search worded differently gives the same key.
- The chat UI:
  - New-chat page with suggested prompts.
  - Message list.
  - Each assistant message has a collapsed "Searched" summary line ("9 from index · 2 sites checked live") that expands to show each source.
  - **Up to 3 listing cards inline** and a "View all N" button that opens the **properties panel**.
- Cards come from listing IDs through live Convex queries. They show the image, title, area, price, any price change since the first snapshot, bedrooms and bathrooms, type, a freshness dot (green under 24 hours, amber up to 7 days, red after that), the number of sources when grouped, ♡ and ↗.

How it is built:

- `src/routes/api/chat.ts` reads the session token, calls `chat.beginTurn` (charge plus the stored user message), runs the agent from `src/server/agent.ts`, and stores the reply with `chat.finishTurn`. If the model call fails, `chat.refundTurn` returns the 0.5 credits once.
- `beginTurn`, `finishTurn`, `refundTurn` and `search.liveSearch` take `CHAT_SERVER_SECRET` as well as the user's identity, so a browser can't skip the charge, refund itself or scrape on our keys.
- Messages keep the TanStack AI UI message plus `listingIds` and a `searchSummary`. The UI reads both the "Searched" line and the cards from the message's tool results with one helper, `src/lib/chat/turn-results.ts`.
- A site can be searched live only when it has a `searchUrlTemplate` (seeded for PropertyPro and Nigeria Property Centre; admins can add templates for other sites).
- Missing chat settings return HTTP 501, which the chat client doesn't retry, and the client never re-sends a request on its own, because each one is charged.
- `searchParamsKey` leaves out `site`, so a page stored by a live search on one site is found by the next identical search.
- `src/server/chatRoute.test.ts` drives `handleChat` over HTTP with Convex, auth and the model replaced: 401, 402 and 501 answers, and which turn mutations (charges, refunds) each path runs.

Acceptance:

1. A test shows `searchParamsKey` is order-independent and ignores case and whitespace in location strings.
2. A test shows that `searchListings` returns indexed listings that match the filters and excludes listings whose status is `removed`, `sold` or `let`.
3. A test shows that a chat turn charges exactly 0.5 credits with one ledger row, and is refused when the balance is too low.
4. The `~!J` format is not used anywhere.
5. The properties panel and inline cards render from listing IDs, not from copied listing data.

## Slice 5: listing views, freshness and refresh

Delivers:

- A compact listing view inside the properties panel, with ← Back, ♡, ↗ and ⤢ (opens `/listings/$id`).
- `/listings/$id`, which is public:
  - Gallery, details, amenities, contact.
  - Sources with each one's price and freshness.
  - An "Updated X ago" badge, Refresh, Watch.
  - Price history from snapshots.
  - Possible duplicates with voting (slice 10).
- Viewing the page sets `listings.lastAccessedAt`. Nothing else updates it.
- Refresh:
  - **One-hour cooldown per listing.** Within the cooldown it returns the current data and charges nothing.
  - **20 free refreshes per user per day.** After that, each refresh costs 0.1 credits, with a ledger row of kind `refresh`.
  - It is refused when the balance is too low.

How it is built:

- `convex/listings/refresh.ts` splits a refresh into three steps. `claim` (a mutation) checks the cooldown, counts the day's free refreshes in `refreshUsage`, charges when needed and marks the listing as refreshed, all in one transaction, so two clicks can't both pass. The action then scrapes. If the scrape fails, `release` gives back the free refresh or the 0.1 credits and restores the listing's previous refresh time.
- The cooldown counts from the later of the last detail scrape and the last refresh.
- `listings.queries.page` is public and returns the listing, its price history, its first recorded price (read separately, so a long history doesn't hide it), its sources and when the cooldown ends. `recordView` writes `lastAccessedAt` on the listing and its raw page at most once every 10 minutes.
- Watch is shown but disabled until slice 8; possible duplicates arrive with slice 10.

Acceptance:

1. Tests cover:
   - Cooldown: a second refresh within the hour does not scrape and does not charge.
   - The 21st refresh in one day charges 0.1 credits.
   - An empty balance refuses a paid refresh.
2. A test shows that a page view updates `lastAccessedAt`, and that search and refresh do not.
3. `/listings/$id` renders without sign-in. Refresh, Watch and voting prompt signed-out users to sign in.

## Slice 6: scrape jobs, back-off and site config

Delivers:

- `scrapeJobs`:
  - Keyed by normalised URL, or by the search-page key.
  - Statuses: `queued`, `running`, `succeeded` and `failed`.
  - A request for a URL with a queued or running job returns that job instead of starting a new one.
- Failures:
  - Retried with exponential back-off.
  - Each failure increments the site's `consecutiveFailures`.
  - When a site passes a threshold, it is marked `backoffUntil` and skipped until then.
- `siteConfigs`:
  - Holds the provider, fallback provider, listing TTL (24 hours), hard limit (7 days), search-page TTL (6 hours), whether the site is enabled, and the failure counters.
  - Code reads it, with the ADR defaults when a field is missing.

How it is built:

- `convex/scraping/jobs.ts` keeps one `scrapeJobs` row per key (the normalised listing URL, or `search:<site>:<params key>`). `claim` runs in one transaction: it joins a running job, or takes the row over and runs it. Refresh and the agent's live search both scrape through `scrapeListingJob` and `scrapeSearchPageJob`; a request that joins waits for the running job (up to 90 seconds) and gets its result.
- A failure that may pass (timeout, rate limit, provider error, a block) puts the job back to `queued` and schedules a retry after 30s, 1m, then 2m, for 4 attempts in all. Configuration problems, pages that are gone and sites in back-off are not retried. A request for a job waiting on a retry runs it straight away. Retries only run on our keys, since a user's key is never stored on a job.
- A running job older than 10 minutes is treated as abandoned and can be taken over.
- Each run of a job has a `run` number, bumped when a finished job starts again. Results and retries carry it, so a retry scheduled by an older run can't touch a newer one.
- Blocks count toward a site's back-off as well as toward switching to the fallback provider.
- Back-off (`convex/scraping/backoff.ts`): from the fifth consecutive failure a site gets `backoffUntil`, 15 minutes at first and doubling with each further failure, up to a day. Any success clears it. `claim`, scheduled retries and `fetchPage` all skip a site in back-off.
- Freshness windows come from `siteConfigs` through `resolveTtls`, with the defaults for unset fields. Cards and the listing page carry each site's windows, so the freshness dot uses them.

Acceptance:

1. A test shows that two concurrent requests for one URL produce one job.
2. A test shows that a failed job schedules a retry with a growing delay, and that a site in back-off is skipped.
3. Tests show that TTLs come from `siteConfigs` when they are set, and fall back to the defaults when they are not.

## Slice 7: credits ledger and the Credits & usage tab

Delivers:

- A single `applyCredit(userId, delta, kind, meta)` helper. Kinds:
  - `welcome`, `chat`, `refresh`, `recheck`
  - `purchase`, `auto_topup`
  - `admin_adjustment`, `refund`
- The Credits tab:
  - Balance, credits used this month, and free refreshes used today.
  - Spending by kind over 30 days.
  - The activity log, paginated and filterable by kind, with CSV export.

How it is built:

- `applyCredit(ctx, userId, delta, kind, description, refId?)` in `convex/lib/credits.ts` (from slice 4) is the only writer of balances. A refund's `refId` is the charge's ledger ID.
- `convex/credits.ts`: `summary` (balance, net use this UTC month, free refreshes today, spending by kind over 30 days, with refunds taken off the kind they reverse), `activity` (paginated, newest first, optional kind filter on the `by_user_kind` index) and `exportActivity` (the same filter, up to 10,000 rows).
- `applyCredit` also adds every chat, refresh and re-check charge (and takes off its refunds) to a `dailySpend` row per user, UTC day and kind, so `summary` reads at most 31 rows per kind however many charges there were. `credits.rebuildDailySpend` rebuilds the rows from the ledger, in pages, up to a cutoff fixed when it starts; charges after that are already counted by `applyCredit`, so nothing counts twice.
- The CSV is built in the browser by `ledgerCsv` in `convex/shared/ledger.ts`, from exactly the rows `exportActivity` returns. Fields that start like a spreadsheet formula are prefixed with `'`.

Acceptance:

1. A test shows that `applyCredit` refuses a debit that would make the balance negative, and leaves no ledger row.
2. A test shows that the balance always equals the sum of the user's ledger rows, after a mixed sequence of charges.
3. The CSV export contains exactly the filtered rows.

## Slice 8: favorites, re-checks, dashboard, notifications and Resend

Delivers:

- Favorites:
  - Fields: `userId`, `listingId`, `checkFrequency`, `lastCheckedAt`, `nextCheckAt`, `paused`.
  - `checkFrequency` is one of `none`, `6h`, `12h`, `24h`, `72h` or `7d`, and defaults to `24h`.
- Re-check cron:
  - Every 15 minutes, it checks favorites that are due.
  - **A re-check is free when the listing is already fresh within its TTL**, and no scrape happens.
  - Otherwise it charges the per-check price: 6h 0.10, 12h 0.08, 24h, 72h and 7d 0.05.
  - When the balance is empty, it pauses the favorite and notifies the user.
- Notifications:
  - A `notifications` row is created for each snapshot change on a favorited listing.
  - Kinds: `price_drop`, `price_rise`, `status_change` (sold, let or removed), `back_on_market` and `low_credits`.
- The dashboard:
  - Stat cards: watching, price drops this week, gone, and free refreshes left.
  - A change feed filterable by kind.
  - A favorites table with price, change, status, when last checked, an inline frequency dropdown, and actions (↻ ↗ ✕).
  - A note when the listing is also on other sites.
  - An unread badge on the sidebar's Dashboard link.
- The Notifications settings tab:
  - Per kind, whether it shows in the app and whether it is emailed.
  - Defaults: email for price drop and sold or let only.
  - Email timing: `instant`, `daily`, `weekly` or `monthly`, with a time of day, and a weekday for weekly.
- Emails through the `@convex-dev/resend` component:
  - Instant emails, plus a digest cron that groups unsent notifications by the user's chosen timing.
  - Each email has a link to `/?settings=notifications`.

How it is built:

- `convex/favorites.ts`: add, remove and `setFrequency` (which also resumes a paused favorite), `watchedIds` for ♡ states, and `list` for the dashboard. ♡ on cards and in the panel, and Watch on the listing page, all use `FavoriteButton`.
- `convex/recheck.ts`: the 15-minute cron takes up to 100 due favorites (leasing them for 15 minutes so a dead run can't lose them), groups them by listing and schedules one `recheckListing` per listing. Inside a group, the first stale favorite pays and scrapes through the job queue; the rest then find the listing fresh and pay nothing. A failed scrape is refunded once.
- Snapshots notify watchers: `snapshot()` in `listings/store.ts` calls `notifyWatchers`, which turns the change into `price_drop`, `price_rise`, `status_change` (sold or let), `removed` (taken down; in the app only by default) or `back_on_market` notifications (`listingChanges` in `shared/notifications.ts`). `notifyUser` applies each user's per-kind settings, with defaults for kinds added after they saved them (`withDefaults`). Up to 200 watchers are notified in the same mutation; a listing with more hands them to `favorites.notifyWatchersBatch`, which pages through them all.
- Email goes through `deliverEmail` in `convex/lib/email.ts` (the Resend component). Without `RESEND_API_KEY` and `EMAIL_FROM` nothing is sent and notifications stay `pending`, so nothing is lost. `emails.sendInstant` handles `instant` timing; the hourly `emails.sendDigests` pages through pending notifications 1,000 at a time and, for each due user it meets, reads all their pending ones through `by_user_email`, sends one email (up to 500; `emails.sendDigestRest` sends any more straight away) and marks them sent. While a digest's later emails are still going, the user's `digestRestUpTo` holds its cutoff, so if one fails the next hourly run finishes that digest whatever the cadence (and, in a due hour, sends what has come since in the same pass).
- The dashboard counts the week's price drops through the `by_user_kind` index, exactly up to 999 (shown as "999+" beyond). Users who aren't due are skipped, so they never hold up the rest.
- Opening the dashboard marks in-app notifications read, which clears the sidebar badge. Past 500, `dashboard.markReadRest` marks the rest in scheduled batches.
- Low credits emails are off by default, matching the defaults above (email for price drops and sold or let only).

Acceptance:

1. Tests cover:
   - A re-check of a fresh listing charges nothing.
   - A due re-check charges the right price for its frequency.
   - An empty balance pauses the favorite and creates a `low_credits` notification.
2. A test shows a price drop on a favorited listing creates a `price_drop` notification for each user watching it.
3. A test shows the digest groups a user's pending notifications into one email, marks them as sent, and respects the chosen timing.

## Slice 9: Paystack, Buy credits and auto top-up

Delivers:

- Credit packs in a config file, priced in naira (for example 10, 50 and 120 credits).
- `initializePayment(packId)` calls Paystack's initialize endpoint, creates a pending `payments` row and returns the authorisation URL.
- A Convex HTTP route at `/paystack/webhook`:
  - Verifies `x-paystack-signature`, the HMAC-SHA512 of the raw body with the secret key.
  - On `charge.success`, credits the pack exactly once, idempotently by reference, with a `purchase` ledger row.
  - Stores the authorisation code for auto top-up when it is reusable.
- Auto top-up:
  - Off by default.
  - When a debit leaves the balance below the user's threshold, it charges the saved authorisation for the chosen pack, through a scheduled action.
- The Buy credits tab: packs, auto top-up controls, the re-check price table, and receipts (a payments list).

How it is built:

- Packs live in `CREDIT_PACKS` in `convex/shared/pricing.ts`.
- `payments.initializePayment` checks Paystack is configured, records a pending payment and returns Paystack's checkout URL. Paystack sends the user back to `/dashboard?settings=buy`.
- `convex/paystackWebhook.ts` (routed at `/paystack/webhook`) checks the signature before parsing the body. `payments.applyChargeSuccess` credits by reference, once, and refuses a charge below the pack price. The webhook answers 501 when `PAYSTACK_SECRET_KEY` is missing.
- Auto top-up: `applyCredit` calls `maybeScheduleAutoTopup` (`convex/lib/autoTopup.ts`) after every debit. Under the threshold, with a saved reusable card, it records a pending `auto_topup` payment and schedules `payments.chargeAutoTopup`, which calls Paystack's `charge_authorization`. A pending top-up from the last 15 minutes blocks another; it is found through the `by_user_kind_status` index, so other payments can't hide it. The webhook for the same reference is then a no-op.
- Before charging, `chargeAutoTopup` checks that auto top-up is still on and the account still exists, so switching it off cancels a queued charge.
- Removing the saved card turns auto top-up off.

Acceptance:

1. A test shows that a webhook with a bad signature is rejected (401) and changes nothing.
2. A test shows that the same `charge.success` delivered twice credits once.
3. A test shows that auto top-up is scheduled when the balance falls below the threshold, and not when auto top-up is off.

## Slice 10: duplicate scoring, voting and listing groups

Delivers:

- `scoreDuplicatePair(a, b)`, a pure function returning `{ score, reasons[] }`. It compares:
  - Price within 5%, the same bedrooms, bathrooms and property type, and the same area or city.
  - Title similarity, and whether the phone numbers or image URLs overlap.
- Image hashing is noted as a follow-up and not built.
- On listing insert, or a change to a key field, a scheduled job scores candidates from the same city and property type, and creates `suggested` pairs at or above the threshold.
- Voting:
  - One vote per user per pair, which can be changed.
  - Only users whose accounts are at least 24 hours old and who have at least one conversation are eligible.
  - A pair is decided at 20 or more eligible votes with at least 75% agreement, becoming `confirmed` or `rejected`.
  - A decided pair reopens if agreement drops below 60%.
  - Admins can override.
- `listingGroups`:
  - A confirmed pair joins or merges groups transitively. A reopened or rejected pair rebuilds the groups it touched.
  - Search returns one card per group, with its sources.

How it is built:

- `scoreDuplicatePair` lives in `convex/shared/duplicates.ts`; the threshold is 0.6.
- `convex/listings/store.ts` calls `duplicates.scheduleScoring` when a listing is created or a scoring field changes. `duplicates.scoreListing` compares it with up to 200 listings of the same city and property type and inserts `suggested` pairs.
- `duplicates.vote` stores one vote per user per pair, updates the eligible counts (`isEligibleVoter`) and sets the status through `statusFromVotes`. An admin override (`adminDecide`) holds the status until an admin sets it back to `suggested`.
- `rebuildGroups` walks confirmed pairs (through the `by_listingA_status` and `by_listingB_status` indexes, so suggestions never crowd them out) from the listings a change touched. Each component keeps the most common existing `groupId` that no other component of the same rebuild kept, so a split really separates. Groups left with one member are deleted. A group can't pass `MAX_GROUP_SIZE` (100) listings: an admin confirmation that would pass it is refused (`GROUP_TOO_LARGE`), votes leave the pair open (an old rejection handed back to such votes becomes `suggested`), and the groups are not changed.
- Any change to a listing's image list (not just the first image) schedules rescoring. A card's source count comes from the group row's `size`, and the listing page lists up to `MAX_GROUP_SIZE` sources, so every member of the largest group shows.
- The listing page reads confirmed and suggested pairs separately, so rejected pairs never use up its limit.
- `yes` and `no` are running counts, adjusted by each vote (a changed vote takes its old one off), so they stay exact however many votes a pair gets. Pairs saved before this (`countsVersion` unset; their totals came from at most 5,000 votes) are recounted from every vote, 2,000 per scheduled step (`duplicates.recountStep`), when they next get a vote or an admin hands them back to the votes. While a recount runs, a vote changes its running totals only for votes it has already counted (later ones it reads as they are), and the status is decided when it ends. Deleting an account removes its votes through `removeVote`, which takes each off whichever totals counted it (the pair's, or a running recount's) and decides an exact pair again in a scheduled `duplicates.redecide`, one transaction per pair, so deleting many votes never stacks group rebuilds in one transaction. Until it runs, the pair's `pendingStatus` holds the status the votes have reached, each removal advancing it from the last, and a new vote starts from it, so the result never depends on which runs first or how many removals come before it. `duplicates.recountVoteTotals` starts a recount for every older pair, 50 pairs per page. A vote saved while its account wasn't eligible waits; each later vote on the pair re-checks the 100 least recently checked waiting votes and counts those whose account now qualifies.
- The listing page shows a "Possible duplicates" section (`PossibleDuplicates.tsx`) with Same / Different votes, the tally, and a note when the viewer's vote doesn't count yet.

Acceptance:

1. Unit tests for `scoreDuplicatePair` with near-identical, different and borderline pairs.
2. Voting tests cover:
   - Ineligible votes are ignored.
   - 20 votes at 75% or more confirm the pair.
   - 20 votes at 70% leave it open.
   - Changing votes so agreement drops below 60% reopens a confirmed pair.
3. A test shows that A–B plus B–C gives one group of three, and that rejecting B–C splits C out.
4. A test shows that search collapses a group into one result.

## Slice 11: storage eviction for raw pages

Delivers:

- The budget comes from the `RAW_PAGE_BUDGET_BYTES` environment variable, defaulting to 5 GB.
- Usage is the sum of `rawPages.size`, kept in a counter row so it isn't recomputed each time.
- A daily cron:
  - Runs when usage passes 80% of the budget.
  - Deletes raw pages whose listing has not been viewed for over 60 days, oldest view first, until usage is below 70%.
  - If that isn't enough, also deletes those unviewed for over 30 days.
  - Never deletes pages viewed within 30 days.
  - If usage is still above 80%, it creates an admin notification.

How it is built:

- `convex/eviction.ts` `run` is a daily cron (02:30 UTC). It reads usage from the `rawPageBytes` counter that `replaceRawPage` keeps in step, and the budget from `RAW_PAGE_BUDGET_BYTES`.
- It walks `rawPages` by `lastAccessedAt`, oldest first, deleting the file and the row and lowering the counter, and stops below 70%. Each run deletes at most 200 pages and schedules the next, first through the 60-day stage, then the 30-day stage.
- `listings.queries.recordView` sets `lastAccessedAt` on the listing's raw page, so a viewed listing keeps it. A re-scrape keeps the listing's last view (or, never viewed, its first save), so re-checks nobody looks at don't keep a page. Search page raw pages age from their last scrape, which only happens when someone searches.
- When both stages run out above 80%, it inserts an `admin_alert` notification, unless one is still unread. `/admin` shows unread alerts at the top, with Dismiss (`admin.alerts`, `admin.dismissAlert`).

Acceptance:

1. Tests cover:
   - Nothing is deleted under 80%.
   - Pages unviewed for over 60 days are deleted first, oldest first, and deletion stops at 70%.
   - The 30-day stage runs only when needed.
   - Pages viewed within 30 days are never deleted.
   - The admin is alerted when usage stays high.
2. A test shows the usage counter stays equal to the sum of `rawPages.size` after inserts and deletes.

## Slice 12: the admin page

Delivers `/admin`, which only admins can open; for anyone else, the server rejects every query and mutation it uses. It shows:

- **Sites table:**
  - Last scraped, success rate over 24 hours and 7 days, back-off state, provider and fallback, enabled.
  - Editable listing TTL, hard limit and search-page TTL.
- **Recent scrape jobs**, failures first.
- **Duplicate pairs** with vote counts, and a confirm or reject override.
- **Storage use** against the budget.
- **Scraping spend:** pages per provider over 30 days, multiplied by each provider's price per page, which is set in config.

How it is built:

- `convex/admin.ts` holds the page's queries (`sites`, `recentJobs`, `duplicatePairs`, `storage`, `scrapingSpend`, `alerts`) and `updateSite` and `dismissAlert`.
- `recentJobs` reads each status through `by_status_updated`, newest change first, so a job that just ran is listed even when its row is old. The 7-day success rate reads the newest 5,000 attempts and is marked "sampled" when it hits that. Each starts with `requireAdmin`. Overrides use `duplicates.adminDecide`.
- Every scrape result is logged in `scrapeAttempts` (site, provider, outcome, and whether a user's own key paid) by `recordSiteOutcome`. Success rates and spend come from it. A daily cron (`admin.pruneScrapeAttempts`) deletes rows older than 31 days.
- Spend counts successful pages paid by us, times `PROVIDER_PRICE_PER_PAGE_USD` in `convex/shared/pricing.ts`.
- `updateSite` takes TTLs in milliseconds (the page edits hours). `null` goes back to the default; windows under 15 minutes, or a hard limit under the listing window, are refused. `resetFallback` returns a site to its primary provider and ends any back-off.
- `/admin` shows a notice instead of the page for non-admins; the server refuses them anyway.

Acceptance:

1. A test shows that every admin query and mutation throws for a non-admin user.
2. A test shows that a `siteConfigs` edit made from the admin page is used by the TTL logic.

## Slice 13: bring your own keys and the Providers tab

Delivers:

- `providerCredentials`, holding:
  - `userId`, `provider`, `kind` (`api_key` or `oauth`), `ciphertext`, `iv`, `last4`, `verifiedAt`, `createdAt`.
  - Providers are `openai`, `anthropic`, `gemini`, `openrouter`, `chatgpt`, `firecrawl`, `brightdata` and `scrapingbee`.
- AES-GCM encryption in Convex actions, with the master key from the `CREDENTIALS_MASTER_KEY` environment variable.
  - Only `last4` reaches the client.
  - A key is verified with a cheap provider call when it is saved.
- OpenRouter OAuth (PKCE).
- Sign in with ChatGPT:
  - Reserved behind an `OPENAI_CHATGPT_CLIENT_ID` feature flag. OpenAI's access for commercial apps is by application, so it shows "coming soon" until the connection is built, whatever the flag says.
- Use of a user's own keys:
  - Their AI access **only pays for chat replies**. Extraction always uses our key.
  - Their scraper key pays for their own live scrapes, refreshes and re-checks.
  - Cooldown and deduplication still apply.
  - It can only reach enabled sites.
  - Results go into the global index without recording whose key fetched them.
- The `onKeyFailure` setting:
  - `fallback_to_credits` (the default) or `stop`.
  - When a ChatGPT plan hits its cap, the user is asked before continuing on credits.
- The Providers tab is shown with a "coming soon" label for each provider whose environment flag is unset.

How it is built:

- `convex/lib/crypto.ts` encrypts with AES-256-GCM (a fresh IV per key) under `CREDENTIALS_MASTER_KEY`. The stored plaintext is JSON: the key, plus the zone for Bright Data.
- `convex/credentials.ts`:
  - `saveApiKey` (action) checks the key with a free provider call (`convex/lib/verifyKey.ts`), then encrypts and stores it.
  - `list` returns only `last4`, check time and availability. A provider is "coming soon" without the master key, OpenRouter without `OPENROUTER_ENABLED=true`, and ChatGPT always (for now).
  - OpenRouter connects through PKCE: `startOpenRouterConnect` stores the verifier in `oauthStates` and returns OpenRouter's URL; `/connect/openrouter` calls `finishOpenRouterConnect`.
  - Sign in with ChatGPT stays "coming soon". TanStack AI's `siwc` helper only allows `127.0.0.1` redirects, so a hosted app needs OpenAI's approval first.
- Chat (`src/routes/api/chat.ts`):
  - The route asks `credentials.chatKey` (server secret only) for the user's AI key: the preferred one, or the first connected in `AI_PROVIDER_ORDER`. With a key, `beginTurn` stores the message with `paidWithKey` and charges nothing.
  - A chosen key that can't be used (it no longer decrypts, or its provider was switched off) comes back as `unusable` with the user's policy, and is handled like a key that failed before replying: `stop` asks before anything is saved, `fallback_to_credits` goes on credits. If the lookup itself fails, the route answers 500 and charges nothing.
  - `src/server/keyFallback.ts` watches the stream. If the key fails before the reply starts, `fallback_to_credits` charges the turn (`chat.chargeTurn`) and runs it on our key. `stop`, or any ChatGPT plan, ends with a `KEY_FAILED` error, and the chat offers "Continue on credits", which resends with `payWith: 'credits'`.
  - Extraction always uses our key.
- Scraping: `userScraperFor` returns the user's key provider when it matches the site's current provider and the site is enabled.
  - Refresh claims then charge nothing and use no free refresh, but still start the cooldown.
  - Re-check claims return `own_key` (never paused for credits).
  - `liveSearch` passes the key to the job.
  - Disabled sites are refused before any charge or fetch.
  - Attempts are logged with `payer: 'user_key'` and no user, so the admin spend leaves them out.

Acceptance:

1. A test shows that encrypt → decrypt round-trips, and that no query returns `ciphertext` or `iv`.
2. Tests show that a chat turn with a working user AI key charges no credits, and that one with a failing key follows `onKeyFailure`.
3. A test shows that a refresh using a user scraper key charges no credits but still respects the cooldown.
4. A test shows that a user key for a disabled site is refused.
