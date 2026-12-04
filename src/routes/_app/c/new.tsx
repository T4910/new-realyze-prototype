import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/_app/c/new')({ component: NewChat })

function NewChat() {
  return (
    <div className="grid flex-1 place-items-center p-8">
      <p className="muted">Chat arrives in slice 4.</p>
    </div>
  )
}
