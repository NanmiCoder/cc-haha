import { describe, expect, test } from 'bun:test'
import {
  AntigravityAuxAbortedError,
  AntigravityAuxSessionManager,
  isAntigravityQuotaOrCapacityError,
  resolveAuxEffortLevel,
  selectPreferredAntigravityAuxModel,
  type AntigravityAuxAcp,
} from './antigravityAuxSession.js'
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  AntigravityError,
  type AntigravityModelInfo,
  type OpenAntigravityAcpOptions,
} from './antigravityAcp.js'

type FakeAcpBehavior = (
  promptText: string,
  acp: FakeAcpHandle,
) => Promise<{ stopReason?: string; usage?: Record<string, unknown> }>

type FakeAcpHandle = AntigravityAuxAcp & {
  prompts: string[]
  replies: Array<{ id: string | number; result?: Record<string, unknown>; errorCode?: number }>
  setModelCalls: string[]
  setEffortCalls: string[]
  cancelled: boolean
  closed: boolean
  terminated: boolean
  emitUpdate: (update: Record<string, unknown>) => void
  emitRequestPermission: (id: number, title?: string) => void
}

function createFakeAcp(
  id: string,
  options: {
    modelId?: string
    effortLevel?: string
    availableEfforts?: string[]
    advertisedModels?: AntigravityModelInfo[]
    authKey?: string
    authEpoch?: number
    hasEffortConfig?: boolean
    failSetModel?: boolean
    onPrompt: FakeAcpBehavior
  },
): FakeAcpHandle {
  const handle: FakeAcpHandle = {
    sessionId: id,
    modelId:
      options.modelId && options.modelId !== ANTIGRAVITY_DEFAULT_MODEL
        ? options.modelId
        : 'gemini-4-neon',
    effortLevel: options.effortLevel ?? 'high',
    availableEfforts: options.availableEfforts ?? ['low', 'medium', 'high', 'xhigh'],
    advertisedModels: options.advertisedModels,
    authKey: options.authKey,
    authEpoch: options.authEpoch,
    hasEffortConfig: options.hasEffortConfig ?? true,
    isOpen: true,
    proc: {
      pid: 12345,
      exitCode: 0,
      exited: Promise.resolve(0),
      kill() {},
    } as unknown as AntigravityAuxAcp['proc'],
    onMessage: undefined,
    prompts: [],
    replies: [],
    setModelCalls: [],
    setEffortCalls: [],
    cancelled: false,
    closed: false,
    terminated: false,
    emitUpdate(update) {
      this.onMessage?.('session/update', { sessionId: this.sessionId, update })
    },
    emitRequestPermission(reqId, title = 'Run command') {
      this.onMessage?.('session/request_permission', {
        sessionId: this.sessionId,
        toolCall: { title },
      }, reqId)
    },
    async prompt(blocks) {
      const text = blocks
        .map(block => (block && typeof block === 'object' && 'text' in block ? String((block as { text: unknown }).text) : ''))
        .join('\n')
      this.prompts.push(text)
      return options.onPrompt(text, this)
    },
    cancel() {
      this.cancelled = true
      return true
    },
    reply(reqId, result, errorCode) {
      this.replies.push({ id: reqId, result, errorCode })
      return true
    },
    end() {
      this.isOpen = false
    },
    close() {
      this.isOpen = false
    },
    async closeSession() {
      this.closed = true
    },
    async setModel(modelId) {
      this.setModelCalls.push(modelId)
      if (options.failSetModel) {
        throw new Error('Model switch unsupported')
      }
      this.modelId = modelId
    },
    async setEffortLevel(effort) {
      this.setEffortCalls.push(effort)
      this.effortLevel = effort
    },
  }
  return handle
}

describe('resolveAuxEffortLevel', () => {
  test('prefers low, falls back to first available effort, and returns undefined without effort config', () => {
    expect(resolveAuxEffortLevel({ hasEffortConfig: true, availableEfforts: ['medium', 'low', 'high'] })).toBe('low')
    expect(resolveAuxEffortLevel({ hasEffortConfig: true, availableEfforts: ['medium', 'high'] })).toBe('medium')
    expect(resolveAuxEffortLevel({ hasEffortConfig: false, availableEfforts: ['low'] })).toBeUndefined()
    expect(resolveAuxEffortLevel({ hasEffortConfig: true, availableEfforts: [] })).toBeUndefined()
  })
})

describe('selectPreferredAntigravityAuxModel', () => {
  const currentCatalog: AntigravityModelInfo[] = [
    { id: 'gemini-4-neon', name: 'Gemini 4 Neon' },
    { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
    { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
    { id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
    { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
    { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
  ]

  test('picks gemini-4-hydrogen from the live catalog regardless of parent model', () => {
    expect(
      selectPreferredAntigravityAuxModel({
        availableModels: currentCatalog,
        fallbackModelId: 'claude-opus-5-5',
      }),
    ).toBe('gemini-4-hydrogen')
  })

  test('automatically adopts newer or cheaper lightweight generations without code changes', () => {
    expect(
      selectPreferredAntigravityAuxModel({
        availableModels: [
          ...currentCatalog,
          { id: 'gemini-5-hydrogen', name: 'Gemini 5 Hydrogen' },
        ],
        fallbackModelId: 'gemini-4-neon',
      }),
    ).toBe('gemini-5-hydrogen')

    expect(
      selectPreferredAntigravityAuxModel({
        availableModels: [
          ...currentCatalog,
          { id: 'gemini-4-flash-lite', name: 'Gemini 4 Flash Lite' },
        ],
        fallbackModelId: 'gemini-4-neon',
      }),
    ).toBe('gemini-4-flash-lite')
  })

  test('gracefully falls back when hydrogen is retired or cooling down, and honors valid env overrides only', () => {
    // Retired hydrogen with older flash still present -> uses flash.
    expect(
      selectPreferredAntigravityAuxModel({
        availableModels: [
          { id: 'gemini-4-neon', name: 'Gemini 4 Neon' },
          { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
        ],
        fallbackModelId: 'gemini-4-neon',
      }),
    ).toBe('gemini-3.8-flash')

    // Retired hydrogen with no recognized light tier -> falls back to parent model.
    expect(
      selectPreferredAntigravityAuxModel({
        availableModels: [
          { id: 'gemini-5-quartz', name: 'Gemini 5 Quartz' },
          { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
        ],
        fallbackModelId: 'claude-sonnet-5-5',
      }),
    ).toBe('claude-sonnet-5-5')

    // Cooling down hydrogen -> falls back to parent model.
    expect(
      selectPreferredAntigravityAuxModel({
        availableModels: currentCatalog,
        fallbackModelId: 'claude-sonnet-5-5',
        excludedModelIds: new Set(['gemini-4-hydrogen']),
      }),
    ).toBe('claude-sonnet-5-5')

    // Valid override wins; retired override is safely ignored.
    expect(
      selectPreferredAntigravityAuxModel({
        availableModels: [...currentCatalog, { id: 'gemini-5-quartz', name: 'Gemini 5 Quartz' }],
        fallbackModelId: 'claude-sonnet-5-5',
        overrideModelId: 'gemini-5-quartz',
      }),
    ).toBe('gemini-5-quartz')
    expect(
      selectPreferredAntigravityAuxModel({
        availableModels: currentCatalog,
        fallbackModelId: 'claude-sonnet-5-5',
        overrideModelId: 'retired-model-id',
      }),
    ).toBe('gemini-4-hydrogen')
  })

  test('recognizes quota and capacity failures cleanly', () => {
    expect(isAntigravityQuotaOrCapacityError(new AntigravityError('ANTIGRAVITY_TURN_FAILED', 'Antigravity model quota is exhausted.'))).toBe(true)
    expect(isAntigravityQuotaOrCapacityError(new Error('RESOURCE_EXHAUSTED (code 429): Individual quota reached'))).toBe(true)
    expect(isAntigravityQuotaOrCapacityError(new Error('Syntax error'))).toBe(false)
  })
})

describe('AntigravityAuxSessionManager', () => {
  test('reuses warm per-session ACP helper with zero MCP, lowest effort, and incremental context deltas', async () => {
    const openCalls: Array<{ cwd: string; options?: OpenAntigravityAcpOptions }> = []
    const handles: FakeAcpHandle[] = []
    const deletedIds: string[] = []
    let transcript: Record<string, unknown>[] = [
      { type: 'user', uuid: 'u1', message: { role: 'user', content: 'Inspect auth.ts for token expiry bugs' } },
      { type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: [{ type: 'text', text: 'Found missing refresh guard in auth.ts line 42.' }] } },
    ]

    const manager = new AntigravityAuxSessionManager({
      openAcp: async (cwd, options) => {
        openCalls.push({ cwd, options })
        const h = createFakeAcp(`aux-${handles.length + 1}`, {
          modelId: options?.modelId ?? 'gemini-4-neon',
          effortLevel: 'high',
          onPrompt: async (promptText, acp) => {
            if (promptText.includes('PROMPT OPTIMIZATION MODE')) {
              acp.emitUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'internal thought' } })
              acp.emitUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '<optimized_prompt>Fix the missing refresh guard in auth.ts line 42.</optimized_prompt>' } })
            } else {
              acp.emitUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'run auth tests' } })
            }
            return {
              stopReason: 'end_turn',
              usage: { inputTokens: 2000, cachedReadTokens: acp.prompts.length > 1 ? 20000 : 0, outputTokens: 20 },
            }
          },
        })
        handles.push(h)
        return h
      },
      terminateAcp: async acp => {
        (acp as FakeAcpHandle).terminated = true
      },
      deleteEphemeralConversation: async id => {
        deletedIds.push(id)
      },
      readTranscriptEntries: async () => transcript,
      idleTtlMs: 0,
    })

    // First call: opens warm helper with zero MCP and default permission mode, lowers effort to low, sends <conversation_context>.
    const first = await manager.optimizeSessionPrompt({
      sessionId: 'sess-1',
      workDir: '/repo',
      transcriptPath: '/tmp/sess-1.jsonl',
      modelId: 'gemini-4-neon',
      prompt: 'fix it',
    })
    expect(first.reusedSession).toBe(false)
    expect(first.optimizedPrompt).toBe('Fix the missing refresh guard in auth.ts line 42.')
    expect(openCalls).toHaveLength(1)
    expect(openCalls[0]?.options?.mcpServers).toEqual([])
    expect(openCalls[0]?.options?.permissionMode).toBe('default')
    expect(openCalls[0]?.options?.effortLevel).toBe('low')
    expect(handles[0]?.setEffortCalls).toEqual(['low'])
    expect(handles[0]?.prompts[0]).toContain('<conversation_context>')
    expect(handles[0]?.prompts[0]).toContain('auth.ts line 42')

    // Append Turn 2 to transcript; next suggestion reuses the SAME warm ACP helper with ONLY <conversation_update> delta.
    transcript = [
      ...transcript,
      { type: 'user', uuid: 'u2', message: { role: 'user', content: 'Fix auth.ts line 42' } },
      { type: 'assistant', uuid: 'a2', message: { role: 'assistant', content: [{ type: 'text', text: 'Updated auth.ts with refresh guard.' }] } },
    ]
    const suggestion = await manager.suggestNextPrompt({
      sessionId: 'sess-1',
      workDir: '/repo',
      transcriptPath: '/tmp/sess-1.jsonl',
      modelId: 'gemini-4-neon',
    })
    expect(suggestion?.reusedSession).toBe(true)
    expect(suggestion?.suggestion).toBe('run auth tests')
    expect(suggestion?.usage.cachedReadTokens).toBe(20000)
    expect(openCalls).toHaveLength(1)
    expect(handles[0]?.prompts[1]).toContain('<conversation_update>')
    expect(handles[0]?.prompts[1]).toContain('Updated auth.ts with refresh guard.')
    expect(handles[0]?.prompts[1]).not.toContain('Inspect auth.ts for token expiry bugs')

    // Disposal closes, terminates, and deletes the ephemeral Antigravity conversation.
    await manager.disposeSession('sess-1')
    expect(handles[0]?.closed).toBe(true)
    expect(handles[0]?.terminated).toBe(true)
    expect(deletedIds).toEqual(['aux-1'])
    expect(manager.hasWarmSession('sess-1')).toBe(false)
  })

  test('denies tool permission requests and cancels tool_call attempts while resetting the dirty helper', async () => {
    const handles: FakeAcpHandle[] = []
    const deletedIds: string[] = []
    let attempt = 0

    const manager = new AntigravityAuxSessionManager({
      openAcp: async () => {
        const h = createFakeAcp(`aux-tool-${handles.length + 1}`, {
          onPrompt: async (_prompt, acp) => {
            attempt += 1
            if (attempt === 1) {
              acp.emitRequestPermission(77, 'Edit file')
            } else {
              acp.emitUpdate({ sessionUpdate: 'tool_call', title: 'Read file' })
            }
            return { stopReason: 'cancelled', usage: {} }
          },
        })
        handles.push(h)
        return h
      },
      terminateAcp: async acp => { (acp as FakeAcpHandle).terminated = true },
      deleteEphemeralConversation: async id => { deletedIds.push(id) },
      readTranscriptEntries: async () => [],
      idleTtlMs: 0,
    })

    await expect(
      manager.optimizeSessionPrompt({
        sessionId: 'sess-tool',
        workDir: '/repo',
        prompt: 'fix bug',
      }),
    ).rejects.toThrow(/Edit file/)
    expect(handles[0]?.replies).toEqual([{ id: 77, result: { outcome: { outcome: 'cancelled' } }, errorCode: undefined }])
    expect(handles[0]?.cancelled).toBe(true)
    expect(deletedIds).toEqual(['aux-tool-1'])

    await expect(
      manager.optimizeSessionPrompt({
        sessionId: 'sess-tool',
        workDir: '/repo',
        prompt: 'fix bug',
      }),
    ).rejects.toThrow(/Read file/)
    expect(handles[1]?.cancelled).toBe(true)
    expect(deletedIds).toEqual(['aux-tool-1', 'aux-tool-2'])
  })

  test('preempts an in-flight suggestion when the user triggers prompt optimization, and skips suggestions during optimization', async () => {
    const handles: FakeAcpHandle[] = []
    const deletedIds: string[] = []
    let releaseSlowSuggestion!: () => void
    let releaseSlowOptimize!: () => void
    let suggestionStarted!: () => void
    const suggestionStartedPromise = new Promise<void>(resolve => { suggestionStarted = resolve })
    let optimizeStarted!: () => void
    const optimizeStartedPromise = new Promise<void>(resolve => { optimizeStarted = resolve })

    const manager = new AntigravityAuxSessionManager({
      openAcp: async () => {
        const h = createFakeAcp(`aux-race-${handles.length + 1}`, {
          onPrompt: async (promptText, acp) => {
            if (promptText.includes('SUGGESTION MODE')) {
              suggestionStarted()
              await new Promise<void>(resolve => { releaseSlowSuggestion = resolve })
              acp.emitUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'late suggestion' } })
              return { stopReason: 'end_turn', usage: {} }
            }
            if (promptText.includes('HOLD_OPT')) {
              optimizeStarted()
              await new Promise<void>(resolve => { releaseSlowOptimize = resolve })
            }
            acp.emitUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Clear optimized prompt' } })
            return { stopReason: 'end_turn', usage: {} }
          },
        })
        handles.push(h)
        return h
      },
      terminateAcp: async () => {},
      deleteEphemeralConversation: async id => { deletedIds.push(id) },
      readTranscriptEntries: async () => [
        { type: 'user', uuid: 'u1', message: { role: 'user', content: 'Hello' } },
        { type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } },
      ],
      idleTtlMs: 0,
    })

    const suggestionPromise = manager.suggestNextPrompt({
      sessionId: 'sess-race',
      workDir: '/repo',
      transcriptPath: '/tmp/race.jsonl',
    })
    await suggestionStartedPromise

    const optimizePromise = manager.optimizeSessionPrompt({
      sessionId: 'sess-race',
      workDir: '/repo',
      transcriptPath: '/tmp/race.jsonl',
      prompt: 'HOLD_OPT improve this',
    })
    // Unblock the cancelled suggestion so preemption proceeds.
    releaseSlowSuggestion()
    expect(await suggestionPromise).toBeNull()
    expect(handles[0]?.cancelled).toBe(true)

    await optimizeStartedPromise
    // A suggestion arriving while optimization is active returns null without cancelling optimization.
    const ignoredSuggestion = await manager.suggestNextPrompt({
      sessionId: 'sess-race',
      workDir: '/repo',
      transcriptPath: '/tmp/race.jsonl',
    })
    expect(ignoredSuggestion).toBeNull()

    releaseSlowOptimize()
    const optResult = await optimizePromise
    expect(optResult.optimizedPrompt).toBe('Clear optimized prompt')
    expect(deletedIds).toContain('aux-race-1')
    await manager.disposeAll()
  })

  test('resets warm helper when transcript anchor disappears (rewind/clear) and syncs model changes', async () => {
    const handles: FakeAcpHandle[] = []
    const deletedIds: string[] = []
    let transcript: Record<string, unknown>[] = [
      { type: 'user', uuid: 'u1', message: { role: 'user', content: 'Old turn' } },
      { type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: [{ type: 'text', text: 'Old reply' }] } },
    ]

    const manager = new AntigravityAuxSessionManager({
      openAcp: async (_cwd, options) => {
        const h = createFakeAcp(`aux-sync-${handles.length + 1}`, {
          modelId: options?.modelId ?? 'gemini-4-neon',
          onPrompt: async (_text, acp) => {
            acp.emitUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Rewritten cleanly.' } })
            return { stopReason: 'end_turn', usage: {} }
          },
        })
        handles.push(h)
        return h
      },
      terminateAcp: async () => {},
      deleteEphemeralConversation: async id => { deletedIds.push(id) },
      readTranscriptEntries: async () => transcript,
      idleTtlMs: 0,
    })

    await manager.optimizeSessionPrompt({
      sessionId: 'sess-sync',
      workDir: '/repo',
      transcriptPath: '/tmp/sync.jsonl',
      modelId: 'gemini-4-neon',
      prompt: 'first draft',
    })

    // Switch model on same transcript: reuses helper and calls setModel + low effort.
    const second = await manager.optimizeSessionPrompt({
      sessionId: 'sess-sync',
      workDir: '/repo',
      transcriptPath: '/tmp/sync.jsonl',
      modelId: 'claude-sonnet-5-5',
      prompt: 'second draft',
    })
    expect(second.reusedSession).toBe(true)
    expect(handles[0]?.setModelCalls).toEqual(['claude-sonnet-5-5'])

    // Rewrite transcript without anchor 'a1': must reset and open a fresh helper with full snapshot.
    transcript = [
      { type: 'user', uuid: 'u-fresh', message: { role: 'user', content: 'Fresh after rewind' } },
      { type: 'assistant', uuid: 'a-fresh', message: { role: 'assistant', content: [{ type: 'text', text: 'Fresh reply' }] } },
    ]
    const third = await manager.optimizeSessionPrompt({
      sessionId: 'sess-sync',
      workDir: '/repo',
      transcriptPath: '/tmp/sync.jsonl',
      modelId: 'claude-sonnet-5-5',
      prompt: 'third draft',
    })
    expect(third.reusedSession).toBe(false)
    expect(handles).toHaveLength(2)
    expect(handles[1]?.prompts[0]).toContain('Fresh after rewind')
    expect(deletedIds).toEqual(['aux-sync-1'])
    await manager.disposeAll()
  })

  test('filters meta/evaluative suggestions and cleans up stateless draft optimizations', async () => {
    const handles: FakeAcpHandle[] = []
    const deletedIds: string[] = []
    let nextReply = 'Looks good, thanks!'

    const manager = new AntigravityAuxSessionManager({
      openAcp: async (_cwd, options) => {
        const h = createFakeAcp(`aux-draft-${handles.length + 1}`, {
          modelId: options?.modelId ?? 'gemini-4-neon',
          onPrompt: async (_text, acp) => {
            acp.emitUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: nextReply } })
            return { stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 10 } }
          },
        })
        handles.push(h)
        return h
      },
      terminateAcp: async acp => { (acp as FakeAcpHandle).terminated = true },
      deleteEphemeralConversation: async id => { deletedIds.push(id) },
      readTranscriptEntries: async () => [
        { type: 'user', uuid: 'u1', message: { role: 'user', content: 'Fix tests' } },
        { type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: [{ type: 'text', text: 'Fixed.' }] } },
      ],
      idleTtlMs: 0,
    })

    // Evaluative suggestion should be filtered to null.
    const filtered = await manager.suggestNextPrompt({
      sessionId: 'sess-filter',
      workDir: '/repo',
      transcriptPath: '/tmp/filter.jsonl',
    })
    expect(filtered?.suggestion).toBeNull()

    // Stateless draft optimize always closes, terminates, and deletes its ephemeral conversation.
    nextReply = '优化后的提示词：请检查登录表单并补充空值校验。'
    const draft = await manager.optimizeDraftPrompt({
      workDir: '/repo',
      modelId: 'gemini-4-neon',
      systemPrompt: 'System prompt',
      prompt: '修登录',
    })
    expect(draft.optimizedPrompt).toBe('请检查登录表单并补充空值校验。')
    expect(draft.reusedSession).toBe(false)
    expect(handles[1]?.closed).toBe(true)
    expect(handles[1]?.terminated).toBe(true)
    expect(deletedIds).toEqual(['aux-draft-2'])

    // Pre-aborted draft optimize rejects with AbortError without opening ACP.
    const aborted = new AbortController()
    aborted.abort()
    await expect(
      manager.optimizeDraftPrompt({
        workDir: '/repo',
        systemPrompt: 'System prompt',
        prompt: 'cancelled',
        signal: aborted.signal,
      }),
    ).rejects.toBeInstanceOf(AntigravityAuxAbortedError)
    expect(handles).toHaveLength(2)

    await manager.disposeAll()
  })

  test('auto-selects lightweight hydrogen model and falls back to parent model with cooldown when quota is exhausted', async () => {
    const catalog: AntigravityModelInfo[] = [
      { id: 'gemini-4-neon', name: 'Gemini 4 Neon' },
      { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
      { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
    ]
    const usedModels: string[] = []
    let hydrogenQuotaExhausted = true
    let fakeNow = 1_000_000

    const manager = new AntigravityAuxSessionManager({
      now: () => fakeNow,
      quotaCooldownMs: 60_000,
      openAcp: async () =>
        createFakeAcp(`aux-fb-${usedModels.length + 1}`, {
          modelId: 'gemini-4-neon',
          advertisedModels: catalog,
          onPrompt: async (_text, acp) => {
            usedModels.push(acp.modelId ?? 'unknown')
            if (acp.modelId === 'gemini-4-hydrogen' && hydrogenQuotaExhausted) {
              // Simulate `agy acp` emitting an upstream quota warning chunk.
              acp.emitUpdate({
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: '\n⚠ Individual quota reached (RESOURCE_EXHAUSTED code 429)\n' },
              })
              return { stopReason: 'end_turn', usage: {} }
            }
            acp.emitUpdate({
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: `Rewritten by ${acp.modelId}` },
            })
            return { stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 10 } }
          },
        }),
      terminateAcp: async () => {},
      deleteEphemeralConversation: async () => {},
      readTranscriptEntries: async () => [],
      idleTtlMs: 0,
    })

    // First optimize tries gemini-4-hydrogen, hits quota warning, records cooldown, and retries on parent claude-sonnet-5-5.
    const first = await manager.optimizeSessionPrompt({
      sessionId: 'sess-quota',
      workDir: '/repo',
      modelId: 'claude-sonnet-5-5',
      prompt: 'fix bug',
    })
    expect(first.optimizedPrompt).toBe('Rewritten by claude-sonnet-5-5')
    expect(first.modelId).toBe('claude-sonnet-5-5')
    expect(usedModels).toEqual(['gemini-4-hydrogen', 'claude-sonnet-5-5'])

    // Second call during cooldown goes straight to claude-sonnet-5-5 without re-hitting exhausted hydrogen.
    const second = await manager.optimizeDraftPrompt({
      workDir: '/repo',
      modelId: 'claude-sonnet-5-5',
      systemPrompt: 'System',
      prompt: 'fix another bug',
    })
    expect(second.modelId).toBe('claude-sonnet-5-5')
    expect(usedModels).toEqual(['gemini-4-hydrogen', 'claude-sonnet-5-5', 'claude-sonnet-5-5'])

    // Once cooldown expires and quota recovers, automatically resumes using lightweight gemini-4-hydrogen.
    fakeNow += 61_000
    hydrogenQuotaExhausted = false
    const third = await manager.optimizeDraftPrompt({
      workDir: '/repo',
      modelId: 'claude-sonnet-5-5',
      systemPrompt: 'System',
      prompt: 'fix third bug',
    })
    expect(third.modelId).toBe('gemini-4-hydrogen')
    expect(usedModels).toEqual(['gemini-4-hydrogen', 'claude-sonnet-5-5', 'claude-sonnet-5-5', 'gemini-4-hydrogen'])

    await manager.disposeAll()
  })

  test('resets warm helper and clears model cooldowns when the local Antigravity account switches', async () => {
    const catalog: AntigravityModelInfo[] = [
      { id: 'gemini-4-neon', name: 'Gemini 4 Neon' },
      { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
      { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
    ]
    let authState = { authKey: 'oauth:account-a', authEpoch: 1 }
    const handles: FakeAcpHandle[] = []
    const deletedIds: string[] = []
    const usedModels: string[] = []

    const manager = new AntigravityAuxSessionManager({
      getAuthState: () => authState,
      quotaCooldownMs: 600_000,
      openAcp: async () => {
        const boundAuth = { ...authState }
        const h = createFakeAcp(`aux-auth-${handles.length + 1}`, {
          modelId: 'gemini-4-neon',
          advertisedModels: catalog,
          authKey: boundAuth.authKey,
          authEpoch: boundAuth.authEpoch,
          onPrompt: async (_text, acp) => {
            usedModels.push(`${boundAuth.authKey}:${acp.modelId ?? 'unknown'}`)
            if (boundAuth.authKey === 'oauth:account-a' && acp.modelId === 'gemini-4-hydrogen') {
              acp.emitUpdate({
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: '\n⚠ Individual quota reached (RESOURCE_EXHAUSTED code 429)\n' },
              })
              return { stopReason: 'end_turn', usage: {} }
            }
            acp.emitUpdate({
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: `Rewritten under ${boundAuth.authKey} by ${acp.modelId}` },
            })
            return { stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 10 } }
          },
        })
        handles.push(h)
        return h
      },
      terminateAcp: async () => {},
      deleteEphemeralConversation: async id => { deletedIds.push(id) },
      readTranscriptEntries: async () => [],
      idleTtlMs: 0,
    })

    // Account A exhausts hydrogen quota -> falls back to claude-sonnet-5-5 and cools hydrogen down.
    const first = await manager.optimizeSessionPrompt({
      sessionId: 'sess-account-switch',
      workDir: '/repo',
      modelId: 'claude-sonnet-5-5',
      prompt: 'first',
    })
    expect(first.modelId).toBe('claude-sonnet-5-5')
    expect(handles).toHaveLength(2)

    // Switch local Antigravity account to Account B -> warm helper resets and Account A's cooldown is cleared.
    authState = { authKey: 'oauth:account-b', authEpoch: 2 }
    const second = await manager.optimizeSessionPrompt({
      sessionId: 'sess-account-switch',
      workDir: '/repo',
      modelId: 'claude-sonnet-5-5',
      prompt: 'second',
    })
    expect(second.reusedSession).toBe(false)
    expect(second.modelId).toBe('gemini-4-hydrogen')
    expect(second.optimizedPrompt).toBe('Rewritten under oauth:account-b by gemini-4-hydrogen')
    expect(handles).toHaveLength(3)
    expect(deletedIds).toEqual(['aux-auth-1', 'aux-auth-2'])
    expect(usedModels).toEqual([
      'oauth:account-a:gemini-4-hydrogen',
      'oauth:account-a:claude-sonnet-5-5',
      'oauth:account-b:gemini-4-hydrogen',
    ])

    await manager.disposeAll()
  })
})
