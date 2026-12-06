import { House } from 'lucide-react'

/** The Realyze mark: the house from the first version, in violet, beside the wordmark. */
export function Logo({ size = 'md' }: { size?: 'sm' | 'md' | 'lg' }) {
  const icon = size === 'lg' ? 24 : size === 'sm' ? 17 : 19
  const text = size === 'lg' ? 'text-xl' : size === 'sm' ? 'text-[15px]' : 'text-base'
  return (
    <span className={`inline-flex items-center gap-2 font-semibold tracking-tight ${text}`}>
      <House size={icon} strokeWidth={2.25} className="text-[var(--accent)]" aria-hidden />
      <span className="text-[var(--ink)]">Realyze</span>
    </span>
  )
}
