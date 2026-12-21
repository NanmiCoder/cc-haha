import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { sendMock } = vi.hoisted(() => ({
  sendMock: vi.fn(),
}))

vi.mock('../api/websocket', () => ({
  wsManager: {
    connect: vi.fn(),
    disconnect: vi.fn(),
    onConnectionState: vi.fn(() => () => {}),
    onMessage: vi.fn(() => () => {}),
    clearHandlers: vi.fn(),
    send: sendMock,
  },
}))

import { ANTIGRAVITY_ACP_DEFAULT_MODEL_ID, ANTIGRAVITY_ACP_PROVIDER_ID } from '../constants/antigravityAcp'
import { sessionsApi } from '../api/sessions'
import { createDefaultSessionState, useChatStore } from './chatStore'
import { useCLITaskStore } from './cliTaskStore'
import { useProviderStore } from './providerStore'
import { useSessionRuntimeStore } from './sessionRuntimeStore'
import { useSessionStore } from './sessionStore'
import { useSettingsStore } from './settingsStore'
import { useTabStore } from './tabStore'
import { useUIStore } from './uiStore'

const SESSION_ID = 'session-ag-preserve'

describe('chatStore Antigravity runtime preservation & permission classification', () => {
  beforeEach(() => {
    sendMock.mockReset()
    useSessionRuntimeStore.setState({ selections: {} })
    useProviderStore.setState({
      ...useProviderStore.getInitialState(),
      activeId: 'custom-claude',
      hasLoadedProviders: true,
      providers: [
        {
          id: 'custom-claude',
          presetId: 'custom',
          name: 'Custom Claude',
          apiKey: 'sk-test',
          baseUrl: 'https://api.example.com',
          apiFormat: 'anthropic',
          models: {
            main: 'claude-sonnet-4-6',
            haiku: 'claude-haiku-4-5',
            sonnet: 'claude-sonnet-4-6',
            opus: 'claude-opus-4-6',
          },
        },
      ],
      antigravity: {
        id: ANTIGRAVITY_ACP_PROVIDER_ID,
        kind: 'acp',
        status: 'ready',
        models: [
          { id: 'gemini-3.8-pro', name: 'Gemini 3.8 Pro', supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'], defaultReasoningEffort: 'high' },
        ],
        currentModelId: 'gemini-3.8-pro',
        currentEffortLevel: 'high',
      },
    }, true)
    useSettingsStore.setState({
      activeProviderName: 'Custom Claude',
      currentModel: {
        id: 'claude-sonnet-4-6',
        name: 'Claude Sonnet 4.6',
        description: 'Balanced Claude model',
        context: '200K',
      },
      effortLevel: 'medium',
    })
    useTabStore.setState({
      tabs: [{ sessionId: SESSION_ID, title: 'AG Session', type: 'session', status: 'idle' }],
      activeTabId: SESSION_ID,
    })
    useChatStore.setState({
      sessions: {
        [SESSION_ID]: {
          ...createDefaultSessionState(),
          connectionState: 'connected',
          chatState: 'idle',
        },
      },
    })
  })

  it('hydrates Antigravity runtime from session metadata instead of clobbering with configuredDefault when selection is missing', () => {
    useSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: 'AG Session',
          createdAt: '2026-11-26T00:00:00.000Z',
          modifiedAt: '2026-11-26T00:00:00.000Z',
          messageCount: 1,
          projectPath: '/repo',
          projectRoot: '/repo',
          workDir: '/repo',
          workDirExists: true,
          runtimeProviderId: ANTIGRAVITY_ACP_PROVIDER_ID,
          runtimeModelId: 'gemini-3.8-flash',
          effortLevel: 'low',
        },
      ],
    })

    const sent = useChatStore.getState().sendMessage(SESSION_ID, 'Continue working')

    expect(sent).toBe(true)
    expect(useSessionRuntimeStore.getState().selections[SESSION_ID]).toEqual({
      providerId: ANTIGRAVITY_ACP_PROVIDER_ID,
      modelId: 'gemini-3.8-flash',
      effortLevel: 'low',
    })
    expect(sendMock).toHaveBeenCalledTimes(1)
    expect(sendMock).toHaveBeenCalledWith(
      SESSION_ID,
      expect.objectContaining({ type: 'user_message', content: 'Continue working' }),
    )
    expect(sendMock).not.toHaveBeenCalledWith(
      SESSION_ID,
      expect.objectContaining({ type: 'set_runtime_config' }),
    )
  })

  it('falls back to Antigravity status/default model without overwriting with non-Antigravity provider when session lacks runtimeModelId', () => {
    useProviderStore.setState({
      antigravity: {
        id: ANTIGRAVITY_ACP_PROVIDER_ID,
        kind: 'acp',
        status: 'unchecked',
        models: [],
      },
    })
    useSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: 'AG Reloaded Session',
          createdAt: '2026-11-26T00:00:00.000Z',
          modifiedAt: '2026-11-26T00:00:00.000Z',
          messageCount: 0,
          projectPath: '/repo',
          projectRoot: '/repo',
          workDir: '/repo',
          workDirExists: true,
          runtimeProviderId: ANTIGRAVITY_ACP_PROVIDER_ID,
        },
      ],
    })

    const sent = useChatStore.getState().sendMessage(SESSION_ID, 'Hello Antigravity')

    expect(sent).toBe(true)
    expect(useSessionRuntimeStore.getState().selections[SESSION_ID]).toEqual({
      providerId: ANTIGRAVITY_ACP_PROVIDER_ID,
      modelId: ANTIGRAVITY_ACP_DEFAULT_MODEL_ID,
    })
    expect(sendMock).toHaveBeenCalledTimes(1)
    expect(sendMock).not.toHaveBeenCalledWith(
      SESSION_ID,
      expect.objectContaining({ type: 'set_runtime_config' }),
    )
  })

  it('does not treat main-session Antigravity permission with displayName="Antigravity" as a delegated worker permission', () => {
    useChatStore.getState().handleServerMessage(SESSION_ID, {
      type: 'permission_request',
      requestId: 'req-main-ag',
      toolName: 'Bash',
      toolUseId: 'tool-main-ag',
      input: { CommandLine: 'bun test' },
      displayName: 'Antigravity',
      antigravityToolName: 'run_command',
      description: 'Run tests',
    })

    expect(useChatStore.getState().sessions[SESSION_ID]?.restoreIdleAfterPermissions).toBe(false)

    useChatStore.getState().handleServerMessage(SESSION_ID, {
      type: 'permission_request',
      requestId: 'req-sub-ag',
      toolName: 'Edit',
      toolUseId: 'tool-sub-ag',
      input: { TargetFile: '/repo/a.ts' },
      displayName: 'Antigravity',
      antigravityToolName: 'replace_file_content',
      subagentName: 'verifier',
    })
    // Main request is still pending, so not exclusively delegated
    expect(useChatStore.getState().sessions[SESSION_ID]?.restoreIdleAfterPermissions).toBe(false)
  })

  it('does not misclassify Antigravity main-session permissions lacking antigravityToolName and omits effort for 0-effort models', () => {
    useChatStore.getState().handleServerMessage(SESSION_ID, {
      type: 'permission_request',
      requestId: 'req-main-no-toolname',
      toolName: 'Antigravity',
      toolUseId: 'tool-main-no-toolname',
      input: {},
      displayName: 'Antigravity',
      description: 'Fallback tool',
    })
    expect(useChatStore.getState().sessions[SESSION_ID]?.restoreIdleAfterPermissions).toBe(false)

    useProviderStore.setState({
      antigravity: {
        id: ANTIGRAVITY_ACP_PROVIDER_ID,
        kind: 'acp',
        status: 'ready',
        models: [
          { id: 'orchestrator-neon', name: 'Orchestrator (Neon)', supportedReasoningEfforts: [] },
        ],
        currentModelId: 'orchestrator-neon',
        currentEffortLevel: 'high',
      },
    })
    useSessionStore.setState({
      sessions: [
        {
          id: SESSION_ID,
          title: 'Zero Effort AG',
          createdAt: '2026-11-26T00:00:00.000Z',
          modifiedAt: '2026-11-26T00:00:00.000Z',
          messageCount: 1,
          projectPath: '/repo',
          projectRoot: '/repo',
          workDir: '/repo',
          workDirExists: true,
          runtimeProviderId: ANTIGRAVITY_ACP_PROVIDER_ID,
          runtimeModelId: 'orchestrator-neon',
        },
      ],
    })
    useChatStore.getState().sendMessage(SESSION_ID, 'Check effort')
    expect(useSessionRuntimeStore.getState().selections[SESSION_ID]).toEqual({
      providerId: ANTIGRAVITY_ACP_PROVIDER_ID,
      modelId: 'orchestrator-neon',
    })
  })

  it('keeps an active Antigravity turn running and restores the queued message when ANTIGRAVITY_TURN_BUSY rejects a mid-turn guide', () => {
    useTabStore.setState({
      tabs: [{ sessionId: SESSION_ID, title: 'AG Session', type: 'session', status: 'running' }],
      activeTabId: SESSION_ID,
    })
    useChatStore.setState({
      sessions: {
        [SESSION_ID]: {
          ...createDefaultSessionState(),
          connectionState: 'connected',
          chatState: 'streaming',
          streamingText: 'Still working on it',
          messages: [
            { id: 'u-1', type: 'user_text', content: 'Deploy release', timestamp: 1000 },
          ],
        },
      },
    })

    const queuedId = useChatStore.getState().queueUserMessage(SESSION_ID, {
      content: '怎么样了',
      displayContent: '怎么样了',
    })
    useChatStore.getState().sendQueuedUserMessage(SESSION_ID, queuedId)

    expect(sendMock).toHaveBeenCalledWith(
      SESSION_ID,
      expect.objectContaining({ type: 'user_message', content: '怎么样了' }),
    )
    expect(useChatStore.getState().sessions[SESSION_ID]?.queuedUserMessages).toHaveLength(0)
    expect(useChatStore.getState().sessions[SESSION_ID]?.messages.some(m => m.type === 'user_text' && m.content === '怎么样了')).toBe(true)

    useChatStore.getState().handleServerMessage(SESSION_ID, {
      type: 'error',
      code: 'ANTIGRAVITY_TURN_BUSY',
      message: 'Antigravity cannot accept a mid-turn guide right now.',
    })

    const session = useChatStore.getState().sessions[SESSION_ID]!
    expect(session.chatState).toBe('streaming')
    expect(useTabStore.getState().tabs[0]?.status).toBe('running')
    expect(session.messages.some(m => m.type === 'user_text' && m.content === '怎么样了')).toBe(false)
    expect(session.queuedUserMessages).toHaveLength(1)
    expect(session.queuedUserMessages?.[0]?.id).toBe(queuedId)
    expect(session.queuedUserMessages?.[0]?.content).toBe('怎么样了')
  })

  it('removes the optimistic bubble without killing the running turn on mid-turn ANTIGRAVITY_UNSUPPORTED, while idle ANTIGRAVITY_UNSUPPORTED still surfaces an error', () => {
    useTabStore.setState({
      tabs: [{ sessionId: SESSION_ID, title: 'AG Session', type: 'session', status: 'running' }],
      activeTabId: SESSION_ID,
    })
    useChatStore.setState({
      sessions: {
        [SESSION_ID]: {
          ...createDefaultSessionState(),
          connectionState: 'connected',
          chatState: 'thinking',
        },
      },
    })

    const queuedId = useChatStore.getState().queueUserMessage(SESSION_ID, {
      content: 'Look at this image',
      displayContent: 'Look at this image',
    })
    useChatStore.getState().sendQueuedUserMessage(SESSION_ID, queuedId)
    useChatStore.getState().handleServerMessage(SESSION_ID, {
      type: 'error',
      code: 'ANTIGRAVITY_UNSUPPORTED',
      message: 'The selected Antigravity CLI cannot receive these attachments.',
    })

    const activeSession = useChatStore.getState().sessions[SESSION_ID]!
    expect(activeSession.chatState).toBe('thinking')
    expect(useTabStore.getState().tabs[0]?.status).toBe('running')
    expect(activeSession.messages.some(m => m.type === 'user_text' && m.content === 'Look at this image')).toBe(false)
    expect(activeSession.queuedUserMessages).toHaveLength(0)

    // Confirmed guide via user_message_replay clears the stash so later errors terminate normally
    const secondQueuedId = useChatStore.getState().queueUserMessage(SESSION_ID, {
      content: 'Status check',
      displayContent: 'Status check',
    })
    useChatStore.getState().sendQueuedUserMessage(SESSION_ID, secondQueuedId)
    useChatStore.getState().handleServerMessage(SESSION_ID, {
      type: 'user_message_replay',
      content: 'Status check',
    })
    useChatStore.getState().handleServerMessage(SESSION_ID, {
      type: 'error',
      code: 'ANTIGRAVITY_TURN_FAILED',
      message: 'Turn failed',
    })
    expect(useChatStore.getState().sessions[SESSION_ID]?.chatState).toBe('idle')
  })

  it('retains allowAlwaysLabel on permission_request and syncs projected Antigravity TodoWrite steps into cliTaskStore', () => {
    useCLITaskStore.setState({
      sessionId: SESSION_ID,
      tasks: [],
      resetting: false,
      completedAndDismissed: false,
      dismissedCompletionKey: null,
      expanded: false,
    })

    useChatStore.getState().handleServerMessage(SESSION_ID, {
      type: 'permission_request',
      requestId: 'req-scoped-ag',
      toolName: 'Edit',
      toolUseId: 'tool-scoped-ag',
      input: { file_path: '/repo/shared/a.ts', old_string: '1', new_string: '2' },
      displayName: 'Antigravity',
      antigravityToolName: 'edit_file',
      supportsAllowAlways: true,
      allowAlwaysLabel: 'Always allow edits in /repo/shared',
    })

    const session = useChatStore.getState().sessions[SESSION_ID]!
    expect(session.pendingPermission?.allowAlwaysLabel).toBe('Always allow edits in /repo/shared')
    const permMsg = session.messages.find(m => m.type === 'permission_request' && m.requestId === 'req-scoped-ag')
    expect(permMsg && permMsg.type === 'permission_request' ? permMsg.allowAlwaysLabel : undefined).toBe(
      'Always allow edits in /repo/shared',
    )

    useChatStore.getState().handleServerMessage(SESSION_ID, {
      type: 'tool_use_complete',
      toolName: 'TodoWrite',
      toolUseId: 'call_steps_ag_1',
      input: {
        antigravityToolName: 'update_steps',
        todos: [
          { content: 'Audit ACP adapter', status: 'completed' },
          { content: 'Run E2E suite', status: 'in_progress', activeForm: 'Run E2E suite' },
        ],
      },
    })

    const taskState = useCLITaskStore.getState()
    expect(taskState.sessionId).toBe(SESSION_ID)
    expect(taskState.tasks).toHaveLength(2)
    expect(taskState.tasks[0]).toMatchObject({ subject: 'Audit ACP adapter', status: 'completed' })
    expect(taskState.tasks[1]).toMatchObject({ subject: 'Run E2E suite', status: 'in_progress' })
  })

  it('flushes interim streaming text on status(flushStream=true) while waiting for a background Antigravity subagent', () => {
    useChatStore.getState().handleServerMessage(SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_started',
      message: 'Independent Code Reviewer',
      data: {
        task_id: 'child-ag-1',
        tool_use_id: 'call_review_1',
        task_type: 'local_agent',
        description: 'Independent Code Reviewer',
      },
    })
    useChatStore.getState().handleServerMessage(SESSION_ID, {
      type: 'content_start',
      blockType: 'text',
    })
    useChatStore.getState().handleServerMessage(SESSION_ID, {
      type: 'content_delta',
      text: '已交给独立审查 Agent，等待返回。',
    })

    // Normal status without flushStream keeps streamingText intact
    useChatStore.getState().handleServerMessage(SESSION_ID, {
      type: 'status',
      state: 'tool_executing',
      verb: 'Independent Code Reviewer',
    })
    expect(useChatStore.getState().sessions[SESSION_ID]?.chatState).toBe('streaming')

    // Explicit flushStream settles the interim message and clears the blinking streaming cursor
    useChatStore.getState().handleServerMessage(SESSION_ID, {
      type: 'status',
      state: 'tool_executing',
      verb: 'Independent Code Reviewer',
      flushStream: true,
    })

    const session = useChatStore.getState().sessions[SESSION_ID]!
    expect(session.chatState).toBe('tool_executing')
    expect(session.streamingText).toBe('')
    expect(session.activeThinkingId).toBeNull()
    expect(session.messages.some(m => m.type === 'assistant_text' && m.content === '已交给独立审查 Agent，等待返回。')).toBe(true)
    expect(session.backgroundAgentTasks?.['child-ag-1']?.status).toBe('running')

    // Also clears activeThinkingId if thinking was active when flushStream arrives
    useChatStore.getState().handleServerMessage(SESSION_ID, {
      type: 'thinking',
      text: 'Waiting on reviewer...',
    })
    expect(useChatStore.getState().sessions[SESSION_ID]?.activeThinkingId).not.toBeNull()
    useChatStore.getState().handleServerMessage(SESSION_ID, {
      type: 'status',
      state: 'tool_executing',
      verb: 'Independent Code Reviewer',
      flushStream: true,
    })
    expect(useChatStore.getState().sessions[SESSION_ID]?.activeThinkingId).toBeNull()
  })
})

describe('chatStore collaboration history refresh error preservation', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('preserves unconfirmed prompt and CLI startup error across session_collaboration_updated refresh', async () => {
    vi.useFakeTimers()
    const historySpy = vi.spyOn(sessionsApi, 'getFullHistory').mockResolvedValue({
      messages: [],
      page: {
        nextCursor: null,
        hasMore: false,
        historyComplete: true,
        sourceVersion: 'empty-v1',
        scannedBytes: 0,
        omittedOversizedEntries: 0,
      },
    })
    vi.spyOn(useSessionStore.getState(), 'fetchSessions').mockResolvedValue(undefined)
    useTabStore.setState({
      tabs: [{ sessionId: SESSION_ID, title: 'New Session', type: 'session', status: 'running' }],
      activeTabId: SESSION_ID,
    })
    useChatStore.setState({
      sessions: {
        [SESSION_ID]: {
          ...createDefaultSessionState(),
          connectionState: 'connected',
          historyHydrated: true,
        },
      },
    })

    useChatStore.getState().sendMessage(SESSION_ID, '你好')
    useChatStore.getState().handleServerMessage(SESSION_ID, {
      type: 'error',
      code: 'ANTIGRAVITY_CONNECTION_FAILED',
      message: 'Antigravity CLI rejected an ACP request (RPC -32603).',
    })
    useChatStore.getState().handleServerMessage(SESSION_ID, {
      type: 'status',
      state: 'idle',
    })
    useChatStore.getState().handleServerMessage(SESSION_ID, {
      type: 'system_notification',
      subtype: 'session_collaboration_updated',
      data: { sessionId: SESSION_ID },
    })

    await vi.advanceTimersByTimeAsync(1300)

    expect(historySpy).toHaveBeenCalledWith(SESSION_ID, expect.anything())
    const session = useChatStore.getState().sessions[SESSION_ID]!
    expect(session.confirmedEmptyHistory).toBe(false)
    expect(session.messages).toMatchObject([
      { type: 'user_text', content: '你好', awaitingReplay: true },
      {
        type: 'error',
        code: 'ANTIGRAVITY_CONNECTION_FAILED',
        message: 'Antigravity CLI rejected an ACP request (RPC -32603).',
      },
    ])
    expect(useTabStore.getState().tabs[0]?.status).toBe('error')
  })

  it('preserves unpersisted Antigravity turn error and error tab status across message_complete and collaboration refresh', async () => {
    vi.useFakeTimers()
    vi.spyOn(sessionsApi, 'getFullHistory').mockResolvedValue({
      messages: [
        {
          id: 'user-msg-1',
          type: 'user',
          timestamp: '2026-12-05T05:40:00.000Z',
          content: '测试 prompt 报错',
        },
      ],
      page: {
        nextCursor: null,
        hasMore: false,
        historyComplete: true,
        sourceVersion: 'prompt-fail-v1',
        scannedBytes: 128,
        omittedOversizedEntries: 0,
      },
    })
    vi.spyOn(useSessionStore.getState(), 'fetchSessions').mockResolvedValue(undefined)
    useTabStore.setState({
      tabs: [{ sessionId: SESSION_ID, title: '测试 prompt 报错', type: 'session', status: 'running' }],
      activeTabId: SESSION_ID,
    })
    useChatStore.setState({
      sessions: {
        [SESSION_ID]: {
          ...createDefaultSessionState(),
          connectionState: 'connected',
          historyHydrated: true,
        },
      },
    })

    useChatStore.getState().sendMessage(SESSION_ID, '测试 prompt 报错')
    useChatStore.getState().handleServerMessage(SESSION_ID, {
      type: 'user_message_replay',
      content: '测试 prompt 报错',
    })
    useChatStore.getState().handleServerMessage(SESSION_ID, {
      type: 'error',
      code: 'ANTIGRAVITY_CONNECTION_FAILED',
      message: 'Antigravity CLI rejected an ACP request (RPC -32603).',
    })
    useChatStore.getState().handleServerMessage(SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 0, output_tokens: 0 },
    })
    useChatStore.getState().handleServerMessage(SESSION_ID, {
      type: 'system_notification',
      subtype: 'session_collaboration_updated',
      data: { sessionId: SESSION_ID },
    })

    await vi.advanceTimersByTimeAsync(1300)

    const session = useChatStore.getState().sessions[SESSION_ID]!
    expect(session.messages).toMatchObject([
      { type: 'user_text', content: '测试 prompt 报错', transcriptMessageId: 'user-msg-1' },
      {
        type: 'error',
        code: 'ANTIGRAVITY_CONNECTION_FAILED',
        message: 'Antigravity CLI rejected an ACP request (RPC -32603).',
      },
    ])
    expect(useTabStore.getState().tabs[0]?.status).toBe('error')
  })

  it('merges new collaboration deliveries, preserves failed startup turns before recovery turns, and keeps destructive rewind reloads intact', async () => {
    vi.useFakeTimers()
    vi.spyOn(useSessionStore.getState(), 'fetchSessions').mockResolvedValue(undefined)
    const historySpy = vi.spyOn(sessionsApi, 'getFullHistory').mockResolvedValue({
      messages: [
        {
          id: 'user-recovery-1',
          type: 'user',
          timestamp: '2026-12-05T05:45:00.000Z',
          content: '网络恢复后再试一次',
        },
        {
          id: 'assistant-recovery-1',
          type: 'assistant',
          timestamp: '2026-12-05T05:45:01.000Z',
          content: '恢复正常了',
        },
        {
          id: 'collab-user-2',
          type: 'user',
          timestamp: '2026-12-05T05:46:00.000Z',
          content: '来自协作会话的消息',
          collaboration: { sourceSessionId: 'peer-1', messageId: 'collab-m1' },
        },
      ],
      page: {
        nextCursor: null,
        hasMore: false,
        historyComplete: true,
        sourceVersion: 'recovery-v1',
        scannedBytes: 512,
        omittedOversizedEntries: 0,
      },
    })
    useChatStore.setState({
      sessions: {
        [SESSION_ID]: {
          ...createDefaultSessionState(),
          connectionState: 'connected',
          historyHydrated: true,
          messages: [
            { id: 'live-u1', type: 'user_text', content: '失败的首条消息', awaitingReplay: true, timestamp: 1000 },
            { id: 'live-e1', type: 'error', code: 'ANTIGRAVITY_CONNECTION_FAILED', message: 'Lost connection', timestamp: 1001 },
            { id: 'live-u2', type: 'user_text', content: '网络恢复后再试一次', transcriptMessageId: 'user-recovery-1', timestamp: 2000 },
            { id: 'live-a2', type: 'assistant_text', content: '恢复正常了', transcriptMessageId: 'assistant-recovery-1', timestamp: 2001 },
          ],
        },
      },
    })

    useChatStore.getState().handleServerMessage(SESSION_ID, {
      type: 'system_notification',
      subtype: 'session_collaboration_updated',
      data: { sessionId: SESSION_ID },
    })

    await vi.advanceTimersByTimeAsync(1300)

    expect(useChatStore.getState().sessions[SESSION_ID]?.messages).toMatchObject([
      { type: 'user_text', content: '失败的首条消息', awaitingReplay: true },
      { type: 'error', code: 'ANTIGRAVITY_CONNECTION_FAILED', message: 'Lost connection' },
      { type: 'user_text', content: '网络恢复后再试一次', transcriptMessageId: 'user-recovery-1' },
      { type: 'assistant_text', content: '恢复正常了', transcriptMessageId: 'assistant-recovery-1' },
      { type: 'user_text', content: '来自协作会话的消息', transcriptMessageId: 'collab-user-2' },
    ])

    // Explicit destructive reloadHistory (as used by /rewind) still authoritatively replaces live messages.
    historySpy.mockResolvedValueOnce({
      messages: [
        {
          id: 'user-recovery-1',
          type: 'user',
          timestamp: '2026-12-05T05:45:00.000Z',
          content: '网络恢复后再试一次',
        },
      ],
      page: {
        nextCursor: null,
        hasMore: false,
        historyComplete: true,
        sourceVersion: 'rewind-v2',
        scannedBytes: 128,
        omittedOversizedEntries: 0,
      },
    })
    await useChatStore.getState().reloadHistory(SESSION_ID)
    expect(useChatStore.getState().sessions[SESSION_ID]?.messages).toMatchObject([
      { type: 'user_text', content: '网络恢复后再试一次', transcriptMessageId: 'user-recovery-1' },
    ])
  })

  it('deduplicates persisted transcript errors during non-destructive history reload', async () => {
    vi.spyOn(sessionsApi, 'getFullHistory').mockResolvedValue({
      messages: [
        {
          id: 'user-1',
          type: 'user',
          timestamp: '2026-12-05T05:50:00.000Z',
          content: 'hi',
        },
        {
          id: 'err-persisted-1',
          type: 'assistant',
          timestamp: '2026-12-05T05:50:01.000Z',
          isApiErrorMessage: true,
          error: 'billing_error',
          content: [{ type: 'text', text: 'API Error: quota exceeded' }],
        },
      ],
      page: {
        nextCursor: null,
        hasMore: false,
        historyComplete: true,
        sourceVersion: 'persisted-err-v1',
        scannedBytes: 256,
        omittedOversizedEntries: 0,
      },
    })
    useChatStore.setState({
      sessions: {
        [SESSION_ID]: {
          ...createDefaultSessionState(),
          connectionState: 'connected',
          historyHydrated: true,
          messages: [
            { id: 'live-u1', type: 'user_text', content: 'hi', timestamp: 1000 },
            { id: 'live-e1', type: 'error', code: 'billing_error', message: 'API Error: quota exceeded', timestamp: 1001 },
          ],
        },
      },
    })

    await useChatStore.getState().reloadHistory(SESSION_ID, undefined, { preserveLiveMessages: true })

    const errors = useChatStore.getState().sessions[SESSION_ID]?.messages.filter(m => m.type === 'error') ?? []
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({
      type: 'error',
      transcriptMessageId: 'err-persisted-1',
      message: 'API Error: quota exceeded',
    })
  })

  it('shows a localized toast and syncs provider state when an Antigravity session reconnects to a new account', () => {
    useSettingsStore.setState({ locale: 'en' })
    const addToast = vi.fn()
    const syncExternalChanges = vi.fn().mockResolvedValue(false)
    useUIStore.setState({ addToast })
    useProviderStore.setState({ syncExternalChanges })

    useChatStore.getState().handleServerMessage(SESSION_ID, {
      type: 'system_notification',
      subtype: 'antigravity_account_switched',
      data: {
        previousAccount: 'alice@example.com',
        currentAccount: 'bob@example.com',
      },
    })

    expect(addToast).toHaveBeenCalledWith({
      type: 'info',
      message: 'Antigravity account switched (alice@example.com → bob@example.com). Reconnected this session.',
    })
    expect(syncExternalChanges).toHaveBeenCalledTimes(1)
  })
})
