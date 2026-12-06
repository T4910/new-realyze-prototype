import { useEffect, useSyncExternalStore } from 'react'
import { Monitor, Moon, Sun } from 'lucide-react'

export type ThemeMode = 'light' | 'dark' | 'auto'
const STORAGE_KEY = 'theme'
/** Realyze is dark unless someone picks otherwise. */
export const DEFAULT_THEME: ThemeMode = 'dark'
const listeners = new Set<() => void>()

/**
 * Runs before paint (see __root.tsx) so the first frame has the right theme.
 * Kept in sync with `applyThemeMode` below.
 */
export const THEME_INIT_SCRIPT = `(function(){try{var s=window.localStorage.getItem('${STORAGE_KEY}');var m=(s==='light'||s==='dark'||s==='auto')?s:'${DEFAULT_THEME}';var r=m==='auto'?(window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):m;var e=document.documentElement;e.classList.remove('light','dark');e.classList.add(r);e.setAttribute('data-theme',r);e.style.colorScheme=r;}catch(x){}})();`

function readMode(): ThemeMode {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY)
    if (stored === 'light' || stored === 'dark' || stored === 'auto') return stored
  } catch {
    // Storage can be unavailable (private mode); fall back to the default.
  }
  return DEFAULT_THEME
}

function applyThemeMode(mode: ThemeMode) {
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches
  const resolved = mode === 'auto' ? (prefersDark ? 'dark' : 'light') : mode
  const root = document.documentElement
  root.classList.remove('light', 'dark')
  root.classList.add(resolved)
  root.setAttribute('data-theme', resolved)
  root.style.colorScheme = resolved
}

function setMode(mode: ThemeMode) {
  try {
    window.localStorage.setItem(STORAGE_KEY, mode)
  } catch {
    // Ignore: the choice still applies to this page view.
  }
  applyThemeMode(mode)
  for (const l of listeners) l()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  // Other tabs change the preference through the storage event.
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) listener()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

const NAME: Record<ThemeMode, string> = { light: 'Light', dark: 'Dark', auto: 'System' }
const ICON: Record<ThemeMode, React.ReactNode> = {
  light: <Sun size={15} aria-hidden />,
  dark: <Moon size={15} aria-hidden />,
  auto: <Monitor size={15} aria-hidden />,
}

/** One shared theme preference: every toggle on the page shows and changes the same value. */
export default function ThemeToggle() {
  const mode = useSyncExternalStore(subscribe, readMode, () => DEFAULT_THEME)

  useEffect(() => {
    applyThemeMode(mode)
    if (mode !== 'auto') return
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => applyThemeMode('auto')
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [mode])

  const next: ThemeMode = mode === 'dark' ? 'light' : mode === 'light' ? 'auto' : 'dark'
  const label = `Theme: ${NAME[mode]}. Switch to ${NAME[next]}.`

  return (
    <button
      type="button"
      onClick={() => setMode(next)}
      aria-label={label}
      title={label}
      className="btn btn-ghost btn-icon"
    >
      {ICON[mode]}
    </button>
  )
}
