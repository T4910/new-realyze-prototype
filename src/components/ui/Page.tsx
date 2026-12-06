/**
 * A scrolling page inside the app shell. The shell fills the screen and never
 * scrolls, so each page scrolls its own column and the sidebar stays put.
 */
export function Page({
  title,
  description,
  actions,
  children,
}: {
  title: string
  description?: React.ReactNode
  actions?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-4 py-6 sm:px-6 lg:px-10 lg:py-10">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h1 className="font-display m-0 text-2xl font-semibold sm:text-3xl">{title}</h1>
            {description && <p className="muted mt-1.5 mb-0 text-sm">{description}</p>}
          </div>
          {actions}
        </header>
        {children}
      </div>
    </div>
  )
}

/** A titled block of a page. */
export function PageSection({
  title,
  actions,
  children,
}: {
  title: string
  actions?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <div className="flex min-h-9 flex-wrap items-center gap-2">
        <h2 className="m-0 mr-auto text-base font-semibold">{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  )
}

/** A quiet message in place of content: empty lists, errors. */
export function Notice({
  children,
  tone = 'muted',
}: {
  children: React.ReactNode
  tone?: 'muted' | 'error'
}) {
  return (
    <div
      role={tone === 'error' ? 'alert' : undefined}
      className={`rounded-[10px] border border-dashed border-[var(--line-strong)] px-4 py-6 text-center text-sm ${tone === 'error' ? 'text-[var(--stale)]' : 'muted'}`}
    >
      {children}
    </div>
  )
}
