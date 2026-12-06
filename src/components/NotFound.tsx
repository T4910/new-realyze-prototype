import { Link } from '@tanstack/react-router'
import { Logo } from './ui/Logo'

export function NotFound() {
  return (
    <main className="backdrop grid min-h-dvh place-items-center px-4">
      <div className="flex max-w-sm flex-col items-start gap-4">
        <Logo />
        <h1 className="font-display m-0 text-3xl font-semibold">This page doesn't exist</h1>
        <p className="muted m-0">Check the link, or go back to the start.</p>
        <Link to="/" className="btn btn-primary">
          Go to Realyze
        </Link>
      </div>
    </main>
  )
}
