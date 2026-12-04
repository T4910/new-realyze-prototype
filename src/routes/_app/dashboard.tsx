import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/_app/dashboard')({ component: Dashboard })

function Dashboard() {
  return (
    <div className="p-8">
      <h1 className="mt-0 text-2xl font-bold">Dashboard</h1>
      <p className="muted">Favorites and changes arrive in slice 8.</p>
    </div>
  )
}
