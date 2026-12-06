import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { convexQuery } from '@convex-dev/react-query'
import {
  LayoutDashboard,
  LogOut,
  Menu,
  MessageCircle,
  MessageSquarePlus,
  Settings,
  Shield,
  X,
} from 'lucide-react'
import { api } from '../../convex/_generated/api'
import { authClient } from '#/lib/auth-client'
import { credits } from '#/lib/format'
import ThemeToggle from './ThemeToggle'
import { FeedbackDialog } from './FeedbackDialog'

export function AppShell({ children }: { children: React.ReactNode }) {
  const [menuOpen, setMenuOpen] = useState(false)
  const drawer = useRef<HTMLDialogElement>(null)
  const location = useLocation()

  // Close the mobile drawer whenever the route changes, and when the viewport
  // grows past the mobile breakpoint (a hidden modal would still block clicks).
  useEffect(() => setMenuOpen(false), [location.pathname])
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 768px)')
    const onChange = () => {
      if (desktop.matches) setMenuOpen(false)
    }
    desktop.addEventListener('change', onChange)
    return () => desktop.removeEventListener('change', onChange)
  }, [])
  useEffect(() => {
    const el = drawer.current
    if (!el) return
    if (menuOpen && !el.open) el.showModal()
    if (!menuOpen && el.open) el.close()
  }, [menuOpen])

  return (
    <div className="flex h-dvh min-h-0 max-md:flex-col">
      <aside className="flex w-64 shrink-0 flex-col border-r border-[var(--line)] bg-[var(--panel-muted)] max-md:hidden">
        <SidebarContent />
      </aside>

      <header className="flex items-center justify-between border-b border-[var(--line)] bg-[var(--panel-muted)] px-3 py-2 md:hidden">
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          aria-label="Open menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen(true)}
        >
          <Menu size={18} />
        </button>
        <Link to="/c/new" className="font-display text-lg font-bold text-[var(--ink)] no-underline">
          Realyze
        </Link>
        <Link to="/c/new" className="btn btn-ghost btn-sm" aria-label="New chat">
          <MessageSquarePlus size={18} />
        </Link>
      </header>
      <dialog
        ref={drawer}
        aria-label="Menu"
        onClose={() => setMenuOpen(false)}
        onClick={(e) => {
          if (e.target === drawer.current) setMenuOpen(false)
        }}
        className="m-0 h-dvh max-h-dvh w-72 max-w-[85vw] border-0 border-r border-[var(--line)] bg-[var(--panel-muted)] p-0 text-[var(--ink)] backdrop:bg-black/40 md:hidden"
      >
        {menuOpen && (
          <div className="flex h-full flex-col">
            <button
              type="button"
              className="btn btn-ghost btn-sm absolute top-3 right-3"
              aria-label="Close menu"
              onClick={() => setMenuOpen(false)}
            >
              <X size={16} />
            </button>
            <SidebarContent onNavigate={() => setMenuOpen(false)} />
          </div>
        )}
      </dialog>

      <main className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</main>
    </div>
  )
}

/** Chats, credits, dashboard, settings and sign-out. Shared by the desktop sidebar and the mobile drawer. */
function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const navigate = useNavigate()
  const { data: viewer } = useQuery(convexQuery(api.users.viewer, {}))
  const { data: conversations } = useQuery(convexQuery(api.conversations.list, {}))
  const [feedbackOpen, setFeedbackOpen] = useState(false)

  return (
    <>
      <div className="flex items-center justify-between px-4 pt-4 pb-2">
        <Link
          to="/c/new"
          onClick={onNavigate}
          className="font-display text-xl font-bold text-[var(--ink)] no-underline"
        >
          Realyze
        </Link>
        {!onNavigate && <ThemeToggle />}
      </div>
      <div className="px-3">
        <Link to="/c/new" onClick={onNavigate} className="btn w-full">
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
            onClick={onNavigate}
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
          onClick={onNavigate}
          className="nav-item justify-between"
        >
          <span>Credits</span>
          <strong data-testid="credits-balance">{viewer ? credits(viewer.credits) : '–'}</strong>
        </Link>
        <Link
          to="/dashboard"
          onClick={onNavigate}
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
            onClick={onNavigate}
            className="nav-item"
            activeProps={{ className: 'nav-item is-active' }}
          >
            <Shield size={16} /> Admin
          </Link>
        )}
        <Link
          to="."
          search={(s) => ({ ...s, settings: 'account' as const })}
          onClick={onNavigate}
          className="nav-item"
        >
          <Settings size={16} /> Settings
        </Link>
        <button
          type="button"
          className="nav-item w-full cursor-pointer border-0 bg-transparent text-left"
          onClick={async () => {
            onNavigate?.()
            await authClient.signOut()
            await navigate({ to: '/' })
          }}
        >
          <LogOut size={16} /> Sign out
        </button>
        <button
          type="button"
          className="nav-item w-full cursor-pointer border-0 bg-transparent text-left"
          onClick={() => setFeedbackOpen(true)}
        >
          <MessageCircle size={16} /> Feedback
        </button>
        <FeedbackDialog open={feedbackOpen} onClose={() => setFeedbackOpen(false)} />
        <div className="flex items-center justify-between px-2 pt-1">
          {viewer && <p className="muted m-0 truncate text-xs">{viewer.email}</p>}
          {onNavigate && <ThemeToggle />}
        </div>
      </div>
    </>
  )
}
