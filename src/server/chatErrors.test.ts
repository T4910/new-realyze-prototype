import { describe, expect, it } from 'vite-plus/test'
import { classifyFailure, explainErrors, ourKeyError, ownKeyError } from './chatErrors'

const anthropicBroke = {
  code: '400',
  message:
    '400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."}}',
}

describe('classifyFailure', () => {
  it.each([
    [anthropicBroke, 'billing'],
    [
      { code: '429', message: 'You exceeded your current quota, please check your plan' },
      'billing',
    ],
    [{ code: '401', message: 'invalid x-api-key' }, 'rejected'],
    [{ message: 'Incorrect API key provided: sk-abc' }, 'rejected'],
    [{ code: '429', message: 'Rate limit reached for requests' }, 'rate_limit'],
    [{ code: '529', message: 'Overloaded' }, 'busy'],
    [{ message: 'fetch failed' }, 'busy'],
    [{ code: 'context_overflow', message: 'prompt is too long' }, 'too_long'],
    [{ message: 'Something odd' }, 'other'],
  ])('%j is %s', (failure, kind) => {
    expect(classifyFailure(failure)).toBe(kind)
  })
})

describe('messages', () => {
  it("our key's billing problem never reads like the user's credits", () => {
    const { code, message } = ourKeyError(anthropicBroke)
    expect(code).toBe('SERVICE_UNAVAILABLE')
    expect(message).toContain("Our AI provider isn't working")
    expect(message).not.toMatch(/credit balance|Anthropic/i)
  })

  it("the user's own key names the provider and the reason", () => {
    expect(ownKeyError('OpenAI', { code: '401', message: 'invalid' })).toBe(
      'OpenAI rejected your key. It may have been revoked or mistyped.',
    )
    expect(ownKeyError('Gemini', { message: 'Something odd' })).toBe(
      'Your Gemini key failed: Something odd',
    )
  })
})

describe('explainErrors', () => {
  it('rewrites model errors only, leaving ours and a stop alone', async () => {
    async function* source() {
      yield { type: 'TEXT_MESSAGE_CONTENT', delta: 'hi' }
      yield { type: 'RUN_ERROR', code: '529', message: 'Overloaded' }
      yield { type: 'RUN_ERROR', code: 'KEY_FAILED', message: 'already ours' }
      yield { type: 'RUN_ERROR', code: 'aborted', message: 'Request aborted' }
    }
    const out = []
    for await (const c of explainErrors(source(), ourKeyError)) out.push(c)
    expect(out.map((c) => ('code' in c ? c.code : c.type))).toEqual([
      'TEXT_MESSAGE_CONTENT',
      'SERVICE_UNAVAILABLE',
      'KEY_FAILED',
      'aborted',
    ])
  })
})
