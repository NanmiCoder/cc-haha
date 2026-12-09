import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { handleSessionsApi } from '../api/sessions.js'
import { handleModelsApi } from '../api/models.js'
import { ProviderService } from '../services/providerService.js'
import { hahaOpenAIOAuthService } from '../services/hahaOpenAIOAuthService.js'
import { hahaGrokOAuthService } from '../services/hahaGrokOAuthService.js'
import { SessionService } from '../services/sessionService.js'
import { OPENAI_CODEX_RELEASE_SOURCES } from '../../services/openaiAuth/clientVersion.js'
import { OPENAI_CODEX_CLIENT_VERSION } from '../../services/openaiAuth/client.js'
import { clearOpenAICodexModelCatalogCache } from '../../services/openaiAuth/modelCatalog.js'
import { clearGrokModelCatalogCache } from '../../services/grokAuth/modelCatalog.js'
import { sanitizePath } from '../../utils/sessionStoragePortable.js'
import { roughTokenCountEstimationForMessage } from '../../services/tokenEstimation.js'
import { tokenCountWithEstimation } from '../../utils/tokens.js'
import type { Message } from '../../types/message.js'
import { createSandboxedTestEnvironment } from '../../../scripts/pr/test-environment.js'

const sessionId = 'a1111111-b222-c333-d444-e55555555555'
const originalEnv = { ...process.env }
const originalFetch = globalThis.fetch
let configDir: string
let filePath: string

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'context-provider-usage-'))
  const fixtureEnv = createSandboxedTestEnvironment(configDir, {
    CLAUDE_CONFIG_DIR: configDir,
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
    ANTHROPIC_API_KEY: 'sk-ant-test-fake',
    CLAUDE_CODE_SIMPLE: '1',
    CLAUDE_CODE_LOCAL_SKIP_REMOTE_PREFETCH: '1',
  })
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, fixtureEnv)
  globalThis.fetch = (() => {
    throw new Error('Network access is blocked in the transcript context fixture')
  }) as typeof fetch
  const workDir = join(configDir, 'project')
  filePath = join(configDir, 'projects', sanitizePath(workDir), `${sessionId}.jsonl`)
  await mkdir(dirname(filePath), { recursive: true })
  const entries = [
    { type: 'session-meta', workDir },
    {
      type: 'assistant',
      uuid: 'qwen-history',
      message: {
        id: 'qwen-response', role: 'assistant', model: 'qwen4.0-max-preview',
        content: [{ type: 'text', text: 'old history '.repeat(360_000) }],
        usage: { input_tokens: 900_000, output_tokens: 1_000 },
      },
    },
    {
      type: 'assistant',
      uuid: 'deepseek-response',
      message: {
        id: 'deepseek-response', role: 'assistant', model: 'deepseek-flash',
        content: [{ type: 'text', text: 'Continued with DeepSeek' }],
        usage: {
          input_tokens: 235, output_tokens: 937,
          cache_read_input_tokens: 815_232, cache_creation_input_tokens: 0,
        },
      },
    },
  ]
  await writeFile(filePath, entries.map(entry => JSON.stringify(entry)).join('\n') + '\n')
})

afterEach(async () => {
  globalThis.fetch = originalFetch
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, originalEnv)
  await rm(configDir, { recursive: true, force: true })
})

describe('transcript context after switching providers', () => {
  it('uses the latest prompt including cached input, then estimates only subsequent messages', async () => {
    const service = new SessionService()
    const initial = await service.getTranscriptContextEstimate(sessionId)
    expect(initial?.totalTokens).toBe(816_404)
    expect(initial?.model).toBe('deepseek-flash')
    expect(initial?.rawMaxTokens).toBe(1_000_000)
    expect(initial?.percentage).toBe(82)

    const tail = {
      type: 'user', uuid: 'new-tool-result',
      message: { role: 'user', content: [{ type: 'text', text: 'new tool result '.repeat(200) }] },
    }
    await appendFile(filePath, JSON.stringify(tail) + '\n')
    const updated = await service.getTranscriptContextEstimate(sessionId)
    expect(updated?.totalTokens).toBe(816_404 + roughTokenCountEstimationForMessage(tail))
    expect(updated?.categories.reduce((sum, category) => sum + category.tokens, 0)).toBe(updated?.rawMaxTokens)
  })

  it('returns the same count through the inactive session inspection API', async () => {
    const url = new URL(`http://127.0.0.1/api/sessions/${sessionId}/inspection?contextOnly=true&includeContext=true`)
    const response = await handleSessionsApi(new Request(url), url, url.pathname.split('/').filter(Boolean))
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.active).toBe(false)
    expect(body.contextEstimate?.totalTokens).toBe(816_404)
    expect(body.contextEstimate?.model).toBe('deepseek-flash')
    expect(body.contextEstimate?.percentage).toBe(82)
  })

  it('recomputes an unchanged ChatGPT transcript after refreshing the account catalog', async () => {
    clearOpenAICodexModelCatalogCache()
    try {
      const model = 'gpt-6.2-sol'
      const providerId = 'openai-official'
      await new ProviderService().activateProvider(providerId)
      await hahaOpenAIOAuthService.saveTokens({ accessToken: 'fixture-token', refreshToken: null,
        accountId: 'fixture-account', expiresAt: null, email: null })
      await writeFile(filePath, [
        { type: 'session-meta', workDir: join(configDir, 'project'), runtimeProviderId: providerId, runtimeModelId: model },
        { type: 'assistant', uuid: 'fixture-reply', message: {
          id: 'fixture-response', role: 'assistant', model,
          content: [{ type: 'text', text: 'Fixture reply' }], usage: { input_tokens: 75_000, output_tokens: 418 },
        } },
      ].map(entry => JSON.stringify(entry)).join('\n') + '\n')

      const url = new URL(`http://127.0.0.1/api/sessions/${sessionId}/inspection?contextOnly=1`)
      const inspect = async () => {
        const response = await handleSessionsApi(new Request(url), url, url.pathname.split('/').filter(Boolean))
        expect(response.status).toBe(200)
        return response.json()
      }
      expect((await inspect()).contextEstimate.rawMaxTokens).toBe(200_000)
      let catalogRequests = 0
      globalThis.fetch = (async input => {
        if ((OPENAI_CODEX_RELEASE_SOURCES as readonly string[]).includes(String(input))) {
          return Response.json({ version: OPENAI_CODEX_CLIENT_VERSION })
        }
        expect(new URL(String(input)).pathname).toBe('/backend-api/codex/models')
        catalogRequests++
        return Response.json({ models: [{ slug: model, visibility: 'list', context_window: 500_000 }] })
      }) as typeof fetch
      const refresh = new URL(`http://127.0.0.1/api/models/catalog?provider=${providerId}&refresh=true`)
      expect((await handleModelsApi(new Request(refresh), refresh, refresh.pathname.split('/').filter(Boolean))).status).toBe(200)
      const updated = await inspect()
      expect(updated.contextEstimate.rawMaxTokens).toBe(475_000)
      expect(updated.usage.models[0].contextWindow).toBe(475_000)
      expect((await inspect()).contextEstimate.rawMaxTokens).toBe(475_000)
      expect(catalogRequests).toBe(1)

      await hahaOpenAIOAuthService.deleteTokens()
      expect((await inspect()).contextEstimate.rawMaxTokens).toBe(200_000)
      expect(catalogRequests).toBe(1)
    } finally {
      clearOpenAICodexModelCatalogCache()
    }
  })

  it('recomputes an unchanged Grok transcript after refreshing the catalog or saving a window override', async () => {
    clearGrokModelCatalogCache()
    try {
      const model = 'grok-4.8-preview'
      const providerId = 'grok-official'
      const providers = new ProviderService()
      await providers.activateProvider(providerId)
      await hahaGrokOAuthService.saveTokens({ accessToken: 'fixture-grok-token', refreshToken: null,
        expiresAt: null, email: null })
      await writeFile(filePath, [
        { type: 'session-meta', workDir: join(configDir, 'project'), runtimeProviderId: providerId, runtimeModelId: model },
        { type: 'assistant', uuid: 'fixture-grok-reply', message: {
          id: 'fixture-grok-response', role: 'assistant', model,
          content: [{ type: 'text', text: 'Fixture reply' }], usage: { input_tokens: 75_000, output_tokens: 418 },
        } },
      ].map(entry => JSON.stringify(entry)).join('\n') + '\n')

      const inspect = async (id = sessionId) => {
        const target = new URL(`http://127.0.0.1/api/sessions/${id}/inspection?contextOnly=1`)
        const response = await handleSessionsApi(new Request(target), target, target.pathname.split('/').filter(Boolean))
        expect(response.status).toBe(200)
        return response.json()
      }
      expect((await inspect()).contextEstimate.rawMaxTokens).toBe(200_000)

      let catalogRequests = 0
      globalThis.fetch = (async input => {
        expect(new URL(String(input)).pathname).toBe('/v1/models')
        catalogRequests++
        return Response.json({ models: [{ id: model, context_window: 750_000 }] })
      }) as typeof fetch
      const refresh = new URL(`http://127.0.0.1/api/models/catalog?provider=${providerId}&refresh=true`)
      expect((await handleModelsApi(new Request(refresh), refresh, refresh.pathname.split('/').filter(Boolean))).status).toBe(200)

      const updated = await inspect()
      expect(updated.contextEstimate.rawMaxTokens).toBe(750_000)
      expect(updated.usage.models[0].contextWindow).toBe(750_000)
      expect(catalogRequests).toBe(1)

      // A custom provider in the same server process must not inherit the Grok OAuth account's live catalog window.
      const customProvider = await providers.addProvider({
        presetId: 'custom',
        name: 'Custom Fixture',
        apiKey: 'sk-custom',
        baseUrl: 'https://example.invalid',
        apiFormat: 'anthropic',
        models: { main: model, haiku: model, sonnet: model, opus: model },
      })
      const customSessionId = 'c3333333-d444-e555-f666-a77777777777'
      await writeFile(join(dirname(filePath), `${customSessionId}.jsonl`), [
        { type: 'session-meta', workDir: join(configDir, 'project'), runtimeProviderId: customProvider.id, runtimeModelId: model },
        { type: 'assistant', uuid: 'custom-reply', message: {
          id: 'custom-response', role: 'assistant', model,
          content: [{ type: 'text', text: 'Custom reply' }], usage: { input_tokens: 75_000, output_tokens: 418 },
        } },
      ].map(entry => JSON.stringify(entry)).join('\n') + '\n')
      expect((await inspect(customSessionId)).contextEstimate.rawMaxTokens).toBe(200_000)

      const mapping = await providers.getOfficialProviderModels(providerId)
      await providers.updateOfficialProviderModels(providerId, mapping, {
        modelContextWindows: { [model]: 300_000 },
      })
      expect((await inspect()).contextEstimate.rawMaxTokens).toBe(300_000)

      await providers.updateOfficialProviderModels(providerId, mapping, { modelContextWindows: {} })
      await hahaGrokOAuthService.deleteTokens()
      // Inspect a brand-new, never-cached session after logout so an earlier snapshot cache entry cannot hide a leak.
      const freshSessionId = 'b2222222-c333-d444-e555-f66666666666'
      await writeFile(join(dirname(filePath), `${freshSessionId}.jsonl`), [
        { type: 'session-meta', workDir: join(configDir, 'project'), runtimeProviderId: providerId, runtimeModelId: model },
        { type: 'assistant', uuid: 'fresh-grok-reply', message: {
          id: 'fresh-grok-response', role: 'assistant', model,
          content: [{ type: 'text', text: 'Fresh reply' }], usage: { input_tokens: 75_000, output_tokens: 418 },
        } },
      ].map(entry => JSON.stringify(entry)).join('\n') + '\n')
      expect((await inspect(freshSessionId)).contextEstimate.rawMaxTokens).toBe(200_000)
      expect((await inspect()).contextEstimate.rawMaxTokens).toBe(200_000)
      expect(catalogRequests).toBe(1)
    } finally {
      clearGrokModelCatalogCache()
    }
  })

  it.each([0, 500])('retains the previous prompt anchor when the next response reports only %s output tokens', async outputTokens => {
    const previous = {
      type: 'assistant',
      message: {
        id: 'previous-response', role: 'assistant', model: 'deepseek-flash',
        content: [{ type: 'text', text: 'previous' }],
        usage: { input_tokens: 80_000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    }
    const incomplete = {
      type: 'assistant',
      message: {
        id: 'incomplete-response', role: 'assistant', model: 'deepseek-flash',
        content: [{ type: 'text', text: 'x'.repeat(4_000) }],
        usage: { input_tokens: 0, output_tokens: outputTokens, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    }
    const messages = [previous, incomplete] as Message[]
    await writeFile(filePath, messages.map(message => JSON.stringify(message)).join('\n') + '\n')

    expect((await new SessionService().getTranscriptContextEstimate(sessionId))?.totalTokens)
      .toBe(tokenCountWithEstimation(messages))
  })

  it.each([0, 500])('estimates the whole context when no response has prompt usage and output usage is %s', async outputTokens => {
    const messages = [
      { type: 'user', message: { role: 'user', content: '中'.repeat(100_000) } },
      {
        type: 'assistant',
        message: {
          id: 'incomplete-response', role: 'assistant', model: 'deepseek-flash',
          content: [{ type: 'text', text: 'x'.repeat(4_000) }],
          usage: { input_tokens: 0, output_tokens: outputTokens, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        },
      },
    ] as Message[]
    await writeFile(filePath, messages.map(message => JSON.stringify(message)).join('\n') + '\n')

    expect((await new SessionService().getTranscriptContextEstimate(sessionId))?.totalTokens)
      .toBe(tokenCountWithEstimation(messages))
  })

  it.each([0, 100])('counts all interleaved results and split content when output usage is %s', async outputTokens => {
    const usage = { input_tokens: 80_000, output_tokens: outputTokens, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    const assistant = (toolId: string, reportedUsage = usage) => ({
      type: 'assistant',
      message: {
        id: 'split-response', role: 'assistant', model: 'deepseek-flash',
        content: [{ type: 'tool_use', id: toolId, name: 'Read', input: { file_path: toolId } }],
        usage: reportedUsage,
      },
    })
    const result = (toolId: string) => ({
      type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content: 'r'.repeat(1_000) }] },
    })
    const messages = [
      assistant('tool-a', { ...usage, input_tokens: 0, output_tokens: 0 }),
      result('tool-a'),
      assistant('tool-b'),
      result('tool-b'),
      assistant('tool-c'),
      result('tool-c'),
    ] as Message[]
    await writeFile(filePath, messages.map(message => JSON.stringify(message)).join('\n') + '\n')

    expect((await new SessionService().getTranscriptContextEstimate(sessionId))?.totalTokens)
      .toBe(tokenCountWithEstimation(messages))
  })

  it('reports transcript fallback totalDuration in milliseconds to match live usage snapshots', async () => {
    const entries = [
      { type: 'session-meta', workDir: join(configDir, 'project') },
      {
        type: 'assistant',
        uuid: 'dur-1',
        timestamp: '2026-11-27T10:00:00.000Z',
        message: {
          id: 'dur-msg-1', role: 'assistant', model: 'deepseek-flash',
          content: [{ type: 'text', text: 'first' }],
          usage: { input_tokens: 100, output_tokens: 50 },
        },
      },
      {
        type: 'assistant',
        uuid: 'dur-2',
        timestamp: '2026-11-27T10:02:05.500Z',
        message: {
          id: 'dur-msg-2', role: 'assistant', model: 'deepseek-flash',
          content: [{ type: 'text', text: 'second' }],
          usage: { input_tokens: 150, output_tokens: 75 },
        },
      },
    ]
    await writeFile(filePath, entries.map(entry => JSON.stringify(entry)).join('\n') + '\n')

    const snapshot = await new SessionService().getInspectionTranscriptSnapshot(sessionId)
    expect(snapshot.usage?.totalDuration).toBe(125_500)
  })

  it('restores inactive Antigravity session context and cumulative usage from native transcript with 1M Gemini 4 window', async () => {
    const nativeSessionId = 'native-agy-ctx-test-1'
    const appDataDir = join(configDir, 'antigravity-cli')
    process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR = appDataDir
    const nativeLogsDir = join(appDataDir, 'brain', nativeSessionId, '.system_generated', 'logs')
    await mkdir(nativeLogsDir, { recursive: true })
    await writeFile(
      join(nativeLogsDir, 'transcript.jsonl'),
      [
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          model: 'gemini-4-neon-high',
          created_at: '2026-11-28T10:00:00.000Z',
          input_tokens: 4_000,
          cache_read_tokens: 506_000,
          output_tokens: 1_500,
        }),
        // Simulated post-auto-compaction step: real context dropped from ~511K to ~222K
        JSON.stringify({
          step_index: 2,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          model: 'gemini-4-neon-high',
          created_at: '2026-11-28T10:05:00.000Z',
          input_tokens: 4_209,
          cache_read_tokens: 207_023,
          output_tokens: 10_977,
        }),
        // Running/incomplete step must be ignored
        JSON.stringify({
          step_index: 3,
          type: 'PLANNER_RESPONSE',
          status: 'RUNNING',
          model: 'gemini-4-neon-high',
          input_tokens: 999_999,
          output_tokens: 999_999,
        }),
      ].join('\n') + '\n',
      'utf8',
    )

    // Configure an active custom provider with a smaller auto-compact cap to verify
    // Antigravity sessions do not inherit unrelated provider caps.
    const providerService = new ProviderService()
    const customProvider = await providerService.addProvider({
      presetId: 'custom',
      name: 'Unrelated Small Window Provider',
      apiKey: 'sk-unrelated-fake-key',
      baseUrl: 'http://127.0.0.1:9',
      apiFormat: 'openai_chat',
      models: {
        main: 'custom-small',
        opus: 'custom-small',
        sonnet: 'custom-small',
        haiku: 'custom-small',
      },
      autoCompactWindow: 128_000,
    })
    await providerService.activateProvider(customProvider.id)

    const entries = [
      {
        type: 'session-meta',
        isMeta: true,
        workDir: join(configDir, 'project'),
        runtimeProviderId: 'antigravity-acp',
        runtimeModelId: 'gemini-4-neon',
        nativeSessionId,
      },
      // Large cc-haha transcript without message.usage that previously overflowed 200K -> 100%
      {
        type: 'user',
        uuid: 'agy-u-1',
        message: { role: 'user', content: 'long history '.repeat(90_000) },
      },
      {
        type: 'assistant',
        uuid: 'agy-a-1',
        message: {
          role: 'assistant',
          model: 'gemini-4-neon',
          content: [{ type: 'text', text: 'response '.repeat(90_000) }],
        },
      },
    ]
    await writeFile(filePath, entries.map(entry => JSON.stringify(entry)).join('\n') + '\n')

    const snapshot = await new SessionService().getInspectionTranscriptSnapshot(sessionId)
    expect(snapshot?.contextEstimate?.model).toBe('gemini-4-neon')
    expect(snapshot?.contextEstimate?.rawMaxTokens).toBe(1_048_576)
    expect(snapshot?.contextEstimate?.totalTokens).toBe(222_209)
    expect(snapshot?.contextEstimate?.percentage).toBe(21)
    expect(snapshot?.contextEstimate?.apiUsage).toEqual({
      input_tokens: 4_209,
      output_tokens: 10_977,
      cache_read_input_tokens: 207_023,
      cache_creation_input_tokens: 0,
    })
    expect(snapshot?.usage?.totalInputTokens).toBe(8_209)
    expect(snapshot?.usage?.totalCacheReadInputTokens).toBe(713_023)
    expect(snapshot?.usage?.totalOutputTokens).toBe(12_477)
    expect(snapshot?.usage?.totalDuration).toBe(300_000)
    expect(snapshot?.usage?.models[0]?.contextWindow).toBe(1_048_576)
  })

  it('uses the Gemini 4 1M window even when Antigravity native transcript is absent or runtimeModelId is agent-default', async () => {
    const nativeSessionId = 'native-agy-default-model'
    const appDataDir = join(configDir, 'antigravity-cli-default')
    process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR = appDataDir

    // Case A: native transcript absent, runtimeModelId is gemini-4-neon -> still uses 1M window
    await writeFile(
      filePath,
      [
        {
          type: 'session-meta',
          isMeta: true,
          workDir: join(configDir, 'project'),
          runtimeProviderId: 'antigravity-acp',
          runtimeModelId: 'gemini-4-neon',
          nativeSessionId: 'missing-native-id',
        },
        {
          type: 'assistant',
          uuid: 'agy-no-native-1',
          message: { role: 'assistant', model: 'gemini-4-neon', content: [{ type: 'text', text: 'hello '.repeat(10_000) }] },
        },
      ].map(entry => JSON.stringify(entry)).join('\n') + '\n',
    )
    const withoutNative = await new SessionService().getInspectionTranscriptSnapshot(sessionId)
    expect(withoutNative?.contextEstimate?.rawMaxTokens).toBe(1_048_576)
    expect(withoutNative?.contextEstimate?.percentage).toBeLessThan(10)

    // Case B: runtimeModelId is agent-default, native transcript supplies concrete gemini-4-neon-high
    const nativeLogsDir = join(appDataDir, 'brain', nativeSessionId, '.system_generated', 'logs')
    await mkdir(nativeLogsDir, { recursive: true })
    await writeFile(
      join(nativeLogsDir, 'transcript.jsonl'),
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        model: 'gemini-4-neon-high',
        input_tokens: 2_848,
        cache_read_tokens: 331_626,
        output_tokens: 1_668,
      }) + '\n',
      'utf8',
    )
    await writeFile(
      filePath,
      [
        {
          type: 'session-meta',
          isMeta: true,
          workDir: join(configDir, 'project'),
          runtimeProviderId: 'antigravity-acp',
          runtimeModelId: 'agent-default',
          nativeSessionId,
        },
        {
          type: 'assistant',
          uuid: 'agy-default-1',
          message: { role: 'assistant', model: 'Antigravity', content: [{ type: 'text', text: 'done' }] },
        },
      ].map(entry => JSON.stringify(entry)).join('\n') + '\n',
    )
    const withDefaultModel = await new SessionService().getInspectionTranscriptSnapshot(sessionId)
    expect(withDefaultModel?.contextEstimate?.model).toBe('gemini-4-neon-high')
    expect(withDefaultModel?.contextEstimate?.rawMaxTokens).toBe(1_048_576)
    expect(withDefaultModel?.contextEstimate?.totalTokens).toBe(336_142)
    expect(withDefaultModel?.contextEstimate?.percentage).toBe(32)
  })

  it('reports post-compaction context usage for an inactive Antigravity session ending on a CHECKPOINT step', async () => {
    const nativeSessionId = 'native-agy-post-compact-1'
    const appDataDir = join(configDir, 'antigravity-cli-compact')
    process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR = appDataDir
    const nativeLogsDir = join(appDataDir, 'brain', nativeSessionId, '.system_generated', 'logs')
    await mkdir(nativeLogsDir, { recursive: true })
    await writeFile(
      join(nativeLogsDir, 'transcript.jsonl'),
      [
        JSON.stringify({
          step_index: 0,
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          status: 'DONE',
          created_at: '2026-12-09T06:00:00Z',
          content: 'Start plugin audit',
        }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          model: 'gemini-4-neon-xhigh',
          created_at: '2026-12-09T06:00:10Z',
          input_tokens: 25_815,
          cache_read_tokens: 0,
          output_tokens: 600,
        }),
        JSON.stringify({
          step_index: 998,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          model: 'gemini-4-neon-xhigh',
          created_at: '2026-12-09T07:07:40Z',
          input_tokens: 2_406,
          cache_read_tokens: 505_181,
          output_tokens: 927,
        }),
        JSON.stringify({
          step_index: 1000,
          source: 'SYSTEM',
          type: 'CHECKPOINT',
          status: 'DONE',
          created_at: '2026-12-09T07:11:58Z',
          input_tokens: 3_132,
          cache_read_tokens: 506_292,
          output_tokens: 3_543,
          content: 'Compacted summary',
        }),
      ].join('\n') + '\n',
      'utf8',
    )

    await writeFile(
      filePath,
      [
        {
          type: 'session-meta',
          isMeta: true,
          workDir: join(configDir, 'project'),
          runtimeProviderId: 'antigravity-acp',
          runtimeModelId: 'gemini-4-neon',
          nativeSessionId,
        },
        {
          type: 'user',
          uuid: 'agy-u-1',
          message: { role: 'user', content: 'Start plugin audit' },
        },
        {
          type: 'system',
          subtype: 'compact_boundary',
          uuid: 'agy-cb-1',
          content: 'Conversation compacted',
          compactMetadata: { trigger: 'manual', preTokens: 508_514 },
        },
      ].map(entry => JSON.stringify(entry)).join('\n') + '\n',
    )

    const snapshot = await new SessionService().getInspectionTranscriptSnapshot(sessionId)
    expect(snapshot?.contextEstimate?.rawMaxTokens).toBe(1_048_576)
    // baseline (25,815 - ceil(18 / 3.5) = 25,809) + summary (3,543) = 29,352 (~3%, NOT 49%!)
    expect(snapshot?.contextEstimate?.totalTokens).toBe(29_352)
    expect(snapshot?.contextEstimate?.percentage).toBe(3)
  })
})
