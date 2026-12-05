/**
 * Runs a chat turn on the user's own AI key, and decides what happens if that
 * key fails.
 *
 * A failure before the reply starts (the first chunk after the run starts is
 * an error: a bad key, a spent quota, a plan cap) goes to `beforeReply`, which
 * returns the stream to send instead: the same turn on our key, or an error
 * asking the user. A failure once the reply has started passes through, and
 * `afterReply` is told.
 */

type Chunk = { type: string }
/** A `RUN_ERROR` chunk's fields we read. */
type ErrorFields = { message?: string; code?: string }

/** Chunks that come before anything the user would see. */
const PREAMBLE = new Set(['RUN_STARTED', 'STEP_STARTED', 'STATE_SNAPSHOT'])

const isError = <C extends Chunk>(c: C): c is C & ErrorFields => c.type === 'RUN_ERROR'

export async function* withKeyFallback<C extends Chunk>(
  ownKey: AsyncIterable<C>,
  handlers: {
    beforeReply: (error: C & ErrorFields) => Promise<AsyncIterable<C>>
    afterReply?: (error: C & ErrorFields) => Promise<void>
  },
): AsyncGenerator<C> {
  const held: C[] = []
  let started = false
  for await (const chunk of ownKey) {
    if (!started) {
      if (PREAMBLE.has(chunk.type)) {
        held.push(chunk)
        continue
      }
      if (isError(chunk)) {
        yield* await handlers.beforeReply(chunk)
        return
      }
      started = true
      yield* held
    }
    if (isError(chunk)) await handlers.afterReply?.(chunk)
    yield chunk
  }
  // A stream that ended before saying anything: send what was held.
  if (!started) yield* held
}

/** One error chunk as a stream, for the "ask the user" outcome. */
export async function* errorStream<C extends Chunk>(chunk: C): AsyncGenerator<C> {
  yield chunk
}
