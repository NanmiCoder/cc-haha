import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionListItem } from '../types/session'

const { listMock, listProjectHistoryMock, getSummaryMock, sendMock } = vi.hoisted(() => ({
  listMock: vi.fn(),
  listProjectHistoryMock: vi.fn(),
  getSummaryMock: vi.fn(),
  sendMock: vi.fn(),
}))

vi.mock('../api/websocket', () => ({
  wsManager: {
    connect: vi.fn(),
    disconnect: vi.fn(),
    onConnectionState: vi.fn((_sessionId: string, handler: (state: string) => void) => {
      handler('connected')
      return () => {}
    }),
    onMessage: vi.fn(() => () => {}),
    clearHandlers: vi.fn(),
    send: sendMock,
  },
}))

vi.mock('../api/sessions', () => ({
  sessionsApi: {
    list: listMock,
    listProjectHistory: listProjectHistoryMock,
    getSummary: getSummaryMock,
    getMessages: vi.fn(async () => ({ messages: [] })),
    getFullHistory: vi.fn(async () => ({ messages: [], page: { historyComplete: true, contentTruncated: false, omittedOversizedEntries: 0 } })),
    getSlashCommands: vi.fn(async () => ({ commands: [] })),
    invalidateGitInfo: vi.fn(),
  },
}))

vi.mock('./cliTaskStore', () => ({
  useCLITaskStore: {
    getState: () => ({
      fetchSessionTasks: vi.fn(),
      setTasksFromTodos: vi.fn(),
      markCompletedAndDismissed: vi.fn(),
      refreshTasks: vi.fn(),
      clearTasks: vi.fn(),
    }),
  },
}))

vi.mock('./teamStore', () => ({
  useTeamStore: {
    getState: () => ({
      getMemberBySessionId: vi.fn(() => null),
    }),
  },
}))

import { useChatStore } from './chatStore'
import { useSessionRuntimeStore } from './sessionRuntimeStore'
import { useSessionStore } from './sessionStore'
import { reopenClosedSessionTab } from './tabClose'
import { useTabStore } from './tabStore'

const initialChatState = useChatStore.getState()
const initialSessionState = useSessionStore.getState()

function makeSession(overrides: Partial<SessionListItem> & Pick<SessionListItem, 'id'>): SessionListItem {
  return {
    title: overrides.id,
    createdAt: '2026-12-28T00:00:00.000Z',
    modifiedAt: '2026-12-28T00:00:00.000Z',
    messageCount: 2,
    projectPath: '/workspace/project-alpha',
    projectRoot: '/workspace/project-alpha',
    workDir: '/workspace/project-alpha',
    workDirExists: true,
    ...overrides,
  }
}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

describe('session runtime persistence across sidebar switches and session-list refreshes (#2275)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    useTabStore.setState({ tabs: [], activeTabId: null })
    useSessionStore.setState({
      ...initialSessionState,
      sessions: [],
      activeSessionId: null,
      historicalSessionIds: new Set(),
      recentSessionIds: new Set(),
      pinnedSessionIds: [],
      selectedSessionIds: new Set(),
    })
    useSessionRuntimeStore.setState({ selections: {} })
    useChatStore.setState({ ...initialChatState, sessions: {} })
  })

  it('preserves settled modelId and effortLevel when switching projects/sessions and clicking back in sidebar', async () => {
    const sessionAlpha = makeSession({
      id: 'session-alpha',
      title: 'Session Alpha',
      runtimeProviderId: 'magpie-test',
      runtimeModelId: 'group/super-agent',
    })
    const sessionBeta = makeSession({
      id: 'session-beta',
      title: 'Session Beta',
      projectPath: '/workspace/project-beta',
      projectRoot: '/workspace/project-beta',
      workDir: '/workspace/project-beta',
      runtimeProviderId: 'magpie-test',
      runtimeModelId: 'group/super-agent',
    })
    listMock.mockResolvedValue({ sessions: [sessionAlpha, sessionBeta], total: 2 })
    await useSessionStore.getState().fetchSessions()

    useSessionStore.getState().openHistoricalSession(useSessionStore.getState().sessions[0]!)
    useChatStore.getState().connectToSession(sessionAlpha.id)

    const switched = {
      providerId: 'magpie-test',
      modelId: 'sensenova-token-plan/deepseek-flash',
      effortLevel: 'low' as const,
    }
    useSessionRuntimeStore.getState().setSelection(sessionAlpha.id, switched)
    useChatStore.getState().setSessionRuntime(sessionAlpha.id, switched)
    useChatStore.getState().handleServerMessage(sessionAlpha.id, {
      type: 'runtime_config_applied',
      ...switched,
    })

    expect(useSessionStore.getState().sessions.find((s) => s.id === sessionAlpha.id)).toMatchObject({
      runtimeProviderId: switched.providerId,
      runtimeModelId: switched.modelId,
      effortLevel: switched.effortLevel,
    })

    // Switch to another project's session, close Alpha's tab/socket, then click Alpha back in sidebar.
    useSessionStore.getState().openHistoricalSession(
      useSessionStore.getState().sessions.find((s) => s.id === sessionBeta.id)!,
    )
    useChatStore.getState().connectToSession(sessionBeta.id)
    useChatStore.getState().disconnectSession(sessionAlpha.id)
    useTabStore.getState().closeTab(sessionAlpha.id)
    sendMock.mockClear()

    const alphaSidebarRow = useSessionStore.getState().sessions.find((s) => s.id === sessionAlpha.id)!
    useSessionStore.getState().openHistoricalSession(alphaSidebarRow)
    useChatStore.getState().connectToSession(sessionAlpha.id)

    expect(useSessionRuntimeStore.getState().selections[sessionAlpha.id]).toEqual(switched)
    expect(JSON.parse(localStorage.getItem('cc-haha-session-runtime')!)[sessionAlpha.id]).toEqual(switched)
    expect(sendMock).toHaveBeenCalledWith(sessionAlpha.id, {
      type: 'set_runtime_config',
      ...switched,
    })
    expect(sendMock).not.toHaveBeenCalledWith(sessionAlpha.id, expect.objectContaining({
      type: 'set_runtime_config',
      modelId: 'group/super-agent',
    }))
  })

  it('does not regress a confirmed runtime when openHistoricalSession receives a stale cached snapshot', async () => {
    const staleSnapshot = makeSession({
      id: 'session-stale-row',
      modifiedAt: '2026-12-28T00:05:00.000Z',
      runtimeProviderId: 'magpie-test',
      runtimeModelId: 'group/super-agent',
    })
    listMock.mockResolvedValue({
      sessions: [{ ...staleSnapshot, modifiedAt: '2026-12-28T00:00:00.000Z' }],
      total: 1,
    })
    await useSessionStore.getState().fetchSessions()
    useChatStore.getState().connectToSession(staleSnapshot.id)

    const switched = {
      providerId: 'magpie-test',
      modelId: 'sensenova-token-plan/deepseek-flash',
      effortLevel: 'low' as const,
    }
    useSessionRuntimeStore.getState().setSelection(staleSnapshot.id, switched)
    useChatStore.getState().handleServerMessage(staleSnapshot.id, {
      type: 'runtime_config_applied',
      ...switched,
    })

    // Simulate the session being evicted from the bounded sidebar list (or clicked from a stale React list).
    useSessionStore.setState({ sessions: [] })
    useChatStore.getState().disconnectSession(staleSnapshot.id)
    sendMock.mockClear()

    useSessionStore.getState().openHistoricalSession(staleSnapshot)
    useChatStore.getState().connectToSession(staleSnapshot.id)

    expect(useSessionRuntimeStore.getState().selections[staleSnapshot.id]).toEqual(switched)
    expect(JSON.parse(localStorage.getItem('cc-haha-session-runtime')!)[staleSnapshot.id]).toEqual(switched)
    expect(useSessionStore.getState().sessions.find((s) => s.id === staleSnapshot.id)).toMatchObject({
      runtimeProviderId: switched.providerId,
      runtimeModelId: switched.modelId,
      effortLevel: switched.effortLevel,
    })
    expect(sendMock).toHaveBeenCalledWith(staleSnapshot.id, {
      type: 'set_runtime_config',
      ...switched,
    })
  })

  it('preserves a settled runtime when an in-flight /api/sessions refresh returns stale metadata before sidebar switch', async () => {
    const initialAlpha = makeSession({
      id: 'session-race',
      modifiedAt: '2026-12-28T00:00:00.000Z',
      runtimeProviderId: 'magpie-test',
      runtimeModelId: 'group/super-agent',
    })
    const sessionBeta = makeSession({
      id: 'session-beta-race',
      projectPath: '/workspace/project-beta',
      projectRoot: '/workspace/project-beta',
      workDir: '/workspace/project-beta',
      runtimeProviderId: 'magpie-test',
      runtimeModelId: 'group/super-agent',
    })
    listMock.mockResolvedValueOnce({ sessions: [initialAlpha, sessionBeta], total: 2 })
    await useSessionStore.getState().fetchSessions()
    useChatStore.getState().connectToSession(initialAlpha.id)

    // Start a background session-list refresh BEFORE the model switch settles.
    const staleRefresh = createDeferred<{ sessions: SessionListItem[]; total: number }>()
    listMock.mockReturnValueOnce(staleRefresh.promise)
    const refreshPromise = useSessionStore.getState().fetchSessions()

    const switched = {
      providerId: 'magpie-test',
      modelId: 'sensenova-token-plan/deepseek-flash',
      effortLevel: 'low' as const,
    }
    useSessionRuntimeStore.getState().setSelection(initialAlpha.id, switched)
    useChatStore.getState().handleServerMessage(initialAlpha.id, {
      type: 'runtime_config_applied',
      ...switched,
    })

    // Resolve the pre-switch /api/sessions response with stale model metadata (even with a newer modifiedAt).
    staleRefresh.resolve({
      sessions: [
        { ...initialAlpha, modifiedAt: '2026-12-28T00:01:00.000Z' },
        sessionBeta,
      ],
      total: 2,
    })
    await refreshPromise

    expect(useSessionStore.getState().sessions.find((s) => s.id === initialAlpha.id)).toMatchObject({
      runtimeProviderId: switched.providerId,
      runtimeModelId: switched.modelId,
      effortLevel: switched.effortLevel,
    })

    // Switch away and back using the sidebar row produced after the stale refresh landed.
    useSessionStore.getState().openHistoricalSession(sessionBeta)
    useChatStore.getState().disconnectSession(initialAlpha.id)
    sendMock.mockClear()

    const sidebarRow = useSessionStore.getState().sessions.find((s) => s.id === initialAlpha.id)!
    useSessionStore.getState().openHistoricalSession(sidebarRow)
    useChatStore.getState().connectToSession(initialAlpha.id)

    expect(useSessionRuntimeStore.getState().selections[initialAlpha.id]).toEqual(switched)
    expect(sendMock).toHaveBeenCalledWith(initialAlpha.id, {
      type: 'set_runtime_config',
      ...switched,
    })
  })

  it('clears stale effortLevel and openAIFastMode from session metadata when switching to a model without them', async () => {
    const initial = makeSession({
      id: 'session-clear-fields',
      runtimeProviderId: 'openai-official',
      runtimeModelId: 'gpt-6-sol',
      effortLevel: 'high',
      openAIFastMode: true,
    })
    listMock.mockResolvedValue({ sessions: [initial], total: 1 })
    await useSessionStore.getState().fetchSessions()
    useChatStore.getState().connectToSession(initial.id)

    const switched = {
      providerId: 'magpie-test',
      modelId: 'sensenova-token-plan/deepseek-flash',
    }
    useSessionRuntimeStore.getState().setSelection(initial.id, switched)
    useChatStore.getState().handleServerMessage(initial.id, {
      type: 'runtime_config_applied',
      ...switched,
    })

    const patchedRow = useSessionStore.getState().sessions.find((s) => s.id === initial.id)!
    expect(patchedRow.runtimeProviderId).toBe(switched.providerId)
    expect(patchedRow.runtimeModelId).toBe(switched.modelId)
    expect(patchedRow.effortLevel).toBeUndefined()
    expect(patchedRow.openAIFastMode).toBeUndefined()

    useSessionStore.getState().openHistoricalSession(patchedRow)
    expect(useSessionRuntimeStore.getState().selections[initial.id]).toEqual(switched)
  })

  it('still adopts legitimate remote runtime updates from other clients (#2060) via WS and fresh refreshes', async () => {
    const initial = makeSession({
      id: 'session-remote-2060',
      runtimeProviderId: 'magpie-test',
      runtimeModelId: 'group/super-agent',
    })
    listMock.mockResolvedValueOnce({ sessions: [initial], total: 1 })
    await useSessionStore.getState().fetchSessions()
    useChatStore.getState().connectToSession(initial.id)

    // 1. Local desktop switch settles.
    const desktopChoice = {
      providerId: 'magpie-test',
      modelId: 'sensenova-token-plan/deepseek-flash',
      effortLevel: 'low' as const,
    }
    useSessionRuntimeStore.getState().setSelection(initial.id, desktopChoice)
    useChatStore.getState().handleServerMessage(initial.id, {
      type: 'runtime_config_applied',
      ...desktopChoice,
    })

    // 2. Another client (mobile) switches the session over WS (broadcast without requestedConfig).
    const mobileChoice = {
      providerId: 'mobile-provider',
      modelId: 'mobile-model',
      effortLevel: 'max' as const,
    }
    useChatStore.getState().handleServerMessage(initial.id, {
      type: 'runtime_config_applied',
      ...mobileChoice,
    })
    expect(useSessionRuntimeStore.getState().selections[initial.id]).toEqual(mobileChoice)
    expect(useSessionStore.getState().sessions.find((s) => s.id === initial.id)).toMatchObject({
      runtimeProviderId: mobileChoice.providerId,
      runtimeModelId: mobileChoice.modelId,
      effortLevel: mobileChoice.effortLevel,
    })

    // Clicking sidebar row keeps mobileChoice.
    useSessionStore.getState().openHistoricalSession(
      useSessionStore.getState().sessions.find((s) => s.id === initial.id)!,
    )
    expect(useSessionRuntimeStore.getState().selections[initial.id]).toEqual(mobileChoice)

    // 3. Another client (CLI) changes the model while desktop refreshes /api/sessions AFTER confirmation.
    const cliChoice = {
      providerId: 'cli-provider',
      modelId: 'cli-model',
      effortLevel: 'high' as const,
    }
    listMock.mockResolvedValueOnce({
      sessions: [{
        ...initial,
        modifiedAt: '2026-12-28T00:02:00.000Z',
        runtimeProviderId: cliChoice.providerId,
        runtimeModelId: cliChoice.modelId,
        effortLevel: cliChoice.effortLevel,
      }],
      total: 1,
    })
    await useSessionStore.getState().fetchSessions()

    expect(useSessionRuntimeStore.getState().selections[initial.id]).toEqual(cliChoice)
    expect(useSessionStore.getState().sessions.find((s) => s.id === initial.id)).toMatchObject({
      runtimeProviderId: cliChoice.providerId,
      runtimeModelId: cliChoice.modelId,
      effortLevel: cliChoice.effortLevel,
    })

    // Clicking sidebar row now opens with cliChoice.
    useSessionStore.getState().openHistoricalSession(
      useSessionStore.getState().sessions.find((s) => s.id === initial.id)!,
    )
    expect(useSessionRuntimeStore.getState().selections[initial.id]).toEqual(cliChoice)
  })

  it('preserves a cold-loaded localStorage selection once confirmed on reconnect and reconciles rejected choices', async () => {
    const staleRow = makeSession({
      id: 'session-cold-confirm',
      runtimeProviderId: 'magpie-test',
      runtimeModelId: 'group/super-agent',
    })
    const saved = {
      providerId: 'magpie-test',
      modelId: 'sensenova-token-plan/deepseek-flash',
      effortLevel: 'low' as const,
    }
    useSessionStore.setState({ sessions: [staleRow] })
    useSessionRuntimeStore.setState({ selections: { [staleRow.id]: saved } })
    useChatStore.getState().connectToSession(staleRow.id)
    useChatStore.getState().handleServerMessage(staleRow.id, {
      type: 'runtime_config_applied',
      ...saved,
    })

    // Even a stale cached row click must keep the confirmed selection.
    useSessionStore.getState().openHistoricalSession(staleRow)
    expect(useSessionRuntimeStore.getState().selections[staleRow.id]).toEqual(saved)

    // A rejected optimistic switch must NOT be treated as confirmed and must reconcile to server metadata.
    const invalidChoice = { providerId: 'magpie-test', modelId: 'invalid-model', effortLevel: 'max' as const }
    useSessionRuntimeStore.getState().setSelection(staleRow.id, invalidChoice)
    useChatStore.getState().handleServerMessage(staleRow.id, {
      type: 'error',
      code: 'RUNTIME_CONFIG_INVALID',
      message: 'Runtime model selection is invalid.',
    })
    expect(useSessionStore.getState().sessions.find((s) => s.id === staleRow.id)?.runtimeModelId).toBe(saved.modelId)

    listMock.mockResolvedValueOnce({
      sessions: [{
        ...staleRow,
        runtimeProviderId: saved.providerId,
        runtimeModelId: saved.modelId,
        effortLevel: saved.effortLevel,
      }],
      total: 1,
    })
    await useSessionStore.getState().fetchSessions()
    expect(useSessionRuntimeStore.getState().selections[staleRow.id]).toEqual(saved)
  })

  it('adopts remote changes on fresh project-history pages and closed-tab reopen while keeping in-flight switches safe', async () => {
    const oldSession = makeSession({
      id: 'session-old-history',
      modifiedAt: '2026-12-01T00:00:00.000Z',
      runtimeProviderId: 'magpie-test',
      runtimeModelId: 'group/super-agent',
    })
    useSessionStore.setState({ sessions: [oldSession] })
    useChatStore.getState().connectToSession(oldSession.id)

    const desktopChoice = {
      providerId: 'magpie-test',
      modelId: 'sensenova-token-plan/deepseek-flash',
      effortLevel: 'low' as const,
    }
    useSessionRuntimeStore.getState().setSelection(oldSession.id, desktopChoice)
    useChatStore.getState().handleServerMessage(oldSession.id, {
      type: 'runtime_config_applied',
      ...desktopChoice,
    })

    // Evict from bounded sidebar list, then load project history AFTER confirmation with a remote #2060 change.
    useSessionStore.setState({ sessions: [], projectHistory: {} })
    const remoteHistoryRow = {
      ...oldSession,
      runtimeProviderId: 'mobile-provider',
      runtimeModelId: 'mobile-model',
      effortLevel: 'max' as const,
    }
    listProjectHistoryMock.mockResolvedValueOnce({ sessions: [remoteHistoryRow], nextCursor: null })
    await useSessionStore.getState().loadMoreProjectSessions('/workspace/project-alpha')

    useSessionStore.getState().openHistoricalSession(
      useSessionStore.getState().sessions.find((s) => s.id === oldSession.id)!,
    )
    expect(useSessionRuntimeStore.getState().selections[oldSession.id]).toEqual({
      providerId: 'mobile-provider',
      modelId: 'mobile-model',
      effortLevel: 'max',
    })

    // Reopening a closed tab via fresh getSummary also adopts remote updates from #2060.
    useSessionStore.setState({ sessions: [] })
    useTabStore.setState({
      tabs: [],
      activeTabId: null,
      closedSessionTabs: [{ sessionId: oldSession.id, title: oldSession.title }],
    })
    useChatStore.getState().disconnectSession(oldSession.id)
    getSummaryMock.mockResolvedValueOnce({
      ...oldSession,
      runtimeProviderId: 'cli-provider',
      runtimeModelId: 'cli-model',
      effortLevel: 'high' as const,
    })
    await expect(reopenClosedSessionTab()).resolves.toBe(true)
    expect(useSessionRuntimeStore.getState().selections[oldSession.id]).toEqual({
      providerId: 'cli-provider',
      modelId: 'cli-model',
      effortLevel: 'high',
    })
  })
})
