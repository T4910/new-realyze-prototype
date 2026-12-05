/**
 * Extraction runs on our key; when our provider fails (no credit, rejected,
 * overloaded) it runs on the requesting user's AI key instead. The model calls
 * are replaced: `ours` and `theirs` stand for the two keys.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { listingData } from './fixtures'

const calls = vi.hoisted(() => ({ ours: [] as unknown[], theirs: [] as unknown[] }))
const behaviour = vi.hoisted(() => ({
  ours: (): unknown => undefined,
  theirs: (): unknown => undefined,
}))

vi.mock('@tanstack/ai-anthropic', () => ({
  createAnthropicChat: () => ({ key: 'ours' }),
}))
vi.mock('../lib/aiAdapters', () => ({
  userKeyAdapter: () => ({ key: 'theirs' }),
}))
vi.mock('@tanstack/ai', () => ({
  chat: async ({ adapter }: { adapter: { key: 'ours' | 'theirs' } }) => {
    calls[adapter.key].push(adapter)
    return behaviour[adapter.key]()
  },
}))

const { extractListing, onceKey, OurAiDown, OwnAiKeyFailed, ExtractionNotConfigured } =
  await import('./extract')

const noCredit = () => {
  throw Object.assign(
    new Error('400 Your credit balance is too low to access the Anthropic API.'),
    {
      status: 400,
    },
  )
}
const page = ['https://propertypro.ng/property/1', '# A flat'] as const
const theirKey = { provider: 'openai' as const, apiKey: 'sk-user' }

const saved = process.env.ANTHROPIC_API_KEY
beforeEach(() => {
  process.env.ANTHROPIC_API_KEY = 'sk-ours'
  calls.ours.length = 0
  calls.theirs.length = 0
  behaviour.ours = () => listingData()
  behaviour.theirs = () => listingData()
})
afterEach(() => {
  if (saved === undefined) delete process.env.ANTHROPIC_API_KEY
  else process.env.ANTHROPIC_API_KEY = saved
})

describe('extraction with a fallback to the user’s key', () => {
  it('uses ours when it works, without loading the user’s key', async () => {
    const load = vi.fn(async () => theirKey)
    await extractListing(...page, onceKey(load))
    expect(calls.ours).toHaveLength(1)
    expect(calls.theirs).toHaveLength(0)
    expect(load).not.toHaveBeenCalled()
  })

  it('runs on the user’s key when ours is out of credit', async () => {
    behaviour.ours = noCredit
    const data = await extractListing(
      ...page,
      onceKey(async () => theirKey),
    )
    expect(data.title).toBe(listingData().title)
    expect(calls.theirs).toHaveLength(1)
  })

  it('runs on the user’s key when ours is not set', async () => {
    delete process.env.ANTHROPIC_API_KEY
    await extractListing(
      ...page,
      onceKey(async () => theirKey),
    )
    expect(calls.ours).toHaveLength(0)
    expect(calls.theirs).toHaveLength(1)
  })

  it('says our AI is down when the user has no key', async () => {
    behaviour.ours = noCredit
    await expect(
      extractListing(
        ...page,
        onceKey(async () => undefined),
      ),
    ).rejects.toBeInstanceOf(OurAiDown)
    delete process.env.ANTHROPIC_API_KEY
    await expect(extractListing(...page)).rejects.toBeInstanceOf(ExtractionNotConfigured)
  })

  it('names the user’s provider and reason when their key fails too', async () => {
    behaviour.ours = noCredit
    behaviour.theirs = () => {
      throw Object.assign(new Error('Incorrect API key provided'), { status: 401 })
    }
    const error = await extractListing(
      ...page,
      onceKey(async () => theirKey),
    ).catch((e) => e)
    expect(error).toBeInstanceOf(OwnAiKeyFailed)
    expect(error.message).toBe('OpenAI rejected your key. It may have been revoked or mistyped.')
  })

  it('does not retry a page the model could not read', async () => {
    behaviour.ours = () => {
      throw new Error('output did not match the schema')
    }
    await expect(
      extractListing(
        ...page,
        onceKey(async () => theirKey),
      ),
    ).rejects.toThrow('output did not match the schema')
    expect(calls.theirs).toHaveLength(0)
  })
})
