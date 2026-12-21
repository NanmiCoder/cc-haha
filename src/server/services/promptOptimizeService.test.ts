import { expect, test } from 'bun:test'
import { SDKControlRequestInnerSchema } from '../../entrypoints/sdk/controlSchemas.js'
import type { SavedProvider } from '../types/provider.js'
import { ANTIGRAVITY_PROVIDER_ID, AntigravityError } from './antigravityAcp.js'
import {
  DraftPromptOptimizeService,
  PromptOptimizeService,
  buildDraftPromptOptimizeSystemPrompt,
  draftPromptOptimizeInputSchema,
  promptOptimizeInputSchema,
  resolveAndRunDraftPromptOptimize,
} from './promptOptimizeService.js'

const url = new URL('http://127.0.0.1/api/sessions/s/optimize-prompt')
const body = {
  requestId: '11111111-1111-4111-8111-111111111111',
  prompt: 'fix the login bug',
}

test('optimizes prompt through control channel and rejects duplicate request IDs', async () => {
  const calls: unknown[][] = []
  const service = new PromptOptimizeService({
    ensure: async () => {},
    control: async (...args) => {
      calls.push(args)
      return { optimizedPrompt: 'Fix the authentication login bug and add regression tests.' }
    },
  })
  const result = await service.optimize('s', body, url, new AbortController().signal)
  expect(result).toEqual({
    requestId: body.requestId,
    optimizedPrompt: 'Fix the authentication login bug and add regression tests.',
  })
  expect(calls[0]?.slice(0, 3)).toEqual([
    's',
    {
      subtype: 'optimize_prompt',
      request_id: body.requestId,
      prompt: 'fix the login bug',
    },
    120_000,
  ])
  expect(service.hasPendingWork()).toBe(false)
  await expect(
    service.optimize('s', body, url, new AbortController().signal),
  ).rejects.toMatchObject({ statusCode: 409 })
})

test('cancel sends CLI cancel control and aborts in-flight optimization', async () => {
  const calls: Record<string, unknown>[] = []
  let release!: () => void
  const service = new PromptOptimizeService({
    ensure: async () => {},
    control: async (_id, request, _timeout, signal) => {
      calls.push(request)
      if (request.subtype === 'cancel_optimize_prompt') return { cancelled: true }
      await new Promise<void>(resolve => {
        release = resolve
        signal?.addEventListener('abort', () => resolve(), { once: true })
      })
      return { optimizedPrompt: 'late' }
    },
  })
  const pending = service.optimize('s', body, url, new AbortController().signal)
  await Bun.sleep(10)
  expect(service.hasPendingWork()).toBe(true)
  await expect(
    service.optimize(
      's',
      { requestId: '22222222-2222-4222-8222-222222222222', prompt: 'second' },
      url,
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ statusCode: 409 })
  expect(await service.cancel('s', body.requestId)).toBe(true)
  release()
  await expect(pending).rejects.toMatchObject({ statusCode: 499 })
  expect(calls.map(call => call.subtype)).toEqual([
    'optimize_prompt',
    'cancel_optimize_prompt',
  ])
  expect(service.hasPendingWork()).toBe(false)
})

test('cancel before POST tombstones the request ID so a racing POST cannot start', async () => {
  const calls: string[] = []
  const service = new PromptOptimizeService({
    ensure: async () => { calls.push('ensure') },
    control: async () => { calls.push('control'); return { optimizedPrompt: 'nope' } },
  })
  expect(await service.cancel('s', body.requestId)).toBe(false)
  await expect(
    service.optimize('s', body, url, new AbortController().signal),
  ).rejects.toMatchObject({ statusCode: 409 })
  expect(calls).toEqual([])
})

test('validates HTTP input and SDK control schemas', () => {
  expect(promptOptimizeInputSchema.parse({ ...body, prompt: '  hello  ' }).prompt).toBe('hello')
  for (const invalid of [
    {},
    { ...body, requestId: 'not-a-uuid' },
    { ...body, prompt: '   ' },
    { ...body, extra: true },
  ]) {
    expect(promptOptimizeInputSchema.safeParse(invalid).success).toBe(false)
  }
  for (const request of [
    { subtype: 'optimize_prompt', request_id: body.requestId, prompt: body.prompt },
    { subtype: 'cancel_optimize_prompt', request_id: body.requestId },
  ]) {
    expect(SDKControlRequestInnerSchema().safeParse(request).success).toBe(true)
  }
})

const draftUrl = new URL('http://127.0.0.1/api/prompt-optimize')
const fixtureProvider: SavedProvider = {
  id: 'custom-provider',
  name: 'Custom Provider',
  apiKey: 'sk-fixture',
  baseUrl: 'http://127.0.0.1:9999',
  models: {
    main: 'claude-sonnet-4-5',
    haiku: 'claude-haiku-4-5',
    sonnet: 'claude-sonnet-4-5',
    opus: 'claude-opus-4-5',
  },
}

test('draft prompt optimize schema validates optional runtime fields and rejects unknown keys', () => {
  expect(
    draftPromptOptimizeInputSchema.parse({
      requestId: body.requestId,
      prompt: '  refactor auth  ',
      workDir: ' /repo/app ',
      providerId: null,
      modelId: 'claude-sonnet-5-5',
    }),
  ).toEqual({
    requestId: body.requestId,
    prompt: 'refactor auth',
    workDir: '/repo/app',
    providerId: null,
    modelId: 'claude-sonnet-5-5',
  })
  expect(
    draftPromptOptimizeInputSchema.parse({
      requestId: body.requestId,
      prompt: 'hello',
      workDir: '',
    }).workDir,
  ).toBe('')
  for (const invalid of [
    {},
    { requestId: 'bad', prompt: 'hello' },
    { requestId: body.requestId, prompt: '   ' },
    { requestId: body.requestId, prompt: 'hello', providerId: '' },
    { requestId: body.requestId, prompt: 'hello', modelId: '' },
    { requestId: body.requestId, prompt: 'hello', extra: 1 },
  ]) {
    expect(draftPromptOptimizeInputSchema.safeParse(invalid).success).toBe(false)
  }
})

test('DraftPromptOptimizeService handles success, duplicate IDs, cancellation, and tombstones', async () => {
  let release!: () => void
  const service = new DraftPromptOptimizeService({
    optimize: async (input, _url, signal) => {
      if (input.prompt === 'slow') {
        await new Promise<void>(resolve => {
          release = resolve
          signal.addEventListener('abort', () => resolve(), { once: true })
        })
        return 'too late'
      }
      return `Optimized: ${input.prompt}`
    },
  })

  const first = await service.optimize(body, draftUrl, new AbortController().signal)
  expect(first).toEqual({
    requestId: body.requestId,
    optimizedPrompt: 'Optimized: fix the login bug',
  })
  expect(service.hasPendingWork()).toBe(false)
  await expect(
    service.optimize(body, draftUrl, new AbortController().signal),
  ).rejects.toMatchObject({ statusCode: 409 })

  const slowId = '33333333-3333-4333-8333-333333333333'
  const pending = service.optimize(
    { requestId: slowId, prompt: 'slow' },
    draftUrl,
    new AbortController().signal,
  )
  await Bun.sleep(10)
  expect(service.hasPendingWork()).toBe(true)
  expect(await service.cancel(slowId)).toBe(true)
  release()
  await expect(pending).rejects.toMatchObject({
    statusCode: 499,
    code: 'PROMPT_OPTIMIZE_CANCELLED',
  })
  expect(service.hasPendingWork()).toBe(false)

  // Tombstone from DELETE before POST rejects a racing POST.
  const tombstoneId = '44444444-4444-4444-8444-444444444444'
  expect(await service.cancel(tombstoneId)).toBe(false)
  await expect(
    service.optimize({ requestId: tombstoneId, prompt: 'race' }, draftUrl, new AbortController().signal),
  ).rejects.toMatchObject({ statusCode: 409 })
})

test('resolveAndRunDraftPromptOptimize routes saved providers, Claude Official, and Antigravity properly', async () => {
  const captured: Array<{ providerId: string; modelId: string; system: string; user: string }> = []
  const claudeCalls: Array<{ requestId: string; prompt: string; workDir?: string; modelId?: string }> = []

  // Explicit saved provider uses providerTextCompletion with workspace context and cleans output wrappers.
  const fromSaved = await resolveAndRunDraftPromptOptimize(
    {
      requestId: body.requestId,
      prompt: 'fix @ChatInput.tsx',
      workDir: '/workspace/my-project/',
      providerId: fixtureProvider.id,
      modelId: 'custom-model',
    },
    draftUrl,
    new AbortController().signal,
    30_000,
    {
      providerLookup: {
        listProviders: async () => ({ activeId: null }),
        getProvider: async () => fixtureProvider,
      },
      completeText: async req => {
        captured.push({
          providerId: req.provider.id,
          modelId: req.modelId,
          system: req.system,
          user: req.user,
        })
        return {
          ok: true,
          text: '<optimized_prompt>Inspect @ChatInput.tsx and fix the submit bug.</optimized_prompt>',
        }
      },
      runClaudeOfficial: async () => {
        throw new Error('should not call Claude Official')
      },
    },
  )
  expect(fromSaved).toBe('Inspect @ChatInput.tsx and fix the submit bug.')
  expect(captured[0]?.providerId).toBe(fixtureProvider.id)
  expect(captured[0]?.modelId).toBe('custom-model')
  expect(captured[0]?.system).toBe(buildDraftPromptOptimizeSystemPrompt('/workspace/my-project/'))
  expect(captured[0]?.system).toContain('Current project workspace name: my-project')
  expect(captured[0]?.user).toContain('fix @ChatInput.tsx')

  // Explicit providerId: null routes to ephemeral Claude Official runner.
  const fromClaude = await resolveAndRunDraftPromptOptimize(
    {
      requestId: body.requestId,
      prompt: 'write tests',
      workDir: '/workspace/my-project',
      providerId: null,
      modelId: 'claude-sonnet-5-5',
    },
    draftUrl,
    new AbortController().signal,
    30_000,
    {
      providerLookup: {
        listProviders: async () => ({ activeId: fixtureProvider.id }),
        getProvider: async () => fixtureProvider,
      },
      runClaudeOfficial: async opts => {
        claudeCalls.push({
          requestId: opts.requestId,
          prompt: opts.prompt,
          workDir: opts.workDir,
          modelId: opts.modelId,
        })
        return 'Write unit tests covering the new draft prompt optimizer.'
      },
    },
  )
  expect(fromClaude).toBe('Write unit tests covering the new draft prompt optimizer.')
  expect(claudeCalls).toEqual([
    {
      requestId: body.requestId,
      prompt: 'write tests',
      workDir: '/workspace/my-project',
      modelId: 'claude-sonnet-5-5',
    },
  ])

  // Antigravity draft optimization delegates to runAntigravity, cleans wrappers, and maps AntigravityError codes.
  const agyDraftCalls: Array<{ requestId: string; prompt: string; workDir?: string; modelId?: string }> = []
  const fromAntigravity = await resolveAndRunDraftPromptOptimize(
    {
      requestId: body.requestId,
      prompt: 'fix login',
      workDir: '/workspace/my-project',
      providerId: ANTIGRAVITY_PROVIDER_ID,
      modelId: 'gemini-4-neon',
    },
    draftUrl,
    new AbortController().signal,
    30_000,
    {
      providerLookup: {
        listProviders: async () => ({ activeId: null }),
        getProvider: async () => fixtureProvider,
      },
      runClaudeOfficial: async () => 'nope',
      runAntigravity: async opts => {
        agyDraftCalls.push({
          requestId: opts.requestId,
          prompt: opts.prompt,
          workDir: opts.workDir,
          modelId: opts.modelId,
        })
        return '<optimized_prompt>Fix the login validation flow.</optimized_prompt>'
      },
    },
  )
  expect(fromAntigravity).toBe('Fix the login validation flow.')
  expect(agyDraftCalls).toEqual([
    {
      requestId: body.requestId,
      prompt: 'fix login',
      workDir: '/workspace/my-project',
      modelId: 'gemini-4-neon',
    },
  ])

  // Without a wired Antigravity runner, draft optimize rejects with 409 ANTIGRAVITY_UNSUPPORTED.
  await expect(
    resolveAndRunDraftPromptOptimize(
      {
        requestId: body.requestId,
        prompt: 'hello',
        providerId: ANTIGRAVITY_PROVIDER_ID,
      },
      draftUrl,
      new AbortController().signal,
      30_000,
      {
        providerLookup: {
          listProviders: async () => ({ activeId: null }),
          getProvider: async () => fixtureProvider,
        },
        runClaudeOfficial: async () => 'nope',
      },
    ),
  ).rejects.toMatchObject({ statusCode: 409, code: 'ANTIGRAVITY_UNSUPPORTED' })

  // Antigravity auth/installation/model errors map to expected HTTP status codes.
  for (const [code, expectedStatus] of [
    ['ANTIGRAVITY_LOGIN_REQUIRED', 401],
    ['ANTIGRAVITY_NOT_INSTALLED', 409],
    ['ANTIGRAVITY_MODEL_UNAVAILABLE', 400],
    ['ANTIGRAVITY_TURN_FAILED', 502],
  ] as const) {
    await expect(
      resolveAndRunDraftPromptOptimize(
        { requestId: body.requestId, prompt: 'hello', providerId: ANTIGRAVITY_PROVIDER_ID },
        draftUrl,
        new AbortController().signal,
        30_000,
        {
          providerLookup: {
            listProviders: async () => ({ activeId: null }),
            getProvider: async () => fixtureProvider,
          },
          runClaudeOfficial: async () => 'nope',
          runAntigravity: async () => {
            throw new AntigravityError(code, `err:${code}`)
          },
        },
      ),
    ).rejects.toMatchObject({ statusCode: expectedStatus, code })
  }

  // Provider completion errors map to expected HTTP status codes.
  for (const [reason, expectedStatus] of [
    ['auth', 401],
    ['timeout', 504],
    ['aborted', 499],
    ['upstream', 502],
  ] as const) {
    await expect(
      resolveAndRunDraftPromptOptimize(
        { requestId: body.requestId, prompt: 'hello', providerId: fixtureProvider.id },
        draftUrl,
        new AbortController().signal,
        30_000,
        {
          providerLookup: {
            listProviders: async () => ({ activeId: fixtureProvider.id }),
            getProvider: async () => fixtureProvider,
          },
          completeText: async () => ({ ok: false, reason, message: `fail:${reason}` }),
          runClaudeOfficial: async () => 'nope',
        },
      ),
    ).rejects.toMatchObject({ statusCode: expectedStatus })
  }
})

test('PromptOptimizeService bypasses Claude CLI control channel for Antigravity sessions and cancels cleanly', async () => {
  const controlCalls: unknown[] = []
  let release!: () => void
  const service = new PromptOptimizeService({
    ensure: async () => { controlCalls.push('ensure') },
    control: async () => { controlCalls.push('control'); return {} },
    isAntigravitySession: async () => true,
    runAntigravity: async ({ prompt, signal }) => {
      if (prompt === 'slow') {
        await new Promise<void>(resolve => {
          release = resolve
          signal.addEventListener('abort', () => resolve(), { once: true })
        })
        return 'late'
      }
      return `AGY optimized: ${prompt}`
    },
  })

  const ok = await service.optimize('agy-1', body, url, new AbortController().signal)
  expect(ok).toEqual({ requestId: body.requestId, optimizedPrompt: 'AGY optimized: fix the login bug' })
  expect(controlCalls).toEqual([])

  const slowId = '55555555-5555-4555-8555-555555555555'
  const pending = service.optimize('agy-1', { requestId: slowId, prompt: 'slow' }, url, new AbortController().signal)
  await Bun.sleep(10)
  expect(await service.cancel('agy-1', slowId)).toBe(true)
  release()
  await expect(pending).rejects.toMatchObject({ statusCode: 499, code: 'PROMPT_OPTIMIZE_CANCELLED' })
  expect(controlCalls).toEqual([])
})
