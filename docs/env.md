# Environment variables

Two places hold configuration:

- **`.env.local`**, read by the TanStack Start server and the browser bundle (`VITE_*`).
- **The Convex deployment**, set with `npx convex env set NAME value` or in the Convex dashboard. Convex functions only see these.

In development you can keep everything in `.env.local` (copy `.env.example`): fill the values, then run `pnpm env:push`. It copies every non-empty Convex variable to the deployment named by `CONVEX_DEPLOYMENT`, through a temporary file, and skips empty ones, so nothing already set on Convex is cleared. `pnpm env:push --dry-run` lists the names it would send.

Nothing fails at import time when a key is missing. The feature that needs it throws a clear error when it is used.

## `.env.local`

| Name                                   | Needed for | Notes                                                                      |
| -------------------------------------- | ---------- | -------------------------------------------------------------------------- |
| `CONVEX_DEPLOYMENT`, `VITE_CONVEX_URL` | everything | Written by `npx convex dev`.                                               |
| `VITE_CONVEX_SITE_URL`                 | auth       | The `.convex.site` URL, or `http://127.0.0.1:3211` for a local deployment. |
| `VITE_SITE_URL`                        | auth       | `http://localhost:3000` in development.                                    |
| `ANTHROPIC_API_KEY`                    | chat       | The chat route's model key.                                                |
| `CHAT_MODEL`                           | chat       | Optional. Chat model id; defaults to `claude-sonnet-5-5`.                  |
| `CHAT_SERVER_SECRET`                   | chat       | Same value as on the Convex deployment. `openssl rand -hex 24`             |
| `VITE_DEV_PASSWORD_LOGIN`              | testing    | `true` shows the dev email + password form. Never in production.           |

## Convex deployment

| Name                                       | Slice | Needed for     | Notes                                                                                                |
| ------------------------------------------ | ----- | -------------- | ---------------------------------------------------------------------------------------------------- |
| `BETTER_AUTH_SECRET`                       | 1     | auth           | `openssl rand -base64 32`                                                                            |
| `SITE_URL`                                 | 1     | auth           | The app's public URL, e.g. `http://localhost:3000`.                                                  |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | 1     | Google sign-in | Google Cloud console → OAuth client. Redirect URI: `<SITE_URL>/api/auth/callback/google`.            |
| `ADMIN_EMAILS`                             | 1     | admin role     | Comma-separated, case-insensitive. Applied when a user first signs in.                               |
| `DEV_PASSWORD_LOGIN`                       | 1     | testing        | `true` enables email + password sign-in. Never on production.                                        |
| `ANTHROPIC_API_KEY`                        | 3     | extraction     | Our key. If it fails or is unset, extraction uses the requesting user's AI key, if they saved one.   |
| `CHAT_SERVER_SECRET`                       | 4     | chat           | Same value as in `.env.local`. Only the chat server can charge, refund and run live searches.        |
| `EXTRACTION_MODEL`                         | 3     | extraction     | Optional. Model id for extraction; defaults to `claude-haiku-5-5`.                                   |
| `FIRECRAWL_API_KEY`                        | 2     | scraping       | Primary provider.                                                                                    |
| `BRIGHTDATA_API_TOKEN`, `BRIGHTDATA_ZONE`  | 2     | scraping       | Web Unlocker fallback.                                                                               |
| `SCRAPINGBEE_API_KEY`                      | 2     | scraping       | Fallback where Bright Data refuses a site.                                                           |
| `RESEND_API_KEY`, `EMAIL_FROM`             | 8     | email          | `EMAIL_FROM` like `Realyze <alerts@yourdomain>`. `RESEND_TEST_MODE=false` to send to real addresses. |
| `PAYSTACK_SECRET_KEY`                      | 9     | payments       | Also used to verify webhook signatures. Webhook URL: `<convex.site>/paystack/webhook`.               |
| `RAW_PAGE_BUDGET_BYTES`                    | 11    | storage        | Defaults to 5 GB.                                                                                    |
| `CREDENTIALS_MASTER_KEY`                   | 13    | user keys      | 32 random bytes, base64. `openssl rand -base64 32`                                                   |
| `OPENROUTER_ENABLED`                       | 13    | user keys      | `true` shows "Connect with OpenRouter".                                                              |
| `OPENAI_CHATGPT_CLIENT_ID`                 | 13    | user keys      | Reserved: Sign in with ChatGPT stays "coming soon" until it is built, even when set.                 |

## Production (Vercel)

The app is hosted on Vercel (built with Nitro) and talks to the production Convex deployment. Gitignored `.env.production.local` holds the production values.

- Vercel project variables: `VITE_CONVEX_URL`, `VITE_CONVEX_SITE_URL`, `VITE_SITE_URL`, `ANTHROPIC_API_KEY`, `CHAT_SERVER_SECRET` (same value as on production Convex), and `CONVEX_DEPLOY_KEY` (a production deploy key from the Convex dashboard, Production environment only).
- `vercel.json` sets the build. A production build runs `npx convex deploy --cmd 'pnpm build'`, which deploys Convex functions first and builds the app against that deployment's URL. Preview builds only build the app, against the production Convex URL, and never deploy functions.
- Convex production variables are set with `npx convex env set --prod NAME value`. `pnpm env:push` only targets the development deployment.
- After the first production deploy, run `npx convex run --prod siteConfigs:seedSites '{}'` once.
- Set the Paystack webhook to `https://<deployment>.convex.site/paystack/webhook`, and add `<SITE_URL>/api/auth/callback/google` to the Google OAuth client.
