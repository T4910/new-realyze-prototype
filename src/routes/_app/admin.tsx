import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/_app/admin')({ component: Admin })

function Admin() {
  return (
    <div className="p-8">
      <h1 className="mt-0 text-2xl font-bold">Admin</h1>
      <p className="muted">Arrives in slice 12.</p>
    </div>
  )
}
