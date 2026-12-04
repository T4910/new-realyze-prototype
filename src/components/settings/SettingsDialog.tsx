import { useNavigate, useSearch } from '@tanstack/react-router'
import { Bell, CreditCard, Plug, ShoppingCart, User } from 'lucide-react'
import { Dialog } from '#/components/ui/Dialog'
import type { SettingsTab } from '#/lib/settings-search'
import { AccountTab } from './AccountTab'
import { CreditsTab } from './CreditsTab'
import { BuyCreditsTab } from './BuyCreditsTab'
import { NotificationsTab } from './NotificationsTab'
import { ProvidersTab } from './ProvidersTab'

const TABS: { id: SettingsTab; label: string; icon: React.ReactNode }[] = [
  { id: 'account', label: 'Account', icon: <User size={16} /> },
  { id: 'credits', label: 'Credits & usage', icon: <CreditCard size={16} /> },
  { id: 'buy', label: 'Buy credits', icon: <ShoppingCart size={16} /> },
  { id: 'notifications', label: 'Notifications', icon: <Bell size={16} /> },
  { id: 'providers', label: 'Providers', icon: <Plug size={16} /> },
]

/** Opened by `?settings=<tab>` on any signed-in page. Closing removes the parameter. */
export function SettingsDialog() {
  const { settings } = useSearch({ strict: false }) as { settings?: SettingsTab }
  const navigate = useNavigate()
  const setTab = (tab: SettingsTab | undefined) =>
    navigate({
      to: '.',
      search: (s: Record<string, unknown>) => ({ ...s, settings: tab }),
      replace: true,
    })

  return (
    <Dialog open={!!settings} onClose={() => setTab(undefined)} title="Settings">
      <div className="flex min-h-[520px] max-md:flex-col">
        <div
          className="flex w-52 shrink-0 flex-col gap-1 border-r border-[var(--line)] p-3 max-md:w-full max-md:flex-row max-md:overflow-x-auto max-md:border-r-0 max-md:border-b"
          role="tablist"
          aria-label="Settings sections"
          aria-orientation="vertical"
          onKeyDown={(e) => {
            // Arrow keys move between tabs (roving focus); Home/End jump to the ends.
            const i = TABS.findIndex((t) => t.id === settings)
            const last = TABS.length - 1
            const next =
              e.key === 'ArrowDown' || e.key === 'ArrowRight'
                ? i === last
                  ? 0
                  : i + 1
                : e.key === 'ArrowUp' || e.key === 'ArrowLeft'
                  ? i <= 0
                    ? last
                    : i - 1
                  : e.key === 'Home'
                    ? 0
                    : e.key === 'End'
                      ? last
                      : null
            if (next === null) return
            e.preventDefault()
            void setTab(TABS[next].id)
            document.getElementById(`settings-tab-${TABS[next].id}`)?.focus()
          }}
        >
          {TABS.map((t) => (
            <button
              key={t.id}
              id={`settings-tab-${t.id}`}
              type="button"
              role="tab"
              aria-selected={settings === t.id}
              aria-controls="settings-panel"
              tabIndex={settings === t.id ? 0 : -1}
              className={`nav-item cursor-pointer border-0 bg-transparent text-left whitespace-nowrap ${settings === t.id ? 'is-active' : ''}`}
              onClick={() => setTab(t.id)}
            >
              {t.icon} {t.label}
            </button>
          ))}
        </div>
        <section
          id="settings-panel"
          className="min-w-0 flex-1 p-5"
          role="tabpanel"
          aria-labelledby={settings ? `settings-tab-${settings}` : undefined}
          tabIndex={0}
        >
          {settings === 'account' && <AccountTab />}
          {settings === 'credits' && <CreditsTab />}
          {settings === 'buy' && <BuyCreditsTab />}
          {settings === 'notifications' && <NotificationsTab />}
          {settings === 'providers' && <ProvidersTab />}
        </section>
      </div>
    </Dialog>
  )
}
