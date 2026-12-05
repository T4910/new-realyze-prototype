#!/usr/bin/env node
/**
 * Copies the Convex-side variables from .env.local to the Convex deployment
 * named by CONVEX_DEPLOYMENT (the local one in development).
 *
 * Only names in CONVEX_VARS are sent, and only when they have a value, so an
 * empty line never clears something already set on Convex. Values are passed
 * through a temporary file, never on the command line.
 *
 *   pnpm env:push            # push
 *   pnpm env:push --dry-run  # list what would be pushed, without values
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const CONVEX_VARS = [
  'ANTHROPIC_API_KEY',
  'CHAT_SERVER_SECRET',
  'EXTRACTION_MODEL',
  'FIRECRAWL_API_KEY',
  'BRIGHTDATA_API_TOKEN',
  'BRIGHTDATA_ZONE',
  'SCRAPINGBEE_API_KEY',
  'RESEND_API_KEY',
  'EMAIL_FROM',
  'RESEND_TEST_MODE',
  'PAYSTACK_SECRET_KEY',
  'OPENROUTER_ENABLED',
  'OPENAI_CHATGPT_CLIENT_ID',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'ADMIN_EMAILS',
  'SITE_URL',
  'BETTER_AUTH_SECRET',
  'DEV_PASSWORD_LOGIN',
  'CREDENTIALS_MASTER_KEY',
  'RAW_PAGE_BUDGET_BYTES',
]

/** Minimal .env parsing: NAME=value, optional surrounding quotes, # comments. */
function parse(text) {
  const out = {}
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line)
    if (!m) continue
    const quoted = /^(['"])(.*)\1$/.exec(m[2])
    // Unquoted values end at an inline ` #` comment.
    out[m[1]] = quoted ? quoted[2] : m[2].replace(/\s+#.*$/, '')
  }
  return out
}

const env = parse(readFileSync('.env.local', 'utf8'))
const toPush = CONVEX_VARS.filter((name) => env[name]?.trim())
const target = env.CONVEX_DEPLOYMENT ?? '(default dev deployment)'

if (!toPush.length) {
  console.log('Nothing to push: every Convex variable in .env.local is empty.')
  process.exit(0)
}
console.log(`Pushing to ${target}:\n  ${toPush.join('\n  ')}`)
if (process.argv.includes('--dry-run')) process.exit(0)

const dir = mkdtempSync(join(tmpdir(), 'realyze-env-'))
const file = join(dir, '.env.push')
try {
  const body = toPush.map((name) => `${name}=${JSON.stringify(env[name].trim())}`).join('\n')
  writeFileSync(file, `${body}\n`, { mode: 0o600 })
  execFileSync('npx', ['convex', 'env', 'set', '--force', '--from-file', file], {
    stdio: 'inherit',
  })
} finally {
  rmSync(dir, { recursive: true, force: true })
}
