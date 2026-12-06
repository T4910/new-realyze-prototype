import { Outlet, createFileRoute, redirect } from '@tanstack/react-router'
import { AppShell } from '#/components/AppShell'
import { SettingsDialog } from '#/components/settings/SettingsDialog'
import { api } from '../../convex/_generated/api'
import { validateAppSearch } from '#/lib/settings-search'
import { preload, q } from '#/lib/preload'

/** Signed-in area: sidebar shell plus the `?settings=<tab>` dialog. */
export const Route = createFileRoute('/_app')({
  validateSearch: validateAppSearch,
  beforeLoad: ({ context, location }) => {
    if (!context.isAuthenticated) {
      throw redirect({ to: '/sign-in', search: { redirect: location.href } })
    }
  },
  // The sidebar's data, so it renders filled in rather than filling in after.
  loader: ({ context }) =>
    preload(context.queryClient, [q(api.users.viewer, {}), q(api.conversations.list, {})]),
  component: AppLayout,
})

function AppLayout() {
  return (
    <AppShell>
      <Outlet />
      <SettingsDialog />
    </AppShell>
  )
}
