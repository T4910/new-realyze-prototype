import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { useConvexMutation, convexQuery } from '@convex-dev/react-query'
import { api } from '../../../convex/_generated/api'
import { authClient } from '#/lib/auth-client'
import { dateTime } from '#/lib/format'

export function AccountTab() {
  const { data: viewer } = useQuery(convexQuery(api.users.viewer, {}))
  const deleteMyData = useConvexMutation(api.users.deleteMyData)
  const navigate = useNavigate()
  const [confirming, setConfirming] = useState(false)
  if (!viewer) return null

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        {viewer.image ? (
          <img src={viewer.image} alt="" className="h-14 w-14 rounded-full" />
        ) : (
          <div className="grid h-14 w-14 place-items-center rounded-full bg-[var(--accent-soft)] text-xl font-bold">
            {(viewer.name ?? viewer.email).slice(0, 1).toUpperCase()}
          </div>
        )}
        <div>
          <p className="m-0 font-bold">{viewer.name ?? 'Unnamed'}</p>
          <p className="muted m-0 text-sm">{viewer.email}</p>
          <p className="muted m-0 text-xs">
            Member since {dateTime(viewer.createdAt)} · {viewer.role === 'admin' ? 'Admin' : 'User'}
          </p>
        </div>
      </div>
      <div className="panel p-4">
        <p className="m-0 font-semibold">Signed in with Google</p>
        <p className="muted m-0 text-sm">
          Your Google account is the only way to sign in to Realyze.
        </p>
      </div>
      <div className="panel border-[var(--stale)] p-4">
        <p className="m-0 font-semibold">Delete account</p>
        <p className="muted mt-1 text-sm">
          Removes your chats, favorites, notifications and saved keys. Purchase records are kept for
          accounting.
        </p>
        {confirming ? (
          <div className="flex gap-2">
            <button
              type="button"
              className="btn"
              style={{ borderColor: 'var(--stale)', color: 'var(--stale)' }}
              onClick={async () => {
                await deleteMyData({})
                await authClient.deleteUser().catch(() => undefined)
                await authClient.signOut()
                await navigate({ to: '/' })
              }}
            >
              Yes, delete everything
            </button>
            <button type="button" className="btn" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </div>
        ) : (
          <button type="button" className="btn" onClick={() => setConfirming(true)}>
            Delete my account…
          </button>
        )}
      </div>
    </div>
  )
}
