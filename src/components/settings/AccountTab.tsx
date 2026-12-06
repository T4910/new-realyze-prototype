import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { convexQuery } from '@convex-dev/react-query'
import { Skeleton, TabSkeleton } from '#/components/ui/Skeleton'
import { api } from '../../../convex/_generated/api'
import { authClient } from '#/lib/auth-client'
import { dateTime } from '#/lib/format'

export function AccountTab() {
  const viewerQuery = useQuery(convexQuery(api.users.viewer, {}))
  const viewer = viewerQuery.data
  const navigate = useNavigate()
  const accountsQuery = useQuery({
    queryKey: ['auth', 'accounts'],
    queryFn: async () => {
      const res = await authClient.listAccounts()
      if (res.error) throw new Error(res.error.message ?? 'Could not load your sign-in method')
      return res.data
    },
  })
  const accounts = accountsQuery.data
  const [confirming, setConfirming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Deleting the Better Auth user removes the login and sessions; the server's
  // onDelete trigger then purges app data. Nothing is touched if this fails.
  async function deleteAccount() {
    setDeleting(true)
    setError(null)
    let res: Awaited<ReturnType<typeof authClient.deleteUser>>
    try {
      res = await authClient.deleteUser()
    } catch {
      setDeleting(false)
      setError('Could not reach the server. Check your connection and try again.')
      return
    }
    if (res.error) {
      setDeleting(false)
      setError(
        res.error.code === 'SESSION_EXPIRED'
          ? 'For your security, sign out and sign in again, then delete your account.'
          : (res.error.message ?? 'Could not delete your account.'),
      )
      return
    }
    await authClient.signOut().catch(() => undefined)
    await navigate({ to: '/' })
  }
  if (viewerQuery.isPending) return <TabSkeleton label="Loading your account" />
  if (viewerQuery.isError || !viewer) {
    return (
      <p className="text-[var(--stale)]" role="alert">
        Could not load your account. Close settings and try again.
      </p>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        {viewer.image ? (
          <img src={viewer.image} alt="" className="h-14 w-14 rounded-full" />
        ) : (
          <div className="grid h-14 w-14 place-items-center rounded-full bg-[var(--accent-soft)] text-xl font-semibold">
            {(viewer.name ?? viewer.email).slice(0, 1).toUpperCase()}
          </div>
        )}
        <div>
          <p className="m-0 font-semibold">{viewer.name ?? 'Unnamed'}</p>
          <p className="muted m-0 text-sm">{viewer.email}</p>
          <p className="muted m-0 text-xs">
            Member since {dateTime(viewer.createdAt)} · {viewer.role === 'admin' ? 'Admin' : 'User'}
          </p>
        </div>
      </div>
      <div className="panel p-4">
        <p className="m-0 font-semibold">Sign-in method</p>
        {accountsQuery.isPending ? (
          <span role="status" aria-label="Loading your sign-in method" className="block py-0.5">
            <Skeleton className="h-4 w-3/4" />
          </span>
        ) : (
          <p className="muted m-0 text-sm">
            {accountsQuery.isError
              ? 'Could not load your sign-in method.'
              : accounts?.some((a) => a.providerId === 'google')
                ? 'Google. Your Google account is how you sign in to Realyze.'
                : accounts?.length
                  ? 'Email and password (development only).'
                  : 'No sign-in method found.'}
          </p>
        )}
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
              disabled={deleting}
              onClick={deleteAccount}
            >
              {deleting ? 'Deleting…' : 'Yes, delete everything'}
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
        {error && (
          <p className="mt-2 mb-0 text-sm text-[var(--stale)]" role="alert">
            {error}
          </p>
        )}
      </div>
    </div>
  )
}
