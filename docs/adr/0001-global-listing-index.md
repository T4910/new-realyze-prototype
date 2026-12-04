# A global listing index in Convex, filled lazily from chat

Realyze used to scrape portals on every chat message and pass listings around as `~!J[...]~!J` JSON blobs inside assistant replies, so nothing was reused and nothing could show how fresh it was. We decided to keep one global catalogue of every listing we scrape, stored in Convex. The agent searches that index first and only scrapes live when data is missing or stale. Every listing and site records when it was last scraped.

## Decisions

**Catalogue and identity**

- One global `listings` table. Chats and favorites reference listing IDs.
- A listing's identity is its normalised details URL.
- Duplicates found across portals are never merged. See Duplicates below.

**How it fills**

- Lazily, from chat, for now. It is designed so a proactive crawler can be added later without changing the schema.

**Extraction**

- Each scraped page is turned into a schema with TanStack AI structured output and Zod, at scrape time:
  - price `{amount, currency, period}` plus the raw text
  - bedrooms and bathrooms as integers
  - location `{country, region, city, area, raw}`
  - property type from a fixed list
  - images, amenities, contact, listed date and the raw text
- There is no AI summary field for now.

**Freshness**

- Fields are either **volatile** (price, status, availability) or **stable**. Only volatile fields expire.
- Defaults:
  - A listing is fresh for 24 hours, with a hard limit of 7 days.
  - A cached search page is fresh for 6 hours.
- The defaults can be overridden per site in `siteConfigs`.
- The UI always shows "as of …".
- History is a current record plus change-only `listingSnapshots` of the volatile fields.
- Listings that disappear get `status: removed | sold | let`. They are kept, but left out of new searches.

**Search**

- Convex filters plus a full-text search index. No vector search yet.
- Cached search pages are keyed by a stable hash of normalised parameters, not the raw query text: site, country, city or area, property type, bedroom range, price range and currency, and buy or rent.

**Scraping**

- Scraping runs in Convex actions behind a `fetchPage(url)` interface.
- Firecrawl is the primary provider.
- The fallback applies per site, or after Firecrawl is blocked twice. It is Bright Data Web Unlocker, or ScrapingBee where Bright Data's compliance rules refuse a site.
- Zillow, Realtor.com and Redfin start disabled because of their terms of service and anti-bot risk.
- Before committing to a provider, we trial about 20 pages per site.
- `scrapeJobs`:
  - Each URL has at most one in-flight job, and other requests for it wait on that job.
  - Failures back off exponentially and feed into site health.

**Refresh**

- Users can refresh a listing manually. Each listing has a one-hour cooldown, and everyone shares the refreshed result.
- Users get 20 free refreshes a day. After that, each costs 0.1 credits from the same balance as chat messages.
- Favorites are re-checked on their own `check_frequency` by Convex crons.
- Every scheduled re-check costs credits, and shorter intervals cost more per check.
- Users can be notified of changes to their favorites in the app and by email through Resend, choosing which kinds of change trigger an email. Email timing is set in settings: as it happens, or a daily, weekly or monthly digest.
- Credits are bought through Paystack, priced in naira, as packs with optional auto top-up. There are no subscriptions.

**Duplicates**

- Rule scoring suggests pairs, with image hashing added later. There are no embeddings.
- Every suggested pair is shown to users as a "possible duplicate" with vote buttons. Nothing waits on an admin.
- A pair is decided at 20 or more eligible votes with at least 75% agreement, and reopens if agreement drops below 60%.
- Votes from accounts younger than 24 hours, or with no chats, don't count.
- Admins can override a decision.
- Confirmed pairs join a transitive `listingGroups` cluster. Search shows one card per group, listing every source. Each listing keeps its own row, history and URL, so a wrong decision can be undone.

**Raw pages**

- Scraped markdown is kept in Convex file storage. A `rawPages` table tracks each file's size and the listing's `lastAccessedAt`, which only a view of the listing page updates.
- Storage has a 5 GB budget, with a daily cron:
  - It runs when usage passes 80%.
  - It deletes raw pages unviewed for over 60 days, oldest first, until usage is below 70%.
  - If needed, it then deletes pages unviewed for over 30 days.
  - It never deletes pages viewed within 30 days, and alerts the admin if usage is still too high.

**Access**

- Better Auth through `@convex-dev/better-auth`, with Google sign-in only.
- `users.role` is `user` or `admin`. Admins are set by the `ADMIN_EMAILS` environment variable.
- New users get 2 credits.
- `/listings/$id` is public.
- Chat, refresh, votes and favorites need sign-in.

**Bring your own keys** (a later slice)

- Users can connect their own AI access: Sign in with ChatGPT, OpenRouter OAuth, or OpenAI, Anthropic or Gemini keys. It only pays for chat replies. Extraction always runs on our key, because it needs structured output that plan-backed requests don't allow and it feeds the shared catalogue.
- Users can add their own Firecrawl, Bright Data or ScrapingBee key, which then pays for their live scrapes, refreshes and re-checks.
  - The results go into the global index without showing whose key fetched them.
  - Cooldown and deduplication still apply.
  - Their key can only reach enabled sites.
- Keys and OAuth tokens are encrypted with AES-GCM in Convex actions, with the master key in a Convex environment variable. Only the last 4 characters are shown, each key is verified when saved, and keys are never sent to the client or logged.
- If a user's key fails, a per-user setting chooses between falling back to credits (the default) and stopping. When a ChatGPT plan hits its cap, the user is asked before continuing on credits.

**Admin page**

- A sites table: last scraped, success rate over 24 hours and 7 days, back-off state, provider, enabled, and freshness settings.
- Recent scrape jobs, failures first.
- Duplicate pairs with vote counts and an override control.
- Storage use against the budget.
- Scraping spend by provider.

**Fresh start**

- This is a new project. Nothing is migrated from the old Django/Postgres deployment.

## Considered Options

- **Separate catalogues per user or per chat.** Rejected, because the same listing would be scraped again for every user.
- **Proactive crawling of every supported site.** Deferred, because of cost and anti-bot exposure before we know which sites matter.
- **Auto-merging duplicates.** Rejected, because a wrong merge destroys a listing's history and sources. Grouping is reversible.
- **An admin review queue for duplicates.** Rejected in favour of crowd voting, to keep admin work near zero.
- **Convex Auth.** Rejected, because it is in beta and its SSR support targets Next.js. Better Auth's Convex component has a TanStack Start guide.
- **A fixed 90-day deletion for raw pages.** Rejected in favour of deletion driven by storage pressure and when the listing was last viewed.
