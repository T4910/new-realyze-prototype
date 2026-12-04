import { cronJobs } from 'convex/server'
import { internal } from './_generated/api'

const crons = cronJobs()

crons.interval('re-check due favorites', { minutes: 15 }, internal.recheck.runDue, {})
crons.hourly('send notification digests', { minuteUTC: 0 }, internal.emails.sendDigests, {})

export default crons
