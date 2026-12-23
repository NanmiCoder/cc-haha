import { ContentRouter } from './ContentRouter'
vi.mock('../../pages/ActiveSession', () => ({ ActiveSession: () => null }))
vi.mock('../../pages/Settings', () => ({ Settings: () => null }))
vi.mock('../../pages/ScheduledTasks', () => ({ ScheduledTasks: () => null }))
vi.mock('../../pages/ExtensionMarket', () => ({ ExtensionMarket: () => null }))
vi.mock('../../pages/TerminalSettings', () => ({ TerminalSettings: () => null }))
vi.mock('../../pages/EmptySession', () => ({
  EmptySession: () => <input aria-label="Draft text" />,
}))
import { Profiler, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { resolveAppRegion } from '../../test/appRegion'
import type {
  DesktopUiPreferencesResponse,
  SidebarProjectPreferences,
} from '../../api/desktopUiPreferences'

const desktopUiPreferencesApiMock = vi.hoisted(() => ({
  getProjectDirectories: vi.fn(),
  updateProjectDirectories: vi.fn(),
  updateSidebarPreferences: vi.fn(),
  updateProjectDisplayName: vi.fn(),
}))

vi.mock('../../api/desktopUiPreferences', () => ({
  desktopUiPreferencesApi: desktopUiPreferencesApiMock,
}))

const sessionsApiMock = vi.hoisted(() => ({
  create: vi.fn(),
  list: vi.fn(),
  listProjectHistory: vi.fn(),
  listRecentHistory: vi.fn(),
  getLiveStatus: vi.fn(),
  setPinned: vi.fn(),
  getFullHistory: vi.fn(),
  getGitInfo: vi.fn(),
  getRepositoryContext: vi.fn(),
  getRecentProjects: vi.fn(),
  createRepositoryBranch: vi.fn(),
}))

const clipboardMock = vi.hoisted(() => ({ copyTextToClipboard: vi.fn() }))

const repositoryContextMock = sessionsApiMock.getRepositoryContext

vi.mock('../../api/sessions', () => ({
  sessionsApi: sessionsApiMock,
}))
vi.mock('@/lib/clipboard', () => clipboardMock)

const agentsApiMock = vi.hoisted(() => ({
  list: vi.fn(),
}))

vi.mock('../../api/agents', () => ({
  agentsApi: agentsApiMock,
}))

const openTargetStoreMock = vi.hoisted(() => ({
  ensureTargets: vi.fn(),
  openTarget: vi.fn(),
  platform: 'darwin',
  targets: [{ id: 'finder', kind: 'file_manager', label: 'Finder', platform: 'darwin' }],
}))

vi.mock('../../stores/openTargetStore', () => ({
  useOpenTargetStore: Object.assign(
    (selector: (state: typeof openTargetStoreMock) => unknown) => selector(openTargetStoreMock),
    { getState: () => openTargetStoreMock },
  ),
}))

vi.mock('../../i18n', () => ({
  useTranslation: () => (key: string, params?: Record<string, string | number>) => {
    const translations: Record<string, string> = {
      'sidebar.newSession': 'New Session',
      'sidebar.scheduled': 'Scheduled',
      'sidebar.extensions': 'Plugins',
      'sidebar.settings': 'Settings',
      'settings.tab.h5Access': 'Phone connection',
      'sidebar.searchPlaceholder': 'Search sessions',
      'sidebar.noSessions': 'No sessions',
      'sidebar.noMatching': 'No matching sessions',
      'sidebar.sessionListFailed': 'Session list failed',
      'sidebar.refreshSessions': 'Refresh sessions',
      'search.global.trigger': 'Search chats',
      'search.global.placeholder': 'Search projects and chats…',
      'search.global.recentTitle': 'Recent chats',
      'search.global.projectsTitle': 'Projects',
      'search.global.chatsTitle': 'Chats',
      'search.global.projectSessionCountOne': '1 chat',
      'search.global.projectSessionCount': '{count} chats',
      'search.global.projectArchivedOnly': 'Archived',
      'search.global.noResults': 'No matches found',
      'search.global.loading': 'Searching…',
      'search.global.error': 'Search failed',
      'search.global.close': 'Close',
      'sidebar.projects': 'Projects',
      'sidebar.projectMenu': 'Project menu',
      'sidebar.newProject': 'New project',
      'sidebar.archiveAllChats': 'Archive all chats',
      'sidebar.organizeSidebar': 'Organize sidebar',
      'sidebar.sortCondition': 'Sort condition',
      'sidebar.organizeByProject': 'By project',
      'sidebar.organizeByRecentProject': 'Recent projects',
      'sidebar.organizeByTime': 'By time',
      'sidebar.sortByCreatedAt': 'Created time',
      'sidebar.sortByUpdatedAt': 'Updated time',
      'sidebar.newBlankProject': 'New blank project',
      'sidebar.newBlankSession': 'New blank session',
      'sidebar.projectEditor.editTitle': 'Edit project',
      'sidebar.useExistingFolder': 'Use existing folder',
      'sidebar.chooseProjectFolderUnavailable': 'Folder selection is only available in the desktop app.',
      'sidebar.projectActions': 'Project actions for {project}',
      'sidebar.pinProject': 'Pin Project',
      'sidebar.unpinProject': 'Unpin Project',
      'sidebar.pinSession': 'Pin conversation',
      'sidebar.unpinSession': 'Unpin conversation',
      'sidebar.pinnedSessions': 'Pinned',
      'sidebar.pinSessionFailed': 'Could not update pinned conversations.',
      'sidebar.openInFileManager.darwin': 'Open in Finder',
      'sidebar.openInFileManager.win32': 'Open in File Explorer',
      'sidebar.openInFileManager.linux': 'Open in File Manager',
      'sidebar.openInFileManager.default': 'Open in File Manager',
      'sidebar.openInFileManagerFailed': 'Could not open the project in the file manager.',
      'sidebar.openInFileManagerUnavailable': 'No file manager is available.',
      'sidebar.hideProjectFromSidebar': 'Hide from Sidebar',
      'sidebar.restoreProjectToSidebar': 'Restore to Sidebar',
      'sidebar.restoreAllProjects': 'Restore all',
      'sidebar.confirmRestoreAllProjects': 'Restore all {count} hidden projects?',
      'sidebar.restoreHiddenProjects': 'Restore hidden projects ({count})',
      'sidebar.projectHidden': '{project} was hidden from the sidebar. Existing sessions were not deleted.',
      'sidebar.newSessionInProject': 'New session in {project}',
      'sidebar.showMoreSessions': 'Expand display',
      'sidebar.showFewerSessions': 'Collapse display',
      'sidebar.expandProject': 'Expand {project}',
      'sidebar.collapseProject': 'Collapse {project}',
      'sidebar.worktree': 'worktree',
      'sidebar.sessionRunning': 'Session running',
      'sidebar.sessionNeedsAttention': 'Waiting for your approval',
      'sidebar.taskView': 'Task view',
      'sidebar.tasks': 'Tasks',
      'sidebar.taskGroup.pinned': 'Pinned',
      'sidebar.taskGroup.running': 'In progress',
      'sidebar.taskGroup.today': 'Today',
      'sidebar.taskGroup.yesterday': 'Yesterday',
      'sidebar.taskGroup.last7Days': 'Previous 7 days',
      'sidebar.taskGroup.last30Days': 'Previous 30 days',
      'sidebar.taskGroup.earlier': 'Earlier',
      'sidebar.archiveLoadMore': 'Load more',
      'sidebar.projectHistoryFailed': 'Could not load earlier sessions.',
      'common.retry': 'Retry',
      'common.loading': 'Loading...',
      'common.cancel': 'Cancel',
      'common.delete': 'Delete',
      'common.rename': 'Rename',
      'sidebar.timeGroup.today': 'Today',
      'sidebar.timeGroup.yesterday': 'Yesterday',
      'sidebar.timeGroup.last7days': 'Last 7 Days',
      'sidebar.timeGroup.last30days': 'Last 30 Days',
      'sidebar.timeGroup.older': 'Older',
      'sidebar.missingDir': 'Missing',
      'sidebar.confirmDelete': 'Delete this session? This cannot be undone.',
      'sidebar.batchManage': 'Batch manage',
      'sidebar.batchSelectedCount': '{count} selected',
      'sidebar.batchSelectAll': 'Select all',
      'sidebar.batchDeselectAll': 'Deselect all',
      'sidebar.batchSelectGroup': 'Select {group}',
      'sidebar.batchDeleteSelected': 'Delete selected ({count})',
      'sidebar.batchDeleteConfirm': 'Delete {count} sessions? This cannot be undone.',
      'sidebar.batchDeleteConfirmBody': 'The following sessions will be deleted:',
      'sidebar.batchDeleteMore': '...and {count} more',
      'sidebar.batchExit': 'Cancel batch mode',
      'sidebar.batchDeleteSucceeded': 'Deleted {count} sessions.',
      'sidebar.batchDeleteFailed': '{count} sessions could not be deleted.',
      'sidebar.collapse': 'Collapse sidebar',
      'sidebar.expand': 'Expand sidebar',
      'session.lastUpdated': 'last updated {time}',
      'sidebar.sessionStatus.attention': 'Needs you',
      'sidebar.copyMarkdown': 'Copy Markdown',
      'sidebar.exportMarkdown': 'Export Markdown',
      'sidebar.markdownCopied': 'Markdown copied.',
      'sidebar.markdownExported': 'Markdown exported.',
      'sidebar.markdownCopyFailed': 'Could not copy Markdown.',
      'sidebar.markdownExportFailed': 'Could not export Markdown.',
      'sidebar.markdownHistoryIncomplete': 'The session history is incomplete, so Markdown was not created.',
      'session.timeJustNow': 'just now',
      'session.timeMinutes': '{n}m ago',
      'session.timeHours': '{n}h ago',
      'session.timeDays': '{n}d ago',
    }

    let text = translations[key] ?? key
    for (const [name, value] of Object.entries(params ?? {})) {
      text = text.replace(new RegExp(`\\{${name}\\}`, 'g'), String(value))
    }
    return text
  },
}))

vi.mock('./ProjectEditorModal', () => ({
  ProjectEditorModal: (props: {
    open: boolean
    mode: 'create' | 'edit'
    sourceFolder?: string
    logicalRoot?: string
    initialName?: string
    suggestedName?: string
    loading?: boolean
    error?: string | null
    onClose: () => void
    onSourceFolderChange?: (path: string) => void
    onSubmit: (submission: { name: string; sourceFolder: string; logicalRoot: string; additionalDirectories: string[] }) => void | Promise<void>
    onRestoreFolderName?: () => void | Promise<void>
    onRemoveFromSidebar?: () => void | Promise<void>
  }) => {
    if (!props.open) return null
    const sourceFolder = props.sourceFolder ?? props.logicalRoot ?? ''
    const logicalRoot = props.logicalRoot ?? sourceFolder
    const name = props.mode === 'create' ? 'Created project' : 'Edited project'

    return (
      <div
        role="dialog"
        aria-label={`${props.mode} project editor`}
        data-testid="project-editor-modal"
        data-source-folder={sourceFolder}
        data-logical-root={logicalRoot}
        data-initial-name={props.initialName ?? ''}
        data-suggested-name={props.suggestedName ?? ''}
        data-loading={props.loading ? 'true' : 'false'}
      >
        {props.mode === 'create' && (
          <>
            <button type="button" onClick={() => props.onSourceFolderChange?.('/workspace/repository/packages/app')}>
              Choose project source
            </button>
            <button type="button" onClick={() => props.onSourceFolderChange?.('/workspace/other')}>
              Choose other project source
            </button>
          </>
        )}
        <button
          type="button"
          onClick={() => void props.onSubmit({ name, sourceFolder, logicalRoot, additionalDirectories: [] })}
        >
          Submit {props.mode} project
        </button>
        {props.suggestedName && (
          <button
            type="button"
            onClick={() => void props.onSubmit({
              name: props.suggestedName!.trim().replace(/\s+/g, ' '),
              sourceFolder,
              logicalRoot,
              additionalDirectories: [],
            })}
          >
            Submit folder project name
          </button>
        )}
        {props.onRestoreFolderName && (
          <button type="button" onClick={() => void props.onRestoreFolderName?.()}>
            Restore folder name
          </button>
        )}
        {props.onRemoveFromSidebar && (
          <button type="button" onClick={() => void props.onRemoveFromSidebar?.()}>
            Remove project from sidebar
          </button>
        )}
        <button type="button" onClick={props.onClose}>Close project editor</button>
      </div>
    )
  },
}))

import { Sidebar } from './Sidebar'
import { resetLiveSessionActivity } from '../../hooks/useLiveSessionActivity'
import { browserHost } from '@/lib/desktopHost/browserHost'
import { useChatStore } from '../../stores/chatStore'
import { useSessionStore } from '../../stores/sessionStore'
import { useTabStore } from '../../stores/tabStore'
import { useUIStore } from '../../stores/uiStore'
import {
  captureProjectDisplayNameHydrationRevision,
  hydrateProjectDisplayNames,
} from '../../stores/projectDisplayNameStore'
import type { SessionListItem } from '../../types/session'
import type { PerSessionState } from '../../stores/chatStore'
import { closeTabsWithPolicy, getRunningSessionIds } from '@/stores/tabClose'
import { useTeamPlanStore } from '@/stores/teamPlanStore'
import { useTeamStore } from '@/stores/teamStore'
import { useGitPrStatusStore } from '@/stores/gitPrStatusStore'
import type { TeamMember, TeamWorkbenchTimeline } from '@/types/team'

const PROJECT_ORDER_STORAGE_KEY = 'cc-haha-sidebar-project-order'
const PROJECT_PINNED_STORAGE_KEY = 'cc-haha-sidebar-pinned-projects'
const SESSION_PINNED_STORAGE_KEY = 'cc-haha-sidebar-pinned-sessions'
const PROJECT_HIDDEN_STORAGE_KEY = 'cc-haha-sidebar-hidden-projects'
const PROJECT_COLLAPSED_STORAGE_KEY = 'cc-haha-sidebar-collapsed-projects'
const PROJECT_ORGANIZATION_STORAGE_KEY = 'cc-haha-sidebar-project-organization'
const PROJECT_SORT_STORAGE_KEY = 'cc-haha-sidebar-project-sort'

function makeSession(
  id: string,
  title: string,
  projectRoot: string,
  modifiedAt: string,
): SessionListItem {
  return {
    id,
    title,
    createdAt: modifiedAt,
    modifiedAt,
    messageCount: 1,
    projectPath: projectRoot,
    projectRoot,
    workDir: projectRoot,
    workDirExists: true,
  }
}

function makeChatSessionState(overrides: Partial<PerSessionState> = {}): PerSessionState {
  return {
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
    backgroundAgentTasks: {},
    activeGoal: null,
    elapsedTimer: null,
    composerPrefill: null,
    composerDraft: null,
    ...overrides,
  }
}

// 一条挂起的授权请求，形状与 store 里的一致：`pendingPermission` 是最新一条的镜像，
// `pendingPermissions` 是全集。
const openRequest: Partial<PerSessionState> = {
  pendingPermission: { requestId: 'r1', toolName: 'Bash', toolUseId: 'tu-1', input: {} },
  pendingPermissions: { r1: { requestId: 'r1', toolName: 'Bash', toolUseId: 'tu-1', input: {} } },
}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function makeDesktopUiPreferencesResponse({
  exists = true,
  sidebar = {
    projectOrder: [],
    pinnedProjects: [],
    hiddenProjects: [],
    projectOrganization: 'recentProject',
    projectSortBy: 'updatedAt',
  },
  projectDisplayNames = {},
}: {
  exists?: boolean
  sidebar?: SidebarProjectPreferences
  projectDisplayNames?: Record<string, string>
} = {}): DesktopUiPreferencesResponse {
  return {
    exists,
    preferences: {
      schemaVersion: 5,
      sidebar,
      projectDisplayNames,
      profile: {
        displayName: 'cc-haha',
        subtitle: 'github.com/NanmiCoder/cc-haha',
        avatarFile: null,
        avatarUpdatedAt: null,
      },
      pet: {
        enabled: false,
        selectedPetId: 'dada-code',
        size: 144,
        showTaskPanel: true,
        collapsed: false,
        motionEnabled: true,
        lastSessionId: null,
      },
    },
  }
}

function SidebarRemountHarness({ request }: { request: Promise<DesktopUiPreferencesResponse> }) {
  const [open, setOpen] = useState(true)
  const [preferencesRequest, setPreferencesRequest] = useState<
    Promise<DesktopUiPreferencesResponse> | null
  >(request)

  return (
    <>
      <button type="button" onClick={() => setOpen((current) => !current)}>
        {open ? 'Unmount sidebar harness' : 'Mount sidebar harness'}
      </button>
      {open && (
        <Sidebar
          desktopUiPreferencesRequest={preferencesRequest}
          onDesktopUiPreferencesConsumed={(consumedRequest) => {
            setPreferencesRequest((current) => current === consumedRequest ? null : current)
          }}
        />
      )}
    </>
  )
}

function makeDataTransfer() {
  const data = new Map<string, string>()
  return {
    effectAllowed: '',
    dropEffect: '',
    setData: vi.fn((type: string, value: string) => data.set(type, value)),
    getData: vi.fn((type: string) => data.get(type) ?? ''),
  }
}

function projectGroupNames(): string[] {
  return screen
    .getAllByTestId(/^sidebar-project-group-/)
    .map((group) => group.textContent ?? '')
    .map((text) => {
      if (text.includes('alpha')) return 'alpha'
      if (text.includes('beta')) return 'beta'
      if (text.includes('gamma')) return 'gamma'
      return text
    })
}

describe('Sidebar', () => {
  it('keeps history inside project groups without a global history entry or dialog', () => {
    render(<Sidebar />)
    expect(screen.queryByRole('button', { name: 'sessionHistory.title' })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  const connectToSession = vi.fn()
  const disconnectSession = vi.fn()
  const fetchSessions = vi.fn()
  const createSession = vi.fn()
  const deleteSession = vi.fn()
  const deleteSessions = vi.fn()
  const setSessionArchived = vi.fn()
  const setSessionsArchived = vi.fn()
  const addToast = vi.fn()

  beforeEach(() => {
    connectToSession.mockReset()
    disconnectSession.mockReset()
    fetchSessions.mockReset()
    createSession.mockReset()
    deleteSession.mockReset()
    deleteSessions.mockReset()
    setSessionArchived.mockReset()
    setSessionsArchived.mockReset()
    setSessionsArchived.mockResolvedValue({ successes: [], failures: [] })
    addToast.mockReset()
    clipboardMock.copyTextToClipboard.mockReset()
    desktopUiPreferencesApiMock.updateSidebarPreferences.mockReset()
    desktopUiPreferencesApiMock.getProjectDirectories.mockReset()
    desktopUiPreferencesApiMock.updateProjectDirectories.mockReset()
    desktopUiPreferencesApiMock.getProjectDirectories.mockImplementation(async (workDir: string) => ({ projectKey: workDir, mainDirectory: workDir, additionalDirectories: [] }))
    desktopUiPreferencesApiMock.updateProjectDirectories.mockImplementation(async (workDir: string, additionalDirectories: string[]) => ({ ok: true, projectKey: workDir, mainDirectory: workDir, additionalDirectories }))
    desktopUiPreferencesApiMock.updateProjectDisplayName.mockReset()
    desktopUiPreferencesApiMock.updateProjectDisplayName.mockImplementation((projectKey: string, displayName: string | null) => Promise.resolve({
      ok: true,
      projectKey,
      displayName,
    }))
    repositoryContextMock.mockReset()
    repositoryContextMock.mockImplementation(async (workDir: string) => ({ repoRoot: null, workDir }))
    sessionsApiMock.create.mockReset()
    sessionsApiMock.list.mockReset()
    sessionsApiMock.listProjectHistory.mockReset()
    sessionsApiMock.listRecentHistory.mockReset()
    sessionsApiMock.getLiveStatus.mockReset()
    sessionsApiMock.setPinned.mockReset()
    sessionsApiMock.setPinned.mockImplementation(async (_sessionId: string, pinned: boolean) => ({
      success: true as const,
      pinned,
      pinnedSessionIds: useSessionStore.getState().pinnedSessionIds,
    }))
    sessionsApiMock.getFullHistory.mockReset()
    sessionsApiMock.getFullHistory.mockResolvedValue({ messages: [], page: { historyComplete: true, contentTruncated: false, omittedOversizedEntries: 0 } })
    sessionsApiMock.listProjectHistory.mockResolvedValue({ sessions: [], nextCursor: null })
    sessionsApiMock.listRecentHistory.mockResolvedValue({ sessions: [], nextCursor: null })
    sessionsApiMock.getLiveStatus.mockResolvedValue({ sessions: [] })
    resetLiveSessionActivity()
    sessionsApiMock.getGitInfo.mockReset()
    sessionsApiMock.getRecentProjects.mockReset()
    sessionsApiMock.createRepositoryBranch.mockReset()
    agentsApiMock.list.mockReset()
    agentsApiMock.list.mockResolvedValue({ activeAgents: [], allAgents: [] })
    act(() => {
      hydrateProjectDisplayNames({}, Number.MAX_SAFE_INTEGER)
    })
    desktopUiPreferencesApiMock.updateSidebarPreferences.mockResolvedValue({
      ok: true,
      preferences: {
        schemaVersion: 1,
        sidebar: {
          projectOrder: [],
          pinnedProjects: [],
          hiddenProjects: [],
          projectOrganization: 'recentProject',
          projectSortBy: 'updatedAt',
        },
      },
    })
    openTargetStoreMock.ensureTargets.mockReset()
    openTargetStoreMock.openTarget.mockReset()
    openTargetStoreMock.platform = 'darwin'
    openTargetStoreMock.targets = [{ id: 'finder', kind: 'file_manager', label: 'Finder', platform: 'darwin' }]
    window.localStorage.removeItem(PROJECT_ORDER_STORAGE_KEY)
    window.localStorage.removeItem(PROJECT_PINNED_STORAGE_KEY)
    window.localStorage.removeItem(SESSION_PINNED_STORAGE_KEY)
    window.localStorage.removeItem(PROJECT_HIDDEN_STORAGE_KEY)
    window.localStorage.removeItem(PROJECT_COLLAPSED_STORAGE_KEY)
    window.localStorage.removeItem(PROJECT_ORGANIZATION_STORAGE_KEY)
    window.localStorage.removeItem(PROJECT_SORT_STORAGE_KEY)

    useTabStore.setState({ tabs: [], activeTabId: null })
    useUIStore.setState({ newSessionDraft: null, activeSettingsTab: 'providers', pendingSettingsTab: null })
    useSessionStore.getState().releaseRecentHistory()
    useSessionStore.getState().setPinnedSessionIds([])
    useSessionStore.setState({
      sessions: [],
      projectHistory: {},
      projectSessionTotals: {},
      projectArchivedTotals: {},
      recentSessionIds: new Set(),
      recentProjectBoundaries: {},
      historicalSessionIds: new Set(),
      activeSessionId: null,
      isLoading: false,
      error: null,
      indexStatus: null,
      isBatchMode: false,
      selectedSessionIds: new Set(),
      fetchSessions,
      createSession,
      deleteSession,
      deleteSessions,
      setSessionArchived,
      setSessionsArchived,
    })
    useChatStore.setState({
      connectToSession,
      disconnectSession,
    } as Partial<ReturnType<typeof useChatStore.getState>>)
    useUIStore.setState({
      sidebarOpen: true,
      addToast,
    } as Partial<ReturnType<typeof useUIStore.getState>>)
    useTeamPlanStore.getState().reset()
    useTeamStore.getState().clearTeam()
  })

  afterEach(() => {
    vi.useRealTimers()
    cleanup()
    act(() => {
      hydrateProjectDisplayNames({}, Number.MAX_SAFE_INTEGER)
    })
    useTabStore.setState({ tabs: [], activeTabId: null })
    useUIStore.setState({ newSessionDraft: null })
    useTeamPlanStore.getState().reset()
    useTeamStore.getState().clearTeam()
    window.localStorage.removeItem(PROJECT_ORDER_STORAGE_KEY)
    window.localStorage.removeItem(PROJECT_PINNED_STORAGE_KEY)
    window.localStorage.removeItem(PROJECT_HIDDEN_STORAGE_KEY)
    window.localStorage.removeItem(PROJECT_COLLAPSED_STORAGE_KEY)
    window.localStorage.removeItem(PROJECT_ORGANIZATION_STORAGE_KEY)
    window.localStorage.removeItem(PROJECT_SORT_STORAGE_KEY)
  })

  // #2111: the lead's own turn can be idle while its team still works in the
  // background. The sidebar must read the same team running state as the tab
  // bar — row spinner (project, pinned, task views), task-view running group,
  // and single/batch archive guards all share `runningSessionIds`.
  describe('Agent Team running state (#2111)', () => {
    const teamLeadId = 'team-lead'
    const idlePeerId = 'idle-peer'
    const teamProject = '/workspace/team-alpha'
    const activeWorker: TeamMember = { agentId: 'worker', role: 'Worker', status: 'running', activity: 'active' }
    const stoppedWorker: TeamMember = { agentId: 'worker', role: 'Worker', status: 'idle', activity: 'stopped' }

    afterEach(() => {
      useChatStore.setState({ sessions: {} } as Partial<ReturnType<typeof useChatStore.getState>>)
    })

    function teamTimeline(
      members: TeamMember[],
      options: { teamName?: string; leadAgentId?: string; version?: string; leadSessionId?: string; deletedAt?: string } = {},
    ): TeamWorkbenchTimeline {
      const teamName = options.teamName ?? 'review-team'
      const leadAgentId = options.leadAgentId ?? 'lead'
      const leadSessionId = options.leadSessionId ?? teamLeadId
      const now = new Date().toISOString()
      return {
        teamName,
        loading: false,
        error: null,
        snapshots: [{
          version: options.version ?? 'v1',
          generatedAt: now,
          ...(options.deletedAt ? { deletedAt: options.deletedAt } : {}),
          team: {
            name: teamName,
            leadAgentId,
            leadSessionId,
            createdAt: now,
            members: [{ agentId: leadAgentId, role: 'Lead', status: 'idle', activity: 'idle' }, ...members],
          },
          tasks: [],
          messages: [],
        }],
      }
    }

    function seedClaudeTeam(
      members: TeamMember[],
      options: { planState?: 'launching' | 'running' | 'completed'; withPeer?: boolean; pinned?: boolean } = {},
    ) {
      const now = new Date().toISOString()
      const sessions = [makeSession(teamLeadId, 'Team Lead', teamProject, now)]
      if (options.withPeer) {
        sessions.push(makeSession(idlePeerId, 'Idle Peer', teamProject, now))
      }
      useSessionStore.setState({
        sessions,
        ...(options.pinned ? { pinnedSessionIds: [teamLeadId] } : {}),
      })
      useChatStore.setState({
        sessions: {
          [teamLeadId]: makeChatSessionState({
            chatState: 'idle',
            // Teammate containers are excluded from `hasRunningBackgroundTasks`;
            // keeping one here mirrors the real runtime state from #2111.
            backgroundAgentTasks: {
              teammate: {
                taskId: 'teammate',
                taskType: 'in_process_teammate',
                status: 'running',
                startedAt: 1,
                updatedAt: 1,
              },
            },
          }),
        },
      } as Partial<ReturnType<typeof useChatStore.getState>>)
      useTeamStore.setState({
        workbenchesBySession: { [teamLeadId]: teamTimeline(members) },
      } as Partial<ReturnType<typeof useTeamStore.getState>>)
      useTeamPlanStore.setState({
        bySession: {
          [teamLeadId]: {
            plan: { state: options.planState ?? 'running' } as never,
            loading: false,
            busy: false,
            error: null,
            conflict: false,
          },
        },
      } as Partial<ReturnType<typeof useTeamPlanStore.getState>>)
    }

    function leadRow(): HTMLElement {
      return screen.getByRole('button', { name: /^Team Lead/ })
    }

    it('shows the running spinner in project and pinned views while the lead is idle and a teammate works', () => {
      seedClaudeTeam([activeWorker])
      const { unmount } = render(<Sidebar />)
      expect(within(leadRow()).getByLabelText('Session running')).toBeInTheDocument()
      unmount()

      seedClaudeTeam([activeWorker], { pinned: true })
      render(<Sidebar />)
      const pinnedSection = screen.getByTestId('sidebar-pinned-sessions-section')
      const pinnedRow = within(pinnedSection).getByRole('button', { name: /^Team Lead/ })
      expect(within(pinnedRow).getByLabelText('Session running')).toBeInTheDocument()
    })

    it('hoists the team-running session into the task view running group while keeping idle peers in their time bucket', async () => {
      seedClaudeTeam([activeWorker], { withPeer: true })
      render(<Sidebar />)
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Task view' })) })

      const runningGroup = await screen.findByTestId('sidebar-task-group-running')
      const row = within(runningGroup).getByRole('button', { name: /^Team Lead/ })
      expect(within(row).getByLabelText('Session running')).toBeInTheDocument()

      const todayGroup = screen.getByTestId('sidebar-task-group-today')
      expect(within(todayGroup).getByRole('button', { name: /^Idle Peer/ })).toBeInTheDocument()
      expect(within(todayGroup).queryByRole('button', { name: /^Team Lead/ })).not.toBeInTheDocument()
    })

    it('protects the team-running session from single-session and batch archiving', async () => {
      seedClaudeTeam([activeWorker], { withPeer: true })
      setSessionsArchived.mockResolvedValueOnce({ successes: [idlePeerId], failures: [] })
      render(<Sidebar />)

      fireEvent.contextMenu(screen.getByText('Team Lead'))
      const archive = screen.getByRole('menuitem', { name: 'sidebar.archiveSession' })
      expect(archive).toBeDisabled()
      expect(archive).toHaveAttribute('title', 'sidebar.archiveBusy')

      fireEvent.click(screen.getByRole('button', { name: 'Batch manage' }))
      fireEvent.click(screen.getByRole('button', { name: 'Select all' }))
      fireEvent.click(screen.getByRole('button', { name: 'sidebar.batchArchiveSelected' }))

      await waitFor(() => expect(setSessionsArchived).toHaveBeenCalledWith([idlePeerId], true))
      await waitFor(() => expect(addToast).toHaveBeenCalledWith({ type: 'error', message: 'sidebar.batchArchiveFailed' }))
    })

    it('clears the spinner, task-view running group, and archive guard once Stop pauses every teammate', async () => {
      // Stop pauses the team without ending the plan, so `plan.state` stays
      // 'running' while every non-lead member reads 'stopped'.
      seedClaudeTeam([stoppedWorker], { planState: 'running' })
      render(<Sidebar />)

      expect(within(leadRow()).queryByLabelText('Session running')).not.toBeInTheDocument()
      fireEvent.contextMenu(screen.getByText('Team Lead'))
      expect(screen.getByRole('menuitem', { name: 'sidebar.archiveSession' })).not.toBeDisabled()

      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Task view' })) })
      expect(screen.queryByTestId('sidebar-task-group-running')).not.toBeInTheDocument()
      const todayGroup = screen.getByTestId('sidebar-task-group-today')
      expect(within(todayGroup).getByRole('button', { name: /^Team Lead/ })).toBeInTheDocument()
    })

    it('tracks Antigravity Swarm running and paused states without a Claude team plan', () => {
      const swarmName = 'agy-swarm-0679f85e-556a-45da-82fa-d22c2c16206a'
      const coordinatorId = `coordinator@${swarmName}`
      const workerId = `worker@${swarmName}`
      useSessionStore.setState({
        sessions: [makeSession(teamLeadId, 'Team Lead', teamProject, new Date().toISOString())],
      })
      useChatStore.setState({
        sessions: { [teamLeadId]: makeChatSessionState({ chatState: 'idle' }) },
      } as Partial<ReturnType<typeof useChatStore.getState>>)
      useTeamStore.setState({
        workbenchesBySession: {
          [teamLeadId]: teamTimeline(
            [{ agentId: workerId, name: 'worker', role: 'worker', status: 'running', activity: 'active' }],
            { teamName: swarmName, leadAgentId: coordinatorId },
          ),
        },
      } as Partial<ReturnType<typeof useTeamStore.getState>>)

      render(<Sidebar />)
      expect(within(leadRow()).getByLabelText('Session running')).toBeInTheDocument()
      fireEvent.contextMenu(screen.getByText('Team Lead'))
      expect(screen.getByRole('menuitem', { name: 'sidebar.archiveSession' })).toBeDisabled()

      act(() => {
        useTeamStore.setState({
          workbenchesBySession: {
            [teamLeadId]: teamTimeline(
              [{ agentId: workerId, name: 'worker', role: 'worker', status: 'idle', activity: 'stopped' }],
              { teamName: swarmName, leadAgentId: coordinatorId, version: 'v2' },
            ),
          },
        } as Partial<ReturnType<typeof useTeamStore.getState>>)
      })

      expect(within(leadRow()).queryByLabelText('Session running')).not.toBeInTheDocument()
      fireEvent.contextMenu(screen.getByText('Team Lead'))
      expect(screen.getByRole('menuitem', { name: 'sidebar.archiveSession' })).not.toBeDisabled()
    })

    it('does not re-render Sidebar on team roster polls that leave running status unchanged (#1480)', () => {
      seedClaudeTeam([activeWorker])
      const onRender = vi.fn()
      render(<Profiler id="sidebar-team" onRender={onRender}><Sidebar /></Profiler>)
      expect(within(leadRow()).getByLabelText('Session running')).toBeInTheDocument()

      onRender.mockClear()
      act(() => {
        useTeamStore.setState({
          workbenchesBySession: {
            [teamLeadId]: teamTimeline([activeWorker], { version: 'v2' }),
          },
        } as Partial<ReturnType<typeof useTeamStore.getState>>)
      })
      expect(onRender).not.toHaveBeenCalled()

      act(() => {
        useTeamStore.setState({
          workbenchesBySession: {
            [teamLeadId]: teamTimeline([stoppedWorker], { version: 'v3' }),
          },
        } as Partial<ReturnType<typeof useTeamStore.getState>>)
      })
      expect(onRender).toHaveBeenCalled()
      expect(within(leadRow()).queryByLabelText('Session running')).not.toBeInTheDocument()
    })

    it('clears the sidebar spinner and archive guard after Stop & Close while keeping them on Keep Running', () => {
      seedClaudeTeam([activeWorker])
      useTabStore.setState({
        tabs: [{ sessionId: teamLeadId, title: 'Team Lead', type: 'session', status: 'idle' }],
        activeTabId: teamLeadId,
      })
      useChatStore.setState({
        stopGeneration: vi.fn(),
        disconnectSession,
      } as Partial<ReturnType<typeof useChatStore.getState>>)

      render(<Sidebar />)
      expect(within(leadRow()).getByLabelText('Session running')).toBeInTheDocument()

      const tabs = useTabStore.getState().tabs
      const runningIds = getRunningSessionIds(tabs)
      expect(runningIds).toEqual([teamLeadId])

      // Keep Running preserves the background spinner and archive guard.
      act(() => {
        closeTabsWithPolicy(tabs, runningIds, false)
      })
      expect(within(leadRow()).getByLabelText('Session running')).toBeInTheDocument()

      // Reopen and Stop & Close: spinner and archive guard must clear immediately.
      act(() => {
        useTabStore.setState({
          tabs: [{ sessionId: teamLeadId, title: 'Team Lead', type: 'session', status: 'idle' }],
          activeTabId: teamLeadId,
        })
        closeTabsWithPolicy(useTabStore.getState().tabs, [teamLeadId], true)
      })
      expect(within(leadRow()).queryByLabelText('Session running')).not.toBeInTheDocument()
      fireEvent.contextMenu(screen.getByText('Team Lead'))
      expect(screen.getByRole('menuitem', { name: 'sidebar.archiveSession' })).not.toBeDisabled()
    })

    it('clears the spinner and archive guard when a deleted team tombstone leaves only the lead', () => {
      seedClaudeTeam([], { planState: 'running' })
      useTeamStore.setState({
        workbenchesBySession: {
          [teamLeadId]: teamTimeline([], { deletedAt: new Date().toISOString() }),
        },
      } as Partial<ReturnType<typeof useTeamStore.getState>>)

      render(<Sidebar />)
      expect(within(leadRow()).queryByLabelText('Session running')).not.toBeInTheDocument()
      fireEvent.contextMenu(screen.getByText('Team Lead'))
      expect(screen.getByRole('menuitem', { name: 'sidebar.archiveSession' })).not.toBeDisabled()
    })
  })

  it('keeps an archive-only project as a quiet row and browses its archive in place of the list', async () => {
    const archived = { ...makeSession('archived-1', 'Archived conversation', '/workspace/alpha', '2026-01-01'), archived: true }
    useSessionStore.setState({ sessions: [archived], projectArchivedTotals: { '/workspace/alpha': 1 } })
    sessionsApiMock.listProjectHistory.mockResolvedValue({ sessions: [archived], nextCursor: null })
    render(<Sidebar />)

    const group = screen.getByTestId('sidebar-project-group-workspace-alpha')
    expect(within(group).queryByText('Archived conversation')).not.toBeInTheDocument()
    expect(within(group).getByText('sidebar.projectAllArchived')).toBeInTheDocument()
    expect(screen.queryByTestId('sidebar-project-count-workspace-alpha')).not.toBeInTheDocument()
    expect(within(group).queryByRole('button', { name: /sidebar\.archivedSessions/ })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Project actions for alpha' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'sidebar.archivedSessions' }))

    const view = screen.getByTestId('sidebar-archive-view')
    expect(await within(view).findByText('Archived conversation')).toBeInTheDocument()
    expect(sessionsApiMock.listProjectHistory).toHaveBeenCalledWith(
      expect.objectContaining({ projectRoot: '/workspace/alpha', archived: true }), expect.anything(),
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByTestId('sidebar-projects-header')).not.toBeInTheDocument()
    expect(screen.queryByTestId('sidebar-project-group-workspace-alpha')).not.toBeInTheDocument()

    fireEvent.click(within(view).getByRole('button', { name: 'sidebar.archiveBack' }))
    expect(screen.queryByTestId('sidebar-archive-view')).not.toBeInTheDocument()
    expect(screen.getByTestId('sidebar-projects-header')).toBeInTheDocument()
    expect(screen.getByTestId('sidebar-project-group-workspace-alpha')).toBeInTheDocument()
  })

  it('offers no group selection for an archive-only project in batch mode', () => {
    useSessionStore.setState({
      sessions: [makeSession('live-1', 'Live session', '/workspace/beta', '2026-01-02')],
      projectArchivedTotals: { '/workspace/alpha': 2 },
      isBatchMode: true,
    })
    render(<Sidebar />)

    expect(screen.getByRole('button', { name: 'Select beta' })).toHaveTextContent('Select all')
    expect(screen.queryByRole('button', { name: 'Select alpha' })).not.toBeInTheDocument()
    expect(within(screen.getByTestId('sidebar-project-group-workspace-alpha')).getByText('sidebar.projectAllArchived')).toBeInTheDocument()
  })

  it('does not put an archive entry inside a project that still has sessions', () => {
    useSessionStore.setState({
      sessions: [makeSession('live-1', 'Live session', '/workspace/alpha', '2026-01-02')],
      projectSessionTotals: { '/workspace/alpha': 1 },
      projectArchivedTotals: { '/workspace/alpha': 5 },
    })
    render(<Sidebar />)

    const group = screen.getByTestId('sidebar-project-group-workspace-alpha')
    expect(within(group).getByText('Live session')).toBeInTheDocument()
    expect(within(group).queryByText(/sidebar\.archivedSessions/)).not.toBeInTheDocument()
    expect(within(group).queryByText('sidebar.projectAllArchived')).not.toBeInTheDocument()
    expect(screen.getByTestId('sidebar-project-count-workspace-alpha')).toHaveTextContent('1')
  })

  it('opens every archived session from the projects menu and leaves batch mode first', async () => {
    useSessionStore.setState({
      sessions: [makeSession('live-1', 'Live session', '/workspace/alpha', '2026-01-02')],
      isBatchMode: true,
    })
    sessionsApiMock.list.mockResolvedValue({ sessions: [], total: 0 })
    render(<Sidebar />)

    fireEvent.click(screen.getByRole('button', { name: 'Project menu' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'sidebar.archivedSessions' }))

    const view = screen.getByTestId('sidebar-archive-view')
    expect(within(view).getByText('sidebar.archivedSessions')).toBeInTheDocument()
    await waitFor(() => expect(sessionsApiMock.list).toHaveBeenCalledWith(
      expect.objectContaining({ archived: true, offset: 0 }), expect.anything(),
    ))
    expect(useSessionStore.getState().isBatchMode).toBe(false)
    expect(screen.queryByRole('button', { name: 'Cancel batch mode' })).not.toBeInTheDocument()
  })

  it('archives from the session menu and offers one undo', async () => {
    useSessionStore.setState({ sessions: [makeSession('archive-target', 'Archive target', '/workspace/alpha', '2026-01-01')] })
    setSessionArchived.mockResolvedValueOnce(undefined)
    render(<Sidebar />)
    fireEvent.contextMenu(screen.getByText('Archive target'))
    const menu = screen.getByRole('menu')
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Pin conversation', 'Rename', 'Copy Markdown', 'Export Markdown', 'sidebar.archiveSession', 'Delete',
    ])
    expect(within(menu).getByRole('separator')).toBeInTheDocument()

    fireEvent.click(within(menu).getByRole('menuitem', { name: 'sidebar.archiveSession' }))

    await waitFor(() => expect(addToast).toHaveBeenCalledWith(expect.objectContaining({
      type: 'success',
      message: 'sidebar.archivedToast',
      action: expect.objectContaining({ label: 'common.undo' }),
    })))
    expect(setSessionArchived).toHaveBeenCalledWith('archive-target', true)
    expect(setSessionsArchived).not.toHaveBeenCalled()

    await act(async () => addToast.mock.calls[0]![0].action.onClick())
    expect(setSessionsArchived).toHaveBeenCalledWith(['archive-target'], false)
  })

  it('copies and exports complete Markdown and reports incomplete ordinary history', async () => {
    const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
    const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')
    const createObjectURL = vi.fn(() => 'blob:sidebar-markdown')
    const revokeObjectURL = vi.fn()
    const downloads: Array<{ href: string; download: string }> = []
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push({ href: this.href, download: this.download })
    })
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL })

    try {
      useSessionStore.setState({ sessions: [makeSession('markdown-target', 'Markdown target', '/workspace/alpha', '2026-01-01')] })
      sessionsApiMock.getFullHistory.mockResolvedValue({
        messages: [{ id: 'm1', type: 'user', content: 'Prompt body', timestamp: '2026-01-01T00:00:00.000Z' }],
        page: { historyComplete: true, contentTruncated: false, omittedOversizedEntries: 0 },
      })
      clipboardMock.copyTextToClipboard.mockResolvedValue(true)
      render(<Sidebar />)
      fireEvent.contextMenu(screen.getByText('Markdown target'))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Copy Markdown' }))
      await waitFor(() => expect(clipboardMock.copyTextToClipboard).toHaveBeenCalledWith(expect.stringContaining('Prompt body')))
      expect(addToast).toHaveBeenCalledWith({ type: 'success', message: 'Markdown copied.' })

      fireEvent.contextMenu(screen.getByText('Markdown target'))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Export Markdown' }))
      await waitFor(() => expect(downloads).toEqual([{ href: 'blob:sidebar-markdown', download: 'Markdown target.md' }]))
      expect(addToast).toHaveBeenCalledWith({ type: 'success', message: 'Markdown exported.' })

      sessionsApiMock.getFullHistory.mockResolvedValueOnce({
        messages: [], page: { historyComplete: false, contentTruncated: false, omittedOversizedEntries: 0 },
      })
      fireEvent.contextMenu(screen.getByText('Markdown target'))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Copy Markdown' }))
      await waitFor(() => expect(addToast).toHaveBeenCalledWith({ type: 'error', message: 'The session history is incomplete, so Markdown was not created.' }))
    } finally {
      clickSpy.mockRestore()
      if (originalCreateObjectURL) Object.defineProperty(URL, 'createObjectURL', originalCreateObjectURL)
      else Reflect.deleteProperty(URL, 'createObjectURL')
      if (originalRevokeObjectURL) Object.defineProperty(URL, 'revokeObjectURL', originalRevokeObjectURL)
      else Reflect.deleteProperty(URL, 'revokeObjectURL')
    }
  })

  it('leaves a rejected session usable and without an undo', async () => {
    useSessionStore.setState({ sessions: [makeSession('archive-target', 'Archive target', '/workspace/alpha', '2026-01-01')] })
    setSessionArchived.mockRejectedValueOnce(new Error('fixture write failure'))
    render(<Sidebar />)
    fireEvent.contextMenu(screen.getByText('Archive target'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'sidebar.archiveSession' }))
    await waitFor(() => expect(setSessionArchived).toHaveBeenCalledWith('archive-target', true))
    await waitFor(() => expect(addToast).toHaveBeenCalledWith({ type: 'error', message: 'sidebar.archiveFailed' }))
    expect(addToast).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Archive target')).toBeInTheDocument()
    expect(disconnectSession).not.toHaveBeenCalled()
    expect(deleteSession).not.toHaveBeenCalled()
  })

  it('disables archiving when the session is waiting for approval', () => {
    useSessionStore.setState({ sessions: [makeSession('archive-waiting', 'Waiting session', '/workspace/alpha', '2026-01-01')] })
    useChatStore.setState({ sessions: { 'archive-waiting': makeChatSessionState(openRequest) } })
    render(<Sidebar />)
    fireEvent.contextMenu(screen.getByText('Waiting session'))
    const archive = screen.getByRole('menuitem', { name: 'sidebar.archiveSession' })
    expect(archive).toBeDisabled()
    expect(archive).toHaveAttribute('title', 'sidebar.archiveBusy')
  })

  it('flips the session context menu upward when opened near the bottom of the window', () => {
    // Regression anchor (#1976): placing the menu directly at (clientX, clientY)
    // pushed the lower actions (Archive, Delete) past the window bottom when
    // right-clicking a session near the bottom of the sidebar.
    const width = 180
    const height = 180
    const originalWidth = window.innerWidth
    const originalHeight = window.innerHeight
    window.innerWidth = 1024
    window.innerHeight = 768
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.getAttribute('role') === 'menu'
        ? { x: 0, y: 0, top: 0, left: 0, right: width, bottom: height, width, height, toJSON: () => ({}) }
        : { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }
    })

    try {
      useSessionStore.setState({ sessions: [makeSession('bottom-session', 'Bottom session', '/workspace/alpha', '2026-01-01')] })
      render(<Sidebar />)

      const clientX = 120
      const clientY = window.innerHeight - 20
      fireEvent.contextMenu(screen.getByText('Bottom session'), { clientX, clientY })

      const menu = screen.getByRole('menu')
      const left = Number.parseFloat(menu.style.left)
      const top = Number.parseFloat(menu.style.top)
      expect(menu.parentElement).toBe(document.body)
      expect(menu.style.position).toBe('fixed')
      expect(left).toBe(clientX)
      expect(top).toBe(clientY - height)
      expect(top).toBeGreaterThanOrEqual(8)
      expect(top + height).toBeLessThanOrEqual(window.innerHeight - 8)
      expect(menu.style.visibility).toBe('visible')
    } finally {
      measure.mockRestore()
      window.innerWidth = originalWidth
      window.innerHeight = originalHeight
    }
  })

  it('clamps the session context menu inside a short viewport and dismisses only on sidebar scroll or window resize', () => {
    const width = 180
    const height = 180
    const originalWidth = window.innerWidth
    const originalHeight = window.innerHeight
    window.innerWidth = 400
    window.innerHeight = 260
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.getAttribute('role') === 'menu'
        ? { x: 0, y: 0, top: 0, left: 0, right: width, bottom: height, width, height, toJSON: () => ({}) }
        : { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }
    })

    try {
      useSessionStore.setState({ sessions: [makeSession('short-viewport-session', 'Short viewport session', '/workspace/alpha', '2026-01-01')] })
      render(
        <div>
          <Sidebar />
          <div data-testid="unrelated-chat-scroll" />
        </div>,
      )

      // Neither opening downward (140 + 180 = 320 > 252) nor flipping upward
      // (140 - 180 = -40 < 8) fits, and clientX is near the right edge.
      fireEvent.contextMenu(screen.getByText('Short viewport session'), { clientX: 390, clientY: 140 })

      const menu = screen.getByRole('menu')
      const left = Number.parseFloat(menu.style.left)
      const top = Number.parseFloat(menu.style.top)
      expect(left).toBeGreaterThanOrEqual(8)
      expect(left + width).toBeLessThanOrEqual(window.innerWidth - 8)
      expect(top).toBeGreaterThanOrEqual(8)
      expect(top + height).toBeLessThanOrEqual(window.innerHeight - 8)
      expect(menu.style.visibility).toBe('visible')

      // Streaming chat auto-scroll outside the sidebar must not dismiss sidebar menus.
      fireEvent.scroll(screen.getByTestId('unrelated-chat-scroll'))
      expect(screen.getByRole('menu')).toBeInTheDocument()

      // Scrolling the sidebar's own session list dismisses the menu.
      fireEvent.scroll(screen.getByTestId('sidebar-session-scroll-area'))
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()

      // Window resize also dismisses an open menu.
      fireEvent.contextMenu(screen.getByText('Short viewport session'), { clientX: 390, clientY: 140 })
      expect(screen.getByRole('menu')).toBeInTheDocument()
      fireEvent(window, new Event('resize'))
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    } finally {
      measure.mockRestore()
      window.innerWidth = originalWidth
      window.innerHeight = originalHeight
    }
  })

  it('caps the session context menu height when the viewport is shorter than the menu', () => {
    const width = 180
    const height = 180
    const originalWidth = window.innerWidth
    const originalHeight = window.innerHeight
    window.innerWidth = 400
    window.innerHeight = 160
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.getAttribute('role') === 'menu'
        ? { x: 0, y: 0, top: 0, left: 0, right: width, bottom: height, width, height, toJSON: () => ({}) }
        : { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }
    })

    try {
      useSessionStore.setState({ sessions: [makeSession('tiny-viewport-session', 'Tiny viewport session', '/workspace/alpha', '2026-01-01')] })
      render(<Sidebar />)

      fireEvent.contextMenu(screen.getByText('Tiny viewport session'), { clientX: 120, clientY: 120 })

      const menu = screen.getByRole('menu')
      expect(Number.parseFloat(menu.style.top)).toBe(8)
      expect(Number.parseFloat(menu.style.maxHeight)).toBe(160 - 8 - 8)
      expect(menu.className).toContain('overflow-y-auto')
    } finally {
      measure.mockRestore()
      window.innerWidth = originalWidth
      window.innerHeight = originalHeight
    }
  })

  it('archives the batch selection, skips busy sessions, and undoes the archived ones together', async () => {
    useSessionStore.setState({
      sessions: [
        makeSession('batch-1', 'First batch session', '/workspace/alpha', '2026-01-03'),
        makeSession('batch-2', 'Second batch session', '/workspace/alpha', '2026-01-02'),
        makeSession('batch-waiting', 'Waiting batch session', '/workspace/alpha', '2026-01-01'),
      ],
    })
    useChatStore.setState({ sessions: { 'batch-waiting': makeChatSessionState(openRequest) } })
    setSessionsArchived.mockResolvedValueOnce({ successes: ['batch-1', 'batch-2'], failures: [] })
    render(<Sidebar />)

    fireEvent.click(screen.getByRole('button', { name: 'Batch manage' }))
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }))
    expect(screen.getByText('3 selected')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'sidebar.batchArchiveSelected' }))

    await waitFor(() => expect(setSessionsArchived).toHaveBeenCalledWith(['batch-1', 'batch-2'], true))
    await waitFor(() => expect(addToast).toHaveBeenCalledWith({ type: 'error', message: 'sidebar.batchArchiveFailed' }))
    const success = addToast.mock.calls.find(([toast]) => toast.type === 'success')![0]
    expect(success).toMatchObject({ message: 'sidebar.batchArchiveSucceeded', action: { label: 'common.undo' } })
    // A refused session stays selected, so batch mode stays open for it.
    expect(useSessionStore.getState().isBatchMode).toBe(true)

    await act(async () => success.action.onClick())
    expect(setSessionsArchived).toHaveBeenLastCalledWith(['batch-1', 'batch-2'], false)
  })

  it('keeps batch archive and delete buttons single-line with symmetrical non-shrinking icons', () => {
    useSessionStore.setState({
      sessions: [makeSession('batch-layout-1', 'Batch layout session', '/workspace/alpha', '2026-01-03')],
      isBatchMode: true,
    })
    render(<Sidebar />)

    const archiveButton = screen.getByRole('button', { name: 'sidebar.batchArchiveSelected' })
    const deleteButton = screen.getByRole('button', { name: 'Delete selected (0)' })

    for (const [button, expectedTitle] of [
      [archiveButton, 'sidebar.batchArchiveSelected'],
      [deleteButton, 'Delete selected (0)'],
    ] as const) {
      expect(button).toHaveClass('min-w-0', 'whitespace-nowrap', 'tabular-nums')
      expect(button).toHaveAttribute('title', expectedTitle)
      expect(button.querySelector('svg')).toHaveClass('shrink-0')
      const label = button.querySelector('span')
      expect(label).toHaveClass('min-w-0', 'truncate')
      expect(label).toHaveTextContent(expectedTitle)
    }
  })

  it('opens an editable draft without allocating a session from the sidebar', async () => {
    createSession.mockResolvedValue('session-new-1')

    render(<Sidebar />)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'New Session' }))
    })

    await waitFor(() => {
      expect(useUIStore.getState().newSessionDraft?.workDir).toBe('')
      expect(createSession).not.toHaveBeenCalled()
      expect(connectToSession).not.toHaveBeenCalled()
    })

    expect(useTabStore.getState().tabs).toEqual([])
    expect(useTabStore.getState().activeTabId).toBeNull()
    expect(screen.getByRole('complementary')).not.toHaveAttribute('data-desktop-drag-region')
    expect(screen.getByTestId('sidebar-title-region')).toHaveAttribute('data-desktop-drag-region')
  })

  it('keeps every control in the title region clickable on the drag region', async () => {
    // Only controls inside a drag region are no-drag now, so the rule has to
    // name every kind the titlebars hold — the repository link here is an <a>,
    // not a button, and dropping `a` from the rule would let a press on it
    // drag the window instead.
    const root = document.body.appendChild(document.createElement('div'))
    root.id = 'root'
    render(<Sidebar />, { container: root })

    const titleRegion = screen.getByTestId('sidebar-title-region')
    expect(resolveAppRegion(titleRegion)).toBe('drag')
    const controls = Array.from(titleRegion.querySelectorAll('a, button'))
    expect(controls.some((control) => control.tagName === 'A')).toBe(true)
    expect(controls.some((control) => control.tagName === 'BUTTON')).toBe(true)
    for (const control of controls) {
      expect(resolveAppRegion(control), control.outerHTML).toBe('no-drag')
    }
  })

  it('answers the Cmd+N request like the New Session item, in the project on screen', async () => {
    createSession.mockResolvedValue('session-from-shortcut')
    useSessionStore.setState({
      sessions: [
        makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', new Date().toISOString()),
      ],
    })
    useTabStore.setState({
      tabs: [{ sessionId: 'alpha-1', title: 'Alpha Session', type: 'session', status: 'idle' }],
      activeTabId: 'alpha-1',
    })

    render(<Sidebar />)
    expect(createSession).not.toHaveBeenCalled()

    await act(async () => {
      useUIStore.getState().requestNewSession()
    })

    await waitFor(() => {
      expect(useUIStore.getState().newSessionDraft?.workDir).toBe('/workspace/alpha')
      expect(createSession).not.toHaveBeenCalled()
      expect(connectToSession).not.toHaveBeenCalled()
    })
    expect(useTabStore.getState().activeTabId).toBeNull()
    expect(useTabStore.getState().tabs.map((tab) => tab.sessionId)).toEqual(['alpha-1'])
  })

  it('retains the effective draft project on another Cmd+N before the first send', () => {
    useUIStore.getState().startNewSessionDraft('/workspace/changed-draft')
    useTabStore.setState({ activeTabId: null })
    render(<Sidebar />)
    const revision = useUIStore.getState().newSessionDraft!.revision
    act(() => useUIStore.getState().requestNewSession())
    expect(useUIStore.getState().newSessionDraft).toEqual({ workDir: '/workspace/changed-draft', revision, hasContent: false })
    expect(createSession).not.toHaveBeenCalled()
  })

  // Production order: the first paint has no active tab, so ContentRouter
  // makes the desktop draft before the saved tabs are restored. That empty
  // draft used to swallow every later "New session" into a project-less
  // composer and announce a draft that did not exist.
  it('lands New Session in the restored chat project although a draft was made before the tabs came back', () => {
    useSessionStore.setState({ sessions: [makeSession('alpha-1', 'Alpha', '/workspace/alpha', new Date().toISOString())] })
    render(<><Sidebar /><ContentRouter /></>)
    const startupDraft = useUIStore.getState().newSessionDraft
    expect(startupDraft?.workDir).toBe('')

    act(() => useTabStore.setState({
      tabs: [{ sessionId: 'alpha-1', title: 'Alpha', type: 'session', status: 'idle' }],
      activeTabId: 'alpha-1',
    }))
    fireEvent.click(screen.getByRole('button', { name: 'New Session' }))

    expect(useUIStore.getState().newSessionDraft?.workDir).toBe('/workspace/alpha')
    expect(addToast).not.toHaveBeenCalled()
    // Moved, not replaced: the same composer, so nothing in it is lost.
    expect(useUIStore.getState().newSessionDraft).toEqual({ ...startupDraft, workDir: '/workspace/alpha' })
    expect(useTabStore.getState().activeTabId).toBeNull()
    expect(screen.getByTestId('new-session-draft-panel')).not.toHaveAttribute('inert')
    expect(createSession).not.toHaveBeenCalled()
  })

  it('moves an empty draft to the project whose + was pressed, without a toast', () => {
    useSessionStore.setState({ sessions: [makeSession('alpha', 'Alpha', '/workspace/alpha', new Date().toISOString())] })
    useUIStore.getState().startNewSessionDraft('/workspace/previous')
    const { revision } = useUIStore.getState().newSessionDraft!
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: 'New session in alpha' }))
    expect(useUIStore.getState().newSessionDraft?.workDir).toBe('/workspace/alpha')
    expect(addToast).not.toHaveBeenCalled()
    expect(useUIStore.getState().newSessionDraft).toEqual({ workDir: '/workspace/alpha', revision, hasContent: false })
    expect(useTabStore.getState().activeTabId).toBeNull()
  })

  it('starts a blank session from an empty draft that had a project', () => {
    useUIStore.getState().startNewSessionDraft('/workspace/previous')
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: 'New project' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'New blank session' }))
    expect(useUIStore.getState().newSessionDraft?.workDir).toBe('')
    expect(addToast).not.toHaveBeenCalled()
  })

  it('returns to the same unsent composer through real sidebar navigation after closing settings', () => {
    useSessionStore.setState({ sessions: [makeSession('old', 'Old', '/workspace/old', new Date().toISOString())] })
    useTabStore.setState({ tabs: [{ sessionId: 'old', title: 'Old', type: 'session', status: 'idle' }], activeTabId: 'old' })
    render(<><Sidebar /><ContentRouter /></>)
    fireEvent.click(screen.getByRole('button', { name: 'New Session' }))
    const composer = screen.getByLabelText('Draft text')
    fireEvent.change(composer, { target: { value: 'Keep these unsent edits' } })
    const draft = useUIStore.getState().newSessionDraft
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    act(() => useTabStore.getState().closeTab(useTabStore.getState().activeTabId!))
    expect(useTabStore.getState().activeTabId).toBe('old')
    fireEvent.click(screen.getByRole('button', { name: 'New Session' }))
    expect(screen.getByLabelText('Draft text')).toBe(composer)
    expect(composer).toHaveValue('Keep these unsent edits')
    expect(useUIStore.getState().newSessionDraft).toBe(draft)
    expect(screen.getByTestId('new-session-draft-panel')).not.toHaveAttribute('inert')
  })

  it('preserves an unsent draft when another project requests a new chat and explains the return', () => {
    useSessionStore.setState({ sessions: [makeSession('alpha', 'Alpha', '/workspace/alpha', new Date().toISOString())] })
    useUIStore.getState().startNewSessionDraft('/workspace/unsent')
    // What the composer reports once something is typed or attached.
    useUIStore.getState().setNewSessionDraftContent(useUIStore.getState().newSessionDraft!.revision, true)
    const draft = useUIStore.getState().newSessionDraft
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: 'New session in alpha' }))
    expect(useUIStore.getState().newSessionDraft).toBe(draft)
    expect(useTabStore.getState().activeTabId).toBeNull()
    expect(addToast).toHaveBeenCalledWith({ type: 'info', message: 'sidebar.draftResumed' })
  })

  it('returns to an unsent draft in the same project without a toast', () => {
    useSessionStore.setState({ sessions: [makeSession('alpha', 'Alpha', '/workspace/alpha', new Date().toISOString())] })
    useUIStore.getState().startNewSessionDraft('/workspace/alpha')
    useUIStore.getState().setNewSessionDraftContent(useUIStore.getState().newSessionDraft!.revision, true)
    const draft = useUIStore.getState().newSessionDraft
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: 'New session in alpha' }))
    expect(useUIStore.getState().newSessionDraft).toBe(draft)
    expect(addToast).not.toHaveBeenCalled()
  })

  it('does not replay a Cmd+N request made before the sidebar mounted', async () => {
    useUIStore.getState().requestNewSession()

    render(<Sidebar />)
    await act(async () => {})

    expect(createSession).not.toHaveBeenCalled()
  })

  // The header used to render both "Claude Code Haha" and "cc-haha" and hide
  // one with a container query, so the app answered to two names depending on
  // how far the sidebar had been dragged. Only the short one ships now — and
  // the long one must not linger in the DOM, since a display-hidden copy still
  // reaches screen readers and in-page search.
  it('renders one wordmark and it is the short one', () => {
    render(<Sidebar />)

    const region = screen.getByTestId('sidebar-title-region')

    expect(region).toHaveTextContent('cc-haha')
    expect(region).not.toHaveTextContent('Claude Code')
  })

  it('groups sessions by project and expands overflow rows', () => {
    const base = new Date('2026-05-15T10:00:00.000Z').getTime()
    useSessionStore.setState({
      sessions: [
        ...Array.from({ length: 11 }, (_, index) => (
          makeSession(
            `alpha-${index + 1}`,
            index === 0 ? 'Alpha newest' : index === 10 ? 'Alpha hidden' : `Alpha ${index + 1}`,
            '/workspace/alpha',
            new Date(base - index * 1000).toISOString(),
          )
        )),
        makeSession('beta-1', 'Beta only', '/workspace/beta', new Date(base - 4000).toISOString()),
      ],
    })

    render(<Sidebar />)

    expect(screen.getByText('Projects')).toBeInTheDocument()
    expect(screen.getByText('alpha')).toBeInTheDocument()
    expect(screen.queryByText('/workspace/alpha')).not.toBeInTheDocument()
    expect(screen.getByText('beta')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Alpha newest/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Alpha hidden/ })).not.toBeInTheDocument()
    // Rows span the full width (so the selected card does) and carry the
    // indent themselves: `pl-8` lands the title on the project name's line.
    expect(screen.getByRole('button', { name: /Alpha newest/ })).toHaveClass('pl-8')
    expect(screen.getByTestId('sidebar-project-count-workspace-alpha')).toHaveTextContent('11')
    expect(screen.getByRole('button', { name: 'Collapse alpha' })).toHaveAttribute('data-state', 'open')
    expect(screen.getByTestId('sidebar-project-icon-workspace-alpha')).toHaveAttribute('data-icon-state', 'open')

    fireEvent.click(screen.getByRole('button', { name: 'Expand display' }))

    expect(screen.getByRole('button', { name: /Alpha hidden/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Collapse display' })).toBeInTheDocument()
  })

  describe('a folded project with a session waiting on the user', () => {
    // Eleven sessions against a six-row preview: the last two are past the fold.
    function seedFoldedProject() {
      const base = new Date('2026-05-15T10:00:00.000Z').getTime()
      useSessionStore.setState({
        sessions: Array.from({ length: 11 }, (_, index) => (
          makeSession(
            `alpha-${index + 1}`,
            index === 10 ? 'Alpha waiting' : index === 9 ? 'Alpha folded' : `Alpha ${index + 1}`,
            '/workspace/alpha',
            new Date(base - index * 1000).toISOString(),
          )
        )),
      })
    }

    it('keeps the waiting row on screen while its quiet neighbour stays folded away', () => {
      seedFoldedProject()
      useChatStore.setState({
        sessions: { 'alpha-11': makeChatSessionState({ chatState: 'tool_executing', ...openRequest }) },
      } as Partial<ReturnType<typeof useChatStore.getState>>)

      render(<Sidebar />)

      // On a phone the dot on the menu button points at this row, and there is no
      // tab strip to fall back on: a row folded out of the drawer would end the
      // signal one step short.
      const waitingRow = screen.getByRole('button', { name: /Alpha waiting/ })
      expect(within(waitingRow).getByLabelText('Waiting for your approval')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Alpha folded/ })).not.toBeInTheDocument()
    })

    it('folds the row away again once it stops waiting', () => {
      seedFoldedProject()
      useChatStore.setState({
        sessions: { 'alpha-11': makeChatSessionState({ chatState: 'tool_executing', ...openRequest }) },
      } as Partial<ReturnType<typeof useChatStore.getState>>)
      render(<Sidebar />)
      expect(screen.getByRole('button', { name: /Alpha waiting/ })).toBeInTheDocument()

      act(() => {
        useChatStore.setState({
          sessions: {
            'alpha-11': makeChatSessionState({ chatState: 'tool_executing', pendingPermission: null, pendingPermissions: {} }),
          },
        } as Partial<ReturnType<typeof useChatStore.getState>>)
      })

      expect(screen.queryByRole('button', { name: /Alpha waiting/ })).not.toBeInTheDocument()
    })

    it('keeps the open session and a waiting one visible together, in list order', () => {
      seedFoldedProject()
      useTabStore.setState({
        tabs: [{ sessionId: 'alpha-10', title: 'Alpha folded', type: 'session', status: 'idle' }],
        activeTabId: 'alpha-10',
      })
      useChatStore.setState({
        sessions: { 'alpha-11': makeChatSessionState({ chatState: 'tool_executing', ...openRequest }) },
      } as Partial<ReturnType<typeof useChatStore.getState>>)

      render(<Sidebar />)

      const rows = screen.getAllByRole('button', { name: /^Alpha / }).map((row) => row.textContent ?? '')
      expect(rows.at(-2)).toContain('Alpha folded')
      expect(rows.at(-1)).toContain('Alpha waiting')
    })
  })

  it('stays still while a session streams and updates only when it starts or stops running (#1480)', () => {
    // Every streamed token rewrote the chat-store session map. The sidebar read
    // the whole map, so each token re-rendered every project and row — with a
    // few hundred sessions and two long /goal runs streaming, the window spent
    // most of its time here and a click on New Session waited seconds.
    const base = new Date('2026-05-15T10:00:00.000Z').getTime()
    useSessionStore.setState({
      sessions: [
        makeSession('alpha-1', 'Alpha streaming', '/workspace/alpha', new Date(base).toISOString()),
        makeSession('alpha-2', 'Alpha quiet', '/workspace/alpha', new Date(base - 1000).toISOString()),
      ],
    })
    useChatStore.setState({
      sessions: { 'alpha-1': makeChatSessionState({ chatState: 'streaming' }) },
    } as Partial<ReturnType<typeof useChatStore.getState>>)
    const onRender = vi.fn()
    render(<Profiler id="sidebar" onRender={onRender}><Sidebar /></Profiler>)
    expect(within(screen.getByRole('button', { name: /Alpha streaming/ })).getByLabelText('Session running')).toBeInTheDocument()

    onRender.mockClear()
    for (const chunk of ['Run', 'Running the', 'Running the tests']) {
      act(() => {
        useChatStore.setState((state) => ({
          sessions: {
            ...state.sessions,
            'alpha-1': { ...state.sessions['alpha-1']!, streamingText: chunk, streamingResponseChars: chunk.length },
          },
        }))
      })
    }
    expect(onRender).not.toHaveBeenCalled()

    act(() => {
      useChatStore.setState((state) => ({
        sessions: { ...state.sessions, 'alpha-1': { ...state.sessions['alpha-1']!, chatState: 'idle' } },
      }))
    })
    expect(onRender).toHaveBeenCalled()
    expect(within(screen.getByRole('button', { name: /Alpha streaming/ })).queryByLabelText('Session running')).not.toBeInTheDocument()

    onRender.mockClear()
    act(() => {
      useChatStore.setState((state) => ({
        sessions: { ...state.sessions, 'alpha-2': makeChatSessionState({ chatState: 'thinking' }) },
      }))
    })
    expect(onRender).toHaveBeenCalled()
    expect(within(screen.getByRole('button', { name: /Alpha quiet/ })).getByLabelText('Session running')).toBeInTheDocument()
  })

  it('keeps row times current on its own once streaming no longer re-renders it (#1480)', () => {
    // Row times used to refresh only because every streamed token re-rendered
    // the sidebar. Without that they need their own clock.
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-15T10:00:00.000Z'))
    useSessionStore.setState({
      sessions: [makeSession('alpha-1', 'Alpha quiet', '/workspace/alpha', '2026-05-15T10:00:00.000Z')],
    })
    render(<Sidebar />)
    const row = () => screen.getByRole('button', { name: /Alpha quiet/ })
    expect(within(row()).getByText('just now')).toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(10 * 60_000)
    })
    expect(within(row()).getByText('10m ago')).toBeInTheDocument()
  })

  it('does not show a fold control when a project is at or below the collapse threshold', () => {
    const base = new Date('2026-05-15T10:00:00.000Z').getTime()
    useSessionStore.setState({
      sessions: [
        ...Array.from({ length: 6 }, (_, index) => (
          makeSession(
            `alpha-${index + 1}`,
            `Alpha ${index + 1}`,
            '/workspace/alpha',
            new Date(base - index * 1000).toISOString(),
          )
        )),
        makeSession('beta-1', 'Beta only', '/workspace/beta', new Date(base - 7000).toISOString()),
      ],
    })

    render(<Sidebar />)

    expect(screen.getByRole('button', { name: /Alpha 1/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Alpha 6/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Beta only/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Expand display' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Collapse display' })).not.toBeInTheDocument()
  })

  it('does not show a fold control after a short project is auto-expanded for history', () => {
    useSessionStore.setState({
      sessions: [
        makeSession('alpha-1', 'Alpha one', '/workspace/alpha', '2026-05-15T10:00:00.000Z'),
        makeSession('alpha-2', 'Alpha two', '/workspace/alpha', '2026-05-14T10:00:00.000Z'),
      ],
    })

    render(<Sidebar />)

    const scroller = screen.getByTestId('sidebar-project-session-list-workspace-alpha')
    Object.defineProperties(scroller, {
      clientHeight: { configurable: true, value: 80 },
      scrollHeight: { configurable: true, value: 80 },
    })
    fireEvent.wheel(scroller, { deltaY: 20 })

    expect(screen.getByRole('button', { name: /Alpha one/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Alpha two/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Expand display' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Collapse display' })).not.toBeInTheDocument()
  })

  it('lets a manual session refresh supersede a stuck automatic refresh', async () => {
    fetchSessions.mockReturnValue(new Promise(() => {}))

    render(<Sidebar />)

    await waitFor(() => expect(fetchSessions).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh sessions' }))

    await waitFor(() => expect(fetchSessions).toHaveBeenCalledTimes(2))
  })

  it('keeps the session refresh control usable when a background refresh is still loading existing sessions', async () => {
    useSessionStore.setState({
      sessions: [
        makeSession('session-loaded', 'Loaded session', '/workspace/alpha', '2026-05-15T10:00:00.000Z'),
      ],
      isLoading: true,
    })

    render(<Sidebar />)

    const refreshButton = screen.getByRole('button', { name: 'Refresh sessions' })
    expect(refreshButton).not.toBeDisabled()
    expect(refreshButton.querySelector('svg')).not.toHaveClass('animate-spin')

    fireEvent.click(refreshButton)
    await waitFor(() => expect(fetchSessions).toHaveBeenCalled())
  })

  it('exposes the full session title as a row tooltip when the label is truncated', () => {
    const longTitle = '这是一个非常非常长的会话标题，用来验证侧边栏截断后仍然可以通过气泡查看完整内容'
    useSessionStore.setState({
      sessions: [
        makeSession('session-long-title', longTitle, '/workspace/alpha', '2026-05-15T10:00:00.000Z'),
      ],
    })

    render(<Sidebar />)

    expect(screen.getByRole('button', { name: new RegExp(longTitle) })).toHaveAttribute('title', longTitle)
  })

  it('reorders project groups by dragging project headers while preserving expanded state', async () => {
    const base = new Date('2026-05-15T10:00:00.000Z').getTime()
    useSessionStore.setState({
      sessions: [
        ...Array.from({ length: 11 }, (_, index) => (
          makeSession(
            `alpha-${index + 1}`,
            index === 10 ? 'Alpha hidden' : `Alpha ${index + 1}`,
            '/workspace/alpha',
            new Date(base - index * 1000).toISOString(),
          )
        )),
        makeSession('beta-1', 'Beta Session', '/workspace/beta', new Date(base - 20_000).toISOString()),
        makeSession('gamma-1', 'Gamma Session', '/workspace/gamma', new Date(base - 30_000).toISOString()),
      ],
    })

    render(<Sidebar />)

    fireEvent.click(screen.getByRole('button', { name: 'Expand display' }))
    expect(screen.getByRole('button', { name: /Alpha hidden/ })).toBeInTheDocument()
    expect(projectGroupNames().slice(0, 3)).toEqual(['alpha', 'beta', 'gamma'])

    const dataTransfer = makeDataTransfer()
    const alphaGroup = screen.getByTestId('sidebar-project-group-workspace-alpha')
    vi.spyOn(alphaGroup, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      bottom: 100,
      left: 0,
      right: 280,
      width: 280,
      height: 100,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })

    fireEvent.dragStart(screen.getByRole('button', { name: 'Collapse gamma' }), { dataTransfer })
    fireEvent.dragOver(alphaGroup, { clientY: -10, dataTransfer })
    fireEvent.drop(alphaGroup, { clientY: -10, dataTransfer })

    await waitFor(() => {
      expect(projectGroupNames().slice(0, 3)).toEqual(['alpha', 'gamma', 'beta'])
    })
    expect(screen.getByRole('button', { name: /Alpha hidden/ })).toBeInTheDocument()
    expect(JSON.parse(window.localStorage.getItem(PROJECT_ORDER_STORAGE_KEY) ?? '[]').slice(0, 3)).toEqual([
      '/workspace/alpha',
      '/workspace/gamma',
      '/workspace/beta',
    ])
  })

  it('restores the saved project drag order on render', () => {
    window.localStorage.setItem(PROJECT_ORDER_STORAGE_KEY, JSON.stringify([
      '/workspace/beta',
      '/workspace/alpha',
    ]))
    const now = new Date().toISOString()
    useSessionStore.setState({
      sessions: [
        makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', now),
        makeSession('beta-1', 'Beta Session', '/workspace/beta', now),
        makeSession('gamma-1', 'Gamma Session', '/workspace/gamma', now),
      ],
    })

    render(<Sidebar />)

    expect(projectGroupNames().slice(0, 3)).toEqual(['beta', 'alpha', 'gamma'])
  })

  it('collapses a project group without removing the project header', () => {
    const now = new Date().toISOString()
    useSessionStore.setState({
      sessions: [
        makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', now),
        makeSession('beta-1', 'Beta Session', '/workspace/beta', now),
      ],
    })

    render(<Sidebar />)

    fireEvent.click(screen.getByRole('button', { name: 'Collapse alpha' }))

    expect(screen.getByText('alpha')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Alpha Session/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Beta Session/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Expand alpha' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Expand alpha' })).toHaveAttribute('data-state', 'closed')
    expect(screen.getByTestId('sidebar-project-icon-workspace-alpha')).toHaveAttribute('data-icon-state', 'closed')
  })

  it('restores a collapsed project group after a remount', () => {
    const now = new Date().toISOString()
    useSessionStore.setState({
      sessions: [
        makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', now),
        makeSession('beta-1', 'Beta Session', '/workspace/beta', now),
      ],
    })

    const { unmount } = render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: 'Collapse alpha' }))
    expect(JSON.parse(window.localStorage.getItem(PROJECT_COLLAPSED_STORAGE_KEY) ?? '[]')).toEqual(['/workspace/alpha'])

    // A fresh mount stands in for an app restart: the group must stay collapsed.
    unmount()
    render(<Sidebar />)

    expect(screen.getByRole('button', { name: 'Expand alpha' })).toHaveAttribute('data-state', 'closed')
    expect(screen.queryByRole('button', { name: /Alpha Session/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Beta Session/ })).toBeInTheDocument()
  })

  it('uses a bounded per-project session scroller for large expanded groups', () => {
    const base = new Date('2026-05-15T10:00:00.000Z').getTime()
    useSessionStore.setState({
      sessions: Array.from({ length: 14 }, (_, index) => (
        makeSession(`alpha-${index + 1}`, `Alpha ${index + 1}`, '/workspace/alpha', new Date(base - index * 1000).toISOString())
      )),
    })

    render(<Sidebar />)

    const expandButton = screen.getByRole('button', { name: 'Expand display' })
    expect(expandButton).toHaveAttribute('aria-expanded', 'false')
    expect(expandButton.parentElement).toHaveClass('justify-start')
    expect(expandButton).toHaveClass('text-[var(--color-text-tertiary)]', 'pl-8')

    fireEvent.click(expandButton)

    expect(screen.getByTestId('sidebar-project-session-list-workspace-alpha')).toHaveClass('max-h-[420px]', 'overflow-y-auto')
    expect(screen.getByRole('button', { name: 'Collapse display' })).toHaveAttribute('aria-expanded', 'true')
  })

  it('offers automatic history expansion when the preview contains exactly six rows', async () => {
    const base = new Date('2026-05-15T10:00:00.000Z').getTime()
    useSessionStore.setState({
      sessions: Array.from({ length: 6 }, (_, index) => (
        makeSession(`alpha-${index + 1}`, `Alpha ${index + 1}`, '/workspace/alpha', new Date(base - index * 1000).toISOString())
      )),
      projectSessionTotals: { '/workspace/alpha': 42 },
    })

    render(<Sidebar />)

    const expandButton = screen.getByRole('button', { name: 'Expand display' })
    const scroller = screen.getByTestId('sidebar-project-session-list-workspace-alpha')
    const outer = screen.getByTestId('sidebar-session-scroll-area')
    outer.getBoundingClientRect = () => ({ top: 0, bottom: 900 } as DOMRect)
    scroller.getBoundingClientRect = () => ({ top: 100, bottom: 400 } as DOMRect)
    Object.defineProperties(scroller, {
      clientHeight: { configurable: true, value: 420 },
      scrollHeight: { configurable: true, value: 300 },
    })
    fireEvent.click(expandButton)

    expect(scroller).toHaveClass('max-h-[420px]', 'overflow-y-auto')
    await waitFor(() => {
      expect(sessionsApiMock.listProjectHistory).toHaveBeenCalledWith(
        expect.objectContaining({ projectRoot: '/workspace/alpha', limit: 50 }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      )
    })
  })

  it('scrolls older sessions into their existing project and releases them on collapse', async () => {
    const recent = Array.from({ length: 14 }, (_, index) => (
      makeSession(`alpha-${index}`, `Alpha ${index}`, '/workspace/alpha', '2026-05-15T10:00:00.000Z')
    ))
    useSessionStore.setState({ sessions: recent, recentSessionIds: new Set(recent.map((session) => session.id)) })
    const old = makeSession('alpha-old', 'An older project conversation', '/workspace/alpha', '2020-01-01T00:00:00.000Z')
    sessionsApiMock.listProjectHistory.mockResolvedValue({ sessions: [old], nextCursor: null })
    render(<Sidebar />)
    expect(sessionsApiMock.listProjectHistory).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Expand display' }))
    const scroller = screen.getByTestId('sidebar-project-session-list-workspace-alpha')
    const outer = screen.getByTestId('sidebar-session-scroll-area')
    outer.getBoundingClientRect = () => ({ top: 0, bottom: 900 } as DOMRect)
    scroller.getBoundingClientRect = () => ({ top: 100, bottom: 520 } as DOMRect)
    Object.defineProperties(scroller, {
      clientHeight: { configurable: true, value: 420 },
      scrollHeight: { configurable: true, value: 900 },
    })
    fireEvent.scroll(scroller, { target: { scrollTop: 480 } })
    expect(await within(scroller).findByText('An older project conversation')).toBeInTheDocument()
    expect(sessionsApiMock.listProjectHistory).toHaveBeenCalledWith(
      expect.objectContaining({ projectRoot: '/workspace/alpha', limit: 50 }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Collapse display' }))
    expect(useSessionStore.getState().sessions.map((session) => session.id)).toEqual(recent.map((session) => session.id))
    expect(useSessionStore.getState().projectHistory['/workspace/alpha']).toBeUndefined()
  })

  it('creates a new session from the project group context', async () => {
    createSession.mockResolvedValue('session-alpha-new')
    useSessionStore.setState({
      sessions: [
        makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', new Date().toISOString()),
      ],
    })

    render(<Sidebar />)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'New session in alpha' }))
    })

    await waitFor(() => {
      expect(useUIStore.getState().newSessionDraft?.workDir).toBe('/workspace/alpha')
      expect(createSession).not.toHaveBeenCalled()
    })
  })

  it('keeps the selected project in the draft without a post-create metadata race', () => {
    const existing = makeSession('tmp-existing', 'Existing tmp session', '/private/tmp', new Date().toISOString())
    useSessionStore.setState({ sessions: [existing] })
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: 'New session in tmp' }))
    expect(useUIStore.getState().newSessionDraft?.workDir).toBe('/private/tmp')
    expect(sessionsApiMock.create).not.toHaveBeenCalled()
    expect(createSession).not.toHaveBeenCalled()
    expect(useSessionStore.getState().sessions).toEqual([existing])
  })

  it('shows project header menus and starts a blank project session', async () => {
    createSession.mockResolvedValue('session-blank-project')
    useSessionStore.setState({
      sessions: [
        makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', new Date().toISOString()),
      ],
    })

    render(<Sidebar />)

    expect(screen.getByTestId('sidebar-projects-header')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'New project' }))
    expect(screen.getByRole('menuitem', { name: 'New blank session' })).toBeInTheDocument()

    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'New blank session' }))
    })

    await waitFor(() => {
      expect(useUIStore.getState().newSessionDraft?.workDir).toBe('')
      expect(createSession).not.toHaveBeenCalled()
    })
  })

  it('keeps project controls available when there are no projects', () => {
    render(<Sidebar />)

    expect(screen.getByTestId('sidebar-projects-header')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'New project' }))
    expect(screen.getByRole('menuitem', { name: 'New blank session' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Use existing folder' })).toBeInTheDocument()
  })

  it('uses hydrated display names while preserving the project path used by actions', async () => {
    act(() => {
      hydrateProjectDisplayNames(
        { '/workspace/alpha': 'Custom alpha' },
        captureProjectDisplayNameHydrationRevision(),
      )
    })
    createSession.mockResolvedValue('custom-alpha-new')
    useSessionStore.setState({
      sessions: [makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', new Date().toISOString())],
    })

    render(<Sidebar />)

    await waitFor(() => expect(screen.getByText('Custom alpha')).toBeInTheDocument())
    const header = screen.getByRole('button', { name: 'Collapse Custom alpha' })
    expect(header).toHaveAttribute('title', '/workspace/alpha')

    fireEvent.click(screen.getByRole('button', { name: 'New session in Custom alpha' }))
    await waitFor(() => expect(useUIStore.getState().newSessionDraft?.workDir).toBe('/workspace/alpha'))
  })

  it('creates a nested project at its selected root without renaming the parent repository', async () => {
    repositoryContextMock.mockResolvedValue({ repoRoot: '/workspace/repository' })
    createSession.mockResolvedValue('created-project-session')

    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: 'New project' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Use existing folder' }))
    fireEvent.click(screen.getByRole('button', { name: 'Choose project source' }))

    const editor = screen.getByTestId('project-editor-modal')
    expect(editor).toHaveAttribute('data-logical-root', '/workspace/repository/packages/app')
    expect(editor).toHaveAttribute('data-suggested-name', 'app')
    fireEvent.click(screen.getByRole('button', { name: 'Submit create project' }))

    await waitFor(() => {
      expect(desktopUiPreferencesApiMock.updateProjectDirectories).toHaveBeenCalledWith(
        '/workspace/repository/packages/app', [], { createProject: true },
      )
      expect(desktopUiPreferencesApiMock.updateProjectDisplayName).toHaveBeenCalledWith(
        '/workspace/repository/packages/app', 'Created project',
      )
      expect(createSession).toHaveBeenCalledWith('/workspace/repository/packages/app')
      expect(connectToSession).toHaveBeenCalledWith('created-project-session')
    })
    expect(desktopUiPreferencesApiMock.updateProjectDirectories.mock.invocationCallOrder[0]).toBeLessThan(
      createSession.mock.invocationCallOrder[0]!,
    )
    expect(repositoryContextMock).not.toHaveBeenCalled()
  })

  it('keeps a hidden parent hidden when creating an independent child project', async () => {
    window.localStorage.setItem(PROJECT_HIDDEN_STORAGE_KEY, JSON.stringify(['/workspace/repository']))
    createSession.mockResolvedValue('created-project-session')
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: 'New project' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Use existing folder' }))
    fireEvent.click(screen.getByRole('button', { name: 'Choose project source' }))
    fireEvent.click(screen.getByRole('button', { name: 'Submit create project' }))
    await waitFor(() => expect(connectToSession).toHaveBeenCalledWith('created-project-session'))
    expect(JSON.parse(window.localStorage.getItem(PROJECT_HIDDEN_STORAGE_KEY)!)).toEqual(['/workspace/repository'])
  })

  it('resets instead of persisting a redundant alias when creating with the folder name', async () => {
    repositoryContextMock.mockResolvedValue({
      repoRoot: '/workspace/repository',
      workDir: '/workspace/repository/packages/app',
    })
    createSession.mockResolvedValue('created-project-session')

    render(<Sidebar />)

    fireEvent.click(screen.getByRole('button', { name: 'New project' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Use existing folder' }))
    fireEvent.click(screen.getByRole('button', { name: 'Choose project source' }))
    await waitFor(() => expect(screen.getByTestId('project-editor-modal')).toHaveAttribute(
      'data-suggested-name',
      'app',
    ))
    fireEvent.click(screen.getByRole('button', { name: 'Submit folder project name' }))

    await waitFor(() => {
      expect(connectToSession).toHaveBeenCalledWith('created-project-session')
      expect(screen.queryByTestId('project-editor-modal')).not.toBeInTheDocument()
    })
    expect(desktopUiPreferencesApiMock.updateProjectDisplayName).toHaveBeenCalledWith(
      '/workspace/repository/packages/app',
      null,
    )
  })

  it('opens the session before reporting a project display-name save failure', async () => {
    let rejectDisplayNameSave!: (error: Error) => void
    const displayNameSave = new Promise<never>((_resolve, reject) => {
      rejectDisplayNameSave = reject
    })
    repositoryContextMock.mockResolvedValue({
      repoRoot: '/workspace/repository',
      workDir: '/workspace/repository/packages/app',
    })
    createSession.mockResolvedValue('created-project-session')
    desktopUiPreferencesApiMock.updateProjectDisplayName.mockReturnValueOnce(displayNameSave)

    render(<Sidebar />)

    fireEvent.click(screen.getByRole('button', { name: 'New project' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Use existing folder' }))
    fireEvent.click(screen.getByRole('button', { name: 'Choose project source' }))
    fireEvent.click(screen.getByRole('button', { name: 'Submit create project' }))

    await waitFor(() => {
      expect(createSession).toHaveBeenCalledWith('/workspace/repository/packages/app')
      expect(connectToSession).toHaveBeenCalledWith('created-project-session')
      expect(screen.queryByTestId('project-editor-modal')).not.toBeInTheDocument()
    })
    expect(addToast).not.toHaveBeenCalled()

    await act(async () => {
      rejectDisplayNameSave(new Error('Display name save failed'))
      await displayNameSave.catch(() => undefined)
    })

    await waitFor(() => expect(addToast).toHaveBeenCalledWith({
      type: 'error',
      message: 'Display name save failed',
    }))
    expect(deleteSession).not.toHaveBeenCalled()
    expect(deleteSessions).not.toHaveBeenCalled()
  })

  it('does not persist an orphan display name when session creation fails', async () => {
    repositoryContextMock.mockResolvedValue({
      repoRoot: '/workspace/repository',
      workDir: '/workspace/repository/packages/app',
    })
    createSession.mockRejectedValueOnce(new Error('Session creation failed'))

    render(<Sidebar />)

    fireEvent.click(screen.getByRole('button', { name: 'New project' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Use existing folder' }))
    fireEvent.click(screen.getByRole('button', { name: 'Choose project source' }))
    fireEvent.click(screen.getByRole('button', { name: 'Submit create project' }))

    await waitFor(() => {
      expect(createSession).toHaveBeenCalledWith('/workspace/repository/packages/app')
      expect(screen.getByTestId('project-editor-modal')).toBeInTheDocument()
    })
    expect(desktopUiPreferencesApiMock.updateProjectDisplayName).not.toHaveBeenCalled()
    expect(connectToSession).not.toHaveBeenCalled()
  })

  it('uses the server-validated project identity for the display name', async () => {
    desktopUiPreferencesApiMock.updateProjectDirectories.mockResolvedValueOnce({
      ok: true, projectKey: '/real/workspace/project', mainDirectory: '/real/workspace/project', additionalDirectories: [],
    })
    createSession.mockResolvedValue('created-project-session')
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: 'New project' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Use existing folder' }))
    fireEvent.click(screen.getByRole('button', { name: 'Choose project source' }))
    fireEvent.click(screen.getByRole('button', { name: 'Submit create project' }))

    await waitFor(() => {
      expect(desktopUiPreferencesApiMock.updateProjectDisplayName).toHaveBeenCalledWith(
        '/real/workspace/project', 'Created project',
      )
      expect(createSession).toHaveBeenCalledWith('/workspace/repository/packages/app')
    })
  })

  it('keeps the latest selected folder as its independent project root', () => {
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: 'New project' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Use existing folder' }))
    fireEvent.click(screen.getByRole('button', { name: 'Choose project source' }))
    fireEvent.click(screen.getByRole('button', { name: 'Choose other project source' }))
    const editor = screen.getByTestId('project-editor-modal')
    expect(editor).toHaveAttribute('data-source-folder', '/workspace/other')
    expect(editor).toHaveAttribute('data-logical-root', '/workspace/other')
    expect(editor).toHaveAttribute('data-suggested-name', 'other')
    expect(repositoryContextMock).not.toHaveBeenCalled()
  })

  it('edits, resets, and removes a project without changing its real path or sessions', async () => {
    act(() => {
      hydrateProjectDisplayNames(
        { '/workspace/alpha': 'Custom alpha' },
        captureProjectDisplayNameHydrationRevision(),
      )
    })
    useSessionStore.setState({
      sessions: [makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', new Date().toISOString())],
    })

    render(<Sidebar />)

    fireEvent.click(screen.getByRole('button', { name: 'Project actions for Custom alpha' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit project' }))
    const editor = screen.getByTestId('project-editor-modal')
    expect(editor).toHaveAttribute('data-logical-root', '/workspace/alpha')
    expect(editor).toHaveAttribute('data-initial-name', 'Custom alpha')

    fireEvent.click(screen.getByRole('button', { name: 'Submit edit project' }))
    await waitFor(() => {
      expect(desktopUiPreferencesApiMock.updateProjectDisplayName).toHaveBeenNthCalledWith(
        1,
        '/workspace/alpha',
        'Edited project',
      )
      expect(screen.getByText('Edited project')).toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: 'Collapse Edited project' })).toHaveAttribute('title', '/workspace/alpha')

    fireEvent.click(screen.getByRole('button', { name: 'Project actions for Edited project' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit project' }))
    fireEvent.click(screen.getByRole('button', { name: 'Restore folder name' }))
    await waitFor(() => {
      expect(desktopUiPreferencesApiMock.updateProjectDisplayName).toHaveBeenNthCalledWith(
        2,
        '/workspace/alpha',
        null,
      )
      expect(screen.getByText('alpha')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Close project editor' }))
    fireEvent.click(screen.getByRole('button', { name: 'Project actions for alpha' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit project' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove project from sidebar' }))

    await waitFor(() => expect(screen.queryByTestId('sidebar-project-group-workspace-alpha')).not.toBeInTheDocument())
    expect(deleteSession).not.toHaveBeenCalled()
    expect(deleteSessions).not.toHaveBeenCalled()
  })

  it('resets the alias when an edit saves the default folder name', async () => {
    act(() => {
      hydrateProjectDisplayNames(
        { '/workspace/alpha': 'Custom alpha' },
        captureProjectDisplayNameHydrationRevision(),
      )
    })
    useSessionStore.setState({
      sessions: [makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', new Date().toISOString())],
    })

    render(<Sidebar />)

    fireEvent.click(screen.getByRole('button', { name: 'Project actions for Custom alpha' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit project' }))
    fireEvent.click(screen.getByRole('button', { name: 'Submit folder project name' }))

    await waitFor(() => {
      expect(desktopUiPreferencesApiMock.updateProjectDisplayName).toHaveBeenCalledWith(
        '/workspace/alpha',
        null,
      )
      expect(screen.getByText('alpha')).toBeInTheDocument()
    })
  })

  it('resets the default name before a stale alias hydration finishes', async () => {
    const hydrationRevision = captureProjectDisplayNameHydrationRevision()
    useSessionStore.setState({
      sessions: [makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', new Date().toISOString())],
    })

    render(<Sidebar />)

    fireEvent.click(screen.getByRole('button', { name: 'Project actions for alpha' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit project' }))
    fireEvent.click(screen.getByRole('button', { name: 'Submit folder project name' }))

    await waitFor(() => expect(desktopUiPreferencesApiMock.updateProjectDisplayName).toHaveBeenCalledWith(
      '/workspace/alpha',
      null,
    ))

    act(() => {
      hydrateProjectDisplayNames(
        { '/workspace/alpha': 'Stale custom alpha' },
        hydrationRevision,
      )
    })

    expect(screen.getByText('alpha')).toBeInTheDocument()
    expect(screen.queryByText('Stale custom alpha')).not.toBeInTheDocument()
  })

  it('recognizes a normalized whitespace basename as the default project name', async () => {
    const projectKey = '/workspace/My  project '
    act(() => {
      hydrateProjectDisplayNames(
        { [projectKey]: 'Custom project' },
        captureProjectDisplayNameHydrationRevision(),
      )
    })
    useSessionStore.setState({
      sessions: [makeSession('project-1', 'Project Session', projectKey, new Date().toISOString())],
    })

    render(<Sidebar />)

    fireEvent.click(screen.getByRole('button', { name: 'Project actions for Custom project' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit project' }))
    fireEvent.click(screen.getByRole('button', { name: 'Submit folder project name' }))

    await waitFor(() => expect(desktopUiPreferencesApiMock.updateProjectDisplayName).toHaveBeenCalledWith(
      projectKey,
      null,
    ))
  })

  it('keeps remove-from-sidebar idempotent after delayed preferences hide the project', async () => {
    const preferencesResponse = createDeferred<DesktopUiPreferencesResponse>()
    useSessionStore.setState({
      sessions: [makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', new Date().toISOString())],
    })

    render(<Sidebar desktopUiPreferencesRequest={preferencesResponse.promise} />)

    fireEvent.click(screen.getByRole('button', { name: 'Project actions for alpha' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit project' }))

    await act(async () => {
      preferencesResponse.resolve(makeDesktopUiPreferencesResponse({
        sidebar: {
          projectOrder: [],
          pinnedProjects: [],
          hiddenProjects: ['/workspace/alpha'],
          projectOrganization: 'recentProject',
          projectSortBy: 'updatedAt',
        },
      }))
      await preferencesResponse.promise
    })

    await waitFor(() => {
      expect(screen.queryByTestId('sidebar-project-group-workspace-alpha')).not.toBeInTheDocument()
      expect(screen.getByTestId('project-editor-modal')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Remove project from sidebar' }))

    await waitFor(() => expect(screen.queryByTestId('project-editor-modal')).not.toBeInTheDocument())
    expect(screen.queryByTestId('sidebar-project-group-workspace-alpha')).not.toBeInTheDocument()
    expect(desktopUiPreferencesApiMock.updateSidebarPreferences).not.toHaveBeenCalled()
  })

  it('sorts same-named projects by their stable real-path keys', async () => {
    act(() => {
      hydrateProjectDisplayNames(
        {
          '/workspace/alpha': 'Same name',
          '/workspace/beta': 'Same name',
        },
        captureProjectDisplayNameHydrationRevision(),
      )
    })
    useSessionStore.setState({
      sessions: [
        makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', '2026-05-01T00:00:00.000Z'),
        makeSession('beta-1', 'Beta Session', '/workspace/beta', '2026-05-02T00:00:00.000Z'),
      ],
    })

    render(<Sidebar />)

    fireEvent.click(screen.getByRole('button', { name: 'Project menu' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Organize sidebar' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'By project' }))

    await waitFor(() => {
      expect(screen.getAllByTestId(/^sidebar-project-group-/).map((group) => group.getAttribute('data-testid'))).toEqual([
        'sidebar-project-group-workspace-alpha',
        'sidebar-project-group-workspace-beta',
      ])
    })
  })

  it('persists project header sort preferences through desktop UI settings', async () => {
    useSessionStore.setState({
      sessions: [
        makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', '2026-03-01T00:00:00.000Z'),
        {
          ...makeSession('beta-1', 'Beta Session', '/workspace/beta', '2026-02-01T00:00:00.000Z'),
          createdAt: '2026-04-01T00:00:00.000Z',
        },
      ],
    })

    render(<Sidebar />)

    expect(projectGroupNames().slice(0, 2)).toEqual(['alpha', 'beta'])

    fireEvent.click(screen.getByRole('button', { name: 'Project menu' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sort condition' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Created time' }))

    await waitFor(() => {
      expect(desktopUiPreferencesApiMock.updateSidebarPreferences).toHaveBeenCalledWith({
        projectOrder: [],
        pinnedProjects: [],
        hiddenProjects: [],
        projectOrganization: 'recentProject',
        projectSortBy: 'createdAt',
      })
      expect(projectGroupNames().slice(0, 2)).toEqual(['beta', 'alpha'])
    })
    expect(window.localStorage.getItem(PROJECT_SORT_STORAGE_KEY)).toBe('createdAt')
  })

  it('hides archive-all from the project header menu', () => {
    const now = new Date().toISOString()
    useSessionStore.setState({
      sessions: [
        makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', now),
        makeSession('beta-1', 'Beta Session', '/workspace/beta', now),
      ],
    })

    render(<Sidebar />)

    fireEvent.click(screen.getByRole('button', { name: 'Project menu' }))

    expect(screen.queryByRole('menuitem', { name: 'Archive all chats' })).not.toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Organize sidebar' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Sort condition' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('keeps project row actions hidden until project hover or Safari 15-safe focus-within', () => {
    useSessionStore.setState({
      sessions: [
        makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', new Date().toISOString()),
      ],
    })

    render(<Sidebar />)

    const actionButton = screen.getByRole('button', { name: 'Project actions for alpha' })
    expect(actionButton.parentElement).toHaveClass('opacity-0')
    expect(actionButton.parentElement).toHaveClass('group-hover/project:opacity-100')
    expect(actionButton.parentElement).toHaveClass('group-focus-within/project:opacity-100')
    expect(actionButton.parentElement?.className).not.toContain('has-[')
  })

  it('shows the project action menu with pin and Finder actions', async () => {
    const now = new Date().toISOString()
    useSessionStore.setState({
      sessions: [
        makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', now),
      ],
    })

    render(<Sidebar />)

    fireEvent.click(screen.getByRole('button', { name: 'Project actions for alpha' }))

    expect(screen.getByRole('menuitem', { name: 'Edit project' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Pin Project' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Open in Finder' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Hide from Sidebar' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Create Permanent Worktree' })).not.toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Rename Project' })).not.toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Archive Conversations' })).not.toBeInTheDocument()

    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Open in Finder' }))
    })

    expect(openTargetStoreMock.ensureTargets).toHaveBeenCalledTimes(2)
    expect(openTargetStoreMock.openTarget).toHaveBeenCalledWith('finder', '/workspace/alpha')
  })

  it.each([
    ['win32', 'explorer', 'Open in File Explorer'],
    ['linux', 'file-manager', 'Open in File Manager'],
  ])('uses the %s file-manager name in project actions', (platform, targetId, actionName) => {
    openTargetStoreMock.platform = platform
    openTargetStoreMock.targets = [{
      id: targetId,
      kind: 'file_manager',
      label: actionName,
      platform,
    }]
    useSessionStore.setState({
      sessions: [
        makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', new Date().toISOString()),
      ],
    })

    render(<Sidebar />)

    fireEvent.click(screen.getByRole('button', { name: 'Project actions for alpha' }))

    expect(screen.getByRole('menuitem', { name: actionName })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Open in Finder' })).not.toBeInTheDocument()
  })

  it('pins a project above the rest of the project list', async () => {
    const base = new Date('2026-05-15T10:00:00.000Z').getTime()
    useSessionStore.setState({
      sessions: [
        makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', new Date(base).toISOString()),
        makeSession('beta-1', 'Beta Session', '/workspace/beta', new Date(base - 20_000).toISOString()),
      ],
    })

    render(<Sidebar />)

    expect(projectGroupNames().slice(0, 2)).toEqual(['alpha', 'beta'])

    fireEvent.click(screen.getByRole('button', { name: 'Project actions for beta' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pin Project' }))

    await waitFor(() => {
      expect(projectGroupNames().slice(0, 2)).toEqual(['beta', 'alpha'])
    })
    expect(JSON.parse(window.localStorage.getItem(PROJECT_PINNED_STORAGE_KEY) ?? '[]')).toEqual(['/workspace/beta'])
  })

  it('prepends newly pinned projects and keeps pinned order stable when sessions update', async () => {
    const base = new Date('2026-05-15T10:00:00.000Z').getTime()
    useSessionStore.setState({
      sessions: [
        makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', new Date(base).toISOString()),
        makeSession('beta-1', 'Beta Session', '/workspace/beta', new Date(base - 20_000).toISOString()),
        makeSession('gamma-1', 'Gamma Session', '/workspace/gamma', new Date(base - 40_000).toISOString()),
      ],
    })

    render(<Sidebar />)

    expect(projectGroupNames().slice(0, 3)).toEqual(['alpha', 'beta', 'gamma'])

    fireEvent.click(screen.getByRole('button', { name: 'Project actions for beta' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pin Project' }))
    await waitFor(() => {
      expect(projectGroupNames().slice(0, 3)).toEqual(['beta', 'alpha', 'gamma'])
    })

    // Pinning gamma inserts it at the top of the pinned zone, matching pinned conversations.
    fireEvent.click(screen.getByRole('button', { name: 'Project actions for gamma' }))
    await waitFor(() => {
      expect(screen.getByRole('menuitem', { name: 'Pin Project' })).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pin Project' }))
    await waitFor(() => {
      expect(projectGroupNames().slice(0, 3)).toEqual(['gamma', 'beta', 'alpha'])
    })
    expect(JSON.parse(window.localStorage.getItem(PROJECT_PINNED_STORAGE_KEY) ?? '[]')).toEqual([
      '/workspace/gamma',
      '/workspace/beta',
    ])

    // Regression: updating sessions inside beta or alpha must not swap pinned projects gamma and beta.
    act(() => {
      useSessionStore.setState({
        sessions: [
          makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', new Date(base + 120_000).toISOString()),
          makeSession('beta-1', 'Beta Session', '/workspace/beta', new Date(base + 60_000).toISOString()),
          makeSession('gamma-1', 'Gamma Session', '/workspace/gamma', new Date(base - 40_000).toISOString()),
        ],
      })
    })
    expect(projectGroupNames().slice(0, 3)).toEqual(['gamma', 'beta', 'alpha'])

    // Unpinning gamma returns it to the unpinned section ordered by timestamp while beta stays pinned.
    fireEvent.click(screen.getByRole('button', { name: 'Project actions for gamma' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Unpin Project' }))
    await waitFor(() => {
      expect(projectGroupNames().slice(0, 3)).toEqual(['beta', 'alpha', 'gamma'])
    })
    expect(JSON.parse(window.localStorage.getItem(PROJECT_PINNED_STORAGE_KEY) ?? '[]')).toEqual(['/workspace/beta'])
  })

  it('keeps pinned project order locked across sort condition and organization changes', async () => {
    window.localStorage.setItem(PROJECT_PINNED_STORAGE_KEY, JSON.stringify([
      '/workspace/gamma',
      '/workspace/beta',
    ]))
    useSessionStore.setState({
      sessions: [
        {
          ...makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', '2026-05-15T10:00:00.000Z'),
          createdAt: '2026-05-15T08:00:00.000Z',
        },
        {
          ...makeSession('beta-1', 'Beta Session', '/workspace/beta', '2026-05-15T12:00:00.000Z'),
          createdAt: '2026-05-15T12:00:00.000Z',
        },
        {
          ...makeSession('gamma-1', 'Gamma Session', '/workspace/gamma', '2026-05-15T09:00:00.000Z'),
          createdAt: '2026-05-15T09:00:00.000Z',
        },
        {
          ...makeSession('delta-1', 'Delta Session', '/workspace/delta', '2026-05-15T11:00:00.000Z'),
          createdAt: '2026-05-15T11:00:00.000Z',
        },
      ],
    })

    const projectKeys = () => screen
      .getAllByTestId(/^sidebar-project-group-/)
      .map((group) => group.getAttribute('data-sidebar-project-key'))

    render(<Sidebar />)
    expect(projectKeys()).toEqual([
      '/workspace/gamma',
      '/workspace/beta',
      '/workspace/delta',
      '/workspace/alpha',
    ])

    // Changing sort condition resets projectOrder but keeps pinned order locked.
    fireEvent.click(screen.getByRole('button', { name: 'Project menu' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sort condition' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Created time' }))
    await waitFor(() => {
      expect(projectKeys()).toEqual([
        '/workspace/gamma',
        '/workspace/beta',
        '/workspace/delta',
        '/workspace/alpha',
      ])
    })

    // Switching to "By project" sorts unpinned projects alphabetically while keeping pinned order locked.
    fireEvent.click(screen.getByRole('button', { name: 'Project menu' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Organize sidebar' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'By project' }))
    await waitFor(() => {
      expect(projectKeys()).toEqual([
        '/workspace/gamma',
        '/workspace/beta',
        '/workspace/alpha',
        '/workspace/delta',
      ])
    })
  })

  it('reorders pinned projects by drag independently from unpinned projects and blocks cross-zone drops', async () => {
    window.localStorage.setItem(PROJECT_PINNED_STORAGE_KEY, JSON.stringify([
      '/workspace/gamma',
      '/workspace/offline',
      '/workspace/beta',
    ]))
    const base = new Date('2026-05-15T10:00:00.000Z').getTime()
    useSessionStore.setState({
      sessions: [
        makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', new Date(base).toISOString()),
        makeSession('beta-1', 'Beta Session', '/workspace/beta', new Date(base - 10_000).toISOString()),
        makeSession('gamma-1', 'Gamma Session', '/workspace/gamma', new Date(base - 20_000).toISOString()),
        makeSession('delta-1', 'Delta Session', '/workspace/delta', new Date(base - 30_000).toISOString()),
      ],
    })

    const projectKeys = () => screen
      .getAllByTestId(/^sidebar-project-group-/)
      .map((group) => group.getAttribute('data-sidebar-project-key'))
    const mockGroupRect = (element: HTMLElement) => {
      vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({
        top: 0,
        bottom: 100,
        left: 0,
        right: 280,
        width: 280,
        height: 100,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      })
    }
    const dispatchDragEvent = (
      element: HTMLElement,
      type: 'dragover' | 'drop',
      clientY: number,
      dataTransfer: ReturnType<typeof makeDataTransfer>,
    ) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.assign(event, { clientY, dataTransfer })
      fireEvent(element, event)
      return event
    }

    render(<Sidebar />)
    expect(projectKeys()).toEqual([
      '/workspace/gamma',
      '/workspace/beta',
      '/workspace/alpha',
      '/workspace/delta',
    ])

    const gammaGroup = screen.getByTestId('sidebar-project-group-workspace-gamma')
    const alphaGroup = screen.getByTestId('sidebar-project-group-workspace-alpha')
    mockGroupRect(gammaGroup)
    mockGroupRect(alphaGroup)

    // 1. Drag pinned beta before pinned gamma -> updates pinnedProjects while preserving unloaded /workspace/offline.
    const pinnedDrag = makeDataTransfer()
    fireEvent.dragStart(screen.getByRole('button', { name: 'Collapse beta' }), { dataTransfer: pinnedDrag })
    dispatchDragEvent(gammaGroup, 'dragover', 10, pinnedDrag)
    dispatchDragEvent(gammaGroup, 'drop', 10, pinnedDrag)

    await waitFor(() => {
      expect(projectKeys()).toEqual([
        '/workspace/beta',
        '/workspace/gamma',
        '/workspace/alpha',
        '/workspace/delta',
      ])
    })
    expect(JSON.parse(window.localStorage.getItem(PROJECT_PINNED_STORAGE_KEY) ?? '[]')).toEqual([
      '/workspace/beta',
      '/workspace/gamma',
      '/workspace/offline',
    ])
    expect(JSON.parse(window.localStorage.getItem(PROJECT_ORDER_STORAGE_KEY) ?? '[]')).toEqual([])

    // 2. Dragging across the pinned/unpinned boundary is ignored in both directions.
    desktopUiPreferencesApiMock.updateSidebarPreferences.mockClear()
    const crossDragFromPinned = makeDataTransfer()
    fireEvent.dragStart(screen.getByRole('button', { name: 'Collapse gamma' }), { dataTransfer: crossDragFromPinned })
    const pinnedOverUnpinned = dispatchDragEvent(alphaGroup, 'dragover', 10, crossDragFromPinned)
    expect(pinnedOverUnpinned.defaultPrevented).toBe(false)
    dispatchDragEvent(alphaGroup, 'drop', 10, crossDragFromPinned)

    const crossDragFromUnpinned = makeDataTransfer()
    fireEvent.dragStart(screen.getByRole('button', { name: 'Collapse alpha' }), { dataTransfer: crossDragFromUnpinned })
    const unpinnedOverPinned = dispatchDragEvent(gammaGroup, 'dragover', 10, crossDragFromUnpinned)
    expect(unpinnedOverPinned.defaultPrevented).toBe(false)
    dispatchDragEvent(gammaGroup, 'drop', 10, crossDragFromUnpinned)

    expect(projectKeys()).toEqual([
      '/workspace/beta',
      '/workspace/gamma',
      '/workspace/alpha',
      '/workspace/delta',
    ])
    expect(desktopUiPreferencesApiMock.updateSidebarPreferences).not.toHaveBeenCalled()

    // 3. Dragging unpinned delta before unpinned alpha updates only unpinned projectOrder.
    const unpinnedDrag = makeDataTransfer()
    fireEvent.dragStart(screen.getByRole('button', { name: 'Collapse delta' }), { dataTransfer: unpinnedDrag })
    dispatchDragEvent(alphaGroup, 'dragover', 10, unpinnedDrag)
    dispatchDragEvent(alphaGroup, 'drop', 10, unpinnedDrag)

    await waitFor(() => {
      expect(projectKeys()).toEqual([
        '/workspace/beta',
        '/workspace/gamma',
        '/workspace/delta',
        '/workspace/alpha',
      ])
    })
    expect(JSON.parse(window.localStorage.getItem(PROJECT_ORDER_STORAGE_KEY) ?? '[]')).toEqual([
      '/workspace/delta',
      '/workspace/alpha',
    ])
    expect(JSON.parse(window.localStorage.getItem(PROJECT_PINNED_STORAGE_KEY) ?? '[]')).toEqual([
      '/workspace/beta',
      '/workspace/gamma',
      '/workspace/offline',
    ])

    // 4. In "By project" mode, pinned projects remain draggable while unpinned projects stay alphabetical.
    fireEvent.click(screen.getByRole('button', { name: 'Project menu' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Organize sidebar' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'By project' }))
    await waitFor(() => {
      expect(projectKeys()).toEqual([
        '/workspace/beta',
        '/workspace/gamma',
        '/workspace/alpha',
        '/workspace/delta',
      ])
    })
    expect(screen.getByRole('button', { name: 'Collapse beta' })).toHaveAttribute('draggable', 'true')
    expect(screen.getByRole('button', { name: 'Collapse alpha' })).toHaveAttribute('draggable', 'false')

    const betaGroup = screen.getByTestId('sidebar-project-group-workspace-beta')
    mockGroupRect(betaGroup)
    const pinnedDragInProjectMode = makeDataTransfer()
    fireEvent.dragStart(screen.getByRole('button', { name: 'Collapse gamma' }), { dataTransfer: pinnedDragInProjectMode })
    dispatchDragEvent(betaGroup, 'dragover', 10, pinnedDragInProjectMode)
    dispatchDragEvent(betaGroup, 'drop', 10, pinnedDragInProjectMode)

    await waitFor(() => {
      expect(projectKeys()).toEqual([
        '/workspace/gamma',
        '/workspace/beta',
        '/workspace/alpha',
        '/workspace/delta',
      ])
    })
    expect(JSON.parse(window.localStorage.getItem(PROJECT_PINNED_STORAGE_KEY) ?? '[]')).toEqual([
      '/workspace/gamma',
      '/workspace/beta',
      '/workspace/offline',
    ])
  })

  it('removes a project from the sidebar without deleting its sessions', async () => {
    const base = new Date('2026-05-15T10:00:00.000Z').getTime()
    useSessionStore.setState({
      sessions: [
        makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', new Date(base).toISOString()),
        makeSession('beta-1', 'Beta Session', '/workspace/beta', new Date(base - 20_000).toISOString()),
      ],
    })

    render(<Sidebar />)

    fireEvent.click(screen.getByRole('button', { name: 'Project actions for beta' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hide from Sidebar' }))

    await waitFor(() => {
      expect(screen.queryByText('beta')).not.toBeInTheDocument()
    })
    expect(screen.getByText('alpha')).toBeInTheDocument()
    expect(deleteSessions).not.toHaveBeenCalled()
    expect(deleteSession).not.toHaveBeenCalled()
    expect(JSON.parse(window.localStorage.getItem(PROJECT_HIDDEN_STORAGE_KEY) ?? '[]')).toEqual(['/workspace/beta'])
    expect(addToast).toHaveBeenCalledWith({
      type: 'info',
      message: 'beta was hidden from the sidebar. Existing sessions were not deleted.',
    })
  })

  it('keeps hidden projects out of the sidebar without the removed project filter', () => {
    window.localStorage.setItem(PROJECT_HIDDEN_STORAGE_KEY, JSON.stringify(['/workspace/beta']))
    const now = new Date().toISOString()
    useSessionStore.setState({
      sessions: [
        makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', now),
        makeSession('beta-1', 'Beta Session', '/workspace/beta', now),
      ],
    })

    render(<Sidebar />)

    expect(screen.getByText('alpha')).toBeInTheDocument()
    expect(screen.queryByText('beta')).not.toBeInTheDocument()
    expect(screen.queryByTestId('project-filter')).not.toBeInTheDocument()
  })

  it('restores hidden projects from the project header menu', async () => {
    window.localStorage.setItem(PROJECT_HIDDEN_STORAGE_KEY, JSON.stringify(['/workspace/beta']))
    const now = new Date().toISOString()
    useSessionStore.setState({
      sessions: [
        makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', now),
        makeSession('beta-1', 'Beta Session', '/workspace/beta', now),
      ],
    })

    render(<Sidebar />)

    expect(screen.getByText('alpha')).toBeInTheDocument()
    expect(screen.queryByText('beta')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Project menu' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Restore hidden projects (1)' }))
    fireEvent.click(screen.getByRole('button', { name: 'Restore to Sidebar /workspace/beta' }))

    await waitFor(() => {
      expect(screen.getByText('beta')).toBeInTheDocument()
    })
    expect(JSON.parse(window.localStorage.getItem(PROJECT_HIDDEN_STORAGE_KEY) ?? '[]')).toEqual([])
    expect(desktopUiPreferencesApiMock.updateSidebarPreferences).toHaveBeenCalledWith({
      projectOrder: [],
      pinnedProjects: [],
      hiddenProjects: [],
      projectOrganization: 'recentProject',
      projectSortBy: 'updatedAt',
    })
  })

  it('does not reopen the dialog after preference sync clears the hidden list', async () => {
    window.localStorage.setItem(PROJECT_HIDDEN_STORAGE_KEY, JSON.stringify(['/workspace/beta']))
    useSessionStore.setState({ sessions: [
      makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', new Date().toISOString()),
      makeSession('beta-1', 'Beta Session', '/workspace/beta', new Date().toISOString()),
    ] })
    const request = createDeferred<DesktopUiPreferencesResponse>()
    render(<Sidebar desktopUiPreferencesRequest={request.promise} />)
    fireEvent.click(screen.getByRole('button', { name: 'Project menu' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Restore hidden projects (1)' }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    await act(async () => request.resolve(makeDesktopUiPreferencesResponse()))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Project actions for beta' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hide from Sidebar' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('lists orphan paths, restores only the selected path and confirms bulk restore', async () => {
    const paths = ['/workspace/beta', '/workspace/beta/sub', '/other/beta']
    window.localStorage.setItem(PROJECT_HIDDEN_STORAGE_KEY, JSON.stringify(paths))
    useSessionStore.setState({ sessions: [
      makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', new Date().toISOString()),
    ] })
    const stored = () => JSON.parse(window.localStorage.getItem(PROJECT_HIDDEN_STORAGE_KEY) ?? '[]')
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: 'Project menu' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Restore hidden projects (3)' }))
    for (const path of paths) expect(screen.getByText(path)).toBeInTheDocument()
    expect(stored()).toEqual(paths)
    fireEvent.click(screen.getByRole('button', { name: 'Restore to Sidebar /workspace/beta' }))
    await waitFor(() => expect(stored()).toEqual(paths.slice(1)))
    expect(desktopUiPreferencesApiMock.updateSidebarPreferences).toHaveBeenCalledWith(
      expect.objectContaining({ hiddenProjects: paths.slice(1) }),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Restore all' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(stored()).toEqual(paths.slice(1))
    fireEvent.click(screen.getByRole('button', { name: 'Restore all' }))
    const confirmation = screen.getByText('Restore all 2 hidden projects?').closest('[role="dialog"]')
    fireEvent.click(within(confirmation as HTMLElement).getByRole('button', { name: 'Restore all' }))
    await waitFor(() => expect(stored()).toEqual([]))
    expect(desktopUiPreferencesApiMock.updateSidebarPreferences).toHaveBeenLastCalledWith(
      expect.objectContaining({ hiddenProjects: [] }),
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('restores a hidden project when a new session is created in that project', async () => {
    window.localStorage.setItem(PROJECT_HIDDEN_STORAGE_KEY, JSON.stringify(['/workspace/beta']))
    createSession.mockResolvedValue('beta-new')
    const now = new Date().toISOString()
    useSessionStore.setState({
      sessions: [
        makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', now),
        makeSession('beta-1', 'Beta Session', '/workspace/beta', now),
      ],
    })
    useTabStore.setState({
      tabs: [{ sessionId: 'beta-1', title: 'Beta Session', type: 'session', status: 'idle' }],
      activeTabId: 'beta-1',
    })

    render(<Sidebar />)

    expect(screen.queryByText('beta')).not.toBeInTheDocument()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'New Session' }))
    })

    await waitFor(() => {
      expect(useUIStore.getState().newSessionDraft?.workDir).toBe('/workspace/beta')
      expect(screen.getByText('beta')).toBeInTheDocument()
    })
    expect(JSON.parse(window.localStorage.getItem(PROJECT_HIDDEN_STORAGE_KEY) ?? '[]')).toEqual([])
    expect(desktopUiPreferencesApiMock.updateSidebarPreferences).toHaveBeenCalledWith({
      projectOrder: [],
      pinnedProjects: [],
      hiddenProjects: [],
      projectOrganization: 'recentProject',
      projectSortBy: 'updatedAt',
    })
  })

  it('uses server sidebar preferences across browser and desktop storage contexts', async () => {
    const preferencesRequest = Promise.resolve(makeDesktopUiPreferencesResponse({
      sidebar: {
        projectOrder: ['/workspace/beta', '/workspace/alpha'],
        pinnedProjects: ['/workspace/beta'],
        hiddenProjects: ['/workspace/alpha'],
        projectOrganization: 'recentProject',
        projectSortBy: 'updatedAt',
      },
    }))
    const now = new Date().toISOString()
    useSessionStore.setState({
      sessions: [
        makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', now),
        makeSession('beta-1', 'Beta Session', '/workspace/beta', now),
      ],
    })

    const onPreferencesConsumed = vi.fn()
    render(
      <Sidebar
        desktopUiPreferencesRequest={preferencesRequest}
        onDesktopUiPreferencesConsumed={onPreferencesConsumed}
      />,
    )

    await waitFor(() => {
      expect(screen.queryByText('alpha')).not.toBeInTheDocument()
      expect(screen.getByText('beta')).toBeInTheDocument()
      expect(onPreferencesConsumed).toHaveBeenCalledWith(preferencesRequest)
    })
    expect(JSON.parse(window.localStorage.getItem(PROJECT_ORDER_STORAGE_KEY) ?? '[]')).toEqual([
      '/workspace/beta',
      '/workspace/alpha',
    ])
    expect(JSON.parse(window.localStorage.getItem(PROJECT_PINNED_STORAGE_KEY) ?? '[]')).toEqual(['/workspace/beta'])
    expect(JSON.parse(window.localStorage.getItem(PROJECT_HIDDEN_STORAGE_KEY) ?? '[]')).toEqual(['/workspace/alpha'])
  })

  it('invalidates stale bootstrap preferences before a sidebar remount', async () => {
    const preferencesResponse = createDeferred<DesktopUiPreferencesResponse>()
    useSessionStore.setState({
      sessions: [makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', new Date().toISOString())],
    })

    render(<SidebarRemountHarness request={preferencesResponse.promise} />)

    fireEvent.click(screen.getByRole('button', { name: 'Project actions for alpha' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hide from Sidebar' }))
    await waitFor(() => {
      expect(screen.queryByTestId('sidebar-project-group-workspace-alpha')).not.toBeInTheDocument()
      expect(desktopUiPreferencesApiMock.updateSidebarPreferences).toHaveBeenCalledWith({
        projectOrder: [],
        pinnedProjects: [],
        hiddenProjects: ['/workspace/alpha'],
        projectOrganization: 'recentProject',
        projectSortBy: 'updatedAt',
      })
    })

    fireEvent.click(screen.getByRole('button', { name: 'Unmount sidebar harness' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mount sidebar harness' }))
    expect(screen.queryByTestId('sidebar-project-group-workspace-alpha')).not.toBeInTheDocument()

    await act(async () => {
      preferencesResponse.resolve(makeDesktopUiPreferencesResponse())
      await preferencesResponse.promise
    })

    expect(screen.queryByTestId('sidebar-project-group-workspace-alpha')).not.toBeInTheDocument()
    expect(JSON.parse(window.localStorage.getItem(PROJECT_HIDDEN_STORAGE_KEY) ?? '[]')).toEqual([
      '/workspace/alpha',
    ])
  })

  it('migrates cached local sidebar preferences when the server file is missing after update', async () => {
    const preferencesRequest = Promise.resolve(makeDesktopUiPreferencesResponse({ exists: false }))
    window.localStorage.setItem(PROJECT_HIDDEN_STORAGE_KEY, JSON.stringify(['/workspace/beta']))
    useSessionStore.setState({
      sessions: [
        makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', new Date().toISOString()),
        makeSession('beta-1', 'Beta Session', '/workspace/beta', new Date().toISOString()),
      ],
    })

    render(<Sidebar desktopUiPreferencesRequest={preferencesRequest} />)

    await waitFor(() => {
      expect(desktopUiPreferencesApiMock.updateSidebarPreferences).toHaveBeenCalledWith({
        projectOrder: [],
        pinnedProjects: [],
        hiddenProjects: ['/workspace/beta'],
        projectOrganization: 'recentProject',
        projectSortBy: 'updatedAt',
      })
    })
    expect(screen.queryByText('beta')).not.toBeInTheDocument()
  })

  it('ignores corrupt hidden project storage for backward compatibility', () => {
    window.localStorage.setItem(PROJECT_HIDDEN_STORAGE_KEY, '{bad json')
    useSessionStore.setState({
      sessions: [
        makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', new Date().toISOString()),
      ],
    })

    render(<Sidebar />)

    expect(screen.getByText('alpha')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Alpha Session/ })).toBeInTheDocument()
  })

  it('keeps persisted worktree sessions under the source project group', () => {
    const now = new Date().toISOString()
    useSessionStore.setState({
      sessions: [
        makeSession('source-1', 'Source Session', '/workspace/repo', now),
        {
          ...makeSession('worktree-1', 'Worktree Session', '/workspace/repo/.claude/worktrees/desktop-main-12345678', now),
          projectRoot: '/workspace/repo',
        },
        {
          ...makeSession('subdir-1', 'Subdir Session', '/workspace/repo/packages/app', now),
          projectRoot: '/workspace/repo',
        },
      ],
    })

    render(<Sidebar />)

    expect(screen.getByText('repo')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Source Session/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Worktree Session/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Subdir Session/ })).toBeInTheDocument()
    expect(screen.getAllByText('worktree')).toHaveLength(1)
  })

  it('does not label a cleaned worktree as a missing project directory', () => {
    const now = new Date().toISOString()
    useSessionStore.setState({
      sessions: [{
        ...makeSession(
          'cleaned-worktree',
          'Cleaned Worktree Session',
          '/workspace/repo/.claude/worktrees/desktop-main-12345678',
          now,
        ),
        projectRoot: '/workspace/repo',
        workDirExists: false,
        workspaceState: 'worktree_removed',
      }],
    })

    render(<Sidebar />)

    expect(screen.getByRole('button', { name: /Cleaned Worktree Session/ })).toBeInTheDocument()
    expect(screen.queryByText('Missing')).not.toBeInTheDocument()
    expect(screen.getByText('worktree')).toBeInTheDocument()
  })

  it('keeps a Windows drive root session separate from sessions in child projects', () => {
    const now = new Date().toISOString()
    useSessionStore.setState({
      sessions: [
        makeSession('drive-root', 'Drive Root Session', 'D:\\', now),
        makeSession('drive-project', 'Drive Project Session', 'D:\\SomeProject', now),
      ],
    })

    render(<Sidebar />)

    expect(screen.getByText('D:')).toBeInTheDocument()
    expect(screen.getByText('SomeProject')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Drive Root Session/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Drive Project Session/ })).toBeInTheDocument()
  })

  it('does not restore a hidden Windows drive root when creating a child project session', async () => {
    window.localStorage.setItem(PROJECT_HIDDEN_STORAGE_KEY, JSON.stringify(['D:\\']))
    createSession.mockResolvedValue('child-new')
    const now = new Date().toISOString()
    useSessionStore.setState({
      sessions: [
        makeSession('child-1', 'Child Session', 'D:\\workspace\\code\\cc-haha', now),
      ],
    })
    useTabStore.setState({
      tabs: [{ sessionId: 'child-1', title: 'Child Session', type: 'session', status: 'idle' }],
      activeTabId: 'child-1',
    })

    render(<Sidebar />)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'New Session' }))
    })

    await waitFor(() => {
      expect(useUIStore.getState().newSessionDraft?.workDir).toBe('D:\\workspace\\code\\cc-haha')
    })
    expect(JSON.parse(window.localStorage.getItem(PROJECT_HIDDEN_STORAGE_KEY) ?? '[]')).toEqual(['D:\\'])
    expect(desktopUiPreferencesApiMock.updateSidebarPreferences).not.toHaveBeenCalled()
  })

  it('starts a new session in the project root when the active session ran in an isolated worktree', async () => {
    createSession.mockResolvedValue('new-from-worktree')
    const now = new Date().toISOString()
    useSessionStore.setState({
      sessions: [{
        ...makeSession('worktree-active', 'Worktree Session', '/workspace/repo/.claude/worktrees/desktop-main-12345678', now),
        projectRoot: '/workspace/repo',
      }],
    })
    useTabStore.setState({
      tabs: [{ sessionId: 'worktree-active', title: 'Worktree Session', type: 'session', status: 'idle' }],
      activeTabId: 'worktree-active',
    })

    render(<Sidebar />)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'New Session' }))
    })

    await waitFor(() => {
      expect(useUIStore.getState().newSessionDraft?.workDir).toBe('/workspace/repo')
    })
  })

  it('right-aligns running status, worktree marker, and update time on session rows', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-19T12:00:00.000Z'))

    useSessionStore.setState({
      sessions: [
        {
          ...makeSession('running-worktree', 'Running Worktree', '/workspace/repo/.claude/worktrees/desktop-main-12345678', '2026-05-19T07:00:00.000Z'),
          projectRoot: '/workspace/repo',
        },
        makeSession('background-running', 'Background Running', '/workspace/repo', '2026-05-19T10:30:00.000Z'),
        makeSession('idle-source', 'Idle Source', '/workspace/repo', '2026-05-19T11:40:00.000Z'),
      ],
    })
    useTabStore.setState({
      tabs: [
        { sessionId: 'running-worktree', title: 'Running Worktree', type: 'session', status: 'running' },
        { sessionId: 'background-running', title: 'Background Running', type: 'session', status: 'idle' },
        { sessionId: 'idle-source', title: 'Idle Source', type: 'session', status: 'idle' },
      ],
      activeTabId: 'running-worktree',
    })
    useChatStore.setState({
      sessions: {
        'background-running': makeChatSessionState({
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

    render(<Sidebar />)

    const runningRow = screen.getByRole('button', { name: /Running Worktree/ })
    expect(within(runningRow).getByLabelText('Session running')).toBeInTheDocument()
    const runningWorktreeBadge = within(runningRow).getByTestId('sidebar-worktree-badge')
    expect(runningWorktreeBadge).toHaveTextContent('worktree')
    expect(within(runningWorktreeBadge).getByText('worktree')).not.toHaveClass('sr-only')
    expect(within(runningRow).getByText('5h ago')).toBeInTheDocument()

    const backgroundRunningRow = screen.getByRole('button', { name: /Background Running/ })
    expect(within(backgroundRunningRow).getByLabelText('Session running')).toBeInTheDocument()

    const idleRow = screen.getByRole('button', { name: /Idle Source/ })
    expect(within(idleRow).queryByLabelText('Session running')).not.toBeInTheDocument()
    expect(within(idleRow).getByText('20m ago')).toBeInTheDocument()
    const idleMeta = within(idleRow).getByTitle('last updated 20m ago')
    expect(idleMeta).toHaveClass('flex-shrink-0', 'whitespace-nowrap')
    expect(idleMeta).not.toHaveClass('min-w-[78px]')
  })

  it('opens a draft even when server session creation is unavailable', () => {
    createSession.mockRejectedValue(new Error('boom'))
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: 'New Session' }))
    expect(useUIStore.getState().newSessionDraft?.workDir).toBe('')
    expect(createSession).not.toHaveBeenCalled()
    expect(addToast).not.toHaveBeenCalled()
    expect(useTabStore.getState().tabs).toEqual([])
  })

  it('requires confirmation before deleting a session from the sidebar', async () => {
    deleteSession.mockResolvedValue(undefined)
    useSessionStore.setState({
      sessions: [
        {
          id: 'session-1',
          title: 'Open Session',
          createdAt: new Date().toISOString(),
          modifiedAt: new Date().toISOString(),
          messageCount: 1,
          projectPath: '/workspace/project',
          workDir: '/workspace/project',
          workDirExists: true,
        },
      ],
    })
    useTabStore.setState({
      tabs: [{ sessionId: 'session-1', title: 'Open Session', type: 'session', status: 'idle' }],
      activeTabId: 'session-1',
    })

    render(<Sidebar />)

    fireEvent.contextMenu(screen.getByRole('button', { name: /Open Session/ }))

    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))

    expect(deleteSession).not.toHaveBeenCalled()
    const dialog = screen.getByRole('dialog')
    expect(dialog).toBeInTheDocument()
    expect(screen.getByText('Delete this session? This cannot be undone.')).toBeInTheDocument()

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    })

    await waitFor(() => {
      expect(deleteSession).toHaveBeenCalledWith('session-1')
      expect(disconnectSession).toHaveBeenCalledWith('session-1')
    })

    expect(useTabStore.getState().tabs).toEqual([])
    expect(useTabStore.getState().activeTabId).toBeNull()
  })

  it('selects and deletes multiple sessions from batch mode', async () => {
    deleteSessions.mockResolvedValue({
      ok: true,
      successes: ['session-1', 'session-2'],
      failures: [],
    })
    const now = new Date().toISOString()
    useSessionStore.setState({
      sessions: [
        {
          id: 'session-1',
          title: 'First Session',
          createdAt: now,
          modifiedAt: now,
          messageCount: 1,
          projectPath: '/workspace/project',
          workDir: '/workspace/project',
          workDirExists: true,
        },
        {
          id: 'session-2',
          title: 'Second Session',
          createdAt: now,
          modifiedAt: now,
          messageCount: 1,
          projectPath: '/workspace/project',
          workDir: '/workspace/project',
          workDirExists: true,
        },
      ],
    })
    useTabStore.setState({
      tabs: [
        { sessionId: 'session-1', title: 'First Session', type: 'session', status: 'idle' },
        { sessionId: 'session-2', title: 'Second Session', type: 'session', status: 'idle' },
      ],
      activeTabId: 'session-1',
    })

    render(<Sidebar />)

    fireEvent.click(screen.getByRole('button', { name: 'Batch manage' }))
    fireEvent.click(screen.getByRole('button', { name: /First Session/ }))
    fireEvent.click(screen.getByRole('button', { name: /Second Session/ }))

    expect(screen.getByText('2 selected')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Delete selected (2)' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText('Delete 2 sessions? This cannot be undone.')).toBeInTheDocument()
    expect(within(dialog).getByText('First Session')).toBeInTheDocument()
    expect(within(dialog).getByText('Second Session')).toBeInTheDocument()

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    })

    await waitFor(() => {
      expect(deleteSessions).toHaveBeenCalledWith(['session-1', 'session-2'])
      expect(disconnectSession).toHaveBeenCalledWith('session-1')
      expect(disconnectSession).toHaveBeenCalledWith('session-2')
    })
    expect(useTabStore.getState().tabs).toEqual([])
    expect(addToast).toHaveBeenCalledWith({
      type: 'success',
      message: 'Deleted 2 sessions.',
    })
  })

  it('renders batch-selected sessions as separated selected rows', () => {
    const now = new Date().toISOString()
    useSessionStore.setState({
      sessions: [
        {
          id: 'session-1',
          title: 'First Session',
          createdAt: now,
          modifiedAt: now,
          messageCount: 1,
          projectPath: '/workspace/project',
          workDir: '/workspace/project',
          workDirExists: true,
        },
        {
          id: 'session-2',
          title: 'Second Session',
          createdAt: now,
          modifiedAt: now,
          messageCount: 1,
          projectPath: '/workspace/project',
          workDir: '/workspace/project',
          workDirExists: true,
        },
        {
          id: 'session-3',
          title: 'Third Session',
          createdAt: now,
          modifiedAt: now,
          messageCount: 1,
          projectPath: '/workspace/project',
          workDir: '/workspace/project',
          workDirExists: true,
        },
      ],
    })
    useTabStore.setState({
      tabs: [{ sessionId: 'session-2', title: 'Second Session', type: 'session', status: 'idle' }],
      activeTabId: 'session-2',
    })

    render(<Sidebar />)

    fireEvent.click(screen.getByRole('button', { name: 'Batch manage' }))
    fireEvent.click(screen.getByRole('button', { name: /First Session/ }))

    expect(screen.getByRole('button', { name: /First Session/ }).parentElement).toHaveClass('mb-px')
    expect(screen.getByRole('button', { name: /First Session/ })).toHaveClass('sidebar-session-row--selected')
    // Both the batch selection and the open session use the V6C raised glass row
    // without any left accent bar.
    for (const name of [/First Session/, /Second Session/]) {
      expect(screen.getByRole('button', { name })).toHaveClass(
        'v6c-raised',
        'text-[var(--color-text-primary)]',
      )
      expect(screen.getByRole('button', { name })).not.toHaveClass('v6c-active-bar')
    }
    expect(screen.getByRole('button', { name: /Third Session/ })).not.toHaveClass('v6c-raised')
    expect(screen.getByRole('button', { name: /Third Session/ })).not.toHaveClass('v6c-active-bar')
    expect(screen.getByRole('button', { name: /Second Session/ })).toHaveClass('sidebar-session-row--active')
    expect(screen.getByRole('button', { name: /Third Session/ })).toHaveClass('sidebar-session-row--idle')
  })

  it('collapses into an icon rail and expands back', async () => {
    render(<Sidebar />)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }))
    })

    expect(useUIStore.getState().sidebarOpen).toBe(false)
    expect(screen.queryByRole('button', { name: 'Search chats' })).not.toBeInTheDocument()
    expect(screen.getByRole('complementary')).toHaveAttribute('data-state', 'closed')
    expect(screen.getByTestId('sidebar-expand-button')).toHaveClass('sidebar-toggle-button--collapsed')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }))
    })

    expect(useUIStore.getState().sidebarOpen).toBe(true)
    expect(screen.getByRole('button', { name: 'Search chats' })).toBeInTheDocument()
    expect(screen.getByRole('complementary')).toHaveAttribute('data-state', 'open')
  })

  it('shows the brand mark only on the rail, where the wordmark is replaced', async () => {
    render(<Sidebar />)

    // Scope to the active brand slot — the GitHub link in the same header is
    // also an svg and would answer a looser query.
    const brandSlot = () => screen.getByTestId('sidebar-brand-slot')

    // Expanded, the wordmark carries the brand and the mark beside it is clutter.
    expect(brandSlot()).toHaveTextContent('cc-haha')
    expect(brandSlot().querySelector('svg')).toBeNull()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }))
    })

    // Collapsed, the icon rail shows the brand mark cleanly without the wordmark.
    expect(brandSlot().querySelector('svg')).not.toBeNull()
    expect(brandSlot().textContent).toBe('')
  })

  it('keeps the outgoing layer mounted, inert, and aria-hidden during collapse and expand handoffs', async () => {
    vi.useFakeTimers()
    try {
      const { container } = render(<Sidebar />)
      const aside = screen.getByRole('complementary')
      expect(aside).toHaveAttribute('data-transition-phase', 'open')
      expect(container.querySelector('[data-sidebar-layer="expanded"]')).toHaveAttribute('data-sidebar-layer-state', 'settled')
      expect(container.querySelector('[data-sidebar-layer="rail"]')).toBeNull()

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }))
      })

      // During collapse, both layers stay mounted for the smooth cross-handoff
      // while the exiting expanded layer is inert, aria-hidden, and stripped of active testids.
      expect(aside).toHaveAttribute('data-transition-phase', 'closing')
      const exitingExpanded = container.querySelector('[data-sidebar-layer="expanded"]') as HTMLDivElement | null
      const enteringRail = container.querySelector('[data-sidebar-layer="rail"]')
      expect(exitingExpanded).toHaveAttribute('data-sidebar-layer-state', 'exiting')
      expect(exitingExpanded).toHaveAttribute('aria-hidden', 'true')
      expect(exitingExpanded?.inert).toBe(true)
      expect(enteringRail).toHaveAttribute('data-sidebar-layer-state', 'entering')
      expect(screen.getAllByTestId('sidebar-title-region')).toHaveLength(1)
      expect(screen.getAllByTestId('sidebar-primary-nav')).toHaveLength(1)
      expect(screen.getAllByTestId('sidebar-settings-dock')).toHaveLength(1)

      // After the exit + settle windows complete, the exiting expanded layer unmounts cleanly.
      await act(async () => {
        vi.advanceTimersByTime(300)
      })
      expect(aside).toHaveAttribute('data-transition-phase', 'closed')
      expect(container.querySelector('[data-sidebar-layer="expanded"]')).toBeNull()
      expect(container.querySelector('[data-sidebar-layer="rail"]')).toHaveAttribute('data-sidebar-layer-state', 'settled')

      // Expanding reverses cleanly: rail stays mounted as exiting while expanded bands enter.
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }))
      })
      expect(aside).toHaveAttribute('data-transition-phase', 'opening')
      const exitingRail = container.querySelector('[data-sidebar-layer="rail"]') as HTMLDivElement | null
      const enteringExpanded = container.querySelector('[data-sidebar-layer="expanded"]')
      expect(exitingRail).toHaveAttribute('data-sidebar-layer-state', 'exiting')
      expect(exitingRail).toHaveAttribute('aria-hidden', 'true')
      expect(exitingRail?.inert).toBe(true)
      expect(enteringExpanded).toHaveAttribute('data-sidebar-layer-state', 'entering')
      expect(screen.getAllByTestId('sidebar-title-region')).toHaveLength(1)

      await act(async () => {
        vi.advanceTimersByTime(360)
      })
      expect(aside).toHaveAttribute('data-transition-phase', 'open')
      expect(container.querySelector('[data-sidebar-layer="rail"]')).toBeNull()
      expect(container.querySelector('[data-sidebar-layer="expanded"]')).toHaveAttribute('data-sidebar-layer-state', 'settled')
    } finally {
      vi.useRealTimers()
    }
  })

  it('renders search controls without the removed embedded project filter', () => {
    render(<Sidebar />)

    expect(screen.getByTestId('sidebar-search-controls-section')).toHaveStyle({ overflow: 'visible' })
    expect(screen.getByTestId('sidebar-search-controls-section')).toHaveClass('relative', 'z-[var(--z-sticky)]')
    expect(screen.getByRole('button', { name: 'Search chats' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /All projects/i })).not.toBeInTheDocument()
    expect(screen.queryByTestId('project-filter')).not.toBeInTheDocument()
  })

  it('keeps the session list section in a constrained flex column for scrolling', () => {
    render(<Sidebar />)

    expect(screen.getByTestId('sidebar-session-list-section')).toHaveClass('flex', 'flex-1', 'min-h-0', 'flex-col')
  })

  it('keeps the settings dock opaque above the scrolling session list', () => {
    render(<Sidebar />)

    expect(screen.getByTestId('sidebar-settings-dock')).toHaveClass('sidebar-settings-dock')
    expect(screen.getByTestId('sidebar-settings-dock')).toHaveClass('absolute', 'bottom-0')
  })

  // 「素」: refresh and batch-manage are list maintenance, not peers of search.
  // They moved from beside the search box into the projects header, where the
  // other list actions already sit, and must stay reachable there.
  it('keeps refresh and batch-manage in the projects header instead of beside search', () => {
    useSessionStore.setState({
      sessions: [makeSession('alpha-1', 'Alpha one', '/workspace/alpha', '2026-05-15T10:00:00.000Z')],
    })
    render(<Sidebar />)

    const header = screen.getByTestId('sidebar-projects-header')
    const search = screen.getByTestId('sidebar-search-controls-section')
    for (const name of ['Refresh sessions', 'Batch manage', 'Project menu']) {
      expect(within(header).getByRole('button', { name })).toBeInTheDocument()
      expect(within(search).queryByRole('button', { name })).not.toBeInTheDocument()
    }

    // Still a working toggle from its new home, and held in sight while on.
    fireEvent.click(within(header).getByRole('button', { name: 'Batch manage' }))
    const exit = within(header).getByRole('button', { name: 'Cancel batch mode' })
    expect(exit).toHaveAttribute('aria-pressed', 'true')
    expect(exit.parentElement).toHaveClass('opacity-100')
  })

  it('keeps the refresh control reachable while the first load is still in flight', async () => {
    useSessionStore.setState({ sessions: [], isLoading: true })
    render(<Sidebar />)
    await waitFor(() => expect(fetchSessions).toHaveBeenCalledTimes(1))

    const refresh = within(screen.getByTestId('sidebar-projects-header')).getByRole('button', { name: 'Refresh sessions' })
    expect(refresh.querySelector('svg')).toHaveClass('animate-spin')
    fireEvent.click(refresh)
    await waitFor(() => expect(fetchSessions).toHaveBeenCalledTimes(2))
  })

  it('swaps the relative time for a short waiting label on a session that needs the user', () => {
    useSessionStore.setState({
      sessions: [makeSession('waiting', 'Waiting row', '/workspace/alpha', new Date(Date.now() - 20 * 60_000).toISOString())],
    })
    useChatStore.setState({
      sessions: { waiting: makeChatSessionState({ chatState: 'tool_executing', ...openRequest }) },
    } as Partial<ReturnType<typeof useChatStore.getState>>)
    render(<Sidebar />)

    const row = screen.getByRole('button', { name: /Waiting row/ })
    expect(within(row).getByLabelText('Waiting for your approval')).toBeInTheDocument()
    expect(within(row).getByText('Needs you')).toHaveAttribute('aria-hidden', 'true')
    expect(within(row).queryByText('20m ago')).not.toBeInTheDocument()
  })

  it('draws the worktree branch only on sessions that really run in their own checkout', () => {
    const at = new Date(Date.now() - 5 * 60_000).toISOString()
    useSessionStore.setState({
      sessions: [
        // git spells the root through /private, the shell does not: same place.
        { ...makeSession('tmp', 'Temp project', '/private/var/folders/x/T/proj', at), workDir: '/var/folders/x/T/proj' },
        { ...makeSession('wt', 'Worktree run', '/workspace/alpha', at), workDir: '/workspace/alpha/.claude/worktrees/feature' },
      ],
    })
    render(<Sidebar />)

    expect(within(screen.getByRole('button', { name: /Temp project/ })).queryByText('worktree')).not.toBeInTheDocument()
    const worktreeBadge = within(screen.getByRole('button', { name: /Worktree run/ })).getByTestId('sidebar-worktree-badge')
    expect(worktreeBadge).toHaveTextContent('worktree')
    expect(within(worktreeBadge).getByText('worktree')).not.toHaveClass('sr-only')
  })

  it('keeps one unified extension market entry in desktop navigation', () => {
    render(<Sidebar />)

    expect(screen.queryByRole('button', { name: 'sidebar.connectors' })).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Plugins' })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Plugins' }))

    expect(useTabStore.getState().activeTabId).toBe('__market__')
    expect(useTabStore.getState().tabs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sessionId: '__market__', title: 'Plugins', type: 'market' }),
      ]),
    )
  })

  it.each([true, false])('opens phone connection directly from the desktop sidebar (expanded=%s)', (expanded) => {
    const previousHost = window.desktopHost
    window.desktopHost = { ...browserHost, kind: 'electron', isDesktop: true }
    useUIStore.setState({ sidebarOpen: expanded, activeSettingsTab: 'providers', pendingSettingsTab: 'about' })
    try {
      render(<Sidebar />)
      fireEvent.click(screen.getByRole('button', { name: 'Phone connection' }))
      expect(useUIStore.getState().activeSettingsTab).toBe('h5Access')
      expect(useUIStore.getState().pendingSettingsTab).toBe('h5Access')
      expect(useTabStore.getState().activeTabId).toBe('__settings__')
      expect(screen.getByRole('button', { name: 'Phone connection' })).toHaveAttribute('aria-current', 'page')
      expect(screen.getByRole('button', { name: 'Settings' })).not.toHaveAttribute('aria-current')
      fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
      expect(useUIStore.getState().activeSettingsTab).toBe('general')
      expect(useUIStore.getState().pendingSettingsTab).toBeNull()
      expect(screen.getByRole('button', { name: 'Settings' })).toHaveAttribute('aria-current', 'page')
    } finally {
      window.desktopHost = previousHost
    }
  })

  it('keeps the desktop phone setup entry out of the browser sidebar', () => {
    render(<Sidebar />)
    expect(screen.queryByRole('button', { name: 'Phone connection' })).not.toBeInTheDocument()
  })

  it('shows a loading state instead of an empty session list while initial fetch is pending', () => {
    useSessionStore.setState({ isLoading: true, sessions: [] })

    render(<Sidebar />)

    expect(screen.getByText('Loading...')).toBeInTheDocument()
    expect(screen.queryByText('No sessions')).not.toBeInTheDocument()
  })

  // Indexing is background housekeeping the user cannot act on, so a partially
  // built index must look exactly like a finished one: rows visible, no counter.
  it('keeps indexed rows visible while building without surfacing progress', () => {
    useSessionStore.setState({
      sessions: [makeSession('indexed-row', 'Indexed row', '/workspace/alpha', '2026-07-15T00:00:00.000Z')],
      indexStatus: {
        mode: 'on',
        state: 'building',
        discovered: 10,
        indexed: 2,
        degradedSources: 0,
        databaseBytes: 4096,
        walBytes: 0,
        lastUpdatedAt: '2026-07-15T00:00:00.000Z',
        lastErrorCode: null,
      },
    })

    render(<Sidebar />)

    expect(screen.getByRole('button', { name: /Indexed row/ })).toBeInTheDocument()
    expect(screen.queryByTestId('sidebar-index-progress')).not.toBeInTheDocument()
    expect(screen.queryByText(/2\s*\/\s*10/)).not.toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it.each(['ready', 'off'] as const)('hides visible index status when state is %s', (state) => {
    useSessionStore.setState({
      sessions: [makeSession('ready-row', 'Ready row', '/workspace/alpha', '2026-07-15T00:00:00.000Z')],
      indexStatus: {
        mode: state === 'off' ? 'off' : 'on',
        state,
        discovered: 1,
        indexed: 1,
        degradedSources: 0,
        databaseBytes: 4096,
        walBytes: 0,
        lastUpdatedAt: '2026-07-15T00:00:00.000Z',
        lastErrorCode: null,
      },
    })

    render(<Sidebar />)

    expect(screen.queryByTestId('sidebar-index-progress')).not.toBeInTheDocument()
    expect(screen.queryByTestId('sidebar-index-degraded')).not.toBeInTheDocument()
  })

  it('shows degraded fallback inline without emitting an error toast', () => {
    useSessionStore.setState({
      sessions: [makeSession('fallback-row', 'Fallback row', '/workspace/alpha', '2026-07-15T00:00:00.000Z')],
      error: null,
      indexStatus: {
        mode: 'on',
        state: 'degraded',
        discovered: 2,
        indexed: 1,
        degradedSources: 1,
        databaseBytes: 4096,
        walBytes: 0,
        lastUpdatedAt: '2026-07-15T00:00:00.000Z',
        lastErrorCode: 'source_unreadable',
      },
    })

    render(<Sidebar />)

    expect(screen.getByRole('button', { name: /Fallback row/ })).toBeInTheDocument()
    expect(screen.queryByTestId('sidebar-index-degraded')).not.toBeInTheDocument()
    expect(screen.queryByText('Using standard history loading')).not.toBeInTheDocument()
    expect(screen.queryByText('Session list failed')).not.toBeInTheDocument()
    expect(addToast).not.toHaveBeenCalled()
  })

  it('keeps a failed refresh off the sidebar so polling cannot flash a banner', () => {
    useSessionStore.setState({
      sessions: [makeSession('kept-row', 'Kept row', '/workspace/alpha', '2026-07-15T00:00:00.000Z')],
      isLoading: false,
      error: 'upstream exploded',
    })

    render(<Sidebar />)

    expect(screen.getByRole('button', { name: /Kept row/ })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText('Session list failed')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  })

  it('does not replace an empty list with a failure banner', () => {
    useSessionStore.setState({ sessions: [], isLoading: false, error: 'upstream exploded' })

    render(<Sidebar />)

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText('Session list failed')).not.toBeInTheDocument()
    expect(screen.getByText('No sessions')).toBeInTheDocument()
  })

  it('says there are no sessions once the list loads empty', () => {
    useSessionStore.setState({ sessions: [], isLoading: false, error: null })

    render(<Sidebar />)

    expect(screen.getByText('No sessions')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('keeps the initial loading state during an empty first build', () => {
    useSessionStore.setState({
      sessions: [],
      isLoading: true,
      indexStatus: {
        mode: 'on',
        state: 'building',
        discovered: 10,
        indexed: 0,
        degradedSources: 0,
        databaseBytes: 4096,
        walBytes: 0,
        lastUpdatedAt: '2026-07-15T00:00:00.000Z',
        lastErrorCode: null,
      },
    })

    render(<Sidebar />)

    expect(screen.getByText('Loading...')).toBeInTheDocument()
    expect(screen.queryByText('No sessions')).not.toBeInTheDocument()
    expect(screen.queryByTestId('sidebar-index-progress')).not.toBeInTheDocument()
  })

  it('keeps row, scroll container, active state, and selection stable across progress ticks', () => {
    const session = makeSession('stable-row', 'Stable row', '/workspace/alpha', '2026-07-15T00:00:00.000Z')
    useSessionStore.setState({
      sessions: [session],
      isBatchMode: true,
      selectedSessionIds: new Set([session.id]),
      indexStatus: {
        mode: 'on',
        state: 'building',
        discovered: 10,
        indexed: 2,
        degradedSources: 0,
        databaseBytes: 4096,
        walBytes: 0,
        lastUpdatedAt: '2026-07-15T00:00:00.000Z',
        lastErrorCode: null,
      },
    })
    useTabStore.setState({
      tabs: [{ sessionId: session.id, title: session.title, type: 'session', status: 'idle' }],
      activeTabId: session.id,
    })
    render(<Sidebar />)

    const row = screen.getByRole('button', { name: /Stable row/ })
    const scrollArea = screen.getByTestId('sidebar-session-scroll-area')
    scrollArea.scrollTop = 37

    act(() => {
      useSessionStore.setState((current) => ({
        indexStatus: current.indexStatus && { ...current.indexStatus, indexed: 3 },
      }))
    })

    expect(screen.getByRole('button', { name: /Stable row/ })).toBe(row)
    expect(screen.getByTestId('sidebar-session-scroll-area')).toBe(scrollArea)
    expect(scrollArea.scrollTop).toBe(37)
    expect(row).toHaveClass('sidebar-session-row--selected')
    expect(useTabStore.getState().activeTabId).toBe(session.id)
  })

  it('keeps the first visible session anchored when building inserts a newer row above it', () => {
    const anchored = makeSession('anchored-row', 'Anchored row', '/workspace/alpha', '2026-07-15T00:00:01.000Z')
    const older = makeSession('older-row', 'Older row', '/workspace/alpha', '2026-07-15T00:00:00.000Z')
    useSessionStore.setState({
      sessions: [anchored, older],
      indexStatus: {
        mode: 'on',
        state: 'building',
        discovered: 10,
        indexed: 2,
        degradedSources: 0,
        databaseBytes: 4096,
        walBytes: 0,
        lastUpdatedAt: '2026-07-15T00:00:00.000Z',
        lastErrorCode: null,
      },
    })

    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const isScrollArea = this.dataset.testid === 'sidebar-session-scroll-area'
      const insertedRowsMounted = ['Inserted row', 'Top row', 'Ready row']
        .filter((title) => document.querySelector(`[title="${title}"]`))
        .length
      const top = isScrollArea
        ? 0
        : this.getAttribute('data-sidebar-session-id') === anchored.id
          ? 20 + insertedRowsMounted * 30
          : this.getAttribute('data-sidebar-session-id') === older.id
            ? 50 + insertedRowsMounted * 30
            : 20
      const height = isScrollArea ? 200 : 30
      return {
        x: 0,
        y: top,
        top,
        right: 300,
        bottom: top + height,
        left: 0,
        width: 300,
        height,
        toJSON: () => ({}),
      }
    })

    try {
      render(<Sidebar />)
      const scrollArea = screen.getByTestId('sidebar-session-scroll-area')
      scrollArea.scrollTop = 40

      act(() => {
        useSessionStore.setState({
          sessions: [
            makeSession('inserted-row', 'Inserted row', '/workspace/alpha', '2026-07-15T00:00:02.000Z'),
            anchored,
            older,
          ],
          indexStatus: {
            ...useSessionStore.getState().indexStatus!,
            indexed: 3,
            lastUpdatedAt: '2026-07-15T00:00:01.000Z',
          },
        })
      })

      expect(screen.getByRole('button', { name: /Anchored row/ })).toBeInTheDocument()
      expect(scrollArea.scrollTop).toBe(70)

      scrollArea.scrollTop = 0
      act(() => {
        useSessionStore.setState({
          sessions: [
            makeSession('top-row', 'Top row', '/workspace/alpha', '2026-07-15T00:00:03.000Z'),
            ...useSessionStore.getState().sessions,
          ],
          indexStatus: {
            ...useSessionStore.getState().indexStatus!,
            indexed: 4,
            lastUpdatedAt: '2026-07-15T00:00:02.000Z',
          },
        })
      })
      expect(scrollArea.scrollTop).toBe(0)

      scrollArea.scrollTop = 40
      act(() => {
        useSessionStore.setState({
          sessions: [
            makeSession('ready-row', 'Ready row', '/workspace/alpha', '2026-07-15T00:00:04.000Z'),
            ...useSessionStore.getState().sessions,
          ],
          indexStatus: {
            ...useSessionStore.getState().indexStatus!,
            state: 'ready',
            indexed: 10,
            lastUpdatedAt: '2026-07-15T00:00:03.000Z',
          },
        })
      })
      expect(scrollArea.scrollTop).toBe(40)
    } finally {
      rectSpy.mockRestore()
    }
  })

  // No index state is announced. Even the degraded fallback only swaps the
  // source the list is read from — the rows themselves do not change — so a
  // screen reader is not told about work that needs no reaction.
  it.each(['building', 'ready', 'off', 'degraded'] as const)('stays silent while the index is %s', (state) => {
    useSessionStore.setState({
      sessions: [makeSession('live-row', 'Live row', '/workspace/alpha', '2026-07-15T00:00:00.000Z')],
      indexStatus: {
        mode: state === 'off' ? 'off' : 'on',
        state,
        discovered: 10,
        indexed: state === 'ready' ? 10 : 2,
        degradedSources: state === 'degraded' ? 1 : 0,
        databaseBytes: 4096,
        walBytes: 0,
        lastUpdatedAt: '2026-07-15T00:00:00.000Z',
        lastErrorCode: state === 'degraded' ? 'source_unreadable' : null,
      },
    })

    render(<Sidebar />)

    expect(screen.getByRole('button', { name: /Live row/ })).toBeInTheDocument()
    expect(screen.queryByTestId('sidebar-index-degraded')).not.toBeInTheDocument()
    expect(screen.queryByText('Using standard history loading')).not.toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('refreshes sessions manually and through low-frequency visible polling', async () => {
    vi.useFakeTimers()

    render(<Sidebar />)
    await act(async () => {
      await Promise.resolve()
    })

    expect(fetchSessions).toHaveBeenCalledTimes(1)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Refresh sessions' }))
      await Promise.resolve()
    })
    expect(fetchSessions).toHaveBeenCalledTimes(2)

    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await Promise.resolve()
    })
    expect(fetchSessions).toHaveBeenCalledTimes(2)

    await act(async () => {
      vi.advanceTimersByTime(30_000)
      await Promise.resolve()
    })
    expect(fetchSessions).toHaveBeenCalledTimes(3)
  })

  it('does not overlap automatic session refreshes when the previous request is still pending', async () => {
    vi.useFakeTimers()
    fetchSessions.mockReturnValue(new Promise(() => {}))

    render(<Sidebar />)
    await act(async () => {
      await Promise.resolve()
    })
    expect(fetchSessions).toHaveBeenCalledTimes(1)

    await act(async () => {
      vi.advanceTimersByTime(90_000)
      await Promise.resolve()
    })

    expect(fetchSessions).toHaveBeenCalledTimes(1)
  })

  it('does not poll for session changes while the document is hidden', async () => {
    vi.useFakeTimers()
    const originalVisibility = document.visibilityState
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    })

    render(<Sidebar />)
    await act(async () => {
      await Promise.resolve()
    })
    expect(fetchSessions).toHaveBeenCalledTimes(1)

    await act(async () => {
      vi.advanceTimersByTime(30_000)
      await Promise.resolve()
    })
    expect(fetchSessions).toHaveBeenCalledTimes(1)

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await Promise.resolve()
    })
    expect(fetchSessions).toHaveBeenCalledTimes(2)

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: originalVisibility,
    })
  })

  it('keeps the project row actions hover-gated on desktop', () => {
    useSessionStore.setState({
      sessions: [makeSession('alpha-1', 'Alpha newest', '/workspace/alpha', new Date('2026-05-15T10:00:00.000Z').toISOString())],
    })
    render(<Sidebar />)

    const actions = screen.getByRole('button', { name: 'Project actions for alpha' })
    expect(actions).toHaveClass('h-7', 'w-7')
    expect(actions.parentElement).toHaveClass('pointer-events-none', 'opacity-0')
  })

  describe('task view', () => {
    /**
     * 相对当天算，不用假时钟：`buildSidebarTaskGroups` 读 `Date.now()`，而
     * `waitFor` 跟 fake timers 相处不好。固定到本地 09:00 也让「测试凌晨跑」
     * 不会把「今天」滑成「昨天」。
     */
    function daysAgoIso(days: number): string {
      const date = new Date()
      date.setDate(date.getDate() - days)
      date.setHours(9, 0, 0, 0)
      return date.toISOString()
    }

    function seedSessions() {
      useSessionStore.setState({
        sessions: [
          makeSession('today-1', 'Today Session', '/workspace/alpha', daysAgoIso(0)),
          makeSession('yesterday-1', 'Yesterday Session', '/workspace/beta', daysAgoIso(1)),
          makeSession('week-1', 'This Week Session', '/workspace/beta', daysAgoIso(4)),
          makeSession('month-1', 'This Month Session', '/workspace/gamma', daysAgoIso(20)),
          makeSession('old-1', 'Ancient Session', '/workspace/gamma', daysAgoIso(90)),
        ],
      })
    }

    function toggleBell() {
      fireEvent.click(screen.getByRole('button', { name: 'Task view' }))
    }

    it('replaces the project grouping with day buckets when the bell is switched on', async () => {
      seedSessions()
      render(<Sidebar />)

      expect(screen.getAllByTestId(/^sidebar-project-group-/).length).toBeGreaterThan(0)

      await act(async () => { toggleBell() })

      expect(screen.queryAllByTestId(/^sidebar-project-group-/)).toHaveLength(0)
      expect(screen.getAllByTestId(/^sidebar-task-group-/).map((group) => group.getAttribute('data-testid')))
        .toEqual([
          'sidebar-task-group-today',
          'sidebar-task-group-yesterday',
          'sidebar-task-group-last7Days',
          'sidebar-task-group-last30Days',
          'sidebar-task-group-earlier',
        ])
      expect(screen.getByText('Tasks')).toBeInTheDocument()
    })

    it('shows the owning workspace under each task title', async () => {
      act(() => {
        hydrateProjectDisplayNames(
          { '/workspace/alpha': 'Thunderbird glasses' },
          captureProjectDisplayNameHydrationRevision(),
        )
      })
      seedSessions()
      render(<Sidebar />)

      await act(async () => { toggleBell() })

      // 标题和所属目录必须在同一行里：这正是分组视图找不到任务时缺的那条信息。
      const todayRow = screen.getByRole('button', { name: /Today Session/ })
      expect(within(todayRow).getByText('Thunderbird glasses')).toBeInTheDocument()

      const yesterdayRow = screen.getByRole('button', { name: /Yesterday Session/ })
      expect(within(yesterdayRow).getByText('beta')).toBeInTheDocument()
    })

    it('hoists a running session into the in-progress group instead of its day bucket', async () => {
      seedSessions()
      useSessionStore.setState({
        sessions: [
          ...useSessionStore.getState().sessions,
          // 同一个时间桶里的第二条：跑起来的那条离开后，这条必须还留在原位，
          // 否则「搬走了」和「整段没了」两种实现都能让测试变绿。
          makeSession('week-2', 'Other Week Session', '/workspace/beta', daysAgoIso(5)),
        ],
      })
      render(<Sidebar />)

      await act(async () => { toggleBell() })

      act(() => {
        useTabStore.getState().openTab('week-1', 'This Week Session')
        useTabStore.getState().updateTabStatus('week-1', 'running')
      })

      const runningGroup = await screen.findByTestId('sidebar-task-group-running')
      expect(within(runningGroup).getByRole('button', { name: /This Week Session/ })).toBeInTheDocument()
      expect(within(runningGroup).getByLabelText('Session running')).toBeInTheDocument()

      const weekGroup = screen.getByTestId('sidebar-task-group-last7Days')
      expect(within(weekGroup).queryByRole('button', { name: /This Week Session/ })).not.toBeInTheDocument()
      expect(within(weekGroup).getByRole('button', { name: /Other Week Session/ })).toBeInTheDocument()
    })

    it('carries the running spinner over when the bell is pressed mid-run', async () => {
      seedSessions()
      useSessionStore.setState({
        sessions: [
          ...useSessionStore.getState().sessions,
          // 同桶的第二条：跑起来的那条离开后这条要留在原位，否则「挪走了」和
          // 「整段没了」两种实现都能让断言变绿。
          makeSession('yesterday-2', 'Other Yesterday Session', '/workspace/beta', daysAgoIso(1)),
        ],
      })
      render(<Sidebar />)

      // 先跑起来，再切视图 —— 另一条用例是反过来的顺序，两条都要覆盖：
      // taskGroups 的 memo 对 isTaskView 做了短路，只测「先切后跑」的话，
      // 一个在切换时读不到当前运行集合的实现照样能过。
      act(() => {
        useTabStore.getState().openTab('yesterday-1', 'Yesterday Session')
        useTabStore.getState().updateTabStatus('yesterday-1', 'running')
      })
      // `^` 是必需的：`Other Yesterday Session` 也会匹配没锚定的模式。
      const projectRow = screen.getByRole('button', { name: /^Yesterday Session/ })
      expect(within(projectRow).getByLabelText('Session running')).toBeInTheDocument()

      await act(async () => { toggleBell() })

      const runningGroup = screen.getByTestId('sidebar-task-group-running')
      const taskRow = within(runningGroup).getByRole('button', { name: /^Yesterday Session/ })
      const spinner = within(taskRow).getByLabelText('Session running')
      expect(spinner).toBeInTheDocument()
      // 分组视图那边转的是同一个 spinner，不是另画一个静止图标。
      expect(spinner.querySelector('svg')).toHaveClass('animate-spin')

      const yesterdayGroup = screen.getByTestId('sidebar-task-group-yesterday')
      expect(within(yesterdayGroup).queryByRole('button', { name: /^Yesterday Session/ })).not.toBeInTheDocument()
      expect(within(yesterdayGroup).getByRole('button', { name: /Other Yesterday Session/ })).toBeInTheDocument()
    })

    it('marks a session that is stopped on a permission prompt as waiting, not running', async () => {
      seedSessions()
      useChatStore.setState({
        sessions: {
          // chatState 故意不是 'permission_pending'：`status` 消息会在卡片还开着时
          // 把它改成别的，只看 chatState 的实现在这里会熄灯。
          'today-1': makeChatSessionState({ chatState: 'tool_executing', ...openRequest }),
        },
      } as Partial<ReturnType<typeof useChatStore.getState>>)

      render(<Sidebar />)
      await act(async () => { toggleBell() })

      const runningGroup = screen.getByTestId('sidebar-task-group-running')
      const waitingRow = within(runningGroup).getByRole('button', { name: /Today Session/ })
      expect(within(waitingRow).getByLabelText('Waiting for your approval')).toBeInTheDocument()
      expect(within(waitingRow).queryByLabelText('Session running')).not.toBeInTheDocument()
    })

    it('does not call a session waiting from chatState alone, since no card exists for it', async () => {
      seedSessions()
      useChatStore.setState({
        sessions: {
          'today-1': makeChatSessionState({ chatState: 'permission_pending' }),
        },
      } as Partial<ReturnType<typeof useChatStore.getState>>)

      render(<Sidebar />)
      await act(async () => { toggleBell() })

      const runningGroup = screen.getByTestId('sidebar-task-group-running')
      const row = within(runningGroup).getByRole('button', { name: /Today Session/ })
      expect(within(row).queryByLabelText('Waiting for your approval')).not.toBeInTheDocument()
      expect(within(row).getByLabelText('Session running')).toBeInTheDocument()
    })

    it('marks a waiting session in the project view too, in place of the running spinner', () => {
      seedSessions()
      // 没有为它开 tab：侧边栏要能标出没有 tab 的会话，tab 栏那边看不到它。
      useChatStore.setState({
        sessions: {
          'today-1': makeChatSessionState({ chatState: 'tool_executing', ...openRequest }),
          'yesterday-1': makeChatSessionState({ chatState: 'thinking' }),
        },
      } as Partial<ReturnType<typeof useChatStore.getState>>)

      render(<Sidebar />)

      const waitingRow = screen.getByRole('button', { name: /Today Session/ })
      expect(within(waitingRow).getByLabelText('Waiting for your approval')).toBeInTheDocument()
      expect(within(waitingRow).queryByLabelText('Session running')).not.toBeInTheDocument()

      // 只是在跑、没有在等的会话仍然转圈。
      const busyRow = screen.getByRole('button', { name: /^Yesterday Session/ })
      expect(within(busyRow).getByLabelText('Session running')).toBeInTheDocument()
      expect(within(busyRow).queryByLabelText('Waiting for your approval')).not.toBeInTheDocument()
    })

    it('hands a project-view row back to the spinner once the request is answered', () => {
      seedSessions()
      useChatStore.setState({
        sessions: {
          'today-1': makeChatSessionState({ chatState: 'tool_executing', ...openRequest }),
        },
      } as Partial<ReturnType<typeof useChatStore.getState>>)

      render(<Sidebar />)
      expect(within(screen.getByRole('button', { name: /Today Session/ })).getByLabelText('Waiting for your approval'))
        .toBeInTheDocument()

      // 往返：授权被处理后标志要撤掉，会话还在跑，所以回到转圈。
      act(() => {
        useChatStore.setState({
          sessions: {
            'today-1': makeChatSessionState({ chatState: 'tool_executing', pendingPermission: null, pendingPermissions: {} }),
          },
        } as Partial<ReturnType<typeof useChatStore.getState>>)
      })

      const row = screen.getByRole('button', { name: /Today Session/ })
      expect(within(row).queryByLabelText('Waiting for your approval')).not.toBeInTheDocument()
      expect(within(row).getByLabelText('Session running')).toBeInTheDocument()
    })

    it('lights the bell when the organize menu picks by time, because they are one state', async () => {
      seedSessions()
      render(<Sidebar />)

      expect(screen.getByRole('button', { name: 'Task view' })).toHaveAttribute('aria-pressed', 'false')

      fireEvent.click(screen.getByRole('button', { name: 'Project menu' }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Organize sidebar' }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'By time' }))

      expect(screen.getByRole('button', { name: 'Task view' })).toHaveAttribute('aria-pressed', 'true')
      expect(screen.getByTestId('sidebar-task-list')).toBeInTheDocument()
    })

    it('returns to the grouping that was in use, not to the default, when switched off', async () => {
      seedSessions()
      render(<Sidebar />)

      fireEvent.click(screen.getByRole('button', { name: 'Project menu' }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Organize sidebar' }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'By project' }))

      await act(async () => { toggleBell() })
      expect(screen.getByTestId('sidebar-task-list')).toBeInTheDocument()

      await act(async () => { toggleBell() })

      // 回到「按项目」，而不是悄悄把用户的选择重置成默认的 recentProject。
      expect(screen.queryByTestId('sidebar-task-list')).not.toBeInTheDocument()
      await waitFor(() => {
        expect(desktopUiPreferencesApiMock.updateSidebarPreferences).toHaveBeenLastCalledWith(
          expect.objectContaining({ projectOrganization: 'project' }),
        )
      })
    })

    it('keeps hidden projects hidden in the task view too', async () => {
      seedSessions()
      window.localStorage.setItem(PROJECT_HIDDEN_STORAGE_KEY, JSON.stringify(['/workspace/gamma']))

      render(<Sidebar />)
      await act(async () => { toggleBell() })

      expect(screen.getByRole('button', { name: /Today Session/ })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /This Month Session/ })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Ancient Session/ })).not.toBeInTheDocument()
    })

    it('opens and connects the session when a task row is clicked', async () => {
      seedSessions()
      render(<Sidebar />)
      await act(async () => { toggleBell() })

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /Yesterday Session/ }))
      })

      expect(connectToSession).toHaveBeenCalledWith('yesterday-1')
      expect(useTabStore.getState().tabs.map((tab) => tab.sessionId)).toContain('yesterday-1')
    })

    it('takes the bell out of reach while the sidebar is collapsed', () => {
      seedSessions()
      useUIStore.setState({ sidebarOpen: false } as Partial<ReturnType<typeof useUIStore.getState>>)

      render(<Sidebar />)

      // 折叠态不渲染会话列表，能聚焦或被读出来但切不动视图的铃铛只会让人点空。
      // `sidebar-copy--hidden` 只夹宽度和透明度，所以两条都得自己钉住。
      expect(screen.getByTestId('sidebar-task-view-toggle')).toHaveAttribute('tabindex', '-1')
      expect(screen.queryByRole('button', { name: 'Task view' })).not.toBeInTheDocument()
    })

    it('keeps the bell reachable once the sidebar is expanded again', () => {
      seedSessions()
      render(<Sidebar />)

      const bell = screen.getByRole('button', { name: 'Task view' })
      expect(bell).toBeInTheDocument()
      expect(bell).not.toHaveAttribute('tabindex', '-1')
    })

    it('renders the h-8 sticky action row, top navigation items, ScrollArea edge fades, adaptive thread card metadata, and clean settings dock', () => {
      const at = new Date(Date.now() - 5 * 60_000).toISOString()
      useSessionStore.setState({
        sessions: [
          makeSession('plain', 'Plain thread', '/workspace/alpha', at),
          {
            ...makeSession('wt', 'Worktree thread', '/workspace/alpha', at),
            workDir: '/workspace/alpha/.claude/worktrees/feat-polish',
          },
        ],
      })

      render(<Sidebar />)

      // Single h-8 sticky action row combining search (+ Kbd), task view toggle, and new session.
      const controls = screen.getByTestId('sidebar-search-controls-section')
      expect(within(controls).getByRole('button', { name: 'Search chats' })).toBeInTheDocument()
      expect(within(controls).getByTestId('sidebar-task-view-toggle')).toBeInTheDocument()
      expect(within(controls).getByTestId('sidebar-new-session-button')).toBeInTheDocument()

      // Top primary navigation sits below search/actions and above projects/sessions.
      const primaryNav = screen.getByTestId('sidebar-primary-nav')
      expect(within(primaryNav).getByRole('button', { name: 'Scheduled' })).toBeInTheDocument()
      expect(within(primaryNav).getByRole('button', { name: 'Plugins' })).toBeInTheDocument()
      expect(within(primaryNav).queryByRole('button', { name: 'Settings' })).not.toBeInTheDocument()

      // ScrollArea with autohide and top/bottom edge fades.
      const scrollArea = screen.getByTestId('sidebar-session-scroll-area')
      expect(scrollArea).toHaveClass('scrollbar-autohide', 'scroll-edge-fade')
      expect(scrollArea).toHaveAttribute('data-fade-top', 'true')
      expect(scrollArea).toHaveAttribute('data-fade-bottom', 'true')
      expect(primaryNav.compareDocumentPosition(scrollArea) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

      // Adaptive thread card shows worktree branch badge when present and collapses when absent.
      const worktreeRow = screen.getByRole('button', { name: /Worktree thread/ })
      expect(within(worktreeRow).getByText('feat-polish')).toBeInTheDocument()
      const plainRow = screen.getByRole('button', { name: /Plain thread/ })
      expect(within(plainRow).queryByText('worktree')).not.toBeInTheDocument()

      // Bottom dock stays focused on Settings (not crowded with Scheduled or Plugins).
      const dock = screen.getByTestId('sidebar-settings-dock')
      expect(within(dock).getByRole('button', { name: 'Settings' })).toBeInTheDocument()
      expect(within(dock).queryByRole('button', { name: 'Scheduled' })).not.toBeInTheDocument()
      expect(within(dock).queryByRole('button', { name: 'Plugins' })).not.toBeInTheDocument()
    })

    it('keeps Scheduled, Plugins, and Phone connection in the top rail when collapsed and Settings in the bottom dock', () => {
      const previousHost = window.desktopHost
      window.desktopHost = { ...browserHost, kind: 'electron', isDesktop: true }
      useUIStore.setState({ sidebarOpen: false } as Partial<ReturnType<typeof useUIStore.getState>>)

      try {
        render(<Sidebar />)
        const primaryNav = screen.getByTestId('sidebar-primary-nav')
        expect(within(primaryNav).getByRole('button', { name: 'Scheduled' })).toBeInTheDocument()
        expect(within(primaryNav).getByRole('button', { name: 'Phone connection' })).toBeInTheDocument()
        expect(within(primaryNav).getByRole('button', { name: 'Plugins' })).toBeInTheDocument()

        const dock = screen.getByTestId('sidebar-settings-dock')
        expect(within(dock).getByRole('button', { name: 'Settings' })).toBeInTheDocument()
        expect(within(dock).queryByRole('button', { name: 'Scheduled' })).not.toBeInTheDocument()
        expect(within(dock).queryByRole('button', { name: 'Phone connection' })).not.toBeInTheDocument()
        expect(within(dock).queryByRole('button', { name: 'Plugins' })).not.toBeInTheDocument()
        expect(screen.getByTestId('sidebar-server-switcher-trigger')).toBeInTheDocument()
      } finally {
        window.desktopHost = previousHost
      }
    })

    it('shows the remote server environment switcher in desktop runtime while expanded', () => {
      const previousHost = window.desktopHost
      window.desktopHost = { ...browserHost, kind: 'electron', isDesktop: true }
      useUIStore.setState({ sidebarOpen: true } as Partial<ReturnType<typeof useUIStore.getState>>)

      try {
        render(<Sidebar />)
        expect(screen.getByTestId('sidebar-server-switcher-trigger')).toBeInTheDocument()
      } finally {
        window.desktopHost = previousHost
      }
    })

    it('clamps the session action menu inside the viewport when triggered near the bottom edge', () => {
      const menuWidth = 200
      const menuHeight = 210
      const previousInnerWidth = window.innerWidth
      const previousInnerHeight = window.innerHeight
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 900 })
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 600 })
      const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        if (this.getAttribute('role') === 'menu') {
          return { x: 0, y: 0, top: 0, left: 0, right: menuWidth, bottom: menuHeight, width: menuWidth, height: menuHeight, toJSON: () => ({}) } as DOMRect
        }
        return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) } as DOMRect
      })

      useSessionStore.setState({
        sessions: [
          makeSession('bottom-1', 'Bottom Session', '/workspace/alpha', new Date().toISOString()),
        ],
      })

      try {
        render(<Sidebar />)
        const moreButton = screen.getByRole('button', { name: 'tasks.moreActions' })
        vi.spyOn(moreButton, 'getBoundingClientRect').mockReturnValue({
          x: 220,
          y: 560,
          top: 560,
          left: 220,
          right: 244,
          bottom: 584,
          width: 24,
          height: 24,
          toJSON: () => ({}),
        } as DOMRect)

        fireEvent.click(moreButton)
        const menu = screen.getByRole('menu')
        const top = Number.parseFloat(menu.style.top)
        const left = Number.parseFloat(menu.style.left)
        expect(menu.parentElement).toBe(document.body)
        expect(menu.style.visibility).toBe('visible')
        expect(top).toBe(560 - 4 - menuHeight)
        expect(top).toBeGreaterThanOrEqual(8)
        expect(top + menuHeight).toBeLessThanOrEqual(600 - 8)
        expect(left).toBeGreaterThanOrEqual(8)
        expect(left + menuWidth).toBeLessThanOrEqual(900 - 8)
      } finally {
        measure.mockRestore()
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: previousInnerWidth })
        Object.defineProperty(window, 'innerHeight', { configurable: true, value: previousInnerHeight })
      }
    })

    it('does not reserve macOS traffic-light padding on Linux desktop runtimes', () => {
      const previousHost = window.desktopHost
      const previousPlatform = Object.getOwnPropertyDescriptor(window.navigator, 'platform')
      const previousUserAgent = Object.getOwnPropertyDescriptor(window.navigator, 'userAgent')
      window.desktopHost = { ...browserHost, kind: 'electron', isDesktop: true }

      try {
        Object.defineProperty(window.navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
        Object.defineProperty(window.navigator, 'userAgent', {
          configurable: true,
          value: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/128.0.0.0 Safari/537.36',
        })

        useUIStore.setState({ sidebarOpen: true } as Partial<ReturnType<typeof useUIStore.getState>>)
        const { rerender } = render(<Sidebar />)
        expect(screen.getByTestId('sidebar-title-region')).toHaveClass('pl-2.5')
        expect(screen.getByTestId('sidebar-title-region').style.paddingLeft).toBe('')

        act(() => {
          useUIStore.setState({ sidebarOpen: false } as Partial<ReturnType<typeof useUIStore.getState>>)
        })
        rerender(<Sidebar />)
        expect(screen.getByTestId('sidebar-title-region')).toHaveClass('pt-3')
        expect(screen.getByTestId('sidebar-title-region')).not.toHaveClass('pt-[52px]')

        // Contrast with macOS desktop, which reserves a zoom-compensated inset wide
        // enough to clear macOS 26+ traffic lights (x ≈ 16..76 DIPs) when expanded
        // and top inset when collapsed.
        Object.defineProperty(window.navigator, 'platform', { configurable: true, value: 'MacIntel' })
        Object.defineProperty(window.navigator, 'userAgent', {
          configurable: true,
          value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
        })
        act(() => {
          useUIStore.setState({ sidebarOpen: true } as Partial<ReturnType<typeof useUIStore.getState>>)
        })
        rerender(<Sidebar />)
        expect(screen.getByTestId('sidebar-title-region')).not.toHaveClass('pl-2.5')
        expect(screen.getByTestId('sidebar-title-region').style.paddingLeft).toBe('calc(88px / var(--app-zoom, 1))')

        act(() => {
          useUIStore.setState({ sidebarOpen: false } as Partial<ReturnType<typeof useUIStore.getState>>)
        })
        rerender(<Sidebar />)
        expect(screen.getByTestId('sidebar-title-region')).toHaveClass('pt-[52px]')
        expect(screen.getByTestId('sidebar-title-region').style.paddingLeft).toBe('')

        // Docked right on macOS: traffic lights sit over TabBar, so Sidebar drops
        // its top-left macOS inset and flips the toggle chevron direction.
        act(() => {
          useUIStore.setState({ sidebarOpen: true, sidebarPosition: 'right' } as Partial<ReturnType<typeof useUIStore.getState>>)
        })
        rerender(<Sidebar />)
        expect(screen.getByRole('complementary')).toHaveAttribute('data-position', 'right')
        expect(screen.getByTestId('sidebar-title-region').style.paddingLeft).toBe('')
        expect(screen.getByTestId('sidebar-title-region')).toHaveClass('pl-2')
        expect(screen.getByTestId('sidebar-collapse-button').querySelector('path')).toHaveAttribute('d', 'M5 3 9 7l-4 4')

        act(() => {
          useUIStore.setState({ sidebarOpen: false, sidebarPosition: 'right' } as Partial<ReturnType<typeof useUIStore.getState>>)
        })
        rerender(<Sidebar />)
        expect(screen.getByTestId('sidebar-title-region')).toHaveClass('pt-3')
        expect(screen.getByTestId('sidebar-title-region')).not.toHaveClass('pt-[52px]')
        expect(screen.getByTestId('sidebar-expand-button').querySelector('path')).toHaveAttribute('d', 'M9 3 5 7l4 4')

        // Docked right on Windows desktop: reserve room for top-right window controls
        // when expanded and drop the collapsed rail below the 52px titlebar strip.
        window.desktopHost = {
          ...browserHost,
          kind: 'electron',
          isDesktop: true,
          capabilities: { ...browserHost.capabilities, windowControls: true },
        }
        Object.defineProperty(window.navigator, 'platform', { configurable: true, value: 'Win32' })
        Object.defineProperty(window.navigator, 'userAgent', {
          configurable: true,
          value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        })
        act(() => {
          useUIStore.setState({ sidebarOpen: true, sidebarPosition: 'right' } as Partial<ReturnType<typeof useUIStore.getState>>)
        })
        rerender(<Sidebar />)
        expect(screen.getByTestId('sidebar-title-region').style.paddingRight).toBe('142px')

        act(() => {
          useUIStore.setState({ sidebarOpen: false, sidebarPosition: 'right' } as Partial<ReturnType<typeof useUIStore.getState>>)
        })
        rerender(<Sidebar />)
        expect(screen.getByTestId('sidebar-title-region')).toHaveClass('pt-[52px]')
      } finally {
        useUIStore.setState({ sidebarOpen: true, sidebarPosition: 'left' } as Partial<ReturnType<typeof useUIStore.getState>>)
        window.desktopHost = previousHost
        if (previousPlatform) {
          Object.defineProperty(window.navigator, 'platform', previousPlatform)
        } else {
          Reflect.deleteProperty(window.navigator, 'platform')
        }
        if (previousUserAgent) {
          Object.defineProperty(window.navigator, 'userAgent', previousUserAgent)
        } else {
          Reflect.deleteProperty(window.navigator, 'userAgent')
        }
      }
    })

    it('locates, expands, and reveals a project in the sidebar when selected from global search', async () => {
      const scrolledElements: Element[] = []
      const previousScrollIntoView = Element.prototype.scrollIntoView
      Element.prototype.scrollIntoView = function scrollIntoViewStub() {
        scrolledElements.push(this)
      }
      const at = new Date(Date.now() - 5 * 60_000).toISOString()

      useSessionStore.setState({
        sessions: [
          makeSession('s-alpha', 'Alpha thread', '/workspace/alpha-repo', at),
          makeSession('s-beta', 'Beta thread', '/workspace/beta-repo', at),
        ],
      })
      useUIStore.setState({ sidebarOpen: true, activeModal: null } as Partial<ReturnType<typeof useUIStore.getState>>)

      try {
        render(<Sidebar />)

        // Collapse beta-repo and switch to task view so locating must restore both.
        fireEvent.click(screen.getByRole('button', { name: 'Collapse beta-repo' }))
        expect(screen.queryByText('Beta thread')).not.toBeInTheDocument()
        fireEvent.click(screen.getByTestId('sidebar-task-view-toggle'))
        expect(screen.queryByTestId('sidebar-project-group-workspace-beta-repo')).not.toBeInTheDocument()

        // Open global search from the sidebar trigger and search by project name.
        fireEvent.click(screen.getByRole('button', { name: 'Search chats' }))
        const input = screen.getByPlaceholderText('Search projects and chats…')
        fireEvent.change(input, { target: { value: 'beta-repo' } })

        const projectOption = screen.getByRole('option', { name: /beta-repo/i })
        fireEvent.click(projectOption)

        // Modal closes, project view returns, beta-repo expands and scrolls/focuses its header button.
        expect(useUIStore.getState().activeModal).toBeNull()
        const betaGroup = await screen.findByTestId('sidebar-project-group-workspace-beta-repo')
        expect(within(betaGroup).getByText('Beta thread')).toBeInTheDocument()
        const betaHeader = within(betaGroup).getByRole('button', { name: 'Collapse beta-repo' })
        expect(scrolledElements).toContain(betaHeader)
        expect(betaHeader).toHaveFocus()
      } finally {
        Element.prototype.scrollIntoView = previousScrollIntoView
      }
    })

    it('merges task-view exit and hidden-project restore into a single sidebar preference write', async () => {
      const at = new Date(Date.now() - 5 * 60_000).toISOString()
      localStorage.setItem('cc-haha-sidebar-project-organization', 'time')
      localStorage.setItem('cc-haha-sidebar-hidden-projects', JSON.stringify(['/workspace/hidden-repo']))
      desktopUiPreferencesApiMock.updateSidebarPreferences.mockClear()

      useSessionStore.setState({
        sessions: [
          makeSession('s-visible', 'Visible thread', '/workspace/visible-repo', at),
          makeSession('s-hidden', 'Hidden thread', '/workspace/hidden-repo', at),
        ],
      })
      useUIStore.setState({ sidebarOpen: true, activeModal: null } as Partial<ReturnType<typeof useUIStore.getState>>)

      render(<Sidebar />)
      expect(screen.queryByTestId('sidebar-project-group-workspace-hidden-repo')).not.toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: 'Search chats' }))
      const input = screen.getByPlaceholderText('Search projects and chats…')
      fireEvent.change(input, { target: { value: 'hidden-repo' } })
      fireEvent.click(screen.getByRole('option', { name: /hidden-repo/i }))

      const hiddenGroup = await screen.findByTestId('sidebar-project-group-workspace-hidden-repo')
      expect(within(hiddenGroup).getByText('Hidden thread')).toBeInTheDocument()

      expect(desktopUiPreferencesApiMock.updateSidebarPreferences).toHaveBeenCalledTimes(1)
      expect(desktopUiPreferencesApiMock.updateSidebarPreferences).toHaveBeenCalledWith(
        expect.objectContaining({
          projectOrganization: 'recentProject',
          hiddenProjects: [],
        }),
      )
      expect(localStorage.getItem('cc-haha-sidebar-project-organization')).toBe('recentProject')
      expect(localStorage.getItem('cc-haha-sidebar-hidden-projects')).toBe('[]')
    })

    it('expands a collapsed sidebar when a project is selected from global search', async () => {
      const at = new Date(Date.now() - 5 * 60_000).toISOString()
      useSessionStore.setState({
        sessions: [makeSession('s-rail', 'Rail thread', '/workspace/rail-repo', at)],
      })
      useUIStore.setState({ sidebarOpen: false, activeModal: 'globalSearch' } as Partial<ReturnType<typeof useUIStore.getState>>)

      render(<Sidebar />)
      const input = screen.getByPlaceholderText('Search projects and chats…')
      fireEvent.change(input, { target: { value: 'rail-repo' } })
      fireEvent.click(screen.getByRole('option', { name: /rail-repo/i }))

      expect(useUIStore.getState().sidebarOpen).toBe(true)
      const railGroup = await screen.findByTestId('sidebar-project-group-workspace-rail-repo')
      expect(within(railGroup).getByText('Rail thread')).toBeInTheDocument()
    })

    it('portals project context, header, and organize submenus to document.body outside the sidebar aside', async () => {
      const at = new Date(Date.now() - 5 * 60_000).toISOString()
      useSessionStore.setState({
        sessions: [makeSession('s-portal', 'Portal thread', '/workspace/portal-repo', at)],
      })
      useUIStore.setState({ sidebarOpen: true } as Partial<ReturnType<typeof useUIStore.getState>>)

      const { container } = render(<Sidebar />)
      const aside = container.querySelector('aside.sidebar-panel')!
      expect(aside).toBeInTheDocument()
      expect(aside).not.toHaveClass('v6c-sidebar-glass')

      // Project header menu + Organize submenu must render outside <aside> so
      // .sidebar-shell overflow:hidden never clips the right-aligned submenu.
      fireEvent.click(screen.getByRole('button', { name: 'Project menu' }))
      const headerMenu = screen.getByRole('menu')
      expect(aside).not.toContainElement(headerMenu)
      expect(document.body).toContainElement(headerMenu)

      fireEvent.click(within(headerMenu).getByRole('menuitem', { name: 'Organize sidebar' }))
      const menus = screen.getAllByRole('menu')
      expect(menus).toHaveLength(2)
      for (const menu of menus) {
        expect(aside).not.toContainElement(menu)
        expect(document.body).toContainElement(menu)
      }

      // Close header menus before opening the project context menu.
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()

      // Project context menu must also portal to document.body.
      const actionsBtn = screen.getByRole('button', { name: 'Project actions for portal-repo' })
      fireEvent.click(actionsBtn)
      const contextMenu = screen.getByRole('menu')
      expect(aside).not.toContainElement(contextMenu)
      expect(document.body).toContainElement(contextMenu)
    })

    it('opens the project header submenu to the left when there is no room on the right edge', () => {
      const at = new Date(Date.now() - 5 * 60_000).toISOString()
      useSessionStore.setState({
        sessions: [makeSession('s-right-sub', 'Right Submenu', '/workspace/right-repo', at)],
      })
      useUIStore.setState({ sidebarOpen: true, sidebarPosition: 'right' } as Partial<ReturnType<typeof useUIStore.getState>>)
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 })

      try {
        render(<Sidebar />)
        fireEvent.click(screen.getByRole('button', { name: 'Project menu' }))
        const headerMenu = screen.getByRole('menu')
        const organizeItem = within(headerMenu).getByRole('menuitem', { name: 'Organize sidebar' })
        vi.spyOn(organizeItem, 'getBoundingClientRect').mockReturnValue({
          left: 920,
          right: 1180,
          top: 120,
          bottom: 152,
          width: 260,
          height: 32,
          x: 920,
          y: 120,
          toJSON: () => ({}),
        })

        fireEvent.click(organizeItem)
        const menus = screen.getAllByRole('menu')
        expect(menus).toHaveLength(2)
        // Submenu width is 260, so rect.left (920) - 260 - 8 = 652px instead of overlapping on the right.
        expect(menus[1]).toHaveStyle({ left: '652px' })
      } finally {
        useUIStore.setState({ sidebarPosition: 'left' } as Partial<ReturnType<typeof useUIStore.getState>>)
      }
    })

    it('keeps symmetric padding and primary text color on a highlighted project row without a left accent bar', async () => {
      const at = new Date(Date.now() - 5 * 60_000).toISOString()
      useSessionStore.setState({
        sessions: [
          makeSession('s-alpha', 'Alpha thread', '/workspace/alpha-repo', at),
          makeSession('s-beta', 'Beta thread', '/workspace/beta-repo', at),
        ],
      })
      useUIStore.setState({
        sidebarOpen: true,
        activeModal: 'globalSearch',
      } as Partial<ReturnType<typeof useUIStore.getState>>)
      useTabStore.setState({ tabs: [], activeTabId: null })

      render(<Sidebar />)

      const input = screen.getByPlaceholderText('Search projects and chats…')
      fireEvent.change(input, { target: { value: 'alpha-repo' } })
      fireEvent.click(screen.getByRole('option', { name: /alpha-repo/i }))

      const alphaHeader = await screen.findByRole('button', { name: 'Collapse alpha-repo' })
      expect(alphaHeader).toHaveClass('v6c-raised', 'px-2', 'text-[var(--color-text-primary)]')
      expect(alphaHeader).not.toHaveClass('v6c-active-bar', 'pl-3')
      expect(within(alphaHeader).getByText('alpha-repo')).toHaveClass('text-[var(--color-text-primary)]')
      expect(within(alphaHeader).getByText('alpha-repo')).not.toHaveClass('text-[var(--color-text-secondary)]')

      const betaHeader = screen.getByRole('button', { name: 'Collapse beta-repo' })
      expect(betaHeader).toHaveClass('px-2')
      expect(betaHeader).not.toHaveClass('v6c-raised', 'v6c-active-bar')
      expect(within(betaHeader).getByText('beta-repo')).toHaveClass('text-[var(--color-text-secondary)]')
    })
  })

  describe('conversation pinning', () => {
    it('pins and unpins sessions via right-click and hover menu, keeping stable order and unique session rows', async () => {
      const older = new Date(Date.now() - 4 * 60 * 60_000).toISOString()
      const middle = new Date(Date.now() - 2 * 60 * 60_000).toISOString()
      const newest = new Date(Date.now() - 5 * 60_000).toISOString()
      useSessionStore.setState({
        sessions: [
          makeSession('alpha-new', 'Alpha Newest', '/workspace/alpha', newest),
          makeSession('alpha-old', 'Alpha Older', '/workspace/alpha', older),
          makeSession('beta-only', 'Beta Only', '/workspace/beta', middle),
        ],
      })

      const { container } = render(<Sidebar />)
      expect(screen.queryByTestId('sidebar-pinned-sessions-section')).not.toBeInTheDocument()

      // Pin via right-click context menu.
      fireEvent.contextMenu(screen.getByRole('button', { name: /Alpha Older/ }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Pin conversation' }))

      const pinnedSection = screen.getByTestId('sidebar-pinned-sessions-section')
      expect(within(pinnedSection).getByText('Alpha Older')).toBeInTheDocument()
      expect(within(pinnedSection).getByTestId('sidebar-pinned-badge')).toBeInTheDocument()
      expect(within(pinnedSection).getByTestId('sidebar-pinned-sessions-count')).toHaveTextContent('1')
      // Pinned section renders above project groups and deduplicates rows.
      const scrollArea = screen.getByTestId('sidebar-session-scroll-area')
      const sections = [...scrollArea.querySelectorAll('section')]
      expect(sections[0]).toBe(pinnedSection)
      expect(container.querySelectorAll('[data-sidebar-session-id="alpha-old"]')).toHaveLength(1)

      // Pin Beta Only via the hover `…` quick-action button; newly pinned session prepends.
      const betaRow = container.querySelector('[data-sidebar-session-id="beta-only"]') as HTMLElement
      fireEvent.click(within(betaRow).getByRole('button', { name: 'tasks.moreActions' }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Pin conversation' }))

      const pinnedIds = [...pinnedSection.querySelectorAll<HTMLElement>('[data-sidebar-session-id]')]
        .map((node) => node.dataset.sidebarSessionId)
      expect(pinnedIds).toEqual(['beta-only', 'alpha-old'])
      expect(container.querySelectorAll('[data-sidebar-session-id="beta-only"]')).toHaveLength(1)
      // Beta's only session is pinned, yet the Beta project group stays intact and is not marked all-archived.
      const betaProjectGroup = screen.getByTestId('sidebar-project-group-workspace-beta')
      expect(betaProjectGroup).toBeInTheDocument()
      expect(within(betaProjectGroup).queryByText('sidebar.projectAllArchived')).not.toBeInTheDocument()

      expect(JSON.parse(window.localStorage.getItem(SESSION_PINNED_STORAGE_KEY) ?? '[]')).toEqual([
        'beta-only',
        'alpha-old',
      ])
      await waitFor(() => {
        expect(sessionsApiMock.setPinned).toHaveBeenNthCalledWith(1, 'alpha-old', true, undefined)
        expect(sessionsApiMock.setPinned).toHaveBeenNthCalledWith(2, 'beta-only', true, undefined)
      })

      // Unpin Beta Only via context menu on the pinned card.
      fireEvent.contextMenu(within(pinnedSection).getByRole('button', { name: /Beta Only/ }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Unpin conversation' }))

      expect(within(pinnedSection).queryByText('Beta Only')).not.toBeInTheDocument()
      expect(within(betaProjectGroup).getByText('Beta Only')).toBeInTheDocument()
      await waitFor(() => {
        expect(sessionsApiMock.setPinned).toHaveBeenNthCalledWith(3, 'beta-only', false, undefined)
      })
      expect(JSON.parse(window.localStorage.getItem(SESSION_PINNED_STORAGE_KEY) ?? '[]')).toEqual(['alpha-old'])
    })

    it('renders pinned sessions in the top pinned group in task view without duplicating them', () => {
      window.localStorage.setItem(SESSION_PINNED_STORAGE_KEY, JSON.stringify(['s-old', 's-new']))
      window.localStorage.setItem(PROJECT_ORGANIZATION_STORAGE_KEY, 'time')
      const now = new Date().toISOString()
      const old = new Date(Date.now() - 40 * 24 * 60 * 60_000).toISOString()
      useSessionStore.setState({
        sessions: [
          makeSession('s-new', 'New Pinned', '/workspace/alpha', now),
          makeSession('s-old', 'Old Pinned', '/workspace/beta', old),
          makeSession('s-today', 'Regular Today', '/workspace/alpha', now),
        ],
      })

      const { container } = render(<Sidebar />)
      const taskList = screen.getByTestId('sidebar-task-list')
      const pinnedGroup = within(taskList).getByTestId('sidebar-task-group-pinned')
      const groups = [...taskList.querySelectorAll('section')]
      expect(groups[0]).toBe(pinnedGroup)

      const pinnedIds = [...pinnedGroup.querySelectorAll<HTMLElement>('[data-sidebar-session-id]')]
        .map((node) => node.dataset.sidebarSessionId)
      expect(pinnedIds).toEqual(['s-old', 's-new'])
      expect(container.querySelectorAll('[data-sidebar-session-id="s-old"]')).toHaveLength(1)
      expect(container.querySelectorAll('[data-sidebar-session-id="s-new"]')).toHaveLength(1)
      expect(within(pinnedGroup).getAllByTestId('sidebar-pinned-badge')).toHaveLength(2)
    })

    it('respects hidden projects, hydrates server pinnedSessions, and ignores corrupt localStorage cache', async () => {
      window.localStorage.setItem(SESSION_PINNED_STORAGE_KEY, '{corrupt json')
      const now = new Date().toISOString()
      useSessionStore.setState({
        sessions: [
          makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', now),
          makeSession('beta-1', 'Beta Session', '/workspace/beta', now),
        ],
      })

      const preferencesRequest = Promise.resolve(makeDesktopUiPreferencesResponse({
        sidebar: {
          projectOrder: [],
          pinnedProjects: [],
          pinnedSessions: ['beta-1', 'alpha-1'],
          hiddenProjects: ['/workspace/beta'],
          projectOrganization: 'recentProject',
          projectSortBy: 'updatedAt',
        },
      }))

      render(<Sidebar desktopUiPreferencesRequest={preferencesRequest} />)

      await waitFor(() => {
        const pinnedSection = screen.getByTestId('sidebar-pinned-sessions-section')
        expect(within(pinnedSection).getByText('Alpha Session')).toBeInTheDocument()
        expect(within(pinnedSection).queryByText('Beta Session')).not.toBeInTheDocument()
      })
      expect(JSON.parse(window.localStorage.getItem(SESSION_PINNED_STORAGE_KEY) ?? '[]')).toEqual([
        'beta-1',
        'alpha-1',
      ])

      // Restoring hidden projects reveals the previously hidden pinned session in its original pin order.
      fireEvent.click(screen.getByRole('button', { name: 'Project menu' }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Restore hidden projects (1)' }))
      fireEvent.click(screen.getByRole('button', { name: 'Restore to Sidebar /workspace/beta' }))
      await waitFor(() => {
        const pinnedSection = screen.getByTestId('sidebar-pinned-sessions-section')
        const ids = [...pinnedSection.querySelectorAll<HTMLElement>('[data-sidebar-session-id]')]
          .map((node) => node.dataset.sidebarSessionId)
        expect(ids).toEqual(['beta-1', 'alpha-1'])
      })
    })

    it('hides archived pinned sessions and prunes single or batch deleted session IDs from pinnedSessions', async () => {
      window.localStorage.setItem(SESSION_PINNED_STORAGE_KEY, JSON.stringify(['s-1', 's-2', 's-3']))
      deleteSession.mockResolvedValue(undefined)
      deleteSessions.mockResolvedValue({ ok: true, successes: ['s-2'], failures: [] })
      const now = new Date().toISOString()
      useSessionStore.setState({
        sessions: [
          makeSession('s-1', 'Pinned One', '/workspace/alpha', now),
          makeSession('s-2', 'Pinned Two', '/workspace/alpha', now),
          { ...makeSession('s-3', 'Archived Pin', '/workspace/alpha', now), archived: true },
        ],
      })

      render(<Sidebar />)
      const pinnedSection = screen.getByTestId('sidebar-pinned-sessions-section')
      expect(within(pinnedSection).getByText('Pinned One')).toBeInTheDocument()
      expect(within(pinnedSection).getByText('Pinned Two')).toBeInTheDocument()
      expect(within(pinnedSection).queryByText('Archived Pin')).not.toBeInTheDocument()

      // Single delete prunes s-1 from pinnedSessions.
      fireEvent.contextMenu(within(pinnedSection).getByRole('button', { name: /Pinned One/ }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }))

      await waitFor(() => expect(deleteSession).toHaveBeenCalledWith('s-1'))
      await waitFor(() => {
        expect(useSessionStore.getState().pinnedSessionIds).toEqual(['s-2', 's-3'])
      })
      expect(JSON.parse(window.localStorage.getItem(SESSION_PINNED_STORAGE_KEY) ?? '[]')).toEqual(['s-2', 's-3'])

      // Batch delete prunes s-2 from pinnedSessions.
      fireEvent.click(screen.getByRole('button', { name: 'Batch manage' }))
      fireEvent.click(within(screen.getByTestId('sidebar-pinned-sessions-section')).getByRole('button', { name: /Pinned Two/ }))
      fireEvent.click(screen.getByRole('button', { name: 'Delete selected (1)' }))
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }))

      await waitFor(() => expect(deleteSessions).toHaveBeenCalledWith(['s-2']))
      await waitFor(() => {
        expect(useSessionStore.getState().pinnedSessionIds).toEqual(['s-3'])
      })
      expect(JSON.parse(window.localStorage.getItem(SESSION_PINNED_STORAGE_KEY) ?? '[]')).toEqual(['s-3'])
    })

    it('loads unloaded history when clicking Expand display with partial pinned rows (hiddenCount === 0)', async () => {
      const base = new Date('2026-05-15T10:00:00.000Z').getTime()
      const recentSix = Array.from({ length: 6 }, (_, index) => (
        makeSession(`alpha-${index + 1}`, `Alpha ${index + 1}`, '/workspace/alpha', new Date(base - index * 1000).toISOString())
      ))
      const older = makeSession('alpha-7', 'Alpha 7 Unloaded', '/workspace/alpha', '2026-05-01T10:00:00.000Z')
      window.localStorage.setItem(SESSION_PINNED_STORAGE_KEY, JSON.stringify(['alpha-1', 'alpha-2']))
      useSessionStore.setState({
        sessions: recentSix,
        recentSessionIds: new Set(recentSix.map((s) => s.id)),
        projectSessionTotals: { '/workspace/alpha': 10 },
      })
      sessionsApiMock.listProjectHistory.mockResolvedValue({ sessions: [older], nextCursor: null })

      render(<Sidebar />)

      // 2 rows are pinned and 4 unpinned rows are already visible (hiddenCount === 0),
      // while 4 older sessions remain unloaded on the server.
      const alphaGroup = screen.getByTestId('sidebar-project-group-workspace-alpha')
      fireEvent.click(within(alphaGroup).getByRole('button', { name: 'Expand display' }))

      await waitFor(() => {
        expect(sessionsApiMock.listProjectHistory).toHaveBeenCalledWith(
          expect.objectContaining({ projectRoot: '/workspace/alpha', limit: 50 }),
          expect.objectContaining({ signal: expect.any(AbortSignal) }),
        )
      })
      expect(await within(alphaGroup).findByText('Alpha 7 Unloaded')).toBeInTheDocument()
    })

    it('loads unloaded history when clicking Expand display after pinning all six preview rows in a project', async () => {
      const base = new Date('2026-05-15T10:00:00.000Z').getTime()
      const recentSix = Array.from({ length: 6 }, (_, index) => (
        makeSession(`alpha-${index + 1}`, `Alpha ${index + 1}`, '/workspace/alpha', new Date(base - index * 1000).toISOString())
      ))
      const older = makeSession('alpha-7', 'Alpha 7 Unloaded', '/workspace/alpha', '2026-05-01T10:00:00.000Z')
      window.localStorage.setItem(SESSION_PINNED_STORAGE_KEY, JSON.stringify(recentSix.map((s) => s.id)))
      useSessionStore.setState({
        sessions: recentSix,
        recentSessionIds: new Set(recentSix.map((s) => s.id)),
        projectSessionTotals: { '/workspace/alpha': 10 },
      })
      sessionsApiMock.listProjectHistory.mockResolvedValue({ sessions: [older], nextCursor: null })

      render(<Sidebar />)

      // All 6 preview rows are pinned, so the project group currently has 0 visible rows,
      // yet 4 sessions remain unloaded on the server.
      const alphaGroup = screen.getByTestId('sidebar-project-group-workspace-alpha')
      const expandButton = within(alphaGroup).getByRole('button', { name: 'Expand display' })
      fireEvent.click(expandButton)

      await waitFor(() => {
        expect(sessionsApiMock.listProjectHistory).toHaveBeenCalledWith(
          expect.objectContaining({ projectRoot: '/workspace/alpha', limit: 50 }),
          expect.objectContaining({ signal: expect.any(AbortSignal) }),
        )
      })
      expect(await within(alphaGroup).findByText('Alpha 7 Unloaded')).toBeInTheDocument()
    })

    it('retains a freshly pinned older history session across Collapse display, project collapse, and Task View switch', async () => {
      const recent = Array.from({ length: 14 }, (_, index) => (
        makeSession(`alpha-${index}`, `Alpha ${index}`, '/workspace/alpha', '2026-05-15T10:00:00.000Z')
      ))
      const older = makeSession('alpha-old', 'Older History Session', '/workspace/alpha', '2020-01-01T00:00:00.000Z')
      useSessionStore.setState({
        sessions: recent,
        recentSessionIds: new Set(recent.map((s) => s.id)),
      })
      sessionsApiMock.listProjectHistory.mockResolvedValue({ sessions: [older], nextCursor: null })

      render(<Sidebar />)
      fireEvent.click(screen.getByRole('button', { name: 'Expand display' }))
      const scroller = screen.getByTestId('sidebar-project-session-list-workspace-alpha')
      const outer = screen.getByTestId('sidebar-session-scroll-area')
      outer.getBoundingClientRect = () => ({ top: 0, bottom: 900 } as DOMRect)
      scroller.getBoundingClientRect = () => ({ top: 100, bottom: 520 } as DOMRect)
      Object.defineProperties(scroller, {
        clientHeight: { configurable: true, value: 420 },
        scrollHeight: { configurable: true, value: 900 },
      })
      fireEvent.scroll(scroller, { target: { scrollTop: 480 } })
      expect(await within(scroller).findByText('Older History Session')).toBeInTheDocument()

      // Pin the older history session, then collapse display and switch to Task View.
      fireEvent.contextMenu(within(scroller).getByRole('button', { name: /Older History Session/ }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Pin conversation' }))
      await waitFor(() => expect(sessionsApiMock.setPinned).toHaveBeenCalledWith('alpha-old', true, undefined))
      expect(within(screen.getByTestId('sidebar-pinned-sessions-section')).getByText('Older History Session')).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: 'Collapse display' }))
      expect(within(screen.getByTestId('sidebar-pinned-sessions-section')).getByText('Older History Session')).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: 'Collapse alpha' }))
      expect(within(screen.getByTestId('sidebar-pinned-sessions-section')).getByText('Older History Session')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('sidebar-task-view-toggle'))
      expect(within(screen.getByTestId('sidebar-task-group-pinned')).getByText('Older History Session')).toBeInTheDocument()
    })

    it('keeps Collapse display available after pinning drops an expanded project below the 6-item threshold', () => {
      const base = new Date('2026-05-15T10:00:00.000Z').getTime()
      useSessionStore.setState({
        sessions: Array.from({ length: 8 }, (_, index) => (
          makeSession(`alpha-${index + 1}`, `Alpha ${index + 1}`, '/workspace/alpha', new Date(base - index * 1000).toISOString())
        )),
      })

      render(<Sidebar />)
      const alphaGroup = screen.getByTestId('sidebar-project-group-workspace-alpha')
      fireEvent.click(within(alphaGroup).getByRole('button', { name: 'Expand display' }))
      expect(within(alphaGroup).getByRole('button', { name: 'Collapse display' })).toBeInTheDocument()

      act(() => {
        useSessionStore.getState().setPinnedSessionIds(['alpha-1', 'alpha-2', 'alpha-3'])
      })

      // 5 unpinned rows remain in the expanded project; Collapse display stays available to exit expansion.
      const collapseButton = within(alphaGroup).getByRole('button', { name: 'Collapse display' })
      expect(collapseButton).toHaveAttribute('aria-expanded', 'true')
      fireEvent.click(collapseButton)
      expect(within(alphaGroup).queryByRole('button', { name: 'Collapse display' })).not.toBeInTheDocument()
      expect(within(alphaGroup).queryByRole('button', { name: 'Expand display' })).not.toBeInTheDocument()
    })

    it('sends field-scoped sidebar preference patches, omits pinnedSessions from legacy backfill, uses atomic pin endpoint, and rolls back on failure', async () => {
      window.localStorage.setItem(SESSION_PINNED_STORAGE_KEY, JSON.stringify(['alpha-1']))
      window.localStorage.setItem(PROJECT_ORDER_STORAGE_KEY, JSON.stringify(['/workspace/beta', '/workspace/alpha']))
      const now = new Date().toISOString()
      useSessionStore.setState({
        sessions: [
          makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', now),
          makeSession('beta-1', 'Beta Session', '/workspace/beta', now),
        ],
      })

      const missingServerRequest = Promise.resolve({
        ...makeDesktopUiPreferencesResponse(),
        exists: false,
      })
      render(<Sidebar desktopUiPreferencesRequest={missingServerRequest} />)

      // Legacy !response.exists backfill uploads only project-level preferences, omitting pinnedSessions.
      await waitFor(() => expect(desktopUiPreferencesApiMock.updateSidebarPreferences).toHaveBeenCalledTimes(1))
      const backfillPatch = desktopUiPreferencesApiMock.updateSidebarPreferences.mock.calls[0]![0] as Record<string, unknown>
      expect(backfillPatch).not.toHaveProperty('pinnedSessions')
      expect(backfillPatch.projectOrder).toEqual(['/workspace/beta', '/workspace/alpha'])
      desktopUiPreferencesApiMock.updateSidebarPreferences.mockClear()

      // Changing sort order sends only project-level fields (omitting pinnedSessions).
      fireEvent.click(screen.getByRole('button', { name: 'Project menu' }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Sort condition' }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Created time' }))

      await waitFor(() => expect(desktopUiPreferencesApiMock.updateSidebarPreferences).toHaveBeenCalledTimes(1))
      const projectPatch = desktopUiPreferencesApiMock.updateSidebarPreferences.mock.calls[0]![0] as Record<string, unknown>
      expect(projectPatch).not.toHaveProperty('pinnedSessions')
      expect(projectPatch.projectSortBy).toBe('createdAt')

      // Pinning a session uses atomic PATCH /api/sessions/:id/pin and does not overwrite desktop preferences.
      fireEvent.contextMenu(screen.getByRole('button', { name: /Beta Session/ }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Pin conversation' }))
      await waitFor(() => expect(sessionsApiMock.setPinned).toHaveBeenCalledWith('beta-1', true, undefined))
      expect(desktopUiPreferencesApiMock.updateSidebarPreferences).toHaveBeenCalledTimes(1)

      // Failed pin mutation rolls back UI/localStorage and shows an error toast.
      sessionsApiMock.setPinned.mockRejectedValueOnce(new Error('network error'))
      fireEvent.contextMenu(within(screen.getByTestId('sidebar-pinned-sessions-section')).getByRole('button', { name: /Beta Session/ }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Unpin conversation' }))
      await waitFor(() => {
        expect(addToast).toHaveBeenCalledWith({
          type: 'error',
          message: 'Could not update pinned conversations.',
        })
      })
      expect(useSessionStore.getState().pinnedSessionIds).toEqual(['beta-1', 'alpha-1'])
      expect(within(screen.getByTestId('sidebar-pinned-sessions-section')).getByText('Beta Session')).toBeInTheDocument()
    })

    it('keeps hydrating hiddenProjects and projectOrder when a session is pinned before desktopUiPreferencesRequest resolves', async () => {
      let resolvePreferences!: (value: DesktopUiPreferencesResponse) => void
      const pendingPreferences = new Promise<DesktopUiPreferencesResponse>((resolve) => {
        resolvePreferences = resolve
      })
      const onDesktopUiPreferencesConsumed = vi.fn()
      const now = new Date().toISOString()
      useSessionStore.setState({
        sessions: [
          makeSession('alpha-1', 'Alpha Session', '/workspace/alpha', now),
          makeSession('beta-1', 'Beta Session', '/workspace/beta', now),
        ],
      })

      render(
        <Sidebar
          desktopUiPreferencesRequest={pendingPreferences}
          onDesktopUiPreferencesConsumed={onDesktopUiPreferencesConsumed}
        />,
      )

      // Toggle a pin while GET /api/desktop-ui/preferences is still pending.
      fireEvent.contextMenu(screen.getByRole('button', { name: /Alpha Session/ }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Pin conversation' }))
      await waitFor(() => expect(sessionsApiMock.setPinned).toHaveBeenCalledWith('alpha-1', true, undefined))
      expect(onDesktopUiPreferencesConsumed).not.toHaveBeenCalled()

      // Resolve preferences with beta hidden and an existing server pin; hiddenProjects still hydrates
      // while the newly pinned alpha-1 stays pinned.
      await act(async () => {
        resolvePreferences(makeDesktopUiPreferencesResponse({
          sidebar: {
            projectOrder: ['/workspace/alpha'],
            pinnedProjects: [],
            pinnedSessions: [],
            hiddenProjects: ['/workspace/beta'],
            projectOrganization: 'recentProject',
            projectSortBy: 'updatedAt',
          },
        }))
        await Promise.resolve()
      })

      await waitFor(() => {
        expect(screen.queryByTestId('sidebar-project-group-workspace-beta')).not.toBeInTheDocument()
        expect(onDesktopUiPreferencesConsumed).toHaveBeenCalledWith(pendingPreferences)
      })
      expect(within(screen.getByTestId('sidebar-pinned-sessions-section')).getByText('Alpha Session')).toBeInTheDocument()
    })

    it('slices Shift+Click batch selection in visual rendered order and labels pinned inline rename input', () => {
      window.localStorage.setItem(SESSION_PINNED_STORAGE_KEY, JSON.stringify(['old-pin', 'new-pin']))
      window.localStorage.setItem(PROJECT_HIDDEN_STORAGE_KEY, JSON.stringify(['/workspace/hidden']))
      useSessionStore.setState({
        sessions: [
          makeSession('new-pin', 'New Pin', '/workspace/alpha', '2026-05-15T10:00:00.000Z'),
          makeSession('hidden-mid', 'Hidden Middle', '/workspace/hidden', '2026-03-01T10:00:00.000Z'),
          makeSession('unpinned-mid', 'Unpinned Middle', '/workspace/alpha', '2026-02-01T10:00:00.000Z'),
          makeSession('old-pin', 'Old Pin', '/workspace/alpha', '2025-01-01T10:00:00.000Z'),
        ],
      })

      render(<Sidebar />)

      // Verify accessible label on pinned-section inline rename input.
      const pinnedSection = screen.getByTestId('sidebar-pinned-sessions-section')
      fireEvent.contextMenu(within(pinnedSection).getByRole('button', { name: /Old Pin/ }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
      const renameInput = within(pinnedSection).getByRole('textbox', { name: 'Rename' })
      expect(renameInput).toBeInTheDocument()
      fireEvent.keyDown(renameInput, { key: 'Escape' })

      // Shift+Click between adjacent pinned sessions selects ONLY those two rows, never intermediate unpinned/hidden rows.
      fireEvent.click(screen.getByRole('button', { name: 'Batch manage' }))
      fireEvent.click(within(pinnedSection).getByRole('button', { name: /Old Pin/ }))
      fireEvent.click(within(pinnedSection).getByRole('button', { name: /New Pin/ }), { shiftKey: true })

      expect([...useSessionStore.getState().selectedSessionIds].sort()).toEqual(['new-pin', 'old-pin'])
    })

    it('appends Fix CI prompt without wiping existing draft and cancels pending hover popover on scroll', async () => {
      const targetSession = makeSession('ci-sess', 'Fix CI task', '/workspace/alpha', '2026-05-15T10:00:00.000Z')
      useSessionStore.setState({ sessions: [targetSession] })
      useGitPrStatusStore.setState({
        statusesBySessionId: {
          'ci-sess': {
            sessionId: 'ci-sess',
            workDir: '/workspace/alpha',
            isGitRepo: true,
            branch: 'fix/ci-fail',
            defaultBranch: 'main',
            isDefaultBranch: false,
            isDetachedHead: false,
            headSha: 'abc123',
            dirtyFiles: 0,
            ahead: 0,
            behind: 0,
            mergedLocally: false,
            repoFullName: 'NanmiCoder/cc-haha',
            state: 'pr_ci_failed',
            pr: {
              number: 430,
              url: 'https://github.com/NanmiCoder/cc-haha/pull/430',
              title: 'fix: ci',
              state: 'open',
              isDraft: false,
              baseBranch: 'main',
              headBranch: 'fix/ci-fail',
              headSha: 'abc123',
              mergeable: 'MERGEABLE',
              mergeStateStatus: 'UNSTABLE',
              reviewDecision: 'APPROVED',
              canMerge: false,
              ciStatus: 'failing',
              checks: [
                { name: 'check:desktop', status: 'failing', detailsUrl: 'https://github.com/NanmiCoder/cc-haha/runs/1', workflow: 'CI' },
              ],
              checksSummary: { total: 1, passed: 0, failed: 1, pending: 0, failedNames: ['check:desktop'] },
              mergedAt: null,
            },
            updatedAt: 1_000,
            ghAvailable: true,
          },
        },
      })

      const prefillSpy = vi.spyOn(useChatStore.getState(), 'queueComposerPrefill')
      try {
        render(<Sidebar />)

        // 1. Opening via keyboard/touch details trigger and clicking Fix CI must pass mode: 'append'.
        const detailsTrigger = screen.getByTestId('sidebar-git-pr-details-trigger')
        fireEvent.click(detailsTrigger)
        const popover = screen.getByTestId('sidebar-git-pr-popover')
        fireEvent.click(within(popover).getByRole('button', { name: 'sidebar.gitPr.fixCiAction' }))

        expect(prefillSpy).toHaveBeenCalledWith(
          'ci-sess',
          expect.objectContaining({ mode: 'append', text: expect.any(String) }),
          { restoreMissingSession: true },
        )
        expect(screen.queryByTestId('sidebar-git-pr-popover')).not.toBeInTheDocument()

        // 2. Hovering the pill then scrolling within the 220ms hover delay cancels the pending popover.
        vi.useFakeTimers()
        try {
          fireEvent.mouseEnter(screen.getByTestId('sidebar-git-pr-pill'))
          fireEvent.scroll(screen.getByTestId('sidebar-session-scroll-area'))
          act(() => {
            vi.advanceTimersByTime(300)
          })
          expect(screen.queryByTestId('sidebar-git-pr-popover')).not.toBeInTheDocument()
        } finally {
          vi.useRealTimers()
        }
      } finally {
        prefillSpy.mockRestore()
        useGitPrStatusStore.getState().clearStatuses()
      }
    })

    it('shows worktree badge and forwards worktree details to the Git/PR popover for clean worktree sessions', () => {
      const worktreeDir = '/workspace/alpha/.claude/worktrees/desktop-main-65a5d856'
      const worktreeSession = {
        ...makeSession('wt-clean', 'Clean worktree task', '/workspace/alpha', '2026-05-15T10:00:00.000Z'),
        workDir: worktreeDir,
      }
      useSessionStore.setState({ sessions: [worktreeSession] })
      useGitPrStatusStore.setState({
        statusesBySessionId: {
          'wt-clean': {
            sessionId: 'wt-clean',
            workDir: worktreeDir,
            isGitRepo: true,
            branch: 'main',
            defaultBranch: 'main',
            isDefaultBranch: true,
            isDetachedHead: false,
            headSha: 'abc123',
            dirtyFiles: 0,
            ahead: 0,
            behind: 0,
            mergedLocally: false,
            repoFullName: 'NanmiCoder/cc-haha',
            state: 'default_clean',
            pr: null,
            updatedAt: 1_000,
            ghAvailable: true,
          },
        },
      })

      try {
        render(<Sidebar />)
        expect(screen.getByTestId('sidebar-worktree-badge')).toHaveTextContent('worktree')
        expect(screen.getByTestId('sidebar-git-pr-pill')).toHaveTextContent('main')

        fireEvent.click(screen.getByTestId('sidebar-git-pr-details-trigger'))
        const popover = screen.getByTestId('sidebar-git-pr-popover')
        const worktreeRow = within(popover).getByTestId('sidebar-git-pr-popover-worktree')
        expect(worktreeRow).toHaveTextContent('worktree')
        expect(worktreeRow).toHaveTextContent('desktop-main-65a5d856')
      } finally {
        useGitPrStatusStore.getState().clearStatuses()
      }
    })

    it('hoists shared main-workspace PR/CI status once beneath the project header and keeps worktree pills on their rows', () => {
      const worktreeDir = '/workspace/alpha/.claude/worktrees/desktop-main-abc'
      const sMainNewest = makeSession('main-1', 'Release v0.9.5', '/workspace/alpha', '2026-05-15T12:00:00.000Z')
      const sMainOlder = makeSession('main-2', 'Computer Use window', '/workspace/alpha', '2026-05-15T11:00:00.000Z')
      const sMainOldest = makeSession('main-3', 'ADB build task', '/workspace/alpha', '2026-05-15T10:00:00.000Z')
      const sWorktree = {
        ...makeSession('wt-1', 'Worktree task', '/workspace/alpha', '2026-05-15T09:00:00.000Z'),
        workDir: worktreeDir,
      }

      const makeMainPrStatus = (sessionId: string, passed: number, updatedAt: number) => ({
        sessionId,
        workDir: '/workspace/alpha',
        isGitRepo: true,
        branch: 'release/v0.9.5',
        defaultBranch: 'main',
        isDefaultBranch: false,
        isDetachedHead: false,
        headSha: 'abc123',
        dirtyFiles: 0,
        ahead: 0,
        behind: 0,
        mergedLocally: false,
        repoFullName: 'NanmiCoder/cc-haha',
        state: 'pr_open_pending' as const,
        pr: {
          number: 2166,
          url: 'https://github.com/NanmiCoder/cc-haha/pull/2166',
          title: 'release: v0.9.5',
          state: 'open' as const,
          isDraft: false,
          baseBranch: 'main',
          headBranch: 'release/v0.9.5',
          headSha: 'abc123',
          mergeable: 'MERGEABLE' as const,
          mergeStateStatus: 'BLOCKED',
          reviewDecision: null,
          canMerge: false,
          ciStatus: 'pending' as const,
          checks: [],
          checksSummary: { total: 20, passed, failed: 0, pending: 20 - passed, failedNames: [] },
          mergedAt: null,
        },
        updatedAt,
        ghAvailable: true,
      })

      useSessionStore.setState({
        sessions: [sMainNewest, sMainOlder, sMainOldest, sWorktree],
        pinnedSessionIds: ['main-2'],
      })
      useGitPrStatusStore.setState({
        statusesBySessionId: {
          'main-1': makeMainPrStatus('main-1', 5, 2_000),
          'main-2': makeMainPrStatus('main-2', 5, 2_000),
          'main-3': makeMainPrStatus('main-3', 4, 1_000),
          'wt-1': {
            sessionId: 'wt-1',
            workDir: worktreeDir,
            isGitRepo: true,
            branch: 'main',
            defaultBranch: 'main',
            isDefaultBranch: true,
            isDetachedHead: false,
            headSha: 'def456',
            dirtyFiles: 0,
            ahead: 0,
            behind: 0,
            mergedLocally: false,
            repoFullName: 'NanmiCoder/cc-haha',
            state: 'default_clean',
            pr: null,
            updatedAt: 2_000,
            ghAvailable: true,
          },
        },
      })

      try {
        render(<Sidebar />)

        // Project header shows a single hoisted PR/CI bar using the freshest snapshot (5/20).
        const projectBar = screen.getByTestId('sidebar-project-git-pr-bar')
        expect(within(projectBar).getByTestId('sidebar-git-pr-pill')).toHaveTextContent('#2166')
        expect(within(projectBar).getByTestId('sidebar-git-pr-secondary')).toHaveTextContent('sidebar.gitPr.ciRunning')

        // None of the three non-worktree session rows (including the pinned one) repeat #2166.
        for (const id of ['main-1', 'main-2', 'main-3']) {
          const row = document.querySelector(`[data-sidebar-session-id="${id}"]`) as HTMLElement
          expect(row).toBeTruthy()
          expect(within(row).queryByTestId('sidebar-git-pr-pill')).not.toBeInTheDocument()
        }

        // The isolated worktree row still renders its own worktree badge and branch pill.
        const wtRow = document.querySelector('[data-sidebar-session-id="wt-1"]') as HTMLElement
        expect(within(wtRow).getByTestId('sidebar-worktree-badge')).toHaveTextContent('worktree')
        expect(within(wtRow).getByTestId('sidebar-git-pr-pill')).toHaveTextContent('main')

        // Project-level popover uses the project title and never offers per-session archive.
        fireEvent.click(within(projectBar).getByTestId('sidebar-git-pr-pill'))
        const popover = screen.getByTestId('sidebar-git-pr-popover')
        expect(popover).toHaveTextContent('alpha')
        expect(within(popover).queryByRole('button', { name: 'sidebar.archiveSession' })).not.toBeInTheDocument()

        // Collapsing the project still keeps the project-level PR/CI bar visible.
        const projectHeader = document.querySelector('[data-sidebar-project-header]') as HTMLElement
        fireEvent.click(projectHeader)
        expect(screen.getByTestId('sidebar-project-git-pr-bar')).toBeInTheDocument()
        expect(document.querySelector('[data-sidebar-session-id="main-1"]')).toBeNull()
      } finally {
        useGitPrStatusStore.getState().clearStatuses()
      }
    })

    it('deduplicates shared main-workspace PR/CI pills to a single row in Task View', () => {
      const base = new Date()
      base.setHours(12, 0, 0, 0)
      const sNewest = makeSession('task-main-1', 'Release cut', '/workspace/alpha', new Date(base.getTime()).toISOString())
      const sOlder = makeSession('task-main-2', 'Unrelated task', '/workspace/alpha', new Date(base.getTime() - 60_000).toISOString())
      const worktreeDir = '/workspace/alpha/.claude/worktrees/desktop-main-xyz'
      const sWorktree = {
        ...makeSession('task-wt-1', 'Isolated worktree', '/workspace/alpha', new Date(base.getTime() - 120_000).toISOString()),
        workDir: worktreeDir,
      }

      const sharedPr = {
        number: 2166,
        url: 'https://github.com/NanmiCoder/cc-haha/pull/2166',
        title: 'release: v0.9.5',
        state: 'open' as const,
        isDraft: false,
        baseBranch: 'main',
        headBranch: 'release/v0.9.5',
        headSha: 'abc123',
        mergeable: 'MERGEABLE' as const,
        mergeStateStatus: 'BLOCKED',
        reviewDecision: null,
        canMerge: false,
        ciStatus: 'pending' as const,
        checks: [],
        checksSummary: { total: 20, passed: 5, failed: 0, pending: 15, failedNames: [] },
        mergedAt: null,
      }

      useSessionStore.setState({
        sessions: [sNewest, sOlder, sWorktree],
        recentSessionIds: new Set(['task-main-1', 'task-main-2', 'task-wt-1']),
      })
      useGitPrStatusStore.setState({
        statusesBySessionId: {
          'task-main-1': {
            sessionId: 'task-main-1',
            workDir: '/workspace/alpha',
            isGitRepo: true,
            branch: 'release/v0.9.5',
            defaultBranch: 'main',
            isDefaultBranch: false,
            isDetachedHead: false,
            headSha: 'abc123',
            dirtyFiles: 0,
            ahead: 0,
            behind: 0,
            mergedLocally: false,
            repoFullName: 'NanmiCoder/cc-haha',
            state: 'pr_open_pending',
            pr: sharedPr,
            updatedAt: 2_000,
            ghAvailable: true,
          },
          'task-main-2': {
            sessionId: 'task-main-2',
            workDir: '/workspace/alpha',
            isGitRepo: true,
            branch: 'release/v0.9.5',
            defaultBranch: 'main',
            isDefaultBranch: false,
            isDetachedHead: false,
            headSha: 'abc123',
            dirtyFiles: 0,
            ahead: 0,
            behind: 0,
            mergedLocally: false,
            repoFullName: 'NanmiCoder/cc-haha',
            state: 'pr_open_pending',
            pr: sharedPr,
            updatedAt: 1_000,
            ghAvailable: true,
          },
          'task-wt-1': {
            sessionId: 'task-wt-1',
            workDir: worktreeDir,
            isGitRepo: true,
            branch: 'main',
            defaultBranch: 'main',
            isDefaultBranch: true,
            isDetachedHead: false,
            headSha: 'def456',
            dirtyFiles: 0,
            ahead: 0,
            behind: 0,
            mergedLocally: false,
            repoFullName: 'NanmiCoder/cc-haha',
            state: 'default_clean',
            pr: null,
            updatedAt: 2_000,
            ghAvailable: true,
          },
        },
      })

      try {
        render(<Sidebar />)
        fireEvent.click(screen.getByRole('button', { name: 'Task view' }))

        const newestRow = document.querySelector('[data-sidebar-session-id="task-main-1"]') as HTMLElement
        const olderRow = document.querySelector('[data-sidebar-session-id="task-main-2"]') as HTMLElement
        const wtRow = document.querySelector('[data-sidebar-session-id="task-wt-1"]') as HTMLElement

        expect(within(newestRow).getByTestId('sidebar-git-pr-pill')).toHaveTextContent('#2166')
        expect(within(olderRow).queryByTestId('sidebar-git-pr-pill')).not.toBeInTheDocument()
        expect(within(wtRow).getByTestId('sidebar-git-pr-pill')).toHaveTextContent('main')
      } finally {
        useGitPrStatusStore.getState().clearStatuses()
      }
    })

    it('loads paginated global recent history in Task View beyond the 6-per-project cap, supports retry and scroll pagination, and releases on exit', async () => {
      const base = new Date()
      base.setHours(12, 0, 0, 0)
      const alphaSessions = Array.from({ length: 10 }, (_, index) => (
        makeSession(
          `alpha-${index + 1}`,
          `Alpha Task ${index + 1}`,
          '/workspace/alpha',
          new Date(base.getTime() - index * 60_000).toISOString(),
        )
      ))

      // Initial sidebar preview only carries the top 6 sessions for /workspace/alpha.
      useSessionStore.setState({
        sessions: alphaSessions.slice(0, 6),
        recentSessionIds: new Set(alphaSessions.slice(0, 6).map((s) => s.id)),
      })

      // Entering Task View loads global recent history page 1 (items 1..8) with a cursor.
      sessionsApiMock.listRecentHistory
        .mockResolvedValueOnce({ sessions: alphaSessions.slice(0, 8), nextCursor: 'cursor-page-2' })
        .mockRejectedValueOnce(new Error('temporary outage'))
        .mockResolvedValueOnce({ sessions: alphaSessions.slice(8, 10), nextCursor: null })

      render(<Sidebar />)
      fireEvent.click(screen.getByRole('button', { name: 'Task view' }))

      await waitFor(() => {
        expect(screen.getByText('Alpha Task 8')).toBeInTheDocument()
      })
      expect(screen.getByTestId('sidebar-task-list-load-more')).toBeInTheDocument()

      // Clicking Load more hits an error and renders an inline retry control.
      fireEvent.click(screen.getByTestId('sidebar-task-list-load-more'))
      await waitFor(() => {
        expect(screen.getByTestId('sidebar-task-list-error')).toBeInTheDocument()
      })
      expect(screen.getByText('Could not load earlier sessions.')).toBeInTheDocument()

      // Retrying succeeds and loads items 9..10 with no remaining cursor.
      fireEvent.click(within(screen.getByTestId('sidebar-task-list-error')).getByRole('button', { name: 'Retry' }))
      await waitFor(() => {
        expect(screen.getByText('Alpha Task 10')).toBeInTheDocument()
      })
      expect(screen.queryByTestId('sidebar-task-list-load-more')).not.toBeInTheDocument()

      // Switching back to Project View releases the extra global pages while keeping the top 6.
      fireEvent.click(screen.getByRole('button', { name: 'Task view' }))
      await waitFor(() => {
        expect(useSessionStore.getState().recentHistory.initialized).toBe(false)
      })
      expect(useSessionStore.getState().sessions.map((s) => s.id)).toEqual(
        alphaSessions.slice(0, 6).map((s) => s.id),
      )
    })

    it('merges server live-status for unconnected sessions, respects connected socket authority, fetches missing live sessions, and reflects cliRunState/isPreparingTurn', async () => {
      const now = new Date()
      now.setHours(11, 0, 0, 0)
      const iso = now.toISOString()
      useSessionStore.setState({
        sessions: [
          makeSession('remote-running', 'Remote Running', '/workspace/alpha', iso),
          makeSession('remote-waiting', 'Remote Waiting', '/workspace/alpha', iso),
          makeSession('connected-idle', 'Connected Idle', '/workspace/alpha', iso),
          makeSession('cli-running', 'CLI Running', '/workspace/alpha', iso),
          makeSession('preparing-turn', 'Preparing Turn', '/workspace/alpha', iso),
        ],
      })
      useChatStore.setState({
        sessions: {
          'connected-idle': makeChatSessionState({ connectionState: 'connected', chatState: 'idle' }),
          'cli-running': makeChatSessionState({ connectionState: 'connected', chatState: 'idle', cliRunState: 'running' }),
          'preparing-turn': makeChatSessionState({ connectionState: 'connected', chatState: 'idle', isPreparingTurn: true }),
        },
      })
      sessionsApiMock.getLiveStatus.mockResolvedValue({
        sessions: [
          { id: 'remote-running', activityState: 'running' },
          { id: 'remote-waiting', activityState: 'waiting' },
          { id: 'connected-idle', activityState: 'running' },
          { id: 'missing-live-session', activityState: 'running' },
        ],
      })

      render(<Sidebar />)

      // Unconnected live sessions and local cliRunState/isPreparingTurn show indicators;
      // connected-idle trusts local idle socket over stale live-status poll.
      await waitFor(() => {
        const runningRow = screen.getByRole('button', { name: /Remote Running/ })
        expect(within(runningRow).getByLabelText('Session running')).toBeInTheDocument()
      })
      expect(within(screen.getByRole('button', { name: /Remote Waiting/ })).getByLabelText('Waiting for your approval')).toBeInTheDocument()
      expect(within(screen.getByRole('button', { name: /Connected Idle/ })).queryByLabelText('Session running')).not.toBeInTheDocument()
      expect(within(screen.getByRole('button', { name: /CLI Running/ })).getByLabelText('Session running')).toBeInTheDocument()
      expect(within(screen.getByRole('button', { name: /Preparing Turn/ })).getByLabelText('Session running')).toBeInTheDocument()

      // Missing live session ID triggers an extra sidebar fetchSessions() beyond initial auto-refresh mount.
      await waitFor(() => {
        expect(fetchSessions).toHaveBeenCalledTimes(2)
      })

      // In Task View, unconnected waiting and running sessions both hoist into In progress.
      fireEvent.click(screen.getByRole('button', { name: 'Task view' }))
      const runningGroup = await screen.findByTestId('sidebar-task-group-running')
      expect(within(runningGroup).getByText('Remote Running')).toBeInTheDocument()
      expect(within(runningGroup).getByText('Remote Waiting')).toBeInTheDocument()
      expect(within(runningGroup).getByText('CLI Running')).toBeInTheDocument()
      expect(within(runningGroup).getByText('Preparing Turn')).toBeInTheDocument()
      expect(within(runningGroup).queryByText('Connected Idle')).not.toBeInTheDocument()
    })
  })

  describe('Windows project path casing (#2201)', () => {
    it('merges mixed-case Windows groups, sums totals, resolves cross-case metadata, and keeps POSIX separate', async () => {
      act(() => {
        hydrateProjectDisplayNames({ 'd:\\ai-game2': 'AI Game Renamed' }, Number.MAX_SAFE_INTEGER)
      })
      useSessionStore.setState({
        sessions: [
          makeSession('win-upper', 'Win Upper', 'D:\\AI-Game2', '2026-08-02T00:00:00.000Z'),
          makeSession('win-lower', 'Win Lower', 'd:\\ai-game2', '2026-08-01T00:00:00.000Z'),
          makeSession('posix-upper', 'POSIX Upper', '/Users/A/repo', '2026-08-04T00:00:00.000Z'),
          makeSession('posix-lower', 'POSIX Lower', '/users/a/repo', '2026-08-03T00:00:00.000Z'),
        ],
        projectSessionTotals: {
          'D:\\AI-Game2': 3,
          'd:\\ai-game2': 2,
        },
        projectArchivedTotals: {
          'd:\\ai-game2': 4,
          'D:\\Archive-Only': 1,
          'd:\\archive-only': 2,
        },
      })

      render(
        <Sidebar
          desktopUiPreferencesRequest={Promise.resolve(makeDesktopUiPreferencesResponse({
            sidebar: {
              projectOrder: ['d:\\ai-game2'],
              pinnedProjects: ['d:\\ai-game2'],
              hiddenProjects: [],
              projectOrganization: 'recentProject',
              projectSortBy: 'updatedAt',
            },
          }))}
        />,
      )

      await waitFor(() => {
        const groups = Array.from(document.querySelectorAll<HTMLElement>('[data-sidebar-project-key]'))
        expect(groups.map((el) => el.getAttribute('data-sidebar-project-key'))).toEqual([
          'D:\\AI-Game2',
          '/Users/A/repo',
          '/users/a/repo',
          'D:\\Archive-Only',
        ])
      })

      const winGroup = document.querySelector<HTMLElement>('[data-sidebar-project-key="D:\\\\AI-Game2"]')!
      expect(within(winGroup).getByText('AI Game Renamed')).toBeInTheDocument()
      expect(within(winGroup).getByText('Win Upper')).toBeInTheDocument()
      expect(within(winGroup).getByText('Win Lower')).toBeInTheDocument()
      expect(within(winGroup).getByTestId('sidebar-project-count-D-AI-Game2')).toHaveTextContent('5')
    })

    it('hides and orders mixed-case Windows groups from persisted opposite-case keys', async () => {
      useSessionStore.setState({
        sessions: [
          makeSession('win-upper', 'Win Upper', 'D:\\AI-Game2', '2026-08-01T00:00:00.000Z'),
          makeSession('other-win', 'Other Win', 'C:\\Work\\Other', '2026-08-03T00:00:00.000Z'),
          makeSession('hidden-win', 'Hidden Win', 'E:\\Secret-App', '2026-08-05T00:00:00.000Z'),
        ],
        projectArchivedTotals: {
          'e:\\secret-app': 2,
        },
      })

      render(
        <Sidebar
          desktopUiPreferencesRequest={Promise.resolve(makeDesktopUiPreferencesResponse({
            sidebar: {
              projectOrder: ['d:\\ai-game2', 'c:\\work\\other'],
              pinnedProjects: [],
              hiddenProjects: ['e:\\secret-app'],
              projectOrganization: 'recentProject',
              projectSortBy: 'updatedAt',
            },
          }))}
        />,
      )

      await waitFor(() => {
        const groups = Array.from(document.querySelectorAll<HTMLElement>('[data-sidebar-project-key]'))
        expect(groups.map((el) => el.getAttribute('data-sidebar-project-key'))).toEqual([
          'D:\\AI-Game2',
          'C:\\Work\\Other',
        ])
      })
      expect(screen.queryByText('Hidden Win')).not.toBeInTheDocument()
    })
  })
})
