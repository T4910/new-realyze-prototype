import { describe, expect, it, vi } from 'vite-plus/test'
import { errorStream, withKeyFallback } from './keyFallback'

type C = { type: string; delta?: string; code?: string; message?: string }

async function* from(chunks: C[]) {
  for (const c of chunks) yield c
}

async function collect(stream: AsyncIterable<C>) {
  const out: C[] = []
  for await (const c of stream) out.push(c)
  return out
}

const started: C = { type: 'RUN_STARTED' }
const text = (delta: string): C => ({ type: 'TEXT_MESSAGE_CONTENT', delta })
const failed: C = { type: 'RUN_ERROR', code: '401', message: 'invalid x-api-key' }

describe('withKeyFallback', () => {
  it('passes a working key’s stream through untouched', async () => {
    const beforeReply = vi.fn()
    const chunks = [started, text('Hi'), { type: 'RUN_FINISHED' }]
    expect(await collect(withKeyFallback(from(chunks), { beforeReply }))).toEqual(chunks)
    expect(beforeReply).not.toHaveBeenCalled()
  })

  it('swaps in the fallback stream when the key fails before the reply', async () => {
    const fallback = [started, text('From credits'), { type: 'RUN_FINISHED' }]
    const beforeReply = vi.fn(async () => from(fallback))
    const out = await collect(withKeyFallback(from([started, failed]), { beforeReply }))
    expect(beforeReply).toHaveBeenCalledWith(failed)
    // The failed run's start is dropped, so the client sees one run.
    expect(out).toEqual(fallback)
  })

  it('can answer with an error asking the user instead', async () => {
    const ask = { ...failed, code: 'KEY_FAILED' }
    const out = await collect(
      withKeyFallback(from([started, failed]), { beforeReply: async () => errorStream(ask) }),
    )
    expect(out).toEqual([ask])
  })

  it('a failure after the reply started passes through and is reported', async () => {
    const beforeReply = vi.fn()
    const afterReply = vi.fn(async () => undefined)
    const chunks = [started, text('Half'), failed]
    const out = await collect(withKeyFallback(from(chunks), { beforeReply, afterReply }))
    expect(out).toEqual(chunks)
    expect(beforeReply).not.toHaveBeenCalled()
    expect(afterReply).toHaveBeenCalledWith(failed)
  })
})
