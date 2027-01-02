import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test'
import type { ServerWebSocket } from 'bun'
import {
  __enqueueRuntimeTransitionForTests,
  __markPrewarmPendingForTests,
  __markActiveTurnForTests,
  __refreshDisconnectedTurnCleanupWatcherForTests,
  __registerPendingUserTurnForTests,
  __markPrewarmedForTests,
  __resetWebSocketHandlerStateForTests,
  __resolveRuntimeRestartWorkDirForTests,
  closeSessionConnection,
  ensureCliSessionStartedForControl,
  getActiveSessionIds,
  getSessionChatActivityState,
  getSessionTurnState,
  getRuntimeSettings,
  handleWebSocket,
  hasSessionPowerActivity,
  interruptUserSession,
  listLiveSessionActivity,
  listMobileSessionActivity,
  markSessionChatQueued,
  stopSessionTurn,
  __registerPendingSessionStartupForTests,
  translateCliMessage,
  type WebSocketData,
} from '../ws/handler.js'
import {
  __resetDisconnectGraceMsForTests,
  __setDisconnectGraceMsForTests,
} from '../ws/disconnectGraceConfig.js'
import { conversationService } from '../services/conversationService.js'
import { ApiError } from '../middleware/errorHandler.js'
import { computerUseApprovalService } from '../services/computerUseApprovalService.js'
import { sessionService } from '../services/sessionService.js'
import { observeSessionTurns, type SessionTurnEvent } from '../services/sessionTurnEvents.js'
import * as titleService from '../services/titleService.js'
import * as teamRuntime from '../services/teamPlanRuntime.js'
import { SettingsService } from '../services/settingsService.js'
import { ProviderService } from '../services/providerService.js'
import * as sideChatRegistry from '../services/sideChatRegistry.js'
import {
  activeBackgroundTaskIds,
  agentStopRequestedSessions,
  nonAgentStopRequestedSessions,
} from '../ws/agentTaskState.js'
import * as teleportApi from '../../utils/teleport/api.js'
import { resetSettingsCache, setSessionSettingsCache } from '../../utils/settings/settingsCache.js'
import { clearGrokModelCatalogCache, getGrokModelCatalog } from '../../services/grokAuth/modelCatalog.js'
import { hahaGrokOAuthService } from '../services/hahaGrokOAuthService.js'
import { createResumableSocketHandler } from '../ws/resumableStreams.js'

function makeClientSocket(sessionId: string, clientKind: 'full' | 'pet' = 'full') {
  const sent: string[] = []
  return {
    data: {
      sessionId,
      connectedAt: Date.now(),
      channel: 'client',
      clientKind,
      sdkToken: null,
      serverPort: 0,
      serverHost: '127.0.0.1',
    },
    send: mock((payload: string) => {
      sent.push(payload)
    }),
    close: mock(() => {}),
    sent,
  } as unknown as ServerWebSocket<WebSocketData> & { sent: string[] }
}

function makeSdkSocket(sessionId: string, sdkToken: string) {
  return {
    data: {
      sessionId,
      connectedAt: Date.now(),
      channel: 'sdk',
      sdkToken,
      serverPort: 0,
      serverHost: '127.0.0.1',
    },
    send: mock(() => {}),
    close: mock(() => {}),
  } as unknown as ServerWebSocket<WebSocketData>
}

describe('Agent Teams Stop ownership without a leader process', () => {
  afterEach(() => {
    __resetWebSocketHandlerStateForTests()
    resetSettingsCache()
    mock.restore()
  })

  for (const stopWhileRestoring of [false, true]) {
    it(`waits for the acknowledged team roster before a user frame (${stopWhileRestoring ? 'Stop wins' : 'deliver'})`, async () => {
      const sessionId = `team-first-frame-${crypto.randomUUID()}`
      const ws = makeClientSocket(sessionId)
      let release!: () => void
      const restored = new Promise<void>(resolve => { release = resolve })
      const readiness = spyOn(teamRuntime, 'waitForTeamRuntimeLeadReady').mockImplementation(() => restored)
      spyOn(teamRuntime, 'noteLeadUserMessage').mockResolvedValue()
      spyOn(conversationService, 'hasSession').mockReturnValue(true)
      spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
      spyOn(conversationService, 'onOutput').mockImplementation(() => {})
      spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
      spyOn(conversationService, 'sendInterrupt').mockReturnValue(false)
      spyOn(conversationService, 'requestControl').mockResolvedValue({})
      spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Existing title')
      const committed: string[] = []
      spyOn(conversationService, 'sendMessage').mockImplementation(async (_id, content, _attachments, options) => {
        if (options?.canSend && !options.canSend()) return false
        committed.push(String(content))
        options?.onCommitted?.()
        return true
      })
      try {
        handleWebSocket.open(ws)
        handleWebSocket.message(ws, JSON.stringify({ type: 'user_message', content: 'Continue the original team' }))
        await flushMicrotasks(60)
        expect(readiness).toHaveBeenCalledWith(sessionId)
        expect(committed).toEqual([])
        if (stopWhileRestoring) handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
        release()
        await flushMicrotasks(120)
        expect(committed).toEqual(stopWhileRestoring ? [] : ['Continue the original team'])
      } finally {
        release()
        await flushMicrotasks(30)
      }
    })
  }

  for (const starting of [false, true]) {
    it(`interrupts the team when its leader ${starting ? 'is still starting' : 'has exited'}`, async () => {
      const sessionId = `team-stop-without-lead-${crypto.randomUUID()}`
      const ws = makeClientSocket(sessionId)
      spyOn(conversationService, 'hasSession').mockReturnValue(false)
      const interrupt = spyOn(conversationService, 'sendInterrupt').mockReturnValue(false)
      let release: (() => void) | undefined
      if (starting) {
        const startup = new Promise<void>(resolve => { release = resolve })
        __registerPendingSessionStartupForTests(sessionId, startup)
      }
      try {
        handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
        await flushMicrotasks()
        // The runtime owns independent workers even when no lead SDK channel
        // exists. Stop must reach that owner before displaying an idle turn.
        expect(interrupt).toHaveBeenCalledWith(sessionId, { teamPauseCause: 'user' })
      } finally {
        release?.()
        await flushMicrotasks()
      }
    })
  }
})

function mockSavedDeepSeekProvider(): void {
  spyOn(ProviderService.prototype, 'listProviders').mockResolvedValue({
    activeId: 'deepseek',
    providerOrder: ['deepseek'],
    providers: [{
      id: 'deepseek',
      presetId: 'deepseek',
      name: 'Test DeepSeek provider',
      apiKey: 'test-deepseek-key',
      baseUrl: 'http://127.0.0.1:1/anthropic',
      apiFormat: 'anthropic',
      runtimeKind: 'anthropic_compatible',
      models: {
        main: 'deepseek-v4-pro',
        haiku: 'deepseek-v4-flash',
        sonnet: 'deepseek-v4-pro',
        opus: 'deepseek-v4-pro',
      },
    }],
  })
}

async function flushMicrotasks(count = 12): Promise<void> {
  for (let index = 0; index < count; index++) await Promise.resolve()
}

describe('WebSocket ordered attachment admission', () => {
  afterEach(() => {
    __resetWebSocketHandlerStateForTests()
    resetSettingsCache()
    mock.restore()
  })

  for (const pendingStage of ['startup', 'attachment materialization'] as const) {
    it(`preserves a video and following text while ${pendingStage} is pending`, async () => {
      const sessionId = `wechat-video-admission-${crypto.randomUUID()}`
      const ws = makeClientSocket(sessionId)
      let release!: () => void
      const pending = new Promise<void>(resolve => { release = resolve })
      let runtimeReady = pendingStage !== 'startup'
      if (!runtimeReady) __registerPendingSessionStartupForTests(sessionId, pending.then(() => { runtimeReady = true }))
      spyOn(conversationService, 'hasSession').mockImplementation(() => runtimeReady)
      spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
      spyOn(conversationService, 'onOutput').mockImplementation(() => {})
      spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
      spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Existing title')
      const committed: Array<{ content: string; attachments: unknown }> = []
      const send = spyOn(conversationService, 'sendMessage').mockImplementation(async (_id, content, attachments, options) => {
        if (attachments && pendingStage === 'attachment materialization') await pending
        if (options?.canSend && !options.canSend()) return false
        committed.push({ content, attachments })
        options?.onCommitted?.()
        return true
      })
      const attachments = [{ type: 'file', name: 'phone.mp4', path: '/tmp/phone.mp4', mimeType: 'video/mp4' }]
      handleWebSocket.open(ws)
      handleWebSocket.message(ws, JSON.stringify({ type: 'user_message', content: 'Uploaded video', attachments }))
      await flushMicrotasks(40)
      handleWebSocket.message(ws, JSON.stringify({ type: 'user_message', content: 'Extract audio from the video above' }))
      await flushMicrotasks(40)
      expect(committed).toEqual([])
      release()
      await flushMicrotasks(100)
      expect(send).toHaveBeenCalledTimes(2)
      expect(committed).toEqual([
        { content: 'Uploaded video', attachments },
        { content: 'Extract audio from the video above', attachments: undefined },
      ])
    })
  }

  it('discards queued attachment follow-ups on Stop and allows a new input', async () => {
    const sessionId = `wechat-video-stop-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    let release!: () => void
    let runtimeReady = false
    const pending = new Promise<void>(resolve => { release = () => { runtimeReady = true; resolve() } })
    __registerPendingSessionStartupForTests(sessionId, pending)
    spyOn(conversationService, 'hasSession').mockImplementation(() => runtimeReady)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'onOutput').mockImplementation(() => {})
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Existing title')
    const send = spyOn(conversationService, 'sendMessage').mockResolvedValue(true)
    handleWebSocket.open(ws)
    handleWebSocket.message(ws, JSON.stringify({ type: 'user_message', content: 'Uploaded video' }))
    await flushMicrotasks(30)
    handleWebSocket.message(ws, JSON.stringify({ type: 'user_message', content: 'Discard this queued follow-up' }))
    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    release()
    await flushMicrotasks(60)
    expect(send).not.toHaveBeenCalled()
    handleWebSocket.message(ws, JSON.stringify({ type: 'user_message', content: 'Fresh request after Stop' }))
    await flushMicrotasks(100)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]?.[1]).toBe('Fresh request after Stop')
  })

  it('cancels queued admissions on session cleanup without blocking a replacement connection', async () => {
    const sessionId = `wechat-video-cleanup-${crypto.randomUUID()}`
    const previous = makeClientSocket(sessionId)
    const replacement = makeClientSocket(sessionId)
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'onOutput').mockImplementation(() => {})
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Existing title')
    const committed: string[] = []
    const send = spyOn(conversationService, 'sendMessage').mockImplementation(async (_id, content, _attachments, options) => {
      if (content === 'Old video') await pending
      if (options?.canSend && !options.canSend()) return false
      committed.push(content)
      options?.onCommitted?.()
      return true
    })
    handleWebSocket.open(previous)
    handleWebSocket.message(previous, JSON.stringify({ type: 'user_message', content: 'Old video' }))
    await flushMicrotasks(40)
    handleWebSocket.message(previous, JSON.stringify({ type: 'user_message', content: 'Old follow-up' }))
    expect(closeSessionConnection(sessionId)).toBe(true)
    handleWebSocket.open(replacement)
    handleWebSocket.message(replacement, JSON.stringify({ type: 'user_message', content: 'New request' }))
    await flushMicrotasks(100)
    expect(committed).toEqual(['New request'])
    release()
    await flushMicrotasks(100)
    expect(send).toHaveBeenCalledTimes(2)
    expect(committed).toEqual(['New request'])
  })

  it('does not block a different session behind video admission', async () => {
    const waitingId = `wechat-video-waiting-${crypto.randomUUID()}`
    const otherId = `wechat-video-independent-${crypto.randomUUID()}`
    const waiting = makeClientSocket(waitingId)
    const other = makeClientSocket(otherId)
    let release!: () => void
    let runtimeReady = false
    const pending = new Promise<void>(resolve => { release = () => { runtimeReady = true; resolve() } })
    __registerPendingSessionStartupForTests(waitingId, pending)
    spyOn(conversationService, 'hasSession').mockImplementation(id => id !== waitingId || runtimeReady)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'onOutput').mockImplementation(() => {})
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Existing title')
    const send = spyOn(conversationService, 'sendMessage').mockResolvedValue(true)
    handleWebSocket.open(waiting)
    handleWebSocket.open(other)
    handleWebSocket.message(waiting, JSON.stringify({ type: 'user_message', content: 'Pending video' }))
    handleWebSocket.message(waiting, JSON.stringify({ type: 'user_message', content: 'Follow-up' }))
    handleWebSocket.message(other, JSON.stringify({ type: 'user_message', content: 'Independent message' }))
    await flushMicrotasks(100)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]?.[0]).toBe(otherId)
    release()
    await flushMicrotasks(100)
    expect(send.mock.calls.map(call => call[1])).toEqual(['Independent message', 'Pending video', 'Follow-up'])
  })
})

describe('WebSocket Grok catalog runtime selection', () => {
  afterEach(() => {
    __resetWebSocketHandlerStateForTests()
    clearGrokModelCatalogCache()
    mock.restore()
  })

  it('preserves a newly discovered model through WS selection and cold-cache session restoration', async () => {
    const sessionId = `grok-future-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const launchInfo = {
      filePath: '/tmp/grok-future.jsonl', projectDir: '/tmp', workDir: '/tmp',
      transcriptMessageCount: 0, customTitle: null,
      runtimeProviderId: 'grok-official', runtimeModelId: 'grok-4.7', effortLevel: 'high',
    }
    spyOn(sessionService, 'getSessionLaunchInfo').mockImplementation(async () => launchInfo)
    spyOn(sessionService, 'appendSessionMetadata').mockImplementation(async (_id, metadata) => { Object.assign(launchInfo, metadata) })
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('/tmp')
    spyOn(conversationService, 'hasSession').mockReturnValue(false)
    spyOn(ProviderService.prototype, 'listProviders').mockResolvedValue({ providers: [], activeId: 'grok-official', providerOrder: [] })
    spyOn(SettingsService.prototype, 'getUserSettings').mockResolvedValue({})
    spyOn(SettingsService.prototype, 'getPermissionMode').mockResolvedValue('default')
    const credentials = spyOn(hahaGrokOAuthService, 'ensureFreshTokens').mockResolvedValue({
      accessToken: 'desktop-grok-test-token', refreshToken: null, expiresAt: null, email: 'grok@example.test',
    })
    await getGrokModelCatalog({
      accessToken: 'desktop-grok-test-token', forceRefresh: true, throwOnError: true,
      fetchOverride: (async () => Response.json({ models: [{
        id: 'grok-future-release', reasoningEffort: 'low', reasoningEfforts: ['low', 'xhigh'],
      }] })) as typeof fetch,
    })

    handleWebSocket.open(ws)
    handleWebSocket.message(ws, JSON.stringify({
      type: 'set_runtime_config', providerId: 'grok-official', modelId: 'grok-future-release', effortLevel: 'xhigh',
    }))
    for (let attempt = 0; attempt < 30 && !ws.sent.some(payload => JSON.parse(payload).type === 'runtime_config_applied'); attempt++) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    expect(ws.sent.map(payload => JSON.parse(payload))).toContainEqual(expect.objectContaining({
      type: 'runtime_config_applied', modelId: 'grok-future-release', effortLevel: 'xhigh',
    }))
    expect(launchInfo).toMatchObject({ runtimeModelId: 'grok-future-release', effortLevel: 'xhigh' })
    expect(await getRuntimeSettings(sessionId)).toMatchObject({ model: 'grok-future-release', effort: 'xhigh' })

    __resetWebSocketHandlerStateForTests()
    clearGrokModelCatalogCache()
    credentials.mockResolvedValue(null)
    expect(await getRuntimeSettings(sessionId)).toMatchObject({ model: 'grok-future-release', effort: 'xhigh' })
  })

  it('keeps a concrete uncatalogued ID and its legal effort on a cold WS selection', async () => {
    const sessionId = `grok-cold-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    spyOn(sessionService, 'getSessionLaunchInfo').mockResolvedValue(null)
    spyOn(sessionService, 'appendSessionMetadata').mockResolvedValue()
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('/tmp')
    spyOn(conversationService, 'hasSession').mockReturnValue(false)
    spyOn(ProviderService.prototype, 'listProviders').mockResolvedValue({ providers: [], activeId: 'grok-official', providerOrder: [] })
    spyOn(SettingsService.prototype, 'getUserSettings').mockResolvedValue({})
    spyOn(SettingsService.prototype, 'getPermissionMode').mockResolvedValue('default')
    spyOn(hahaGrokOAuthService, 'ensureFreshTokens').mockResolvedValue(null)
    clearGrokModelCatalogCache()
    handleWebSocket.open(ws)
    handleWebSocket.message(ws, JSON.stringify({
      type: 'set_runtime_config', providerId: 'grok-official', modelId: 'grok-new-cold-model', effortLevel: 'max',
    }))
    for (let attempt = 0; attempt < 30 && !ws.sent.some(payload => JSON.parse(payload).type === 'runtime_config_applied'); attempt++) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    expect(ws.sent.map(payload => JSON.parse(payload))).toContainEqual(expect.objectContaining({
      type: 'runtime_config_applied', modelId: 'grok-new-cold-model', effortLevel: 'max',
    }))
    expect(await getRuntimeSettings(sessionId)).toMatchObject({ model: 'grok-new-cold-model', effort: 'max' })
  })
})

describe('translateCliMessage usage mapping', () => {
  afterEach(() => {
    __resetWebSocketHandlerStateForTests()
    mock.restore()
  })

  it('keeps DeepSeek cache token counts separate on result completion events', () => {
    const sessionId = `usage-${crypto.randomUUID()}`

    const messages = translateCliMessage({
      type: 'result',
      subtype: 'success',
      usage: {
        input_tokens: 107_600,
        output_tokens: 11_400,
        cache_read_input_tokens: 4_971_000,
        cache_creation_input_tokens: 10_000,
      },
    }, sessionId)

    expect(messages).toEqual([{
      type: 'message_complete',
      usage: {
        input_tokens: 107_600,
        output_tokens: 11_400,
        cache_read_tokens: 4_971_000,
        cache_creation_tokens: 10_000,
      },
    }])
  })

  it('maps SDK permission cancellation and response events to resolution messages', () => {
    expect(translateCliMessage({
      type: 'control_cancel_request',
      request_id: 'permission-1',
    }, 'session-1')).toEqual([{
      type: 'permission_resolved',
      requestId: 'permission-1',
      permissionType: 'tool',
    }])

    expect(translateCliMessage({
      type: 'control_response',
      response: {
        request_id: 'permission-2',
        response: { behavior: 'deny' },
      },
    }, 'session-1')).toEqual([{
      type: 'permission_resolved',
      requestId: 'permission-2',
      permissionType: 'tool',
      allowed: false,
    }])
  })

  it('forwards teammate display_name onto the lead-session permission prompt', () => {
    expect(translateCliMessage({
      type: 'control_request',
      request_id: 'teammate-perm-1',
      request: {
        subtype: 'can_use_tool',
        tool_name: 'Bash',
        tool_use_id: 'toolu_teammate',
        input: { command: 'ls' },
        description: 'list files',
        display_name: 'researcher',
      },
    }, 'session-1')).toEqual([{
      type: 'permission_request',
      requestId: 'teammate-perm-1',
      toolName: 'Bash',
      toolUseId: 'toolu_teammate',
      input: { command: 'ls' },
      description: 'list files',
      displayName: 'researcher',
    }])
  })
})

describe('WebSocket handler session title lifecycle', () => {
  afterEach(() => {
    resetSettingsCache()
    __resetWebSocketHandlerStateForTests()
    mock.restore()
  })

  it('replays a persisted custom title when a renderer reconnects before the index refreshes', async () => {
    const sessionId = `title-reconnect-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue('安全相关更新分析')

    handleWebSocket.open(ws)
    await flushMicrotasks()

    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'session_title_updated',
      sessionId,
      title: '安全相关更新分析',
    })
  })

  it('does not regenerate a title when a resumed session already has transcript messages', async () => {
    const sessionId = `title-resumed-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'onOutput').mockImplementation(() => {})
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(conversationService, 'sendMessage').mockResolvedValue(true)
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue(null)
    spyOn(sessionService, 'getSessionLaunchInfo').mockResolvedValue({
      filePath: '/tmp/resumed-session.jsonl',
      projectDir: '/tmp',
      workDir: '/tmp',
      transcriptMessageCount: 4,
      customTitle: null,
    })
    const appendAiTitle = spyOn(sessionService, 'appendAiTitle').mockResolvedValue(undefined)

    handleWebSocket.open(ws)
    ws.sent.length = 0
    handleWebSocket.message(ws, JSON.stringify({
      type: 'user_message',
      content: 'Continue the existing investigation',
    }))
    await flushMicrotasks(30)

    expect(appendAiTitle).not.toHaveBeenCalled()
    expect(ws.sent.map((payload) => JSON.parse(payload))).not.toContainEqual(
      expect.objectContaining({ type: 'session_title_updated' }),
    )
  })

  it('keeps private prompt titles in memory when settings change while title saving awaits', async () => {
    const sessionId = `title-private-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'onOutput').mockImplementation(() => {})
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(conversationService, 'sendMessage').mockResolvedValue(true)
    setSessionSettingsCache({ settings: { cleanupPeriodDays: 0 }, errors: [] })
    let release!: (value: string | null) => void
    const saving = new Promise<string | null>(resolve => { release = resolve })
    spyOn(sessionService, 'getCustomTitle')
      .mockResolvedValueOnce(null)
      .mockImplementationOnce(() => saving)
    spyOn(sessionService, 'getSessionLaunchInfo').mockResolvedValue({
      filePath: '/tmp/private-session.jsonl', projectDir: '/tmp', workDir: '/tmp',
      transcriptMessageCount: 0, customTitle: null,
    })
    const append = spyOn(sessionService, 'appendAiTitle').mockResolvedValue(undefined)
    handleWebSocket.open(ws)
    handleWebSocket.message(ws, JSON.stringify({ type: 'user_message', content: 'PRIVATE delayed prompt' }))
    await flushMicrotasks(30)
    setSessionSettingsCache({ settings: { cleanupPeriodDays: 365 }, errors: [] })
    release(null)
    await flushMicrotasks(30)
    expect(append).toHaveBeenCalledWith(sessionId, 'PRIVATE delayed prompt', false)
    expect(ws.sent.map(payload => JSON.parse(payload))).toContainEqual({
      type: 'session_title_updated', sessionId, title: 'PRIVATE delayed prompt',
    })
  })

  it('does not persist delayed polished titles or later refreshes derived from private turns', async () => {
    spyOn(SettingsService.prototype, 'getUserSettings').mockResolvedValue({})
    const sessionId = `title-private-complete-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const callbacks = new Set<(message: any) => void>()
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'onOutput').mockImplementation((_id, callback) => { callbacks.add(callback) })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((_id, callback) => { callbacks.delete(callback) })
    spyOn(conversationService, 'sendMessage').mockResolvedValue(true)
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue(null)
    spyOn(sessionService, 'getSessionLaunchInfo').mockResolvedValue({
      filePath: '/tmp/private-session.jsonl', projectDir: '/tmp', workDir: '/tmp',
      transcriptMessageCount: 0, customTitle: null,
    })
    setSessionSettingsCache({ settings: { cleanupPeriodDays: 0 }, errors: [] })
    const append = spyOn(sessionService, 'appendAiTitle').mockResolvedValue(undefined)
    let release!: (value: string) => void
    const generated = new Promise<string>(resolve => { release = resolve })
    const generate = spyOn(titleService, 'generateTitle').mockImplementation(() => generated)
    handleWebSocket.open(ws)
    handleWebSocket.message(ws, JSON.stringify({ type: 'user_message', content: 'PRIVATE prompt' }))
    await flushMicrotasks(30)
    for (const callback of [...callbacks]) callback({ type: 'result', subtype: 'success', result: 'PRIVATE reply' })
    // Language settings load is async; wait until the controlled model seam starts.
    for (let i = 0; i < 100 && generate.mock.calls.length === 0; i++) {
      await new Promise(resolve => setTimeout(resolve, 1))
    }
    expect(generate).toHaveBeenCalledTimes(1)
    setSessionSettingsCache({ settings: { cleanupPeriodDays: 365 }, errors: [] })
    release('PRIVATE polished title')
    await flushMicrotasks(30)
    expect(append).toHaveBeenCalledWith(sessionId, 'PRIVATE polished title', false)
    generate.mockResolvedValue('PRIVATE third-turn summary')
    for (const content of ['PUBLIC second prompt', 'PUBLIC third prompt']) {
      handleWebSocket.message(ws, JSON.stringify({ type: 'user_message', content }))
      await flushMicrotasks(30)
      for (const callback of [...callbacks]) callback({ type: 'result', subtype: 'success', result: 'PUBLIC reply' })
      await flushMicrotasks(30)
    }
    for (let i = 0; i < 100 && generate.mock.calls.length < 2; i++) {
      await new Promise(resolve => setTimeout(resolve, 1))
    }
    await flushMicrotasks(30)
    expect(generate).toHaveBeenCalledTimes(2)
    expect(append).toHaveBeenCalledWith(sessionId, 'PRIVATE third-turn summary', false)
  })

  it('ignores /compact for titles without disabling the next real first-message title', async () => {
    const sessionId = `title-compact-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const outputCallbacks = new Set<(cliMsg: any) => void>()
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'onOutput').mockImplementation((_sessionId, callback) => {
      outputCallbacks.add(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((_sessionId, callback) => {
      outputCallbacks.delete(callback)
    })
    spyOn(conversationService, 'sendMessage').mockResolvedValue(true)
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue(null)
    spyOn(sessionService, 'getSessionLaunchInfo').mockResolvedValue({
      filePath: '/tmp/fresh-session.jsonl',
      projectDir: '/tmp',
      workDir: '/tmp',
      transcriptMessageCount: 0,
      customTitle: null,
    })
    const appendAiTitle = spyOn(sessionService, 'appendAiTitle').mockResolvedValue(undefined)

    handleWebSocket.open(ws)
    ws.sent.length = 0
    handleWebSocket.message(ws, JSON.stringify({
      type: 'user_message',
      content: '/compact',
    }))
    await flushMicrotasks(30)

    expect(appendAiTitle).not.toHaveBeenCalled()
    expect(ws.sent.map((payload) => JSON.parse(payload))).not.toContainEqual(
      expect.objectContaining({ type: 'session_title_updated' }),
    )

    for (const callback of [...outputCallbacks]) {
      callback({
        type: 'result',
        subtype: 'success',
        result: '',
        usage: { input_tokens: 0, output_tokens: 0 },
      })
    }
    await flushMicrotasks()

    handleWebSocket.message(ws, JSON.stringify({
      type: 'user_message',
      content: 'Design the renderer cache',
    }))
    await flushMicrotasks(30)

    expect(appendAiTitle).toHaveBeenCalledTimes(1)
    expect(appendAiTitle).toHaveBeenCalledWith(sessionId, 'Design the renderer cache')
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'session_title_updated',
      sessionId,
      title: 'Design the renderer cache',
    })
  })
})

describe('WebSocket handler session isolation', () => {
  afterEach(() => {
    __resetWebSocketHandlerStateForTests()
    __resetDisconnectGraceMsForTests()
    mock.restore()
  })

  it('ignores stale disconnects from an older socket for the same session', () => {
    const sessionId = `duplicate-${crypto.randomUUID()}`
    const first = makeClientSocket(sessionId)
    const second = makeClientSocket(sessionId)
    const clearCallbacks = spyOn(conversationService, 'clearOutputCallbacks')
    const cancelComputerUse = spyOn(computerUseApprovalService, 'cancelSession')

    handleWebSocket.open(first)
    handleWebSocket.open(second)
    clearCallbacks.mockClear()
    cancelComputerUse.mockClear()

    handleWebSocket.close(first, 1000, 'stale tab closed')

    expect(getActiveSessionIds()).toContain(sessionId)
    expect(clearCallbacks).not.toHaveBeenCalled()
    expect(cancelComputerUse).not.toHaveBeenCalled()
  })

  it('falls back to persisted workDir when a queued runtime restart loses its active session', async () => {
    const sessionId = `runtime-restart-workdir-${crypto.randomUUID()}`
    const persistedWorkDir = '/persisted/runtime-project'
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('')
    const getPersistedWorkDir = spyOn(sessionService, 'getSessionWorkDir')
      .mockResolvedValue(persistedWorkDir)

    await expect(__resolveRuntimeRestartWorkDirForTests(sessionId))
      .resolves.toBe(persistedWorkDir)
    expect(getPersistedWorkDir).toHaveBeenCalledWith(sessionId)
  })

  it('rejects a runtime restart when no active or persisted workDir remains', async () => {
    const sessionId = `runtime-restart-missing-workdir-${crypto.randomUUID()}`
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('')
    spyOn(sessionService, 'getSessionWorkDir').mockResolvedValue(null)

    await expect(__resolveRuntimeRestartWorkDirForTests(sessionId))
      .rejects.toThrow(`Unable to resolve working directory for session: ${sessionId}`)
  })

  it('rejects an old SDK socket after the same session starts with a new token', () => {
    const sessionId = `sdk-token-replacement-${crypto.randomUUID()}`
    let currentToken = 'old-sdk-token'
    const oldSocket = makeSdkSocket(sessionId, currentToken)
    const newSocket = makeSdkSocket(sessionId, 'new-sdk-token')
    spyOn(conversationService, 'authorizeSdkConnection').mockImplementation(
      (_sessionId, token) => token === currentToken,
    )
    spyOn(conversationService, 'attachSdkConnection').mockReturnValue(true)
    const handleSdkPayload = spyOn(conversationService, 'handleSdkPayload').mockImplementation(
      () => {},
    )

    handleWebSocket.open(oldSocket)
    currentToken = 'new-sdk-token'
    handleWebSocket.message(oldSocket, JSON.stringify({
      type: 'system',
      subtype: 'task_started',
      task_id: 'agent-from-old-runtime',
      task_type: 'local_agent',
    }))

    // 4003 is in the CLI transport's PERMANENT_CLOSE_CODES: the superseded
    // runtime shuts down instead of reconnecting with its stale token.
    expect(oldSocket.close).toHaveBeenCalledWith(4003, 'Stale SDK token')
    expect(handleSdkPayload).not.toHaveBeenCalled()

    handleWebSocket.open(newSocket)
    const currentPayload = JSON.stringify({ type: 'system', subtype: 'init' })
    handleWebSocket.message(newSocket, currentPayload)

    expect(newSocket.close).not.toHaveBeenCalled()
    expect(handleSdkPayload).toHaveBeenCalledTimes(1)
    expect(handleSdkPayload.mock.calls[0]?.[0]).toBe(sessionId)
    expect(handleSdkPayload.mock.calls[0]?.[1]).toBe(currentPayload)
  })

  it('rejects an SDK socket for a runtime the server does not own with a permanent close code', () => {
    const sessionId = `sdk-unknown-runtime-${crypto.randomUUID()}`
    const socket = makeSdkSocket(sessionId, 'token-from-a-forgotten-runtime')
    const attach = spyOn(conversationService, 'attachSdkConnection')

    handleWebSocket.open(socket)

    // With 1008 the CLI retried, and every accepted upgrade reset its give-up
    // budget, so a CLI the server had lost track of reconnected forever.
    expect(socket.close).toHaveBeenCalledWith(4003, 'Invalid SDK token')
    expect(attach).not.toHaveBeenCalled()
  })

  it('closes and removes an active client socket when a session is deleted', () => {
    const sessionId = `delete-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const clearCallbacks = spyOn(conversationService, 'clearOutputCallbacks')
    const cancelComputerUse = spyOn(computerUseApprovalService, 'cancelSession')

    handleWebSocket.open(ws)

    expect(closeSessionConnection(sessionId, 'session deleted')).toBe(true)

    expect(getActiveSessionIds()).not.toContain(sessionId)
    expect(ws.close).toHaveBeenCalledWith(1000, 'session deleted')
    expect(clearCallbacks).toHaveBeenCalledWith(sessionId)
    expect(cancelComputerUse).toHaveBeenCalledWith(sessionId)
  })

  it('UI Stop interrupts the team runtime when the leader has no active turn', () => {
    const sessionId = `idle-team-stop-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation(() => {})
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    const interrupt = spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    handleWebSocket.open(ws)
    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    expect(interrupt).toHaveBeenCalledTimes(1)
    expect(interrupt).toHaveBeenCalledWith(sessionId, { teamPauseCause: 'user' })
  })

  it('restores a waiting teammate permission after the leader completes its turn', () => {
    const sessionId = `worker-permission-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    let output: ((message: any) => void) | undefined
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation((_id, callback) => { output = callback })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([{ requestId: 'worker-request', toolName: 'Read', input: {}, displayName: 'researcher', agentId: 'researcher@team' }])
    handleWebSocket.open(ws)
    output!({ type: 'control_request', request_id: 'worker-request', request: { subtype: 'can_use_tool', tool_name: 'Read', input: {}, display_name: 'researcher', agent_id: 'researcher@team' } })
    output!({ type: 'result', subtype: 'success', result: 'leader done', usage: {} })
    const messages = ws.sent.map(payload => JSON.parse(payload))
    const complete = messages.findLastIndex(message => message.type === 'message_complete')
    expect(complete).toBeGreaterThan(-1)
    expect(messages.slice(complete + 1)).toContainEqual({ type: 'permission_request', requestId: 'worker-request', toolName: 'Read', input: {}, displayName: 'researcher' })
  })

  it('replays pending permission requests when a client reconnects', () => {
    const sessionId = `permission-reconnect-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation(() => {})
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([
      {
        requestId: 'request-ask-1',
        toolName: 'AskUserQuestion',
        autoAnswerDeadline: 1_800_000_030_000,
        toolUseId: 'tool-ask-1',
        input: {
          questions: [
            {
              header: 'Scope',
              question: 'Which scope?',
              options: [{ label: 'A', description: 'First' }, { label: 'B', description: 'Second' }],
            },
          ],
        },
        description: 'Answer questions?',
      },
    ])

    handleWebSocket.open(ws)

    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'permission_request',
      requestId: 'request-ask-1',
      toolName: 'AskUserQuestion',
      autoAnswerDeadline: 1_800_000_030_000,
      toolUseId: 'tool-ask-1',
      input: {
        questions: [
          {
            header: 'Scope',
            question: 'Which scope?',
            options: [{ label: 'A', description: 'First' }, { label: 'B', description: 'Second' }],
          },
        ],
      },
      description: 'Answer questions?',
    })
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'permission_requests_snapshot',
      toolRequestIds: ['request-ask-1'],
      computerUseRequestIds: [],
      turnActive: false,
    })
  })

  it('rejects plan mode for lean sessions before inactive persistence or active transition', async () => {
    const sessionId = `lean-plan-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    spyOn(sessionService, 'getSessionLaunchInfo').mockResolvedValue({ agentProfile: 'lean' } as any)
    const persist = spyOn(sessionService, 'appendSessionMetadata').mockResolvedValue(undefined)
    const setMode = spyOn(conversationService, 'setPermissionMode').mockResolvedValue(true)
    for (const active of [false, true]) {
      spyOn(conversationService, 'hasSession').mockReturnValue(active)
      await handleWebSocket.message(ws, JSON.stringify({ type: 'set_permission_mode', mode: 'plan' }))
      await new Promise(resolve => setTimeout(resolve, 0))
    }
    expect(ws.sent.map(payload => JSON.parse(payload)).filter(message => message.code === 'LEAN_CAPABILITY_UNAVAILABLE')).toHaveLength(2)
    expect(persist).not.toHaveBeenCalled()
    expect(setMode).not.toHaveBeenCalled()
  })

  for (const startupSource of ['user_message', 'prewarm_session', 'control'] as const) {
    it(`applies an inactive permission switch before ${startupSource} startup`, async () => {
      const prewarmFirst = startupSource === 'prewarm_session'
      const sessionId = `inactive-permission-race-${crypto.randomUUID()}`
      const ws = makeClientSocket(sessionId)
      const workDir = process.env.TMPDIR || '/tmp'
      const launchInfo = {
        filePath: `${workDir}/permission-session.jsonl`, projectDir: workDir, workDir,
        transcriptMessageCount: prewarmFirst ? 0 : 4, customTitle: 'Permission fixture',
        permissionMode: 'default', runtimeProviderId: 'deepseek', runtimeModelId: 'deepseek-v4-pro',
      }
      let running = false
      let runtimeMode = 'default'
      let recordedMode = 'default'
      let metadataStarted = false
      let holdPrewarmRead = prewarmFirst
      let releaseMetadata!: () => void
      let releasePrewarm!: () => void
      const pendingMetadata = new Promise<void>(resolve => { releaseMetadata = resolve })
      const pendingPrewarm = new Promise<void>(resolve => { releasePrewarm = resolve })
      const sentModes: string[] = []
      let pendingControl: Promise<void> | undefined

      mockSavedDeepSeekProvider()
      spyOn(ProviderService.prototype, 'getProvider').mockResolvedValue(null)
      spyOn(SettingsService.prototype, 'getUserSettings').mockResolvedValue({})
      spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Permission fixture')
      spyOn(sessionService, 'getSessionWorkDir').mockResolvedValue(workDir)
      spyOn(sessionService, 'getSessionLaunchInfo').mockImplementation(async () => {
        if (holdPrewarmRead) {
          holdPrewarmRead = false
          await pendingPrewarm
        }
        return { ...launchInfo }
      })
      spyOn(sessionService, 'appendSessionMetadata').mockImplementation(async (_id, metadata) => {
        metadataStarted = true
        await pendingMetadata
        Object.assign(launchInfo, metadata)
      })
      spyOn(conversationService, 'hasSession').mockImplementation(() => running)
      spyOn(conversationService, 'getSessionWorkDir').mockReturnValue(workDir)
      spyOn(conversationService, 'getSessionPermissionMode').mockImplementation(() => recordedMode)
      spyOn(conversationService, 'startSession').mockImplementation(async (_id, _cwd, _url, options) => {
        running = true
        runtimeMode = options?.permissionMode || 'default'
        recordedMode = runtimeMode
      })
      spyOn(conversationService, 'setPermissionMode').mockImplementation(async (_id, mode) => {
        runtimeMode = mode
        return true
      })
      spyOn(conversationService, 'recordSessionPermissionMode').mockImplementation((_id, mode) => {
        recordedMode = mode
        return true
      })
      spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
      spyOn(conversationService, 'onOutput').mockImplementation(() => {})
      spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
      spyOn(conversationService, 'sendMessage').mockImplementation(async () => {
        sentModes.push(runtimeMode)
        return true
      })

      try {
        handleWebSocket.open(ws)
        // Opening a blank tab prewarms it; restoring history waits for the user.
        // Hold the prewarm's first metadata read before it registers startup.
        if (prewarmFirst) handleWebSocket.message(ws, JSON.stringify({ type: 'prewarm_session' }))
        handleWebSocket.message(ws, JSON.stringify({ type: 'set_permission_mode', mode: 'bypassPermissions' }))
        await flushMicrotasks(30)
        expect(metadataStarted).toBe(true)

        if (prewarmFirst) {
          releasePrewarm()
        } else if (startupSource === 'control') {
          pendingControl = ensureCliSessionStartedForControl(sessionId, new URL('http://127.0.0.1:1/api/sessions/control'))
        } else {
          handleWebSocket.message(ws, JSON.stringify({ type: 'user_message', content: 'Continue with the selected permission mode' }))
        }
        await flushMicrotasks(100)
        const modesBeforePersistence = [...sentModes]
        const runningBeforePersistence = running
        releaseMetadata()
        await flushMicrotasks(100)
        await pendingControl
        expect(ws.sent.map(payload => JSON.parse(payload))).toContainEqual({
          type: 'permission_mode_changed', mode: 'bypassPermissions',
        })
        // Background startup must also honor the mode shown before user input.
        if (startupSource !== 'user_message') {
          handleWebSocket.message(ws, JSON.stringify({ type: 'user_message', content: 'Use the confirmed permission mode' }))
          await flushMicrotasks(100)
        }
        expect(runningBeforePersistence).toBe(false)
        expect(modesBeforePersistence).toEqual([])
        expect(sentModes).toEqual(['bypassPermissions'])
        expect(runtimeMode).toBe('bypassPermissions')
        expect(ws.sent.map(payload => JSON.parse(payload)).filter(message => message.type === 'error')).toEqual([])
      } finally {
        releasePrewarm()
        releaseMetadata()
        await flushMicrotasks(100)
        await pendingControl
      }
    })
  }

  it('coalesces rapid queued set_permission_mode requests so superseded intermediate modes are skipped', async () => {
    const sessionId = `coalesce-perm-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const workDir = process.env.TMPDIR || '/tmp'
    let releaseBlocker!: () => void
    const blocker = new Promise<void>(resolve => { releaseBlocker = resolve })
    const appliedModes: string[] = []
    let currentMode = 'default'

    spyOn(sessionService, 'getSessionLaunchInfo').mockResolvedValue({
      filePath: `${workDir}/coalesce.jsonl`,
      projectDir: workDir,
      workDir,
      transcriptMessageCount: 1,
      permissionMode: 'default',
    } as any)
    spyOn(sessionService, 'appendSessionMetadata').mockResolvedValue(undefined)
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue(workDir)
    spyOn(conversationService, 'getSessionPermissionMode').mockImplementation(() => currentMode)
    spyOn(conversationService, 'setPermissionMode').mockImplementation(async (_id, mode) => {
      appliedModes.push(mode)
      currentMode = mode
      return true
    })
    spyOn(conversationService, 'recordSessionPermissionMode').mockImplementation((_id, mode) => {
      currentMode = mode
      return true
    })
    spyOn(conversationService, 'onOutput').mockImplementation(() => {})
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})

    try {
      handleWebSocket.open(ws)
      ws.sent.length = 0
      void __enqueueRuntimeTransitionForTests(sessionId, blocker)
      handleWebSocket.message(ws, JSON.stringify({ type: 'set_permission_mode', mode: 'plan' }))
      handleWebSocket.message(ws, JSON.stringify({ type: 'set_permission_mode', mode: 'bypassPermissions' }))
      handleWebSocket.message(ws, JSON.stringify({ type: 'set_permission_mode', mode: 'acceptEdits' }))
      await flushMicrotasks(20)
      expect(appliedModes).toEqual([])

      releaseBlocker()
      await flushMicrotasks(80)

      expect(appliedModes).toEqual(['acceptEdits'])
      const modeEvents = ws.sent
        .map(payload => JSON.parse(payload))
        .filter(message => message.type === 'permission_mode_changed')
      expect(modeEvents).toEqual([{ type: 'permission_mode_changed', mode: 'acceptEdits' }])
    } finally {
      releaseBlocker()
      await flushMicrotasks(20)
    }
  })

  it('broadcasts permission_mode_pending when a legacy mid-turn bypass restart is deferred and replays it on reconnect', async () => {
    const sessionId = `deferred-perm-pending-${crypto.randomUUID()}`
    const ws1 = makeClientSocket(sessionId)
    const ws2 = makeClientSocket(sessionId)
    const workDir = process.env.TMPDIR || '/tmp'

    spyOn(sessionService, 'getSessionLaunchInfo').mockResolvedValue({
      filePath: `${workDir}/deferred.jsonl`,
      projectDir: workDir,
      workDir,
      transcriptMessageCount: 1,
      permissionMode: 'default',
    } as any)
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue(null)
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue(workDir)
    spyOn(conversationService, 'getSessionPermissionMode').mockReturnValue('default')
    spyOn(conversationService, 'getAntigravityTurnCompletion').mockReturnValue(undefined)
    spyOn(conversationService, 'setPermissionMode').mockRejectedValue(
      new Error('Cannot set permission mode to bypassPermissions because the session was not launched with --dangerously-skip-permissions'),
    )
    spyOn(conversationService, 'onOutput').mockImplementation(() => {})
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})

    handleWebSocket.open(ws1)
    ws1.sent.length = 0
    __markActiveTurnForTests(sessionId)
    handleWebSocket.message(ws1, JSON.stringify({ type: 'set_permission_mode', mode: 'bypassPermissions' }))
    await flushMicrotasks(60)

    expect(ws1.sent.map(payload => JSON.parse(payload))).toContainEqual({
      type: 'permission_mode_pending',
      mode: 'bypassPermissions',
      reason: 'after_turn',
    })
    expect(ws1.sent.map(payload => JSON.parse(payload)).some(m => m.type === 'permission_mode_changed')).toBe(false)

    // Reconnecting / second tab immediately learns both the live active mode and the queued deferred switch.
    handleWebSocket.open(ws2)
    await flushMicrotasks(20)
    expect(ws2.sent.map(payload => JSON.parse(payload))).toContainEqual({
      type: 'permission_mode_changed',
      mode: 'default',
    })
    expect(ws2.sent.map(payload => JSON.parse(payload))).toContainEqual({
      type: 'permission_mode_pending',
      mode: 'bypassPermissions',
      reason: 'after_turn',
    })

    // A rejected subsequent invalid mode must tag scope='permission_mode' and re-emit the still-queued deferred mode.
    ws1.sent.length = 0
    handleWebSocket.message(ws1, JSON.stringify({ type: 'set_permission_mode', mode: 'bogus-mode' }))
    await flushMicrotasks(30)
    const afterReject = ws1.sent.map(payload => JSON.parse(payload))
    expect(afterReject).toContainEqual(expect.objectContaining({
      type: 'error',
      code: 'PERMISSION_MODE_INVALID',
      scope: 'permission_mode',
    }))
    expect(afterReject).toContainEqual({
      type: 'permission_mode_pending',
      mode: 'bypassPermissions',
      reason: 'after_turn',
    })
  })

  it('persists and acknowledges set_permission_mode when a pending startup (e.g. failed prewarm) exits without a live session', async () => {
    const sessionId = `failed-prewarm-perm-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const workDir = process.env.TMPDIR || '/tmp'
    let rejectStartup!: (err: Error) => void
    const failingStartup = new Promise<void>((_resolve, reject) => { rejectStartup = reject })
    void failingStartup.catch(() => {})
    const appended: Array<Record<string, unknown>> = []

    __registerPendingSessionStartupForTests(sessionId, failingStartup)
    spyOn(sessionService, 'getSessionLaunchInfo').mockResolvedValue({
      filePath: `${workDir}/failed-prewarm.jsonl`,
      projectDir: workDir,
      workDir,
      transcriptMessageCount: 2,
      permissionMode: 'bypassPermissions',
    } as any)
    spyOn(sessionService, 'getSessionWorkDir').mockResolvedValue(workDir)
    spyOn(sessionService, 'appendSessionMetadata').mockImplementation(async (_id, meta) => {
      appended.push(meta as Record<string, unknown>)
    })
    spyOn(conversationService, 'hasSession').mockReturnValue(false)
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('')

    handleWebSocket.open(ws)
    ws.sent.length = 0
    handleWebSocket.message(ws, JSON.stringify({ type: 'set_permission_mode', mode: 'plan' }))
    await flushMicrotasks(20)
    rejectStartup(new Error('prewarm proxy unavailable'))
    await flushMicrotasks(60)

    expect(appended).toContainEqual({ workDir, permissionMode: 'plan' })
    expect(ws.sent.map(payload => JSON.parse(payload))).toContainEqual({
      type: 'permission_mode_changed',
      mode: 'plan',
    })
  })

  it('clears deferred permission mode on /clear so reconnecting clients do not receive a stale pending banner', async () => {
    const sessionId = `clear-deferred-perm-${crypto.randomUUID()}`
    const ws1 = makeClientSocket(sessionId)
    const ws2 = makeClientSocket(sessionId)
    const workDir = process.env.TMPDIR || '/tmp'

    spyOn(sessionService, 'getSessionLaunchInfo').mockResolvedValue({
      filePath: `${workDir}/clear-deferred.jsonl`,
      projectDir: workDir,
      workDir,
      transcriptMessageCount: 1,
      permissionMode: 'default',
    } as any)
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue(null)
    spyOn(sessionService, 'clearSessionTranscript').mockResolvedValue(undefined)
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue(workDir)
    spyOn(conversationService, 'getSessionPermissionMode').mockReturnValue('default')
    spyOn(conversationService, 'getAntigravityTurnCompletion').mockReturnValue(undefined)
    spyOn(conversationService, 'setPermissionMode').mockRejectedValue(
      new Error('Cannot set permission mode to bypassPermissions because the session was not launched with --dangerously-skip-permissions'),
    )
    spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    spyOn(conversationService, 'clearOutputCallbacks').mockImplementation(() => {})
    spyOn(conversationService, 'onOutput').mockImplementation(() => {})
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})

    handleWebSocket.open(ws1)
    __markActiveTurnForTests(sessionId)
    handleWebSocket.message(ws1, JSON.stringify({ type: 'set_permission_mode', mode: 'bypassPermissions' }))
    await flushMicrotasks(40)

    handleWebSocket.message(ws1, JSON.stringify({ type: 'user_message', content: '/clear' }))
    await flushMicrotasks(80)

    handleWebSocket.open(ws2)
    await flushMicrotasks(20)
    expect(ws2.sent.map(payload => JSON.parse(payload)).some(m => m.type === 'permission_mode_pending')).toBe(false)
  })

  it('applies deferred permission mode when Stop cancels a pre-send turn and avoids stale pending replay', async () => {
    const sessionId = `stop-deferred-perm-${crypto.randomUUID()}`
    const ws1 = makeClientSocket(sessionId)
    const ws2 = makeClientSocket(sessionId)
    const workDir = process.env.TMPDIR || '/tmp'
    let attempts = 0
    let activeMode = 'default'

    spyOn(sessionService, 'getSessionLaunchInfo').mockResolvedValue({
      filePath: `${workDir}/stop-deferred.jsonl`,
      projectDir: workDir,
      workDir,
      transcriptMessageCount: 1,
      permissionMode: 'default',
    } as any)
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue(null)
    spyOn(sessionService, 'appendSessionMetadata').mockResolvedValue(undefined)
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue(workDir)
    spyOn(conversationService, 'getSessionPermissionMode').mockImplementation(() => activeMode)
    spyOn(conversationService, 'getAntigravityTurnCompletion').mockReturnValue(undefined)
    spyOn(conversationService, 'setPermissionMode').mockImplementation(async (_id, mode) => {
      attempts++
      if (attempts === 1) {
        throw new Error('Cannot set permission mode to bypassPermissions because the session was not launched with --dangerously-skip-permissions')
      }
      activeMode = mode
      return true
    })
    spyOn(conversationService, 'recordSessionPermissionMode').mockImplementation((_id, mode) => {
      activeMode = mode
      return true
    })
    spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation(() => {})
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})

    handleWebSocket.open(ws1)
    __markActiveTurnForTests(sessionId)
    handleWebSocket.message(ws1, JSON.stringify({ type: 'set_permission_mode', mode: 'bypassPermissions' }))
    await flushMicrotasks(40)

    // Register a pre-send active turn (or idle stop) and cancel via stop_generation -> deferred mode drains cleanly.
    __registerPendingUserTurnForTests(sessionId)
    handleWebSocket.message(ws1, JSON.stringify({ type: 'stop_generation' }))
    await flushMicrotasks(80)

    expect(activeMode).toBe('bypassPermissions')
    handleWebSocket.open(ws2)
    await flushMicrotasks(20)
    const ws2Msgs = ws2.sent.map(payload => JSON.parse(payload))
    expect(ws2Msgs.some(m => m.type === 'permission_mode_pending')).toBe(false)
    expect(ws2Msgs).toContainEqual({ type: 'permission_mode_changed', mode: 'bypassPermissions' })
  })

  it('starts a control-requested CLI on the local endpoint even when the request came through the phone listener', async () => {
    const sessionId = `control-remote-start-${crypto.randomUUID()}`
    const phoneUrl = new URL('https://phone-tunnel.fixture.test/api/teams/taskboard/plan/approve')
    const sdkUrls: string[] = []
    spyOn(ProviderService.prototype, 'getProvider').mockResolvedValue(null)
    spyOn(SettingsService.prototype, 'getUserSettings').mockResolvedValue({})
    spyOn(sessionService, 'getSessionWorkDir').mockResolvedValue('/fixture/control-remote-start')
    spyOn(sessionService, 'getSessionLaunchInfo').mockResolvedValue(null)
    spyOn(conversationService, 'hasSession').mockReturnValue(false)
    spyOn(conversationService, 'onOutput').mockImplementation(() => {})
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(conversationService, 'startSession').mockImplementation(async (_id, _cwd, url) => {
      sdkUrls.push(url)
    })

    // Nobody watching: keep the request's own host (desktop calls are local).
    await ensureCliSessionStartedForControl(sessionId, new URL('http://127.0.0.1:3456/api/teams/t/plan/approve'))
    // The phone has the session open while it approves through the tunnel.
    const ws = makeClientSocket(sessionId)
    ;(ws.data as { serverPort: number }).serverPort = 4321
    handleWebSocket.open(ws)
    await ensureCliSessionStartedForControl(sessionId, phoneUrl)

    expect(sdkUrls).toHaveLength(2)
    expect(sdkUrls[0]!.startsWith(`ws://127.0.0.1:3456/sdk/${sessionId}?token=`)).toBe(true)
    expect(sdkUrls[1]!.startsWith(`ws://127.0.0.1:4321/sdk/${sessionId}?token=`)).toBe(true)
  })

  it('binds existing leader clients to a cold CLI started by team resume', async () => {
    const sessionId = `team-control-cold-start-${crypto.randomUUID()}`
    const clients = [makeClientSocket(sessionId), makeClientSocket(sessionId)]
    const callbacks = new Set<(frame: unknown) => void>()
    let started = false
    spyOn(ProviderService.prototype, 'getProvider').mockResolvedValue(null)
    spyOn(SettingsService.prototype, 'getUserSettings').mockResolvedValue({})
    spyOn(sessionService, 'getSessionWorkDir').mockResolvedValue('/fixture/team-control-cold-start')
    spyOn(sessionService, 'getSessionLaunchInfo').mockResolvedValue(null)
    spyOn(conversationService, 'hasSession').mockImplementation(() => started)
    spyOn(conversationService, 'startSession').mockImplementation(async () => { started = true })
    spyOn(conversationService, 'onOutput').mockImplementation((_id, callback) => { callbacks.add(callback) })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((_id, callback) => { callbacks.delete(callback) })
    for (const client of clients) handleWebSocket.open(client)

    const url = new URL('http://127.0.0.1:3456/api/teams/taskboard/runtime-control/resume')
    await Promise.all([ensureCliSessionStartedForControl(sessionId, url), ensureCliSessionStartedForControl(sessionId, url)])
    await ensureCliSessionStartedForControl(sessionId, url)
    const forwardedPermission = {
      type: 'control_request', request_id: 'resumed-worker-permission',
      request: { subtype: 'can_use_tool', tool_name: 'Bash', display_name: 'reader', agent_id: 'reader@taskboard' },
    }
    for (const callback of callbacks) callback(forwardedPermission)

    for (const client of clients) {
      const requests = client.sent.map(payload => JSON.parse(payload)).filter(message => message.type === 'permission_request')
      expect(requests).toEqual([expect.objectContaining({
        requestId: 'resumed-worker-permission', toolName: 'Bash', displayName: 'reader',
      })])
    }
    expect(conversationService.startSession).toHaveBeenCalledTimes(1)
  })

  it('gives pet clients only sanitized state and denies privileged client messages', () => {
    const sessionId = `pet-capability-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId, 'pet')
    let outputCallback: ((message: unknown) => void) | null = null
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallback = callback
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([{
      requestId: 'pet-hidden-request',
      toolName: 'Read',
      input: { file_path: '/Users/alice/private.txt' },
    }])
    const clearSessionTranscript = spyOn(sessionService, 'clearSessionTranscript')

    handleWebSocket.open(ws)
    outputCallback?.({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'private transcript text' }] },
    })
    outputCallback?.({ type: 'system', subtype: 'status', status: 'compacting' })
    handleWebSocket.message(ws, JSON.stringify({
      type: 'set_permission_mode',
      mode: 'bypassPermissions',
    }))
    handleWebSocket.message(ws, JSON.stringify({ type: 'ping' }))
    handleWebSocket.message(ws, JSON.stringify({ type: 'user_message', content: '/clear' }))

    const sent = ws.sent.map((payload) => JSON.parse(payload))
    expect(sent).toContainEqual({ type: 'connected', sessionId })
    expect(sent).toContainEqual({
      type: 'permission_requests_snapshot',
      toolRequestIds: [],
      computerUseRequestIds: [],
      turnActive: false,
    })
    expect(sent).toContainEqual({
      type: 'error',
      message: 'Pet action failed. Open the session for details.',
      code: 'PET_CAPABILITY_DENIED',
    })
    expect(sent).toContainEqual({ type: 'pong' })
    expect(clearSessionTranscript).not.toHaveBeenCalled()
    expect(sent).not.toContainEqual(expect.objectContaining({ type: 'permission_request' }))
    expect(JSON.stringify(sent)).not.toContain('/Users/alice/private.txt')
    expect(JSON.stringify(sent)).not.toContain('private transcript text')
  })

  it('keeps only the selected pet session socket active', () => {
    const first = makeClientSocket(`pet-first-${crypto.randomUUID()}`, 'pet')
    const second = makeClientSocket(`pet-second-${crypto.randomUUID()}`, 'pet')

    handleWebSocket.open(first)
    handleWebSocket.open(second)

    expect(first.close).toHaveBeenCalledWith(1000, 'Pet session switched')
    expect(second.close).not.toHaveBeenCalled()
  })

  it('tracks and replays pending Computer Use requests when a client reconnects', async () => {
    const sessionId = `computer-use-reconnect-${crypto.randomUUID()}`
    const first = makeClientSocket(sessionId)
    const second = makeClientSocket(sessionId)
    const request = {
      requestId: 'cu-request-1',
      reason: 'Inspect another app',
      apps: [],
      requestedFlags: {},
      screenshotFiltering: 'native' as const,
    }
    const response = {
      granted: [],
      denied: [],
      flags: {
        clipboardRead: false,
        clipboardWrite: false,
        systemKeyCombos: false,
      },
      userConsented: true,
    }

    handleWebSocket.open(first)
    const approval = computerUseApprovalService.requestApproval(sessionId, request)
    expect(computerUseApprovalService.getPendingRequests(sessionId)).toEqual([request])

    handleWebSocket.open(second)

    expect(second.sent.map((payload) => JSON.parse(payload))).toEqual([
      { type: 'connected', sessionId },
      {
        type: 'computer_use_permission_request',
        requestId: request.requestId,
        request,
      },
      {
        type: 'permission_requests_snapshot',
        toolRequestIds: [],
        computerUseRequestIds: [request.requestId],
        turnActive: false,
      },
    ])

    expect(computerUseApprovalService.resolveApproval(request.requestId, response)).toBe(true)
    await expect(approval).resolves.toEqual(response)
    expect(computerUseApprovalService.getPendingRequests(sessionId)).toEqual([])
  })

  it('cancels a stopped turn Computer Use request before another renderer reconnects', async () => {
    const sessionId = `computer-use-stop-${crypto.randomUUID()}`
    const first = makeClientSocket(sessionId)
    const second = makeClientSocket(sessionId)
    const request = {
      requestId: 'cu-request-stopped',
      reason: 'Inspect another app',
      apps: [],
      requestedFlags: {},
      screenshotFiltering: 'native' as const,
    }
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)

    handleWebSocket.open(first)
    __markActiveTurnForTests(sessionId)
    const approval = computerUseApprovalService.requestApproval(sessionId, request)
    const approvalResult = approval.catch((error: unknown) => error)

    handleWebSocket.message(first, JSON.stringify({ type: 'stop_generation' }))
    handleWebSocket.open(second)

    expect(computerUseApprovalService.getPendingRequests(sessionId)).toEqual([])
    expect(second.sent.map((payload) => JSON.parse(payload))).not.toContainEqual(
      expect.objectContaining({
        type: 'computer_use_permission_request',
        requestId: request.requestId,
      }),
    )
    expect(second.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'permission_requests_snapshot',
      toolRequestIds: [],
      computerUseRequestIds: [],
      turnActive: false,
    })
    expect(first.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'permission_resolved',
      requestId: request.requestId,
      permissionType: 'computer_use',
      allowed: false,
    })
    expect(await approvalResult).toEqual(expect.objectContaining({
      message: 'Desktop session disconnected during Computer Use approval',
    }))
  })

  it('marks a registered pre-send user turn active in the reconnect snapshot', () => {
    const sessionId = `pending-turn-reconnect-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    __registerPendingUserTurnForTests(sessionId)

    handleWebSocket.open(ws)

    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'permission_requests_snapshot',
      toolRequestIds: [],
      computerUseRequestIds: [],
      turnActive: true,
    })
  })

  it('does not revive a stopped turn in the reconnect snapshot', () => {
    const sessionId = `stopped-turn-reconnect-${crypto.randomUUID()}`
    const first = makeClientSocket(sessionId)
    const second = makeClientSocket(sessionId)
    handleWebSocket.open(first)
    __markActiveTurnForTests(sessionId)

    handleWebSocket.message(first, JSON.stringify({ type: 'stop_generation' }))
    handleWebSocket.open(second)

    expect(second.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'permission_requests_snapshot',
      toolRequestIds: [],
      computerUseRequestIds: [],
      turnActive: false,
    })
  })

  it('does not revive a stopped turn when reconnect sync follows a queued stop', () => {
    const sessionId = `stopped-turn-sync-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    handleWebSocket.open(ws)
    __markActiveTurnForTests(sessionId)
    ws.sent.length = 0

    // A stop clicked while the renderer socket is reconnecting is queued first;
    // WebSocketManager then sends sync_state immediately after the queue drains.
    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    handleWebSocket.message(ws, JSON.stringify({ type: 'sync_state' }))

    expect(ws.sent.map((payload) => JSON.parse(payload))).toEqual([
      { type: 'status', state: 'idle' },
      { type: 'session_state', turnState: 'idle', activeBackgroundTaskIds: [] },
    ])
  })

  it('does not forward late foreground stream output after stop', () => {
    const sessionId = `stopped-turn-late-stream-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    let outputCallback: ((cliMsg: any) => void) | null = null
    spyOn(globalThis, 'setTimeout').mockImplementation(() => 1 as any)
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'sendInterrupt').mockImplementation(() => true)
    spyOn(conversationService, 'onOutput').mockImplementation((_sessionId, callback) => {
      outputCallback = callback
    })

    handleWebSocket.open(ws)
    __markActiveTurnForTests(sessionId)
    ws.sent.length = 0

    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    outputCallback?.({
      type: 'assistant',
      message: {
        content: [
          { type: 'thinking', thinking: 'late whole thinking block' },
          { type: 'text', text: 'late whole answer' },
        ],
      },
    })
    outputCallback?.({
      type: 'stream_event',
      event: { type: 'message_start' },
    })
    outputCallback?.({
      type: 'stream_event',
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'thinking_delta', thinking: 'late unique thinking text' },
      },
    })
    outputCallback?.({
      type: 'system',
      subtype: 'status',
      status: null,
    })
    outputCallback?.({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'background-task-1',
      tool_use_id: 'background-tool-1',
      status: 'running',
      summary: 'Background work continues independently',
    })
    outputCallback?.({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      usage: { input_tokens: 12, output_tokens: 3 },
      result: 'Request interrupted by user',
    })
    outputCallback?.({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'late after interrupt result' }] },
    })
    outputCallback?.({
      type: 'system',
      subtype: 'status',
      status: 'compacting',
    })
    handleWebSocket.message(ws, JSON.stringify({ type: 'sync_state' }))

    expect(ws.sent.map((payload) => JSON.parse(payload))).toEqual([
      { type: 'status', state: 'idle' },
      {
        type: 'system_notification',
        subtype: 'task_notification',
        data: {
          type: 'system',
          subtype: 'task_notification',
          task_id: 'background-task-1',
          tool_use_id: 'background-tool-1',
          status: 'running',
          summary: 'Background work continues independently',
        },
      },
      {
        type: 'message_complete',
        usage: { input_tokens: 12, output_tokens: 3 },
      },
      {
        type: 'session_state',
        turnState: 'idle',
        activeBackgroundTaskIds: ['background-task-1'],
      },
    ])
  })

  it('forwards directed Agent output while a foreground admission awaits send acknowledgement', async () => {
    const sessionId = `agent-run-during-admission-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const outputCallbacks = new Set<(cliMsg: any) => void>()
    let resolveSend!: (sent: boolean) => void
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.add(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((_sid, callback) => {
      outputCallbacks.delete(callback)
    })
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Existing title')
    spyOn(conversationService, 'sendMessage').mockImplementation(
      () => new Promise<boolean>((resolve) => {
        resolveSend = resolve
      }),
    )

    handleWebSocket.open(ws)
    ws.sent.length = 0
    handleWebSocket.message(ws, JSON.stringify({
      type: 'user_message',
      content: 'Start another foreground turn',
    }))
    await flushMicrotasks(30)

    const directedDelta = {
      type: 'system',
      subtype: 'agent_run_message',
      run_agent_id: 'background-physical-agent',
      stream_id: 'background-invocation',
      target_agent_id: 'background-logical-agent',
      event_kind: 'message',
      message: {
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'background is still live' },
        },
      },
    }
    for (const callback of [...outputCallbacks]) callback(directedDelta)

    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'agent_run_event',
      runAgentId: 'background-physical-agent',
      streamId: 'background-invocation',
      targetAgentId: 'background-logical-agent',
      event: { type: 'content_delta', text: 'background is still live' },
    })

    resolveSend(true)
    await flushMicrotasks(30)
  })

  it('lets directed Agent terminals through the stop fence after suppressing late content', () => {
    const sessionId = `agent-run-terminal-after-stop-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    let outputCallback: ((cliMsg: any) => void) | null = null
    spyOn(globalThis, 'setTimeout').mockImplementation(() => 1 as any)
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallback = callback
    })

    handleWebSocket.open(ws)
    __markActiveTurnForTests(sessionId)
    ws.sent.length = 0
    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))

    const route = {
      type: 'system',
      subtype: 'agent_run_message',
      run_agent_id: 'stopped-physical-agent',
      target_agent_id: 'stopped-logical-agent',
    }
    outputCallback?.({
      ...route,
      stream_id: 'stopped-content-invocation',
      event_kind: 'message',
      message: {
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'must stay hidden after stop' },
        },
      },
    })
    outputCallback?.({
      ...route,
      stream_id: 'stopped-content-invocation',
      event_kind: 'complete',
    })
    outputCallback?.({
      ...route,
      stream_id: 'stopped-error-invocation',
      event_kind: 'error',
      error: 'stopped child settled with an error',
    })

    const sent = ws.sent.map((payload) => JSON.parse(payload))
    expect(sent).not.toContainEqual(expect.objectContaining({
      type: 'agent_run_event',
      event: { type: 'content_delta', text: 'must stay hidden after stop' },
    }))
    expect(sent).toContainEqual({
      type: 'agent_run_event',
      runAgentId: 'stopped-physical-agent',
      streamId: 'stopped-content-invocation',
      targetAgentId: 'stopped-logical-agent',
      event: { type: 'status', state: 'idle' },
    })
    expect(sent).toContainEqual({
      type: 'agent_run_event',
      runAgentId: 'stopped-physical-agent',
      streamId: 'stopped-error-invocation',
      targetAgentId: 'stopped-logical-agent',
      event: {
        type: 'error',
        message: 'stopped child settled with an error',
        code: 'AGENT_RUN_ERROR',
      },
    })
  })

  it('suppresses an interrupted result for every client bound to the stopped session', () => {
    const sessionId = `stopped-turn-multi-client-${crypto.randomUUID()}`
    const first = makeClientSocket(sessionId)
    const second = makeClientSocket(sessionId)
    const outputCallbacks: Array<(cliMsg: any) => void> = []
    spyOn(globalThis, 'setTimeout').mockImplementation(() => 1 as any)
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'sendInterrupt').mockImplementation(() => true)
    spyOn(conversationService, 'onOutput').mockImplementation((_sessionId, callback) => {
      outputCallbacks.push(callback)
    })

    handleWebSocket.open(first)
    handleWebSocket.open(second)
    __markActiveTurnForTests(sessionId)
    first.sent.length = 0
    second.sent.length = 0

    handleWebSocket.message(first, JSON.stringify({ type: 'stop_generation' }))
    for (const callback of outputCallbacks) {
      callback({
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        result: 'Request interrupted by user',
      })
    }

    expect(first.sent.map((payload) => JSON.parse(payload))).toEqual([
      { type: 'status', state: 'idle' },
      { type: 'message_complete', usage: { input_tokens: 0, output_tokens: 0 } },
    ])
    expect(second.sent.map((payload) => JSON.parse(payload))).toEqual([
      { type: 'status', state: 'idle' },
      { type: 'message_complete', usage: { input_tokens: 0, output_tokens: 0 } },
    ])
  })

  it('keeps late stopped-turn output fenced after rejecting /clear arguments', () => {
    const sessionId = `stopped-turn-invalid-clear-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    let outputCallback: ((cliMsg: any) => void) | null = null
    spyOn(globalThis, 'setTimeout').mockImplementation(() => 1 as any)
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'sendInterrupt').mockImplementation(() => true)
    spyOn(conversationService, 'onOutput').mockImplementation((_sessionId, callback) => {
      outputCallback = callback
    })

    handleWebSocket.open(ws)
    __markActiveTurnForTests(sessionId)
    ws.sent.length = 0

    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    handleWebSocket.message(ws, JSON.stringify({
      type: 'user_message',
      content: '/clear unexpected',
    }))
    outputCallback?.({
      type: 'assistant',
      message: { content: [{ type: 'thinking', thinking: 'late stopped-turn output' }] },
    })

    expect(ws.sent.map((payload) => JSON.parse(payload))).toEqual([
      { type: 'status', state: 'idle' },
      {
        type: 'error',
        message: 'The /clear command does not accept arguments.',
        code: 'INVALID_SLASH_COMMAND_ARGS',
      },
      { type: 'status', state: 'idle' },
    ])
  })

  it('reports a committed replacement active before its replay reaches the server', async () => {
    const sessionId = `replacement-turn-reconnect-${crypto.randomUUID()}`
    const first = makeClientSocket(sessionId)
    const second = makeClientSocket(sessionId)
    spyOn(globalThis, 'setTimeout').mockImplementation(() => 1 as any)
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'onOutput').mockImplementation(() => {})
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Existing title')
    spyOn(conversationService, 'sendMessage').mockImplementation(
      async (_sid, _content, _attachments, options) => {
        options?.onCommitted?.()
        return true
      },
    )

    handleWebSocket.open(first)
    __markActiveTurnForTests(sessionId)
    handleWebSocket.message(first, JSON.stringify({ type: 'stop_generation' }))
    handleWebSocket.message(first, JSON.stringify({
      type: 'user_message',
      content: 'Replacement committed before replay',
    }))
    await flushMicrotasks(30)
    handleWebSocket.open(second)

    expect(second.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'permission_requests_snapshot',
      toolRequestIds: [],
      computerUseRequestIds: [],
      turnActive: true,
    })
  })

  it('does not let a stopped turn fallback kill a replacement turn', () => {
    const sessionId = `stopped-turn-replaced-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const setTimeoutSpy = spyOn(globalThis, 'setTimeout').mockImplementation(() => 1 as any)
    const sendInterrupt = spyOn(conversationService, 'sendInterrupt').mockImplementation(() => {})
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    __markActiveTurnForTests(sessionId)

    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))

    expect(sendInterrupt).toHaveBeenCalledWith(sessionId, { teamPauseCause: 'user' })
    expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 3_000)
    const expireForceKill = setTimeoutSpy.mock.calls[0]?.[0] as (() => void) | undefined

    __registerPendingUserTurnForTests(sessionId)
    expireForceKill?.()

    expect(stopSession).not.toHaveBeenCalled()
  })

  it('does not turn background task lifecycle into foreground activity after the user turn ends', () => {
    const sessionId = `background-task-foreground-state-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const outputCallbacks: Array<(cliMsg: any) => void> = []
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.push(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})

    handleWebSocket.open(ws)
    ws.sent.length = 0

    outputCallbacks[0]?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'agent-task-1',
      tool_use_id: 'agent-tool-1',
      description: 'Verify the todo app',
      task_type: 'local_agent',
    })
    outputCallbacks[0]?.({
      type: 'system',
      subtype: 'task_progress',
      task_id: 'agent-task-1',
      tool_use_id: 'agent-tool-1',
      summary: 'Running Playwright checks',
      task_type: 'local_agent',
    })

    const idleMessages = ws.sent.map((payload) => JSON.parse(payload))
    expect(idleMessages).toContainEqual(expect.objectContaining({
      type: 'system_notification',
      subtype: 'task_started',
    }))
    expect(idleMessages).toContainEqual(expect.objectContaining({
      type: 'system_notification',
      subtype: 'task_progress',
    }))
    expect(idleMessages).not.toContainEqual(expect.objectContaining({
      type: 'status',
      state: 'tool_executing',
    }))

    handleWebSocket.message(ws, JSON.stringify({ type: 'sync_state' }))
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'session_state',
      turnState: 'idle',
      activeBackgroundTaskIds: ['agent-task-1'],
    })

    __markActiveTurnForTests(sessionId)
    ws.sent.length = 0
    outputCallbacks[0]?.({
      type: 'system',
      subtype: 'task_progress',
      task_id: 'agent-task-1',
      tool_use_id: 'agent-tool-1',
      summary: 'Foreground turn is waiting for the task',
      task_type: 'local_agent',
    })

    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'status',
      state: 'tool_executing',
      verb: 'Foreground turn is waiting for the task',
    })
    handleWebSocket.message(ws, JSON.stringify({ type: 'sync_state' }))
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'session_state',
      turnState: 'running',
      activeBackgroundTaskIds: ['agent-task-1'],
    })

    outputCallbacks[0]?.({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'agent-task-1',
      tool_use_id: 'agent-tool-1',
      status: 'completed',
      summary: 'Playwright checks passed',
      task_type: 'local_agent',
    })
    ws.sent.length = 0
    handleWebSocket.message(ws, JSON.stringify({ type: 'sync_state' }))
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'session_state',
      turnState: 'running',
      activeBackgroundTaskIds: [],
    })
  })

  it('keeps owned member lifecycle out of the live root turn', async () => {
    const sessionId = `owned-member-lifecycle-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const outputCallbacks: Array<(cliMsg: any) => void> = []
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.push(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(sessionService, 'appendSessionTaskNotification').mockResolvedValue()

    handleWebSocket.open(ws)
    __markActiveTurnForTests(sessionId)
    ws.sent.length = 0

    const ownedLifecycle = [
      {
        subtype: 'task_started',
        description: 'Member analysis',
      },
      {
        subtype: 'task_progress',
        summary: 'Inspecting providers',
      },
      {
        subtype: 'task_notification',
        status: 'completed',
        summary: 'Provider analysis complete',
      },
    ]
    for (const event of ownedLifecycle) {
      outputCallbacks[0]?.({
        type: 'system',
        task_id: 'member-agent-task',
        tool_use_id: 'member-agent-tool',
        task_type: 'local_agent',
        owner_agent_id: 'provider-analyzer',
        ...event,
      })
    }
    await flushMicrotasks()

    const messages = ws.sent.map((payload) => JSON.parse(payload))
    expect(messages.map(({ type, subtype }) => ({ type, subtype }))).toEqual([
      { type: 'system_notification', subtype: 'task_started' },
      { type: 'system_notification', subtype: 'task_progress' },
      { type: 'system_notification', subtype: 'task_notification' },
    ])
    expect(messages).toEqual(messages.map((message) => expect.objectContaining({
      data: expect.objectContaining({ owner_agent_id: 'provider-analyzer' }),
    })))
    expect(messages).not.toContainEqual(expect.objectContaining({ type: 'user_message' }))
    expect(messages).not.toContainEqual(expect.objectContaining({
      type: 'status',
      state: 'tool_executing',
    }))
  })

  it('stops every active Agent task when generation is stopped', async () => {
    const sessionId = `stop-agent-fanout-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const outputCallbacks: Array<(cliMsg: any) => void> = []
    spyOn(globalThis, 'setTimeout').mockImplementation(() => 1 as any)
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.push(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    const sendInterrupt = spyOn(conversationService, 'sendInterrupt').mockImplementation(() => true)
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    const append = spyOn(sessionService, 'appendSessionTaskNotification').mockResolvedValue()
    const requestControl = spyOn(conversationService, 'requestControl').mockImplementation(
      async (_sessionId, request) => {
        if (request.task_id === 'agent-task-2') {
          throw new Error('Agent stop failed')
        }
        return {}
      },
    )
    const archiveRemoteSession = spyOn(teleportApi, 'archiveRemoteSession').mockResolvedValue()

    handleWebSocket.open(ws)
    __markActiveTurnForTests(sessionId)
    for (const [taskId, taskType] of [
      ['agent-task-1', 'local_agent'],
      ['agent-task-2', 'local_agent'],
      ['agent-task-3', 'remote_agent'],
      ['agent-task-4', 'local_agent'],
    ] as const) {
      outputCallbacks[0]?.({
        type: 'system',
        subtype: 'task_started',
        task_id: taskId,
        tool_use_id: `tool-${taskId}`,
        description: taskId,
        task_type: taskType,
        ...(taskType === 'remote_agent'
          ? { remote_session_id: 'remote-session-agent-task-3' }
          : {}),
      })
    }
    outputCallbacks[0]?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'bash-collateral-task',
      tool_use_id: 'bash-collateral-tool',
      description: 'Shell work sharing the Agent runtime',
      task_type: 'local_bash',
    })
    outputCallbacks[0]?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'provider-analyzer-teammate',
      tool_use_id: 'provider-analyzer-teammate-tool',
      description: 'Provider analyzer teammate',
      task_type: 'in_process_teammate',
      owner_agent_id: 'provider-analyzer',
    })
    outputCallbacks[0]?.({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'provider-analyzer-teammate',
      tool_use_id: 'provider-analyzer-teammate-tool',
      description: 'Provider analyzer teammate still running',
      task_type: 'in_process_teammate',
      status: 'running',
    })

    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    await flushMicrotasks()

    expect(sendInterrupt).toHaveBeenCalledWith(sessionId, { teamPauseCause: 'user' })
    expect(requestControl).toHaveBeenCalledTimes(6)
    for (const taskId of [
      'agent-task-1',
      'agent-task-2',
      'agent-task-3',
      'agent-task-4',
    ]) {
      expect(requestControl).toHaveBeenCalledWith(sessionId, {
        subtype: 'stop_task',
        task_id: taskId,
      }, 3_000)
    }
    // A user Stop also reaps the non-Agent tasks sharing the runtime, so their
    // shell processes are actually asked to stop rather than only being
    // bookended when the runtime happens to exit.
    for (const taskId of ['bash-collateral-task', 'provider-analyzer-teammate']) {
      expect(requestControl).toHaveBeenCalledWith(sessionId, {
        subtype: 'stop_task',
        task_id: taskId,
      })
    }
    expect(archiveRemoteSession).toHaveBeenCalledWith(
      'remote-session-agent-task-3',
      { timeoutMs: 1_500 },
    )
    expect(stopSession).toHaveBeenCalledWith(sessionId)
    expect(append).toHaveBeenCalledWith(sessionId, expect.objectContaining({
      taskId: 'agent-task-2',
      status: 'stopped',
    }))
    expect(append).toHaveBeenCalledWith(sessionId, expect.objectContaining({
      taskId: 'bash-collateral-task',
      toolUseId: 'bash-collateral-tool',
      status: 'failed',
    }))
    expect(append).toHaveBeenCalledWith(sessionId, expect.objectContaining({
      taskId: 'provider-analyzer-teammate',
      toolUseId: 'provider-analyzer-teammate-tool',
      ownerAgentId: 'provider-analyzer',
      status: 'failed',
    }))
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'system_notification',
      subtype: 'task_notification',
      data: expect.objectContaining({
        task_id: 'agent-task-2',
        status: 'stopped',
      }),
    })
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'system_notification',
      subtype: 'task_notification',
      data: expect.objectContaining({
        task_id: 'bash-collateral-task',
        status: 'failed',
      }),
    })
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'system_notification',
      subtype: 'task_notification',
      data: expect.objectContaining({
        task_id: 'provider-analyzer-teammate',
        owner_agent_id: 'provider-analyzer',
        status: 'failed',
      }),
    })

    outputCallbacks[0]?.({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'bash-collateral-task',
      tool_use_id: 'bash-collateral-tool',
      task_type: 'local_bash',
      status: 'stopped',
    })
    outputCallbacks[0]?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'late-bash-after-force-kill',
      tool_use_id: 'late-bash-after-force-kill-tool',
      description: 'Late Bash event drained after runtime exit',
      task_type: 'local_bash',
    })
    await flushMicrotasks()

    expect(append.mock.calls.filter(([, notification]) =>
      notification.taskId === 'bash-collateral-task')).toHaveLength(1)
    expect(append).toHaveBeenCalledWith(sessionId, expect.objectContaining({
      taskId: 'late-bash-after-force-kill',
      status: 'failed',
    }))
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'system_notification',
      subtype: 'task_notification',
      data: expect.objectContaining({
        task_id: 'late-bash-after-force-kill',
        status: 'failed',
      }),
    })
  })

  it('bulk-stops non-Agent background tasks on user Stop', async () => {
    const sessionId = `stop-agent-filter-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const outputCallbacks: Array<(cliMsg: any) => void> = []
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.push(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    const requestControl = spyOn(conversationService, 'requestControl').mockResolvedValue({})

    handleWebSocket.open(ws)
    for (const [taskId, taskType] of [
      ['agent-task-1', 'local_agent'],
      ['bash-task-1', 'local_bash'],
      ['dream-task-1', 'dream'],
    ] as const) {
      outputCallbacks[0]?.({
        type: 'system',
        subtype: 'task_started',
        task_id: taskId,
        tool_use_id: `tool-${taskId}`,
        description: taskId,
        task_type: taskType,
      })
    }

    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    await Promise.resolve()

    // A user Stop ends the whole session: the Agent task is stopped through the
    // Agent finalization path (with its 3s control timeout), and the non-Agent
    // shell/dream tasks are reaped through the same control channel without one.
    expect(requestControl.mock.calls).toEqual([
      [sessionId, { subtype: 'stop_task', task_id: 'agent-task-1' }, 3_000],
      [sessionId, { subtype: 'stop_task', task_id: 'bash-task-1' }],
      [sessionId, { subtype: 'stop_task', task_id: 'dream-task-1' }],
    ])
    outputCallbacks[0]?.({
      type: 'system',
      subtype: 'task_progress',
      task_id: 'agent-task-1',
      task_type: 'local_agent',
      description: 'Late stopped Agent progress',
    })
    outputCallbacks[0]?.({
      type: 'control_request',
      request_id: 'agent-permission-after-agent-stop',
      request: {
        subtype: 'can_use_tool',
        tool_name: 'Bash',
        agent_id: 'agent-task-1',
        input: { command: 'echo stale-agent' },
      },
    })
    outputCallbacks[0]?.({
      type: 'control_request',
      request_id: 'non-agent-permission-after-agent-stop',
      request: {
        subtype: 'can_use_tool',
        tool_name: 'Bash',
        input: { command: 'echo still-running' },
      },
    })
    outputCallbacks[0]?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'late-bash-after-stop',
      task_type: 'local_bash',
      description: 'Independent Bash remains visible',
    })
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'permission_request',
      requestId: 'non-agent-permission-after-agent-stop',
      toolName: 'Bash',
      toolUseId: undefined,
      input: { command: 'echo still-running' },
      description: undefined,
    })
    expect(ws.sent.map((payload) => JSON.parse(payload))).not.toContainEqual(
      expect.objectContaining({
        type: 'permission_request',
        requestId: 'agent-permission-after-agent-stop',
      }),
    )
    expect(ws.sent.map((payload) => JSON.parse(payload))).not.toContainEqual(
      expect.objectContaining({
        type: 'status',
        state: 'tool_executing',
        verb: 'Late stopped Agent progress',
      }),
    )
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'system_notification',
      subtype: 'task_started',
      message: 'Independent Bash remains visible',
      data: expect.objectContaining({
        task_id: 'late-bash-after-stop',
        task_type: 'local_bash',
      }),
    })
    expect(ws.sent.map((payload) => JSON.parse(payload))).not.toContainEqual({
      type: 'status',
      state: 'tool_executing',
      verb: 'Independent Bash remains visible',
    })
  })

  it('stops active Agent tasks after the main turn has already settled', async () => {
    const sessionId = `stop-agent-after-turn-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const outputCallbacks: Array<(cliMsg: any) => void> = []
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.push(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    const sendInterrupt = spyOn(conversationService, 'sendInterrupt').mockImplementation(() => true)
    const requestControl = spyOn(conversationService, 'requestControl').mockResolvedValue({})

    handleWebSocket.open(ws)
    outputCallbacks[0]?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'agent-task-after-turn',
      tool_use_id: 'agent-tool-after-turn',
      description: 'Continue after the main turn',
      task_type: 'local_agent',
    })

    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    await Promise.resolve()

    // Stop also revokes process teammates which are not local Agent tasks.
    expect(sendInterrupt).toHaveBeenCalledWith(sessionId, { teamPauseCause: 'user' })
    expect(requestControl).toHaveBeenCalledWith(sessionId, {
      subtype: 'stop_task',
      task_id: 'agent-task-after-turn',
    }, 3_000)
  })

  it('does not stop Agent tasks that already emitted a terminal status', async () => {
    const sessionId = `stop-agent-terminal-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const outputCallbacks: Array<(cliMsg: any) => void> = []
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.push(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    const requestControl = spyOn(conversationService, 'requestControl').mockResolvedValue({})

    handleWebSocket.open(ws)
    outputCallbacks[0]?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'agent-task-completed',
      tool_use_id: 'agent-tool-completed',
      description: 'Already complete',
      task_type: 'local_agent',
    })
    outputCallbacks[0]?.({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'agent-task-completed',
      status: 'completed',
    })

    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    await Promise.resolve()

    expect(requestControl).not.toHaveBeenCalled()
  })

  it('persists an authoritative stopped bookend when the CLI exited before Stop', async () => {
    const sessionId = `stop-agent-after-exit-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    let cliRunning = true
    let outputCallback: ((cliMsg: any) => void) | null = null
    let finishPersistence: (() => void) | null = null
    spyOn(conversationService, 'hasSession').mockImplementation(() => cliRunning)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallback = callback
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    const requestControl = spyOn(conversationService, 'requestControl').mockRejectedValue(
      new Error('CLI session is not running'),
    )
    const append = spyOn(sessionService, 'appendSessionTaskNotification').mockImplementation(
      () => new Promise<void>((resolve) => {
        finishPersistence = resolve
      }),
    )

    handleWebSocket.open(ws)
    outputCallback?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'agent-task-after-exit',
      tool_use_id: 'agent-tool-after-exit',
      description: 'Review runtime failures',
      task_type: 'local_agent',
    })
    cliRunning = false
    outputCallback?.({
      type: 'result',
      subtype: 'error',
      is_error: true,
      result: 'CLI process exited unexpectedly (code 1): API unavailable',
      usage: { input_tokens: 0, output_tokens: 0 },
    })
    ws.sent.length = 0

    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    await Promise.resolve()

    expect(requestControl).not.toHaveBeenCalled()
    expect(append).toHaveBeenCalledWith(sessionId, expect.objectContaining({
      taskId: 'agent-task-after-exit',
      toolUseId: 'agent-tool-after-exit',
      status: 'stopped',
    }))
    expect(ws.sent.map((payload) => JSON.parse(payload))).not.toContainEqual(
      expect.objectContaining({
        type: 'system_notification',
        subtype: 'task_notification',
      }),
    )

    finishPersistence?.()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()

    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'system_notification',
      subtype: 'task_notification',
      data: expect.objectContaining({
        task_id: 'agent-task-after-exit',
        tool_use_id: 'agent-tool-after-exit',
        task_type: 'local_agent',
        description: 'Review runtime failures',
        status: 'stopped',
      }),
    })
    expect(ws.sent.map((payload) => JSON.parse(payload))).not.toContainEqual(
      expect.objectContaining({ type: 'background_task_stop_failed' }),
    )
  })

  it('bounds persistence retries and keeps a synthetic Agent stop retryable', async () => {
    const sessionId = `stop-agent-persistence-retry-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    let cliRunning = true
    let outputCallback: ((cliMsg: any) => void) | null = null
    spyOn(conversationService, 'hasSession').mockImplementation(() => cliRunning)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallback = callback
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    const append = spyOn(sessionService, 'appendSessionTaskNotification')
      .mockRejectedValueOnce(new Error('transcript unavailable'))
      .mockRejectedValueOnce(new Error('transcript unavailable'))
      .mockRejectedValueOnce(new Error('transcript unavailable'))
      .mockResolvedValue()
    spyOn(console, 'warn').mockImplementation(() => {})

    handleWebSocket.open(ws)
    outputCallback?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'agent-task-persistence-retry',
      tool_use_id: 'agent-tool-persistence-retry',
      description: 'Retry durable stop',
      task_type: 'local_agent',
    })
    cliRunning = false
    ws.sent.length = 0

    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    await flushMicrotasks()

    expect(append).toHaveBeenCalledTimes(3)
    expect(ws.sent.map((payload) => JSON.parse(payload))).not.toContainEqual(
      expect.objectContaining({
        type: 'system_notification',
        subtype: 'task_notification',
      }),
    )
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'background_task_stop_failed',
      taskId: 'agent-task-persistence-retry',
      message: 'Agent stopped, but its terminal state could not be saved',
    })

    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    await flushMicrotasks()

    expect(append).toHaveBeenCalledTimes(4)
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'system_notification',
      subtype: 'task_notification',
      data: expect.objectContaining({
        task_id: 'agent-task-persistence-retry',
        status: 'stopped',
      }),
    })
  })

  it('times out a hung stopped bookend without pinning Agent finalization', async () => {
    const sessionId = `stop-agent-persistence-timeout-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    let cliRunning = true
    let outputCallback: ((cliMsg: any) => void) | null = null
    const setTimeoutSpy = spyOn(globalThis, 'setTimeout').mockImplementation(() => 789 as any)
    spyOn(conversationService, 'hasSession').mockImplementation(() => cliRunning)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallback = callback
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    const append = spyOn(sessionService, 'appendSessionTaskNotification').mockImplementation(
      () => new Promise<void>(() => {}),
    )
    spyOn(console, 'warn').mockImplementation(() => {})

    handleWebSocket.open(ws)
    outputCallback?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'agent-task-persistence-timeout',
      tool_use_id: 'agent-tool-persistence-timeout',
      description: 'Bound a hung transcript write',
      task_type: 'local_agent',
    })
    cliRunning = false
    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))

    for (let attempt = 0; attempt < 3; attempt++) {
      await flushMicrotasks(30)
      expect(append).toHaveBeenCalledTimes(attempt + 1)
      const persistenceTimeouts = setTimeoutSpy.mock.calls.filter((call) => call[1] === 1_000)
      expect(persistenceTimeouts).toHaveLength(attempt + 1)
      const timeout = persistenceTimeouts[attempt]?.[0] as (() => void) | undefined
      expect(timeout).toBeTypeOf('function')
      timeout?.()
    }
    await flushMicrotasks(30)

    expect(append).toHaveBeenCalledTimes(3)
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'background_task_stop_failed',
      taskId: 'agent-task-persistence-timeout',
      message: 'Agent stopped, but its terminal state could not be saved',
    })
    expect(setTimeoutSpy.mock.calls.some((call) => call[1] === 250)).toBe(true)
  })

  it('does not let failed stop finalization pin a disconnected CLI', async () => {
    const sessionId = `stop-agent-finalization-disconnect-${crypto.randomUUID()}`
    const first = makeClientSocket(sessionId)
    const second = makeClientSocket(sessionId)
    let cliRunning = true
    let outputCallback: ((cliMsg: any) => void) | null = null
    const setTimeoutSpy = spyOn(globalThis, 'setTimeout').mockImplementation(() => 456 as any)
    spyOn(conversationService, 'hasSession').mockImplementation(() => cliRunning)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallback = callback
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(sessionService, 'appendSessionTaskNotification').mockRejectedValue(
      new Error('transcript unavailable'),
    )
    spyOn(console, 'warn').mockImplementation(() => {})
    __setDisconnectGraceMsForTests(1_234)

    handleWebSocket.open(first)
    outputCallback?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'agent-task-finalization-disconnect',
      tool_use_id: 'agent-tool-finalization-disconnect',
      description: 'Stop before renderer disconnects',
      task_type: 'local_agent',
    })
    cliRunning = false
    handleWebSocket.message(first, JSON.stringify({ type: 'stop_generation' }))
    await flushMicrotasks()

    expect(first.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'background_task_stop_failed',
      taskId: 'agent-task-finalization-disconnect',
      message: 'Agent stopped, but its terminal state could not be saved',
    })

    setTimeoutSpy.mockClear()
    handleWebSocket.close(first, 1006, 'renderer closed after stop failure')
    expect(setTimeoutSpy).toHaveBeenCalledTimes(1)
    expect(setTimeoutSpy.mock.calls[0]?.[1]).toBe(1_234)

    second.sent.length = 0
    handleWebSocket.open(second)
    expect(second.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'background_task_stop_failed',
      taskId: 'agent-task-finalization-disconnect',
      message: 'Agent stopped, but its terminal state could not be saved',
    })
  })

  it('keeps a failed remote archive retryable after disconnected CLI cleanup', async () => {
    const sessionId = `stop-agent-archive-reconnect-${crypto.randomUUID()}`
    const first = makeClientSocket(sessionId)
    const second = makeClientSocket(sessionId)
    let cliRunning = true
    let outputCallback: ((cliMsg: any) => void) | null = null
    let nextTimerId = 1
    const setTimeoutSpy = spyOn(globalThis, 'setTimeout').mockImplementation(
      () => nextTimerId++ as any,
    )
    spyOn(conversationService, 'hasSession').mockImplementation(() => cliRunning)
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {
      cliRunning = false
    })
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallback = callback
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(conversationService, 'requestControl').mockResolvedValue({})
    const archiveRemoteSession = spyOn(teleportApi, 'archiveRemoteSession')
      .mockRejectedValueOnce(new Error('remote archive unavailable'))
      .mockResolvedValue()
    const append = spyOn(sessionService, 'appendSessionTaskNotification').mockResolvedValue()
    spyOn(console, 'warn').mockImplementation(() => {})
    __setDisconnectGraceMsForTests(1_234)

    handleWebSocket.open(first)
    outputCallback?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'remote-agent-archive-reconnect',
      tool_use_id: 'remote-agent-archive-reconnect-tool',
      description: 'Retry remote archive after reconnect',
      task_type: 'remote_agent',
      remote_session_id: 'remote-session-archive-reconnect',
    })
    handleWebSocket.message(first, JSON.stringify({ type: 'stop_generation' }))
    await flushMicrotasks()

    expect(first.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'background_task_stop_failed',
      taskId: 'remote-agent-archive-reconnect',
      message: 'remote archive unavailable',
    })

    handleWebSocket.close(first, 1006, 'renderer closed after archive failure')
    const expireDisconnectGrace = setTimeoutSpy.mock.calls.find((call) => call[1] === 1_234)?.[0] as
      | (() => void)
      | undefined
    expect(expireDisconnectGrace).toBeTypeOf('function')
    expireDisconnectGrace?.()
    expect(stopSession).toHaveBeenCalledWith(sessionId)

    handleWebSocket.open(second)
    expect(second.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'background_task_stop_failed',
      taskId: 'remote-agent-archive-reconnect',
      message: 'remote archive unavailable',
    })

    second.sent.length = 0
    handleWebSocket.message(second, JSON.stringify({ type: 'stop_generation' }))
    await flushMicrotasks()

    expect(archiveRemoteSession).toHaveBeenNthCalledWith(
      2,
      'remote-session-archive-reconnect',
      { timeoutMs: 1_500 },
    )
    expect(append).toHaveBeenCalledWith(sessionId, expect.objectContaining({
      taskId: 'remote-agent-archive-reconnect',
      status: 'stopped',
    }))
    expect(second.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'system_notification',
      subtype: 'task_notification',
      data: expect.objectContaining({
        task_id: 'remote-agent-archive-reconnect',
        status: 'stopped',
      }),
    })
  })

  it('closes stopped Agent activity when the CLI exit result arrives after Stop', async () => {
    const sessionId = `stop-agent-runtime-exit-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    let cliRunning = true
    let outputCallback: ((cliMsg: any) => void) | null = null
    spyOn(conversationService, 'hasSession').mockImplementation(() => cliRunning)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallback = callback
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(conversationService, 'requestControl').mockImplementation(
      () => new Promise<Record<string, unknown>>(() => {}),
    )
    const append = spyOn(sessionService, 'appendSessionTaskNotification').mockResolvedValue()
    const archiveRemoteSession = spyOn(teleportApi, 'archiveRemoteSession').mockResolvedValue()

    handleWebSocket.open(ws)
    outputCallback?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'agent-task-runtime-exit',
      tool_use_id: 'agent-tool-runtime-exit',
      description: 'Review provider failures',
      task_type: 'remote_agent',
      remote_session_id: 'remote-session-runtime-exit',
    })
    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    cliRunning = false
    outputCallback?.({
      type: 'result',
      subtype: 'error',
      is_error: true,
      result: 'CLI process exited unexpectedly (code 1): provider failed',
      usage: { input_tokens: 0, output_tokens: 0 },
    })
    await flushMicrotasks()

    expect(append).toHaveBeenCalledWith(sessionId, expect.objectContaining({
      taskId: 'agent-task-runtime-exit',
      toolUseId: 'agent-tool-runtime-exit',
      status: 'stopped',
    }))
    expect(archiveRemoteSession).toHaveBeenCalledWith(
      'remote-session-runtime-exit',
      { timeoutMs: 1_500 },
    )
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'system_notification',
      subtype: 'task_notification',
      data: expect.objectContaining({
        task_id: 'agent-task-runtime-exit',
        tool_use_id: 'agent-tool-runtime-exit',
        status: 'stopped',
      }),
    })
  })

  it('automatically retries a confirmed local stop until remote archive succeeds', async () => {
    const sessionId = `stop-agent-archive-failed-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    let outputCallback: ((cliMsg: any) => void) | null = null
    const setTimeoutSpy = spyOn(globalThis, 'setTimeout').mockImplementation(() => 1 as any)
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallback = callback
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    const requestControl = spyOn(conversationService, 'requestControl').mockImplementation(
      async () => {
        outputCallback?.({
          type: 'system',
          subtype: 'task_notification',
          task_id: 'remote-agent-archive-failed',
          tool_use_id: 'remote-agent-archive-failed-tool',
          task_type: 'remote_agent',
          status: 'stopped',
        })
        return {}
      },
    )
    const archiveRemoteSession = spyOn(teleportApi, 'archiveRemoteSession')
      .mockRejectedValueOnce(new Error('archive request timed out'))
      .mockResolvedValue()
    const append = spyOn(sessionService, 'appendSessionTaskNotification').mockResolvedValue()
    spyOn(console, 'warn').mockImplementation(() => {})

    handleWebSocket.open(ws)
    outputCallback?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'remote-agent-archive-failed',
      tool_use_id: 'remote-agent-archive-failed-tool',
      description: 'Remote review with failed archive',
      task_type: 'remote_agent',
      remote_session_id: 'remote-session-archive-failed',
    })
    ws.sent.length = 0

    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    await flushMicrotasks()

    expect(requestControl).toHaveBeenCalledWith(sessionId, {
      subtype: 'stop_task',
      task_id: 'remote-agent-archive-failed',
    }, 3_000)
    expect(append).not.toHaveBeenCalled()
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'background_task_stop_failed',
      taskId: 'remote-agent-archive-failed',
      message: 'archive request timed out',
    })
    expect(ws.sent.map((payload) => JSON.parse(payload))).not.toContainEqual({
      type: 'system_notification',
      subtype: 'task_notification',
      data: expect.objectContaining({
        task_id: 'remote-agent-archive-failed',
        status: 'stopped',
      }),
    })
    const expireForceKill = setTimeoutSpy.mock.calls[0]?.[0] as (() => void) | undefined
    expireForceKill?.()
    expect(stopSession).not.toHaveBeenCalled()

    const retryFinalization = setTimeoutSpy.mock.calls.find((call) => call[1] === 250)?.[0] as
      | (() => void)
      | undefined
    expect(retryFinalization).toBeTypeOf('function')
    retryFinalization?.()
    await flushMicrotasks()

    expect(requestControl).toHaveBeenCalledTimes(1)
    expect(archiveRemoteSession).toHaveBeenCalledTimes(2)
    expect(append).toHaveBeenCalledWith(sessionId, expect.objectContaining({
      taskId: 'remote-agent-archive-failed',
      status: 'stopped',
    }))
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'system_notification',
      subtype: 'task_notification',
      data: expect.objectContaining({
        task_id: 'remote-agent-archive-failed',
        status: 'stopped',
      }),
    })
  })

  it('routes an asynchronous Agent stop failure away from a disconnected socket', async () => {
    const sessionId = `stop-agent-replacement-client-${crypto.randomUUID()}`
    const first = makeClientSocket(sessionId)
    const second = makeClientSocket(sessionId)
    const outputCallbacks: Array<(cliMsg: any) => void> = []
    let rejectArchive: ((reason?: unknown) => void) | undefined
    spyOn(globalThis, 'setTimeout').mockImplementation(() => 1 as any)
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.push(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(conversationService, 'requestControl').mockResolvedValue({})
    spyOn(teleportApi, 'archiveRemoteSession').mockImplementation(
      () => new Promise<void>((_resolve, reject) => {
        rejectArchive = reject
      }),
    )
    spyOn(console, 'warn').mockImplementation(() => {})

    handleWebSocket.open(first)
    outputCallbacks[0]?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'agent-task-replacement-client',
      tool_use_id: 'agent-tool-replacement-client',
      description: 'Stop across a renderer reconnect',
      task_type: 'remote_agent',
      remote_session_id: 'remote-session-replacement-client',
    })
    handleWebSocket.message(first, JSON.stringify({ type: 'stop_generation' }))
    await flushMicrotasks()

    handleWebSocket.close(first, 1006, 'renderer restarting during stop')
    handleWebSocket.open(second)
    first.sent.length = 0
    second.sent.length = 0

    rejectArchive?.(new Error('archive confirmation unavailable'))
    await flushMicrotasks()

    expect(first.sent).toHaveLength(0)
    expect(second.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'background_task_stop_failed',
      taskId: 'agent-task-replacement-client',
      message: 'archive confirmation unavailable',
    })
  })

  it('broadcasts a shared Agent stop failure to every requesting renderer', async () => {
    const sessionId = `stop-agent-concurrent-clients-${crypto.randomUUID()}`
    const first = makeClientSocket(sessionId)
    const second = makeClientSocket(sessionId)
    const outputCallbacks: Array<(cliMsg: any) => void> = []
    let rejectArchive: ((reason?: unknown) => void) | undefined
    spyOn(globalThis, 'setTimeout').mockImplementation(() => 1 as any)
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.push(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(conversationService, 'requestControl').mockResolvedValue({})
    spyOn(teleportApi, 'archiveRemoteSession').mockImplementation(
      () => new Promise<void>((_resolve, reject) => {
        rejectArchive = reject
      }),
    )
    spyOn(console, 'warn').mockImplementation(() => {})

    handleWebSocket.open(first)
    handleWebSocket.open(second)
    outputCallbacks[0]?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'agent-task-concurrent-clients',
      tool_use_id: 'agent-tool-concurrent-clients',
      description: 'Stop from two renderers',
      task_type: 'remote_agent',
      remote_session_id: 'remote-session-concurrent-clients',
    })
    first.sent.length = 0
    second.sent.length = 0

    handleWebSocket.message(first, JSON.stringify({ type: 'stop_generation' }))
    handleWebSocket.message(second, JSON.stringify({ type: 'stop_generation' }))
    rejectArchive?.(new Error('shared archive confirmation failed'))
    await flushMicrotasks()

    const failure = {
      type: 'background_task_stop_failed',
      taskId: 'agent-task-concurrent-clients',
      message: 'shared archive confirmation failed',
    }
    expect(first.sent.map((payload) => JSON.parse(payload))).toContainEqual(failure)
    expect(second.sent.map((payload) => JSON.parse(payload))).toContainEqual(failure)
  })

  it('clears the transcript without waiting for independent strict remote Agent archival', async () => {
    const sessionId = `stop-agent-clear-generation-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    let outputCallback: ((cliMsg: any) => void) | null = null
    let resolveArchive: (() => void) | undefined
    spyOn(globalThis, 'setTimeout').mockImplementation(() => 1 as any)
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('/tmp/agent-clear-generation')
    spyOn(conversationService, 'getSessionPermissionMode').mockReturnValue('default')
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    spyOn(conversationService, 'clearOutputCallbacks').mockImplementation(() => {})
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallback = callback
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    const archiveRemoteSession = spyOn(teleportApi, 'archiveRemoteSession').mockImplementation(
      () => new Promise<void>((resolve) => {
        resolveArchive = resolve
      }),
    )
    const append = spyOn(sessionService, 'appendSessionTaskNotification').mockResolvedValue()
    const clearTranscript = spyOn(sessionService, 'clearSessionTranscript').mockResolvedValue()

    handleWebSocket.open(ws)
    outputCallback?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'remote-agent-clear-generation',
      tool_use_id: 'remote-agent-clear-generation-tool',
      description: 'Finalize before replacing the CLI generation',
      task_type: 'remote_agent',
      remote_session_id: 'remote-session-clear-generation',
    })

    handleWebSocket.message(ws, JSON.stringify({ type: 'user_message', content: '/clear' }))
    await flushMicrotasks()
    expect(stopSession).toHaveBeenCalledWith(sessionId)
    expect(clearTranscript).toHaveBeenCalledWith(
      sessionId,
      '/tmp/agent-clear-generation',
      'default',
    )
    expect(archiveRemoteSession).toHaveBeenCalledWith(
      'remote-session-clear-generation',
      { timeoutMs: 1_500 },
    )

    resolveArchive?.()
    await flushMicrotasks()

    expect(append).not.toHaveBeenCalled()
    expect(ws.sent.map((payload) => JSON.parse(payload))).not.toContainEqual(
      expect.objectContaining({
        type: 'system_notification',
        subtype: 'task_notification',
      }),
    )
  })

  it('does not forward an old terminal event after transcript clear commits', async () => {
    const sessionId = `clear-terminal-forward-race-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    let outputCallback: ((cliMsg: any) => void) | null = null
    let resolveAppend!: () => void
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('/tmp/clear-terminal-forward-race')
    spyOn(conversationService, 'getSessionPermissionMode').mockReturnValue('default')
    spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    spyOn(conversationService, 'clearOutputCallbacks').mockImplementation(() => {})
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallback = callback
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(sessionService, 'clearSessionTranscript').mockResolvedValue()
    spyOn(sessionService, 'appendSessionTaskNotification').mockImplementation(
      () => new Promise<void>((resolve) => {
        resolveAppend = resolve
      }),
    )

    handleWebSocket.open(ws)
    outputCallback?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'agent-terminal-before-clear',
      tool_use_id: 'agent-terminal-before-clear-tool',
      task_type: 'local_agent',
      description: 'Terminal persistence overlaps clear',
    })
    ws.sent.length = 0
    outputCallback?.({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'agent-terminal-before-clear',
      tool_use_id: 'agent-terminal-before-clear-tool',
      task_type: 'local_agent',
      status: 'completed',
      summary: 'Old generation completed',
    })

    handleWebSocket.message(ws, JSON.stringify({
      type: 'user_message',
      content: '/clear',
    }))
    await flushMicrotasks(30)
    resolveAppend()
    await flushMicrotasks(30)

    const sent = ws.sent.map((payload) => JSON.parse(payload))
    expect(sent).toContainEqual({
      type: 'system_notification',
      subtype: 'session_cleared',
      message: 'Conversation cleared',
    })
    expect(sent).not.toContainEqual(expect.objectContaining({
      type: 'system_notification',
      subtype: 'task_notification',
    }))
  })

  it('retries remote Agent archival independently while clearing the session', async () => {
    const sessionId = `stop-agent-clear-retry-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    let outputCallback: ((cliMsg: any) => void) | null = null
    spyOn(globalThis, 'setTimeout').mockImplementation((callback) => {
      queueMicrotask(() => (callback as () => void)())
      return 1 as any
    })
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('/tmp/agent-clear-retry')
    spyOn(conversationService, 'getSessionPermissionMode').mockReturnValue('default')
    spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    spyOn(conversationService, 'clearOutputCallbacks').mockImplementation(() => {})
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallback = callback
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    const archiveRemoteSession = spyOn(teleportApi, 'archiveRemoteSession')
      .mockRejectedValueOnce(new Error('temporary archive failure'))
      .mockResolvedValue()
    const append = spyOn(sessionService, 'appendSessionTaskNotification').mockResolvedValue()
    const clearTranscript = spyOn(sessionService, 'clearSessionTranscript').mockResolvedValue()

    handleWebSocket.open(ws)
    outputCallback?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'remote-agent-clear-retry',
      tool_use_id: 'remote-agent-clear-retry-tool',
      description: 'Retry archival after clear tears down runtime state',
      task_type: 'remote_agent',
      remote_session_id: 'remote-session-clear-retry',
    })

    handleWebSocket.message(ws, JSON.stringify({ type: 'user_message', content: '/clear' }))
    await flushMicrotasks(30)

    expect(archiveRemoteSession).toHaveBeenCalledTimes(2)
    expect(archiveRemoteSession).toHaveBeenNthCalledWith(
      2,
      'remote-session-clear-retry',
      { timeoutMs: 1_500 },
    )
    expect(clearTranscript).toHaveBeenCalledWith(
      sessionId,
      '/tmp/agent-clear-retry',
      'default',
    )
    expect(append).not.toHaveBeenCalled()
    expect(ws.sent.map((payload) => JSON.parse(payload))).not.toContainEqual(
      expect.objectContaining({ code: 'AGENT_STOP_UNCONFIRMED' }),
    )
  })

  it('reports a late clear archival failure without emitting a turn-terminal error', async () => {
    const sessionId = `stop-agent-clear-warning-${crypto.randomUUID()}`
    const first = makeClientSocket(sessionId)
    const second = makeClientSocket(sessionId)
    let outputCallback: ((cliMsg: any) => void) | null = null
    const archiveRejectors: Array<(reason?: unknown) => void> = []
    spyOn(globalThis, 'setTimeout').mockImplementation((callback) => {
      queueMicrotask(() => (callback as () => void)())
      return 1 as any
    })
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('/tmp/agent-clear-warning')
    spyOn(conversationService, 'getSessionPermissionMode').mockReturnValue('default')
    spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    spyOn(conversationService, 'clearOutputCallbacks').mockImplementation(() => {})
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallback = callback
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Existing title')
    spyOn(sessionService, 'clearSessionTranscript').mockResolvedValue()
    const sendMessage = spyOn(conversationService, 'sendMessage').mockResolvedValue(true)
    spyOn(teleportApi, 'archiveRemoteSession').mockImplementation(
      () => new Promise<void>((_resolve, reject) => {
        archiveRejectors.push(reject)
      }),
    )
    spyOn(console, 'warn').mockImplementation(() => {})

    handleWebSocket.open(first)
    handleWebSocket.open(second)
    outputCallback?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'remote-agent-clear-warning',
      tool_use_id: 'remote-agent-clear-warning-tool',
      task_type: 'remote_agent',
      remote_session_id: 'remote-session-clear-warning',
      description: 'Archive after transcript clear',
    })
    handleWebSocket.message(first, JSON.stringify({
      type: 'user_message',
      content: '/clear',
    }))
    await flushMicrotasks(30)

    handleWebSocket.message(second, JSON.stringify({
      type: 'user_message',
      content: 'New turn after clear',
    }))
    await flushMicrotasks(30)
    expect(sendMessage).toHaveBeenCalledWith(
      sessionId,
      'New turn after clear',
      undefined,
      expect.objectContaining({
        canSend: expect.any(Function),
        messageUuid: expect.any(String),
        onCommitted: expect.any(Function),
      }),
    )

    for (let attempt = 0; attempt < 3; attempt++) {
      await flushMicrotasks(10)
      archiveRejectors[attempt]?.(new Error(`archive failure ${attempt + 1}`))
    }
    await flushMicrotasks(40)

    for (const client of [first, second]) {
      const sent = client.sent.map((payload) => JSON.parse(payload))
      expect(sent).toContainEqual({
        type: 'background_task_stop_failed',
        taskId: 'remote-agent-clear-warning',
        message: 'Conversation cleared, but one or more background Agents could not be fully stopped.',
      })
      expect(sent).not.toContainEqual(expect.objectContaining({
        type: 'error',
        code: 'AGENT_STOP_UNCONFIRMED',
      }))
    }
  })

  it('drains a user admission already waiting on CLI startup before clear commits', async () => {
    const sessionId = `clear-pending-startup-${crypto.randomUUID()}`
    const first = makeClientSocket(sessionId)
    const second = makeClientSocket(sessionId)
    let resolveStartup!: () => void
    let runtimeReady = false
    const pendingStartup = new Promise<void>((resolve) => {
      resolveStartup = () => {
        runtimeReady = true
        resolve()
      }
    })
    __registerPendingSessionStartupForTests(sessionId, pendingStartup)
    spyOn(conversationService, 'hasSession').mockImplementation(() => runtimeReady)
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('/tmp/clear-pending-startup')
    spyOn(conversationService, 'getSessionPermissionMode').mockReturnValue('default')
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    spyOn(conversationService, 'clearOutputCallbacks').mockImplementation(() => {})
    spyOn(conversationService, 'onOutput').mockImplementation(() => {})
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Existing title')
    const clearTranscript = spyOn(sessionService, 'clearSessionTranscript').mockResolvedValue()
    const sendMessage = spyOn(conversationService, 'sendMessage').mockResolvedValue(true)

    handleWebSocket.open(first)
    handleWebSocket.open(second)
    handleWebSocket.message(first, JSON.stringify({
      type: 'user_message',
      content: 'This admission is waiting for startup',
    }))
    await flushMicrotasks(20)

    handleWebSocket.message(second, JSON.stringify({
      type: 'user_message',
      content: '/clear',
    }))
    await flushMicrotasks(20)
    expect(clearTranscript).not.toHaveBeenCalled()
    expect(sendMessage).not.toHaveBeenCalled()

    resolveStartup()
    await flushMicrotasks(40)

    expect(stopSession).toHaveBeenCalledWith(sessionId)
    expect(clearTranscript).toHaveBeenCalledWith(
      sessionId,
      '/tmp/clear-pending-startup',
      undefined,
    )
    expect(sendMessage).not.toHaveBeenCalled()
    for (const client of [first, second]) {
      expect(client.sent.map((payload) => JSON.parse(payload))).toContainEqual({
        type: 'system_notification',
        subtype: 'session_cleared',
        message: 'Conversation cleared',
      })
    }
  })

  it('does not cancel a new turn that queued behind an already-admitted clear', async () => {
    const sessionId = `clear-queued-replacement-${crypto.randomUUID()}`
    const first = makeClientSocket(sessionId)
    const second = makeClientSocket(sessionId)
    let releaseEarlierTransition!: () => void
    const earlierTransition = new Promise<void>((resolve) => {
      releaseEarlierTransition = resolve
    })
    void __enqueueRuntimeTransitionForTests(sessionId, earlierTransition)
    const order: string[] = []
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('/tmp/clear-queued-replacement')
    spyOn(conversationService, 'getSessionPermissionMode').mockReturnValue('default')
    spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    spyOn(conversationService, 'clearOutputCallbacks').mockImplementation(() => {})
    spyOn(conversationService, 'onOutput').mockImplementation(() => {})
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Existing title')
    spyOn(sessionService, 'clearSessionTranscript').mockImplementation(async () => {
      order.push('clear')
    })
    const sendMessage = spyOn(conversationService, 'sendMessage').mockImplementation(async () => {
      order.push('send')
      return true
    })

    handleWebSocket.open(first)
    handleWebSocket.open(second)
    handleWebSocket.message(first, JSON.stringify({
      type: 'user_message',
      content: '/clear',
    }))
    handleWebSocket.message(second, JSON.stringify({
      type: 'user_message',
      content: 'Run after the queued clear',
    }))
    await flushMicrotasks(20)
    expect(sendMessage).not.toHaveBeenCalled()

    releaseEarlierTransition()
    await flushMicrotasks(60)

    expect(order).toEqual(['clear', 'send'])
    expect(sendMessage).toHaveBeenCalledWith(
      sessionId,
      'Run after the queued clear',
      undefined,
      expect.objectContaining({
        canSend: expect.any(Function),
        messageUuid: expect.any(String),
        onCommitted: expect.any(Function),
      }),
    )
  })

  it('serializes a new turn behind transcript clear without waiting for remote archival', async () => {
    const sessionId = `stop-agent-clear-barrier-${crypto.randomUUID()}`
    const first = makeClientSocket(sessionId)
    const second = makeClientSocket(sessionId)
    let outputCallback: ((cliMsg: any) => void) | null = null
    let resolveClear!: () => void
    let resolveArchive!: () => void
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('/tmp/agent-clear-barrier')
    spyOn(conversationService, 'getSessionPermissionMode').mockReturnValue('default')
    spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    spyOn(conversationService, 'clearOutputCallbacks').mockImplementation(() => {})
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallback = callback
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    const getCustomTitle = spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Existing title')
    const sendMessage = spyOn(conversationService, 'sendMessage').mockResolvedValue(true)
    spyOn(sessionService, 'clearSessionTranscript').mockImplementation(
      () => new Promise<void>((resolve) => {
        resolveClear = resolve
      }),
    )
    spyOn(teleportApi, 'archiveRemoteSession').mockImplementation(
      () => new Promise<void>((resolve) => {
        resolveArchive = resolve
      }),
    )

    handleWebSocket.open(first)
    handleWebSocket.open(second)
    await flushMicrotasks()
    getCustomTitle.mockClear()
    outputCallback?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'remote-agent-clear-barrier',
      tool_use_id: 'remote-agent-clear-barrier-tool',
      task_type: 'remote_agent',
      remote_session_id: 'remote-session-clear-barrier',
      description: 'Archive independently of the clear barrier',
    })
    handleWebSocket.message(first, JSON.stringify({ type: 'user_message', content: '/clear' }))
    await flushMicrotasks()

    handleWebSocket.message(second, JSON.stringify({
      type: 'user_message',
      content: 'Start only after clear commits',
    }))
    await flushMicrotasks()
    expect(getCustomTitle).not.toHaveBeenCalled()
    expect(sendMessage).not.toHaveBeenCalled()

    resolveClear()
    await flushMicrotasks(30)

    for (const client of [first, second]) {
      expect(client.sent.map((payload) => JSON.parse(payload))).toContainEqual({
        type: 'system_notification',
        subtype: 'session_cleared',
        message: 'Conversation cleared',
      })
    }
    expect(getCustomTitle).toHaveBeenCalledWith(sessionId)
    expect(sendMessage).toHaveBeenCalledWith(
      sessionId,
      'Start only after clear commits',
      undefined,
      expect.objectContaining({
        canSend: expect.any(Function),
        messageUuid: expect.any(String),
        onCommitted: expect.any(Function),
      }),
    )
    resolveArchive()
    await flushMicrotasks()
  })

  it('persists stopped Agent bookends when transcript clear fails', async () => {
    const sessionId = `stop-agent-clear-failed-${crypto.randomUUID()}`
    const first = makeClientSocket(sessionId)
    const second = makeClientSocket(sessionId)
    let outputCallback: ((cliMsg: any) => void) | null = null
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('/tmp/agent-clear-failed')
    spyOn(conversationService, 'getSessionPermissionMode').mockReturnValue('default')
    spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    spyOn(conversationService, 'clearOutputCallbacks').mockImplementation(() => {})
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallback = callback
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(sessionService, 'clearSessionTranscript').mockRejectedValue(
      new Error('transcript replacement failed'),
    )
    const append = spyOn(sessionService, 'appendSessionTaskNotification').mockResolvedValue()

    handleWebSocket.open(first)
    handleWebSocket.open(second)
    outputCallback?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'local-agent-clear-failed',
      tool_use_id: 'local-agent-clear-failed-tool',
      task_type: 'local_agent',
      description: 'Retain a terminal state after clear fails',
    })
    outputCallback?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'bash-clear-failed',
      tool_use_id: 'bash-clear-failed-tool',
      task_type: 'local_bash',
      description: 'Shell work in the runtime whose clear fails',
    })
    handleWebSocket.message(first, JSON.stringify({ type: 'user_message', content: '/clear' }))
    await flushMicrotasks(30)

    for (const client of [first, second]) {
      expect(client.sent.map((payload) => JSON.parse(payload))).toContainEqual({
        type: 'error',
        message: 'transcript replacement failed',
        code: 'SESSION_CLEAR_FAILED',
      })
      expect(client.sent.map((payload) => JSON.parse(payload))).toContainEqual({
        type: 'status',
        state: 'idle',
      })
    }
    expect(append).toHaveBeenCalledWith(sessionId, expect.objectContaining({
      taskId: 'local-agent-clear-failed',
      status: 'stopped',
    }))
    expect(first.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'system_notification',
      subtype: 'task_notification',
      data: expect.objectContaining({
        task_id: 'local-agent-clear-failed',
        status: 'stopped',
      }),
    })
    expect(append).toHaveBeenCalledWith(sessionId, expect.objectContaining({
      taskId: 'bash-clear-failed',
      toolUseId: 'bash-clear-failed-tool',
      status: 'failed',
    }))
    expect(first.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'system_notification',
      subtype: 'task_notification',
      data: expect.objectContaining({
        task_id: 'bash-clear-failed',
        status: 'failed',
      }),
    })
  })

  it('keeps an archived remote Agent stopped when its local control response is lost', async () => {
    const sessionId = `stop-agent-archive-control-race-${crypto.randomUUID()}`
    const first = makeClientSocket(sessionId)
    const second = makeClientSocket(sessionId)
    const outputCallbacks: Array<(cliMsg: any) => void> = []
    let rejectControl: ((reason?: unknown) => void) | undefined
    spyOn(globalThis, 'setTimeout').mockImplementation(() => 1 as any)
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.push(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    const requestControl = spyOn(conversationService, 'requestControl').mockImplementation(
      () => new Promise<Record<string, unknown>>((_resolve, reject) => {
        rejectControl = reject
      }),
    )
    const archiveRemoteSession = spyOn(teleportApi, 'archiveRemoteSession').mockResolvedValue()
    const append = spyOn(sessionService, 'appendSessionTaskNotification').mockResolvedValue()

    handleWebSocket.open(first)
    handleWebSocket.open(second)
    const taskStarted = {
      type: 'system',
      subtype: 'task_started',
      task_id: 'remote-agent-control-race',
      tool_use_id: 'remote-agent-control-race-tool',
      description: 'Remote review with a lost control response',
      task_type: 'remote_agent',
      remote_session_id: 'remote-session-control-race',
    }
    for (const callback of outputCallbacks) callback(taskStarted)
    first.sent.length = 0
    second.sent.length = 0

    handleWebSocket.message(second, JSON.stringify({ type: 'stop_generation' }))
    await flushMicrotasks()

    const cliCompletedAfterArchive = {
      type: 'system',
      subtype: 'task_notification',
      task_id: 'remote-agent-control-race',
      tool_use_id: 'remote-agent-control-race-tool',
      task_type: 'remote_agent',
      status: 'completed',
      summary: 'Remote task completed successfully',
    }
    for (const callback of outputCallbacks) callback(cliCompletedAfterArchive)
    await flushMicrotasks()
    rejectControl?.(new Error('Control response was lost'))
    await flushMicrotasks()

    // Every callback observes the same late CLI event. Repeat it after the
    // synthetic bookend to prove the session tombstone suppresses all observers.
    for (const callback of outputCallbacks) callback(cliCompletedAfterArchive)
    const lateProgressAfterStop = {
      type: 'system',
      subtype: 'task_progress',
      task_id: 'remote-agent-control-race',
      tool_use_id: 'remote-agent-control-race-tool',
      task_type: 'remote_agent',
      description: 'Remote review with a lost control response',
      summary: 'A stale poll still reported progress',
    }
    for (const callback of outputCallbacks) callback(lateProgressAfterStop)
    await flushMicrotasks()

    expect(requestControl.mock.calls).toEqual([
      [sessionId, { subtype: 'stop_task', task_id: 'remote-agent-control-race' }, 3_000],
    ])
    expect(archiveRemoteSession).toHaveBeenCalledTimes(1)
    expect(append).toHaveBeenCalledTimes(1)
    expect(append).toHaveBeenCalledWith(sessionId, expect.objectContaining({
      taskId: 'remote-agent-control-race',
      status: 'stopped',
    }))
    for (const ws of [first, second]) {
      const terminalStatuses = ws.sent
        .map((payload) => JSON.parse(payload))
        .filter((payload) =>
          payload.type === 'system_notification' &&
          payload.subtype === 'task_notification' &&
          payload.data?.task_id === 'remote-agent-control-race',
        )
        .map((payload) => payload.data.status)
      expect(terminalStatuses).toEqual(['stopped'])
      expect(ws.sent.map((payload) => JSON.parse(payload))).not.toContainEqual({
        type: 'system_notification',
        subtype: 'task_progress',
        data: expect.objectContaining({ task_id: 'remote-agent-control-race' }),
      })
    }
  })

  it('stops a late Agent exactly once after the interrupted result closes the foreground turn', async () => {
    const sessionId = `stop-agent-late-start-${crypto.randomUUID()}`
    const first = makeClientSocket(sessionId)
    const second = makeClientSocket(sessionId)
    const outputCallbacks: Array<(cliMsg: any) => void> = []
    let cliRunning = true
    spyOn(conversationService, 'hasSession').mockImplementation(() => cliRunning)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.push(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    const requestControl = spyOn(conversationService, 'requestControl').mockImplementation(
      async () => {
        cliRunning = false
        throw new Error('CLI session is not running')
      },
    )
    spyOn(sessionService, 'appendSessionTaskNotification').mockResolvedValue()
    const archiveRemoteSession = spyOn(teleportApi, 'archiveRemoteSession').mockResolvedValue()

    handleWebSocket.open(first)
    handleWebSocket.open(second)
    handleWebSocket.message(first, JSON.stringify({ type: 'stop_generation' }))
    for (const callback of outputCallbacks) {
      callback({
        type: 'result',
        subtype: 'error',
        is_error: true,
        result: 'Interrupted',
        usage: { input_tokens: 0, output_tokens: 0 },
      })
    }
    first.sent.length = 0
    second.sent.length = 0

    const lateAgent = {
      type: 'system',
      subtype: 'task_started',
      task_id: 'late-agent-task',
      tool_use_id: 'late-agent-tool',
      description: 'Late detached review',
      task_type: 'remote_agent',
      remote_session_id: 'remote-session-late-agent',
    }
    for (const callback of outputCallbacks) callback(lateAgent)
    await flushMicrotasks()

    expect(requestControl.mock.calls).toEqual([
      [sessionId, { subtype: 'stop_task', task_id: 'late-agent-task' }, 3_000],
    ])
    expect(archiveRemoteSession).toHaveBeenCalledWith(
      'remote-session-late-agent',
      { timeoutMs: 1_500 },
    )
    for (const ws of [first, second]) {
      const sent = ws.sent.map((payload) => JSON.parse(payload))
      expect(sent).not.toContainEqual({
        type: 'status',
        state: 'tool_executing',
        verb: 'Late detached review',
      })
      expect(sent).toContainEqual({
        type: 'system_notification',
        subtype: 'task_notification',
        data: expect.objectContaining({
          task_id: 'late-agent-task',
          tool_use_id: 'late-agent-tool',
          status: 'stopped',
        }),
      })
      expect(sent).not.toContainEqual(
        expect.objectContaining({ type: 'background_task_stop_failed' }),
      )
    }

    const lateBash = {
      type: 'system',
      subtype: 'task_started',
      task_id: 'late-bash-task',
      tool_use_id: 'late-bash-tool',
      description: 'Late shell task',
      task_type: 'local_bash',
    }
    for (const callback of outputCallbacks) callback(lateBash)
    await Promise.resolve()

    expect(requestControl).toHaveBeenCalledTimes(1)
  })

  it('force-stops and closes a late Agent when task-scoped control fails', async () => {
    const sessionId = `stop-agent-late-failure-${crypto.randomUUID()}`
    const first = makeClientSocket(sessionId)
    const second = makeClientSocket(sessionId)
    const outputCallbacks: Array<(cliMsg: any) => void> = []
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.push(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    const requestControl = spyOn(conversationService, 'requestControl').mockRejectedValue(
      new Error('Late Agent stop failed'),
    )
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    spyOn(sessionService, 'appendSessionTaskNotification').mockResolvedValue()

    handleWebSocket.open(first)
    handleWebSocket.open(second)
    handleWebSocket.message(second, JSON.stringify({ type: 'stop_generation' }))
    first.sent.length = 0
    second.sent.length = 0

    const lateAgent = {
      type: 'system',
      subtype: 'task_started',
      task_id: 'late-agent-failure-task',
      tool_use_id: 'late-agent-failure-tool',
      description: 'Late detached review',
      task_type: 'local_agent',
    }
    for (const callback of outputCallbacks) callback(lateAgent)
    await flushMicrotasks()

    expect(requestControl.mock.calls).toEqual([
      [sessionId, { subtype: 'stop_task', task_id: 'late-agent-failure-task' }, 3_000],
    ])
    expect(stopSession).toHaveBeenCalledWith(sessionId)
    for (const ws of [first, second]) {
      expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
        type: 'system_notification',
        subtype: 'task_notification',
        data: expect.objectContaining({
          task_id: 'late-agent-failure-task',
          status: 'stopped',
        }),
      })
    }
  })

  it('forwards fast_mode_status CLI system events to desktop clients as system_notification', async () => {
    const sessionId = `fast-mode-status-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    let outputCallback: ((cliMsg: any) => void) | null = null
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallback = callback
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})

    handleWebSocket.open(ws)
    expect(outputCallback).not.toBeNull()

    outputCallback!({
      type: 'system',
      subtype: 'fast_mode_status',
      fast_mode_state: 'off',
      reason: 'org_disabled',
      message: 'Fast mode has been disabled by your organization',
    })
    await Promise.resolve()

    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'system_notification',
      subtype: 'fast_mode_status',
      message: 'Fast mode has been disabled by your organization',
      data: {
        fastModeState: 'off',
        reason: 'org_disabled',
      },
    })
  })

  it('keeps the Agent stop latch when a replacement user message is rejected', async () => {
    const sessionId = `stop-agent-invalid-message-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    let outputCallback: ((cliMsg: any) => void) | null = null
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallback = callback
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    const requestControl = spyOn(conversationService, 'requestControl').mockResolvedValue({})

    handleWebSocket.open(ws)
    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    handleWebSocket.message(ws, JSON.stringify({
      type: 'user_message',
      content: '/clear unexpected',
    }))
    await Promise.resolve()

    outputCallback?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'late-agent-after-invalid-message',
      tool_use_id: 'late-agent-after-invalid-message-tool',
      description: 'Late Agent after rejected message',
      task_type: 'local_agent',
    })
    await Promise.resolve()

    expect(requestControl).toHaveBeenCalledWith(sessionId, {
      subtype: 'stop_task',
      task_id: 'late-agent-after-invalid-message',
    }, 3_000)
  })

  it('keeps the Agent stop latch while a replacement send is pending or fails', async () => {
    const sessionId = `stop-agent-pending-message-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const outputCallbacks = new Set<(cliMsg: any) => void>()
    let resolveSend!: (sent: boolean) => void
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.add(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((_sid, callback) => {
      outputCallbacks.delete(callback)
    })
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Existing title')
    spyOn(conversationService, 'sendMessage').mockImplementation(
      () => new Promise<boolean>((resolve) => {
        resolveSend = resolve
      }),
    )
    const requestControl = spyOn(conversationService, 'requestControl').mockResolvedValue({})

    const emitAgentStart = (taskId: string) => {
      const event = {
        type: 'system',
        subtype: 'task_started',
        task_id: taskId,
        tool_use_id: `${taskId}-tool`,
        description: taskId,
        task_type: 'local_agent',
      }
      for (const callback of [...outputCallbacks]) callback(event)
    }

    handleWebSocket.open(ws)
    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    handleWebSocket.message(ws, JSON.stringify({
      type: 'user_message',
      content: '',
    }))
    await flushMicrotasks()

    emitAgentStart('agent-while-send-pending')
    await flushMicrotasks()
    expect(requestControl).toHaveBeenCalledWith(sessionId, {
      subtype: 'stop_task',
      task_id: 'agent-while-send-pending',
    }, 3_000)

    resolveSend(false)
    await flushMicrotasks()
    emitAgentStart('agent-after-send-failed')
    await flushMicrotasks()
    expect(requestControl).toHaveBeenCalledWith(sessionId, {
      subtype: 'stop_task',
      task_id: 'agent-after-send-failed',
    }, 3_000)
  })

  it('cancels the same pending user admission when Stop arrives before CLI startup', async () => {
    const sessionId = `stop-pending-admission-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    let resolveTitle!: (title: string | null) => void
    spyOn(conversationService, 'hasSession').mockReturnValue(false)
    const startSession = spyOn(conversationService, 'startSession').mockResolvedValue()
    const sendMessage = spyOn(conversationService, 'sendMessage').mockResolvedValue(true)
    spyOn(sessionService, 'getCustomTitle').mockImplementation(
      () => new Promise((resolve) => {
        resolveTitle = resolve
      }),
    )

    handleWebSocket.open(ws)
    handleWebSocket.message(ws, JSON.stringify({
      type: 'user_message',
      content: 'Do not start this turn after Stop',
    }))
    await flushMicrotasks()

    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    resolveTitle(null)
    await flushMicrotasks(30)

    expect(startSession).not.toHaveBeenCalled()
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('broadcasts foreground Stop and its force-kill fallback to every renderer', () => {
    const sessionId = `stop-multi-renderer-${crypto.randomUUID()}`
    const first = makeClientSocket(sessionId)
    const second = makeClientSocket(sessionId)
    let forceKill!: () => void
    spyOn(globalThis, 'setTimeout').mockImplementation((callback, delay) => {
      if (delay === 3_000) forceKill = callback as () => void
      return 1 as any
    })
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})

    handleWebSocket.open(first)
    handleWebSocket.open(second)
    __markActiveTurnForTests(sessionId)
    first.sent.length = 0
    second.sent.length = 0

    handleWebSocket.message(first, JSON.stringify({ type: 'stop_generation' }))

    for (const client of [first, second]) {
      expect(client.sent.map((payload) => JSON.parse(payload))).toContainEqual({
        type: 'status',
        state: 'idle',
      })
    }
    forceKill()
    expect(stopSession).toHaveBeenCalledWith(sessionId)
  })

  it('reaps a send that was still awaiting acknowledgement when Stop arrived', async () => {
    const sessionId = `stop-inflight-send-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    let resolveSend!: (sent: boolean) => void
    const timerCallbacks: Array<() => void> = []
    spyOn(globalThis, 'setTimeout').mockImplementation((callback) => {
      timerCallbacks.push(callback as () => void)
      return 1 as any
    })
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation(() => {})
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Existing title')
    spyOn(conversationService, 'sendMessage').mockImplementation(
      () => new Promise<boolean>((resolve) => {
        resolveSend = resolve
      }),
    )
    const sendInterrupt = spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})

    handleWebSocket.open(ws)
    handleWebSocket.message(ws, JSON.stringify({
      type: 'user_message',
      content: 'This send has already entered the runtime',
    }))
    await flushMicrotasks(30)

    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    expect(sendInterrupt).toHaveBeenCalledWith(sessionId, { teamPauseCause: 'user' })

    resolveSend(true)
    await flushMicrotasks(30)
    expect(stopSession).toHaveBeenCalledWith(sessionId)

    for (const callback of timerCallbacks) callback()
    expect(stopSession).toHaveBeenCalledWith(sessionId)
  })

  it('keeps the committed turn boundary callback when Stop wins the await continuation', async () => {
    const sessionId = `stop-committed-send-continuation-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const outputCallbacks = new Set<(cliMsg: any) => void>()
    let releaseSend!: () => void
    const sendContinuation = new Promise<void>((resolve) => {
      releaseSend = resolve
    })
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.add(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((_sid, callback) => {
      outputCallbacks.delete(callback)
    })
    spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Existing title')
    spyOn(conversationService, 'sendMessage').mockImplementation(
      async (_sid, _content, _attachments, options) => {
        options?.onCommitted?.()
        await sendContinuation
        return true
      },
    )

    handleWebSocket.open(ws)
    handleWebSocket.message(ws, JSON.stringify({
      type: 'user_message',
      content: 'Committed before the handler resumed',
    }))
    await flushMicrotasks(30)
    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    releaseSend()
    await flushMicrotasks(30)

    const interruptedResult = {
      type: 'result',
      subtype: 'error',
      is_error: true,
      result: 'Interrupted',
      usage: { input_tokens: 0, output_tokens: 0 },
    }
    for (const callback of [...outputCallbacks]) callback(interruptedResult)
    await flushMicrotasks()
    ws.sent.length = 0
    handleWebSocket.message(ws, JSON.stringify({ type: 'sync_state' }))

    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'session_state',
      turnState: 'idle',
      activeBackgroundTaskIds: [],
    })
  })

  it('does not let an old pending-send fallback kill a replacement admission', async () => {
    const sessionId = `stop-pending-send-replacement-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    let resolveFirstSend!: (sent: boolean) => void
    let resolveSecondSend!: (sent: boolean) => void
    let sendCount = 0
    let forceKill!: () => void
    spyOn(globalThis, 'setTimeout').mockImplementation((callback, delay) => {
      if (delay === 3_000) forceKill = callback as () => void
      return 1 as any
    })
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation(() => {})
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Existing title')
    spyOn(conversationService, 'sendMessage').mockImplementation(() => {
      sendCount++
      return new Promise<boolean>((resolve) => {
        if (sendCount === 1) resolveFirstSend = resolve
        else resolveSecondSend = resolve
      })
    })
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})

    handleWebSocket.open(ws)
    handleWebSocket.message(ws, JSON.stringify({
      type: 'user_message',
      content: 'Old turn with pending send acknowledgement',
    }))
    await flushMicrotasks(30)
    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    handleWebSocket.message(ws, JSON.stringify({
      type: 'user_message',
      content: 'Replacement turn owns the runtime now',
    }))
    await flushMicrotasks(30)

    forceKill()
    expect(stopSession).not.toHaveBeenCalled()

    resolveFirstSend(true)
    await flushMicrotasks(20)
    expect(stopSession).not.toHaveBeenCalled()

    resolveSecondSend(true)
    await flushMicrotasks(20)
    expect(stopSession).not.toHaveBeenCalled()
  })

  it('releases the Agent stop latch only after the replacement replay is attributed', async () => {
    const sessionId = `stop-agent-successful-message-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const outputCallbacks = new Set<(cliMsg: any) => void>()
    let resolveSend!: (sent: boolean) => void
    let commitSend!: () => void
    let replacementUuid = ''
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.add(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((_sid, callback) => {
      outputCallbacks.delete(callback)
    })
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Existing title')
    spyOn(conversationService, 'sendMessage').mockImplementation(
      (_sid, _content, _attachments, options) => new Promise<boolean>((resolve) => {
        replacementUuid = options?.messageUuid ?? ''
        commitSend = options?.onCommitted ?? (() => {})
        resolveSend = resolve
      }),
    )
    const requestControl = spyOn(conversationService, 'requestControl').mockResolvedValue({})

    const emitAgentStart = (taskId: string) => {
      const event = {
        type: 'system',
        subtype: 'task_started',
        task_id: taskId,
        tool_use_id: `${taskId}-tool`,
        description: taskId,
        task_type: 'local_agent',
      }
      for (const callback of [...outputCallbacks]) callback(event)
    }
    const emitReplay = (content: string, uuid: string) => {
      const event = {
        type: 'user',
        isReplay: true,
        uuid,
        message: { role: 'user', content },
      }
      for (const callback of [...outputCallbacks]) callback(event)
    }

    handleWebSocket.open(ws)
    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    handleWebSocket.message(ws, JSON.stringify({
      type: 'user_message',
      content: 'Replacement turn owns this boundary',
    }))
    await flushMicrotasks()

    emitAgentStart('agent-before-send-succeeds')
    await flushMicrotasks()
    expect(requestControl).toHaveBeenCalledTimes(1)

    commitSend()
    resolveSend(true)
    await flushMicrotasks()
    emitAgentStart('agent-after-send-ack')
    await flushMicrotasks()
    expect(requestControl).toHaveBeenCalledTimes(2)

    emitReplay('Replacement turn owns this boundary', crypto.randomUUID())
    emitAgentStart('agent-after-wrong-replay')
    await flushMicrotasks()
    expect(requestControl).toHaveBeenCalledTimes(3)

    emitReplay('Replacement turn owns this boundary', replacementUuid)
    emitAgentStart('agent-after-matching-replay')
    await flushMicrotasks()
    expect(requestControl).toHaveBeenCalledTimes(3)
  })

  it('does not attribute an interrupted result or stale replay to a replacement turn', async () => {
    const sessionId = `stop-replacement-boundary-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const outputCallbacks = new Set<(cliMsg: any) => void>()
    const sentUuids: string[] = []
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.add(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((_sid, callback) => {
      outputCallbacks.delete(callback)
    })
    spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Existing title')
    spyOn(conversationService, 'sendMessage').mockImplementation(
      async (_sid, _content, _attachments, options) => {
        sentUuids.push(options?.messageUuid ?? '')
        options?.onCommitted?.()
        return true
      },
    )
    const requestControl = spyOn(conversationService, 'requestControl').mockResolvedValue({})
    spyOn(sessionService, 'appendSessionTaskNotification').mockResolvedValue()

    const emit = (event: any) => {
      for (const callback of [...outputCallbacks]) callback(event)
    }
    const emitAgentStart = (taskId: string) => emit({
      type: 'system',
      subtype: 'task_started',
      task_id: taskId,
      tool_use_id: `${taskId}-tool`,
      description: taskId,
      task_type: 'local_agent',
    })

    handleWebSocket.open(ws)
    handleWebSocket.message(ws, JSON.stringify({
      type: 'user_message',
      content: 'Repeat this exact prompt',
    }))
    await flushMicrotasks(30)
    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    handleWebSocket.message(ws, JSON.stringify({
      type: 'user_message',
      content: 'Repeat this exact prompt',
    }))
    await flushMicrotasks(30)
    ws.sent.length = 0

    emit({
      type: 'result',
      subtype: 'error',
      is_error: true,
      result: 'Interrupted',
      usage: { input_tokens: 0, output_tokens: 0 },
    })
    emit({
      type: 'user',
      isReplay: true,
      uuid: sentUuids[0],
      message: { role: 'user', content: 'Repeat this exact prompt' },
    })
    emitAgentStart('agent-before-replacement-replay')
    await flushMicrotasks()

    const beforeReplacementReplay = ws.sent.map((payload) => JSON.parse(payload))
    expect(beforeReplacementReplay).not.toContainEqual(expect.objectContaining({ type: 'error' }))
    expect(beforeReplacementReplay).not.toContainEqual({
      type: 'message_complete',
      usage: { input_tokens: 0, output_tokens: 0 },
    })
    expect(requestControl).toHaveBeenCalledWith(sessionId, {
      subtype: 'stop_task',
      task_id: 'agent-before-replacement-replay',
    }, 3_000)

    emit({
      type: 'user',
      isReplay: true,
      uuid: sentUuids[1],
      message: { role: 'user', content: 'Repeat this exact prompt' },
    })
    emitAgentStart('agent-owned-by-replacement')
    emit({
      type: 'result',
      subtype: 'success',
      is_error: false,
      usage: { input_tokens: 1, output_tokens: 2 },
    })
    await flushMicrotasks()

    expect(requestControl).not.toHaveBeenCalledWith(sessionId, {
      subtype: 'stop_task',
      task_id: 'agent-owned-by-replacement',
    }, 3_000)
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'message_complete',
      usage: {
        input_tokens: 1,
        output_tokens: 2,
      },
    })
  })

  it('keeps consecutive Stop results ordered before a third replacement turn', async () => {
    const sessionId = `stop-replacement-consecutive-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const outputCallbacks = new Set<(cliMsg: any) => void>()
    const sentUuids: string[] = []
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.add(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((_sid, callback) => {
      outputCallbacks.delete(callback)
    })
    spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Existing title')
    spyOn(conversationService, 'sendMessage').mockImplementation(
      async (_sid, _content, _attachments, options) => {
        sentUuids.push(options?.messageUuid ?? '')
        options?.onCommitted?.()
        return true
      },
    )
    const requestControl = spyOn(conversationService, 'requestControl').mockResolvedValue({})
    spyOn(sessionService, 'appendSessionTaskNotification').mockResolvedValue()

    const emit = (event: any) => {
      for (const callback of [...outputCallbacks]) callback(event)
    }
    const sendTurn = async () => {
      handleWebSocket.message(ws, JSON.stringify({
        type: 'user_message',
        content: 'Same prompt across every turn',
      }))
      await flushMicrotasks(30)
    }

    handleWebSocket.open(ws)
    await sendTurn()
    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    await sendTurn()
    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    await sendTurn()
    ws.sent.length = 0

    for (let index = 0; index < 2; index++) {
      emit({
        type: 'result',
        subtype: 'error',
        is_error: true,
        result: 'Interrupted',
        usage: { input_tokens: 0, output_tokens: 0 },
      })
    }
    emit({
      type: 'user',
      isReplay: true,
      uuid: sentUuids[1],
      message: { role: 'user', content: 'Same prompt across every turn' },
    })
    emit({
      type: 'system',
      subtype: 'task_started',
      task_id: 'agent-before-third-boundary',
      tool_use_id: 'agent-before-third-boundary-tool',
      description: 'Agent before third boundary',
      task_type: 'local_agent',
    })
    await flushMicrotasks()

    expect(ws.sent.map((payload) => JSON.parse(payload))).not.toContainEqual(
      expect.objectContaining({ type: 'message_complete' }),
    )
    expect(requestControl).toHaveBeenCalledWith(sessionId, {
      subtype: 'stop_task',
      task_id: 'agent-before-third-boundary',
    }, 3_000)

    emit({
      type: 'user',
      isReplay: true,
      uuid: sentUuids[2],
      message: { role: 'user', content: 'Same prompt across every turn' },
    })
    emit({
      type: 'result',
      subtype: 'success',
      is_error: false,
      usage: { input_tokens: 1, output_tokens: 1 },
    })
    await flushMicrotasks()

    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 1 },
    })
  })

  it('does not wait for an interrupted result when the old runtime is already gone', async () => {
    const sessionId = `stop-replacement-no-runtime-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const outputCallbacks = new Set<(cliMsg: any) => void>()
    let cliRunning = false
    let replacementUuid = ''
    spyOn(conversationService, 'hasSession').mockImplementation(() => cliRunning)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.add(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((_sid, callback) => {
      outputCallbacks.delete(callback)
    })
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Existing title')
    spyOn(conversationService, 'sendMessage').mockImplementation(
      async (_sid, _content, _attachments, options) => {
        replacementUuid = options?.messageUuid ?? ''
        options?.onCommitted?.()
        return true
      },
    )
    const requestControl = spyOn(conversationService, 'requestControl').mockResolvedValue({})

    handleWebSocket.open(ws)
    __markActiveTurnForTests(sessionId)
    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))

    cliRunning = true
    handleWebSocket.message(ws, JSON.stringify({
      type: 'user_message',
      content: 'Replacement on a fresh runtime',
    }))
    await flushMicrotasks(30)
    const replay = {
      type: 'user',
      isReplay: true,
      uuid: replacementUuid,
      message: { role: 'user', content: 'Replacement on a fresh runtime' },
    }
    for (const callback of [...outputCallbacks]) callback(replay)
    const agentStart = {
      type: 'system',
      subtype: 'task_started',
      task_id: 'fresh-runtime-agent',
      tool_use_id: 'fresh-runtime-agent-tool',
      description: 'Fresh runtime Agent',
      task_type: 'local_agent',
    }
    for (const callback of [...outputCallbacks]) callback(agentStart)
    await flushMicrotasks()

    expect(requestControl).not.toHaveBeenCalled()
  })

  it('uses a matching local slash command as the replacement boundary', async () => {
    const sessionId = `stop-replacement-local-command-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const outputCallbacks = new Set<(cliMsg: any) => void>()
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.add(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((_sid, callback) => {
      outputCallbacks.delete(callback)
    })
    spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Existing title')
    spyOn(conversationService, 'sendMessage').mockImplementation(
      async (_sid, _content, _attachments, options) => {
        options?.onCommitted?.()
        return true
      },
    )
    const requestControl = spyOn(conversationService, 'requestControl').mockResolvedValue({})

    const emit = (event: any) => {
      for (const callback of [...outputCallbacks]) callback(event)
    }

    handleWebSocket.open(ws)
    handleWebSocket.message(ws, JSON.stringify({
      type: 'user_message',
      content: 'Interrupted before a local command',
    }))
    await flushMicrotasks(30)
    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    handleWebSocket.message(ws, JSON.stringify({
      type: 'user_message',
      content: '/goal clear',
    }))
    await flushMicrotasks(30)
    ws.sent.length = 0

    emit({
      type: 'result',
      subtype: 'error',
      is_error: true,
      result: 'Interrupted',
      usage: { input_tokens: 0, output_tokens: 0 },
    })
    emit({
      type: 'system',
      subtype: 'local_command',
      content: '<command-name>/goal</command-name>\n<command-args>clear</command-args>',
    })
    emit({
      type: 'system',
      subtype: 'task_started',
      task_id: 'agent-after-local-command-boundary',
      tool_use_id: 'agent-after-local-command-boundary-tool',
      description: 'Agent after local command boundary',
      task_type: 'local_agent',
    })
    emit({
      type: 'system',
      subtype: 'local_command_output',
      content: '<local-command-stdout>Goal cleared.</local-command-stdout>',
    })
    emit({
      type: 'result',
      subtype: 'success',
      is_error: false,
      usage: { input_tokens: 0, output_tokens: 0 },
    })
    await flushMicrotasks()

    expect(requestControl).not.toHaveBeenCalledWith(sessionId, {
      subtype: 'stop_task',
      task_id: 'agent-after-local-command-boundary',
    }, 3_000)
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'system_notification',
      subtype: 'goal_event',
      message: 'Goal cleared.',
      data: expect.objectContaining({
        action: 'cleared',
      }),
    })
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'message_complete',
      usage: { input_tokens: 0, output_tokens: 0 },
    })
  })

  it.each(['success', 'failure'])('settles /compact after stopping a pending question (%s)', async (outcome) => {
    const sessionId = `stop-question-compact-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const outputCallbacks = new Set<(cliMsg: any) => void>()
    const sentUuids: string[] = []
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.add(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((_sid, callback) => {
      outputCallbacks.delete(callback)
    })
    spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Existing title')
    spyOn(conversationService, 'sendMessage').mockImplementation(
      async (_sid, _content, _attachments, options) => {
        sentUuids.push(options?.messageUuid ?? '')
        options?.onCommitted?.()
        return true
      },
    )
    const emit = (event: any) => {
      for (const callback of [...outputCallbacks]) callback(event)
    }
    handleWebSocket.open(ws)
    handleWebSocket.message(ws, JSON.stringify({ type: 'user_message', content: 'Ask me A or B' }))
    await flushMicrotasks(30)
    emit({ type: 'control_request', request_id: 'question', request: {
      subtype: 'can_use_tool', tool_name: 'AskUserQuestion', tool_use_id: 'question-tool',
      input: { questions: [{ question: 'A or B?', header: 'Choice', options: [
        { label: 'A', description: 'A' }, { label: 'B', description: 'B' },
      ], multiSelect: false }] },
    } })
    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    emit({ type: 'control_cancel_request', request_id: 'question' })
    emit({ type: 'result', subtype: 'error', is_error: true, result: 'Interrupted' })
    handleWebSocket.message(ws, JSON.stringify({ type: 'user_message', content: '/compact' }))
    await flushMicrotasks(30)
    ws.sent.length = 0
    // A bare compacting status is not an acknowledgement of the new turn.
    emit({ type: 'system', subtype: 'status', status: 'compacting' })
    expect(ws.sent).toHaveLength(0)
    emit({ type: 'system', subtype: 'local_command', uuid: sentUuids[1],
      content: '<command-name>/compact</command-name>' })
    emit({ type: 'system', subtype: 'status', status: 'compacting' })
    if (outcome === 'success') {
      emit({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 1234 } })
      emit({ type: 'user', message: { role: 'user', content: 'This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.\nSummary: canceled question' } })
    } else {
      emit({ type: 'system', subtype: 'local_command_output', content: '<local-command-stderr>Compaction failed</local-command-stderr>' })
    }
    const result = { type: 'result', subtype: 'success', is_error: false, usage: { input_tokens: 1, output_tokens: 1 } }
    emit(result)
    await flushMicrotasks()
    expect(getSessionTurnState(sessionId)).toBe('idle')
    expect(ws.sent.map(payload => JSON.parse(payload))).toContainEqual({
      type: 'message_complete', usage: { input_tokens: 1, output_tokens: 1 },
    })
    if (outcome === 'success') {
      expect(ws.sent.map(payload => JSON.parse(payload))).toContainEqual(expect.objectContaining({
        type: 'system_notification', subtype: 'compact_boundary',
      }))
    } else {
      expect(ws.sent.map(payload => JSON.parse(payload))).toContainEqual({ type: 'content_delta', text: 'Compaction failed' })
    }
    // A duplicate completion cannot leave admission busy; the next ordinary
    // message uses its own UUID replay and completes normally.
    emit(result)
    handleWebSocket.message(ws, JSON.stringify({ type: 'user_message', content: 'Continue after compact' }))
    await flushMicrotasks(30)
    expect(getSessionTurnState(sessionId)).toBe('running')
    emit({ type: 'user', isReplay: true, uuid: sentUuids[2], message: { role: 'user', content: 'Continue after compact' } })
    emit({ ...result })
    await flushMicrotasks()
    expect(getSessionTurnState(sessionId)).toBe('idle')
  })

  it('completes a local slash replacement after Agent control failure kills the runtime', async () => {
    const sessionId = `stop-replacement-local-command-agent-failure-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const outputCallbacks = new Set<(cliMsg: any) => void>()
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.add(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((_sid, callback) => {
      outputCallbacks.delete(callback)
    })
    spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Existing title')
    spyOn(conversationService, 'sendMessage').mockImplementation(
      async (_sid, _content, _attachments, options) => {
        options?.onCommitted?.()
        return true
      },
    )
    const requestControl = spyOn(conversationService, 'requestControl').mockRejectedValue(
      new Error('Agent control channel failed'),
    )
    spyOn(sessionService, 'appendSessionTaskNotification').mockResolvedValue()

    const emit = (event: any) => {
      for (const callback of [...outputCallbacks]) callback(event)
    }

    handleWebSocket.open(ws)
    handleWebSocket.message(ws, JSON.stringify({
      type: 'user_message',
      content: 'Interrupt a foreground turn with an Agent',
    }))
    await flushMicrotasks(30)
    emit({
      type: 'system',
      subtype: 'task_started',
      task_id: 'agent-before-control-failure',
      tool_use_id: 'agent-before-control-failure-tool',
      description: 'Agent whose control channel fails',
      task_type: 'local_agent',
    })

    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    await flushMicrotasks(30)
    handleWebSocket.message(ws, JSON.stringify({
      type: 'user_message',
      content: '/goal clear',
    }))
    await flushMicrotasks(30)
    ws.sent.length = 0

    emit({
      type: 'system',
      subtype: 'local_command',
      content: '<command-name>/goal</command-name>\n<command-args>clear</command-args>',
    })
    emit({
      type: 'system',
      subtype: 'task_started',
      task_id: 'agent-after-control-failure-boundary',
      tool_use_id: 'agent-after-control-failure-boundary-tool',
      description: 'Agent owned by the local command replacement',
      task_type: 'local_agent',
    })
    emit({
      type: 'system',
      subtype: 'local_command_output',
      content: '<local-command-stdout>Goal cleared.</local-command-stdout>',
    })
    emit({
      type: 'result',
      subtype: 'success',
      is_error: false,
      usage: { input_tokens: 0, output_tokens: 0 },
    })
    await flushMicrotasks(30)

    expect(requestControl).toHaveBeenCalledWith(sessionId, {
      subtype: 'stop_task',
      task_id: 'agent-before-control-failure',
    }, 3_000)
    expect(requestControl).not.toHaveBeenCalledWith(sessionId, {
      subtype: 'stop_task',
      task_id: 'agent-after-control-failure-boundary',
    }, 3_000)
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'message_complete',
      usage: { input_tokens: 0, output_tokens: 0 },
    })
  })

  it('arms idle cleanup after an Agent force-kill removes the cancelled turn', async () => {
    const sessionId = `stop-agent-force-kill-disconnect-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    let outputCallback: ((cliMsg: any) => void) | null = null
    const setTimeoutSpy = spyOn(globalThis, 'setTimeout').mockImplementation(() => 1 as any)
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallback = callback
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    spyOn(conversationService, 'requestControl').mockRejectedValue(
      new Error('Agent control channel failed'),
    )
    spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    spyOn(sessionService, 'appendSessionTaskNotification').mockResolvedValue()

    handleWebSocket.open(ws)
    __markActiveTurnForTests(sessionId)
    outputCallback?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'force-kill-disconnect-agent',
      tool_use_id: 'force-kill-disconnect-agent-tool',
      task_type: 'local_agent',
      description: 'Force runtime exit before renderer disconnects',
    })

    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    await flushMicrotasks(30)
    handleWebSocket.close(ws, 1006, 'renderer closed after force-kill')

    expect(setTimeoutSpy.mock.calls.some(([, delay]) => delay === 30_000)).toBe(true)
  })

  it('group Stop interrupts an idle live CLI to revoke queued collaboration work', () => {
    const sessionId = `stop-idle-collaboration-${crypto.randomUUID()}`
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    const interrupt = spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    stopSessionTurn(sessionId, 'user')
    expect(interrupt).toHaveBeenCalledTimes(1)
    expect(interrupt).toHaveBeenCalledWith(sessionId, { teamPauseCause: 'user' })
  })

  it('counts repeated Stop clicks once for the same foreground turn', async () => {
    const sessionId = `stop-replacement-same-turn-repeated-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const outputCallbacks = new Set<(cliMsg: any) => void>()
    spyOn(globalThis, 'setTimeout').mockImplementation(() => 1 as any)
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.add(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((_sid, callback) => {
      outputCallbacks.delete(callback)
    })
    const sendInterrupt = spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Existing title')
    spyOn(conversationService, 'sendMessage').mockImplementation(
      async (_sid, _content, _attachments, options) => {
        options?.onCommitted?.()
        return true
      },
    )
    spyOn(conversationService, 'requestControl').mockResolvedValue({})
    spyOn(sessionService, 'appendSessionTaskNotification').mockResolvedValue()

    const emit = (event: any) => {
      for (const callback of [...outputCallbacks]) callback(event)
    }

    handleWebSocket.open(ws)
    handleWebSocket.message(ws, JSON.stringify({
      type: 'user_message',
      content: 'Interrupt this turn once',
    }))
    await flushMicrotasks(30)
    emit({
      type: 'system',
      subtype: 'task_started',
      task_id: 'agent-during-repeated-stop',
      tool_use_id: 'agent-during-repeated-stop-tool',
      task_type: 'local_agent',
      description: 'Keep the Agent stop control visible',
    })

    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    await flushMicrotasks(30)
    emit({
      type: 'result',
      subtype: 'error',
      is_error: true,
      result: 'Interrupted',
      usage: { input_tokens: 0, output_tokens: 0 },
    })
    handleWebSocket.message(ws, JSON.stringify({
      type: 'user_message',
      content: '/goal clear',
    }))
    await flushMicrotasks(30)
    ws.sent.length = 0

    emit({
      type: 'system',
      subtype: 'local_command',
      content: '<command-name>/goal</command-name>\n<command-args>clear</command-args>',
    })
    emit({
      type: 'system',
      subtype: 'local_command_output',
      content: '<local-command-stdout>Goal cleared.</local-command-stdout>',
    })
    emit({
      type: 'result',
      subtype: 'success',
      is_error: false,
      usage: { input_tokens: 0, output_tokens: 0 },
    })
    await flushMicrotasks(30)

    expect(sendInterrupt).toHaveBeenCalledTimes(1)
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'message_complete',
      usage: { input_tokens: 0, output_tokens: 0 },
    })
  })

  it('closes Agent activity after the main turn settled when the fallback removes the CLI session', async () => {
    const sessionId = `stop-agent-force-kill-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    let cliRunning = true
    let outputCallback: ((cliMsg: any) => void) | null = null
    const setTimeoutSpy = spyOn(globalThis, 'setTimeout').mockImplementation(() => 1 as any)
    spyOn(conversationService, 'hasSession').mockImplementation(() => cliRunning)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallback = callback
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(conversationService, 'sendInterrupt').mockImplementation(() => true)
    spyOn(conversationService, 'requestControl').mockImplementation(
      () => new Promise<Record<string, unknown>>(() => {}),
    )
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {
      cliRunning = false
    })
    const append = spyOn(sessionService, 'appendSessionTaskNotification').mockResolvedValue()

    handleWebSocket.open(ws)
    outputCallback?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'force-killed-agent',
      tool_use_id: 'force-killed-agent-tool',
      description: 'Hung Agent',
      task_type: 'local_agent',
    })

    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    const expireForceKill = setTimeoutSpy.mock.calls[0]?.[0] as (() => void) | undefined
    expireForceKill?.()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()

    expect(stopSession).toHaveBeenCalledWith(sessionId)
    expect(append).toHaveBeenCalledWith(sessionId, expect.objectContaining({
      taskId: 'force-killed-agent',
      toolUseId: 'force-killed-agent-tool',
      status: 'stopped',
    }))
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'system_notification',
      subtype: 'task_notification',
      data: expect.objectContaining({
        task_id: 'force-killed-agent',
        tool_use_id: 'force-killed-agent-tool',
        status: 'stopped',
      }),
    })
  })

  it('forwards background task stop requests to the CLI control channel', async () => {
    const sessionId = `stop-background-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const requestControl = spyOn(conversationService, 'requestControl').mockResolvedValue({})
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    handleWebSocket.open(ws)

    handleWebSocket.message(ws, JSON.stringify({
      type: 'stop_background_task',
      taskId: 'bash-task-1',
    }))
    await Promise.resolve()

    expect(requestControl).toHaveBeenCalledWith(sessionId, {
      subtype: 'stop_task',
      task_id: 'bash-task-1',
    })
  })

  it('reports a task-scoped failure when the CLI rejects a background stop', async () => {
    const sessionId = `stop-background-failed-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    spyOn(conversationService, 'requestControl').mockRejectedValue(new Error('Task is not running'))
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    handleWebSocket.open(ws)

    handleWebSocket.message(ws, JSON.stringify({
      type: 'stop_background_task',
      taskId: 'bash-task-1',
    }))
    await Promise.resolve()
    await Promise.resolve()

    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'background_task_stop_failed',
      taskId: 'bash-task-1',
      message: 'Task is not running',
    })
  })

  it('still reports a failure when a legacy CLI rejects with the plain not_found message', async () => {
    // Only the structured `{ reason: 'not_found' }` success converges. A CLI
    // without the idempotent stop keeps the explicit failure path — the
    // server never string-matches error text across the process boundary.
    const sessionId = `stop-background-legacy-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    spyOn(conversationService, 'requestControl')
      .mockRejectedValue(new Error('No task found with ID: bash-task-1'))
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    handleWebSocket.open(ws)

    handleWebSocket.message(ws, JSON.stringify({
      type: 'stop_background_task',
      taskId: 'bash-task-1',
    }))
    await Promise.resolve()
    await Promise.resolve()

    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'background_task_stop_failed',
      taskId: 'bash-task-1',
      message: 'No task found with ID: bash-task-1',
    })
  })

  it('converges a stale running entry when the CLI reports the task already gone', async () => {
    const sessionId = `stop-background-evicted-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    let outputCallback: ((cliMsg: any) => void) | null = null
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallback = callback
    })
    const requestControl = spyOn(conversationService, 'requestControl')
      .mockResolvedValue({ stopped: false, reason: 'not_found' })
    handleWebSocket.open(ws)

    // The client still shows the task as running from an earlier task_started.
    outputCallback?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'bash-evicted-1',
      tool_use_id: 'bash-evicted-tool-1',
      description: 'Watch the release build',
      task_type: 'local_bash',
    })
    await flushMicrotasks()
    expect(activeBackgroundTaskIds.get(sessionId)?.has('bash-evicted-1')).toBe(true)
    ws.sent.length = 0

    handleWebSocket.message(ws, JSON.stringify({
      type: 'stop_background_task',
      taskId: 'bash-evicted-1',
    }))
    await flushMicrotasks()

    const sent = ws.sent.map((payload) => JSON.parse(payload))
    expect(sent.some((payload) => payload.type === 'background_task_stop_failed')).toBe(false)
    expect(sent).toContainEqual(expect.objectContaining({
      type: 'system_notification',
      subtype: 'task_notification',
      data: expect.objectContaining({
        task_id: 'bash-evicted-1',
        tool_use_id: 'bash-evicted-tool-1',
        status: 'stopped',
      }),
    }))
    // The task is untracked server-side, so reconnect snapshots no longer
    // list it as active and the terminal state survives a refresh.
    expect(activeBackgroundTaskIds.get(sessionId)?.has('bash-evicted-1') ?? false).toBe(false)
  })

  it('converges a history-only running task to stopped when no CLI process exists', async () => {
    // A session run by an exited (or external) CLI has no process to ask, so a
    // task its history still shows as running is stopped locally, not reported
    // as "CLI session is not running".
    const sessionId = `stop-background-no-cli-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    spyOn(conversationService, 'hasSession').mockReturnValue(false)
    const requestControl = spyOn(conversationService, 'requestControl')
      .mockRejectedValue(new Error('CLI session is not running'))
    const append = spyOn(sessionService, 'appendSessionTaskNotification').mockResolvedValue()
    handleWebSocket.open(ws)
    ws.sent.length = 0

    handleWebSocket.message(ws, JSON.stringify({
      type: 'stop_background_task',
      taskId: 'bdlrow0cg',
    }))
    await flushMicrotasks()

    expect(requestControl).not.toHaveBeenCalled()
    expect(append).toHaveBeenCalledWith(sessionId, expect.objectContaining({
      taskId: 'bdlrow0cg',
      status: 'stopped',
    }))
    const sent = ws.sent.map((payload) => JSON.parse(payload))
    expect(sent.some((payload) => payload.type === 'background_task_stop_failed')).toBe(false)
    expect(sent).toContainEqual(expect.objectContaining({
      type: 'system_notification',
      subtype: 'task_notification',
      data: expect.objectContaining({ task_id: 'bdlrow0cg', status: 'stopped' }),
    }))
  })

  it('rejects malformed background task ids without throwing from the async handler', async () => {
    const ws = makeClientSocket(`stop-background-invalid-${crypto.randomUUID()}`)
    const requestControl = spyOn(conversationService, 'requestControl').mockResolvedValue({})

    handleWebSocket.message(ws, JSON.stringify({
      type: 'stop_background_task',
      taskId: 42,
    }))
    await Promise.resolve()

    expect(requestControl).not.toHaveBeenCalled()
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'background_task_stop_failed',
      taskId: '',
      message: 'Background task id is required',
    })
  })

  it('persists terminal task notifications before forwarding them to the client', async () => {
    const sessionId = `task-notification-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    let outputCallback: ((cliMsg: any) => void) | null = null
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallback = callback
    })
    const append = spyOn(sessionService, 'appendSessionTaskNotification').mockResolvedValue()

    handleWebSocket.open(ws)
    ws.sent.length = 0

    const completed = {
      type: 'system',
      subtype: 'task_notification',
      uuid: 'terminal-task-event-1',
      task_id: 'agent-task-1',
      tool_use_id: 'agent-tool-1',
      status: 'completed',
      summary: 'Background task completed',
      timestamp: '2026-07-18T00:01:00.000Z',
    }
    outputCallback?.(completed)
    await Promise.resolve()
    await Promise.resolve()

    expect(append).toHaveBeenCalledTimes(1)
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'system_notification',
      subtype: 'task_notification',
      data: completed,
    })

    // A running notification is UI activity, not a terminal state that should
    // be restored after restart. It must forward without another persistence.
    const running = {
      ...completed,
      uuid: 'running-task-event-1',
      status: 'running',
    }
    outputCallback?.(running)

    expect(append).toHaveBeenCalledTimes(1)
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'system_notification',
      subtype: 'task_notification',
      data: running,
    })
  })

  it('notifies the background scheduler when a tool permission is resolved', () => {
    const events: SessionTurnEvent[] = []
    const unsubscribe = observeSessionTurns(event => { events.push(event) })
    const ws = makeClientSocket('permission-scheduler')
    const respond = spyOn(conversationService, 'respondToPermission').mockReturnValue(true)
    try {
      handleWebSocket.message(ws, JSON.stringify({ type: 'permission_response', requestId: 'approved', allowed: true }))
      expect(events).toEqual([{ type: 'output', sessionId: 'permission-scheduler', message: { type: 'control_response', request_id: 'approved' } }])
      respond.mockReturnValue(false)
      handleWebSocket.message(ws, JSON.stringify({ type: 'permission_response', requestId: 'stale', allowed: true }))
      expect(events).toHaveLength(1)
    } finally { unsubscribe() }
  })

  it('cancels an automatic question deadline when the client starts answering', () => {
    const ws = makeClientSocket('question-activity')
    const cancel = spyOn(conversationService, 'cancelAutoQuestionAnswer').mockImplementation(() => {})

    handleWebSocket.message(ws, JSON.stringify({
      type: 'ask_user_question_activity',
      requestId: 'question-1',
    }))

    expect(cancel).toHaveBeenCalledWith('question-activity', 'question-1')
  })

  it('cancels auto-answer and forwards materialized image contentBlocks on permission_response attachments', async () => {
    const ws = makeClientSocket('question-attachments')
    const cancel = spyOn(conversationService, 'cancelAutoQuestionAnswer').mockImplementation(() => {})
    const contentBlocks = [
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } },
      { type: 'text', text: '[Image source: /tmp/uploads/question-attachments/screen.png]' },
    ]
    const materialize = spyOn(conversationService, 'materializePermissionAttachments')
      .mockResolvedValue(contentBlocks)
    const respond = spyOn(conversationService, 'respondToPermission').mockReturnValue(true)

    const attachments = [{ type: 'image' as const, name: 'screen.png', data: 'data:image/png;base64,aGVsbG8=' }]
    handleWebSocket.message(ws, JSON.stringify({
      type: 'permission_response',
      requestId: 'question-img-1',
      allowed: true,
      updatedInput: { answers: { 'Which layout?': 'Compact' }, annotations: { 'Which layout?': { notes: 'See screenshot' } } },
      attachments,
    }))
    await flushMicrotasks()

    expect(cancel).toHaveBeenCalledWith('question-attachments', 'question-img-1')
    expect(materialize).toHaveBeenCalledWith('question-attachments', attachments)
    expect(respond).toHaveBeenCalledWith(
      'question-attachments',
      'question-img-1',
      true,
      undefined,
      { answers: { 'Which layout?': 'Compact' }, annotations: { 'Which layout?': { notes: 'See screenshot' } } },
      undefined,
      undefined,
      false,
      contentBlocks,
    )

    handleWebSocket.message(ws, JSON.stringify({
      type: 'permission_response',
      requestId: 'question-img-2',
      allowed: false,
      denyMessage: '- "Which layout?"\n  Answer: Compact\n  Notes: Let us discuss',
      attachments,
    }))
    await flushMicrotasks()

    expect(respond).toHaveBeenCalledWith(
      'question-attachments',
      'question-img-2',
      false,
      undefined,
      undefined,
      '- "Which layout?"\n  Answer: Compact\n  Notes: Let us discuss',
      undefined,
      false,
      contentBlocks,
    )
  })

  it('sends ATTACHMENT_PROCESSING_FAILED and skips respondToPermission when permission attachment materialization fails', async () => {
    const ws = makeClientSocket('question-attachments-fail')
    const cancel = spyOn(conversationService, 'cancelAutoQuestionAnswer').mockImplementation(() => {})
    spyOn(conversationService, 'materializePermissionAttachments').mockRejectedValue(
      new Error('Failed to process attached images'),
    )
    const respond = spyOn(conversationService, 'respondToPermission').mockReturnValue(true)

    handleWebSocket.message(ws, JSON.stringify({
      type: 'permission_response',
      requestId: 'question-img-fail',
      allowed: true,
      updatedInput: { answers: { 'Which layout?': 'Compact' } },
      attachments: [{ type: 'image', name: 'broken.png', data: 'data:image/png;base64,aGVsbG8=' }],
    }))
    await flushMicrotasks()

    expect(cancel).toHaveBeenCalledWith('question-attachments-fail', 'question-img-fail')
    expect(respond).not.toHaveBeenCalled()
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'error',
      code: 'ATTACHMENT_PROCESSING_FAILED',
      message: expect.stringContaining('Failed to process attached images'),
      permissionRequestId: 'question-img-fail',
    })
  })

  it('reports an unavailable session reference without starting or reopening its inbox', async () => {
    const ws = makeClientSocket('invalid-reference-owner')
    const events: SessionTurnEvent[] = []
    const unsubscribe = observeSessionTurns(event => { events.push(event) })
    spyOn(sessionService, 'shouldPersistSession').mockReturnValue(false)
    spyOn(sessionService, 'getSessionSummary').mockResolvedValue(null)
    const send = spyOn(conversationService, 'sendMessage')
    try {
      handleWebSocket.message(ws, JSON.stringify({ type: 'user_message', content: 'Read it', sessionReferences: [{ sessionId: 'deleted-source' }] }))
      await flushMicrotasks()
      expect(ws.sent.map(payload => JSON.parse(payload))).toContainEqual(expect.objectContaining({ type: 'error', code: 'NOT_FOUND', message: 'Referenced session is unavailable: deleted-source' }))
      expect(send).not.toHaveBeenCalled()
      expect(events.some(event => event.type === 'user-input')).toBe(false)
    } finally { unsubscribe() }
  })

  it('broadcasts tool and Computer Use permission resolutions to every client', () => {
    const sessionId = `permission-resolution-${crypto.randomUUID()}`
    const first = makeClientSocket(sessionId)
    const second = makeClientSocket(sessionId)
    spyOn(conversationService, 'respondToPermission').mockReturnValue(true)
    spyOn(computerUseApprovalService, 'resolveApproval').mockReturnValue(true)

    handleWebSocket.open(first)
    handleWebSocket.open(second)
    first.sent.length = 0
    second.sent.length = 0

    handleWebSocket.message(first, JSON.stringify({
      type: 'permission_response',
      requestId: 'permission-1',
      allowed: true,
    }))

    for (const ws of [first, second]) {
      expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
        type: 'permission_resolved',
        requestId: 'permission-1',
        permissionType: 'tool',
        allowed: true,
      })
      ws.sent.length = 0
    }

    handleWebSocket.message(second, JSON.stringify({
      type: 'computer_use_permission_response',
      requestId: 'cu-1',
      response: {
        granted: [],
        denied: [],
        flags: {
          clipboardRead: false,
          clipboardWrite: false,
          systemKeyCombos: false,
        },
        userConsented: false,
      },
    }))

    for (const ws of [first, second]) {
      expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
        type: 'permission_resolved',
        requestId: 'cu-1',
        permissionType: 'computer_use',
        allowed: false,
      })
    }
  })

  it('switches Fast mode on and off through WS, restarts the child, and restores metadata on reconnect', async () => {
    const sessionId = `fast-mode-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const launchInfo = {
      filePath: '/tmp/fast-mode.jsonl', projectDir: '/tmp', workDir: '/tmp',
      transcriptMessageCount: 0, customTitle: null,
      runtimeProviderId: 'openai-official', runtimeModelId: 'future-codex-model', openAIFastMode: false,
    }
    spyOn(sessionService, 'getSessionLaunchInfo').mockImplementation(async () => launchInfo)
    spyOn(sessionService, 'appendSessionMetadata').mockImplementation(async (_id, metadata) => { Object.assign(launchInfo, metadata) })
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('/tmp')
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    const start = spyOn(conversationService, 'startSession').mockResolvedValue()
    for (const value of [true, false]) {
      handleWebSocket.open(ws)
      handleWebSocket.message(ws, JSON.stringify({ type: 'set_runtime_config', providerId: 'openai-official', modelId: 'future-codex-model', openAIFastMode: value }))
      for (let attempt = 0; attempt < 30 && start.mock.calls.length < (value ? 1 : 2); attempt++) {
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      expect(start).toHaveBeenLastCalledWith(sessionId, '/tmp', expect.any(String), expect.objectContaining({ providerId: 'openai-official', openAIFastMode: value }))
      expect(launchInfo.openAIFastMode).toBe(value)
      expect(ws.sent.map(payload => JSON.parse(payload))).toContainEqual(expect.objectContaining({ type: 'runtime_config_applied', openAIFastMode: value }))
      closeSessionConnection(sessionId)
      expect((await getRuntimeSettings(sessionId)).openAIFastMode).toBe(value)
    }
  })

  it('rejects Fast toggles on started side chats instead of acknowledging a stale child env', async () => {
    const sessionId = `side-fast-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    spyOn(sideChatRegistry, 'getSideChat').mockReturnValue({
      sessionId, parentSessionId: 'parent-fast', cliSessionId: 'side-fast-cli',
      resumePath: '/tmp/side-fast.jsonl', resumeAt: 'boundary',
      createdAt: new Date().toISOString(), started: true, closed: false,
      launchInfo: {
        filePath: '/tmp/side-fast.jsonl', projectDir: '/tmp', workDir: '/tmp',
        transcriptMessageCount: 0, customTitle: null,
        runtimeProviderId: 'openai-official', runtimeModelId: 'gpt-6-sol', openAIFastMode: false,
      },
    })
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    const setModel = spyOn(conversationService, 'setModel').mockResolvedValue(true)
    handleWebSocket.message(ws, JSON.stringify({ type: 'set_runtime_config', providerId: 'openai-official', modelId: 'gpt-6-sol', openAIFastMode: true }))
    for (let attempt = 0; attempt < 30 && ws.sent.length === 0; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    expect(ws.sent.map(payload => JSON.parse(payload))).toContainEqual(expect.objectContaining({ type: 'error', code: 'SIDE_CHAT_RUNTIME_RESTART_UNAVAILABLE' }))
    expect(setModel).not.toHaveBeenCalled()
  })

  it('allows Theme DIY side chats to switch from Antigravity to CC-Haha models and execute /clear', async () => {
    const sessionId = `side-theme-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const sideEntry: sideChatRegistry.SideChat = {
      sessionId,
      parentSessionId: sideChatRegistry.THEME_DIY_PARENT_SENTINEL,
      cliSessionId: 'theme-diy-cli-1',
      resumePath: '',
      resumeAt: '',
      createdAt: new Date().toISOString(),
      started: true,
      closed: false,
      launchInfo: {
        filePath: '',
        projectDir: '/tmp',
        workDir: '/tmp',
        transcriptMessageCount: 0,
        customTitle: 'Theme DIY Studio',
        runtimeProviderId: 'antigravity-acp',
        runtimeModelId: 'gemini-4-neon',
      },
    }
    const getSideChatSpy = spyOn(sideChatRegistry, 'getSideChat').mockImplementation(
      (id) => (id === sessionId ? sideEntry : undefined),
    )
    const getLaunchInfoSpy = spyOn(sessionService, 'getSessionLaunchInfo').mockImplementation(async () => sideEntry.launchInfo)
    const hasSessionSpy = spyOn(conversationService, 'hasSession').mockReturnValue(true)
    const getRuntimeSpy = spyOn(conversationService, 'getSessionRuntimeSelection').mockImplementation(() => ({
      providerId: sideEntry.launchInfo.runtimeProviderId ?? null,
      modelId: sideEntry.launchInfo.runtimeModelId ?? 'claude-sonnet-4-6',
    }))
    const stopAndWait = spyOn(conversationService, 'stopSessionAndWait').mockResolvedValue()
    try {
      handleWebSocket.open(ws)

      // 1. Switch started Antigravity Theme DIY session back to a CC-Haha model
      handleWebSocket.message(ws, JSON.stringify({
        type: 'set_runtime_config',
        providerId: null,
        modelId: 'claude-sonnet-4-6',
      }))
      for (let attempt = 0; attempt < 40 && !ws.sent.some(p => JSON.parse(p).type === 'runtime_config_applied'); attempt++) {
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      const afterSwitch = ws.sent.map(payload => JSON.parse(payload))
      expect(afterSwitch).toContainEqual(expect.objectContaining({
        type: 'runtime_config_applied',
        providerId: null,
        modelId: 'claude-sonnet-4-6',
      }))
      expect(afterSwitch.some(msg => msg.type === 'error')).toBe(false)
      expect(stopAndWait).toHaveBeenCalled()
      expect(sideEntry.started).toBe(false)
      expect(sideEntry.cliSessionId).not.toBe('theme-diy-cli-1')
      expect(sideEntry.launchInfo.runtimeProviderId).toBeNull()
      expect(sideEntry.launchInfo.runtimeModelId).toBe('claude-sonnet-4-6')

      // 2. Run /clear on the Theme DIY session -> succeeds and resets ephemeral side chat state
      const cliIdBeforeClear = sideEntry.cliSessionId
      sideEntry.started = true
      ws.sent.length = 0
      handleWebSocket.message(ws, JSON.stringify({
        type: 'user_message',
        content: '/clear',
      }))
      for (let attempt = 0; attempt < 40 && !ws.sent.some(p => JSON.parse(p).subtype === 'session_cleared'); attempt++) {
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      const afterClear = ws.sent.map(payload => JSON.parse(payload))
      expect(afterClear).toContainEqual(expect.objectContaining({
        type: 'system_notification',
        subtype: 'session_cleared',
      }))
      expect(afterClear.some(msg => msg.type === 'error')).toBe(false)
      expect(sideEntry.started).toBe(false)
      expect(sideEntry.cliSessionId).not.toBe(cliIdBeforeClear)
    } finally {
      closeSessionConnection(sessionId)
      getSideChatSpy.mockRestore()
      getLaunchInfoSpy.mockRestore()
      hasSessionSpy.mockRestore()
      getRuntimeSpy.mockRestore()
      stopAndWait.mockRestore()
    }
  })

  it('preserves OAuth Fast mode when ExitPlanMode only changes the model', async () => {
    const sessionId = `fast-plan-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const launchInfo = {
      filePath: '/tmp/fast-plan.jsonl', projectDir: '/tmp', workDir: '/tmp', transcriptMessageCount: 0,
      customTitle: null, runtimeProviderId: 'openai-official', runtimeModelId: 'gpt-6-sol', openAIFastMode: true,
    }
    spyOn(sessionService, 'getSessionLaunchInfo').mockImplementation(async () => launchInfo)
    spyOn(sessionService, 'appendSessionMetadata').mockResolvedValue()
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getPendingPermissionToolName').mockReturnValue('ExitPlanMode')
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('/tmp')
    spyOn(conversationService, 'setModel').mockResolvedValue(true)
    const respond = spyOn(conversationService, 'respondToPermission').mockReturnValue(true)
    const start = spyOn(conversationService, 'startSession').mockResolvedValue()
    handleWebSocket.open(ws)
    handleWebSocket.message(ws, JSON.stringify({
      type: 'permission_response', requestId: 'fast-plan-permission', allowed: true,
      runtimeOverride: { providerId: 'openai-official', modelId: 'future-codex-model' },
    }))
    for (let attempt = 0; attempt < 30 && respond.mock.calls.length === 0; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    expect((await getRuntimeSettings(sessionId)).openAIFastMode).toBe(true)
    expect(start).not.toHaveBeenCalled()
    expect(respond).toHaveBeenCalled()
    expect(conversationService.setModel).toHaveBeenCalledWith(sessionId, 'future-codex-model')
  })

  it('does not accept a Fast mode flag on non-OAuth runtime selections', async () => {
    mockSavedDeepSeekProvider()
    const sessionId = `fast-other-provider-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    spyOn(sessionService, 'getSessionLaunchInfo').mockResolvedValue({
      filePath: '/tmp/fast-other.jsonl', projectDir: '/tmp', workDir: '/tmp', transcriptMessageCount: 0,
      customTitle: null, runtimeProviderId: 'deepseek', runtimeModelId: 'deepseek-v4-flash',
    })
    spyOn(sessionService, 'appendSessionMetadata').mockResolvedValue()
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('/tmp')
    spyOn(conversationService, 'hasSession').mockReturnValue(false)
    handleWebSocket.open(ws)
    handleWebSocket.message(ws, JSON.stringify({ type: 'set_runtime_config', providerId: 'deepseek', modelId: 'deepseek-v4-flash', openAIFastMode: true }))
    for (let attempt = 0; attempt < 30 && !ws.sent.some(payload => JSON.parse(payload).type === 'runtime_config_applied'); attempt++) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    expect(await getRuntimeSettings(sessionId)).toMatchObject({ providerId: 'deepseek', openAIFastMode: false })
    expect(ws.sent.map(payload => JSON.parse(payload)).find(message => message.type === 'runtime_config_applied')?.openAIFastMode).toBeUndefined()
    expect(sessionService.appendSessionMetadata).toHaveBeenCalledWith(sessionId, expect.objectContaining({ openAIFastMode: false }))
  })

  it('preserves effort through a same-provider model-only plan approval and session restoration', async () => {
    mockSavedDeepSeekProvider()
    const sessionId = `plan-same-provider-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)

    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getPendingPermissionToolName').mockReturnValue('ExitPlanMode')
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('/tmp')
    spyOn(conversationService, 'setModel').mockResolvedValue(true)
    spyOn(conversationService, 'respondToPermission').mockReturnValue(true)
    const launchInfo = {
      filePath: '/tmp/plan-session.jsonl',
      projectDir: '/tmp',
      workDir: '/tmp',
      transcriptMessageCount: 0,
      customTitle: null,
      runtimeProviderId: 'deepseek',
      runtimeModelId: 'deepseek-v4-pro',
      effortLevel: 'high',
    }
    spyOn(sessionService, 'getSessionLaunchInfo').mockImplementation(async () => launchInfo)
    spyOn(sessionService, 'appendSessionMetadata').mockImplementation(async (_id, metadata) => {
      Object.assign(launchInfo, metadata)
    })
    const startSession = spyOn(conversationService, 'startSession').mockResolvedValue()
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})

    handleWebSocket.open(ws)
    handleWebSocket.message(ws, JSON.stringify({
      type: 'permission_response',
      requestId: 'perm-plan-1',
      allowed: true,
      runtimeOverride: {
        providerId: 'deepseek',
        modelId: 'deepseek-v4-flash',
      },
    }))
    await flushMicrotasks(30)

    expect(conversationService.setModel).toHaveBeenCalledWith(sessionId, 'deepseek-v4-flash')
    expect(conversationService.respondToPermission).toHaveBeenCalledWith(
      sessionId,
      'perm-plan-1',
      true,
      undefined,
      undefined,
      undefined,
      undefined,
    )
    expect(sessionService.appendSessionMetadata).toHaveBeenCalledWith(sessionId, {
      workDir: '/tmp',
      runtimeProviderId: 'deepseek',
      runtimeModelId: 'deepseek-v4-flash',
      effortLevel: 'high',
      openAIFastMode: false,
    })
    expect(startSession).not.toHaveBeenCalled()
    expect(stopSession).not.toHaveBeenCalled()
    expect(ws.sent.map(payload => JSON.parse(payload))).toContainEqual({
      type: 'runtime_config_applied',
      providerId: 'deepseek',
      modelId: 'deepseek-v4-flash',
      effortLevel: 'high',
      requestedConfig: { providerId: 'deepseek', modelId: 'deepseek-v4-flash' },
    })
    expect(await getRuntimeSettings(sessionId)).toMatchObject({ model: 'deepseek-v4-flash', effort: 'high' })
    closeSessionConnection(sessionId)
    expect(await getRuntimeSettings(sessionId)).toMatchObject({ model: 'deepseek-v4-flash', effort: 'high' })
  })

  it('rejects a deleted provider in side-chat plan approval before default fallback', async () => {
    const sessionId = `side-plan-provider-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    spyOn(sideChatRegistry, 'getSideChat').mockReturnValue({
      sessionId,
      parentSessionId: 'parent-plan',
      cliSessionId: 'side-plan-cli',
      resumePath: '/tmp/side-plan.jsonl',
      resumeAt: 'plan-boundary',
      createdAt: new Date().toISOString(),
      started: true,
      closed: false,
      launchInfo: {
        filePath: '/tmp/side-plan.jsonl',
        projectDir: '/tmp',
        workDir: '/tmp',
        transcriptMessageCount: 0,
        customTitle: null,
        runtimeProviderId: null,
        runtimeModelId: 'claude-sonnet-5',
      },
    })
    spyOn(conversationService, 'getPendingPermissionToolName').mockReturnValue('ExitPlanMode')
    const setModel = spyOn(conversationService, 'setModel').mockResolvedValue(true)
    const approve = spyOn(conversationService, 'respondToPermission').mockReturnValue(true)
    const listProviders = spyOn(ProviderService.prototype, 'listProviders').mockResolvedValue({
      providers: [], activeId: null, providerOrder: [],
    })

    handleWebSocket.message(ws, JSON.stringify({
      type: 'permission_response',
      requestId: 'side-plan-approval',
      allowed: true,
      runtimeOverride: { providerId: 'deleted-provider', modelId: 'old-model' },
    }))
    await flushMicrotasks()

    expect(ws.sent.map(payload => JSON.parse(payload))).toContainEqual(expect.objectContaining({
      type: 'error', code: 'SIDE_CHAT_RUNTIME_RESTART_UNAVAILABLE', permissionRequestId: 'side-plan-approval',
    }))
    expect(listProviders).not.toHaveBeenCalled()
    expect(setModel).not.toHaveBeenCalled()
    expect(approve).not.toHaveBeenCalled()
  })

  it('approves ExitPlanMode with a cross-provider switch via restart and auto-continue', async () => {
    const sessionId = `plan-cross-provider-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)

    let sessionRunning = true
    spyOn(conversationService, 'hasSession').mockImplementation(() => sessionRunning)
    spyOn(conversationService, 'getPendingPermissionToolName').mockReturnValue('ExitPlanMode')
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('/tmp')
    spyOn(conversationService, 'respondToPermission').mockReturnValue(true)
    spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    spyOn(conversationService, 'stopSession').mockImplementation(() => {
      sessionRunning = false
    })
    spyOn(conversationService, 'sendMessage').mockResolvedValue(true)
    spyOn(conversationService, 'startSession').mockImplementation(async () => {
      sessionRunning = true
    })
    spyOn(sessionService, 'getSessionLaunchInfo').mockResolvedValue({
      filePath: '/tmp/plan-session.jsonl',
      projectDir: '/tmp',
      workDir: '/tmp',
      transcriptMessageCount: 0,
      customTitle: null,
      runtimeProviderId: 'deepseek',
      runtimeModelId: 'deepseek-v4-pro',
    })
    spyOn(sessionService, 'appendSessionMetadata').mockResolvedValue(undefined)
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue(null)
    spyOn(sessionService, 'shouldPersistSession').mockReturnValue(false)
    const consoleError = spyOn(console, 'error').mockImplementation(() => {})

    const outputCallbacks = new Set<(msg: any) => void>()
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.add(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((_sid, callback) => {
      outputCallbacks.delete(callback)
    })

    handleWebSocket.open(ws)
    // The approval bar sits on an active turn: the CLI is blocked waiting for
    // this permission, so stop_generation must interrupt it before restart.
    __markActiveTurnForTests(sessionId)
    handleWebSocket.message(ws, JSON.stringify({
      type: 'permission_response',
      requestId: 'perm-plan-2',
      allowed: true,
      runtimeOverride: {
        providerId: null,
        modelId: 'claude-sonnet-5',
      },
    }))
    await flushMicrotasks(30)

    expect(consoleError).not.toHaveBeenCalled()

    const errorMessage = ws.sent
      .map((payload) => JSON.parse(payload))
      .find((msg) => msg.type === 'error')
    expect(errorMessage).toBeUndefined()

    expect(conversationService.respondToPermission).toHaveBeenCalledWith(
      sessionId,
      'perm-plan-2',
      true,
      undefined,
      undefined,
      undefined,
      undefined,
    )
    expect(conversationService.sendInterrupt).toHaveBeenCalledWith(sessionId, { teamPauseCause: 'system' })

    // The CLI writes the interrupted result, then the restart runs.
    for (const callback of outputCallbacks) {
      callback({ type: 'result', subtype: 'success', is_error: false })
    }
    await flushMicrotasks(30)
    await new Promise((resolve) => setTimeout(resolve, 100))
    await flushMicrotasks(30)

    // A runtime restart replaces only the lead's process; approved team
    // members are independent processes and keep working.
    expect(conversationService.stopSession).toHaveBeenCalledWith(sessionId, { keepTeamWorkers: true })
    expect(conversationService.startSession).toHaveBeenCalledWith(
      sessionId,
      '/tmp',
      expect.stringContaining(`/sdk/${sessionId}`),
      expect.objectContaining({
        providerId: null,
        model: 'claude-sonnet-5',
      }),
    )
    expect(conversationService.sendMessage).toHaveBeenCalledWith(
      sessionId,
      'The plan is approved. Continue with the implementation.',
      undefined,
      expect.objectContaining({ canSend: expect.any(Function) }),
    )
  })

  it('broadcasts permission_mode_changed after cross-provider plan approval with explicit setMode', async () => {
    const sessionId = `plan-cross-explicit-mode-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)

    let sessionRunning = true
    const launchInfo: Record<string, unknown> = {
      filePath: '/tmp/plan-session.jsonl',
      projectDir: '/tmp',
      workDir: '/tmp',
      transcriptMessageCount: 1,
      customTitle: null,
      permissionMode: 'plan',
      runtimeProviderId: 'deepseek',
      runtimeModelId: 'deepseek-v4-pro',
    }
    spyOn(conversationService, 'hasSession').mockImplementation(() => sessionRunning)
    spyOn(conversationService, 'getPendingPermissionToolName').mockReturnValue('ExitPlanMode')
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('/tmp')
    spyOn(conversationService, 'getSessionPermissionMode').mockReturnValue('plan')
    spyOn(conversationService, 'respondToPermission').mockReturnValue(true)
    spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    spyOn(conversationService, 'stopSession').mockImplementation(() => {
      sessionRunning = false
    })
    spyOn(conversationService, 'sendMessage').mockResolvedValue(true)
    spyOn(conversationService, 'startSession').mockImplementation(async () => {
      sessionRunning = true
    })
    spyOn(sessionService, 'getSessionLaunchInfo').mockImplementation(async () => launchInfo as any)
    spyOn(sessionService, 'appendSessionMetadata').mockImplementation(async (_id, metadata) => {
      Object.assign(launchInfo, metadata)
    })
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue(null)
    spyOn(sessionService, 'shouldPersistSession').mockReturnValue(false)

    const outputCallbacks = new Set<(msg: any) => void>()
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.add(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((_sid, callback) => {
      outputCallbacks.delete(callback)
    })

    handleWebSocket.open(ws)
    __markActiveTurnForTests(sessionId)
    handleWebSocket.message(ws, JSON.stringify({
      type: 'permission_response',
      requestId: 'perm-plan-bypass',
      allowed: true,
      permissionUpdates: [{ type: 'setMode', mode: 'bypassPermissions', destination: 'session' }],
      runtimeOverride: {
        providerId: null,
        modelId: 'claude-sonnet-5',
      },
    }))
    await flushMicrotasks(30)

    // Even if the interrupted CLI exits without emitting a status broadcast,
    // restartSessionWithRuntimeConfig must still sync the client's permission mode.
    for (const callback of [...outputCallbacks]) {
      callback({ type: 'result', subtype: 'success', is_error: false })
    }
    await flushMicrotasks(30)
    await new Promise((resolve) => setTimeout(resolve, 100))
    await flushMicrotasks(30)

    expect(conversationService.startSession).toHaveBeenCalledWith(
      sessionId,
      '/tmp',
      expect.stringContaining(`/sdk/${sessionId}`),
      expect.objectContaining({
        providerId: null,
        model: 'claude-sonnet-5',
        permissionMode: 'bypassPermissions',
      }),
    )
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'permission_mode_changed',
      mode: 'bypassPermissions',
    })
  })

  it('captures pre-interrupt permission mode broadcast on plain cross-provider plan approval', async () => {
    const sessionId = `plan-cross-restored-mode-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)

    let sessionRunning = true
    const launchInfo: Record<string, unknown> = {
      filePath: '/tmp/plan-session.jsonl',
      projectDir: '/tmp',
      workDir: '/tmp',
      transcriptMessageCount: 1,
      customTitle: null,
      permissionMode: 'plan',
      runtimeProviderId: 'deepseek',
      runtimeModelId: 'deepseek-v4-pro',
    }
    spyOn(conversationService, 'hasSession').mockImplementation(() => sessionRunning)
    spyOn(conversationService, 'getPendingPermissionToolName').mockReturnValue('ExitPlanMode')
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('/tmp')
    spyOn(conversationService, 'getSessionPermissionMode').mockReturnValue('plan')
    spyOn(conversationService, 'recordSessionPermissionMode').mockReturnValue(true)
    spyOn(conversationService, 'respondToPermission').mockReturnValue(true)
    spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    spyOn(conversationService, 'stopSession').mockImplementation(() => {
      sessionRunning = false
    })
    spyOn(conversationService, 'sendMessage').mockResolvedValue(true)
    spyOn(conversationService, 'startSession').mockImplementation(async () => {
      sessionRunning = true
    })
    spyOn(sessionService, 'getSessionLaunchInfo').mockImplementation(async () => launchInfo as any)
    spyOn(sessionService, 'appendSessionMetadata').mockImplementation(async (_id, metadata) => {
      Object.assign(launchInfo, metadata)
    })
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue(null)
    spyOn(sessionService, 'shouldPersistSession').mockReturnValue(false)

    const outputCallbacks = new Set<(msg: any) => void>()
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.add(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((_sid, callback) => {
      outputCallbacks.delete(callback)
    })

    handleWebSocket.open(ws)
    __markActiveTurnForTests(sessionId)
    handleWebSocket.message(ws, JSON.stringify({
      type: 'permission_response',
      requestId: 'perm-plan-plain-restore',
      allowed: true,
      runtimeOverride: {
        providerId: null,
        modelId: 'claude-sonnet-5',
      },
    }))
    await flushMicrotasks(30)

    // ExitPlanMode on the old CLI restores prePlanMode ('acceptEdits') while Stop
    // is already active, then finishes with the interrupted result.
    for (const callback of [...outputCallbacks]) {
      callback({ type: 'system', subtype: 'status', status: null, permissionMode: 'acceptEdits' })
      callback({ type: 'result', subtype: 'success', is_error: false })
    }
    await flushMicrotasks(30)
    await new Promise((resolve) => setTimeout(resolve, 100))
    await flushMicrotasks(30)

    expect(conversationService.startSession).toHaveBeenCalledWith(
      sessionId,
      '/tmp',
      expect.stringContaining(`/sdk/${sessionId}`),
      expect.objectContaining({
        providerId: null,
        model: 'claude-sonnet-5',
        permissionMode: 'acceptEdits',
      }),
    )
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'permission_mode_changed',
      mode: 'acceptEdits',
    })
  })

  it('exits plan mode to default when plain cross-provider plan approval is interrupted before broadcast', async () => {
    const sessionId = `plan-cross-plain-fallback-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)

    let sessionRunning = true
    const launchInfo: Record<string, unknown> = {
      filePath: '/tmp/plan-session.jsonl',
      projectDir: '/tmp',
      workDir: '/tmp',
      transcriptMessageCount: 1,
      customTitle: null,
      permissionMode: 'plan',
      runtimeProviderId: 'deepseek',
      runtimeModelId: 'deepseek-v4-pro',
    }
    spyOn(conversationService, 'hasSession').mockImplementation(() => sessionRunning)
    spyOn(conversationService, 'getPendingPermissionToolName').mockReturnValue('ExitPlanMode')
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('/tmp')
    spyOn(conversationService, 'getSessionPermissionMode').mockReturnValue('plan')
    spyOn(conversationService, 'respondToPermission').mockReturnValue(true)
    spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    spyOn(conversationService, 'stopSession').mockImplementation(() => {
      sessionRunning = false
    })
    spyOn(conversationService, 'sendMessage').mockResolvedValue(true)
    spyOn(conversationService, 'startSession').mockImplementation(async () => {
      sessionRunning = true
    })
    spyOn(sessionService, 'getSessionLaunchInfo').mockImplementation(async () => launchInfo as any)
    spyOn(sessionService, 'appendSessionMetadata').mockImplementation(async (_id, metadata) => {
      Object.assign(launchInfo, metadata)
    })
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue(null)
    spyOn(sessionService, 'shouldPersistSession').mockReturnValue(false)

    const outputCallbacks = new Set<(msg: any) => void>()
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.add(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((_sid, callback) => {
      outputCallbacks.delete(callback)
    })

    handleWebSocket.open(ws)
    __markActiveTurnForTests(sessionId)
    handleWebSocket.message(ws, JSON.stringify({
      type: 'permission_response',
      requestId: 'perm-plan-plain-fallback',
      allowed: true,
      runtimeOverride: {
        providerId: null,
        modelId: 'claude-sonnet-5',
      },
    }))
    await flushMicrotasks(30)

    // No permissionMode broadcast arrived before the interrupted result.
    for (const callback of [...outputCallbacks]) {
      callback({ type: 'result', subtype: 'success', is_error: false })
    }
    await flushMicrotasks(30)
    await new Promise((resolve) => setTimeout(resolve, 100))
    await flushMicrotasks(30)

    expect(launchInfo.permissionMode).toBe('default')
    expect(conversationService.startSession).toHaveBeenCalledWith(
      sessionId,
      '/tmp',
      expect.stringContaining(`/sdk/${sessionId}`),
      expect.objectContaining({
        providerId: null,
        model: 'claude-sonnet-5',
        permissionMode: 'default',
      }),
    )
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'permission_mode_changed',
      mode: 'default',
    })
  })

  it('switches the planning model in-process before denying ExitPlanMode on Keep planning', async () => {
    mockSavedDeepSeekProvider()
    const sessionId = `plan-keep-same-provider-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const callOrder: string[] = []

    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getPendingPermissionToolName').mockReturnValue('ExitPlanMode')
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('/tmp')
    spyOn(conversationService, 'setModel').mockImplementation(async () => {
      callOrder.push('setModel')
      return true
    })
    spyOn(conversationService, 'respondToPermission').mockImplementation(() => {
      callOrder.push('respondToPermission')
      return true
    })
    const launchInfo = {
      filePath: '/tmp/plan-session.jsonl',
      projectDir: '/tmp',
      workDir: '/tmp',
      transcriptMessageCount: 0,
      customTitle: null,
      permissionMode: 'plan',
      runtimeProviderId: 'deepseek',
      runtimeModelId: 'deepseek-v4-pro',
      effortLevel: 'high',
    }
    spyOn(sessionService, 'getSessionLaunchInfo').mockImplementation(async () => launchInfo)
    spyOn(sessionService, 'appendSessionMetadata').mockImplementation(async (_id, metadata) => {
      Object.assign(launchInfo, metadata)
    })
    const startSession = spyOn(conversationService, 'startSession').mockResolvedValue()
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})

    handleWebSocket.open(ws)
    handleWebSocket.message(ws, JSON.stringify({
      type: 'permission_response',
      requestId: 'perm-plan-keep-1',
      allowed: false,
      denyMessage: 'Use migrating adapters instead of a full rewrite.',
      runtimeOverride: {
        providerId: 'deepseek',
        modelId: 'deepseek-v4-flash',
      },
    }))
    await flushMicrotasks(30)

    expect(callOrder).toEqual(['setModel', 'respondToPermission'])
    expect(conversationService.setModel).toHaveBeenCalledWith(sessionId, 'deepseek-v4-flash')
    expect(conversationService.respondToPermission).toHaveBeenCalledWith(
      sessionId,
      'perm-plan-keep-1',
      false,
      undefined,
      undefined,
      'Use migrating adapters instead of a full rewrite.',
      undefined,
    )
    expect(startSession).not.toHaveBeenCalled()
    expect(stopSession).not.toHaveBeenCalled()
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'runtime_config_applied',
      providerId: 'deepseek',
      modelId: 'deepseek-v4-flash',
      effortLevel: 'high',
      requestedConfig: { providerId: 'deepseek', modelId: 'deepseek-v4-flash' },
    })
    expect(await getRuntimeSettings(sessionId)).toMatchObject({
      permissionMode: 'plan',
      model: 'deepseek-v4-flash',
      effort: 'high',
    })
  })

  it('denies ExitPlanMode with a cross-provider switch via restart in plan mode and auto-revision', async () => {
    const sessionId = `plan-keep-cross-provider-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)

    let sessionRunning = true
    const launchInfo: Record<string, unknown> = {
      filePath: '/tmp/plan-session.jsonl',
      projectDir: '/tmp',
      workDir: '/tmp',
      transcriptMessageCount: 0,
      customTitle: null,
      runtimeProviderId: 'deepseek',
      runtimeModelId: 'deepseek-v4-pro',
    }
    spyOn(conversationService, 'hasSession').mockImplementation(() => sessionRunning)
    spyOn(conversationService, 'getPendingPermissionToolName').mockReturnValue('ExitPlanMode')
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('/tmp')
    spyOn(conversationService, 'respondToPermission').mockReturnValue(true)
    spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    spyOn(conversationService, 'stopSession').mockImplementation(() => {
      sessionRunning = false
    })
    spyOn(conversationService, 'sendMessage').mockResolvedValue(true)
    spyOn(conversationService, 'startSession').mockImplementation(async () => {
      sessionRunning = true
    })
    spyOn(sessionService, 'getSessionLaunchInfo').mockImplementation(async () => launchInfo as any)
    spyOn(sessionService, 'appendSessionMetadata').mockImplementation(async (_id, metadata) => {
      Object.assign(launchInfo, metadata)
    })
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue(null)
    spyOn(sessionService, 'shouldPersistSession').mockReturnValue(false)
    const consoleError = spyOn(console, 'error').mockImplementation(() => {})

    const outputCallbacks = new Set<(msg: any) => void>()
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.add(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((_sid, callback) => {
      outputCallbacks.delete(callback)
    })

    handleWebSocket.open(ws)
    __markActiveTurnForTests(sessionId)
    handleWebSocket.message(ws, JSON.stringify({
      type: 'permission_response',
      requestId: 'perm-plan-keep-2',
      allowed: false,
      denyMessage: 'Keep backwards compatibility for old clients.',
      runtimeOverride: {
        providerId: null,
        modelId: 'claude-sonnet-5',
      },
    }))
    await flushMicrotasks(30)

    expect(consoleError).not.toHaveBeenCalled()
    expect(conversationService.respondToPermission).toHaveBeenCalledWith(
      sessionId,
      'perm-plan-keep-2',
      false,
      undefined,
      undefined,
      'Keep backwards compatibility for old clients.',
      undefined,
    )
    expect(conversationService.sendInterrupt).toHaveBeenCalledWith(sessionId, { teamPauseCause: 'system' })

    for (const callback of outputCallbacks) {
      callback({ type: 'result', subtype: 'success', is_error: false })
    }
    await flushMicrotasks(30)
    await new Promise((resolve) => setTimeout(resolve, 100))
    await flushMicrotasks(30)

    expect(conversationService.stopSession).toHaveBeenCalledWith(sessionId, { keepTeamWorkers: true })
    expect(conversationService.startSession).toHaveBeenCalledWith(
      sessionId,
      '/tmp',
      expect.stringContaining(`/sdk/${sessionId}`),
      expect.objectContaining({
        providerId: null,
        model: 'claude-sonnet-5',
        permissionMode: 'plan',
      }),
    )
    expect(conversationService.sendMessage).toHaveBeenCalledWith(
      sessionId,
      'Stay in plan mode. Revise the plan to address this feedback and present it again for approval:\nKeep backwards compatibility for old clients.',
      undefined,
      expect.objectContaining({ canSend: expect.any(Function) }),
    )
  })

  it('auto-revises without feedback suffix when cross-provider Keep planning has no denyMessage', async () => {
    const sessionId = `plan-keep-cross-empty-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)

    let sessionRunning = true
    const launchInfo: Record<string, unknown> = {
      filePath: '/tmp/plan-session.jsonl',
      projectDir: '/tmp',
      workDir: '/tmp',
      transcriptMessageCount: 0,
      customTitle: null,
      runtimeProviderId: 'deepseek',
      runtimeModelId: 'deepseek-v4-pro',
    }
    spyOn(conversationService, 'hasSession').mockImplementation(() => sessionRunning)
    spyOn(conversationService, 'getPendingPermissionToolName').mockReturnValue('ExitPlanMode')
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('/tmp')
    spyOn(conversationService, 'respondToPermission').mockReturnValue(true)
    spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    spyOn(conversationService, 'stopSession').mockImplementation(() => {
      sessionRunning = false
    })
    spyOn(conversationService, 'sendMessage').mockResolvedValue(true)
    spyOn(conversationService, 'startSession').mockImplementation(async () => {
      sessionRunning = true
    })
    spyOn(sessionService, 'getSessionLaunchInfo').mockImplementation(async () => launchInfo as any)
    spyOn(sessionService, 'appendSessionMetadata').mockImplementation(async (_id, metadata) => {
      Object.assign(launchInfo, metadata)
    })
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue(null)
    spyOn(sessionService, 'shouldPersistSession').mockReturnValue(false)

    const outputCallbacks = new Set<(msg: any) => void>()
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.add(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((_sid, callback) => {
      outputCallbacks.delete(callback)
    })

    handleWebSocket.open(ws)
    __markActiveTurnForTests(sessionId)
    handleWebSocket.message(ws, JSON.stringify({
      type: 'permission_response',
      requestId: 'perm-plan-keep-3',
      allowed: false,
      runtimeOverride: {
        providerId: null,
        modelId: 'claude-sonnet-5',
      },
    }))
    await flushMicrotasks(30)
    for (const callback of outputCallbacks) {
      callback({ type: 'result', subtype: 'success', is_error: false })
    }
    await flushMicrotasks(30)
    await new Promise((resolve) => setTimeout(resolve, 100))
    await flushMicrotasks(30)

    expect(conversationService.sendMessage).toHaveBeenCalledWith(
      sessionId,
      'Stay in plan mode. Revise the plan and present it again for approval.',
      undefined,
      expect.objectContaining({ canSend: expect.any(Function) }),
    )
  })

  it.each(['rejects', 'loses the CLI'] as const)('keeps the permission pending when the in-process model switch %s', async (failure) => {
    mockSavedDeepSeekProvider()
    const sessionId = `plan-set-model-fail-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)

    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getPendingPermissionToolName').mockReturnValue('ExitPlanMode')
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('/tmp')
    const setModel = spyOn(conversationService, 'setModel')
    if (failure === 'rejects') setModel.mockRejectedValue(new Error('model unavailable'))
    else setModel.mockResolvedValue(false)
    spyOn(conversationService, 'respondToPermission').mockReturnValue(true)
    spyOn(sessionService, 'getSessionLaunchInfo').mockResolvedValue({
      filePath: '/tmp/plan-session.jsonl',
      projectDir: '/tmp',
      workDir: '/tmp',
      transcriptMessageCount: 0,
      customTitle: null,
      runtimeProviderId: 'deepseek',
      runtimeModelId: 'deepseek-v4-pro',
    })
    spyOn(sessionService, 'appendSessionMetadata').mockResolvedValue(undefined)

    handleWebSocket.open(ws)
    handleWebSocket.message(ws, JSON.stringify({
      type: 'permission_response',
      requestId: 'perm-plan-3',
      allowed: true,
      runtimeOverride: {
        providerId: 'deepseek',
        modelId: 'deepseek-v4-flash',
      },
    }))
    await flushMicrotasks(30)

    expect(conversationService.setModel).toHaveBeenCalledWith(sessionId, 'deepseek-v4-flash')
    expect(conversationService.respondToPermission).not.toHaveBeenCalled()
    expect(sessionService.appendSessionMetadata).not.toHaveBeenCalled()
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'error',
      message: 'Failed to apply the execution model. The plan is still waiting for approval.',
      code: 'RUNTIME_CONFIG_INVALID',
      permissionRequestId: 'perm-plan-3',
    })
  })

  it('only forwards boundary resolutions while Stop gates late unscoped output', () => {
    const sessionId = `permission-stop-resolution-${crypto.randomUUID()}`
    const first = makeClientSocket(sessionId)
    const second = makeClientSocket(sessionId)
    const outputCallbacks = new Set<(cliMsg: any) => void>()
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.add(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((_sid, callback) => {
      outputCallbacks.delete(callback)
    })
    spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)

    handleWebSocket.open(first)
    handleWebSocket.open(second)
    __markActiveTurnForTests(sessionId)
    handleWebSocket.message(first, JSON.stringify({ type: 'stop_generation' }))
    first.sent.length = 0
    second.sent.length = 0

    for (const callback of [...outputCallbacks]) {
      callback({ type: 'system', subtype: 'status', status: null })
      callback({
        type: 'control_request',
        request_id: 'late-permission-after-stop',
        request: {
          subtype: 'can_use_tool',
          tool_name: 'Bash',
          input: { command: 'echo stale' },
        },
      })
      callback({
        type: 'system',
        subtype: 'task_progress',
        task_id: 'late-agent-progress-after-stop',
        task_type: 'local_agent',
        description: 'Stale Agent progress',
      })
    }

    const cancellation = {
      type: 'control_cancel_request',
      request_id: 'permission-cancelled-by-stop',
    }
    for (const callback of [...outputCallbacks]) callback(cancellation)

    for (const ws of [first, second]) {
      const sent = ws.sent.map((payload) => JSON.parse(payload))
      expect(sent).not.toContainEqual(expect.objectContaining({
        type: 'permission_request',
        requestId: 'late-permission-after-stop',
      }))
      expect(sent).not.toContainEqual(expect.objectContaining({
        type: 'status',
        state: 'thinking',
      }))
      expect(sent).not.toContainEqual(expect.objectContaining({
        type: 'status',
        state: 'tool_executing',
      }))
      expect(sent).not.toContainEqual(expect.objectContaining({
        type: 'system_notification',
        subtype: 'task_progress',
      }))
      expect(sent).toContainEqual({
        type: 'permission_resolved',
        requestId: 'permission-cancelled-by-stop',
        permissionType: 'tool',
      })
    }
  })

  it('keeps disconnected sessions alive longer while user input is pending', () => {
    const sessionId = `permission-disconnect-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const setTimeoutSpy = spyOn(globalThis, 'setTimeout').mockImplementation(() => 0 as any)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([
      {
        requestId: 'request-ask-1',
        toolName: 'AskUserQuestion',
        toolUseId: 'tool-ask-1',
        input: { questions: [] },
      },
    ])

    handleWebSocket.open(ws)
    setTimeoutSpy.mockClear()

    handleWebSocket.close(ws, 1006, 'renderer reconnecting')

    expect(setTimeoutSpy).toHaveBeenCalled()
    expect(setTimeoutSpy.mock.calls[0]?.[1]).toBeGreaterThan(30_000)
  })

  it('bounds an active turn waiting on permission after the last client disconnects', () => {
    const sessionId = `active-permission-disconnect-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const setTimeoutSpy = spyOn(globalThis, 'setTimeout').mockImplementation(() => 0 as any)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([
      {
        requestId: 'request-bash-1',
        toolName: 'Bash',
        input: { command: 'echo hello' },
      },
    ])
    let turnCompleteCallback: ((cliMsg: any) => void) | null = null
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      turnCompleteCallback = callback
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})

    handleWebSocket.open(ws)
    __markActiveTurnForTests(sessionId)
    setTimeoutSpy.mockClear()

    handleWebSocket.close(ws, 1006, 'permission prompt abandoned')

    expect(setTimeoutSpy).toHaveBeenCalledTimes(1)
    expect(setTimeoutSpy.mock.calls[0]?.[1]).toBe(31 * 60_000)
    expect(turnCompleteCallback).not.toBeNull()

    const expirePermissionWait = setTimeoutSpy.mock.calls[0]?.[0] as (() => void) | undefined
    expirePermissionWait?.()
    expect(stopSession).toHaveBeenCalledWith(sessionId)
  })

  it('starts the permission cleanup bound when disconnect happens before the turn is sent', () => {
    const sessionId = `late-permission-disconnect-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const setTimeoutSpy = spyOn(globalThis, 'setTimeout').mockImplementation(() => 0 as any)
    const pendingRequests = spyOn(conversationService, 'getPendingPermissionRequests')
      .mockReturnValue([])
    let turnOutputCallback: ((cliMsg: any) => void) | null = null
    let cliSessionReady = false
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      // ConversationService.onOutput is a no-op until startSession has inserted
      // the session. This was the gap hidden by the previous regression test.
      if (cliSessionReady) turnOutputCallback = callback
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})

    handleWebSocket.open(ws)
    // Mirrors the real H5 race: user_message has synchronously claimed the
    // turn, but CLI startup has not completed and messageSent is still false.
    __registerPendingUserTurnForTests(sessionId)
    setTimeoutSpy.mockClear()
    handleWebSocket.close(ws, 1006, 'renderer closed before permission prompt')

    expect(setTimeoutSpy).not.toHaveBeenCalled()
    expect(turnOutputCallback).toBeNull()

    // CLI startup finishes while the H5 tab remains closed. handleUserMessage
    // refreshes the watcher immediately before sending the queued turn.
    cliSessionReady = true
    __refreshDisconnectedTurnCleanupWatcherForTests(sessionId)
    expect(turnOutputCallback).not.toBeNull()

    pendingRequests.mockReturnValue([{
      requestId: 'late-request-1',
      toolName: 'Bash',
      input: { command: 'echo later' },
    }])
    ;(turnOutputCallback as ((cliMsg: any) => void) | null)?.({
      type: 'control_request',
      request_id: 'late-request-1',
      request: { subtype: 'can_use_tool', tool_name: 'Bash' },
    })

    expect(setTimeoutSpy).toHaveBeenCalledTimes(1)
    expect(setTimeoutSpy.mock.calls[0]?.[1]).toBe(31 * 60_000)
  })

  it('does not forward prewarm startup status to a reconnecting client', async () => {
    const sessionId = `prewarm-reconnect-${crypto.randomUUID()}`
    const second = makeClientSocket(sessionId)
    let outputCallback: ((cliMsg: any) => void) | null = null

    __markPrewarmPendingForTests(sessionId)
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getRecentSdkMessages').mockReturnValue([])
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallback = callback
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(conversationService, 'clearOutputCallbacks').mockImplementation(() => {
      outputCallback = null
    })

    handleWebSocket.open(second)
    outputCallback?.({
      type: 'stream_event',
      event: { type: 'message_start' },
    })

    const secondMessages = second.sent.map((payload) => JSON.parse(payload))
    expect(secondMessages).not.toContainEqual({ type: 'status', state: 'thinking' })
  })

  it('keeps a running session alive on disconnect and cleans up only after the turn finishes (issue #764)', () => {
    const sessionId = `running-disconnect-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const setTimeoutSpy = spyOn(globalThis, 'setTimeout')
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])

    let turnCompleteCallback: ((cliMsg: any) => void) | null = null
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, cb) => {
      turnCompleteCallback = cb
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})

    handleWebSocket.open(ws)
    __markActiveTurnForTests(sessionId)
    setTimeoutSpy.mockClear()

    // Last client disconnects while the turn is still running: no kill timer,
    // just a turn-completion watcher.
    handleWebSocket.close(ws, 1006, 'phone locked screen')
    expect(setTimeoutSpy).not.toHaveBeenCalled()
    expect(stopSession).not.toHaveBeenCalled()
    expect(turnCompleteCallback).not.toBeNull()

    // Turn finishes while still disconnected → now the idle grace timer starts.
    turnCompleteCallback?.({ type: 'result', subtype: 'success' })
    expect(setTimeoutSpy).toHaveBeenCalled()
    // Timer body still hasn't run, so the process is not killed yet.
    expect(stopSession).not.toHaveBeenCalled()
  })

  it('keeps a disconnected CLI alive through an internal Agent follow-up after the user result', () => {
    const sessionId = `cli-follow-up-disconnect-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const setTimeoutSpy = spyOn(globalThis, 'setTimeout').mockImplementation(() => 321 as any)
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'hasSession').mockReturnValue(true)

    const outputCallbacks: Array<(cliMsg: any) => void> = []
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.push(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})

    handleWebSocket.open(ws)
    outputCallbacks[0]?.({
      type: 'system',
      subtype: 'session_state_changed',
      state: 'running',
    })
    setTimeoutSpy.mockClear()

    // An SDK result can precede the CLI's internally queued Agent-summary
    // turn. The authoritative idle event, not that intermediate result, owns
    // disconnected cleanup.
    handleWebSocket.close(ws, 1006, 'runner reached its observation deadline')
    expect(setTimeoutSpy).not.toHaveBeenCalled()
    expect(stopSession).not.toHaveBeenCalled()
    expect(outputCallbacks).toHaveLength(2)

    outputCallbacks[1]?.({ type: 'result', subtype: 'success' })
    expect(setTimeoutSpy).not.toHaveBeenCalled()

    outputCallbacks[1]?.({
      type: 'system',
      subtype: 'session_state_changed',
      state: 'idle',
    })
    expect(setTimeoutSpy).toHaveBeenCalledTimes(1)
    expect(stopSession).not.toHaveBeenCalled()

    const expireIdleGrace = setTimeoutSpy.mock.calls[0]?.[0] as (() => void) | undefined
    expireIdleGrace?.()
    expect(stopSession).toHaveBeenCalledWith(sessionId)
  })

  it('keeps the last disconnected client session alive until all background tasks finish', () => {
    const sessionId = `background-task-disconnect-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId, 'pet')
    const setTimeoutSpy = spyOn(globalThis, 'setTimeout').mockImplementation(() => 0 as any)
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'hasSession').mockReturnValue(true)

    const outputCallbacks: Array<(cliMsg: any) => void> = []
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.push(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})

    handleWebSocket.open(ws)
    outputCallbacks[0]?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'agent-task-1',
      tool_use_id: 'agent-tool-1',
      description: 'Verify the desktop app',
      task_type: 'local_agent',
    })
    outputCallbacks[0]?.({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'shell-task-1',
      tool_use_id: 'shell-tool-1',
      status: 'running',
      output_file: '',
      summary: 'Running the focused tests',
    })
    setTimeoutSpy.mockClear()

    handleWebSocket.close(ws, 1000, 'pet closed')

    expect(setTimeoutSpy).not.toHaveBeenCalled()
    expect(stopSession).not.toHaveBeenCalled()
    expect(outputCallbacks).toHaveLength(2)

    outputCallbacks[1]?.({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'agent-task-1',
      tool_use_id: 'agent-tool-1',
      status: 'completed',
      output_file: '',
      summary: 'Desktop verification passed',
    })

    expect(setTimeoutSpy).toHaveBeenCalledTimes(1)
    expect(setTimeoutSpy.mock.calls[0]?.[1]).toBe(31 * 60_000)
    expect(stopSession).not.toHaveBeenCalled()

    outputCallbacks[1]?.({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'shell-task-1',
      tool_use_id: 'shell-tool-1',
      status: 'completed',
      output_file: '',
      summary: 'Focused tests passed',
    })

    expect(setTimeoutSpy).toHaveBeenCalledTimes(2)
    expect(setTimeoutSpy.mock.calls[1]?.[1]).toBe(30_000)
    expect(stopSession).not.toHaveBeenCalled()

    const expireIdleGrace = setTimeoutSpy.mock.calls[1]?.[0] as (() => void) | undefined
    expireIdleGrace?.()
    expect(stopSession).toHaveBeenCalledWith(sessionId)
  })

  it('arms disconnected cleanup after a stopped Agent bookend finishes persisting', async () => {
    const sessionId = `stopped-agent-disconnect-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId, 'pet')
    const setTimeoutSpy = spyOn(globalThis, 'setTimeout').mockImplementation(() => 789 as any)
    const clearTimeoutSpy = spyOn(globalThis, 'clearTimeout').mockImplementation(() => {})
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    const requestControl = spyOn(conversationService, 'requestControl').mockResolvedValue({})
    const archiveRemoteSession = spyOn(teleportApi, 'archiveRemoteSession').mockResolvedValue()
    const outputCallbacks: Array<(cliMsg: any) => void> = []
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.push(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    let resolveAppend: (() => void) | undefined
    const append = spyOn(sessionService, 'appendSessionTaskNotification')
      .mockImplementationOnce(() => new Promise<void>((resolve) => {
        resolveAppend = resolve
      }))
      .mockResolvedValue()
    __setDisconnectGraceMsForTests(1_234)

    handleWebSocket.open(ws)
    outputCallbacks[0]?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'agent-task-stop-disconnect',
      tool_use_id: 'agent-tool-stop-disconnect',
      description: 'Stop while renderer closes',
      task_type: 'local_agent',
    })
    setTimeoutSpy.mockClear()

    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    await flushMicrotasks()
    expect(append).toHaveBeenCalledTimes(1)

    handleWebSocket.close(ws, 1000, 'renderer closed during stop persistence')
    expect(outputCallbacks).toHaveLength(2)
    setTimeoutSpy.mockClear()

    resolveAppend?.()
    await flushMicrotasks()

    expect(setTimeoutSpy).toHaveBeenCalledTimes(1)
    expect(setTimeoutSpy.mock.calls[0]?.[1]).toBe(1_234)
    expect(outputCallbacks).toHaveLength(3)

    setTimeoutSpy.mockClear()
    clearTimeoutSpy.mockClear()
    outputCallbacks.at(-1)?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'late-remote-agent-after-disconnect',
      tool_use_id: 'late-remote-agent-tool-after-disconnect',
      description: 'Spawned after the stopped bookend',
      task_type: 'remote_agent',
      remote_session_id: 'late-remote-session-after-disconnect',
    })
    await flushMicrotasks()

    expect(requestControl).toHaveBeenCalledWith(sessionId, {
      subtype: 'stop_task',
      task_id: 'late-remote-agent-after-disconnect',
    }, 3_000)
    expect(archiveRemoteSession).toHaveBeenCalledWith(
      'late-remote-session-after-disconnect',
      { timeoutMs: 1_500 },
    )
    expect(clearTimeoutSpy).toHaveBeenCalledWith(789)
    expect(setTimeoutSpy.mock.calls.filter((call) => call[1] === 1_234)).toHaveLength(1)
  })

  it('persists a local Agent terminal event observed only after Stop disconnects', async () => {
    const sessionId = `stopped-local-agent-disconnect-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const outputCallbacks: Array<(cliMsg: any) => void> = []
    spyOn(globalThis, 'setTimeout').mockImplementation(() => 789 as any)
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.push(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(conversationService, 'requestControl').mockImplementation(
      () => new Promise<Record<string, unknown>>(() => {}),
    )
    const append = spyOn(sessionService, 'appendSessionTaskNotification').mockResolvedValue()

    handleWebSocket.open(ws)
    outputCallbacks[0]?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'local-agent-terminal-after-disconnect',
      tool_use_id: 'local-agent-terminal-after-disconnect-tool',
      description: 'Stop while the renderer disconnects',
      task_type: 'local_agent',
    })
    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    await flushMicrotasks()

    handleWebSocket.close(ws, 1006, 'renderer disconnected before local terminal')
    expect(outputCallbacks.length).toBeGreaterThanOrEqual(2)
    outputCallbacks.at(-1)?.({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'local-agent-terminal-after-disconnect',
      tool_use_id: 'local-agent-terminal-after-disconnect-tool',
      task_type: 'local_agent',
      status: 'stopped',
    })
    await flushMicrotasks()

    expect(append).toHaveBeenCalledWith(sessionId, expect.objectContaining({
      taskId: 'local-agent-terminal-after-disconnect',
      toolUseId: 'local-agent-terminal-after-disconnect-tool',
      status: 'stopped',
    }))
  })

  it('cancels an armed idle timer when a background task starts late', () => {
    const sessionId = `late-background-task-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId, 'pet')
    const setTimeoutSpy = spyOn(globalThis, 'setTimeout').mockImplementation(() => 123 as any)
    const clearTimeoutSpy = spyOn(globalThis, 'clearTimeout').mockImplementation(() => {})
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    const outputCallbacks: Array<(cliMsg: any) => void> = []
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.push(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})

    handleWebSocket.open(ws)
    setTimeoutSpy.mockClear()
    handleWebSocket.close(ws, 1000, 'pet closed while idle')

    expect(setTimeoutSpy).toHaveBeenCalledTimes(1)
    expect(outputCallbacks).toHaveLength(2)
    outputCallbacks[1]?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'late-task-1',
      tool_use_id: 'late-tool-1',
      description: 'Started after the idle timer was armed',
      task_type: 'local_agent',
    })

    expect(clearTimeoutSpy).toHaveBeenCalledWith(123)
    expect(stopSession).not.toHaveBeenCalled()

    outputCallbacks[1]?.({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'late-task-1',
      tool_use_id: 'late-tool-1',
      status: 'completed',
      output_file: '',
      summary: 'Late task completed',
    })

    expect(setTimeoutSpy).toHaveBeenCalledTimes(2)
    const expireIdleGrace = setTimeoutSpy.mock.calls[1]?.[0] as (() => void) | undefined
    expireIdleGrace?.()
    expect(stopSession).toHaveBeenCalledWith(sessionId)
  })

  it('keeps the pending-permission disconnect bound when a background task starts late', () => {
    const sessionId = `permission-bound-background-task-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId, 'pet')
    const setTimeoutSpy = spyOn(globalThis, 'setTimeout').mockImplementation(() => 456 as any)
    const clearTimeoutSpy = spyOn(globalThis, 'clearTimeout').mockImplementation(() => {})
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([{
      requestId: 'permission-1',
      toolName: 'Bash',
      input: { command: 'echo pending' },
    }])
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    const outputCallbacks: Array<(cliMsg: any) => void> = []
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.push(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})

    handleWebSocket.open(ws)
    __markActiveTurnForTests(sessionId)
    setTimeoutSpy.mockClear()
    clearTimeoutSpy.mockClear()
    handleWebSocket.close(ws, 1000, 'pet closed while awaiting permission')

    expect(setTimeoutSpy).toHaveBeenCalledTimes(1)
    expect(setTimeoutSpy.mock.calls[0]?.[1]).toBe(31 * 60_000)
    expect(outputCallbacks).toHaveLength(2)

    outputCallbacks[1]?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'late-task-with-permission-1',
      tool_use_id: 'late-tool-with-permission-1',
      description: 'Started while permission was pending',
      task_type: 'local_agent',
    })

    expect(clearTimeoutSpy).not.toHaveBeenCalledWith(456)
    const expirePermissionBound = setTimeoutSpy.mock.calls[0]?.[0] as (() => void) | undefined
    expirePermissionBound?.()
    expect(stopSession).toHaveBeenCalledWith(sessionId)
  })

  it('uses the configured disconnect grace period for an idle session', () => {
    const sessionId = `idle-disconnect-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    __setDisconnectGraceMsForTests(120_000)
    const setTimeoutSpy = spyOn(globalThis, 'setTimeout').mockImplementation(() => 0 as any)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])

    handleWebSocket.open(ws)
    setTimeoutSpy.mockClear()

    handleWebSocket.close(ws, 1006, 'tab closed')

    expect(setTimeoutSpy).toHaveBeenCalled()
    expect(setTimeoutSpy.mock.calls[0]?.[1]).toBe(120_000)
  })

  it('does not start the idle timer if the client reconnects before the turn finishes', () => {
    const sessionId = `reconnect-mid-turn-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const reconnected = makeClientSocket(sessionId)
    const setTimeoutSpy = spyOn(globalThis, 'setTimeout')
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'hasSession').mockReturnValue(true)

    let turnCompleteCallback: ((cliMsg: any) => void) | null = null
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, cb) => {
      turnCompleteCallback = cb
    })
    const removeOutputCallback = spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})

    handleWebSocket.open(ws)
    __markActiveTurnForTests(sessionId)
    handleWebSocket.close(ws, 1006, 'phone locked screen')
    expect(turnCompleteCallback).not.toBeNull()

    // Reconnect tears down the watcher before the turn completes.
    handleWebSocket.open(reconnected)
    expect(removeOutputCallback).toHaveBeenCalled()
    setTimeoutSpy.mockClear()

    // A late result must not schedule cleanup now that a client is back.
    turnCompleteCallback?.({ type: 'result', subtype: 'success' })
    expect(setTimeoutSpy).not.toHaveBeenCalled()
  })

  it('reports authoritative turn state when a reconnected client asks to reconcile', () => {
    const runningSessionId = `sync-running-${crypto.randomUUID()}`
    const runningSocket = makeClientSocket(runningSessionId)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])

    handleWebSocket.open(runningSocket)
    __markActiveTurnForTests(runningSessionId)
    runningSocket.sent.length = 0
    handleWebSocket.message(runningSocket, JSON.stringify({ type: 'sync_state' }))

    expect(runningSocket.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'session_state',
      turnState: 'running',
      activeBackgroundTaskIds: [],
    })

    const idleSessionId = `sync-idle-${crypto.randomUUID()}`
    const idleSocket = makeClientSocket(idleSessionId)
    handleWebSocket.open(idleSocket)
    idleSocket.sent.length = 0
    handleWebSocket.message(idleSocket, JSON.stringify({ type: 'sync_state' }))

    expect(idleSocket.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'session_state',
      turnState: 'idle',
      activeBackgroundTaskIds: [],
    })
  })

  it('terminates the desktop turn when user-message handling throws unexpectedly', async () => {
    const sessionId = `user-message-failure-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(sessionService, 'getCustomTitle').mockRejectedValue(
      new Error('metadata store unavailable'),
    )

    handleWebSocket.open(ws)
    ws.sent.length = 0
    handleWebSocket.message(ws, JSON.stringify({
      type: 'user_message',
      content: 'continue the long task',
    }))
    await new Promise((resolve) => setTimeout(resolve, 0))

    const messages = ws.sent.map((payload) => JSON.parse(payload))
    expect(messages).toContainEqual({
      type: 'error',
      message: 'The request could not be started. Please retry.',
      code: 'USER_TURN_FAILED',
      retryable: true,
    })
    expect(messages).toContainEqual({ type: 'status', state: 'idle' })

    ws.sent.length = 0
    handleWebSocket.message(ws, JSON.stringify({ type: 'sync_state' }))
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'session_state',
      turnState: 'idle',
      activeBackgroundTaskIds: [],
    })
  })

  it('delivers the first message and its title when the title lookup races a transcript rewrite', async () => {
    const sessionId = `title-history-changed-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'onOutput').mockImplementation(() => {})
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    const sendMessage = spyOn(conversationService, 'sendMessage').mockResolvedValue(true)
    const reconnectTitle = spyOn(sessionService, 'getCustomTitle').mockResolvedValue(null)
    handleWebSocket.open(ws)
    await flushMicrotasks()
    reconnectTitle.mockRestore()

    // The first metadata read is overtaken by the startup placeholder rewrite.
    let rejectRacingRead!: (error: Error) => void
    const getCustomTitle = spyOn(sessionService, 'getCustomTitle')
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectRacingRead = reject }))
      .mockResolvedValue(null)
    spyOn(sessionService, 'getSessionLaunchInfo').mockResolvedValue({
      filePath: '/tmp/fresh-session.jsonl', projectDir: '/tmp', workDir: '/tmp',
      transcriptMessageCount: 0, customTitle: null,
    })
    const appendAiTitle = spyOn(sessionService, 'appendAiTitle').mockResolvedValue(undefined)
    ws.sent.length = 0
    handleWebSocket.message(ws, JSON.stringify({ type: 'user_message', content: 'Summarize the release notes' }))
    for (let i = 0; i < 100 && !rejectRacingRead; i++) await flushMicrotasks()
    rejectRacingRead(new ApiError(409, 'Session changed during recovery; retry', 'HISTORY_CHANGED'))
    for (let i = 0; i < 200 && sendMessage.mock.calls.length === 0; i++) {
      await new Promise(resolve => setTimeout(resolve, 1))
    }
    await flushMicrotasks(30)

    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(sendMessage.mock.calls[0]?.[1]).toBe('Summarize the release notes')
    const messages = ws.sent.map(payload => JSON.parse(payload))
    expect(messages.filter(message => message.type === 'error')).toEqual([])
    expect(appendAiTitle).toHaveBeenCalledWith(sessionId, 'Summarize the release notes')
    expect(messages).toContainEqual({ type: 'session_title_updated', sessionId, title: 'Summarize the release notes' })
    expect(getCustomTitle.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('still delivers the turn when the optional title lookup keeps reporting a rewrite', async () => {
    const sessionId = `title-history-churn-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'onOutput').mockImplementation(() => {})
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    const sendMessage = spyOn(conversationService, 'sendMessage').mockResolvedValue(true)
    const reconnectTitle = spyOn(sessionService, 'getCustomTitle').mockResolvedValue(null)
    handleWebSocket.open(ws)
    await flushMicrotasks()
    reconnectTitle.mockRestore()
    spyOn(sessionService, 'getCustomTitle').mockRejectedValue(
      new ApiError(409, 'Session changed during recovery; retry', 'HISTORY_CHANGED'),
    )
    ws.sent.length = 0
    handleWebSocket.message(ws, JSON.stringify({ type: 'user_message', content: 'keep going' }))
    for (let i = 0; i < 500 && sendMessage.mock.calls.length === 0; i++) {
      await new Promise(resolve => setTimeout(resolve, 1))
    }
    await flushMicrotasks(30)

    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(ws.sent.map(payload => JSON.parse(payload)).filter(message => message.type === 'error')).toEqual([])
  })

  it('advances admission after an older failure without clearing the queued newer turn', async () => {
    const sessionId = `concurrent-user-message-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])

    const reconnectTitle = spyOn(sessionService, 'getCustomTitle').mockResolvedValue(null)
    handleWebSocket.open(ws)
    await flushMicrotasks()
    reconnectTitle.mockRestore()

    let rejectFirst!: (error: Error) => void
    let customTitleCalls = 0
    spyOn(sessionService, 'getCustomTitle').mockImplementation(() => {
      customTitleCalls++
      if (customTitleCalls === 1) {
        return new Promise((_resolve, reject) => {
          rejectFirst = reject
        })
      }
      return new Promise(() => {})
    })

    handleWebSocket.message(ws, JSON.stringify({
      type: 'user_message',
      content: 'older turn',
    }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(customTitleCalls).toBe(1)

    handleWebSocket.message(ws, JSON.stringify({
      type: 'user_message',
      content: 'newer turn',
    }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(customTitleCalls).toBe(1)

    rejectFirst(new Error('older metadata request failed'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(customTitleCalls).toBe(2)

    ws.sent.length = 0
    handleWebSocket.message(ws, JSON.stringify({ type: 'sync_state' }))
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'session_state',
      turnState: 'running',
      activeBackgroundTaskIds: [],
    })
  })

  it('reaps a non-Agent background task when the user stops a background-only session', async () => {
    const sessionId = `stop-background-only-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const outputCallbacks: Array<(cliMsg: any) => void> = []
    spyOn(globalThis, 'setTimeout').mockImplementation(() => 1 as any)
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.push(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    // The CLI reports the task as already evicted, so the Stop converges on a
    // terminal bookend rather than waiting for a notification that never comes.
    const requestControl = spyOn(conversationService, 'requestControl')
      .mockResolvedValue({ reason: 'not_found' })

    handleWebSocket.open(ws)
    outputCallbacks[0]?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'orphan-bash-1',
      tool_use_id: 'orphan-bash-tool-1',
      description: 'Background shell that outlived the turn',
      task_type: 'local_bash',
    })
    await flushMicrotasks()
    ws.sent.length = 0

    // No foreground turn and no Agent task: before this fix the non-Agent task
    // was simply never asked to stop.
    handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
    await flushMicrotasks()

    expect(requestControl).toHaveBeenCalledWith(sessionId, {
      subtype: 'stop_task',
      task_id: 'orphan-bash-1',
    })
    expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
      type: 'system_notification',
      subtype: 'task_notification',
      message: 'Background shell that outlived the turn stopped',
      data: expect.objectContaining({
        task_id: 'orphan-bash-1',
        tool_use_id: 'orphan-bash-tool-1',
        status: 'stopped',
      }),
    })
  })

  it('bounds a disconnected session kept alive only by a background task', () => {
    const sessionId = `background-task-ceiling-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    let nextTimerId = 0
    const timers: Array<{ id: number; callback: () => void; delayMs: number }> = []
    spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void, delayMs?: number) => {
      const id = ++nextTimerId
      timers.push({ id, callback, delayMs: delayMs ?? 0 })
      return id as any
    }) as any)
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    const append = spyOn(sessionService, 'appendSessionTaskNotification').mockResolvedValue()
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    const outputCallbacks: Array<(cliMsg: any) => void> = []
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.push(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})

    handleWebSocket.open(ws)
    outputCallbacks[0]?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'ceiling-bash-1',
      tool_use_id: 'ceiling-bash-tool-1',
      description: 'Never-ending background shell',
      task_type: 'local_bash',
    })
    handleWebSocket.close(ws, 1000, 'pet closed while a background task runs')
    expect(stopSession).not.toHaveBeenCalled()

    // The watcher sees the background task still running with no client left.
    outputCallbacks.at(-1)?.({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'ceiling-bash-1',
      tool_use_id: 'ceiling-bash-tool-1',
      task_type: 'local_bash',
      status: 'running',
    })

    const ceiling = timers.find((timer) => timer.delayMs === 31 * 60_000)
    expect(ceiling).toBeDefined()
    ceiling?.callback()

    expect(stopSession).toHaveBeenCalledWith(sessionId)
    expect(append).toHaveBeenCalledWith(sessionId, expect.objectContaining({
      taskId: 'ceiling-bash-1',
      toolUseId: 'ceiling-bash-tool-1',
      status: 'failed',
    }))
  })

  it('cancels the background-task ceiling when a client reconnects', () => {
    const sessionId = `background-task-ceiling-reconnect-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    let nextTimerId = 0
    const timers: Array<{ id: number; callback: () => void; delayMs: number }> = []
    spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void, delayMs?: number) => {
      const id = ++nextTimerId
      timers.push({ id, callback, delayMs: delayMs ?? 0 })
      return id as any
    }) as any)
    const clearTimeoutSpy = spyOn(globalThis, 'clearTimeout').mockImplementation(() => {})
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    const outputCallbacks: Array<(cliMsg: any) => void> = []
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.push(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})

    handleWebSocket.open(ws)
    outputCallbacks[0]?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'ceiling-bash-reconnect-1',
      tool_use_id: 'ceiling-bash-reconnect-tool-1',
      description: 'Still watched by a returning client',
      task_type: 'local_bash',
    })
    handleWebSocket.close(ws, 1000, 'pet closed while a background task runs')
    outputCallbacks.at(-1)?.({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'ceiling-bash-reconnect-1',
      tool_use_id: 'ceiling-bash-reconnect-tool-1',
      task_type: 'local_bash',
      status: 'running',
    })

    const ceiling = timers.find((timer) => timer.delayMs === 31 * 60_000)
    expect(ceiling).toBeDefined()

    const reconnected = makeClientSocket(sessionId)
    handleWebSocket.open(reconnected)
    expect(clearTimeoutSpy).toHaveBeenCalledWith(ceiling?.id)

    // Even an already-queued ceiling must not kill a session a client is using.
    ceiling?.callback()
    expect(stopSession).not.toHaveBeenCalled()
  })

  it('reaps residual background tasks when the runtime is already gone at disconnect', () => {
    const sessionId = `dead-runtime-residual-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    spyOn(globalThis, 'setTimeout').mockImplementation(() => 0 as any)
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    const append = spyOn(sessionService, 'appendSessionTaskNotification').mockResolvedValue()
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    const hasSession = spyOn(conversationService, 'hasSession').mockReturnValue(true)
    const outputCallbacks: Array<(cliMsg: any) => void> = []
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.push(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})

    handleWebSocket.open(ws)
    outputCallbacks[0]?.({
      type: 'system',
      subtype: 'task_started',
      task_id: 'residual-bash-1',
      tool_use_id: 'residual-bash-tool-1',
      description: 'Task record left behind by a dead CLI',
      task_type: 'local_bash',
    })

    // The CLI died before the renderer closed, so no completion event will ever
    // arrive to clear this record.
    hasSession.mockReturnValue(false)
    handleWebSocket.close(ws, 1006, 'renderer closed after the CLI died')

    expect(append).toHaveBeenCalledWith(sessionId, expect.objectContaining({
      taskId: 'residual-bash-1',
      toolUseId: 'residual-bash-tool-1',
      status: 'failed',
    }))
    expect(stopSession).not.toHaveBeenCalled()
  })
})

describe('prewarm idle timer active-turn guard (issue #865 follow-up)', () => {
  afterEach(() => {
    __resetWebSocketHandlerStateForTests()
    mock.restore()
  })

  // Arm the prewarm idle timer the way markPrewarmed does, and return its fire
  // callback so a test can trigger it deterministically without waiting 5 min.
  function armPrewarmIdleTimer(sessionId: string): () => void {
    const setTimeoutSpy = spyOn(globalThis, 'setTimeout').mockImplementation(
      (() => 0) as unknown as typeof setTimeout,
    )
    __markPrewarmedForTests(sessionId)
    const fire = setTimeoutSpy.mock.calls.at(-1)?.[0] as (() => void) | undefined
    if (!fire) throw new Error('prewarm idle timer was not armed')
    return fire
  }

  it('does not kill a prewarmed session once a user turn is registered, even before messageSent flips (CLI-startup blind window)', () => {
    const sessionId = `prewarm-blind-window-${crypto.randomUUID()}`
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    const fire = armPrewarmIdleTimer(sessionId)

    // The concurrent prewarm_session/user_message race: the turn is registered
    // (activeUserTurns has it) but messageSent is still false during CLI startup
    // when the idle timer fires. The old isSessionTurnActive guard was blind to
    // this window — the turn-registered guard must catch it.
    __registerPendingUserTurnForTests(sessionId)
    fire()

    expect(stopSession).not.toHaveBeenCalled()
  })

  it('does not kill a prewarmed session with a fully active (messageSent) turn', () => {
    const sessionId = `prewarm-active-turn-${crypto.randomUUID()}`
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    const fire = armPrewarmIdleTimer(sessionId)

    __markActiveTurnForTests(sessionId)
    fire()

    expect(stopSession).not.toHaveBeenCalled()
  })

  it('still reclaims a truly idle prewarmed session with no turn and no clients', () => {
    const sessionId = `prewarm-truly-idle-${crypto.randomUUID()}`
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    const fire = armPrewarmIdleTimer(sessionId)

    // No registered turn and no connected client → the reaper must still fire,
    // otherwise the timer's whole purpose (reclaiming idle prewarmed CLIs) is lost.
    fire()

    expect(stopSession).toHaveBeenCalledWith(sessionId)
  })
})

describe('resumable streams over the real session handler', () => {
  const STREAM = 'RRRRRRRRRRRRRRRRRRRRRR'
  afterEach(() => {
    __resetWebSocketHandlerStateForTests()
    __resetDisconnectGraceMsForTests()
    mock.restore()
  })

  function withOutput() {
    const callbacks = new Set<(cliMsg: any) => void>()
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'onOutput').mockImplementation((_id, callback) => { callbacks.add(callback) })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((_id, callback) => { callbacks.delete(callback) })
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue(null)
    return callbacks
  }
  const frames = (ws: { sent: string[] }) => ws.sent.map(text => JSON.parse(text) as Record<string, unknown>)

  it('a turn that finishes while the phone is away is replayed once on return, without reopening the session', async () => {
    const sessionId = `resume-${crypto.randomUUID()}`
    const callbacks = withOutput()
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    __setDisconnectGraceMsForTests(1)
    const sockets = createResumableSocketHandler(handleWebSocket, { epoch: 'test-epoch' })
    const first = makeClientSocket(sessionId)
    Object.assign(first.data, { resume: { streamId: STREAM, ack: 0 } })
    sockets.open(first)
    await flushMicrotasks()
    const seen = frames(first).filter(frame => typeof frame.seq === 'number').length
    sockets.close(first, 1006, '')
    expect(getActiveSessionIds()).toContain(sessionId)
    for (const callback of [...callbacks]) {
      callback({ type: 'result', subtype: 'success', result: 'done', usage: { input_tokens: 1, output_tokens: 1 } })
    }
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(stopSession).not.toHaveBeenCalled()

    const second = makeClientSocket(sessionId)
    Object.assign(second.data, { resume: { streamId: STREAM, ack: seen, epoch: 'test-epoch' } })
    sockets.open(second)
    const replayed = frames(second)
    expect(replayed[0]).toMatchObject({ type: 'stream_attached', resumed: true, next: seen + 1 })
    expect(replayed.filter(frame => frame.type === 'message_complete')).toHaveLength(1)
    // The handler was not reopened: no second `connected` or permission snapshot.
    expect(replayed.some(frame => frame.type === 'connected')).toBe(false)
    expect(replayed.slice(1).every(frame => typeof frame.seq === 'number' && frame.seq > seen)).toBe(true)
  })

  it('a resume the server cannot honor is refused without opening a session connection', async () => {
    const sessionId = `refused-${crypto.randomUUID()}`
    withOutput()
    const sockets = createResumableSocketHandler(handleWebSocket, { epoch: 'test-epoch' })
    const ws = makeClientSocket(sessionId)
    Object.assign(ws.data, { resume: { streamId: STREAM, ack: 3, epoch: 'test-epoch' } })
    sockets.open(ws)
    await flushMicrotasks()
    expect(frames(ws)).toEqual([{ type: 'stream_attached', v: 1, stream: STREAM, epoch: 'test-epoch', resumed: false, reason: 'expired', cack: 0, next: 1, last: 0 }])
    expect(ws.close).toHaveBeenCalledWith(4001, 'Stream not resumable')
    expect(getActiveSessionIds()).not.toContain(sessionId)
    sockets.close(ws, 4001, 'Stream not resumable')
    expect(getActiveSessionIds()).not.toContain(sessionId)
  })

  it('a socket that does not ask for a stream behaves exactly as before', async () => {
    const sessionId = `legacy-${crypto.randomUUID()}`
    withOutput()
    const sockets = createResumableSocketHandler(handleWebSocket, { epoch: 'test-epoch' })
    const plain = makeClientSocket(sessionId)
    const direct = makeClientSocket(`${sessionId}-direct`)
    sockets.open(plain)
    handleWebSocket.open(direct)
    await flushMicrotasks()
    const strip = (ws: { sent: string[] }) => ws.sent.map(text => text.replaceAll(`${sessionId}-direct`, sessionId))
    expect(plain.sent).toEqual(strip(direct))
    expect(plain.sent.some(text => text.includes('"seq"'))).toBe(false)
    sockets.close(plain, 1006, '')
    expect(getActiveSessionIds()).not.toContain(sessionId)
  })

  it('interruptUserSession stops a foreground CLI run without activeUserTurns and suppresses interrupt errors (#1917)', () => {
    const sessionId = `http-stop-cli-run-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)
    const callbacks = new Set<(cliMsg: any) => void>()
    let timeoutCallback: (() => void) | null = null
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, cb) => {
      callbacks.add(cb)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((_sid, cb) => {
      callbacks.delete(cb)
    })
    const sendInterrupt = spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    const setTimeoutSpy = spyOn(globalThis, 'setTimeout').mockImplementation(((fn: TimerHandler, ms?: number) => {
      if (ms === 3_000 && typeof fn === 'function') {
        timeoutCallback = fn as () => void
      }
      return 0 as unknown as ReturnType<typeof setTimeout>
    }) as typeof setTimeout)

    try {
      handleWebSocket.open(ws)
      for (const cb of [...callbacks]) {
        cb({ type: 'system', subtype: 'session_state_changed', state: 'running' })
      }

      interruptUserSession(sessionId)

      expect(sendInterrupt).toHaveBeenCalledWith(sessionId, { teamPauseCause: 'user' })
      expect(ws.sent.map(p => JSON.parse(p))).toContainEqual({ type: 'status', state: 'idle' })
      // Interrupted stream error must be suppressed when sessionStopRequested was set.
      expect(translateCliMessage({
        type: 'assistant',
        isApiErrorMessage: true,
        error: 'Stream ended without receiving any events',
      }, sessionId)).toEqual([])

      // 3s force-kill backstop fires if the foreground CLI run still has not exited.
      expect(timeoutCallback).not.toBeNull()
      timeoutCallback!()
      expect(stopSession).toHaveBeenCalledWith(sessionId)
    } finally {
      setTimeoutSpy.mockRestore()
    }
  })

  it('does not mute or force-kill an autonomous task-notification follow-up turn after stopSessionTurn (#1917)', async () => {
    for (const hasUserTurn of [true, false]) {
      const sessionId = `stop-turn-autonomous-followup-${hasUserTurn ? 'user' : 'cli'}-${crypto.randomUUID()}`
      const ws = makeClientSocket(sessionId)
      const callbacks = new Set<(cliMsg: any) => void>()
      const timers: Array<() => void> = []
      spyOn(conversationService, 'hasSession').mockReturnValue(true)
      spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
      spyOn(conversationService, 'onOutput').mockImplementation((_sid, cb) => {
        callbacks.add(cb)
      })
      spyOn(conversationService, 'removeOutputCallback').mockImplementation((_sid, cb) => {
        callbacks.delete(cb)
      })
      spyOn(conversationService, 'sendMessage').mockImplementation(async (_sid, _text, _attachments, options) => {
        options?.onCommitted?.()
        return true
      })
      spyOn(sessionService, 'getCustomTitle').mockResolvedValue('Existing title')
      spyOn(sessionService, 'appendSessionTaskNotification').mockResolvedValue()
      const sendInterrupt = spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
      const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})
      const setTimeoutSpy = spyOn(globalThis, 'setTimeout').mockImplementation(((fn: TimerHandler, ms?: number) => {
        if (ms === 3_000 && typeof fn === 'function') {
          timers.push(fn as () => void)
        }
        return 0 as unknown as ReturnType<typeof setTimeout>
      }) as typeof setTimeout)

      const emit = (msg: any) => {
        for (const cb of [...callbacks]) cb(msg)
      }

      try {
        handleWebSocket.open(ws)
        if (hasUserTurn) {
          handleWebSocket.message(ws, JSON.stringify({
            type: 'user_message',
            content: 'Run build in background',
          }))
          await flushMicrotasks(30)
        }

        emit({ type: 'system', subtype: 'session_state_changed', state: 'running' })
        emit({
          type: 'system',
          subtype: 'task_started',
          task_id: 'bash-survives-stop',
          tool_use_id: 'tool-bash-survives-stop',
          task_type: 'local_bash',
          description: 'Background build',
        })

        stopSessionTurn(sessionId, 'user')
        expect(sendInterrupt).toHaveBeenCalledWith(sessionId, { teamPauseCause: 'user' })
        expect(timers).toHaveLength(1)

        // Interrupted turn settles while local_bash continues running in waiting_for_agents.
        emit({
          type: 'result',
          subtype: 'error_during_execution',
          is_error: true,
          result: 'Request interrupted by user',
          usage: { input_tokens: 5, output_tokens: 2 },
        })

        // Background local_bash completes within 3s and triggers an autonomous task-notification follow-up turn.
        emit({
          type: 'system',
          subtype: 'task_notification',
          task_id: 'bash-survives-stop',
          tool_use_id: 'tool-bash-survives-stop',
          task_type: 'local_bash',
          status: 'completed',
          summary: 'Build succeeded',
        })
        await flushMicrotasks()

        ws.sent.length = 0
        emit({ type: 'system', subtype: 'init', session_id: sessionId, model: 'deepseek-reasoner', cwd: '/tmp' })
        emit({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start' } })
        emit({
          type: 'stream_event',
          parent_tool_use_id: null,
          event: {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'text', text: '' },
          },
        })
        emit({
          type: 'stream_event',
          parent_tool_use_id: null,
          event: {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: 'Autonomous follow-up summary' },
          },
        })

        expect(getSessionChatActivityState(sessionId)).toBe('running')
        const forwarded = ws.sent.map(p => JSON.parse(p))
        expect(forwarded).toContainEqual({
          type: 'content_delta',
          text: 'Autonomous follow-up summary',
        })

        // 3s force-kill timer from the earlier stopSessionTurn fires mid-follow-up:
        // it must NOT kill the CLI subprocess now running the new foreground epoch.
        timers[0]!()
        expect(stopSession).not.toHaveBeenCalled()

        emit({
          type: 'result',
          subtype: 'success',
          is_error: false,
          result: 'Autonomous follow-up summary',
          usage: { input_tokens: 10, output_tokens: 8 },
        })
        emit({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
        expect(getSessionChatActivityState(sessionId)).toBe('idle')
      } finally {
        setTimeoutSpy.mockRestore()
        __resetWebSocketHandlerStateForTests()
      }
    }
  })

  it('interruptUserSession does not leak stop latches when completely idle without WebSocket clients and schedules cleanup when stopping disconnected work (#1917)', () => {
    const idleSessionId = `http-stop-disconnected-idle-${crypto.randomUUID()}`
    markSessionChatQueued(idleSessionId)
    expect(getSessionChatActivityState(idleSessionId)).toBe('running')

    let hasLiveSession = false
    spyOn(conversationService, 'hasSession').mockImplementation(() => hasLiveSession)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})
    let nextTimerId = 1
    const liveDisconnectTimers = new Map<number, () => void>()
    __setDisconnectGraceMsForTests(1_234)
    const setTimeoutSpy = spyOn(globalThis, 'setTimeout').mockImplementation(((fn: TimerHandler, ms?: number) => {
      const id = nextTimerId++
      if (ms === 1_234 && typeof fn === 'function') {
        liveDisconnectTimers.set(id, fn as () => void)
      }
      return id as unknown as ReturnType<typeof setTimeout>
    }) as typeof setTimeout)
    const clearTimeoutSpy = spyOn(globalThis, 'clearTimeout').mockImplementation(((id?: ReturnType<typeof setTimeout>) => {
      if (typeof id === 'number') liveDisconnectTimers.delete(id)
    }) as typeof clearTimeout)

    try {
      interruptUserSession(idleSessionId)

      expect(getSessionChatActivityState(idleSessionId)).toBe('idle')
      expect(agentStopRequestedSessions.has(idleSessionId)).toBe(false)
      expect(nonAgentStopRequestedSessions.has(idleSessionId)).toBe(false)
      expect(liveDisconnectTimers.size).toBe(0)

      // Disconnected session with a live CLI runtime converges through standard disconnect cleanup.
      const liveDisconnectedSessionId = `http-stop-disconnected-live-${crypto.randomUUID()}`
      hasLiveSession = true
      __registerPendingUserTurnForTests(liveDisconnectedSessionId)
      expect(getSessionChatActivityState(liveDisconnectedSessionId)).toBe('running')

      interruptUserSession(liveDisconnectedSessionId)

      expect(getSessionChatActivityState(liveDisconnectedSessionId)).toBe('idle')
      expect(agentStopRequestedSessions.has(liveDisconnectedSessionId)).toBe(true)
      expect(liveDisconnectTimers.size).toBe(1)

      const expireDisconnectCleanup = [...liveDisconnectTimers.values()][0]!
      expireDisconnectCleanup()
      expect(stopSession).toHaveBeenCalledWith(liveDisconnectedSessionId)
      expect(agentStopRequestedSessions.has(liveDisconnectedSessionId)).toBe(false)
      expect(nonAgentStopRequestedSessions.has(liveDisconnectedSessionId)).toBe(false)
    } finally {
      clearTimeoutSpy.mockRestore()
      setTimeoutSpy.mockRestore()
      __resetDisconnectGraceMsForTests()
    }
  })

  it('reports detached Antigravity responding turns as live in snapshots, sync_state, live status, and disconnect guard', () => {
    const sessionId = `antigravity-detached-turn-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)

    let responding = true
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'isAntigravityResponding').mockImplementation((id) => id === sessionId && responding)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'onOutput').mockImplementation(() => {})
    spyOn(conversationService, 'removeOutputCallback').mockImplementation(() => {})
    spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    const stopSession = spyOn(conversationService, 'stopSession').mockImplementation(() => {})

    try {
      handleWebSocket.open(ws)

      const snapshot = ws.sent
        .map((payload) => JSON.parse(payload))
        .find((msg) => msg.type === 'permission_requests_snapshot')
      expect(snapshot).toMatchObject({
        type: 'permission_requests_snapshot',
        turnActive: true,
      })

      ws.sent.length = 0
      handleWebSocket.message(ws, JSON.stringify({ type: 'sync_state' }))
      expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
        type: 'session_state',
        turnState: 'running',
        activeBackgroundTaskIds: [],
      })
      expect(getSessionChatActivityState(sessionId)).toBe('running')

      // Disconnecting while Antigravity is still responding keeps the runtime alive.
      handleWebSocket.close(ws, 1000, 'tab switched away')
      expect(stopSession).not.toHaveBeenCalled()

      // Stop request still suppresses turnActive even before isAntigravityResponding flips false.
      const ws2 = makeClientSocket(sessionId)
      handleWebSocket.open(ws2)
      const pendingCu = [{ requestId: 'cu-req-1' }]
      spyOn(computerUseApprovalService, 'getPendingRequests').mockImplementation((id) => (
        id === sessionId ? pendingCu as any : []
      ))
      const cancelCu = spyOn(computerUseApprovalService, 'cancelSession').mockImplementation(() => {
        pendingCu.length = 0
      })
      expect(hasSessionPowerActivity()).toBe(true)
      expect(getSessionTurnState(sessionId)).toBe('blocked')
      pendingCu.length = 0
      expect(getSessionTurnState(sessionId)).toBe('running')

      pendingCu.push({ requestId: 'cu-req-2' })
      ws2.sent.length = 0
      handleWebSocket.message(ws2, JSON.stringify({ type: 'stop_generation' }))
      expect(cancelCu).toHaveBeenCalledWith(sessionId)
      expect(ws2.sent.map((payload) => JSON.parse(payload))).toContainEqual({
        type: 'permission_resolved',
        requestId: 'cu-req-2',
        permissionType: 'computer_use',
        allowed: false,
      })

      ws2.sent.length = 0
      handleWebSocket.message(ws2, JSON.stringify({ type: 'sync_state' }))
      expect(ws2.sent.map((payload) => JSON.parse(payload))).toContainEqual({
        type: 'session_state',
        turnState: 'idle',
        activeBackgroundTaskIds: [],
      })

      responding = false
      expect(getSessionChatActivityState(sessionId)).toBe('idle')
      expect(getSessionTurnState(sessionId)).toBe('idle')
    } finally {
      __resetWebSocketHandlerStateForTests()
    }
  })

  it('forwards session_state_changed idle during Stop and allows a subsequent Antigravity detached wakeup turn after Stop settles', async () => {
    const sessionId = `stop-then-wakeup-${crypto.randomUUID()}`
    const sideSessionId = `side-ephemeral-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)

    const outputCallbacks = new Set<(msg: any) => void>()
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getActiveSessions').mockReturnValue([sessionId, sideSessionId])
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    spyOn(conversationService, 'sendMessage').mockResolvedValue(true)
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('/tmp')
    spyOn(conversationService, 'onOutput').mockImplementation((sid, callback) => {
      if (sid === sessionId) outputCallbacks.add(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((sid, callback) => {
      if (sid === sessionId) outputCallbacks.delete(callback)
    })
    spyOn(sessionService, 'getSessionLaunchInfo').mockResolvedValue({
      filePath: `/tmp/${sessionId}.jsonl`,
      projectDir: '/tmp',
      workDir: '/tmp',
      transcriptMessageCount: 1,
      customTitle: 'Test',
    } as any)
    spyOn(sessionService, 'shouldPersistSession').mockReturnValue(false)

    const emit = (msg: any) => {
      for (const callback of [...outputCallbacks]) callback(msg)
    }

    try {
      handleWebSocket.open(ws)
      __markActiveTurnForTests(sideSessionId)

      // Ephemeral Side Chats are omitted from listLiveSessionActivity() and listMobileSessionActivity().
      expect(listLiveSessionActivity().map((entry) => entry.id)).not.toContain(sideSessionId)
      expect(listMobileSessionActivity().map((entry) => entry.id)).not.toContain(sideSessionId)

      // Start a normal user turn and enter cli running state, then click Stop.
      handleWebSocket.message(ws, JSON.stringify({ type: 'user_message', content: 'start work' }))
      await flushMicrotasks(20)
      emit({ type: 'system', subtype: 'session_state_changed', state: 'running' })
      expect(getSessionChatActivityState(sessionId)).toBe('running')

      ws.sent.length = 0
      handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))

      // 1) Claude CLI style: result followed by session_state_changed: idle must reach the client.
      emit({ type: 'result', subtype: 'success', is_error: false })
      emit({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
      expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual(expect.objectContaining({
        type: 'system_notification',
        subtype: 'session_state_changed',
        data: expect.objectContaining({ state: 'idle' }),
      }))
      expect(getSessionChatActivityState(sessionId)).toBe('idle')

      // 2) Antigravity style: cancelled ordinary turn finishes with ONLY `result` (no session_state_changed: idle),
      //    then a detached wakeup starts later via session_state_changed: running and streams text.
      handleWebSocket.message(ws, JSON.stringify({ type: 'user_message', content: 'second turn' }))
      await flushMicrotasks(20)
      handleWebSocket.message(ws, JSON.stringify({ type: 'stop_generation' }))
      emit({ type: 'result', subtype: 'success', is_error: false })

      ws.sent.length = 0
      emit({ type: 'system', subtype: 'session_state_changed', state: 'running' })
      emit({
        type: 'stream_event',
        parent_tool_use_id: null,
        event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Detached wakeup reply' } },
      })

      expect(getSessionChatActivityState(sessionId)).toBe('running')
      expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
        type: 'content_delta',
        text: 'Detached wakeup reply',
      })
      ws.sent.length = 0
      handleWebSocket.message(ws, JSON.stringify({ type: 'sync_state' }))
      expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
        type: 'session_state',
        turnState: 'running',
        activeBackgroundTaskIds: [],
      })
    } finally {
      __resetWebSocketHandlerStateForTests()
    }
  })

  it('clears Stop latches for pre-commit cancelled turns and broadcasts idle when a running CLI crashes', async () => {
    const preCommitId = `pre-commit-stop-${crypto.randomUUID()}`
    const crashId = `crash-cli-idle-${crypto.randomUUID()}`
    const preCommitWs = makeClientSocket(preCommitId)
    const crashWs = makeClientSocket(crashId)

    let crashSessionAlive = true
    const callbacksBySession = new Map<string, Set<(msg: any) => void>>()
    const emit = (sid: string, msg: any) => {
      for (const callback of [...(callbacksBySession.get(sid) ?? [])]) callback(msg)
    }

    let resolvePendingInfo!: (value: any) => void
    spyOn(conversationService, 'hasSession').mockImplementation((sid) => (
      sid === crashId ? crashSessionAlive : true
    ))
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'sendInterrupt').mockReturnValue(true)
    spyOn(conversationService, 'sendMessage').mockResolvedValue(true)
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('/tmp')
    spyOn(conversationService, 'onOutput').mockImplementation((sid, callback) => {
      let set = callbacksBySession.get(sid)
      if (!set) {
        set = new Set()
        callbacksBySession.set(sid, set)
      }
      set.add(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((sid, callback) => {
      callbacksBySession.get(sid)?.delete(callback)
    })
    spyOn(sessionService, 'getSessionLaunchInfo').mockImplementation(() => new Promise((resolve) => {
      resolvePendingInfo = resolve
    }))
    spyOn(sessionService, 'shouldPersistSession').mockReturnValue(false)

    try {
      // 1) Pre-commit Stop: user sends message, clicks Stop before sendMessage commits.
      handleWebSocket.open(preCommitWs)
      handleWebSocket.message(preCommitWs, JSON.stringify({ type: 'user_message', content: 'abort early' }))
      await flushMicrotasks(5)
      handleWebSocket.message(preCommitWs, JSON.stringify({ type: 'stop_generation' }))
      resolvePendingInfo({
        filePath: `/tmp/${preCommitId}.jsonl`,
        projectDir: '/tmp',
        workDir: '/tmp',
        transcriptMessageCount: 1,
        customTitle: 'Test',
      })
      await flushMicrotasks(20)

      // Subsequent detached wakeup turn is NOT swallowed and reports running cleanly.
      preCommitWs.sent.length = 0
      emit(preCommitId, { type: 'system', subtype: 'session_state_changed', state: 'running' })
      emit(preCommitId, {
        type: 'stream_event',
        parent_tool_use_id: null,
        event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Wakeup after pre-commit stop' } },
      })
      expect(getSessionChatActivityState(preCommitId)).toBe('running')
      expect(preCommitWs.sent.map((payload) => JSON.parse(payload))).toContainEqual({
        type: 'content_delta',
        text: 'Wakeup after pre-commit stop',
      })

      // 2) Crashed CLI subprocess: emits synthetic error result after session removal,
      //    server synthesizes session_state_changed: idle so connected clients reset cliRunState.
      handleWebSocket.open(crashWs)
      emit(crashId, { type: 'system', subtype: 'session_state_changed', state: 'running' })
      expect(getSessionChatActivityState(crashId)).toBe('running')

      crashWs.sent.length = 0
      crashSessionAlive = false
      emit(crashId, { type: 'result', subtype: 'error', is_error: true, result: 'CLI crashed' })
      expect(getSessionChatActivityState(crashId)).toBe('idle')
      expect(crashWs.sent.map((payload) => JSON.parse(payload))).toContainEqual(expect.objectContaining({
        type: 'system_notification',
        subtype: 'session_state_changed',
        data: expect.objectContaining({ state: 'idle' }),
      }))
    } finally {
      __resetWebSocketHandlerStateForTests()
    }
  })

  it('reports foreground cli_run_state running turns without activeUserTurns as live on sync_state and reconnect snapshot', () => {
    const sessionId = `cli-run-detached-turn-${crypto.randomUUID()}`
    const ws = makeClientSocket(sessionId)

    const outputCallbacks = new Set<(msg: any) => void>()
    spyOn(conversationService, 'hasSession').mockReturnValue(true)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'onOutput').mockImplementation((_sid, callback) => {
      outputCallbacks.add(callback)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((_sid, callback) => {
      outputCallbacks.delete(callback)
    })

    const emit = (msg: any) => {
      for (const callback of [...outputCallbacks]) callback(msg)
    }

    try {
      handleWebSocket.open(ws)

      // A detached foreground CLI wakeup starts without activeUserTurns.
      emit({ type: 'system', subtype: 'session_state_changed', state: 'running' })
      expect(getSessionChatActivityState(sessionId)).toBe('running')

      ws.sent.length = 0
      handleWebSocket.message(ws, JSON.stringify({ type: 'sync_state' }))
      expect(ws.sent.map((payload) => JSON.parse(payload))).toContainEqual({
        type: 'session_state',
        turnState: 'running',
        activeBackgroundTaskIds: [],
      })

      // A reconnecting client sees turnActive: true in permission_requests_snapshot.
      const wsReconnect = makeClientSocket(sessionId)
      handleWebSocket.open(wsReconnect)
      const reconnectSnapshot = wsReconnect.sent
        .map((payload) => JSON.parse(payload))
        .find((msg) => msg.type === 'permission_requests_snapshot')
      expect(reconnectSnapshot).toMatchObject({
        type: 'permission_requests_snapshot',
        turnActive: true,
      })

      // When CLI returns to idle, sync_state reports idle again.
      emit({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
      wsReconnect.sent.length = 0
      handleWebSocket.message(wsReconnect, JSON.stringify({ type: 'sync_state' }))
      expect(wsReconnect.sent.map((payload) => JSON.parse(payload))).toContainEqual({
        type: 'session_state',
        turnState: 'idle',
        activeBackgroundTaskIds: [],
      })
      expect(getSessionChatActivityState(sessionId)).toBe('idle')
    } finally {
      __resetWebSocketHandlerStateForTests()
    }
  })
})
