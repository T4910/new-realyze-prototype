import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { convexQuery, useConvexMutation } from '@convex-dev/react-query'
import { TabSkeleton } from '#/components/ui/Skeleton'
import { api } from '../../../convex/_generated/api'
import {
  EMAIL_CADENCES,
  NOTIFICATION_KINDS,
  NOTIFICATION_LABELS,
} from '../../../convex/shared/notifications'
import type { EmailCadence, NotificationSettings } from '../../../convex/shared/notifications'

const CADENCE_LABEL: Record<EmailCadence, string> = {
  instant: 'As it happens',
  daily: 'Daily digest',
  weekly: 'Weekly digest',
  monthly: 'Monthly digest (on the 1st)',
}
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const hourLabel = (h: number) =>
  new Date(Date.UTC(2000, 0, 1, h)).toLocaleTimeString(undefined, {
    hour: 'numeric',
    timeZone: 'UTC',
  })

export function NotificationsTab() {
  const viewer = useQuery(convexQuery(api.users.viewer, {}))
  if (viewer.isPending) return <TabSkeleton label="Loading your settings" />
  if (viewer.isError || !viewer.data) {
    return (
      <p className="text-[var(--stale)]" role="alert">
        Could not load your settings. Close settings and try again.
      </p>
    )
  }
  return <SettingsForm saved={viewer.data.notificationSettings} />
}

function SettingsForm({ saved }: { saved: NotificationSettings }) {
  const [s, setS] = useState(saved)
  const update = useConvexMutation(api.users.updateNotificationSettings)
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  // The time zone is taken from the browser on save, so it doesn't make the form dirty.
  const comparable = (x: NotificationSettings) => JSON.stringify({ ...x, timezoneOffsetMinutes: 0 })
  const dirty = comparable(s) !== comparable(saved)

  const toggle = (channel: 'inApp' | 'email', kind: (typeof NOTIFICATION_KINDS)[number]) =>
    setS((prev) => ({ ...prev, [channel]: { ...prev[channel], [kind]: !prev[channel][kind] } }))

  async function save() {
    setStatus('saving')
    try {
      // Digest hours are in the browser's time zone.
      await update({
        settings: { ...s, timezoneOffsetMinutes: -new Date().getTimezoneOffset() },
      })
      setStatus('saved')
    } catch {
      setStatus('error')
    }
  }

  return (
    <div className="space-y-6">
      <h3 className="m-0 text-lg font-semibold">Notifications</h3>
      <table className="table w-full text-sm">
        <thead>
          <tr>
            <th>Change</th>
            <th className="text-center">In the app</th>
            <th className="text-center">Email</th>
          </tr>
        </thead>
        <tbody>
          {NOTIFICATION_KINDS.map((k) => (
            <tr key={k}>
              <td>{NOTIFICATION_LABELS[k]}</td>
              {(['inApp', 'email'] as const).map((channel) => (
                <td key={channel} className="text-center">
                  <input
                    type="checkbox"
                    aria-label={`${NOTIFICATION_LABELS[k]}: ${channel === 'inApp' ? 'in the app' : 'email'}`}
                    checked={s[channel][k]}
                    onChange={() => toggle(channel, k)}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>

      <fieldset className="m-0 flex flex-wrap items-end gap-3 border-0 p-0">
        <legend className="mb-2 text-sm font-semibold">Email timing</legend>
        <label className="flex flex-col gap-1 text-sm">
          When
          <select
            className="input py-1"
            value={s.cadence}
            onChange={(e) => setS({ ...s, cadence: e.target.value as EmailCadence })}
          >
            {EMAIL_CADENCES.map((c) => (
              <option key={c} value={c}>
                {CADENCE_LABEL[c]}
              </option>
            ))}
          </select>
        </label>
        {s.cadence === 'weekly' && (
          <label className="flex flex-col gap-1 text-sm">
            Day
            <select
              className="input py-1"
              value={s.weekday}
              onChange={(e) => setS({ ...s, weekday: Number(e.target.value) })}
            >
              {WEEKDAYS.map((d, i) => (
                <option key={d} value={i}>
                  {d}
                </option>
              ))}
            </select>
          </label>
        )}
        {s.cadence !== 'instant' && (
          <label className="flex flex-col gap-1 text-sm">
            Time
            <select
              className="input py-1"
              value={s.hour}
              onChange={(e) => setS({ ...s, hour: Number(e.target.value) })}
            >
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {hourLabel(h)}
                </option>
              ))}
            </select>
          </label>
        )}
      </fieldset>

      <div className="flex items-center gap-3">
        <button
          type="button"
          className="btn btn-primary"
          disabled={!dirty || status === 'saving'}
          onClick={save}
        >
          {status === 'saving' ? 'Saving…' : 'Save'}
        </button>
        <span role="status" className="text-sm">
          {status === 'saved' && !dirty && 'Saved.'}
          {status === 'error' && (
            <span className="text-[var(--stale)]">Could not save. Try again.</span>
          )}
        </span>
      </div>
    </div>
  )
}
