import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentTaskNotification, UIMessage } from '../types/chat'
import type { MessageEntry, SessionListItem } from '../types/session'
import type { SessionHistoryPage } from '../api/sessions'
import type { SavedProvider } from '../types/provider'
import type { Tab } from './tabStore'
import {
  buildMainSessionActivityModel,
  buildSessionActivityModel,
  hasVisibleSessionActivity,
} from '../components/activity/sessionActivityModel'
import { useSessionRuntimeStore } from './sessionRuntimeStore'
import { useUIStore } from './uiStore'
import { ASK_USER_QUESTION_CLARIFY_MESSAGE } from '../../../src/constants/messages'
import { hasRunningBackgroundTasks } from '../lib/backgroundTasks'
import { registerSideChatSession, unregisterSideChatSession } from '../lib/sideChatSessions'

const {
  refreshTeamPlanMock,
  clearTeamPlanSessionMock,
  sendMock,
  getMemberBySessionIdMock,
  sendMessageToMemberMock,
  handleTeamCreatedMock,
  handleTeamUpdateMock,
  handleTeamWorkbenchUpdatedMock,
  handleTeamDeletedMock,
  clearTeamSessionStateMock,
  fetchTeamForSessionMock,
  fetchSessionTasksMock,
  clearTasksMock,
  setTasksFromTodosMock,
  restoreTasksMock,
  markCompletedAndDismissedMock,
  resetCompletedTasksMock,
  refreshTasksMock,
  notifyDesktopMock,
  playCompletionSoundMock,
  updateTabTitleMock,
  updateTabStatusMock,
  updateSessionTitleMock,
  updateSessionMessageCountMock,
  updateSessionPermissionModeMock,
  updateSessionRuntimeMock,
  clearLocallyCreatedEmptySessionMock,
  fetchSessionsMock,
  sessionStoreSnapshot,
  cliTaskStoreSnapshot,
  connectionStateHandlers,
  sendSubagentMessageMock,
  tabStoreSnapshot,
  tabStoreListeners,
  providerStoreSnapshot,
} = vi.hoisted(() => ({
  refreshTeamPlanMock: vi.fn(async () => {}),
  clearTeamPlanSessionMock: vi.fn(),
  sendMock: vi.fn(),
  getMemberBySessionIdMock: vi.fn<(sessionId: string) => any>(() => null),
  sendMessageToMemberMock: vi.fn(async () => {}),
  handleTeamCreatedMock: vi.fn(),
  handleTeamUpdateMock: vi.fn(),
  handleTeamWorkbenchUpdatedMock: vi.fn(),
  handleTeamDeletedMock: vi.fn(),
  clearTeamSessionStateMock: vi.fn(),
  fetchTeamForSessionMock: vi.fn(async () => {}),
  fetchSessionTasksMock: vi.fn(),
  clearTasksMock: vi.fn(),
  setTasksFromTodosMock: vi.fn(),
  restoreTasksMock: vi.fn(),
  markCompletedAndDismissedMock: vi.fn(),
  resetCompletedTasksMock: vi.fn(async () => {}),
  refreshTasksMock: vi.fn(),
  notifyDesktopMock: vi.fn(),
  playCompletionSoundMock: vi.fn(),
  updateTabTitleMock: vi.fn(),
  updateTabStatusMock: vi.fn(),
  updateSessionTitleMock: vi.fn(),
  updateSessionMessageCountMock: vi.fn(),
  updateSessionPermissionModeMock: vi.fn(),
  updateSessionRuntimeMock: vi.fn(),
  clearLocallyCreatedEmptySessionMock: vi.fn(),
  fetchSessionsMock: vi.fn(async () => {}),
  sessionStoreSnapshot: {
    sessions: [] as Array<{
      id: string
      title: string
      createdAt: string
      modifiedAt: string
      messageCount: number
      projectPath: string
      workDir: string | null
      workDirExists: boolean
    }>,
  },
  cliTaskStoreSnapshot: {
    tasks: [] as Array<{ id: string; subject: string; status: string; activeForm?: string }>,
    sessionId: null as string | null,
  },
  connectionStateHandlers: new Map<string, (state: 'connecting' | 'connected' | 'reconnecting' | 'disconnected') => void>(),
  sendSubagentMessageMock: vi.fn(async () => ({ ok: true })),
  tabStoreSnapshot: { tabs: [] as Tab[], activeTabId: null as string | null },
  tabStoreListeners: new Set<(state: any, previous: any) => void>(),
  providerStoreSnapshot: { providers: [] as SavedProvider[], activeId: null as string | null, hasLoadedProviders: false },
}))

vi.mock('./teamPlanStore', () => ({ useTeamPlanStore: { getState: () => ({ refresh: refreshTeamPlanMock, clearSession: clearTeamPlanSessionMock }) } }))

vi.mock('./providerStore', () => ({
  useProviderStore: { getState: () => providerStoreSnapshot },
}))

vi.mock('../lib/desktopNotifications', () => ({
  notifyDesktop: notifyDesktopMock,
}))

vi.mock('../lib/completionSound', () => ({
  playCompletionSound: playCompletionSoundMock,
}))

vi.mock('../api/websocket', () => ({
  wsManager: {
    connect: vi.fn(),
    disconnect: vi.fn(),
    onConnectionState: vi.fn((sessionId: string, handler: (state: 'connecting' | 'connected' | 'reconnecting' | 'disconnected') => void) => {
      connectionStateHandlers.set(sessionId, handler)
      handler('connecting')
      return () => connectionStateHandlers.delete(sessionId)
    }),
    onMessage: vi.fn(() => () => {}),
    clearHandlers: vi.fn(),
    send: sendMock,
  },
}))

vi.mock('../api/sessions', () => ({
  sessionsApi: {
    getFullHistory: vi.fn(async () => ({ messages: [] })),
    getHistoryPage: vi.fn(async () => ({ messages: [] })),
    getHistoryRecovery: vi.fn(async () => ({ status: 'incomplete', messages: [] })),
    getSlashCommands: vi.fn(async () => ({ commands: [] })),
  },
}))

vi.mock('../api/subagents', () => ({
  subagentsApi: {
    sendMessage: sendSubagentMessageMock,
  },
}))

vi.mock('./teamStore', () => ({
  useTeamStore: {
    getState: () => ({
      getMemberBySessionId: getMemberBySessionIdMock,
      sendMessageToMember: sendMessageToMemberMock,
      handleTeamCreated: handleTeamCreatedMock,
      handleTeamUpdate: handleTeamUpdateMock,
      handleTeamWorkbenchUpdated: handleTeamWorkbenchUpdatedMock,
      handleTeamDeleted: handleTeamDeletedMock,
      clearSessionState: clearTeamSessionStateMock,
      fetchTeamForSession: fetchTeamForSessionMock,
    }),
  },
}))

vi.mock('./tabStore', () => ({
  useTabStore: {
    getState: () => ({
      tabs: tabStoreSnapshot.tabs,
      activeTabId: tabStoreSnapshot.activeTabId,
      updateTabStatus: updateTabStatusMock,
      updateTabTitle: updateTabTitleMock,
    }),
    subscribe: (listener: (state: any, previous: any) => void) => {
      tabStoreListeners.add(listener)
      return () => tabStoreListeners.delete(listener)
    },
  },
}))

vi.mock('./sessionStore', () => ({
  useSessionStore: {
    getState: () => ({
      sessions: sessionStoreSnapshot.sessions,
      updateSessionTitle: updateSessionTitleMock,
      updateSessionMessageCount: updateSessionMessageCountMock,
      updateSessionPermissionMode: updateSessionPermissionModeMock,
      updateSessionRuntime: updateSessionRuntimeMock,
      clearLocallyCreatedEmptySession: clearLocallyCreatedEmptySessionMock,
      fetchSessions: fetchSessionsMock,
    }),
  },
}))

vi.mock('./cliTaskStore', () => ({
  useCLITaskStore: {
    getState: () => ({
      fetchSessionTasks: fetchSessionTasksMock,
      tasks: cliTaskStoreSnapshot.tasks,
      sessionId: cliTaskStoreSnapshot.sessionId,
      completedAndDismissed: false,
      dismissedCompletionKey: null,
      clearTasks: clearTasksMock,
      setTasksFromTodos: setTasksFromTodosMock,
      restoreTasks: restoreTasksMock,
      markCompletedAndDismissed: markCompletedAndDismissedMock,
      resetCompletedTasks: resetCompletedTasksMock,
      refreshTasks: refreshTasksMock,
    }),
  },
}))

import { sessionsApi } from '../api/sessions'
import { ApiError, ApiResponseParseError } from '../api/client'
import { t } from '../i18n'
import type { ServerMessage } from '../types/chat'
import { useSettingsStore } from './settingsStore'
import { runsForOwner, runsForSession, useWorkflowStore } from './workflowStore'
import {
  mapHistoryMessagesToUiMessages,
  appendReplayedUserMessage,
  mergeBackgroundAgentTaskRecords,
  mergeReconstructedRunActivity,
  registerAgentRunSession,
  reconstructAgentNotifications,
  reconstructRunActivityFromTranscript,
  stripGeneratedImageMetadataLines,
  createDefaultSessionState,
  pollExternalTranscript,
  EXTERNAL_TRANSCRIPT_REFRESH_DEBOUNCE_MS,
  EXTERNAL_TRANSCRIPT_REFRESH_MIN_INTERVAL_MS,
  type PerSessionState,
  useChatStore,
} from './chatStore'

const TEST_SESSION_ID = 'test-session-1'
const initialState = useChatStore.getState()

function makeSession(overrides: Partial<PerSessionState> = {}): PerSessionState {
  return {
    messages: [],
    chatState: 'streaming',
    connectionState: 'connected',
    historyStatus: 'idle',
    historyHydrated: false,
    historyError: null,
    streamingText: '',
    streamingToolInput: '',
    activeToolUseId: null,
    activeToolName: null,
    activeThinkingId: null,
    pendingPermission: null,
    pendingComputerUsePermission: null,
    tokenUsage: { input_tokens: 0, output_tokens: 0 },
    streamingResponseChars: 0,
    elapsedSeconds: 0,
    statusVerb: '',
    apiRetry: null,
    slashCommands: [],
    agentTaskNotifications: {},
    backgroundAgentTasks: {},
    elapsedTimer: null,
    ...overrides,
  }
}

describe('stripGeneratedImageMetadataLines', () => {
  it('removes simple, detailed, and resize metadata lines but keeps the prompt body', () => {
    const text = [
      'first line of the prompt',
      'second line',
      '[Image source: C:\\Users\\Relakkes\\.claude\\uploads\\sid\\a.png]',
      '[Image: source: /Users/me/.claude/uploads/sid/b.png, original 1024x768, displayed at 512x384. Multiply coordinates by 2 to map to original image.]',
      '[Image: original 800x600, displayed at 400x300. Multiply coordinates by 2 to map to original image.]',
    ].join('\n')
    expect(stripGeneratedImageMetadataLines(text)).toBe('first line of the prompt\nsecond line')
  })

  it('normalizes CRLF and leaves metadata-free text untouched', () => {
    expect(stripGeneratedImageMetadataLines('a\r\nb\r\n')).toBe('a\nb')
    expect(stripGeneratedImageMetadataLines('just a normal prompt')).toBe('just a normal prompt')
  })

  it('returns empty string when the text is only metadata', () => {
    expect(stripGeneratedImageMetadataLines('[Image source: /tmp/x.png]')).toBe('')
  })
})

describe('Agent Teams workbench invalidation', () => {
  it('refreshes durable plans on reconnect and only accepts matching-session invalidation', () => {
    refreshTeamPlanMock.mockClear()
    useChatStore.getState().handleServerMessage('lead', { type: 'connected', sessionId: 'lead' })
    useChatStore.getState().handleServerMessage('lead', {
      type: 'team_plan_updated', sessionId: 'other', teamName: 'team', planId: 'plan', incarnationId: 'incarnation', revision: 2, state: 'review_pending',
    })
    expect(refreshTeamPlanMock).toHaveBeenCalledTimes(1)
    expect(refreshTeamPlanMock).toHaveBeenCalledWith('lead', { force: true })
    useChatStore.getState().handleServerMessage('lead', {
      type: 'team_plan_updated', sessionId: 'lead', teamName: 'team', planId: 'plan', incarnationId: 'incarnation', revision: 3, state: 'review_pending',
    })
    expect(refreshTeamPlanMock).toHaveBeenCalledTimes(2)
    expect(refreshTeamPlanMock).toHaveBeenLastCalledWith('lead', { force: true })
  })

  it('binds team creation to the lead session before workbench hydration', () => {
    handleTeamCreatedMock.mockReset()

    useChatStore.getState().handleServerMessage('lead-session', {
      type: 'team_created',
      teamName: 'visual-team',
    })

    expect(handleTeamCreatedMock).toHaveBeenCalledOnce()
    expect(handleTeamCreatedMock).toHaveBeenCalledWith('visual-team', 'lead-session', undefined)
  })

  it('routes the server invalidation through the team store', () => {
    handleTeamWorkbenchUpdatedMock.mockReset()

    useChatStore.getState().handleServerMessage('lead-session', {
      type: 'team_workbench_updated',
      teamName: 'visual-team',
    })

    expect(handleTeamWorkbenchUpdatedMock).toHaveBeenCalledOnce()
    expect(handleTeamWorkbenchUpdatedMock).toHaveBeenCalledWith('visual-team', undefined)
  })

  it('forwards Team incarnation identity and force-reconciles on reconnect', () => {
    handleTeamCreatedMock.mockReset()
    fetchTeamForSessionMock.mockClear()

    useChatStore.getState().handleServerMessage('socket-session', {
      type: 'team_created',
      teamName: 'visual-team',
      leadSessionId: 'lead-session',
      incarnationId: 'visual-team:2000:lead-session',
      createdAt: 2000,
    })
    useChatStore.getState().handleServerMessage('lead-session', {
      type: 'connected',
      sessionId: 'lead-session',
    })

    expect(handleTeamCreatedMock).toHaveBeenCalledWith(
      'visual-team',
      'lead-session',
      {
        incarnationId: 'visual-team:2000:lead-session',
        createdAt: 2000,
      },
    )
    expect(fetchTeamForSessionMock).toHaveBeenCalledWith('lead-session', { force: true })
  })

  it('reconciles durable team plans on team_deleted and clears team session state on session_cleared', () => {
    handleTeamDeletedMock.mockReset()
    refreshTeamPlanMock.mockClear()
    clearTeamPlanSessionMock.mockClear()
    clearTeamSessionStateMock.mockClear()

    useChatStore.getState().handleServerMessage('socket-session', {
      type: 'team_deleted',
      teamName: 'visual-team',
      leadSessionId: 'lead-session',
    })
    expect(handleTeamDeletedMock).toHaveBeenCalledWith('visual-team', 'lead-session', undefined)
    expect(refreshTeamPlanMock).toHaveBeenCalledWith('lead-session', { force: true })

    useChatStore.getState().handleServerMessage('lead-session', {
      type: 'system_notification',
      subtype: 'session_cleared',
      message: 'Conversation cleared',
    })
    expect(clearTeamPlanSessionMock).toHaveBeenCalledWith('lead-session')
    expect(clearTeamSessionStateMock).toHaveBeenCalledWith('lead-session', { closeCompanionTabs: true })
  })
})

describe('chatStore tool settlement', () => {
  beforeEach(() => {
    sendMock.mockReset()
    updateTabStatusMock.mockReset()
    notifyDesktopMock.mockReset()
    playCompletionSoundMock.mockReset()
    localStorage.clear()
    useSettingsStore.setState({ locale: 'en' })
    useChatStore.setState({
      ...initialState,
      sessions: {
        [TEST_SESSION_ID]: makeSession(),
      },
    })
  })

  it('marks sibling pending tool calls stopped when a parallel tool result fails and the turn completes', () => {
    const store = useChatStore.getState()

    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'content_start',
      blockType: 'tool_use',
      toolName: 'Grep',
      toolUseId: 'grep-1',
    })
    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_use_complete',
      toolName: 'Grep',
      toolUseId: 'grep-1',
      input: { pattern: 'needle' },
    })
    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'content_start',
      blockType: 'tool_use',
      toolName: 'Read',
      toolUseId: 'read-1',
    })
    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_use_complete',
      toolName: 'Read',
      toolUseId: 'read-1',
      input: { file_path: '/missing.md' },
    })
    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_result',
      toolUseId: 'read-1',
      content: 'File does not exist',
      isError: true,
    })
    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 0 },
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session).toBeTruthy()
    if (!session) return
    const grep = session.messages.find((message) =>
      message.type === 'tool_use' && message.toolUseId === 'grep-1',
    )
    const read = session.messages.find((message) =>
      message.type === 'tool_use' && message.toolUseId === 'read-1',
    )

    expect(read).toMatchObject({ type: 'tool_use', isPending: false })
    expect(grep).toMatchObject({
      type: 'tool_use',
      isPending: false,
      status: 'stopped',
    })
    expect(session.chatState).toBe('idle')
  })
})

describe('chatStore user message budget', () => {
  beforeEach(() => {
    sendMock.mockReset()
    useSettingsStore.setState({ locale: 'en' })
    useChatStore.setState({
      ...initialState,
      sessions: { [TEST_SESSION_ID]: makeSession({ chatState: 'idle' }) },
    })
  })

  const pastedScreenshot = (name: string) => ({
    type: 'image' as const,
    name,
    mimeType: 'image/png',
    data: `data:image/png;base64,${'A'.repeat(9 * 1024 * 1024)}`,
  })

  it.each(['idle', 'thinking'] as const)('retains a queued image after editing makes its frame oversized while %s', (chatState) => {
    const attachments = [{ type: 'image' as const, name: 'shot.png', data: `data:image/png;base64,${'A'.repeat(16 * 1024 * 1024 - 512)}` }]
    const id = useChatStore.getState().queueUserMessage(TEST_SESSION_ID, { content: 'a', displayContent: 'a', attachments })
    useChatStore.getState().updateQueuedUserMessage(TEST_SESSION_ID, id, 'new prompt '.repeat(256))
    useChatStore.setState((state) => ({ sessions: { ...state.sessions, [TEST_SESSION_ID]: { ...state.sessions[TEST_SESSION_ID]!, chatState } } }))

    useChatStore.getState().sendQueuedUserMessage(TEST_SESSION_ID, id)

    expect(sendMock.mock.calls.length).toBe(0)
    const session = useChatStore.getState().sessions[TEST_SESSION_ID]!
    expect(session.queuedUserMessages).toHaveLength(1)
    expect(session.queuedUserMessages![0]!.attachments?.[0]?.data?.length).toBe(attachments[0]!.data.length)
    expect(session.chatState).toBe(chatState)
    expect(session.messages).toEqual([expect.objectContaining({ code: 'MESSAGE_TOO_LARGE' })])
  })

  it('refuses a frame over the server budget with a visible error instead of losing the turn', () => {
    // Two 4K screenshots pasted as bitmaps are ~13 MB of base64 each. The
    // server closes the socket (1009) for a frame over 16 MiB and the client
    // only reconnected, so the message disappeared without a trace.
    const sent = useChatStore.getState().sendMessage(
      TEST_SESSION_ID,
      'what is wrong here',
      [pastedScreenshot('one.png'), pastedScreenshot('two.png')],
    )

    expect(sent).toBe(false)
    expect(sendMock).not.toHaveBeenCalled()
    const session = useChatStore.getState().sessions[TEST_SESSION_ID]!
    expect(session.chatState).toBe('idle')
    expect(session.messages).toEqual([
      expect.objectContaining({ type: 'error', code: 'MESSAGE_TOO_LARGE' }),
    ])
    expect((session.messages[0] as { message: string }).message).toContain('over the 16 MB limit')
  })

  it('sends a frame under the budget unchanged', () => {
    const attachments = [{ type: 'image' as const, name: 'small.png', mimeType: 'image/png', data: 'data:image/png;base64,QUJD' }]
    const sent = useChatStore.getState().sendMessage(TEST_SESSION_ID, 'what is this', attachments)

    expect(sent).toBe(true)
    expect(sendMock).toHaveBeenCalledWith(TEST_SESSION_ID, { type: 'user_message', content: 'what is this', attachments })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toEqual([
      expect.objectContaining({ type: 'user_text', content: 'what is this', awaitingReplay: true }),
    ])
  })
})

describe('chatStore prompt suggestions', () => {
  beforeEach(() => {
    sendMock.mockReset()
    useSettingsStore.setState({ locale: 'en' })
    useChatStore.setState({
      ...initialState,
      sessions: { [TEST_SESSION_ID]: makeSession({ chatState: 'idle' }) },
    })
  })

  const suggestionOf = () => useChatStore.getState().sessions[TEST_SESSION_ID]?.promptSuggestion ?? null

  it('keeps the suggestion for an idle composer until the user sends', () => {
    const store = useChatStore.getState()
    store.handleServerMessage(TEST_SESSION_ID, { type: 'prompt_suggestion', suggestion: 'run the tests' })
    expect(suggestionOf()).toBe('run the tests')

    // Idle housekeeping does not retire it.
    store.handleServerMessage(TEST_SESSION_ID, { type: 'status', state: 'idle' })
    expect(suggestionOf()).toBe('run the tests')

    store.sendMessage(TEST_SESSION_ID, 'something else')
    expect(suggestionOf()).toBeNull()
  })

  it('drops the suggestion when the next turn starts without a send from this composer', () => {
    const store = useChatStore.getState()
    store.handleServerMessage(TEST_SESSION_ID, { type: 'prompt_suggestion', suggestion: 'commit this' })
    store.handleServerMessage(TEST_SESSION_ID, { type: 'status', state: 'thinking', verb: 'Thinking' })
    expect(suggestionOf()).toBeNull()

    // A late prediction for a turn that is already running is ignored.
    store.handleServerMessage(TEST_SESSION_ID, { type: 'prompt_suggestion', suggestion: 'stale' })
    expect(suggestionOf()).toBeNull()
  })

  it('drops the suggestion as soon as another client sends into the session', () => {
    const store = useChatStore.getState()
    store.handleServerMessage(TEST_SESSION_ID, { type: 'prompt_suggestion', suggestion: 'run the tests' })
    // Only the sending socket gets `status: thinking`; this window sees the replay.
    store.handleServerMessage(TEST_SESSION_ID, { type: 'user_message_replay', content: 'from my phone' })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.chatState).toBe('idle')
    expect(suggestionOf()).toBeNull()
  })

  it('clears on dismiss, stop, and clear', () => {
    const store = useChatStore.getState()
    store.handleServerMessage(TEST_SESSION_ID, { type: 'prompt_suggestion', suggestion: 'push it' })
    store.dismissPromptSuggestion(TEST_SESSION_ID)
    expect(suggestionOf()).toBeNull()

    store.handleServerMessage(TEST_SESSION_ID, { type: 'prompt_suggestion', suggestion: 'push it' })
    store.stopGeneration(TEST_SESSION_ID)
    expect(suggestionOf()).toBeNull()

    store.handleServerMessage(TEST_SESSION_ID, { type: 'prompt_suggestion', suggestion: 'push it' })
    store.clearMessages(TEST_SESSION_ID)
    expect(suggestionOf()).toBeNull()
  })
})

// #1108: a background (async) agent's tool activity bubbles into the main
// message stream carrying parentToolUseId, but MessageList folds those into
// the agent card instead of rendering them inline. Merging streamed blocks
// against the raw array tail therefore chopped one continuous thinking block
// (or reply) into several, with nothing visible in between.
describe('chatStore background agent activity interleaving', () => {
  beforeEach(() => {
    useChatStore.setState({
      ...initialState,
      sessions: { [TEST_SESSION_ID]: makeSession() },
    })
  })

  function startBackgroundAgent(store: ReturnType<typeof useChatStore.getState>) {
    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_use_complete',
      toolName: 'Task',
      toolUseId: 'agent-1',
      input: { description: 'Explore project', run_in_background: true },
    })
  }

  function emitChildToolActivity(store: ReturnType<typeof useChatStore.getState>, id: string) {
    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_use_complete',
      toolName: 'Grep',
      toolUseId: id,
      input: { pattern: 'needle' },
      parentToolUseId: 'agent-1',
    })
    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_result',
      toolUseId: id,
      content: 'match',
      isError: false,
      parentToolUseId: 'agent-1',
    })
  }

  it('keeps one thinking block while a background agent streams tool activity', () => {
    const store = useChatStore.getState()
    startBackgroundAgent(store)

    store.handleServerMessage(TEST_SESSION_ID, { type: 'thinking', text: 'The agents ' })
    emitChildToolActivity(store, 'child-grep-1')
    store.handleServerMessage(TEST_SESSION_ID, { type: 'thinking', text: 'are still running. ' })
    emitChildToolActivity(store, 'child-grep-2')
    store.handleServerMessage(TEST_SESSION_ID, { type: 'thinking', text: 'Let me wait a bit.' })

    const messages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages ?? []
    const thinking = messages.filter((message) => message.type === 'thinking')
    expect(thinking).toHaveLength(1)
    expect(thinking[0]).toMatchObject({
      content: 'The agents are still running. Let me wait a bit.',
    })
  })

  it('keeps one assistant reply while a background agent streams tool activity', () => {
    const store = useChatStore.getState()
    startBackgroundAgent(store)

    store.handleServerMessage(TEST_SESSION_ID, { type: 'content_start', blockType: 'text' })
    store.handleServerMessage(TEST_SESSION_ID, { type: 'content_delta', text: 'First half. ' })
    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 1 },
    })
    emitChildToolActivity(store, 'child-grep-3')
    store.handleServerMessage(TEST_SESSION_ID, { type: 'content_start', blockType: 'text' })
    store.handleServerMessage(TEST_SESSION_ID, { type: 'content_delta', text: 'Second half.' })
    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 1 },
    })

    const messages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages ?? []
    const assistantText = messages.filter((message) => message.type === 'assistant_text')
    expect(assistantText).toHaveLength(1)
    expect(assistantText[0]).toMatchObject({ content: 'First half. Second half.' })
  })

  it('still starts a new thinking block after the main agent runs its own tool', () => {
    const store = useChatStore.getState()

    store.handleServerMessage(TEST_SESSION_ID, { type: 'thinking', text: 'Before the tool.' })
    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_use_complete',
      toolName: 'Read',
      toolUseId: 'read-1',
      input: { file_path: '/a.md' },
    })
    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_result',
      toolUseId: 'read-1',
      content: 'contents',
      isError: false,
    })
    store.handleServerMessage(TEST_SESSION_ID, { type: 'thinking', text: 'After the tool.' })

    const messages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages ?? []
    const thinking = messages.filter((message) => message.type === 'thinking')
    expect(thinking).toHaveLength(2)
    expect(thinking.map((message) => message.content)).toEqual([
      'Before the tool.',
      'After the tool.',
    ])
  })
})

describe('chatStore history mapping', () => {
  it('never replaces temporary side-chat messages with empty durable history', async () => {
    const id = 'side-history-test'
    registerSideChatSession(id, 'parent-history-test')
    const messages: UIMessage[] = [{ id: 'side-answer', type: 'assistant_text', content: 'Retain this answer', timestamp: 1 }]
    useChatStore.setState({ sessions: { [id]: { ...useChatStore.getState().getSession(id), messages } } })
    await useChatStore.getState().loadHistory(id)
    await useChatStore.getState().reloadHistory(id)
    expect(sessionsApi.getFullHistory).not.toHaveBeenCalled()
    expect(useChatStore.getState().sessions[id]?.messages).toEqual(messages)
    expect(useChatStore.getState().sessions[id]?.historyStatus).toBe('ready')
    unregisterSideChatSession(id)
  })
  it('loads side-chat skills without loading durable history and isolates permission acknowledgements', async () => {
    const id = 'side-skills-test'
    registerSideChatSession(id, 'main-skills-test')
    const commands = [{ name: 'fixture-skill', description: 'A skill in this project' }]
    vi.mocked(sessionsApi.getSlashCommands).mockResolvedValueOnce({ commands })
    useChatStore.getState().connectToSession(id, { prewarm: false, applyRuntimeSelection: false })
    await Promise.resolve()
    expect(sessionsApi.getSlashCommands).toHaveBeenCalledWith(id)
    expect(sessionsApi.getFullHistory).not.toHaveBeenCalled()
    expect(useChatStore.getState().sessions[id]?.slashCommands).toEqual(commands)
    useChatStore.getState().handleServerMessage(id, { type: 'permission_mode_changed', mode: 'plan' })
    expect(useChatStore.getState().sessions[id]?.permissionMode).toBe('plan')
    expect(useChatStore.getState().sessions['main-skills-test']).toBeUndefined()
    useChatStore.getState().disconnectSession(id)
    unregisterSideChatSession(id)
  })
  beforeEach(() => {
    providerStoreSnapshot.providers = []
    providerStoreSnapshot.activeId = null
    providerStoreSnapshot.hasLoadedProviders = false
    useSettingsStore.setState({ currentModel: null, activeProviderName: null, effortLevel: 'max' })
    sendMock.mockReset()
    getMemberBySessionIdMock.mockReset()
    getMemberBySessionIdMock.mockReturnValue(null)
    sendMessageToMemberMock.mockReset()
    fetchSessionTasksMock.mockReset()
    clearTasksMock.mockReset()
    setTasksFromTodosMock.mockReset()
    restoreTasksMock.mockReset()
    markCompletedAndDismissedMock.mockReset()
    resetCompletedTasksMock.mockReset()
    refreshTasksMock.mockReset()
    notifyDesktopMock.mockReset()
    playCompletionSoundMock.mockReset()
    updateTabTitleMock.mockReset()
    updateTabStatusMock.mockReset()
    updateSessionTitleMock.mockReset()
    updateSessionMessageCountMock.mockReset()
    updateSessionPermissionModeMock.mockReset()
    updateSessionRuntimeMock.mockReset()
    connectionStateHandlers.clear()
    vi.mocked(sessionsApi.getFullHistory).mockReset()
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValue({ messages: [] })
    vi.mocked(sessionsApi.getSlashCommands).mockReset()
    vi.mocked(sessionsApi.getSlashCommands).mockResolvedValue({ commands: [] })
    sessionStoreSnapshot.sessions = []
    cliTaskStoreSnapshot.tasks = []
    cliTaskStoreSnapshot.sessionId = null
    useSessionRuntimeStore.setState({ selections: {} })
    useWorkflowStore.setState(useWorkflowStore.getInitialState(), true)
    localStorage.clear()
    useSettingsStore.setState({ locale: 'en' })
    useChatStore.setState({
      ...initialState,
      sessions: {},
    })
  })

  it.each(['before', 'during', 'after'] as const)(
    'restores an existing transcript when runtime selection fails %s history loading',
    async (errorTiming) => {
      let resolveHistory!: (value: { messages: MessageEntry[] }) => void
      vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
        resolveHistory = resolve
      }))
      useChatStore.setState({
        sessions: {
          [TEST_SESSION_ID]: makeSession({ chatState: 'idle' }),
        },
      })
      const runtimeError: ServerMessage = {
        type: 'error',
        message: 'Runtime effort selection is invalid.',
        code: 'RUNTIME_CONFIG_INVALID',
      }
      if (errorTiming === 'before') {
        useChatStore.getState().handleServerMessage(TEST_SESSION_ID, runtimeError)
      }
      const historyLoad = useChatStore.getState().loadHistory(TEST_SESSION_ID)
      if (errorTiming === 'during') {
        useChatStore.getState().handleServerMessage(TEST_SESSION_ID, runtimeError)
      }
      resolveHistory({
        messages: [
          {
            id: 'old-user',
            type: 'user',
            timestamp: '2026-07-01T00:00:00.000Z',
            content: [{ type: 'text', text: 'Previously saved question' }],
          },
          {
            id: 'old-assistant',
            type: 'assistant',
            timestamp: '2026-07-01T00:00:01.000Z',
            content: [{ type: 'text', text: 'Previously saved answer' }],
          },
        ],
      })
      await historyLoad
      if (errorTiming === 'after') {
        useChatStore.getState().handleServerMessage(TEST_SESSION_ID, runtimeError)
      }

      const session = useChatStore.getState().sessions[TEST_SESSION_ID]
      expect(session?.messages).toEqual([
        expect.objectContaining({ type: 'user_text', content: 'Previously saved question' }),
        expect.objectContaining({ type: 'assistant_text', content: 'Previously saved answer' }),
        expect.objectContaining({ type: 'error', code: 'RUNTIME_CONFIG_INVALID' }),
      ])
      expect(session?.historyStatus).toBe('ready')
    },
  )

  it.each(['streaming', 'permission_pending'] as const)(
    'keeps the active %s turn intact when runtime selection is rejected',
    (chatState) => {
      const elapsedTimer = setInterval(() => {}, 1_000)
      try {
        useChatStore.setState({
          sessions: {
            [TEST_SESSION_ID]: makeSession({
              chatState: 'streaming',
              streamingText: 'Unfinished reply',
              activeThinkingId: 'thinking-current',
              elapsedTimer,
              historyMutationEpoch: 3,
            }),
          },
        })
        if (chatState === 'permission_pending') {
          useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
            type: 'permission_request',
            requestId: 'permission-current',
            toolName: 'Read',
            toolUseId: 'tool-current',
            input: { file_path: '/fixture/outside.txt' },
          })
        }
        const before = useChatStore.getState().sessions[TEST_SESSION_ID]!
        updateTabStatusMock.mockClear()

        useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
          type: 'error',
          message: 'Runtime effort selection is invalid.',
          code: 'RUNTIME_CONFIG_INVALID',
        })

        const after = useChatStore.getState().sessions[TEST_SESSION_ID]!
        expect(after.chatState).toBe(chatState)
        expect(after.streamingText).toBe(before.streamingText)
        expect(after.activeThinkingId).toBe(before.activeThinkingId)
        expect(after.pendingPermission).toEqual(before.pendingPermission)
        expect(after.pendingPermissions).toEqual(before.pendingPermissions)
        expect(after.elapsedTimer).toBe(elapsedTimer)
        expect(after.historyMutationEpoch).toBe(before.historyMutationEpoch)
        expect(after.messages).toEqual([
          ...before.messages,
          expect.objectContaining({ type: 'error', code: 'RUNTIME_CONFIG_INVALID' }),
        ])
        expect(updateTabStatusMock).not.toHaveBeenCalledWith(TEST_SESSION_ID, 'error')
      } finally {
        clearInterval(elapsedTimer)
      }
    },
  )

  it('does not prewarm an existing transcript when opening it for history review', () => {
    sessionStoreSnapshot.sessions = [{
      id: TEST_SESSION_ID,
      title: 'Existing transcript',
      createdAt: '2026-06-20T10:00:00.000Z',
      modifiedAt: '2026-06-20T10:30:00.000Z',
      messageCount: 4,
      projectPath: '/workspace/project',
      workDir: '/workspace/project',
      workDirExists: true,
    }]

    useChatStore.getState().connectToSession(TEST_SESSION_ID)

    expect(sendMock).not.toHaveBeenCalledWith(TEST_SESSION_ID, { type: 'prewarm_session' })
  })

  it('still prewarms empty placeholder sessions so new chats start quickly', () => {
    sessionStoreSnapshot.sessions = [{
      id: TEST_SESSION_ID,
      title: 'New Session',
      createdAt: '2026-06-20T10:00:00.000Z',
      modifiedAt: '2026-06-20T10:00:00.000Z',
      messageCount: 0,
      projectPath: '/workspace/project',
      workDir: '/workspace/project',
      workDirExists: true,
    }]

    useChatStore.getState().connectToSession(TEST_SESSION_ID)

    expect(sendMock).toHaveBeenCalledWith(TEST_SESSION_ID, { type: 'prewarm_session' })
  })

  it('restores a provider error as an error rather than an assistant reply', () => {
    const messages = [
      { id: 'quota-error', type: 'assistant', timestamp: '2026-04-06T00:00:00.000Z', isApiErrorMessage: true, error: 'billing_error', content: [{ type: 'text', text: 'API Error: Go usage limit exceeded' }] },
      { id: 'reply', type: 'assistant', timestamp: '2026-04-06T00:00:01.000Z', content: [{ type: 'text', text: 'A normal answer mentioning API Error.' }] },
    ] as MessageEntry[]
    expect(mapHistoryMessagesToUiMessages(messages)).toMatchObject([
      { type: 'error', code: 'billing_error', message: 'API Error: Go usage limit exceeded' },
      { type: 'assistant_text', content: 'A normal answer mentioning API Error.' },
    ])
  })

  it('coalesces an error arriving during cold history without merging an older identical error', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise(resolve => { resolveHistory = resolve }))
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession({ messages: [], chatState: 'thinking' }) } })
    const loading = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'error', code: 'billing_error', message: 'Go usage limit exceeded', transcriptMessageId: 'current-error',
    })
    resolveHistory({ messages: ['older-error', 'current-error'].map(id => ({
      id, type: 'assistant', timestamp: '2026-04-06T00:00:00.000Z', isApiErrorMessage: true, error: 'billing_error',
      content: [{ type: 'text', text: 'Go usage limit exceeded' }],
    })) })
    await loading
    const errors = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages.filter(message => message.type === 'error') ?? []
    expect(errors).toHaveLength(2)
    expect(errors.map(message => message.transcriptMessageId).sort()).toEqual(['current-error', 'older-error'])
  })

  it('preserves thinking blocks when restoring transcript history', () => {
    const messages: MessageEntry[] = [
      {
        id: 'assistant-1',
        type: 'assistant',
        timestamp: '2026-04-06T00:00:00.000Z',
        model: 'opus',
        parentToolUseId: 'agent-1',
        content: [
          { type: 'thinking', thinking: 'internal reasoning' },
          { type: 'text', text: '目录结构分析' },
          { type: 'tool_use', name: 'Read', id: 'tool-1', input: { file_path: 'src/App.tsx' } },
        ],
      },
      {
        id: 'user-1',
        type: 'user',
        timestamp: '2026-04-06T00:00:01.000Z',
        parentToolUseId: 'agent-1',
        content: [
          { type: 'tool_result', tool_use_id: 'tool-1', content: 'ok', is_error: false },
        ],
      },
    ]

    const mapped = mapHistoryMessagesToUiMessages(messages)

    expect(mapped.map((message) => message.type)).toEqual([
      'thinking',
      'assistant_text',
      'tool_use',
      'tool_result',
    ])
    expect(mapped[2]).toMatchObject({ parentToolUseId: 'agent-1' })
    expect(mapped[3]).toMatchObject({ parentToolUseId: 'agent-1' })
  })

  it('keeps collaboration source metadata on user messages from history', () => {
    const messages: MessageEntry[] = [
      {
        id: 'collab-1',
        type: 'user',
        timestamp: '2026-04-06T00:00:00.000Z',
        content: '只读发现：#1335 未复现',
        collaboration: { sourceSessionId: 'root-1', messageId: 'm-1' },
      },
    ]

    const mapped = mapHistoryMessagesToUiMessages(messages)

    expect(mapped).toHaveLength(1)
    expect(mapped[0]).toMatchObject({
      type: 'user_text',
      content: '只读发现：#1335 未复现',
      collaboration: { sourceSessionId: 'root-1', messageId: 'm-1' },
    })
  })

  it('keeps collaboration source metadata on live replayed user messages', () => {
    const mapped = appendReplayedUserMessage([], '发现两条线索', 1000, undefined, { sourceSessionId: 'root-1', messageId: 'm-2' })

    expect(mapped).toHaveLength(1)
    expect(mapped[0]).toMatchObject({
      type: 'user_text',
      content: '发现两条线索',
      collaboration: { sourceSessionId: 'root-1', messageId: 'm-2' },
    })
  })

  it('collapses replayed and blank thinking blocks from history mapping', () => {
    const messages: MessageEntry[] = [
      {
        id: 'assistant-snap-1',
        type: 'assistant',
        timestamp: '2026-04-06T00:00:00.000Z',
        content: [{ type: 'thinking', thinking: 'plan the fix' }],
      },
      // 流式快照整块重发：逐字相同，应丢弃
      {
        id: 'assistant-snap-2',
        type: 'assistant',
        timestamp: '2026-04-06T00:00:01.000Z',
        content: [{ type: 'thinking', thinking: 'plan the fix' }],
      },
      // 流式快照前缀增长：应替换为更全的新块而非追加
      {
        id: 'assistant-snap-3',
        type: 'assistant',
        timestamp: '2026-04-06T00:00:02.000Z',
        content: [{ type: 'thinking', thinking: 'plan the fix carefully' }],
      },
      // 纯空白块：不应产生空壳气泡
      {
        id: 'assistant-blank',
        type: 'assistant',
        timestamp: '2026-04-06T00:00:03.000Z',
        content: [{ type: 'thinking', thinking: '   \n  ' }],
      },
      // 相邻但内容无关的思考：合并为一个气泡
      {
        id: 'assistant-more',
        type: 'assistant',
        timestamp: '2026-04-06T00:00:04.000Z',
        content: [{ type: 'thinking', thinking: 'then run tests' }],
      },
      // 被工具打断后的新思考：保持独立
      {
        id: 'assistant-tools',
        type: 'assistant',
        timestamp: '2026-04-06T00:00:05.000Z',
        content: [
          { type: 'tool_use', name: 'Bash', id: 'bash-1', input: { command: 'pwd' } },
        ],
      },
      {
        id: 'assistant-final',
        type: 'assistant',
        timestamp: '2026-04-06T00:00:06.000Z',
        content: [{ type: 'thinking', thinking: 'tests pass' }],
      },
    ]

    const mapped = mapHistoryMessagesToUiMessages(messages)

    expect(mapped.map((message) => message.type)).toEqual(['thinking', 'tool_use', 'thinking'])
    expect(mapped[0]).toMatchObject({
      id: 'assistant-snap-1-block-0',
      // Two finished thoughts merge into one bubble, but they are still two thoughts:
      // the original expectation here was 'carefullythen', which pinned the missing
      // separator as correct rather than reading it as the bug it was.
      content: 'plan the fix carefully\n\nthen run tests',
    })
    expect(mapped[2]).toMatchObject({ id: 'assistant-final-block-0', content: 'tests pass' })
  })

  it('maps AskUserQuestion transcript answers from toolUseResult metadata', () => {
    const messages: MessageEntry[] = [
      {
        id: 'assistant-ask',
        type: 'assistant',
        timestamp: '2026-04-06T00:00:00.000Z',
        content: [
          {
            type: 'tool_use',
            name: 'AskUserQuestion',
            id: 'ask-1',
            input: {
              questions: [
                {
                  question: 'Pick one?',
                  options: [{ label: 'A' }, { label: 'B' }],
                },
              ],
            },
          },
        ],
      },
      {
        id: 'user-answer',
        type: 'tool_result',
        timestamp: '2026-04-06T00:00:01.000Z',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'ask-1',
            content: 'User has answered your questions: "Pick one?"="A". You can now continue with the user\'s answers in mind.',
          },
        ],
        toolUseResult: {
          questions: [
            {
              question: 'Pick one?',
              options: [{ label: 'A' }, { label: 'B' }],
            },
          ],
          answers: { 'Pick one?': 'A' },
        },
      },
    ]

    const mapped = mapHistoryMessagesToUiMessages(messages)

    expect(mapped).toHaveLength(2)
    expect(mapped[1]).toMatchObject({
      type: 'tool_result',
      toolUseId: 'ask-1',
      content: {
        answers: { 'Pick one?': 'A' },
      },
    })

    const automaticallyAnswered = mapHistoryMessagesToUiMessages([
      messages[0]!,
      {
        ...messages[1]!,
        toolUseResult: {
          ...messages[1]!.toolUseResult as Record<string, unknown>,
          selectionSource: 'automatic',
        },
      },
    ])
    expect(automaticallyAnswered[1]).toMatchObject({
      type: 'tool_result',
      content: {
        answers: { 'Pick one?': 'A' },
        selectionSource: 'automatic',
      },
    })
  })

  it('maps compact boundary and summary history without hiding pre-compact messages', () => {
    const messages: MessageEntry[] = [
      {
        id: 'old-user',
        type: 'user',
        content: 'Build the billing import flow',
        timestamp: '2026-05-19T09:59:58.000Z',
      },
      {
        id: 'old-assistant',
        type: 'assistant',
        content: 'Implemented the flow.',
        timestamp: '2026-05-19T09:59:59.000Z',
      },
      {
        id: 'compact-boundary',
        type: 'system',
        content: 'Conversation compacted',
        timestamp: '2026-05-19T10:00:00.000Z',
      },
      {
        id: 'compact-summary',
        type: 'user',
        content: [
          'This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.',
          '',
          'Kept the billing import implementation details and next verification steps.',
          '',
          'If you need specific details from before compaction (like exact code snippets, error messages, or content you generated), read the full transcript at: /tmp/transcript.jsonl',
        ].join('\n'),
        timestamp: '2026-05-19T10:00:01.000Z',
      },
    ]

    const mapped = mapHistoryMessagesToUiMessages(messages)

    expect(mapped).toHaveLength(3)
    expect(mapped).toMatchObject([
      {
        id: 'old-user',
        type: 'user_text',
        content: 'Build the billing import flow',
      },
      {
        id: 'old-assistant',
        type: 'assistant_text',
        content: 'Implemented the flow.',
      },
      {
        type: 'compact_summary',
        title: 'Context compacted',
        summary: 'Kept the billing import implementation details and next verification steps.',
      },
    ])
  })

  it('drops compact local command stdout after mapping compact history', () => {
    const messages: MessageEntry[] = [
      {
        id: 'compact-summary',
        type: 'user',
        content: [
          'This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.',
          '',
          'Kept the billing import implementation details.',
        ].join('\n'),
        timestamp: '2026-05-19T10:00:01.000Z',
      },
      {
        id: 'compact-stdout',
        type: 'user',
        content: '<local-command-stdout>Compacted </local-command-stdout>',
        timestamp: '2026-05-19T10:00:02.000Z',
      },
    ]

    const mapped = mapHistoryMessagesToUiMessages(messages)

    expect(mapped).toHaveLength(1)
    expect(mapped[0]).toMatchObject({
      type: 'compact_summary',
      summary: 'Kept the billing import implementation details.',
    })
  })

  it('restores saved memory system events from transcript history', () => {
    const messages: MessageEntry[] = [
      {
        id: 'memory-1',
        type: 'system',
        timestamp: '2026-04-06T00:00:00.000Z',
        content: {
          subtype: 'memory_saved',
          writtenPaths: ['/Users/test/.claude/projects/example/memory/preferences.md'],
          teamCount: 0,
        },
      },
    ]

    const mapped = mapHistoryMessagesToUiMessages(messages)

    expect(mapped).toMatchObject([
      {
        id: 'memory-1',
        type: 'memory_event',
        event: 'saved',
        files: [
          {
            path: '/Users/test/.claude/projects/example/memory/preferences.md',
            action: 'saved',
          },
        ],
      },
    ])
  })

  it('preserves transcript message ids on natural-language history messages', () => {
    const messages: MessageEntry[] = [
      {
        id: 'transcript-user-1',
        type: 'user',
        timestamp: '2026-04-06T00:00:00.000Z',
        content: '请从这里继续',
      },
      {
        id: 'transcript-assistant-1',
        type: 'assistant',
        timestamp: '2026-04-06T00:00:01.000Z',
        model: 'opus',
        content: [
          { type: 'text', text: '这里是答复。' },
          { type: 'tool_use', name: 'Read', id: 'tool-1', input: { file_path: 'src/App.tsx' } },
        ],
      },
    ]

    const mapped = mapHistoryMessagesToUiMessages(messages)

    expect(mapped).toMatchObject([
      {
        id: 'transcript-user-1',
        type: 'user_text',
        transcriptMessageId: 'transcript-user-1',
      },
      {
        type: 'assistant_text',
        transcriptMessageId: 'transcript-assistant-1',
      },
      {
        type: 'tool_use',
      },
    ])
  })

  it('keeps transcript block ids stable across repeated history mapping', () => {
    const messages: MessageEntry[] = [
      {
        id: 'assistant-tools-1',
        type: 'tool_use',
        timestamp: '2026-04-06T00:00:00.000Z',
        content: [
          { type: 'thinking', thinking: 'Inspecting the workspace' },
          { type: 'tool_use', name: 'Bash', id: 'bash-1', input: { command: 'pwd' } },
          { type: 'tool_use', name: 'Glob', id: 'glob-1', input: { pattern: '*' } },
        ],
      },
      {
        id: 'user-tool-results-1',
        type: 'tool_result',
        timestamp: '2026-04-06T00:00:01.000Z',
        content: [
          { type: 'tool_result', tool_use_id: 'bash-1', content: '/workspace', is_error: false },
          { type: 'tool_result', tool_use_id: 'glob-1', content: 'src', is_error: false },
        ],
      },
    ]

    const firstIds = mapHistoryMessagesToUiMessages(messages).map((message) => message.id)
    const secondIds = mapHistoryMessagesToUiMessages(messages).map((message) => message.id)

    expect(secondIds).toEqual(firstIds)
    expect(firstIds).toEqual([
      'assistant-tools-1-block-0',
      'assistant-tools-1-block-1',
      'assistant-tools-1-block-2',
      'user-tool-results-1-block-0',
      'user-tool-results-1-block-1',
    ])
  })

  it('restores slash-command metadata as readable history while skipping malformed breadcrumbs', () => {
    const messages: MessageEntry[] = [
      {
        id: 'agent-command-string',
        type: 'user',
        timestamp: '2026-06-15T03:32:13.000Z',
        content: [
          '<command-message>agent</command-message>',
          '<command-name>/agent</command-name>',
          '<command-args>Plan 222</command-args>',
        ].join('\n'),
      },
      {
        id: 'agent-command-array',
        type: 'user',
        timestamp: '2026-06-15T03:32:14.000Z',
        content: [
          {
            type: 'text',
            text: [
              '<command-message>agent</command-message>',
              '<command-name>/agent</command-name>',
              '<command-args>Plan 333</command-args>',
            ].join('\n'),
          },
        ],
      },
      {
        id: 'malformed-command',
        type: 'user',
        timestamp: '2026-06-15T03:32:14.500Z',
        content: '<command-name>/agent</command-name> malformed breadcrumb',
      },
      {
        id: 'transcript-user-1',
        type: 'user',
        timestamp: '2026-06-15T03:32:15.000Z',
        content: '继续处理这个问题',
      },
    ]

    expect(mapHistoryMessagesToUiMessages(messages)).toMatchObject([
      {
        id: 'agent-command-string',
        type: 'user_text',
        content: '/agent Plan 222',
      },
      {
        id: 'agent-command-array',
        type: 'user_text',
        content: '/agent Plan 333',
      },
      {
        id: 'transcript-user-1',
        type: 'user_text',
        content: '继续处理这个问题',
      },
    ])
  })

  it('restores user-invoked skill command metadata as readable user history', () => {
    const messages: MessageEntry[] = [
      {
        id: 'skill-command-user',
        type: 'user',
        timestamp: '2026-06-26T14:59:44.000Z',
        content: [
          '<command-message>frontend-design</command-message>',
          '<command-name>/frontend-design</command-name>',
          '<command-args>redesign the settings page</command-args>',
        ].join('\n'),
      },
    ]

    const mapped = mapHistoryMessagesToUiMessages(messages)

    expect(mapped).toMatchObject([
      {
        id: 'skill-command-user',
        type: 'user_text',
        content: '/frontend-design redesign the settings page',
        transcriptMessageId: 'skill-command-user',
      },
    ])
    expect(mapped[0]?.type === 'user_text' ? mapped[0].content : '').not.toContain('<command-message>')
  })

  it('restores persisted image user messages as renderable attachments without exposing image metadata text', () => {
    const messages: MessageEntry[] = [
      {
        id: 'image-user-1',
        type: 'user',
        timestamp: '2026-06-04T08:07:15.803Z',
        content: [
          { type: 'text', text: '解释一下这张图片讲了什么东西' },
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: 'image/jpeg',
              data: 'JPEGBASE64',
            },
          },
          {
            type: 'text',
            text: '[Image source: /Users/test/.claude/uploads/session-1/pasted-image.jpeg]',
          },
        ],
      },
    ]

    const mapped = mapHistoryMessagesToUiMessages(messages)

    expect(mapped).toMatchObject([
      {
        id: 'image-user-1',
        type: 'user_text',
        content: '解释一下这张图片讲了什么东西',
        modelContent: [
          '解释一下这张图片讲了什么东西',
          '[Image source: /Users/test/.claude/uploads/session-1/pasted-image.jpeg]',
        ].join('\n'),
        attachments: [{
          type: 'image',
          name: 'pasted-image.jpeg',
          path: '/Users/test/.claude/uploads/session-1/pasted-image.jpeg',
          data: 'data:image/jpeg;base64,JPEGBASE64',
          mimeType: 'image/jpeg',
        }],
      },
    ])
  })

  it('restores multiple persisted images with their matching source paths in order', () => {
    const mapped = mapHistoryMessagesToUiMessages([
      {
        id: 'multi-image-user-1',
        type: 'user',
        timestamp: '2026-06-04T08:07:15.803Z',
        content: [
          { type: 'text', text: '对比这两张图' },
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: 'image/jpeg',
              data: 'FIRSTJPEG',
            },
          },
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: 'image/png',
              data: 'SECONDPNG',
            },
          },
          {
            type: 'text',
            text: '[Image source: /Users/test/.claude/uploads/session-1/first-pasted-image.jpeg]',
          },
          {
            type: 'text',
            text: '[Image source: /Users/test/.claude/uploads/session-1/second-pasted-image.png]',
          },
        ],
      },
    ])

    expect(mapped).toMatchObject([
      {
        id: 'multi-image-user-1',
        type: 'user_text',
        content: '对比这两张图',
        attachments: [
          {
            type: 'image',
            name: 'first-pasted-image.jpeg',
            path: '/Users/test/.claude/uploads/session-1/first-pasted-image.jpeg',
            data: 'data:image/jpeg;base64,FIRSTJPEG',
            mimeType: 'image/jpeg',
          },
          {
            type: 'image',
            name: 'second-pasted-image.png',
            path: '/Users/test/.claude/uploads/session-1/second-pasted-image.png',
            data: 'data:image/png;base64,SECONDPNG',
            mimeType: 'image/png',
          },
        ],
      },
    ])
  })

  it('keeps image-looking text visible when history has no image block', () => {
    const mapped = mapHistoryMessagesToUiMessages([
      {
        id: 'plain-text-user-1',
        type: 'user',
        timestamp: '2026-06-04T08:07:15.803Z',
        content: [
          { type: 'text', text: '[Image source: /tmp/example.png]' },
        ],
      },
    ])

    expect(mapped).toMatchObject([
      {
        id: 'plain-text-user-1',
        type: 'user_text',
        content: '[Image source: /tmp/example.png]',
      },
    ])
  })

  it('restores visual selection history as annotated screenshot attachment without exposing model prompt', () => {
    const modelPrompt = [
      '请根据截图中编号 1 的蓝色标注修改本地前端。',
      '目标元素：<time>',
      'Selector：#root > main > section > ol > li:nth-of-type(1) > article > div:nth-of-type(1) > time',
      'DOM 路径：body:nth-child(2) > div:nth-child(1) > main:nth-child(1) > section:nth-child(1) > ol:nth-child(4) > li:nth-child(1) > article:nth-child(1) > div:nth-child(3) > time:nth-child(2)',
      '页面标题：Todo Desk Board',
      '页面 URL：http://127.0.0.1:47931/',
      '当前文本：06/10 21:12',
      '用户注释：',
      '这里的时间加上年份',
      '请优先依据截图里的编号标注定位元素，selector 只作为辅助线索。',
    ].join('\n')

    const mapped = mapHistoryMessagesToUiMessages([
      {
        id: 'selection-user-1',
        type: 'user',
        timestamp: '2026-06-10T16:20:00.000Z',
        content: [
          { type: 'text', text: modelPrompt },
          {
            type: 'image',
            source: {
              media_type: 'image/png',
              data: 'SELECTIONPNG',
            },
          },
        ],
      } as MessageEntry,
    ])

    expect(mapped).toMatchObject([
      {
        id: 'selection-user-1',
        type: 'user_text',
        content: '',
        modelContent: modelPrompt,
        attachments: [{
          type: 'image',
          name: '<time>',
          data: 'data:image/png;base64,SELECTIONPNG',
          mimeType: 'image/png',
          note: '这里的时间加上年份',
          quote: '#root > main > section > ol > li:nth-of-type(1) > article > div:nth-of-type(1) > time',
        }],
      },
    ])
  })

  it('restores a batch selection as one numbered screenshot group with a compact summary', () => {
    const modelPrompt = [
      '请一次性处理以下批量标注的本地前端修改。每张截图中的蓝色编号与下方元素编号一一对应。',
      '',
      '[元素 1]',
      '目标元素：<h1>',
      'Selector：#title',
      '用户注释：',
      '标题更轻一点',
      '[元素 1 结束]',
      '',
      '[元素 3]',
      '目标元素：<button>',
      'Selector：#cta',
      '用户注释：',
      '按钮更醒目',
      '[元素 3 结束]',
      '',
      '请优先依据截图里的编号标注定位元素，selector 只作为辅助线索。',
    ].join('\n')

    const mapped = mapHistoryMessagesToUiMessages([{
      id: 'selection-batch-user-1',
      type: 'user',
      timestamp: '2026-06-10T16:20:00.000Z',
      content: [
        { type: 'text', text: modelPrompt },
        { type: 'image', source: { media_type: 'image/png', data: 'FIRSTPNG' } },
        { type: 'image', source: { media_type: 'image/png', data: 'THIRDPNG' } },
      ],
    } as MessageEntry])

    expect(mapped).toMatchObject([{
      id: 'selection-batch-user-1',
      type: 'user_text',
      content: '2 page changes',
      modelContent: modelPrompt,
      attachments: [
        { type: 'image', name: '<h1>', note: '标题更轻一点', quote: '#title', selectionNumber: 1 },
        { type: 'image', name: '<button>', note: '按钮更醒目', quote: '#cta', selectionNumber: 3 },
      ],
    }])
  })

  it('restores /goal local command output from transcript history', () => {
    const messages: MessageEntry[] = [
      {
        id: 'goal-command',
        type: 'system',
        timestamp: '2026-04-06T00:00:00.000Z',
        content: '<command-name>/goal</command-name>\n<command-args>ship the smoke test</command-args>',
      },
      {
        id: 'goal-output',
        type: 'system',
        timestamp: '2026-04-06T00:00:01.000Z',
        content: '<local-command-stdout>Goal set: ship the smoke test</local-command-stdout>',
      },
    ]

    expect(mapHistoryMessagesToUiMessages(messages)).toMatchObject([
      {
        id: 'goal-command',
        type: 'user_text',
        content: '/goal ship the smoke test',
      },
      {
        id: 'goal-output',
        type: 'goal_event',
        action: 'created',
        status: 'active',
        objective: 'ship the smoke test',
      },
    ])
  })

  it('restores repeated /goal set output as the current created event', () => {
    const messages: MessageEntry[] = [
      {
        id: 'goal-command',
        type: 'system',
        timestamp: '2026-04-06T00:00:00.000Z',
        content: '<command-name>/goal</command-name>\n<command-args>ship the replacement target</command-args>',
      },
      {
        id: 'goal-output',
        type: 'system',
        timestamp: '2026-04-06T00:00:01.000Z',
        content: '<local-command-stdout>Goal set: ship the replacement target</local-command-stdout>',
      },
    ]

    expect(mapHistoryMessagesToUiMessages(messages)).toMatchObject([
      {
        id: 'goal-command',
        type: 'user_text',
        content: '/goal ship the replacement target',
      },
      {
        id: 'goal-output',
        type: 'goal_event',
        action: 'created',
        status: 'active',
        objective: 'ship the replacement target',
      },
    ])
  })

  it('restores /goal continuation markers from transcript history', () => {
    const messages: MessageEntry[] = [
      {
        id: 'goal-continuing',
        type: 'system',
        timestamp: '2026-04-06T00:00:02.000Z',
        content: '<local-command-stdout>Goal continuing: verify the release path</local-command-stdout>',
      },
    ]

    expect(mapHistoryMessagesToUiMessages(messages)).toMatchObject([
      {
        id: 'goal-continuing',
        type: 'goal_event',
        action: 'status',
        status: 'continuing',
        message: 'Goal continuing: verify the release path',
      },
    ])
  })

  it('restores /goal preserved timeout markers from transcript history as active status', async () => {
    const messages: MessageEntry[] = [
      {
        id: 'goal-preserved',
        type: 'system',
        timestamp: '2026-04-06T00:00:03.000Z',
        content: '<local-command-stdout>Goal preserved: Goal evaluator failed: evaluation timed out</local-command-stdout>',
      },
    ]

    expect(mapHistoryMessagesToUiMessages(messages)).toMatchObject([
      {
        id: 'goal-preserved',
        type: 'goal_event',
        action: 'status',
        status: 'active',
        message: 'Goal preserved: Goal evaluator failed: evaluation timed out',
      },
    ])

    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [
        {
          id: 'goal-set',
          type: 'system',
          timestamp: '2026-04-06T00:00:01.000Z',
          content: '<local-command-stdout>Goal set: keep shipping</local-command-stdout>',
        },
        {
          id: 'goal-preserved',
          type: 'system',
          timestamp: '2026-04-06T00:00:03.000Z',
          content: '<local-command-stdout>Goal preserved: Goal evaluator failed: evaluation timed out</local-command-stdout>',
        },
      ],
    })

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ messages: [] }),
      },
    })

    await useChatStore.getState().loadHistory(TEST_SESSION_ID)

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.activeGoal).toMatchObject({
      action: 'status',
      status: 'active',
      objective: 'keep shipping',
      message: 'Goal preserved: Goal evaluator failed: evaluation timed out',
    })
  })

  it('restores completed /goal state from transcript history after app restart', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [
        {
          id: 'goal-command',
          type: 'system',
          timestamp: '2026-04-06T00:00:00.000Z',
          content: '<command-name>/goal</command-name>\n<command-args>ship the smoke test</command-args>',
        },
        {
          id: 'goal-output',
          type: 'system',
          timestamp: '2026-04-06T00:00:01.000Z',
          content: '<local-command-stdout>Goal set: ship the smoke test</local-command-stdout>',
        },
        {
          id: 'goal-complete',
          type: 'system',
          timestamp: '2026-04-06T00:00:02.000Z',
          content: '<local-command-stdout>Goal marked complete.</local-command-stdout>',
        },
      ],
    })

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ messages: [] }),
      },
    })

    await useChatStore.getState().loadHistory(TEST_SESSION_ID)

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      {
        id: 'goal-command',
        type: 'user_text',
        content: '/goal ship the smoke test',
      },
      {
        id: 'goal-output',
        type: 'goal_event',
        action: 'created',
        objective: 'ship the smoke test',
      },
      {
        id: 'goal-complete',
        type: 'goal_event',
        action: 'completed',
        message: 'Goal marked complete.',
      },
    ])
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.activeGoal).toMatchObject({
      action: 'completed',
      status: 'complete',
      objective: 'ship the smoke test',
    })
  })

  it('restores token usage from transcript history after reopening a session', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [
        {
          id: 'user-1',
          type: 'user',
          timestamp: '2026-04-06T00:00:00.000Z',
          content: 'build the docs',
        },
        {
          id: 'assistant-1',
          type: 'assistant',
          timestamp: '2026-04-06T00:00:01.000Z',
          content: 'done',
          usage: { input_tokens: 1200, output_tokens: 80 },
        },
        {
          id: 'assistant-2',
          type: 'assistant',
          timestamp: '2026-04-06T00:00:02.000Z',
          content: [{ type: 'text', text: 'follow-up done' }],
          usage: { input_tokens: 3400, output_tokens: 120 },
        },
      ],
    })

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [],
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
        }),
      },
    })

    await useChatStore.getState().loadHistory(TEST_SESSION_ID)

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.tokenUsage).toEqual({
      input_tokens: 4600,
      output_tokens: 200,
    })
  })

  it('uses transcript terminal events to repair stale live goal and background task state', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [
        {
          id: 'goal-command',
          type: 'system',
          timestamp: '2026-04-06T00:00:00.000Z',
          content: '<command-name>/goal</command-name>\n<command-args>ship the smoke test</command-args>',
        },
        {
          id: 'goal-output',
          type: 'system',
          timestamp: '2026-04-06T00:00:01.000Z',
          content: '<local-command-stdout>Goal set: ship the smoke test</local-command-stdout>',
        },
        {
          id: 'goal-complete',
          type: 'system',
          timestamp: '2026-04-06T00:00:02.000Z',
          content: '<local-command-stdout>Goal marked complete.</local-command-stdout>',
        },
      ],
      taskNotifications: [
        {
          taskId: 'agent-task-1',
          toolUseId: 'agent-tool-1',
          status: 'completed',
          summary: 'Agent completed',
          timestamp: '2026-04-06T00:00:03.000Z',
        },
      ],
    })

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          historyHydrated: true,
          messages: [{ id: 'visible-message', type: 'assistant_text', content: 'already rendered', timestamp: 1 }],
          activeGoal: {
            action: 'created',
            status: 'active',
            objective: 'ship the smoke test',
            updatedAt: 1,
          },
          backgroundAgentTasks: {
            'agent-tool-1': {
              taskId: 'agent-tool-1',
              toolUseId: 'agent-tool-1',
              status: 'running',
              taskType: 'local_agent',
              description: 'Review app',
              startedAt: 1,
              updatedAt: 2,
            },
          },
        }),
      },
    })

    await useChatStore.getState().loadHistory(TEST_SESSION_ID)

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.messages).toMatchObject([
      { id: 'visible-message', type: 'assistant_text', content: 'already rendered' },
      {
        id: 'goal-complete',
        type: 'goal_event',
        action: 'completed',
        message: 'Goal marked complete.',
      },
    ])
    expect(session?.activeGoal).toMatchObject({
      action: 'completed',
      status: 'complete',
      objective: 'ship the smoke test',
    })
    expect(session?.backgroundAgentTasks?.['agent-tool-1']).toBeUndefined()
    expect(session?.backgroundAgentTasks?.['agent-task-1']).toMatchObject({
      taskId: 'agent-task-1',
      toolUseId: 'agent-tool-1',
      status: 'completed',
      description: 'Review app',
      summary: 'Agent completed',
    })
  })

  it('restores only root-run background activity from joined session history', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [
        {
          id: 'root-shell-use',
          type: 'assistant',
          timestamp: '2026-04-06T00:00:00.000Z',
          content: [{
            type: 'tool_use',
            id: 'root-shell-tool',
            name: 'Bash',
            input: { command: 'bun test', run_in_background: true },
          }],
        },
        {
          id: 'root-shell-result',
          type: 'tool_result',
          timestamp: '2026-04-06T00:00:01.000Z',
          content: [{
            type: 'tool_result',
            tool_use_id: 'root-shell-tool',
            content: 'Command running in background with ID: root-shell-task',
          }],
        },
        {
          id: 'child-shell-use',
          type: 'assistant',
          timestamp: '2026-04-06T00:00:02.000Z',
          parentToolUseId: 'agent-parent',
          content: [{
            type: 'tool_use',
            id: 'agent-parent/agent-child/child-shell-tool',
            original_tool_use_id: 'child-shell-tool',
            name: 'Bash',
            input: { command: 'bun run child-check', run_in_background: true },
          }],
        },
        {
          id: 'child-shell-result',
          type: 'tool_result',
          timestamp: '2026-04-06T00:00:03.000Z',
          parentToolUseId: 'agent-parent',
          content: [{
            type: 'tool_result',
            tool_use_id: 'agent-parent/agent-child/child-shell-tool',
            content: 'Command running in background with ID: child-shell-task',
          }],
        },
        {
          id: 'child-shell-notification',
          type: 'user',
          timestamp: '2026-04-06T00:00:04.000Z',
          parentToolUseId: 'agent-parent',
          content: '<task-notification>\n<task-id>child-shell-task</task-id>\n<tool-use-id>agent-parent/agent-child/child-shell-tool</tool-use-id>\n<status>completed</status>\n<summary>Child checks passed</summary>\n</task-notification>',
        },
      ],
      taskNotifications: [
        {
          taskId: 'root-shell-task',
          toolUseId: 'root-shell-tool',
          status: 'completed',
          summary: 'Root checks passed',
        },
        {
          taskId: 'child-shell-task',
          toolUseId: 'child-shell-tool',
          status: 'completed',
          summary: 'Persisted child checks passed',
        },
      ],
    })
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ messages: [] }),
      },
    })

    await useChatStore.getState().loadHistory(TEST_SESSION_ID)

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.backgroundAgentTasks?.['root-shell-task']).toMatchObject({
      taskId: 'root-shell-task',
      toolUseId: 'root-shell-tool',
      status: 'completed',
    })
    expect(session?.backgroundAgentTasks?.['child-shell-task']).toBeUndefined()
    expect(session?.agentTaskNotifications?.['agent-parent/agent-child/child-shell-tool'])
      .toBeUndefined()
  })

  it.each(['Bash:0', 'root-shell-task'])(
    'restores a stopped shell on cold load with terminal toolUseId %s',
    async (toolUseId) => {
      vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
        messages: [
          {
            id: 'root-shell-use',
            type: 'assistant',
            timestamp: '2026-04-06T00:00:00.000Z',
            content: [{
              type: 'tool_use',
              id: 'Bash:0',
              name: 'Bash',
              input: { command: 'bun test', run_in_background: true },
            }],
          },
          {
            id: 'root-shell-result',
            type: 'tool_result',
            timestamp: '2026-04-06T00:00:01.000Z',
            content: [{
              type: 'tool_result',
              tool_use_id: 'Bash:0',
              content: 'Command running in background with ID: root-shell-task',
            }],
          },
        ],
        taskNotifications: [
          {
            taskId: 'root-shell-task',
            toolUseId,
            status: 'stopped',
            summary: 'Background task stopped',
            timestamp: '2026-04-06T00:00:02.000Z',
          },
          {
            taskId: 'root-shell-task',
            toolUseId: 'unrelated-shell-tool',
            status: 'failed',
            summary: 'A task ID match must not override an unrelated real tool anchor',
            timestamp: '2026-04-06T00:00:03.000Z',
          },
          {
            taskId: 'root-shell-task',
            toolUseId: 'root-shell-task',
            ownerAgentId: 'child-agent',
            status: 'failed',
            summary: 'An owned child notification must not replace the root outcome',
            timestamp: '2026-04-06T00:00:03.000Z',
          },
          {
            taskId: 'unjoined-child-task',
            toolUseId: 'unjoined-child-task',
            status: 'stopped',
            summary: 'An unowned task with no root transcript anchor must stay excluded',
          },
        ],
      })
      useChatStore.setState({
        sessions: {
          [TEST_SESSION_ID]: makeSession({ messages: [] }),
        },
      })

      await useChatStore.getState().loadHistory(TEST_SESSION_ID)

      const session = useChatStore.getState().sessions[TEST_SESSION_ID]
      expect(session?.backgroundAgentTasks?.['root-shell-task']).toMatchObject({
        taskId: 'root-shell-task',
        toolUseId: 'Bash:0',
        status: 'stopped',
        summary: 'Background task stopped',
      })
      expect(session?.agentTaskNotifications?.['Bash:0']).toMatchObject({
        taskId: 'root-shell-task',
        toolUseId: 'Bash:0',
        status: 'stopped',
      })
      expect(session?.agentTaskNotifications?.['root-shell-task']).toBeUndefined()
      expect(session?.agentTaskNotifications?.['unrelated-shell-tool']).toBeUndefined()
      expect(session?.backgroundAgentTasks?.['unjoined-child-task']).toBeUndefined()
    },
  )

  it('does not assign an unjoined child notification to the root run', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [{
        id: 'root-agent-use',
        type: 'assistant',
        timestamp: '2026-04-06T00:00:00.000Z',
        content: [{
          type: 'tool_use',
          id: 'root-agent-tool',
          name: 'Agent',
          input: { description: 'Run child checks' },
        }],
      }],
      taskNotifications: [{
        taskId: 'child-shell-task',
        toolUseId: 'child-shell-tool',
        status: 'completed',
        summary: 'Child shell completed before its parent returned',
      }],
    })
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ messages: [] }),
      },
    })

    await useChatStore.getState().loadHistory(TEST_SESSION_ID)

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.agentTaskNotifications).toEqual({})
    expect(session?.backgroundAgentTasks).toEqual({})
  })

  it('uses persisted owner identity when root and child reuse the same tool id', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [
        {
          id: 'root-shell-use',
          type: 'assistant',
          timestamp: '2026-04-06T00:00:00.000Z',
          content: [{
            type: 'tool_use',
            id: 'Bash:0',
            name: 'Bash',
            input: { command: 'bun test', run_in_background: true },
          }],
        },
        {
          id: 'root-shell-result',
          type: 'tool_result',
          timestamp: '2026-04-06T00:00:01.000Z',
          content: [{
            type: 'tool_result',
            tool_use_id: 'Bash:0',
            content: 'Command running in background with ID: root-shell-task',
          }],
        },
      ],
      taskNotifications: [
        {
          taskId: 'root-shell-task',
          toolUseId: 'Bash:0',
          status: 'completed',
          summary: 'Root checks passed',
        },
        {
          taskId: 'child-shell-task',
          toolUseId: 'Bash:0',
          ownerAgentId: 'child-agent',
          status: 'failed',
          summary: 'Child checks failed',
        },
      ],
    })
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ messages: [] }),
      },
    })

    await useChatStore.getState().loadHistory(TEST_SESSION_ID)

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.backgroundAgentTasks?.['root-shell-task']).toMatchObject({
      status: 'completed',
      summary: 'Root checks passed',
    })
    expect(session?.backgroundAgentTasks?.['child-shell-task']).toBeUndefined()
    expect(session?.agentTaskNotifications?.['Bash:0']).toMatchObject({
      taskId: 'root-shell-task',
      status: 'completed',
    })
  })

  function mockRestoredSubagentActivity() {
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [
        {
          id: 'restored-child-use',
          type: 'assistant',
          timestamp: '2026-08-02T10:22:48.000Z',
          parentToolUseId: 'agent-parent',
          content: [{
            type: 'tool_use',
            id: 'agent-parent/agent-a500/call-child',
            original_tool_use_id: 'call-child',
            name: 'Grep',
            input: { pattern: 'needle' },
          }],
        },
        {
          id: 'restored-child-result',
          type: 'user',
          timestamp: '2026-08-02T10:22:49.000Z',
          parentToolUseId: 'agent-parent',
          content: [{
            type: 'tool_result',
            tool_use_id: 'agent-parent/agent-a500/call-child',
            original_tool_use_id: 'call-child',
            content: 'match',
          }],
        },
      ],
    })
  }

  it('backfills a synchronous subagent tool call missing from the live stream', async () => {
    mockRestoredSubagentActivity()
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          historyHydrated: true,
          messages: [
            {
              id: 'live-agent',
              type: 'tool_use',
              toolName: 'Agent',
              toolUseId: 'agent-parent',
              input: { description: 'Review code' },
              timestamp: 1,
            },
            {
              id: 'live-orphan-result',
              type: 'tool_result',
              toolUseId: 'agent-parent/call-child',
              originalToolUseId: 'call-child',
              content: 'match',
              isError: false,
              parentToolUseId: 'agent-parent',
              timestamp: 2,
            },
          ],
        }),
      },
    })

    await useChatStore.getState().loadHistory(TEST_SESSION_ID)

    const messages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages ?? []
    const childUses = messages.filter((message) =>
      message.type === 'tool_use' && message.parentToolUseId === 'agent-parent')
    const childResults = messages.filter((message) =>
      message.type === 'tool_result' && message.parentToolUseId === 'agent-parent')
    expect(childUses).toHaveLength(1)
    expect(childUses[0]).toMatchObject({
      toolName: 'Grep',
      toolUseId: 'agent-parent/call-child',
    })
    expect(childResults).toHaveLength(1)
    expect(childResults[0]).toMatchObject({ toolUseId: 'agent-parent/call-child' })
    expect(messages.indexOf(childUses[0]!)).toBeLessThan(
      messages.indexOf(childResults[0]!),
    )
  })

  it('does not duplicate complete live subagent activity during history hydration', async () => {
    mockRestoredSubagentActivity()
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [
            {
              id: 'live-agent',
              type: 'tool_use',
              toolName: 'Agent',
              toolUseId: 'agent-parent',
              input: { description: 'Review code' },
              timestamp: 1,
            },
            {
              id: 'live-child-use',
              type: 'tool_use',
              toolName: 'Grep',
              toolUseId: 'agent-parent/call-child',
              originalToolUseId: 'call-child',
              input: { pattern: 'needle' },
              parentToolUseId: 'agent-parent',
              timestamp: 2,
            },
            {
              id: 'live-child-result',
              type: 'tool_result',
              toolUseId: 'agent-parent/call-child',
              originalToolUseId: 'call-child',
              content: 'match',
              isError: false,
              parentToolUseId: 'agent-parent',
              timestamp: 3,
            },
          ],
        }),
      },
    })

    await useChatStore.getState().loadHistory(TEST_SESSION_ID)

    const messages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages ?? []
    expect(messages.filter((message) =>
      message.type === 'tool_use' && message.parentToolUseId === 'agent-parent')).toHaveLength(1)
    expect(messages.filter((message) =>
      message.type === 'tool_result' && message.parentToolUseId === 'agent-parent')).toHaveLength(1)
  })

  it('keeps restored history when live output arrives during the initial history load', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ messages: [], chatState: 'streaming' }),
      },
    })

    const historyLoad = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledWith(TEST_SESSION_ID, expect.objectContaining({ signal: expect.any(AbortSignal) }))
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'thinking',
      text: 'live progress while old messages are loading',
      complete: true,
    })
    resolveHistory({
      messages: [
        {
          id: 'restored-user',
          type: 'user',
          timestamp: '2026-08-31T00:00:00.000Z',
          content: 'old prompt',
        },
        {
          id: 'restored-assistant',
          type: 'assistant',
          timestamp: '2026-08-31T00:00:01.000Z',
          content: [{ type: 'text', text: 'old answer' }],
        },
      ],
    })
    await historyLoad

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      { type: 'user_text', content: 'old prompt' },
      { type: 'assistant_text', content: 'old answer' },
      { type: 'thinking', content: 'live progress while old messages are loading' },
    ])
    const timer = useChatStore.getState().sessions[TEST_SESSION_ID]?.elapsedTimer
    if (timer) clearInterval(timer)
  })

  it.each([
    ['stream retry', 'thinking'],
    ['stream retry', 'none'],
    ['stream retry', 'merged tool'],
    ['stream retry', 'ambiguous tool'],
    ['running snapshot', 'thinking'],
    ['running snapshot', 'none'],
    ['running snapshot', 'merged tool'],
    ['running snapshot', 'ambiguous tool'],
  ] as const)(
    'preserves cold history through a %s when attempt output is %s',
    async (reset, attemptOutput) => {
      const sessionId = `cold-attempt-${reset}-${attemptOutput}`
      let resolveHistory!: (value: { messages: MessageEntry[] }) => void
      vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
        resolveHistory = resolve
      }))
      useChatStore.getState().connectToSession(sessionId, { minimalBootstrap: true })
      try {
        const historyLoad = useChatStore.getState().loadHistory(sessionId)
        useChatStore.getState().handleServerMessage(sessionId, {
          type: 'status',
          state: 'thinking',
          attemptStart: true,
        })
        if (attemptOutput === 'thinking') {
          useChatStore.getState().handleServerMessage(sessionId, {
            type: 'thinking',
            text: 'discard this failed attempt',
            complete: true,
          })
        } else if (attemptOutput !== 'none') {
          useChatStore.getState().handleServerMessage(sessionId, {
            type: 'content_start',
            blockType: 'tool_use',
            toolUseId: 'attempt-tool',
            toolName: 'Read',
          })
        }
        const liveToolId = useChatStore.getState().getSession(sessionId).messages[0]?.id
        const durableTools: MessageEntry[] = Array.from({
          length: attemptOutput === 'merged tool' ? 1 : attemptOutput === 'ambiguous tool' ? 2 : 0,
        }, (_, index) => ({
          id: `restored-tool-${index}`,
          type: 'assistant',
          timestamp: '2026-08-31T00:00:02.000Z',
          content: [{ type: 'tool_use', id: 'attempt-tool', name: 'Read', input: {} }],
        }))
        resolveHistory({ messages: [
          {
            id: 'restored-user',
            type: 'user',
            timestamp: '2026-08-31T00:00:00.000Z',
            content: 'old prompt',
          },
          {
            id: 'restored-assistant',
            type: 'assistant',
            timestamp: '2026-08-31T00:00:01.000Z',
            content: [{ type: 'text', text: 'old answer' }],
          },
          ...durableTools,
        ] })
        await historyLoad
        const hydratedMessages = useChatStore.getState().getSession(sessionId).messages
        expect(hydratedMessages).toEqual(
          expect.arrayContaining([expect.objectContaining({ content: 'old answer' })]),
        )
        if (attemptOutput === 'merged tool') {
          const tools = hydratedMessages.filter((message) => message.type === 'tool_use')
          expect(tools).toHaveLength(1)
          expect(tools[0]?.id).not.toBe(liveToolId)
        }
        if (attemptOutput === 'none') {
          useChatStore.getState().handleServerMessage(sessionId, {
            type: 'thinking',
            text: 'discard output received after hydration',
            complete: true,
          })
        }

        useChatStore.getState().handleServerMessage(sessionId, reset === 'stream retry'
          ? { type: 'streaming_fallback', cause: 'stream_retry' }
          : { type: 'session_state', turnState: 'running' })

        expect(useChatStore.getState().getSession(sessionId).messages).toMatchObject([
          { type: 'user_text', content: 'old prompt' },
          { type: 'assistant_text', content: 'old answer' },
          ...(attemptOutput === 'ambiguous tool'
            ? [{ type: 'tool_use' }, { type: 'tool_use' }]
            : []),
        ])
      } finally {
        useChatStore.getState().disconnectSession(sessionId)
      }
    },
  )

  it('drops the tool calls a retried stream attempt finished streaming but never ran', () => {
    const send = (message: ServerMessage) =>
      useChatStore.getState().handleServerMessage(TEST_SESSION_ID, message)
    const planBeforeAttempt = [{ id: '1', subject: 'Earlier plan', status: 'in_progress' }]
    cliTaskStoreSnapshot.sessionId = TEST_SESSION_ID
    cliTaskStoreSnapshot.tasks = planBeforeAttempt
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'thinking',
          messages: [
            { id: 'user-1', type: 'user_text', content: 'Fix the build', timestamp: 1 },
            {
              id: 'earlier-read',
              type: 'tool_use',
              toolName: 'Read',
              toolUseId: 'toolu_earlier_read',
              input: { file_path: 'build.log' },
              timestamp: 2,
              isPending: false,
            },
            {
              id: 'earlier-read-result',
              type: 'tool_result',
              toolUseId: 'toolu_earlier_read',
              content: 'error TS2322',
              isError: false,
              timestamp: 3,
            },
            // From an earlier turn, before this attempt: never this retry's to drop.
            {
              id: 'earlier-unresolved',
              type: 'tool_use',
              toolName: 'Bash',
              toolUseId: 'toolu_earlier_unresolved',
              input: { command: 'ls' },
              timestamp: 4,
              isPending: false,
            },
          ],
        }),
      },
    })

    send({ type: 'status', state: 'thinking', attemptStart: true })
    // The server completes a call at its block stop, before message_stop.
    send({ type: 'content_start', blockType: 'tool_use', toolName: 'TodoWrite', toolUseId: 'toolu_ghost_todo' })
    send({
      type: 'tool_use_complete',
      toolName: 'TodoWrite',
      toolUseId: 'toolu_ghost_todo',
      input: { todos: [{ content: 'Plan from the discarded attempt', status: 'in_progress' }] },
    })
    send({ type: 'content_start', blockType: 'tool_use', toolName: 'Bash', toolUseId: 'toolu_ghost_bash' })
    send({
      type: 'tool_use_complete',
      toolName: 'Bash',
      toolUseId: 'toolu_ghost_bash',
      input: { command: 'npm run build' },
    })
    // A call that did run keeps its card, as does a sub-agent's call still
    // running in the same window: only the root request is being retried.
    send({ type: 'tool_use_complete', toolName: 'Grep', toolUseId: 'toolu_ran', input: { pattern: 'TS2322' } })
    send({ type: 'tool_result', toolUseId: 'toolu_ran', content: 'src/a.ts', isError: false })
    send({
      type: 'tool_use_complete',
      toolName: 'Read',
      toolUseId: 'toolu_agent/toolu_child',
      input: { file_path: 'src/a.ts' },
      parentToolUseId: 'toolu_agent',
    })
    send({ type: 'content_start', blockType: 'tool_use', toolName: 'Edit', toolUseId: 'toolu_partial' })

    send({ type: 'streaming_fallback', cause: 'stream_retry' })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    const toolCards = session?.messages
      .filter((message): message is Extract<UIMessage, { type: 'tool_use' }> => message.type === 'tool_use')
      .map((message) => message.toolUseId)
    expect(toolCards).toEqual([
      'toolu_earlier_read',
      'toolu_earlier_unresolved',
      'toolu_ran',
      'toolu_agent/toolu_child',
    ])
    expect(session?.messages.filter((message) => message.type === 'tool_result')).toHaveLength(2)
    expect(session?.chatState).toBe('thinking')
    // The plan the discarded TodoWrite showed early is taken back.
    expect(setTasksFromTodosMock).toHaveBeenCalledTimes(1)
    expect(restoreTasksMock).toHaveBeenCalledWith({
      sessionId: TEST_SESSION_ID,
      tasks: planBeforeAttempt,
      completedAndDismissed: false,
      dismissedCompletionKey: null,
    })
  })

  it('keeps a TodoWrite that ran when a later stream attempt is retried', () => {
    const send = (message: ServerMessage) =>
      useChatStore.getState().handleServerMessage(TEST_SESSION_ID, message)
    cliTaskStoreSnapshot.sessionId = TEST_SESSION_ID
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'thinking',
          messages: [{ id: 'user-1', type: 'user_text', content: 'Plan the work', timestamp: 1 }],
        }),
      },
    })

    send({ type: 'status', state: 'thinking', attemptStart: true })
    send({
      type: 'tool_use_complete',
      toolName: 'TodoWrite',
      toolUseId: 'toolu_plan',
      input: { todos: [{ content: 'Committed plan', status: 'in_progress' }] },
    })
    send({ type: 'tool_result', toolUseId: 'toolu_plan', content: 'Todos have been modified', isError: false })
    send({ type: 'status', state: 'thinking', attemptStart: true })
    send({ type: 'streaming_fallback', cause: 'stream_retry' })

    expect(restoreTasksMock).not.toHaveBeenCalled()
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages
      .filter((message) => message.type === 'tool_use')
      .map((message) => message.type === 'tool_use' ? message.toolUseId : ''))
      .toEqual(['toolu_plan'])
  })

  it('treats the first history load as cold when a live task arrived before it started', async () => {
    const sessionId = 'cold-live-before-load'
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))

    useChatStore.getState().connectToSession(sessionId, {
      minimalBootstrap: true,
      prewarm: false,
    })
    useChatStore.getState().handleServerMessage(sessionId, {
      type: 'system_notification',
      subtype: 'task_started',
      data: {
        task_id: 'task-before-history',
        tool_use_id: 'tool-before-history',
        task_type: 'local_bash',
        description: 'Started before the transcript was hydrated',
      },
    })

    const historyLoad = useChatStore.getState().loadHistory(sessionId)
    resolveHistory({
      messages: [
        {
          id: 'restored-before-live-task-user',
          type: 'user',
          timestamp: '2026-08-31T00:00:00.000Z',
          content: 'durable prompt before the live task',
        },
        {
          id: 'restored-before-live-task-assistant',
          type: 'assistant',
          timestamp: '2026-08-31T00:00:01.000Z',
          content: 'durable reply before the live task',
        },
      ],
    })
    await historyLoad

    expect(useChatStore.getState().sessions[sessionId]?.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'user_text',
          content: 'durable prompt before the live task',
        }),
        expect.objectContaining({
          type: 'assistant_text',
          content: 'durable reply before the live task',
        }),
        expect.objectContaining({
          type: 'background_task',
          task: expect.objectContaining({ taskId: 'task-before-history' }),
        }),
      ]),
    )
  })

  it('starts a fresh history request after disconnecting and recreating the same session id', async () => {
    const sessionId = 'disconnect-recreate-load'
    const historyResolvers: Array<(value: { messages: MessageEntry[] }) => void> = []
    vi.mocked(sessionsApi.getFullHistory).mockImplementation(
      () => new Promise((resolve) => { historyResolvers.push(resolve) }),
    )

    useChatStore.getState().connectToSession(sessionId, { prewarm: false })
    expect(historyResolvers).toHaveLength(1)

    useChatStore.getState().disconnectSession(sessionId)
    useChatStore.getState().connectToSession(sessionId, { prewarm: false })
    expect(historyResolvers).toHaveLength(2)

    historyResolvers[1]!({
      messages: [{
        id: 'fresh-lifecycle-history',
        type: 'assistant',
        timestamp: '2026-08-31T00:00:01.000Z',
        content: 'fresh lifecycle history',
      }],
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[sessionId]?.historyStatus).toBe('ready')
    })

    historyResolvers[0]!({
      messages: [{
        id: 'stale-lifecycle-history',
        type: 'assistant',
        timestamp: '2026-08-31T00:00:00.000Z',
        content: 'stale lifecycle history',
      }],
    })
    await vi.waitFor(() => {
      const assistantText = (useChatStore.getState().sessions[sessionId]?.messages ?? [])
        .filter((message) => message.type === 'assistant_text')
        .map((message) => message.content)
      expect(assistantText).toEqual(['fresh lifecycle history'])
    })
  })

  it('backfills transcript rows persisted while a hydrated session was disconnected', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [
        {
          id: 'persisted-before-disconnect',
          type: 'assistant',
          timestamp: '2026-08-31T00:00:00.000Z',
          content: [{ type: 'text', text: 'already hydrated' }],
        },
        {
          id: 'persisted-while-disconnected',
          type: 'assistant',
          timestamp: '2026-08-31T00:00:01.000Z',
          content: [{ type: 'text', text: 'persisted while disconnected' }],
        },
      ],
    })
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          connectionState: 'disconnected',
          historyStatus: 'ready',
          historyHydrated: true,
          messages: [{
            id: 'persisted-before-disconnect',
            type: 'assistant_text',
            content: 'already hydrated',
            transcriptMessageId: 'persisted-before-disconnect',
            timestamp: 1,
          }],
        }),
      },
    })

    useChatStore.getState().connectToSession(TEST_SESSION_ID)
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.messages.filter((message) => (
      message.type === 'assistant_text' && message.content === 'already hydrated'
    ))).toHaveLength(1)
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'assistant_text',
      content: 'persisted while disconnected',
    }))
  })

  it('ignores an old reload after disconnecting and recreating the same session id', async () => {
    const sessionId = 'disconnect-recreate-reload'
    const historyResolvers: Array<(value: { messages: MessageEntry[] }) => void> = []
    vi.mocked(sessionsApi.getFullHistory).mockImplementation(
      () => new Promise((resolve) => { historyResolvers.push(resolve) }),
    )

    useChatStore.getState().connectToSession(sessionId, {
      minimalBootstrap: true,
      prewarm: false,
    })
    const staleReload = useChatStore.getState().reloadHistory(sessionId)
    expect(historyResolvers).toHaveLength(1)

    useChatStore.getState().disconnectSession(sessionId)
    useChatStore.getState().connectToSession(sessionId, { prewarm: false })
    expect(historyResolvers).toHaveLength(2)

    historyResolvers[1]!({
      messages: [{
        id: 'fresh-after-reload-lifecycle',
        type: 'assistant',
        timestamp: '2026-08-31T00:00:01.000Z',
        content: 'fresh history after reconnect',
      }],
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[sessionId]?.historyStatus).toBe('ready')
    })

    historyResolvers[0]!({
      messages: [{
        id: 'stale-reload-lifecycle',
        type: 'assistant',
        timestamp: '2026-08-31T00:00:00.000Z',
        content: 'stale reload from old lifecycle',
      }],
    })
    await staleReload

    const assistantText = (useChatStore.getState().sessions[sessionId]?.messages ?? [])
      .filter((message) => message.type === 'assistant_text')
      .map((message) => message.content)
    expect(assistantText).toEqual(['fresh history after reconnect'])
  })

  it('does not mistake an identical reply in a newer live turn for restored history', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ messages: [], chatState: 'streaming' }),
      },
    })

    const historyLoad = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    const store = useChatStore.getState()
    store.handleServerMessage(TEST_SESSION_ID, { type: 'content_start', blockType: 'text' })
    store.handleServerMessage(TEST_SESSION_ID, { type: 'content_delta', text: 'Done.' })
    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'thinking',
      text: 'live work after the repeated reply',
      complete: true,
    })
    resolveHistory({
      messages: [
        {
          id: 'restored-old-user',
          type: 'user',
          timestamp: '2026-08-31T00:00:00.000Z',
          content: 'old prompt',
        },
        {
          id: 'restored-old-assistant',
          type: 'assistant',
          timestamp: '2026-08-31T00:00:01.000Z',
          content: 'Done.',
        },
      ],
    })
    await historyLoad

    const messages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages ?? []
    const repeatedReplies = messages.filter((message) =>
      message.type === 'assistant_text' && message.content === 'Done.')
    expect(repeatedReplies).toHaveLength(2)
    expect(repeatedReplies[0]).toMatchObject({
      transcriptMessageId: 'restored-old-assistant',
    })
    expect(repeatedReplies[1]).not.toHaveProperty('transcriptMessageId')
    expect(messages).toContainEqual(expect.objectContaining({
      type: 'thinking',
      content: 'live work after the repeated reply',
    }))
    const timer = useChatStore.getState().sessions[TEST_SESSION_ID]?.elapsedTimer
    if (timer) clearInterval(timer)
  })

  it('does not mistake an identical completed reply for cold history loaded in parallel', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ messages: [], chatState: 'idle' }),
      },
    })

    const historyLoad = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    const store = useChatStore.getState()
    store.handleServerMessage(TEST_SESSION_ID, { type: 'content_start', blockType: 'text' })
    store.handleServerMessage(TEST_SESSION_ID, { type: 'content_delta', text: 'Done.' })
    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 1 },
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.chatState).toBe('idle')

    resolveHistory({
      messages: [
        {
          id: 'restored-old-user',
          type: 'user',
          timestamp: '2026-08-31T00:00:00.000Z',
          content: 'old prompt',
        },
        {
          id: 'restored-old-assistant',
          type: 'assistant',
          timestamp: '2026-08-31T00:00:01.000Z',
          content: 'Done.',
        },
      ],
    })
    await historyLoad

    const repeatedReplies = (
      useChatStore.getState().sessions[TEST_SESSION_ID]?.messages ?? []
    ).filter((message) => message.type === 'assistant_text' && message.content === 'Done.')
    expect(repeatedReplies).toHaveLength(2)
    expect(repeatedReplies[0]).toMatchObject({
      transcriptMessageId: 'restored-old-assistant',
    })
    expect(repeatedReplies[1]).not.toHaveProperty('transcriptMessageId')
  })

  it('does not mistake an identical stopped reply for cold history loaded in parallel', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ messages: [], chatState: 'idle' }),
      },
    })

    const historyLoad = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    const store = useChatStore.getState()
    store.handleServerMessage(TEST_SESSION_ID, { type: 'content_start', blockType: 'text' })
    store.handleServerMessage(TEST_SESSION_ID, { type: 'content_delta', text: 'Done.' })
    store.stopGeneration(TEST_SESSION_ID)
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.chatState).toBe('idle')

    resolveHistory({
      messages: [
        {
          id: 'restored-old-user',
          type: 'user',
          timestamp: '2026-08-31T00:00:00.000Z',
          content: 'old prompt',
        },
        {
          id: 'restored-old-assistant',
          type: 'assistant',
          timestamp: '2026-08-31T00:00:01.000Z',
          content: 'Done.',
        },
      ],
    })
    await historyLoad

    const repeatedReplies = (
      useChatStore.getState().sessions[TEST_SESSION_ID]?.messages ?? []
    ).filter((message) => message.type === 'assistant_text' && message.content === 'Done.')
    expect(repeatedReplies).toHaveLength(2)
    expect(repeatedReplies[0]).toMatchObject({
      transcriptMessageId: 'restored-old-assistant',
    })
    expect(repeatedReplies[1]).not.toHaveProperty('transcriptMessageId')
  })

  it('keeps newer live tool fields when cold history contains the same tool call', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ messages: [], chatState: 'tool_executing' }),
      },
    })

    const historyLoad = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    const store = useChatStore.getState()
    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'content_start',
      blockType: 'tool_use',
      toolName: 'Read',
      toolUseId: 'tool-1',
    })
    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_use_complete',
      toolName: 'Read',
      toolUseId: 'tool-1',
      input: { path: 'new-path.ts' },
    })
    resolveHistory({
      messages: [{
        id: 'restored-tool',
        type: 'assistant',
        timestamp: '2026-08-31T00:00:00.000Z',
        content: [{
          type: 'tool_use',
          id: 'tool-1',
          name: 'Read',
          input: { path: 'old-path.ts' },
        }],
      }],
    })
    await historyLoad

    const tools = (useChatStore.getState().sessions[TEST_SESSION_ID]?.messages ?? [])
      .filter((message) => message.type === 'tool_use')
    expect(tools).toHaveLength(1)
    expect(tools[0]).toMatchObject({
      toolUseId: 'tool-1',
      input: { path: 'new-path.ts' },
      isPending: false,
    })
  })

  it('keeps durable tool details when the live row is only a pending placeholder', async () => {
    const sessionId = 'cold-pending-tool-overlay'
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.getState().connectToSession(sessionId, {
      minimalBootstrap: true,
      prewarm: false,
    })

    const historyLoad = useChatStore.getState().loadHistory(sessionId)
    useChatStore.getState().handleServerMessage(sessionId, {
      type: 'content_start',
      blockType: 'tool_use',
      toolUseId: 'tool-pending-placeholder',
    })
    resolveHistory({
      messages: [{
        id: 'restored-pending-tool',
        type: 'assistant',
        timestamp: '2026-08-31T00:00:00.000Z',
        content: [{
          type: 'tool_use',
          id: 'tool-pending-placeholder',
          name: 'Read',
          input: { path: 'durable.ts', offset: 12 },
        }],
      }],
    })
    await historyLoad

    const tools = (useChatStore.getState().sessions[sessionId]?.messages ?? [])
      .filter((message) => message.type === 'tool_use')
    expect(tools).toHaveLength(1)
    expect(tools[0]).toMatchObject({
      toolName: 'Read',
      toolUseId: 'tool-pending-placeholder',
      input: { path: 'durable.ts', offset: 12 },
      isPending: true,
    })
  })

  it('keeps every tool row when tool ids are empty', async () => {
    const sessionId = 'cold-empty-tool-identities'
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.getState().connectToSession(sessionId, {
      minimalBootstrap: true,
      prewarm: false,
    })

    const historyLoad = useChatStore.getState().loadHistory(sessionId)
    useChatStore.getState().handleServerMessage(sessionId, {
      type: 'tool_use_complete',
      toolName: 'Bash',
      toolUseId: '',
      input: { command: 'live' },
    })
    resolveHistory({
      messages: [
        {
          id: 'restored-empty-tool-a',
          type: 'assistant',
          timestamp: '2026-08-31T00:00:00.000Z',
          content: [{ type: 'tool_use', name: 'Read', input: { path: 'a.ts' } }],
        },
        {
          id: 'restored-empty-tool-b',
          type: 'assistant',
          timestamp: '2026-08-31T00:00:01.000Z',
          content: [{ type: 'tool_use', name: 'Read', input: { path: 'b.ts' } }],
        },
      ],
    })
    await historyLoad

    const inputs = (useChatStore.getState().sessions[sessionId]?.messages ?? [])
      .filter((message) => message.type === 'tool_use')
      .map((message) => message.input)
    expect(inputs).toEqual([
      { path: 'a.ts' },
      { path: 'b.ts' },
      { command: 'live' },
    ])
  })

  it('does not overlay a live tool row onto an ambiguous restored identity', async () => {
    const sessionId = 'cold-ambiguous-tool-identities'
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.getState().connectToSession(sessionId, {
      minimalBootstrap: true,
      prewarm: false,
    })

    const historyLoad = useChatStore.getState().loadHistory(sessionId)
    useChatStore.getState().handleServerMessage(sessionId, {
      type: 'tool_use_complete',
      toolName: 'Read',
      toolUseId: 'shared-tool-id',
      input: { source: 'live' },
    })
    resolveHistory({
      messages: [
        {
          id: 'restored-shared-tool-a',
          type: 'assistant',
          timestamp: '2026-08-31T00:00:00.000Z',
          content: [{
            type: 'tool_use',
            id: 'shared-tool-id',
            name: 'Read',
            input: { source: 'history-a' },
          }],
        },
        {
          id: 'restored-shared-tool-b',
          type: 'assistant',
          timestamp: '2026-08-31T00:00:01.000Z',
          content: [{
            type: 'tool_use',
            id: 'shared-tool-id',
            name: 'Read',
            input: { source: 'history-b' },
          }],
        },
      ],
    })
    await historyLoad

    const sources = (useChatStore.getState().sessions[sessionId]?.messages ?? [])
      .filter((message) => message.type === 'tool_use')
      .map((message) => (message.input as { source: string }).source)
    expect(sources).toEqual(['history-a', 'history-b', 'live'])
  })

  it('keeps a live goal event when cold history arrives', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ messages: [], chatState: 'streaming' }),
      },
    })

    const historyLoad = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'goal_event',
      message: 'Goal set: ship the smoke test',
      data: {
        action: 'created',
        status: 'active',
        objective: 'ship the smoke test',
        budget: '500 / 2,000 tokens',
        continuations: '1',
      },
    })
    resolveHistory({
      messages: [{
        id: 'restored-goal',
        type: 'system',
        timestamp: '2026-08-31T00:00:00.000Z',
        content: '<local-command-stdout>Goal set: ship the smoke test</local-command-stdout>',
      }],
    })
    await historyLoad

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.messages.filter((message) => message.type === 'goal_event')).toHaveLength(2)
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'goal_event',
      action: 'created',
      objective: 'ship the smoke test',
      budget: '500 / 2,000 tokens',
      continuations: '1',
    }))
    expect(session?.activeGoal).toMatchObject({
      action: 'created',
      status: 'active',
      objective: 'ship the smoke test',
      budget: '500 / 2,000 tokens',
      continuations: '1',
    })
  })

  it('does not revive a stale REST goal after a live goal clear during cold load', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [],
          chatState: 'streaming',
          activeGoal: {
            action: 'created',
            status: 'active',
            objective: 'ship the smoke test',
            updatedAt: 1,
          },
        }),
      },
    })

    const historyLoad = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'goal_event',
      message: 'Goal cleared.',
      data: { action: 'cleared', status: 'cleared' },
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.activeGoal).toBeNull()
    resolveHistory({
      messages: [{
        id: 'restored-stale-goal',
        type: 'system',
        timestamp: '2026-08-31T00:00:00.000Z',
        content: '<local-command-stdout>Goal set: ship the smoke test</local-command-stdout>',
      }],
    })
    await historyLoad

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.activeGoal).toBeNull()
  })

  it('keeps a live goal clear and its event when a stale reload returns', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          historyHydrated: true,
          messages: [],
          chatState: 'idle',
          activeGoal: {
            action: 'created',
            status: 'active',
            objective: 'ship the smoke test',
            updatedAt: 1,
          },
        }),
      },
    })

    const historyReload = useChatStore.getState().reloadHistory(TEST_SESSION_ID)
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'goal_event',
      message: 'Goal cleared.',
      data: { action: 'cleared', status: 'cleared' },
    })
    resolveHistory({
      messages: [{
        id: 'restored-stale-reload-goal',
        type: 'system',
        timestamp: '2026-08-31T00:00:00.000Z',
        content: '<local-command-stdout>Goal set: ship the smoke test</local-command-stdout>',
      }],
    })
    await historyReload

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.activeGoal).toBeNull()
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'goal_event',
      action: 'cleared',
    }))
  })

  it('keeps a live goal message when a stale reload returns', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          historyHydrated: true,
          messages: [],
          chatState: 'idle',
        }),
      },
    })

    const historyReload = useChatStore.getState().reloadHistory(TEST_SESSION_ID)
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'goal_event',
      message: 'No active goal.',
      data: { action: 'message' },
    })
    resolveHistory({ messages: [] })
    await historyReload

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toContainEqual(
      expect.objectContaining({
        type: 'goal_event',
        action: 'message',
        message: 'No active goal.',
      }),
    )
  })

  it('discards a stale warm history response after a live goal mutation', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          historyHydrated: true,
          messages: [],
          chatState: 'idle',
          activeGoal: {
            action: 'created',
            status: 'active',
            objective: 'old objective',
            updatedAt: 1,
          },
        }),
      },
    })

    const historyLoad = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'goal_event',
      message: 'Goal replaced: new objective',
      data: {
        action: 'replaced',
        status: 'active',
        objective: 'new objective',
      },
    })
    resolveHistory({
      messages: [
        {
          id: 'restored-old-goal',
          type: 'system',
          timestamp: '2026-08-31T00:00:00.000Z',
          content: '<local-command-stdout>Goal set: old objective</local-command-stdout>',
        },
        {
          id: 'restored-old-goal-complete',
          type: 'system',
          timestamp: '2026-08-31T00:00:01.000Z',
          content: '<local-command-stdout>Goal marked complete.</local-command-stdout>',
        },
      ],
    })
    await historyLoad

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.historyStatus).toBe('idle')
    expect(session?.activeGoal).toMatchObject({
      action: 'replaced',
      objective: 'new objective',
    })
    expect(session?.messages).not.toContainEqual(expect.objectContaining({
      type: 'goal_event',
      action: 'completed',
    }))
  })

  it('applies restored history while task activity keeps mutating a cold load', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    const restoredHistory = {
      messages: [{
        id: 'restored-before-task',
        type: 'assistant' as const,
        timestamp: '2026-08-31T00:00:00.000Z',
        content: [{ type: 'text', text: 'persisted before the task update' }],
      }],
    }
    vi.mocked(sessionsApi.getFullHistory)
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveHistory = resolve
      }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ messages: [], chatState: 'idle' }),
      },
    })

    const historyLoad = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledWith(TEST_SESSION_ID, expect.objectContaining({ signal: expect.any(AbortSignal) }))
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_started',
      data: {
        task_id: 'task-started-during-history',
        tool_use_id: 'tool-started-during-history',
        task_type: 'local_bash',
        description: 'Review the history race',
      },
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_progress',
      data: {
        task_id: 'task-started-during-history',
        tool_use_id: 'tool-started-during-history',
        summary: 'Still working while history returns',
      },
    })
    resolveHistory(restoredHistory)
    await historyLoad
    expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.historyStatus).toBe('ready')
    expect(session?.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'assistant_text',
        content: 'persisted before the task update',
      }),
      expect.objectContaining({
        type: 'background_task',
        task: expect.objectContaining({
          taskId: 'task-started-during-history',
          summary: 'Still working while history returns',
        }),
      }),
    ]))
  })

  it('counts a multi-block reply once when restoring token usage from history', async () => {
    // Three lines sharing a `usageKey` are one reply's content blocks. Summing per line would
    // report 3x; this is the same inflation the server-side transcript readers dedupe away.
    const blockLine = (usageKey: string) => ({
      id: `line-${usageKey}`,
      type: 'assistant' as const,
      timestamp: '2026-08-31T00:00:00.000Z',
      content: [{ type: 'text', text: 'block' }],
      usage: { input_tokens: 100, output_tokens: 250, cache_read_input_tokens: 1_000 },
      usageKey,
    })
    const distinctReply = {
      id: 'line-second-reply',
      type: 'assistant' as const,
      timestamp: '2026-08-31T00:01:00.000Z',
      content: [{ type: 'text', text: 'second' }],
      usage: { input_tokens: 10, output_tokens: 70 },
      usageKey: 'msg_second\0req_second',
    }
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [
        blockLine('msg_first\0req_first'),
        blockLine('msg_first\0req_first'),
        blockLine('msg_first\0req_first'),
        distinctReply,
      ] as never,
    })
    useChatStore.setState({
      sessions: { [TEST_SESSION_ID]: makeSession({ messages: [] }) },
    })

    await useChatStore.getState().loadHistory(TEST_SESSION_ID)

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.tokenUsage).toEqual({
      input_tokens: 110,
      output_tokens: 320,
      cache_read_tokens: 1_000,
    })
  })

  it('counts the final usage of a reply whose first content-block line carried zero output', async () => {
    const line = (id: string, usage: MessageEntry['usage']) => ({
      id,
      type: 'assistant' as const,
      timestamp: '2026-08-31T00:00:00.000Z',
      content: [{ type: 'text', text: id }],
      usage,
      usageKey: 'msg_zero_first\0req_zero_first',
    })
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [
        line('a1', { input_tokens: 100, output_tokens: 0, cache_read_input_tokens: 1_000 }),
        line('a2', { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 1_000 }),
        line('a3', { input_tokens: 100, output_tokens: 250, cache_read_input_tokens: 1_000 }),
      ] as never,
    })
    useChatStore.setState({
      sessions: { [TEST_SESSION_ID]: makeSession({ messages: [] }) },
    })

    await useChatStore.getState().loadHistory(TEST_SESSION_ID)

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.tokenUsage).toEqual({
      input_tokens: 100,
      output_tokens: 250,
      cache_read_tokens: 1_000,
    })
  })

  it('does not replace newer live token usage with a stale cold snapshot', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ messages: [], chatState: 'streaming' }),
      },
    })

    const historyLoad = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 500, output_tokens: 80 },
    })
    resolveHistory({
      messages: [{
        id: 'stale-usage-history',
        type: 'assistant',
        timestamp: '2026-08-31T00:00:00.000Z',
        content: [{ type: 'text', text: 'older completed turn' }],
        usage: { input_tokens: 10, output_tokens: 2 },
      } as never],
    })
    await historyLoad

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.tokenUsage).toEqual({
      input_tokens: 500,
      output_tokens: 80,
    })
  })

  it('does not replace equal-valued live token usage with a stale cold snapshot', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [],
          chatState: 'streaming',
          tokenUsage: { input_tokens: 500, output_tokens: 80 },
        }),
      },
    })

    const historyLoad = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 500, output_tokens: 80 },
    })
    resolveHistory({
      messages: [{
        id: 'stale-equal-usage-history',
        type: 'assistant',
        timestamp: '2026-08-31T00:00:00.000Z',
        content: [{ type: 'text', text: 'older completed turn' }],
        usage: { input_tokens: 10, output_tokens: 2 },
      } as never],
    })
    await historyLoad

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.tokenUsage).toEqual({
      input_tokens: 500,
      output_tokens: 80,
    })
  })

  it('does not replace equal-valued live token usage with a stale reload snapshot', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          historyHydrated: true,
          messages: [],
          chatState: 'streaming',
          tokenUsage: { input_tokens: 500, output_tokens: 80 },
        }),
      },
    })

    const historyReload = useChatStore.getState().reloadHistory(TEST_SESSION_ID)
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          // Production message_complete writes a new usage object even when
          // its counters happen to equal the previous turn (the ABA case).
          tokenUsage: { input_tokens: 500, output_tokens: 80 },
        },
      },
    }))
    resolveHistory({
      messages: [{
        id: 'stale-equal-usage-reload',
        type: 'assistant',
        timestamp: '2026-08-31T00:00:00.000Z',
        content: [{ type: 'text', text: 'older completed turn' }],
        usage: { input_tokens: 10, output_tokens: 2 },
      } as never],
    })
    await historyReload

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.tokenUsage).toEqual({
      input_tokens: 500,
      output_tokens: 80,
    })
  })

  it('does not clear a newer live todo list with a stale cold snapshot', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    cliTaskStoreSnapshot.sessionId = TEST_SESSION_ID
    cliTaskStoreSnapshot.tasks = []
    setTasksFromTodosMock.mockImplementationOnce((todos) => {
      cliTaskStoreSnapshot.tasks = (todos as Array<{ content: string; status: string }>).map(
        (todo, index) => ({
          id: String(index + 1),
          subject: todo.content,
          status: todo.status,
        }),
      )
    })
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ messages: [], chatState: 'tool_executing' }),
      },
    })

    const historyLoad = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_use_complete',
      toolName: 'TodoWrite',
      toolUseId: 'todo-live-during-cold-load',
      input: {
        todos: [{ content: 'keep the live task', status: 'in_progress' }],
      },
    })
    resolveHistory({ messages: [] })
    await historyLoad

    expect(setTasksFromTodosMock).toHaveBeenCalledTimes(1)
    expect(setTasksFromTodosMock).toHaveBeenCalledWith(
      [{ content: 'keep the live task', status: 'in_progress' }],
      TEST_SESSION_ID,
    )
    expect(cliTaskStoreSnapshot.tasks).toEqual([
      expect.objectContaining({ subject: 'keep the live task', status: 'in_progress' }),
    ])
  })

  it('does not clear a newer live todo list with a stale reload snapshot', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    cliTaskStoreSnapshot.sessionId = TEST_SESSION_ID
    cliTaskStoreSnapshot.tasks = []
    setTasksFromTodosMock.mockImplementation((todos, targetSessionId) => {
      cliTaskStoreSnapshot.sessionId = targetSessionId ?? null
      cliTaskStoreSnapshot.tasks = (
        todos as Array<{ content: string; status: string }>
      ).map((todo, index) => ({
        id: String(index + 1),
        subject: todo.content,
        status: todo.status,
      }))
    })
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          historyHydrated: true,
          messages: [],
          chatState: 'idle',
        }),
      },
    })

    const historyReload = useChatStore.getState().reloadHistory(TEST_SESSION_ID)
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_use_complete',
      toolName: 'TodoWrite',
      toolUseId: 'todo-live-during-reload',
      input: {
        todos: [{ content: 'keep the live reload task', status: 'in_progress' }],
      },
    })
    resolveHistory({
      messages: [
        {
          id: 'stale-reload-task',
          type: 'assistant',
          timestamp: '2026-09-02T00:00:00.000Z',
          content: [{
            type: 'tool_use',
            name: 'TaskCreate',
            id: 'stale-reload-task-create',
            input: { subject: 'stale completed task' },
          }],
        },
        {
          id: 'stale-reload-user-after-task',
          type: 'user',
          timestamp: '2026-09-02T00:00:01.000Z',
          content: 'continue after stale task',
        },
      ],
    })
    await historyReload

    expect(setTasksFromTodosMock).toHaveBeenCalledTimes(1)
    expect(markCompletedAndDismissedMock).not.toHaveBeenCalled()
    expect(cliTaskStoreSnapshot.tasks).toEqual([
      expect.objectContaining({
        subject: 'keep the live reload task',
        status: 'in_progress',
      }),
    ])
  })

  it('hydrates transcript ids for a just-completed live turn', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [
        {
          id: 'transcript-user-1',
          type: 'user',
          timestamp: '2026-04-06T00:00:00.000Z',
          content: 'live prompt',
        },
        {
          id: 'transcript-assistant-1',
          type: 'assistant',
          timestamp: '2026-04-06T00:00:01.000Z',
          content: 'live answer',
        },
      ],
    })

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [
            {
              id: 'live-user',
              type: 'user_text',
              content: 'live prompt',
              timestamp: 1,
            },
          ],
          streamingText: 'live answer',
          chatState: 'streaming',
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 2 },
    })

    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
        {
          type: 'user_text',
          transcriptMessageId: 'transcript-user-1',
        },
        {
          type: 'assistant_text',
          transcriptMessageId: 'transcript-assistant-1',
        },
      ])
    })
  })

  it('keeps identical consecutive turns after each completed turn hydrates transcript ids', async () => {
    const repeatedTurnHistory = (turns: number): MessageEntry[] => Array.from(
      { length: turns },
      (_, index) => [
        {
          id: `transcript-user-${index + 1}`,
          type: 'user' as const,
          timestamp: `2026-08-06T00:00:0${index * 2}.000Z`,
          content: '你好',
        },
        {
          id: `transcript-assistant-${index + 1}`,
          type: 'assistant' as const,
          timestamp: `2026-08-06T00:00:0${index * 2 + 1}.000Z`,
          content: '你好！有什么可以帮你的吗？',
        },
      ],
    ).flat()
    vi.mocked(sessionsApi.getFullHistory)
      .mockResolvedValueOnce({ messages: repeatedTurnHistory(1) })
      .mockResolvedValueOnce({ messages: repeatedTurnHistory(2) })

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ chatState: 'idle' }),
      },
    })

    const completeTurn = async (expectedHistoryLoads: number) => {
      useChatStore.getState().sendMessage(TEST_SESSION_ID, '你好')
      useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
        type: 'content_delta',
        text: '你好！有什么可以帮你的吗？',
      })
      useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
        type: 'message_complete',
        usage: { input_tokens: 1, output_tokens: 2 },
      })
      await vi.waitFor(() => {
        expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(expectedHistoryLoads)
        expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
      })
    }

    await completeTurn(1)
    await completeTurn(2)

    const textMessages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages.filter(
      (message) => message.type === 'user_text' || message.type === 'assistant_text',
    )
    expect(textMessages).toMatchObject([
      { type: 'user_text', transcriptMessageId: 'transcript-user-1' },
      { type: 'assistant_text', transcriptMessageId: 'transcript-assistant-1' },
      { type: 'user_text', transcriptMessageId: 'transcript-user-2' },
      { type: 'assistant_text', transcriptMessageId: 'transcript-assistant-2' },
    ])
  })

  it('does not duplicate a hydrated assistant reply when live output replays after reconnect', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [
            {
              id: 'live-user',
              type: 'user_text',
              content: 'live prompt',
              transcriptMessageId: 'transcript-user-1',
              timestamp: 1,
            },
            {
              id: 'live-assistant',
              type: 'assistant_text',
              content: 'live answer',
              transcriptMessageId: 'transcript-assistant-1',
              timestamp: 2,
            },
          ],
          streamingText: 'live answer',
          chatState: 'streaming',
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 2 },
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      {
        id: 'live-user',
        type: 'user_text',
        transcriptMessageId: 'transcript-user-1',
      },
      {
        id: 'live-assistant',
        type: 'assistant_text',
        content: 'live answer',
        transcriptMessageId: 'transcript-assistant-1',
      },
    ])
    expect(notifyDesktopMock).not.toHaveBeenCalled()
  })

  // Both directions of the thinking merge, because one `thinking` message carries two
  // granularities: handler.ts:2956 forwards a `thinking_delta` fragment, handler.ts:2787
  // forwards a finished block. Concatenating the first is required; concatenating the
  // second glued words together on screen.
  describe('thinking blocks merge by granularity, not by content', () => {
    it('batches rapid stream fragments on a 50ms timer and concatenates them with nothing between', async () => {
      vi.useFakeTimers()
      try {
        useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession({}) } })
        const store = useChatStore.getState()
        const updates: string[] = []
        let prevMessages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages
        const unsubscribe = useChatStore.subscribe((state) => {
          const messages = state.sessions[TEST_SESSION_ID]?.messages
          if (messages === prevMessages) return
          prevMessages = messages
          const content = messages?.find((message) => message.type === 'thinking')?.content
          if (content !== undefined) updates.push(content)
        })
        try {
          store.handleServerMessage(TEST_SESSION_ID, { type: 'thinking', text: 'plan the ' })
          store.handleServerMessage(TEST_SESSION_ID, { type: 'thinking', text: 'fix' })
          store.handleServerMessage(TEST_SESSION_ID, { type: 'thinking', text: ' cleanly' })

          // First chunk commits synchronously; subsequent chunks coalesce in one 50ms flush.
          expect(updates).toEqual(['plan the '])
          vi.advanceTimersByTime(50)

          const thinking = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages
            .filter((message) => message.type === 'thinking')
          expect(thinking).toHaveLength(1)
          expect(thinking?.[0]).toMatchObject({ content: 'plan the fix cleanly' })
          expect(updates).toEqual(['plan the ', 'plan the fix cleanly'])
        } finally {
          unsubscribe()
        }
      } finally {
        vi.useRealTimers()
      }
    })

    it('separates two finished blocks so their words do not run together', () => {
      useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession({}) } })
      const store = useChatStore.getState()
      store.handleServerMessage(TEST_SESSION_ID, { type: 'thinking', text: 'plan the fix carefully', complete: true })
      store.handleServerMessage(TEST_SESSION_ID, { type: 'thinking', text: 'then run tests', complete: true })

      const thinking = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages
        .filter((message) => message.type === 'thinking')
      expect(thinking).toHaveLength(1)
      expect(thinking?.[0]).toMatchObject({ content: 'plan the fix carefully\n\nthen run tests' })
      expect(thinking?.[0]?.content).not.toContain('carefullythen')
    })
  })

  // The bug this guard causes, as a test rather than a commit message. A turn can
  // legitimately produce the same short text twice — "Done.", "好的", a one-line
  // command result — and a mid-turn loadHistory back-fills a transcriptMessageId onto
  // the first one by exact content match (mergeRestoredTranscriptMessageIds). The
  // second then looks identical to a replay and is dropped at message_complete, with
  // no recovery: appendedCompletionMessage stays false so the notification is skipped,
  // and loadHistory's live-merge branch can annotate and filter but never re-add.
  //
  // d39e82b62 tried to fix this by bounding the scan to the current turn and was
  // reverted in 3a630db11: it still dropped same-turn repeats and disarmed the guard
  // whenever a user_text sat at the tail. Content equality cannot separate a replay
  // from a repeat at all — the distinguishing signal is identity, which the server
  // already computes and does not forward.
  it('keeps a reply the agent genuinely produced twice in one turn', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [
            { id: 'u1', type: 'user_text', content: 'rename it then delete the backup', timestamp: 1 },
            {
              id: 'a1',
              type: 'assistant_text',
              content: 'Done.',
              timestamp: 2,
              transcriptMessageId: 'transcript-a1',
            },
            { id: 't1', type: 'tool_use', toolName: 'Bash', toolUseId: 'tool-1', input: {}, timestamp: 3 },
          ],
          streamingText: 'Done.',
          chatState: 'streaming',
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 2 },
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    const replies = session?.messages.filter(
      (message) => message.type === 'assistant_text' && message.content.trim() === 'Done.',
    )
    expect(replies).toHaveLength(2)
    expect(session?.streamingText).toBe('')
  })

  // Same reconnect replay as above, one block type over. A thinking UIMessage
  // carries no transcriptMessageId (types/chat.ts:291), so neither the
  // appendAssistantTextMessage guard nor dropDuplicateTranscriptTextMessages
  // can reach it — a replayed thinking block has nothing identifying it.
  it('does not duplicate a hydrated thinking block when live output replays after reconnect', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          messages: [
            {
              id: 'live-user',
              type: 'user_text',
              content: 'live prompt',
              transcriptMessageId: 'transcript-user-1',
              timestamp: 1,
            },
            { id: 'live-thinking', type: 'thinking', content: 'weighing the options', timestamp: 2 },
            {
              id: 'live-assistant',
              type: 'assistant_text',
              content: 'live answer',
              transcriptMessageId: 'transcript-assistant-1',
              timestamp: 3,
            },
          ],
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'thinking',
      text: 'weighing the options',
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.messages).toMatchObject([
      { id: 'live-user', type: 'user_text' },
      { id: 'live-thinking', type: 'thinking', content: 'weighing the options' },
      { id: 'live-assistant', type: 'assistant_text', content: 'live answer' },
    ])
    if (session?.elapsedTimer) clearInterval(session.elapsedTimer)
  })

  it('collapses duplicate assistant replies after transcript id hydration', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [
        {
          id: 'transcript-user-1',
          type: 'user',
          timestamp: '2026-04-06T00:00:00.000Z',
          content: 'live prompt',
        },
        {
          id: 'transcript-assistant-1',
          type: 'assistant',
          timestamp: '2026-04-06T00:00:01.000Z',
          content: 'live answer',
        },
      ],
    })

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          historyHydrated: true,
          messages: [
            {
              id: 'live-user',
              type: 'user_text',
              content: 'live prompt',
              transcriptMessageId: 'transcript-user-1',
              timestamp: 1,
            },
            {
              id: 'live-assistant',
              type: 'assistant_text',
              content: 'live answer',
              transcriptMessageId: 'transcript-assistant-1',
              timestamp: 2,
            },
            {
              id: 'replayed-assistant',
              type: 'assistant_text',
              content: 'live answer',
              timestamp: 3,
            },
          ],
        }),
      },
    })

    await useChatStore.getState().loadHistory(TEST_SESSION_ID)

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      {
        id: 'live-user',
        type: 'user_text',
        transcriptMessageId: 'transcript-user-1',
      },
      {
        id: 'live-assistant',
        type: 'assistant_text',
        content: 'live answer',
        transcriptMessageId: 'transcript-assistant-1',
      },
    ])
  })

  it('retries transcript id hydration after the assistant message is persisted', async () => {
    vi.useFakeTimers()
    vi.mocked(sessionsApi.getFullHistory)
      .mockResolvedValueOnce({
        messages: [
          {
            id: 'transcript-user-1',
            type: 'user',
            timestamp: '2026-04-06T00:00:00.000Z',
            content: 'live prompt',
          },
        ],
      })
      .mockResolvedValueOnce({
        messages: [
          {
            id: 'transcript-user-1',
            type: 'user',
            timestamp: '2026-04-06T00:00:00.000Z',
            content: 'live prompt',
          },
          {
            id: 'transcript-assistant-1',
            type: 'assistant',
            timestamp: '2026-04-06T00:00:01.000Z',
            content: 'live answer',
          },
        ],
      })

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [
            {
              id: 'live-user',
              type: 'user_text',
              content: 'live prompt',
              timestamp: 1,
            },
          ],
          streamingText: 'live answer',
          chatState: 'streaming',
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 2 },
    })

    await Promise.resolve()
    await Promise.resolve()

    expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
    const firstHydrationMessages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages ?? []
    expect(firstHydrationMessages[0]).toMatchObject({
      type: 'user_text',
      transcriptMessageId: 'transcript-user-1',
    })
    expect(firstHydrationMessages[1]).toMatchObject({
      type: 'assistant_text',
    })
    expect(firstHydrationMessages[1]).not.toHaveProperty('transcriptMessageId')

    await vi.advanceTimersByTimeAsync(750)

    expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    const secondHydrationMessages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages ?? []
    expect(secondHydrationMessages[0]).toMatchObject({
      type: 'user_text',
      transcriptMessageId: 'transcript-user-1',
    })
    expect(secondHydrationMessages[1]).toMatchObject({
      type: 'assistant_text',
      transcriptMessageId: 'transcript-assistant-1',
    })

    vi.runOnlyPendingTimers()
    vi.useRealTimers()
  })

  it('merges consecutive assistant text blocks when restoring transcript history', () => {
    const messages: MessageEntry[] = [
      {
        id: 'assistant-merge-1',
        type: 'assistant',
        timestamp: '2026-04-06T00:00:00.000Z',
        model: 'opus',
        content: [
          { type: 'text', text: '第一段：Windows 下的桌面端输出。' },
          { type: 'text', text: '\r\n第二段：刷新后也不应该被拆开。' },
        ],
      },
    ]

    const mapped = mapHistoryMessagesToUiMessages(messages)

    expect(mapped).toMatchObject([
      {
        type: 'assistant_text',
        content: '第一段：Windows 下的桌面端输出。\r\n第二段：刷新后也不应该被拆开。',
      },
    ])
  })

  it('skips whitespace-only assistant transcript messages', () => {
    const messages: MessageEntry[] = [
      {
        id: 'assistant-empty',
        type: 'assistant',
        timestamp: '2026-04-06T00:00:00.000Z',
        model: 'opus',
        content: '\n\n  ',
      },
      {
        id: 'assistant-real',
        type: 'assistant',
        timestamp: '2026-04-06T00:00:01.000Z',
        model: 'opus',
        content: '可见回复',
      },
    ]

    const mapped = mapHistoryMessagesToUiMessages(messages)

    expect(mapped).toMatchObject([
      {
        id: 'assistant-real',
        type: 'assistant_text',
        content: '可见回复',
      },
    ])
  })

  it('hides the task-notification message but keeps every model reply that follows it', () => {
    const notice = (taskId: string, toolUseId: string, name: string) =>
      `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>${toolUseId}</tool-use-id>\n<status>completed</status>\n<summary>Background command "Background sleep then write ${name}" completed (exit code 0)</summary>\n</task-notification>`
    const messages: MessageEntry[] = [
      { id: 'user-real-1', type: 'user', timestamp: '2026-09-29T06:41:00.000Z', content: '启动两个后台命令' },
      {
        id: 'assistant-dispatched',
        type: 'assistant',
        timestamp: '2026-09-29T06:41:03.000Z',
        content: [{ type: 'text', text: '已派发' }],
      },
      { id: 'notice-alpha', type: 'user', timestamp: '2026-09-29T06:42:25.000Z', content: notice('bt1', 'call_alpha', 'alpha') },
      {
        id: 'assistant-alpha',
        type: 'assistant',
        timestamp: '2026-09-29T06:42:27.000Z',
        content: [{ type: 'text', text: 'alpha 任务完成：ALPHA_DONE' }],
      },
      { id: 'notice-bravo', type: 'user', timestamp: '2026-09-29T06:43:55.000Z', content: notice('bt2', 'call_bravo', 'bravo') },
      {
        id: 'assistant-bravo',
        type: 'assistant',
        timestamp: '2026-09-29T06:43:57.000Z',
        content: [{ type: 'text', text: 'bravo 任务完成：BRAVO_DONE' }],
      },
      { id: 'user-real-2', type: 'user', timestamp: '2026-09-29T06:50:00.000Z', content: '继续' },
      {
        id: 'assistant-real-2',
        type: 'assistant',
        timestamp: '2026-09-29T06:50:02.000Z',
        content: [{ type: 'text', text: '好的' }],
      },
    ]

    const mapped = mapHistoryMessagesToUiMessages(messages)

    expect(mapped.map((message) => [message.type, 'content' in message ? message.content : undefined])).toEqual([
      ['user_text', '启动两个后台命令'],
      ['assistant_text', '已派发'],
      ['assistant_text', 'alpha 任务完成：ALPHA_DONE'],
      ['assistant_text', 'bravo 任务完成：BRAVO_DONE'],
      ['user_text', '继续'],
      ['assistant_text', '好的'],
    ])
    expect(JSON.stringify(mapped)).not.toContain('<task-notification>')
  })

  it('keeps thinking, tool calls and tool results the model produces after a task notification', () => {
    const messages: MessageEntry[] = [
      { id: 'user-real-1', type: 'user', timestamp: '2026-09-29T07:00:00.000Z', content: '构建项目' },
      {
        id: 'assistant-started',
        type: 'assistant',
        timestamp: '2026-09-29T07:00:01.000Z',
        content: [{ type: 'text', text: '构建已在后台启动' }],
      },
      {
        id: 'notice-build',
        type: 'user',
        timestamp: '2026-09-29T07:03:00.000Z',
        content: '<task-notification>\n<task-id>build-task</task-id>\n<tool-use-id>toolu_build</tool-use-id>\n<status>failed</status>\n<summary>Background command "npm run build" failed with exit code 2</summary>\n</task-notification>',
      },
      {
        id: 'assistant-thinking',
        type: 'assistant',
        timestamp: '2026-09-29T07:03:02.000Z',
        content: [{ type: 'thinking', thinking: '构建失败，先看日志。' }],
      },
      {
        id: 'assistant-tool',
        type: 'tool_use',
        timestamp: '2026-09-29T07:03:03.000Z',
        content: [{ type: 'tool_use', id: 'toolu_fix_1', name: 'Bash', input: { command: 'tail -n 20 build.log' } }],
      },
      {
        id: 'tool-result',
        type: 'tool_result',
        timestamp: '2026-09-29T07:03:04.000Z',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_fix_1', content: 'error TS2322: type mismatch' }],
      },
      {
        id: 'assistant-fix',
        type: 'assistant',
        timestamp: '2026-09-29T07:03:06.000Z',
        content: [{ type: 'text', text: '类型错误，正在修复。' }],
      },
    ]

    const mapped = mapHistoryMessagesToUiMessages(messages)

    expect(mapped.map((message) => message.type)).toEqual([
      'user_text',
      'assistant_text',
      'thinking',
      'tool_use',
      'tool_result',
      'assistant_text',
    ])
    expect(mapped[3]).toMatchObject({ toolUseId: 'toolu_fix_1', toolName: 'Bash' })
    expect(mapped[4]).toMatchObject({ toolUseId: 'toolu_fix_1' })
    expect(mapped[5]).toMatchObject({ content: '类型错误，正在修复。' })
    expect(JSON.stringify(mapped)).not.toContain('<task-notification>')
  })

  it('keeps a notification follow-up turn that is stored as raw assistant and user transcript blocks', () => {
    const messages: MessageEntry[] = [
      {
        id: 'notice-raw',
        type: 'user',
        timestamp: '2026-09-29T07:10:00.000Z',
        content: '<task-notification>\n<task-id>raw-task</task-id>\n<tool-use-id>toolu_raw</tool-use-id>\n<status>completed</status>\n<summary>Background command completed</summary>\n</task-notification>',
      },
      {
        id: 'assistant-raw',
        type: 'assistant',
        timestamp: '2026-09-29T07:10:02.000Z',
        content: [
          { type: 'thinking', thinking: '读取输出文件。' },
          { type: 'text', text: '先看一下输出。' },
          { type: 'tool_use', name: 'Read', id: 'toolu_read_1', input: { file_path: '/tmp/out.txt' } },
        ],
      },
      {
        id: 'user-tool-result',
        type: 'user',
        timestamp: '2026-09-29T07:10:03.000Z',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_read_1', content: 'all green' }],
      },
      {
        id: 'assistant-raw-final',
        type: 'assistant',
        timestamp: '2026-09-29T07:10:04.000Z',
        content: [{ type: 'text', text: '全部通过。' }],
      },
    ]

    const mapped = mapHistoryMessagesToUiMessages(messages)

    expect(mapped.map((message) => message.type)).toEqual([
      'thinking',
      'assistant_text',
      'tool_use',
      'tool_result',
      'assistant_text',
    ])
    expect(mapped[4]).toMatchObject({ content: '全部通过。' })
    expect(JSON.stringify(mapped)).not.toContain('<task-notification>')
  })

  it('keeps even a no-action reply to a stale task notification rather than hiding model output', () => {
    // The transcript cannot tell a filler reply from a useful one, so it never
    // guesses: only the injected notification prompt is hidden.
    const messages: MessageEntry[] = [
      {
        id: 'user-real-1',
        type: 'user',
        timestamp: '2026-04-06T00:00:00.000Z',
        content: '创建项目',
      },
      {
        id: 'assistant-real-1',
        type: 'assistant',
        timestamp: '2026-04-06T00:00:01.000Z',
        content: [{ type: 'text', text: '项目创建好了' }],
      },
      {
        id: 'task-notification',
        type: 'user',
        timestamp: '2026-04-06T00:00:02.000Z',
        content: '<task-notification>\n<task-id>bg-1</task-id>\n<tool-use-id>toolu_bg</tool-use-id>\n<status>completed</status>\n<summary>Background command completed</summary>\n</task-notification>',
      },
      {
        id: 'assistant-task-response',
        type: 'assistant',
        timestamp: '2026-04-06T00:00:03.000Z',
        content: [{ type: 'text', text: '旧后台任务通知，无需处理' }],
      },
      {
        id: 'user-real-2',
        type: 'user',
        timestamp: '2026-04-06T00:00:04.000Z',
        content: '继续真实问题',
      },
    ]

    const mapped = mapHistoryMessagesToUiMessages(messages)

    expect(mapped).toMatchObject([
      {
        id: 'user-real-1',
        type: 'user_text',
        content: '创建项目',
      },
      {
        type: 'assistant_text',
        content: '项目创建好了',
      },
      {
        type: 'assistant_text',
        content: '旧后台任务通知，无需处理',
      },
      {
        id: 'user-real-2',
        type: 'user_text',
        content: '继续真实问题',
      },
    ])
    expect(JSON.stringify(mapped)).not.toContain('<task-notification>')
  })

  it('reconstructs task notifications from transcript XML before filtering it from UI', () => {
    const restored = reconstructAgentNotifications([
      {
        id: 'task-notification',
        type: 'user',
        timestamp: '2026-04-06T00:00:00.000Z',
        content: '<task-notification>\n<task-id>bg-1</task-id>\n<tool-use-id>toolu_bg</tool-use-id>\n<status>completed</status>\n<summary>Background command &amp; agent done</summary>\n<result>Detailed result &amp; next step</result>\n<output-file>C:\\Temp\\bg.output</output-file>\n</task-notification>',
      },
    ])

    expect(restored).toEqual({
      toolu_bg: {
        taskId: 'bg-1',
        toolUseId: 'toolu_bg',
        status: 'completed',
        summary: 'Background command & agent done',
        result: 'Detailed result & next step',
        outputFile: 'C:\\Temp\\bg.output',
      },
    })
  })

  it('reconstructs a background shell lifecycle from its own raw transcript', () => {
    const restored = reconstructRunActivityFromTranscript([
      {
        id: 'shell-use-message',
        type: 'assistant',
        timestamp: '2026-04-06T00:00:00.000Z',
        content: [{
          type: 'tool_use',
          id: 'shell-tool-1',
          name: 'Bash',
          input: {
            command: 'bun run check:desktop',
            description: 'Run desktop checks',
            run_in_background: true,
          },
        }],
      },
      {
        id: 'shell-result-message',
        type: 'tool_result',
        timestamp: '2026-04-06T00:00:01.000Z',
        content: [{
          type: 'tool_result',
          tool_use_id: 'shell-tool-1',
          content: 'Command running in background with ID: shell-task-1. Output is being written to: /tmp/shell-task-1.output',
        }],
      },
      {
        id: 'shell-notification-message',
        type: 'user',
        timestamp: '2026-04-06T00:00:02.000Z',
        content: '<task-notification>\n<task-id>shell-task-1</task-id>\n<tool-use-id>shell-tool-1</tool-use-id>\n<status>completed</status>\n<summary>Desktop checks passed</summary>\n<result>All suites passed</result>\n</task-notification>',
      },
    ])

    expect(restored.agentTaskNotifications['shell-tool-1']).toMatchObject({
      taskId: 'shell-task-1',
      toolUseId: 'shell-tool-1',
      status: 'completed',
      timestamp: '2026-04-06T00:00:02.000Z',
    })
    expect(restored.backgroundAgentTasks['shell-task-1']).toEqual({
      taskId: 'shell-task-1',
      toolUseId: 'shell-tool-1',
      status: 'completed',
      description: 'Run desktop checks',
      taskType: 'local_bash',
      result: 'All suites passed',
      summary: 'Desktop checks passed',
      startedAt: Date.parse('2026-04-06T00:00:00.000Z'),
      updatedAt: Date.parse('2026-04-06T00:00:02.000Z'),
      outputFile: undefined,
      workflowName: undefined,
      prompt: undefined,
      lastToolName: undefined,
      usage: undefined,
    })
  })

  it('restores a background shell stopped by TaskStop when no notification was recorded', () => {
    const shellStart = (toolUseId: string, taskId: string, minute: number): MessageEntry[] => [
      {
        id: `${toolUseId}-use`,
        type: 'assistant',
        timestamp: `2026-04-06T00:0${minute}:00.000Z`,
        content: [{
          type: 'tool_use',
          id: toolUseId,
          name: 'Bash',
          input: { command: 'bun run dev', description: `Start ${taskId}`, run_in_background: true },
        }],
      },
      {
        id: `${toolUseId}-result`,
        type: 'tool_result',
        timestamp: `2026-04-06T00:0${minute}:01.000Z`,
        content: [{
          type: 'tool_result',
          tool_use_id: toolUseId,
          content: `Command running in background with ID: ${taskId}. Output is being written to: /tmp/${taskId}.output`,
        }],
      },
    ]
    const taskStop = (
      toolUseId: string,
      taskId: string,
      minute: number,
      isError = false,
    ): MessageEntry[] => [
      {
        id: `${toolUseId}-use`,
        type: 'assistant',
        timestamp: `2026-04-06T00:0${minute}:00.000Z`,
        content: [{ type: 'tool_use', id: toolUseId, name: 'TaskStop', input: { task_id: taskId } }],
      },
      {
        id: `${toolUseId}-result`,
        type: 'tool_result',
        timestamp: `2026-04-06T00:0${minute}:01.000Z`,
        content: [{
          type: 'tool_result',
          tool_use_id: toolUseId,
          // The CLI records the stop as a JSON string and leaves no task-notification.
          content: isError
            ? 'No task found with ID: ' + taskId
            : JSON.stringify({
              message: `Successfully stopped task: ${taskId} (bun run dev)`,
              task_id: taskId,
              task_type: 'local_bash',
              command: 'bun run dev',
            }),
          ...(isError ? { is_error: true } : {}),
        }],
      },
    ]

    const restored = reconstructRunActivityFromTranscript([
      ...shellStart('shell-tool-stopped', 'stopped-task', 0),
      ...shellStart('shell-tool-live', 'live-task', 1),
      ...taskStop('stop-tool-1', 'stopped-task', 2),
      ...taskStop('stop-tool-2', 'live-task', 3, true),
      ...taskStop('stop-tool-3', 'unknown-task', 4),
    ])

    expect(restored.backgroundAgentTasks['stopped-task']).toMatchObject({
      taskId: 'stopped-task',
      toolUseId: 'shell-tool-stopped',
      status: 'stopped',
      description: 'Start stopped-task',
      taskType: 'local_bash',
    })
    expect(restored.backgroundAgentTasks['live-task']?.status).toBe('running')
    expect(restored.backgroundAgentTasks['unknown-task']).toBeUndefined()
    expect(hasRunningBackgroundTasks({
      'stopped-task': restored.backgroundAgentTasks['stopped-task']!,
    })).toBe(false)
  })

  it('recognizes manually backgrounded PowerShell from structured tool output', () => {
    const restored = reconstructRunActivityFromTranscript([
      {
        id: 'powershell-use-message',
        type: 'tool_use',
        timestamp: '2026-04-06T00:00:00.000Z',
        content: [{
          type: 'tool_use',
          id: 'powershell-tool-1',
          name: 'PowerShell',
          input: { command: 'npm test' },
        }],
      },
      {
        id: 'powershell-result-message',
        type: 'tool_result',
        timestamp: '2026-04-06T00:00:01.000Z',
        content: [{
          type: 'tool_result',
          tool_use_id: 'powershell-tool-1',
          content: 'Command was manually backgrounded by user with ID: ignored-text-id. Output is being written to: C:\\Temp\\task.output',
        }],
        toolUseResult: { backgroundTaskId: 'powershell-task-1' },
      },
    ])

    expect(restored.backgroundAgentTasks['powershell-task-1']).toMatchObject({
      taskId: 'powershell-task-1',
      toolUseId: 'powershell-tool-1',
      status: 'running',
      description: 'npm test',
      taskType: 'local_bash',
      startedAt: Date.parse('2026-04-06T00:00:00.000Z'),
      updatedAt: Date.parse('2026-04-06T00:00:01.000Z'),
    })
  })

  it('does not invent a background task from foreground shell output text', () => {
    const restored = reconstructRunActivityFromTranscript([
      {
        id: 'foreground-shell-use',
        type: 'assistant',
        timestamp: '2026-04-06T00:00:00.000Z',
        content: [{
          type: 'tool_use',
          id: 'foreground-shell-tool',
          name: 'Bash',
          input: { command: "printf 'Command running in background with ID: fake-task'" },
        }],
      },
      {
        id: 'foreground-shell-result',
        type: 'tool_result',
        timestamp: '2026-04-06T00:00:01.000Z',
        content: [{
          type: 'tool_result',
          tool_use_id: 'foreground-shell-tool',
          content: 'Command running in background with ID: fake-task',
        }],
        toolUseResult: { stdout: 'Command running in background with ID: fake-task' },
      },
    ])

    expect(restored.backgroundAgentTasks).toEqual({})
  })

  it('restores a killed shell notification as a stopped background task', () => {
    const restored = reconstructRunActivityFromTranscript([{
      id: 'shell-killed-notification',
      type: 'user',
      timestamp: '2026-04-06T00:00:02.000Z',
      content: '<task-notification>\n<task-id>shell-task-1</task-id>\n<tool-use-id>shell-tool-1</tool-use-id>\n<status>killed</status>\n<summary>Shell task was stopped</summary>\n</task-notification>',
    }])

    expect(restored.agentTaskNotifications['shell-tool-1']).toMatchObject({
      taskId: 'shell-task-1',
      status: 'stopped',
    })
    expect(restored.backgroundAgentTasks['shell-task-1']).toMatchObject({
      taskId: 'shell-task-1',
      status: 'stopped',
      summary: 'Shell task was stopped',
    })
  })

  it('attributes teammate prompts to their sender when mapping member transcript history', () => {
    const messages: MessageEntry[] = [
      {
        id: 'user-1',
        type: 'user',
        timestamp: '2026-04-06T00:00:00.000Z',
        content: '<teammate-message teammate_id="security-reviewer">Review the auth diff and call out risks.</teammate-message>',
      },
      {
        id: 'user-2',
        type: 'user',
        timestamp: '2026-04-06T00:01:00.000Z',
        content: [
          { type: 'text', text: '<teammate-message teammate_id="team-lead">Ship it once tests pass.</teammate-message>' },
        ],
      },
      {
        id: 'user-3',
        type: 'user',
        timestamp: '2026-04-06T00:02:00.000Z',
        content: 'What did you find?',
      },
    ]

    const mapped = mapHistoryMessagesToUiMessages(messages, {
      includeTeammateMessages: true,
    })

    // Without the sender, a teammate's instruction and the operator's own
    // prompt render as the same anonymous bubble.
    expect(mapped).toMatchObject([
      {
        type: 'user_text',
        content: 'Review the auth diff and call out risks.',
        teammateFrom: 'security-reviewer',
      },
      {
        type: 'user_text',
        content: 'Ship it once tests pass.',
        teammateFrom: 'team-lead',
      },
      {
        type: 'user_text',
        content: 'What did you find?',
      },
    ])
    expect(mapped[2]).not.toHaveProperty('teammateFrom')
  })

  it.each([false, true])('preserves mailbox envelopes when projecting a batch (blocks=%s)', (asBlocks) => {
    const envelopes = [
      '<teammate-message teammate_id="peer">peer note</teammate-message>',
      '<teammate-message teammate_id="user">repeat</teammate-message>',
      '<teammate-message teammate_id="user">repeat</teammate-message>',
    ]
    const content = envelopes.join('\n\n')
    const mapped = mapHistoryMessagesToUiMessages([{
      id: 'batch',
      type: 'user',
      timestamp: '2026-10-26T00:00:00.000Z',
      content: asBlocks ? [{ type: 'text', text: content }] : content,
    }], { includeTeammateMessages: true })

    expect(mapped).toHaveLength(1)
    expect(mapped[0]).toMatchObject({
      type: 'user_text',
      transcriptMessageId: 'batch',
      modelContent: content,
    })
    expect(mapped[0]?.type === 'user_text' && mapped[0].content).not.toContain('<teammate-message')
  })

  it('preserves source user ids when restoring array-content user prompts', () => {
    const messages: MessageEntry[] = [
      {
        id: 'user-with-attachment',
        type: 'user',
        timestamp: '2026-04-06T00:00:00.000Z',
        content: [
          { type: 'text', text: '请看这个文件' },
          { type: 'file', name: 'report.md' },
        ],
      },
    ]

    const mapped = mapHistoryMessagesToUiMessages(messages)

    expect(mapped).toMatchObject([
      {
        id: 'user-with-attachment',
        type: 'user_text',
        content: '请看这个文件',
        attachments: [{ type: 'file', name: 'report.md' }],
      },
    ])
  })

  it('restores CLI file mentions as visible attachment chips from transcript history', () => {
    const messages: MessageEntry[] = [
      {
        id: 'user-with-file-mention',
        type: 'user',
        timestamp: '2026-04-06T00:00:00.000Z',
        content: '@"/private/tmp/example/src/sentinel.ts" 这个常量是什么？',
      },
    ]

    const mapped = mapHistoryMessagesToUiMessages(messages)

    expect(mapped).toMatchObject([
      {
        id: 'user-with-file-mention',
        type: 'user_text',
        content: '这个常量是什么？',
        modelContent: '@"/private/tmp/example/src/sentinel.ts" 这个常量是什么？',
        attachments: [{
          type: 'file',
          name: 'sentinel.ts',
          path: '/private/tmp/example/src/sentinel.ts',
        }],
      },
    ])
  })

  it.each(['string', 'blocks', 'replay'])('restores path-only image references as previews through %s', (mode) => {
    const path = '/private/tmp/uploads/screenshot.PNG'
    const content = `@"${path}" @"/tmp/notes.md" 看这张图`
    const mapped = mode === 'replay'
      ? appendReplayedUserMessage([], content, 1)
      : mapHistoryMessagesToUiMessages([{
          id: 'path-image',
          type: 'user',
          timestamp: '2026-09-21T00:00:00.000Z',
          content: mode === 'string' ? content : [{ type: 'text', text: content }],
        }])

    expect(mapped).toMatchObject([{
      type: 'user_text',
      content: '看这张图',
      modelContent: content,
      attachments: [
        { type: 'image', name: 'screenshot.PNG', path },
        { type: 'file', name: 'notes.md', path: '/tmp/notes.md' },
      ],
    }])
  })

  it('restores persisted workspace diff comments without exposing the model prompt', () => {
    const modelPrompt = [
      '@"/repo/homepage/src/App.vue" Referenced workspace context:',
      '@"homepage/src/App.vue:new:L94-L105":',
      'Comment: 这块儿我们不能再修改一下',
      '```vue',
      '<section id="hero" class="pt-32 pb-20 px-6">',
      '  <h1>{{ name }}</h1>',
      '</section>',
      '```',
    ].join('\n')
    const mapped = mapHistoryMessagesToUiMessages([
      {
        id: 'workspace-comment-user-1',
        type: 'user',
        timestamp: '2026-07-14T00:00:00.000Z',
        content: [{ type: 'text', text: modelPrompt }],
      } as MessageEntry,
    ])

    expect(mapped).toMatchObject([
      {
        id: 'workspace-comment-user-1',
        type: 'user_text',
        content: '',
        modelContent: modelPrompt,
        attachments: [{
          type: 'file',
          name: 'App.vue',
          path: 'homepage/src/App.vue',
          lineStart: 94,
          lineEnd: 105,
          diffSide: 'new',
          note: '这块儿我们不能再修改一下',
          quote: '<section id="hero" class="pt-32 pb-20 px-6">\n  <h1>{{ name }}</h1>\n</section>',
        }],
      },
    ])
  })

  it('keeps workspace reference chips visible while sending CLI attachment paths', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: {
          messages: [],
          chatState: 'idle',
          connectionState: 'connected',
          streamingText: '',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 0,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })

    useChatStore.getState().sendMessage(
      TEST_SESSION_ID,
      'Referenced workspace context:\n@"src/App.tsx:L4":\nComment: tighten this\n```tsx\nconst value = 1\n```',
      [{
        type: 'file',
        name: 'App.tsx',
        path: '/repo/src/App.tsx',
        lineStart: 4,
        lineEnd: 4,
        note: 'tighten this',
        quote: 'const value = 1',
      }],
      {
        displayContent: '改这里',
        displayAttachments: [{
          type: 'file',
          name: 'App.tsx',
          path: 'src/App.tsx',
          lineStart: 4,
          lineEnd: 4,
          diffSide: 'new',
          hunkId: 'hunk-1',
          note: 'tighten this',
          quote: 'const value = 1',
        }],
      },
    )

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      {
        type: 'user_text',
        content: '改这里',
        modelContent: '@"/repo/src/App.tsx" Referenced workspace context:\n@"src/App.tsx:L4":\nComment: tighten this\n```tsx\nconst value = 1\n```',
        attachments: [{
          type: 'file',
          name: 'App.tsx',
          path: 'src/App.tsx',
          lineStart: 4,
          lineEnd: 4,
          diffSide: 'new',
          hunkId: 'hunk-1',
          note: 'tighten this',
          quote: 'const value = 1',
        }],
      },
    ])
    expect(sendMock).toHaveBeenCalledWith(
      TEST_SESSION_ID,
      {
        type: 'user_message',
        content: 'Referenced workspace context:\n@"src/App.tsx:L4":\nComment: tighten this\n```tsx\nconst value = 1\n```',
        attachments: [{
          type: 'file',
          name: 'App.tsx',
          path: '/repo/src/App.tsx',
          lineStart: 4,
          lineEnd: 4,
          note: 'tighten this',
          quote: 'const value = 1',
        }],
      },
    )
  })

  it('keeps queued message model context when editing the visible prompt text', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'streaming',
        }),
      },
    })

    const id = useChatStore.getState().queueUserMessage(TEST_SESSION_ID, {
      content: 'Referenced workspace context:\n@"src/App.tsx:L4":\n```tsx\nconst value = 1\n```\n\nfix this',
      attachments: [{
        type: 'file',
        name: 'App.tsx',
        path: '/repo/src/App.tsx',
        lineStart: 4,
        lineEnd: 4,
      }],
      displayContent: 'fix this',
      displayAttachments: [{
        type: 'file',
        name: 'App.tsx',
        path: 'src/App.tsx',
        lineStart: 4,
        lineEnd: 4,
      }],
    })

    useChatStore.getState().updateQueuedUserMessage(TEST_SESSION_ID, id, 'tighten this')

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.queuedUserMessages?.[0]).toMatchObject({
      displayContent: 'tighten this',
      content: 'Referenced workspace context:\n@"src/App.tsx:L4":\n```tsx\nconst value = 1\n```\n\ntighten this',
    })

    useChatStore.getState().sendQueuedUserMessage(TEST_SESSION_ID, id)

    expect(sendMock).toHaveBeenCalledWith(TEST_SESSION_ID, {
      type: 'user_message',
      content: 'Referenced workspace context:\n@"src/App.tsx:L4":\n```tsx\nconst value = 1\n```\n\ntighten this',
      attachments: [{
        type: 'file',
        name: 'App.tsx',
        path: '/repo/src/App.tsx',
        lineStart: 4,
        lineEnd: 4,
      }],
    })
  })

  it('can send a visual selection turn without rendering the full model prompt as user text', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: {
          messages: [],
          chatState: 'idle',
          connectionState: 'connected',
          streamingText: '',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 0,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })

    useChatStore.getState().sendMessage(
      TEST_SESSION_ID,
      '请根据截图中编号 1 的 <h1> 修改：这个标题更轻一点',
      [{
        type: 'image',
        name: '<h1>',
        data: 'data:image/png;base64,AAAA',
        mimeType: 'image/png',
        note: '这个标题更轻一点',
      }],
      {
        hideDisplayContent: true,
        displayAttachments: [{
          type: 'image',
          name: '<h1>',
          data: 'data:image/png;base64,AAAA',
          mimeType: 'image/png',
          note: '这个标题更轻一点',
        }],
      },
    )

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      {
        type: 'user_text',
        content: '',
        modelContent: '请根据截图中编号 1 的 <h1> 修改：这个标题更轻一点',
        attachments: [{
          type: 'image',
          name: '<h1>',
          data: 'data:image/png;base64,AAAA',
          mimeType: 'image/png',
          note: '这个标题更轻一点',
        }],
      },
    ])
    expect(sendMock).toHaveBeenCalledWith(
      TEST_SESSION_ID,
      {
        type: 'user_message',
        content: '请根据截图中编号 1 的 <h1> 修改：这个标题更轻一点',
        attachments: [{
          type: 'image',
          name: '<h1>',
          data: 'data:image/png;base64,AAAA',
          mimeType: 'image/png',
          note: '这个标题更轻一点',
        }],
      },
    )
  })

  it('stores server-materialized attachment prefixes for rewind matching', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: {
          messages: [],
          chatState: 'idle',
          connectionState: 'connected',
          streamingText: '',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 0,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })

    useChatStore.getState().sendMessage(
      TEST_SESSION_ID,
      '记一下这个文件讲了什么东西。',
      [{ type: 'file', name: 'conditions.py', path: '/repo/backend/conditions.py' }],
      {
        displayContent: '记一下这个文件讲了什么东西。',
        displayAttachments: [{ type: 'file', name: 'conditions.py', path: 'backend/conditions.py' }],
      },
    )

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      {
        type: 'user_text',
        content: '记一下这个文件讲了什么东西。',
        modelContent: '@"/repo/backend/conditions.py" 记一下这个文件讲了什么东西。',
        attachments: [{
          type: 'file',
          name: 'conditions.py',
          path: 'backend/conditions.py',
        }],
      },
    ])
  })

  it('hydrates TodoWrite history into the currently tracked task store only', async () => {
    const todos = [{ content: 'Session task', status: 'in_progress' }]
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [
        {
          id: 'assistant-todo',
          type: 'assistant',
          timestamp: '2026-04-06T00:00:00.000Z',
          content: [
            { type: 'tool_use', name: 'TodoWrite', id: 'todo-1', input: { todos } },
          ],
        },
      ],
    })
    cliTaskStoreSnapshot.sessionId = TEST_SESSION_ID
    cliTaskStoreSnapshot.tasks = []

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ messages: [] }),
      },
    })

    await useChatStore.getState().loadHistory(TEST_SESSION_ID)

    expect(setTasksFromTodosMock).toHaveBeenCalledWith(todos, TEST_SESSION_ID)
  })

  it('does not hydrate parent-linked SubAgent task history into the session task store', async () => {
    const childTodos = [{ content: 'SubAgent internal task', status: 'completed' }]
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [
        {
          id: 'child-todo',
          type: 'assistant',
          timestamp: '2026-04-06T00:00:00.000Z',
          parentToolUseId: 'agent-tool-1',
          content: [
            { type: 'tool_use', name: 'TodoWrite', id: 'todo-child', input: { todos: childTodos } },
            { type: 'tool_use', name: 'TaskCreate', id: 'task-child', input: { subject: 'Child task' } },
          ],
        },
        {
          id: 'user-next',
          type: 'user',
          timestamp: '2026-04-06T00:00:01.000Z',
          content: '继续下一步',
        },
      ],
    })
    cliTaskStoreSnapshot.sessionId = TEST_SESSION_ID
    cliTaskStoreSnapshot.tasks = []
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ messages: [] }),
      },
    })

    await useChatStore.getState().loadHistory(TEST_SESSION_ID)

    expect(setTasksFromTodosMock).not.toHaveBeenCalledWith(childTodos, TEST_SESSION_ID)
    expect(setTasksFromTodosMock).toHaveBeenCalledWith([], TEST_SESSION_ID)
    expect(markCompletedAndDismissedMock).not.toHaveBeenCalled()
  })

  it('marks history task completion dismissed when the user already continued', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [
        {
          id: 'assistant-task',
          type: 'assistant',
          timestamp: '2026-04-06T00:00:00.000Z',
          content: [
            { type: 'tool_use', name: 'TaskCreate', id: 'task-1', input: { subject: 'Done' } },
          ],
        },
        {
          id: 'user-next',
          type: 'user',
          timestamp: '2026-04-06T00:00:01.000Z',
          content: '继续下一步',
        },
      ],
    })

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ messages: [] }),
      },
    })

    await useChatStore.getState().loadHistory(TEST_SESSION_ID)

    expect(setTasksFromTodosMock).toHaveBeenCalledWith([], TEST_SESSION_ID)
    expect(markCompletedAndDismissedMock).toHaveBeenCalledWith(TEST_SESSION_ID)
  })

  it('reloads history task state for the requested session', async () => {
    const todos = [{ content: 'Reloaded task', status: 'pending' }]
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [
        {
          id: 'assistant-todo',
          type: 'assistant',
          timestamp: '2026-04-06T00:00:00.000Z',
          content: [
            { type: 'tool_use', name: 'TodoWrite', id: 'todo-1', input: { todos } },
          ],
        },
      ],
    })

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ messages: [{ id: 'old', type: 'assistant_text', content: 'old', timestamp: 1 }] }),
      },
    })

    await useChatStore.getState().reloadHistory(TEST_SESSION_ID)

    expect(setTasksFromTodosMock).toHaveBeenCalledWith(todos, TEST_SESSION_ID)
  })

  it('clears reloaded task state after completed history is followed by a user turn', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [
        {
          id: 'assistant-task',
          type: 'assistant',
          timestamp: '2026-04-06T00:00:00.000Z',
          content: [
            { type: 'tool_use', name: 'TaskUpdate', id: 'task-1', input: { subject: 'Done' } },
          ],
        },
        {
          id: 'user-next',
          type: 'user',
          timestamp: '2026-04-06T00:00:01.000Z',
          content: '新的问题',
        },
      ],
    })

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ messages: [{ id: 'old', type: 'assistant_text', content: 'old', timestamp: 1 }] }),
      },
    })

    await useChatStore.getState().reloadHistory(TEST_SESSION_ID)

    expect(setTasksFromTodosMock).toHaveBeenCalledWith([], TEST_SESSION_ID)
    expect(markCompletedAndDismissedMock).toHaveBeenCalledWith(TEST_SESSION_ID)
  })

  it('keeps parent tool linkage for live tool events', () => {
    // Initialize the session first
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: {
          messages: [],
          chatState: 'idle',
          connectionState: 'connected',
          streamingText: '',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 0,
          statusVerb: '',
          slashCommands: [{ name: 'old-command', description: 'Old command' }],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_use_complete',
      toolName: 'Read',
      toolUseId: 'agent-1/tool-1',
      originalToolUseId: 'tool-1',
      input: { file_path: 'src/App.tsx' },
      parentToolUseId: 'agent-1',
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_result',
      toolUseId: 'agent-1/tool-1',
      originalToolUseId: 'tool-1',
      content: 'ok',
      isError: false,
      parentToolUseId: 'agent-1',
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      {
        type: 'tool_use',
        toolUseId: 'agent-1/tool-1',
        originalToolUseId: 'tool-1',
        parentToolUseId: 'agent-1',
      },
      {
        type: 'tool_result',
        toolUseId: 'agent-1/tool-1',
        originalToolUseId: 'tool-1',
        parentToolUseId: 'agent-1',
      },
    ])
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.chatState).toBe('idle')
  })

  it('retains live parent linkage when only content_start carries the parent id', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession(),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_start',
      blockType: 'tool_use',
      toolName: 'Read',
      toolUseId: 'agent-1/tool-1',
      originalToolUseId: 'tool-1',
      parentToolUseId: 'agent-1',
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_use_complete',
      toolName: 'Read',
      toolUseId: 'agent-1/tool-1',
      originalToolUseId: 'tool-1',
      input: { file_path: 'src/App.tsx' },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_result',
      toolUseId: 'agent-1/tool-1',
      originalToolUseId: 'tool-1',
      content: 'ok',
      isError: false,
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      {
        type: 'tool_use',
        toolUseId: 'agent-1/tool-1',
        originalToolUseId: 'tool-1',
        parentToolUseId: 'agent-1',
      },
      {
        type: 'tool_result',
        toolUseId: 'agent-1/tool-1',
        originalToolUseId: 'tool-1',
        parentToolUseId: 'agent-1',
      },
    ])
  })

  it('renders a pending tool call as soon as the tool stream starts', () => {
    vi.useFakeTimers()

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession(),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_start',
      blockType: 'tool_use',
      toolName: 'Write',
      toolUseId: 'write-1',
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      {
        type: 'tool_use',
        toolName: 'Write',
        toolUseId: 'write-1',
        input: {},
        isPending: true,
      },
    ])

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_delta',
      toolInput: '{"file_path":"/private/tmp/ai-code-novel.md","content":"第一章',
    })
    vi.advanceTimersByTime(60)

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      {
        type: 'tool_use',
        toolName: 'Write',
        toolUseId: 'write-1',
        input: { file_path: '/private/tmp/ai-code-novel.md' },
        isPending: true,
        partialInput: '{"file_path":"/private/tmp/ai-code-novel.md","content":"第一章',
      },
    ])

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_use_complete',
      toolName: 'Write',
      toolUseId: 'write-1',
      input: {
        file_path: '/private/tmp/ai-code-novel.md',
        content: '第一章\n正文',
      },
    })

    const messages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages ?? []
    const toolMessages = messages.filter((message) => message.type === 'tool_use')
    expect(toolMessages).toHaveLength(1)
    expect(toolMessages[0]).toMatchObject({
      type: 'tool_use',
      toolName: 'Write',
      toolUseId: 'write-1',
      input: {
        file_path: '/private/tmp/ai-code-novel.md',
        content: '第一章\n正文',
      },
      isPending: false,
    })
    expect(toolMessages[0]).not.toHaveProperty('partialInput')

    vi.runOnlyPendingTimers()
    vi.useRealTimers()
  })

  it('never projects sequential streaming teammates into main Activity', () => {
    vi.useFakeTimers()

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession(),
      },
    })

    const buildMainActivity = () => buildMainSessionActivityModel({
      sessionId: TEST_SESSION_ID,
      messages: useChatStore.getState().sessions[TEST_SESSION_ID]?.messages ?? [],
      tasks: [],
      completedAndDismissed: false,
      backgroundTasks: [],
      agentNotifications: [],
    })

    for (const [index, member] of ['feature-analyst', 'bug-analyst', 'quality-analyst'].entries()) {
      const toolUseId = `team-agent-${index + 1}`
      const description = `分析第 ${index + 1} 组 commit`

      useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
        type: 'content_start',
        blockType: 'tool_use',
        toolName: 'Agent',
        toolUseId,
      })
      useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
        type: 'content_delta',
        toolInput: `{"description":"${description}","name":`,
      })
      vi.advanceTimersByTime(60)

      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toContainEqual(
        expect.objectContaining({
          type: 'tool_use',
          toolUseId,
          input: { description },
          isPending: true,
        }),
      )
      expect(hasVisibleSessionActivity(buildMainActivity())).toBe(false)

      useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
        type: 'tool_use_complete',
        toolName: 'Agent',
        toolUseId,
        input: {
          description,
          name: member,
          team_name: 'commit-analysis',
        },
      })

      expect(hasVisibleSessionActivity(buildMainActivity())).toBe(false)
    }

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_start',
      blockType: 'tool_use',
      toolName: 'Agent',
      toolUseId: 'direct-agent',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_delta',
      toolInput: '{"description":"审查普通 SubAgent 路径"',
    })
    vi.advanceTimersByTime(60)

    expect(hasVisibleSessionActivity(buildMainActivity())).toBe(false)

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_use_complete',
      toolName: 'Agent',
      toolUseId: 'direct-agent',
      input: { description: '审查普通 SubAgent 路径' },
    })

    expect(buildMainActivity().sections.subagents.rows).toEqual([
      expect.objectContaining({
        id: 'direct-agent',
        label: '审查普通 SubAgent 路径',
        status: 'running',
      }),
    ])

    vi.runOnlyPendingTimers()
    vi.useRealTimers()
  })

  it('batches streaming tool input deltas before updating the pending card', () => {
    vi.useFakeTimers()

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession(),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_start',
      blockType: 'tool_use',
      toolName: 'Write',
      toolUseId: 'write-1',
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_delta',
      toolInput: '{"file_path":"/private/tmp/story.md","content":"第一',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_delta',
      toolInput: '章\\n第二段',
    })

    const beforeFlush = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages[0]
    expect(beforeFlush).toMatchObject({
      type: 'tool_use',
      isPending: true,
      input: {},
      partialInput: '',
    })

    vi.advanceTimersByTime(60)

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages[0]).toMatchObject({
      type: 'tool_use',
      input: { file_path: '/private/tmp/story.md' },
      partialInput: '{"file_path":"/private/tmp/story.md","content":"第一章\\n第二段',
    })

    vi.runOnlyPendingTimers()
    vi.useRealTimers()
  })

  it('exposes complete nested tool input while the tool result is still pending', () => {
    vi.useFakeTimers()

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession(),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_start',
      blockType: 'tool_use',
      toolName: 'ImageGen',
      toolUseId: 'imagegen-1',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_delta',
      toolInput: JSON.stringify({
        prompt: 'change only the color',
        count: 1,
        input_images: [{ path: '/tmp/upload.png', role: 'edit_target' }],
      }),
    })
    vi.advanceTimersByTime(60)

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages[0]).toMatchObject({
      type: 'tool_use',
      toolName: 'ImageGen',
      toolUseId: 'imagegen-1',
      isPending: true,
      input: {
        prompt: 'change only the color',
        count: 1,
        input_images: [{ path: '/tmp/upload.png', role: 'edit_target' }],
      },
    })

    vi.runOnlyPendingTimers()
    vi.useRealTimers()
  })

  it('marks pending tool input as stopped when generation is stopped', () => {
    vi.useFakeTimers()

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ chatState: 'tool_executing' }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_start',
      blockType: 'tool_use',
      toolName: 'Write',
      toolUseId: 'write-1',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_delta',
      toolInput: '{"file_path":"/private/tmp/story.md","content":"第一章',
    })
    vi.advanceTimersByTime(60)

    useChatStore.getState().stopGeneration(TEST_SESSION_ID)

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.chatState).toBe('idle')
    expect(session?.activeToolUseId).toBeNull()
    expect(session?.activeToolName).toBeNull()
    expect(session?.streamingToolInput).toBe('')
    expect(session?.messages[0]).toMatchObject({
      type: 'tool_use',
      toolUseId: 'write-1',
      isPending: false,
      status: 'stopped',
    })

    vi.runOnlyPendingTimers()
    vi.useRealTimers()
  })

  it('marks every running SubAgent as stopping when generation is stopped', () => {
    const backgroundAgentTasks = Object.fromEntries(
      Array.from({ length: 4 }, (_, index) => {
        const number = index + 1
        return [`agent-task-${number}`, {
          taskId: `agent-task-${number}`,
          toolUseId: `agent-tool-${number}`,
          taskType: number === 3 ? 'remote_agent' : 'local_agent',
          description: `Review area ${number}`,
          status: 'running' as const,
          startedAt: number,
          updatedAt: number,
        }]
      }),
    )

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'tool_executing',
          backgroundAgentTasks,
        }),
      },
    })

    useChatStore.getState().stopGeneration(TEST_SESSION_ID)

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(sendMock).toHaveBeenCalledWith(TEST_SESSION_ID, { type: 'stop_generation' })
    expect(session?.stoppingBackgroundTaskIds).toEqual({
      'agent-task-1': true,
      'agent-task-2': true,
      'agent-task-3': true,
      'agent-task-4': true,
    })
    expect(Object.values(session?.backgroundAgentTasks ?? {}).map((task) => task.status)).toEqual([
      'running',
      'running',
      'running',
      'running',
    ])
  })

  it('keeps a SubAgent that starts after the global stop in the stopping state', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ chatState: 'tool_executing' }),
      },
    })

    useChatStore.getState().stopGeneration(TEST_SESSION_ID)
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_started',
      data: {
        task_id: 'late-agent-task',
        tool_use_id: 'late-agent-tool',
        task_type: 'local_agent',
        description: 'Started while the turn was stopping',
      },
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_started',
      data: {
        task_id: 'late-bash-task',
        tool_use_id: 'late-bash-tool',
        task_type: 'local_bash',
        description: 'Detached shell task',
      },
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.stopAllSubagentsRequested).toBe(true)
    expect(session?.stoppingBackgroundTaskIds).toEqual({ 'late-agent-task': true })

    useChatStore.getState().sendMessage(TEST_SESSION_ID, 'Start the next turn')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_started',
      data: {
        task_id: 'next-turn-agent-task',
        tool_use_id: 'next-turn-agent-tool',
        task_type: 'local_agent',
        description: 'Belongs to the next turn',
      },
    })

    const pendingSession = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(pendingSession?.stopAllSubagentsRequested).toBe(true)
    expect(pendingSession?.stoppingBackgroundTaskIds?.['next-turn-agent-task']).toBe(true)

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'user_message_replay',
      content: 'Start the next turn',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_started',
      data: {
        task_id: 'replayed-turn-agent-task',
        tool_use_id: 'replayed-turn-agent-tool',
        task_type: 'local_agent',
        description: 'Belongs to the replayed next turn',
      },
    })

    const resumedSession = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(resumedSession?.stopAllSubagentsRequested).toBe(false)
    expect(resumedSession?.stoppingBackgroundTaskIds?.['replayed-turn-agent-task']).toBeUndefined()
    if (resumedSession?.elapsedTimer) clearInterval(resumedSession.elapsedTimer)
  })

  it('keeps the global SubAgent stop latch when a replacement fails before replay', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          stopAllSubagentsRequested: true,
        }),
      },
    })

    useChatStore.getState().sendMessage(TEST_SESSION_ID, 'Replacement that will fail')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'error',
      message: 'Replacement rejected',
      code: 'CLI_START_FAILED',
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.stopAllSubagentsRequested).toBe(true)
    if (session?.elapsedTimer) clearInterval(session.elapsedTimer)
  })

  it('ends the global SubAgent stop latch on authoritative local-command output', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'thinking',
          stopAllSubagentsRequested: true,
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_start',
      blockType: 'text',
    })

    expect(
      useChatStore.getState().sessions[TEST_SESSION_ID]?.stopAllSubagentsRequested,
    ).toBe(false)
  })

  it('ends the global SubAgent stop latch on authoritative /goal output', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'thinking',
          stopAllSubagentsRequested: true,
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'goal_event',
      message: 'Goal set: verify the replacement turn',
      data: {
        action: 'created',
        status: 'active',
        objective: 'verify the replacement turn',
      },
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 0, output_tokens: 0 },
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.stopAllSubagentsRequested).toBe(false)
    expect(session?.chatState).toBe('idle')
    expect(session?.activeGoal).toMatchObject({
      action: 'created',
      status: 'active',
      objective: 'verify the replacement turn',
    })
    expect(session?.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'goal_event',
        action: 'created',
        objective: 'verify the replacement turn',
      }),
    ]))
  })

  it('ends the global stop latch when an authoritative replay starts the next turn', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          stopAllSubagentsRequested: true,
          stoppingBackgroundTaskIds: { 'previous-turn-agent': true },
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'user_message_replay',
      content: 'Start a turn from another renderer',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_started',
      data: {
        task_id: 'next-turn-agent',
        tool_use_id: 'next-turn-agent-tool',
        task_type: 'local_agent',
        description: 'Belongs to the authoritative replayed turn',
      },
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.stopAllSubagentsRequested).toBe(false)
    expect(session?.stoppingBackgroundTaskIds).toEqual({ 'previous-turn-agent': true })
    expect(session?.backgroundAgentTasks?.['next-turn-agent']?.status).toBe('running')
  })

  it('refreshes merged slash commands when a live CLI update omits project commands', async () => {
    const cliCommand = { name: 'builtin-help', description: 'Built-in command' }
    const projectCommand = { name: 'project-probe', description: 'Project custom command' }

    vi.mocked(sessionsApi.getSlashCommands).mockClear()
    vi.mocked(sessionsApi.getSlashCommands).mockResolvedValueOnce({
      commands: [cliCommand, projectCommand],
    })

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          slashCommands: [projectCommand],
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'slash_commands',
      data: [cliCommand],
    })

    await Promise.resolve()

    expect(sessionsApi.getSlashCommands).toHaveBeenCalledTimes(1)
    expect(sessionsApi.getSlashCommands).toHaveBeenCalledWith(TEST_SESSION_ID)
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.slashCommands).toEqual([
      cliCommand,
      projectCommand,
    ])
  })

  it('keeps skill source metadata while a live CLI slash update is being reconciled', async () => {
    const projectSkill = {
      name: 'project-audit',
      description: 'Project skill',
      kind: 'skill' as const,
      source: 'project' as const,
    }

    vi.mocked(sessionsApi.getSlashCommands).mockResolvedValueOnce({
      commands: [projectSkill],
    })

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          slashCommands: [projectSkill],
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'slash_commands',
      data: [{ name: 'project-audit', description: 'CLI description' }],
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.slashCommands).toContainEqual({
      name: 'project-audit',
      description: 'CLI description',
      kind: 'skill',
      source: 'project',
    })

    await Promise.resolve()

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.slashCommands).toEqual([
      projectSkill,
    ])
  })

  it('preserves existing and live slashCommands when initial connectToSession discovery fails', async () => {
    const id = 'slash-failure-session'
    const existingPluginCommand = {
      name: 'nexuskit:nk-build',
      description: 'Build with NexusKit',
      kind: 'command' as const,
      source: 'plugin' as const,
    }
    let rejectInitial!: (error: Error) => void
    vi.mocked(sessionsApi.getSlashCommands)
      .mockImplementationOnce(
        () => new Promise((_resolve, reject) => { rejectInitial = reject }),
      )
      .mockResolvedValueOnce({
        commands: [existingPluginCommand],
      })
    useChatStore.setState({
      sessions: {
        [id]: makeSession({
          connectionState: 'disconnected',
          slashCommands: [existingPluginCommand],
        }),
      },
    })

    useChatStore.getState().connectToSession(id, { prewarm: false, applyRuntimeSelection: false })
    expect(useChatStore.getState().sessions[id]?.slashCommands).toEqual([existingPluginCommand])

    rejectInitial(new Error('transient error'))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(useChatStore.getState().sessions[id]?.slashCommands).toEqual([existingPluginCommand])
    useChatStore.getState().disconnectSession(id)
  })

  it('does not clobber live CLI slash_commands with a late initial getSlashCommands response', async () => {
    const id = 'slash-race-session'
    const staleInitialCommand = {
      name: 'stale-only',
      description: 'Pre-CLI fallback command',
      kind: 'command' as const,
    }
    const liveCliCommand = {
      name: 'nexuskit:nk-build',
      description: 'Live CLI plugin command',
      kind: 'command' as const,
      source: 'plugin' as const,
    }

    let resolveInitial!: (value: { commands: typeof staleInitialCommand[] }) => void
    vi.mocked(sessionsApi.getSlashCommands)
      .mockImplementationOnce(
        () => new Promise((resolve) => { resolveInitial = resolve }),
      )
      .mockResolvedValueOnce({
        commands: [liveCliCommand],
      })

    useChatStore.getState().connectToSession(id, { prewarm: false, applyRuntimeSelection: false })

    // Live CLI slash_commands event arrives while the initial HTTP discovery is still in flight.
    useChatStore.getState().handleServerMessage(id, {
      type: 'system_notification',
      subtype: 'slash_commands',
      data: [liveCliCommand],
    })
    await Promise.resolve()

    expect(useChatStore.getState().sessions[id]?.slashCommands).toEqual([liveCliCommand])

    // Now the stale pre-CLI request resolves late; it must not overwrite the live CLI list.
    resolveInitial({ commands: [staleInitialCommand] })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(useChatStore.getState().sessions[id]?.slashCommands).toEqual([liveCliCommand])
    useChatStore.getState().disconnectSession(id)
  })

  it('syncs live TodoWrite tool input into the task store for that session', () => {
    const todos = [{ content: 'Live todo', status: 'in_progress' }]
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ chatState: 'tool_executing' }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_use_complete',
      toolName: 'TodoWrite',
      toolUseId: 'todo-live',
      input: { todos },
    })

    expect(setTasksFromTodosMock).toHaveBeenCalledWith(todos, TEST_SESSION_ID)
  })

  it('does not sync parent-linked SubAgent task tools into the session task store', () => {
    const childTodos = [{ content: 'SubAgent internal task', status: 'in_progress' }]
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ chatState: 'tool_executing' }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_use_complete',
      toolName: 'TodoWrite',
      toolUseId: 'agent-tool-1/todo-child',
      input: { todos: childTodos },
      parentToolUseId: 'agent-tool-1',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_use_complete',
      toolName: 'TaskCreate',
      toolUseId: 'agent-tool-1/task-child',
      input: { subject: 'Child task' },
      parentToolUseId: 'agent-tool-1',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_result',
      toolUseId: 'agent-tool-1/task-child',
      content: 'Task #2 created successfully: Child task',
      isError: false,
      parentToolUseId: 'agent-tool-1',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 1 },
    })

    expect(setTasksFromTodosMock).not.toHaveBeenCalledWith(childTodos, TEST_SESSION_ID)
    expect(refreshTasksMock).not.toHaveBeenCalled()
  })

  it('replays saved runtime selection and effort when reconnecting a session', () => {
    sessionStoreSnapshot.sessions = [{
      id: TEST_SESSION_ID,
      title: 'New Session',
      createdAt: '2026-06-20T10:00:00.000Z',
      modifiedAt: '2026-06-20T10:00:00.000Z',
      messageCount: 0,
      projectPath: '/workspace/project',
      workDir: '/workspace/project',
      workDirExists: true,
    }]
    useSessionRuntimeStore.getState().setSelection(TEST_SESSION_ID, {
      providerId: 'provider-1',
      modelId: 'kimi-k2.6',
      effortLevel: 'high',
    })

    useChatStore.getState().connectToSession(TEST_SESSION_ID)

    expect(sendMock).toHaveBeenCalledWith(TEST_SESSION_ID, {
      type: 'set_runtime_config',
      providerId: 'provider-1',
      modelId: 'kimi-k2.6',
      effortLevel: 'high',
    })
    expect(sendMock.mock.calls.slice(0, 2)).toEqual([
      [
        TEST_SESSION_ID,
        {
          type: 'set_runtime_config',
          providerId: 'provider-1',
          modelId: 'kimi-k2.6',
          effortLevel: 'high',
        },
      ],
      [TEST_SESSION_ID, { type: 'prewarm_session' }],
    ])
  })

  it('replays OAuth Fast and confirms both enabling and disabling without treating the old ack as current', () => {
    const enabled = { providerId: 'openai-official', modelId: 'gpt-6-sol', effortLevel: 'high' as const, openAIFastMode: true }
    useSessionRuntimeStore.getState().setSelection(TEST_SESSION_ID, enabled)
    useChatStore.getState().connectToSession(TEST_SESSION_ID, { prewarm: false, minimalBootstrap: true })
    expect(sendMock).toHaveBeenCalledWith(TEST_SESSION_ID, { type: 'set_runtime_config', ...enabled })

    const disabled = { ...enabled, openAIFastMode: false }
    useSessionRuntimeStore.getState().setSelection(TEST_SESSION_ID, disabled)
    useChatStore.getState().setSessionRuntime(TEST_SESSION_ID, disabled)
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, { type: 'runtime_config_applied', ...enabled })
    expect(useSessionRuntimeStore.getState().selections[TEST_SESSION_ID]).toEqual(disabled)
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, { type: 'runtime_config_applied', ...disabled })
    expect(useSessionRuntimeStore.getState().selections[TEST_SESSION_ID]).toEqual(disabled)
    expect(sendMock).toHaveBeenLastCalledWith(TEST_SESSION_ID, { type: 'set_runtime_config', ...disabled })
  })

  it.each(['reconnect', 'send'] as const)('recovers a removed provider before %s without replaying its stale model or effort', (action) => {
    useSettingsStore.setState({ effortLevel: 'high' })
    providerStoreSnapshot.hasLoadedProviders = true
    providerStoreSnapshot.activeId = 'replacement'
    providerStoreSnapshot.providers = [{
      id: 'replacement', presetId: 'custom', name: 'Replacement', apiKey: 'fixture',
      baseUrl: 'http://127.0.0.1:1', apiFormat: 'anthropic',
      models: { main: 'current-model', haiku: '', sonnet: '', opus: '' },
    }]
    useSessionRuntimeStore.getState().setSelection(TEST_SESSION_ID, {
      providerId: 'deleted-provider', modelId: 'old-model', effortLevel: 'max',
    })
    if (action === 'reconnect') {
      useChatStore.getState().connectToSession(TEST_SESSION_ID, { prewarm: false, minimalBootstrap: true })
    } else {
      useChatStore.getState().sendMessage(TEST_SESSION_ID, 'continue')
    }
    const expected = { providerId: 'replacement', modelId: 'current-model', effortLevel: 'high' }
    expect(sendMock.mock.calls[0]).toEqual([TEST_SESSION_ID, { type: 'set_runtime_config', ...expected }])
    expect(useSessionRuntimeStore.getState().selections[TEST_SESSION_ID]).toEqual(expected)
    if (action === 'send') {
      expect(sendMock.mock.calls[1]).toEqual([TEST_SESSION_ID, { type: 'user_message', content: 'continue', attachments: undefined }])
    }
  })

  it.each([true, false])('reconciles restored raw runtime models before reconnect and the next turn (1m=%s)', (enabled) => {
    const model = 'deepseek-v4.1-flash-expires-on-0910'
    providerStoreSnapshot.providers = [{
      id: 'provider-1', presetId: 'custom', name: 'DeepSeek', apiKey: 'fixture',
      baseUrl: 'http://127.0.0.1:1', apiFormat: 'anthropic',
      models: { main: model, haiku: '', sonnet: '', opus: '' },
      model1mSupport: { main: enabled, fable: false, haiku: false, sonnet: false, opus: false },
    }]
    const staleSelection = { providerId: 'provider-1', modelId: `${model}${enabled ? '' : '[1m]'}`, effortLevel: 'high' as const }
    const expectedSelection = { ...staleSelection, modelId: `${model}${enabled ? '[1m]' : ''}` }
    useSessionRuntimeStore.getState().setSelection(TEST_SESSION_ID, staleSelection)
    useChatStore.getState().connectToSession(TEST_SESSION_ID, { prewarm: false, minimalBootstrap: true })
    expect(sendMock).toHaveBeenCalledWith(TEST_SESSION_ID, { type: 'set_runtime_config', ...expectedSelection })

    // An edit during a busy turn is deferred until the next user message.
    useSessionRuntimeStore.getState().setSelection(TEST_SESSION_ID, staleSelection)
    sendMock.mockClear()
    useChatStore.getState().sendMessage(TEST_SESSION_ID, 'continue')
    expect(sendMock.mock.calls.slice(0, 2)).toEqual([
      [TEST_SESSION_ID, { type: 'set_runtime_config', ...expectedSelection }],
      [TEST_SESSION_ID, { type: 'user_message', content: 'continue', attachments: undefined }],
    ])
    expect(useSessionRuntimeStore.getState().selections[TEST_SESSION_ID]).toEqual(expectedSelection)
  })

  it('pins current provider capabilities before sending an older implicit-default session', () => {
    providerStoreSnapshot.activeId = 'provider-1'
    providerStoreSnapshot.providers = [{
      id: 'provider-1', presetId: 'custom', name: 'DeepSeek', apiKey: 'fixture',
      baseUrl: 'http://127.0.0.1:1', apiFormat: 'anthropic',
      models: { main: 'deepseek-v4.1', haiku: '', sonnet: '', opus: '' },
      model1mSupport: { main: true, fable: false, haiku: false, sonnet: false, opus: false },
    }]
    useChatStore.getState().sendMessage(TEST_SESSION_ID, 'continue')
    expect(sendMock.mock.calls.slice(0, 2)).toEqual([
      [TEST_SESSION_ID, { type: 'set_runtime_config', providerId: 'provider-1', modelId: 'deepseek-v4.1[1m]', effortLevel: 'max' }],
      [TEST_SESSION_ID, { type: 'user_message', content: 'continue', attachments: undefined }],
    ])
  })

  it('sends an implicit old session with the non-main model and effort shown from settings', () => {
    providerStoreSnapshot.activeId = 'provider-1'
    providerStoreSnapshot.providers = [{
      id: 'provider-1', presetId: 'zhipuglm', name: 'GLM', apiKey: 'fixture',
      baseUrl: 'http://127.0.0.1:1', apiFormat: 'anthropic',
      models: { main: 'glm-5.2', haiku: '', sonnet: 'glm-5.3', opus: '' },
    }]
    useSettingsStore.setState({ currentModel: { id: 'glm-5.3', name: 'GLM', context: '', description: '' }, effortLevel: 'high' })
    useChatStore.getState().sendMessage(TEST_SESSION_ID, 'continue')
    expect(sendMock.mock.calls[0]).toEqual([TEST_SESSION_ID, {
      type: 'set_runtime_config', providerId: 'provider-1', modelId: 'glm-5.3', effortLevel: 'high',
    }])
  })

  it('does not prewarm unknown desktop sessions when connecting', () => {
    useChatStore.getState().connectToSession(TEST_SESSION_ID)

    expect(sendMock).not.toHaveBeenCalledWith(TEST_SESSION_ID, {
      type: 'prewarm_session',
    })
  })

  it('can observe a known empty session without prewarming it', () => {
    sessionStoreSnapshot.sessions = [{
      id: TEST_SESSION_ID,
      title: 'Observed Session',
      createdAt: '2026-06-20T10:00:00.000Z',
      modifiedAt: '2026-06-20T10:00:00.000Z',
      messageCount: 0,
      projectPath: '/workspace/project',
      workDir: '/workspace/project',
      workDirExists: true,
    }]

    useChatStore.getState().connectToSession(TEST_SESSION_ID, { prewarm: false })

    expect(sendMock).not.toHaveBeenCalledWith(TEST_SESSION_ID, {
      type: 'prewarm_session',
    })
  })

  it('can connect a read-only companion without applying saved runtime selection', () => {
    sessionStoreSnapshot.sessions = [{
      id: TEST_SESSION_ID,
      title: 'Observed Session',
      createdAt: '2026-06-20T10:00:00.000Z',
      modifiedAt: '2026-06-20T10:00:00.000Z',
      messageCount: 1,
      projectPath: '/workspace/project',
      workDir: '/workspace/project',
      workDirExists: true,
    }]
    useSessionRuntimeStore.getState().setSelection(TEST_SESSION_ID, {
      providerId: 'provider-1',
      modelId: 'kimi-k2.6',
      effortLevel: 'high',
    })

    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })

    expect(sendMock).not.toHaveBeenCalledWith(TEST_SESSION_ID, expect.objectContaining({
      type: 'set_runtime_config',
    }))
    expect(sendMock).not.toHaveBeenCalledWith(TEST_SESSION_ID, {
      type: 'prewarm_session',
    })
  })

  it('connects a scoped pet client without fetching transcript, commands, or tasks', () => {
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
      minimalBootstrap: true,
    })

    expect(fetchSessionTasksMock).not.toHaveBeenCalled()
    expect(sessionsApi.getFullHistory).not.toHaveBeenCalled()
    expect(sessionsApi.getSlashCommands).not.toHaveBeenCalled()

    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)
    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'running',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 1 },
    })

    expect(sessionsApi.getFullHistory).not.toHaveBeenCalled()
  })

  it('uses terminal backfill when a reconnected minimal client is promoted', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [{
        id: 'durable-after-minimal-promotion',
        type: 'assistant',
        timestamp: '2026-09-02T00:00:00.000Z',
        content: 'durable after minimal promotion',
      }],
    })
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
      minimalBootstrap: true,
    })
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          connectionState: 'connected',
          chatState: 'thinking',
          messages: [{
            id: 'stale-minimal-reconnect-row',
            type: 'assistant_text',
            content: 'stale minimal reconnect row',
            timestamp: 1,
          }],
          streamingText: 'stale minimal reconnect partial',
        },
      },
    }))
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)

    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })
    expect(sessionsApi.getFullHistory).not.toHaveBeenCalled()

    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    const messages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages ?? []
    expect(messages).toContainEqual(expect.objectContaining({
      type: 'assistant_text',
      content: 'durable after minimal promotion',
    }))
    expect(messages).not.toContainEqual(expect.objectContaining({
      content: 'stale minimal reconnect partial',
    }))
    expect(messages).not.toContainEqual(expect.objectContaining({
      content: 'stale minimal reconnect row',
    }))
  })

  it('keeps initial cold history when the first socket attempt fails and backfills the gap after sync', async () => {
    let resolveInitialHistory!: (value: { messages: MessageEntry[] }) => void
    let resolveReconnectHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory)
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveInitialHistory = resolve
      }))
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveReconnectHistory = resolve
      }))

    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('loading')
    })
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)
    expect(onConnectionState).toBeTypeOf('function')

    // The socket has never reached connected. Its first handshake failure must
    // not invalidate the normal cold REST request that is already in flight.
    onConnectionState?.('reconnecting')
    resolveInitialHistory({
      messages: [{
        id: 'durable-before-first-ws-open',
        type: 'assistant',
        timestamp: '2026-09-02T00:00:00.000Z',
        content: 'history must still hydrate',
      }],
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toContainEqual(
      expect.objectContaining({ content: 'history must still hydrate' }),
    )

    // The recovered transport still sends sync_state. That snapshot must start
    // a second lossless request for rows persisted during the socket gap.
    onConnectionState?.('connected')
    // It can close again before the queued sync_state is delivered. The first
    // gap marker must still win over this later connected -> reconnecting edge.
    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'running',
      activeBackgroundTaskIds: [],
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_progress',
      data: {
        task_id: 'task-after-initial-gap',
        tool_use_id: 'tool-after-initial-gap',
        summary: 'live progress after the initial gap',
      },
    })
    resolveReconnectHistory({
      messages: [{
        id: 'durable-during-initial-socket-gap',
        type: 'assistant',
        timestamp: '2026-09-02T00:00:01.000Z',
        content: 'persisted while the first socket was unavailable',
      }],
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.messages).toContainEqual(expect.objectContaining({
      content: 'persisted while the first socket was unavailable',
    }))
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'background_task',
      task: expect.objectContaining({
        taskId: 'task-after-initial-gap',
        summary: 'live progress after the initial gap',
      }),
    }))
    if (session?.elapsedTimer) clearInterval(session.elapsedTimer)
  })

  it('keeps initial cold REST after the socket connects and drops before hydration', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))

    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('loading')
    })
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)

    onConnectionState?.('connected')
    onConnectionState?.('reconnecting')
    resolveHistory({
      messages: [{
        id: 'durable-before-early-drop',
        type: 'assistant',
        timestamp: '2026-09-02T00:00:00.000Z',
        content: 'cold REST must remain useful',
      }],
    })

    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toContainEqual(
      expect.objectContaining({ content: 'cold REST must remain useful' }),
    )
  })

  it('keeps user and error rows received before pre-hydration gap sync_state', async () => {
    let resolveInitialHistory!: (value: { messages: MessageEntry[] }) => void
    let resolveReconnectHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory)
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveInitialHistory = resolve
      }))
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveReconnectHistory = resolve
      }))

    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)
    onConnectionState?.('reconnecting')
    resolveInitialHistory({ messages: [] })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    onConnectionState?.('connected')
    useChatStore.getState().sendMessage(TEST_SESSION_ID, '/clear foo')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'error',
      code: 'INVALID_COMMAND',
      message: 'Usage: /clear',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })
    resolveReconnectHistory({ messages: [] })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    const messages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages ?? []
    expect(messages).toContainEqual(expect.objectContaining({
      type: 'user_text',
      content: '/clear foo',
    }))
    expect(messages).toContainEqual(expect.objectContaining({
      type: 'error',
      message: 'Usage: /clear',
    }))
  })

  it('rebases an applied cold snapshot before the pre-hydration running backfill', async () => {
    let resolveInitialHistory!: (value: { messages: MessageEntry[] }) => void
    let resolveReconnectHistory!: (value: { messages: MessageEntry[] }) => void
    const initialTodos = [{ content: 'old durable task', status: 'pending' }]
    const latestTodos = [{ content: 'latest durable task', status: 'in_progress' }]
    vi.mocked(sessionsApi.getFullHistory)
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveInitialHistory = resolve
      }))
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveReconnectHistory = resolve
      }))
    cliTaskStoreSnapshot.sessionId = TEST_SESSION_ID
    cliTaskStoreSnapshot.tasks = []
    setTasksFromTodosMock.mockImplementation((todos, targetSessionId) => {
      cliTaskStoreSnapshot.sessionId = targetSessionId ?? null
      cliTaskStoreSnapshot.tasks = (
        todos as Array<{ content: string; status: string }>
      ).map((todo, index) => ({
        id: String(index + 1),
        subject: todo.content,
        status: todo.status,
      }))
    })

    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
    })
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)
    onConnectionState?.('connected')
    onConnectionState?.('reconnecting')
    resolveInitialHistory({
      messages: [
        {
          id: 'pre-hydration-old-tools',
          type: 'assistant',
          timestamp: '2026-09-02T00:00:00.000Z',
          usage: { input_tokens: 10, output_tokens: 2 },
          content: [
            {
              type: 'tool_use',
              id: 'pre-hydration-read',
              name: 'Read',
              input: { file_path: 'old.ts' },
            },
            {
              type: 'tool_use',
              id: 'pre-hydration-todo',
              name: 'TodoWrite',
              input: { todos: initialTodos },
            },
          ],
        },
        {
          id: 'pre-hydration-old-results',
          type: 'user',
          timestamp: '2026-09-02T00:00:01.000Z',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'pre-hydration-read',
              content: 'old result',
              is_error: false,
            },
            {
              type: 'tool_result',
              tool_use_id: 'pre-hydration-todo',
              content: 'old todo result',
              is_error: false,
            },
          ],
        },
      ],
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    expect(cliTaskStoreSnapshot.tasks).toContainEqual(expect.objectContaining({
      subject: 'old durable task',
    }))

    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'running',
      activeBackgroundTaskIds: [],
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })
    resolveReconnectHistory({
      messages: [
        {
          id: 'pre-hydration-latest-tools',
          type: 'assistant',
          timestamp: '2026-09-02T00:00:02.000Z',
          usage: { input_tokens: 20, output_tokens: 3 },
          content: [
            {
              type: 'tool_use',
              id: 'pre-hydration-read',
              name: 'Read',
              input: { file_path: 'latest.ts' },
            },
            {
              type: 'tool_use',
              id: 'pre-hydration-todo',
              name: 'TodoWrite',
              input: { todos: latestTodos },
            },
          ],
        },
        {
          id: 'pre-hydration-latest-results',
          type: 'user',
          timestamp: '2026-09-02T00:00:03.000Z',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'pre-hydration-read',
              content: 'latest result',
              is_error: false,
            },
            {
              type: 'tool_result',
              tool_use_id: 'pre-hydration-todo',
              content: 'latest todo result',
              is_error: false,
            },
          ],
        },
      ],
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    const readTool = session?.messages.find((message) =>
      message.type === 'tool_use' && message.toolUseId === 'pre-hydration-read')
    expect(readTool).toMatchObject({
      input: { file_path: 'latest.ts' },
    })
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'tool_result',
      toolUseId: 'pre-hydration-read',
      content: 'latest result',
    }))
    expect(session?.tokenUsage).toEqual({ input_tokens: 20, output_tokens: 3 })
    expect(cliTaskStoreSnapshot.tasks).toContainEqual(expect.objectContaining({
      subject: 'latest durable task',
      status: 'in_progress',
    }))
    expect(cliTaskStoreSnapshot.tasks).not.toContainEqual(expect.objectContaining({
      subject: 'old durable task',
    }))
    if (session?.elapsedTimer) clearInterval(session.elapsedTimer)
  })

  it('keeps L2 tool payload when Stop only mutates an L1-restored tool status', async () => {
    let resolveInitialHistory!: (value: { messages: MessageEntry[] }) => void
    let resolveReconnectHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory)
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveInitialHistory = resolve
      }))
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveReconnectHistory = resolve
      }))

    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)
    onConnectionState?.('connected')
    onConnectionState?.('reconnecting')

    // Deliberately omit tool_result so Stop copy-on-writes this L1 row while
    // retaining the payload object that came from the older REST response.
    resolveInitialHistory({
      messages: [{
        id: 'shared-tool-message',
        type: 'assistant',
        timestamp: '2026-09-02T00:00:00.000Z',
        parentToolUseId: 'parent-old',
        content: [{
          type: 'tool_use',
          id: 'tool-1',
          original_tool_use_id: 'original-old',
          name: 'unknown',
          input: { file_path: 'old.ts' },
        }],
      }],
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'running',
      activeBackgroundTaskIds: [],
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })

    useChatStore.getState().stopGeneration(TEST_SESSION_ID)
    resolveReconnectHistory({
      messages: [{
        id: 'shared-tool-message',
        type: 'assistant',
        timestamp: '2026-09-02T00:00:01.000Z',
        parentToolUseId: 'parent-latest',
        content: [{
          type: 'tool_use',
          id: 'tool-1',
          original_tool_use_id: 'original-latest',
          name: 'Read',
          input: { file_path: 'latest.ts' },
        }],
      }],
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    const tool = useChatStore
      .getState()
      .sessions[TEST_SESSION_ID]
      ?.messages.find((message) =>
        message.type === 'tool_use' && message.toolUseId === 'tool-1')
    expect(tool).toMatchObject({
      toolName: 'Read',
      originalToolUseId: 'original-latest',
      parentToolUseId: 'parent-latest',
      input: { file_path: 'latest.ts' },
      isPending: false,
      status: 'stopped',
    })
  })

  it('separates inherited pending payload from an authoritative live completion over L2', async () => {
    let resolveInitialHistory!: (value: { messages: MessageEntry[] }) => void
    let resolveReconnectHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory)
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveInitialHistory = resolve
      }))
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveReconnectHistory = resolve
      }))

    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)
    onConnectionState?.('connected')
    onConnectionState?.('reconnecting')
    resolveInitialHistory({
      messages: [{
        id: 'l1-content-start-tool',
        type: 'assistant',
        timestamp: '2026-09-02T00:00:00.000Z',
        content: [{
          type: 'tool_use',
          id: 'content-start-tool',
          name: 'Read',
          input: { file_path: 'old.ts' },
        }, {
          type: 'tool_use',
          id: 'complete-tool',
          name: 'Write',
          input: { file_path: 'old-complete.ts' },
        }, {
          type: 'tool_use',
          id: 'ask-tool',
          name: 'AskUserQuestion',
          input: { questions: [{ question: 'old question' }] },
        }],
      }],
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'running',
      activeBackgroundTaskIds: [],
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_start',
      blockType: 'tool_use',
      toolName: 'Read',
      toolUseId: 'content-start-tool',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_use_complete',
      toolName: 'Write',
      toolUseId: 'complete-tool',
      input: { file_path: 'live-complete.ts' },
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_start',
      blockType: 'tool_use',
      toolName: 'AskUserQuestion',
      toolUseId: 'ask-tool',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_delta',
      toolInput: '{"placeholder":"streamed before permission"',
    })
    await vi.waitFor(() => {
      expect(useChatStore
        .getState()
        .sessions[TEST_SESSION_ID]
        ?.messages.find((message) =>
          message.type === 'tool_use' && message.toolUseId === 'ask-tool'))
        .toMatchObject({
          partialInput: '{"placeholder":"streamed before permission"',
        })
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'permission_request',
      requestId: 'ask-permission',
      toolName: 'AskUserQuestion',
      toolUseId: 'ask-tool',
      input: { questions: [{ question: 'live question' }] },
    })

    resolveReconnectHistory({
      messages: [{
        id: 'l2-content-start-tool',
        type: 'assistant',
        timestamp: '2026-09-02T00:00:01.000Z',
        content: [{
          type: 'tool_use',
          id: 'content-start-tool',
          name: 'Read',
          input: { file_path: 'latest.ts' },
        }, {
          type: 'tool_use',
          id: 'complete-tool',
          name: 'Write',
          input: { file_path: 'latest-complete.ts' },
        }, {
          type: 'tool_use',
          id: 'ask-tool',
          name: 'AskUserQuestion',
          input: { questions: [{ question: 'durable question' }] },
        }],
      }],
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'tool_use',
      toolUseId: 'content-start-tool',
      input: { file_path: 'latest.ts' },
      isPending: true,
    }))
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'tool_use',
      toolUseId: 'complete-tool',
      input: { file_path: 'live-complete.ts' },
      isPending: false,
    }))
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'tool_use',
      toolUseId: 'ask-tool',
      input: { questions: [{ question: 'live question' }] },
      isPending: false,
      partialInput: undefined,
    }))
    if (session?.elapsedTimer) clearInterval(session.elapsedTimer)
  })

  it('applies only a live partial tool-input delta over the L2 durable payload', async () => {
    let resolveInitialHistory!: (value: { messages: MessageEntry[] }) => void
    let resolveReconnectHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory)
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveInitialHistory = resolve
      }))
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveReconnectHistory = resolve
      }))

    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)
    onConnectionState?.('connected')
    onConnectionState?.('reconnecting')
    resolveInitialHistory({
      messages: [{
        id: 'l1-partial-tool',
        type: 'assistant',
        timestamp: '2026-09-02T00:00:00.000Z',
        content: [{
          type: 'tool_use',
          id: 'partial-tool',
          name: 'Read',
          input: { file_path: 'old.ts', limit: 1 },
        }],
      }],
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'running',
      activeBackgroundTaskIds: [],
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_start',
      blockType: 'tool_use',
      toolName: 'Read',
      toolUseId: 'partial-tool',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_delta',
      toolInput: '{"file_path":"live.ts"',
    })
    await vi.waitFor(() => {
      expect(useChatStore
        .getState()
        .sessions[TEST_SESSION_ID]
        ?.messages.find((message) =>
          message.type === 'tool_use' && message.toolUseId === 'partial-tool'))
        .toMatchObject({ input: { file_path: 'live.ts', limit: 1 } })
    })

    resolveReconnectHistory({
      messages: [{
        id: 'l2-partial-tool',
        type: 'assistant',
        timestamp: '2026-09-02T00:00:01.000Z',
        content: [{
          type: 'tool_use',
          id: 'partial-tool',
          name: 'Read',
          input: { file_path: 'latest.ts', limit: 2 },
        }],
      }],
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'tool_use',
      toolUseId: 'partial-tool',
      input: { file_path: 'live.ts', limit: 2 },
      isPending: true,
    }))
    if (session?.elapsedTimer) clearInterval(session.elapsedTimer)
  })

  it('does not let a pre-gap reload completion cancel the recovered socket backfill', async () => {
    let resolveInitialHistory!: (value: { messages: MessageEntry[] }) => void
    let resolveReloadHistory!: (value: { messages: MessageEntry[] }) => void
    let resolveReconnectHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory)
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveInitialHistory = resolve
      }))
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveReloadHistory = resolve
      }))
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveReconnectHistory = resolve
      }))

    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    const reload = useChatStore.getState().reloadHistory(TEST_SESSION_ID, { messages: [] })
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)
    onConnectionState?.('connected')
    onConnectionState?.('reconnecting')

    resolveInitialHistory({
      messages: [{
        id: 'pre-gap-cold-row',
        type: 'assistant',
        timestamp: '2026-09-02T00:00:00.000Z',
        content: 'initial cold row',
      }],
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })
    resolveReloadHistory({
      messages: [{
        id: 'pre-gap-reload-row',
        type: 'assistant',
        timestamp: '2026-09-02T00:00:01.000Z',
        content: 'reload completed during the socket gap',
      }],
    })
    await reload

    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'running',
      activeBackgroundTaskIds: [],
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(3)
    })
    resolveReconnectHistory({
      messages: [{
        id: 'recovered-gap-row',
        type: 'assistant',
        timestamp: '2026-09-02T00:00:02.000Z',
        content: 'authoritative history after socket recovery',
      }],
    })

    await vi.waitFor(() => {
      const session = useChatStore.getState().sessions[TEST_SESSION_ID]
      expect(session?.historyStatus).toBe('ready')
      expect(session?.historyHydrated).toBe(true)
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toContainEqual(
      expect.objectContaining({
        content: 'authoritative history after socket recovery',
      }),
    )
  })

  it('keeps post-gap live state through a queued reload and recovered backfill', async () => {
    let resolveInitialHistory!: (value: {
      messages: MessageEntry[]
      taskNotifications: AgentTaskNotification[]
    }) => void
    let resolveReloadHistory!: (value: {
      messages: MessageEntry[]
      taskNotifications: AgentTaskNotification[]
    }) => void
    let resolveReconnectHistory!: (value: {
      messages: MessageEntry[]
      taskNotifications: AgentTaskNotification[]
    }) => void
    const staleTodos = [{ content: 'stale queued-reload task', status: 'pending' }]
    const liveTodos = [{ content: 'live queued-reload task', status: 'in_progress' }]
    const staleNotification: AgentTaskNotification = {
      taskId: 'queued-reload-agent-task',
      toolUseId: 'queued-reload-agent-tool',
      workflowRunId: 'queued-reload-workflow',
      status: 'completed',
      summary: 'stale completed attempt',
    }
    const staleSnapshot = {
      messages: [
        {
          id: 'queued-reload-stale-goal',
          type: 'system' as const,
          timestamp: '2026-09-02T00:00:00.000Z',
          content: '<local-command-stdout>Goal set: stale queued goal</local-command-stdout>',
        },
        {
          id: 'queued-reload-stale-state',
          type: 'assistant' as const,
          timestamp: '2026-09-02T00:00:01.000Z',
          usage: { input_tokens: 10, output_tokens: 2 },
          content: [{
            type: 'tool_use' as const,
            id: 'queued-reload-live-todo',
            name: 'TodoWrite',
            input: { todos: staleTodos },
          }],
        },
      ],
      taskNotifications: [staleNotification],
    }
    vi.mocked(sessionsApi.getFullHistory)
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveInitialHistory = resolve
      }))
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveReloadHistory = resolve
      }))
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveReconnectHistory = resolve
      }))
    cliTaskStoreSnapshot.sessionId = TEST_SESSION_ID
    cliTaskStoreSnapshot.tasks = []
    setTasksFromTodosMock.mockImplementation((todos, targetSessionId) => {
      cliTaskStoreSnapshot.sessionId = targetSessionId ?? null
      cliTaskStoreSnapshot.tasks = (
        todos as Array<{ content: string; status: string }>
      ).map((todo, index) => ({
        id: String(index + 1),
        subject: todo.content,
        status: todo.status,
      }))
    })

    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          backgroundAgentTasks: {
            [staleNotification.taskId]: {
              ...staleNotification,
              taskType: 'local_agent',
              startedAt: 1,
              updatedAt: 2,
            },
          },
          agentTaskNotifications: {
            [staleNotification.toolUseId]: staleNotification,
          },
        },
      },
    }))
    const sessionBeforeReload = useChatStore.getState().sessions[TEST_SESSION_ID]!
    const reload = useChatStore.getState().reloadHistory(TEST_SESSION_ID, {
      messages: sessionBeforeReload.messages,
      backgroundAgentTasks: sessionBeforeReload.backgroundAgentTasks,
    })
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)
    onConnectionState?.('connected')
    onConnectionState?.('reconnecting')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'goal_event',
      message: 'Goal cleared.',
      data: { action: 'cleared', status: 'cleared' },
    })
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          tokenUsage: { input_tokens: 500, output_tokens: 80 },
        },
      },
    }))
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_use_complete',
      toolName: 'TodoWrite',
      toolUseId: 'queued-reload-live-todo',
      input: { todos: liveTodos },
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_started',
      data: {
        task_id: staleNotification.taskId,
        tool_use_id: staleNotification.toolUseId,
        workflow_run_id: staleNotification.workflowRunId,
        task_type: 'local_agent',
        summary: 'live restarted attempt',
      },
    })

    resolveInitialHistory(staleSnapshot)
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })
    resolveReloadHistory(staleSnapshot)
    await reload

    let session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.activeGoal).toBeNull()
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'goal_event',
      action: 'cleared',
    }))
    expect(session?.tokenUsage).toEqual({ input_tokens: 500, output_tokens: 80 })
    expect(cliTaskStoreSnapshot.tasks).toContainEqual(expect.objectContaining({
      subject: 'live queued-reload task',
      status: 'in_progress',
    }))
    expect(session?.backgroundAgentTasks?.[staleNotification.taskId]).toMatchObject({
      status: 'running',
      summary: 'live restarted attempt',
    })
    expect(session?.agentTaskNotifications?.[staleNotification.toolUseId]).toBeUndefined()

    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'running',
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(3)
    })
    resolveReconnectHistory(staleSnapshot)
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.activeGoal).toBeNull()
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'goal_event',
      action: 'cleared',
    }))
    expect(session?.tokenUsage).toEqual({ input_tokens: 500, output_tokens: 80 })
    expect(cliTaskStoreSnapshot.tasks).toContainEqual(expect.objectContaining({
      subject: 'live queued-reload task',
      status: 'in_progress',
    }))
    expect(session?.backgroundAgentTasks?.[staleNotification.taskId]).toMatchObject({
      status: 'running',
      summary: 'live restarted attempt',
    })
    expect(session?.agentTaskNotifications?.[staleNotification.toolUseId]).toBeUndefined()
    if (session?.elapsedTimer) clearInterval(session.elapsedTimer)
  })

  it('does not revive a terminal notification removed during a pre-hydration gap', async () => {
    let resolveInitialHistory!: (value: {
      messages: MessageEntry[]
      taskNotifications: AgentTaskNotification[]
    }) => void
    let resolveReconnectHistory!: (value: {
      messages: MessageEntry[]
      taskNotifications: AgentTaskNotification[]
    }) => void
    const staleNotification: AgentTaskNotification = {
      taskId: 'pre-gap-restarted-task',
      toolUseId: 'pre-gap-restarted-tool',
      workflowRunId: 'pre-gap-restarted-workflow',
      status: 'completed',
      summary: 'stale completed attempt',
    }
    vi.mocked(sessionsApi.getFullHistory)
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveInitialHistory = resolve
      }))
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveReconnectHistory = resolve
      }))

    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          backgroundAgentTasks: {
            [staleNotification.taskId]: {
              ...staleNotification,
              taskType: 'local_agent',
              startedAt: 1,
              updatedAt: 2,
            },
          },
          agentTaskNotifications: {
            [staleNotification.toolUseId]: staleNotification,
          },
        },
      },
    }))
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)
    onConnectionState?.('connected')
    onConnectionState?.('reconnecting')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_started',
      data: {
        task_id: staleNotification.taskId,
        tool_use_id: staleNotification.toolUseId,
        workflow_run_id: staleNotification.workflowRunId,
        task_type: 'local_agent',
        summary: 'live restarted attempt',
      },
    })

    resolveInitialHistory({ messages: [], taskNotifications: [staleNotification] })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    let session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.backgroundAgentTasks?.[staleNotification.taskId]).toMatchObject({
      status: 'running',
      summary: 'live restarted attempt',
    })
    expect(session?.agentTaskNotifications?.[staleNotification.toolUseId]).toBeUndefined()

    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'running',
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })
    resolveReconnectHistory({ messages: [], taskNotifications: [staleNotification] })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.backgroundAgentTasks?.[staleNotification.taskId]).toMatchObject({
      status: 'running',
      summary: 'live restarted attempt',
    })
    expect(session?.agentTaskNotifications?.[staleNotification.toolUseId]).toBeUndefined()
    if (session?.elapsedTimer) clearInterval(session.elapsedTimer)
  })

  it('does not reopen a task completed during a pre-hydration gap', async () => {
    let resolveInitialHistory!: (value: { messages: MessageEntry[] }) => void
    let resolveReconnectHistory!: (value: { messages: MessageEntry[] }) => void
    const staleRunningHistory: MessageEntry[] = [
      {
        id: 'pre-gap-stale-shell-use',
        type: 'assistant',
        timestamp: '2026-09-02T00:00:00.000Z',
        content: [{
          type: 'tool_use',
          id: 'pre-gap-shell-tool',
          name: 'Bash',
          input: { command: 'sleep 10', run_in_background: true },
        }],
      },
      {
        id: 'pre-gap-stale-shell-result',
        type: 'tool_result',
        timestamp: '2026-09-02T00:00:01.000Z',
        content: [{
          type: 'tool_result',
          tool_use_id: 'pre-gap-shell-tool',
          content: 'Command running in background with ID: pre-gap-shell-task',
        }],
      },
    ]
    vi.mocked(sessionsApi.getFullHistory)
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveInitialHistory = resolve
      }))
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveReconnectHistory = resolve
      }))

    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          backgroundAgentTasks: {
            'pre-gap-shell-task': {
              taskId: 'pre-gap-shell-task',
              toolUseId: 'pre-gap-shell-tool',
              status: 'running',
              taskType: 'local_bash',
              description: 'sleep 10',
              startedAt: 1,
              updatedAt: 2,
            },
          },
        },
      },
    }))
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)
    onConnectionState?.('connected')
    onConnectionState?.('reconnecting')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_notification',
      data: {
        task_id: 'pre-gap-shell-task',
        tool_use_id: 'pre-gap-shell-tool',
        task_type: 'local_bash',
        status: 'completed',
        summary: 'live shell completion',
      },
    })

    resolveInitialHistory({ messages: staleRunningHistory })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    let session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.backgroundAgentTasks?.['pre-gap-shell-task']).toMatchObject({
      status: 'completed',
      summary: 'live shell completion',
    })

    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'running',
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })
    resolveReconnectHistory({ messages: staleRunningHistory })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.backgroundAgentTasks?.['pre-gap-shell-task']).toMatchObject({
      status: 'completed',
      summary: 'live shell completion',
    })
    if (session?.elapsedTimer) clearInterval(session.elapsedTimer)
  })

  it('keeps post-gap goal token and Todo mutations across both pre-hydration loads', async () => {
    let resolveInitialHistory!: (value: { messages: MessageEntry[] }) => void
    let resolveReconnectHistory!: (value: { messages: MessageEntry[] }) => void
    const staleTodos = [{ content: 'stale durable task', status: 'pending' }]
    const liveTodos = [{ content: 'keep the live task', status: 'in_progress' }]
    const staleHistory: { messages: MessageEntry[] } = {
      messages: [
        {
          id: 'stale-pre-hydration-goal',
          type: 'system',
          timestamp: '2026-09-02T00:00:00.000Z',
          content: '<local-command-stdout>Goal set: stale durable goal</local-command-stdout>',
        },
        {
          id: 'stale-pre-hydration-state',
          type: 'assistant',
          timestamp: '2026-09-02T00:00:01.000Z',
          usage: { input_tokens: 10, output_tokens: 2 },
          content: [{
            type: 'tool_use',
            id: 'pre-hydration-live-todo',
            name: 'TodoWrite',
            input: { todos: staleTodos },
          }],
        },
      ],
    }
    vi.mocked(sessionsApi.getFullHistory)
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveInitialHistory = resolve
      }))
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveReconnectHistory = resolve
      }))
    cliTaskStoreSnapshot.sessionId = TEST_SESSION_ID
    cliTaskStoreSnapshot.tasks = []
    setTasksFromTodosMock.mockImplementation((todos, targetSessionId) => {
      cliTaskStoreSnapshot.sessionId = targetSessionId ?? null
      cliTaskStoreSnapshot.tasks = (
        todos as Array<{ content: string; status: string }>
      ).map((todo, index) => ({
        id: String(index + 1),
        subject: todo.content,
        status: todo.status,
      }))
    })

    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)
    onConnectionState?.('connected')
    onConnectionState?.('reconnecting')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'goal_event',
      message: 'Goal cleared.',
      data: { action: 'cleared', status: 'cleared' },
    })
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          // Production usage events replace the object even for equal values.
          tokenUsage: { input_tokens: 500, output_tokens: 80 },
        },
      },
    }))
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_use_complete',
      toolName: 'TodoWrite',
      toolUseId: 'pre-hydration-live-todo',
      input: { todos: liveTodos },
    })

    resolveInitialHistory(staleHistory)
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'running',
      activeBackgroundTaskIds: [],
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })
    resolveReconnectHistory(staleHistory)
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.activeGoal).toBeNull()
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'goal_event',
      action: 'cleared',
    }))
    expect(session?.tokenUsage).toEqual({ input_tokens: 500, output_tokens: 80 })
    expect(cliTaskStoreSnapshot.tasks).toContainEqual(expect.objectContaining({
      subject: 'keep the live task',
      status: 'in_progress',
    }))
    expect(cliTaskStoreSnapshot.tasks).not.toContainEqual(expect.objectContaining({
      subject: 'stale durable task',
    }))
    if (session?.elapsedTimer) clearInterval(session.elapsedTimer)
  })

  it('lets the sync backfill replace an older pre-hydration request still in flight', async () => {
    let resolveInitialHistory!: (value: { messages: MessageEntry[] }) => void
    let resolveReconnectHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory)
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveInitialHistory = resolve
      }))
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveReconnectHistory = resolve
      }))

    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)
    onConnectionState?.('connected')
    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'running',
      activeBackgroundTaskIds: [],
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })

    resolveInitialHistory({
      messages: [{
        id: 'obsolete-pre-hydration-response',
        type: 'assistant',
        timestamp: '2026-09-02T00:00:00.000Z',
        content: 'obsolete response must not apply',
      }],
    })
    await Promise.resolve()
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('loading')
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).not.toContainEqual(
      expect.objectContaining({ content: 'obsolete response must not apply' }),
    )

    resolveReconnectHistory({
      messages: [{
        id: 'authoritative-pre-hydration-response',
        type: 'assistant',
        timestamp: '2026-09-02T00:00:01.000Z',
        content: 'authoritative response applies',
      }],
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.messages).toContainEqual(expect.objectContaining({
      content: 'authoritative response applies',
    }))
    expect(session?.messages).not.toContainEqual(expect.objectContaining({
      content: 'obsolete response must not apply',
    }))
    if (session?.elapsedTimer) clearInterval(session.elapsedTimer)
  })

  it('keeps a repeated normal reconnect gated until its pending sync arrives', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValue({ messages: [] })
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)
    onConnectionState?.('connected')
    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          streamingText: 'partial from the interrupted reconnect',
          streamingToolInput: '{"stale":true}',
        },
      },
    }))
    onConnectionState?.('reconnecting')

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]).toMatchObject({
      streamingText: '',
      streamingToolInput: '',
    })

    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)

    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'running',
      activeBackgroundTaskIds: [],
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })
    const timer = useChatStore.getState().sessions[TEST_SESSION_ID]?.elapsedTimer
    if (timer) clearInterval(timer)
  })

  it('retries a failed cold REST while the first socket gap is still pending', async () => {
    vi.mocked(sessionsApi.getFullHistory)
      .mockRejectedValueOnce(new Error('initial REST failed'))
      .mockResolvedValueOnce({
        messages: [{
          id: 'durable-after-rest-retry',
          type: 'assistant',
          timestamp: '2026-09-02T00:00:00.000Z',
          content: 'REST retry works before websocket recovery',
        }],
      })
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)
    onConnectionState?.('reconnecting')
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('error')
    })

    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toContainEqual(
      expect.objectContaining({ content: 'REST retry works before websocket recovery' }),
    )
  })

  it('still backfills the socket gap after a pre-hydration REST retry succeeds', async () => {
    let resolveRetryHistory!: (value: { messages: MessageEntry[] }) => void
    let resolveReconnectHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory)
      .mockRejectedValueOnce(new Error('initial REST failed'))
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveRetryHistory = resolve
      }))
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveReconnectHistory = resolve
      }))

    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)
    onConnectionState?.('reconnecting')
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('error')
    })

    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })
    resolveRetryHistory({
      messages: [{
        id: 'durable-after-pre-hydration-retry',
        type: 'assistant',
        timestamp: '2026-09-02T00:00:00.000Z',
        content: 'retry response remains useful',
      }],
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'running',
      activeBackgroundTaskIds: [],
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(3)
    })
    resolveReconnectHistory({
      messages: [{
        id: 'durable-after-recovered-socket-gap',
        type: 'assistant',
        timestamp: '2026-09-02T00:00:01.000Z',
        content: 'sync backfill still runs after retry',
      }],
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toContainEqual(
      expect.objectContaining({ content: 'sync backfill still runs after retry' }),
    )
    const timer = useChatStore.getState().sessions[TEST_SESSION_ID]?.elapsedTimer
    if (timer) clearInterval(timer)
  })

  it('starts cold REST when a minimal client is promoted during its first socket gap', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [{
        id: 'durable-after-minimal-gap-promotion',
        type: 'assistant',
        timestamp: '2026-09-02T00:00:00.000Z',
        content: 'minimal client promoted before websocket recovery',
      }],
    })
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
      minimalBootstrap: true,
    })
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)
    onConnectionState?.('reconnecting')
    expect(sessionsApi.getFullHistory).not.toHaveBeenCalled()

    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toContainEqual(
      expect.objectContaining({
        content: 'minimal client promoted before websocket recovery',
      }),
    )
  })

  it('resets reconnect snapshot readiness until a fresh authoritative snapshot arrives', () => {
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)
    expect(onConnectionState).toBeTypeOf('function')
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]).toMatchObject({
      connectionState: 'connecting',
      connectionSnapshotReady: false,
    })

    onConnectionState?.('connected')
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]).toMatchObject({
      connectionState: 'connected',
      connectionSnapshotReady: false,
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'permission_requests_snapshot',
      toolRequestIds: [],
      computerUseRequestIds: [],
      turnActive: false,
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.connectionSnapshotReady).toBe(true)

    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          stoppingBackgroundTaskIds: { 'agent-task-before-reconnect': true },
        },
      },
    }))

    onConnectionState?.('reconnecting')
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]).toMatchObject({
      connectionState: 'reconnecting',
      connectionSnapshotReady: false,
      stoppingBackgroundTaskIds: {},
    })
    onConnectionState?.('connected')
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]).toMatchObject({
      connectionState: 'connected',
      connectionSnapshotReady: false,
    })
  })

  it('losslessly backfills history after automatic reconnect while task progress continues', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory)
      .mockResolvedValueOnce({ messages: [] })
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveHistory = resolve
      }))
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)
    expect(onConnectionState).toBeTypeOf('function')
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          connectionState: 'connected',
          historyStatus: 'ready',
          historyHydrated: true,
          messages: [{
            id: 'cached-before-reconnect',
            type: 'assistant_text',
            content: 'cached before reconnect',
            transcriptMessageId: 'cached-before-reconnect',
            timestamp: 1,
          }, {
            id: 'current-user-before-reconnect',
            type: 'user_text',
            content: 'current prompt not durable yet',
            timestamp: 2,
          }],
        },
      },
    }))

    onConnectionState?.('reconnecting')
    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'running',
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_progress',
      data: {
        task_id: 'running-task-after-reconnect',
        tool_use_id: 'running-tool-after-reconnect',
        summary: 'still running after reconnect',
      },
    })
    resolveHistory({
      messages: [{
        id: 'persisted-while-websocket-offline',
        type: 'assistant',
        timestamp: '2026-09-02T00:00:00.000Z',
        content: 'persisted while websocket was offline',
      }],
    })

    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toContainEqual(
      expect.objectContaining({
        type: 'assistant_text',
        content: 'persisted while websocket was offline',
      }),
    )
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toContainEqual(
      expect.objectContaining({
        type: 'user_text',
        content: 'current prompt not durable yet',
      }),
    )
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toContainEqual(
      expect.objectContaining({
        type: 'assistant_text',
        content: 'cached before reconnect',
      }),
    )
    const timer = useChatStore.getState().sessions[TEST_SESSION_ID]?.elapsedTimer
    if (timer) clearInterval(timer)
  })

  it('accepts an explicit durable goal clear during a running reconnect', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory)
      .mockResolvedValueOnce({ messages: [] })
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveHistory = resolve
      }))
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          connectionState: 'connected',
          chatState: 'thinking',
          historyHydrated: true,
          messages: [{
            id: 'cached-old-goal-row',
            type: 'goal_event',
            action: 'created',
            status: 'active',
            objective: 'old goal',
            timestamp: 1,
          }],
          activeGoal: {
            action: 'created',
            status: 'active',
            objective: 'old goal',
            updatedAt: 1,
          },
          activeGoalRevision: 5,
        },
      },
    }))
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)

    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'running',
      activeBackgroundTaskIds: [],
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })
    resolveHistory({
      messages: [{
        id: 'durable-old-goal-created',
        type: 'system',
        timestamp: '2026-09-02T00:00:00.000Z',
        content: '<local-command-stdout>Goal set: old goal</local-command-stdout>',
      }, {
        id: 'durable-old-goal-cleared',
        type: 'system',
        timestamp: '2026-09-02T00:00:01.000Z',
        content: '<local-command-stdout>Goal cleared.</local-command-stdout>',
      }],
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.activeGoal).toBeNull()
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'goal_event',
      action: 'cleared',
    }))
    expect(session?.messages).not.toContainEqual(expect.objectContaining({
      id: 'cached-old-goal-row',
    }))
    if (session?.elapsedTimer) clearInterval(session.elapsedTimer)
  })

  it('preserves the cached goal during a running reconnect with no durable goal evidence', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory)
      .mockResolvedValueOnce({ messages: [] })
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveHistory = resolve
      }))
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          connectionState: 'connected',
          chatState: 'thinking',
          historyHydrated: true,
          messages: [],
          activeGoal: {
            action: 'created',
            status: 'active',
            objective: 'cached goal without durable evidence',
            updatedAt: 1,
          },
          activeGoalRevision: 5,
        },
      },
    }))
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)

    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'running',
      activeBackgroundTaskIds: [],
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })
    resolveHistory({
      messages: [{
        id: 'durable-without-goal-state',
        type: 'assistant',
        timestamp: '2026-09-02T00:00:00.000Z',
        content: 'ordinary durable transcript',
      }],
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.activeGoal).toMatchObject({
      action: 'created',
      objective: 'cached goal without durable evidence',
    })
    const timer = useChatStore.getState().sessions[TEST_SESSION_ID]?.elapsedTimer
    if (timer) clearInterval(timer)
  })

  it('preserves live goal token and Todo mutations received before a running reconnect snapshot', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    const staleTodos = [{ content: 'stale REST todo', status: 'pending' }]
    vi.mocked(sessionsApi.getFullHistory)
      .mockResolvedValueOnce({ messages: [] })
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveHistory = resolve
      }))
    cliTaskStoreSnapshot.sessionId = TEST_SESSION_ID
    cliTaskStoreSnapshot.tasks = [{
      id: 'before-reconnect',
      subject: 'before reconnect',
      status: 'in_progress',
    }]
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          connectionState: 'connected',
          chatState: 'thinking',
          historyHydrated: true,
          activeGoal: {
            action: 'created',
            status: 'active',
            objective: 'stale reconnect goal',
            updatedAt: 1,
          },
          tokenUsage: { input_tokens: 500, output_tokens: 80 },
        },
      },
    }))
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)

    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'goal_event',
      message: 'Goal cleared.',
      data: { action: 'cleared', status: 'cleared' },
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 500, output_tokens: 80 },
    })
    cliTaskStoreSnapshot.tasks = [{
      id: 'live-before-sync',
      subject: 'live Todo before sync',
      status: 'in_progress',
    }]
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'running',
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })
    resolveHistory({
      messages: [
        {
          id: 'stale-goal-before-running-sync',
          type: 'system',
          timestamp: '2026-09-02T00:00:00.000Z',
          content: '<local-command-stdout>Goal set: stale reconnect goal</local-command-stdout>',
        },
        {
          id: 'stale-state-before-running-sync',
          type: 'assistant',
          timestamp: '2026-09-02T00:00:01.000Z',
          usage: { input_tokens: 10, output_tokens: 2 },
          content: [{
            type: 'tool_use',
            id: 'stale-todo-before-running-sync',
            name: 'TodoWrite',
            input: { todos: staleTodos },
          }],
        },
      ],
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.activeGoal).toBeNull()
    expect(session?.tokenUsage).toEqual({ input_tokens: 500, output_tokens: 80 })
    expect(setTasksFromTodosMock).not.toHaveBeenCalledWith(staleTodos, TEST_SESSION_ID)
    expect(cliTaskStoreSnapshot.tasks).toEqual([
      expect.objectContaining({ subject: 'live Todo before sync' }),
    ])
    if (session?.elapsedTimer) clearInterval(session.elapsedTimer)
  })

  it('accepts an empty durable transcript after an automatic idle reconnect', async () => {
    vi.mocked(sessionsApi.getFullHistory)
      .mockResolvedValueOnce({ messages: [] })
      .mockResolvedValueOnce({ messages: [] })
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          connectionState: 'connected',
          chatState: 'idle',
          historyHydrated: true,
          tokenUsage: { input_tokens: 500, output_tokens: 80 },
          messages: [{
            id: 'cached-before-offline-clear',
            type: 'assistant_text',
            content: 'cleared while the renderer was offline',
            timestamp: 1,
          }],
        },
      },
    }))
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)

    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })

    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toEqual([])
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.tokenUsage).toEqual({
      input_tokens: 0,
      output_tokens: 0,
    })
  })

  it('clears stale background activity when an idle reconnect confirms an empty transcript', async () => {
    vi.mocked(sessionsApi.getFullHistory)
      .mockResolvedValueOnce({ messages: [] })
      .mockResolvedValueOnce({ messages: [] })
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    const staleTask = {
      taskId: 'stale-background-task',
      toolUseId: 'stale-background-tool',
      status: 'completed' as const,
      summary: 'stale background result',
      startedAt: 1,
      updatedAt: 2,
    }
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          connectionState: 'connected',
          chatState: 'idle',
          historyHydrated: true,
          messages: [{
            id: 'stale-background-message',
            type: 'background_task',
            task: staleTask,
            timestamp: 2,
          }],
          backgroundAgentTasks: { [staleTask.taskId]: staleTask },
          agentTaskNotifications: {
            [staleTask.toolUseId]: {
              taskId: staleTask.taskId,
              toolUseId: staleTask.toolUseId,
              status: 'completed',
              summary: staleTask.summary,
            },
          },
        },
      },
    }))
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)

    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
      activeBackgroundTaskIds: [],
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.messages).toEqual([])
    expect(session?.backgroundAgentTasks).toEqual({})
    expect(session?.agentTaskNotifications).toEqual({})
  })

  it('keeps a cached background task that the reconnect snapshot confirms is active', async () => {
    vi.mocked(sessionsApi.getFullHistory)
      .mockResolvedValueOnce({ messages: [] })
      .mockResolvedValueOnce({ messages: [] })
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    const activeTask = {
      taskId: 'snapshot-active-task',
      toolUseId: 'snapshot-active-tool',
      status: 'running' as const,
      taskType: 'local_agent',
      summary: 'still active after reconnect',
      startedAt: 1,
      updatedAt: 2,
    }
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          connectionState: 'connected',
          chatState: 'idle',
          historyHydrated: true,
          backgroundAgentTasks: { [activeTask.taskId]: activeTask },
        },
      },
    }))
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)

    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
      activeBackgroundTaskIds: [activeTask.taskId],
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    expect(
      useChatStore.getState().sessions[TEST_SESSION_ID]
        ?.backgroundAgentTasks?.[activeTask.taskId],
    ).toMatchObject({ status: 'running', summary: 'still active after reconnect' })
  })

  it('revives a cached terminal task when reconnect sync confirms it is active', async () => {
    const staleNotification = {
      taskId: 'snapshot-restarted-task',
      toolUseId: 'snapshot-restarted-tool',
      status: 'failed' as const,
      summary: 'old lifecycle failed',
      result: 'old terminal result',
      outputFile: '/tmp/old-output.txt',
      usage: { totalTokens: 123, toolUses: 4, durationMs: 5000 },
    }
    vi.mocked(sessionsApi.getFullHistory)
      .mockResolvedValueOnce({ messages: [] })
      .mockResolvedValueOnce({ messages: [], taskNotifications: [staleNotification] })
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          connectionState: 'connected',
          chatState: 'idle',
          historyHydrated: true,
          backgroundAgentTasks: {
            'snapshot-restarted-task': {
              taskId: 'snapshot-restarted-task',
              toolUseId: 'snapshot-restarted-tool',
              status: 'failed',
              description: 'review the reconnect path',
              taskType: 'local_agent',
              prompt: 'inspect the store',
              summary: 'old lifecycle failed',
              result: 'old terminal result',
              lastToolName: 'Read',
              outputFile: '/tmp/old-output.txt',
              usage: { totalTokens: 123, toolUses: 4, durationMs: 5000 },
              startedAt: 1,
              updatedAt: 2,
            },
          },
          agentTaskNotifications: {
            'snapshot-restarted-tool': staleNotification,
          },
        },
      },
    }))
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)

    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
      activeBackgroundTaskIds: ['snapshot-restarted-task'],
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    const restarted = session?.backgroundAgentTasks?.['snapshot-restarted-task']
    expect(restarted).toMatchObject({
      status: 'running',
      description: 'review the reconnect path',
      taskType: 'local_agent',
      prompt: 'inspect the store',
    })
    expect(restarted?.startedAt).toBeGreaterThan(2)
    expect(restarted?.summary).toBeUndefined()
    expect(restarted?.result).toBeUndefined()
    expect(restarted?.lastToolName).toBeUndefined()
    expect(restarted?.outputFile).toBeUndefined()
    expect(restarted?.usage).toBeUndefined()
    expect(session?.agentTaskNotifications?.['snapshot-restarted-tool']).toBeUndefined()
    expect(session?.messages.find((message) =>
      message.type === 'background_task' &&
      message.task.taskId === 'snapshot-restarted-task')).toBeUndefined()
  })

  it('does not let stale REST mark a snapshot-inactive background task running again', async () => {
    vi.mocked(sessionsApi.getFullHistory)
      .mockResolvedValueOnce({ messages: [] })
      .mockResolvedValueOnce({
        messages: [
          {
            id: 'stale-running-shell-use',
            type: 'assistant',
            timestamp: '2026-09-02T00:00:00.000Z',
            content: [{
              type: 'tool_use',
              id: 'stale-running-shell-tool',
              name: 'Bash',
              input: { command: 'sleep 10', run_in_background: true },
            }],
          },
          {
            id: 'stale-running-shell-result',
            type: 'tool_result',
            timestamp: '2026-09-02T00:00:01.000Z',
            content: [{
              type: 'tool_result',
              tool_use_id: 'stale-running-shell-tool',
              content: 'Command running in background with ID: stale-running-shell-task',
            }],
          },
        ],
      })
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          connectionState: 'connected',
          chatState: 'idle',
          historyHydrated: true,
          backgroundAgentTasks: {
            'stale-running-shell-task': {
              taskId: 'stale-running-shell-task',
              toolUseId: 'stale-running-shell-tool',
              status: 'running',
              taskType: 'shell',
              summary: 'cached running shell',
              startedAt: 1,
              updatedAt: 2,
            },
          },
        },
      },
    }))
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)

    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
      activeBackgroundTaskIds: [],
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    expect(
      useChatStore.getState().sessions[TEST_SESSION_ID]
        ?.backgroundAgentTasks?.['stale-running-shell-task']?.status,
    ).toBe('completed')
  })

  it('keeps an inactive background task settled during a running reconnect backfill', async () => {
    vi.mocked(sessionsApi.getFullHistory)
      .mockResolvedValueOnce({ messages: [] })
      .mockResolvedValueOnce({
        messages: [
          {
            id: 'running-reconnect-stale-shell-use',
            type: 'assistant',
            timestamp: '2026-09-02T00:00:00.000Z',
            content: [{
              type: 'tool_use',
              id: 'running-reconnect-stale-shell-tool',
              name: 'Bash',
              input: { command: 'sleep 10', run_in_background: true },
            }],
          },
          {
            id: 'running-reconnect-stale-shell-result',
            type: 'tool_result',
            timestamp: '2026-09-02T00:00:01.000Z',
            content: [{
              type: 'tool_result',
              tool_use_id: 'running-reconnect-stale-shell-tool',
              content: 'Command running in background with ID: running-reconnect-stale-shell-task',
            }],
          },
        ],
      })
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          connectionState: 'connected',
          chatState: 'thinking',
          historyHydrated: true,
          backgroundAgentTasks: {
            'running-reconnect-stale-shell-task': {
              taskId: 'running-reconnect-stale-shell-task',
              toolUseId: 'running-reconnect-stale-shell-tool',
              status: 'running',
              taskType: 'shell',
              summary: 'cached running shell',
              startedAt: 1,
              updatedAt: 2,
            },
          },
        },
      },
    }))
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)

    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'running',
      activeBackgroundTaskIds: [],
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(
      session?.backgroundAgentTasks?.['running-reconnect-stale-shell-task']?.status,
    ).toBe('completed')
    if (session?.elapsedTimer) clearInterval(session.elapsedTimer)
  })

  it('keeps only post-boundary background activity during an empty terminal backfill', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory)
      .mockResolvedValueOnce({ messages: [] })
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveHistory = resolve
      }))
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    const staleTask = {
      taskId: 'stale-before-live-progress',
      toolUseId: 'stale-tool-before-live-progress',
      status: 'completed' as const,
      summary: 'stale task A',
      startedAt: 1,
      updatedAt: 2,
    }
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          connectionState: 'connected',
          chatState: 'idle',
          historyHydrated: true,
          backgroundAgentTasks: { [staleTask.taskId]: staleTask },
          agentTaskNotifications: {
            [staleTask.toolUseId]: {
              taskId: staleTask.taskId,
              toolUseId: staleTask.toolUseId,
              status: 'completed',
              summary: staleTask.summary,
            },
          },
        },
      },
    }))
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)

    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_progress',
      data: {
        task_id: 'live-task-after-boundary',
        tool_use_id: 'live-tool-after-boundary',
        summary: 'live task B after boundary',
      },
    })
    resolveHistory({ messages: [] })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    const tasks = useChatStore.getState().sessions[TEST_SESSION_ID]?.backgroundAgentTasks
    expect(tasks?.[staleTask.taskId]).toBeUndefined()
    expect(tasks?.['live-task-after-boundary']).toMatchObject({
      status: 'running',
      summary: 'live task B after boundary',
    })
  })

  it('does not revive a stale terminal notification for a restarted live task', async () => {
    const staleNotification = {
      taskId: 'restarted-task',
      toolUseId: 'restarted-tool',
      status: 'completed' as const,
      summary: 'old lifecycle completed',
    }
    vi.mocked(sessionsApi.getFullHistory)
      .mockResolvedValueOnce({ messages: [] })
      .mockResolvedValueOnce({ messages: [], taskNotifications: [staleNotification] })
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          connectionState: 'connected',
          chatState: 'idle',
          historyHydrated: true,
          backgroundAgentTasks: {
            'restarted-task': {
              taskId: 'restarted-task',
              toolUseId: 'restarted-tool',
              status: 'completed',
              taskType: 'local_agent',
              summary: 'old lifecycle completed',
              startedAt: 1,
              updatedAt: 2,
            },
          },
          agentTaskNotifications: { 'restarted-tool': staleNotification },
        },
      },
    }))
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)

    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_started',
      data: {
        task_id: 'restarted-task',
        tool_use_id: 'restarted-tool',
        summary: 'new lifecycle running',
      },
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
      activeBackgroundTaskIds: ['restarted-task'],
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.backgroundAgentTasks?.['restarted-task']).toMatchObject({
      status: 'running',
      summary: 'new lifecycle running',
    })
    expect(session?.agentTaskNotifications?.['restarted-tool']).toBeUndefined()
  })

  it('waits for the reconnect snapshot before reconciling a completed turn', async () => {
    vi.mocked(sessionsApi.getFullHistory)
      .mockResolvedValueOnce({ messages: [] })
      .mockResolvedValueOnce({ messages: [] })
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)
    // This case exercises a real automatic reconnect after the socket has
    // opened once, rather than an initial connecting -> reconnecting failure.
    onConnectionState?.('connected')
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          chatState: 'thinking',
          replaceHistoryOnCompletion: true,
        },
      },
    }))

    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 1 },
    })

    expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.awaitingReconnectSync).toBe(true)

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
  })

  it('keeps user and error rows received between reconnect and sync_state', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory)
      .mockResolvedValueOnce({ messages: [] })
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveHistory = resolve
      }))
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          connectionState: 'connected',
          chatState: 'idle',
          messages: [{
            id: 'stale-before-reconnect',
            type: 'assistant_text',
            content: 'stale cached row before reconnect',
            timestamp: 1,
          }],
          streamingText: 'stale buffer before reconnect',
          historyHydrated: true,
        },
      },
    }))
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)

    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().sendMessage(TEST_SESSION_ID, '/clear foo')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'error',
      code: 'INVALID_COMMAND',
      message: 'Usage: /clear',
    })
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          messages: [
            ...state.sessions[TEST_SESSION_ID]!.messages,
            {
              id: 'pre-sync-assistant-transient',
              type: 'assistant_text',
              content: 'pre-sync assistant transient',
              timestamp: 2,
            },
            {
              id: 'pre-sync-thinking-transient',
              type: 'thinking',
              content: 'pre-sync thinking transient',
              timestamp: 3,
            },
            {
              id: 'pre-sync-tool-transient',
              type: 'tool_use',
              toolName: 'Read',
              toolUseId: 'pre-sync-tool-transient',
              input: {},
              isPending: true,
              timestamp: 4,
            },
          ],
        },
      },
    }))
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })
    resolveHistory({ messages: [] })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    const messages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages ?? []
    expect(messages).toContainEqual(expect.objectContaining({
      type: 'user_text',
      content: '/clear foo',
    }))
    expect(messages).toContainEqual(expect.objectContaining({
      type: 'error',
      message: 'Usage: /clear',
    }))
    expect(messages).not.toContainEqual(expect.objectContaining({
      content: 'stale buffer before reconnect',
    }))
    expect(messages).not.toContainEqual(expect.objectContaining({
      content: 'stale cached row before reconnect',
    }))
    expect(messages).not.toContainEqual(expect.objectContaining({
      id: 'pre-sync-assistant-transient',
    }))
    expect(messages).not.toContainEqual(expect.objectContaining({
      id: 'pre-sync-thinking-transient',
    }))
    expect(messages).not.toContainEqual(expect.objectContaining({
      id: 'pre-sync-tool-transient',
    }))
  })

  it('authoritatively reconciles a terminal automatic reconnect while SubAgent progress continues', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory)
      .mockResolvedValueOnce({ messages: [] })
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveHistory = resolve
      }))
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          connectionState: 'connected',
          chatState: 'thinking',
          streamingText: 'stale partial from before the disconnect',
          streamAttemptStartIndex: 1,
          historyStatus: 'ready',
          historyHydrated: true,
          messages: [
            {
              id: 'live-user-before-idle-reconnect',
              type: 'user_text',
              content: 'finish the foreground turn',
              timestamp: 1,
            },
            {
              id: 'stale-thinking-before-idle-reconnect',
              type: 'thinking',
              content: 'stale thought from before the disconnect',
              timestamp: 2,
            },
            {
              id: 'stale-tool-before-idle-reconnect',
              type: 'tool_use',
              toolName: 'Read',
              toolUseId: 'foreground-tool-during-reconnect',
              input: {},
              isPending: true,
              timestamp: 3,
            },
          ],
          activeThinkingId: 'stale-thinking-before-idle-reconnect',
          activeToolUseId: 'foreground-tool-during-reconnect',
          activeToolName: 'Read',
          backgroundAgentTasks: {
            'agent-tool-idle-reconnect': {
              taskId: 'agent-task-idle-reconnect',
              toolUseId: 'agent-tool-idle-reconnect',
              status: 'running',
              taskType: 'local_agent',
              description: 'Continue reviewing while the socket reconnects',
              startedAt: 1,
              updatedAt: 1,
            },
          },
        },
      },
    }))

    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'permission_requests_snapshot', toolRequestIds: [], computerUseRequestIds: [], turnActive: false,
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
      activeBackgroundTaskIds: ['agent-task-idle-reconnect'],
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_progress',
      data: {
        task_id: 'agent-task-idle-reconnect',
        tool_use_id: 'agent-tool-idle-reconnect',
        summary: 'still working after the reconnect',
      },
    })
    resolveHistory({
      messages: [
        {
          id: 'persisted-during-idle-reconnect',
          type: 'assistant',
          timestamp: '2026-09-02T00:00:00.000Z',
          content: [
            {
              type: 'tool_use',
              id: 'foreground-tool-during-reconnect',
              name: 'Read',
              input: { file_path: 'README.md' },
            },
            { type: 'text', text: 'persisted while the idle foreground was offline' },
          ],
        },
        {
          id: 'persisted-tool-result-during-idle-reconnect',
          type: 'user',
          timestamp: '2026-09-02T00:00:01.000Z',
          content: [{
            type: 'tool_result',
            tool_use_id: 'foreground-tool-during-reconnect',
            content: 'durable read result',
            is_error: false,
          }],
        },
      ],
    })

    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    const messages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages ?? []
    expect(useChatStore.getState().unreadCompletions.get(TEST_SESSION_ID)).toMatchObject({
      transcriptId: 'persisted-during-idle-reconnect',
    })
    expect(messages).toContainEqual(
      expect.objectContaining({
        type: 'assistant_text',
        content: 'persisted while the idle foreground was offline',
      }),
    )
    expect(messages).not.toContainEqual(expect.objectContaining({
      content: 'stale partial from before the disconnect',
    }))
    expect(messages).not.toContainEqual(expect.objectContaining({
      id: 'stale-thinking-before-idle-reconnect',
    }))
    const restoredTool = messages.find((message) =>
      message.type === 'tool_use' &&
      message.toolUseId === 'foreground-tool-during-reconnect')
    expect(restoredTool).toMatchObject({
      type: 'tool_use',
      toolName: 'Read',
      input: { file_path: 'README.md' },
    })
    expect(restoredTool?.type === 'tool_use' ? restoredTool.isPending : true).not.toBe(true)
    expect(restoredTool).not.toMatchObject({
      status: 'stopped',
    })
    expect(messages).toContainEqual(expect.objectContaining({
      type: 'tool_result',
      toolUseId: 'foreground-tool-during-reconnect',
      content: 'durable read result',
      isError: false,
    }))
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]).toMatchObject({
      historyStatus: 'ready',
      historyHydrated: true,
      backgroundAgentTasks: {
        'agent-task-idle-reconnect': expect.objectContaining({
          status: 'running',
          summary: 'still working after the reconnect',
        }),
      },
    })
  })

  it('keeps a new foreground turn started during terminal reconnect backfill', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory)
      .mockResolvedValueOnce({ messages: [] })
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveHistory = resolve
      }))
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          connectionState: 'connected',
          chatState: 'thinking',
          streamingText: 'stale foreground partial',
          historyStatus: 'ready',
          historyHydrated: true,
        },
      },
    }))

    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })

    useChatStore.getState().sendMessage(TEST_SESSION_ID, 'new turn after reconnect')
    resolveHistory({
      messages: [{
        id: 'old-durable-reconnect-answer',
        type: 'assistant',
        timestamp: '2026-09-02T00:00:00.000Z',
        content: 'old durable reconnect answer',
      }],
    })

    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.chatState).toBe('thinking')
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'assistant_text',
      content: 'old durable reconnect answer',
    }))
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'user_text',
      content: 'new turn after reconnect',
    }))
    expect(session?.messages).not.toContainEqual(expect.objectContaining({
      content: 'stale foreground partial',
    }))
    if (session?.elapsedTimer) clearInterval(session.elapsedTimer)
  })

  it('reuses the original terminal reconnect boundary after a failed request', async () => {
    vi.mocked(sessionsApi.getFullHistory)
      .mockRejectedValueOnce(new Error('temporary history failure'))
      .mockResolvedValueOnce({
        messages: [
          {
            id: 'stale-goal-after-terminal-retry',
            type: 'system',
            timestamp: '2026-09-02T00:00:00.000Z',
            content: '<local-command-stdout>Goal set: stale retry goal</local-command-stdout>',
          },
          {
            id: 'durable-after-terminal-retry',
            type: 'assistant',
            timestamp: '2026-09-02T00:00:01.000Z',
            usage: { input_tokens: 10, output_tokens: 2 },
            content: [
              { type: 'text', text: 'durable after terminal retry' },
              {
                type: 'tool_use',
                id: 'stale-retry-todos',
                name: 'TodoWrite',
                input: { todos: [{ content: 'stale retry task', status: 'pending' }] },
              },
            ],
          },
        ],
      })
    cliTaskStoreSnapshot.sessionId = TEST_SESSION_ID
    cliTaskStoreSnapshot.tasks = []
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [{
            id: 'stale-terminal-baseline',
            type: 'assistant_text',
            content: 'stale terminal baseline',
            timestamp: 1,
          }],
          chatState: 'idle',
        }),
      },
    })

    await useChatStore.getState().loadHistory(TEST_SESSION_ID, {
      mode: 'terminal-reconnect',
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('error')

    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          messages: [
            ...state.sessions[TEST_SESSION_ID]!.messages,
            {
              id: 'new-user-after-terminal-failure',
              type: 'user_text',
              content: 'keep me across the retry',
              timestamp: 2,
            },
          ],
          chatState: 'thinking',
          activeGoal: null,
          activeGoalRevision: (state.sessions[TEST_SESSION_ID]!.activeGoalRevision ?? 0) + 1,
          tokenUsage: { input_tokens: 900, output_tokens: 90 },
        },
      },
    }))
    cliTaskStoreSnapshot.tasks = [{
      id: 'live-after-failure',
      subject: 'live task after terminal failure',
      status: 'in_progress',
    }]

    await useChatStore.getState().loadHistory(TEST_SESSION_ID)

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'assistant_text',
      content: 'durable after terminal retry',
    }))
    expect(session?.messages).toContainEqual(expect.objectContaining({
      id: 'new-user-after-terminal-failure',
      content: 'keep me across the retry',
    }))
    expect(session?.messages).not.toContainEqual(expect.objectContaining({
      id: 'stale-terminal-baseline',
    }))
    expect(session?.chatState).toBe('thinking')
    expect(session?.activeGoal).toBeNull()
    expect(session?.tokenUsage).toEqual({ input_tokens: 900, output_tokens: 90 })
    expect(setTasksFromTodosMock).not.toHaveBeenCalled()
  })

  it('carries an unresolved terminal boundary into a later running reconnect', async () => {
    vi.mocked(sessionsApi.getFullHistory)
      .mockResolvedValueOnce({ messages: [] })
      .mockRejectedValueOnce(new Error('first terminal backfill failed'))
      .mockResolvedValueOnce({
        messages: [
          {
            id: 'stale-goal-on-second-reconnect',
            type: 'system',
            timestamp: '2026-09-02T00:00:00.000Z',
            content: '<local-command-stdout>Goal set: stale second reconnect goal</local-command-stdout>',
          },
          {
            id: 'durable-on-second-reconnect',
            type: 'assistant',
            timestamp: '2026-09-02T00:00:01.000Z',
            usage: { input_tokens: 10, output_tokens: 2 },
            content: [
              { type: 'text', text: 'durable on second reconnect' },
              {
                type: 'tool_use',
                id: 'live-tool-before-second-reconnect',
                name: 'Read',
                input: { file_path: 'README.md' },
              },
            ],
          },
          {
            id: 'durable-result-on-second-reconnect',
            type: 'user',
            timestamp: '2026-09-02T00:00:02.000Z',
            content: [{
              type: 'tool_result',
              tool_use_id: 'live-tool-before-second-reconnect',
              content: 'durable result after second reconnect',
              is_error: false,
            }],
          },
        ],
      })
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          connectionState: 'connected',
          chatState: 'thinking',
          messages: [
            {
              id: 'stale-thinking-before-failed-terminal-backfill',
              type: 'thinking',
              content: 'stale thought before failed terminal backfill',
              timestamp: 1,
            },
            {
              id: 'stale-tool-before-failed-terminal-backfill',
              type: 'tool_use',
              toolName: 'Read',
              toolUseId: 'stale-tool-before-failed-terminal-backfill',
              input: {},
              isPending: true,
              timestamp: 2,
            },
          ],
          streamingText: 'stale before the failed reconnect',
          historyHydrated: true,
          activeGoal: {
            action: 'created',
            status: 'active',
            objective: 'cached goal before reconnect',
            updatedAt: 1,
          },
          tokenUsage: { input_tokens: 100, output_tokens: 20 },
        },
      },
    }))
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)

    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('error')
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'goal_event',
      message: 'Goal cleared.',
      data: { action: 'cleared', status: 'cleared' },
    })
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          tokenUsage: { input_tokens: 900, output_tokens: 90 },
        },
      },
    }))
    useChatStore.getState().sendMessage(
      TEST_SESSION_ID,
      'new turn after the failed terminal backfill',
    )
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          messages: [
            ...state.sessions[TEST_SESSION_ID]!.messages,
            {
              id: 'live-assistant-before-second-reconnect',
              type: 'assistant_text',
              content: 'stale live partial before second reconnect',
              timestamp: 3,
            },
            {
              id: 'live-thinking-before-second-reconnect',
              type: 'thinking',
              content: 'stale live thinking before second reconnect',
              timestamp: 4,
            },
            {
              id: 'live-tool-row-before-second-reconnect',
              type: 'tool_use',
              toolName: 'Read',
              toolUseId: 'live-tool-before-second-reconnect',
              input: {},
              isPending: true,
              timestamp: 5,
            },
          ],
          activeToolUseId: 'live-tool-before-second-reconnect',
          activeToolName: 'Read',
        },
      },
    }))

    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'running',
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(3)
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.activeGoal).toBeNull()
    expect(session?.tokenUsage).toEqual({ input_tokens: 900, output_tokens: 90 })
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'goal_event',
      action: 'cleared',
    }))
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'assistant_text',
      content: 'durable on second reconnect',
    }))
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'user_text',
      content: 'new turn after the failed terminal backfill',
    }))
    expect(session?.messages).not.toContainEqual(expect.objectContaining({
      id: 'stale-thinking-before-failed-terminal-backfill',
    }))
    expect(session?.messages).not.toContainEqual(expect.objectContaining({
      id: 'stale-tool-before-failed-terminal-backfill',
    }))
    expect(session?.messages).not.toContainEqual(expect.objectContaining({
      id: 'live-assistant-before-second-reconnect',
    }))
    expect(session?.messages).not.toContainEqual(expect.objectContaining({
      id: 'live-thinking-before-second-reconnect',
    }))
    const restoredTool = session?.messages.find((message) =>
      message.type === 'tool_use' &&
      message.toolUseId === 'live-tool-before-second-reconnect')
    expect(restoredTool).toMatchObject({
      type: 'tool_use',
      input: { file_path: 'README.md' },
    })
    expect(restoredTool?.type === 'tool_use' ? restoredTool.isPending : true).not.toBe(true)
    expect(restoredTool).not.toMatchObject({ status: 'stopped' })
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'tool_result',
      toolUseId: 'live-tool-before-second-reconnect',
      content: 'durable result after second reconnect',
    }))
    expect(session?.messages).not.toContainEqual(expect.objectContaining({
      content: 'stale before the failed reconnect',
    }))
    expect(session?.chatState).toBe('thinking')
    if (session?.elapsedTimer) clearInterval(session.elapsedTimer)
  })

  it('uses the latest reconnect baseline for a later terminal snapshot', async () => {
    const latestTodos = [{ content: 'latest durable todo', status: 'completed' }]
    vi.mocked(sessionsApi.getFullHistory)
      .mockResolvedValueOnce({ messages: [] })
      .mockRejectedValueOnce(new Error('first terminal backfill failed'))
      .mockResolvedValueOnce({
        messages: [
          {
            id: 'latest-durable-goal',
            type: 'system',
            timestamp: '2026-09-02T00:00:00.000Z',
            content: '<local-command-stdout>Goal set: latest durable goal</local-command-stdout>',
          },
          {
            id: 'latest-durable-state',
            type: 'assistant',
            timestamp: '2026-09-02T00:00:01.000Z',
            usage: { input_tokens: 20, output_tokens: 3 },
            content: [{
              type: 'tool_use',
              id: 'latest-durable-todos',
              name: 'TodoWrite',
              input: { todos: latestTodos },
            }],
          },
        ],
      })
    cliTaskStoreSnapshot.sessionId = TEST_SESSION_ID
    cliTaskStoreSnapshot.tasks = []
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          connectionState: 'connected',
          chatState: 'idle',
          historyHydrated: true,
          tokenUsage: { input_tokens: 1, output_tokens: 1 },
        },
      },
    }))
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)

    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('error')
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'goal_event',
      message: 'Goal set: state from the first reconnect',
      data: {
        action: 'created',
        status: 'active',
        objective: 'state from the first reconnect',
      },
    })
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          tokenUsage: { input_tokens: 500, output_tokens: 80 },
        },
      },
    }))
    cliTaskStoreSnapshot.tasks = [{
      id: 'first-reconnect-todo',
      subject: 'state from the first reconnect',
      status: 'in_progress',
    }]

    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.activeGoal).toMatchObject({
      action: 'created',
      objective: 'latest durable goal',
    })
    expect(session?.tokenUsage).toEqual({ input_tokens: 20, output_tokens: 3 })
    expect(setTasksFromTodosMock).toHaveBeenCalledWith(latestTodos, TEST_SESSION_ID)
    expect(session?.messages).not.toContainEqual(expect.objectContaining({
      type: 'goal_event',
      objective: 'state from the first reconnect',
    }))
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'goal_event',
      objective: 'latest durable goal',
    }))
  })

  it('promotes a failed terminal boundary before a later running reconnect', async () => {
    const durableTodos = [{ content: 'durable after two failures', status: 'completed' }]
    vi.mocked(sessionsApi.getFullHistory)
      .mockResolvedValueOnce({ messages: [] })
      .mockRejectedValueOnce(new Error('first terminal backfill failed'))
      .mockRejectedValueOnce(new Error('second terminal backfill failed'))
      .mockResolvedValueOnce({
        messages: [
          {
            id: 'durable-goal-after-two-failures',
            type: 'system',
            timestamp: '2026-09-02T00:00:00.000Z',
            content: '<local-command-stdout>Goal set: durable after two failures</local-command-stdout>',
          },
          {
            id: 'durable-state-after-two-failures',
            type: 'assistant',
            timestamp: '2026-09-02T00:00:01.000Z',
            usage: { input_tokens: 30, output_tokens: 4 },
            content: [{
              type: 'tool_use',
              id: 'durable-todos-after-two-failures',
              name: 'TodoWrite',
              input: { todos: durableTodos },
            }],
          },
        ],
      })
    cliTaskStoreSnapshot.sessionId = TEST_SESSION_ID
    cliTaskStoreSnapshot.tasks = []
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          connectionState: 'connected',
          chatState: 'idle',
          historyHydrated: true,
          tokenUsage: { input_tokens: 1, output_tokens: 1 },
        },
      },
    }))
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)

    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('error')
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'goal_event',
      message: 'Goal set: state before the second terminal attempt',
      data: {
        action: 'created',
        status: 'active',
        objective: 'state before the second terminal attempt',
      },
    })
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          tokenUsage: { input_tokens: 500, output_tokens: 80 },
        },
      },
    }))
    cliTaskStoreSnapshot.tasks = [{
      id: 'todo-before-second-terminal-attempt',
      subject: 'state before the second terminal attempt',
      status: 'in_progress',
    }]

    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(3)
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('error')
    })

    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'running',
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(4)
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.activeGoal).toMatchObject({
      action: 'created',
      objective: 'durable after two failures',
    })
    expect(session?.tokenUsage).toEqual({ input_tokens: 30, output_tokens: 4 })
    expect(setTasksFromTodosMock).toHaveBeenCalledWith(durableTodos, TEST_SESSION_ID)
    expect(session?.messages).not.toContainEqual(expect.objectContaining({
      type: 'goal_event',
      objective: 'state before the second terminal attempt',
    }))
    if (session?.elapsedTimer) clearInterval(session.elapsedTimer)
  })

  it('preserves a same-id tool completion received during terminal backfill', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory)
      .mockResolvedValueOnce({ messages: [] })
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveHistory = resolve
      }))
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          connectionState: 'connected',
          chatState: 'thinking',
          historyHydrated: true,
          messages: [{
            id: 'baseline-tool-ui',
            type: 'tool_use',
            toolName: 'Read',
            toolUseId: 'tool-1',
            input: {},
            isPending: true,
            timestamp: 1,
          }],
          activeToolUseId: 'tool-1',
          activeToolName: 'Read',
        },
      },
    }))
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)

    onConnectionState?.('reconnecting')
    onConnectionState?.('connected')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
      activeBackgroundTaskIds: [],
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_use_complete',
      toolName: 'Read',
      toolUseId: 'tool-1',
      input: { file_path: 'new.ts' },
    })
    resolveHistory({ messages: [] })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
    })

    const tool = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages.find(
      (message) => message.id === 'baseline-tool-ui',
    )
    expect(tool).toMatchObject({
      type: 'tool_use',
      toolName: 'Read',
      toolUseId: 'tool-1',
      input: { file_path: 'new.ts' },
      isPending: false,
    })
  })

  it('uses terminal REST goal and Todo state when neither changed during backfill', async () => {
    const restoredTodos = [{ content: 'offline task', status: 'completed' }]
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [
        {
          id: 'durable-goal-cleared',
          type: 'system',
          timestamp: '2026-09-02T00:00:00.000Z',
          content: '<local-command-stdout>Goal cleared.</local-command-stdout>',
        },
        {
          id: 'durable-terminal-todos',
          type: 'assistant',
          timestamp: '2026-09-02T00:00:01.000Z',
          content: [{
            type: 'tool_use',
            id: 'terminal-todo-write',
            name: 'TodoWrite',
            input: { todos: restoredTodos },
          }],
        },
      ],
    })
    cliTaskStoreSnapshot.sessionId = TEST_SESSION_ID
    cliTaskStoreSnapshot.tasks = [{
      id: '1',
      subject: 'offline task',
      status: 'in_progress',
    }]
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [{
            id: 'cached-goal-row',
            type: 'goal_event',
            action: 'created',
            status: 'active',
            objective: 'stale cached goal',
            timestamp: 1,
          }],
          chatState: 'idle',
          activeGoal: {
            action: 'created',
            status: 'active',
            objective: 'stale cached goal',
            updatedAt: 1,
          },
          tokenUsage: { input_tokens: 500, output_tokens: 80 },
        }),
      },
    })

    await useChatStore.getState().loadHistory(TEST_SESSION_ID, {
      mode: 'terminal-reconnect',
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.activeGoal).toBeNull()
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.tokenUsage).toEqual({
      input_tokens: 0,
      output_tokens: 0,
    })
    expect(setTasksFromTodosMock).toHaveBeenCalledWith(restoredTodos, TEST_SESSION_ID)
  })

  it('clears stale token usage when terminal REST confirms an empty transcript', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({ messages: [] })
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [{
            id: 'cached-before-offline-clear',
            type: 'assistant_text',
            content: 'cleared while offline',
            timestamp: 1,
          }],
          chatState: 'idle',
          tokenUsage: { input_tokens: 500, output_tokens: 80 },
        }),
      },
    })

    await useChatStore.getState().loadHistory(TEST_SESSION_ID, {
      mode: 'terminal-reconnect',
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toEqual([])
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.tokenUsage).toEqual({
      input_tokens: 0,
      output_tokens: 0,
    })
  })

  it('keeps global SubAgent stop markers visible while the socket reconnects', () => {
    useChatStore.getState().connectToSession(TEST_SESSION_ID, {
      prewarm: false,
      applyRuntimeSelection: false,
    })
    const onConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          stopAllSubagentsRequested: true,
          stoppingBackgroundTaskIds: { 'agent-task-stop-reconnect': true },
        },
      },
    }))

    onConnectionState?.('reconnecting')

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]).toMatchObject({
      connectionState: 'reconnecting',
      stopAllSubagentsRequested: true,
      stoppingBackgroundTaskIds: { 'agent-task-stop-reconnect': true },
    })
  })

  it('does not prewarm team member sessions', () => {
    getMemberBySessionIdMock.mockReturnValue({
      agentId: 'reviewer@test-team',
      role: 'reviewer',
      status: 'running',
    })

    useChatStore.getState().connectToSession(TEST_SESSION_ID)

    expect(sendMock).not.toHaveBeenCalledWith(TEST_SESSION_ID, {
      type: 'prewarm_session',
    })
  })

  it('does not prewarm synthetic app tabs', () => {
    useChatStore.getState().connectToSession('__settings__')

    expect(sendMock).not.toHaveBeenCalledWith('__settings__', {
      type: 'prewarm_session',
    })
  })

  it('retries history loading for an already connected empty session', async () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          connectionState: 'connected',
          chatState: 'idle',
          messages: [],
        }),
      },
    })

    useChatStore.getState().connectToSession(TEST_SESSION_ID)
    await Promise.resolve()

    expect(sessionsApi.getFullHistory).toHaveBeenCalledWith(TEST_SESSION_ID, expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect(sendMock).not.toHaveBeenCalledWith(TEST_SESSION_ID, { type: 'prewarm_session' })
  })

  it('keeps the selected runtime on reconnect after stopping and receiving stale list metadata', () => {
    useChatStore.setState({ sessions: {
      [TEST_SESSION_ID]: makeSession({ chatState: 'streaming' }),
    } })
    const oldMetadata = {
      id: TEST_SESSION_ID, runtimeProviderId: null, runtimeModelId: 'k3[1m]',
    }
    useSessionRuntimeStore.getState().syncFromSessions([oldMetadata as SessionListItem])
    useChatStore.getState().stopGeneration(TEST_SESSION_ID)
    const next = { providerId: null, modelId: 'deepseek-v4-flash' }
    useSessionRuntimeStore.getState().setSelection(TEST_SESSION_ID, next)
    useChatStore.getState().setSessionRuntime(TEST_SESSION_ID, next)
    useSessionRuntimeStore.getState().syncFromSessions([oldMetadata as SessionListItem])
    useChatStore.getState().disconnectSession(TEST_SESSION_ID)
    sendMock.mockClear()
    useChatStore.getState().connectToSession(TEST_SESSION_ID)

    expect(sendMock).toHaveBeenCalledWith(TEST_SESSION_ID, { type: 'set_runtime_config', ...next })
    expect(sendMock).not.toHaveBeenCalledWith(TEST_SESSION_ID, expect.objectContaining({ modelId: 'k3[1m]' }))
  })

  it.each(['before-send', 'after-send', 'after-confirmation'] as const)(
    'keeps the new model when stopping, switching, and sending despite an old response arriving %s',
    (arrival) => {
      useChatStore.setState({ sessions: {
        [TEST_SESSION_ID]: makeSession({ chatState: 'streaming' }),
      } })
      const runtime = useSessionRuntimeStore.getState()
      const oldMetadata = {
        id: TEST_SESSION_ID, runtimeProviderId: 'kimi-fixture', runtimeModelId: 'k3[1m]',
      } as SessionListItem
      runtime.syncFromSessions([oldMetadata])
      sendMock.mockClear()
      useChatStore.getState().stopGeneration(TEST_SESSION_ID)

      const next = { providerId: 'deepseek-fixture', modelId: 'deepseek-v4-flash' }
      runtime.setSelection(TEST_SESSION_ID, next)
      useChatStore.getState().setSessionRuntime(TEST_SESSION_ID, next)
      const pendingList = useSessionRuntimeStore.getState().selections
      const deliverOldResponse = () => runtime.syncFromSessions([oldMetadata], pendingList)
      if (arrival === 'before-send') deliverOldResponse()
      useChatStore.getState().sendMessage(TEST_SESSION_ID, 'Continue with the selected model')
      if (arrival === 'after-send') deliverOldResponse()
      useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
        type: 'runtime_config_applied', ...next,
      })
      if (arrival === 'after-confirmation') deliverOldResponse()

      expect(useSessionRuntimeStore.getState().selections[TEST_SESSION_ID]).toEqual(next)
      expect(sendMock.mock.calls.map(([, message]) => message)).toEqual([
        { type: 'stop_generation' },
        { type: 'set_runtime_config', ...next },
        { type: 'user_message', content: 'Continue with the selected model', attachments: undefined },
      ])
    },
  )

  it('sends explicit runtime overrides over websocket', () => {
    useChatStore.getState().setSessionRuntime(TEST_SESSION_ID, {
      providerId: null,
      modelId: 'claude-opus-4-7',
      effortLevel: 'max',
    })

    expect(sendMock).toHaveBeenCalledWith(TEST_SESSION_ID, {
      type: 'set_runtime_config',
      providerId: null,
      modelId: 'claude-opus-4-7',
      effortLevel: 'max',
    })
  })

  it('bumps context refresh only for the runtime config currently selected', () => {
    useSessionRuntimeStore.getState().setSelection(TEST_SESSION_ID, {
      providerId: 'provider-b',
      modelId: 'model-b',
      effortLevel: 'high',
    })
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ runtimeConfigReadyCount: 0 }),
      },
    })
    const pendingRequest = useSessionRuntimeStore.getState().selections

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'runtime_config_applied',
      providerId: 'provider-a',
      modelId: 'model-a',
      effortLevel: 'high',
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.runtimeConfigReadyCount).toBe(0)

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'runtime_config_applied',
      providerId: 'provider-b',
      modelId: 'model-b',
      effortLevel: 'high',
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.runtimeConfigReadyCount).toBe(1)
    expect(updateSessionRuntimeMock).toHaveBeenCalledWith(TEST_SESSION_ID, {
      providerId: 'provider-b',
      modelId: 'model-b',
      effortLevel: 'high',
    })
    const remote = {
      id: TEST_SESSION_ID, runtimeProviderId: 'provider-a', runtimeModelId: 'model-a', effortLevel: 'high',
    } as SessionListItem
    useSessionRuntimeStore.getState().syncFromSessions([remote], pendingRequest)
    expect(useSessionRuntimeStore.getState().selections[TEST_SESSION_ID]?.modelId).toBe('model-b')
    useSessionRuntimeStore.getState().syncFromSessions([remote], useSessionRuntimeStore.getState().selections)
    expect(useSessionRuntimeStore.getState().selections[TEST_SESSION_ID]?.modelId).toBe('model-a')
  })

  it('adopts a runtime applied by another client when the local choice is settled', () => {
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession({ runtimeConfigReadyCount: 0 }) } })
    useSessionRuntimeStore.getState().syncFromSessions([{
      id: TEST_SESSION_ID, runtimeProviderId: 'desktop-provider', runtimeModelId: 'desktop-model', effortLevel: 'high',
    } as SessionListItem])
    expect(useSessionRuntimeStore.getState().selections[TEST_SESSION_ID]).toMatchObject({
      providerId: 'desktop-provider', modelId: 'desktop-model', effortLevel: 'high',
    })

    // A mobile/CLI switch is broadcast to every connection without requestedConfig.
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'runtime_config_applied',
      providerId: 'mobile-provider',
      modelId: 'mobile-model',
      effortLevel: 'max',
    })

    expect(useSessionRuntimeStore.getState().selections[TEST_SESSION_ID]).toMatchObject({
      providerId: 'mobile-provider', modelId: 'mobile-model', effortLevel: 'max',
    })
    expect(updateSessionRuntimeMock).toHaveBeenCalledWith(TEST_SESSION_ID, {
      providerId: 'mobile-provider', modelId: 'mobile-model', effortLevel: 'max',
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.runtimeConfigReadyCount).toBe(1)
  })

  it('adopts a runtime applied by another client when this window has no local choice', () => {
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession({ runtimeConfigReadyCount: 0 }) } })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'runtime_config_applied', providerId: 'mobile-provider', modelId: 'mobile-model',
    })

    expect(useSessionRuntimeStore.getState().selections[TEST_SESSION_ID]).toMatchObject({
      providerId: 'mobile-provider', modelId: 'mobile-model',
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.runtimeConfigReadyCount).toBe(1)
  })

  it('keeps a pending local runtime choice when another client applies a different one', () => {
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession({ runtimeConfigReadyCount: 0 }) } })
    useSessionRuntimeStore.getState().setSelection(TEST_SESSION_ID, {
      providerId: 'desktop-provider', modelId: 'desktop-model',
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'runtime_config_applied', providerId: 'mobile-provider', modelId: 'mobile-model',
    })

    expect(useSessionRuntimeStore.getState().selections[TEST_SESSION_ID]).toMatchObject({
      providerId: 'desktop-provider', modelId: 'desktop-model',
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.runtimeConfigReadyCount).toBe(0)
  })

  it('accepts a corrected runtime acknowledgement only for the matching restored choice', () => {
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession({ runtimeConfigReadyCount: 0 }) } })
    const requestedConfig = { providerId: 'deleted-provider', modelId: 'old-model', effortLevel: 'max' as const }
    const applied = { providerId: 'replacement', modelId: 'current-model', effortLevel: 'high' as const }
    useSessionRuntimeStore.getState().setSelection(TEST_SESSION_ID, requestedConfig)
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'error', code: 'RUNTIME_CONFIG_INVALID', message: 'Runtime effort selection is invalid.',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'runtime_config_applied', ...applied, requestedConfig,
    })
    expect(useSessionRuntimeStore.getState().selections[TEST_SESSION_ID]).toEqual(applied)
    expect(updateSessionRuntimeMock).toHaveBeenCalledWith(TEST_SESSION_ID, applied)
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.runtimeConfigReadyCount).toBe(1)
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'RUNTIME_CONFIG_INVALID' }),
    ]))

    const newChoice = { providerId: 'another-provider', modelId: 'my-selection' }
    useSessionRuntimeStore.getState().setSelection(TEST_SESSION_ID, newChoice)
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'runtime_config_applied', ...applied, requestedConfig,
    })
    expect(useSessionRuntimeStore.getState().selections[TEST_SESSION_ID]).toEqual(newChoice)
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.runtimeConfigReadyCount).toBe(1)
  })

  it.each(['RUNTIME_CONFIG_INVALID', 'CLI_RESTART_FAILED'])('allows fresh metadata to correct a rejected selection (%s)', (code) => {
    const runtime = useSessionRuntimeStore.getState()
    runtime.setSelection(TEST_SESSION_ID, { providerId: null, modelId: 'rejected-model' })
    const staleRequest = useSessionRuntimeStore.getState().selections
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'error', code, message: 'Fixture runtime switch failed',
    })
    expect(updateSessionRuntimeMock).not.toHaveBeenCalled()
    const actual = { id: TEST_SESSION_ID, runtimeProviderId: null, runtimeModelId: 'k3' } as SessionListItem
    runtime.syncFromSessions([actual], staleRequest)
    expect(useSessionRuntimeStore.getState().selections[TEST_SESSION_ID]?.modelId).toBe('rejected-model')
    runtime.syncFromSessions([actual], useSessionRuntimeStore.getState().selections)
    expect(useSessionRuntimeStore.getState().selections[TEST_SESSION_ID]?.modelId).toBe('k3')
  })

  it('shows AskUserQuestion when permission arrives before the streamed tool block', () => {
    const input = {
      questions: [
        {
          question: 'Should we persist data?',
          options: [{ label: 'No' }, { label: 'Yes' }],
        },
      ],
    }
    useChatStore.setState({
      sessions: { [TEST_SESSION_ID]: makeSession() },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'permission_request',
      requestId: 'perm-ask-permission-first',
      toolName: 'AskUserQuestion',
      toolUseId: 'tool-ask-permission-first',
      input,
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toContainEqual(
      expect.objectContaining({
        type: 'tool_use',
        toolName: 'AskUserQuestion',
        toolUseId: 'tool-ask-permission-first',
        input,
      }),
    )

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_use_complete',
      toolName: 'AskUserQuestion',
      toolUseId: 'tool-ask-permission-first',
      input,
    })

    expect(
      useChatStore.getState().sessions[TEST_SESSION_ID]?.messages.filter(
        (message) => message.type === 'tool_use' &&
          message.toolUseId === 'tool-ask-permission-first',
      ),
    ).toHaveLength(1)
  })

  it('keeps one AskUserQuestion when the streamed tool block arrives first', () => {
    const input = {
      questions: [
        {
          question: 'Which scope?',
          options: [{ label: 'Current file' }, { label: 'Repository' }],
        },
      ],
    }
    useChatStore.setState({
      sessions: { [TEST_SESSION_ID]: makeSession() },
    })
    const store = useChatStore.getState()

    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_use_complete',
      toolName: 'AskUserQuestion',
      toolUseId: 'tool-ask-stream-first',
      input,
    })
    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'permission_request',
      requestId: 'perm-ask-stream-first',
      toolName: 'AskUserQuestion',
      toolUseId: 'tool-ask-stream-first',
      input,
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.pendingPermission).toMatchObject({
      requestId: 'perm-ask-stream-first',
      toolUseId: 'tool-ask-stream-first',
    })
    expect(
      session?.messages.filter(
        (message) => message.type === 'tool_use' &&
          message.toolUseId === 'tool-ask-stream-first',
      ),
    ).toHaveLength(1)
  })

  it('keeps AskUserQuestion permission requests out of the message list while tracking the pending request', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: {
          messages: [
            {
              id: 'ask-1',
              type: 'tool_use',
              toolName: 'AskUserQuestion',
              toolUseId: 'tool-ask-1',
              input: {
                questions: [
                  {
                    question: 'Should we persist data?',
                    options: [{ label: 'No' }, { label: 'Yes' }],
                  },
                ],
              },
              timestamp: 1,
            },
          ],
          chatState: 'idle',
          connectionState: 'connected',
          streamingText: '',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 0,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'permission_request',
      requestId: 'perm-ask-1',
      toolName: 'AskUserQuestion',
      toolUseId: 'tool-ask-1',
      input: {
        questions: [
          {
            question: 'Should we persist data?',
            options: [{ label: 'No' }, { label: 'Yes' }],
          },
        ],
      },
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.pendingPermission).toMatchObject({
      requestId: 'perm-ask-1',
      toolName: 'AskUserQuestion',
      toolUseId: 'tool-ask-1',
    })
    expect(session?.messages).toHaveLength(1)
    expect(session?.messages[0]).toMatchObject({
      type: 'tool_use',
      toolUseId: 'tool-ask-1',
    })
    expect(notifyDesktopMock).toHaveBeenCalledWith({
      dedupeKey: 'permission:perm-ask-1',
      cooldownScope: 'permission-prompt',
      requestAttention: true,
      title: 'cc-haha 需要你的确认',
      body: 'AskUserQuestion 请求执行，正在等待允许。',
      target: { type: 'session', sessionId: TEST_SESSION_ID },
    })
  })

  it('ignores stale in-flight permission_request frames for an already-responded requestId on the same connection', () => {
    const input = {
      questions: [
        {
          question: 'Should we persist data?',
          options: [{ label: 'No' }, { label: 'Yes' }],
        },
      ],
    }
    useChatStore.setState({
      sessions: { [TEST_SESSION_ID]: makeSession({ connectionState: 'connected' }) },
    })
    const store = useChatStore.getState()

    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'permission_request',
      requestId: 'perm-race-1',
      toolName: 'AskUserQuestion',
      toolUseId: 'tool-race-1',
      input,
    })
    notifyDesktopMock.mockClear()

    expect(store.respondToPermission(TEST_SESSION_ID, 'perm-race-1', true, {
      updatedInput: { ...input, answers: { 'Should we persist data?': 'Yes' } },
    })).toBe(true)

    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'permission_request',
      requestId: 'perm-race-1',
      toolName: 'AskUserQuestion',
      toolUseId: 'tool-race-1',
      input,
      autoAnswerDeadline: null,
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.pendingPermission).toBeNull()
    expect(session?.pendingPermissions).toEqual({})
    expect(session?.chatState).toBe('tool_executing')
    expect(notifyDesktopMock).not.toHaveBeenCalled()
  })

  it('recovers a lost permission response on reconnect while still suppressing replays for responses queued while reconnecting', () => {
    const input = {
      questions: [{ question: 'Pick one?', options: [{ label: 'A' }, { label: 'B' }] }],
    }
    const store = useChatStore.getState()
    store.connectToSession(TEST_SESSION_ID, { minimalBootstrap: true, prewarm: false })
    const emitConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)!

    emitConnectionState('connected')
    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'permission_request',
      requestId: 'perm-lost',
      toolName: 'AskUserQuestion',
      toolUseId: 'tool-lost',
      input,
    })
    store.setAskUserQuestionDraft(TEST_SESSION_ID, 'tool-lost', {
      activeTab: 0,
      selections: { 0: ['A'] },
      freeTexts: {},
      submitted: true,
    })
    store.respondToPermission(TEST_SESSION_ID, 'perm-lost', true, {
      updatedInput: { ...input, answers: { 'Pick one?': 'A' } },
    })

    // Socket drops after sending on the old connection: clear responded guard
    // so a genuine server replay recovers the unanswered prompt.
    emitConnectionState('reconnecting')
    emitConnectionState('connected')
    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'permission_request',
      requestId: 'perm-lost',
      toolName: 'AskUserQuestion',
      toolUseId: 'tool-lost',
      input,
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.pendingPermissions?.['perm-lost']).toBeDefined()
    expect(useChatStore.getState().askUserQuestionDrafts[TEST_SESSION_ID]?.['tool-lost']).toEqual({
      activeTab: 0,
      selections: { 0: ['A'] },
      freeTexts: {},
    })

    // Now drop again and submit while already reconnecting (queued in wsManager):
    // reconnect retries and server open() replay must not resurrect the card.
    emitConnectionState('reconnecting')
    store.respondToPermission(TEST_SESSION_ID, 'perm-lost', true, {
      updatedInput: { ...input, answers: { 'Pick one?': 'A' } },
    })
    emitConnectionState('reconnecting')
    emitConnectionState('connected')
    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'permission_request',
      requestId: 'perm-lost',
      toolName: 'AskUserQuestion',
      toolUseId: 'tool-lost',
      input,
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.pendingPermissions).toEqual({})
  })

  it('clears AskUserQuestion drafts when tool_result arrives for toolUseId or originalToolUseId', () => {
    useChatStore.setState({
      sessions: { [TEST_SESSION_ID]: makeSession({ connectionState: 'connected' }) },
      askUserQuestionDrafts: {
        [TEST_SESSION_ID]: {
          'tool-direct': { activeTab: 0, selections: { 0: ['A'] }, freeTexts: {}, submitted: true },
          'tool-sub-orig': { activeTab: 0, selections: { 0: ['B'] }, freeTexts: {}, submitted: true },
        },
      },
    })
    const store = useChatStore.getState()

    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_result',
      toolUseId: 'tool-direct',
      content: { questions: [], answers: { 'Q?': 'A' } },
      isError: false,
    })
    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_result',
      toolUseId: 'agent-1/tool-sub-orig',
      originalToolUseId: 'tool-sub-orig',
      parentToolUseId: 'agent-1',
      content: { questions: [], answers: { 'Q?': 'B' } },
      isError: false,
    })

    expect(useChatStore.getState().askUserQuestionDrafts[TEST_SESSION_ID]?.['tool-direct']).toBeUndefined()
    expect(useChatStore.getState().askUserQuestionDrafts[TEST_SESSION_ID]?.['tool-sub-orig']).toBeUndefined()
  })

  it('keeps concurrent permission requests independently pending until each is answered', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession(),
      },
    })
    const store = useChatStore.getState()

    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'permission_request',
      requestId: 'perm-read-1',
      toolName: 'Read',
      toolUseId: 'tool-read-1',
      input: { file_path: '/outside/one.ts' },
    })
    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'permission_request',
      requestId: 'perm-read-2',
      toolName: 'Read',
      toolUseId: 'tool-read-2',
      input: { file_path: '/outside/two.ts' },
    })

    let session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(Object.keys(session?.pendingPermissions ?? {})).toEqual([
      'perm-read-1',
      'perm-read-2',
    ])
    expect(session?.messages.filter((message) => message.type === 'permission_request'))
      .toHaveLength(2)

    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'permission_request',
      requestId: 'perm-read-1',
      toolName: 'Read',
      toolUseId: 'tool-read-1',
      input: { file_path: '/outside/one.ts' },
    })
    session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.messages.filter((message) => message.type === 'permission_request'))
      .toHaveLength(2)

    store.respondToPermission(TEST_SESSION_ID, 'perm-read-2', true)

    session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.pendingPermissions).not.toHaveProperty('perm-read-2')
    expect(session?.pendingPermissions).toHaveProperty('perm-read-1')
    expect(session?.pendingPermission?.requestId).toBe('perm-read-1')
    expect(session?.chatState).toBe('permission_pending')

    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_result',
      toolUseId: 'tool-read-2',
      content: 'second file',
      isError: false,
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.chatState)
      .toBe('permission_pending')

    store.respondToPermission(TEST_SESSION_ID, 'perm-read-1', true)

    session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.pendingPermissions).toEqual({})
    expect(session?.pendingPermission).toBeNull()
    expect(session?.chatState).toBe('tool_executing')
  })

  it('keeps teammate displayName on the lead-session permission prompt', () => {
    useChatStore.setState({
      sessions: { [TEST_SESSION_ID]: makeSession() },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'permission_request',
      requestId: 'perm-teammate-1',
      toolName: 'Bash',
      toolUseId: 'tool-teammate-1',
      input: { command: 'ls' },
      description: 'list files',
      displayName: 'researcher',
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.pendingPermission).toEqual(expect.objectContaining({
      requestId: 'perm-teammate-1',
      displayName: 'researcher',
    }))
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'permission_request',
      requestId: 'perm-teammate-1',
      displayName: 'researcher',
    }))
  })

  it('removes replayed or cancelled requests when the server resolves them', () => {
    const store = useChatStore.getState()
    store.connectToSession(TEST_SESSION_ID, { minimalBootstrap: true, prewarm: false })
    const emitConnectionState = connectionStateHandlers.get(TEST_SESSION_ID)!
    emitConnectionState('connected')
    const sendPermission = (requestId: string) => {
      store.handleServerMessage(TEST_SESSION_ID, {
        type: 'permission_request',
        requestId,
        toolName: 'Read',
        toolUseId: `tool-${requestId}`,
        input: { file_path: `/outside/${requestId}.ts` },
      })
    }

    sendPermission('perm-read-1')
    sendPermission('perm-read-2')
    store.respondToPermission(TEST_SESSION_ID, 'perm-read-2', true)
    // Simulate a dropped socket where the server replays perm-read-2 on reconnect
    // before another client / late response resolves it.
    emitConnectionState('reconnecting')
    emitConnectionState('connected')
    sendPermission('perm-read-2')

    let session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.pendingPermissions).toHaveProperty('perm-read-2')

    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'permission_resolved',
      requestId: 'perm-read-2',
      permissionType: 'tool',
      allowed: true,
    })
    session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.pendingPermissions).not.toHaveProperty('perm-read-2')
    expect(session?.pendingPermissions).toHaveProperty('perm-read-1')
    expect(session?.chatState).toBe('permission_pending')

    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'permission_resolved',
      requestId: 'perm-read-1',
      permissionType: 'tool',
    })
    session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.pendingPermissions).toEqual({})
    expect(session?.pendingPermission).toBeNull()
    expect(session?.chatState).toBe('thinking')
  })

  it('reconciles stale tool and Computer Use requests from the reconnect snapshot', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession(),
      },
    })
    const store = useChatStore.getState()

    for (const requestId of ['perm-read-1', 'perm-read-2']) {
      store.handleServerMessage(TEST_SESSION_ID, {
        type: 'permission_request',
        requestId,
        toolName: 'Read',
        toolUseId: `tool-${requestId}`,
        input: { file_path: `/outside/${requestId}.ts` },
      })
    }
    for (const requestId of ['cu-1', 'cu-2']) {
      store.handleServerMessage(TEST_SESSION_ID, {
        type: 'computer_use_permission_request',
        requestId,
        request: {
          requestId,
          reason: `Computer Use ${requestId}`,
          apps: [],
          requestedFlags: {},
          screenshotFiltering: 'native',
        },
      })
    }

    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'permission_requests_snapshot',
      toolRequestIds: ['perm-read-2'],
      computerUseRequestIds: ['cu-2'],
      turnActive: true,
    })

    let session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.connectionSnapshotReady).toBe(true)
    expect(Object.keys(session?.pendingPermissions ?? {})).toEqual(['perm-read-2'])
    expect(session?.pendingPermission?.requestId).toBe('perm-read-2')
    expect(Object.keys(session?.pendingComputerUsePermissions ?? {})).toEqual(['cu-2'])
    expect(session?.pendingComputerUsePermission?.requestId).toBe('cu-2')
    expect(session?.chatState).toBe('permission_pending')

    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'permission_requests_snapshot',
      toolRequestIds: [],
      computerUseRequestIds: [],
      turnActive: true,
    })

    session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.pendingPermissions).toEqual({})
    expect(session?.pendingPermission).toBeNull()
    expect(session?.pendingComputerUsePermissions).toEqual({})
    expect(session?.pendingComputerUsePermission).toBeNull()
    expect(session?.chatState).toBe('thinking')

    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'permission_requests_snapshot',
      toolRequestIds: [],
      computerUseRequestIds: [],
      turnActive: false,
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.chatState).toBe('idle')
  })

  it('preserves precise active chat states when a reconnect snapshot has no permissions', () => {
    for (const chatState of ['streaming', 'tool_executing', 'compacting'] as const) {
      useChatStore.setState({
        sessions: {
          [TEST_SESSION_ID]: makeSession({ chatState }),
        },
      })

      useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
        type: 'permission_requests_snapshot',
        toolRequestIds: [],
        computerUseRequestIds: [],
        turnActive: true,
      })

      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.chatState).toBe(chatState)
    }
  })

  it('starts the elapsed timer and marks the tab running when tool_result, content_start, thinking, or active permission snapshots resume work', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'tool_executing',
          activeToolUseId: 'tool-1',
          elapsedTimer: null,
          messages: [
            {
              id: 'msg-tool-1',
              type: 'tool_use',
              toolUseId: 'tool-1',
              toolName: 'Bash',
              input: { command: 'echo hi' },
              timestamp: 1000,
            },
          ],
        }),
      },
    })
    updateTabStatusMock.mockClear()

    // tool_result transitioning back to thinking starts elapsedTimer and updates tab status to running.
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_result',
      toolUseId: 'tool-1',
      content: 'hi',
      isError: false,
    })
    let session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.chatState).toBe('thinking')
    expect(session?.elapsedTimer).not.toBeNull()
    expect(updateTabStatusMock).toHaveBeenCalledWith(TEST_SESSION_ID, 'running')

    // Reconnect snapshot with turnActive: true from idle also starts elapsedTimer and marks tab running.
    if (session?.elapsedTimer !== null && session?.elapsedTimer !== undefined) {
      window.clearInterval(session.elapsedTimer)
    }
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ chatState: 'idle', elapsedTimer: null, cliRunState: 'running' }),
      },
    })
    updateTabStatusMock.mockClear()

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'permission_requests_snapshot',
      toolRequestIds: [],
      computerUseRequestIds: [],
      turnActive: true,
    })
    session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.chatState).toBe('thinking')
    expect(session?.elapsedTimer).not.toBeNull()
    expect(updateTabStatusMock).toHaveBeenCalledWith(TEST_SESSION_ID, 'running')

    // Idle snapshot with no running background tasks clears stale cliRunState back to idle.
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'permission_requests_snapshot',
      toolRequestIds: [],
      computerUseRequestIds: [],
      turnActive: false,
    })
    session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.chatState).toBe('idle')
    expect(session?.cliRunState).toBe('idle')
    expect(session?.elapsedTimer).toBeNull()

    // content_start and thinking also ensure tab status is running.
    updateTabStatusMock.mockClear()
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'thinking',
      text: 'Reasoning...',
    })
    expect(updateTabStatusMock).toHaveBeenCalledWith(TEST_SESSION_ID, 'running')

    // session_cleared resets cliRunState so cleared sessions do not linger as running.
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ chatState: 'idle', cliRunState: 'running' }),
      },
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'session_cleared',
      message: '',
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.cliRunState).toBeUndefined()

    // Idle session_state clears stale cliRunState when no background tasks are running.
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ chatState: 'thinking', cliRunState: 'running' }),
      },
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
      activeBackgroundTaskIds: [],
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.cliRunState).toBe('idle')
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.chatState).toBe('idle')

    // stopGeneration immediately clears cliRunState when no background tasks are running,
    // and preserves cliRunState when a background task is still running.
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ chatState: 'streaming', cliRunState: 'running' }),
      },
    })
    useChatStore.getState().stopGeneration(TEST_SESSION_ID)
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.chatState).toBe('idle')
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.cliRunState).toBe('idle')

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'streaming',
          cliRunState: 'running',
          backgroundAgentTasks: {
            'bg-1': {
              taskId: 'bg-1',
              toolUseId: 'tu-bg-1',
              description: 'Running command',
              taskType: 'local_bash',
              status: 'running',
              startedAt: 1000,
              updatedAt: 1000,
            },
          },
        }),
      },
    })
    useChatStore.getState().stopGeneration(TEST_SESSION_ID)
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.cliRunState).toBe('running')
  })

  it('keeps generic and Computer Use permissions pending in either arrival order', () => {
    const sendReadPermission = () => {
      useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
        type: 'permission_request',
        requestId: 'perm-read-1',
        toolName: 'Read',
        toolUseId: 'tool-read-1',
        input: { file_path: '/outside/one.ts' },
      })
    }
    const sendComputerUsePermission = () => {
      useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
        type: 'computer_use_permission_request',
        requestId: 'cu-1',
        request: {
          requestId: 'cu-1',
          reason: 'Inspect another app',
          apps: [],
          requestedFlags: {},
          screenshotFiltering: 'native',
        },
      })
    }
    const allowComputerUse = {
      granted: [],
      denied: [],
      flags: {
        clipboardRead: false,
        clipboardWrite: false,
        systemKeyCombos: false,
      },
      userConsented: true,
    }

    for (const order of ['read-first', 'computer-first'] as const) {
      useChatStore.setState({
        sessions: {
          [TEST_SESSION_ID]: makeSession(),
        },
      })
      if (order === 'read-first') {
        sendReadPermission()
        sendComputerUsePermission()
      } else {
        sendComputerUsePermission()
        sendReadPermission()
      }

      let session = useChatStore.getState().sessions[TEST_SESSION_ID]
      expect(session?.pendingPermissions).toHaveProperty('perm-read-1')
      expect(session?.pendingComputerUsePermissions).toHaveProperty('cu-1')
      expect(session?.chatState).toBe('permission_pending')

      if (order === 'read-first') {
        useChatStore.getState().respondToPermission(TEST_SESSION_ID, 'perm-read-1', true)
        session = useChatStore.getState().sessions[TEST_SESSION_ID]
        expect(session?.pendingPermissions).toEqual({})
        expect(session?.pendingComputerUsePermissions).toHaveProperty('cu-1')
        expect(session?.chatState).toBe('permission_pending')
        useChatStore.getState().respondToComputerUsePermission(
          TEST_SESSION_ID,
          'cu-1',
          allowComputerUse,
        )
      } else {
        useChatStore.getState().respondToComputerUsePermission(
          TEST_SESSION_ID,
          'cu-1',
          allowComputerUse,
        )
        session = useChatStore.getState().sessions[TEST_SESSION_ID]
        expect(session?.pendingComputerUsePermissions).toEqual({})
        expect(session?.pendingPermissions).toHaveProperty('perm-read-1')
        expect(session?.chatState).toBe('permission_pending')
        useChatStore.getState().respondToPermission(TEST_SESSION_ID, 'perm-read-1', true)
      }

      session = useChatStore.getState().sessions[TEST_SESSION_ID]
      expect(session?.pendingPermission).toBeNull()
      expect(session?.pendingComputerUsePermission).toBeNull()
      expect(session?.chatState).toBe('tool_executing')
    }
  })

  it('queues concurrent Computer Use permissions until each is answered', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession(),
      },
    })
    const store = useChatStore.getState()

    for (const requestId of ['cu-1', 'cu-2']) {
      store.handleServerMessage(TEST_SESSION_ID, {
        type: 'computer_use_permission_request',
        requestId,
        request: {
          requestId,
          reason: `Computer Use ${requestId}`,
          apps: [],
          requestedFlags: {},
          screenshotFiltering: 'native',
        },
      })
    }

    let session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(Object.keys(session?.pendingComputerUsePermissions ?? {})).toEqual([
      'cu-1',
      'cu-2',
    ])
    expect(session?.pendingComputerUsePermission?.requestId).toBe('cu-1')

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
    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'permission_resolved',
      requestId: 'cu-1',
      permissionType: 'computer_use',
      allowed: true,
    })

    session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.pendingComputerUsePermissions).not.toHaveProperty('cu-1')
    expect(session?.pendingComputerUsePermissions).toHaveProperty('cu-2')
    expect(session?.pendingComputerUsePermission?.requestId).toBe('cu-2')
    expect(session?.chatState).toBe('permission_pending')

    store.respondToComputerUsePermission(TEST_SESSION_ID, 'cu-2', response)
    session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.pendingComputerUsePermissions).toEqual({})
    expect(session?.pendingComputerUsePermission).toBeNull()
    expect(session?.chatState).toBe('tool_executing')
  })

  it('shows the latest Computer Use payload when a request id is superseded', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession(),
      },
    })
    const store = useChatStore.getState()
    const sendRequest = (reason: string) => {
      store.handleServerMessage(TEST_SESSION_ID, {
        type: 'computer_use_permission_request',
        requestId: 'cu-1',
        request: {
          requestId: 'cu-1',
          reason,
          apps: [],
          requestedFlags: {},
          screenshotFiltering: 'native',
        },
      })
    }

    sendRequest('OLD request')
    sendRequest('NEW request')

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.pendingComputerUsePermission?.request.reason).toBe('NEW request')
    expect(session?.pendingComputerUsePermissions?.['cu-1']?.request.reason).toBe('NEW request')
  })

  it('sends permission mode updates to the active session only', () => {
    useChatStore.getState().setSessionPermissionMode('nonexistent-session', 'acceptEdits')
    expect(sendMock).not.toHaveBeenCalled()

    useChatStore.setState({
      sessions: {
        'session-1': {
          messages: [],
          chatState: 'idle',
          connectionState: 'connected',
          streamingText: '',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 0,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })
    useChatStore.getState().setSessionPermissionMode('session-1', 'acceptEdits')

    expect(sendMock).toHaveBeenCalledWith('session-1', {
      type: 'set_permission_mode',
      mode: 'acceptEdits',
    })
    expect(updateSessionPermissionModeMock).not.toHaveBeenCalled()

    useChatStore.getState().handleServerMessage('session-1', {
      type: 'permission_mode_changed',
      mode: 'acceptEdits',
    })

    expect(updateSessionPermissionModeMock).toHaveBeenCalledWith('session-1', 'acceptEdits')
  })

  it('sends permission mode updates while the session turn is running', () => {
    useChatStore.setState({
      sessions: {
        'session-1': makeSession({ chatState: 'tool_executing', permissionMode: 'default' }),
      },
    })

    useChatStore.getState().setSessionPermissionMode('session-1', 'bypassPermissions')

    expect(sendMock).toHaveBeenCalledWith('session-1', {
      type: 'set_permission_mode',
      mode: 'bypassPermissions',
    })
    // The selector follows the server's confirmation, not the request.
    expect(useChatStore.getState().sessions['session-1']?.permissionMode).toBe('default')

    useChatStore.getState().handleServerMessage('session-1', {
      type: 'permission_mode_changed',
      mode: 'bypassPermissions',
    })

    expect(useChatStore.getState().sessions['session-1']?.permissionMode).toBe('bypassPermissions')
    expect(useChatStore.getState().sessions['session-1']?.chatState).toBe('tool_executing')
  })

  it('mirrors CLI permission-mode broadcasts locally without echoing back to the server', () => {
    sendMock.mockReset()
    updateSessionPermissionModeMock.mockReset()
    sendSubagentMessageMock.mockReset()
    sendSubagentMessageMock.mockResolvedValue({ ok: true })

    // CLI 退出 plan 后恢复到 bypassPermissions，回传 permission_mode_changed。
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'permission_mode_changed',
      mode: 'bypassPermissions',
    })

    // 本地镜像被校正……
    expect(updateSessionPermissionModeMock).toHaveBeenCalledWith(TEST_SESSION_ID, 'bypassPermissions')
    // ……但绝不能再 set_permission_mode 回发给 CLI，否则形成回环。
    expect(sendMock).not.toHaveBeenCalled()
  })

  it('mirrors CLI-originated Auto mode without echoing it back to the server', () => {
    sendMock.mockReset()
    updateSessionPermissionModeMock.mockReset()

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'permission_mode_changed',
      mode: 'auto' as never,
    })

    expect(updateSessionPermissionModeMock).toHaveBeenCalledWith(TEST_SESSION_ID, 'auto')
    expect(sendMock).not.toHaveBeenCalled()
  })

  it('tracks pending applying/deferred permission transitions, preserves newer targets across stale broadcasts, and rolls back on rejection without ending an active turn', () => {
    sendMock.mockReset()
    updateSessionPermissionModeMock.mockReset()
    useUIStore.setState({ toasts: [] })

    useChatStore.setState({
      sessions: {
        'session-pending': makeSession({ chatState: 'streaming', permissionMode: 'plan' }),
      },
    })

    // 1. Clicking Turbo records pending applying state while keeping authoritative permissionMode on 'plan'
    useChatStore.getState().setSessionPermissionMode('session-pending', 'bypassPermissions')
    expect(sendMock).toHaveBeenCalledWith('session-pending', {
      type: 'set_permission_mode',
      mode: 'bypassPermissions',
    })
    expect(useChatStore.getState().sessions['session-pending']?.permissionMode).toBe('plan')
    expect(useChatStore.getState().sessions['session-pending']?.pendingPermissionMode).toMatchObject({
      target: 'bypassPermissions',
      status: 'applying',
    })

    // 2. A stale earlier permission_mode_changed does not clear a newer applying target
    useChatStore.getState().handleServerMessage('session-pending', {
      type: 'permission_mode_changed',
      mode: 'default',
    })
    expect(useChatStore.getState().sessions['session-pending']?.permissionMode).toBe('default')
    expect(useChatStore.getState().sessions['session-pending']?.pendingPermissionMode?.target).toBe('bypassPermissions')

    // 3. Matching confirmation settles permissionMode and clears pending state
    useChatStore.getState().handleServerMessage('session-pending', {
      type: 'permission_mode_changed',
      mode: 'bypassPermissions',
    })
    expect(useChatStore.getState().sessions['session-pending']?.permissionMode).toBe('bypassPermissions')
    expect(useChatStore.getState().sessions['session-pending']?.pendingPermissionMode).toBeNull()

    // 4. Server-sent permission_mode_pending marks transition as deferred until turn ends
    useChatStore.getState().handleServerMessage('session-pending', {
      type: 'permission_mode_pending',
      mode: 'plan',
      reason: 'after_turn',
    })
    expect(useChatStore.getState().sessions['session-pending']?.permissionMode).toBe('bypassPermissions')
    expect(useChatStore.getState().sessions['session-pending']?.pendingPermissionMode).toMatchObject({
      target: 'plan',
      status: 'deferred',
    })

    // 5. Permission rejection clears pending state, preserves active streaming turn, and raises an error toast
    useChatStore.getState().handleServerMessage('session-pending', {
      type: 'error',
      code: 'PERMISSION_MODE_CHANGE_FAILED',
      message: 'Failed to set permission mode: simulated rejection',
    })
    expect(useChatStore.getState().sessions['session-pending']?.pendingPermissionMode).toBeNull()
    expect(useChatStore.getState().sessions['session-pending']?.chatState).toBe('streaming')
    expect(useChatStore.getState().sessions['session-pending']?.permissionMode).toBe('bypassPermissions')
    expect(useUIStore.getState().toasts.some((toast) => toast.message.includes('simulated rejection'))).toBe(true)
  })

  it('clears pendingPermissionMode when the session disconnects', () => {
    useChatStore.setState({
      sessions: {
        'session-dc': makeSession({
          chatState: 'idle',
          connectionState: 'connected',
          permissionMode: 'plan',
          pendingPermissionMode: { target: 'bypassPermissions', status: 'applying', requestedAt: Date.now() },
        }),
      },
    })

    useChatStore.getState().disconnectSession('session-dc', { keepTranscript: true })
    expect(useChatStore.getState().sessions['session-dc']?.pendingPermissionMode).toBeNull()
  })

  it('reverts applying pendingPermissionMode with an error toast when the server does not acknowledge within 15s', () => {
    vi.useFakeTimers()
    try {
      sendMock.mockReset()
      useUIStore.setState({ toasts: [] })
      useChatStore.setState({
        sessions: {
          'session-timeout': makeSession({ chatState: 'idle', permissionMode: 'bypassPermissions' }),
        },
      })

      useChatStore.getState().setSessionPermissionMode('session-timeout', 'plan')
      expect(useChatStore.getState().sessions['session-timeout']?.pendingPermissionMode).toMatchObject({
        target: 'plan',
        status: 'applying',
      })

      vi.advanceTimersByTime(15_000)

      expect(useChatStore.getState().sessions['session-timeout']?.pendingPermissionMode).toBeNull()
      expect(useChatStore.getState().sessions['session-timeout']?.permissionMode).toBe('bypassPermissions')
      expect(useUIStore.getState().toasts.some((toast) => toast.type === 'error')).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('only intercepts permission-scoped ANTIGRAVITY_UNSUPPORTED errors and clears pendingPermissionMode on session_cleared', () => {
    useUIStore.setState({ toasts: [] })
    useChatStore.setState({
      sessions: {
        'session-scope': makeSession({
          chatState: 'streaming',
          permissionMode: 'default',
          pendingPermissionMode: { target: 'plan', status: 'deferred', requestedAt: Date.now() },
        }),
      },
    })

    // Permission-scoped ANTIGRAVITY_UNSUPPORTED clears pendingPermissionMode while keeping active turn running
    useChatStore.getState().handleServerMessage('session-scope', {
      type: 'error',
      code: 'ANTIGRAVITY_UNSUPPORTED',
      scope: 'permission_mode',
      message: 'Permission mode "dontAsk" is not supported by Antigravity.',
    })
    expect(useChatStore.getState().sessions['session-scope']?.pendingPermissionMode).toBeNull()
    expect(useChatStore.getState().sessions['session-scope']?.chatState).toBe('streaming')

    // Re-arm deferred, then send an UNRELATED ANTIGRAVITY_UNSUPPORTED (no scope) — must follow fatal error path
    useChatStore.getState().handleServerMessage('session-scope', {
      type: 'permission_mode_pending',
      mode: 'plan',
      reason: 'after_turn',
    })
    useChatStore.getState().handleServerMessage('session-scope', {
      type: 'error',
      code: 'ANTIGRAVITY_UNSUPPORTED',
      message: 'Images are not supported by this Antigravity CLI.',
    })
    expect(useChatStore.getState().sessions['session-scope']?.chatState).toBe('idle')

    // session_cleared also clears pendingPermissionMode
    useChatStore.getState().handleServerMessage('session-scope', {
      type: 'permission_mode_pending',
      mode: 'plan',
      reason: 'after_turn',
    })
    expect(useChatStore.getState().sessions['session-scope']?.pendingPermissionMode?.target).toBe('plan')
    useChatStore.getState().handleServerMessage('session-scope', {
      type: 'system_notification',
      subtype: 'session_cleared',
    })
    expect(useChatStore.getState().sessions['session-scope']?.pendingPermissionMode).toBeNull()
  })

  it('replaces a resumed workflow across the Activity stores by stable run id', () => {
    const runId = 'wf_activity-resume-1'
    useChatStore.setState({
      ...initialState,
      sessions: {
        [TEST_SESSION_ID]: makeSession({ chatState: 'idle' }),
      },
    })

    const sendTaskEvent = (
      subtype: 'task_started' | 'task_progress' | 'task_notification',
      data: Record<string, unknown>,
    ) => {
      useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
        type: 'system_notification',
        subtype,
        data,
      })
    }

    sendTaskEvent('task_started', {
      task_id: 'workflow-task-original',
      tool_use_id: 'workflow-tool-original',
      task_type: 'local_workflow',
      workflow_name: 'review-codebase',
      workflow_run_id: runId,
      description: 'Review the codebase',
    })
    sendTaskEvent('task_progress', {
      task_id: 'workflow-task-original',
      tool_use_id: 'workflow-tool-original',
      workflow_run_id: runId,
      description: 'Synthesize: synthesize',
      workflow_progress: [
        { type: 'workflow_phase', index: 1, title: 'MAP' },
        { type: 'workflow_agent', index: 1, label: 'map:domains', state: 'done', phaseIndex: 1, phaseTitle: 'MAP' },
      ],
    })
    sendTaskEvent('task_started', {
      task_id: 'workflow-task-resumed',
      tool_use_id: 'workflow-tool-resumed',
      task_type: 'local_workflow',
      workflow_name: 'review-codebase',
      workflow_run_id: runId,
      description: 'Review the codebase',
    })
    sendTaskEvent('task_progress', {
      task_id: 'workflow-task-resumed',
      tool_use_id: 'workflow-tool-resumed',
      workflow_run_id: runId,
      description: 'Verify: verify:3',
      workflow_progress: [
        { type: 'workflow_phase', index: 2, title: 'VERIFY' },
        { type: 'workflow_agent', index: 1, label: 'verify:3', state: 'progress', phaseIndex: 2, phaseTitle: 'VERIFY' },
      ],
    })
    // Terminal delivery goes through persistence and can trail the resumed
    // task_started event. A stale close for the superseded task must not put
    // the old lifecycle back into Activity or settle the new one.
    sendTaskEvent('task_notification', {
      task_id: 'workflow-task-original',
      tool_use_id: 'workflow-tool-original',
      workflow_run_id: runId,
      status: 'completed',
      summary: 'Late terminal event for the original task',
      output_file: '/tmp/original-workflow.output',
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]!
    const workflowRuns = runsForSession(useWorkflowStore.getState(), TEST_SESSION_ID)
    const model = buildSessionActivityModel({
      sessionId: TEST_SESSION_ID,
      messages: session.messages,
      tasks: [],
      completedAndDismissed: false,
      backgroundTasks: Object.values(session.backgroundAgentTasks ?? {}),
      agentNotifications: Object.values(session.agentTaskNotifications),
      workflowRuns,
    })

    expect(workflowRuns.map(run => run.taskId)).toEqual(['workflow-task-resumed'])
    expect(
      model.sections.workflow.rows
        .filter(row => row.groupProgress)
        .map(row => row.label),
    ).toEqual(['VERIFY'])
    expect(model.sections.backgroundTasks.rows.map(row => [row.id, row.taskId])).toEqual([
      ['workflow-tool-resumed', 'workflow-task-resumed'],
    ])
    expect(session.backgroundAgentTasks?.['workflow-task-resumed']?.summary).toBeUndefined()
    expect(session.backgroundAgentTasks?.['workflow-task-resumed']?.result).toBeUndefined()
    expect(session.agentTaskNotifications).toEqual({})
    expect(model.sections.output.rows).toEqual([])
    expect(
      session.messages.filter(message => message.type === 'background_task'),
    ).toEqual([
      expect.objectContaining({
        task: expect.objectContaining({
          taskId: 'workflow-task-resumed',
          workflowRunId: runId,
          status: 'running',
          summary: undefined,
        }),
      }),
    ])
  })

  it('clears a completed workflow output when the same run starts a new attempt', () => {
    const runId = 'wf_activity-settled-resume'
    useChatStore.setState({
      ...initialState,
      sessions: {
        [TEST_SESSION_ID]: makeSession({ chatState: 'idle' }),
      },
    })
    const sendTaskEvent = (
      subtype: 'task_started' | 'task_notification',
      data: Record<string, unknown>,
    ) => {
      useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
        type: 'system_notification',
        subtype,
        data,
      })
    }

    sendTaskEvent('task_started', {
      task_id: 'workflow-task-completed',
      tool_use_id: 'workflow-tool-completed',
      task_type: 'local_workflow',
      workflow_run_id: runId,
      description: 'First attempt',
    })
    sendTaskEvent('task_notification', {
      task_id: 'workflow-task-completed',
      tool_use_id: 'workflow-tool-completed',
      workflow_run_id: runId,
      status: 'completed',
      summary: 'First attempt completed',
      output_file: '/tmp/first-attempt.output',
    })
    expect(
      useChatStore.getState().sessions[TEST_SESSION_ID]
        ?.agentTaskNotifications['workflow-tool-completed']?.outputFile,
    ).toBe('/tmp/first-attempt.output')

    sendTaskEvent('task_started', {
      task_id: 'workflow-task-next',
      tool_use_id: 'workflow-tool-next',
      task_type: 'local_workflow',
      workflow_run_id: runId,
      description: 'Next attempt',
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]!
    expect(session.agentTaskNotifications).toEqual({})
    expect(Object.keys(session.backgroundAgentTasks ?? {})).toEqual([
      'workflow-task-next',
    ])
  })

  it('keeps independent same-name workflows separate in both Activity stores', () => {
    useChatStore.setState({
      ...initialState,
      sessions: {
        [TEST_SESSION_ID]: makeSession({ chatState: 'idle' }),
      },
    })

    for (const [taskId, toolUseId, runId] of [
      ['workflow-task-first', 'workflow-tool-first', 'wf_first'],
      ['workflow-task-second', 'workflow-tool-second', 'wf_second'],
    ]) {
      useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
        type: 'system_notification',
        subtype: 'task_started',
        data: {
          task_id: taskId,
          tool_use_id: toolUseId,
          task_type: 'local_workflow',
          workflow_name: 'review-codebase',
          workflow_run_id: runId,
          description: 'Review the codebase',
        },
      })
    }

    expect(
      runsForSession(useWorkflowStore.getState(), TEST_SESSION_ID).map(run => run.taskId),
    ).toEqual(expect.arrayContaining(['workflow-task-first', 'workflow-task-second']))
    expect(
      Object.values(
        useChatStore.getState().sessions[TEST_SESSION_ID]?.backgroundAgentTasks ?? {},
      ).map(task => task.taskId),
    ).toEqual(expect.arrayContaining(['workflow-task-first', 'workflow-task-second']))
  })

  it('restores only the latest terminal attempt for one workflow run', async () => {
    const runId = 'wf_restored-resume'
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [],
      taskNotifications: [
        {
          taskId: 'workflow-task-old',
          toolUseId: 'workflow-tool-old',
          workflowRunId: runId,
          status: 'completed',
          summary: 'Old attempt completed',
          outputFile: '/tmp/old-attempt.output',
          timestamp: '2026-08-09T00:00:00.000Z',
        },
        {
          taskId: 'workflow-task-new',
          toolUseId: 'workflow-tool-new',
          workflowRunId: runId,
          status: 'completed',
          summary: 'New attempt completed',
          outputFile: '/tmp/new-attempt.output',
          timestamp: '2026-08-09T00:01:00.000Z',
        },
      ],
    })
    useChatStore.setState({
      ...initialState,
      sessions: {
        [TEST_SESSION_ID]: makeSession({ chatState: 'idle' }),
      },
    })

    await useChatStore.getState().loadHistory(TEST_SESSION_ID)

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]!
    expect(Object.values(session.backgroundAgentTasks ?? {})).toEqual([
      expect.objectContaining({
        taskId: 'workflow-task-new',
        workflowRunId: runId,
        outputFile: '/tmp/new-attempt.output',
      }),
    ])
    expect(Object.values(session.agentTaskNotifications)).toEqual([
      expect.objectContaining({
        taskId: 'workflow-task-new',
        workflowRunId: runId,
        outputFile: '/tmp/new-attempt.output',
      }),
    ])
    expect(
      session.messages
        .filter(message => message.type === 'background_task')
        .map(message => message.task.taskId),
    ).toEqual(['workflow-task-new'])
  })

  it('does not restore an old workflow output over a newer live attempt', async () => {
    const runId = 'wf_restore-race'
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [],
      taskNotifications: [{
        taskId: 'workflow-task-old',
        toolUseId: 'workflow-tool-old',
        workflowRunId: runId,
        status: 'completed',
        summary: 'Old attempt completed',
        outputFile: '/tmp/old-attempt.output',
        timestamp: '2026-08-09T00:00:00.000Z',
      }],
    })
    const resumedAt = new Date('2026-08-10T00:00:00.000Z').getTime()
    useChatStore.setState({
      ...initialState,
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          backgroundAgentTasks: {
            'workflow-task-resumed': {
              taskId: 'workflow-task-resumed',
              toolUseId: 'workflow-tool-resumed',
              taskType: 'local_workflow',
              workflowRunId: runId,
              status: 'running',
              description: 'Resumed attempt',
              startedAt: resumedAt,
              updatedAt: resumedAt,
            },
          },
        }),
      },
    })

    await useChatStore.getState().loadHistory(TEST_SESSION_ID)

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]!
    expect(Object.keys(session.backgroundAgentTasks ?? {})).toEqual([
      'workflow-task-resumed',
    ])
    expect(session.agentTaskNotifications).toEqual({})
    const model = buildSessionActivityModel({
      sessionId: TEST_SESSION_ID,
      messages: session.messages,
      tasks: [],
      completedAndDismissed: false,
      backgroundTasks: Object.values(session.backgroundAgentTasks ?? {}),
      agentNotifications: Object.values(session.agentTaskNotifications),
    })
    expect(model.sections.output.rows).toEqual([])
  })

  it('stores terminal task notifications for agent tool cards', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: {
          messages: [],
          chatState: 'idle',
          connectionState: 'connected',
          streamingText: '',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 0,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_notification',
      data: {
        task_id: 'agent-task-1',
        tool_use_id: 'agent-tool-1',
        status: 'completed',
        summary: 'Agent "修复异常处理" completed',
        result: '修复了异常处理并补充了回归覆盖。',
        output_file: '/tmp/agent-output.txt',
      },
    })

    expect(
      useChatStore.getState().sessions[TEST_SESSION_ID]?.agentTaskNotifications[
        'agent-tool-1'
      ],
    ).toMatchObject({
      taskId: 'agent-task-1',
      toolUseId: 'agent-tool-1',
      status: 'completed',
      summary: 'Agent "修复异常处理" completed',
      result: '修复了异常处理并补充了回归覆盖。',
      outputFile: '/tmp/agent-output.txt',
    })
  })

  it('routes agent-owned task lifecycle events to the owning run instead of root', () => {
    const runSessionId = '__subagent__test-session-1__root-agent'
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [{
            id: 'nested-agent-use',
            type: 'tool_use',
            toolName: 'Agent',
            toolUseId: 'root-agent/agent-a/nested-agent',
            originalToolUseId: 'nested-agent',
            input: { description: 'Nested review' },
            parentToolUseId: 'root-agent',
            timestamp: 1,
          }],
        }),
        [runSessionId]: makeSession(),
      },
    })
    const unregister = registerAgentRunSession(
      TEST_SESSION_ID,
      runSessionId,
      ['agent-a'],
    )

    try {
      for (const [subtype, status] of [
        ['task_started', undefined],
        ['task_progress', undefined],
        ['task_notification', 'completed'],
      ] as const) {
        useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
          type: 'system_notification',
          subtype,
          data: {
            task_id: 'nested-agent-task',
            tool_use_id: 'nested-agent',
            owner_agent_id: 'agent-a',
            task_type: 'local_agent',
            description: 'Nested review',
            ...(status ? { status } : {}),
          },
        })
      }
    } finally {
      unregister()
    }

    const rootSession = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(rootSession?.backgroundAgentTasks?.['nested-agent-task']).toBeUndefined()
    expect(rootSession?.agentTaskNotifications?.['nested-agent']).toBeUndefined()
    const runSession = useChatStore.getState().sessions[runSessionId]
    expect(runSession?.backgroundAgentTasks?.['nested-agent-task']).toMatchObject({
      status: 'completed',
      toolUseId: 'nested-agent',
    })
    expect(runSession?.agentTaskNotifications?.['nested-agent']).toMatchObject({
      status: 'completed',
      toolUseId: 'nested-agent',
    })
  })

  it('replays live agent output that arrives before the run page registers its target id', () => {
    vi.useFakeTimers()
    const runSessionId = '__subagent__test-session-1__early-workflow'
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession(),
        [runSessionId]: makeSession(),
      },
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'agent_run_event',
      runAgentId: 'early-workflow-agent',
      streamId: 'early-workflow-stream',
      targetAgentId: 'early-workflow-agent',
      event: { type: 'content_delta', text: 'arrived before REST identity' },
    })

    expect(useChatStore.getState().sessions[runSessionId]?.streamingText).toBe('')
    const unregister = registerAgentRunSession(
      TEST_SESSION_ID,
      runSessionId,
      ['early-workflow-agent'],
    )
    try {
      vi.advanceTimersByTime(60)
      expect(useChatStore.getState().sessions[runSessionId]?.streamingText).toBe(
        'arrived before REST identity',
      )
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.streamingText).toBe('')
    } finally {
      unregister()
      vi.useRealTimers()
    }
  })

  it('does not replay buffered output after an unregistered run has completed', () => {
    vi.useFakeTimers()
    const runSessionId = '__subagent__test-session-1__completed-before-open'
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession(),
        [runSessionId]: makeSession({
          messages: [{
            id: 'durable-answer',
            type: 'assistant_text',
            content: 'durable completed answer',
            timestamp: 1,
          }],
        }),
      },
    })

    for (const event of [
      { type: 'content_start', blockType: 'text' },
      { type: 'content_delta', text: 'transient answer' },
      { type: 'status', state: 'idle' },
    ] as const) {
      useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
        type: 'agent_run_event',
        runAgentId: 'completed-agent',
        streamId: 'completed-stream',
        targetAgentId: 'completed-agent',
        event,
      })
    }

    const unregister = registerAgentRunSession(
      TEST_SESSION_ID,
      runSessionId,
      ['completed-agent'],
    )
    try {
      vi.advanceTimersByTime(60)
      expect(useChatStore.getState().sessions[runSessionId]?.messages).toEqual([
        expect.objectContaining({ id: 'durable-answer', content: 'durable completed answer' }),
      ])
      expect(useChatStore.getState().sessions[runSessionId]?.streamingText).toBe('')
    } finally {
      unregister()
      vi.useRealTimers()
    }
  })

  it('isolates a reused Team member target by creation scope', () => {
    vi.useFakeTimers()
    const oldSessionId = 'team-member:old-scope:worker'
    const newSessionId = 'team-member:new-scope:worker'
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession(),
        [oldSessionId]: makeSession(),
        [newSessionId]: makeSession(),
      },
    })
    const unregisterOld = registerAgentRunSession(
      TEST_SESSION_ID,
      oldSessionId,
      ['worker@reused-team'],
      { streamScopeId: 'old-team-scope' },
    )
    const unregisterNew = registerAgentRunSession(
      TEST_SESSION_ID,
      newSessionId,
      ['worker@reused-team'],
      { streamScopeId: 'new-team-scope' },
    )

    try {
      useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
        type: 'agent_run_event',
        runAgentId: 'physical-new-worker',
        streamId: 'new-worker-stream',
        targetAgentId: 'worker@reused-team',
        targetAgentScopeId: 'new-team-scope',
        event: { type: 'content_delta', text: 'new incarnation output' },
      })
      vi.advanceTimersByTime(60)
      expect(useChatStore.getState().sessions[newSessionId]?.streamingText).toBe(
        'new incarnation output',
      )
      expect(useChatStore.getState().sessions[oldSessionId]?.streamingText).toBe('')
    } finally {
      unregisterNew()
      unregisterOld()
      vi.useRealTimers()
    }
  })

  it('ignores a superseded foreground stream after its background continuation starts', () => {
    vi.useFakeTimers()
    const runSessionId = '__subagent__test-session-1__background-handoff'
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession(),
        [runSessionId]: makeSession(),
      },
    })
    const unregister = registerAgentRunSession(
      TEST_SESSION_ID,
      runSessionId,
      ['handoff-agent'],
    )
    const send = (streamId: string, event: Extract<ServerMessage, { type: 'agent_run_event' }>['event']) => {
      useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
        type: 'agent_run_event',
        runAgentId: 'handoff-agent',
        streamId,
        targetAgentId: 'handoff-agent',
        event,
      })
    }

    try {
      send('foreground-stream', { type: 'content_delta', text: 'abandoned partial' })
      vi.advanceTimersByTime(60)
      send('foreground-stream', { type: 'streaming_fallback', cause: 'stream_retry' })
      send('foreground-stream', { type: 'status', state: 'idle' })
      send('background-stream', { type: 'content_start', blockType: 'text' })
      send('background-stream', { type: 'content_delta', text: 'background answer' })
      send('foreground-stream', { type: 'content_delta', text: 'late foreground text' })
      vi.advanceTimersByTime(60)

      const session = useChatStore.getState().sessions[runSessionId]
      expect(session?.streamingText).toBe('background answer')
      expect(session?.messages).not.toEqual(expect.arrayContaining([
        expect.objectContaining({ content: expect.stringContaining('abandoned partial') }),
      ]))
      expect(session?.chatState).toBe('streaming')
    } finally {
      unregister()
      vi.useRealTimers()
    }
  })

  it('replays owner task events that arrive before the run identity is registered', () => {
    const runSessionId = '__subagent__test-session-1__slow-agent'
    useWorkflowStore.setState({ runs: {} })
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession(),
        [runSessionId]: makeSession(),
      },
    })

    for (const [subtype, status] of [
      ['task_started', undefined],
      ['task_progress', undefined],
      ['task_notification', 'failed'],
    ] as const) {
      useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
        type: 'system_notification',
        subtype,
        data: {
          task_id: 'fast-workflow-task',
          tool_use_id: 'fast-workflow-tool',
          owner_agent_id: 'slow-owner',
          task_type: 'local_workflow',
          workflow_name: 'fast-review',
          description: 'Fast nested workflow',
          workflow_progress: [{
            type: 'workflow_agent',
            index: 0,
            label: 'Review fast path',
            state: status ? 'error' : 'progress',
            agentId: 'workflow-agent',
          }],
          ...(status ? { status } : {}),
        },
      })
    }

    expect(
      useChatStore.getState().sessions[TEST_SESSION_ID]
        ?.backgroundAgentTasks?.['fast-workflow-task'],
    ).toBeUndefined()
    expect(
      useChatStore.getState().sessions[runSessionId]
        ?.backgroundAgentTasks?.['fast-workflow-task'],
    ).toBeUndefined()
    expect(runsForSession(useWorkflowStore.getState(), TEST_SESSION_ID)).toEqual([])
    expect(
      runsForOwner(useWorkflowStore.getState(), TEST_SESSION_ID, ['slow-owner']),
    ).toMatchObject([{
      taskId: 'fast-workflow-task',
      workflowName: 'fast-review',
      status: 'failed',
    }])

    const unregister = registerAgentRunSession(
      TEST_SESSION_ID,
      runSessionId,
      ['slow-owner'],
    )
    try {
      expect(
        useChatStore.getState().sessions[runSessionId]
          ?.backgroundAgentTasks?.['fast-workflow-task'],
      ).toMatchObject({
        status: 'failed',
        workflowName: 'fast-review',
      })
    } finally {
      unregister()
      useWorkflowStore.setState({ runs: {} })
    }
  })

  it('does not replay a reused logical Team owner across incarnations', () => {
    const runSessionId = 'team-member:new-incarnation:worker'
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession(),
        [runSessionId]: makeSession(),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_started',
      data: {
        task_id: 'old-team-task',
        tool_use_id: 'old-team-tool',
        owner_agent_id: 'worker@reused-team',
        task_type: 'local_agent',
        description: 'Old incarnation activity',
      },
    })

    const unregister = registerAgentRunSession(
      TEST_SESSION_ID,
      runSessionId,
      ['worker@reused-team'],
      { ownerScopeId: 'new-incarnation' },
    )
    try {
      expect(
        useChatStore.getState().sessions[runSessionId]
          ?.backgroundAgentTasks?.['old-team-task'],
      ).toBeUndefined()

      useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
        type: 'system_notification',
        subtype: 'task_started',
        data: {
          task_id: 'new-team-task',
          tool_use_id: 'new-team-tool',
          owner_agent_id: 'worker@reused-team',
          owner_scope_id: 'new-incarnation',
          task_type: 'local_agent',
          description: 'New incarnation activity',
        },
      })
      expect(
        useChatStore.getState().sessions[runSessionId]
          ?.backgroundAgentTasks?.['new-team-task'],
      ).toMatchObject({ description: 'New incarnation activity' })
    } finally {
      unregister()
    }
  })

  it('tracks background agent task lifecycle without duplicating transcript cards', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-06T00:00:01.000Z'))

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'tool_executing',
        }),
      },
    })

    vi.setSystemTime(new Date('2026-04-06T00:00:02.000Z'))

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_started',
      data: {
        task_id: 'agent-task-1',
        tool_use_id: 'agent-tool-1',
        description: 'Verify the todo app',
        task_type: 'local_agent',
        prompt: 'Run E2E verification',
      },
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.backgroundAgentTasks?.['agent-task-1']).toMatchObject({
      taskId: 'agent-task-1',
      toolUseId: 'agent-tool-1',
      status: 'running',
      description: 'Verify the todo app',
      taskType: 'local_agent',
      prompt: 'Run E2E verification',
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toHaveLength(0)

    vi.setSystemTime(new Date('2026-04-06T00:00:03.000Z'))

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_progress',
      data: {
        task_id: 'agent-task-1',
        tool_use_id: 'agent-tool-1',
        description: 'Verify the todo app',
        summary: 'Running Playwright checks',
        last_tool_name: 'Bash',
        usage: {
          total_tokens: 1200,
          tool_uses: 4,
          duration_ms: 45000,
        },
      },
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.backgroundAgentTasks?.['agent-task-1']).toMatchObject({
      status: 'running',
      summary: 'Running Playwright checks',
      lastToolName: 'Bash',
      usage: {
        totalTokens: 1200,
        toolUses: 4,
        durationMs: 45000,
      },
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toHaveLength(0)

    vi.setSystemTime(new Date('2026-04-06T00:00:04.000Z'))

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_notification',
      data: {
        task_id: 'agent-task-1',
        tool_use_id: 'agent-tool-1',
        status: 'completed',
        summary: 'Found and fixed localStorage corruption.',
        result: 'Root cause was a stale session cache entry.',
        output_file: '/tmp/agent-output.txt',
        usage: {
          total_tokens: 2400,
          tool_uses: 9,
          duration_ms: 120000,
        },
      },
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.backgroundAgentTasks?.['agent-task-1']).toMatchObject({
      status: 'completed',
      summary: 'Found and fixed localStorage corruption.',
      outputFile: '/tmp/agent-output.txt',
      usage: {
        totalTokens: 2400,
        toolUses: 9,
        durationMs: 120000,
      },
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.agentTaskNotifications['agent-tool-1']).toMatchObject({
      status: 'completed',
      summary: 'Found and fixed localStorage corruption.',
      result: 'Root cause was a stale session cache entry.',
      outputFile: '/tmp/agent-output.txt',
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toHaveLength(0)

    vi.setSystemTime(new Date('2026-04-06T00:00:05.000Z'))

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_progress',
      data: {
        task_id: 'agent-task-1',
        tool_use_id: 'agent-tool-1',
        status: 'running',
        summary: 'Resumed review',
      },
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.backgroundAgentTasks?.['agent-task-1']).toMatchObject({
      status: 'running',
      startedAt: new Date('2026-04-06T00:00:05.000Z').getTime(),
      summary: 'Resumed review',
    })

    vi.setSystemTime(new Date('2026-04-06T00:00:06.000Z'))

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_notification',
      data: {
        task_id: 'agent-task-1',
        tool_use_id: 'agent-tool-1',
        status: 'completed',
        summary: 'Second lifecycle complete.',
      },
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.backgroundAgentTasks?.['agent-task-1']).toMatchObject({
      status: 'completed',
      startedAt: new Date('2026-04-06T00:00:05.000Z').getTime(),
      summary: 'Second lifecycle complete.',
    })

    vi.setSystemTime(new Date('2026-04-06T00:00:07.000Z'))

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_notification',
      data: {
        task_id: 'agent-task-1',
        tool_use_id: 'agent-tool-1',
        status: 'completed',
        summary: 'Third lifecycle complete without progress.',
        result: 'The resumed agent finished without using another tool.',
      },
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.backgroundAgentTasks?.['agent-task-1']).toMatchObject({
      status: 'completed',
      startedAt: new Date('2026-04-06T00:00:07.000Z').getTime(),
      summary: 'Third lifecycle complete without progress.',
      result: 'The resumed agent finished without using another tool.',
    })
    vi.useRealTimers()
  })

  it('drops teammate-owned lifecycle from root state while preserving root SubAgents', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ chatState: 'idle' }),
      },
    })

    const sendTaskEvent = (
      subtype: 'task_started' | 'task_notification',
      taskId: string,
      ownerAgentId?: string,
      taskType = 'local_agent',
    ) => {
      useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
        type: 'system_notification',
        subtype,
        data: {
          task_id: taskId,
          tool_use_id: 'shared-leaf-tool',
          task_type: taskType,
          description: taskId === 'root-agent-task' ? 'Root SubAgent' : 'Member SubAgent',
          ...(ownerAgentId ? { owner_agent_id: ownerAgentId } : {}),
          ...(subtype === 'task_notification' ? { status: 'completed' } : {}),
        },
      })
    }

    sendTaskEvent('task_started', 'root-agent-task')
    sendTaskEvent('task_notification', 'root-agent-task')
    const rootTabUpdateCount = updateTabStatusMock.mock.calls.length
    sendTaskEvent('task_started', 'member-agent-task', 'provider-turn-id')
    sendTaskEvent('task_notification', 'member-agent-task', 'provider-turn-id')
    sendTaskEvent(
      'task_started',
      'in-process-teammate-task',
      'provider-analyzer@release-audit',
      'in_process_teammate',
    )

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]!
    expect(Object.keys(session.backgroundAgentTasks ?? {})).toEqual(['root-agent-task'])
    const rootNotifications = Object.values(session.agentTaskNotifications)
    expect(rootNotifications).toHaveLength(1)
    expect(rootNotifications[0]).toMatchObject({ taskId: 'root-agent-task' })
    expect(rootNotifications[0]?.ownerAgentId).toBeUndefined()
    expect(session.messages.filter((message) => message.type === 'background_task')).toEqual([])
    expect(updateTabStatusMock).toHaveBeenCalledTimes(rootTabUpdateCount)

    const model = buildSessionActivityModel({
      sessionId: TEST_SESSION_ID,
      messages: [],
      tasks: [],
      completedAndDismissed: false,
      backgroundTasks: Object.values(session.backgroundAgentTasks ?? {}),
      agentNotifications: Object.values(session.agentTaskNotifications),
    })
    expect(model.sections.subagents.rows).toEqual([
      expect.objectContaining({ taskId: 'root-agent-task', label: 'Root SubAgent' }),
    ])
  })

  it('keeps idle chat state while marking the tab running for background task start and progress', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_started',
      data: {
        task_id: 'agent-task-1',
        tool_use_id: 'agent-tool-1',
        description: 'Verify the todo app',
        task_type: 'local_agent',
      },
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.chatState).toBe('idle')
    expect(updateTabStatusMock).toHaveBeenLastCalledWith(TEST_SESSION_ID, 'running')

    updateTabStatusMock.mockClear()

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_progress',
      data: {
        task_id: 'agent-task-1',
        tool_use_id: 'agent-tool-1',
        summary: 'Still reviewing',
      },
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.chatState).toBe('idle')
    expect(updateTabStatusMock).toHaveBeenLastCalledWith(TEST_SESSION_ID, 'running')
  })

  it('keeps non-agent background tasks visible and updates the existing transcript card', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-06T00:00:01.000Z'))

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession(),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_started',
      data: {
        task_id: 'shell-task-1',
        tool_use_id: 'shell-tool-1',
        description: 'Run desktop checks',
        task_type: 'local_bash',
      },
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      {
        type: 'background_task',
        task: {
          taskId: 'shell-task-1',
          toolUseId: 'shell-tool-1',
          status: 'running',
          taskType: 'local_bash',
          description: 'Run desktop checks',
        },
      },
    ])
    const insertedTaskTimestamp = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages[0]?.timestamp

    vi.setSystemTime(new Date('2026-04-06T00:00:02.000Z'))

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_progress',
      data: {
        task_id: 'shell-task-1',
        tool_use_id: 'shell-tool-1',
        description: 'Run desktop checks',
        summary: 'Running Vitest',
        last_tool_name: 'Bash',
        task_type: 'local_bash',
      },
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.messages).toHaveLength(1)
    expect(session?.messages[0]).toMatchObject({
      type: 'background_task',
      task: {
        taskId: 'shell-task-1',
        status: 'running',
        summary: 'Running Vitest',
        lastToolName: 'Bash',
      },
    })
    expect(session?.messages[0]?.timestamp).toBe(insertedTaskTimestamp)
    vi.useRealTimers()
  })

  it('marks a background shell task stopped when TaskStop returns before a task notification', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-19T13:34:19.000Z'))

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession(),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_started',
      data: {
        task_id: 'shell-task-1',
        tool_use_id: 'shell-tool-1',
        description: 'Start tap proxy',
        task_type: 'local_bash',
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_use_complete',
      toolName: 'TaskStop',
      toolUseId: 'task-stop-1',
      input: { task_id: 'shell-task-1' },
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_result',
      toolUseId: 'task-stop-1',
      isError: false,
      content: JSON.stringify({
        message: 'Successfully stopped task: shell-task-1 (tap proxy)',
        task_id: 'shell-task-1',
        task_type: 'local_bash',
        command: 'tap proxy',
      }),
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.backgroundAgentTasks?.['shell-task-1']).toMatchObject({
      status: 'stopped',
      taskType: 'local_bash',
      description: 'tap proxy',
    })
    expect(session?.messages.find((message) => message.type === 'background_task')).toMatchObject({
      type: 'background_task',
      task: {
        taskId: 'shell-task-1',
        status: 'stopped',
        taskType: 'local_bash',
        description: 'tap proxy',
      },
    })

    vi.useRealTimers()
  })

  it('removes stale agent task transcript cards by matching tool use id', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [{
            id: 'background-task-old-agent-task',
            type: 'background_task',
            timestamp: 1,
            task: {
              taskId: 'old-agent-task',
              toolUseId: 'agent-tool-1',
              status: 'running',
              taskType: 'local_agent',
              startedAt: 1,
              updatedAt: 1,
            },
          }],
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_started',
      data: {
        task_id: 'new-agent-task',
        tool_use_id: 'agent-tool-1',
        task_type: 'local_agent',
        description: 'Review app',
      },
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toHaveLength(0)
  })

  it('keeps auto-dream background tasks out of the transcript while tracking lifecycle', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-06T00:00:01.000Z'))

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession(),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_started',
      data: {
        task_id: 'dream-task-1',
        task_type: 'dream',
        description: 'dreaming',
      },
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.backgroundAgentTasks?.['dream-task-1']).toMatchObject({
      taskId: 'dream-task-1',
      status: 'running',
      taskType: 'dream',
      description: 'dreaming',
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toHaveLength(0)

    vi.setSystemTime(new Date('2026-04-06T00:00:02.000Z'))

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_notification',
      data: {
        task_id: 'dream-task-1',
        status: 'completed',
        summary: 'Auto-dream completed',
      },
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.backgroundAgentTasks?.['dream-task-1']).toMatchObject({
      status: 'completed',
      taskType: 'dream',
      summary: 'Auto-dream completed',
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toHaveLength(0)

    vi.useRealTimers()
  })

  it('requests a background task stop and waits for the terminal event', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          backgroundAgentTasks: {
            'bash-task-1': {
              taskId: 'bash-task-1',
              taskType: 'local_bash',
              status: 'running',
              startedAt: 1,
              updatedAt: 1,
            },
          },
        }),
      },
    })

    useChatStore.getState().stopBackgroundTask(TEST_SESSION_ID, 'bash-task-1')

    expect(sendMock).toHaveBeenCalledWith(TEST_SESSION_ID, {
      type: 'stop_background_task',
      taskId: 'bash-task-1',
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.stoppingBackgroundTaskIds).toEqual({
      'bash-task-1': true,
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.backgroundAgentTasks?.['bash-task-1']?.status).toBe('running')

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_notification',
      data: {
        task_id: 'bash-task-1',
        status: 'stopped',
        summary: 'Sleep stopped',
      },
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.backgroundAgentTasks?.['bash-task-1']?.status).toBe('stopped')
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.stoppingBackgroundTaskIds).toEqual({})
  })

  it('clears the pending stop marker when the server rejects the request', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          backgroundAgentTasks: {
            'bash-task-1': {
              taskId: 'bash-task-1',
              taskType: 'local_bash',
              status: 'running',
              startedAt: 1,
              updatedAt: 1,
            },
          },
          stoppingBackgroundTaskIds: { 'bash-task-1': true },
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'background_task_stop_failed',
      taskId: 'bash-task-1',
      message: 'Task is not running',
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.stoppingBackgroundTaskIds).toEqual({})
    expect(session?.messages.at(-1)).toMatchObject({
      type: 'error',
      code: 'STOP_BACKGROUND_TASK_FAILED',
      message: 'Task is not running',
    })
  })

  it('does not surface a stop error when the task already finished naturally', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          messages: [{ id: 'done', type: 'assistant_text', content: 'Done', timestamp: 1 }],
          backgroundAgentTasks: {
            'bash-task-1': {
              taskId: 'bash-task-1',
              taskType: 'local_bash',
              status: 'completed',
              startedAt: 1,
              updatedAt: 2,
            },
          },
          stoppingBackgroundTaskIds: { 'bash-task-1': true },
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'background_task_stop_failed',
      taskId: 'bash-task-1',
      message: 'Task is not running',
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.stoppingBackgroundTaskIds).toEqual({})
    expect(session?.messages).toHaveLength(1)
  })

  it('replays a cold reconnect stop failure after task history hydrates', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [],
      taskNotifications: [],
    })
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          historyStatus: 'loading',
          backgroundAgentTasks: {},
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'background_task_stop_failed',
      taskId: 'agent-task-cold-reconnect',
      message: 'Remote archive could not be confirmed',
    })
    expect(
      useChatStore.getState().sessions[TEST_SESSION_ID]?.pendingBackgroundTaskStopFailures,
    ).toEqual({
      'agent-task-cold-reconnect': 'Remote archive could not be confirmed',
    })

    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [TEST_SESSION_ID]: {
          ...state.sessions[TEST_SESSION_ID]!,
          backgroundAgentTasks: {
            'agent-task-cold-reconnect': {
              taskId: 'agent-task-cold-reconnect',
              toolUseId: 'agent-tool-cold-reconnect',
              taskType: 'remote_agent',
              status: 'running',
              startedAt: 1,
              updatedAt: 2,
            },
          },
        },
      },
    }))
    await useChatStore.getState().loadHistory(TEST_SESSION_ID)

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.pendingBackgroundTaskStopFailures).toEqual({})
    expect(session?.backgroundAgentTasks?.['agent-task-cold-reconnect']?.status).toBe('running')
    expect(session?.messages.at(-1)).toMatchObject({
      type: 'error',
      code: 'STOP_BACKGROUND_TASK_FAILED',
      message: 'Remote archive could not be confirmed',
    })
  })

  it('surfaces a cold reconnect stop failure when task history fails to load', async () => {
    let rejectHistory!: (error: Error) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((_resolve, reject) => {
      rejectHistory = reject
    }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          backgroundAgentTasks: {},
        }),
      },
    })

    const historyLoad = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('loading')

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'background_task_stop_failed',
      taskId: 'agent-task-missing-history',
      message: 'Agent could not be stopped',
    })
    rejectHistory(new Error('History unavailable'))
    await historyLoad

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.historyStatus).toBe('error')
    expect(session?.historyError).toBe('History unavailable')
    expect(session?.pendingBackgroundTaskStopFailures).toEqual({})
    expect(session?.messages.at(-1)).toMatchObject({
      type: 'error',
      code: 'STOP_BACKGROUND_TASK_FAILED',
      message: 'Agent could not be stopped',
    })
  })

  it('surfaces a failed cold request without discarding a concurrent live turn', async () => {
    let rejectHistory!: (error: Error) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((_resolve, reject) => {
      rejectHistory = reject
    }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ chatState: 'idle' }),
      },
    })

    const historyLoad = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('loading')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'user_message_replay',
      content: 'A newer externally started turn',
    })

    rejectHistory(new Error('Stale history failed'))
    await historyLoad

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.historyStatus).toBe('error')
    expect(session?.historyError).toBe('Stale history failed')
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'user_text',
      content: 'A newer externally started turn',
    }))
  })

  it('explains an oversized history response instead of a bare parse error', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockRejectedValueOnce(
      new ApiResponseParseError({
        bytes: 541_817_705,
        readChars: 0,
        contentType: 'application/json',
      }),
    )
    useChatStore.setState({
      sessions: { [TEST_SESSION_ID]: makeSession({ chatState: 'idle' }) },
    })

    await useChatStore.getState().loadHistory(TEST_SESSION_ID)

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.historyStatus).toBe('error')
    // Chromium turns a body past its string limit into an empty string, so the
    // raw failure reads "Unexpected end of JSON input" — which tells nobody
    // anything. Say what happened instead.
    expect(session?.historyError).toBe(t('session.historyTooLarge'))
  })

  it('flushes a cached stop failure when a task start makes history stale', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[]; taskNotifications: [] }) => void
    let resolveReload!: (value: { messages: MessageEntry[]; taskNotifications: [] }) => void
    vi.mocked(sessionsApi.getFullHistory)
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveHistory = resolve
      }))
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveReload = resolve
      }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ chatState: 'idle' }),
      },
    })

    const historyLoad = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'background_task_stop_failed',
      taskId: 'agent-task-cold-order',
      message: 'Agent was still starting',
    })
    expect(
      useChatStore.getState().sessions[TEST_SESSION_ID]?.pendingBackgroundTaskStopFailures,
    ).toEqual({ 'agent-task-cold-order': 'Agent was still starting' })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_started',
      data: {
        task_id: 'agent-task-cold-order',
        tool_use_id: 'agent-tool-cold-order',
        task_type: 'local_agent',
        description: 'Late task start',
      },
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })
    resolveHistory({ messages: [], taskNotifications: [] })
    await historyLoad

    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })
    resolveReload({
      messages: [{
        id: 'stale-reload-answer',
        type: 'assistant',
        timestamp: '2026-07-10T00:00:00.000Z',
        content: [{ type: 'text', text: 'stale reload answer' }],
      }],
      taskNotifications: [],
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.historyStatus).toBe('ready')
    expect(session?.pendingBackgroundTaskStopFailures).toEqual({})
    expect(session?.backgroundAgentTasks?.['agent-task-cold-order']?.status).toBe('running')
    expect(session?.messages.at(-1)).toMatchObject({
      type: 'error',
      code: 'STOP_BACKGROUND_TASK_FAILED',
      message: 'Agent was still starting',
    })
    expect(session?.messages).not.toContainEqual(expect.objectContaining({
      type: 'assistant_text',
      content: 'stale reload answer',
    }))
  })

  it('clears local desktop chat state when the server confirms /clear', () => {
    vi.useFakeTimers()

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: {
          messages: [
            { id: 'u1', type: 'user_text', content: '/clear', timestamp: Date.now() },
            { id: 'a1', type: 'assistant_text', content: 'old context', timestamp: Date.now() },
          ],
          chatState: 'thinking',
          connectionState: 'connected',
          streamingText: 'pending',
          streamingToolInput: 'tool',
          activeToolUseId: 'tool-1',
          activeToolName: 'Read',
          activeThinkingId: 'thinking-1',
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 12, output_tokens: 34 },
          streamingResponseChars: 999,
          elapsedSeconds: 5,
          statusVerb: 'Thinking',
          slashCommands: [],
          agentTaskNotifications: {},
          queuedUserMessages: [{
            id: 'queued-before-clear',
            content: 'do not replay after clear',
            displayContent: 'do not replay after clear',
            attachments: [],
            createdAt: Date.now(),
          }],
          elapsedTimer: null,
        },
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_delta',
      text: 'stale throttled delta',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'session_cleared',
      message: 'Conversation cleared',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 0, output_tokens: 0 },
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.messages).toEqual([])
    expect(session?.queuedUserMessages).toEqual([])
    expect(sendMock).not.toHaveBeenCalledWith(TEST_SESSION_ID, {
      type: 'user_message',
      content: 'do not replay after clear',
      attachments: [],
    })
    expect(session?.streamingText).toBe('')
    expect(session?.chatState).toBe('idle')
    expect(session?.tokenUsage).toEqual({ input_tokens: 0, output_tokens: 0 })
    expect(session?.streamingResponseChars).toBe(0)
    expect(session?.slashCommands).toEqual([])
    expect(clearTasksMock).toHaveBeenCalledWith(TEST_SESSION_ID)
    expect(updateSessionTitleMock).toHaveBeenCalledWith(TEST_SESSION_ID, 'New Session')
    expect(updateSessionMessageCountMock).toHaveBeenCalledWith(TEST_SESSION_ID, 0)

    vi.advanceTimersByTime(60)
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.streamingText).toBe('')
    vi.useRealTimers()
  })

  it('does not restore cleared messages or tasks from an in-flight history load', async () => {
    let resolveHistory!: (value: {
      messages: MessageEntry[]
      taskNotifications: Array<{
        taskId: string
        toolUseId: string
        status: 'completed'
        summary: string
        timestamp: string
      }>
    }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          messages: [{ id: 'old-user', type: 'user_text', content: 'old turn', timestamp: 1 }],
          backgroundAgentTasks: {
            'old-agent': {
              taskId: 'old-agent',
              toolUseId: 'old-agent-tool',
              taskType: 'local_agent',
              status: 'running',
              startedAt: 1,
              updatedAt: 2,
            },
          },
        }),
      },
    })

    const historyLoad = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('loading')
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'session_cleared',
      message: 'Conversation cleared',
    })

    resolveHistory({
      messages: [
        {
          id: 'stale-user',
          type: 'user',
          timestamp: '2026-07-10T00:00:00.000Z',
          content: 'stale prompt',
        },
        {
          id: 'stale-assistant',
          type: 'assistant',
          timestamp: '2026-07-10T00:00:01.000Z',
          content: [{ type: 'text', text: 'stale answer' }],
        },
      ],
      taskNotifications: [{
        taskId: 'old-agent',
        toolUseId: 'old-agent-tool',
        status: 'completed',
        summary: 'Stale task completion',
        timestamp: '2026-07-10T00:00:02.000Z',
      }],
    })
    await historyLoad

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.messages).toEqual([])
    expect(session?.backgroundAgentTasks).toEqual({})
    expect(session?.agentTaskNotifications).toEqual({})
    expect(session?.historyStatus).toBe('ready')
  })

  it('settles history state when clearMessages invalidates an in-flight load', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          historyStatus: 'idle',
          historyHydrated: false,
          historyError: 'old error',
          messages: [{
            id: 'message-before-local-clear',
            type: 'assistant_text',
            content: 'clear this message',
            timestamp: 1,
          }],
        }),
      },
    })

    const historyLoad = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('loading')
    useChatStore.getState().clearMessages(TEST_SESSION_ID)

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]).toMatchObject({
      messages: [],
      historyStatus: 'ready',
      historyHydrated: true,
      historyError: null,
    })

    resolveHistory({
      messages: [{
        id: 'stale-after-local-clear',
        type: 'assistant',
        timestamp: '2026-09-02T00:00:00.000Z',
        content: 'must not return after local clear',
      }],
    })
    await historyLoad

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]).toMatchObject({
      messages: [],
      historyStatus: 'ready',
      historyHydrated: true,
      historyError: null,
    })
  })

  it('clears local message state for only the requested session', () => {
    useChatStore.setState({
      sessions: {
        'session-a': makeSession({
          messages: [{ id: 'a1', type: 'assistant_text', content: 'A old', timestamp: 1 }],
          streamingText: 'A pending',
        }),
        'session-b': makeSession({
          messages: [{ id: 'b1', type: 'assistant_text', content: 'B old', timestamp: 1 }],
          streamingText: 'B pending',
        }),
      },
    })

    useChatStore.getState().clearMessages('session-a')

    expect(useChatStore.getState().sessions['session-a']?.messages).toEqual([])
    expect(useChatStore.getState().sessions['session-a']?.streamingText).toBe('')
    expect(useChatStore.getState().sessions['session-b']?.messages).toMatchObject([
      { content: 'B old' },
    ])
  })

  it('renders compact boundary notifications as compact summary cards', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: {
          messages: [
            { id: 'old-user', type: 'user_text', content: 'Build the billing import flow', timestamp: 1 },
            { id: 'old-assistant', type: 'assistant_text', content: 'Implemented the flow.', timestamp: 2 },
          ],
          chatState: 'idle',
          connectionState: 'connected',
          streamingText: '',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 0,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'compact_boundary',
      message: 'Context compacted',
      data: { trigger: 'auto', pre_tokens: 120000 },
    })

    const messages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages ?? []
    expect(messages).toHaveLength(3)
    expect(messages).toMatchObject([
      { id: 'old-user', type: 'user_text', content: 'Build the billing import flow' },
      { id: 'old-assistant', type: 'assistant_text', content: 'Implemented the flow.' },
      {
        type: 'compact_summary',
        title: 'Context compacted',
        trigger: 'auto',
        preTokens: 120000,
      },
    ])
    // The context usage indicator watches this counter to force an
    // immediate post-compact refresh (#743). The seeded session state above
    // intentionally lacks compactCount (legacy persisted shape) — the bump
    // must tolerate that.
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.compactCount).toBe(1)

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'compact_boundary',
      message: 'Context compacted',
      data: { trigger: 'manual' },
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.compactCount).toBe(2)
  })

  it('attaches compact summary content to the latest compact card', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: {
          messages: [],
          chatState: 'compacting',
          connectionState: 'connected',
          streamingText: '',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 0,
          statusVerb: 'Compacting conversation',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'compact_boundary',
      message: 'Context compacted',
      data: { trigger: 'manual' },
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'compact_summary',
      message: [
        'This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.',
        '',
        'Implemented the billing report and verified export behavior.',
        '',
        'If you need specific details from before compaction (like exact code snippets, error messages, or content you generated), read the full transcript at: /tmp/session.jsonl',
      ].join('\n'),
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.chatState).toBe('thinking')
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      {
        type: 'compact_summary',
        trigger: 'manual',
        summary: 'Implemented the billing report and verified export behavior.',
      },
    ])
  })

  it('tracks compacting status as an active chat state', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: {
          messages: [
            { id: 'old-user', type: 'user_text', content: 'old context', timestamp: 1 },
          ],
          chatState: 'thinking',
          connectionState: 'connected',
          streamingText: '',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 0,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'status',
      state: 'compacting',
      verb: 'Compacting conversation',
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.chatState).toBe('compacting')
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.statusVerb).toBe('Compacting conversation')
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      {
        id: 'old-user',
        type: 'user_text',
        content: 'old context',
      },
      {
        type: 'compact_summary',
        phase: 'compacting',
      },
    ])
    expect(updateTabStatusMock).toHaveBeenLastCalledWith(TEST_SESSION_ID, 'running')
  })

  it('removes the transient compacting card when compaction is canceled', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: {
          messages: [
            { id: 'old-user', type: 'user_text', content: 'old context', timestamp: 1 },
          ],
          chatState: 'thinking',
          connectionState: 'connected',
          streamingText: '',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 0,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'status',
      state: 'compacting',
      verb: 'Compacting conversation',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'error',
      message: 'Compaction canceled.',
      code: 'aborted',
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.statusVerb).toBe('')
    expect(session?.messages).toMatchObject([
      {
        id: 'old-user',
        type: 'user_text',
        content: 'old context',
      },
      {
        type: 'error',
        message: 'Compaction canceled.',
      },
    ])
    expect(session?.messages.some((message) => message.type === 'compact_summary' && message.phase === 'compacting')).toBe(false)
    expect(updateTabStatusMock).toHaveBeenLastCalledWith(TEST_SESSION_ID, 'error')
  })

  it('preserves business error codes from server error messages', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [],
          chatState: 'streaming',
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'error',
      message: 'This model does not support images.',
      code: 'invalid_request',
      businessErrorCode: 'image_unsupported',
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.messages[session.messages.length - 1]).toMatchObject({
      type: 'error',
      message: 'This model does not support images.',
      code: 'invalid_request',
      businessErrorCode: 'image_unsupported',
    })
  })

  it('removes the transient compacting card when compacting status ends without a boundary', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: {
          messages: [
            { id: 'old-user', type: 'user_text', content: 'old context', timestamp: 1 },
          ],
          chatState: 'thinking',
          connectionState: 'connected',
          streamingText: '',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 0,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'status',
      state: 'compacting',
      verb: 'Compacting conversation',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'status',
      state: 'thinking',
      verb: 'Thinking',
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.chatState).toBe('thinking')
    expect(session?.messages).toMatchObject([
      {
        id: 'old-user',
        type: 'user_text',
        content: 'old context',
      },
    ])
    expect(session?.messages.some((message) => message.type === 'compact_summary' && message.phase === 'compacting')).toBe(false)
    expect(updateTabStatusMock).toHaveBeenLastCalledWith(TEST_SESSION_ID, 'running')
  })

  it('carries live compaction progress on the tail divider without losing its start time', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(1_000_000)
      useChatStore.setState({
        sessions: {
          [TEST_SESSION_ID]: makeSession({
            chatState: 'thinking',
            messages: [{ id: 'old-user', type: 'user_text', content: 'old context', timestamp: 1 }],
          }),
        },
      })
      const store = useChatStore.getState()
      const tailDivider = () => {
        const messages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages ?? []
        const dividers = messages.filter((message) => message.type === 'compact_summary')
        expect(dividers).toHaveLength(messages.length - 1)
        return messages[messages.length - 1]
      }

      store.handleServerMessage(TEST_SESSION_ID, { type: 'status', state: 'compacting', verb: 'Compacting conversation' })
      expect(tailDivider()).toEqual(expect.objectContaining({ type: 'compact_summary', phase: 'compacting', timestamp: 1_000_000 }))
      expect(tailDivider()).not.toHaveProperty('outputChars')

      vi.setSystemTime(1_005_000)
      store.handleServerMessage(TEST_SESSION_ID, {
        type: 'status', state: 'compacting', verb: 'Compacting conversation', compactProgress: { outputChars: 1_200 },
      })
      expect(tailDivider()).toMatchObject({ phase: 'compacting', outputChars: 1_200, timestamp: 1_000_000 })

      // The 30s CLI keep-alive re-sends a bare compacting status; it must not
      // wipe the progress already shown.
      vi.setSystemTime(1_030_000)
      store.handleServerMessage(TEST_SESSION_ID, { type: 'status', state: 'compacting', verb: 'Compacting conversation' })
      expect(tailDivider()).toMatchObject({ phase: 'compacting', outputChars: 1_200, timestamp: 1_000_000 })

      store.handleServerMessage(TEST_SESSION_ID, {
        type: 'status', state: 'compacting', verb: 'Compacting conversation', compactProgress: { outputChars: 3_400 },
      })
      expect(tailDivider()).toMatchObject({ outputChars: 3_400, timestamp: 1_000_000 })

      store.handleServerMessage(TEST_SESSION_ID, {
        type: 'system_notification', subtype: 'compact_boundary', message: 'Context compacted', data: { trigger: 'auto' },
      })
      expect(tailDivider()).toMatchObject({ phase: 'complete', trigger: 'auto', timestamp: 1_000_000 })
      expect(tailDivider()).not.toHaveProperty('outputChars')

      // A later compaction gets its own divider and start time, with no
      // leftover progress from the finished one.
      vi.setSystemTime(2_000_000)
      store.handleServerMessage(TEST_SESSION_ID, { type: 'status', state: 'compacting', verb: 'Compacting conversation' })
      const messages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages ?? []
      expect(messages).toHaveLength(3)
      expect(messages[1]).toMatchObject({ type: 'compact_summary', phase: 'complete', timestamp: 1_000_000 })
      expect(messages[2]).toMatchObject({ type: 'compact_summary', phase: 'compacting', timestamp: 2_000_000 })
      expect(messages[2]).not.toHaveProperty('outputChars')
    } finally {
      useChatStore.getState().handleServerMessage(TEST_SESSION_ID, { type: 'status', state: 'idle' })
      vi.useRealTimers()
    }
  })

  it('starts an elapsed timer when a reconnected session reports running status', () => {
    vi.useFakeTimers()

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          elapsedSeconds: 0,
          elapsedTimer: null,
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'status',
      state: 'thinking',
      verb: 'Thinking',
    })

    vi.advanceTimersByTime(2100)

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.elapsedSeconds).toBe(2)

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'status',
      state: 'idle',
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.elapsedTimer).toBeNull()

    vi.runOnlyPendingTimers()
    vi.useRealTimers()
  })

  it('reloads authoritative history when a reconnect finds the turn already idle', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockClear()
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [
        {
          id: 'completed-assistant',
          type: 'assistant',
          timestamp: '2026-07-10T00:00:00.000Z',
          content: [{ type: 'text', text: 'Finished while the socket was offline.' }],
        },
      ],
    })
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'thinking',
          streamingText: 'stale partial',
          messages: [{ id: 'user-1', type: 'user_text', content: 'long task', timestamp: 1 }],
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })

    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toContainEqual(
        expect.objectContaining({
          type: 'assistant_text',
          content: 'Finished while the socket was offline.',
        }),
      )
    })
    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(sessionsApi.getFullHistory).toHaveBeenCalledWith(TEST_SESSION_ID, expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect(session?.streamingText).toBe('')
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'assistant_text',
      content: 'Finished while the socket was offline.',
    }))
  })

  it('reconciles a persisted stopped SubAgent after its terminal event was missed offline', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockClear()
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [],
      taskNotifications: [
        {
          taskId: 'agent-task-1',
          toolUseId: 'agent-tool-1',
          status: 'stopped',
          summary: 'Agent was stopped while the renderer was offline',
          timestamp: '2026-07-10T00:00:00.000Z',
        },
      ],
    })
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          stopAllSubagentsRequested: true,
          backgroundAgentTasks: {
            'agent-task-1': {
              taskId: 'agent-task-1',
              toolUseId: 'agent-tool-1',
              status: 'running',
              taskType: 'local_agent',
              description: 'Review screenshots',
              startedAt: 1,
              updatedAt: 2,
            },
          },
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
      activeBackgroundTaskIds: [],
    })

    await vi.waitFor(() => {
      expect(
        useChatStore.getState().sessions[TEST_SESSION_ID]
          ?.backgroundAgentTasks?.['agent-task-1']?.status,
      ).toBe('stopped')
    })
    expect(sessionsApi.getFullHistory).toHaveBeenCalledWith(TEST_SESSION_ID, expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect(updateTabStatusMock).toHaveBeenLastCalledWith(TEST_SESSION_ID, 'idle')
  })

  it('keeps a genuinely running SubAgent when idle reconnect history has no terminal event', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockClear()
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [],
      taskNotifications: [],
    })
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          backgroundAgentTasks: {
            'agent-task-1': {
              taskId: 'agent-task-1',
              toolUseId: 'agent-tool-1',
              status: 'running',
              taskType: 'local_agent',
              description: 'Still reviewing screenshots',
              startedAt: 1,
              updatedAt: 2,
            },
          },
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
      activeBackgroundTaskIds: ['agent-task-1'],
    })

    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledWith(TEST_SESSION_ID, expect.objectContaining({ signal: expect.any(AbortSignal) }))
      expect(updateTabStatusMock).toHaveBeenLastCalledWith(TEST_SESSION_ID, 'running')
    })
    expect(
      useChatStore.getState().sessions[TEST_SESSION_ID]
        ?.backgroundAgentTasks?.['agent-task-1']?.status,
    ).toBe('running')
  })

  it('settles a stale H5 SubAgent when reconnect says no background task is still active', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockClear()
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [],
      taskNotifications: [],
    })
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          backgroundAgentTasks: {
            'agent-task-missed-terminal': {
              taskId: 'agent-task-missed-terminal',
              toolUseId: 'agent-tool-missed-terminal',
              status: 'running',
              taskType: 'local_agent',
              description: 'Finished while H5 was offline',
              startedAt: 1,
              updatedAt: 2,
            },
          },
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
      activeBackgroundTaskIds: [],
    })

    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledWith(TEST_SESSION_ID, expect.objectContaining({ signal: expect.any(AbortSignal) }))
      expect(updateTabStatusMock).toHaveBeenLastCalledWith(TEST_SESSION_ID, 'idle')
    })
    expect(
      useChatStore.getState().sessions[TEST_SESSION_ID]
        ?.backgroundAgentTasks?.['agent-task-missed-terminal']?.status,
    ).toBe('completed')
  })

  it('settles a stale background Bash task when reconnect reports no active process', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockClear()
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [],
      taskNotifications: [],
    })
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          backgroundAgentTasks: {
            bqngtpsp2: {
              taskId: 'bqngtpsp2',
              toolUseId: 'bash-tool-1',
              status: 'running',
              taskType: 'shell',
              description: 'Background Bash command',
              startedAt: 1,
              updatedAt: 2,
            },
          },
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
      activeBackgroundTaskIds: [],
    })

    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledWith(TEST_SESSION_ID, expect.objectContaining({ signal: expect.any(AbortSignal) }))
      expect(updateTabStatusMock).toHaveBeenLastCalledWith(TEST_SESSION_ID, 'idle')
    })
    expect(
      useChatStore.getState().sessions[TEST_SESSION_ID]
        ?.backgroundAgentTasks?.bqngtpsp2?.status,
    ).toBe('completed')
  })

  it('does not let an older persisted terminal overwrite a new lifecycle with the same Agent id', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockClear()
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [],
      taskNotifications: [
        {
          taskId: 'agent-task-reused',
          toolUseId: 'agent-tool-reused',
          status: 'stopped',
          summary: 'Previous lifecycle stopped',
          timestamp: '2026-07-10T00:00:00.000Z',
        },
      ],
    })
    const newLifecycleStartedAt = new Date('2026-07-11T00:00:00.000Z').getTime()
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          backgroundAgentTasks: {
            'agent-task-reused': {
              taskId: 'agent-task-reused',
              toolUseId: 'agent-tool-reused',
              status: 'running',
              taskType: 'local_agent',
              description: 'New lifecycle is still reviewing',
              startedAt: newLifecycleStartedAt,
              updatedAt: newLifecycleStartedAt,
            },
          },
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })

    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledWith(TEST_SESSION_ID, expect.objectContaining({ signal: expect.any(AbortSignal) }))
      expect(updateTabStatusMock).toHaveBeenLastCalledWith(TEST_SESSION_ID, 'running')
    })
    expect(
      useChatStore.getState().sessions[TEST_SESSION_ID]
        ?.backgroundAgentTasks?.['agent-task-reused']?.status,
    ).toBe('running')
  })

  it('lets fresh reconnect reconciliation follow an older in-flight history load', async () => {
    let resolveOlderHistory!: (value: { messages: MessageEntry[]; taskNotifications: [] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockClear()
    vi.mocked(sessionsApi.getFullHistory)
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveOlderHistory = resolve
      }))
      .mockResolvedValueOnce({
        messages: [],
        taskNotifications: [
          {
            taskId: 'agent-task-history-order',
            toolUseId: 'agent-tool-history-order',
            status: 'stopped',
            summary: 'Fresh history observed the stopped Agent',
            timestamp: '2026-07-12T00:00:00.000Z',
          },
        ],
      })
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          backgroundAgentTasks: {
            'agent-task-history-order': {
              taskId: 'agent-task-history-order',
              toolUseId: 'agent-tool-history-order',
              status: 'running',
              taskType: 'local_agent',
              startedAt: 1,
              updatedAt: 2,
            },
          },
        }),
      },
    })

    const olderLoad = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })
    resolveOlderHistory({ messages: [], taskNotifications: [] })
    await olderLoad

    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
      expect(
        useChatStore.getState().sessions[TEST_SESSION_ID]
          ?.backgroundAgentTasks?.['agent-task-history-order']?.status,
      ).toBe('stopped')
    })
  })

  it('does not let an older concurrent reload overwrite the latest history snapshot', async () => {
    let resolveOlderReload!: (value: { messages: MessageEntry[]; taskNotifications: [] }) => void
    let resolveLatestReload!: (value: { messages: MessageEntry[]; taskNotifications: [] }) => void
    vi.mocked(sessionsApi.getFullHistory)
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveOlderReload = resolve
      }))
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveLatestReload = resolve
      }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          backgroundAgentTasks: {
            'agent-task-concurrent-reload': {
              taskId: 'agent-task-concurrent-reload',
              toolUseId: 'agent-tool-concurrent-reload',
              taskType: 'local_agent',
              status: 'running',
              startedAt: 1,
              updatedAt: 2,
            },
          },
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })

    resolveLatestReload({
      messages: [{
        id: 'latest-history-answer',
        type: 'assistant',
        timestamp: '2026-07-12T00:00:01.000Z',
        content: [{ type: 'text', text: 'latest history answer' }],
      }],
      taskNotifications: [],
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toContainEqual(
        expect.objectContaining({
          type: 'assistant_text',
          content: 'latest history answer',
        }),
      )
    })

    resolveOlderReload({
      messages: [{
        id: 'older-history-answer',
        type: 'assistant',
        timestamp: '2026-07-12T00:00:00.000Z',
        content: [{ type: 'text', text: 'older history answer' }],
      }],
      taskNotifications: [],
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const messages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages ?? []
    expect(messages).toContainEqual(expect.objectContaining({
      type: 'assistant_text',
      content: 'latest history answer',
    }))
    expect(messages).not.toContainEqual(expect.objectContaining({
      type: 'assistant_text',
      content: 'older history answer',
    }))
  })

  it('does not let delayed idle task reconciliation overwrite a newly sent turn', async () => {
    let resolveHistory!: (value: {
      messages: MessageEntry[]
      taskNotifications: Array<{
        taskId: string
        toolUseId: string
        status: 'stopped'
        summary: string
        timestamp: string
      }>
    }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          stopAllSubagentsRequested: true,
          messages: [{ id: 'old-user', type: 'user_text', content: 'old turn', timestamp: 1 }],
          backgroundAgentTasks: {
            'agent-task-1': {
              taskId: 'agent-task-1',
              toolUseId: 'agent-tool-1',
              status: 'running',
              taskType: 'local_agent',
              description: 'Review screenshots',
              startedAt: 1,
              updatedAt: 2,
            },
          },
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledWith(TEST_SESSION_ID, expect.objectContaining({ signal: expect.any(AbortSignal) }))
    })
    useChatStore.getState().sendMessage(TEST_SESSION_ID, 'new turn')

    resolveHistory({
      messages: [],
      taskNotifications: [
        {
          taskId: 'agent-task-1',
          toolUseId: 'agent-tool-1',
          status: 'stopped',
          summary: 'Agent was stopped while the renderer was offline',
          timestamp: '2026-07-10T00:00:00.000Z',
        },
      ],
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.chatState).toBe('thinking')
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'user_text',
      content: 'new turn',
    }))
    expect(session?.backgroundAgentTasks?.['agent-task-1']?.status).toBe('running')
    expect(session?.agentTaskNotifications?.['agent-tool-1']).toBeUndefined()
    if (session?.elapsedTimer) clearInterval(session.elapsedTimer)
  })

  it('does not let delayed idle reconciliation overwrite an externally completed turn', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[]; taskNotifications: [] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          stopAllSubagentsRequested: true,
          messages: [{ id: 'old-user', type: 'user_text', content: 'old turn', timestamp: 1 }],
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'user_message_replay',
      content: 'externally started turn',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_start',
      blockType: 'text',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_delta',
      text: 'external answer',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 3, output_tokens: 2 },
    })

    resolveHistory({
      messages: [{
        id: 'stale-assistant',
        type: 'assistant',
        timestamp: '2026-07-10T00:00:00.000Z',
        content: [{ type: 'text', text: 'stale completed answer' }],
      }],
      taskNotifications: [],
    })

    await vi.waitFor(() => {
      const messages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages ?? []
      expect(messages).toContainEqual(expect.objectContaining({
        type: 'assistant_text',
        content: 'external answer',
      }))
    })
    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.chatState).toBe('idle')
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'user_text',
      content: 'externally started turn',
    }))
    expect(session?.messages).not.toContainEqual(expect.objectContaining({
      type: 'assistant_text',
      content: 'stale completed answer',
    }))
    if (session?.elapsedTimer) clearInterval(session.elapsedTimer)
  })

  it('protects a live completion from reconciliation started after its user replay', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[]; taskNotifications: [] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          backgroundAgentTasks: {
            'agent-task-existing': {
              taskId: 'agent-task-existing',
              toolUseId: 'agent-tool-existing',
              taskType: 'local_agent',
              status: 'running',
              startedAt: 1,
              updatedAt: 2,
            },
          },
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'user_message_replay',
      content: 'external turn already replayed',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_start',
      blockType: 'text',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_delta',
      text: 'live completion after replay',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 4, output_tokens: 4 },
    })
    resolveHistory({
      messages: [{
        id: 'stale-after-replay',
        type: 'assistant',
        timestamp: '2026-07-10T00:00:00.000Z',
        content: [{ type: 'text', text: 'stale answer fetched after replay' }],
      }],
      taskNotifications: [],
    })

    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toContainEqual(
        expect.objectContaining({
          type: 'assistant_text',
          content: 'live completion after replay',
        }),
      )
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).not.toContainEqual(
      expect.objectContaining({
        type: 'assistant_text',
        content: 'stale answer fetched after replay',
      }),
    )
  })

  it('does not let delayed idle reconciliation overwrite a live API error', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[]; taskNotifications: [] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          stopAllSubagentsRequested: true,
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'error',
      message: 'Model API request failed',
      code: 'API_ERROR',
    })

    resolveHistory({
      messages: [{
        id: 'stale-before-error',
        type: 'assistant',
        timestamp: '2026-07-10T00:00:00.000Z',
        content: [{ type: 'text', text: 'stale answer before error' }],
      }],
      taskNotifications: [],
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.chatState).toBe('idle')
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'error',
      code: 'API_ERROR',
      message: 'Model API request failed',
    }))
    expect(session?.messages).not.toContainEqual(expect.objectContaining({
      type: 'assistant_text',
      content: 'stale answer before error',
    }))
  })

  it('does not let delayed idle reconciliation overwrite a known stop failure', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[]; taskNotifications: [] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          stopAllSubagentsRequested: true,
          stoppingBackgroundTaskIds: { 'agent-task-stop-failed': true },
          backgroundAgentTasks: {
            'agent-task-stop-failed': {
              taskId: 'agent-task-stop-failed',
              toolUseId: 'agent-tool-stop-failed',
              taskType: 'local_agent',
              status: 'running',
              startedAt: 1,
              updatedAt: 2,
            },
          },
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'background_task_stop_failed',
      taskId: 'agent-task-stop-failed',
      message: 'The server could not stop this Agent',
    })

    resolveHistory({
      messages: [{
        id: 'stale-assistant',
        type: 'assistant',
        timestamp: '2026-07-10T00:00:00.000Z',
        content: [{ type: 'text', text: 'stale history' }],
      }],
      taskNotifications: [],
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.stoppingBackgroundTaskIds).toEqual({})
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'error',
      code: 'STOP_BACKGROUND_TASK_FAILED',
      message: 'The server could not stop this Agent',
    }))
    expect(session?.messages).not.toContainEqual(expect.objectContaining({
      type: 'assistant_text',
      content: 'stale history',
    }))
  })

  it('does not let delayed idle reconciliation discard a newly started Agent', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[]; taskNotifications: [] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          stopAllSubagentsRequested: true,
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_started',
      data: {
        task_id: 'agent-task-started-during-reload',
        tool_use_id: 'agent-tool-started-during-reload',
        task_type: 'local_agent',
        description: 'New Agent lifecycle',
      },
    })

    resolveHistory({ messages: [], taskNotifications: [] })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.backgroundAgentTasks?.['agent-task-started-during-reload']).toMatchObject({
      status: 'running',
      taskType: 'local_agent',
      description: 'New Agent lifecycle',
    })
    expect(session?.stoppingBackgroundTaskIds).toEqual({
      'agent-task-started-during-reload': true,
    })
    expect(updateTabStatusMock).toHaveBeenLastCalledWith(TEST_SESSION_ID, 'running')
  })

  it('does not let delayed idle reconciliation discard a terminal Agent notification', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[]; taskNotifications: [] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          stopAllSubagentsRequested: true,
          stoppingBackgroundTaskIds: { 'agent-task-terminal-during-reload': true },
          backgroundAgentTasks: {
            'agent-task-terminal-during-reload': {
              taskId: 'agent-task-terminal-during-reload',
              toolUseId: 'agent-tool-terminal-during-reload',
              taskType: 'local_agent',
              status: 'running',
              startedAt: 1,
              updatedAt: 2,
            },
          },
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_notification',
      data: {
        task_id: 'agent-task-terminal-during-reload',
        tool_use_id: 'agent-tool-terminal-during-reload',
        task_type: 'local_agent',
        status: 'stopped',
        summary: 'Agent stopped while history was loading',
        result: 'Stopped by user',
      },
    })

    resolveHistory({ messages: [], taskNotifications: [] })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.backgroundAgentTasks?.['agent-task-terminal-during-reload']).toMatchObject({
      status: 'stopped',
      summary: 'Agent stopped while history was loading',
      result: 'Stopped by user',
    })
    expect(session?.agentTaskNotifications?.['agent-tool-terminal-during-reload']).toMatchObject({
      status: 'stopped',
      summary: 'Agent stopped while history was loading',
      result: 'Stopped by user',
    })
    expect(session?.stoppingBackgroundTaskIds).toEqual({})
    expect(updateTabStatusMock).toHaveBeenLastCalledWith(TEST_SESSION_ID, 'idle')
  })

  it('does not let delayed reconnect history overwrite a newly sent turn', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'thinking',
          streamingText: 'old partial',
          messages: [{ id: 'old-user', type: 'user_text', content: 'old turn', timestamp: 1 }],
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledWith(TEST_SESSION_ID, expect.objectContaining({ signal: expect.any(AbortSignal) }))
    })
    useChatStore.getState().sendMessage(TEST_SESSION_ID, 'new turn')

    resolveHistory({
      messages: [{
        id: 'old-assistant',
        type: 'assistant',
        timestamp: '2026-07-10T00:00:00.000Z',
        content: [{ type: 'text', text: 'old completed answer' }],
      }],
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.chatState).toBe('thinking')
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'user_text',
      content: 'new turn',
    }))
    expect(session?.messages).not.toContainEqual(expect.objectContaining({
      type: 'assistant_text',
      content: 'old completed answer',
    }))
    if (session?.elapsedTimer) clearInterval(session.elapsedTimer)
  })

  it('keeps the turn running but discards stale partials when reconnect reconciliation says running', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockClear()
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({ messages: [] })
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'streaming',
          streamingText: 'still arriving',
          streamingToolInput: '{"stale":',
          activeToolUseId: 'stale-tool',
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'running',
    })
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledWith(TEST_SESSION_ID, expect.objectContaining({ signal: expect.any(AbortSignal) }))
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]).toMatchObject({
      chatState: 'thinking',
      streamingText: '',
      streamingToolInput: '',
      activeToolUseId: null,
    })
  })

  it('replaces orphan thinking with authoritative history when a reconnected turn completes', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockClear()
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValue({
      messages: [
        {
          id: 'persisted-user',
          type: 'user',
          timestamp: '2026-07-11T00:00:00.000Z',
          content: 'Finish the foreground task',
        },
        {
          id: 'persisted-assistant',
          type: 'assistant',
          timestamp: '2026-07-11T00:00:01.000Z',
          content: [{ type: 'text', text: 'Foreground task finished.' }],
        },
      ],
    })
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          messages: [],
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'running',
    })
    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toHaveLength(2)
    })

    // Whatever started this turn (a task_notification, for example) arrived
    // while the renderer was disconnected, so only its late thinking is observed.
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'thinking',
      text: 'orphan background follow-up thinking',
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toContainEqual(
      expect.objectContaining({
        type: 'thinking',
        content: 'orphan background follow-up thinking',
      }),
    )

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 5, output_tokens: 8 },
    })

    await vi.waitFor(() => {
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).not.toContainEqual(
        expect.objectContaining({ type: 'thinking' }),
      )
    })
    expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
  })

  it('keeps the tab running for background agents when reconnect reconciliation finds the foreground idle', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'thinking',
          backgroundAgentTasks: {
            'agent-task-1': {
              taskId: 'agent-task-1',
              toolUseId: 'agent-tool-1',
              status: 'running',
              taskType: 'local_agent',
              description: 'Review screenshots',
              startedAt: 1,
              updatedAt: 2,
            },
          },
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'session_state',
      turnState: 'idle',
    })

    expect(updateTabStatusMock).toHaveBeenLastCalledWith(TEST_SESSION_ID, 'running')
  })

  it('resumes the elapsed timer when streaming continues after the timer was lost', () => {
    vi.useFakeTimers()

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'streaming',
          elapsedSeconds: 3,
          elapsedTimer: null,
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_delta',
      text: 'still running',
    })

    vi.advanceTimersByTime(2100)

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.elapsedSeconds).toBe(5)

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'status',
      state: 'idle',
    })

    vi.runOnlyPendingTimers()
    vi.useRealTimers()
  })

  it('does not append completed turn duration after a running response finishes', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'streaming',
          elapsedSeconds: 65,
          streamingText: 'Finished answer',
          elapsedTimer: null,
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 12, output_tokens: 34 },
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      {
        type: 'assistant_text',
        content: 'Finished answer',
      },
    ])
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'system', content: expect.stringContaining('Completed in') }),
    ]))
  })

  it('does not append localized completed turn duration after a running response finishes', () => {
    useSettingsStore.setState({ locale: 'zh' })
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'streaming',
          elapsedSeconds: 65,
          streamingText: 'Finished answer',
          elapsedTimer: null,
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 12, output_tokens: 34 },
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      {
        type: 'assistant_text',
        content: 'Finished answer',
      },
    ])
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'system', content: expect.stringContaining('已完成，用时') }),
    ]))
  })

  it('keeps background agent sessions visibly running when the foreground turn completes', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'streaming',
          elapsedSeconds: 65,
          streamingText: 'Finished answer',
          elapsedTimer: null,
          backgroundAgentTasks: {
            'agent-task-1': {
              taskId: 'agent-task-1',
              toolUseId: 'agent-tool-1',
              status: 'running',
              taskType: 'local_agent',
              description: 'Review screenshots',
              startedAt: 1,
              updatedAt: 2,
            },
          },
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 12, output_tokens: 34 },
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.messages).toMatchObject([
      {
        type: 'assistant_text',
        content: 'Finished answer',
      },
    ])
    expect(session?.messages).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'system', content: expect.stringContaining('Completed') }),
    ]))
    expect(session?.chatState).toBe('idle')
    expect(updateTabStatusMock).toHaveBeenLastCalledWith(TEST_SESSION_ID, 'running')
  })

  it('marks the tab idle without appending delayed completion when the last background agent task finishes after the foreground turn', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'streaming',
          elapsedSeconds: 65,
          streamingText: 'Finished answer',
          elapsedTimer: null,
          backgroundAgentTasks: {
            'agent-task-1': {
              taskId: 'agent-task-1',
              toolUseId: 'agent-tool-1',
              status: 'running',
              taskType: 'local_agent',
              description: 'Review screenshots',
              startedAt: 1,
              updatedAt: 2,
            },
          },
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 12, output_tokens: 34 },
    })
    expect(updateTabStatusMock).toHaveBeenLastCalledWith(TEST_SESSION_ID, 'running')

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_notification',
      data: {
        task_id: 'agent-task-1',
        tool_use_id: 'agent-tool-1',
        status: 'completed',
        summary: 'Review complete.',
      },
    })

    expect(updateTabStatusMock).toHaveBeenLastCalledWith(TEST_SESSION_ID, 'idle')
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'system', content: expect.stringContaining('Completed in') }),
    ]))
  })

  it('shows the model reply to a background command completion as soon as its turn ends, and keeps it after the transcript reload', async () => {
    // Replays a callback turn captured from a real desktop server (issue #1389):
    // the task_notification lands while the session is idle, then the CLI starts
    // a follow-up turn on its own and answers it. Nothing here comes from the user.
    const send = (message: ServerMessage) =>
      useChatStore.getState().handleServerMessage(TEST_SESSION_ID, message)
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValue({
      messages: [
        {
          id: 'user-1',
          type: 'user',
          timestamp: '2026-09-29T06:41:00.000Z',
          content: 'Start the background commands',
        },
        {
          id: 'assistant-dispatched',
          type: 'assistant',
          timestamp: '2026-09-29T06:41:03.000Z',
          content: [{ type: 'text', text: '已派发' }],
        },
        {
          id: 'assistant-callback',
          type: 'assistant',
          timestamp: '2026-09-29T06:42:29.000Z',
          content: [{ type: 'text', text: 'alpha 任务完成：ALPHA_DONE' }],
        },
      ],
    })
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          messages: [
            { id: 'user-1', type: 'user_text', content: 'Start the background commands', timestamp: 1 },
            { id: 'assistant-dispatched', type: 'assistant_text', content: '已派发', timestamp: 2 },
          ],
        }),
      },
    })

    send({
      type: 'system_notification',
      subtype: 'task_notification',
      data: {
        type: 'system',
        subtype: 'task_notification',
        task_id: 'bt1uz0yz1',
        tool_use_id: 'call_00_ddp9AzDwk9lWwuLP9pom8301',
        status: 'completed',
        output_file: '/tmp/bt1uz0yz1.output',
        summary: 'Background command "Background sleep 25 then write alpha" completed (exit code 0)',
      },
    })
    send({
      type: 'system_notification',
      subtype: 'init',
      message: 'Model: deepseek-flash[1m]',
      data: { model: 'deepseek-flash[1m]' },
    })
    send({
      type: 'system_notification',
      subtype: 'slash_commands',
      data: [{ name: 'update-config', description: 'Configure the harness' }],
    })
    send({ type: 'status', state: 'thinking', attemptStart: true })
    send({ type: 'status', state: 'thinking', verb: 'Thinking' })
    send({ type: 'content_start', blockType: 'text' })
    for (const text of ['alpha', ' ', '任务', '完成', '：', 'AL', 'P', 'HA', '_D', 'ONE']) {
      send({ type: 'content_delta', text })
    }
    send({
      type: 'message_complete',
      usage: { input_tokens: 249, output_tokens: 11, cache_read_tokens: 30592 },
      timing: { duration_ms: 500, duration_api_ms: 3026, ttft_ms: 0, decode_ms: 0 },
    })

    // The reply must not wait for a transcript round trip to become visible.
    const live = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(live?.chatState).toBe('idle')
    expect(live?.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'assistant_text', content: 'alpha 任务完成：ALPHA_DONE' }),
      expect.objectContaining({
        type: 'background_task',
        task: expect.objectContaining({ taskId: 'bt1uz0yz1', status: 'completed' }),
      }),
    ]))
    // The desktop notification previews the same reply the transcript shows.
    expect(notifyDesktopMock).toHaveBeenCalledWith(expect.objectContaining({
      title: 'cc-haha 已完成回复',
      body: expect.stringContaining('alpha 任务完成'),
    }))

    // The authoritative reload carries the same reply and must not duplicate it.
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalled()
      const settled = useChatStore.getState().sessions[TEST_SESSION_ID]
      expect(settled?.historyStatus).toBe('ready')
      expect(settled?.messages.filter((message) => message.type === 'assistant_text')
        .map((message) => message.type === 'assistant_text' ? message.content : ''))
        .toEqual(['已派发', 'alpha 任务完成：ALPHA_DONE'])
    })
  })

  it('shows the thinking and tool work the model performs in response to a background task notification', async () => {
    const send = (message: ServerMessage) =>
      useChatStore.getState().handleServerMessage(TEST_SESSION_ID, message)
    const notification = [
      '<task-notification>',
      '<task-id>build-task</task-id>',
      '<tool-use-id>toolu_build</tool-use-id>',
      '<status>failed</status>',
      '<summary>Background command "npm run build" failed with exit code 2</summary>',
      '</task-notification>',
    ].join('\n')
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValue({
      messages: [
        { id: 'user-1', type: 'user', timestamp: '2026-09-29T07:00:00.000Z', content: 'Build the project' },
        {
          id: 'assistant-started',
          type: 'assistant',
          timestamp: '2026-09-29T07:00:01.000Z',
          content: [{ type: 'text', text: 'Build started in the background' }],
        },
        { id: 'notification-user', type: 'user', timestamp: '2026-09-29T07:03:00.000Z', content: notification },
        {
          id: 'assistant-thinking',
          type: 'assistant',
          timestamp: '2026-09-29T07:03:02.000Z',
          content: [{ type: 'thinking', thinking: 'The build failed, so I will read its log.' }],
        },
        {
          id: 'assistant-tool',
          type: 'tool_use',
          timestamp: '2026-09-29T07:03:03.000Z',
          content: [{ type: 'tool_use', id: 'toolu_fix_1', name: 'Bash', input: { command: 'tail -n 20 build.log' } }],
        },
        {
          id: 'tool-result',
          type: 'tool_result',
          timestamp: '2026-09-29T07:03:04.000Z',
          content: [{ type: 'tool_result', tool_use_id: 'toolu_fix_1', content: 'error TS2322: type mismatch' }],
        },
        {
          id: 'assistant-fix',
          type: 'assistant',
          timestamp: '2026-09-29T07:03:06.000Z',
          content: [{ type: 'text', text: 'The build fails on a type error; fixing it now.' }],
        },
      ],
    })
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          messages: [
            { id: 'user-1', type: 'user_text', content: 'Build the project', timestamp: 1 },
            { id: 'assistant-started', type: 'assistant_text', content: 'Build started in the background', timestamp: 2 },
          ],
        }),
      },
    })

    send({
      type: 'system_notification',
      subtype: 'task_notification',
      data: {
        task_id: 'build-task',
        tool_use_id: 'toolu_build',
        status: 'failed',
        summary: 'Background command "npm run build" failed with exit code 2',
      },
    })
    send({ type: 'status', state: 'thinking', attemptStart: true })
    send({ type: 'thinking', text: 'The build failed, so I will read its log.' })
    send({ type: 'content_start', blockType: 'tool_use', toolName: 'Bash', toolUseId: 'toolu_fix_1' })
    send({
      type: 'tool_use_complete',
      toolName: 'Bash',
      toolUseId: 'toolu_fix_1',
      input: { command: 'tail -n 20 build.log' },
    })
    send({ type: 'tool_result', toolUseId: 'toolu_fix_1', content: 'error TS2322: type mismatch', isError: false })
    send({ type: 'content_start', blockType: 'text' })
    send({ type: 'content_delta', text: 'The build fails on a type error; fixing it now.' })
    send({ type: 'message_complete', usage: { input_tokens: 40, output_tokens: 22 } })

    const expectFollowUpWork = (messages: UIMessage[] | undefined) => {
      expect(messages).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'thinking', content: 'The build failed, so I will read its log.' }),
        expect.objectContaining({ type: 'tool_use', toolUseId: 'toolu_fix_1', toolName: 'Bash' }),
        expect.objectContaining({ type: 'tool_result', toolUseId: 'toolu_fix_1' }),
        expect.objectContaining({ type: 'assistant_text', content: 'The build fails on a type error; fixing it now.' }),
      ]))
    }
    expectFollowUpWork(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages)

    await vi.waitFor(() => {
      const settled = useChatStore.getState().sessions[TEST_SESSION_ID]
      expect(settled?.historyStatus).toBe('ready')
      expectFollowUpWork(settled?.messages)
      expect(JSON.stringify(settled?.messages)).not.toContain('<task-notification>')
    })
  })

  it('shows the thinking and reply of a follow-up turn started only by a task notification', () => {
    // Even a reply that says "nothing more to add" is model output: the store
    // cannot tell it from a useful one, so it never hides it.
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          elapsedSeconds: 718,
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_notification',
      data: {
        task_id: 'butp7dybq',
        tool_use_id: 'toolu_bdrk_01SvH8CKoRoBcv1T1Gr9jWT3',
        status: 'completed',
        summary: 'Background command "1000 客户端压测并采样服务端内存" completed (exit code 0)',
        output_file: '/tmp/butp7dybq.output',
      },
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'thinking',
      text: "The earlier monitoring command has already been handled by subsequent work, so there's nothing more to add here.",
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_start',
      blockType: 'text',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_delta',
      text: '那是早前的监控命令收尾通知，已被后续的多核压测取代，无需处理。交付已全部完成并验证通过。',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 12, output_tokens: 34 },
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.messages).toMatchObject([
      {
        type: 'background_task',
        task: {
          taskId: 'butp7dybq',
          toolUseId: 'toolu_bdrk_01SvH8CKoRoBcv1T1Gr9jWT3',
          status: 'completed',
        },
      },
      {
        type: 'thinking',
        content: "The earlier monitoring command has already been handled by subsequent work, so there's nothing more to add here.",
      },
      {
        type: 'assistant_text',
        content: '那是早前的监控命令收尾通知，已被后续的多核压测取代，无需处理。交付已全部完成并验证通过。',
      },
    ])
    expect(session?.chatState).toBe('idle')
    expect(updateTabStatusMock).toHaveBeenLastCalledWith(TEST_SESSION_ID, 'idle')
  })

  it('keeps foreground skill output visible when a background task completes mid-turn', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [{
            id: 'skill-user-1',
            type: 'user_text',
            content: '/demo-skill',
            timestamp: 1,
          }],
          chatState: 'thinking',
          elapsedTimer: null,
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_start',
      blockType: 'tool_use',
      toolUseId: 'skill-tool-1',
      toolName: 'Skill',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_use_complete',
      toolUseId: 'skill-tool-1',
      toolName: 'Skill',
      input: { skill: 'demo-skill' },
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_result',
      toolUseId: 'skill-tool-1',
      content: 'Launching skill: demo-skill',
      isError: false,
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_notification',
      data: {
        task_id: 'older-background-task',
        tool_use_id: 'older-background-tool',
        status: 'completed',
        summary: 'Older background task completed',
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_start',
      blockType: 'text',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_delta',
      text: 'Visible skill output',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 12, output_tokens: 34 },
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'assistant_text', content: 'Visible skill output' }),
    ]))
  })

  it('does not flush a delayed completion before a new user turn while background tasks keep running', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'streaming',
          elapsedSeconds: 65,
          streamingText: 'Finished answer',
          elapsedTimer: null,
          backgroundAgentTasks: {
            'agent-task-1': {
              taskId: 'agent-task-1',
              toolUseId: 'agent-tool-1',
              status: 'running',
              taskType: 'local_agent',
              description: 'Review screenshots',
              startedAt: 1,
              updatedAt: 2,
            },
          },
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 12, output_tokens: 34 },
    })
    useChatStore.getState().sendMessage(TEST_SESSION_ID, 'Continue with next step')

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      { type: 'assistant_text', content: 'Finished answer' },
      { type: 'user_text', content: 'Continue with next step' },
    ])

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'task_notification',
      data: {
        task_id: 'agent-task-1',
        tool_use_id: 'agent-tool-1',
        status: 'completed',
        summary: 'Review complete.',
      },
    })

    const completedRows = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages
      .filter((message) => message.type === 'system' && message.content === 'Completed in 1m 5s')
    expect(completedRows).toHaveLength(0)
  })

  it('tracks API retry status until the request finishes', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [],
          chatState: 'thinking',
          statusVerb: 'Thinking',
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'api_retry',
      attempt: 1,
      maxRetries: 10,
      retryDelayMs: 2500,
      errorStatus: 503,
      errorType: 'server_error',
      errorMessage: 'Upstream service unavailable',
      requestId: 'req-retry-123',
    })

    const retryingSession = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(retryingSession?.chatState).toBe('thinking')
    expect(retryingSession?.statusVerb).toBe('')
    expect(retryingSession?.apiRetry).toMatchObject({
      attempt: 1,
      maxRetries: 10,
      retryDelayMs: 2500,
      errorStatus: 503,
      errorType: 'server_error',
      errorMessage: 'Upstream service unavailable',
      requestId: 'req-retry-123',
    })
    expect(updateTabStatusMock).toHaveBeenLastCalledWith(TEST_SESSION_ID, 'running')

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 0 },
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.apiRetry).toBeNull()
  })

  it('tracks the streaming fallback notice and supersedes a stale retry banner', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [],
          chatState: 'thinking',
          statusVerb: 'Thinking',
          apiRetry: {
            attempt: 10,
            maxRetries: 10,
            retryDelayMs: 1000,
            errorStatus: 529,
            receivedAt: Date.now() - 5_000,
          },
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'streaming_fallback',
      cause: 'watchdog',
    })

    const fallbackSession = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(fallbackSession?.streamingFallback).toMatchObject({ cause: 'watchdog' })
    // 旧的流式重试横幅针对已放弃的请求，必须被降级提示接管。
    expect(fallbackSession?.apiRetry).toBeNull()
    expect(fallbackSession?.chatState).toBe('thinking')
    expect(fallbackSession?.statusVerb).toBe('')
    expect(updateTabStatusMock).toHaveBeenLastCalledWith(TEST_SESSION_ID, 'running')

    // 非流式响应的首个内容块到达即清除降级提示。
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_start',
      blockType: 'text',
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.streamingFallback).toBeNull()
  })

  it('discards only the failed stream attempt before a safe retry', () => {
    const completedTool = {
      id: 'completed-tool',
      type: 'tool_use' as const,
      toolName: 'Read',
      toolUseId: 'read-1',
      input: { file_path: 'README.md' },
      timestamp: 1,
      isPending: false,
    }
    const completedResult = {
      id: 'completed-result',
      type: 'tool_result' as const,
      toolUseId: 'read-1',
      content: 'ok',
      isError: false,
      timestamp: 2,
    }
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [
            completedTool,
            completedResult,
            { id: 'failed-thinking', type: 'thinking', content: 'partial thought', timestamp: 3 },
            {
              id: 'failed-tool',
              type: 'tool_use',
              toolName: 'Write',
              toolUseId: 'write-partial',
              input: {},
              timestamp: 4,
              isPending: true,
              partialInput: '{"file_path":',
            },
          ],
          chatState: 'tool_executing',
          streamingText: 'partial answer',
          streamingToolInput: '{"file_path":',
          activeToolUseId: 'write-partial',
          activeToolName: 'Write',
          activeThinkingId: 'failed-thinking',
          streamingResponseChars: 200,
          streamAttemptStartIndex: 2,
          streamAttemptStartResponseChars: 80,
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'streaming_fallback',
      cause: 'stream_retry',
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]).toMatchObject({
      messages: [completedTool, completedResult],
      chatState: 'thinking',
      streamingText: '',
      streamingToolInput: '',
      activeToolUseId: null,
      activeToolName: null,
      activeThinkingId: null,
      streamingResponseChars: 80,
      streamingFallback: null,
    })
  })

  it('keeps the fallback notice when idle and clears it on turn completion', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [],
          chatState: 'idle',
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'streaming_fallback',
      cause: '404_stream_creation',
    })

    // idle 会话收到降级信号说明回合仍在跑，状态条要回到 thinking。
    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.chatState).toBe('thinking')
    expect(session?.streamingFallback).toMatchObject({ cause: '404_stream_creation' })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 0 },
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.streamingFallback).toBeNull()
  })

  it('renders memory saved notifications as chat memory events', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [],
          chatState: 'idle',
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'memory_saved',
      message: 'Saved 2 memories',
      data: {
        writtenPaths: [
          '/Users/test/.claude/projects/example/memory/preferences.md',
          '/Users/test/.claude/projects/example/memory/team/MEMORY.md',
        ],
        teamCount: 1,
      },
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      {
        type: 'memory_event',
        event: 'saved',
        message: 'Saved 2 memories',
        teamCount: 1,
        files: [
          { path: '/Users/test/.claude/projects/example/memory/preferences.md', action: 'saved' },
          { path: '/Users/test/.claude/projects/example/memory/team/MEMORY.md', action: 'saved' },
        ],
      },
    ])
  })

  it('renders live goal notifications as visible goal events', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [],
          chatState: 'idle',
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'goal_event',
      message: 'Goal set: ship the smoke test',
      data: {
        action: 'created',
        status: 'active',
        objective: 'ship the smoke test',
        budget: '0 / 2,000 tokens',
        continuations: '0',
      },
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      {
        type: 'goal_event',
        action: 'created',
        status: 'active',
        objective: 'ship the smoke test',
        budget: '0 / 2,000 tokens',
        continuations: '0',
      },
    ])
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.activeGoal).toMatchObject({
      action: 'created',
      status: 'active',
      objective: 'ship the smoke test',
      budget: '0 / 2,000 tokens',
      continuations: '0',
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'goal_event',
      message: 'Goal set: ship the replacement target',
      data: {
        action: 'created',
        status: 'active',
        objective: 'ship the replacement target',
        budget: '0 / unlimited tokens',
        continuations: '0',
      },
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.activeGoal).toMatchObject({
      action: 'created',
      status: 'active',
      objective: 'ship the replacement target',
      budget: '0 / unlimited tokens',
      continuations: '0',
    })
  })

  it('keeps the active goal panel state in sync with /goal lifecycle events', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [],
          activeGoal: {
            action: 'created',
            status: 'active',
            objective: 'ship the smoke test',
            budget: '0 / 2,000 tokens',
            continuations: '0',
            updatedAt: 1,
          },
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'goal_event',
      data: {
        action: 'paused',
        status: 'paused',
      },
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.activeGoal).toMatchObject({
      action: 'paused',
      status: 'paused',
      objective: 'ship the smoke test',
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'goal_event',
      data: {
        action: 'completed',
        message: 'Goal marked complete.',
      },
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.activeGoal).toMatchObject({
      action: 'completed',
      status: 'complete',
      objective: 'ship the smoke test',
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'system_notification',
      subtype: 'goal_event',
      data: {
        action: 'cleared',
        message: 'Goal cleared.',
      },
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.activeGoal).toBeNull()
  })

  it('flushes the previous assistant draft before starting a new user turn', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: {
          messages: [],
          chatState: 'streaming',
          connectionState: 'connected',
          streamingText: '上一次分析结果 **还在流式区域**',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 0,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })

    useChatStore.getState().sendMessage(TEST_SESSION_ID, '你是什么模型？')

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      {
        type: 'assistant_text',
        content: '上一次分析结果 **还在流式区域**',
      },
      {
        type: 'user_text',
        content: '你是什么模型？',
      },
    ])
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.streamingText).toBe('')
  })

  it('resets completed CLI tasks before continuing the next user turn', () => {
    cliTaskStoreSnapshot.sessionId = TEST_SESSION_ID
    cliTaskStoreSnapshot.tasks = [
      { id: '1', subject: 'Existing completed task', status: 'completed' },
      { id: '2', subject: 'Another completed task', status: 'completed' },
    ]

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: {
          messages: [],
          chatState: 'idle',
          connectionState: 'connected',
          streamingText: '',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 0,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })

    useChatStore.getState().sendMessage(TEST_SESSION_ID, '继续下一轮')

    expect(resetCompletedTasksMock).toHaveBeenCalledWith(TEST_SESSION_ID)
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      {
        type: 'task_summary',
        tasks: [
          { id: '1', subject: 'Existing completed task', status: 'completed' },
          { id: '2', subject: 'Another completed task', status: 'completed' },
        ],
      },
      {
        type: 'user_text',
        content: '继续下一轮',
      },
    ])
  })

  it('does not attach completed tasks from another tracked session to a new user turn', () => {
    cliTaskStoreSnapshot.sessionId = 'session-b'
    cliTaskStoreSnapshot.tasks = [
      { id: '1', subject: 'Session B completed task', status: 'completed' },
    ]

    useChatStore.setState({
      sessions: {
        'session-a': makeSession({ chatState: 'idle' }),
        'session-b': makeSession({ chatState: 'idle' }),
      },
    })

    useChatStore.getState().sendMessage('session-a', '继续 A 会话')

    expect(resetCompletedTasksMock).not.toHaveBeenCalled()
    expect(useChatStore.getState().sessions['session-a']?.messages).toMatchObject([
      {
        type: 'user_text',
        content: '继续 A 会话',
      },
    ])
  })

  it('tracks task tool results independently per session even when tool IDs collide', () => {
    useChatStore.setState({
      sessions: {
        'session-a': makeSession({
          activeToolUseId: 'tool-same',
          activeToolName: 'TaskCreate',
        }),
        'session-b': makeSession({
          activeToolUseId: 'tool-same',
          activeToolName: 'TaskCreate',
        }),
      },
    })

    for (const sessionId of ['session-a', 'session-b']) {
      useChatStore.getState().handleServerMessage(sessionId, {
        type: 'tool_use_complete',
        toolName: 'TaskCreate',
        toolUseId: 'tool-same',
        input: { subject: sessionId },
      })
    }

    useChatStore.getState().handleServerMessage('session-a', {
      type: 'tool_result',
      toolUseId: 'tool-same',
      content: 'created A',
      isError: false,
    })
    useChatStore.getState().handleServerMessage('session-b', {
      type: 'tool_result',
      toolUseId: 'tool-same',
      content: 'created B',
      isError: false,
    })

    expect(refreshTasksMock).toHaveBeenCalledTimes(2)
    expect(refreshTasksMock).toHaveBeenNthCalledWith(1, 'session-a')
    expect(refreshTasksMock).toHaveBeenNthCalledWith(2, 'session-b')
  })

  it('tracks Computer Use approval requests separately from generic tool permissions', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: {
          messages: [],
          chatState: 'idle',
          connectionState: 'connected',
          streamingText: '',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 0,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'computer_use_permission_request',
      requestId: 'cu-1',
      request: {
        requestId: 'cu-1',
        reason: 'Open Finder and inspect a file',
        apps: [
          {
            requestedName: 'Finder',
            resolved: {
              bundleId: 'com.apple.finder',
              displayName: 'Finder',
            },
            isSentinel: false,
            alreadyGranted: false,
            proposedTier: 'full',
          },
        ],
        requestedFlags: { clipboardRead: true },
        screenshotFiltering: 'native',
      },
    })

    expect(
      useChatStore.getState().sessions[TEST_SESSION_ID]?.pendingComputerUsePermission,
    ).toMatchObject({
      requestId: 'cu-1',
      request: {
        reason: 'Open Finder and inspect a file',
      },
    })
    expect(
      useChatStore.getState().sessions[TEST_SESSION_ID]?.chatState,
    ).toBe('permission_pending')
    expect(notifyDesktopMock).toHaveBeenCalledWith({
      dedupeKey: 'computer-use-permission:cu-1',
      cooldownScope: 'permission-prompt',
      requestAttention: true,
      title: 'cc-haha 需要你的确认',
      body: 'Open Finder and inspect a file',
      target: { type: 'session', sessionId: TEST_SESSION_ID },
    })
  })

  it('keeps delayed text blocks from one streamed assistant turn in a single message', () => {
    vi.useFakeTimers()

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: {
          messages: [],
          chatState: 'idle',
          connectionState: 'connected',
          streamingText: '',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 0,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_start',
      blockType: 'text',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_delta',
      text: '第一段：先到达。',
    })
    vi.advanceTimersByTime(60)

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_start',
      blockType: 'text',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_delta',
      text: '\r\n第二段：稍后到达，但仍属于同一轮回复。',
    })
    vi.advanceTimersByTime(60)

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 2 },
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      {
        type: 'assistant_text',
        content: '第一段：先到达。\r\n第二段：稍后到达，但仍属于同一轮回复。',
      },
    ])

    vi.runOnlyPendingTimers()
    vi.useRealTimers()
  })

  it('keeps throttled streaming deltas isolated per session', () => {
    vi.useFakeTimers()

    useChatStore.setState({
      sessions: {
        'session-a': makeSession(),
        'session-b': makeSession(),
      },
    })

    useChatStore.getState().handleServerMessage('session-a', {
      type: 'content_start',
      blockType: 'text',
    })
    useChatStore.getState().handleServerMessage('session-a', {
      type: 'content_delta',
      text: 'A-only response',
    })
    useChatStore.getState().handleServerMessage('session-b', {
      type: 'content_start',
      blockType: 'text',
    })
    useChatStore.getState().handleServerMessage('session-b', {
      type: 'content_delta',
      text: 'B-only response',
    })

    useChatStore.getState().handleServerMessage('session-a', {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 1 },
    })
    useChatStore.getState().handleServerMessage('session-b', {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 1 },
    })

    expect(useChatStore.getState().sessions['session-a']?.messages).toMatchObject([
      { type: 'assistant_text', content: 'A-only response' },
    ])
    expect(useChatStore.getState().sessions['session-b']?.messages).toMatchObject([
      { type: 'assistant_text', content: 'B-only response' },
    ])

    vi.runOnlyPendingTimers()
    vi.useRealTimers()
  })

  it('marks the tab idle when a message completes', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ chatState: 'thinking' }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 2 },
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.chatState).toBe('idle')
    expect(updateTabStatusMock).toHaveBeenCalledWith(TEST_SESSION_ID, 'idle')
  })

  it('refreshes unfinished Task V2 tool state once when the message completes', () => {
    cliTaskStoreSnapshot.sessionId = TEST_SESSION_ID
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ chatState: 'tool_executing' }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_use_complete',
      toolName: 'TaskUpdate',
      toolUseId: 'task-update-1',
      input: { taskId: '1', status: 'completed' },
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 2 },
    })

    expect(refreshTasksMock).toHaveBeenCalledTimes(1)
    expect(refreshTasksMock).toHaveBeenCalledWith(TEST_SESSION_ID)

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 2 },
    })

    expect(refreshTasksMock).toHaveBeenCalledTimes(1)
  })

  it('flushes pending text before appending a thinking block', () => {
    vi.useFakeTimers()

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ chatState: 'streaming' }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_delta',
      text: 'visible answer before thinking',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'thinking',
      text: 'internal note',
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      { type: 'assistant_text', content: 'visible answer before thinking' },
      { type: 'thinking', content: 'internal note' },
    ])

    vi.runOnlyPendingTimers()
    vi.useRealTimers()
  })

  it('does not duplicate the current prompt when CLI replays it after thinking starts', () => {
    const prompt = '# 角色与目标\n构建一个协同编辑器'
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [
            {
              id: 'live-user',
              type: 'user_text',
              content: prompt,
              timestamp: 1,
            },
          ],
          chatState: 'thinking',
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'thinking',
      text: 'I need to plan the implementation.',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'user_message_replay',
      content: prompt,
    })

    const userMessages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages
      .filter((message) => message.type === 'user_text')
    expect(userMessages).toHaveLength(1)
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      { type: 'user_text', content: prompt },
      { type: 'thinking', content: 'I need to plan the implementation.' },
    ])
  })

  it.each([
    ['Use TypeScript', 'Keep the toolbar compact'],
    ['Use TypeScript', 'Build the editor'],
    ['Use TypeScript', 'Use TypeScript'],
    ['Build the editor', 'Build the editor'],
  ])('reconciles the delayed initial replay across guides %s / %s without resending', (...guides) => {
    const initial = 'Build the editor'
    useChatStore.setState({ sessions: {
      [TEST_SESSION_ID]: makeSession({ chatState: 'idle' }),
    } })
    useChatStore.getState().sendMessage(TEST_SESSION_ID, initial)
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'thinking', text: 'Planning the editor',
    })
    for (const content of guides) {
      const id = useChatStore.getState().queueUserMessage(TEST_SESSION_ID, {
        content, displayContent: content,
      })
      useChatStore.getState().sendQueuedUserMessage(TEST_SESSION_ID, id)
    }
    const sentBeforeReplay = sendMock.mock.calls.length
    for (const content of [initial, ...guides]) {
      useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
        type: 'user_message_replay', content,
      })
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages
        .filter(message => message.type === 'user_text').map(message => message.content))
        .toEqual([initial, ...guides])
    }
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages
      .filter(message => message.type === 'user_text' && message.optimisticQueued)).toEqual([])
    expect(sendMock.mock.calls).toHaveLength(sentBeforeReplay)
    expect(sendMock.mock.calls.filter(([, message]) => message.type === 'user_message')
      .map(([, message]) => message.content)).toEqual([initial, ...guides])
  })

  it('does not suppress a new replay just because an older turn has the same text', () => {
    const messages: UIMessage[] = [
      { id: 'old', type: 'user_text', content: 'Try again', timestamp: 1 },
      { id: 'current', type: 'user_text', content: 'Change direction', timestamp: 2 },
      { id: 'guide', type: 'user_text', content: 'Keep it small', timestamp: 3, optimisticQueued: true },
    ]
    expect(appendReplayedUserMessage(messages, 'Try again', 4)
      .filter(message => message.type === 'user_text').map(message => message.content))
      .toEqual(['Try again', 'Change direction', 'Keep it small', 'Try again'])
  })

  it('does not duplicate a slash-command prompt when the replay normalizes extra spaces', () => {
    // The composer keeps the raw input (`/ego-browser␣␣https://…` — two spaces
    // after the command name). The CLI preserves them inside <command-args>,
    // but the server display text (formatCommandDisplayText) trims args and
    // re-joins name + args with a single space. The replay must still match the
    // optimistic bubble — HTML collapses the extra space, so a mismatch renders
    // as a visually identical duplicate bubble mid-stream.
    const typed = '/ego-browser  https://huggingface.co/MiniMaxAI/MiniMax-H3 \n\n去帮我看一下这个页面，我们本地部署这个模型需要大概怎样的配置？\n\n如果是用 macOS，它 M 系列芯片的统一内存大概要多少？'
    const replay = '/ego-browser https://huggingface.co/MiniMaxAI/MiniMax-H3 \n\n去帮我看一下这个页面，我们本地部署这个模型需要大概怎样的配置？\n\n如果是用 macOS，它 M 系列芯片的统一内存大概要多少？'
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [
            {
              id: 'live-user',
              type: 'user_text',
              content: typed.trim(),
              timestamp: 1,
            },
          ],
          chatState: 'thinking',
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'thinking',
      text: 'Checking the model page.',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'user_message_replay',
      content: replay,
    })

    const userMessages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages
      .filter((message) => message.type === 'user_text')
    expect(userMessages).toHaveLength(1)
    expect(userMessages?.[0]).toMatchObject({ content: typed.trim() })
  })

  it('restores workspace diff comment styling from a replayed model prompt', () => {
    const modelPrompt = [
      '@"/repo/src/App.vue" Referenced workspace context:',
      '@"src/App.vue:new:L94-L105":',
      'Comment: 调整这里',
      '```vue',
      '<section id="hero">',
      '```',
    ].join('\n')
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ chatState: 'thinking' }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'user_message_replay',
      content: modelPrompt,
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      {
        type: 'user_text',
        content: '',
        modelContent: modelPrompt,
        attachments: [{
          type: 'file',
          path: 'src/App.vue',
          diffSide: 'new',
          lineStart: 94,
          lineEnd: 105,
          note: '调整这里',
          quote: '<section id="hero">',
        }],
      },
    ])
  })

  it('does not leak an image-bearing prompt when the replay appends [Image source] metadata (Windows path)', () => {
    // The optimistic message (e.g. a visual-selection annotation card) stores the
    // prompt body in modelContent with a hidden display. The CLI replay carries
    // the server-appended `[Image source: …]` line on the same text. Dedupe must
    // still match — otherwise the raw prompt + absolute upload path leak in as a
    // second grey bubble (the reported Windows regression).
    const prompt = '请根据截图中编号 1 的蓝色标注修改本地前端。\n目标元素：<button>'
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [
            {
              id: 'live-user',
              type: 'user_text',
              content: '',
              modelContent: prompt,
              timestamp: 1,
            },
          ],
          chatState: 'thinking',
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'user_message_replay',
      content: `${prompt}\n[Image source: C:\\Users\\Relakkes\\.claude\\uploads\\sid\\82017405-_button_.png]`,
    })

    const userMessages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages
      .filter((message) => message.type === 'user_text')
    expect(userMessages).toHaveLength(1)
    expect(userMessages?.[0]).toMatchObject({ content: '', modelContent: prompt })
  })

  it('dedupes an image-bearing prompt when the replay appends detailed (macOS) image metadata', () => {
    const prompt = 'describe this screenshot for me'
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [
            { id: 'live-user', type: 'user_text', content: prompt, timestamp: 1 },
          ],
          chatState: 'thinking',
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'user_message_replay',
      content: `${prompt}\n[Image: source: /Users/me/.claude/uploads/sid/a.png, original 1024x768, displayed at 512x384. Multiply coordinates by 2 to map to original image.]`,
    })

    const userMessages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages
      .filter((message) => message.type === 'user_text')
    expect(userMessages).toHaveLength(1)
  })

  it('keeps an image-only replay before the assistant response', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [
            {
              id: 'live-user',
              type: 'user_text',
              content: '',
              attachments: [{
                type: 'image',
                name: 'screenshot.png',
                data: 'data:image/png;base64,AAAA',
                mimeType: 'image/png',
              }],
              timestamp: 1,
            },
            {
              id: 'assistant-answer',
              type: 'assistant_text',
              content: 'The screenshot shows a repository list.',
              timestamp: 2,
            },
          ],
          chatState: 'thinking',
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'user_message_replay',
      content: [
        'Please analyze the attached image.',
        '[Image source: /Users/me/.claude/uploads/session/screenshot.png]',
      ].join('\n'),
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      {
        type: 'user_text',
        content: '',
        attachments: [{ type: 'image', name: 'screenshot.png' }],
      },
      {
        type: 'assistant_text',
        content: 'The screenshot shows a repository list.',
      },
    ])
  })

  it.each(['simple', 'detailed'] as const)('reconciles a delayed image guide replay after history hydration (%s metadata)', async (metadataStyle) => {
    // A guide is persisted before the CLI's first assistant record triggers its
    // replay ACK. History can therefore restore the image metadata first.
    const prompt = '造桥这块儿有闪烁的情况'
    const metadata = ['first.png', 'second.png'].map((name) => metadataStyle === 'simple'
      ? `[Image: source: /tmp/fixture-uploads/${name}]`
      : `[Image: source: /tmp/fixture-uploads/${name}, original 1024x768, displayed at 512x384. Multiply coordinates by 2 to map to original image.]`)
    const persistedGuide: MessageEntry = {
      id: 'persisted-image-guide',
      type: 'user',
      timestamp: '2026-10-23T07:27:42.922Z',
      content: [
        { type: 'text', text: prompt },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'BBBB' } },
        ...metadata.map(text => ({ type: 'text', text })),
      ],
    }
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession({ chatState: 'thinking' }) } })
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({ messages: [persistedGuide] })
    await useChatStore.getState().loadHistory(TEST_SESSION_ID)
    const hydrated = useChatStore.getState().sessions[TEST_SESSION_ID]!.messages[0]!
    expect(hydrated).toMatchObject({ content: prompt, modelContent: [prompt, ...metadata].join('\n') })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_use_complete', toolUseId: 'inspect-bridge', toolName: 'Bash', input: { command: 'ls bridge-lab' },
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'user_message_replay', content: [prompt, ...metadata].join('\n'),
    })

    const messages = useChatStore.getState().sessions[TEST_SESSION_ID]!.messages
    expect(messages.filter(message => message.type === 'user_text')).toEqual([hydrated])
    expect(messages.map(message => message.type)).toEqual(['user_text', 'tool_use'])
    expect(sendMock).not.toHaveBeenCalled()
  })

  it('dedupes a path-backed image after the server inlines it into replay content', () => {
    const prompt = '检查这张截图'
    const imagePath = 'C:\\Users\\tester\\Desktop\\screen.png'
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [
            {
              id: 'live-user',
              type: 'user_text',
              content: prompt,
              modelContent: `@"${imagePath}" ${prompt}`,
              attachments: [{
                type: 'file',
                name: 'screen.png',
                path: imagePath,
              }],
              timestamp: 1,
            },
          ],
          chatState: 'thinking',
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'user_message_replay',
      content: `${prompt}\n[Image source: ${imagePath}]`,
    })

    const userMessages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages
      .filter((message) => message.type === 'user_text')
    expect(userMessages).toHaveLength(1)
  })

  it('dedupes a prompt when data-only files replay with server-materialized upload paths', () => {
    const prompt = '检查这两个附件'
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [
            {
              id: 'live-user',
              type: 'user_text',
              content: prompt,
              attachments: [
                {
                  type: 'file',
                  name: 'PROJECT.md',
                  data: 'data:text/markdown;base64,IyBQcm9qZWN0',
                },
                {
                  type: 'file',
                  name: 'server.pem',
                  data: 'data:application/x-pem-file;base64,VEVTVA==',
                },
              ],
              timestamp: 1,
            },
          ],
          chatState: 'thinking',
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'user_message_replay',
      content: [
        '@"C:\\Users\\tester\\.claude\\uploads\\sid\\5d3af295-b914-4d44-a686-d665dc46b189-PROJECT.md"',
        '@"C:\\Users\\tester\\.claude\\uploads\\sid\\d81b63cd-978c-42ce-ad9a-3bcd049dc24e-server.pem"',
        prompt,
      ].join(' '),
    })

    const userMessages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages
      .filter((message) => message.type === 'user_text')
    expect(userMessages).toHaveLength(1)
    expect(userMessages?.[0]).toMatchObject({
      content: prompt,
      attachments: [
        { name: 'PROJECT.md', data: 'data:text/markdown;base64,IyBQcm9qZWN0' },
        { name: 'server.pem', data: 'data:application/x-pem-file;base64,VEVTVA==' },
      ],
    })
  })

  it('keeps a replay whose materialized upload filename does not match the current attachment', () => {
    const prompt = '检查这个附件'
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [
            {
              id: 'live-user',
              type: 'user_text',
              content: prompt,
              attachments: [{
                type: 'file',
                name: 'PROJECT.md',
                data: 'data:text/markdown;base64,IyBQcm9qZWN0',
              }],
              timestamp: 1,
            },
          ],
          chatState: 'thinking',
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'user_message_replay',
      content: `@"C:\\Users\\tester\\.claude\\uploads\\sid\\5d3af295-b914-4d44-a686-d665dc46b189-other.md" ${prompt}`,
    })

    const userMessages = useChatStore.getState().sessions[TEST_SESSION_ID]?.messages
      .filter((message) => message.type === 'user_text')
    expect(userMessages).toHaveLength(2)
  })

  it('flushes pending text before appending an error message', () => {
    vi.useFakeTimers()

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ chatState: 'streaming' }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_delta',
      text: 'partial answer before error',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'error',
      message: 'API Error: Provider stream stalled after partial response - no new chunks for 240s',
      code: 'STREAM_IDLE_TIMEOUT',
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      { type: 'assistant_text', content: 'partial answer before error' },
      {
        type: 'error',
        message: 'API Error: Provider stream stalled after partial response - no new chunks for 240s',
        code: 'STREAM_IDLE_TIMEOUT',
      },
    ])

    vi.runOnlyPendingTimers()
    vi.useRealTimers()
  })

  it('flushes throttled deltas only for the stopped session', () => {
    vi.useFakeTimers()

    useChatStore.setState({
      sessions: {
        'session-a': makeSession(),
        'session-b': makeSession(),
      },
    })

    useChatStore.getState().handleServerMessage('session-a', {
      type: 'content_delta',
      text: 'A-only response',
    })
    useChatStore.getState().handleServerMessage('session-b', {
      type: 'content_delta',
      text: 'B-only response',
    })

    useChatStore.getState().stopGeneration('session-a')

    expect(useChatStore.getState().sessions['session-a']?.streamingText).toBe('')
    expect(useChatStore.getState().sessions['session-a']?.messages).toMatchObject([
      { type: 'assistant_text', content: 'A-only response' },
      { type: 'system', content: 'Stopped' },
    ])
    expect(useChatStore.getState().sessions['session-b']?.streamingText).toBe('')

    useChatStore.getState().handleServerMessage('session-b', {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 1 },
    })

    expect(useChatStore.getState().sessions['session-b']?.messages).toMatchObject([
      { type: 'assistant_text', content: 'B-only response' },
    ])

    vi.runOnlyPendingTimers()
    vi.useRealTimers()
  })

  it('does not flush one session throttled delta into another disconnected session', () => {
    vi.useFakeTimers()

    useChatStore.setState({
      sessions: {
        'session-a': makeSession(),
        'session-b': makeSession(),
      },
    })

    useChatStore.getState().handleServerMessage('session-a', {
      type: 'content_delta',
      text: 'A-only response',
    })
    useChatStore.getState().handleServerMessage('session-b', {
      type: 'content_delta',
      text: 'B-only response',
    })

    useChatStore.getState().disconnectSession('session-a')

    expect(useChatStore.getState().sessions['session-a']).toBeUndefined()
    expect(useChatStore.getState().sessions['session-b']?.streamingText).toBe('')

    useChatStore.getState().handleServerMessage('session-b', {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 1 },
    })

    expect(useChatStore.getState().sessions['session-b']?.messages).toMatchObject([
      { type: 'assistant_text', content: 'B-only response' },
    ])

    vi.runOnlyPendingTimers()
    vi.useRealTimers()
  })

  it('ignores late throttled deltas after a session has disconnected', () => {
    vi.useFakeTimers()

    useChatStore.setState({
      sessions: {
        'session-a': makeSession(),
      },
    })

    useChatStore.getState().handleServerMessage('session-a', {
      type: 'content_delta',
      text: 'before disconnect',
    })
    useChatStore.getState().disconnectSession('session-a')

    useChatStore.getState().handleServerMessage('session-a', {
      type: 'content_delta',
      text: 'late stale delta',
    })
    useChatStore.setState({
      sessions: {
        'session-a': makeSession({ chatState: 'idle' }),
      },
    })

    useChatStore.getState().sendMessage('session-a', 'fresh turn')

    expect(useChatStore.getState().sessions['session-a']?.messages).toMatchObject([
      { type: 'user_text', content: 'fresh turn' },
    ])

    vi.runOnlyPendingTimers()
    expect(useChatStore.getState().sessions['session-a']?.streamingText).toBe('')
    vi.useRealTimers()
  })

  it('does not split one streamed markdown reply when task progress arrives mid-stream', () => {
    vi.useFakeTimers()

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: {
          messages: [],
          chatState: 'idle',
          connectionState: 'connected',
          streamingText: '',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 0,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_start',
      blockType: 'text',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_delta',
      text: '1. **`core/audio/waveform.py:19-31`** — 同步阻塞 I/O。',
    })
    vi.advanceTimersByTime(60)

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'status',
      state: 'tool_executing',
      verb: 'Task in progress',
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_delta',
      text: ' 建议直接用 `subprocess.PIPE` 流式处理。',
    })
    vi.advanceTimersByTime(60)

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 2 },
    })

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      {
        type: 'assistant_text',
        content:
          '1. **`core/audio/waveform.py:19-31`** — 同步阻塞 I/O。 建议直接用 `subprocess.PIPE` 流式处理。',
      },
    ])

    vi.runOnlyPendingTimers()
    vi.useRealTimers()
  })

  it('clears transient worktree startup text when normal thinking resumes', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'status',
      state: 'thinking',
      verb: 'Creating worktree',
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.statusVerb).toBe('Creating worktree')

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'status',
      state: 'thinking',
      verb: 'Thinking',
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.statusVerb).toBe('')

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'status',
      state: 'thinking',
      verb: 'Creating worktree',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'status',
      state: 'thinking',
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.statusVerb).toBe('')
  })

  it('sends a desktop notification when the agent finishes a markdown reply', () => {
    vi.useFakeTimers()

    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: {
          messages: [
            { id: 'user-1', type: 'user_text', content: '总结一下', timestamp: Date.now() },
          ],
          chatState: 'streaming',
          connectionState: 'connected',
          streamingText: '',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 0,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_start',
      blockType: 'text',
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_delta',
      text: '## 结果\n\n- **修复完成**\n- `bun test` 已通过',
    })
    vi.advanceTimersByTime(60)
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 2 },
    })

    expect(notifyDesktopMock).toHaveBeenCalledWith(expect.objectContaining({
      cooldownScope: 'agent-completion',
      title: 'cc-haha 已完成回复',
      body: '结果 修复完成 bun test 已通过',
      target: { type: 'session', sessionId: TEST_SESSION_ID },
    }))
    expect(notifyDesktopMock.mock.calls[0]?.[0].dedupeKey).toMatch(
      /^agent-completion:test-session-1:msg-/,
    )
    expect(playCompletionSoundMock).toHaveBeenCalledWith({
      dedupeKey: notifyDesktopMock.mock.calls[0]?.[0].dedupeKey,
    })

    vi.runOnlyPendingTimers()
    vi.useRealTimers()
  })

  it('does not notify when completion has no assistant text', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: {
          messages: [],
          chatState: 'thinking',
          connectionState: 'connected',
          streamingText: '',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 0,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 0 },
    })

    expect(notifyDesktopMock).not.toHaveBeenCalled()
    expect(playCompletionSoundMock).not.toHaveBeenCalled()
  })

  it('does not notify when a completion arrives after the session is already idle', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: {
          messages: [],
          chatState: 'idle',
          connectionState: 'connected',
          streamingText: '用户已停止后的残余文本',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 0,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 1 },
    })

    expect(notifyDesktopMock).not.toHaveBeenCalled()
    expect(playCompletionSoundMock).not.toHaveBeenCalled()
  })

  it('does not play completion sound on user-stopped turns, scheduled-task turns, or history loads', async () => {
    // 1. User-stopped turn (awaitingStopIdle = true)
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'streaming',
          awaitingStopIdle: true,
          streamingText: 'partial reply before stop',
        }),
      },
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 1 },
    })
    expect(playCompletionSoundMock).not.toHaveBeenCalled()

    // 2. Scheduled-task turn (handled by useScheduledTaskDesktopNotifications instead)
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'streaming',
          scheduledTaskTurn: true,
          streamingText: 'scheduled task output',
        }),
      },
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 1 },
    })
    expect(playCompletionSoundMock).not.toHaveBeenCalled()

    // 3. History load never triggers completion sound
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [
        { id: 'hist-user-1', type: 'user', content: 'hi', timestamp: '2026-12-03T08:00:00.000Z' },
        { id: 'hist-assistant-1', type: 'assistant', content: 'hello', timestamp: '2026-12-03T08:00:01.000Z' },
      ],
    })
    await useChatStore.getState().loadHistory(TEST_SESSION_ID)
    expect(playCompletionSoundMock).not.toHaveBeenCalled()
  })

  it('plays completion sound for tool-only turns, mid-turn flushed replies, and alt-less image replies', () => {
    // 1. Tool-only turn ending with no trailing assistant text, even after a follow-up attemptStart advances streamAttemptStartIndex.
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'tool_executing',
          messages: [
            { id: 'u-tool', type: 'user_text', content: 'Run tests', timestamp: 1 },
            { id: 't-bash', type: 'tool_use', toolName: 'Bash', toolUseId: 'tu-1', input: { command: 'echo ok' }, timestamp: 2 },
            { id: 'tr-bash', type: 'tool_result', toolUseId: 'tu-1', content: 'ok', isError: false, timestamp: 3 },
          ],
          streamingText: '',
        }),
      },
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'status',
      state: 'thinking',
      attemptStart: true,
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 1 },
    })
    expect(notifyDesktopMock).not.toHaveBeenCalled()
    expect(playCompletionSoundMock).toHaveBeenCalledWith({
      dedupeKey: `agent-completion:${TEST_SESSION_ID}:t-bash`,
    })
    playCompletionSoundMock.mockReset()

    // 2. Reply already flushed mid-turn via status flushStream: true.
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'streaming',
          messages: [
            { id: 'u-flushed', type: 'user_text', content: 'Explain', timestamp: 3 },
          ],
          streamingText: 'Flushed mid-turn explanation',
        }),
      },
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'status',
      state: 'thinking',
      flushStream: true,
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 1 },
    })
    expect(playCompletionSoundMock).toHaveBeenCalledWith({
      dedupeKey: expect.stringMatching(new RegExp(`^agent-completion:${TEST_SESSION_ID}:msg-`)),
    })
    playCompletionSoundMock.mockReset()

    // 3. Alt-less Markdown image reply (desktop text preview is empty, but turn produced output).
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'streaming',
          messages: [
            { id: 'u-img', type: 'user_text', content: 'Plot chart', timestamp: 4 },
          ],
          streamingText: '![](/tmp/chart.png)',
        }),
      },
    })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 1 },
    })
    expect(notifyDesktopMock).not.toHaveBeenCalled()
    expect(playCompletionSoundMock).toHaveBeenCalledWith({
      dedupeKey: expect.stringMatching(new RegExp(`^agent-completion:${TEST_SESSION_ID}:msg-`)),
    })
  })

  it('does not play completion sound when a remote-stopped turn has only delegated teammate permissions pending', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'permission_pending',
          restoreIdleAfterPermissions: false,
          messages: [
            { id: 'u-del', type: 'user_text', content: 'Coordinate teammates', timestamp: 1 },
            { id: 't-del', type: 'tool_use', toolName: 'Bash', toolUseId: 'tu-del', input: { command: 'ls' }, timestamp: 2 },
          ],
          pendingPermission: {
            requestId: 'perm-del-1',
            toolName: 'Bash',
            toolUseId: 'tu-del-sub',
            input: { command: 'echo hi' },
            subagentName: 'worker-1',
          },
          pendingPermissions: {
            'perm-del-1': {
              requestId: 'perm-del-1',
              toolName: 'Bash',
              toolUseId: 'tu-del-sub',
              input: { command: 'echo hi' },
              subagentName: 'worker-1',
            },
          },
        }),
      },
    })

    // Another client stops the turn: server broadcasts status idle while delegated permission remains pending.
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'status',
      state: 'idle',
    })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.chatState).toBe('permission_pending')
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.restoreIdleAfterPermissions).toBe(true)

    // Interrupted CLI then emits message_complete; must NOT fire a false completion chime.
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 1 },
    })
    expect(playCompletionSoundMock).not.toHaveBeenCalled()
  })

  it('still plays completion sound when a turn finishes while an unconsumed optimisticQueued guide message is pending', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'streaming',
          messages: [
            { id: 'u-main', type: 'user_text', content: 'Refactor auth', timestamp: 1 },
            { id: 'a-flushed', type: 'assistant_text', content: 'Done refactoring auth.', timestamp: 2 },
            { id: 'u-guide', type: 'user_text', content: 'Also update tests', timestamp: 3, optimisticQueued: true },
          ],
          streamingText: '',
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'message_complete',
      usage: { input_tokens: 1, output_tokens: 1 },
    })
    expect(playCompletionSoundMock).toHaveBeenCalledWith({
      dedupeKey: `agent-completion:${TEST_SESSION_ID}:a-flushed`,
    })
  })

  it('clears locallyCreatedEmptySession and confirmedEmptyHistory on user_message_replay and failed loadHistory', async () => {
    clearLocallyCreatedEmptySessionMock.mockClear()
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [],
          chatState: 'idle',
          historyHydrated: true,
          historyStatus: 'ready',
          confirmedEmptyHistory: true,
        }),
      },
    })

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'user_message_replay',
      content: 'Started from H5 phone',
    })
    expect(clearLocallyCreatedEmptySessionMock).toHaveBeenCalledWith(TEST_SESSION_ID)
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.confirmedEmptyHistory).toBe(false)

    // Failed loadHistory also clears confirmedEmptyHistory so error-state sessions never falsely look confirmed empty.
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          messages: [],
          chatState: 'idle',
          historyHydrated: false,
          historyStatus: 'idle',
          confirmedEmptyHistory: true,
        }),
      },
    })
    vi.mocked(sessionsApi.getFullHistory).mockRejectedValueOnce(new Error('network down'))
    await useChatStore.getState().loadHistory(TEST_SESSION_ID)
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('error')
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.confirmedEmptyHistory).toBe(false)
  })

  it('sends Computer Use approval payloads back over websocket', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: {
          messages: [],
          chatState: 'permission_pending',
          connectionState: 'connected',
          streamingText: '',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: {
            requestId: 'cu-1',
            request: {
              requestId: 'cu-1',
              reason: 'Open Finder',
              apps: [],
              requestedFlags: {},
              screenshotFiltering: 'native',
            },
          },
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 0,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })

    useChatStore.getState().respondToComputerUsePermission(TEST_SESSION_ID, 'cu-1', {
      granted: [],
      denied: [],
      flags: {
        clipboardRead: true,
        clipboardWrite: false,
        systemKeyCombos: false,
      },
      userConsented: true,
    })

    expect(sendMock).toHaveBeenCalledWith(TEST_SESSION_ID, {
      type: 'computer_use_permission_response',
      requestId: 'cu-1',
      response: {
        granted: [],
        denied: [],
        flags: {
          clipboardRead: true,
          clipboardWrite: false,
          systemKeyCombos: false,
        },
        userConsented: true,
      },
    })
    expect(
      useChatStore.getState().sessions[TEST_SESSION_ID]?.pendingComputerUsePermission,
    ).toBeNull()
    expect(
      useChatStore.getState().sessions[TEST_SESSION_ID]?.chatState,
    ).toBe('tool_executing')
  })

  it('routes member-session messages through team mailbox delivery instead of websocket', async () => {
    const memberSessionId = 'team-member:security-reviewer@test-team'
    getMemberBySessionIdMock.mockReturnValue({
      agentId: 'security-reviewer@test-team',
      role: 'security-reviewer',
      status: 'running',
    })

    useChatStore.setState({
      sessions: {
        [memberSessionId]: {
          messages: [],
          chatState: 'idle',
          connectionState: 'connected',
          streamingText: '',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 0,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })

    useChatStore.getState().sendMessage(memberSessionId, 'Check the latest regression')
    await Promise.resolve()

    expect(sendMessageToMemberMock).toHaveBeenCalledWith(
      memberSessionId,
      'Check the latest regression',
    )
    expect(sendMock).not.toHaveBeenCalled()
    const sessionMessages = useChatStore.getState().sessions[memberSessionId]?.messages ?? []

    expect(sessionMessages[sessionMessages.length - 1]).toMatchObject({
      type: 'user_text',
      content: 'Check the latest regression',
      pending: true,
    })
  })

  it('routes subagent-session messages through resume control instead of the parent websocket', async () => {
    const subagentSessionId = '__subagent__parent-session__tool-agent-1'
    tabStoreSnapshot.tabs = [{
      sessionId: subagentSessionId,
      title: 'Subagent',
      type: 'subagent',
      status: 'idle',
      sourceSessionId: 'parent-session',
      subagentToolUseId: 'tool-agent-1',
      subagentTaskId: 'agent-1',
    }]
    useChatStore.setState({
      sessions: {
        [subagentSessionId]: makeSession({ chatState: 'idle', messages: [] }),
      },
    })

    useChatStore.getState().sendMessage(subagentSessionId, 'Continue the review')
    await Promise.resolve()

    expect(sendSubagentMessageMock).toHaveBeenCalledWith(
      'parent-session',
      'tool-agent-1',
      'Continue the review',
      'agent-1',
    )
    expect(sendMock).not.toHaveBeenCalledWith(
      subagentSessionId,
      expect.objectContaining({ type: 'user_message' }),
    )
    expect(
      useChatStore.getState().sessions[subagentSessionId]?.messages.at(-1),
    ).toMatchObject({
      type: 'user_text',
      content: 'Continue the review',
      pending: true,
    })
  })

  it('refreshes CLI tasks when switching to an already-connected session', () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: {
          messages: [],
          chatState: 'idle',
          connectionState: 'connected',
          streamingText: '',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 0,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })

    useChatStore.getState().connectToSession(TEST_SESSION_ID)

    expect(fetchSessionTasksMock).toHaveBeenCalledWith(TEST_SESSION_ID)
  })

  it('optimistically titles a new placeholder session from the first user message', () => {
    sessionStoreSnapshot.sessions = [{
      id: TEST_SESSION_ID,
      title: 'New Session',
      createdAt: '2026-05-07T00:00:00.000Z',
      modifiedAt: '2026-05-07T00:00:00.000Z',
      messageCount: 0,
      projectPath: '',
      workDir: '/workspace/project',
      workDirExists: true,
    }]

    useChatStore.getState().sendMessage(TEST_SESSION_ID, '开始优化UI')

    expect(updateSessionTitleMock).toHaveBeenCalledWith(TEST_SESSION_ID, '开始优化UI')
    expect(updateTabTitleMock).toHaveBeenCalledWith(TEST_SESSION_ID, '开始优化UI')
    expect(sendMock).toHaveBeenCalledWith(TEST_SESSION_ID, {
      type: 'user_message',
      content: '开始优化UI',
      attachments: undefined,
    })
  })

  // issue #757: the streaming indicator estimates this turn's output tokens
  // from streamed characters (÷4, mirroring the CLI spinner) instead of
  // showing the previous turn's stale usage.
  it('accumulates streamed text, tool input, and thinking chars for the token estimate', () => {
    vi.useFakeTimers()
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession() } })

    const charsOf = () =>
      useChatStore.getState().sessions[TEST_SESSION_ID]?.streamingResponseChars

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_delta',
      text: 'a'.repeat(40),
    })
    vi.advanceTimersByTime(60)
    expect(charsOf()).toBe(40)

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'content_delta',
      toolInput: '{"a":1}',
    })
    vi.advanceTimersByTime(60)
    expect(charsOf()).toBe(47)

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'thinking',
      text: 'pondering',
    })
    expect(charsOf()).toBe(56)

    vi.runOnlyPendingTimers()
    vi.useRealTimers()
  })

  it('resets the streaming token estimate when the user sends the next message', () => {
    vi.useFakeTimers()
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          streamingResponseChars: 4321,
        }),
      },
    })

    useChatStore.getState().sendMessage(TEST_SESSION_ID, '继续')

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.streamingResponseChars).toBe(0)
    if (session?.elapsedTimer) clearInterval(session.elapsedTimer)
    vi.useRealTimers()
  })
})

// A desktop window left open for hours re-renders a long-finished session as a
// wall of collapsed "已思考" bubbles with no reply text between them. No new LLM
// call happens — the finished turn's stream events are pushed at the renderer a
// second time on top of already-hydrated history. appendAssistantTextMessage
// guards against exactly that replay, `case 'thinking'` does not.
type FinishedTurnStep =
  | { kind: 'thinking'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'tool'; id: string; name: string }

// Verbatim block order of session fd09ae78-297a-427e-a849-5251731bf30c (Kimi
// k3, a Computer Use run): 13 thinking blocks, 5 of them empty. Only the very
// last assistant reply is elided — it is a long markdown table.
const FINISHED_COMPUTER_USE_TURN: FinishedTurnStep[] = [
  { kind: 'thinking', text: 'User wants Computer Use. I need to load the computer-use tools. Let me fetch the tool schemas first.' },
  { kind: 'text', text: '我先加载 Computer Use 工具，然后严格按顺序执行。' },
  { kind: 'tool', id: 'tool_aJGuYYOY4gzHHHFIaTus4M3e', name: 'ToolSearch' },
  { kind: 'thinking', text: 'Start: get_app_state to find search box, then step 1 click it. User wants get_app_state after each step and report the search field content.' },
  { kind: 'tool', id: 'tool_kosJoZ93D4WBqAWnmelI9Rik', name: 'mcp__computer-use__get_app_state' },
  { kind: 'thinking', text: 'Search box at approx (410, 50). Step 1: single click.' },
  { kind: 'text', text: '初始状态：搜索框为空（只有放大镜占位图标），位置约 (410, 50)。\n\n**第 1 步：单击搜索框**' },
  { kind: 'tool', id: 'tool_KlLouIdZHyPcj0Jbmy5nfJOf', name: 'mcp__computer-use__click' },
  { kind: 'thinking', text: '' },
  { kind: 'tool', id: 'tool_lNWmFSm7Er61dyZJcWGkGH6b', name: 'mcp__computer-use__get_app_state' },
  { kind: 'thinking', text: 'Step 1 done: search box still empty (only magnifier icon). Step 2: type "test".' },
  { kind: 'text', text: '第 1 步后：搜索框里**为空**（只有放大镜占位图标，无文字）。\n\n**第 2 步：type_text 输入 "test"**' },
  { kind: 'tool', id: 'tool_hTHyhielyvIaUIWN6YJDz2g5', name: 'mcp__computer-use__type_text' },
  { kind: 'thinking', text: '' },
  { kind: 'tool', id: 'tool_951Y0sQNx8tMZGGMS7XjVeOL', name: 'mcp__computer-use__get_app_state' },
  { kind: 'thinking', text: 'Step 2 done: search box still empty — "test" did not appear. Report honestly. Step 3: type "abc".' },
  { kind: 'text', text: '第 2 步后：搜索框里**为空** —— "test" 没有显示出来。\n\n**第 3 步：type_text 输入 "abc"**' },
  { kind: 'tool', id: 'tool_Y1MzoPySfdwd7tNrFj389CEN', name: 'mcp__computer-use__type_text' },
  { kind: 'thinking', text: 'Continue: get_app_state after step 3.' },
  { kind: 'tool', id: 'tool_8TrKG2qCE6Q4bDYE5hMvngSW', name: 'mcp__computer-use__get_app_state' },
  { kind: 'thinking', text: 'Step 3 done: still empty. Step 4: double-click search box.' },
  { kind: 'text', text: '第 3 步后：搜索框里**依然为空** —— "abc" 也没有显示。\n\n**第 4 步：双击搜索框**' },
  { kind: 'tool', id: 'tool_qguIh8LXvDxOn6wE4aSlys2K', name: 'mcp__computer-use__click' },
  { kind: 'thinking', text: '' },
  { kind: 'tool', id: 'tool_T4513oOu6to3GY1EeEPMLvFr', name: 'mcp__computer-use__get_app_state' },
  { kind: 'thinking', text: '' },
  { kind: 'text', text: '第 4 步后：搜索框里**仍然为空**，界面无任何变化。\n\n**第 5 步：type_text 输入 "xyz"**' },
  { kind: 'tool', id: 'tool_XhJWl5aNuSPaUXctFQ91KSPM', name: 'mcp__computer-use__type_text' },
  { kind: 'thinking', text: '' },
  { kind: 'tool', id: 'tool_b2c5HshyO48rmbYqmlcGj94K', name: 'mcp__computer-use__get_app_state' },
  { kind: 'thinking', text: 'Done. Report all 5 steps faithfully.' },
  { kind: 'text', text: '5 步全部完成，如实汇报每步后搜索框的内容：' },
]

const FIRST_THINKING = FINISHED_COMPUTER_USE_TURN[0] as { kind: 'thinking'; text: string }
const LAST_THINKING = FINISHED_COMPUTER_USE_TURN[30] as { kind: 'thinking'; text: string }

/** The CLI persists one transcript entry per content block; mirror that shape. */
function buildFinishedTurnHistory(): MessageEntry[] {
  const entries: MessageEntry[] = [{
    id: 'cu-prompt',
    type: 'user',
    timestamp: '2026-07-28T15:00:00.000Z',
    content: '用 Computer Use 操作网易云音乐，严格按顺序做，每步做完立刻 get_app_state。',
  }]
  FINISHED_COMPUTER_USE_TURN.forEach((step, index) => {
    const timestamp = new Date(Date.UTC(2026, 6, 28, 15, 1, index)).toISOString()
    if (step.kind === 'thinking') {
      entries.push({ id: `cu-a-${index}`, type: 'assistant', timestamp, content: [{ type: 'thinking', thinking: step.text }] })
      return
    }
    if (step.kind === 'text') {
      entries.push({ id: `cu-a-${index}`, type: 'assistant', timestamp, content: [{ type: 'text', text: step.text }] })
      return
    }
    entries.push({ id: `cu-a-${index}`, type: 'assistant', timestamp, content: [{ type: 'tool_use', name: step.name, id: step.id, input: {} }] })
    entries.push({ id: `cu-u-${index}`, type: 'user', timestamp, content: [{ type: 'tool_result', tool_use_id: step.id, content: 'ok', is_error: false }] })
  })
  return entries
}

/**
 * Push the finished turn at the renderer exactly as the server emits it. Both
 * emit paths skip falsy thinking (`handler.ts` thinking_delta and the
 * no-stream-events assistant fallback), so the five empty transcript blocks
 * never reach the wire — `withEmptyThinking` exists only for the defensive case.
 */
function replayFinishedTurn(options: { withText: boolean; withEmptyThinking?: boolean }) {
  const store = useChatStore.getState()
  for (const step of FINISHED_COMPUTER_USE_TURN) {
    if (step.kind === 'thinking') {
      if (step.text || options.withEmptyThinking) {
        store.handleServerMessage(TEST_SESSION_ID, { type: 'thinking', text: step.text })
      }
      continue
    }
    if (step.kind === 'text') {
      if (options.withText) store.handleServerMessage(TEST_SESSION_ID, { type: 'content_delta', text: step.text })
      continue
    }
    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_use_complete',
      toolName: step.name,
      toolUseId: step.id,
      input: {},
    })
    store.handleServerMessage(TEST_SESSION_ID, {
      type: 'tool_result',
      toolUseId: step.id,
      content: 'ok',
      isError: false,
    })
  }
}

function thinkingBlocks() {
  return (useChatStore.getState().sessions[TEST_SESSION_ID]?.messages ?? [])
    .filter((message) => message.type === 'thinking')
    .map((message) => message.content)
}

describe('chatStore wake replay of a finished thinking turn', () => {
  beforeEach(async () => {
    sendMock.mockReset()
    notifyDesktopMock.mockReset()
    playCompletionSoundMock.mockReset()
    updateTabStatusMock.mockReset()
    getMemberBySessionIdMock.mockReset()
    getMemberBySessionIdMock.mockReturnValue(null)
    connectionStateHandlers.clear()
    vi.mocked(sessionsApi.getFullHistory).mockReset()
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValue({ messages: buildFinishedTurnHistory() })
    localStorage.clear()
    useSettingsStore.setState({ locale: 'en' })
    useChatStore.setState({
      ...initialState,
      sessions: { [TEST_SESSION_ID]: makeSession({ chatState: 'idle', messages: [] }) },
    })
    await useChatStore.getState().loadHistory(TEST_SESSION_ID)
  })

  afterEach(() => {
    const timer = useChatStore.getState().sessions[TEST_SESSION_ID]?.elapsedTimer
    if (timer) clearInterval(timer)
  })

  it('hydrates the finished turn as eight non-empty thinking blocks', () => {
    // Sanity check on the fixture: history mapping drops the five empty
    // thinking blocks, so anything empty on screen came from the stream path.
    expect(thinkingBlocks()).toHaveLength(8)
    expect(thinkingBlocks().every((content) => content.trim().length > 0)).toBe(true)
  })

  it('does not re-append hydrated thinking when a finished turn is replayed after wake', () => {
    const before = thinkingBlocks()

    replayFinishedTurn({ withText: false })

    expect(thinkingBlocks()).toEqual(before)
  })

  // Defensive. The transcript really does hold five empty thinking blocks and
  // history mapping filters them, but no server emit path puts an empty
  // thinking event on the wire today — so a collapsed "已思考" row on screen is
  // not by itself proof that an empty block was streamed.
  it('does not spawn empty thinking bubbles from replayed empty thinking events', () => {
    replayFinishedTurn({ withText: false, withEmptyThinking: true })

    expect(thinkingBlocks().filter((content) => !content.trim())).toEqual([])
  })

  it('does not merge the turn tail into the turn head when the replay wraps around', () => {
    replayFinishedTurn({ withText: false })
    replayFinishedTurn({ withText: false })

    // The last thinking block of one replay round and the first of the next
    // arrive back to back with nothing between them, so the merge branch glues
    // two unrelated reasoning blocks into a single bubble.
    expect(thinkingBlocks().filter((content) =>
      content.includes(LAST_THINKING.text) && content.includes(FIRST_THINKING.text),
    )).toEqual([])
  })

  it('does not grow the thinking wall with every extra replay round', () => {
    const hydrated = thinkingBlocks().length

    replayFinishedTurn({ withText: false })
    const afterFirst = thinkingBlocks().length
    replayFinishedTurn({ withText: false })
    const afterSecond = thinkingBlocks().length

    expect({ afterFirst, afterSecond }).toEqual({
      afterFirst: hydrated,
      afterSecond: hydrated,
    })
  })

  // Reply text is deliberately NOT deduped here any more, and this test records why.
  //
  // de52656bb added two defences at once: uuid dedup on the server, and a content-
  // equality scan in this store. Only the first can be correct — the second cannot
  // tell a replay from a reply the model genuinely produced twice, and it dropped the
  // second one with no way to get it back (see 'keeps a reply the agent genuinely
  // produced twice in one turn'). d39e82b62 tried to bound the scan and was reverted
  // in 3a630db11.
  //
  // Removing it is safe because a whole-turn replay cannot reach this store: the SDK
  // channel has exactly one ingress, handler.ts:583 -> handleSdkPayload, which drops
  // every already-seen uuid at conversationService.ts:1047 before parsing goes any
  // further. Its 2000-uuid window covers the worst case de52656bb measured, 858
  // messages replayed 31 times.
  //
  // So this asserts what the store is actually responsible for: replayed text arrives
  // as normal text and is appended: the identity check belongs upstream. The thinking
  // case above still dedupes, because a thinking block carries no id at all — that
  // guard has no identity-based alternative to defer to.
  it('appends replayed reply text, leaving replay identity to the server', () => {
    const assistantTextOf = () => (useChatStore.getState().sessions[TEST_SESSION_ID]?.messages ?? [])
      .filter((message) => message.type === 'assistant_text')
      .map((message) => message.content)
    const before = assistantTextOf()

    replayFinishedTurn({ withText: true })

    expect(assistantTextOf().length).toBeGreaterThan(before.length)
  })
})

// Regression coverage for the activity panel losing its rows: visibility is
// derived from volatile client caches, so the reset/reload/abort paths below
// must not drain background task state.
describe('chatStore activity state survival across reload paths', () => {
  const runningTask = {
    taskId: 'agent-task-1',
    taskType: 'agent',
    status: 'running' as const,
    startedAt: 10,
    updatedAt: 10,
  }

  beforeEach(() => {
    sendMock.mockReset()
    getMemberBySessionIdMock.mockReset()
    getMemberBySessionIdMock.mockReturnValue(null)
    fetchSessionTasksMock.mockReset()
    setTasksFromTodosMock.mockReset()
    markCompletedAndDismissedMock.mockReset()
    updateTabStatusMock.mockReset()
    connectionStateHandlers.clear()
    vi.mocked(sessionsApi.getHistoryPage).mockReset()
    vi.mocked(sessionsApi.getHistoryPage).mockResolvedValue({ messages: [] })
    vi.mocked(sessionsApi.getFullHistory).mockReset()
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValue({ messages: [] })
    vi.mocked(sessionsApi.getSlashCommands).mockReset()
    vi.mocked(sessionsApi.getSlashCommands).mockResolvedValue({ commands: [] })
    sessionStoreSnapshot.sessions = []
    cliTaskStoreSnapshot.tasks = []
    cliTaskStoreSnapshot.sessionId = null
    tabStoreSnapshot.tabs = []
    localStorage.clear()
    useSettingsStore.setState({ locale: 'en' })
    useChatStore.setState({
      ...initialState,
      sessions: {},
    })
  })

  it('reloadHistory keeps running background tasks that are not in the transcript yet', async () => {
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          messages: [{ id: 'm1', type: 'assistant_text', content: 'old', timestamp: 1 }],
          backgroundAgentTasks: { 'agent-task-1': runningTask },
        }),
      },
    })

    await useChatStore.getState().reloadHistory(TEST_SESSION_ID)

    expect(
      useChatStore.getState().sessions[TEST_SESSION_ID]?.backgroundAgentTasks?.['agent-task-1'],
    ).toMatchObject({ status: 'running' })
  })

  it('reloadHistory still lets transcript terminal state reconcile a stopped task', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [],
      taskNotifications: [
        {
          taskId: 'agent-task-1',
          toolUseId: 'tool-use-1',
          status: 'stopped',
          summary: 'Stopped',
          timestamp: '2026-08-02T00:00:10.000Z',
        },
      ],
    } as never)
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          messages: [{ id: 'm1', type: 'assistant_text', content: 'old', timestamp: 1 }],
          backgroundAgentTasks: { 'agent-task-1': runningTask },
        }),
      },
    })

    await useChatStore.getState().reloadHistory(TEST_SESSION_ID)

    expect(
      useChatStore.getState().sessions[TEST_SESSION_ID]?.backgroundAgentTasks?.['agent-task-1']?.status,
    ).toBe('stopped')
  })

  it('connectToSession reset branch preserves background activity of a disconnected session', () => {
    const notifications = {
      'agent-task-1': {
        taskId: 'agent-task-1',
        toolUseId: 'tool-use-1',
        status: 'running' as const,
        summary: 'Working',
        timestamp: 10,
      },
    }
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          connectionState: 'disconnected',
          messages: [{ id: 'm1', type: 'assistant_text', content: 'old', timestamp: 1 }],
          backgroundAgentTasks: { 'agent-task-1': runningTask },
          agentTaskNotifications: notifications as never,
        }),
      },
    })

    useChatStore.getState().connectToSession(TEST_SESSION_ID)

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.backgroundAgentTasks?.['agent-task-1']).toMatchObject({ status: 'running' })
    expect(session?.agentTaskNotifications).toEqual(notifications)
  })

  it.each(['loadHistory', 'reloadHistory'] as const)('keeps stopped live output and tool context when %s omits oversized records', async (method) => {
    useChatStore.getState().disconnectSession(TEST_SESSION_ID)
    const original: UIMessage[] = [
      { id: 'user', type: 'user_text', content: 'Read the file', timestamp: 1 },
      { id: 'tool', type: 'tool_use', toolUseId: 'read-1', toolName: 'Read', input: { file_path: '/fixture/large.txt' }, isPending: false, timestamp: 2 },
      { id: 'result', type: 'tool_result', toolUseId: 'read-1', content: 'file contents', isError: false, timestamp: 3 },
    ]
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession({
      messages: original, historyHydrated: true, historyStatus: 'ready',
      chatState: 'thinking', streamingText: 'Partial answer before stop',
    }) } })
    useChatStore.getState().stopGeneration(TEST_SESSION_ID)
    const stopped = useChatStore.getState().sessions[TEST_SESSION_ID]!.messages
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({
      messages: [{ id: 'result', type: 'user', timestamp: new Date(3).toISOString(), content: [{ type: 'tool_result', tool_use_id: 'read-1', content: 'file contents' }] }],
      page: { nextCursor: null, hasMore: false, historyComplete: false, sourceVersion: 'oversized-fixture', scannedBytes: 10_000_000, omittedOversizedEntries: 1 },
    })

    await useChatStore.getState()[method](TEST_SESSION_ID)

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]!
    expect(session.chatState).toBe('idle')
    expect(session.messages.map(message => message.type)).toEqual(stopped.map(message => message.type))
    expect(session.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'user_text', content: 'Read the file' }),
      expect.objectContaining({ type: 'tool_use', toolUseId: 'read-1', toolName: 'Read' }),
      expect.objectContaining({ type: 'assistant_text', content: 'Partial answer before stop' }),
    ]))
    expect(session.historyPage?.nextCursor).toBeNull()
    expect(session.historyWindowed).toBe(true)
  })

  it('does not duplicate stopped text when repeatedly reloading incomplete history', async () => {
    useChatStore.getState().disconnectSession(TEST_SESSION_ID)
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession({
      historyHydrated: true, historyStatus: 'ready', chatState: 'thinking', streamingText: 'Stopped answer',
      messages: [{ id: 'user-live', type: 'user_text', content: 'Continue', timestamp: 1 }],
    }) } })
    useChatStore.getState().stopGeneration(TEST_SESSION_ID)
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValue({
      messages: [
        { id: 'user-disk', type: 'user', content: 'Continue', timestamp: new Date(1).toISOString() },
        { id: 'answer-disk', type: 'assistant', content: 'Stopped answer', timestamp: new Date(2).toISOString() },
        { id: 'stop-disk', type: 'system', content: { subtype: 'generation_stopped' }, timestamp: new Date(3).toISOString() },
      ],
      page: { nextCursor: null, hasMore: false, historyComplete: false, sourceVersion: 'omitted-earlier-tool', scannedBytes: 10, omittedOversizedEntries: 1 },
    })
    await useChatStore.getState().reloadHistory(TEST_SESSION_ID)
    await useChatStore.getState().reloadHistory(TEST_SESSION_ID)
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]!.messages).toMatchObject([
      { type: 'user_text', content: 'Continue', transcriptMessageId: 'user-disk' },
      { type: 'assistant_text', content: 'Stopped answer', transcriptMessageId: 'answer-disk' },
      { type: 'system', content: 'Stopped', transcriptMessageId: 'stop-disk' },
    ])
  })

  it('restores partial streamed text and the stopped state after reopening the session', async () => {
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession({
      chatState: 'streaming',
      streamingText: '0001\n0002\n',
      messages: [{ id: 'live-user', type: 'user_text', content: 'Count to 1000', timestamp: 1 }],
    }) } })

    useChatStore.getState().stopGeneration(TEST_SESSION_ID)
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'assistant_text', content: '0001\n0002\n' }),
      expect.objectContaining({ type: 'system', content: 'Stopped' }),
    ]))

    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({ messages: [
      { id: 'disk-user', type: 'user', content: 'Count to 1000', timestamp: new Date(1).toISOString() },
      { id: 'disk-partial', type: 'assistant', content: '0001\n0002\n', timestamp: new Date(2).toISOString() },
      { id: 'disk-stop', type: 'system', content: { subtype: 'generation_stopped' }, timestamp: new Date(3).toISOString() },
    ] })
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession({ messages: [] }) } })

    await useChatStore.getState().loadHistory(TEST_SESSION_ID)

    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toMatchObject([
      { type: 'user_text', content: 'Count to 1000' },
      { type: 'assistant_text', content: '0001\n0002\n', transcriptMessageId: 'disk-partial' },
      { type: 'system', content: 'Stopped', transcriptMessageId: 'disk-stop' },
    ])
  })

  it('shows a bounded page immediately and restores state independently without treating the tail as authoritative', async () => {
    const page = { nextCursor: 'older', hasMore: true, historyComplete: false, sourceVersion: 'v1', scannedBytes: 1024, omittedOversizedEntries: 0 }
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({ messages: [{ id: 'tail', type: 'assistant', content: 'recent', timestamp: '2026-01-01T00:00:00Z' }], page })
    let resolveRecovery!: (value: Awaited<ReturnType<typeof sessionsApi.getHistoryRecovery>>) => void
    vi.mocked(sessionsApi.getHistoryRecovery).mockReturnValueOnce(new Promise((resolve) => { resolveRecovery = resolve }))
    const usage = { input_tokens: 321, output_tokens: 123 }
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession({ tokenUsage: usage }) } })
    await useChatStore.getState().loadHistory(TEST_SESSION_ID)
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.messages).toEqual(expect.arrayContaining([expect.objectContaining({ content: 'recent' })]))
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.tokenUsage).toBe(usage)
    expect(setTasksFromTodosMock).not.toHaveBeenCalled()
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyRecoveryStatus).toBe('loading')
    resolveRecovery({ status: 'ready', sourceVersion: 'v1', omittedRecords: 0, messages: [], tokenUsage: { input_tokens: 999, output_tokens: 888 } })
    await vi.waitFor(() => expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyRecoveryStatus).toBe('ready'))
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.tokenUsage).toEqual({ input_tokens: 999, output_tokens: 888 })
  })

  it('cancels stale background recovery before an authoritative history reload', async () => {
    const page = { nextCursor: 'older', hasMore: true, historyComplete: false, sourceVersion: 'v1', scannedBytes: 10, omittedOversizedEntries: 0 }
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({ messages: [], page })
    let resolveRecovery!: (value: Awaited<ReturnType<typeof sessionsApi.getHistoryRecovery>>) => void
    let signal: AbortSignal | undefined
    vi.mocked(sessionsApi.getHistoryRecovery).mockImplementationOnce((_id, options) => {
      signal = options?.signal
      return new Promise((resolve) => { resolveRecovery = resolve })
    })
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession() } })
    await useChatStore.getState().loadHistory(TEST_SESSION_ID)
    await useChatStore.getState().reloadHistory(TEST_SESSION_ID)
    expect(signal?.aborted).toBe(true)
    resolveRecovery({ status: 'ready', sourceVersion: 'v1', messages: [], tokenUsage: { input_tokens: 999, output_tokens: 999 }, omittedRecords: 0 })
    await Promise.resolve()
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.tokenUsage).toEqual({ input_tokens: 0, output_tokens: 0 })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyRecoveryStatus).toBe('ready')
  })

  it('restores complete recovery fields from a newer append without clearing incomplete fields', async () => {
    const page = { nextCursor: 'older', hasMore: true, historyComplete: false, sourceVersion: '1:2:10:1', scannedBytes: 10, omittedOversizedEntries: 0 }
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({ messages: [], page })
    vi.mocked(sessionsApi.getHistoryRecovery).mockResolvedValueOnce({
      status: 'incomplete', sourceVersion: '1:2:20:2', omittedRecords: 1, messages: [],
      completeness: { usage: true, goal: false, todos: false, activity: false },
      tokenUsage: { input_tokens: 999, output_tokens: 888 },
    })
    const goal = { action: 'created' as const, objective: 'Preserve live goal', updatedAt: 1 }
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession({ activeGoal: goal }) } })
    await useChatStore.getState().loadHistory(TEST_SESSION_ID)
    await vi.waitFor(() => expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyRecoveryStatus).toBe('incomplete'))
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.tokenUsage).toEqual({ input_tokens: 999, output_tokens: 888 })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.activeGoal).toBe(goal)
    expect(setTasksFromTodosMock).not.toHaveBeenCalled()
  })

  it('prepends an older page into the single mounted timeline without touching live rows', async () => {
    const live = [{ id: 'live', type: 'assistant_text' as const, content: 'Live', timestamp: 1 }]
    const page = { nextCursor: 'older', hasMore: true, historyComplete: false, sourceVersion: 'v1', scannedBytes: 1024, omittedOversizedEntries: 0 }
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession({ messages: live, chatState: 'thinking', historyPage: page }) } })
    vi.mocked(sessionsApi.getHistoryPage).mockResolvedValueOnce({
      messages: [{ id: 'old', type: 'user', content: 'old page', timestamp: '2020-01-01T00:00:00Z' }],
      page: { nextCursor: null, previousCursor: null, hasMore: false, historyComplete: true, sourceVersion: 'v1', scannedBytes: 2048, omittedOversizedEntries: 0 },
    })
    await useChatStore.getState().loadOlderHistory(TEST_SESSION_ID)
    const current = useChatStore.getState().sessions[TEST_SESSION_ID]
    // The older row is mounted ahead of the live rows in one array; no separate
    // browse window, no tail eviction, no seam between pages.
    expect(current?.messages.map(message => message.id)).toEqual(['old', 'live'])
    expect(current?.chatState).toBe('thinking')
    expect(current?.historyPage?.nextCursor).toBeNull()
    expect(current?.historyWindowed).toBe(false)
  })

  it('keeps historyWindowed until every older page is loaded', async () => {
    const page = { nextCursor: 'older', hasMore: true, historyComplete: false, sourceVersion: 'v1', scannedBytes: 1024, omittedOversizedEntries: 0 }
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession({ messages: [], historyPage: page }) } })
    vi.mocked(sessionsApi.getHistoryPage).mockResolvedValueOnce({
      messages: [{ id: 'old', type: 'user', content: 'old page', timestamp: '2020-01-01T00:00:00Z' }],
      page: { nextCursor: 'older-2', previousCursor: null, hasMore: true, historyComplete: false, sourceVersion: 'v1', scannedBytes: 2048, omittedOversizedEntries: 0 },
    })
    await useChatStore.getState().loadOlderHistory(TEST_SESSION_ID)
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyWindowed).toBe(true)
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyPage?.nextCursor).toBe('older-2')
  })

  it('does not request an older page twice while one is in flight', async () => {
    const page = { nextCursor: 'older', hasMore: true, historyComplete: false, sourceVersion: 'v1', scannedBytes: 1024, omittedOversizedEntries: 0 }
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession({ historyPage: page }) } })
    let resolvePage: ((value: SessionHistoryPage) => void) | undefined
    vi.mocked(sessionsApi.getHistoryPage).mockReturnValueOnce(new Promise<SessionHistoryPage>((resolve) => { resolvePage = resolve }))
    const first = useChatStore.getState().loadOlderHistory(TEST_SESSION_ID)
    const second = useChatStore.getState().loadOlderHistory(TEST_SESSION_ID)
    resolvePage?.({ messages: [], page: { nextCursor: null, previousCursor: null, hasMore: false, historyComplete: true, sourceVersion: 'v1', scannedBytes: 2048, omittedOversizedEntries: 0 } })
    await Promise.all([first, second])
    expect(vi.mocked(sessionsApi.getHistoryPage)).toHaveBeenCalledTimes(1)
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyPageLoading).toBe(false)
  })



  it('keeps complete user payloads through send and repeated replay', () => {
    const content = 'start ' + 'x'.repeat(40_000) + ' final requirement'
    const data = 'data:image/png;base64,' + 'A'.repeat(60_000)
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession() } })
    useChatStore.getState().sendMessage(TEST_SESSION_ID, content, [
      { type: 'image', name: 'image.png', data, mimeType: 'image/png' },
      { type: 'file', name: 'notes.md', path: '/tmp/notes.md' },
    ])
    for (let index = 0; index < 3; index++) {
      useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
        type: 'user_message_replay', content: `@"/tmp/notes.md" ${content}`,
      })
    }
    const users = useChatStore.getState().sessions[TEST_SESSION_ID]!.messages.filter(message => message.type === 'user_text')
    expect(users).toHaveLength(1)
    expect(users[0]).toMatchObject({
      content,
      attachments: [
        { type: 'image', name: 'image.png', data, mimeType: 'image/png' },
        { type: 'file', name: 'notes.md', path: '/tmp/notes.md' },
      ],
    })
  })

  it('preserves both sides of a completed large Edit tool', () => {
    const input = { file_path: '/tmp/file.ts', old_string: 'old line\n'.repeat(5000), new_string: 'fixed' }
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession() } })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, { type: 'tool_use_complete', toolName: 'Edit', toolUseId: 'large-edit', input })
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]!.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'tool_use', toolUseId: 'large-edit', input }),
    ]))
  })

  it('keeps the complete long streaming reply through completion and canonical history reconciliation', async () => {
    vi.useFakeTimers()
    try {
      const content = 'HEAD_SENTINEL' + 'm'.repeat(70_000) + 'TAIL_SENTINEL'
      const canonical: MessageEntry[] = [
        { id: 'user-long', type: 'user', content: 'write', timestamp: new Date(1).toISOString() },
        { id: 'assistant-long', type: 'assistant', content, timestamp: new Date(2).toISOString() },
      ]
      vi.mocked(sessionsApi.getFullHistory).mockResolvedValue({ messages: canonical, page: {
        nextCursor: null, hasMore: false, historyComplete: true, sourceVersion: 'long-fixture', scannedBytes: 71_000, omittedOversizedEntries: 0,
      } })
      useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession({
        historyHydrated: true, historyStatus: 'ready',
        messages: [{ id: 'user-long', type: 'user_text', content: 'write', transcriptMessageId: 'user-long', timestamp: 1 }],
      }) } })
      const store = useChatStore.getState()
      store.handleServerMessage(TEST_SESSION_ID, { type: 'content_start', blockType: 'text' })
      store.handleServerMessage(TEST_SESSION_ID, { type: 'content_delta', text: content })
      await vi.advanceTimersByTimeAsync(51)
      expect(useChatStore.getState().sessions[TEST_SESSION_ID]!.streamingText).toBe(content)
      store.handleServerMessage(TEST_SESSION_ID, { type: 'message_complete', usage: { input_tokens: 1, output_tokens: 1 } })
      await vi.advanceTimersByTimeAsync(801)
      const replies = useChatStore.getState().sessions[TEST_SESSION_ID]!.messages.filter(message => message.type === 'assistant_text')
      expect(replies).toHaveLength(1)
      expect(replies[0]).toMatchObject({ content, transcriptMessageId: 'assistant-long' })
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })

  it('trims activity text without changing task control state, permission input, or mounted history', () => {
    const raw = 'x'.repeat(2_000_000)
    const task = { taskId: 'task', toolUseId: 'tool', status: 'running' as const, startedAt: 1, updatedAt: 2, prompt: raw, result: raw, summary: raw }
    const permission = { requestId: 'permission', toolName: 'Bash', input: { command: raw } }
    const messageRows = Array.from({ length: 600 }, (_, row) => ({ id: String(row), type: 'assistant_text' as const, content: 'x'.repeat(30_000), timestamp: row }))
    useChatStore.getState().applyBoundedUpdate(() => ({ sessions: { [TEST_SESSION_ID]: makeSession({
      messages: messageRows,
      backgroundAgentTasks: { task },
      agentTaskNotifications: { tool: { taskId: 'task', toolUseId: 'tool', status: 'completed', result: raw, summary: raw } },
      pendingPermission: permission,
    }) } }))
    const session = useChatStore.getState().sessions[TEST_SESSION_ID]!
    // Transcript rows are never evicted from the middle of a mounted timeline;
    // the per-session budget only trims the activity projections.
    expect(session.messages).toBe(messageRows)
    expect(session.messages.length).toBe(600)
    expect(session.backgroundAgentTasks?.task).toMatchObject({ taskId: 'task', toolUseId: 'tool', status: 'running', startedAt: 1, updatedAt: 2 })
    expect(session.pendingPermission).toBe(permission)
    // Activity previews are trimmed; the original large fields are not
    // preserved in the bounded projection.
    expect(session.backgroundAgentTasks?.task?.prompt?.length ?? 0).toBeLessThan(raw.length)
    expect(session.backgroundAgentTasks?.task?.truncatedFields).toEqual({ prompt: true, result: true, summary: true })
    expect(session.agentTaskNotifications?.tool?.result?.length ?? 0).toBeLessThan(raw.length)
    expect(session.agentTaskNotifications?.tool?.result?.endsWith('…')).toBe(true)
    expect(session.agentTaskNotifications?.tool?.truncatedFields).toEqual({ result: true, summary: true })
    expect(task.result).toHaveLength(2_000_000)
    expect(permission.input.command).toHaveLength(2_000_000)
  })

  it('preserves 75 subagent reports untruncated in a single session and marks evicted notifications across 20 sessions (#2156)', () => {
    const report = `${'# Report\n\n'}${'detail line\n'.repeat(105)}`
    const singleNotifications = Object.fromEntries(Array.from({ length: 75 }, (_, index) => [
      `tool-${index}`,
      {
        taskId: `task-${index}`,
        toolUseId: `tool-${index}`,
        status: 'completed' as const,
        summary: `Task ${index} completed`,
        result: report,
      },
    ]))
    useChatStore.getState().applyBoundedUpdate(() => ({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ agentTaskNotifications: singleNotifications }),
      },
    }))
    const single = useChatStore.getState().sessions[TEST_SESSION_ID]!
    expect(single.agentTaskNotificationsEvicted).toBeUndefined()
    expect(single.agentTaskNotifications['tool-0']?.result).toBe(report)
    expect(single.agentTaskNotifications['tool-0']?.truncatedFields).toBeUndefined()

    const twentySessions = Object.fromEntries(Array.from({ length: 20 }, (_, sessionIndex) => {
      const notifications = Object.fromEntries(Array.from({ length: 150 }, (_, index) => [
        `tool-${index}`,
        {
          taskId: `task-${index}`,
          toolUseId: `tool-${index}`,
          status: 'completed' as const,
          summary: `Task ${index} completed`,
          result: report,
          timestamp: new Date(index + 1).toISOString(),
        },
      ]))
      return [`s-${sessionIndex}`, makeSession({ agentTaskNotifications: notifications })]
    }))
    useChatStore.getState().applyBoundedUpdate(() => ({ sessions: twentySessions }))
    const crowded = useChatStore.getState().sessions['s-0']!
    // terminalLimit = floor(4000 / (2 * 20)) = 100 -> 50 oldest evicted
    expect(Object.keys(crowded.agentTaskNotifications)).toHaveLength(100)
    expect(crowded.agentTaskNotificationsEvicted).toBe(true)
    expect(crowded.agentTaskNotifications['tool-149']?.truncatedFields?.result).toBe(true)
    expect(crowded.agentTaskNotifications['tool-149']?.result?.endsWith('…')).toBe(true)

    useChatStore.getState().handleServerMessage('s-0', {
      type: 'system_notification',
      subtype: 'session_cleared',
    })
    const cleared = useChatStore.getState().sessions['s-0']!
    expect(cleared.agentTaskNotifications).toEqual({})
    expect(cleared.agentTaskNotificationsEvicted).toBe(false)
  })

  it('recovers untruncated notification text when merging restored history over a previously truncated in-memory copy (#2156)', () => {
    const fullResult = 'Full untruncated markdown report recovered from disk.'
    const merged = mergeReconstructedRunActivity(
      {
        agentTaskNotifications: {
          'tool-1': {
            taskId: 'task-1',
            toolUseId: 'tool-1',
            status: 'completed',
            result: 'Full untruncated…',
            truncatedFields: { result: true },
          },
        },
        backgroundAgentTasks: {},
      },
      {
        agentTaskNotifications: {
          'tool-1': {
            taskId: 'task-1',
            toolUseId: 'tool-1',
            status: 'completed',
            result: fullResult,
          },
        },
        backgroundAgentTasks: {},
      },
      { preferCurrent: true },
    )
    expect(merged.agentTaskNotifications['tool-1']?.result).toBe(fullResult)
    expect(merged.agentTaskNotifications['tool-1']?.truncatedFields).toBeUndefined()

    const preservedTask = mergeBackgroundAgentTaskRecords(
      {
        'task-1': {
          taskId: 'task-1',
          toolUseId: 'tool-1',
          status: 'running',
          prompt: 'trimmed prompt…',
          truncatedFields: { prompt: true },
          startedAt: 1,
          updatedAt: 2,
        },
      },
      {
        'task-1': {
          taskId: 'task-1',
          toolUseId: 'tool-1',
          status: 'running',
          lastToolName: 'Read',
          startedAt: 1,
          updatedAt: 3,
        },
      },
    )
    expect(preservedTask['task-1']?.truncatedFields).toEqual({ prompt: true })
  })

  it('shares a terminal activity count budget across twenty sessions without dropping active lifecycles', () => {
    const sessions = Object.fromEntries(Array.from({ length: 20 }, (_, sessionIndex) => {
      const tasks = Object.fromEntries(Array.from({ length: 700 }, (_, index) => [String(index), { taskId: String(index), toolUseId: String(index), status: 'completed' as const, startedAt: index, updatedAt: index }]))
      const notifications = Object.fromEntries(Array.from({ length: 700 }, (_, index) => [String(index), { taskId: String(index), toolUseId: String(index), status: 'completed' as const, timestamp: new Date(index).toISOString() }]))
      return [String(sessionIndex), makeSession({ backgroundAgentTasks: { ...tasks, active: { taskId: 'active', status: 'running', startedAt: 0, updatedAt: 0 } }, agentTaskNotifications: notifications })]
    }))
    useChatStore.getState().applyBoundedUpdate(() => ({ sessions }))
    let terminalCount = 0
    for (const session of Object.values(useChatStore.getState().sessions)) {
      expect(session.backgroundAgentTasks?.active?.status).toBe('running')
      expect(session.backgroundAgentTasks?.['699']?.status).toBe('completed')
      expect(session.agentTaskNotifications['699']?.status).toBe('completed')
      terminalCount += Object.values(session.backgroundAgentTasks ?? {}).filter((task) => task.status !== 'running').length
      terminalCount += Object.keys(session.agentTaskNotifications).length
    }
    expect(terminalCount).toBe(4000)
    const before = useChatStore.getState().sessions['0']!
    useChatStore.getState().handleServerMessage('0', { type: 'content_delta', text: 'live text' })
    expect(useChatStore.getState().sessions['0']?.backgroundAgentTasks).toBe(before.backgroundAgentTasks)
    expect(useChatStore.getState().sessions['0']?.agentTaskNotifications).toBe(before.agentTaskNotifications)
  })

  it('keeps every running session mounted timeline intact', () => {
    // Running sessions never have rows evicted from under their timeline; the
    // display budget only trims dormant idle tabs, never anything live.
    const sessions = Object.fromEntries(Array.from({ length: 20 }, (_, sessionIndex) => [
      `budget-${sessionIndex}`,
      makeSession({ chatState: 'thinking', messages: Array.from({ length: 60 }, (_, index) => ({ id: `${sessionIndex}-${index}`, type: 'assistant_text', content: 'x'.repeat(30_000), timestamp: index })) }),
    ]))
    useChatStore.setState({ sessions })
    useChatStore.getState().handleServerMessage('budget-0', { type: 'status', state: 'thinking', verb: 'Working' })
    const retained = Object.values(useChatStore.getState().sessions)
    expect(retained.every((session) => session.chatState === 'thinking')).toBe(true)
    expect(retained.every((session) => session.messages.length === 60)).toBe(true)
  })

  it('keeps the live timeline whole while a turn is in flight', () => {
    const rows = Array.from({ length: 2000 }, (_, index) => ({ id: String(index), type: 'assistant_text' as const, content: 'old', timestamp: index }))
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession({ messages: rows, chatState: 'thinking' }) } })
    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, { type: 'status', state: 'thinking', verb: 'Working' })
    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.messages).toBe(rows)
    expect(session?.historyWindowed).toBeUndefined()
    expect(session?.chatState).toBe('thinking')
  })

  it('aborts a pending history download on disconnect', async () => {
    let requestSignal: AbortSignal | undefined
    vi.mocked(sessionsApi.getFullHistory).mockImplementationOnce((_id, options) => new Promise((_resolve, reject) => {
      requestSignal = options?.signal
      requestSignal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    }))
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession() } })
    const pending = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    expect(requestSignal?.aborted).toBe(false)
    useChatStore.getState().disconnectSession(TEST_SESSION_ID)
    expect(requestSignal?.aborted).toBe(true)
    await pending
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]).toBeUndefined()
  })

  it('coalesces concurrent unguarded best-effort history reloads at the same mutation epoch', async () => {
    let firstSignal: AbortSignal | undefined
    let resolveFirst!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReset()
    vi.mocked(sessionsApi.getFullHistory).mockImplementationOnce((_id, options) => new Promise((resolve) => {
      firstSignal = options?.signal
      resolveFirst = resolve
    }))
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession() } })
    const first = useChatStore.getState().reloadHistory(TEST_SESSION_ID)
    const second = useChatStore.getState().reloadHistory(TEST_SESSION_ID)
    expect(firstSignal?.aborted).toBe(false)
    expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
    resolveFirst({ messages: [] })
    await Promise.all([first, second])
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
  })

  it('aborts a superseded reload when historyMutationEpoch advances or requireApplied is set', async () => {
    let firstSignal: AbortSignal | undefined
    vi.mocked(sessionsApi.getFullHistory).mockReset()
    vi.mocked(sessionsApi.getFullHistory)
      .mockImplementationOnce((_id, options) => new Promise((_resolve, reject) => {
        firstSignal = options?.signal
        firstSignal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      }))
      .mockResolvedValueOnce({ messages: [] })
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession({ historyMutationEpoch: 0 }) } })
    const first = useChatStore.getState().reloadHistory(TEST_SESSION_ID)
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession({ historyMutationEpoch: 1 }) } })
    const second = useChatStore.getState().reloadHistory(TEST_SESSION_ID)
    expect(firstSignal?.aborted).toBe(true)
    expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    await Promise.all([first, second])
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
  })

  it('joins an in-flight loadHistory from reloadHistory at the same lifecycle and mutation epoch', async () => {
    let resolveLoad!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReset()
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveLoad = resolve
    }))
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession({ historyMutationEpoch: 2 }) } })
    const load = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    const reload = useChatStore.getState().reloadHistory(TEST_SESSION_ID)
    expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
    resolveLoad({ messages: [] })
    await Promise.all([load, reload])
    expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.historyStatus).toBe('ready')
  })

  it('queues a post-mutation reload instead of joining loadHistory when historyMutationEpoch changed', async () => {
    let resolveLoad!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReset()
    vi.mocked(sessionsApi.getFullHistory)
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveLoad = resolve
      }))
      .mockResolvedValueOnce({ messages: [] })
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession({ historyMutationEpoch: 0 }) } })
    const load = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: makeSession({ historyMutationEpoch: 1 }) } })
    const reload = useChatStore.getState().reloadHistory(TEST_SESSION_ID)
    expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
    resolveLoad({ messages: [] })
    await Promise.all([load, reload])
    expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
  })

  it('does not join an in-flight unguarded reload when guard is supplied', async () => {
    let firstSignal: AbortSignal | undefined
    vi.mocked(sessionsApi.getFullHistory).mockReset()
    vi.mocked(sessionsApi.getFullHistory)
      .mockImplementationOnce((_id, options) => new Promise((_resolve, reject) => {
        firstSignal = options?.signal
        firstSignal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      }))
      .mockResolvedValueOnce({ messages: [] })
    const session = makeSession({ chatState: 'idle', messages: [] })
    useChatStore.setState({ sessions: { [TEST_SESSION_ID]: session } })
    const first = useChatStore.getState().reloadHistory(TEST_SESSION_ID)
    const guarded = useChatStore.getState().reloadHistory(TEST_SESSION_ID, { messages: session.messages })
    expect(firstSignal?.aborted).toBe(true)
    await Promise.all([first, guarded])
    expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
  })

  it('applies a cold history response against the latest optimistic user turn', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ chatState: 'idle', messages: [] }),
      },
    })

    const loadPromise = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    useChatStore.getState().sendMessage(TEST_SESSION_ID, 'new live prompt')
    resolveHistory({
      messages: [{
        id: 'assistant-before-live-prompt',
        type: 'assistant',
        timestamp: '2026-04-06T00:00:00.000Z',
        content: [{ type: 'text', text: 'restored before the new prompt' }],
      } as never],
    })
    await loadPromise

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
    expect(session?.historyStatus).toBe('ready')
    expect(session?.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'assistant_text',
        content: 'restored before the new prompt',
      }),
      expect.objectContaining({
        type: 'user_text',
        content: 'new live prompt',
      }),
    ]))
  })

  it('keeps a pending cold load when a reload started behind it fails', async () => {
    let resolveInitial!: (value: { messages: MessageEntry[] }) => void
    let rejectReload!: (error: Error) => void
    vi.mocked(sessionsApi.getFullHistory)
      .mockReturnValueOnce(new Promise((resolve) => { resolveInitial = resolve }))
      .mockReturnValueOnce(new Promise((_resolve, reject) => { rejectReload = reject }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ chatState: 'idle', messages: [] }),
      },
    })

    const initialLoad = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    const reload = useChatStore.getState().reloadHistory(TEST_SESSION_ID, { messages: [] })
    resolveInitial({
      messages: [{
        id: 'pending-cold-history',
        type: 'assistant',
        timestamp: '2026-08-31T00:00:00.000Z',
        content: [{ type: 'text', text: 'keep the successful pending load' }],
      } as never],
    })
    await initialLoad
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })
    rejectReload(new Error('authoritative reload failed'))
    await reload

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.historyStatus).toBe('ready')
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'assistant_text',
      content: 'keep the successful pending load',
    }))
  })

  it('captures reload token and goal baselines after a pending cold load', async () => {
    let resolveInitial!: (value: { messages: MessageEntry[] }) => void
    let resolveReload!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory)
      .mockReturnValueOnce(new Promise((resolve) => { resolveInitial = resolve }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveReload = resolve }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'idle',
          messages: [],
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
        }),
      },
    })

    const initialLoad = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    const reload = useChatStore.getState().reloadHistory(TEST_SESSION_ID, { messages: [] })
    resolveInitial({
      messages: [
        {
          id: 'pending-cold-goal',
          type: 'system',
          timestamp: '2026-08-31T00:00:00.000Z',
          content: '<local-command-stdout>Goal set: stale pending goal</local-command-stdout>',
        },
        {
          id: 'pending-cold-usage',
          type: 'assistant',
          timestamp: '2026-08-31T00:00:01.000Z',
          content: 'pending cold response',
          usage: { input_tokens: 10, output_tokens: 2 },
        },
      ],
    })
    await initialLoad
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })
    resolveReload({
      messages: [{
        id: 'newer-reload-usage',
        type: 'assistant',
        timestamp: '2026-08-31T00:00:02.000Z',
        content: 'newer reload response',
        usage: { input_tokens: 20, output_tokens: 4 },
      }],
    })
    await reload

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.tokenUsage).toEqual({ input_tokens: 20, output_tokens: 4 })
    expect(session?.activeGoal).toBeNull()
    expect(session?.messages).not.toContainEqual(expect.objectContaining({
      type: 'goal_event',
      objective: 'stale pending goal',
    }))
  })

  it('captures the reload Todo baseline after a pending cold load', async () => {
    let resolveInitial!: (value: { messages: MessageEntry[] }) => void
    let resolveReload!: (value: { messages: MessageEntry[] }) => void
    const initialTodos = [{ content: 'Todo from pending cold load', status: 'pending' }]
    const reloadedTodos = [{ content: 'Todo from queued reload', status: 'in_progress' }]
    vi.mocked(sessionsApi.getFullHistory)
      .mockReturnValueOnce(new Promise((resolve) => { resolveInitial = resolve }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveReload = resolve }))
    cliTaskStoreSnapshot.sessionId = TEST_SESSION_ID
    cliTaskStoreSnapshot.tasks = []
    setTasksFromTodosMock.mockImplementation((todos, targetSessionId) => {
      if (targetSessionId !== cliTaskStoreSnapshot.sessionId) return
      cliTaskStoreSnapshot.tasks = (
        todos as Array<{ content: string; status: string }>
      ).map((todo, index) => ({
        id: String(index + 1),
        subject: todo.content,
        status: todo.status,
      }))
    })
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ chatState: 'idle', messages: [] }),
      },
    })

    const initialLoad = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    const reload = useChatStore.getState().reloadHistory(TEST_SESSION_ID, { messages: [] })
    resolveInitial({
      messages: [{
        id: 'pending-cold-todo',
        type: 'assistant',
        timestamp: '2026-08-31T00:00:00.000Z',
        content: [{
          type: 'tool_use',
          name: 'TodoWrite',
          id: 'pending-cold-todo-write',
          input: { todos: initialTodos },
        }],
      }],
    })
    await initialLoad
    await vi.waitFor(() => {
      expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)
    })
    resolveReload({
      messages: [{
        id: 'queued-reload-todo',
        type: 'assistant',
        timestamp: '2026-08-31T00:00:01.000Z',
        content: [{
          type: 'tool_use',
          name: 'TodoWrite',
          id: 'queued-reload-todo-write',
          input: { todos: reloadedTodos },
        }],
      }],
    })
    await reload

    expect(setTasksFromTodosMock).toHaveBeenNthCalledWith(
      1,
      initialTodos,
      TEST_SESSION_ID,
    )
    expect(setTasksFromTodosMock).toHaveBeenNthCalledWith(
      2,
      reloadedTodos,
      TEST_SESSION_ID,
    )
    expect(cliTaskStoreSnapshot.tasks).toEqual([
      expect.objectContaining({
        subject: 'Todo from queued reload',
        status: 'in_progress',
      }),
    ])
  })

  it('keeps a successful reload when an older cold snapshot returns later', async () => {
    let resolveReload!: (value: { messages: MessageEntry[] }) => void
    let resolveColdLoad!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory)
      .mockReturnValueOnce(new Promise((resolve) => { resolveReload = resolve }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveColdLoad = resolve }))
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({ chatState: 'idle', messages: [] }),
      },
    })

    const reload = useChatStore.getState().reloadHistory(TEST_SESSION_ID)
    const coldLoad = useChatStore.getState().loadHistory(TEST_SESSION_ID)
    expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2)

    resolveReload({
      messages: [{
        id: 'authoritative-reload',
        type: 'assistant',
        timestamp: '2026-09-02T00:00:00.000Z',
        content: [{ type: 'text', text: 'authoritative reload' }],
      } as never],
    })
    await reload

    resolveColdLoad({
      messages: [{
        id: 'stale-cold-snapshot',
        type: 'assistant',
        timestamp: '2026-09-01T00:00:00.000Z',
        content: [{ type: 'text', text: 'stale cold snapshot' }],
      } as never],
    })
    await coldLoad

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]
    expect(session?.historyStatus).toBe('ready')
    expect(session?.messages).toContainEqual(expect.objectContaining({
      type: 'assistant_text',
      content: 'authoritative reload',
    }))
    expect(session?.messages).not.toContainEqual(expect.objectContaining({
      type: 'assistant_text',
      content: 'stale cold snapshot',
    }))
  })

})

describe('chatStore AskUserQuestion drafts', () => {
  beforeEach(() => {
    sendMock.mockReset()
    connectionStateHandlers.clear()
    vi.mocked(sessionsApi.getFullHistory).mockReset()
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValue({ messages: [] })
    vi.mocked(sessionsApi.getSlashCommands).mockReset()
    vi.mocked(sessionsApi.getSlashCommands).mockResolvedValue({ commands: [] })
    useChatStore.setState({ ...initialState, sessions: {}, askUserQuestionDrafts: {} })
  })

  it('keeps a filled draft and drops the entry once it is empty again', () => {
    const store = useChatStore.getState()
    store.setAskUserQuestionDraft('session-drafts', 'tool-1', {
      activeTab: 1,
      selections: { 0: ['Yes'] },
      freeTexts: { 1: 'custom' },
    })
    expect(useChatStore.getState().askUserQuestionDrafts['session-drafts']?.['tool-1'])
      .toMatchObject({ activeTab: 1, freeTexts: { 1: 'custom' } })

    store.clearAskUserQuestionDraft('session-drafts', 'tool-1')
    expect(useChatStore.getState().askUserQuestionDrafts['session-drafts']?.['tool-1'])
      .toBeUndefined()

    // The card writes on every mount, including an empty one: that must not
    // leave an entry behind for every question the user never answered.
    store.setAskUserQuestionDraft('session-drafts', 'tool-2', {
      activeTab: 0,
      selections: {},
      freeTexts: {},
    })
    expect(useChatStore.getState().askUserQuestionDrafts['session-drafts']?.['tool-2'])
      .toBeUndefined()
  })

  it('drops a session\'s drafts when the session goes away', () => {
    const store = useChatStore.getState()
    store.setAskUserQuestionDraft(TEST_SESSION_ID, 'tool-1', {
      activeTab: 0,
      selections: { 0: ['Yes'] },
      freeTexts: {},
    })

    store.disconnectSession(TEST_SESSION_ID)

    expect(useChatStore.getState().askUserQuestionDrafts[TEST_SESSION_ID]).toBeUndefined()
  })

  it('retains image-only AskUserQuestion drafts and restores AskUserQuestion annotations and sibling images from history', () => {
    const store = useChatStore.getState()
    store.setAskUserQuestionDraft('session-drafts', 'tool-img', {
      activeTab: 0,
      selections: {},
      freeTexts: {},
      images: {
        0: [{ id: 'img-1', type: 'image', name: 'shot.png', data: 'data:image/png;base64,aGVsbG8=' }],
      },
    })
    expect(useChatStore.getState().askUserQuestionDrafts['session-drafts']?.['tool-img']?.images?.[0]).toHaveLength(1)

    const mapped = mapHistoryMessagesToUiMessages([
      {
        id: 'u-ask-1',
        type: 'user',
        timestamp: '2026-11-21T00:00:00Z',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'ask-tool-1',
            content: 'User has answered your questions: "Which layout?"="Compact" user notes: Match screenshot.',
          },
          {
            type: 'image',
            source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' },
          },
          {
            type: 'text',
            text: '[Image source: /tmp/uploads/session-1/shot.png]',
          },
        ],
        toolUseResult: {
          questions: [{ question: 'Which layout?', options: [{ label: 'Compact' }] }],
          answers: { 'Which layout?': 'Compact' },
          annotations: { 'Which layout?': { notes: 'Match screenshot.' } },
        },
      },
    ])

    expect(mapped).toHaveLength(1)
    expect(mapped[0]).toMatchObject({
      type: 'tool_result',
      toolUseId: 'ask-tool-1',
      content: {
        questions: [{ question: 'Which layout?', options: [{ label: 'Compact' }] }],
        answers: { 'Which layout?': 'Compact' },
        annotations: { 'Which layout?': { notes: 'Match screenshot.' } },
        attachments: [
          {
            type: 'image',
            name: 'shot.png',
            path: '/tmp/uploads/session-1/shot.png',
            mimeType: 'image/png',
          },
        ],
      },
    })
  })

  it('absorbs sibling images and path-only fallbacks onto denied AskUserQuestion clarify tool_results without emitting user_text bubbles', () => {
    const clarifyText = `${ASK_USER_QUESTION_CLARIFY_MESSAGE}\n\n    Questions asked:\n- "Which layout?"\n  Answer: Compact`

    const mappedWithImage = mapHistoryMessagesToUiMessages([
      {
        id: 'u-ask-deny-1',
        type: 'user',
        timestamp: '2026-11-21T00:01:00Z',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'ask-deny-tool-1',
            is_error: true,
            content: clarifyText,
          },
          {
            type: 'image',
            source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' },
          },
          {
            type: 'text',
            text: '[Image source: /tmp/uploads/session-1/clarify-shot.png]',
          },
        ],
      },
    ])

    expect(mappedWithImage).toHaveLength(1)
    expect(mappedWithImage[0]).toMatchObject({
      type: 'tool_result',
      toolUseId: 'ask-deny-tool-1',
      isError: true,
      content: {
        handedOff: true,
        message: clarifyText,
        attachments: [
          {
            type: 'image',
            name: 'clarify-shot.png',
            path: '/tmp/uploads/session-1/clarify-shot.png',
            mimeType: 'image/png',
          },
        ],
      },
    })

    const mappedPathOnly = mapHistoryMessagesToUiMessages([
      {
        id: 'u-ask-deny-path',
        type: 'user',
        timestamp: '2026-11-21T00:02:00Z',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'ask-deny-tool-2',
            is_error: true,
            content: clarifyText,
          },
          {
            type: 'text',
            text: '[Image source: /tmp/uploads/session-1/oversized-fallback.png]',
          },
        ],
      },
    ])

    expect(mappedPathOnly).toHaveLength(1)
    expect(mappedPathOnly[0]).toMatchObject({
      type: 'tool_result',
      toolUseId: 'ask-deny-tool-2',
      isError: true,
      content: {
        handedOff: true,
        message: clarifyText,
        attachments: [
          {
            type: 'image',
            name: 'oversized-fallback.png',
            path: '/tmp/uploads/session-1/oversized-fallback.png',
          },
        ],
      },
    })
  })

  it('restores pendingPermission and clears submitted/handedOff flags on ATTACHMENT_PROCESSING_FAILED', async () => {
    const request = {
      requestId: 'perm-img-fail',
      toolName: 'AskUserQuestion',
      toolUseId: 'tool-img-fail',
      input: { questions: [{ question: 'Pick one?', options: [{ label: 'A' }] }] },
    }
    useChatStore.setState({
      sessions: {
        [TEST_SESSION_ID]: makeSession({
          chatState: 'permission_pending',
          pendingPermission: request,
          pendingPermissions: { [request.requestId]: request },
        }),
      },
      askUserQuestionDrafts: {
        [TEST_SESSION_ID]: {
          'tool-img-fail': {
            activeTab: 0,
            selections: { 0: ['A'] },
            freeTexts: { 0: 'Keep this note' },
            images: {
              0: [{ id: 'img-1', type: 'image', name: 'shot.png', data: 'data:image/png;base64,aGVsbG8=' }],
            },
            submitted: true,
          },
        },
      },
    })
    useUIStore.setState({ toasts: [] })

    const accepted = useChatStore.getState().respondToPermission(
      TEST_SESSION_ID,
      request.requestId,
      true,
      {
        updatedInput: { answers: { 'Pick one?': 'A' } },
        attachments: [{ type: 'image', name: 'shot.png', mimeType: 'image/png', data: 'data:image/png;base64,aGVsbG8=' }],
      },
    )
    expect(accepted).toBe(true)
    expect(useChatStore.getState().sessions[TEST_SESSION_ID]?.pendingPermission).toBeNull()

    useChatStore.getState().handleServerMessage(TEST_SESSION_ID, {
      type: 'error',
      code: 'ATTACHMENT_PROCESSING_FAILED',
      message: 'Failed to process attached images',
      permissionRequestId: request.requestId,
    })

    const session = useChatStore.getState().sessions[TEST_SESSION_ID]!
    expect(session.pendingPermission).toEqual(request)
    expect(session.pendingPermissions?.[request.requestId]).toEqual(request)
    expect(session.chatState).toBe('permission_pending')
    const draft = useChatStore.getState().askUserQuestionDrafts[TEST_SESSION_ID]?.['tool-img-fail']
    expect(draft?.submitted).toBeUndefined()
    expect(draft?.handedOff).toBeUndefined()
    expect(draft?.freeTexts[0]).toBe('Keep this note')
    await vi.waitFor(() => {
      expect(useUIStore.getState().toasts.some((toast) =>
        toast.type === 'error' && toast.message.includes('Failed to process attached images'),
      )).toBe(true)
    })
  })
})

it('restores reference sources from both structured history and older server-enveloped messages', () => {
  const envelope = 'Use @Review\n\n<session_references>\nRead referenced history first.\n[{"sessionId":"prior"}]\n</session_references>'
  const mapped = mapHistoryMessagesToUiMessages([
    { id: 'old', type: 'user', content: envelope, timestamp: '2026-09-20T00:00:00Z' },
    { id: 'new', type: 'user', content: 'Use @Review', sessionReferences: [{ sessionId: 'prior' }], timestamp: '2026-09-20T00:00:01Z' },
  ])
  expect(mapped).toEqual([
    expect.objectContaining({ type: 'user_text', content: 'Use @Review', sessionReferences: [{ sessionId: 'prior' }] }),
    expect.objectContaining({ type: 'user_text', content: 'Use @Review', sessionReferences: [{ sessionId: 'prior' }] }),
  ])
})

describe('chatStore inactive complete-page retention', () => {
  let activeSessionId = 'image-cache-0'
  let restoreTabState = () => {}
  let imageData: string
  const page = { nextCursor: null, hasMore: false, historyComplete: true, sourceVersion: 'cache-fixture', scannedBytes: 1_000_000, omittedOversizedEntries: 0 }
  const imageSessions = () => Object.fromEntries(Array.from({ length: 20 }, (_, index) => {
    const id = `image-cache-${index}`
    const messages: UIMessage[] = [{ id: `${id}-user`, type: 'user_text', content: 'Inspect', timestamp: 1,
      attachments: Array.from({ length: 3 }, (_, imageIndex) => ({ type: 'image' as const, name: `${imageIndex}.png`, data: imageData, mimeType: 'image/png' })),
    }]
    return [id, makeSession({ chatState: 'idle', historyStatus: 'ready', historyHydrated: true, messages, historyPage: page })]
  }))

  beforeEach(async () => {
    const { readFileSync } = await import('node:fs')
    imageData = `data:image/png;base64,${readFileSync('src/assets/pets/action-sheet-guide.zh.png').toString('base64')}`
    const { useTabStore } = await import('./tabStore')
    tabStoreSnapshot.tabs = []
    tabStoreSnapshot.activeTabId = null
    const tabState = useTabStore.getState()
    activeSessionId = 'image-cache-0'
    const spy = vi.spyOn(useTabStore, 'getState').mockImplementation(() => ({ ...tabState, tabs: tabStoreSnapshot.tabs, activeTabId: activeSessionId }))
    restoreTabState = () => spy.mockRestore()
    getMemberBySessionIdMock.mockReturnValue(null)
    vi.mocked(sessionsApi.getFullHistory).mockReset()
    vi.mocked(sessionsApi.getSlashCommands).mockResolvedValue({ commands: [] })
    useChatStore.setState({ ...initialState, sessions: {} })
  })

  afterEach(() => {
    restoreTabState()
    tabStoreSnapshot.tabs = []
    tabStoreSnapshot.activeTabId = null
    useChatStore.setState({ ...initialState, sessions: {} })
  })

  it('keeps the last open chat history when a settings or other page takes focus', () => {
    const sessions = imageSessions()
    const recentId = 'image-cache-4'
    for (const [id, session] of Object.entries(sessions)) {
      useChatStore.getState().markHistoryRowsDurable(id, session.messages)
    }
    const sessionTab: Tab = { sessionId: recentId, type: 'session', title: 'Recent', status: 'idle' }
    const settingsTab: Tab = { sessionId: '__settings__', type: 'settings', title: 'Settings', status: 'idle' }
    const marketTab: Tab = { sessionId: '__market__', type: 'market', title: 'Market', status: 'idle' }
    const previous = { tabs: [sessionTab], activeTabId: recentId }
    const settings = { tabs: [sessionTab, settingsTab], activeTabId: settingsTab.sessionId }
    tabStoreSnapshot.tabs = settings.tabs
    activeSessionId = settings.activeTabId
    for (const listener of tabStoreListeners) listener(settings, previous)

    useChatStore.getState().applyBoundedUpdate(() => ({ sessions }))
    expect(useChatStore.getState().sessions[recentId]!.messages).toHaveLength(1)
    expect(useChatStore.getState().sessions['image-cache-0']!.messages).toHaveLength(0)

    const market = { tabs: [...settings.tabs, marketTab], activeTabId: marketTab.sessionId }
    tabStoreSnapshot.tabs = market.tabs
    activeSessionId = market.activeTabId
    for (const listener of tabStoreListeners) listener(market, settings)
    useChatStore.getState().applyBoundedUpdate(state => ({ sessions: { ...state.sessions } }))
    expect(useChatStore.getState().sessions[recentId]!.messages).toHaveLength(1)

    const closed = { tabs: [settingsTab, marketTab], activeTabId: marketTab.sessionId }
    tabStoreSnapshot.tabs = closed.tabs
    for (const listener of tabStoreListeners) listener(closed, market)
    for (const [id, session] of Object.entries(sessions)) {
      useChatStore.getState().markHistoryRowsDurable(id, session.messages)
    }
    useChatStore.getState().applyBoundedUpdate(() => ({ sessions }))
    expect(useChatStore.getState().sessions[recentId]!.messages).toHaveLength(0)
  })

  it('keeps live rows intact while an idle-tab eviction would drop durable pages', () => {
    // Live rows that have not yet been persisted are not eligible for the
    // durable eviction set, so a tab holding them stays mounted whole.
    const live: UIMessage[] = Array.from({ length: 4 }, (_, index) => ({ id: `live-${index}`, type: 'assistant_text', content: 'x'.repeat(200_000), timestamp: index }))
    useChatStore.getState().applyBoundedUpdate(() => ({ sessions: { [activeSessionId]: makeSession({
      chatState: 'idle', historyHydrated: true, historyStatus: 'ready', messages: live,
    }) } }))
    const session = useChatStore.getState().sessions[activeSessionId]!
    expect(session.messages.map(message => message.id)).toEqual(['live-0', 'live-1', 'live-2', 'live-3'])
  })

  it('evicts idle page caches across 20 image sessions and cold-loads one again without disconnecting', async () => {
    const sessions = imageSessions()
    sessions['image-cache-1']!.chatState = 'thinking'
    sessions['image-cache-2']!.pendingPermission = { requestId: 'permission', toolName: 'Bash', input: { command: 'test' } }
    sessions['image-cache-3']!.backgroundAgentTasks = { running: { taskId: 'running', status: 'running', startedAt: 1, updatedAt: 1 } }
    // Direct fixtures bypass loadHistory, so register their rows as durable
    // the same way the cold-load path would before eviction can exercise them.
    for (const [id, session] of Object.entries(sessions)) {
      useChatStore.getState().markHistoryRowsDurable(id, session.messages)
    }
    useChatStore.getState().applyBoundedUpdate(() => ({ sessions }))
    const retained = useChatStore.getState().sessions
    const retainedCharacters = Object.values(retained).reduce((sum, session) => sum + [...new Set(
      session.messages,
    )].reduce((count, message) => count + (message.type === 'user_text' ? message.attachments?.reduce((bytes, attachment) => bytes + (attachment.data?.length ?? 0), 0) ?? 0 : 0), 0), 0)
    expect(retainedCharacters * 2).toBeLessThanOrEqual(16 * 1024 * 1024)
    for (const index of [0, 1, 2, 3]) expect(retained[`image-cache-${index}`]!.messages).toHaveLength(1)
    expect(retained['image-cache-2']!.pendingPermission).toBe(sessions['image-cache-2']!.pendingPermission)
    expect(retained['image-cache-3']!.backgroundAgentTasks).toBe(sessions['image-cache-3']!.backgroundAgentTasks)
    const evictedId = Object.keys(retained).find(id => retained[id]!.messages.length === 0)!
    expect(retained[evictedId]).toMatchObject({ historyHydrated: false, historyStatus: 'idle', connectionState: 'connected' })
    expect(retained[evictedId]!.historyPage).toBeUndefined()

    activeSessionId = evictedId
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({ messages: [{ id: `${evictedId}-user`, type: 'user', timestamp: new Date(1).toISOString(), content: [
      { type: 'text', text: 'Inspect' },
      ...Array.from({ length: 3 }, () => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: imageData.split(',')[1] } })),
    ] }], page })
    const { wsManager } = await import('../api/websocket')
    const disconnectCalls = vi.mocked(wsManager.disconnect).mock.calls.length
    useChatStore.getState().connectToSession(evictedId)
    await vi.waitFor(() => expect(useChatStore.getState().sessions[evictedId]!.historyHydrated).toBe(true))
    expect(vi.mocked(wsManager.disconnect).mock.calls).toHaveLength(disconnectCalls)
    expect(useChatStore.getState().sessions[evictedId]!.messages).toEqual([
      expect.objectContaining({ type: 'user_text', attachments: expect.arrayContaining([expect.objectContaining({ data: imageData })]) }),
    ])
    useChatStore.getState().applyBoundedUpdate(state => ({ sessions: { ...state.sessions } }))
    expect(useChatStore.getState().sessions[evictedId]!.historyHydrated).toBe(true)
  })

  it('does not evict a just-completed background reply before its transcript catches up', async () => {
    vi.useFakeTimers()
    try {
      const sessions = imageSessions()
      for (const session of Object.values(sessions)) session.chatState = 'thinking'
      const id = 'image-cache-19'
      sessions[id]!.streamingText = 'Completed but not yet persisted'
      useChatStore.setState({ sessions })
      vi.mocked(sessionsApi.getFullHistory).mockImplementationOnce(async () => {
        // Completion marks idle before starting the HTTP refresh. The prior
        // historyHydrated flag does not prove this new live row is durable.
        expect(useChatStore.getState().sessions[id]!.messages).toEqual(expect.arrayContaining([
          expect.objectContaining({ type: 'assistant_text', content: 'Completed but not yet persisted' }),
        ]))
        return { messages: [{ id: `${id}-user`, type: 'user', content: 'Inspect', timestamp: new Date(1).toISOString() }], page }
      })
      useChatStore.getState().handleServerMessage(id, { type: 'message_complete', usage: { input_tokens: 1, output_tokens: 1 } })
      await vi.advanceTimersByTimeAsync(0)
      expect(useChatStore.getState().sessions[id]!.messages).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'assistant_text', content: 'Completed but not yet persisted' }),
      ]))
      expect(useChatStore.getState().sessions[id]!.connectionState).toBe('connected')
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })
})

// Edit-and-resend must not send on a swallowed error or an obsolete response:
// the old turn has already been removed from the server transcript.
describe('chatStore strict history reload', () => {
  const sessionId = 'strict-history-reload'
  const strict = { requireApplied: true }
  const oldMessages: UIMessage[] = [
    { id: 'rewound-user', type: 'user_text', content: 'Removed prompt', timestamp: 1 },
    { id: 'rewound-reply', type: 'assistant_text', content: 'Removed reply', timestamp: 2 },
  ]

  beforeEach(() => {
    vi.mocked(sessionsApi.getFullHistory).mockReset()
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValue({ messages: [] })
    useChatStore.setState({
      ...initialState,
      sessions: { [sessionId]: makeSession({ chatState: 'idle', historyHydrated: true, messages: oldMessages }) },
    })
  })

  it('rejects a failed fetch instead of treating stale messages as refreshed', async () => {
    const failure = new Error('History unavailable after rewind')
    vi.mocked(sessionsApi.getFullHistory).mockRejectedValueOnce(failure)
    await expect(useChatStore.getState().reloadHistory(sessionId, undefined, strict)).rejects.toBe(failure)
    expect(useChatStore.getState().sessions[sessionId]?.messages).toBe(oldMessages)
  })

  it('keeps best-effort reload failures compatible for existing callers', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockRejectedValueOnce(new Error('History unavailable'))
    await expect(useChatStore.getState().reloadHistory(sessionId)).resolves.toBeUndefined()
    expect(useChatStore.getState().sessions[sessionId]?.messages).toBe(oldMessages)
  })

  it('resolves once complete authoritative history replaces the removed turn', async () => {
    await expect(useChatStore.getState().reloadHistory(sessionId, undefined, strict)).resolves.toBeUndefined()
    expect(useChatStore.getState().sessions[sessionId]?.messages).toEqual([])
    expect(useChatStore.getState().sessions[sessionId]?.historyStatus).toBe('ready')
  })

  it('rejects a superseded response even when the transport ignores abort', async () => {
    let resolveFirst!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve }))
    const rejected = expect(useChatStore.getState().reloadHistory(sessionId, undefined, strict)).rejects.toThrow('History reload was not applied')
    await useChatStore.getState().reloadHistory(sessionId)
    resolveFirst({ messages: [{ id: 'stale', type: 'user', content: 'Stale', timestamp: '2026-10-03T00:00:00Z' }] })
    await rejected
    expect(useChatStore.getState().sessions[sessionId]?.messages).toEqual([])
  })

  it('rejects a response for a disconnected session without recreating it', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => { resolveHistory = resolve }))
    const rejected = expect(useChatStore.getState().reloadHistory(sessionId, undefined, strict)).rejects.toThrow('History reload was not applied')
    useChatStore.getState().disconnectSession(sessionId)
    resolveHistory({ messages: [] })
    await rejected
    expect(useChatStore.getState().sessions[sessionId]).toBeUndefined()
  })

  it('rejects a guarded reload when a live prompt changes the conversation', async () => {
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => { resolveHistory = resolve }))
    const rejected = expect(useChatStore.getState().reloadHistory(sessionId, { messages: oldMessages }, strict)).rejects.toThrow('History reload was not applied')
    useChatStore.getState().handleServerMessage(sessionId, { type: 'user_message_replay', content: 'Competing prompt' })
    const liveMessages = useChatStore.getState().sessions[sessionId]?.messages
    resolveHistory({ messages: [] })
    await rejected
    expect(useChatStore.getState().sessions[sessionId]?.messages).toBe(liveMessages)
    expect(liveMessages).toContainEqual(expect.objectContaining({ content: 'Competing prompt' }))
  })

  it('rejects incomplete history instead of retaining removed rows as authoritative', async () => {
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({ messages: [], page: {
      nextCursor: 'older', hasMore: true, historyComplete: false,
      sourceVersion: 'version', scannedBytes: 2, omittedOversizedEntries: 1,
    } })
    await expect(useChatStore.getState().reloadHistory(sessionId, undefined, strict)).rejects.toThrow('History reload was not applied')
    expect(useChatStore.getState().sessions[sessionId]?.messages).toBe(oldMessages)
  })
})

describe('chatStore composer prefill references', () => {
  const sessionId = 'prefill-references'

  beforeEach(() => {
    useChatStore.setState({ ...initialState, sessions: { [sessionId]: makeSession({ chatState: 'idle' }) } })
  })

  it('retains session context with an edited prompt handed to the composer', () => {
    const sessionReferences = [{ sessionId: 'referenced-session' }]
    useChatStore.getState().queueComposerPrefill(sessionId, { text: 'Edited prompt', sessionReferences })
    expect(useChatStore.getState().sessions[sessionId]?.composerPrefill).toMatchObject({
      text: 'Edited prompt', sessionReferences,
    })
  })

  it('keeps the existing prefill shape when no session references were supplied', () => {
    useChatStore.getState().queueComposerPrefill(sessionId, { text: 'Existing prefill' })
    expect(useChatStore.getState().sessions[sessionId]?.composerPrefill).not.toHaveProperty('sessionReferences')
  })
})


// A completed rewind must retain its edit even when the source tab was closed
// while the API call was pending; delayed ordinary prefills must stay ignored.
describe('chatStore closed-session edit recovery', () => {
  const sessionId = 'closed-edit-recovery'
  const prefill = {
    text: 'Recovered edit',
    attachments: [{ type: 'file' as const, name: 'app.ts', path: '/repo/app.ts' }],
    sessionReferences: [{ sessionId: 'context-session' }],
  }

  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({ ...initialState, sessions: {} })
  })

  it('ignores a normal delayed prefill for a missing session', () => {
    useChatStore.getState().queueComposerPrefill(sessionId, prefill)
    expect(useChatStore.getState().sessions[sessionId]).toBeUndefined()
  })

  it('retains an explicitly recovered edit without opening a socket or sending it', async () => {
    const { wsManager } = await import('../api/websocket')
    useChatStore.getState().queueComposerPrefill(sessionId, prefill, { restoreMissingSession: true })
    expect(useChatStore.getState().sessions[sessionId]).toMatchObject({
      connectionState: 'disconnected', chatState: 'idle', messages: [], composerPrefill: prefill,
    })
    expect(wsManager.connect).not.toHaveBeenCalled()
    expect(wsManager.send).not.toHaveBeenCalled()
    expect(sessionsApi.getFullHistory).not.toHaveBeenCalled()
  })

  it('preserves the recovered prefill when the user reopens its disconnected session', () => {
    useChatStore.setState({ sessions: { [sessionId]: makeSession({ connectionState: 'disconnected', chatState: 'idle' }) } })
    useChatStore.getState().queueComposerPrefill(sessionId, prefill)
    const recovered = useChatStore.getState().sessions[sessionId]?.composerPrefill
    useChatStore.getState().connectToSession(sessionId, { minimalBootstrap: true, prewarm: false, applyRuntimeSelection: false })
    expect(useChatStore.getState().sessions[sessionId]?.composerPrefill).toBe(recovered)
    expect(useChatStore.getState().sessions[sessionId]?.connectionState).toBe('connecting')
    expect(sessionsApi.getFullHistory).not.toHaveBeenCalled()
    expect(sendMock).not.toHaveBeenCalled()
  })
})

describe('chatStore streamed turn against its durable copy (#1476)', () => {
  const sessionId = 'streamed-turn-durable-copy'
  const THINKING = 'This is a large change (72 files, 14k insertions).'
  const REPLY = 'Context gathered. Setting up the loop.'

  beforeEach(() => {
    sendMock.mockReset()
    vi.mocked(sessionsApi.getFullHistory).mockReset()
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValue({ messages: [] })
    useChatStore.setState({ ...initialState, sessions: {} })
  })

  afterEach(() => {
    const timer = useChatStore.getState().sessions[sessionId]?.elapsedTimer
    if (timer) clearInterval(timer)
    useChatStore.setState({ ...initialState, sessions: {} })
  })

  const send = (message: ServerMessage) => useChatStore.getState().handleServerMessage(sessionId, message)
  const timeline = () => (useChatStore.getState().sessions[sessionId]?.messages ?? []).map((message) =>
    message.type === 'thinking' || message.type === 'assistant_text' || message.type === 'user_text'
      ? `${message.type}: ${message.content}`
      : message.type)

  // DeepSeek-style tokenization streams the gap between words as its own delta.
  async function streamTurn() {
    send({ type: 'thinking', text: 'This is a large change (72 files,' })
    send({ type: 'thinking', text: ' ' })
    send({ type: 'thinking', text: '14k insertions).' })
    send({ type: 'content_start', blockType: 'tool_use', toolName: 'Bash', toolUseId: 'toolu_status' })
    send({ type: 'tool_use_complete', toolName: 'Bash', toolUseId: 'toolu_status', input: { command: 'git status' } })
    send({ type: 'tool_result', toolUseId: 'toolu_status', content: 'clean', isError: false })
    send({ type: 'content_start', blockType: 'text' })
    send({ type: 'content_delta', text: REPLY })
    await new Promise((resolve) => setTimeout(resolve, 80))
    send({ type: 'message_complete', usage: { input_tokens: 1, output_tokens: 1 } })
  }

  // The CLI persists each block when it completes, after its first live delta.
  function durableTurn(): MessageEntry[] {
    const at = (offset: number) => new Date(Date.now() + offset).toISOString()
    return [
      { id: 'durable-user', type: 'user', timestamp: at(-60_000), content: 'review it' },
      { id: 'durable-thinking', type: 'assistant', timestamp: at(1_000), content: [{ type: 'thinking', thinking: THINKING }] },
      { id: 'durable-tool', type: 'assistant', timestamp: at(2_000), content: [{ type: 'tool_use', id: 'toolu_status', name: 'Bash', input: { command: 'git status' } }] },
      { id: 'durable-result', type: 'user', timestamp: at(3_000), content: [{ type: 'tool_result', tool_use_id: 'toolu_status', content: 'clean' }] },
      { id: 'durable-reply', type: 'assistant', timestamp: at(4_000), content: [{ type: 'text', text: REPLY }] },
    ]
  }

  const expectedTimeline = [
    'user_text: review it',
    `thinking: ${THINKING}`,
    'tool_use',
    'tool_result',
    `assistant_text: ${REPLY}`,
  ]

  function touchLiveMessages() {
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [sessionId]: { ...state.sessions[sessionId]!, messages: [...state.sessions[sessionId]!.messages] },
      },
    }))
  }

  it('keeps whitespace-only thinking deltas that continue a streaming block', () => {
    useChatStore.setState({ sessions: { [sessionId]: makeSession({ chatState: 'thinking' }) } })

    send({ type: 'thinking', text: '\n\n' })
    send({ type: 'thinking', text: 'first' })
    send({ type: 'thinking', text: '\n\n' })
    send({ type: 'thinking', text: 'second' })
    send({ type: 'thinking', text: '  ', complete: true })

    expect(useChatStore.getState().sessions[sessionId]?.messages).toMatchObject([
      { type: 'thinking', content: 'first\n\nsecond' },
    ])
  })

  it('does not duplicate the streamed turn when completion runs a cold history load', async () => {
    useChatStore.setState({ sessions: { [sessionId]: makeSession({
      chatState: 'thinking',
      historyHydrated: false,
      historyStatus: 'error',
      messages: [{ id: 'live-user', type: 'user_text', content: 'review it', timestamp: Date.now() - 60_000 }],
    }) } })
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))

    await streamTurn()
    // Live activity (for example a background agent row) lands while REST is
    // in flight, so the cold merge cannot hydrate transcript ids first.
    touchLiveMessages()
    resolveHistory({ messages: durableTurn() })
    await vi.waitFor(() => expect(useChatStore.getState().sessions[sessionId]?.historyHydrated).toBe(true))

    expect(timeline()).toEqual(expectedTimeline)
  })

  it('does not duplicate the streamed turn when a bounded reload merges it', async () => {
    useChatStore.setState({ sessions: { [sessionId]: makeSession({
      chatState: 'thinking',
      historyHydrated: true,
      historyStatus: 'ready',
      messages: [{ id: 'live-user', type: 'user_text', content: 'review it', timestamp: Date.now() - 60_000, transcriptMessageId: 'durable-user' }],
    }) } })
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValueOnce({ messages: durableTurn() })
    await streamTurn()
    await vi.waitFor(() => expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 0))

    let resolveHistory!: (value: SessionHistoryPage) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    const session = useChatStore.getState().sessions[sessionId]!
    const reload = useChatStore.getState().reloadHistory(sessionId, {
      messages: session.messages,
      backgroundAgentTasks: session.backgroundAgentTasks,
    })
    await vi.waitFor(() => expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(2))
    // An oversized tool result was omitted, so the page is not authoritative.
    resolveHistory({
      messages: durableTurn(),
      page: {
        historyComplete: false,
        omittedOversizedEntries: 1,
        contentTruncated: false,
        nextCursor: null,
        hasMore: false,
      },
    } as SessionHistoryPage)
    await reload

    expect(timeline()).toEqual(expectedTimeline)
  })

  it('keeps an identical reply to a newer live prompt beside the durable one', async () => {
    const now = Date.now()
    useChatStore.setState({ sessions: { [sessionId]: makeSession({
      chatState: 'idle',
      historyHydrated: false,
      historyStatus: 'error',
      messages: [
        { id: 'live-tool', type: 'tool_use', toolName: 'Bash', toolUseId: 'toolu_status', input: {}, timestamp: now - 3_000 },
        { id: 'live-result', type: 'tool_result', toolUseId: 'toolu_status', content: 'clean', isError: false, timestamp: now - 2_000 },
        { id: 'live-again', type: 'user_text', content: 'again', timestamp: now - 1_000 },
        { id: 'live-done', type: 'assistant_text', content: 'Done.', timestamp: now },
      ],
    }) } })
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))

    const load = useChatStore.getState().loadHistory(sessionId)
    touchLiveMessages()
    const at = (offset: number) => new Date(now + offset).toISOString()
    resolveHistory({ messages: [
      { id: 'durable-user', type: 'user', timestamp: at(-5_000), content: 'review it' },
      { id: 'durable-tool', type: 'assistant', timestamp: at(-3_000), content: [{ type: 'tool_use', id: 'toolu_status', name: 'Bash', input: {} }] },
      { id: 'durable-result', type: 'user', timestamp: at(-2_000), content: [{ type: 'tool_result', tool_use_id: 'toolu_status', content: 'clean' }] },
      { id: 'durable-done', type: 'assistant', timestamp: at(-1_500), content: [{ type: 'text', text: 'Done.' }] },
    ] })
    await load

    expect(timeline()).toEqual([
      'user_text: review it',
      'tool_use',
      'tool_result',
      'assistant_text: Done.',
      'user_text: again',
      'assistant_text: Done.',
    ])
  })
})

describe('chatStore discardUnconfirmedUserMessage', () => {
  const sessionId = 'discard-unconfirmed'
  const lost: UIMessage = { id: 'lost', type: 'user_text', content: 'Build a pgae', awaitingReplay: true, timestamp: 1 }

  function seed(messages: UIMessage[], chatState: 'idle' | 'thinking' = 'idle') {
    useChatStore.setState({ ...initialState, sessions: { [sessionId]: makeSession({ chatState, messages }) } })
  }
  const messageIds = () => useChatStore.getState().sessions[sessionId]!.messages.map((message) => message.id)

  it('removes the unacknowledged prompt together with the markers that followed it', () => {
    seed([
      { id: 'earlier', type: 'user_text', content: 'Hi', transcriptMessageId: 't0', timestamp: 0 },
      { id: 'earlier-reply', type: 'assistant_text', content: 'Hello', timestamp: 0 },
      lost,
      { id: 'stopped', type: 'system', content: 'Stopped', generationStopped: true, timestamp: 2 },
    ])
    expect(useChatStore.getState().discardUnconfirmedUserMessage(sessionId, 'lost')).toBe(true)
    expect(messageIds()).toEqual(['earlier', 'earlier-reply'])
  })

  it.each([
    ['acknowledged by the CLI', [{ ...lost, awaitingReplay: undefined } as UIMessage]],
    ['already in the transcript', [{ ...lost, transcriptMessageId: 't1' } as UIMessage]],
    ['answered by the model', [lost, { id: 'reply', type: 'assistant_text', content: 'Hi', timestamp: 2 } as UIMessage]],
    ['followed by another turn', [lost, { id: 'next', type: 'user_text', content: 'Next', timestamp: 2 } as UIMessage]],
  ])('leaves a prompt that is %s untouched', (_name, messages) => {
    seed(messages)
    const before = messageIds()
    expect(useChatStore.getState().discardUnconfirmedUserMessage(sessionId, 'lost')).toBe(false)
    expect(messageIds()).toEqual(before)
  })

  it('does nothing while the session is running or for an unknown message', () => {
    seed([lost], 'thinking')
    expect(useChatStore.getState().discardUnconfirmedUserMessage(sessionId, 'lost')).toBe(false)
    seed([lost])
    expect(useChatStore.getState().discardUnconfirmedUserMessage(sessionId, 'missing')).toBe(false)
    expect(messageIds()).toEqual(['lost'])
  })
})

describe('chatStore background-continue notice (#1674)', () => {
  const sessionId = 'background-continue-notice'
  // Frames below are copied from a real desktop server + CLI run (DeepSeek
  // Flash): a run_in_background Bash command finished after the turn ended.
  const SHELL_SUMMARY = 'Background command "Sleep 20s then print BG_DONE_7731" completed (exit code 0)'
  const REPLY = '后台任务已完成（退出码 0），输出为 `BG_DONE_7731`。'

  beforeEach(() => {
    vi.mocked(sessionsApi.getFullHistory).mockReset()
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValue({ messages: [] })
    useChatStore.setState({ ...initialState, sessions: {} })
  })

  afterEach(() => {
    const timer = useChatStore.getState().sessions[sessionId]?.elapsedTimer
    if (timer) clearInterval(timer)
    useChatStore.setState({ ...initialState, sessions: {} })
  })

  const send = (message: ServerMessage) => useChatStore.getState().handleServerMessage(sessionId, message)
  const messages = () => useChatStore.getState().sessions[sessionId]?.messages ?? []
  const notices = () => messages().filter((message) =>
    message.type === 'system' && message.backgroundContinueTaskIds !== undefined)
  const timeline = () => messages().map((message) =>
    message.type === 'system' || message.type === 'thinking' || message.type === 'assistant_text' || message.type === 'user_text'
      ? `${message.type}: ${message.content}`
      : message.type)

  function seedIdle(overrides: Partial<PerSessionState> = {}) {
    useChatStore.setState({ sessions: { [sessionId]: makeSession({
      chatState: 'idle',
      historyHydrated: true,
      historyStatus: 'ready',
      messages: [
        { id: 'user-1', type: 'user_text', content: 'start it in the background', timestamp: 1, transcriptMessageId: 'durable-user' },
        { id: 'reply-1', type: 'assistant_text', content: '已在后台启动', timestamp: 2, transcriptMessageId: 'durable-started' },
      ],
      ...overrides,
    }) } })
  }

  function startTask(taskId: string, taskType: string, description: string) {
    send({
      type: 'system_notification',
      subtype: 'task_started',
      message: description,
      data: { type: 'system', subtype: 'task_started', task_id: taskId, tool_use_id: `call_${taskId}`, description, task_type: taskType },
    })
  }

  function endTask(taskId: string, status: 'completed' | 'failed' | 'stopped', summary: string) {
    send({
      type: 'system_notification',
      subtype: 'task_notification',
      data: { type: 'system', subtype: 'task_notification', task_id: taskId, tool_use_id: `call_${taskId}`, status, output_file: '', summary },
    })
  }

  // What the CLI streams when it re-enters the model on its own.
  function cliStartedTurn(reply: string) {
    send({ type: 'system_notification', subtype: 'init', message: 'Model: deepseek-flash', data: { model: 'deepseek-flash' } })
    send({ type: 'status', state: 'thinking', attemptStart: true })
    send({ type: 'status', state: 'thinking', verb: 'Thinking' })
    send({ type: 'thinking', text: 'The background command completed.' })
    send({ type: 'content_start', blockType: 'text' })
    send({ type: 'content_delta', text: reply })
    send({ type: 'message_complete', usage: { input_tokens: 212, output_tokens: 157 } })
    send({ type: 'system_notification', subtype: 'session_state_changed', data: { type: 'system', subtype: 'session_state_changed', state: 'idle' } })
  }

  it('says which background task reopened an idle session, in the real frame order', async () => {
    seedIdle()
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValue({ messages: [
      { id: 'durable-user', type: 'user', timestamp: '2026-11-02T01:00:00.000Z', content: 'start it in the background' },
      { id: 'durable-started', type: 'assistant', timestamp: '2026-11-02T01:00:01.000Z', content: [{ type: 'text', text: '已在后台启动' }] },
      {
        id: 'durable-notification',
        type: 'system',
        timestamp: '2026-11-02T01:00:21.000Z',
        content: { subtype: 'background_continue', notifications: [{ taskId: 'ba2prl5qw', status: 'completed', summary: SHELL_SUMMARY }] },
      },
      { id: 'durable-thinking', type: 'assistant', timestamp: '2026-11-02T01:00:22.000Z', content: [{ type: 'thinking', thinking: 'The background command completed.' }] },
      { id: 'durable-reply', type: 'assistant', timestamp: '2026-11-02T01:00:23.000Z', content: [{ type: 'text', text: REPLY }] },
    ] })
    startTask('ba2prl5qw', 'local_bash', 'Sleep 20s then print BG_DONE_7731')
    endTask('ba2prl5qw', 'completed', SHELL_SUMMARY)
    cliStartedTurn(REPLY)

    const expected = [
      'user_text: start it in the background',
      'assistant_text: 已在后台启动',
      `system: ${t('chat.backgroundContinue', { summary: SHELL_SUMMARY })}`,
      'thinking: The background command completed.',
      `assistant_text: ${REPLY}`,
    ]
    expect(timeline().filter((row) => row !== 'background_task')).toEqual(expected)
    expect(useChatStore.getState().sessions[sessionId]?.pendingBackgroundContinue).toEqual([])

    // The completion reload brings the transcript copy; one line remains.
    await vi.waitFor(() => expect(sessionsApi.getFullHistory).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(timeline().filter((row) => row !== 'background_task')).toEqual(expected)
  })

  it('adds no notice to a turn the user started, even with a result pending', () => {
    seedIdle()
    startTask('agent-a', 'local_agent', 'Review API')
    endTask('agent-a', 'completed', 'Agent "Review API" completed')

    useChatStore.getState().sendMessage(sessionId, 'what did the agent find?')
    send({ type: 'status', state: 'thinking', attemptStart: true })
    send({ type: 'content_start', blockType: 'text' })
    send({ type: 'content_delta', text: 'It found two issues.' })
    send({ type: 'message_complete', usage: { input_tokens: 1, output_tokens: 1 } })

    expect(notices()).toEqual([])
  })

  it('does not credit a stopped shell, whose result never reaches the model', () => {
    seedIdle()
    startTask('dev-server', 'local_bash', 'npm run dev')
    // stopTask suppresses the shell notification and only emits this bookend.
    endTask('dev-server', 'stopped', 'npm run dev')
    startTask('tests', 'local_bash', 'npm test')
    endTask('tests', 'completed', 'Background command "npm test" completed (exit code 0)')
    cliStartedTurn('Tests pass.')

    expect(notices()).toMatchObject([{
      content: t('chat.backgroundContinue', { summary: 'Background command "npm test" completed (exit code 0)' }),
      backgroundContinueTaskIds: ['tests'],
    }])
  })

  it('credits a stopped agent, which still reports its partial result', () => {
    seedIdle()
    startTask('agent-b', 'local_agent', 'Review UI')
    endTask('agent-b', 'stopped', 'Agent "Review UI" was stopped')
    cliStartedTurn('The UI review stopped halfway; here is what it found.')

    expect(notices()).toMatchObject([{ backgroundContinueTaskIds: ['agent-b'] }])
  })

  it('lets a result that ends mid-turn ride that turn instead of labelling a later one', () => {
    seedIdle({ chatState: 'tool_executing' })
    startTask('lint', 'local_bash', 'npm run lint')
    endTask('lint', 'completed', 'Background command "npm run lint" completed (exit code 0)')
    // The next attempt of the running turn carries the queued result.
    send({ type: 'status', state: 'thinking', attemptStart: true })
    send({ type: 'content_start', blockType: 'text' })
    send({ type: 'content_delta', text: 'Lint is clean too.' })
    send({ type: 'message_complete', usage: { input_tokens: 1, output_tokens: 1 } })
    // Something else, such as a scheduled prompt, reopens the model later.
    send({ type: 'status', state: 'thinking', attemptStart: true })

    expect(notices()).toEqual([])
  })

  it('labels the next turn when a result lands after the last attempt of a turn', () => {
    seedIdle({ chatState: 'streaming' })
    startTask('build', 'local_bash', 'npm run build')
    endTask('build', 'failed', 'Background command "npm run build" failed with exit code 2')
    send({ type: 'message_complete', usage: { input_tokens: 1, output_tokens: 1 } })
    cliStartedTurn('The build failed; reading the log.')

    expect(notices()).toMatchObject([{ backgroundContinueTaskIds: ['build'] }])
  })

  it('withdraws the notice when the attempt turns out to be another client prompt', () => {
    seedIdle()
    startTask('agent-c', 'local_agent', 'Review docs')
    endTask('agent-c', 'completed', 'Agent "Review docs" completed')
    // A phone sends a prompt: this client sees the CLI attempt, then the replay.
    send({ type: 'status', state: 'thinking', attemptStart: true })
    expect(notices()).toHaveLength(1)
    send({ type: 'user_message_replay', content: 'sent from my phone' })

    expect(notices()).toEqual([])
    expect(timeline()).toContain('user_text: sent from my phone')
  })

  it('maps the projected batch of settled agents to one notice listing each', () => {
    const mapped = mapHistoryMessagesToUiMessages([
      {
        id: 'batch',
        type: 'system',
        timestamp: '2026-11-02T01:00:00.000Z',
        content: {
          subtype: 'background_continue',
          notifications: [
            { taskId: 'agent-a', status: 'completed', summary: 'Agent "Review API" completed' },
            { taskId: 'agent-b', status: 'stopped', summary: 'Agent "Review UI" was stopped' },
          ],
        },
      },
      { id: 'reply', type: 'assistant', timestamp: '2026-11-02T01:00:01.000Z', content: [{ type: 'text', text: 'Both reviews are in.' }] },
    ])

    expect(mapped).toMatchObject([
      {
        id: 'batch',
        type: 'system',
        content: t('chat.backgroundContinue', { summary: 'Agent "Review API" completed · Agent "Review UI" was stopped' }),
        backgroundContinueTaskIds: ['agent-a', 'agent-b'],
        transcriptMessageId: 'batch',
      },
      { type: 'assistant_text', content: 'Both reviews are in.' },
    ])
  })

  it('keeps one notice when a cold history load merges the live line with its transcript copy', async () => {
    seedIdle({ historyHydrated: false, historyStatus: 'error' })
    let resolveHistory!: (value: { messages: MessageEntry[] }) => void
    vi.mocked(sessionsApi.getFullHistory).mockReturnValueOnce(new Promise((resolve) => {
      resolveHistory = resolve
    }))
    startTask('ba2prl5qw', 'local_bash', 'Sleep 20s then print BG_DONE_7731')
    endTask('ba2prl5qw', 'completed', SHELL_SUMMARY)
    cliStartedTurn(REPLY)
    expect(notices()).toHaveLength(1)

    resolveHistory({ messages: [
      { id: 'durable-user', type: 'user', timestamp: new Date(Date.now() - 60_000).toISOString(), content: 'start it in the background' },
      { id: 'durable-started', type: 'assistant', timestamp: new Date(Date.now() - 59_000).toISOString(), content: [{ type: 'text', text: '已在后台启动' }] },
      {
        id: 'durable-notification',
        type: 'system',
        timestamp: new Date(Date.now() - 2_000).toISOString(),
        content: { subtype: 'background_continue', notifications: [{ taskId: 'ba2prl5qw', status: 'completed', summary: SHELL_SUMMARY }] },
      },
      { id: 'durable-thinking', type: 'assistant', timestamp: new Date(Date.now() - 1_000).toISOString(), content: [{ type: 'thinking', thinking: 'The background command completed.' }] },
      { id: 'durable-reply', type: 'assistant', timestamp: new Date().toISOString(), content: [{ type: 'text', text: REPLY }] },
    ] })
    await vi.waitFor(() => expect(useChatStore.getState().sessions[sessionId]?.historyHydrated).toBe(true))

    expect(notices()).toMatchObject([{ id: 'durable-notification', transcriptMessageId: 'durable-notification' }])
  })
})

describe('external transcript sync', () => {
  // The refresh throttle is keyed per session and lives for the module's
  // lifetime, so every test gets its own session instead of a reset hook.
  let externalSessionId = ''

  function seedExternalSession(overrides: Record<string, unknown> = {}) {
    useChatStore.setState({
      sessions: {
        [externalSessionId]: {
          ...createDefaultSessionState(),
          connectionState: 'connected',
          historyHydrated: true,
          historyPage: {
            nextCursor: null,
            hasMore: false,
            historyComplete: true,
            sourceVersion: 'v1',
            scannedBytes: 1024,
            omittedOversizedEntries: 0,
            tailCursor: 'tail-1',
          },
          messages: [
            { id: 'm1', type: 'user_text', content: 'run it in the terminal', timestamp: 1 },
          ],
          ...overrides,
        },
      },
    })
  }

  let sessionCounter = 0
  beforeEach(() => {
    vi.useFakeTimers()
    sessionCounter += 1
    externalSessionId = `cli-runs-here-${sessionCounter}`
    vi.mocked(sessionsApi.getHistoryPage).mockReset()
    vi.mocked(sessionsApi.getFullHistory).mockReset()
    vi.mocked(sessionsApi.getFullHistory).mockResolvedValue({ messages: [] })
    vi.mocked(sessionsApi.getHistoryPage).mockResolvedValue({
      messages: [],
      page: {
        nextCursor: null,
        hasMore: false,
        historyComplete: true,
        sourceVersion: 'v1',
        scannedBytes: 0,
        omittedOversizedEntries: 0,
        tailCursor: 'tail-1',
        tailComplete: true,
      },
    })
    fetchSessionsMock.mockClear()
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.mocked(sessionsApi.getHistoryPage).mockReset()
    vi.mocked(sessionsApi.getFullHistory).mockReset()
    useChatStore.setState({ sessions: {} })
  })

  const pageWith = (
    pageOverrides: Partial<NonNullable<SessionHistoryPage['page']>> = {},
    messages: MessageEntry[] = [],
  ) => ({
    messages,
    page: {
      nextCursor: null,
      hasMore: false,
      historyComplete: true,
      sourceVersion: 'v1',
      scannedBytes: 0,
      omittedOversizedEntries: 0,
      tailCursor: 'tail-2',
      tailComplete: true,
      ...pageOverrides,
    },
  })

  const hint = () => useChatStore.getState().handleServerMessage(externalSessionId, {
    type: 'session_transcript_changed',
    sessionId: externalSessionId,
    modifiedAt: '2026-01-01T00:00:05.000Z',
    messageCount: 2,
  })

  it('probes the follow cursor after the debounce and refetches only when records were appended', async () => {
    seedExternalSession()
    vi.mocked(sessionsApi.getHistoryPage).mockResolvedValueOnce(pageWith(
      {},
      [{ id: 'm2', type: 'assistant', timestamp: '2026-01-01T00:00:05.000Z', content: [{ type: 'text', text: 'from CLI' }] }],
    ))

    hint()
    expect(sessionsApi.getHistoryPage).not.toHaveBeenCalled()
    expect(sessionsApi.getFullHistory).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(EXTERNAL_TRANSCRIPT_REFRESH_DEBOUNCE_MS)

    // The probe reads only the appended tail and asks for the loaded cursor.
    expect(sessionsApi.getHistoryPage).toHaveBeenCalledTimes(1)
    expect(vi.mocked(sessionsApi.getHistoryPage).mock.calls[0]![1]).toMatchObject({ cursor: 'tail-1' })
    expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
  })

  it('leaves the transcript alone when the follow cursor reports nothing new', async () => {
    seedExternalSession()
    hint()
    await vi.advanceTimersByTimeAsync(EXTERNAL_TRANSCRIPT_REFRESH_DEBOUNCE_MS)

    expect(sessionsApi.getHistoryPage).toHaveBeenCalledTimes(1)
    expect(sessionsApi.getFullHistory).not.toHaveBeenCalled()
  })

  it('coalesces a burst of hints into a single probe and one refetch', async () => {
    seedExternalSession()
    vi.mocked(sessionsApi.getHistoryPage).mockResolvedValue(pageWith(
      {},
      [{ id: 'm2', type: 'assistant', timestamp: '2026-01-01T00:00:05.000Z', content: [{ type: 'text', text: 'from CLI' }] }],
    ))

    hint()
    hint()
    hint()
    await vi.advanceTimersByTimeAsync(EXTERNAL_TRANSCRIPT_REFRESH_DEBOUNCE_MS)

    expect(sessionsApi.getHistoryPage).toHaveBeenCalledTimes(1)
    expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
  })

  it('ignores the hint while the session has a turn of its own in flight', async () => {
    seedExternalSession({ chatState: 'streaming' })
    hint()
    await vi.advanceTimersByTimeAsync(EXTERNAL_TRANSCRIPT_REFRESH_DEBOUNCE_MS)

    expect(sessionsApi.getHistoryPage).not.toHaveBeenCalled()
    expect(sessionsApi.getFullHistory).not.toHaveBeenCalled()
  })

  it('does not resume a session whose history bootstrap is disabled', async () => {
    seedExternalSession({ historyBootstrapDisabled: true })
    hint()
    await vi.advanceTimersByTimeAsync(EXTERNAL_TRANSCRIPT_REFRESH_DEBOUNCE_MS)

    expect(sessionsApi.getHistoryPage).not.toHaveBeenCalled()
  })

  it('refreshes the session list without waiting for the debounce', async () => {
    seedExternalSession()
    hint()
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchSessionsMock).toHaveBeenCalled()
  })

  it('falls back to a full reload when the transcript was rewritten under the cursor', async () => {
    seedExternalSession()
    vi.mocked(sessionsApi.getHistoryPage).mockRejectedValueOnce(new ApiError(409, 'HISTORY_CHANGED'))

    hint()
    await vi.advanceTimersByTimeAsync(EXTERNAL_TRANSCRIPT_REFRESH_DEBOUNCE_MS)

    expect(sessionsApi.getFullHistory).toHaveBeenCalledTimes(1)
  })

  it('stays quiet on a probe failure when polling, and retries on the next hint', async () => {
    seedExternalSession()
    vi.mocked(sessionsApi.getHistoryPage).mockRejectedValueOnce(new ApiError(503, 'UNAVAILABLE'))

    pollExternalTranscript(externalSessionId)
    await vi.advanceTimersByTimeAsync(0)
    expect(sessionsApi.getFullHistory).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(EXTERNAL_TRANSCRIPT_REFRESH_MIN_INTERVAL_MS)
    hint()
    await vi.advanceTimersByTimeAsync(EXTERNAL_TRANSCRIPT_REFRESH_DEBOUNCE_MS)
    expect(sessionsApi.getHistoryPage).toHaveBeenCalledTimes(2)
  })

  it('polls a visible tab without refetching when nothing changed', async () => {
    seedExternalSession()
    pollExternalTranscript(externalSessionId)
    await vi.advanceTimersByTimeAsync(0)

    expect(sessionsApi.getHistoryPage).toHaveBeenCalledTimes(1)
    expect(sessionsApi.getFullHistory).not.toHaveBeenCalled()
  })
})
