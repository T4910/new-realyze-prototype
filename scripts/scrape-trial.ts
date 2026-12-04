/**
 * Provider trial: fetch ~20 pages per site with each provider and record the
 * success rate, before committing to a provider per site (ADR 0001).
 *
 * Needs real keys, so it is a manual step:
 *
 *   cp scripts/trial-urls.example.json scripts/trial-urls.json   # ~20 listing/search URLs per site
 *   FIRECRAWL_API_KEY=… BRIGHTDATA_API_TOKEN=… BRIGHTDATA_ZONE=… SCRAPINGBEE_API_KEY=… \
 *     node scripts/scrape-trial.ts [scripts/trial-urls.json] [firecrawl,brightdata,scrapingbee]
 *
 * Providers without a key are skipped. Results are written to docs/scrape-trial.md.
 * Requests run one at a time per provider to stay inside free-tier concurrency limits.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { ScrapeError, scrapeWithProvider } from '../convex/scraping/providers.ts'
import { SITE_SEEDS } from '../convex/scraping/sites.ts'
import type { ScrapeProvider } from '../convex/validators.ts'

const KEY_ENV: Record<ScrapeProvider, string[]> = {
  firecrawl: ['FIRECRAWL_API_KEY'],
  brightdata: ['BRIGHTDATA_API_TOKEN', 'BRIGHTDATA_ZONE'],
  scrapingbee: ['SCRAPINGBEE_API_KEY'],
}

type Result = { ok: boolean; kind?: string; ms: number; chars: number }

async function main() {
  const urlsFile = process.argv[2] ?? 'scripts/trial-urls.json'
  const wanted = (process.argv[3] ?? 'firecrawl,brightdata,scrapingbee').split(
    ',',
  ) as ScrapeProvider[]
  const unknown = wanted.filter((p) => !(p in KEY_ENV))
  if (unknown.length) {
    console.error(
      `Unknown provider(s): ${unknown.join(', ')}. Use: ${Object.keys(KEY_ENV).join(', ')}`,
    )
    process.exit(1)
  }
  const providers = wanted.filter((p) => KEY_ENV[p].every((k) => process.env[k]))
  const skipped = wanted.filter((p) => !providers.includes(p))
  if (providers.length === 0) {
    console.error(`No provider keys set. Set one of: ${Object.values(KEY_ENV).flat().join(', ')}`)
    process.exit(1)
  }
  let sites: Record<string, string[]>
  try {
    sites = JSON.parse(await readFile(urlsFile, 'utf8')) as Record<string, string[]>
  } catch {
    console.error(
      `Could not read ${urlsFile}. Copy scripts/trial-urls.example.json to it and add ~20 URLs per site.`,
    )
    process.exit(1)
  }
  const countryOf = new Map(SITE_SEEDS.map((s) => [s.host, s.country]))

  const results: Record<string, Record<string, Result[]>> = {}
  for (const [site, urls] of Object.entries(sites)) {
    results[site] = {}
    for (const provider of providers) {
      const rows: Result[] = []
      for (const url of urls) {
        const started = Date.now()
        try {
          // Same rule as fetchPage: Firecrawl has no country routing for our target markets.
          const country = provider === 'firecrawl' ? undefined : countryOf.get(site)
          const page = await scrapeWithProvider(url, { provider, country })
          rows.push({ ok: true, ms: Date.now() - started, chars: page.markdown.length })
        } catch (error) {
          const kind = error instanceof ScrapeError ? error.kind : 'crash'
          rows.push({ ok: false, kind, ms: Date.now() - started, chars: 0 })
        }
        console.log(
          `${site} · ${provider} · ${rows.at(-1)?.ok ? 'ok' : rows.at(-1)?.kind} · ${url}`,
        )
      }
      results[site][provider] = rows
    }
  }

  await writeFile('docs/scrape-trial.md', report(results, providers, skipped))
  console.log('Wrote docs/scrape-trial.md')
}

function report(
  results: Record<string, Record<string, Result[]>>,
  providers: string[],
  skipped: string[],
) {
  const lines = [
    '# Scraping provider trial',
    '',
    `Run on ${new Date().toISOString().slice(0, 10)} with \`scripts/scrape-trial.ts\`.`,
    skipped.length ? `Skipped (no key): ${skipped.join(', ')}.` : '',
    '',
    `| Site | ${providers.map((p) => `${p} success`).join(' | ')} | Failures by kind |`,
    `| --- | ${providers.map(() => '---').join(' | ')} | --- |`,
  ]
  for (const [site, byProvider] of Object.entries(results)) {
    const cells = providers.map((p) => {
      const rows = byProvider[p] ?? []
      const ok = rows.filter((r) => r.ok)
      const avg = ok.length
        ? Math.round(ok.reduce((s, r) => s + r.ms, 0) / ok.length / 100) / 10
        : 0
      return `${ok.length}/${rows.length} (avg ${avg}s)`
    })
    const kinds = providers
      .map((p) => {
        const counts = new Map<string, number>()
        for (const r of byProvider[p] ?? [])
          if (!r.ok) counts.set(r.kind!, (counts.get(r.kind!) ?? 0) + 1)
        return counts.size ? `${p}: ${[...counts].map(([k, n]) => `${k} ${n}`).join(', ')}` : ''
      })
      .filter(Boolean)
      .join('; ')
    lines.push(`| ${site} | ${cells.join(' | ')} | ${kinds || '—'} |`)
  }
  lines.push(
    '',
    'Set each site’s `provider` and `fallbackProvider` in `siteConfigs` from these numbers.',
    '',
  )
  return lines.filter((l, i, all) => !(l === '' && all[i - 1] === '')).join('\n')
}

await main()
