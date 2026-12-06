import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useRouterState } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { convexQuery } from '@convex-dev/react-query'
import {
  Coins,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageCircle,
  Settings,
  Shield,
  SquarePen,
  X,
} from 'lucide-react'
import { api } from '../../convex/_generated/api'
import { authClient } from '#/lib/auth-client'
import { credits } from '#/lib/format'
import ThemeToggle from './ThemeToggle'
import { FeedbackDialog } from './FeedbackDialog'
import { Logo } from './ui/Logo'
import { Skeleton } from './ui/Skeleton'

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
    <div className="flex h-dvh min-h-0 overflow-hidden max-md:flex-col">
      <aside className="flex w-64 shrink-0 flex-col border-r border-[var(--line)] bg-[var(--bg-side)] max-md:hidden">
        <SidebarContent />
      </aside>

      <header className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--line)] bg-[var(--bg-side)] px-2 md:hidden">
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          aria-label="Open menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen(true)}
        >
          <Menu size={18} />
        </button>
        <Link to="/c/new" className="no-underline" aria-label="Realyze, new chat">
          <Logo size="sm" />
        </Link>
        <Link to="/c/new" className="btn btn-ghost btn-icon" aria-label="New chat">
          <SquarePen size={17} />
        </Link>
      </header>
      <dialog
        ref={drawer}
        aria-label="Menu"
        onClose={() => setMenuOpen(false)}
        onClick={(e) => {
          if (e.target === drawer.current) setMenuOpen(false)
        }}
        className="m-0 h-dvh max-h-dvh w-72 max-w-[85vw] border-0 border-r border-[var(--line)] bg-[var(--bg-side)] p-0 text-[var(--ink)] md:hidden"
      >
        {menuOpen && (
          <div className="relative flex h-full flex-col">
            <button
              type="button"
              className="btn btn-ghost btn-icon absolute top-3 right-3"
              aria-label="Close menu"
              onClick={() => setMenuOpen(false)}
            >
              <X size={16} />
            </button>
            <SidebarContent onNavigate={() => setMenuOpen(false)} />
          </div>
        )}
      </dialog>

      <main className="backdrop relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <RouteProgress />
        {children}
      </main>
    </div>
  )
}

/**
 * A thin bar across the top while the next page's data loads. The current page
 * stays in place until then, so nothing flashes or jumps.
 */
function RouteProgress() {
  const loading = useRouterState({ select: (s) => s.status === 'pending' })
  return <div aria-hidden className={`route-progress ${loading ? 'is-loading' : ''}`} />
}

/** Chats, credits, dashboard, settings and sign-out. Shared by the desktop sidebar and the mobile drawer. */
function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const navigate = useNavigate()
  const { data: viewer } = useQuery(convexQuery(api.users.viewer, {}))
  const conversations = useQuery(convexQuery(api.conversations.list, {}))
  const [feedbackOpen, setFeedbackOpen] = useState(false)

  return (
    <>
      <div className="flex h-14 shrink-0 items-center justify-between px-4">
        <Link to="/c/new" onClick={onNavigate} className="no-underline">
          <Logo />
        </Link>
        {!onNavigate && <ThemeToggle />}
      </div>
      <div className="px-3">
        <Link to="/c/new" onClick={onNavigate} className="btn w-full justify-start">
          <SquarePen size={15} aria-hidden /> New chat
        </Link>
      </div>
      <nav className="mt-5 min-h-0 flex-1 overflow-y-auto px-3 pb-3" aria-label="Chats">
        <p className="m-0 mb-1.5 px-2 text-xs font-medium text-[var(--ink-faint)]">Chats</p>
        {conversations.isPending ? (
          <div className="flex flex-col gap-1 px-2 pt-1" role="status" aria-label="Loading chats">
            {[80, 64, 72].map((w) => (
              <Skeleton key={w} className="my-1.5 h-3.5" style={{ width: `${w}%` }} />
            ))}
          </div>
        ) : conversations.isError ? (
          <p className="m-0 px-2 text-sm text-[var(--stale)]">Could not load your chats.</p>
        ) : conversations.data.length === 0 ? (
          <p className="muted m-0 px-2 text-sm">Your chats show here.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-px p-0">
            {conversations.data.map((c) => (
              <li key={c._id}>
                <Link
                  to="/c/$conversationId"
                  params={{ conversationId: c._id }}
                  onClick={onNavigate}
                  className="nav-item"
                  activeProps={{ className: 'nav-item is-active' }}
                >
                  <span className="truncate">{c.title}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </nav>
      <div className="flex shrink-0 flex-col gap-px border-t border-[var(--line)] p-3">
        <Link
          to="."
          search={(s) => ({ ...s, settings: 'credits' as const })}
          onClick={onNavigate}
          className="nav-item"
        >
          <Coins size={16} aria-hidden /> Credits
          <span
            className="ml-auto font-medium text-[var(--ink)] tabular-nums"
            data-testid="credits-balance"
          >
            {viewer ? credits(viewer.credits) : <Skeleton className="h-3.5 w-8" />}
          </span>
        </Link>
        <Link
          to="/dashboard"
          onClick={onNavigate}
          className="nav-item"
          activeProps={{ className: 'nav-item is-active' }}
        >
          <LayoutDashboard size={16} aria-hidden /> Dashboard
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
            <Shield size={16} aria-hidden /> Admin
          </Link>
        )}
        <Link
          to="."
          search={(s) => ({ ...s, settings: 'account' as const })}
          onClick={onNavigate}
          className="nav-item"
        >
          <Settings size={16} aria-hidden /> Settings
        </Link>
        <button
          type="button"
          className="nav-item w-full cursor-pointer border-0 bg-transparent text-left"
          onClick={() => setFeedbackOpen(true)}
        >
          <MessageCircle size={16} aria-hidden /> Feedback
        </button>
        <FeedbackDialog open={feedbackOpen} onClose={() => setFeedbackOpen(false)} />
        <div className="mt-2 flex items-center gap-2 border-t border-[var(--line)] pt-3 pl-2">
          <span
            className="grid size-7 shrink-0 place-items-center rounded-full bg-[var(--accent-soft)] text-xs font-semibold text-[var(--accent-strong)]"
            aria-hidden
          >
            {viewer ? (viewer.name ?? viewer.email).slice(0, 1).toUpperCase() : ''}
          </span>
          <p className="muted m-0 min-w-0 flex-1 truncate text-xs" title={viewer?.email}>
            {viewer?.email}
          </p>
          {onNavigate && <ThemeToggle />}
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            aria-label="Sign out"
            title="Sign out"
            onClick={async () => {
              onNavigate?.()
              await authClient.signOut()
              await navigate({ to: '/' })
            }}
          >
            <LogOut size={15} />
          </button>
        </div>
      </div>
    </>
  )
}
