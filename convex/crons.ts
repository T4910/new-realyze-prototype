import { cronJobs } from 'convex/server'
import { internal } from './_generated/api'

const crons = cronJobs()

crons.interval('re-check due favorites', { minutes: 15 }, internal.recheck.runDue, {})
crons.hourly('send notification digests', { minuteUTC: 0 }, internal.emails.sendDigests, {})
crons.daily('evict old raw pages', { hourUTC: 2, minuteUTC: 30 }, internal.eviction.run, {})
crons.daily(
  'prune old scrape attempts',
  { hourUTC: 3, minuteUTC: 0 },
  internal.admin.pruneScrapeAttempts,
  {},
)

export default crons
