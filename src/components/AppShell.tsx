import { Link, useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { convexQuery } from '@convex-dev/react-query'
import { LayoutDashboard, LogOut, MessageSquarePlus, Settings, Shield } from 'lucide-react'
import { api } from '../../convex/_generated/api'
import { authClient } from '#/lib/auth-client'
import { credits } from '#/lib/format'
import ThemeToggle from './ThemeToggle'

export function AppShell({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate()
  const { data: viewer } = useQuery(convexQuery(api.users.viewer, {}))
  const { data: conversations } = useQuery(convexQuery(api.conversations.list, {}))

  return (
    <div className="flex h-dvh min-h-0">
      <aside className="flex w-64 shrink-0 flex-col border-r border-[var(--line)] bg-[var(--panel-muted)] max-md:hidden">
        <div className="flex items-center justify-between px-4 pt-4 pb-2">
          <Link
            to="/c/new"
            className="font-display text-xl font-bold text-[var(--ink)] no-underline"
          >
            Realyze
          </Link>
          <ThemeToggle />
        </div>
        <div className="px-3">
          <Link to="/c/new" className="btn w-full">
            <MessageSquarePlus size={16} /> New chat
          </Link>
        </div>
        <nav className="mt-4 min-h-0 flex-1 overflow-auto px-3" aria-label="Conversations">
          <p className="muted mb-1 px-2 text-xs font-bold tracking-wide uppercase">Chats</p>
          {conversations?.length === 0 && <p className="muted px-2 text-sm">No chats yet.</p>}
          {conversations?.map((c) => (
            <Link
              key={c._id}
              to="/c/$conversationId"
              params={{ conversationId: c._id }}
              className="nav-item truncate"
              activeProps={{ className: 'nav-item is-active truncate' }}
            >
              <span className="truncate">{c.title}</span>
            </Link>
          ))}
        </nav>
        <div className="space-y-1 border-t border-[var(--line)] p-3">
          <Link
            to="."
            search={(s) => ({ ...s, settings: 'credits' as const })}
            className="nav-item justify-between"
          >
            <span>Credits</span>
            <strong data-testid="credits-balance">{viewer ? credits(viewer.credits) : '–'}</strong>
          </Link>
          <Link
            to="/dashboard"
            className="nav-item"
            activeProps={{ className: 'nav-item is-active' }}
          >
            <LayoutDashboard size={16} /> Dashboard
            {!!viewer?.unreadNotifications && (
              <span className="badge ml-auto" aria-label={`${viewer.unreadNotifications} unread`}>
                {viewer.unreadNotifications}
              </span>
            )}
          </Link>
          {viewer?.role === 'admin' && (
            <Link
              to="/admin"
              className="nav-item"
              activeProps={{ className: 'nav-item is-active' }}
            >
              <Shield size={16} /> Admin
            </Link>
          )}
          <Link
            to="."
            search={(s) => ({ ...s, settings: 'account' as const })}
            className="nav-item"
          >
            <Settings size={16} /> Settings
          </Link>
          <button
            type="button"
            className="nav-item w-full cursor-pointer border-0 bg-transparent text-left"
            onClick={async () => {
              await authClient.signOut()
              await navigate({ to: '/' })
            }}
          >
            <LogOut size={16} /> Sign out
          </button>
          {viewer && <p className="muted truncate px-2 pt-1 text-xs">{viewer.email}</p>}
        </div>
      </aside>
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</main>
    </div>
  )
}
