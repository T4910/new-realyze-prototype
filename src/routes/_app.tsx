import { Outlet, createFileRoute, redirect } from '@tanstack/react-router'
import { AppShell } from '#/components/AppShell'
import { SettingsDialog } from '#/components/settings/SettingsDialog'
import { validateAppSearch } from '#/lib/settings-search'

/** Signed-in area: sidebar shell plus the `?settings=<tab>` dialog. */
export const Route = createFileRoute('/_app')({
  validateSearch: validateAppSearch,
  beforeLoad: ({ context, location }) => {
    if (!context.isAuthenticated) {
      throw redirect({ to: '/sign-in', search: { redirect: location.href } })
    }
  },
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
