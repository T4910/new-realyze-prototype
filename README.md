# Realyze

Realyze finds property to rent or buy by chatting with an AI. You describe the place you want in plain words, for example "a 3 bedroom flat in Lekki under ₦5m a year". Realyze searches the listings it already holds and the property sites it reads live. It answers with a short summary and cards you can open, watch and compare.

Try it at **[new-realyze-prototype.vercel.app](https://new-realyze-prototype.vercel.app)**. Sign in with Google and you get 2 free credits, enough for 4 chat messages.

This is a rebuild of Realyze, a hackathon project. The original is at [realyze.floo.com.ng](https://realyze.floo.com.ng), and its code is at [github.com/T4910/realyze](https://github.com/T4910/realyze). The first version used React with a Django backend. This one uses TanStack Start and Convex. It adds live scraping of property sites, price tracking, credits, and the option to use your own AI and scraper keys.

## What you can do

### Search by chatting

- Ask in your own words. The AI turns the request into a search by city, area, property type, rent or sale, bedrooms and budget.
- It searches the Realyze index first. When the index has fewer than 5 good matches, it reads up to 2 property sites live.
- Each reply ends with a "Searched" line that lists where the results came from.
- Up to 3 listing cards show under each reply. "View all" opens the rest in a side panel.

### Check a listing

- Each listing has its own page with photos, price, rooms, location, amenities and the agent's contact details.
- A coloured dot shows how fresh the data is: green under a day old, amber up to a week, red after that.
- Refresh reads the listing page again. You get 20 free refreshes a day, then each one costs 0.1 credits. Each listing can be refreshed once an hour.
- The price history shows every change Realyze has recorded.
- When the same property is listed on more than one site, Realyze groups the copies. Signed-in users can vote on whether two listings are the same property.

### Watch listings

- Tap ♡ on a listing to watch it. Realyze checks it again every 6 hours, 12 hours, day, 3 days or week, as you choose.
- A check costs 0.05 to 0.10 credits. It is free when the listing was read recently.
- You get a notice when the price drops or rises, when the property is sold or let, when it is taken down, and when it comes back.
- Notices show on the dashboard and can be emailed to you instantly or in a daily, weekly or monthly digest.

### Credits

| Action                                    | Cost                 |
| ----------------------------------------- | -------------------- |
| A chat message                            | 0.5 credits          |
| A refresh after the 20 free ones each day | 0.1 credits          |
| A scheduled check of a watched listing    | 0.05 to 0.10 credits |

- New accounts start with 2 credits.
- You can buy packs of 10, 50 or 120 credits in naira through Paystack. Larger packs cost less per credit.
- Auto top-up buys a pack for you when your balance runs low.
- When a reply or a scrape fails, Realyze gives the credits back.
- The Credits tab in Settings lists every charge and refund. You can export the list as a CSV file.

### Use your own keys

The Providers tab in Settings takes your own API keys. Keys are encrypted, and the app only shows their last 4 characters.

- **AI keys.** Anthropic, OpenAI, Google Gemini, or OpenRouter through a sign-in. With your own AI key, chat messages are free. If Realyze's AI is unavailable, it reads listing pages with your key instead.
- **Scraper keys.** Firecrawl, Bright Data or ScrapingBee. Your key pays for your own live searches, refreshes and checks on sites that use that provider, so they cost no credits.

If Realyze's AI or scraping provider stops working, the app tells you and links to the Providers tab, where you can add your own key.

### Sites

Realyze reads Nigeria Property Centre, PropertyPro, NaijaHouses, Rightmove, Zoopla, leboncoin and SeLoger. Live search from chat works on Nigeria Property Centre and PropertyPro today. Admins can turn sites on and off and add live search for more of them.

### Feedback

The Feedback button at the bottom of the sidebar sends your message straight to the maintainer. It takes up to 5 messages a week from each user. For anything more, email ttaiwo4910@gmail.com.

## Run it locally

You need a current Node.js LTS release and pnpm.

```bash
pnpm install
cp .env.example .env.local   # then fill in the values
pnpm start:convex            # pushes your env to Convex and runs it
pnpm dev                     # in a second terminal, on http://localhost:3000
```

`docs/env.md` lists every environment variable, where it goes and where to get it. Without Google keys, set `DEV_PASSWORD_LOGIN=true` to sign in with an email and password on localhost.

Run the checks before you push:

```bash
pnpm exec tsc --noEmit
vp lint
vp fmt --check
vp test
```

## How it is built

- **App.** TanStack Start with file routes, TanStack Query and Tailwind CSS.
- **Backend.** Convex holds the database, the scrape jobs, the crons and the credit ledger.
- **AI.** TanStack AI runs the chat agent and the structured extraction of listing pages. Chat uses Claude Sonnet and extraction uses Claude Haiku, unless the user brings their own key.
- **Scraping.** Firecrawl, Bright Data and ScrapingBee sit behind one interface. A site falls back to its second provider after it blocks the first, and it backs off after repeated failures.
- **Auth.** Better Auth through `@convex-dev/better-auth`, with Google sign-in.
- **Payments and email.** Paystack for credits, and Resend for notification and feedback emails.

Production runs on Vercel. Every push to `main` deploys the Convex functions first, then the app.

`docs/slices.md` describes each part of the build in detail, and `docs/adr/` records the main design decisions.
