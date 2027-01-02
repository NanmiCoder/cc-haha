import { useUIStore } from '@/stores/uiStore'
import { getComposerViewForTesting } from './MentionComposer'
import { useTeamPlanStore } from '@/stores/teamPlanStore'
import { useTeamStore } from '@/stores/teamStore'
import type { TeamDetail, TeamMember } from '@/types/team'
import type { TeamPlanRecord } from '../../../../src/shared/teamPlan'
import { useSideChatStore } from '@/stores/sideChatStore'
import { registerSideChatSession, unregisterSideChatSession } from '@/lib/sideChatSessions'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom'
import { withAgentTeamRequest } from '@/lib/agentTeamRequest'
import { withBrowserUseRequest } from '@/lib/browserUseRequest'
import { COMPUTER_USE_ENABLE_REQUEST } from '@/lib/computerUseEnable'
import { AGENT_TEAMS_NOTICE_STORAGE_KEY, dismissAgentTeamsNotice } from '@/lib/agentTeamsNotice'
import { clearDesktopImagePreviewCache } from '@/lib/composerAttachments'
import { readRecentSkills, RECENT_SKILLS_STORAGE_KEY } from '@/lib/recentSkills'
import { act, StrictMode } from 'react'

const viewportMocks = vi.hoisted(() => ({
  isMobile: false,
}))

const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
const originalRangeGetClientRects = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects')
const originalRangeGetBoundingClientRect = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect')

const mocks = vi.hoisted(() => ({
  sideOpen: vi.fn(),
  create: vi.fn(),
  delete: vi.fn(),
  list: vi.fn(),
  setPinned: vi.fn(),
  getMessages: vi.fn(),
  getGitInfo: vi.fn(),
  getSlashCommands: vi.fn(),
  listAgents: vi.fn(),
  listReferences: vi.fn(),
  listSessionReferences: vi.fn(),
  getRepositoryContext: vi.fn(),
  createRepositoryBranch: vi.fn(),
  getRecentProjects: vi.fn(),
  optimizePrompt: vi.fn(),
  cancelOptimizePrompt: vi.fn(),
  search: vi.fn(),
  browse: vi.fn(),
  wsSend: vi.fn(),
  dialogOpen: vi.fn(),
  webviewDragHandlers: [] as Array<(event: { payload: unknown }) => void>,
  webviewUnlisten: vi.fn(),
  voiceSupported: vi.fn(() => false),
  voiceStartRecording: vi.fn(),
  voiceTranscribe: vi.fn(),
  voiceCatalog: vi.fn(async () => ({
    supported: false,
    providers: [],
    preferences: { enabled: false, providerId: 'sensevoice-local', language: 'auto', downloadSource: 'auto', correctionEnabled: false, correctionProviderId: null, correctionModelId: null },
    limits: { maxAudioSeconds: 60, maxAudioBytes: 1_000_000 },
    correction: { defaultTarget: null, target: null },
  })),
}))

vi.mock('@/lib/workspace/openSideChat', () => ({ openSideChat: mocks.sideOpen }))

vi.mock('@/api/promptHistory', () => ({
  promptHistoryApi: {
    list: vi.fn(async () => ({ entries: [] })),
    append: vi.fn(async () => ({ ok: true })),
  },
}))

vi.mock('../../api/sessions', () => ({
  sessionsApi: {
    create: mocks.create,
    delete: mocks.delete,
    list: mocks.list,
    setPinned: mocks.setPinned,
    getMessages: mocks.getMessages,
    getGitInfo: mocks.getGitInfo,
    invalidateGitInfo: vi.fn(),
    getSlashCommands: mocks.getSlashCommands,
    getRepositoryContext: mocks.getRepositoryContext,
    createRepositoryBranch: mocks.createRepositoryBranch,
    getRecentProjects: mocks.getRecentProjects,
    optimizePrompt: mocks.optimizePrompt,
    cancelOptimizePrompt: mocks.cancelOptimizePrompt,
  },
}))

vi.mock('../../api/sessionCollaboration', () => ({ sessionCollaborationApi: { list: mocks.listSessionReferences } }))

vi.mock('../../api/composerReferences', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../api/composerReferences')>(),
  composerReferencesApi: { list: mocks.listReferences },
}))

vi.mock('@/api/voice', () => ({
  voiceApi: {
    catalog: mocks.voiceCatalog,
    transcribe: mocks.voiceTranscribe,
    providerStatus: vi.fn(),
    updatePreferences: vi.fn(),
    prepare: vi.fn(),
    cancelPrepare: vi.fn(),
    removeAssets: vi.fn(),
  },
}))

vi.mock('@/features/voiceInput/recorder', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/voiceInput/recorder')>()),
  isVoiceCaptureSupported: mocks.voiceSupported,
  startRecording: mocks.voiceStartRecording,
}))

vi.mock('../../api/agents', () => ({
  agentsApi: {
    list: mocks.listAgents,
  },
}))

vi.mock('../../api/filesystem', () => ({
  filesystemApi: {
    search: mocks.search,
    browse: mocks.browse,
  },
}))

vi.mock('../../api/websocket', () => ({
  wsManager: {
    connect: vi.fn(),
    disconnect: vi.fn(),
    onConnectionState: vi.fn((_sessionId: string, handler: (state: string) => void) => {
      handler('connecting')
      return () => {}
    }),
    onMessage: vi.fn(() => () => {}),
    clearHandlers: vi.fn(),
    send: mocks.wsSend,
  },
}))

vi.mock('../../hooks/useMobileViewport', () => ({
  useMobileViewport: () => viewportMocks.isMobile,
}))

vi.mock('../controls/PermissionModeSelector', () => ({
  // Surfaces `compact` because that prop is the difference between the labelled
  // pill and the bare icon the real selector renders, and the composer decides
  // it from the column width.
  PermissionModeSelector: ({ compact, sessionId, trigger, menuAlign, allowedModes }: { compact?: boolean; sessionId?: string; trigger?: string; menuAlign?: string; allowedModes?: readonly string[] }) => (
    <button type="button" data-testid="permission-mode-selector" data-session={sessionId} data-compact={compact ? 'true' : 'false'} data-trigger={trigger} data-menu-align={menuAlign} data-allowed-modes={allowedModes ? allowedModes.join(',') : ''}>
      Permissions
    </button>
  ),
}))

vi.mock('../controls/ModelSelector', async () => {
  const React = await vi.importActual<typeof import('react')>('react')
  return {
    ModelSelector: React.forwardRef<{ open: () => void }, { fluid?: boolean; runtimeKey?: string; lockedProviderId?: string | null; onSelectComplete?: () => void }>(({ fluid, runtimeKey, lockedProviderId, onSelectComplete }, ref) => {
      const [open, setOpen] = React.useState(false)
      React.useImperativeHandle(ref, () => ({ open: () => setOpen(true) }), [])
      return (
        <div data-testid="model-selector-shell" data-session={runtimeKey} data-locked-provider-id={lockedProviderId ?? ''} className={fluid ? 'min-w-0 flex-1' : 'min-w-0 shrink'}>
          <button type="button" onClick={() => setOpen(true)}>Model</button>
          {open && <button type="button" data-testid="model-selector-dropdown" onClick={() => { setOpen(false); onSelectComplete?.() }}>Model selector opened</button>}
        </div>
      )
    }),
  }
})

import { ChatInput } from './ChatInput'
import { clearComposerPromptHistoryCacheForTesting } from '@/hooks/useComposerPromptHistory'
import { getComposerElement, getComposerText, getComposerView, setComposerSelection, setComposerText } from './composerTestUtils'
import { useVoiceInputStore } from '../../stores/voiceInputStore'
import { useChatStore, type RepositoryLaunchDraftState } from '../../stores/chatStore'
import { useSessionStore } from '../../stores/sessionStore'
import { useSessionRuntimeStore } from '../../stores/sessionRuntimeStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { useTabStore } from '../../stores/tabStore'
import { useWorkspaceChatContextStore } from '../../stores/workspaceChatContextStore'
import { useWorkflowStore } from '../../stores/workflowStore'
import { workflowsApi } from '../../api/workflows'
import { computerUseApi } from '../../api/computerUse'
import { browserUseApi } from '../../api/browserUse'
import { useBrowserUseStore } from '../../stores/browserUseStore'
import { useServerConnectionStore } from '../../stores/serverConnectionStore'
import { browserHost } from '../../lib/desktopHost/browserHost'
import { settingsApi } from '../../api/settings'
import { useCapabilityCatalogStore } from '../../stores/capabilityCatalogStore'
import type { SlashCommandOption } from '../../types/slashCommand'
import { hydrateProjectDisplayNames } from '../../stores/projectDisplayNameStore'

/**
 * Opens the run-location pill's menu. Directory, branch and worktree all live
 * behind it now — they used to be three standing buttons on a bar under the
 * composer.
 */
async function openLocationMenu() {
  fireEvent.click(await screen.findByRole('button', { name: /^Location/ }))
}

/** Opens the pill, then drills into its branch list. */
async function openBranchList() {
  await openLocationMenu()
  fireEvent.click(await screen.findByRole('menuitem', { name: /Branch/ }))
  return screen.findByRole('listbox', { name: 'Select branch' })
}

function okRepositoryContext() {
  return {
    state: 'ok' as const,
    workDir: '/repo',
    repoRoot: '/repo',
    repoName: 'repo',
    currentBranch: 'main',
    defaultBranch: 'main',
    dirty: false,
    branches: [
      {
        name: 'main',
        current: true,
        local: true,
        remote: false,
        checkedOut: true,
        worktreePath: '/repo',
      },
      {
        name: 'feature/a',
        current: false,
        local: true,
        remote: false,
        checkedOut: false,
      },
    ],
    worktrees: [{
      path: '/repo',
      branch: 'main',
      current: true,
    }],
  }
}

describe('ChatInput file mentions', () => {
  const sessionId = 'session-file-mention'
  const initialChatState = useChatStore.getInitialState()
  const initialSessionState = useSessionStore.getInitialState()
  const initialTabState = useTabStore.getInitialState()
  const initialWorkspaceContextState = useWorkspaceChatContextStore.getInitialState()

  it('leaves the composer alone after a model pick on touch H5 (#2106)', async () => {
    document.documentElement.setAttribute('data-touch-h5', '')
    try {
      render(<ChatInput sessionId={sessionId} compact />)
      const editor = screen.getByTestId('chat-input-shell').querySelector('[data-composer-editor]') as HTMLElement
      const trigger = screen.getByRole('button', { name: 'Model' })
      trigger.focus()
      fireEvent.click(trigger)
      expect(editor).not.toHaveFocus()
      fireEvent.click(screen.getByTestId('model-selector-dropdown'))

      await waitFor(() => expect(screen.queryByTestId('model-selector-dropdown')).not.toBeInTheDocument())
      expect(editor).not.toHaveFocus()
    } finally {
      document.documentElement.removeAttribute('data-touch-h5')
    }
  })

  it('returns focus to the composer after selecting a model (#2106)', async () => {
    render(<ChatInput sessionId={sessionId} compact />)
    const editor = screen.getByTestId('chat-input-shell').querySelector('[data-composer-editor]') as HTMLElement

    const trigger = screen.getByRole('button', { name: 'Model' })
    trigger.focus()
    fireEvent.click(trigger)
    expect(editor).not.toHaveFocus()
    fireEvent.click(screen.getByTestId('model-selector-dropdown'))

    await waitFor(() => expect(editor).toHaveFocus())
  })

  const installElectronFileHost = () => {
    window.desktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
      capabilities: {
        ...browserHost.capabilities,
        dialogs: true,
      },
      dialogs: {
        ...browserHost.dialogs,
        open: mocks.dialogOpen,
      },
      webview: {
        ...browserHost.webview,
        onDragDropEvent: async (handler) => {
          mocks.webviewDragHandlers.push(handler as (event: { payload: unknown }) => void)
          return mocks.webviewUnlisten
        },
      },
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    clearComposerPromptHistoryCacheForTesting()
    localStorage.removeItem(RECENT_SKILLS_STORAGE_KEY)
    localStorage.removeItem(AGENT_TEAMS_NOTICE_STORAGE_KEY)
    useSideChatStore.setState({ entries: {} })
    useTeamPlanStore.setState({ bySession: {} })
    useTeamStore.setState({ workbenchesBySession: {} })
    mocks.voiceSupported.mockReturnValue(false)
    useVoiceInputStore.setState({ catalog: null, loading: false, error: null })
    mocks.sideOpen.mockResolvedValue('side-tab')
    mocks.createRepositoryBranch.mockReset()
    act(() => {
      hydrateProjectDisplayNames({}, Number.MAX_SAFE_INTEGER)
    })
    mocks.webviewDragHandlers.length = 0
    Reflect.deleteProperty(window, 'desktopHost')
    delete (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
    mocks.listSessionReferences.mockResolvedValue({ sessions: [] })
    viewportMocks.isMobile = false
    useSettingsStore.setState({ locale: 'en' })
    useChatStore.setState(initialChatState, true)
    useSessionStore.setState(initialSessionState, true)
    useTabStore.setState(initialTabState, true)
    useWorkspaceChatContextStore.setState(initialWorkspaceContextState, true)
    useWorkflowStore.setState({ runs: {}, openRunId: null })

    useTabStore.setState({
      activeTabId: sessionId,
      tabs: [{ sessionId, title: 'Project', type: 'session', status: 'idle' }],
    })
    useSessionStore.setState({
      sessions: [{
        id: sessionId,
        title: 'Project',
        createdAt: '2026-05-01T00:00:00.000Z',
        modifiedAt: '2026-05-01T00:00:00.000Z',
        messageCount: 1,
        projectPath: '/repo',
        workDir: '/repo',
        workDirExists: true,
      }],
      activeSessionId: sessionId,
    })
    useChatStore.setState({
      sessions: {
        [sessionId]: {
          messages: [{ id: 'existing', type: 'assistant_text', content: 'ready', timestamp: 1 }],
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
    // jsdom does not implement these layout APIs. ProseMirror reads Range
    // geometry when a newline transaction scrolls the new selection into view.
    Object.defineProperties(Range.prototype, {
      getClientRects: {
        configurable: true,
        value: () => [],
      },
      getBoundingClientRect: {
        configurable: true,
        value: () => ({
          x: 0,
          y: 0,
          top: 0,
          right: 0,
          bottom: 0,
          left: 0,
          width: 0,
          height: 0,
          toJSON: () => ({}),
        }),
      },
    })
    // The branch list also scrolls its active row whenever the selection moves.
    Element.prototype.scrollIntoView = vi.fn()
    mocks.getGitInfo.mockResolvedValue({ branch: 'main', repoName: 'repo', workDir: '/repo', changedFiles: 0 })
    mocks.getRepositoryContext.mockResolvedValue(okRepositoryContext())
    mocks.getRecentProjects.mockResolvedValue({ projects: [] })
    mocks.create.mockResolvedValue({ sessionId: 'created-session', workDir: '/repo' })
    mocks.delete.mockResolvedValue({ ok: true })
    mocks.list.mockResolvedValue({ sessions: [], total: 0 })
    mocks.getMessages.mockResolvedValue({ messages: [] })
    mocks.getSlashCommands.mockResolvedValue({ commands: [] })
    mocks.listAgents.mockResolvedValue({ activeAgents: [], allAgents: [] })
    mocks.listReferences.mockResolvedValue({ skills: [], plugins: [] })
    mocks.browse.mockResolvedValue({ currentPath: '/repo', parentPath: null, entries: [] })
    mocks.search.mockResolvedValue({ currentPath: '/repo', parentPath: null, entries: [] })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    act(() => {
      hydrateProjectDisplayNames({}, Number.MAX_SAFE_INTEGER)
    })
    vi.unstubAllGlobals()
    if (originalOffsetWidth) {
      Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalOffsetWidth)
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, 'offsetWidth')
    }
    if (originalRangeGetClientRects) {
      Object.defineProperty(Range.prototype, 'getClientRects', originalRangeGetClientRects)
    } else {
      Reflect.deleteProperty(Range.prototype, 'getClientRects')
    }
    if (originalRangeGetBoundingClientRect) {
      Object.defineProperty(Range.prototype, 'getBoundingClientRect', originalRangeGetBoundingClientRect)
    } else {
      Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect')
    }
  })

  // jsdom lays nothing out, so the composer column's width has to be stated.
  // Only the shell answers: that is the single node the composer measures, and
  // a blanket stub would let an unrelated element satisfy the assertion.
  function stubComposerColumnWidth(initialWidth: number) {
    let width = initialWidth
    const subscribers = new Set<() => void>()

    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset.testid === 'chat-input-shell' ? width : 0
      },
    })

    class StubResizeObserver {
      constructor(private readonly callback: () => void) {}
      observe() { subscribers.add(this.callback) }
      unobserve() { subscribers.delete(this.callback) }
      disconnect() { subscribers.delete(this.callback) }
    }
    vi.stubGlobal('ResizeObserver', StubResizeObserver)

    return {
      resizeTo(nextWidth: number) {
        width = nextWidth
        act(() => {
          subscribers.forEach((notify) => notify())
        })
      },
    }
  }

  it('explains a cleaned worktree without calling the source project missing', () => {
    useSessionStore.setState({
      sessions: [{
        id: sessionId,
        title: 'Cleaned Worktree',
        createdAt: '2026-05-01T00:00:00.000Z',
        modifiedAt: '2026-05-01T00:00:00.000Z',
        messageCount: 1,
        projectPath: '/repo-worktree',
        projectRoot: '/repo',
        workDir: '/repo/.claude/worktrees/desktop-main-12345678',
        workDirExists: false,
        workspaceState: 'worktree_removed',
      }],
    })

    render(<ChatInput />)

    const editor = screen.getByRole('textbox')
    expect(editor).toHaveClass('chat-reading-text')
    expect(editor).toHaveAttribute(
      'data-placeholder',
      'This temporary workspace was cleaned up. Start a new session in the original project to continue.',
    )
    expect(editor).toHaveAttribute('contenteditable', 'false')
  })

  it('passes diff metadata to the composer card and clears the reference after send', async () => {
    act(() => {
      useWorkspaceChatContextStore.getState().addReference(sessionId, {
        kind: 'code-comment',
        path: 'src/a.ts',
        absolutePath: '/repo/src/a.ts',
        name: 'a.ts',
        lineStart: 11,
        lineEnd: 12,
        diffSide: 'new',
        hunkId: 'hunk-1',
        note: 'Use a shared helper',
        quote: 'const result = buildResult()\nreturn result',
      })
    })

    render(<ChatInput compact />)

    expect(screen.getByTestId('diff-comment-card')).toHaveTextContent('src/a.ts · new L11-L12')
    expect(screen.getByTestId('diff-comment-card')).toHaveTextContent('Use a shared helper')

    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })

    await waitFor(() => {
      expect(useWorkspaceChatContextStore.getState().referencesBySession[sessionId]).toEqual([])
    })
    expect(screen.queryByTestId('diff-comment-card')).not.toBeInTheDocument()
  })

  it('holds a long run of selected-text references in a capped tray above the editor (#1838)', () => {
    act(() => {
      for (let index = 0; index < 20; index += 1) {
        useWorkspaceChatContextStore.getState().addReference(sessionId, {
          kind: 'chat-selection',
          path: 'chat://assistant/reply-1',
          name: 'AI reply',
          quote: `selected passage ${index}`,
          sourceRole: 'assistant',
          messageId: 'reply-1',
        })
      }
    })

    render(<ChatInput />)

    const tray = within(screen.getByTestId('chat-input-panel')).getByTestId('composer-attachment-tray')
    expect(within(tray).getAllByRole('button', { name: 'Remove AI reply' })).toHaveLength(20)
    expect(tray.className).toMatch(/(^|\s)max-h-\[/)
    expect(tray).toHaveClass('overflow-y-auto')
    expect(tray).not.toContainElement(screen.getByRole('textbox'))
  })

  it('keeps unsent composer drafts isolated when switching between session tabs', async () => {
    const historySessionId = 'history-session'
    useTabStore.setState({
      activeTabId: sessionId,
      tabs: [
        { sessionId, title: 'New session', type: 'session', status: 'idle' },
        { sessionId: historySessionId, title: 'History session', type: 'session', status: 'idle' },
      ],
    })
    useSessionStore.setState({
      sessions: [
        {
          id: sessionId,
          title: 'New session',
          createdAt: '2026-05-01T00:00:00.000Z',
          modifiedAt: '2026-05-01T00:00:00.000Z',
          messageCount: 0,
          projectPath: '/repo',
          workDir: '/repo',
          workDirExists: true,
        },
        {
          id: historySessionId,
          title: 'History session',
          createdAt: '2026-05-01T00:00:00.000Z',
          modifiedAt: '2026-05-01T00:00:00.000Z',
          messageCount: 1,
          projectPath: '/repo',
          workDir: '/repo',
          workDirExists: true,
        },
      ],
      activeSessionId: sessionId,
    })
    useChatStore.setState({
      sessions: {
        [sessionId]: {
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
        [historySessionId]: {
          messages: [{ id: 'history-message', type: 'assistant_text', content: 'ready', timestamp: 1 }],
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

    render(<ChatInput variant="hero" />)

    setComposerText('new tab draft', 13)
    expect(getComposerText()).toBe('new tab draft')

    act(() => {
      useTabStore.setState({ activeTabId: historySessionId })
    })

    await waitFor(() => {
      expect(getComposerText()).toBe('')
    })

    setComposerText('history tab draft', 17)

    act(() => {
      useTabStore.setState({ activeTabId: sessionId })
    })

    await waitFor(() => {
      expect(getComposerText()).toBe('new tab draft')
    })

    act(() => {
      useTabStore.setState({ activeTabId: historySessionId })
    })

    await waitFor(() => {
      expect(getComposerText()).toBe('history tab draft')
    })
  })

  it('keeps a retained conversation draft when settings becomes the selected tab', () => {
    useTabStore.setState((state) => ({
      tabs: [...state.tabs, { sessionId: '__settings__', title: 'Settings', type: 'settings', status: 'idle' }],
    }))
    const { rerender } = render(<ChatInput sessionId={sessionId} />)
    setComposerText('keep this draft', 15)
    act(() => getComposerElement().focus())
    expect(getComposerElement()).toHaveFocus()

    act(() => useTabStore.getState().setActiveTab('__settings__'))
    rerender(<ChatInput sessionId={sessionId} visible={false} />)

    expect(getComposerText()).toBe('keep this draft')
    expect(getComposerElement()).not.toHaveFocus()
    expect(useChatStore.getState().sessions['__settings__']).toBeUndefined()

    act(() => useTabStore.getState().setActiveTab(sessionId))
    rerender(<ChatInput sessionId={sessionId} visible />)
    expect(getComposerText()).toBe('keep this draft')
  })

  it.each(['standard', 'lean'] as const)('keeps the unsent draft and %s profile when switching project on an empty active session', async (agentProfile) => {
    installElectronFileHost()
    mocks.dialogOpen.mockResolvedValueOnce('/other')
    mocks.create.mockResolvedValueOnce({ sessionId: 'session-project-switch', workDir: '/other' })
    mocks.getRepositoryContext.mockImplementation(async (workDir: string) => ({
      ...okRepositoryContext(),
      workDir,
      repoRoot: workDir,
      repoName: workDir.split('/').filter(Boolean).pop() ?? 'repo',
    }))
    useSessionStore.setState({
      sessions: [{
        id: sessionId,
        agentProfile,
        title: 'Project',
        createdAt: '2026-05-01T00:00:00.000Z',
        modifiedAt: '2026-05-01T00:00:00.000Z',
        messageCount: 0,
        projectPath: '/repo',
        workDir: '/repo',
        workDirExists: true,
      }],
      activeSessionId: sessionId,
    })
    useChatStore.setState({
      sessions: {
        [sessionId]: {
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

    render(<ChatInput variant="hero" />)

    setComposerText('draft before switching project', 30)

    await openLocationMenu()
    fireEvent.click(screen.getAllByTitle('/repo')[0]!)
    // The directory list is a view of the location menu now, not a second
    // dropdown portalled outside it.
    fireEvent.click(await screen.findByRole('button', { name: /Choose a different folder/ }))

    await waitFor(() => {
      expect(mocks.create).toHaveBeenCalledWith({ workDir: '/other', ...(agentProfile === 'lean' ? { agentProfile } : {}) })
    })
    await waitFor(() => {
      expect(useTabStore.getState().activeTabId).toBe('session-project-switch')
    })
    expect(getComposerText()).toBe('draft before switching project')
  })

  it('restores path-only files and images from an edit fallback without losing their paths', async () => {
    render(<ChatInput compact />)
    act(() => useChatStore.getState().queueComposerPrefill(sessionId, {
      text: 'edited prompt',
      attachments: [
        { type: 'file', name: 'notes.md', path: '/repo/notes.md' },
        { type: 'image', name: 'shot.png', path: '/repo/shot.png', mimeType: 'image/png' },
      ],
    }))
    await waitFor(() => expect(getComposerText()).toBe('edited prompt'))
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, expect.objectContaining({
      content: 'edited prompt',
      attachments: [
        expect.objectContaining({ type: 'file', path: '/repo/notes.md' }),
        expect.objectContaining({ type: 'image', path: '/repo/shot.png', mimeType: 'image/png' }),
      ],
    }))
  })

  // History attachments carry no thumbnail; restoring one must not fall back to
  // the server path (403 outside `$HOME`) and turn into a filename chip.
  it('fills a desktop thumbnail for a path-only image restored from an edit fallback', async () => {
    const previousHost = window.desktopHost
    const readImagePreview = vi.fn().mockResolvedValue('data:image/png;base64,PREVIEW')
    window.desktopHost = {
      ...browserHost,
      ...(previousHost ?? {}),
      kind: 'electron',
      isDesktop: true,
      files: { ...(previousHost ?? browserHost).files, readImagePreview },
    }
    try {
      render(<ChatInput compact />)
      act(() => useChatStore.getState().queueComposerPrefill(sessionId, {
        text: 'edited prompt',
        attachments: [{ type: 'image', name: 'shot.png', path: 'E:\\Tool\\Temp\\shot.png', mimeType: 'image/png' }],
      }))

      await waitFor(() => {
        expect(screen.getByAltText('shot.png')).toHaveAttribute('src', 'data:image/png;base64,PREVIEW')
      })
      expect(readImagePreview).toHaveBeenCalledWith('E:\\Tool\\Temp\\shot.png')

      fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
      expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, expect.objectContaining({
        content: expect.stringContaining('edited prompt'),
        attachments: [expect.not.objectContaining({ previewUrl: expect.anything() })],
      }))
      const sentMessage = useChatStore.getState().sessions[sessionId]?.messages.findLast((m) => m.type === 'user_text')
      expect(sentMessage?.type === 'user_text' ? sentMessage.attachments?.[0] : undefined).toEqual(
        expect.objectContaining({
          type: 'image',
          path: 'E:\\Tool\\Temp\\shot.png',
          previewUrl: 'data:image/png;base64,PREVIEW',
        }),
      )
    } finally {
      clearDesktopImagePreviewCache()
      window.desktopHost = previousHost
    }
  })

  it('retains a delayed prefill thumbnail in composerDraft when switching tabs before IPC finishes', async () => {
    const previousHost = window.desktopHost
    let resolvePreview!: (value: string | null) => void
    const readImagePreview = vi.fn(() => new Promise<string | null>((resolve) => {
      resolvePreview = resolve
    }))
    window.desktopHost = {
      ...browserHost,
      ...(previousHost ?? {}),
      kind: 'electron',
      isDesktop: true,
      files: { ...(previousHost ?? browserHost).files, readImagePreview },
    }
    const otherTabId = 'session-other'
    try {
      useTabStore.getState().openTab(otherTabId, 'Other')
      useTabStore.getState().setActiveTab(sessionId)
      render(<ChatInput compact />)

      act(() => useChatStore.getState().queueComposerPrefill(sessionId, {
        text: 'draft prompt',
        attachments: [{ type: 'image', name: 'delayed.png', path: 'E:\\Tool\\Temp\\delayed.png', mimeType: 'image/png' }],
      }))

      // Switch away before the desktop host finishes decoding the thumbnail.
      act(() => useTabStore.getState().setActiveTab(otherTabId))
      await act(async () => {
        resolvePreview('data:image/png;base64,DELAYED_THUMB')
      })

      act(() => useTabStore.getState().setActiveTab(sessionId))
      await waitFor(() => {
        expect(screen.getByAltText('delayed.png')).toHaveAttribute('src', 'data:image/png;base64,DELAYED_THUMB')
      })
    } finally {
      clearDesktopImagePreviewCache()
      window.desktopHost = previousHost
    }
  })

  it('restores removable workspace and session references from an edit fallback', async () => {
    render(<ChatInput compact />)
    act(() => useChatStore.getState().queueComposerPrefill(sessionId, {
      text: 'edited prompt',
      attachments: [{ type: 'file', name: 'app.ts', path: '/repo/app.ts', lineStart: 3, lineEnd: 5, quote: 'for (;;) {}', note: 'stop this loop', diffSide: 'new', hunkId: 'hunk-1' }],
      sessionReferences: [{ sessionId: 'referenced-session' }],
    }))
    await waitFor(() => expect(getComposerText()).toContain('edited prompt'))
    expect(screen.getByRole('button', { name: /Remove app.ts/ })).toBeTruthy()
    expect(getComposerElement().querySelector('[data-mention-kind="session"]')).toBeTruthy()
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, expect.objectContaining({
      content: expect.stringContaining('for (;;) {}'),
      attachments: [expect.objectContaining({ path: '/repo/app.ts', lineStart: 3, lineEnd: 5, quote: 'for (;;) {}', note: 'stop this loop' })],
      sessionReferences: [{ sessionId: 'referenced-session' }],
    }))
    const message = useChatStore.getState().sessions[sessionId]!.messages.findLast((row) => row.type === 'user_text')
    expect(message).toMatchObject({ attachments: [expect.objectContaining({ diffSide: 'new', hunkId: 'hunk-1' })] })
  })

  it('restores file mention pills from a draft prefill', async () => {
    render(<ChatInput compact />)
    act(() => useChatStore.getState().queueComposerPrefill(sessionId, {
      text: 'review @README.md please',
      mentions: [{
        label: 'README.md',
        path: '/repo/README.md',
        isDirectory: false,
        tokenOrdinal: 0,
      }],
    }))

    await waitFor(() => expect(getComposerText()).toBe('review @README.md please'))
    expect(getComposerElement().querySelector('.composer-mention')).toHaveAttribute(
      'data-mention-path',
      '/repo/README.md',
    )

    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, expect.objectContaining({
      content: 'review @"/repo/README.md" please',
    }))
  })

  it('restores an unsent composer draft after the composer unmounts', async () => {
    const { unmount } = render(<ChatInput compact />)

    setComposerText('keep this prompt while I inspect another tab', 43)
    expect(getComposerText()).toBe('keep this prompt while I inspect another tab')

    unmount()
    render(<ChatInput compact />)

    await waitFor(() => {
      expect(getComposerText()).toBe('keep this prompt while I inspect another tab')
    })
  })

  it('appends a delayed browser screenshot without clearing an unsent draft after remount', async () => {
    const { unmount } = render(<ChatInput compact />)

    setComposerText('draft written while the agent is still running', 44)
    expect(getComposerText()).toBe('draft written while the agent is still running')

    unmount()

    act(() => {
      useChatStore.getState().queueComposerPrefill(sessionId, {
        text: '',
        mode: 'append',
        attachments: [{
          type: 'image',
          name: 'screenshot-full.png',
          mimeType: 'image/png',
          data: 'data:image/png;base64,DELAYED',
        }],
      })
    })

    render(<ChatInput compact />)

    await waitFor(() => {
      expect(getComposerText()).toBe('draft written while the agent is still running')
      expect(screen.getByAltText('screenshot-full.png')).toBeInTheDocument()
    })
  })

  it('does not replay a handled browser screenshot after the composer remounts', async () => {
    const { unmount } = render(<ChatInput compact />)

    act(() => {
      useChatStore.getState().queueComposerPrefill(sessionId, {
        text: '',
        mode: 'append',
        attachments: [{
          type: 'image',
          name: 'screenshot-full.png',
          mimeType: 'image/png',
          data: 'data:image/png;base64,OLD',
        }],
      })
    })

    await waitFor(() => {
      expect(screen.getByAltText('screenshot-full.png')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByLabelText('Remove screenshot-full.png'))

    await waitFor(() => {
      expect(screen.queryByAltText('screenshot-full.png')).not.toBeInTheDocument()
    })

    unmount()
    render(<ChatInput compact />)

    await waitFor(() => {
      expect(screen.queryByAltText('screenshot-full.png')).not.toBeInTheDocument()
    })
  })

  it('restores a refused side question through the real composer without replacing its existing draft', async () => {
    useSideChatStore.setState({ entries: { [sessionId]: {
      sessionId, parentSessionId: 'side-parent', workDir: '/repo', title: 'Side chat', ephemeral: true,
    } } })
    render(<ChatInput compact />)
    setComposerText('existing draft', 14)
    const send = vi.spyOn(useChatStore.getState(), 'sendMessage').mockReturnValue(false)
    try {
      await act(async () => useSideChatStore.getState().open('side-parent', { question: 'recovered question', submit: true }))
      await waitFor(() => expect(getComposerText()).toBe('existing draft\n\nrecovered question'))
      expect(useChatStore.getState().sessions[sessionId]?.composerPrefill).toBeNull()
    } finally {
      send.mockRestore()
    }
  })

  it('appends recovered browser text and screenshot while preserving existing mention pills', async () => {
    useChatStore.getState().setComposerDraft(sessionId, {
      input: 'review @README.md', attachments: [],
      mentions: [{ label: 'README.md', path: '/repo/README.md', isDirectory: false, tokenOrdinal: 0 }],
    })
    render(<ChatInput compact />)
    act(() => useChatStore.getState().queueComposerPrefill(sessionId, {
      text: 'recovered selection', mode: 'append',
      attachments: [{ type: 'image', name: 'recovered.png', mimeType: 'image/png', data: 'data:image/png;base64,AAAA' }],
    }))
    await waitFor(() => expect(getComposerText()).toBe('review @README.md\n\nrecovered selection'))
    expect(screen.getByAltText('recovered.png')).toBeInTheDocument()
    expect(document.querySelector('.composer-mention')).toHaveTextContent('@README.md')
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, expect.objectContaining({
      type: 'user_message', content: 'review @"/repo/README.md"\n\nrecovered selection',
    }))
  })

  it('two composers isolate child send, references, controls and focus from the parent', async () => {
    const child = 'side-scoped'
    useSideChatStore.setState({ entries: { [child]: { sessionId: child, parentSessionId: sessionId, workDir: '/child', title: 'Side chat', ephemeral: true } } })
    useChatStore.setState(state => ({ sessions: { ...state.sessions, [child]: useChatStore.getState().getSession(child) } }))
    useWorkspaceChatContextStore.getState().addReference(child, { kind: 'chat-selection', path: '', name: 'Selection', quote: 'quoted parent text' })
    const { container } = render(<><ChatInput sessionId={sessionId} compact /><ChatInput sessionId={child} compact /></>)
    const shells = screen.getAllByTestId('chat-input-shell')
    const parentEditor = shells[0]!.querySelector('[data-composer-editor]') as HTMLElement
    const childEditor = shells[1]!.querySelector('[data-composer-editor]') as HTMLElement
    const parentView = getComposerViewForTesting(parentEditor)!
    const childView = getComposerViewForTesting(childEditor)!
    act(() => parentView.dispatch(parentView.state.tr.insertText('parent draft')))
    act(() => childView.dispatch(childView.state.tr.insertText('child question')))
    childEditor.focus()
    act(() => useChatStore.setState(state => ({ sessions: { ...state.sessions, [sessionId]: { ...state.sessions[sessionId]!, chatState: 'streaming' } } })))
    expect(document.activeElement).toBe(childEditor)
    expect(within(shells[1] as HTMLElement).getByTestId('permission-mode-selector')).toHaveAttribute('data-session', child)
    expect(within(shells[1] as HTMLElement).getByTestId('model-selector-shell')).toHaveAttribute('data-session', child)
    fireEvent.keyDown(childEditor, { key: 'Enter' })
    await waitFor(() => expect(mocks.wsSend).toHaveBeenCalledWith(child, expect.objectContaining({ type: 'user_message', content: expect.stringContaining('quoted parent text') })))
    expect(useChatStore.getState().sessions[child]?.messages.find(message => message.type === 'user_text')).toMatchObject({ attachments: [expect.objectContaining({ referenceKind: 'chat-selection', quote: 'quoted parent text' })] })
    expect(parentEditor.textContent).toBe('parent draft')
    expect(mocks.wsSend).not.toHaveBeenCalledWith(sessionId, expect.objectContaining({ type: 'user_message' }))
    expect(container.querySelector('[data-session-id="side-scoped"]')).toBeInTheDocument()
    expect(mocks.listReferences).toHaveBeenCalledWith('/child', undefined, undefined)
  })

  it('accepts asynchronous image paste in an explicit child while the global tab stays on its parent', async () => {
    const child = 'side-paste'
    useSideChatStore.setState({ entries: { [child]: { sessionId: child, parentSessionId: sessionId, workDir: '/child', title: 'Side chat', ephemeral: true } } })
    render(<><ChatInput sessionId={sessionId} compact /><ChatInput sessionId={child} compact /></>)
    const shells = screen.getAllByTestId('chat-input-shell')
    const editor = shells[1]!.querySelector('[data-composer-editor]') as HTMLElement
    const file = new File(['image'], 'child.png', { type: 'image/png' })
    fireEvent.paste(editor, { clipboardData: { files: [], getData: () => '', items: [{ kind: 'file', type: 'image/png', getAsFile: () => file }] } })
    await waitFor(() => expect(within(shells[1] as HTMLElement).getByRole('img')).toBeInTheDocument())
    expect(within(shells[0] as HTMLElement).queryByRole('img')).not.toBeInTheDocument()
  })

  it('keeps the draft and says why when pasted screenshots push the frame over the server budget', async () => {
    // Two 4K screenshots pasted as bitmaps are ~13 MB of base64 each. The
    // server closes the socket (1009) for a frame over 16 MiB and the composer
    // only reconnected, so the turn vanished with nothing on screen.
    const pastedScreenshot = (index: number) => {
      const data = `data:image/png;base64,${'A'.repeat(9 * 1024 * 1024)}`
      return { id: `paste-${index}`, name: `shot-${index}.png`, type: 'image' as const, mimeType: 'image/png', previewUrl: data, data }
    }
    useChatStore.getState().setComposerDraft(sessionId, { input: '', attachments: [pastedScreenshot(1), pastedScreenshot(2)] })
    render(<ChatInput compact />)
    expect(await screen.findByRole('img', { name: 'shot-1.png' })).toBeInTheDocument()
    setComposerText('what is wrong here', 18)
    act(() => fireEvent.keyDown(getComposerElement(), { key: 'Enter' }))

    expect(mocks.wsSend).not.toHaveBeenCalledWith(sessionId, expect.objectContaining({ type: 'user_message' }))
    expect(useUIStore.getState().toasts.at(-1)).toMatchObject({
      type: 'error',
      message: expect.stringContaining('over the 16 MB limit'),
    })
    expect(getComposerText()).toBe('what is wrong here')
    expect(screen.getByRole('img', { name: 'shot-2.png' })).toBeInTheDocument()
    expect(useChatStore.getState().sessions[sessionId]?.messages.map((message) => message.type)).toEqual(['assistant_text'])
  })

  it('requires a permission change before sending a restored lean plan session', () => {
    useSessionStore.setState(state => ({ sessions: state.sessions.map(session => ({ ...session, agentProfile: 'lean' as const, permissionMode: 'plan' })) }))
    render(<ChatInput compact />)
    setComposerText('Fix the calculation', 19)
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    expect(mocks.wsSend).not.toHaveBeenCalledWith(sessionId, expect.objectContaining({ type: 'user_message' }))
    expect(getComposerText()).toBe('Fix the calculation')
    expect(useUIStore.getState().toasts.at(-1)?.message).toContain('Choose another permission mode')
    expect(useSessionStore.getState().sessions[0]?.permissionMode).toBe('plan')
  })

  it('sends an absolute file path as ordinary input in lean mode', async () => {
    useSessionStore.setState(state => ({ sessions: state.sessions.map(session => ({ ...session, agentProfile: 'lean' as const })) }))
    render(<ChatInput compact />)
    setComposerText('/tmp/cart.js fix the total', 26)
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    await waitFor(() => expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, expect.objectContaining({ type: 'user_message' })))
  })

  it('restores the immutable lean badge with lean creation disabled and rejects the typed side-chat shortcut', () => {
    useSettingsStore.setState({ leanModeEnabled: false })
    useSessionStore.setState(state => ({ sessions: state.sessions.map(session => ({ ...session, agentProfile: 'lean' as const })) }))
    render(<ChatInput compact />)
    expect(screen.getByText('Lean')).toHaveAttribute('title', 'Mode is fixed for this conversation. Start a new chat to change it.')
    expect(mocks.listReferences).toHaveBeenCalledWith('/repo', undefined, 'lean')
    expect(screen.queryByRole('button', { name: /^Agent mode:/ })).not.toBeInTheDocument()
    setComposerText('/btw Why this change?', 21)
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    expect(mocks.sideOpen).not.toHaveBeenCalled()
    expect(mocks.wsSend).not.toHaveBeenCalledWith(sessionId, expect.objectContaining({ type: 'user_message' }))
    expect(getComposerText()).toBe('/btw Why this change?')
    expect(useUIStore.getState().toasts.some(toast => toast.message === 'This command is unavailable in lean mode. Start a standard chat to use it.')).toBe(true)
  })

  // The badge used to read "Lean · experimental" next to an info button. On a
  // phone that pair squeezed the model beside it down to a single letter
  // ("e  Low"), and on desktop it pushed the trailing controls onto a second
  // line. The toolbar now carries a short, locked chip, and the "+" menu has
  // the Agent mode row with the explanation; the phone has it in its + sheet.
  it('marks a lean conversation with a locked chip and explains the mode in the + menu', () => {
    useSessionStore.setState(state => ({ sessions: state.sessions.map(session => ({ ...session, agentProfile: 'lean' as const })) }))
    render(<ChatInput compact />)
    expect(screen.queryByText('Lean · experimental')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'About lean mode' })).not.toBeInTheDocument()
    const chip = screen.getByTestId('agent-profile-chip')
    expect(chip).toHaveTextContent('Lean')
    expect(within(chip).queryByRole('button')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Open composer tools' }))
    const row = screen.getByRole('radiogroup', { name: 'Agent mode' })
    expect(within(row).getByRole('radio', { name: 'Lean' })).toBeChecked()
    expect(within(row).getByRole('radio', { name: 'Standard' })).toBeDisabled()
    const detail = screen.getByTestId('agent-profile-detail')
    expect(detail).toHaveTextContent('Mode is fixed for this conversation')
    expect(detail).toHaveTextContent('Unavailable')
  })

  it('shows a standard conversation no mode chip and no mode row', () => {
    render(<ChatInput compact />)
    expect(screen.queryByTestId('agent-profile-chip')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Open composer tools' }))
    expect(screen.queryByRole('radiogroup', { name: 'Agent mode' })).not.toBeInTheDocument()
  })

  it('moves the locked lean badge off the phone toolbar into the + sheet, leaving the model its room', async () => {
    viewportMocks.isMobile = true
    useSessionStore.setState(state => ({ sessions: state.sessions.map(session => ({ ...session, agentProfile: 'lean' as const })) }))
    render(<ChatInput />)
    await waitFor(() => {
      expect(mocks.getGitInfo).toHaveBeenCalledWith(sessionId)
    })
    expect(screen.queryByText('Lean')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'About lean mode' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('agent-profile-control')).not.toBeInTheDocument()
    expect(screen.getByTestId('model-selector-shell')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Open composer tools' }))
    const row = within(screen.getByTestId('mobile-composer-sheet')).getByRole('button', { name: /^Agent mode/ })
    expect(row).toHaveTextContent('Lean · experimental')
    fireEvent.click(row)

    // One sheet at a time, and a locked mode has nothing to choose, only to read.
    const modeSheet = await screen.findByTestId('agent-profile-sheet')
    expect(screen.queryByTestId('mobile-composer-sheet')).not.toBeInTheDocument()
    expect(within(modeSheet).queryByRole('radio')).not.toBeInTheDocument()
    expect(modeSheet).toHaveTextContent('Mode is fixed for this conversation')
    expect(modeSheet).toHaveTextContent('Unavailable')
  })

  // On desktop the run location lives in the bare under-card context strip, so
  // the leading group stays `shrink-0` (protecting "+" from ever colliding with
  // trailing controls in narrow split-pane columns) while the trailing group
  // (`min-w-0 flex-1`) gives up model-name width cleanly without wrapping.
  it.each([false, true])('keeps the desktop toolbar to one row without crushing the leading controls (lean session %s)', (lean) => {
    stubComposerColumnWidth(640)
    if (lean) useSessionStore.setState(state => ({ sessions: state.sessions.map(session => ({ ...session, agentProfile: 'lean' as const })) }))
    render(<ChatInput compact />)
    const toolbar = screen.getByTestId('chat-input-toolbar')
    const leading = screen.getByTestId('chat-input-toolbar-leading')
    const trailing = screen.getByTestId('chat-input-toolbar-trailing')

    expect(toolbar).not.toHaveClass('flex-wrap')
    expect(leading).toHaveClass('shrink-0')
    expect(trailing).toHaveClass('min-w-0', 'flex-1')
    expect(trailing).not.toHaveClass('min-w-max')
    // The model selector is the only flexible item in the row: without
    // `shrink` it cannot yield name width, and the fixed trailing controls
    // overflow left over the leading "+".
    const model = screen.getByTestId('model-selector-shell')
    expect(trailing).toContainElement(model)
    expect(model).toHaveClass('min-w-0', 'shrink')
    expect(model).not.toHaveClass('shrink-0')
    expect(screen.queryByTestId('agent-profile-control')).not.toBeInTheDocument()
    if (lean) expect(leading).toContainElement(screen.getByTestId('agent-profile-chip'))
    // Permission leads the trailing group as a quiet glyph; it is not in the leading one.
    const permission = screen.getByTestId('permission-mode-selector')
    expect(permission).toHaveAttribute('data-trigger', 'quiet')
    // The trigger is at the card's right: its menu opens leftwards, inside the card.
    expect(permission).toHaveAttribute('data-menu-align', 'right')
    expect(trailing.firstElementChild).toContainElement(permission)
    expect(leading).not.toContainElement(permission)
  })

  // A phone keeps the row it always had; its mode lives in the + sheet.
  it.each([
    { label: 'a standard session on a phone', phone: true, lean: false },
    { label: 'a lean session on a phone, whose badge moved to the + sheet', phone: true, lean: true },
  ])('leaves the toolbar as it always was for $label', async ({ phone, lean }) => {
    viewportMocks.isMobile = phone
    if (!phone) stubComposerColumnWidth(640)
    if (lean) useSessionStore.setState(state => ({ sessions: state.sessions.map(session => ({ ...session, agentProfile: 'lean' as const })) }))
    render(<ChatInput compact={!phone} />)
    await waitFor(() => {
      expect(mocks.getGitInfo).toHaveBeenCalledWith(sessionId)
    })
    const toolbar = screen.getByTestId('chat-input-toolbar')
    const trailing = screen.getByTestId('chat-input-toolbar-trailing')
    const model = screen.getByTestId('model-selector-shell')

    expect(phone).toBe(true)
    expect(toolbar).not.toHaveClass('flex-wrap')
    expect(toolbar).toHaveClass('gap-1')
    expect(trailing).toHaveClass('min-w-0', 'flex-1')
    expect(trailing).not.toHaveClass('min-w-max')
    // No slot around the picker: it is a direct child of the trailing group.
    expect(model.parentElement).toBe(trailing)
  })

  it('offers no mode row on a standard phone session', async () => {
    viewportMocks.isMobile = true
    render(<ChatInput />)
    await waitFor(() => {
      expect(mocks.getGitInfo).toHaveBeenCalledWith(sessionId)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Open composer tools' }))
    const sheet = screen.getByTestId('mobile-composer-sheet')
    expect(within(sheet).getByRole('button', { name: /Execution Permissions/ })).toBeInTheDocument()
    expect(within(sheet).queryByRole('button', { name: /^Agent mode/ })).not.toBeInTheDocument()
  })

  describe('lean slash commands', () => {
    const leanUnavailable = 'This command is unavailable in lean mode. Start a standard chat to use it.'
    // `.claude/commands/foo.md` as the server lists it for a lean session: a
    // sourceless command that already passed the lean runtime rule.
    const legacyCommand = { name: 'foo', description: 'Project legacy command', argumentHint: '<topic>', kind: 'command' as const }
    const openLeanSession = (slashCommands: SlashCommandOption[]) => {
      useUIStore.setState({ toasts: [] })
      useSessionStore.setState(state => ({ sessions: state.sessions.map(session => ({ ...session, agentProfile: 'lean' as const })) }))
      useChatStore.setState({ sessions: { [sessionId]: { ...useChatStore.getState().sessions[sessionId]!, slashCommands } } })
    }

    it('offers and sends a legacy custom command the lean session list includes', async () => {
      openLeanSession([legacyCommand])
      // The lean mention list carries the same file as a skill identity.
      mocks.listReferences.mockResolvedValue({ plugins: [], skills: [{ kind: 'skill', id: 'foo', name: 'foo', displayName: 'foo', description: 'Project legacy command', source: 'projectSettings', modelText: 'Use the Skill tool with skill: "foo" for this request.' }] })
      render(<ChatInput compact />)
      setComposerText('/fo', 3)
      expect(await screen.findByRole('option', { name: '/foo' })).toBeInTheDocument()
      setComposerText('/foo bar', 8)
      act(() => fireEvent.keyDown(getComposerElement(), { key: 'Enter' }))
      expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, { type: 'user_message', content: '/foo bar', attachments: [] })
      expect(useUIStore.getState().toasts.map(toast => toast.message)).not.toContain(leanUnavailable)
    })

    it.each(['/agent debug this', '/plan', '/team build it', '/workflow run', '/btw why'])('keeps rejecting %s next to a listed custom command', (text) => {
      openLeanSession([legacyCommand])
      render(<ChatInput compact />)
      setComposerText(text, text.length)
      act(() => fireEvent.keyDown(getComposerElement(), { key: 'Enter' }))
      expect(mocks.wsSend).not.toHaveBeenCalledWith(sessionId, expect.objectContaining({ type: 'user_message' }))
      expect(mocks.sideOpen).not.toHaveBeenCalled()
      expect(getComposerText()).toBe(text)
      expect(useUIStore.getState().toasts.at(-1)?.message).toBe(leanUnavailable)
    })

    it.each([
      ['a listed command of that name', '/btw why', [legacyCommand, { name: 'btw', description: 'Project note command', kind: 'command' as const }]],
      ['uppercase input', '/BTW why', [legacyCommand]],
    ])('keeps /btw unavailable with %s', (_case, text, slashCommands) => {
      // The desktop turns /btw into a side chat before any runtime sees it, and
      // lean offers no side chat — so no list entry can make it available.
      openLeanSession(slashCommands)
      render(<ChatInput compact />)
      setComposerText(text, text.length)
      act(() => fireEvent.keyDown(getComposerElement(), { key: 'Enter' }))
      expect(mocks.sideOpen).not.toHaveBeenCalled()
      expect(mocks.wsSend).not.toHaveBeenCalledWith(sessionId, expect.objectContaining({ type: 'user_message' }))
      expect(useUIStore.getState().toasts.at(-1)?.message).toBe(leanUnavailable)
    })

    it('runs a listed command that shares a desktop built-in name, as the runtime would', () => {
      // A project `review.md` shadows the built-in /review in the CLI loader, and
      // the server listed it for this lean session.
      openLeanSession([{ name: 'review', description: 'Project review command', kind: 'command' }])
      render(<ChatInput compact />)
      setComposerText('/review src', 11)
      act(() => fireEvent.keyDown(getComposerElement(), { key: 'Enter' }))
      expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, { type: 'user_message', content: '/review src', attachments: [] })
    })

    it('keeps lean built-ins and leaves unlisted names to the runtime while the session list is unavailable', async () => {
      // Empty while the request is in flight, and after it failed.
      openLeanSession([])
      render(<ChatInput compact />)
      setComposerText('/co', 3)
      expect(await screen.findByRole('option', { name: '/compact' })).toBeInTheDocument()
      expect(screen.getByRole('option', { name: '/context' })).toBeInTheDocument()
      expect(screen.queryByRole('option', { name: '/config' })).not.toBeInTheDocument()
      setComposerText('/foo bar', 8)
      act(() => fireEvent.keyDown(getComposerElement(), { key: 'Enter' }))
      expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, { type: 'user_message', content: '/foo bar', attachments: [] })
      expect(useUIStore.getState().toasts.map(toast => toast.message)).not.toContain(leanUnavailable)
    })
  })

  it.each(['idle', 'streaming'] as const)('routes /btw immediately while %s without main send or queue', async (chatState) => {
    const initial = useChatStore.getState().sessions[sessionId]!
    useChatStore.setState({ sessions: { [sessionId]: { ...initial, chatState } } })
    const before = useChatStore.getState().sessions[sessionId]?.messages
    render(<ChatInput compact />)
    setComposerText('/btw Why this change?', 21)
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    await waitFor(() => expect(mocks.sideOpen).toHaveBeenCalledTimes(1))
    expect(mocks.sideOpen).toHaveBeenCalledWith(sessionId, { question: 'Why this change?', submit: true })
    expect(useChatStore.getState().sessions[sessionId]?.queuedUserMessages ?? []).toEqual([])
    expect(useChatStore.getState().sessions[sessionId]?.messages).toEqual(before)
    expect(mocks.wsSend).not.toHaveBeenCalledWith(sessionId, expect.objectContaining({ type: 'user_message' }))
    expect(getComposerText()).toBe('')
  })

  it('leaves /btw out of the slash menu until the session has a conversation to fork', async () => {
    useSessionStore.setState(state => ({ sessions: state.sessions.map(session => ({ ...session, messageCount: 0 })) }))
    useChatStore.setState(state => ({ sessions: { [sessionId]: { ...state.sessions[sessionId]!, messages: [] } } }))
    render(<ChatInput />)
    const btwOptions = () => screen.queryAllByRole('option').filter(option => option.textContent?.startsWith('/btw'))
    setComposerText('/bt', 3)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    expect(btwOptions()).toEqual([])

    act(() => useChatStore.setState(state => ({ sessions: { [sessionId]: { ...state.sessions[sessionId]!, messages: [{ id: 'first', type: 'user_text', content: 'hi', timestamp: 1 }] } } })))
    setComposerText('', 0)
    setComposerText('/bt', 3)
    await waitFor(() => expect(btwOptions()).toHaveLength(1))
  })

  it('opens an empty full side chat with /btw without sending a main message', async () => {
    render(<ChatInput compact />)
    setComposerText('/btw', 4)
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    await waitFor(() => expect(mocks.sideOpen).toHaveBeenCalledWith(sessionId, { question: undefined, submit: true }))
    expect(useChatStore.getState().sessions[sessionId]?.queuedUserMessages ?? []).toEqual([])
  })

  it('queues prompts submitted while a turn is running until the user guides them', async () => {
    useChatStore.setState({
      sessions: {
        [sessionId]: {
          messages: [{ id: 'assistant-stream', type: 'assistant_text', content: 'working', timestamp: 1 }],
          chatState: 'streaming',
          connectionState: 'connected',
          streamingText: 'still answering',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 12,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })

    render(<ChatInput compact />)

    setComposerText('please adjust the current direction', 35)
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })

    expect(mocks.wsSend).not.toHaveBeenCalledWith(sessionId, expect.objectContaining({
      type: 'user_message',
    }))
    expect(getComposerText()).toBe('')
    expect(screen.getByTestId('pending-user-message')).toHaveTextContent('please adjust the current direction')

    fireEvent.click(screen.getByRole('button', { name: /Guide now/i }))

    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
      type: 'user_message',
      content: 'please adjust the current direction',
      attachments: [],
    })
    expect(screen.queryByTestId('pending-user-message')).not.toBeInTheDocument()
    expect(useChatStore.getState().sessions[sessionId]?.messages).toMatchObject([
      { type: 'assistant_text', content: 'workingstill answering' },
      { type: 'user_text', content: 'please adjust the current direction' },
    ])

    act(() => {
      useChatStore.getState().handleServerMessage(sessionId, {
        type: 'tool_result',
        toolUseId: 'tool-1',
        content: 'tool finished',
        isError: false,
      })
      useChatStore.getState().handleServerMessage(sessionId, {
        type: 'user_message_replay',
        content: 'please adjust the current direction',
      })
    })

    const guidedMessages = useChatStore.getState().sessions[sessionId]?.messages
      .filter((message) => message.type === 'user_text' && message.content === 'please adjust the current direction')
    expect(guidedMessages).toHaveLength(1)
  })

  it('guides a queued message with the current draft instead of sending stale queued text', async () => {
    useChatStore.setState({
      sessions: {
        [sessionId]: {
          messages: [{ id: 'assistant-stream', type: 'assistant_text', content: 'working', timestamp: 1 }],
          chatState: 'streaming',
          connectionState: 'connected',
          streamingText: 'still answering',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 12,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })

    render(<ChatInput compact />)

    setComposerText('queued original', 14)
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    expect(screen.getByTestId('pending-user-message')).toHaveTextContent('queued original')

    setComposerText('replacement draft', 17)
    act(() => {
      useChatStore.getState().setComposerDraft(sessionId, { input: 'replacement draft', attachments: [] })
    })

    const guideButton = screen.getByRole('button', { name: /Guide now/i })
    expect(guideButton).toHaveAttribute('aria-label', 'Guide now (replaces queued message with draft)')
    expect(guideButton).toHaveAttribute('title', 'Guide now (replaces queued message with draft)')

    fireEvent.click(guideButton)

    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
      type: 'user_message',
      content: 'replacement draft',
      attachments: [],
    })
    expect(mocks.wsSend).not.toHaveBeenCalledWith(sessionId, expect.objectContaining({ content: 'queued original' }))
    expect(getComposerText()).toBe('')
    expect(useChatStore.getState().sessions[sessionId]?.composerDraft).toBeNull()
    expect(screen.queryByTestId('pending-user-message')).not.toBeInTheDocument()
  })

  it('preserves @file mentions when guiding a queued message with a draft', async () => {
    mocks.search.mockResolvedValue({
      currentPath: '/repo',
      parentPath: null,
      query: 'README',
      entries: [{ name: 'README.md', path: '/repo/README.md', relativePath: 'README.md', isDirectory: false }],
    })
    useChatStore.setState({
      sessions: {
        [sessionId]: {
          ...useChatStore.getState().sessions[sessionId]!,
          messages: [{ id: 'assistant-stream', type: 'assistant_text', content: 'working', timestamp: 1 }],
          chatState: 'streaming',
          connectionState: 'connected',
          streamingText: 'still answering',
        },
      },
    })

    render(<ChatInput compact />)

    setComposerText('queued original', 15)
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    expect(screen.getByTestId('pending-user-message')).toHaveTextContent('queued original')

    setComposerText('Please review ', 14)
    fireEvent.click(screen.getByLabelText('Open composer tools'))
    fireEvent.change(screen.getByRole('combobox', { name: 'Search skills, connectors, files…' }), { target: { value: 'README' } })
    fireEvent.click(await screen.findByRole('option', { name: 'README.md' }))
    await waitFor(() => {
      expect(document.querySelector('.composer-mention')).toHaveAttribute('data-mention-path', '/repo/README.md')
    })

    const guideButton = screen.getByRole('button', { name: /Guide now/i })
    expect(guideButton).toHaveAttribute('aria-label', 'Guide now (replaces queued message with draft)')
    expect(guideButton).toHaveAttribute('title', 'Guide now (replaces queued message with draft)')
    fireEvent.click(guideButton)

    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
      type: 'user_message',
      content: 'Please review @"/repo/README.md"',
      attachments: [],
    })
    expect(getComposerText()).toBe('')
    expect(document.querySelector('.composer-mention')).not.toBeInTheDocument()
    expect(useChatStore.getState().sessions[sessionId]?.composerDraft).toBeNull()
  })

  it('forwards composer attachments and workspace references and clears all draft state when guiding', () => {
    useChatStore.setState({
      sessions: {
        [sessionId]: {
          ...useChatStore.getState().sessions[sessionId]!,
          messages: [{ id: 'assistant-stream', type: 'assistant_text', content: 'working', timestamp: 1 }],
          chatState: 'streaming',
          connectionState: 'connected',
          streamingText: 'still answering',
          queuedUserMessages: [{
            id: 'queued-1',
            content: 'queued original',
            displayContent: 'queued original',
            attachments: [{ type: 'file', name: 'stale.txt', path: '/repo/stale.txt' }],
            createdAt: 1,
          }],
          composerDraft: {
            input: '',
            attachments: [{
              id: 'att-1',
              type: 'file',
              name: 'notes.txt',
              path: '/repo/notes.txt',
              mimeType: 'text/plain',
              data: 'note-data',
            }],
          },
        },
      },
    })
    act(() => {
      useWorkspaceChatContextStore.getState().addReference(sessionId, {
        kind: 'code-comment',
        path: 'src/a.ts',
        absolutePath: '/repo/src/a.ts',
        name: 'a.ts',
        lineStart: 11,
        lineEnd: 12,
        diffSide: 'new',
        hunkId: 'hunk-1',
        note: 'Use a shared helper',
        quote: 'const result = buildResult()',
      })
    })

    render(<ChatInput compact />)

    const guideButton = screen.getByRole('button', { name: /Guide now/i })
    expect(guideButton).toHaveAttribute('aria-label', 'Guide now (replaces queued message with draft)')
    expect(guideButton).toHaveAttribute('title', 'Guide now (replaces queued message with draft)')

    fireEvent.click(guideButton)

    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
      type: 'user_message',
      content: expect.stringContaining('src/a.ts'),
      attachments: [
        expect.objectContaining({ type: 'file', name: 'notes.txt', path: '/repo/notes.txt', data: 'note-data' }),
        expect.objectContaining({ type: 'file', name: 'a.ts', path: '/repo/src/a.ts', lineStart: 11, lineEnd: 12 }),
      ],
    })
    expect(mocks.wsSend).not.toHaveBeenCalledWith(sessionId, expect.objectContaining({
      attachments: expect.arrayContaining([expect.objectContaining({ name: 'stale.txt' })]),
    }))
    expect(useWorkspaceChatContextStore.getState().referencesBySession[sessionId]).toEqual([])
    expect(useChatStore.getState().sessions[sessionId]?.composerDraft).toBeNull()
    expect(screen.queryByTestId('diff-comment-card')).not.toBeInTheDocument()
    expect(screen.queryByTestId('composer-attachment-tray')).not.toBeInTheDocument()
  })

  it('rejects an oversized draft before mutating the queued message or clearing the composer', () => {
    useUIStore.setState({ toasts: [] })
    useChatStore.setState({
      sessions: {
        [sessionId]: {
          ...useChatStore.getState().sessions[sessionId]!,
          messages: [{ id: 'assistant-stream', type: 'assistant_text', content: 'working', timestamp: 1 }],
          chatState: 'streaming',
          connectionState: 'connected',
          streamingText: 'still answering',
          queuedUserMessages: [{
            id: 'queued-1',
            content: 'queued original',
            displayContent: 'queued original',
            attachments: [],
            createdAt: 1,
          }],
          composerDraft: {
            input: 'huge draft',
            attachments: [{
              id: 'att-huge',
              type: 'image',
              name: 'huge.png',
              mimeType: 'image/png',
              data: `data:image/png;base64,${'A'.repeat(16 * 1024 * 1024 + 1)}`,
            }],
          },
        },
      },
    })

    render(<ChatInput compact />)

    const guideButton = screen.getByRole('button', { name: /Guide now/i })
    fireEvent.click(guideButton)

    expect(mocks.wsSend).not.toHaveBeenCalled()
    expect(useUIStore.getState().toasts).toContainEqual(expect.objectContaining({ type: 'error' }))
    expect(screen.getByTestId('pending-user-message')).toHaveTextContent('queued original')
    expect(getComposerText()).toBe('huge draft')
    expect(useChatStore.getState().sessions[sessionId]?.queuedUserMessages?.[0]?.displayContent).toBe('queued original')
    expect(useChatStore.getState().sessions[sessionId]?.composerDraft).toMatchObject({
      input: 'huge draft',
      attachments: [expect.objectContaining({ name: 'huge.png' })],
    })
  })

  it('updates both aria-label and title on the Guide button across empty, whitespace, and non-empty drafts', () => {
    useChatStore.setState({
      sessions: {
        [sessionId]: {
          ...useChatStore.getState().sessions[sessionId]!,
          messages: [{ id: 'assistant-stream', type: 'assistant_text', content: 'working', timestamp: 1 }],
          chatState: 'streaming',
          connectionState: 'connected',
          streamingText: 'still answering',
          queuedUserMessages: [{
            id: 'queued-1',
            content: 'queued original',
            displayContent: 'queued original',
            attachments: [],
            createdAt: 1,
          }],
        },
      },
    })

    render(<ChatInput compact />)

    const guideButton = screen.getByRole('button', { name: /Guide now/i })
    expect(guideButton).toHaveAttribute('aria-label', 'Guide now')
    expect(guideButton).toHaveAttribute('title', 'Guide now')

    setComposerText('   ', 3)
    expect(guideButton).toHaveAttribute('aria-label', 'Guide now')
    expect(guideButton).toHaveAttribute('title', 'Guide now')

    setComposerText('new direction', 13)
    expect(guideButton).toHaveAttribute('aria-label', 'Guide now (replaces queued message with draft)')
    expect(guideButton).toHaveAttribute('title', 'Guide now (replaces queued message with draft)')

    setComposerText('', 0)
    expect(guideButton).toHaveAttribute('aria-label', 'Guide now')
    expect(guideButton).toHaveAttribute('title', 'Guide now')
  })

  describe('while a question is waiting for an answer', () => {
    /**
     * The model is blocked inside the AskUserQuestion tool call, so nothing typed
     * here can reach it until the question resolves. Letting the composer take a
     * message anyway reads as "I already replied" and is how questions get
     * abandoned — the card is the only way forward.
     */
    const setQuestionPending = (pending: boolean) => {
      act(() => {
        useChatStore.setState((state) => ({
          sessions: {
            ...state.sessions,
            [sessionId]: {
              ...state.sessions[sessionId]!,
              chatState: pending ? 'permission_pending' : 'idle',
              pendingPermission: pending
                ? {
                    requestId: 'ask-1',
                    toolName: 'AskUserQuestion',
                    toolUseId: 'question-1',
                    input: {},
                  }
                : null,
            },
          },
        }))
      })
    }

    // The assertion is made without dispatching any transaction: `editable` is
    // only re-read when ProseMirror updates the view, so a disabled flip with no
    // document change used to leave the editor typing-editable.
    it('locks the composer and explains why', () => {
      setQuestionPending(true)

      render(<ChatInput compact />)

      expect(getComposerElement()).toHaveAttribute('contenteditable', 'false')
      expect(getComposerElement()).toHaveAttribute(
        'data-placeholder',
        'Answer the question above first — Claude is waiting on it.',
      )
    })

    it('drops a submit instead of queueing it behind the question', () => {
      setQuestionPending(true)

      render(<ChatInput compact />)

      setComposerText('never mind, do it the other way', 32)
      fireEvent.keyDown(getComposerElement(), { key: 'Enter' })

      expect(mocks.wsSend).not.toHaveBeenCalledWith(sessionId, expect.objectContaining({
        type: 'user_message',
      }))
      expect(useChatStore.getState().sessions[sessionId]?.queuedUserMessages ?? []).toEqual([])
      expect(screen.queryByTestId('pending-user-message')).not.toBeInTheDocument()
    })

    it('blocks "Guide now" until the question is gone', () => {
      setQuestionPending(true)
      useChatStore.getState().queueUserMessage(sessionId, {
        content: 'queued while the question was up',
        displayContent: 'queued while the question was up',
      })

      render(<ChatInput compact />)

      expect(screen.getByRole('button', { name: /Guide now/i })).toHaveProperty('disabled', true)

      setQuestionPending(false)

      expect(screen.getByRole('button', { name: /Guide now/i })).toHaveProperty('disabled', false)
    })

    it('unlocks once the question is answered or stopped', () => {
      setQuestionPending(true)

      render(<ChatInput compact />)

      expect(getComposerElement()).toHaveAttribute('contenteditable', 'false')

      setQuestionPending(false)

      expect(getComposerElement()).toHaveAttribute('contenteditable', 'true')
      expect(getComposerElement()).toHaveAttribute(
        'data-placeholder',
        'Ask Claude to edit, debug or explain...',
      )
    })
  })

  it('edits and deletes queued prompts without sending them', async () => {
    useChatStore.setState({
      sessions: {
        [sessionId]: {
          messages: [{ id: 'assistant-stream', type: 'assistant_text', content: 'working', timestamp: 1 }],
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
          elapsedSeconds: 12,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })

    render(<ChatInput compact />)

    setComposerText('first queued draft', 18)
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })

    fireEvent.click(screen.getByRole('button', { name: /Edit queued message/i }))
    const editInput = screen.getByLabelText('Queued message text')
    fireEvent.change(editInput, {
      target: { value: 'edited queued draft' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(screen.getByTestId('pending-user-message')).toHaveTextContent('edited queued draft')

    fireEvent.click(screen.getByRole('button', { name: /Delete queued message/i }))

    expect(screen.queryByTestId('pending-user-message')).not.toBeInTheDocument()
    expect(mocks.wsSend).not.toHaveBeenCalledWith(sessionId, expect.objectContaining({
      type: 'user_message',
    }))
  })

  it('sends a queued prompt as the next tail message when the running turn completes', async () => {
    useChatStore.setState({
      sessions: {
        [sessionId]: {
          messages: [{ id: 'assistant-stream', type: 'assistant_text', content: 'working', timestamp: 1 }],
          chatState: 'streaming',
          connectionState: 'connected',
          streamingText: 'done now',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 12,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })

    render(<ChatInput compact />)

    setComposerText('continue after completion', 25)
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })

    expect(screen.getByTestId('pending-user-message')).toHaveTextContent('continue after completion')
    expect(mocks.wsSend).not.toHaveBeenCalledWith(sessionId, expect.objectContaining({
      type: 'user_message',
    }))

    act(() => {
      useChatStore.getState().handleServerMessage(sessionId, {
        type: 'message_complete',
        usage: { input_tokens: 1, output_tokens: 2 },
      })
    })

    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
      type: 'user_message',
      content: 'continue after completion',
      attachments: [],
    })
    expect(useChatStore.getState().sessions[sessionId]?.messages).toMatchObject([
      { type: 'assistant_text', content: 'workingdone now' },
      { type: 'user_text', content: 'continue after completion' },
    ])
  })

  it('shows branch and worktree launch controls for an empty active Git session', async () => {
    useSessionStore.setState({
      sessions: [{
        id: sessionId,
        title: 'Project',
        createdAt: '2026-05-01T00:00:00.000Z',
        modifiedAt: '2026-05-01T00:00:00.000Z',
        messageCount: 0,
        projectPath: '/repo',
        workDir: '/repo',
        workDirExists: true,
      }],
      activeSessionId: sessionId,
    })
    useChatStore.setState({
      sessions: {
        [sessionId]: {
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

    render(<ChatInput variant="hero" />)

    const panel = screen.getByTestId('chat-input-panel')
    // Floating frosted-glass composer shell: `.composer-glass` + `--radius-2xl`.
    expect(panel).toHaveClass('rounded-[var(--radius-2xl)]', 'composer-glass')
    expect(panel).not.toHaveClass('rounded-b-none')

    // Repository launch pill lives in the bare under-card strip cleanly below
    // the rounded composer card without overlapping its bottom corners.
    const strip = screen.getByTestId('composer-context-strip')
    expect(strip).toHaveClass('pt-2')
    expect(strip).not.toHaveClass('surface-glass')
    expect(strip).not.toHaveClass('composer-seam-below', '-mt-4')
    const pill = await screen.findByRole('button', { name: 'Location: repo / main' })
    expect(strip).toContainElement(pill)
    expect(panel).not.toContainElement(pill)
    expect(pill).toHaveClass('h-7')
    expect(screen.queryByText('Select a project...')).not.toBeInTheDocument()

    await openLocationMenu()
    const menu = await screen.findByRole('menu', { name: 'Location' })
    expect(within(menu).getByRole('menuitem', { name: /Branch/ })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitemradio', { name: /Current worktree/ })).toHaveAttribute('aria-checked', 'true')
    expect(within(menu).getByRole('menuitemradio', { name: /Isolated worktree/ })).toBeInTheDocument()
  })

  it('omits the under-card context strip once the session has messages, leaving shell bottom padding', async () => {
    // beforeEach seeds one message, so this is a live session, not a draft.
    render(<ChatInput variant="default" />)

    expect(screen.queryByTestId('composer-context-strip')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Location/ })).not.toBeInTheDocument()
    expect(screen.getByTestId('chat-input-shell')).toHaveClass('pb-5')
  })

  it('keeps compact shell bottom padding when the under-card context strip is omitted', () => {
    render(<ChatInput compact />)

    expect(screen.queryByTestId('composer-context-strip')).not.toBeInTheDocument()
    expect(screen.getByTestId('chat-input-shell')).toHaveClass('pb-4')
  })

  it('refreshes session git info on window focus, visibility return, and focus returning from the terminal', async () => {
    let currentBranch = 'master'
    mocks.getGitInfo.mockImplementation(async () => ({
      branch: currentBranch,
      repoName: 'repo',
      workDir: '/repo',
      changedFiles: 0,
      worktree: null,
    }))

    const { rerender } = render(
      <div>
        <button data-testid="prior-tab-button" type="button">Tab</button>
        <textarea data-testid="docked-terminal-input" aria-label="Terminal" />
        <ChatInput visible />
      </div>,
    )

    await waitFor(() => expect(mocks.getGitInfo).toHaveBeenCalledTimes(1))
    // Programmatic mount auto-focus does not trigger a back-to-back duplicate /git-info fetch.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(mocks.getGitInfo).toHaveBeenCalledTimes(1)

    currentBranch = 'dev_xxxx'
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => {
      expect(mocks.getGitInfo).toHaveBeenCalledTimes(2)
    })

    // Switching branches in the docked bottom terminal and focusing back into the composer refreshes shared git info.
    const terminalInput = screen.getByTestId('docked-terminal-input')
    fireEvent.focus(terminalInput)
    currentBranch = 'feat/from-terminal'
    fireEvent.focus(getComposerElement(), { relatedTarget: terminalInput })
    await waitFor(() => {
      expect(mocks.getGitInfo).toHaveBeenCalledTimes(3)
    })

    // Returning from a hidden state (e.g. Trajectory view) also refreshes live git info once.
    rerender(
      <div>
        <button data-testid="prior-tab-button" type="button">Tab</button>
        <textarea data-testid="docked-terminal-input" aria-label="Terminal" />
        <ChatInput visible={false} />
      </div>,
    )
    screen.getByTestId('prior-tab-button').focus()
    currentBranch = 'hotfix/after-trajectory'
    const callsBeforeVisibleReturn = mocks.getGitInfo.mock.calls.length
    rerender(
      <div>
        <button data-testid="prior-tab-button" type="button">Tab</button>
        <textarea data-testid="docked-terminal-input" aria-label="Terminal" />
        <ChatInput visible />
      </div>,
    )
    await waitFor(() => {
      expect(mocks.getGitInfo).toHaveBeenCalledTimes(callsBeforeVisibleReturn + 1)
    })
  })

  it('uses compact permission controls when the composer column is narrow', () => {
    stubComposerColumnWidth(360)

    render(<ChatInput compact />)

    expect(screen.queryByTestId('composer-context-strip')).not.toBeInTheDocument()
    expect(screen.getByTestId('permission-mode-selector')).toHaveAttribute('data-compact', 'true')
  })

  // The bug this replaces: `compact` is wired to "is the workspace panel open",
  // so opening the panel shrank the permission mode to a bare icon even on a
  // column with room to spare — the panel is resizable and the window is not
  // fixed, so its open state says nothing about the width the composer got.
  it('keeps the labelled permission pill when a workspace panel leaves the column wide', () => {
    stubComposerColumnWidth(580)

    render(<ChatInput compact />)

    expect(screen.queryByTestId('composer-context-strip')).not.toBeInTheDocument()
    expect(screen.getByTestId('permission-mode-selector')).toHaveAttribute('data-compact', 'false')
  })

  // The run button's word is the cheaper thing to drop — the icon keeps its
  // `aria-label` and tooltip, while dropping the location costs a whole line
  // and the directory the turn runs in. So the label goes first, at a width
  // where keeping both would squeeze the location down to its ellipsis.
  it('keeps the same circle when it turns into the stop button mid-turn', async () => {
    // Send and stop are one control that swaps role, so the shape has to
    // survive the swap — a round send that becomes a pill on stop would move
    // the whole toolbar every time a turn starts. Only the fill and the glyph
    // change.
    stubComposerColumnWidth(700)

    render(<ChatInput compact />)

    const send = screen.getByRole('button', { name: 'Run' })
    expect(send).toHaveClass('rounded-[var(--radius-key)]', 'h-9', 'w-9', 'v6c-send-btn')
    // Terracotta is the send key's alone.
    expect(send).toHaveClass('bg-[var(--color-brand)]')
    expect(send.querySelector('[data-icon="send"]')).toBeInTheDocument()

    await act(async () => {
      useChatStore.setState({
        sessions: {
          ...useChatStore.getState().sessions,
          [sessionId]: { ...useChatStore.getState().sessions[sessionId]!, chatState: 'streaming' },
        },
      })
    })

    const stop = screen.getByRole('button', { name: 'Stop' })
    expect(stop).toHaveClass('rounded-[var(--radius-key)]', 'h-9', 'w-9')
    // Mid-turn the same circle turns ink with a filled square — a running turn
    // must not read as the error-red danger button.
    expect(stop).toHaveClass('bg-[var(--color-btn-primary-bg)]')
    expect(stop).not.toHaveClass('bg-[var(--color-error)]')
    expect(stop.querySelector('[data-icon="stop"]')).toBeInTheDocument()
    expect(stop).not.toBeDisabled()
  })

  it.each(['local_agent', 'remote_agent'])('switches between Stop and Run in place for an idle session with a running %s', (taskType) => {
    useChatStore.setState({
      sessions: {
        ...useChatStore.getState().sessions,
        [sessionId]: {
          ...useChatStore.getState().sessions[sessionId]!,
          chatState: 'idle',
          backgroundAgentTasks: {
            agent: {
              taskId: 'agent',
              taskType,
              status: 'running',
              startedAt: 1,
              updatedAt: 1,
            },
          },
        },
      },
    })

    render(<ChatInput compact />)

    // Empty draft while a background agent runs: single Stop key (no second button beside it).
    const stop = screen.getByRole('button', { name: 'Stop' })
    expect(stop).not.toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Run' })).not.toBeInTheDocument()

    fireEvent.click(stop)
    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, { type: 'stop_generation' })

    // Typing swaps the single key to Run instead of showing both Stop and Run side by side.
    setComposerText('continue while the agent runs', 29)

    const run = screen.getByRole('button', { name: 'Run' })
    expect(run).not.toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()

    fireEvent.click(run)

    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
      type: 'user_message',
      content: 'continue while the agent runs',
      attachments: [],
    })
  })

  it.each(['launching', 'running'] as const)('offers Stop for an approved %s team with an idle lead and no background-agent notification', state => {
    const plan: TeamPlanRecord = {
      schemaVersion: 1, planId: 'approved-plan', sessionId, teamName: 'approved-team',
      incarnationId: 'incarnation', revision: 2, state, workDir: '/repo', createdAt: 1, updatedAt: 2,
      leaderRuntime: { providerId: 'fake-provider', modelId: 'fake-model' }, members: [], tasks: [],
    }
    const entry = { plan, loading: false, busy: false, error: null, conflict: false }
    // Team process workers do not create local_agent/remote_agent notifications.
    expect(useChatStore.getState().sessions[sessionId]!.chatState).toBe('idle')
    expect(useChatStore.getState().sessions[sessionId]!.backgroundAgentTasks ?? {}).toEqual({})
    useTeamPlanStore.setState({ bySession: { other: { ...entry, plan: { ...plan, sessionId: 'other' } } } })
    render(<ChatInput compact />)
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()

    act(() => { useTeamPlanStore.setState({ bySession: { [sessionId]: entry } }) })
    expect(screen.queryByRole('button', { name: 'Run' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, { type: 'stop_generation' })

    act(() => { useTeamPlanStore.setState({ bySession: { [sessionId]: { ...entry, plan: { ...plan, state: 'interrupted' } } } }) })
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Run' })).toBeInTheDocument()
  })

  it('stops offering Stop once Stop has paused every member of a running team', () => {
    const plan: TeamPlanRecord = {
      schemaVersion: 1, planId: 'approved-plan', sessionId, teamName: 'approved-team',
      incarnationId: 'incarnation', revision: 2, state: 'running', workDir: '/repo', createdAt: 1, updatedAt: 2,
      leaderRuntime: { providerId: 'fake-provider', modelId: 'fake-model' }, members: [], tasks: [],
    }
    useTeamPlanStore.setState({ bySession: { [sessionId]: { plan, loading: false, busy: false, error: null, conflict: false } } })
    const showTeam = (readerActivity: TeamMember['activity']) => {
      const team: TeamDetail = {
        name: 'approved-team',
        leadAgentId: 'team-lead@approved-team',
        leadSessionId: sessionId,
        members: [
          // The lead's own row never says whether the team still runs.
          { agentId: 'team-lead@approved-team', name: 'team-lead', role: 'team-lead', status: 'idle' },
          { agentId: 'reader@approved-team', name: 'reader', role: 'reader', status: 'idle', activity: readerActivity },
          { agentId: 'writer@approved-team', name: 'writer', role: 'writer', status: 'completed', activity: 'exited' },
        ],
      }
      useTeamStore.setState({
        workbenchesBySession: {
          [sessionId]: { teamName: team.name, loading: false, error: null, snapshots: [{ version: '1', generatedAt: '', team, tasks: [], messages: [] }] },
        },
      })
    }
    act(() => showTeam('active'))
    render(<ChatInput compact />)
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument()

    // The plan stays running while paused, so only the members tell that
    // nothing is left to stop; a Stop button here invites endless clicking.
    act(() => showTeam('stopped'))
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()

    act(() => showTeam('idle'))
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument()
  })

  it.each(['local_bash', 'dream'])('does not turn Run into Stop for a running %s task', (taskType) => {
    useChatStore.setState({
      sessions: {
        ...useChatStore.getState().sessions,
        [sessionId]: {
          ...useChatStore.getState().sessions[sessionId]!,
          chatState: 'idle',
          backgroundAgentTasks: {
            task: {
              taskId: 'task',
              taskType,
              status: 'running',
              startedAt: 1,
              updatedAt: 1,
            },
          },
        },
      },
    })

    render(<ChatInput compact />)

    expect(screen.getByRole('button', { name: 'Run' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()
  })

  it('keeps the send button a fixed circle as the column narrows', () => {
    const column = stubComposerColumnWidth(700)

    render(<ChatInput compact />)

    const wide = screen.getByRole('button', { name: 'Run' })
    expect(wide).not.toHaveTextContent('Run')
    expect(wide).toHaveClass('rounded-[var(--radius-key)]', 'h-9', 'w-9', 'v6c-send-btn')

    column.resizeTo(580)

    const narrow = screen.getByRole('button', { name: 'Run' })
    expect(narrow).not.toHaveTextContent('Run')
    expect(narrow).toHaveClass('rounded-[var(--radius-key)]', 'h-9', 'w-9', 'v6c-send-btn')
  })

  it('switches toolbar controls to compact density as the column is dragged narrow', () => {
    const column = stubComposerColumnWidth(580)

    render(<ChatInput compact />)

    expect(screen.getByTestId('permission-mode-selector')).toHaveAttribute('data-compact', 'false')

    column.resizeTo(360)

    expect(screen.getByTestId('permission-mode-selector')).toHaveAttribute('data-compact', 'true')

    column.resizeTo(580)

    expect(screen.getByTestId('permission-mode-selector')).toHaveAttribute('data-compact', 'false')
  })

  // The card has one geometry at every width: the old narrow-layout band
  // (`-mx-3` cancelling a `p-3` panel) is gone with the divider it drew, so a
  // wide column beside a panel and a full-width column render the same card.
  it('keeps one card geometry when a wide column sits beside a panel', () => {
    stubComposerColumnWidth(580)

    render(<ChatInput compact />)

    expect(screen.getByTestId('chat-input-panel')).toHaveClass('p-2')
    expect(screen.getByTestId('chat-input-toolbar')).toHaveClass('pt-1.5')
    expect(screen.getByTestId('chat-input-toolbar').className).not.toMatch(/-m[xy]-\d/)
  })

  it('uses the persisted message count to omit draft launch controls while reopened session history loads', async () => {
    useSessionStore.setState({
      sessions: [{
        id: sessionId,
        title: 'Project',
        createdAt: '2026-05-01T00:00:00.000Z',
        modifiedAt: '2026-05-01T00:00:00.000Z',
        messageCount: 2,
        projectPath: '/repo',
        workDir: '/repo',
        workDirExists: true,
      }],
      activeSessionId: sessionId,
    })
    useChatStore.setState({
      sessions: {
        [sessionId]: {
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

    render(<ChatInput variant="hero" />)

    expect(screen.queryByTestId('composer-context-strip')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Select branch:/ })).not.toBeInTheDocument()
    expect(screen.queryByText('Current worktree')).not.toBeInTheDocument()
  })

  it('starts an empty active session on the selected branch without an isolated worktree', async () => {
    let resolveCreate!: (value: { sessionId: string; workDir: string }) => void
    mocks.create.mockReturnValueOnce(new Promise((resolve) => {
      resolveCreate = resolve
    }))
    useSessionStore.setState({
      sessions: [{
        id: sessionId,
        title: 'Project',
        createdAt: '2026-05-01T00:00:00.000Z',
        modifiedAt: '2026-05-01T00:00:00.000Z',
        messageCount: 0,
        projectPath: '/repo',
        workDir: '/repo',
        workDirExists: true,
      }],
      activeSessionId: sessionId,
    })
    useChatStore.setState({
      sessions: {
        [sessionId]: {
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

    render(<ChatInput variant="hero" />)

    await openBranchList()
    fireEvent.click(await screen.findByRole('option', { name: /feature\/a/ }))
    setComposerText('run on feature branch', 21)
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })

    await waitFor(() => {
      expect(mocks.create).toHaveBeenCalledWith({
        workDir: '/repo',
        repository: { branch: 'feature/a', worktree: false },
      })
    })

    // Session creation can take seconds. The click must cross the store
    // boundary immediately so the transcript can replace its empty hero with
    // a live placeholder before the new session id exists.
    expect(useChatStore.getState().sessions[sessionId]?.isPreparingTurn).toBe(true)

    resolveCreate({ sessionId: 'created-direct', workDir: '/repo' })

    await waitFor(() => {
      expect(mocks.wsSend).toHaveBeenCalledWith('created-direct', {
        type: 'user_message',
        content: 'run on feature branch',
        attachments: [],
      })
    })
    expect(useChatStore.getState().sessions['created-direct']?.isPreparingTurn).toBe(false)
    expect(mocks.delete).toHaveBeenCalledWith(sessionId)
  })

  it('launches on a branch created from the picker instead of falling back to the current branch', async () => {
    const headCommit = 'a'.repeat(40)
    const initialContext = {
      ...okRepositoryContext(),
      headCommit,
      dirty: true,
      branches: okRepositoryContext().branches.map((branch) => ({ ...branch, commit: headCommit })),
    }
    const createdContext = {
      ...initialContext,
      branches: [
        ...initialContext.branches,
        {
          name: 'qa/launch-picker',
          current: false,
          local: true,
          remote: false,
          checkedOut: false,
          commit: headCommit,
        },
      ],
    }
    mocks.getRepositoryContext.mockResolvedValue(initialContext)
    mocks.createRepositoryBranch.mockImplementation(() => new Promise((resolve) => {
      window.setTimeout(() => resolve({
        branch: 'qa/launch-picker',
        baseRef: 'main',
        context: createdContext,
      }), 0)
    }))
    mocks.create.mockResolvedValueOnce({ sessionId: 'created-picker-branch', workDir: '/repo' })
    useSessionStore.setState({
      sessions: [{
        id: sessionId,
        title: 'Project',
        createdAt: '2026-05-01T00:00:00.000Z',
        modifiedAt: '2026-05-01T00:00:00.000Z',
        messageCount: 0,
        projectPath: '/repo',
        workDir: '/repo',
        workDirExists: true,
      }],
      activeSessionId: sessionId,
    })
    useChatStore.setState({
      sessions: {
        [sessionId]: {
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

    render(
      <StrictMode>
        <ChatInput variant="hero" />
      </StrictMode>,
    )

    await openBranchList()
    fireEvent.click(screen.getByRole('button', { name: 'Create branch…' }))
    fireEvent.change(await screen.findByLabelText('Branch name'), {
      target: { value: 'qa/launch-picker' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))

    expect(await screen.findByRole('button', { name: 'Location: repo / qa/launch-picker' }))
      .toBeInTheDocument()
    expect(useChatStore.getState().sessions[sessionId]?.repositoryLaunchDraft?.branch)
      .toBe('qa/launch-picker')
    expect(screen.queryByRole('status', { name: /Uncommitted changes/ })).not.toBeInTheDocument()

    setComposerText('show the current branch', 23)
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })

    await waitFor(() => {
      expect(mocks.create).toHaveBeenCalledWith({
        workDir: '/repo',
        repository: { branch: 'qa/launch-picker', worktree: false },
      })
    })
    expect(mocks.wsSend).toHaveBeenCalledWith('created-picker-branch', {
      type: 'user_message',
      content: 'show the current branch',
      attachments: [],
    })
  })

  // Regression: completing the launch target moves focus into the composer.
  // It must also place the caret after the existing draft, or "ready to type"
  // would drop the user into the middle of what they had written.
  it('focuses the composer with the caret at the end after a worktree choice', async () => {
    useSessionStore.setState({
      sessions: [{
        id: sessionId,
        title: 'Project',
        createdAt: '2026-05-01T00:00:00.000Z',
        modifiedAt: '2026-05-01T00:00:00.000Z',
        messageCount: 0,
        projectPath: '/repo',
        workDir: '/repo',
        workDirExists: true,
      }],
      activeSessionId: sessionId,
    })
    useChatStore.setState({
      sessions: {
        [sessionId]: {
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
    render(<ChatInput variant="hero" />)

    setComposerText('existing draft', 4)
    await openLocationMenu()
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /Current worktree/ }))

    await waitFor(() => {
      expect(document.activeElement).toBe(getComposerElement())
    })
    expect(getComposerText()).toBe('existing draft')
    // The caret sits after the last character, not at offset 4 where it was
    // before the launch choice. A ProseMirror document's last valid position
    // is one short of `content.size`.
    expect(getComposerView().state.selection.from).toBe(getComposerView().state.doc.content.size - 1)
  })

  it('preserves explicit permission mode when replacing an empty session for branch launch', async () => {
    mocks.create.mockResolvedValueOnce({ sessionId: 'created-permission', workDir: '/repo' })
    useSessionStore.setState({
      sessions: [{
        id: sessionId,
        title: 'Project',
        createdAt: '2026-05-01T00:00:00.000Z',
        modifiedAt: '2026-05-01T00:00:00.000Z',
        messageCount: 0,
        projectPath: '/repo',
        workDir: '/repo',
        workDirExists: true,
        permissionMode: 'acceptEdits',
      }],
      activeSessionId: sessionId,
    })
    useChatStore.setState({
      sessions: {
        [sessionId]: {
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

    render(<ChatInput variant="hero" />)

    await openBranchList()
    fireEvent.click(await screen.findByRole('option', { name: /feature\/a/ }))
    setComposerText('run with preserved permissions', 30)
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })

    await waitFor(() => {
      expect(mocks.create).toHaveBeenCalledWith({
        workDir: '/repo',
        repository: { branch: 'feature/a', worktree: false },
        permissionMode: 'acceptEdits',
      })
    })
    expect(mocks.wsSend).toHaveBeenCalledWith('created-permission', {
      type: 'user_message',
      content: 'run with preserved permissions',
      attachments: [],
    })
  })

  // An empty chat can wait for its first message while the checkout moves (a
  // `git switch` in a terminal), and the server switches the checkout to any
  // launch branch that is not the current one. A branch the controls chose on
  // their own has to follow the repository, not be launched as it was.
  describe('a launch branch chosen for the user while the chat waited', () => {
    function seedEmptySession(repositoryLaunchDraft?: RepositoryLaunchDraftState) {
      useSessionStore.setState({
        sessions: [{
          id: sessionId,
          title: 'Project',
          createdAt: '2026-05-01T00:00:00.000Z',
          modifiedAt: '2026-05-01T00:00:00.000Z',
          messageCount: 0,
          projectPath: '/repo',
          workDir: '/repo',
          workDirExists: true,
        }],
        activeSessionId: sessionId,
      })
      useChatStore.setState({
        sessions: {
          [sessionId]: {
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
            ...(repositoryLaunchDraft ? { repositoryLaunchDraft } : {}),
          },
        },
      })
    }

    /** The repository after `git switch feature/a` in a terminal. */
    function movedToFeatureA() {
      const context = okRepositoryContext()
      return {
        ...context,
        currentBranch: 'feature/a',
        branches: context.branches.map((branch) => ({
          ...branch,
          current: branch.name === 'feature/a',
          checkedOut: branch.name === 'feature/a',
        })),
      }
    }

    it('launches on the checkout as it is at send time', async () => {
      mocks.create.mockResolvedValueOnce({ sessionId: 'created-fresh-branch', workDir: '/repo' })
      seedEmptySession()
      render(<ChatInput variant="hero" />)
      expect(await screen.findByRole('button', { name: 'Location: repo / main' })).toBeInTheDocument()

      mocks.getRepositoryContext.mockResolvedValue(movedToFeatureA())
      setComposerText('continue here', 13)
      fireEvent.keyDown(getComposerElement(), { key: 'Enter' })

      await waitFor(() => {
        expect(mocks.create).toHaveBeenCalledWith({
          workDir: '/repo',
          repository: { branch: 'feature/a', worktree: false },
        })
      })
    })

    it('says in the store which branch the controls chose, and that a pick is the user\'s', async () => {
      seedEmptySession()
      render(<ChatInput variant="hero" />)
      expect(await screen.findByRole('button', { name: 'Location: repo / main' })).toBeInTheDocument()
      await waitFor(() => {
        expect(useChatStore.getState().sessions[sessionId]?.repositoryLaunchDraft?.branchAutomatic).toBe(true)
      })

      await openBranchList()
      fireEvent.click(await screen.findByRole('option', { name: /feature\/a/ }))
      await waitFor(() => {
        expect(useChatStore.getState().sessions[sessionId]?.repositoryLaunchDraft).toMatchObject({
          branch: 'feature/a',
          branchAutomatic: false,
        })
      })
    })

    // The controls sit on the toolbar when the column is wide enough and below the
    // composer when it is not: two instances in ChatInput, both of which carry
    // the same wiring.
    const PLACEMENTS = [
      { width: 640, where: 'on the toolbar' },
      { width: 320, where: 'below the composer' },
    ]

    /** A second empty chat in the same project, next to the one `seedEmptySession` made. */
    function addEmptySession(
      id: string,
      repositoryLaunchDraft: RepositoryLaunchDraftState,
      composerDraft?: { input: string; attachments: never[]; mentions: never[] },
    ) {
      useSessionStore.setState(state => ({
        sessions: [...state.sessions, {
          id,
          title: 'Project',
          createdAt: '2026-05-01T00:00:00.000Z',
          modifiedAt: '2026-05-01T00:00:00.000Z',
          messageCount: 0,
          projectPath: '/repo',
          workDir: '/repo',
          workDirExists: true,
        }],
      }))
      useChatStore.setState(state => ({
        sessions: {
          ...state.sessions,
          [id]: {
            ...state.sessions[sessionId]!,
            repositoryLaunchDraft,
            ...(composerDraft ? { composerDraft } : {}),
          },
        },
      }))
    }

    // ChatInput is reused as the user moves between empty chats, so what the
    // controls hold about *which* branch they chose themselves must follow the
    // chat, not stay with the one shown before.
    it.each(PLACEMENTS)('judges each empty chat by its own record of who chose its branch, with the controls $where', async ({ width }) => {
      stubComposerColumnWidth(width)
      mocks.getRepositoryContext.mockResolvedValue(movedToFeatureA())
      seedEmptySession({ workDir: '/repo', branch: 'main', useWorktree: false, branchAutomatic: false })
      addEmptySession('session-second', { workDir: '/repo', branch: 'main', useWorktree: false, branchAutomatic: true })
      render(<ChatInput variant="hero" />)
      // The first chat's `main` was picked by the user, so it stays.
      expect(await screen.findByRole('button', { name: 'Location: repo / main' })).toBeInTheDocument()

      act(() => { useTabStore.setState({ activeTabId: 'session-second' }) })

      // The second chat's `main` was chosen for the user, so it follows the checkout.
      expect(await screen.findByRole('button', { name: 'Location: repo / feature/a' })).toBeInTheDocument()
      await waitFor(() => {
        expect(useChatStore.getState().sessions['session-second']?.repositoryLaunchDraft?.branch).toBe('feature/a')
      })
      expect(useChatStore.getState().sessions[sessionId]?.repositoryLaunchDraft).toMatchObject({ branch: 'main', branchAutomatic: false })
    })

    // The send waits for the launch branch to be read again. A user who moves to
    // another chat in that moment must not lose that chat's draft to the clear
    // that follows the send.
    it('leaves another chat\'s draft alone when the user moves to it while the send waits', async () => {
      seedEmptySession({ workDir: '/repo', branch: 'main', useWorktree: false, branchAutomatic: true })
      addEmptySession(
        'session-second',
        { workDir: '/repo', branch: 'main', useWorktree: false, branchAutomatic: true },
        { input: 'half-written reply in the second chat', attachments: [], mentions: [] },
      )
      render(<ChatInput variant="hero" />)
      expect(await screen.findByRole('button', { name: 'Location: repo / main' })).toBeInTheDocument()

      let finishRead!: (context: ReturnType<typeof okRepositoryContext>) => void
      mocks.getRepositoryContext.mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve as typeof finishRead }))
      setComposerText('send me from the first chat', 27)
      fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
      await waitFor(() => expect(finishRead).toBeTypeOf('function'))

      act(() => { useTabStore.setState({ activeTabId: 'session-second' }) })
      await waitFor(() => expect(getComposerText()).toBe('half-written reply in the second chat'))

      await act(async () => { finishRead(okRepositoryContext()) })

      await waitFor(() => {
        expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, expect.objectContaining({ type: 'user_message', content: 'send me from the first chat' }))
      })
      // The first chat's saved draft went with the send; the second chat's did not.
      expect(getComposerText()).toBe('half-written reply in the second chat')
      expect(useChatStore.getState().sessions[sessionId]?.composerDraft).toBeFalsy()
    })

    it.each(PLACEMENTS)('does not read the repository on a window focus while the chat is hidden, with the controls $where', async ({ width }) => {
      stubComposerColumnWidth(width)
      seedEmptySession()
      const { rerender } = render(<ChatInput variant="hero" />)
      expect(await screen.findByRole('button', { name: 'Location: repo / main' })).toBeInTheDocument()
      rerender(<ChatInput variant="hero" visible={false} />)
      const reads = mocks.getRepositoryContext.mock.calls.length

      act(() => { window.dispatchEvent(new Event('focus')) })
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })

      expect(mocks.getRepositoryContext).toHaveBeenCalledTimes(reads)
    })

    it.each([
      { branchAutomatic: true, expected: 'feature/a' },
      { branchAutomatic: false, expected: 'main' },
    ])('after the controls are mounted again, a stored branch follows the checkout only when it was chosen for the user (%j)', async ({ branchAutomatic, expected }) => {
      mocks.getRepositoryContext.mockResolvedValue(movedToFeatureA())
      seedEmptySession({ workDir: '/repo', branch: 'main', useWorktree: false, branchAutomatic })
      render(<ChatInput variant="hero" />)

      expect(await screen.findByRole('button', { name: `Location: repo / ${expected}` })).toBeInTheDocument()
      await waitFor(() => {
        expect(useChatStore.getState().sessions[sessionId]?.repositoryLaunchDraft?.branch).toBe(expected)
      })
    })

    it('replaces the empty session to switch back to an explicitly chosen branch when the checkout moved externally without a focus event', async () => {
      let liveGitBranch = 'main'
      mocks.getGitInfo.mockImplementation(async () => ({
        branch: liveGitBranch,
        repoName: 'repo',
        workDir: '/repo',
        changedFiles: 0,
        worktree: null,
      }))
      mocks.create.mockResolvedValueOnce({ sessionId: 'created-explicit-branch', workDir: '/repo' })
      seedEmptySession({ workDir: '/repo', branch: 'main', useWorktree: false, branchAutomatic: false })
      render(<ChatInput variant="hero" />)

      expect(await screen.findByRole('button', { name: 'Location: repo / main' })).toBeInTheDocument()

      // Checkout moves to dev_xxxx while the composer never lost focus (so gitInfo in state is still 'main').
      liveGitBranch = 'dev_xxxx'
      setComposerText('edit on main only', 17)
      fireEvent.keyDown(getComposerElement(), { key: 'Enter' })

      await waitFor(() => {
        expect(mocks.create).toHaveBeenCalledWith({
          workDir: '/repo',
          repository: { branch: 'main', worktree: false },
        })
      })
      expect(mocks.wsSend).toHaveBeenCalledWith('created-explicit-branch', {
        type: 'user_message',
        content: 'edit on main only',
        attachments: [],
      })
    })

    it('refreshes the empty-session launch branch pill when focus returns from the docked terminal', async () => {
      let liveBranch = 'main'
      mocks.getGitInfo.mockImplementation(async () => ({
        branch: liveBranch,
        repoName: 'repo',
        workDir: '/repo',
        changedFiles: 0,
        worktree: null,
      }))
      seedEmptySession()

      render(
        <div>
          <textarea data-testid="docked-terminal-input" aria-label="Terminal" />
          <ChatInput variant="hero" visible />
        </div>,
      )

      expect(await screen.findByRole('button', { name: 'Location: repo / main' })).toBeInTheDocument()

      const terminalInput = screen.getByTestId('docked-terminal-input')
      fireEvent.focus(terminalInput)
      liveBranch = 'feature/a'
      mocks.getRepositoryContext.mockResolvedValue(movedToFeatureA())
      fireEvent.focus(getComposerElement(), { relatedTarget: terminalInput })

      expect(await screen.findByRole('button', { name: 'Location: repo / feature/a' })).toBeInTheDocument()
      expect(useChatStore.getState().sessions[sessionId]?.repositoryLaunchDraft).toMatchObject({
        branch: 'feature/a',
        branchAutomatic: true,
      })
    })

    it('sends directly without replacing the empty session when an automatic branch moved externally on disk', async () => {
      let liveGitBranch = 'main'
      mocks.getGitInfo.mockImplementation(async () => ({
        branch: liveGitBranch,
        repoName: 'repo',
        workDir: '/repo',
        changedFiles: 0,
        worktree: null,
      }))
      seedEmptySession()
      render(<ChatInput variant="hero" />)

      expect(await screen.findByRole('button', { name: 'Location: repo / main' })).toBeInTheDocument()

      // Checkout moves on disk without a focus event: both repository-context and git-info now report feature/a.
      liveGitBranch = 'feature/a'
      mocks.getRepositoryContext.mockResolvedValue(movedToFeatureA())
      setComposerText('run in current checkout', 23)
      fireEvent.keyDown(getComposerElement(), { key: 'Enter' })

      await waitFor(() => {
        expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
          type: 'user_message',
          content: 'run in current checkout',
          attachments: [],
        })
      })
      expect(mocks.create).not.toHaveBeenCalled()
    })

    it('replaces an empty session that holds a stale pending branch switch when the checkout is in a detached rebase conflict', async () => {
      mocks.getRepositoryContext.mockResolvedValue({
        ...okRepositoryContext(),
        currentBranch: null,
        headCommit: '54d2efa1bd2360c256f4881d828f60d1b6f4c526',
        dirty: true,
        branches: okRepositoryContext().branches.map((candidate) => ({ ...candidate, current: false })),
      })
      mocks.getGitInfo.mockResolvedValue({
        branch: null,
        repoName: 'repo',
        workDir: '/repo',
        changedFiles: 4,
        worktree: null,
        pendingLaunch: { branch: 'main', worktree: false },
      })
      mocks.create.mockResolvedValueOnce({ sessionId: 'clean-detached-session', workDir: '/repo' })
      seedEmptySession()
      render(<ChatInput variant="hero" />)

      expect(await screen.findByRole('button', { name: 'Location: repo / HEAD 54d2efa' })).toBeInTheDocument()

      setComposerText('resolve this rebase conflict', 28)
      fireEvent.keyDown(getComposerElement(), { key: 'Enter' })

      await waitFor(() => {
        expect(mocks.create).toHaveBeenCalledWith({
          workDir: '/repo',
        })
      })
      expect(mocks.wsSend).toHaveBeenCalledWith('clean-detached-session', {
        type: 'user_message',
        content: 'resolve this rebase conflict',
        attachments: [],
      })
    })

    it('replaces an empty session whose stale pending launch branch disagrees with a moved checkout', async () => {
      mocks.getRepositoryContext.mockResolvedValue(movedToFeatureA())
      mocks.getGitInfo.mockResolvedValue({
        branch: 'feature/a',
        repoName: 'repo',
        workDir: '/repo',
        changedFiles: 0,
        worktree: null,
        pendingLaunch: { branch: 'main', worktree: false },
      })
      mocks.create.mockResolvedValueOnce({ sessionId: 'moved-feature-session', workDir: '/repo' })
      seedEmptySession()
      render(<ChatInput variant="hero" />)

      expect(await screen.findByRole('button', { name: 'Location: repo / feature/a' })).toBeInTheDocument()

      setComposerText('stay on feature/a', 17)
      fireEvent.keyDown(getComposerElement(), { key: 'Enter' })

      await waitFor(() => {
        expect(mocks.create).toHaveBeenCalledWith({
          workDir: '/repo',
          repository: { branch: 'feature/a', worktree: false },
        })
      })
      expect(mocks.wsSend).toHaveBeenCalledWith('moved-feature-session', {
        type: 'user_message',
        content: 'stay on feature/a',
        attachments: [],
      })
    })

    it('reuses an empty session directly when its pending launch already matches the requested branch', async () => {
      mocks.getGitInfo.mockResolvedValue({
        branch: 'main',
        repoName: 'repo',
        workDir: '/repo',
        changedFiles: 0,
        worktree: null,
        pendingLaunch: { branch: 'feature/a', worktree: false },
      })
      seedEmptySession({ workDir: '/repo', branch: 'feature/a', useWorktree: false, branchAutomatic: false })
      render(<ChatInput variant="hero" />)

      expect(await screen.findByRole('button', { name: 'Location: repo / feature/a' })).toBeInTheDocument()

      setComposerText('launch on pending feature/a', 27)
      fireEvent.keyDown(getComposerElement(), { key: 'Enter' })

      await waitFor(() => {
        expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
          type: 'user_message',
          content: 'launch on pending feature/a',
          attachments: [],
        })
      })
      expect(mocks.create).not.toHaveBeenCalled()
    })
  })

  it('seeds the launch draft from the project root when the empty session sits in a stale worktree', async () => {
    useSessionStore.setState({
      sessions: [{
        id: sessionId,
        title: 'Project',
        createdAt: '2026-05-01T00:00:00.000Z',
        modifiedAt: '2026-05-01T00:00:00.000Z',
        messageCount: 0,
        projectPath: '/repo',
        projectRoot: '/repo',
        workDir: '/repo/.claude/worktrees/desktop-main-12345678',
        workDirExists: true,
      }],
      activeSessionId: sessionId,
    })
    useChatStore.setState({
      sessions: {
        [sessionId]: {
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

    render(<ChatInput variant="hero" />)

    await waitFor(() => {
      expect(useChatStore.getState().sessions[sessionId]?.repositoryLaunchDraft?.workDir).toBe('/repo')
    })
  })

  it('starts an empty active session on the selected branch inside an isolated worktree', async () => {
    mocks.create.mockResolvedValueOnce({
      sessionId: 'created-worktree',
      workDir: '/repo/.claude/worktrees/desktop-feature-a-12345678',
    })
    mocks.list.mockImplementationOnce(() => new Promise(() => {}))
    useSessionStore.setState({
      sessions: [{
        id: sessionId,
        title: 'Project',
        createdAt: '2026-05-01T00:00:00.000Z',
        modifiedAt: '2026-05-01T00:00:00.000Z',
        messageCount: 0,
        projectPath: '/repo',
        workDir: '/repo',
        workDirExists: true,
      }],
      activeSessionId: sessionId,
    })
    useChatStore.setState({
      sessions: {
        [sessionId]: {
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

    render(<ChatInput variant="hero" />)

    await openBranchList()
    fireEvent.click(await screen.findByRole('option', { name: /feature\/a/ }))
    // Picking a branch returns to the root view, where both worktree modes are
    // one click away — no second menu to open.
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /Isolated worktree/ }))
    expect(await screen.findByText('Isolated')).toBeInTheDocument()
    setComposerText('run in a worktree', 17)
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })

    await waitFor(() => {
      expect(mocks.create).toHaveBeenCalledWith({
        workDir: '/repo',
        repository: { branch: 'feature/a', worktree: true },
      })
    })
    expect(mocks.delete).toHaveBeenCalledWith(sessionId)
    expect(mocks.wsSend).toHaveBeenCalledWith('created-worktree', {
      type: 'user_message',
      content: 'run in a worktree',
      attachments: [],
    })
    expect(useSessionStore.getState().sessions[0]?.workDir)
      .toBe('/repo/.claude/worktrees/desktop-feature-a-12345678')
  })

  it('starts an empty Antigravity session inside an isolated worktree without stripping worktree=true', async () => {
    mocks.create.mockResolvedValueOnce({
      sessionId: 'created-agy-worktree',
      workDir: '/repo',
    })
    mocks.list.mockImplementationOnce(() => new Promise(() => {}))
    useSessionStore.setState({
      sessions: [{
        id: sessionId,
        title: 'Project',
        createdAt: '2026-05-01T00:00:00.000Z',
        modifiedAt: '2026-05-01T00:00:00.000Z',
        messageCount: 0,
        projectPath: '/repo',
        workDir: '/repo',
        workDirExists: true,
        runtimeProviderId: 'antigravity-acp',
        runtimeModelId: 'gemini-3.8-pro',
      }],
      activeSessionId: sessionId,
    })
    useChatStore.setState({
      sessions: {
        [sessionId]: {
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

    render(<ChatInput variant="hero" />)

    await openBranchList()
    fireEvent.click(await screen.findByRole('option', { name: /feature\/a/ }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /Isolated worktree/ }))
    expect(await screen.findByText('Isolated')).toBeInTheDocument()
    setComposerText('run agy in worktree', 19)
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })

    await waitFor(() => {
      expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
        workDir: '/repo',
        repository: { branch: 'feature/a', worktree: true },
        launchProviderId: 'antigravity-acp',
        providerId: 'antigravity-acp',
        modelId: 'gemini-3.8-pro',
      }))
    })
  })

  it('keeps an isolated worktree choice scoped to its empty session across tab switches and remounts', async () => {
    const otherSessionId = 'other-empty-session'
    const baseChatState = useChatStore.getState().sessions[sessionId]!
    useTabStore.setState({
      activeTabId: sessionId,
      tabs: [
        { sessionId, title: 'Repo A', type: 'session', status: 'idle' },
        { sessionId: otherSessionId, title: 'Repo B', type: 'session', status: 'idle' },
      ],
    })
    useSessionStore.setState({
      sessions: [
        {
          id: sessionId,
          title: 'Repo A',
          createdAt: '2026-05-01T00:00:00.000Z',
          modifiedAt: '2026-05-01T00:00:00.000Z',
          messageCount: 0,
          projectPath: '/repo-a',
          workDir: '/repo-a',
          workDirExists: true,
        },
        {
          id: otherSessionId,
          title: 'Repo B',
          createdAt: '2026-05-01T00:00:00.000Z',
          modifiedAt: '2026-05-01T00:00:00.000Z',
          messageCount: 0,
          projectPath: '/repo-b',
          workDir: '/repo-b',
          workDirExists: true,
        },
      ],
      activeSessionId: sessionId,
    })
    useChatStore.setState({
      sessions: {
        [sessionId]: { ...baseChatState, messages: [] },
        [otherSessionId]: { ...baseChatState, messages: [] },
      },
    })
    mocks.getGitInfo.mockImplementation(async (activeSessionId: string) => {
      const workDir = activeSessionId === otherSessionId ? '/repo-b' : '/repo-a'
      return {
        branch: 'main',
        repoName: workDir.slice(1),
        workDir,
        changedFiles: 0,
      }
    })
    mocks.getRepositoryContext.mockImplementation(async (workDir: string) => ({
      ...okRepositoryContext(),
      workDir,
      repoRoot: workDir,
      repoName: workDir.slice(1),
    }))
    mocks.create.mockResolvedValueOnce({
      sessionId: 'created-restored-worktree',
      workDir: '/repo-a/.claude/worktrees/desktop-main-restored',
    })

    const view = render(<ChatInput variant="hero" />)

    await openLocationMenu()
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /Isolated worktree/ }))
    expect(await screen.findByText('Isolated')).toBeInTheDocument()

    act(() => {
      useTabStore.setState({ activeTabId: otherSessionId })
    })
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^Location: repo-b/ })).toBeInTheDocument()
    })
    expect(screen.queryByText('Isolated')).not.toBeInTheDocument()

    act(() => {
      useTabStore.setState({ activeTabId: sessionId })
    })
    expect(await screen.findByText('Isolated')).toBeInTheDocument()
    expect(useChatStore.getState().sessions[sessionId]?.repositoryLaunchDraft?.useWorktree).toBe(true)
    expect(useChatStore.getState().sessions[otherSessionId]?.repositoryLaunchDraft?.useWorktree).toBe(false)

    view.unmount()
    render(<ChatInput variant="hero" />)
    expect(await screen.findByText('Isolated')).toBeInTheDocument()

    setComposerText('keep the isolated worktree', 26)
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })

    await waitFor(() => {
      expect(mocks.create).toHaveBeenCalledWith({
        workDir: '/repo-a',
        repository: { branch: 'main', worktree: true },
      })
    })
  })

  it('keeps mention pills in the unsent draft across session tab switches', async () => {
    mocks.search.mockResolvedValueOnce({
      currentPath: '/repo',
      parentPath: '/',
      query: 'backend',
      entries: [
        { name: 'backend', path: '/repo/backend', relativePath: 'backend', isDirectory: true },
      ],
    })
    const historySessionId = 'history-session'
    useTabStore.setState({
      activeTabId: sessionId,
      tabs: [
        { sessionId, title: 'New session', type: 'session', status: 'idle' },
        { sessionId: historySessionId, title: 'History session', type: 'session', status: 'idle' },
      ],
    })
    useChatStore.setState({
      sessions: {
        [sessionId]: {
          ...useChatStore.getState().sessions[sessionId]!,
        },
        [historySessionId]: {
          ...useChatStore.getState().sessions[sessionId]!,
        },
      },
    })

    render(<ChatInput compact />)

    setComposerText('总结一下 @backend 这个目录', '总结一下 @backend'.length)
    fireEvent.click(await screen.findByRole('option', { name: /backend/i }))
    await waitFor(() => {
      expect(getComposerText()).toBe('总结一下 @backend/ 这个目录')
    })

    act(() => {
      useTabStore.setState({ activeTabId: historySessionId })
    })

    await waitFor(() => {
      expect(getComposerText()).toBe('')
    })

    act(() => {
      useTabStore.setState({ activeTabId: sessionId })
    })

    // The pill, not just its text: path and directory attrs survive the round
    // trip through the composer draft.
    await waitFor(() => {
      expect(getComposerText()).toBe('总结一下 @backend/ 这个目录')
    })
    expect(document.querySelector('.composer-mention')).toHaveAttribute('data-mention-path', '/repo/backend')
  })

  it.each(['unknown', 'mixed'] as const)(
    'sends from an existing session despite retained %s protocol metadata', async (sessionApiFormat) => {
      // A rollback must keep sessions usable even when old lock fields remain.
      useSessionStore.setState({
        sessions: useSessionStore.getState().sessions.map((session) => ({ ...session, sessionApiFormat })),
      })
      const legacyChat = { ...useChatStore.getState().getSession(sessionId), sessionApiFormat }
      useChatStore.setState({ sessions: { [sessionId]: legacyChat } })
      render(<ChatInput compact />)

      setComposerText('Continue this session')
      expect(getComposerElement()).toHaveAttribute('contenteditable', 'true')
      expect(screen.getByRole('button', { name: 'Run' })).toBeEnabled()
      fireEvent.click(screen.getByRole('button', { name: 'Run' }))

      await waitFor(() => {
        expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
          type: 'user_message', content: 'Continue this session', attachments: [],
        })
      })
      expect(getComposerText()).toBe('')
    },
  )

  it.each(['@', '/'])('selects an installed plugin with %s as a clickable chip before sending its explicit identity', async (trigger) => {
    const modelText = 'Use plugin "hyperframes@curated" and its available skills for this request.'
    mocks.listReferences.mockResolvedValue({ skills: [], plugins: [{
      kind: 'plugin', id: 'hyperframes@curated', name: 'hyperframes', displayName: 'HyperFrames',
      description: 'Create HTML videos', source: 'curated', icon: '/connectors/hyperframes.svg', modelText,
    }] })
    render(<ChatInput compact />)
    setComposerText(`${trigger}hyper`, 6)
    fireEvent.click(await screen.findByRole('option', { name: /hyperframes/i }))
    await waitFor(() => expect(document.querySelector('[data-mention-kind="plugin"]')).toBeInTheDocument())
    expect(mocks.wsSend).not.toHaveBeenCalled()
    const chip = document.querySelector('[data-mention-kind="plugin"]') as HTMLElement
    expect(chip.querySelector('img')).toHaveAttribute('src', '/connectors/hyperframes.svg')
    fireEvent.keyDown(chip, { key: 'Enter' })
    expect(await screen.findByRole('dialog', { name: 'HyperFrames' })).toHaveTextContent('Create HTML videos')
    expect(mocks.wsSend).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }))
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
      type: 'user_message', content: modelText, attachments: [],
    })
  })

  it('sends selected session references separately and preserves them when a running turn queues the prompt', async () => {
    mocks.listSessionReferences.mockResolvedValue({ sessions: [{ sessionId: 'prior', title: 'Auth review', cwd: '/other', status: 'idle', updatedAt: 1 }] })
    render(<ChatInput compact />)
    setComposerText('@Auth', 5)
    fireEvent.click(await screen.findByRole('option', { name: 'Auth review' }))
    expect(document.querySelector('[data-mention-kind="session"]')).toHaveTextContent('Auth review')
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
      type: 'user_message', content: '@Auth review', attachments: [], sessionReferences: [{ sessionId: 'prior' }],
    })
    setComposerText('@Auth', 5)
    fireEvent.click(await screen.findByRole('option', { name: 'Auth review' }))
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    expect(useChatStore.getState().sessions[sessionId]?.queuedUserMessages?.[0]).toMatchObject({ sessionReferences: [{ sessionId: 'prior' }] })
  })

  it('asks for @ candidates with the session provider and refetches when the provider changes', async () => {
    const imagegen = {
      kind: 'skill' as const, id: 'imagegen', name: 'imagegen', displayName: 'imagegen',
      description: 'Generate images', source: 'bundled', modelText: 'Use the Skill tool with skill: "imagegen" for this request.',
    }
    mocks.listReferences.mockImplementation(async (_cwd?: string, providerId?: string) => ({
      plugins: [], skills: providerId === 'grok-official' ? [imagegen] : [],
    }))
    act(() => useSessionRuntimeStore.getState().setSelection(sessionId, { providerId: null, modelId: 'opus' }))
    try {
      render(<ChatInput compact />)
      await waitFor(() => expect(mocks.listReferences).toHaveBeenLastCalledWith(expect.anything(), 'claude-official', undefined))
      act(() => useSessionRuntimeStore.getState().setSelection(sessionId, { providerId: 'grok-official', modelId: 'grok-4.7' }))
      await waitFor(() => expect(mocks.listReferences).toHaveBeenLastCalledWith(expect.anything(), 'grok-official', undefined))
      setComposerText('@imagegen', 9)
      fireEvent.click(await screen.findByRole('option', { name: /imagegen/i }))
      await waitFor(() => expect(document.querySelector('[data-mention-kind="skill"]')).toBeInTheDocument())
    } finally {
      act(() => useSessionRuntimeStore.getState().clearSelection(sessionId))
    }
  })

  it('selects an exact slash skill on Enter without executing and preserves its canonical identity', async () => {
    mocks.listReferences.mockResolvedValue({ plugins: [], skills: [{
      kind: 'skill', id: 'skill:team:review', name: 'team:review', displayName: 'Review',
      description: 'Review a change', source: 'plugin', modelText: 'Use the Skill tool with skill: "team:review" for this request.',
    }] })
    render(<ChatInput compact />)
    setComposerText('/team:review', 12)
    await screen.findByRole('option', { name: /Review/i })
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    await waitFor(() => expect(document.querySelector('[data-mention-kind="skill"]')).toBeInTheDocument())
    expect(mocks.wsSend).not.toHaveBeenCalled()
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
      type: 'user_message', content: 'Use the Skill tool with skill: "team:review" for this request.', attachments: [],
    })
    // The sent bubble names the pill from what this composer listed.
    expect(useCapabilityCatalogStore.getState().entries['skill:skill:team:review']).toEqual({ label: 'Review' })
  })

  it.each(['@', '/', '/empty', '+'] as const)('hides withdrawn bundled capabilities in %s while keeping personal skills and other plugins', async (entry) => {
    const withdrawnPackage = 'office-frontend-design@haha-connectors'
    mocks.listReferences.mockResolvedValue({
      plugins: [
        { kind: 'plugin', id: withdrawnPackage, name: 'office-frontend-design', displayName: 'Removed frontend plugin', description: 'Design', source: withdrawnPackage, modelText: 'Use removed plugin' },
        { kind: 'plugin', id: 'design-tools@community', name: 'design-tools', displayName: 'Design tools', description: 'Design', source: 'community', modelText: 'Use design tools' },
      ],
      skills: [
        { kind: 'skill', id: 'office-frontend-design:frontend-design', name: 'frontend-design', displayName: 'Removed frontend skill', description: 'Design', source: withdrawnPackage, modelText: '/office-frontend-design:frontend-design' },
        { kind: 'skill', id: 'frontend-design', name: 'frontend-design', displayName: 'Personal frontend design', description: 'Design', source: 'user', modelText: '/frontend-design' },
      ],
    })
    const legacyCommands = [
      { name: 'office-frontend-design:frontend-design', description: 'Removed frontend skill', kind: 'skill' as const, source: 'plugin' as const, userInvocable: true },
      { name: 'frontend-design', description: 'Personal frontend design', kind: 'skill' as const, source: 'user' as const, userInvocable: true },
    ]
    useChatStore.setState({ sessions: { [sessionId]: { ...useChatStore.getState().sessions[sessionId]!, slashCommands: legacyCommands } } })
    render(<ChatInput compact />)
    if (entry === '+') {
      fireEvent.click(screen.getByLabelText('Open composer tools'))
      fireEvent.change(screen.getByRole('combobox', { name: 'Search skills, connectors, files…' }), { target: { value: 'design' } })
    } else if (entry === '/empty') setComposerText('/', 1)
    else setComposerText(`${entry}design`, 7)
    expect(await screen.findByRole('option', { name: 'Personal frontend design' })).toBeInTheDocument()
    expect(await screen.findByRole('option', { name: 'Design tools' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /Removed frontend/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /office-frontend-design/ })).not.toBeInTheDocument()
    expect(mocks.wsSend).not.toHaveBeenCalled()
    if (entry === '/empty') {
      const options = screen.getAllByRole('option')
      const skillIndex = options.indexOf(screen.getByRole('option', { name: 'Personal frontend design' }))
      const pluginIndex = options.indexOf(screen.getByRole('option', { name: 'Design tools' }))
      expect(skillIndex).toBeGreaterThan(options.indexOf(screen.getByRole('option', { name: '/model' })))
      expect(pluginIndex).toBeGreaterThan(skillIndex)
      for (let index = 0; index < pluginIndex; index++) fireEvent.keyDown(getComposerElement(), { key: 'ArrowDown' })
      expect(screen.getByRole('option', { name: 'Design tools' })).toHaveAttribute('aria-selected', 'true')
      fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
      expect(document.querySelector('.composer-mention')).toHaveTextContent('Design tools')
      expect(mocks.wsSend).not.toHaveBeenCalled()
    }
  })

  it.each(['empty', 'replacement'] as const)('refreshes skills when opening plus and drops stale entries during a pending %s response', async (result) => {
    const oldSkill = { kind: 'skill' as const, id: 'old-skill', name: 'old-skill', displayName: 'Old skill', description: 'Previously enabled', source: 'user', modelText: '/old-skill' }
    const newSkill = { ...oldSkill, id: 'new-skill', name: 'new-skill', displayName: 'New skill', modelText: '/new-skill' }
    mocks.listReferences.mockResolvedValue({ plugins: [], skills: [oldSkill] })
    render(<ChatInput compact />)
    await act(async () => { await Promise.resolve() })
    const initialCalls = mocks.listReferences.mock.calls.length
    let resolveRefresh!: (value: { plugins: [], skills: typeof oldSkill[] }) => void
    mocks.listReferences.mockImplementation(() => new Promise(resolve => { resolveRefresh = resolve }))

    fireEvent.click(screen.getByLabelText('Open composer tools'))
    await waitFor(() => expect(mocks.listReferences.mock.calls.length).toBeGreaterThan(initialCalls))
    fireEvent.click(await screen.findByRole('option', { name: /^Skills/ }))
    fireEvent.click(await screen.findByRole('option', { name: /^All skills/ }))
    expect(screen.queryByRole('option', { name: 'Old skill' })).not.toBeInTheDocument()

    await act(async () => resolveRefresh({ plugins: [], skills: result === 'replacement' ? [newSkill] : [] }))
    expect(screen.queryByRole('option', { name: 'Old skill' })).not.toBeInTheDocument()
    if (result === 'replacement') expect(await screen.findByRole('option', { name: 'New skill' })).toBeInTheDocument()
    else expect(screen.queryByRole('option', { name: 'New skill' })).not.toBeInTheDocument()
  })

  it('inserts a structured project file mention selected through the plus menu search', async () => {
    mocks.search.mockResolvedValue({
      currentPath: '/repo', parentPath: null, query: 'README',
      entries: [{ name: 'README.md', path: '/repo/README.md', relativePath: 'README.md', isDirectory: false }],
    })
    render(<ChatInput compact />)
    setComposerText('Please review ', 14)
    fireEvent.click(screen.getByLabelText('Open composer tools'))
    fireEvent.change(screen.getByRole('combobox', { name: 'Search skills, connectors, files…' }), { target: { value: 'README' } })
    fireEvent.click(await screen.findByRole('option', { name: 'README.md' }))

    await waitFor(() => {
      expect(document.querySelector('.composer-mention')).toHaveAttribute('data-mention-path', '/repo/README.md')
    })
    expect(document.querySelector('.composer-mention')).toHaveTextContent('@README.md')
    expect(getComposerText()).toContain('Please review @README.md')
    expect(mocks.search).toHaveBeenCalledWith('README', '/repo', { signal: expect.any(AbortSignal) })
    expect(screen.queryByRole('combobox', { name: 'Search skills, connectors, files…' })).not.toBeInTheDocument()
    expect(mocks.wsSend).not.toHaveBeenCalled()
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, expect.objectContaining({
      type: 'user_message', content: 'Please review @"/repo/README.md"',
      attachments: [],
    }))
  })

  it('inserts a skill mention badge from the capability menu', async () => {
    mocks.listReferences.mockResolvedValue({ plugins: [], skills: [{
      kind: 'skill', id: 'design', name: 'design', displayName: 'Design',
      description: 'Create interfaces', source: 'user', modelText: 'Use the Skill tool with skill: "design" for this request.',
    }] })
    render(<ChatInput compact />)

    fireEvent.click(screen.getByLabelText('Open composer tools'))
    fireEvent.click(await screen.findByRole('option', { name: /^Skills/ }))
    fireEvent.click(await screen.findByRole('option', { name: /^All skills/ }))
    fireEvent.click(await screen.findByRole('option', { name: /Design/ }))

    await waitFor(() => expect(document.querySelector('[data-mention-kind="skill"]')).toBeInTheDocument())
    expect(mocks.wsSend).not.toHaveBeenCalled()
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
      type: 'user_message', content: 'Use the Skill tool with skill: "design" for this request.', attachments: [],
    })
  })

  it('inserts /agent text from the capability menu without sending', async () => {
    mocks.listAgents.mockResolvedValue({
      activeAgents: [{ agentType: 'debugger', description: 'Debug failures', source: 'userSettings', isActive: true }],
      allAgents: [],
    })
    render(<ChatInput compact />)

    fireEvent.click(screen.getByLabelText('Open composer tools'))
    // Agents sit on the menu's first level; there is no More row to open first.
    expect(screen.queryByRole('option', { name: 'More tools' })).not.toBeInTheDocument()
    fireEvent.click(await screen.findByRole('option', { name: /^Agents/ }))
    fireEvent.click(await screen.findByRole('option', { name: /debugger/ }))

    await waitFor(() => expect(getComposerText()).toBe('/agent debugger '))
    expect(mocks.wsSend).not.toHaveBeenCalled()
  })

  it('turns Computer Use on from the capability menu only after the consent dialog', async () => {
    vi.spyOn(computerUseApi, 'getStatus').mockResolvedValue({
      supported: true,
      platform: 'darwin',
      engine: 'macos-native',
      permissions: { accessibility: true, screenRecording: true },
    } as Awaited<ReturnType<typeof computerUseApi.getStatus>>)
    vi.spyOn(computerUseApi, 'getAuthorizedApps').mockResolvedValue({
      enabled: false,
      authorizedApps: [],
      grantFlags: { clipboardRead: false, clipboardWrite: false, systemKeyCombos: false },
      pythonPath: null,
    })
    const setAuthorizedApps = vi.spyOn(computerUseApi, 'setAuthorizedApps').mockResolvedValue({ ok: true })
    const openPermissionCard = vi.spyOn(computerUseApi, 'openPermissionCard').mockResolvedValue({ ok: true })
    render(<ChatInput compact />)

    fireEvent.click(screen.getByLabelText('Open composer tools'))
    const row = await screen.findByRole('option', { name: /Computer use/ })
    await waitFor(() => expect(row.querySelector('input[type="checkbox"]')).not.toBeChecked())

    // The switch asks first; dismissing the dialog changes nothing.
    fireEvent.click(row.querySelector('input[type="checkbox"]')!)
    const dialog = await screen.findByRole('dialog')
    expect(setAuthorizedApps).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(setAuthorizedApps).not.toHaveBeenCalled()

    fireEvent.click(screen.getByLabelText('Open composer tools'))
    fireEvent.click((await screen.findByRole('option', { name: /Computer use/ })).querySelector('input[type="checkbox"]')!)
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Enable Computer Use' }))
    await waitFor(() => expect(setAuthorizedApps).toHaveBeenCalledWith(COMPUTER_USE_ENABLE_REQUEST))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    // Permissions already granted: no macOS permission card.
    expect(openPermissionCard).not.toHaveBeenCalled()
  })

  it('turns Computer Use off from the capability menu without asking', async () => {
    vi.spyOn(computerUseApi, 'getStatus').mockResolvedValue({ supported: true, platform: 'darwin' } as Awaited<ReturnType<typeof computerUseApi.getStatus>>)
    vi.spyOn(computerUseApi, 'getAuthorizedApps').mockResolvedValue({
      enabled: true,
      authorizedApps: [],
      grantFlags: { clipboardRead: true, clipboardWrite: true, systemKeyCombos: true },
      pythonPath: null,
    })
    const setAuthorizedApps = vi.spyOn(computerUseApi, 'setAuthorizedApps').mockRejectedValue(new Error('disk full'))
    render(<ChatInput compact />)

    fireEvent.click(screen.getByLabelText('Open composer tools'))
    const row = await screen.findByRole('option', { name: /Computer use/ })
    await waitFor(() => expect(row.querySelector('input[type="checkbox"]')).toBeChecked())
    fireEvent.click(row.querySelector('input[type="checkbox"]')!)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(setAuthorizedApps).toHaveBeenCalledWith({ enabled: false })
    // The write failed: the switch rolls back.
    await waitFor(() => expect(row.querySelector('input[type="checkbox"]')).toBeChecked())
  })

  it('sends one message as an Agent Team request while the bubble keeps the typed text', async () => {
    render(<ChatInput compact />)
    setComposerText('Ship the release checklist', 26)

    fireEvent.click(screen.getByLabelText('Open composer tools'))
    fireEvent.click((await screen.findByRole('option', { name: /Agent Teams/ })).querySelector('input[type="checkbox"]')!)

    // Arming costs tokens and time, so the first attempt explains that. Cancel
    // leaves the composer plain; confirming arms it.
    const notice = await screen.findByRole('dialog')
    expect(notice).toHaveTextContent('Uses a lot of tokens')
    fireEvent.click(within(notice).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByTestId('agent-team-chip')).not.toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('Open composer tools'))
    fireEvent.click((await screen.findByRole('option', { name: /Agent Teams/ })).querySelector('input[type="checkbox"]')!)
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Turn on anyway' }))
    const chip = await screen.findByTestId('agent-team-chip')
    expect(chip).toHaveTextContent('Agent Teams')

    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
      type: 'user_message',
      content: withAgentTeamRequest('Ship the release checklist'),
      attachments: [],
    })
    const messages = useChatStore.getState().sessions[sessionId]?.messages ?? []
    expect(messages[messages.length - 1]).toMatchObject({ type: 'user_text', content: 'Ship the release checklist' })
    // Armed for one message only.
    expect(screen.queryByTestId('agent-team-chip')).not.toBeInTheDocument()

    // The first turn finished; the next message goes out as a plain one.
    act(() => {
      useChatStore.setState(state => ({ sessions: { ...state.sessions, [sessionId]: { ...state.sessions[sessionId]!, chatState: 'idle' } } }))
    })
    setComposerText('Follow-up', 9)
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    expect(mocks.wsSend).toHaveBeenLastCalledWith(sessionId, { type: 'user_message', content: 'Follow-up', attachments: [] })
  })

  it('disarms Agent Team from the chip before sending', async () => {
    dismissAgentTeamsNotice()
    render(<ChatInput compact />)
    fireEvent.click(screen.getByLabelText('Open composer tools'))
    fireEvent.click((await screen.findByRole('option', { name: /Agent Teams/ })).querySelector('input[type="checkbox"]')!)
    fireEvent.click(within(await screen.findByTestId('agent-team-chip')).getByRole('button', { name: 'Remove Agent Teams' }))
    expect(screen.queryByTestId('agent-team-chip')).not.toBeInTheDocument()

    setComposerText('Just me', 7)
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, { type: 'user_message', content: 'Just me', attachments: [] })
  })

  it('sends one message with Browser Use armed, clears the pill from the composer, and keeps global config enabled', async () => {
    const previousHost = window.desktopHost
    window.desktopHost = { ...browserHost, kind: 'electron', isDesktop: true }
    useBrowserUseStore.getState().reset()
    let configState = {
      enabled: false,
      preferredTarget: 'auto' as 'auto' | 'workspace' | 'chrome',
      showCursorOverlay: true,
      autoOpenWorkspacePanel: true,
      managedChromeHeadless: false,
    }
    vi.spyOn(browserUseApi, 'getConfig').mockImplementation(async () => ({ ...configState }))
    const updateConfig = vi.spyOn(browserUseApi, 'updateConfig').mockImplementation(async (patch) => {
      configState = { ...configState, ...patch }
      return { ...configState }
    })

    try {
      render(<ChatInput compact />)
      setComposerText('Open modeldial.com', 18)

      fireEvent.click(screen.getByLabelText('Open composer tools'))
      const row = await screen.findByRole('option', { name: /Browser Use/ })
      await waitFor(() => expect(row.querySelector('input[type="checkbox"]')).not.toBeNull())
      fireEvent.click(row.querySelector('input[type="checkbox"]')!)

      const dialog = await screen.findByRole('dialog')
      fireEvent.click(within(dialog).getByRole('button', { name: 'Enable Browser Use' }))

      const pill = await screen.findByTestId('browser-use-target-pill')
      expect(pill).toHaveTextContent('Browser')
      expect(pill).toHaveTextContent('Auto')

      // Switch target from Auto -> Workspace on the composer pill before sending.
      fireEvent.click(within(pill).getByRole('button', { name: /Browser target: Auto/i }))
      await waitFor(() => expect(screen.getByTestId('browser-use-target-pill')).toHaveTextContent('Workspace'))

      fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
      expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
        type: 'user_message',
        content: withBrowserUseRequest('Open modeldial.com', 'workspace'),
        attachments: [],
      })
      const messages = useChatStore.getState().sessions[sessionId]?.messages ?? []
      expect(messages[messages.length - 1]).toMatchObject({
        type: 'user_text',
        content: 'Open modeldial.com',
        modelContent: withBrowserUseRequest('Open modeldial.com', 'workspace'),
      })
      // Pill follows the sent message out and leaves the composer clean.
      expect(screen.queryByTestId('browser-use-target-pill')).not.toBeInTheDocument()
      // Global config stays enabled so the running browser turn can call Browser* tools.
      expect(useBrowserUseStore.getState().config?.enabled).toBe(true)

      // Next message goes out plain unless Browser Use is armed again.
      act(() => {
        useChatStore.setState(state => ({ sessions: { ...state.sessions, [sessionId]: { ...state.sessions[sessionId]!, chatState: 'idle' } } }))
      })
      setComposerText('Follow-up', 9)
      fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
      expect(mocks.wsSend).toHaveBeenLastCalledWith(sessionId, { type: 'user_message', content: 'Follow-up', attachments: [] })

      // Re-arming now skips the consent dialog and clicking remove disarms without disabling global config.
      updateConfig.mockClear()
      fireEvent.click(screen.getByLabelText('Open composer tools'))
      const rowAgain = await screen.findByRole('option', { name: /Browser Use/ })
      fireEvent.click(rowAgain.querySelector('input[type="checkbox"]')!)
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      fireEvent.click(within(await screen.findByTestId('browser-use-target-pill')).getByRole('button', { name: 'Remove Browser Use' }))
      expect(screen.queryByTestId('browser-use-target-pill')).not.toBeInTheDocument()
      expect(updateConfig).not.toHaveBeenCalled()
    } finally {
      window.desktopHost = previousHost
      useBrowserUseStore.getState().reset()
    }
  })

  it('falls back to RemoteBrowserLiveViewModal when clicking remote Browser Use pill inside a SideChat', async () => {
    const previousHost = window.desktopHost
    const previousConn = useServerConnectionStore.getState()
    const originalWs = globalThis.WebSocket
    class StubWs {
      static OPEN = 1
      static CLOSED = 3
      readyState = 1
      onopen: (() => void) | null = null
      onmessage: ((e: { data: string }) => void) | null = null
      onerror: (() => void) | null = null
      onclose: (() => void) | null = null
      send() {}
      close() { this.readyState = 3 }
    }
    const sideSessionId = 'side-chat-remote-1'
    window.desktopHost = { ...browserHost, kind: 'electron', isDesktop: true }
    vi.stubGlobal('WebSocket', StubWs)
    useBrowserUseStore.getState().reset()
    useBrowserUseStore.setState({
      config: {
        enabled: true,
        preferredTarget: 'chrome',
        showCursorOverlay: true,
        autoOpenWorkspacePanel: true,
        managedChromeHeadless: false,
      },
      loaded: true,
    })
    useServerConnectionStore.setState({
      activeMode: 'remote',
      hostInfo: { hostname: 'Mac-mini', platform: 'darwin', arch: 'arm64' } as never,
      capabilities: { ...previousConn.capabilities, workspaceBrowserBridge: false },
    })
    registerSideChatSession(sideSessionId, sessionId, '/repo')
    useSideChatStore.setState({
      entries: {
        [sideSessionId]: {
          sessionId: sideSessionId,
          parentSessionId: sessionId,
          title: 'Side question',
          workDir: '/repo',
          ephemeral: true,
        },
      },
    })
    const getConfigSpy = vi.spyOn(browserUseApi, 'getConfig').mockResolvedValue({
      enabled: true,
      preferredTarget: 'chrome',
      showCursorOverlay: true,
      autoOpenWorkspacePanel: true,
      managedChromeHeadless: false,
    })
    const resolveSpy = vi.spyOn(browserUseApi, 'resolveLiveViewWsUrl').mockResolvedValue(
      'ws://mac-mini.local:3456/ws/browser-use-live/active?ticket=wst_side',
    )

    try {
      render(<ChatInput sessionId={sideSessionId} compact />)
      fireEvent.click(screen.getByLabelText('Open composer tools'))
      const row = await screen.findByRole('option', { name: /Browser Use/ })
      await waitFor(() => expect(row.querySelector('input[type="checkbox"]')).not.toBeNull())
      fireEvent.click(row.querySelector('input[type="checkbox"]')!)

      const pill = await screen.findByTestId('browser-use-target-pill')
      expect(pill).toHaveTextContent('Remote (Mac-mini)')

      // SideChat cannot open a remote-browser workspace tab (openTarget returns null),
      // so clicking the pill falls back cleanly to opening the modal.
      fireEvent.click(within(pill).getByRole('button', { name: /Open remote browser live view on Mac-mini/i }))
      expect(await screen.findByRole('dialog')).toHaveTextContent(/Remote Browser Live View/i)
      await waitFor(() => {
        expect(resolveSpy).toHaveBeenCalled()
      })
    } finally {
      window.desktopHost = previousHost
      vi.unstubAllGlobals()
      globalThis.WebSocket = originalWs
      resolveSpy.mockRestore()
      getConfigSpy.mockRestore()
      useBrowserUseStore.getState().reset()
      unregisterSideChatSession(sideSessionId)
      useSideChatStore.setState({ entries: {} })
      useServerConnectionStore.setState({
        activeMode: previousConn.activeMode,
        hostInfo: previousConn.hostInfo,
        capabilities: previousConn.capabilities,
      })
    }
  })

  it('lists a skill under Recently used after it was sent', async () => {
    const design = {
      kind: 'skill' as const, id: 'design', name: 'design', displayName: 'Design',
      description: 'Create interfaces', source: 'user', modelText: 'Use the Skill tool with skill: "design" for this request.',
    }
    mocks.listReferences.mockResolvedValue({ plugins: [], skills: [design] })
    render(<ChatInput compact />)

    fireEvent.click(screen.getByLabelText('Open composer tools'))
    fireEvent.click(await screen.findByRole('option', { name: /^Skills/ }))
    expect(screen.queryByText('Recently used')).not.toBeInTheDocument()
    fireEvent.click(await screen.findByRole('option', { name: /^All skills/ }))
    fireEvent.click(await screen.findByRole('option', { name: /Design/ }))
    await waitFor(() => expect(document.querySelector('[data-mention-kind="skill"]')).toBeInTheDocument())
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    expect(readRecentSkills()).toEqual(['design'])

    fireEvent.click(screen.getByLabelText('Open composer tools'))
    fireEvent.click(await screen.findByRole('option', { name: /^Skills/ }))
    expect(await screen.findByText('Recently used')).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /Design/ })).toBeInTheDocument()
  })

  it('inserts a selected @ file as an inline mention pill and sends its absolute path', async () => {
    mocks.search.mockResolvedValueOnce({
      currentPath: '/repo/backend/src',
      parentPath: '/repo/backend',
      query: 'conditions.py',
      entries: [
        { name: 'conditions.py', path: '/repo/backend/src/conditions.py', isDirectory: false },
      ],
    })

    render(<ChatInput compact />)

    const mention = '@backend/src/conditions.py'
    setComposerText(`${mention} 记一下这个文件讲了什么东西。`, mention.length)

    fireEvent.click(await screen.findByRole('option', { name: 'conditions.py' }))

    // The trigger text becomes an inline pill — no attachment chip is added.
    await waitFor(() => {
      expect(getComposerText()).toBe('@conditions.py 记一下这个文件讲了什么东西。')
    })
    expect(document.querySelector('.composer-mention')).toHaveTextContent('@conditions.py')
    expect(screen.queryByTestId('attachment-chip')).not.toBeInTheDocument()

    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })

    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
      type: 'user_message',
      content: '@"/repo/backend/src/conditions.py" 记一下这个文件讲了什么东西。',
      attachments: [],
    })
    const messages = useChatStore.getState().sessions[sessionId]?.messages ?? []
    expect(messages[messages.length - 1]).toMatchObject({
      type: 'user_text',
      content: '@conditions.py 记一下这个文件讲了什么东西。',
      modelContent: '@"/repo/backend/src/conditions.py" 记一下这个文件讲了什么东西。',
    })
    expect(getComposerText()).toBe('')
  })

  it('inserts queued inline workspace citations at the current cursor and keeps file context attached', async () => {
    render(<ChatInput compact />)

    setComposerText('请看实现', 2)

    act(() => {
      useChatStore.getState().queueComposerInsertion(sessionId, {
        text: '@"src/App.tsx"',
        reference: {
          kind: 'file',
          path: 'src/App.tsx',
          absolutePath: '/repo/src/App.tsx',
          name: 'App.tsx',
        },
      })
    })

    await waitFor(() => {
      expect(getComposerText()).toBe('请看 @"src/App.tsx" 实现')
    })
    expect(screen.getByText('App.tsx')).toBeInTheDocument()
    expect(useWorkspaceChatContextStore.getState().referencesBySession[sessionId]).toMatchObject([
      {
        kind: 'file',
        path: 'src/App.tsx',
        absolutePath: '/repo/src/App.tsx',
        name: 'App.tsx',
      },
    ])

    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })

    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
      type: 'user_message',
      content: '请看 @"src/App.tsx" 实现',
      attachments: [{
        type: 'file',
        name: 'App.tsx',
        path: '/repo/src/App.tsx',
        isDirectory: undefined,
        lineStart: undefined,
        lineEnd: undefined,
        note: undefined,
        quote: undefined,
      }],
    })
    const messages = useChatStore.getState().sessions[sessionId]?.messages ?? []
    expect(messages[messages.length - 1]).toMatchObject({
      type: 'user_text',
      content: '请看 @"src/App.tsx" 实现',
      modelContent: '@"/repo/src/App.tsx" 请看 @"src/App.tsx" 实现',
      attachments: [{ name: 'App.tsx', path: 'src/App.tsx' }],
    })
  })

  it('inserts a selected @ directory as an inline mention pill and sends its absolute path', async () => {
    mocks.search.mockResolvedValueOnce({
      currentPath: '/repo',
      parentPath: '/',
      query: 'backend',
      entries: [
        { name: 'backend', path: '/repo/backend', relativePath: 'backend', isDirectory: true },
      ],
    })

    render(<ChatInput compact />)

    setComposerText('@backend 讲一下这个目录。', '@backend'.length)

    fireEvent.click(await screen.findByRole('option', { name: /backend/i }))

    await waitFor(() => {
      expect(getComposerText()).toBe('@backend/ 讲一下这个目录。')
    })
    const pill = document.querySelector('.composer-mention')
    expect(pill).toHaveTextContent('@backend/')
    expect(pill).toHaveAttribute('data-mention-path', '/repo/backend')

    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })

    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
      type: 'user_message',
      content: '@"/repo/backend" 讲一下这个目录。',
      attachments: [],
    })
    const messages = useChatStore.getState().sessions[sessionId]?.messages ?? []
    expect(messages[messages.length - 1]).toMatchObject({
      type: 'user_text',
      content: '@backend/ 讲一下这个目录。',
      modelContent: '@"/repo/backend" 讲一下这个目录。',
    })
  })

  it('serializes only the pill when the same token also exists as literal text', async () => {
    mocks.search.mockResolvedValueOnce({
      currentPath: '/repo',
      parentPath: '/',
      query: 'main',
      entries: [
        { name: 'main.ts', path: '/repo/src/main.ts', isDirectory: false },
      ],
    })

    render(<ChatInput compact />)

    // The first `@main.ts` is literal text the user typed; only the second
    // one goes through the picker and becomes a pill.
    setComposerText('@main.ts 对比 @main', '@main.ts 对比 @main'.length)
    fireEvent.click(await screen.findByRole('option', { name: /main\.ts/ }))

    await waitFor(() => {
      expect(getComposerText()).toBe('@main.ts 对比 @main.ts ')
    })
    expect(document.querySelectorAll('.composer-mention')).toHaveLength(1)

    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })

    // The literal occurrence stays verbatim; the pill — and only the pill —
    // becomes the @"absolute path" form.
    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
      type: 'user_message',
      content: '@main.ts 对比 @"/repo/src/main.ts"',
      attachments: [],
    })
  })

  it('deletes a mention pill atomically with Backspace', async () => {
    mocks.search.mockResolvedValueOnce({
      currentPath: '/repo',
      parentPath: '/',
      query: 'backend',
      entries: [
        { name: 'backend', path: '/repo/backend', relativePath: 'backend', isDirectory: true },
      ],
    })

    render(<ChatInput compact />)

    setComposerText('看下 @backend 这个目录', '看下 @backend'.length)
    fireEvent.click(await screen.findByRole('option', { name: /backend/i }))

    await waitFor(() => {
      expect(getComposerText()).toBe('看下 @backend/ 这个目录')
    })

    // Keep the caret exactly where the real picker transition placed it:
    // after the separator space that insertion adds behind the atom. One
    // Backspace must remove that insertion unit, not consume the invisible
    // separator first and make the user press Backspace a second time.
    fireEvent.keyDown(getComposerElement(), { key: 'Backspace' })
    expect(getComposerText()).toBe('看下 这个目录')
    expect(document.querySelector('.composer-mention')).not.toBeInTheDocument()

    // Nothing to serialize any more: the path is gone from the model text too.
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
      type: 'user_message',
      content: '看下 这个目录',
      attachments: [],
    })
  })

  it('uses native desktop file paths instead of inlining selected files', async () => {
    installElectronFileHost()
    mocks.dialogOpen.mockResolvedValueOnce([
      '/Users/nanmi/tmp/large-a.log',
      'C:\\Users\\Nanmi\\Desktop\\large-b.zip',
    ])

    render(<ChatInput compact />)

    fireEvent.click(screen.getByLabelText('Open composer tools'))
    fireEvent.click(screen.getByText('Add files or photos'))

    expect(await screen.findByText('large-a.log')).toBeInTheDocument()
    expect(await screen.findByText('large-b.zip')).toBeInTheDocument()

    const input = getComposerElement()
    setComposerText('analyze these', 'analyze these'.length)
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
      type: 'user_message',
      content: 'analyze these',
      attachments: [
        expect.objectContaining({
          type: 'file',
          name: 'large-a.log',
          path: '/Users/nanmi/tmp/large-a.log',
          data: undefined,
        }),
        expect.objectContaining({
          type: 'file',
          name: 'large-b.zip',
          path: 'C:\\Users\\Nanmi\\Desktop\\large-b.zip',
          data: undefined,
        }),
      ],
    })
  })

  it('accepts native desktop file drops on the active session composer as path-only attachments', async () => {
    installElectronFileHost()

    render(<ChatInput compact />)

    const panel = screen.getByTestId('chat-input-panel')
    Object.defineProperty(panel, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        left: 0,
        top: 0,
        right: 640,
        bottom: 180,
        width: 640,
        height: 180,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    })

    await waitFor(() => {
      expect(mocks.webviewDragHandlers).toHaveLength(1)
    })

    act(() => {
      mocks.webviewDragHandlers[0]?.({
        payload: { type: 'over', position: { x: 24, y: 24 } },
      })
    })
    expect(screen.getByTestId('chat-input-drop-overlay')).toBeInTheDocument()

    act(() => {
      mocks.webviewDragHandlers[0]?.({
        payload: {
          type: 'drop',
          position: { x: 24, y: 24 },
          paths: ['/Users/nanmi/drop/large-a.log'],
        },
      })
    })

    expect(await screen.findByText('large-a.log')).toBeInTheDocument()
    expect(screen.queryByTestId('chat-input-drop-overlay')).not.toBeInTheDocument()

    const input = getComposerElement()
    setComposerText('analyze dropped file', 'analyze dropped file'.length)
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
      type: 'user_message',
      content: 'analyze dropped file',
      attachments: [
        expect.objectContaining({
          type: 'file',
          name: 'large-a.log',
          path: '/Users/nanmi/drop/large-a.log',
          data: undefined,
        }),
      ],
    })
  })

  it('pastes copied desktop files into the active session as path-only attachments', async () => {
    installElectronFileHost()
    const copiedFile = new File(['# Project notes'], 'ignored-name.md', { type: 'text/markdown' })
    Object.defineProperty(copiedFile, 'path', {
      configurable: true,
      value: 'C:\\Users\\Nanmi\\Desktop\\project-notes.md',
    })

    render(<ChatInput compact />)

    const input = getComposerElement()
    fireEvent.paste(input, {
      clipboardData: {
        files: [],
        // ProseMirror reads text data before consulting our paste handler, so
        // the stub has to answer like a real DataTransfer.
        getData: () => '',
        items: [{
          kind: 'file',
          type: 'text/markdown',
          getAsFile: () => copiedFile,
        }],
      },
    })

    expect(await screen.findByText('project-notes.md')).toBeInTheDocument()

    setComposerText('review this document', 'review this document'.length)
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
      type: 'user_message',
      content: 'review this document',
      attachments: [
        expect.objectContaining({
          type: 'file',
          name: 'project-notes.md',
          path: 'C:\\Users\\Nanmi\\Desktop\\project-notes.md',
          data: undefined,
        }),
      ],
    })
  })

  it('preserves Feishu-style paragraph breaks when pasting text', async () => {
    render(<ChatInput compact />)

    const input = getComposerElement()
    fireEvent.paste(input, {
      clipboardData: {
        files: [],
        items: [],
        types: ['text/plain', 'text/html'],
        getData: (type: string) => {
          if (type === 'text/plain') return '第一行\r\n第二行\r\n\r\n第四行'
          if (type === 'text/html') {
            return '<div><span>第一行</span></div><div><span>第二行</span></div><div><br></div><div><span>第四行</span></div>'
          }
          return ''
        },
      },
    })

    await waitFor(() => {
      expect(getComposerText()).toBe('第一行\n第二行\n\n第四行')
    })
  })

  it('ignores pasted files that finish loading after the prompt was sent', async () => {
    class DeferredFileReader {
      result: string | ArrayBuffer | null = null
      onload: ((event: ProgressEvent<FileReader>) => void) | null = null

      readAsDataURL(file: Blob) {
        pendingReaders.push({ reader: this, file })
      }
    }
    const pendingReaders: Array<{ reader: DeferredFileReader; file: Blob }> = []
    vi.stubGlobal('FileReader', DeferredFileReader)

    render(<ChatInput compact />)

    const input = getComposerElement()
    const file = new File(['image'], 'late.png', { type: 'image/png' })

    fireEvent.paste(input, {
      clipboardData: {
        files: [],
        // ProseMirror reads text data before consulting our paste handler, so
        // the stub has to answer like a real DataTransfer.
        getData: () => '',
        items: [{
          kind: 'file',
          type: 'image/png',
          getAsFile: () => file,
        }],
      },
    })
    expect(pendingReaders).toHaveLength(1)

    setComposerText('send now', 'send now'.length)
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
      type: 'user_message',
      content: 'send now',
      attachments: [],
    })

    act(() => {
      pendingReaders[0]!.reader.result = 'data:image/png;base64,LATE'
      pendingReaders[0]!.reader.onload?.({} as ProgressEvent<FileReader>)
    })

    await waitFor(() => {
      expect(screen.queryByAltText(/pasted-image-/)).not.toBeInTheDocument()
    })
  })

  it('keeps slash and @ popovers outside the drop target clipping context', async () => {
    mocks.search.mockResolvedValueOnce({
      currentPath: '/repo',
      parentPath: null,
      query: '',
      entries: [
        { name: 'README.md', path: '/repo/README.md', isDirectory: false },
      ],
    })

    render(<ChatInput compact />)

    const panel = screen.getByTestId('chat-input-panel')

    setComposerText('/mcp', 4)
    expect(await screen.findByRole('option', { name: '/mcp' })).toBeInTheDocument()
    expect(panel).toHaveClass('overflow-visible')
    expect(panel).not.toHaveClass('overflow-hidden')

    setComposerText('@readme', 7)
    expect(await screen.findByText('README.md')).toBeInTheDocument()
    expect(panel).toHaveClass('overflow-visible')
    expect(panel).not.toHaveClass('overflow-hidden')
  })

  it.each([320, 400, 529, 530, 640])('protects leading "+" and lets trailing controls flex cleanly in a %ipx desktop column', (width) => {
    stubComposerColumnWidth(width)
    render(<ChatInput compact />)
    expect(screen.getByTestId('chat-input-toolbar-leading')).toHaveClass('shrink-0')
    expect(screen.queryByTestId('composer-context-strip')).not.toBeInTheDocument()
    expect(screen.getByTestId('chat-input-toolbar-trailing')).toHaveClass('min-w-0', 'flex-1', 'justify-end')
    expect(screen.getByRole('button', { name: 'Run' })).toHaveClass('shrink-0')
  })

  it('uses larger icon-only mobile action buttons for browser H5 access', async () => {
    viewportMocks.isMobile = true
    mocks.search.mockResolvedValueOnce({
      currentPath: '/repo',
      parentPath: null,
      query: 'cond',
      entries: [
        { name: 'conditions.py', path: '/repo/conditions.py', isDirectory: false },
      ],
    })

    render(<ChatInput />)

    await waitFor(() => {
      expect(mocks.getGitInfo).toHaveBeenCalledWith(sessionId)
    })

    setComposerText('ship it', 7)

    expect(screen.getByRole('button', { name: 'Open composer tools' })).toHaveClass('h-11', 'w-11')
    expect(screen.getByRole('button', { name: 'Run' })).toHaveClass('h-11', 'w-11')
    expect(screen.queryByText('Run')).not.toBeInTheDocument()
    expect(screen.getByTestId('chat-input-shell')).toHaveClass('px-3')
    expect(screen.getByTestId('chat-input-shell').className).toContain('safe-area-inset-bottom')
    // `glass-panel--composer` carries the composer step of the shadow scale.
    // The phone branch used to swap it for a `shadow-[…]` utility, which loses
    // to `.glass-panel`'s own `box-shadow` on stylesheet order — so the phone
    // composer silently rendered the floating-overlay shadow instead.
    expect(screen.getByTestId('chat-input-panel')).toHaveClass('composer-glass')
    expect(screen.getByTestId('chat-input-panel')).toHaveClass('rounded-[var(--radius-2xl)]')
    expect(screen.getByTestId('chat-input-panel')).not.toHaveClass('rounded-b-none')
    expect(screen.getByTestId('chat-input-toolbar-leading')).toHaveClass('shrink-0', 'gap-1')
    expect(screen.getByTestId('chat-input-toolbar-trailing')).toHaveClass('min-w-0', 'flex-1', 'justify-end', 'gap-1')
    expect(screen.getByTestId('model-selector-shell')).toHaveClass('min-w-0', 'flex-1')

    setComposerText('@cond', 5)

    expect(await screen.findByText('conditions.py')).toBeInTheDocument()
    const fileSearchMenu = screen.getByRole('listbox', { name: 'References' })
    expect(fileSearchMenu).toHaveClass('min-w-0')
    expect(fileSearchMenu).not.toHaveClass('min-w-[480px]')
    expect(fileSearchMenu).not.toHaveTextContent('Navigate')
  })

  it('moves the low-frequency controls off the phone toolbar into the + sheet', async () => {
    viewportMocks.isMobile = true

    render(<ChatInput />)
    await waitFor(() => {
      expect(mocks.getGitInfo).toHaveBeenCalledWith(sessionId)
    })

    // Context usage stays mounted to keep tracking, but takes no toolbar slot.
    expect(screen.getByTestId('context-usage-indicator')).not.toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Open composer tools' }))
    const sheet = screen.getByTestId('mobile-composer-sheet')
    expect(within(sheet).getByRole('button', { name: /Execution Permissions/ })).toHaveTextContent('Ask permissions')
    // The phone sheet must not grab focus: that would throw the keyboard up
    // over the list that was just opened.
    expect(within(sheet).getByRole('combobox')).not.toHaveFocus()

    fireEvent.click(within(sheet).getByRole('button', { name: /^Context/ }))

    // One sheet at a time: the + sheet closes before the breakdown opens.
    expect(screen.queryByTestId('mobile-composer-sheet')).not.toBeInTheDocument()
    expect(await screen.findByTestId('context-usage-sheet')).toBeInTheDocument()
  })

  it('hands the phone composer slot to the approval bar while a request waits, and takes it back', async () => {
    viewportMocks.isMobile = true
    render(<ChatInput />)
    await waitFor(() => {
      expect(mocks.getGitInfo).toHaveBeenCalledWith(sessionId)
    })
    const request = { requestId: 'perm-1', toolName: 'Bash', toolUseId: 'toolu-1', input: { command: 'bun run build' } }

    act(() => {
      useChatStore.setState((state) => ({
        sessions: {
          ...state.sessions,
          [sessionId]: { ...state.sessions[sessionId]!, pendingPermission: request, pendingPermissions: { [request.requestId]: request } },
        },
      }))
    })
    expect(screen.getByTestId('mobile-approval-dock')).toHaveTextContent('bun run build')
    expect(screen.queryByTestId('chat-input-panel')).not.toBeInTheDocument()

    act(() => {
      useChatStore.setState((state) => ({
        sessions: {
          ...state.sessions,
          [sessionId]: { ...state.sessions[sessionId]!, pendingPermission: null, pendingPermissions: {} },
        },
      }))
    })
    expect(screen.queryByTestId('mobile-approval-dock')).not.toBeInTheDocument()
    expect(screen.getByTestId('chat-input-panel')).toBeInTheDocument()
  })

  it('leaves the desktop composer alone while a request waits, since the card is in the transcript', async () => {
    render(<ChatInput />)
    await waitFor(() => {
      expect(mocks.getGitInfo).toHaveBeenCalledWith(sessionId)
    })
    const request = { requestId: 'perm-1', toolName: 'Bash', toolUseId: 'toolu-1', input: { command: 'bun run build' } }
    act(() => {
      useChatStore.setState((state) => ({
        sessions: {
          ...state.sessions,
          [sessionId]: { ...state.sessions[sessionId]!, pendingPermission: request, pendingPermissions: { [request.requestId]: request } },
        },
      }))
    })
    expect(screen.queryByTestId('mobile-approval-dock')).not.toBeInTheDocument()
    expect(screen.getByTestId('chat-input-panel')).toBeInTheDocument()
  })

  it('keeps the active-session toolbar in flow so multiline caret cannot render behind controls', async () => {
    render(<ChatInput />)

    await waitFor(() => {
      expect(mocks.getGitInfo).toHaveBeenCalledWith(sessionId)
    })

    const input = screen.getByRole('textbox')
    const toolbar = screen.getByTestId('chat-input-toolbar')

    expect(toolbar).not.toHaveClass('absolute')
    expect(toolbar).toHaveClass('pt-1.5')
    expect(input).not.toHaveClass('pb-12')
    expect(input).not.toHaveClass('pb-14')
  })

  // The draft and the live session render the same composer, so the row that
  // carries the location, the permission mode and the model has to sit in the
  // same place in both. The live one used to weld itself to the panel edge
  // with `-mx-4 -mb-4`, which pulled every control 4px left and stretched the
  // divider across the panel the moment the first message landed.
  it('keeps the composer toolbar in place when a draft turns into a live session', async () => {
    const { unmount } = render(<ChatInput variant="hero" />)

    const draftToolbar = screen.getByTestId('chat-input-toolbar')
    const draftPanel = screen.getByTestId('chat-input-panel')
    const draftGeometry = { toolbar: draftToolbar.className, panel: draftPanel.className }
    expect(draftToolbar.className).not.toMatch(/-m[xy]-\d/)
    unmount()

    const live = render(<ChatInput variant="default" />)

    // Same row, same card: nothing shifts when the first message lands.
    expect(screen.getByTestId('chat-input-toolbar').className).toBe(draftGeometry.toolbar)
    expect(screen.getByTestId('chat-input-panel').className).toBe(draftGeometry.panel)
    live.unmount()

    // The narrow composer is the same card too; only the shell's outer
    // padding follows `compact`.
    render(<ChatInput compact />)

    expect(screen.getByTestId('chat-input-toolbar').className).toBe(draftGeometry.toolbar)
    expect(screen.getByTestId('chat-input-toolbar').className).not.toMatch(/-m[xy]-\d/)
  })

  // The hero row is `flex`, and a paragraph holding an unbreakable run (a
  // long URL, a hash) has a huge min-content size that `overflow-wrap:
  // break-word` does not shrink. Without `min-w-0` the flex item refuses to
  // shrink below it, so the whole editor grows past the panel's right border
  // and every line stops wrapping at the panel edge.
  it('keeps min-w-0 on the hero composer wrapper so unbreakable runs cannot widen it', async () => {
    render(<ChatInput variant="hero" />)

    await waitFor(() => {
      expect(mocks.getGitInfo).toHaveBeenCalledWith(sessionId)
    })

    const wrapper = getComposerElement().parentElement
    expect(wrapper).toHaveClass('flex-1')
    expect(wrapper).toHaveClass('min-w-0')
    expect(getComposerElement()).toHaveClass('chat-reading-text')
  })

  it.each([false, true])('shares the transcript reading width with compact=%s', (compact) => {
    const { container } = render(<ChatInput compact={compact} />)
    const readingColumn = Array.from(container.querySelectorAll('div')).find((element) =>
      element.classList.contains('max-w-[var(--chat-content-max-width)]'))
    expect(readingColumn).toBeTruthy()
    expect(readingColumn?.contains(getComposerElement())).toBe(true)
    expect(getComposerElement()).toHaveClass('chat-reading-text')
  })

  it('uses Shift+Enter for a newline when Enter is the configured send shortcut', async () => {
    useSettingsStore.setState({
      chatSendBehavior: 'enter',
    })

    render(<ChatInput />)

    await waitFor(() => {
      expect(mocks.getGitInfo).toHaveBeenCalledWith(sessionId)
    })

    const input = getComposerElement()
    setComposerText('firstsecond', 5)

    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })

    expect(mocks.wsSend).not.toHaveBeenCalled()
    expect(getComposerText()).toBe('first\nsecond')

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
      type: 'user_message',
      content: 'first\nsecond',
      attachments: [],
    })
  })

  it.each([
    ['Ctrl+Enter', { ctrlKey: true }],
    ['Command+Enter', { metaKey: true }],
  ])('uses Enter or Shift+Enter for newlines and %s to send when configured', async (_shortcut, modifier) => {
    useSettingsStore.setState({
      chatSendBehavior: 'modifierEnter',
    })

    render(<ChatInput />)

    await waitFor(() => {
      expect(mocks.getGitInfo).toHaveBeenCalledWith(sessionId)
    })

    const input = getComposerElement()
    setComposerText('firstsecond', 5)

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(mocks.wsSend).not.toHaveBeenCalled()
    expect(getComposerText()).toBe('first\nsecond')

    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    expect(mocks.wsSend).not.toHaveBeenCalled()
    expect(getComposerText()).toBe('first\n\nsecond')

    fireEvent.keyDown(input, { key: 'Enter', ...modifier })
    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
      type: 'user_message',
      content: 'first\n\nsecond',
      attachments: [],
    })
  })

  it('opens the model selector for /model without sending a user message', async () => {
    useSettingsStore.setState({
      chatSendBehavior: 'enter',
    })

    render(<ChatInput />)

    await waitFor(() => {
      expect(mocks.getGitInfo).toHaveBeenCalledWith(sessionId)
    })

    const input = getComposerElement()
    setComposerText('/model', 6)

    fireEvent.keyDown(input, { key: 'Enter' })

    expect(mocks.wsSend).not.toHaveBeenCalled()
    expect(await screen.findByTestId('model-selector-dropdown')).toHaveTextContent('Model selector opened')
    expect(getComposerText()).toBe('')
  })

  it('opens actionable /save-workflow help locally without creating a silent user turn', async () => {
    useSettingsStore.setState({ chatSendBehavior: 'enter' })
    render(<ChatInput />)

    const beforeMessages = useChatStore.getState().sessions[sessionId]!.messages
    setComposerText('/save-workflow', '/save-workflow'.length)
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })

    expect(mocks.wsSend).not.toHaveBeenCalled()
    expect(await screen.findByText('Save workflow')).toBeInTheDocument()
    expect(screen.getByText(/Complete a workflow in this session/)).toBeInTheDocument()
    expect(useChatStore.getState().sessions[sessionId]!.messages).toBe(beforeMessages)
    expect(getComposerText()).toBe('')
  })

  it('saves a completed runtime workflow through the composer command', async () => {
    useSettingsStore.setState({ chatSendBehavior: 'enter' })
    const runId = 'wf_save-flow-abc'
    act(() => {
      const handle = useChatStore.getState().handleServerMessage
      handle(sessionId, {
        type: 'system_notification',
        subtype: 'task_started',
        data: {
          task_id: 'workflow-save-flow',
          task_type: 'local_workflow',
          workflow_name: 'generated-audit',
          workflow_run_id: runId,
        },
      })
      handle(sessionId, {
        type: 'system_notification',
        subtype: 'task_progress',
        data: {
          task_id: 'workflow-save-flow',
          workflow_run_id: runId,
          workflow_progress: [
            { type: 'workflow_phase', index: 1, title: 'Scan' },
            {
              type: 'workflow_agent',
              index: 1,
              label: 'scan routes',
              state: 'done',
              phaseIndex: 1,
              agentId: 'agent-save-flow',
            },
          ],
        },
      })
      handle(sessionId, {
        type: 'system_notification',
        subtype: 'task_notification',
        data: {
          task_id: 'workflow-save-flow',
          workflow_run_id: runId,
          status: 'completed',
        },
      })
    })

    const script = [
      "export const meta = { name: 'generated-audit', description: 'Audit routes' }",
      "return await agent('scan routes')",
    ].join('\n')
    const getRun = vi.spyOn(workflowsApi, 'getRun').mockResolvedValue({
      runId,
      sessionId,
      workflowName: 'generated-audit',
      scriptPath: '/tmp/generated-audit.js',
      startedAt: 1,
      completedAgents: 1,
      status: 'completed',
      script,
      agents: [],
    })
    const save = vi.spyOn(workflowsApi, 'save').mockResolvedValue({
      ok: true,
      name: 'release-audit',
      filePath: '/repo/.claude/workflows/release-audit.js',
    })

    render(<ChatInput />)
    setComposerText('/save-workflow', '/save-workflow'.length)
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })

    await waitFor(() => expect(getRun).toHaveBeenCalledWith(sessionId, runId))
    fireEvent.change(
      await screen.findByRole('textbox', { name: 'Command name' }),
      { target: { value: 'release-audit' } },
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save workflow' }))

    await waitFor(() => {
      expect(save).toHaveBeenCalledWith(
        script,
        'project',
        '/repo',
        'release-audit',
      )
    })
    expect(await screen.findByText(/Start a new session and run \/release-audit/)).toBeInTheDocument()
    expect(mocks.wsSend).not.toHaveBeenCalledWith(
      sessionId,
      expect.objectContaining({ type: 'user_message' }),
    )
  })

  it('submits /clear from an active session instead of completing it to /goal', async () => {
    render(<ChatInput />)

    setComposerText('/clear', 6)
    expect(await screen.findByRole('option', { name: '/clear' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: '/goal' })).not.toBeInTheDocument()

    act(() => fireEvent.keyDown(getComposerElement(), { key: 'Enter' }))
    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
      type: 'user_message', content: '/clear', attachments: [],
    })
  })

  it('prioritizes active-session slash commands by command name when filtering', async () => {
    useChatStore.setState({
      sessions: {
        [sessionId]: {
          ...useChatStore.getState().sessions[sessionId]!,
          slashCommands: [
            {
              name: 'agent-team-orchestrator',
              description: 'Agent Teams can use Subagent orchestration.',
              kind: 'skill',
              source: 'user',
            },
            {
              name: 'lark-calendar',
              description: 'Includes suggestion helpers.',
              kind: 'skill',
              source: 'user',
            },
            {
              name: 'superpowers:brainstorming',
              description: 'Creative work planning.',
              kind: 'skill',
              source: 'user',
            },
          ],
        },
      },
    })

    render(<ChatInput />)

    await waitFor(() => {
      expect(mocks.getGitInfo).toHaveBeenCalledWith(sessionId)
    })

    setComposerText('/su', 3)

    await waitFor(() => {
      const commandButtons = screen
        .getAllByRole('option')
        .filter((option) => option.textContent?.includes('Creative work planning.'))
      expect(commandButtons[0]).toHaveTextContent('superpowers:brainstorming')
      expect(commandButtons[0]).toHaveTextContent('Personal')
    })
  })

  it('groups commands before skills and shows each skill source accurately', async () => {
    useChatStore.setState({
      sessions: {
        [sessionId]: {
          ...useChatStore.getState().sessions[sessionId]!,
          slashCommands: [
            {
              name: 'future-native-command',
              description: 'A CLI command unknown to this desktop build.',
              kind: 'command',
            },
            {
              name: 'audit',
              description: 'Audit product UX.',
              kind: 'skill',
              source: 'project',
            },
            {
              name: 'drawing:render',
              description: 'Render an illustration.',
              kind: 'skill',
              source: 'plugin',
            },
          ],
        },
      },
    })

    render(<ChatInput />)

    setComposerText('/a', 2)

    const systemCommand = await screen.findByRole('option', { name: '/status' })
    const futureNativeCommand = screen.getByText('/future-native-command')
    const skillsHeading = screen.getByText('Skills')
    const projectSkill = screen.getByText('audit')
    const pluginSkill = screen.getByText('drawing:render')
    const listbox = screen.getByRole('listbox', { name: 'Slash commands' })
    const combobox = screen.getByRole('combobox')

    expect(systemCommand.compareDocumentPosition(skillsHeading)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    expect(futureNativeCommand.compareDocumentPosition(skillsHeading)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    expect(skillsHeading.compareDocumentPosition(projectSkill)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    expect(projectSkill.closest('[role="option"]')).toHaveTextContent('Project')
    expect(pluginSkill.closest('[role="option"]')).toHaveTextContent('Plugin')
    expect(combobox).toHaveAttribute('aria-controls', listbox.id)
    expect(combobox).toHaveAttribute(
      'aria-activedescendant',
      screen.getAllByRole('option')[0]!.id,
    )
  })

  it('offers active agents as slash entries that insert /agent with the selected type', async () => {
    mocks.listAgents.mockResolvedValue({
      activeAgents: [
        {
          agentType: 'debugger',
          description: 'Debug failures',
          modelDisplay: 'OPUS',
          source: 'userSettings',
          isActive: true,
        },
      ],
      allAgents: [],
    })

    render(<ChatInput />)

    await waitFor(() => {
      expect(mocks.listAgents).toHaveBeenCalledWith('/repo')
    })

    setComposerText('/debug', 6)

    const agentOption = await screen.findByText('/agent debugger')
    fireEvent.click(agentOption)

    expect(getComposerText()).toBe('/agent debugger ')
  })

  it('selects a highlighted agent entry from /agent without sending until the configured send shortcut is used', async () => {
    useSettingsStore.setState({
      chatSendBehavior: 'modifierEnter',
    })
    mocks.listAgents.mockResolvedValue({
      activeAgents: [
        {
          agentType: 'debugger',
          description: 'Debug failures',
          modelDisplay: 'OPUS',
          source: 'userSettings',
          isActive: true,
        },
      ],
      allAgents: [],
    })

    render(<ChatInput />)

    await waitFor(() => {
      expect(mocks.listAgents).toHaveBeenCalledWith('/repo')
    })

    const input = getComposerElement()
    setComposerText('/agent', 6)

    await screen.findByText('/agent debugger')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(getComposerText()).toBe('/agent debugger ')
    expect(mocks.wsSend).not.toHaveBeenCalled()

    const prompt = '/agent debugger investigate this failure'
    setComposerText(prompt, prompt.length)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(mocks.wsSend).not.toHaveBeenCalled()

    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true })
    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
      type: 'user_message',
      content: prompt,
      attachments: [],
    })
  })

  it('highlights only actionable ultracode tokens and follows the persisted setting in both directions', async () => {
    const updateUser = vi.spyOn(settingsApi, 'updateUser').mockResolvedValue({ ok: true })

    try {
      render(<ChatInput />)

      const highlightedKeywords = () =>
        Array.from(document.querySelectorAll('[data-workflow-keyword="true"]'))
          .map((element) => element.textContent)

      const complexPrompt = 'ultracode：audit routes, error propagation, and missing tests with several agents'
      setComposerText(complexPrompt, complexPrompt.length)
      await waitFor(() => {
        expect(highlightedKeywords()).toEqual(['ultracode'])
      })

      for (const literalPrompt of [
        '```text\nultracode\n```',
        'explain "ultracode" without running it',
        'open docs/ultracode/readme.md',
        'pass --ultracode to the CLI',
        'inspect the ultracode-runner package',
      ]) {
        setComposerText(literalPrompt, literalPrompt.length)
        await waitFor(() => {
          expect(highlightedKeywords()).toEqual([])
        })
      }

      setComposerText(complexPrompt, complexPrompt.length)
      await waitFor(() => {
        expect(highlightedKeywords()).toEqual(['ultracode'])
      })

      await act(async () => {
        await useSettingsStore.getState().setWorkflowKeywordTriggerEnabled(false)
      })
      await waitFor(() => {
        expect(highlightedKeywords()).toEqual([])
      })

      await act(async () => {
        await useSettingsStore.getState().setWorkflowKeywordTriggerEnabled(true)
      })
      await waitFor(() => {
        expect(highlightedKeywords()).toEqual(['ultracode'])
      })

      fireEvent.click(screen.getByRole('button', { name: 'Run' }))
      expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
        type: 'user_message',
        content: complexPrompt,
        attachments: [],
      })
      expect(updateUser).toHaveBeenNthCalledWith(1, { workflowKeywordTriggerEnabled: false })
      expect(updateUser).toHaveBeenNthCalledWith(2, { workflowKeywordTriggerEnabled: true })
    } finally {
      updateUser.mockRestore()
    }
  })

  describe('prompt suggestions', () => {
    const ghost = () => getComposerElement().querySelector('[data-prompt-suggestion]')

    function offerSuggestion(suggestion: string) {
      act(() => {
        useSettingsStore.setState({ nextPromptSuggestionsEnabled: true })
        useChatStore.getState().handleServerMessage(sessionId, { type: 'prompt_suggestion', suggestion })
      })
    }

    beforeEach(() => {
      useSettingsStore.setState({ chatSendBehavior: 'enter' })
    })

    afterEach(() => {
      useSettingsStore.setState({ nextPromptSuggestionsEnabled: false })
    })

    it('shows the predicted prompt as ghost text and Tab fills the draft without sending it', () => {
      render(<ChatInput />)
      offerSuggestion('run the tests')

      expect(ghost()).toHaveTextContent('run the tests')
      expect(ghost()?.querySelector('kbd')).toHaveTextContent('Tab')
      expect(ghost()).toHaveAttribute('aria-hidden', 'true')
      // The ghost takes the placeholder's line instead of overlapping it.
      expect(getComposerElement()).toHaveAttribute('data-placeholder', '')

      fireEvent.keyDown(getComposerElement(), { key: 'Tab' })

      expect(getComposerText()).toBe('run the tests')
      expect(ghost()).toBeNull()
      expect(mocks.wsSend).not.toHaveBeenCalled()

      fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
      expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
        type: 'user_message',
        content: 'run the tests',
        attachments: [],
      })
      expect(useChatStore.getState().sessions[sessionId]?.promptSuggestion).toBeNull()
    })

    it('accepts with ArrowRight, hides while typing, comes back on an empty draft, and Esc dismisses it', () => {
      render(<ChatInput />)
      offerSuggestion('commit this')

      fireEvent.keyDown(getComposerElement(), { key: 'ArrowRight' })
      expect(getComposerText()).toBe('commit this')
      expect(ghost()).toBeNull()

      setComposerText('')
      expect(ghost()).toHaveTextContent('commit this')
      setComposerText('n')
      expect(ghost()).toBeNull()
      // Tab on a non-empty draft is not an accept.
      fireEvent.keyDown(getComposerElement(), { key: 'Tab' })
      expect(getComposerText()).toBe('n')
      setComposerText('')
      expect(ghost()).toHaveTextContent('commit this')

      fireEvent.keyDown(getComposerElement(), { key: 'Escape' })
      expect(ghost()).toBeNull()
      expect(useChatStore.getState().sessions[sessionId]?.promptSuggestion).toBeNull()
      fireEvent.keyDown(getComposerElement(), { key: 'Tab' })
      expect(getComposerText()).toBe('')
      expect(mocks.wsSend).not.toHaveBeenCalled()
    })

    it('never sends the suggestion from Enter on an empty draft', () => {
      render(<ChatInput />)
      offerSuggestion('push it')

      fireEvent.keyDown(getComposerElement(), { key: 'Enter' })

      expect(mocks.wsSend).not.toHaveBeenCalled()
      expect(getComposerText()).toBe('')
      expect(ghost()).toHaveTextContent('push it')
    })

    it('stays hidden while the setting is off, a modifier is held, or the composer tools menu owns Tab', () => {
      render(<ChatInput />)
      offerSuggestion('run the tests')
      act(() => useSettingsStore.setState({ nextPromptSuggestionsEnabled: false }))
      expect(ghost()).toBeNull()
      fireEvent.keyDown(getComposerElement(), { key: 'Tab' })
      expect(getComposerText()).toBe('')

      act(() => useSettingsStore.setState({ nextPromptSuggestionsEnabled: true }))
      expect(ghost()).toHaveTextContent('run the tests')
      fireEvent.keyDown(getComposerElement(), { key: 'Tab', shiftKey: true })
      expect(getComposerText()).toBe('')

      fireEvent.click(screen.getByLabelText('Open composer tools'))
      expect(ghost()).toBeNull()
      fireEvent.keyDown(getComposerElement(), { key: 'Tab' })
      expect(getComposerText()).toBe('')
    })
  })

  describe('voice input', () => {
    let finishTranscription: (text: string) => void
    const recording = () => ({
      getLevel: vi.fn(() => 0),
      stop: vi.fn(async () => ({ wav: new Blob(['wav']), seconds: 2 })),
      cancel: vi.fn(),
    })

    function armVoice() {
      mocks.voiceSupported.mockReturnValue(true)
      useVoiceInputStore.setState({
        catalog: {
          supported: true,
          providers: [{
            info: { id: 'sensevoice-local', name: 'SenseVoice', location: 'local', languages: ['auto', 'zh'] },
            preparation: { phase: 'ready' },
          }],
          preferences: { enabled: true, providerId: 'sensevoice-local', language: 'zh', downloadSource: 'auto', correctionEnabled: false, correctionProviderId: null, correctionModelId: null },
          limits: { maxAudioSeconds: 60, maxAudioBytes: 1_000_000 },
          correction: { defaultTarget: null, target: null },
        },
      })
      mocks.voiceStartRecording.mockImplementation(async () => activeRecording)
      mocks.voiceTranscribe.mockImplementation(() => new Promise((resolve) => {
        finishTranscription = (text) => resolve({ text, audioSeconds: 2, inferenceSeconds: 0.1 })
      }))
    }

    let activeRecording: ReturnType<typeof recording>

    async function dictate() {
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /^Dictate( \(.+\))?$/ }))
      })
      await act(async () => {
        fireEvent.click(await screen.findByRole('button', { name: 'Stop recording and transcribe' }))
      })
      await screen.findByRole('button', { name: 'Transcribing…' })
    }

    beforeEach(() => {
      activeRecording = recording()
      armVoice()
      // Voice input exists only in the desktop app.
      window.desktopHost = { ...browserHost, kind: 'electron', isDesktop: true }
      // jsdom has no canvas; the recording bar's trace draws nothing without one.
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    })

    it('puts the microphone between the model picker and the send button', () => {
      render(<ChatInput />)

      const trailing = screen.getByTestId('chat-input-toolbar-trailing')
      const order = Array.from(trailing.children).map((child) => (child as HTMLElement).dataset.testid ?? child.textContent)
      const model = order.indexOf('model-selector-shell')
      const voice = order.indexOf('voice-input')
      expect(model).toBeGreaterThanOrEqual(0)
      expect(voice).toBe(model + 1)
      expect(trailing.lastElementChild).toBe(screen.getByRole('button', { name: 'Run' }))
    })

    it('hides the predicted prompt while recording so Tab cannot mix it into the transcript', async () => {
      const ghost = () => getComposerElement().querySelector('[data-prompt-suggestion]')
      render(<ChatInput />)
      act(() => {
        useSettingsStore.setState({ nextPromptSuggestionsEnabled: true })
        useChatStore.getState().handleServerMessage(sessionId, { type: 'prompt_suggestion', suggestion: '跑一下测试' })
      })
      try {
        expect(ghost()).not.toBeNull()

        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: /^Dictate( \(.+\))?$/ }))
        })
        expect(ghost()).toBeNull()
        fireEvent.keyDown(getComposerElement(), { key: 'Tab' })
        expect(getComposerText()).toBe('')

        fireEvent.click(screen.getByRole('button', { name: 'Cancel recording (Esc)' }))
        expect(ghost()).not.toBeNull()
      } finally {
        useSettingsStore.setState({ nextPromptSuggestionsEnabled: false })
      }
    })

    it('does not render the microphone until dictation is ready', () => {
      useVoiceInputStore.setState({
        catalog: { ...useVoiceInputStore.getState().catalog!, preferences: { enabled: false, providerId: 'sensevoice-local', language: 'zh', downloadSource: 'auto', correctionEnabled: false, correctionProviderId: null, correctionModelId: null } },
      })
      render(<ChatInput />)
      expect(screen.queryByTestId('voice-input')).toBeNull()
    })

    it('does not render the microphone in the browser (H5)', () => {
      Reflect.deleteProperty(window, 'desktopHost')
      render(<ChatInput />)
      expect(screen.queryByTestId('voice-input')).toBeNull()
    })

    it('writes dictated text at the caret without sending anything', async () => {
      render(<ChatInput />)
      setComposerText('ab', 1)
      vi.spyOn(getComposerView(), 'hasFocus').mockReturnValue(true)
      setComposerSelection(1)

      await dictate()
      await act(async () => {
        finishTranscription('你好')
      })

      expect(getComposerText()).toBe('a你好b')
      expect(mocks.wsSend).not.toHaveBeenCalled()
    })

    it('hands the toolbar row to the recording bar and gives it back', async () => {
      render(<ChatInput />)
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /^Dictate( \(.+\))?$/ }))
      })

      expect(screen.getByTestId('voice-recording-bar')).toBeVisible()
      expect(screen.getByTestId('chat-input-toolbar-leading')).not.toBeVisible()
      expect(screen.getByTestId('chat-input-toolbar-trailing')).not.toBeVisible()
      // Hidden, not unmounted: the model picker keeps its own state.
      expect(screen.getByTestId('model-selector-shell')).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: 'Cancel recording (Esc)' }))

      expect(screen.queryByTestId('voice-recording-bar')).toBeNull()
      expect(screen.getByTestId('chat-input-toolbar-trailing')).toBeVisible()
      expect(screen.getByRole('button', { name: /^Dictate( \(.+\))?$/ })).toBeVisible()
    })

    it('sends the dictated text through the composer\'s own send path', async () => {
      render(<ChatInput />)
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /^Dictate( \(.+\))?$/ }))
      })
      await act(async () => {
        fireEvent.click(await screen.findByRole('button', { name: 'Transcribe and send' }))
      })
      expect(mocks.wsSend).not.toHaveBeenCalled()

      await act(async () => {
        finishTranscription('你好')
      })

      expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, expect.objectContaining({
        type: 'user_message',
        content: '你好',
      }))
      expect(getComposerText()).toBe('')
    })

    it('keeps the text aside when the message was sent while it was being recognised', async () => {
      useSettingsStore.setState({ chatSendBehavior: 'enter' })
      render(<ChatInput />)
      setComposerText('question')

      await dictate()
      // The send button is hidden behind the recording bar; Enter still sends.
      fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
      expect(getComposerText()).toBe('')
      await act(async () => {
        finishTranscription('late words')
      })

      // The draft looked identical (empty) before and after, but it is a
      // different draft; the text waits for the user instead of landing in it.
      expect(getComposerText()).toBe('')
      expect(screen.getByTestId('voice-input-pending-text')).toHaveTextContent('late words')
    })

    it('holds a result that arrives during an IME composition in the composer', async () => {
      render(<ChatInput />)
      await dictate()

      fireEvent.compositionStart(getComposerElement())
      await act(async () => {
        finishTranscription('你好')
      })

      expect(getComposerText()).toBe('')
      expect(screen.getByTestId('voice-input-pending-text')).toHaveTextContent('你好')
    })

    it('yields the microphone to a pending question and restores it afterwards', () => {
      render(<ChatInput />)
      expect(screen.getByTestId('voice-input')).toBeVisible()
      const session = useChatStore.getState().sessions[sessionId]!
      act(() => useChatStore.setState({ sessions: {
        [sessionId]: {
          ...session, chatState: 'permission_pending',
          pendingPermission: { requestId: 'ask', toolUseId: 'tool', toolName: 'AskUserQuestion', input: {} },
        },
      } }))
      expect(screen.queryByTestId('voice-input')).toBeNull()
      act(() => useChatStore.setState({ sessions: { [sessionId]: session } }))
      expect(screen.getByTestId('voice-input')).toBeVisible()
    })

    it('abandons the recording when the composer is hidden', async () => {
      const { rerender } = render(<ChatInput sessionId={sessionId} />)
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /^Dictate( \(.+\))?$/ }))
      })
      await screen.findByRole('button', { name: 'Stop recording and transcribe' })

      rerender(<ChatInput sessionId={sessionId} visible={false} />)

      expect(activeRecording.cancel).toHaveBeenCalledTimes(1)
    })
  })

  it('docks queued messages as a top seam banner and morphs the circular CTA when drafting mid-turn', async () => {
    useChatStore.setState({
      sessions: {
        [sessionId]: {
          ...useChatStore.getState().sessions[sessionId]!,
          chatState: 'streaming',
        },
      },
    })

    render(<ChatInput />)

    // Empty draft while streaming: single Stop key.
    const stopOnly = screen.getByRole('button', { name: 'Stop' })
    expect(stopOnly).toHaveClass('control-bevel-cta', 'h-9', 'w-9', 'rounded-[var(--radius-key)]')
    expect(screen.queryByRole('button', { name: 'Run' })).not.toBeInTheDocument()

    // Typing mid-turn morphs the single key into Queue/Send instead of showing two buttons.
    setComposerText('follow-up steer', 15)
    const queueBtn = screen.getByRole('button', { name: 'Run' })
    expect(queueBtn).toHaveClass('control-bevel-cta', 'v6c-send-btn', 'h-9', 'w-9', 'rounded-[var(--radius-key)]')
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()

    // Clearing the draft switches the single key straight back to Stop.
    setComposerText('', 0)
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Run' })).not.toBeInTheDocument()

    // Re-typing and clicking Queue docks the message into the top `.composer-seam-above` banner
    // and returns the single key to Stop once the draft clears.
    setComposerText('follow-up steer', 15)
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))
    const banner = await screen.findByTestId('pending-user-message-list')
    expect(banner).toHaveClass('surface-glass', 'composer-seam-above', 'rounded-t-[var(--radius-2xl)]')
    expect(screen.getByTestId('chat-input-panel')).not.toContainElement(banner)
    expect(banner).toHaveTextContent('follow-up steer')
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Run' })).not.toBeInTheDocument()
  })

  it('locks ModelSelector to Antigravity, limits permission modes, and uses authoritative slashCommands on Antigravity sessions', async () => {
    useSessionStore.setState({
      sessions: [{
        id: sessionId,
        title: 'AG Session',
        createdAt: '2026-11-26T00:00:00.000Z',
        modifiedAt: '2026-11-26T00:00:00.000Z',
        messageCount: 1,
        projectPath: '/repo',
        projectRoot: '/repo',
        workDir: '/repo',
        workDirExists: true,
        runtimeProviderId: 'antigravity-acp',
        runtimeModelId: 'gemini-3.8-pro',
      }],
    })
    useSessionRuntimeStore.getState().setSelection(sessionId, {
      providerId: 'antigravity-acp',
      modelId: 'gemini-3.8-pro',
      effortLevel: 'high',
    })
    useChatStore.setState({
      sessions: {
        [sessionId]: {
          ...useChatStore.getState().sessions[sessionId]!,
          slashCommands: [
            { name: 'plan', description: 'Plan mode' },
            { name: 'swarm', description: 'Run swarm' },
          ],
        },
      },
    })

    render(<ChatInput sessionId={sessionId} />)

    expect(screen.getByTestId('model-selector-shell')).toHaveAttribute('data-locked-provider-id', 'antigravity-acp')
    expect(screen.getByTestId('permission-mode-selector')).toHaveAttribute('data-allowed-modes', 'default,acceptEdits,auto,plan,bypassPermissions')

    setComposerText('/', 1)
    await waitFor(() => {
      expect(screen.getByText('/swarm')).toBeInTheDocument()
      expect(screen.getByText('/plan')).toBeInTheDocument()
      expect(screen.getByText('/btw')).toBeInTheDocument()
    })
    expect(screen.queryByText('/doctor')).not.toBeInTheDocument()
  })

  it('lists /btw in non-empty Antigravity sessions, hides it when empty, and routes /btw to side chat without interrupting main turns', async () => {
    useSessionStore.setState({
      sessions: [{
        id: sessionId,
        title: 'Antigravity Session',
        createdAt: '2026-11-27T00:00:00.000Z',
        modifiedAt: '2026-11-27T00:00:00.000Z',
        messageCount: 0,
        projectPath: '/repo',
        projectRoot: '/repo',
        workDir: '/repo',
        workDirExists: true,
        runtimeProviderId: 'antigravity-acp',
        runtimeModelId: 'gemini-4-neon',
      }],
    })
    useSessionRuntimeStore.getState().setSelection(sessionId, {
      providerId: 'antigravity-acp',
      modelId: 'gemini-4-neon',
      effortLevel: 'high',
    })
    useChatStore.setState({
      sessions: {
        [sessionId]: {
          ...useChatStore.getState().sessions[sessionId]!,
          messages: [],
          chatState: 'idle',
          slashCommands: [],
        },
      },
    })

    render(<ChatInput sessionId={sessionId} />)

    const btwOptions = () => screen.queryAllByRole('option').filter(option => option.textContent?.startsWith('/btw'))
    setComposerText('/bt', 3)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    expect(btwOptions()).toEqual([])

    act(() => {
      useChatStore.setState(state => ({
        sessions: {
          [sessionId]: {
            ...state.sessions[sessionId]!,
            chatState: 'streaming',
            messages: [{ id: 'agy-1', type: 'user_text', content: 'build auth', timestamp: 1 }],
          },
        },
      }))
    })
    setComposerText('', 0)
    setComposerText('/bt', 3)
    await waitFor(() => expect(btwOptions()).toHaveLength(1))
    expect(btwOptions()[0]!.textContent).toContain('[question]')

    setComposerText('/btw Why did we choose JWT?', 27)
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    await waitFor(() => expect(mocks.sideOpen).toHaveBeenCalledWith(sessionId, { question: 'Why did we choose JWT?', submit: true }))
    expect(mocks.wsSend).not.toHaveBeenCalledWith(sessionId, expect.objectContaining({ type: 'user_message' }))
    expect(useChatStore.getState().sessions[sessionId]?.queuedUserMessages ?? []).toEqual([])
    expect(getComposerText()).toBe('')
  })

  it('locks ModelSelector to Antigravity and limits permission modes inside an Antigravity side chat composer', async () => {
    const childId = 'side-agy-composer'
    useSideChatStore.setState({
      entries: {
        [childId]: {
          sessionId: childId,
          parentSessionId: sessionId,
          workDir: '/repo',
          title: 'Side chat',
          ephemeral: true,
          runtimeProviderId: 'antigravity-acp',
          runtimeModelId: 'gemini-4-neon',
          effortLevel: 'high',
        },
      },
    })
    useChatStore.setState(state => ({
      sessions: {
        ...state.sessions,
        [childId]: {
          ...useChatStore.getState().getSession(childId),
          messages: [{ id: 'side-m1', type: 'user_text', content: 'Side Q1', timestamp: 1 }],
        },
      },
    }))

    render(<ChatInput sessionId={childId} compact />)

    expect(screen.getByTestId('model-selector-shell')).toHaveAttribute('data-locked-provider-id', 'antigravity-acp')
    expect(screen.getByTestId('permission-mode-selector')).toHaveAttribute('data-allowed-modes', 'default,acceptEdits,auto,plan,bypassPermissions')

    // Typing /btw inside a side chat stays aligned with Claude Code and targets the parent session (reusing this side chat)
    setComposerText('/btw Follow-up', 14)
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    await waitFor(() => expect(mocks.sideOpen).toHaveBeenCalledWith(sessionId, { question: 'Follow-up', submit: true }))
  })

  it('merges Antigravity built-in commands with cold-start AGY skills and inserts plain /skill text instead of Claude mentions', async () => {
    mocks.listReferences.mockResolvedValue({
      skills: [{
        kind: 'skill',
        id: 'skill-vetter',
        name: 'skill-vetter',
        displayName: 'Skill Vetter',
        description: 'Claude mention version',
        source: 'user',
        modelText: 'Use the Skill tool with skill: "skill-vetter" for this request.',
      }],
      plugins: [],
    })
    useSessionStore.setState({
      sessions: [{
        id: sessionId,
        title: 'AG Cold Start',
        createdAt: '2026-11-26T00:00:00.000Z',
        modifiedAt: '2026-11-26T00:00:00.000Z',
        messageCount: 1,
        projectPath: '/repo',
        projectRoot: '/repo',
        workDir: '/repo',
        workDirExists: true,
        runtimeProviderId: 'antigravity-acp',
        runtimeModelId: 'gemini-3.8-pro',
      }],
    })
    useSessionRuntimeStore.getState().setSelection(sessionId, {
      providerId: 'antigravity-acp',
      modelId: 'gemini-3.8-pro',
      effortLevel: 'high',
    })
    useChatStore.setState({
      sessions: {
        [sessionId]: {
          ...useChatStore.getState().sessions[sessionId]!,
          slashCommands: [
            { name: 'skill-vetter', description: 'Vet skills for AGY', kind: 'skill', source: 'user' },
          ],
        },
      },
    })

    render(<ChatInput sessionId={sessionId} />)

    setComposerText('/skill', 6)
    const option = await screen.findByRole('option', { name: 'skill-vetter' })
    expect(option).toBeInTheDocument()
    fireEvent.click(option)

    await waitFor(() => {
      expect(getComposerText()).toBe('/skill-vetter ')
    })
    expect(document.querySelector('.composer-mention')).toBeNull()
  })

  it('passes modelId and effortLevel from sessionRuntimeStore to createSession when replacing an empty Antigravity session', async () => {
    installElectronFileHost()
    mocks.dialogOpen.mockResolvedValueOnce('/other')
    mocks.create.mockResolvedValueOnce({ sessionId: 'session-ag-project-switch', workDir: '/other' })
    mocks.getRepositoryContext.mockImplementation(async (workDir: string) => ({
      ...okRepositoryContext(),
      workDir,
      repoRoot: workDir,
      repoName: workDir.split('/').filter(Boolean).pop() ?? 'repo',
    }))
    useSessionStore.setState({
      sessions: [{
        id: sessionId,
        title: 'AG Project',
        createdAt: '2026-11-26T00:00:00.000Z',
        modifiedAt: '2026-11-26T00:00:00.000Z',
        messageCount: 0,
        projectPath: '/repo',
        workDir: '/repo',
        workDirExists: true,
        runtimeProviderId: 'antigravity-acp',
        permissionMode: 'bypassPermissions',
      }],
      activeSessionId: sessionId,
    })
    useSessionRuntimeStore.getState().setSelection(sessionId, {
      providerId: 'antigravity-acp',
      modelId: 'gemini-3.8-pro',
      effortLevel: 'high',
    })
    useChatStore.setState({
      sessions: {
        [sessionId]: {
          ...useChatStore.getState().sessions[sessionId]!,
          messages: [],
          chatState: 'idle',
          connectionState: 'connected',
        },
      },
    })

    render(<ChatInput variant="hero" />)

    await openLocationMenu()
    fireEvent.click(screen.getAllByTitle('/repo')[0]!)
    fireEvent.click(await screen.findByRole('button', { name: /Choose a different folder/ }))

    await waitFor(() => {
      expect(mocks.create).toHaveBeenCalledWith({
        workDir: '/other',
        permissionMode: 'bypassPermissions',
        launchProviderId: 'antigravity-acp',
        providerId: 'antigravity-acp',
        modelId: 'gemini-3.8-pro',
        effortLevel: 'high',
      })
    })
    await waitFor(() => {
      expect(useTabStore.getState().activeTabId).toBe('session-ag-project-switch')
    })
    expect(useSessionRuntimeStore.getState().selections['session-ag-project-switch']).toEqual({
      providerId: 'antigravity-acp',
      modelId: 'gemini-3.8-pro',
      effortLevel: 'high',
    })
  })

  it('migrates a pinned empty session ID in place before deleting the old session on folder switch', async () => {
    installElectronFileHost()
    mocks.dialogOpen.mockResolvedValueOnce('/other')
    mocks.create.mockResolvedValueOnce({ sessionId: 'session-migrated-pin', workDir: '/other' })
    mocks.setPinned.mockResolvedValueOnce({
      success: true,
      pinned: true,
      pinnedSessionIds: ['existing-pin', 'session-migrated-pin'],
    })
    mocks.delete.mockResolvedValueOnce(undefined)
    mocks.getRepositoryContext.mockImplementation(async (workDir: string) => ({
      ...okRepositoryContext(),
      workDir,
      repoRoot: workDir,
      repoName: workDir.split('/').filter(Boolean).pop() ?? 'repo',
    }))
    useSessionStore.getState().setPinnedSessionIds(['existing-pin', sessionId])
    useSessionStore.setState({
      sessions: [{
        id: sessionId,
        title: 'New Session',
        createdAt: '2026-11-26T00:00:00.000Z',
        modifiedAt: '2026-11-26T00:00:00.000Z',
        messageCount: 0,
        projectPath: '/repo',
        workDir: '/repo',
        workDirExists: true,
      }],
      activeSessionId: sessionId,
    })
    useChatStore.setState({
      sessions: {
        [sessionId]: {
          ...useChatStore.getState().sessions[sessionId]!,
          messages: [],
          chatState: 'idle',
          connectionState: 'connected',
        },
      },
    })

    render(<ChatInput variant="hero" />)

    await openLocationMenu()
    fireEvent.click(screen.getAllByTitle('/repo')[0]!)
    fireEvent.click(await screen.findByRole('button', { name: /Choose a different folder/ }))

    await waitFor(() => {
      expect(mocks.setPinned).toHaveBeenCalledWith('session-migrated-pin', true, {
        replaceSessionId: sessionId,
      })
    })
    await waitFor(() => {
      expect(mocks.delete).toHaveBeenCalledWith(sessionId)
    })
    expect(useSessionStore.getState().pinnedSessionIds).toEqual(['existing-pin', 'session-migrated-pin'])
    useSessionStore.getState().setPinnedSessionIds([])
  })

  it('surfaces an error toast when migrating a pinned empty session fails on folder switch', async () => {
    installElectronFileHost()
    mocks.dialogOpen.mockResolvedValueOnce('/other')
    mocks.create.mockResolvedValueOnce({ sessionId: 'session-migrated-fail', workDir: '/other' })
    mocks.setPinned.mockRejectedValueOnce(new Error('pin write failed'))
    mocks.delete.mockResolvedValueOnce(undefined)
    mocks.getRepositoryContext.mockImplementation(async (workDir: string) => ({
      ...okRepositoryContext(),
      workDir,
      repoRoot: workDir,
      repoName: workDir.split('/').filter(Boolean).pop() ?? 'repo',
    }))
    useUIStore.setState({ toasts: [] })
    useSessionStore.getState().setPinnedSessionIds([sessionId])
    useSessionStore.setState({
      sessions: [{
        id: sessionId,
        title: 'New Session',
        createdAt: '2026-11-26T00:00:00.000Z',
        modifiedAt: '2026-11-26T00:00:00.000Z',
        messageCount: 0,
        projectPath: '/repo',
        workDir: '/repo',
        workDirExists: true,
      }],
      activeSessionId: sessionId,
    })
    useChatStore.setState({
      sessions: {
        [sessionId]: {
          ...useChatStore.getState().sessions[sessionId]!,
          messages: [],
          chatState: 'idle',
          connectionState: 'connected',
        },
      },
    })

    render(<ChatInput variant="hero" />)

    await openLocationMenu()
    fireEvent.click(screen.getAllByTitle('/repo')[0]!)
    fireEvent.click(await screen.findByRole('button', { name: /Choose a different folder/ }))

    await waitFor(() => {
      expect(useUIStore.getState().toasts).toContainEqual(expect.objectContaining({
        type: 'error',
      }))
    })
    await waitFor(() => {
      expect(mocks.delete).toHaveBeenCalledWith(sessionId)
    })
    useSessionStore.getState().setPinnedSessionIds([])
  })

  it('arms Agent Teams from the + menu in an Antigravity session and sends /swarm idempotently', async () => {
    dismissAgentTeamsNotice()
    useSettingsStore.setState({ agentTeamsEnabled: false })
    useSessionStore.setState({
      sessions: [{
        id: sessionId,
        title: 'Antigravity Swarm Session',
        createdAt: '2026-11-26T00:00:00.000Z',
        modifiedAt: '2026-11-26T00:00:00.000Z',
        messageCount: 1,
        projectPath: '/repo',
        projectRoot: '/repo',
        workDir: '/repo',
        workDirExists: true,
        runtimeProviderId: 'antigravity-acp',
        runtimeModelId: 'gemini-3.8-pro',
      }],
      activeSessionId: sessionId,
    })
    useSessionRuntimeStore.getState().setSelection(sessionId, {
      providerId: 'antigravity-acp',
      modelId: 'gemini-3.8-pro',
      effortLevel: 'high',
    })

    render(<ChatInput sessionId={sessionId} compact />)
    setComposerText('Audit security and performance', 30)

    fireEvent.click(screen.getByLabelText('Open composer tools'))
    fireEvent.click((await screen.findByRole('option', { name: /Agent Teams/ })).querySelector('input[type="checkbox"]')!)
    expect(await screen.findByTestId('agent-team-chip')).toBeInTheDocument()

    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
      type: 'user_message',
      content: '/swarm Audit security and performance',
      attachments: [],
    })
    const messages = useChatStore.getState().sessions[sessionId]?.messages ?? []
    expect(messages[messages.length - 1]).toMatchObject({
      type: 'user_text',
      content: 'Audit security and performance',
      modelContent: '/swarm Audit security and performance',
    })
    expect(screen.queryByTestId('agent-team-chip')).not.toBeInTheDocument()

    // Arming Agent Teams AND typing /swarm explicitly must not double-prefix.
    act(() => {
      useChatStore.setState(state => ({ sessions: { ...state.sessions, [sessionId]: { ...state.sessions[sessionId]!, chatState: 'idle' } } }))
    })
    fireEvent.click(screen.getByLabelText('Open composer tools'))
    fireEvent.click((await screen.findByRole('option', { name: /Agent Teams/ })).querySelector('input[type="checkbox"]')!)
    setComposerText('/swarm Already prefixed', 23)
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
    expect(mocks.wsSend).toHaveBeenLastCalledWith(sessionId, {
      type: 'user_message',
      content: '/swarm Already prefixed',
      attachments: [],
    })
  })

  it('does not auto-arm Agent Teams on follow-up turns in an existing session even when agentTeamsDefaultForNewSessions is enabled', () => {
    useSettingsStore.setState({
      agentTeamsEnabled: true,
      agentTeamsDefaultForNewSessions: true,
    })
    useSessionStore.setState({
      sessions: [{
        id: sessionId,
        title: 'Existing Session',
        createdAt: '2026-11-26T00:00:00.000Z',
        modifiedAt: '2026-11-26T00:00:00.000Z',
        messageCount: 1,
        projectPath: '/repo',
        projectRoot: '/repo',
        workDir: '/repo',
        workDirExists: true,
      }],
      activeSessionId: sessionId,
    })
    try {
      render(<ChatInput sessionId={sessionId} compact />)
      expect(screen.queryByTestId('agent-team-chip')).not.toBeInTheDocument()

      setComposerText('Follow-up question', 18)
      fireEvent.keyDown(getComposerElement(), { key: 'Enter' })

      expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, {
        type: 'user_message',
        content: 'Follow-up question',
        attachments: [],
      })
    } finally {
      useSettingsStore.setState({ agentTeamsDefaultForNewSessions: false })
    }
  })

  it('auto-arms 0-message new sessions in ChatInput per tab, preserves manual disarm across tab switches and prefill, and never re-arms turn 2', async () => {
    useSettingsStore.setState({
      agentTeamsEnabled: true,
      agentTeamsDefaultForNewSessions: true,
    })
    const emptyA = 'session-empty-a'
    const emptyB = 'session-empty-b'
    const existingC = 'session-existing-c'
    const subagentD = 'session-subagent-d'
    const makeSessionItem = (id: string, messageCount: number) => ({
      id,
      title: id,
      createdAt: '2026-12-03T00:00:00.000Z',
      modifiedAt: '2026-12-03T00:00:00.000Z',
      messageCount,
      projectPath: '/repo',
      projectRoot: '/repo',
      workDir: '/repo',
      workDirExists: true,
    })
    useSessionStore.setState({
      sessions: [
        makeSessionItem(emptyA, 0),
        makeSessionItem(emptyB, 0),
        makeSessionItem(existingC, 2),
        makeSessionItem(subagentD, 0),
      ],
      activeSessionId: emptyA,
    })
    useTabStore.setState((state) => ({
      tabs: [
        ...state.tabs,
        { sessionId: emptyA, title: emptyA, type: 'session', status: 'idle' },
        { sessionId: emptyB, title: emptyB, type: 'session', status: 'idle' },
        { sessionId: existingC, title: existingC, type: 'session', status: 'idle' },
        { sessionId: subagentD, title: subagentD, type: 'subagent', status: 'idle' },
      ],
    }))
    const baseSession = useChatStore.getState().sessions[sessionId]!
    const loadingE = 'session-loading-e'
    useSessionStore.setState((state) => ({
      sessions: [...state.sessions, makeSessionItem(loadingE, 0)],
    }))
    useTabStore.setState((state) => ({
      tabs: [...state.tabs, { sessionId: loadingE, title: loadingE, type: 'session', status: 'idle' }],
    }))
    useChatStore.setState(state => ({
      sessions: {
        ...state.sessions,
        [emptyA]: { ...baseSession, messages: [], chatState: 'idle', historyHydrated: true, historyStatus: 'ready' },
        [emptyB]: { ...baseSession, messages: [], chatState: 'idle', historyHydrated: true, historyStatus: 'ready' },
        [existingC]: { ...baseSession, messages: [], chatState: 'idle', historyHydrated: true, historyStatus: 'ready' },
        [subagentD]: { ...baseSession, messages: [], chatState: 'idle', historyHydrated: true, historyStatus: 'ready' },
        [loadingE]: { ...baseSession, messages: [], chatState: 'idle', historyHydrated: false, historyStatus: 'loading' },
      },
    }))
    try {
      // 0. Session with stale messageCount: 0 while loadHistory is still in flight must NOT auto-arm.
      const { rerender } = render(<ChatInput sessionId={loadingE} compact />)
      expect(screen.queryByTestId('agent-team-chip')).not.toBeInTheDocument()
      // Once history hydrates with existing messages, it stays disarmed.
      act(() => {
        useChatStore.setState(state => ({
          sessions: {
            ...state.sessions,
            [loadingE]: {
              ...state.sessions[loadingE]!,
              historyHydrated: true,
              historyStatus: 'ready',
              messages: [{ id: 'prev-1', type: 'assistant_text', content: 'Earlier turn', timestamp: 1 }],
            },
          },
        }))
      })
      expect(screen.queryByTestId('agent-team-chip')).not.toBeInTheDocument()

      // 1. Fresh hydrated 0-message session emptyA auto-arms.
      rerender(<ChatInput sessionId={emptyA} compact />)
      expect(screen.getByTestId('agent-team-chip')).toBeInTheDocument()

      // Manual × disarm on emptyA sticks across switching to existingC (disarmed) and emptyB (auto-armed).
      fireEvent.click(within(screen.getByTestId('agent-team-chip')).getByRole('button'))
      expect(screen.queryByTestId('agent-team-chip')).not.toBeInTheDocument()

      rerender(<ChatInput sessionId={existingC} compact />)
      expect(screen.queryByTestId('agent-team-chip')).not.toBeInTheDocument()

      // Subagent 0-message tab must never auto-arm.
      rerender(<ChatInput sessionId={subagentD} compact />)
      expect(screen.queryByTestId('agent-team-chip')).not.toBeInTheDocument()

      rerender(<ChatInput sessionId={emptyB} compact />)
      expect(screen.getByTestId('agent-team-chip')).toBeInTheDocument()

      rerender(<ChatInput sessionId={emptyA} compact />)
      expect(screen.queryByTestId('agent-team-chip')).not.toBeInTheDocument()

      // 2. Leading slash command (/clear) on auto-armed emptyB is sent verbatim without wrapping or locking disarm.
      rerender(<ChatInput sessionId={emptyB} compact />)
      expect(screen.getByTestId('agent-team-chip')).toBeInTheDocument()
      expect(await screen.findByRole('button', { name: 'Location: repo / main' })).toBeInTheDocument()
      setComposerText('/clear', 6)
      fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
      await waitFor(() => {
        expect(mocks.wsSend).toHaveBeenCalledWith(emptyB, expect.objectContaining({
          type: 'user_message',
          content: '/clear',
        }))
      })

      // Once /clear settles back to an empty idle session, Agent Teams remains armed (never locked disarmed).
      act(() => {
        useChatStore.setState(state => ({
          sessions: {
            ...state.sessions,
            [emptyB]: { ...state.sessions[emptyB]!, messages: [], chatState: 'idle', historyHydrated: true, historyStatus: 'ready' },
          },
        }))
      })
      expect(screen.getByTestId('agent-team-chip')).toBeInTheDocument()
      expect(await screen.findByRole('button', { name: 'Location: repo / main' })).toBeInTheDocument()
      mocks.wsSend.mockClear()
      setComposerText('Parallel refactor', 17)
      fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
      await waitFor(() => {
        expect(mocks.wsSend).toHaveBeenCalledWith(emptyB, expect.objectContaining({
          type: 'user_message',
          content: expect.stringContaining('<agent-team-request>'),
        }))
      })
      expect(screen.queryByTestId('agent-team-chip')).not.toBeInTheDocument()

      // Even after turn 1 completes and returns to idle, turn 2 stays disarmed.
      act(() => {
        useChatStore.setState(state => ({
          sessions: {
            ...state.sessions,
            [emptyB]: { ...state.sessions[emptyB]!, chatState: 'idle' },
          },
        }))
      })
      expect(screen.queryByTestId('agent-team-chip')).not.toBeInTheDocument()

      // 3. Prefill with agentTeamArmed: false (carried from EmptySession materialization) keeps a fresh 0-message session disarmed,
      //    even when empty text prefill arrives before listedSession & historyHydrated settle.
      const materialized = 'session-materialized-disarmed'
      useChatStore.setState(state => ({
        sessions: {
          ...state.sessions,
          [materialized]: { ...baseSession, messages: [], chatState: 'idle', historyHydrated: false, historyStatus: 'loading' },
        },
      }))
      useChatStore.getState().queueComposerPrefill(materialized, {
        text: '',
        mode: 'replace',
        agentTeamArmed: false,
      })
      rerender(<ChatInput sessionId={materialized} compact />)
      expect(screen.queryByTestId('agent-team-chip')).not.toBeInTheDocument()
      act(() => {
        useSessionStore.setState(state => ({
          sessions: [...state.sessions, makeSessionItem(materialized, 0)],
        }))
        useChatStore.setState(state => ({
          sessions: {
            ...state.sessions,
            [materialized]: { ...state.sessions[materialized]!, historyHydrated: true, historyStatus: 'ready' },
          },
        }))
      })
      expect(screen.queryByTestId('agent-team-chip')).not.toBeInTheDocument()
    } finally {
      useSettingsStore.setState({ agentTeamsDefaultForNewSessions: false })
    }
  })

  it('preserves manual Agent Teams disarm when changing project folder in an empty session and disarms the replacement session on branch send', async () => {
    installElectronFileHost()
    useSessionRuntimeStore.getState().clearSelection(sessionId)
    useSettingsStore.setState({
      agentTeamsEnabled: true,
      agentTeamsDefaultForNewSessions: true,
    })
    mocks.dialogOpen.mockResolvedValueOnce('/other')
    mocks.create
      .mockResolvedValueOnce({ sessionId: 'session-workDir-replaced', workDir: '/other' })
      .mockResolvedValueOnce({ sessionId: 'session-branch-replaced', workDir: '/other' })
    mocks.getRepositoryContext.mockImplementation(async (workDir: string) => ({
      ...okRepositoryContext(),
      workDir,
      repoRoot: workDir,
      repoName: workDir.split('/').filter(Boolean).pop() ?? 'repo',
    }))
    useSessionStore.setState({
      sessions: [{
        id: sessionId,
        title: 'Empty Project',
        createdAt: '2026-12-03T00:00:00.000Z',
        modifiedAt: '2026-12-03T00:00:00.000Z',
        messageCount: 0,
        projectPath: '/repo',
        projectRoot: '/repo',
        workDir: '/repo',
        workDirExists: true,
      }],
      activeSessionId: sessionId,
    })
    const baseSession = useChatStore.getState().sessions[sessionId]!
    useChatStore.setState({
      sessions: {
        [sessionId]: { ...baseSession, messages: [], chatState: 'idle', historyHydrated: true, historyStatus: 'ready' },
      },
    })
    try {
      render(<ChatInput variant="hero" />)
      expect(screen.getByTestId('agent-team-chip')).toBeInTheDocument()

      // Manually disarm Agent Teams, then switch project folder (replaceEmptySession).
      fireEvent.click(within(screen.getByTestId('agent-team-chip')).getByRole('button'))
      expect(screen.queryByTestId('agent-team-chip')).not.toBeInTheDocument()
      setComposerText('stay single-agent', 17)

      await openLocationMenu()
      fireEvent.click(screen.getAllByTitle('/repo')[0]!)
      fireEvent.click(await screen.findByRole('button', { name: /Choose a different folder/ }))

      await waitFor(() => {
        expect(useTabStore.getState().activeTabId).toBe('session-workDir-replaced')
      })
      act(() => {
        useChatStore.setState(state => ({
          sessions: {
            ...state.sessions,
            'session-workDir-replaced': {
              ...state.sessions['session-workDir-replaced']!,
              historyHydrated: true,
              historyStatus: 'ready',
            },
          },
        }))
      })
      // Manual disarm must survive replaceEmptySession onto the new session ID.
      expect(screen.queryByTestId('agent-team-chip')).not.toBeInTheDocument()

      // Re-arm Agent Teams, trigger a branch mismatch so handleSend awaits replaceEmptySession,
      // and verify the replacement session sends wrapped once and is disarmed cleanly.
      dismissAgentTeamsNotice()
      fireEvent.click(screen.getByLabelText('Open composer tools'))
      fireEvent.click((await screen.findByRole('option', { name: /Agent Teams/ })).querySelector('input[type="checkbox"]')!)
      expect(screen.getByTestId('agent-team-chip')).toBeInTheDocument()
      expect(await screen.findByRole('button', { name: 'Location: other / main' })).toBeInTheDocument()

      const movedContext = okRepositoryContext()
      mocks.getRepositoryContext.mockResolvedValue({
        ...movedContext,
        workDir: '/other',
        repoRoot: '/other',
        repoName: 'other',
        currentBranch: 'feature/a',
        branches: movedContext.branches.map((branch) => ({
          ...branch,
          isCurrent: branch.name === 'feature/a',
        })),
      })
      fireEvent.keyDown(getComposerElement(), { key: 'Enter' })

      await waitFor(() => {
        expect(mocks.wsSend).toHaveBeenCalledWith('session-branch-replaced', expect.objectContaining({
          type: 'user_message',
          content: expect.stringContaining('<agent-team-request>'),
        }))
      })
      expect(useTabStore.getState().activeTabId).toBe('session-branch-replaced')
      expect(screen.queryByTestId('agent-team-chip')).not.toBeInTheDocument()
    } finally {
      useSettingsStore.setState({ agentTeamsDefaultForNewSessions: false })
    }
  })

  it('does not wrap Antigravity leading slash commands (/plan) with /swarm when auto-armed in ChatInput', async () => {
    useSettingsStore.setState({
      agentTeamsEnabled: true,
      agentTeamsDefaultForNewSessions: true,
    })
    const agyEmpty = 'session-agy-empty'
    useSessionStore.setState({
      sessions: [{
        id: agyEmpty,
        title: 'Antigravity Empty',
        createdAt: '2026-12-03T00:00:00.000Z',
        modifiedAt: '2026-12-03T00:00:00.000Z',
        messageCount: 0,
        projectPath: '/repo',
        projectRoot: '/repo',
        workDir: '/repo',
        workDirExists: true,
        runtimeProviderId: 'antigravity-acp',
        runtimeModelId: 'gemini-3.8-pro',
      }],
      activeSessionId: agyEmpty,
    })
    useSessionRuntimeStore.getState().setSelection(agyEmpty, {
      providerId: 'antigravity-acp',
      modelId: 'gemini-3.8-pro',
    })
    const baseSession = useChatStore.getState().sessions[sessionId]!
    useChatStore.setState(state => ({
      sessions: {
        ...state.sessions,
        [agyEmpty]: { ...baseSession, messages: [], chatState: 'idle', historyHydrated: true, historyStatus: 'ready' },
      },
    }))
    try {
      render(<ChatInput sessionId={agyEmpty} compact />)
      expect(screen.getByTestId('agent-team-chip')).toBeInTheDocument()
      expect(await screen.findByRole('button', { name: 'Location: repo / main' })).toBeInTheDocument()

      setComposerText('/plan audit', 11)
      fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
      await waitFor(() => {
        expect(mocks.wsSend).toHaveBeenCalledWith(agyEmpty, expect.objectContaining({
          type: 'user_message',
          content: '/plan audit',
        }))
      })
      expect(mocks.wsSend).not.toHaveBeenCalledWith(agyEmpty, expect.objectContaining({
        content: expect.stringContaining('/swarm'),
      }))
    } finally {
      useSessionRuntimeStore.getState().clearSelection(agyEmpty)
      useSettingsStore.setState({ agentTeamsDefaultForNewSessions: false })
    }
  })

  it('wraps and disarms Unix file-path prompts in ChatInput even on manually armed existing sessions', async () => {
    dismissAgentTeamsNotice()
    useSessionRuntimeStore.getState().clearSelection(sessionId)
    useSettingsStore.setState({
      agentTeamsEnabled: true,
      agentTeamsDefaultForNewSessions: false,
    })
    useSessionStore.setState({
      sessions: [{
        id: sessionId,
        title: 'Existing Path Session',
        createdAt: '2026-12-03T00:00:00.000Z',
        modifiedAt: '2026-12-03T00:00:00.000Z',
        messageCount: 1,
        projectPath: '/repo',
        projectRoot: '/repo',
        workDir: '/repo',
        workDirExists: true,
      }],
      activeSessionId: sessionId,
    })
    render(<ChatInput sessionId={sessionId} compact />)
    fireEvent.click(screen.getByLabelText('Open composer tools'))
    fireEvent.click((await screen.findByRole('option', { name: /Agent Teams/ })).querySelector('input[type="checkbox"]')!)
    expect(screen.getByTestId('agent-team-chip')).toBeInTheDocument()

    setComposerText('/Users/alice/spec.md review', 27)
    fireEvent.keyDown(getComposerElement(), { key: 'Enter' })

    expect(mocks.wsSend).toHaveBeenCalledWith(sessionId, expect.objectContaining({
      type: 'user_message',
      content: expect.stringContaining('<agent-team-request>'),
    }))
    // Must disarm cleanly instead of staying stuck armed for the next turn.
    expect(screen.queryByTestId('agent-team-chip')).not.toBeInTheDocument()
  })

  it('auto-arms freshly created sessions before loadHistory finishes, survives transient WS reconnect, and re-arms after /clear (session_cleared)', async () => {
    useSessionRuntimeStore.getState().clearSelection(sessionId)
    useSettingsStore.setState({
      agentTeamsEnabled: true,
      agentTeamsDefaultForNewSessions: true,
    })
    const freshId = 'session-locally-created-1'
    mocks.create.mockResolvedValueOnce({ sessionId: freshId, workDir: '/repo' })
    const createdId = await useSessionStore.getState().createSession('/repo')
    expect(createdId).toBe(freshId)

    const baseSession = useChatStore.getState().sessions[sessionId]!
    useChatStore.setState(state => ({
      sessions: {
        ...state.sessions,
        // Pre-hydration state immediately after connectToSession(freshId) before loadHistory returns.
        [freshId]: {
          ...baseSession,
          messages: [],
          chatState: 'idle',
          historyHydrated: false,
          historyStatus: 'loading',
          confirmedEmptyHistory: false,
          clearGeneration: 0,
        },
      },
    }))
    useTabStore.setState((state) => ({
      tabs: [...state.tabs, { sessionId: freshId, title: 'New Session', type: 'session', status: 'idle' }],
      activeTabId: freshId,
    }))
    try {
      render(<ChatInput sessionId={freshId} compact />)
      // 1. Fresh locally created empty session auto-arms immediately before loadHistory finishes.
      expect(screen.getByTestId('agent-team-chip')).toBeInTheDocument()

      // 2. Confirmed-empty session survives a transient WS auto-reconnect (historyHydrated -> false, awaitingReconnectSync -> true).
      act(() => {
        useSessionStore.getState().clearLocallyCreatedEmptySession(freshId)
        useChatStore.setState(state => ({
          sessions: {
            ...state.sessions,
            [freshId]: {
              ...state.sessions[freshId]!,
              historyHydrated: false,
              historyStatus: 'idle',
              awaitingReconnectSync: true,
              confirmedEmptyHistory: true,
            },
          },
        }))
      })
      expect(screen.getByTestId('agent-team-chip')).toBeInTheDocument()

      // Restore ready history and send turn 1 with Agent Teams armed -> wraps and disarms.
      act(() => {
        useChatStore.setState(state => ({
          sessions: {
            ...state.sessions,
            [freshId]: {
              ...state.sessions[freshId]!,
              historyHydrated: true,
              historyStatus: 'ready',
              awaitingReconnectSync: false,
            },
          },
        }))
      })
      expect(await screen.findByRole('button', { name: 'Location: repo / main' })).toBeInTheDocument()
      setComposerText('Build feature in parallel', 25)
      fireEvent.keyDown(getComposerElement(), { key: 'Enter' })
      await waitFor(() => {
        expect(mocks.wsSend).toHaveBeenCalledWith(freshId, expect.objectContaining({
          type: 'user_message',
          content: expect.stringContaining('<agent-team-request>'),
        }))
      })
      expect(screen.queryByTestId('agent-team-chip')).not.toBeInTheDocument()

      // 3. Running /clear (session_cleared) bumps clearGeneration and automatically re-arms default Agent Teams.
      act(() => {
        useChatStore.getState().handleServerMessage(freshId, {
          type: 'system_notification',
          subtype: 'session_cleared',
        })
      })
      expect(screen.getByTestId('agent-team-chip')).toBeInTheDocument()

      // 4. Failed history load (historyStatus: 'error') never treats an unverified 0-message session as confirmed empty.
      act(() => {
        useChatStore.setState(state => ({
          sessions: {
            ...state.sessions,
            [freshId]: {
              ...state.sessions[freshId]!,
              historyStatus: 'error',
              confirmedEmptyHistory: false,
            },
          },
        }))
      })
      expect(screen.queryByTestId('agent-team-chip')).not.toBeInTheDocument()
    } finally {
      useSessionStore.getState().clearLocallyCreatedEmptySession(freshId)
      useSettingsStore.setState({ agentTeamsDefaultForNewSessions: false })
    }
  })

  it('supports prompt optimization in Antigravity sessions', async () => {
    mocks.optimizePrompt.mockReset()
    mocks.optimizePrompt.mockResolvedValueOnce({
      requestId: 'agy-opt-1',
      optimizedPrompt: 'Inspect the Antigravity ACP handler and add regression tests.',
    })
    const sessionId = 'session-antigravity-optimize'
    useTabStore.setState({
      tabs: [{ sessionId, title: 'AGY', type: 'session', status: 'idle' }],
      activeTabId: sessionId,
    })
    useSessionRuntimeStore.getState().setSelection(sessionId, {
      providerId: 'antigravity-acp',
      modelId: 'gemini-3.8-pro',
    })

    render(<ChatInput sessionId={sessionId} />)
    const button = screen.getByTestId('prompt-optimize-button')
    expect(button).toBeDisabled()

    setComposerText('fix acp handler', 'fix acp handler'.length)
    expect(button).toBeEnabled()
    fireEvent.click(button)

    await waitFor(() => {
      expect(getComposerText()).toBe('Inspect the Antigravity ACP handler and add regression tests.')
    })
    expect(mocks.optimizePrompt).toHaveBeenCalledWith(
      sessionId,
      { requestId: expect.any(String), prompt: 'fix acp handler' },
      expect.any(AbortSignal),
    )
  })

})
