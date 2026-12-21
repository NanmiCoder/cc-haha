/**
 * The probe used to wait for a whole non-streamed reply, which a reasoning model
 * or a relay that forces thinking takes long to finish. Streaming formats now pass
 * at the first content delta and drop the connection. A 200 alone does not pass:
 * relays answer 200 + `message_start` and then report "no channel" in the stream.
 */

import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ProviderService } from './providerService.js'

type FetchCall = { url: string; init: RequestInit | undefined }

let tmpDir: string
let originalFetch: typeof globalThis.fetch
let originalConfigDir: string | undefined
let calls: FetchCall[]

const probe = () => ({
  baseUrl: 'https://agentrouter.org/v1',
  apiKey: 'sk-test-key-123456',
  modelId: 'gpt-6.1-sol',
  apiFormat: 'openai_chat' as const,
})

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(tmpdir(), 'provider-service-probe-'))
  originalConfigDir = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = tmpDir
  originalFetch = globalThis.fetch
  calls = []
})

afterEach(async () => {
  globalThis.fetch = originalFetch
  if (originalConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = originalConfigDir
  await rm(tmpDir, { recursive: true, force: true })
})

describe('testProviderConfig first-token probe', () => {
  let timeout: ReturnType<typeof spyOn> | undefined

  afterEach(() => { timeout?.mockRestore(); timeout = undefined })

  const encoder = new TextEncoder()
  const sseResponse = (chunks: string[], { close = true } = {}) => new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      if (close) controller.close()
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } })
  const anthropicEvent = (type: string, data: Record<string, unknown> = {}) =>
    `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
  const messageStart = anthropicEvent('message_start', {
    message: { id: 'msg_probe', type: 'message', role: 'assistant', content: [], model: 'claude-opus-5-5-20261201' },
  })
  const chatChunk = (delta: Record<string, unknown>) =>
    `data: ${JSON.stringify({ id: 'chatcmpl-probe', object: 'chat.completion.chunk', model: 'gpt-6.1-sol-2026', choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`
  const responsesEvent = (type: string, data: Record<string, unknown>) =>
    `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
  const anthropicProbe = {
    ...probe(), baseUrl: 'https://api.xingchiapi.com', modelId: 'claude-opus-5-5', apiFormat: 'anthropic' as const,
  }
  const serve = (respond: () => Response) => {
    const signals: AbortSignal[] = []
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      calls.push({ url, init })
      if (init?.signal) signals.push(init.signal)
      return respond()
    }) as typeof globalThis.fetch
    return signals
  }

  test('an Anthropic probe streams and passes at the first delta without waiting for the rest', async () => {
    // Never closed: a probe that waited for the whole reply would hang here.
    const signals = serve(() => sseResponse([
      messageStart,
      anthropicEvent('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '' } }),
      anthropicEvent('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: 'The user' } }),
    ], { close: false }))

    const result = await new ProviderService().testProviderConfig(anthropicProbe)

    expect(result.connectivity).toMatchObject({ success: true, modelUsed: 'claude-opus-5-5-20261201', httpStatus: 200 })
    expect(JSON.parse(calls[0]!.init?.body as string).stream).toBe(true)
    // The connection is dropped once the first token is in.
    expect(signals[0]?.aborted).toBe(true)
  })

  test('a 200 stream that reports an error before any content fails with that error', async () => {
    serve(() => sseResponse([
      messageStart,
      anthropicEvent('error', { error: { type: 'api_error', message: 'get_channel_failed: no available channel' } }),
    ]))

    const result = await new ProviderService().testProviderConfig(anthropicProbe)

    expect(result.connectivity).toMatchObject({ success: false, error: 'get_channel_failed: no available channel', httpStatus: 200 })
  })

  test('a stream that ends without any content fails', async () => {
    serve(() => sseResponse([messageStart, anthropicEvent('message_stop')]))

    const result = await new ProviderService().testProviderConfig(anthropicProbe)

    expect(result.connectivity.success).toBe(false)
    expect(result.connectivity.error).toContain('Stream ended before any content')
  })

  test('an OpenAI Chat probe skips the role-only delta and streams the proxy step too', async () => {
    serve(() => sseResponse([
      chatChunk({ role: 'assistant', content: '' }),
      chatChunk({ reasoning_content: 'ok' }),
    ], { close: false }))

    const result = await new ProviderService().testProviderConfig(probe())

    expect(result.connectivity).toMatchObject({ success: true, modelUsed: 'gpt-6.1-sol-2026' })
    expect(result.proxy).toMatchObject({ success: true, reason: 'api_format' })
    expect(calls.length).toBe(2)
    for (const call of calls) expect(JSON.parse(call.init?.body as string).stream).toBe(true)
  })

  test('a Responses API probe passes at the first output delta', async () => {
    serve(() => sseResponse([
      responsesEvent('response.created', { response: { id: 'resp_probe', model: 'gpt-6.1-sol-2026', status: 'in_progress', output: [] } }),
      responsesEvent('response.output_item.added', { output_index: 0, item: { type: 'message', id: 'msg_1', role: 'assistant', status: 'in_progress', content: [] } }),
      responsesEvent('response.content_part.added', { item_id: 'msg_1', output_index: 0, content_index: 0, part: { type: 'output_text', text: '' } }),
      responsesEvent('response.output_text.delta', { item_id: 'msg_1', output_index: 0, content_index: 0, delta: 'ok' }),
    ], { close: false }))

    const result = await new ProviderService().testProviderConfig({ ...probe(), apiFormat: 'openai_responses' })

    expect(result.connectivity).toMatchObject({ success: true, modelUsed: 'gpt-6.1-sol-2026' })
    expect(result.proxy?.success).toBe(true)
    expect(JSON.parse(calls[0]!.init?.body as string).stream).toBe(true)
  })

  test('a gateway that ignores stream and answers JSON labelled text/plain still passes', async () => {
    serve(() => new Response(JSON.stringify({
      id: 'chatcmpl-probe', object: 'chat.completion', model: 'gpt-6.1-sol-2026',
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    }), { headers: { 'Content-Type': 'text/plain; charset=utf-8' } }))

    const result = await new ProviderService().testProviderConfig(probe())

    expect(result.connectivity).toMatchObject({ success: true, modelUsed: 'gpt-6.1-sol-2026' })
    expect(result.proxy?.success).toBe(true)
  })

  test('a stream that stalls before the first token times out at 25 seconds', async () => {
    const clock = new AbortController()
    timeout = spyOn(AbortSignal, 'timeout').mockReturnValue(clock.signal)
    serve(() => {
      const signal = calls.at(-1)?.init?.signal ?? undefined
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(messageStart))
          signal?.addEventListener('abort', () => controller.error(signal.reason))
          setTimeout(() => clock.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), 5)
        },
      }), { headers: { 'Content-Type': 'text/event-stream' } })
    })

    const result = await new ProviderService().testProviderConfig(anthropicProbe)

    expect(timeout).toHaveBeenCalledWith(25_000)
    expect(result.connectivity).toMatchObject({ success: false, error: 'Request timed out (25s)' })
  })
})
