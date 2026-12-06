import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { convexQuery, useConvexMutation } from '@convex-dev/react-query'
import { useAction } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { ConvexError } from 'convex/values'
import { TabSkeleton } from '#/components/ui/Skeleton'
import { api } from '../../../convex/_generated/api'
import { PROVIDER_INFO } from '../../../convex/shared/providers'
import type { CredentialProvider } from '../../../convex/validators'
import { dateTime } from '#/lib/format'

type Data = FunctionReturnType<typeof api.credentials.list>
type Row = Data['providers'][number]

const errorMessage = (e: unknown, fallback: string) =>
  e instanceof ConvexError ? ((e.data as { message?: string }).message ?? fallback) : fallback

export function ProvidersTab() {
  const { data, isPending, isError } = useQuery(convexQuery(api.credentials.list, {}))
  if (isPending) return <TabSkeleton label="Loading your providers" />
  if (isError) {
    return (
      <p className="text-[var(--stale)]" role="alert">
        Could not load your providers. Close settings and try again.
      </p>
    )
  }
  const ai = data.providers.filter((p) => PROVIDER_INFO[p.provider].kind === 'ai')
  const scrapers = data.providers.filter((p) => PROVIDER_INFO[p.provider].kind === 'scraper')
  return (
    <div className="space-y-6">
      <div>
        <h3 className="m-0 text-lg font-semibold">AI & scraping providers</h3>
        <p className="muted m-0 mt-1 text-sm">
          Use your own keys. Keys are encrypted, and only their last four characters are shown.
        </p>
      </div>

      <section className="space-y-2">
        <h4 className="m-0 text-sm font-semibold">AI for chat</h4>
        <p className="muted m-0 text-xs">
          With an AI key, your chat replies are free. Listing pages are read with our AI, or with
          your key whenever ours isn't working.
        </p>
        {ai.map((row) => (
          <ProviderRow key={row.provider} row={row} />
        ))}
        <ChatSettings data={data} />
      </section>

      <section className="space-y-2">
        <h4 className="m-0 text-sm font-semibold">Scraping</h4>
        <p className="muted m-0 text-xs">
          A scraper key pays for your own live searches, refreshes and re-checks on sites that use
          that provider, so they cost no credits. The one-hour refresh cooldown still applies.
        </p>
        {scrapers.map((row) => (
          <ProviderRow key={row.provider} row={row} />
        ))}
      </section>
    </div>
  )
}

function ProviderRow({ row }: { row: Row }) {
  const info = PROVIDER_INFO[row.provider]
  const remove = useConvexMutation(api.credentials.remove)
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  return (
    <div className="panel flex flex-col gap-2 p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto font-semibold">{info.label}</span>
        {!row.available ? (
          <span className="muted text-xs">Coming soon</span>
        ) : row.connected ? (
          <>
            <span className="tabular-nums">•••• {row.connected.last4}</span>
            {row.connected.verifiedAt && (
              <span className="muted text-xs">checked {dateTime(row.connected.verifiedAt)}</span>
            )}
            {info.connect === 'api_key' && !editing && (
              <button type="button" className="btn btn-sm" onClick={() => setEditing(true)}>
                Replace
              </button>
            )}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() =>
                void remove({ provider: row.provider }).catch(() =>
                  setError('Could not remove the key.'),
                )
              }
            >
              Remove
            </button>
          </>
        ) : info.connect === 'oauth' ? (
          <ConnectButton provider={row.provider} onError={setError} />
        ) : (
          !editing && (
            <button type="button" className="btn btn-sm" onClick={() => setEditing(true)}>
              Add key
            </button>
          )
        )}
      </div>
      {editing && (
        <KeyForm provider={row.provider} onDone={() => setEditing(false)} onError={setError} />
      )}
      {error && (
        <p className="m-0 text-xs text-[var(--stale)]" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

function KeyForm({
  provider,
  onDone,
  onError,
}: {
  provider: CredentialProvider
  onDone: () => void
  onError: (message: string | null) => void
}) {
  const save = useAction(api.credentials.saveApiKey)
  const [apiKey, setApiKey] = useState('')
  const [zone, setZone] = useState('')
  const [saving, setSaving] = useState(false)
  const needsZone = provider === 'brightdata'

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    onError(null)
    try {
      await save({ provider, apiKey, zone: needsZone ? zone : undefined })
      onDone()
    } catch (err) {
      onError(errorMessage(err, 'Could not save the key. Try again.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="flex flex-wrap items-center gap-2" onSubmit={submit}>
      <label className="sr-only" htmlFor={`${provider}-key`}>
        {PROVIDER_INFO[provider].label} API key
      </label>
      <input
        id={`${provider}-key`}
        className="input flex-1 py-1 text-sm"
        style={{ minWidth: '12rem' }}
        type="password"
        autoComplete="off"
        placeholder={PROVIDER_INFO[provider].keyHint ?? 'API key'}
        value={apiKey}
        onChange={(e) => setApiKey(e.target.value)}
      />
      {needsZone && (
        <>
          <label className="sr-only" htmlFor={`${provider}-zone`}>
            Zone
          </label>
          <input
            id={`${provider}-zone`}
            className="input py-1 text-sm"
            style={{ width: '9rem' }}
            placeholder="Zone"
            value={zone}
            onChange={(e) => setZone(e.target.value)}
          />
        </>
      )}
      <button
        type="submit"
        className="btn btn-primary btn-sm"
        disabled={saving || !apiKey.trim() || (needsZone && !zone.trim())}
      >
        {saving ? 'Checking…' : 'Save'}
      </button>
      <button type="button" className="btn btn-ghost btn-sm" onClick={onDone} disabled={saving}>
        Cancel
      </button>
    </form>
  )
}

function ConnectButton({
  provider,
  onError,
}: {
  provider: CredentialProvider
  onError: (message: string | null) => void
}) {
  const start = useAction(api.credentials.startOpenRouterConnect)
  const [busy, setBusy] = useState(false)
  if (provider !== 'openrouter') {
    // Sign in with ChatGPT waits on OpenAI granting Realyze access.
    return (
      <button type="button" className="btn btn-sm" disabled title="Waiting on OpenAI access">
        Sign in with ChatGPT
      </button>
    )
  }
  async function connect() {
    setBusy(true)
    onError(null)
    try {
      const { url } = await start({
        callbackUrl: `${window.location.origin}/connect/openrouter`,
      })
      window.location.assign(url)
    } catch (err) {
      onError(errorMessage(err, 'Could not start the sign-in. Try again.'))
      setBusy(false)
    }
  }
  return (
    <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void connect()}>
      {busy ? 'Opening…' : 'Connect with OpenRouter'}
    </button>
  )
}

function ChatSettings({ data }: { data: Data }) {
  const setPreferred = useConvexMutation(api.credentials.setPreferredChatProvider)
  const setPolicy = useConvexMutation(api.users.updateKeyFailurePolicy)
  const connectedAi = data.providers.filter(
    (p) => p.connected && PROVIDER_INFO[p.provider].kind === 'ai',
  )
  if (!connectedAi.length) return null
  return (
    <div className="flex flex-col gap-2 pt-2 text-sm">
      {connectedAi.length > 1 && (
        <label className="flex flex-wrap items-center gap-2">
          <span>Chat uses</span>
          <select
            className="input py-1 text-sm"
            style={{ width: 'auto' }}
            value={data.chatProvider ?? ''}
            onChange={(e) => void setPreferred({ provider: e.target.value as CredentialProvider })}
          >
            {connectedAi.map((p) => (
              <option key={p.provider} value={p.provider}>
                {PROVIDER_INFO[p.provider].label}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="flex flex-wrap items-center gap-2">
        <span>If your AI key fails</span>
        <select
          className="input py-1 text-sm"
          style={{ width: 'auto' }}
          value={data.onKeyFailure}
          onChange={(e) =>
            void setPolicy({ policy: e.target.value as 'fallback_to_credits' | 'stop' })
          }
        >
          <option value="fallback_to_credits">Continue on credits</option>
          <option value="stop">Stop and ask me</option>
        </select>
      </label>
    </div>
  )
}
