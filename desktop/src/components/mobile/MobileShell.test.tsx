import { useContext, type ReactNode } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTabStore, type Tab } from '../../stores/tabStore'
import { useSessionStore } from '../../stores/sessionStore'
import { useChatStore } from '../../stores/chatStore'
import { useGitPrStatusStore } from '../../stores/gitPrStatusStore'
import { useActivityPanelStore } from '../../stores/activityPanelStore'
import { useUIStore } from '../../stores/uiStore'
import type { SessionGitPrStatus } from '../../api/sessions'
import type { SessionListItem } from '../../types/session'
import { LONG_PRESS_DELAY_MS } from '../../hooks/useLongPress'

const mocks = vi.hoisted(() => ({
  live: [] as Array<{ id: string; activityState: 'running' | 'waiting' }>,
  updateSidebarPreferences: vi.fn(async () => ({ ok: true as const, preferences: {} })),
  setPinned: vi.fn(async (_sessionId: string, pinned: boolean) => ({
    success: true as const,
    pinned,
    pinnedSessionIds: [] as string[],
  })),
  listRecentHistory: vi.fn(async () => ({ sessions: [] as SessionListItem[], nextCursor: null as string | null })),
  listProjectHistory: vi.fn(async () => ({ sessions: [] as SessionListItem[], nextCursor: null as string | null })),
  getGitPrStatuses: vi.fn(async () => ({ statuses: {} as Record<string, SessionGitPrStatus> })),
  openExternalHttpUrl: vi.fn(async () => undefined),
}))

vi.mock('@/lib/docsLinks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/docsLinks')>()
  return {
    ...actual,
    openExternalHttpUrl: mocks.openExternalHttpUrl,
  }
})

vi.mock('../../api/desktopUiPreferences', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/desktopUiPreferences')>()
  return {
    ...actual,
    desktopUiPreferencesApi: {
      ...actual.desktopUiPreferencesApi,
      updateSidebarPreferences: mocks.updateSidebarPreferences,
    },
  }
})

vi.mock('../../api/sessions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/sessions')>()
  return {
    ...actual,
    sessionsApi: {
      ...actual.sessionsApi,
      getLiveStatus: vi.fn(async () => ({ sessions: mocks.live })),
      setPinned: mocks.setPinned,
      listRecentHistory: mocks.listRecentHistory,
      listProjectHistory: mocks.listProjectHistory,
      getGitPrStatuses: mocks.getGitPrStatuses,
    },
  }
})

vi.mock('../../i18n', () => ({
  useTranslation: () => (key: string, params?: Record<string, unknown>) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
}))

// The router mounts real chat pages; the shell's job is only to choose between
// home and a page and to frame the page, so a stub that shows which it chose
// is enough here.
vi.mock('../layout/ContentRouter', () => ({
  ContentRouter: ({ homePage }: { homePage?: ReactNode }) => {
    const activeTabId = useTabStore((state) => state.activeTabId)
    const settingsShell = useContext(H5SettingsShellContext)
    if (!activeTabId) return <>{homePage ?? <div>desktop new-session page</div>}</>
    if (activeTabId === '__settings__' && settingsShell) {
      return (
        <div data-testid="routed-page" data-subpage={settingsShell.subpage ?? ''}>
          <button type="button" onClick={() => settingsShell.setSubpage('providers')}>
            open providers
          </button>
        </div>
      )
    }
    return <div data-testid="routed-page">page for {activeTabId}</div>
  },
}))

vi.mock('../../pages/EmptySession', () => ({
  EmptySession: ({ initialWorkDir }: { initialWorkDir?: string }) => (
    <div data-testid="new-task-page">new task in {initialWorkDir || '(no project)'}</div>
  ),
}))

vi.mock('../layout/UpdateChecker', () => ({ UpdateChecker: () => null }))
vi.mock('../layout/Toast', () => ({ ToastContainer: () => null }))

import { MobileShell } from './MobileShell'
import { SHEET_DISMISS_DISTANCE_PX } from './MobileNewTaskSheet'
import { H5SettingsShellContext } from '../../pages/settings/H5Settings'
import type { DesktopUiPreferencesResponse } from '../../api/desktopUiPreferences'

class TestPointerEvent extends MouseEvent {
  pointerType: string
  isPrimary: boolean
  constructor(type: string, init: MouseEventInit & { pointerType?: string; isPrimary?: boolean } = {}) {
    super(type, init)
    this.pointerType = init.pointerType ?? 'touch'
    this.isPrimary = init.isPrimary ?? true
  }
}

function session(id: string, title: string, minutesAgo = 5, project = '/work/cc-haha'): SessionListItem {
  const modifiedAt = new Date(Date.now() - minutesAgo * 60_000).toISOString()
  return {
    id,
    title,
    createdAt: modifiedAt,
    modifiedAt,
    messageCount: 3,
    projectPath: project,
    projectRoot: project,
    workDir: project,
    workDirExists: true,
  }
}

const connectToSession = vi.fn()
const disconnectSession = vi.fn()
const renameSession = vi.fn(async () => undefined)
const deleteSession = vi.fn(async () => undefined)

function seed({
  tabs = [],
  activeTabId = null,
  sessions = [session('s-login', 'Fix login i18n'), session('s-release', 'Draft release notes', 90)],
}: { tabs?: Tab[]; activeTabId?: string | null; sessions?: SessionListItem[] } = {}) {
  useTabStore.setState({ tabs, activeTabId })
  useSessionStore.getState().setPinnedSessionIds([])
  useSessionStore.getState().releaseRecentHistory()
  useGitPrStatusStore.getState().clearStatuses()
  useSessionStore.setState({
    sessions,
    isLoading: false,
    error: null,
    projectHistory: {},
    projectSessionTotals: {},
    fetchSessions: vi.fn(async () => undefined),
    renameSession,
    deleteSession,
  })
  useUIStore.setState({ toasts: [] })
  mocks.listRecentHistory.mockResolvedValue({ sessions: [], nextCursor: null })
  mocks.listProjectHistory.mockResolvedValue({ sessions: [], nextCursor: null })
  mocks.getGitPrStatuses.mockResolvedValue({ statuses: {} })
  mocks.setPinned.mockImplementation(async (_sessionId: string, pinned: boolean) => ({
    success: true as const,
    pinned,
    pinnedSessionIds: useSessionStore.getState().pinnedSessionIds,
  }))
  useChatStore.setState({ sessions: {}, connectToSession, disconnectSession })
}

function renderShell(
  layout: 'phone' | 'tablet' = 'phone',
  preferencesRequest: Promise<DesktopUiPreferencesResponse> | null = null,
) {
  return render(<MobileShell layout={layout} preferencesRequest={preferencesRequest} />)
}

describe('MobileShell', () => {
  beforeAll(() => {
    if (!('PointerEvent' in window)) {
      Object.defineProperty(window, 'PointerEvent', { configurable: true, value: TestPointerEvent })
    }
  })

  beforeEach(() => {
    vi.clearAllMocks()
    window.localStorage.clear()
    mocks.live = []
    window.history.replaceState(null, '', '/')
    seed()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('opens on the session list, with sessions waiting elsewhere listed first', async () => {
    mocks.live = [{ id: 's-release', activityState: 'waiting' }]
    renderShell()

    const list = await screen.findByTestId('mobile-session-list')
    await waitFor(() => {
      expect(within(list).getAllByRole('heading')[0]).toHaveTextContent('mobile.group.attention')
    })
    const sections = within(list).getAllByRole('region')
    expect(within(sections[0]!).getByText('Draft release notes')).toBeInTheDocument()
    // Home is the list alone; a new task is one tap away, not a composer.
    expect(screen.queryByTestId('new-task-page')).not.toBeInTheDocument()
    expect(screen.getByTestId('mobile-new-task')).toHaveTextContent('mobile.home.newTask')
    expect(screen.queryByTestId('mobile-top-bar')).not.toBeInTheDocument()
  })

  it('keeps a viewed archived session out of the mobile default list and project filters', async () => {
    seed({ sessions: [session('active', 'Active conversation'), { ...session('archived', 'Archived conversation', 90, '/work/archive-only'), archived: true }] })
    renderShell()
    expect(await screen.findByText('Active conversation')).toBeInTheDocument()
    expect(screen.queryByText('Archived conversation')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'archive-only' })).not.toBeInTheDocument()
  })

  it('opens a new task over the list in the filtered project, and the back gesture closes it', async () => {
    seed({
      sessions: [
        session('s-login', 'Fix login i18n'),
        session('s-crawl', 'Export comments', 60, '/work/media-crawler'),
      ],
    })
    renderShell()

    fireEvent.click(await screen.findByRole('button', { name: 'media-crawler' }))
    fireEvent.click(screen.getByTestId('mobile-new-task'))

    const sheet = screen.getByTestId('mobile-new-task-sheet')
    expect(within(sheet).getByRole('dialog', { name: 'mobile.newTask.title' })).toBeInTheDocument()
    expect(within(sheet).getByTestId('new-task-page')).toHaveTextContent('new task in /work/media-crawler')
    // The list stays underneath, and the sheet is a level the system back leaves.
    expect(screen.getByTestId('mobile-session-list')).toBeInTheDocument()
    expect(window.history.state).toEqual({ ccHahaMobileGuard: true })

    act(() => { window.history.back() })

    await waitFor(() => expect(screen.queryByTestId('mobile-new-task-sheet')).not.toBeInTheDocument())
    expect(useTabStore.getState().activeTabId).toBeNull()
    expect(window.history.state).toBeNull()
  })

  it('starts a new task in the project of the newest task when no filter is picked', async () => {
    seed({
      sessions: [
        // Touched most recently, but started long ago.
        { ...session('s-old', 'Long running refactor', 600, '/work/legacy'), modifiedAt: new Date().toISOString() },
        session('s-new', 'Export comments', 30, '/work/media-crawler'),
      ],
    })
    renderShell()

    fireEvent.click(await screen.findByTestId('mobile-new-task'))

    expect(screen.getByTestId('new-task-page')).toHaveTextContent('new task in /work/media-crawler')
  })

  it('closes the new task with Cancel or a long enough pull on its bar', async () => {
    renderShell()

    fireEvent.click(await screen.findByTestId('mobile-new-task'))
    fireEvent.click(within(screen.getByTestId('mobile-new-task-sheet')).getByRole('button', { name: 'common.cancel' }))
    await waitFor(() => expect(screen.queryByTestId('mobile-new-task-sheet')).not.toBeInTheDocument())

    fireEvent.click(screen.getByTestId('mobile-new-task'))
    const grabber = screen.getByTestId('mobile-new-task-grabber')
    // A small nudge springs back.
    fireEvent.pointerDown(grabber, { clientY: 100 })
    fireEvent.pointerMove(grabber, { clientY: 115 })
    fireEvent.pointerUp(grabber, { clientY: 115 })
    // Closing goes through history.back(), which lands a tick later: wait it out.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
    expect(screen.getByTestId('mobile-new-task-sheet')).toBeInTheDocument()
    expect(window.history.state).toEqual({ ccHahaMobileGuard: true })

    fireEvent.pointerDown(grabber, { clientY: 100 })
    fireEvent.pointerMove(grabber, { clientY: 100 + SHEET_DISMISS_DISTANCE_PX + 10 })
    fireEvent.pointerUp(grabber, { clientY: 100 + SHEET_DISMISS_DISTANCE_PX + 10 })
    await waitFor(() => expect(screen.queryByTestId('mobile-new-task-sheet')).not.toBeInTheDocument())
    expect(window.history.state).toBeNull()
  })

  it('swaps the new task for the session it started, with Back going to the list', async () => {
    renderShell()
    fireEvent.click(await screen.findByTestId('mobile-new-task'))

    // What sending does: open the new session's tab.
    act(() => useTabStore.getState().openTab('s-started', 'New Session'))

    expect(screen.queryByTestId('mobile-new-task-sheet')).not.toBeInTheDocument()
    expect(screen.getByTestId('routed-page')).toHaveTextContent('page for s-started')
    expect(window.history.state).toEqual({ ccHahaMobileGuard: true })

    fireEvent.click(screen.getByTestId('mobile-back'))

    await waitFor(() => expect(useTabStore.getState().activeTabId).toBeNull())
    expect(screen.queryByTestId('mobile-new-task-sheet')).not.toBeInTheDocument()
    expect(screen.getByTestId('mobile-session-list')).toBeInTheDocument()
  })

  it('goes into a session and comes back with the Back button', async () => {
    renderShell()

    fireEvent.click(await screen.findByText('Fix login i18n'))

    expect(connectToSession).toHaveBeenCalledWith('s-login')
    expect(screen.getByTestId('routed-page')).toHaveTextContent('page for s-login')
    expect(screen.getByTestId('mobile-top-bar')).toHaveTextContent('Fix login i18n')
    expect(window.history.state).toEqual({ ccHahaMobileGuard: true })

    fireEvent.click(screen.getByTestId('mobile-back'))

    await waitFor(() => expect(useTabStore.getState().activeTabId).toBeNull())
    expect(screen.getByTestId('mobile-session-list')).toBeInTheDocument()
  })

  it('lets the system back gesture leave a detail page for its session', async () => {
    const tabs: Tab[] = [
      { sessionId: 's-login', title: 'Fix login i18n', type: 'session', status: 'idle' },
      {
        sessionId: '__subagent__s-login:tool-1',
        title: 'Explore the H5 shell',
        type: 'subagent',
        status: 'idle',
        sourceSessionId: 's-login',
        subagentToolUseId: 'tool-1',
      },
    ]
    seed({ tabs, activeTabId: '__subagent__s-login:tool-1' })
    renderShell()

    expect(screen.getByTestId('mobile-top-bar')).toHaveTextContent('Explore the H5 shell')

    act(() => { window.history.back() })

    await waitFor(() => expect(useTabStore.getState().activeTabId).toBe('s-login'))
    expect(useTabStore.getState().tabs.some((tab) => tab.type === 'subagent')).toBe(false)
    // Still above home, so the next back must be caught too.
    await waitFor(() => expect(window.history.state).toEqual({ ccHahaMobileGuard: true }))
  })

  it('sends a desktop-only tab home instead of showing a blank frame', async () => {
    seed({
      tabs: [{ sessionId: '__terminal__1', title: 'Terminal', type: 'terminal', status: 'idle' }],
      activeTabId: '__terminal__1',
    })
    renderShell()

    await waitFor(() => expect(useTabStore.getState().activeTabId).toBeNull())
    expect(useTabStore.getState().tabs).toHaveLength(1)
  })

  it('keeps the list beside the session on a tablet, without a Back for it', async () => {
    seed({
      tabs: [{ sessionId: 's-login', title: 'Fix login i18n', type: 'session', status: 'idle' }],
      activeTabId: 's-login',
    })
    renderShell('tablet')

    const pane = screen.getByTestId('mobile-tablet-pane')
    const row = await within(pane).findByText('Fix login i18n')
    expect(row.closest('button')).toHaveAttribute('aria-current', 'true')
    expect(screen.getByTestId('mobile-top-bar')).toHaveTextContent('Fix login i18n')
    expect(screen.queryByTestId('mobile-back')).not.toBeInTheDocument()
  })

  it('shows a new task beside the list on a tablet instead of a sheet over it', async () => {
    seed({
      tabs: [{ sessionId: 's-login', title: 'Fix login i18n', type: 'session', status: 'idle' }],
      activeTabId: 's-login',
    })
    renderShell('tablet')
    const pane = screen.getByTestId('mobile-tablet-pane')
    await within(pane).findByText('Fix login i18n')

    fireEvent.click(within(pane).getByTestId('mobile-new-task'))

    expect(useTabStore.getState().activeTabId).toBeNull()
    expect(screen.getByTestId('new-task-page')).toHaveTextContent('new task in /work/cc-haha')
    expect(screen.queryByTestId('mobile-new-task-sheet')).not.toBeInTheDocument()
  })

  it('puts the parallel work behind a pill in the session bar, once there is some', async () => {
    seed({
      tabs: [{ sessionId: 's-login', title: 'Fix login i18n', type: 'session', status: 'idle' }],
      activeTabId: 's-login',
    })
    renderShell()
    expect(screen.queryByTestId('mobile-activity-pill')).not.toBeInTheDocument()

    act(() => useActivityPanelStore.getState().setMobileSummary('s-login', { visible: true, count: 3 }))
    const pill = screen.getByTestId('mobile-activity-pill')
    expect(pill).toHaveTextContent('mobile.activity.inProgress:{"count":3}')

    fireEvent.click(pill)
    expect(useActivityPanelStore.getState().isOpen('s-login')).toBe(true)
    act(() => useActivityPanelStore.getState().close())
  })

  it('renames a session from the press-and-hold sheet', async () => {
    renderShell()
    const row = (await screen.findByText('Fix login i18n')).closest('button')!

    vi.useFakeTimers()
    fireEvent.pointerDown(row, { pointerType: 'touch', isPrimary: true, clientX: 5, clientY: 5 })
    act(() => { vi.advanceTimersByTime(LONG_PRESS_DELAY_MS) })
    fireEvent.pointerUp(row)
    fireEvent.click(row)
    vi.useRealTimers()

    // The press opened the sheet, not the session underneath it.
    expect(useTabStore.getState().activeTabId).toBeNull()
    const sheet = screen.getByTestId('mobile-session-actions')
    fireEvent.click(within(sheet).getByRole('menuitem', { name: 'common.rename' }))

    const field = within(screen.getByTestId('mobile-session-rename')).getByRole('textbox')
    fireEvent.change(field, { target: { value: 'Login copy in five languages' } })
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }))

    await waitFor(() => expect(renameSession).toHaveBeenCalledWith('s-login', 'Login copy in five languages'))
  })

  it('deletes a session after confirming, and lets go of its socket and tab', async () => {
    seed({ tabs: [{ sessionId: 's-login', title: 'Fix login i18n', type: 'session', status: 'idle' }] })
    renderShell()
    const row = (await screen.findByText('Fix login i18n')).closest('button')!

    fireEvent.contextMenu(row)
    fireEvent.click(within(screen.getByTestId('mobile-session-actions')).getByRole('menuitem', { name: 'common.delete' }))
    fireEvent.click(screen.getByRole('button', { name: 'common.delete' }))

    await waitFor(() => expect(deleteSession).toHaveBeenCalledWith('s-login'))
    await waitFor(() => expect(disconnectSession).toHaveBeenCalledWith('s-login'))
    expect(useTabStore.getState().tabs).toHaveLength(0)
  })

  it('applies V6C ambient shell, glass chrome, raised selected row without active bar, and 16px sheet top', async () => {
    seed({
      tabs: [{ sessionId: 's-login', title: 'Fix login i18n', type: 'session', status: 'idle' }],
      activeTabId: 's-login',
    })
    const { unmount } = renderShell('tablet')

    const shell = screen.getByTestId('mobile-shell')
    expect(shell).toHaveClass('v6c-ambient-shell')
    expect(screen.getByTestId('mobile-tablet-pane')).toHaveClass('v6c-sidebar-glass')
    expect(shell.querySelector('#content-area')).toHaveClass('v6c-main-canvas')

    const topBar = screen.getByTestId('mobile-top-bar')
    expect(topBar).toHaveClass('surface-glass')

    const selectedRow = (await within(screen.getByTestId('mobile-tablet-pane')).findByText('Fix login i18n')).closest('button')!
    expect(selectedRow).toHaveClass('v6c-raised', 'rounded-[var(--radius-control)]')
    expect(selectedRow).not.toHaveClass('v6c-active-bar')

    act(() => useActivityPanelStore.getState().setMobileSummary('s-login', { visible: true, count: 2 }))
    const pill = screen.getByTestId('mobile-activity-pill')
    expect(pill).toHaveClass('h-11', 'rounded-[var(--radius-control)]')
    expect(pill.firstElementChild).toHaveClass('v6c-raised', 'rounded-[var(--radius-control)]')
    expect(pill.firstElementChild).not.toHaveClass('v6c-ring-running')
    expect(pill.querySelector('.codex-shimmer-text')).toHaveClass('font-medium')
    act(() => useActivityPanelStore.getState().close())

    // Tablet pane sticky headers sit on the sidebar ground with a bottom hairline.
    const paneHeaders = within(screen.getByTestId('mobile-tablet-pane')).getAllByRole('heading', { level: 2 })
    expect(paneHeaders[0]).toHaveClass('bg-[var(--color-surface-sidebar)]', 'border-b', 'border-[var(--color-border)]')
    expect(paneHeaders[0]).not.toHaveClass('bg-[var(--color-surface-glass)]')

    unmount()

    // Phone layout: check sticky home header ground, flat attention group, idle dot suppression,
    // quiet filter chips, V6C send-style FAB, and 16px sheet top.
    mocks.live = [{ id: 's-release', activityState: 'waiting' }]
    seed({
      tabs: [],
      activeTabId: null,
      sessions: [
        session('s-login', 'Fix login i18n'),
        session('s-release', 'Draft release notes', 90, '/work/media-crawler'),
      ],
    })
    renderShell('phone')

    const list = await screen.findByTestId('mobile-session-list')
    await waitFor(() => {
      expect(within(list).getAllByRole('heading')[0]).toHaveTextContent('mobile.group.attention')
    })
    const homeHeaders = within(list).getAllByRole('heading', { level: 2 })
    expect(homeHeaders[0]).toHaveClass('bg-[var(--color-surface)]', 'border-b', 'border-[var(--color-border)]')
    expect(homeHeaders[0]).not.toHaveClass('bg-[var(--color-surface-glass)]')

    // Attention group renders flat rows without a heavy boxed wrapper; idle rows omit neutral dots.
    const attentionList = homeHeaders[0]!.nextElementSibling!
    expect(attentionList).not.toHaveClass('v6c-ring-waiting', 'bg-[var(--color-surface-glass)]')
    const waitingRow = within(list).getByText('Draft release notes').closest('button')!
    expect(within(waitingRow).getByRole('img', { name: 'mobile.session.waiting' })).toBeInTheDocument()
    const idleRow = within(list).getByText('Fix login i18n').closest('button')!
    expect(idleRow.querySelector('[data-status-dot]')).toBeNull()
    expect(within(idleRow).queryByRole('img')).toBeNull()

    // Filter chips: V6C radius-sm, active raised, inactive transparent ghost.
    const allChip = screen.getByRole('button', { name: 'mobile.home.allProjects' })
    const inactiveChip = screen.getByRole('button', { name: 'media-crawler' })
    expect(allChip).toHaveClass('rounded-[var(--radius-sm)]', 'v6c-raised')
    expect(inactiveChip).toHaveClass('rounded-[var(--radius-sm)]', 'bg-transparent', 'border-[var(--color-border)]')
    expect(inactiveChip).not.toHaveClass('bg-[var(--color-surface-glass)]')

    // Floating New task FAB uses V6C send-btn + radius-control + overlay shadow.
    const fab = screen.getByTestId('mobile-new-task')
    expect(fab).toHaveClass('v6c-send-btn', 'rounded-[var(--radius-control)]', 'shadow-[var(--shadow-overlay)]')

    fireEvent.click(fab)
    const dialog = within(screen.getByTestId('mobile-new-task-sheet')).getByRole('dialog', { name: 'mobile.newTask.title' })
    expect(dialog).toHaveClass('rounded-t-[var(--radius-2xl)]')
  })

  it('reuses MobileTopBar for H5Settings subpages and steps back to settings before leaving to home', async () => {
    seed({
      tabs: [{ sessionId: '__settings__', title: 'Settings', type: 'settings', status: 'idle' }],
      activeTabId: '__settings__',
    })
    renderShell('phone')

    expect(screen.getByTestId('mobile-top-bar')).toHaveTextContent('sidebar.settings')
    fireEvent.click(screen.getByRole('button', { name: 'open providers' }))

    expect(screen.getByTestId('mobile-top-bar')).toHaveTextContent('settings.tab.providers')
    expect(screen.getByTestId('mobile-back')).toHaveAttribute('aria-label', 'h5Settings.allSettings')

    fireEvent.click(screen.getByTestId('mobile-back'))
    await waitFor(() => expect(screen.getByTestId('mobile-top-bar')).toHaveTextContent('sidebar.settings'))
    expect(useTabStore.getState().activeTabId).toBe('__settings__')

    fireEvent.click(screen.getByTestId('mobile-back'))
    await waitFor(() => expect(useTabStore.getState().activeTabId).toBeNull())
  })

  it('syncs pinned sessions from server preferences and toggles pin from the long-press action sheet', async () => {
    const preferencesRequest: Promise<DesktopUiPreferencesResponse> = Promise.resolve({
      exists: true,
      preferences: {
        schemaVersion: 10,
        projectDisplayNames: {},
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
          showTaskPanel: false,
          collapsed: false,
          motionEnabled: true,
          lastSessionId: null,
        },
        sidebar: {
          projectOrder: [],
          pinnedProjects: [],
          pinnedSessions: ['s-release'],
          hiddenProjects: [],
          projectOrganization: 'recentProject',
          projectSortBy: 'updatedAt',
        },
      },
    })

    renderShell('phone', preferencesRequest)

    const list = await screen.findByTestId('mobile-session-list')
    await waitFor(() => {
      expect(within(list).getAllByRole('heading')[0]).toHaveTextContent('sidebar.taskGroup.pinned')
    })
    const pinnedRow = within(list).getByText('Draft release notes').closest('button')!
    expect(within(pinnedRow).getByTestId('mobile-pinned-badge')).toBeInTheDocument()

    // Pin the second session via context menu / long-press sheet (uses atomic /api/sessions/:id/pin).
    const unpinnedRow = within(list).getByText('Fix login i18n').closest('button')!
    fireEvent.contextMenu(unpinnedRow)
    fireEvent.click(within(screen.getByTestId('mobile-session-actions')).getByRole('menuitem', { name: 'sidebar.pinSession' }))

    await waitFor(() => {
      expect(mocks.setPinned).toHaveBeenCalledWith('s-login', true, undefined)
    })
    expect(mocks.updateSidebarPreferences).not.toHaveBeenCalled()
    expect(JSON.parse(window.localStorage.getItem('cc-haha-sidebar-pinned-sessions') ?? '[]')).toEqual([
      's-login',
      's-release',
    ])

    // Unpin the first session.
    fireEvent.contextMenu(within(list).getByText('Fix login i18n').closest('button')!)
    fireEvent.click(within(screen.getByTestId('mobile-session-actions')).getByRole('menuitem', { name: 'sidebar.unpinSession' }))
    await waitFor(() => {
      expect(mocks.setPinned).toHaveBeenLastCalledWith('s-login', false, undefined)
    })

    // Deleting a pinned session prunes its ID locally (server delete prunes desktop-ui.json).
    fireEvent.contextMenu(within(list).getByText('Draft release notes').closest('button')!)
    fireEvent.click(within(screen.getByTestId('mobile-session-actions')).getByRole('menuitem', { name: 'common.delete' }))
    fireEvent.click(screen.getByRole('button', { name: 'common.delete' }))
    await waitFor(() => expect(deleteSession).toHaveBeenCalledWith('s-release'))
    await waitFor(() => {
      expect(useSessionStore.getState().pinnedSessionIds).toEqual([])
    })
    expect(JSON.parse(window.localStorage.getItem('cc-haha-sidebar-pinned-sessions') ?? '[]')).toEqual([])
  })

  it('works on remote paired H5 when /api/desktop-ui/preferences returns 403 and rolls back with a toast on pin failure', async () => {
    const blockedPreferencesRequest = Promise.reject(new Error('403 Desktop-only capability'))
    useSessionStore.getState().setPinnedSessionIds(['s-release'])
    renderShell('phone', blockedPreferencesRequest)

    const list = await screen.findByTestId('mobile-session-list')
    await waitFor(() => {
      expect(within(list).getAllByRole('heading')[0]).toHaveTextContent('sidebar.taskGroup.pinned')
    })

    // Tapping Pin succeeds via atomic /api/sessions/:id/pin without calling blocked desktop-ui preferences.
    fireEvent.contextMenu(within(list).getByText('Fix login i18n').closest('button')!)
    fireEvent.click(within(screen.getByTestId('mobile-session-actions')).getByRole('menuitem', { name: 'sidebar.pinSession' }))
    await waitFor(() => {
      expect(mocks.setPinned).toHaveBeenCalledWith('s-login', true, undefined)
    })
    expect(mocks.updateSidebarPreferences).not.toHaveBeenCalled()
    expect(useSessionStore.getState().pinnedSessionIds).toEqual(['s-login', 's-release'])

    // If the atomic pin write fails, roll back state/cache and surface an error toast.
    mocks.setPinned.mockRejectedValueOnce(new Error('HTTP 500'))
    fireEvent.contextMenu(within(list).getByText('Fix login i18n').closest('button')!)
    fireEvent.click(within(screen.getByTestId('mobile-session-actions')).getByRole('menuitem', { name: 'sidebar.unpinSession' }))
    await waitFor(() => {
      expect(useUIStore.getState().toasts).toContainEqual(expect.objectContaining({
        type: 'error',
        message: 'sidebar.pinSessionFailed',
      }))
    })
    expect(useSessionStore.getState().pinnedSessionIds).toEqual(['s-login', 's-release'])
  })

  it('preserves pinned sessions across phone session navigation and Back without reverting to bootstrap preferences', async () => {
    const preferencesRequest: Promise<DesktopUiPreferencesResponse> = Promise.resolve({
      exists: true,
      preferences: {
        schemaVersion: 10,
        projectDisplayNames: {},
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
          showTaskPanel: false,
          collapsed: false,
          motionEnabled: true,
          lastSessionId: null,
        },
        sidebar: {
          projectOrder: [],
          pinnedProjects: [],
          pinnedSessions: ['s-release'],
          hiddenProjects: [],
          projectOrganization: 'recentProject',
          projectSortBy: 'updatedAt',
        },
      },
    })

    const onPreferencesConsumed = vi.fn()
    render(
      <MobileShell
        layout="phone"
        preferencesRequest={preferencesRequest}
        onPreferencesConsumed={onPreferencesConsumed}
      />,
    )

    const list = await screen.findByTestId('mobile-session-list')
    await waitFor(() => {
      expect(within(list).getAllByRole('heading')[0]).toHaveTextContent('sidebar.taskGroup.pinned')
      expect(onPreferencesConsumed).toHaveBeenCalledWith(preferencesRequest)
    })

    // Pin s-login -> ['s-login', 's-release'].
    fireEvent.contextMenu(within(list).getByText('Fix login i18n').closest('button')!)
    fireEvent.click(within(screen.getByTestId('mobile-session-actions')).getByRole('menuitem', { name: 'sidebar.pinSession' }))
    await waitFor(() => {
      expect(mocks.setPinned).toHaveBeenLastCalledWith('s-login', true, undefined)
    })

    // Navigate into the chat session (unmounts MobileSessionBrowser) and go Back (remounts it with same prop).
    fireEvent.click(within(list).getByText('Fix login i18n'))
    expect(screen.getByTestId('routed-page')).toHaveTextContent('page for s-login')
    fireEvent.click(screen.getByTestId('mobile-back'))

    const remountedList = await screen.findByTestId('mobile-session-list')
    await act(async () => {
      await Promise.resolve()
    })
    const pinnedSection = within(remountedList).getAllByRole('region')[0]!
    expect(within(pinnedSection).getByRole('heading')).toHaveTextContent('sidebar.taskGroup.pinned')
    const pinnedButtons = within(pinnedSection).getAllByRole('button').map((button) => button.getAttribute('data-mobile-session-id'))
    expect(pinnedButtons).toEqual(['s-login', 's-release'])
    expect(JSON.parse(window.localStorage.getItem('cc-haha-sidebar-pinned-sessions') ?? '[]')).toEqual([
      's-login',
      's-release',
    ])

    // Subsequent unpin preserves s-login instead of writing back a reverted bootstrap list.
    fireEvent.contextMenu(within(remountedList).getByText('Draft release notes').closest('button')!)
    fireEvent.click(within(screen.getByTestId('mobile-session-actions')).getByRole('menuitem', { name: 'sidebar.unpinSession' }))
    await waitFor(() => {
      expect(mocks.setPinned).toHaveBeenLastCalledWith('s-release', false, undefined)
    })
    expect(useSessionStore.getState().pinnedSessionIds).toEqual(['s-login'])
  })

  it('still hydrates desktop hiddenProjects on LAN mobile after pinning a session before preferencesRequest resolves', async () => {
    seed({
      sessions: [
        session('s-visible', 'Visible Session', 5, '/work/visible'),
        session('s-hidden', 'Hidden Project Session', 10, '/work/hidden'),
      ],
    })
    let resolvePreferences!: (value: DesktopUiPreferencesResponse) => void
    const pendingPreferences = new Promise<DesktopUiPreferencesResponse>((resolve) => {
      resolvePreferences = resolve
    })
    const onPreferencesConsumed = vi.fn()
    render(
      <MobileShell
        layout="phone"
        preferencesRequest={pendingPreferences}
        onPreferencesConsumed={onPreferencesConsumed}
      />,
    )

    const list = await screen.findByTestId('mobile-session-list')
    fireEvent.contextMenu(within(list).getByText('Visible Session').closest('button')!)
    fireEvent.click(within(screen.getByTestId('mobile-session-actions')).getByRole('menuitem', { name: 'sidebar.pinSession' }))
    await waitFor(() => expect(mocks.setPinned).toHaveBeenCalledWith('s-visible', true, undefined))
    expect(onPreferencesConsumed).not.toHaveBeenCalled()

    await act(async () => {
      resolvePreferences({
        exists: true,
        preferences: {
          schemaVersion: 10,
          projectDisplayNames: {},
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
            showTaskPanel: false,
            collapsed: false,
            motionEnabled: true,
            lastSessionId: null,
          },
          sidebar: {
            projectOrder: [],
            pinnedProjects: [],
            pinnedSessions: [],
            hiddenProjects: ['/work/hidden'],
            projectOrganization: 'recentProject',
            projectSortBy: 'updatedAt',
          },
        },
      })
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(within(list).queryByText('Hidden Project Session')).not.toBeInTheDocument()
      expect(onPreferencesConsumed).toHaveBeenCalledWith(pendingPreferences)
    })
    expect(within(list).getAllByRole('heading')[0]).toHaveTextContent('sidebar.taskGroup.pinned')
    expect(within(list).getByText('Visible Session')).toBeInTheDocument()
  })

  it('paginates recent history on mount, loads project pages, retries on error, and releases on unmount', async () => {
    const olderRecent = session('s-older', 'Older recent session', 240, '/work/cc-haha')
    const moreProject = session('s-proj-2', 'Second media task', 180, '/work/media-crawler')
    mocks.listRecentHistory
      .mockResolvedValueOnce({ sessions: [], nextCursor: 'cursor-2' })
      .mockRejectedValueOnce(new Error('network blip'))
      .mockResolvedValueOnce({ sessions: [olderRecent], nextCursor: null })
    mocks.listProjectHistory.mockResolvedValueOnce({ sessions: [moreProject], nextCursor: null })

    seed({
      sessions: [
        session('s-login', 'Fix login i18n', 5, '/work/cc-haha'),
        session('s-crawl', 'Export comments', 60, '/work/media-crawler'),
      ],
    })
    useSessionStore.setState({
      projectSessionTotals: { '/work/media-crawler': 2 },
    })

    const { unmount } = renderShell()

    // Initial mount triggers loadMoreRecentSessions and shows "Load more".
    const loadMoreBtn = await screen.findByTestId('mobile-session-list-load-more')
    expect(mocks.listRecentHistory).toHaveBeenCalledTimes(1)

    // Failure shows retry footer, and retry loads the next page.
    fireEvent.click(loadMoreBtn)
    const errorBox = await screen.findByTestId('mobile-session-list-error')
    fireEvent.click(within(errorBox).getByRole('button', { name: 'common.retry' }))
    expect(await screen.findByText('Older recent session')).toBeInTheDocument()
    expect(screen.queryByTestId('mobile-session-list-load-more')).not.toBeInTheDocument()

    // Filtering to a project with unloaded sessions loads that project's history.
    fireEvent.click(screen.getByRole('button', { name: 'media-crawler' }))
    const projectLoadMore = await screen.findByTestId('mobile-session-list-load-more')
    fireEvent.click(projectLoadMore)
    expect(await screen.findByText('Second media task')).toBeInTheDocument()
    expect(mocks.listProjectHistory).toHaveBeenCalled()

    // Unmounting releases recentHistory.
    unmount()
    expect(useSessionStore.getState().recentHistory.initialized).toBe(false)
  })

  it('refetches sessions when live activity reports a running session missing from the store', async () => {
    mocks.live = [{ id: 's-missing-live', activityState: 'running' }]
    seed()
    const fetchSpy = useSessionStore.getState().fetchSessions as ReturnType<typeof vi.fn>

    renderShell()

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalled()
    })
  })

  it('derives MobileSessionBar running and waiting states consistently with live activity and background tasks', async () => {
    mocks.live = [{ id: 's-login', activityState: 'waiting' }]
    seed({
      tabs: [{ sessionId: 's-login', title: 'Fix login i18n', type: 'session', status: 'idle' }],
      activeTabId: 's-login',
    })

    renderShell()

    const bar = screen.getByTestId('mobile-top-bar')
    await waitFor(() => {
      expect(within(bar).getByText('mobile.session.waiting')).toBeInTheDocument()
    })

    // Authoritative local socket with a running background task switches bar to running.
    act(() => {
      useChatStore.setState({
        sessions: {
          's-login': {
            chatState: 'idle',
            connectionState: 'connected',
            pendingPermission: null,
            pendingPermissions: {},
            isPreparingTurn: false,
            cliRunState: 'idle',
            backgroundAgentTasks: {
              bg1: {
                taskId: 'bg1',
                status: 'running',
                taskType: 'local_bash',
                startedAt: 1,
                updatedAt: 1,
              },
            },
          } as never,
        },
      })
    })
    expect(within(bar).getByText('mobile.session.running')).toBeInTheDocument()
  })

  it('renders Git/PR/CI pills in MobileSessionRow and opens details bottom sheet from MobileSessionBar', async () => {
    const prStatus: SessionGitPrStatus = {
      sessionId: 's-login',
      workDir: '/work/cc-haha',
      isGitRepo: true,
      branch: 'feat/touch-h5-pr',
      defaultBranch: 'main',
      isDefaultBranch: false,
      isDetachedHead: false,
      headSha: 'abc1234',
      dirtyFiles: 2,
      ahead: 1,
      behind: 0,
      mergedLocally: false,
      repoFullName: 'example/repo',
      state: 'pr_ci_failed',
      updatedAt: Date.now(),
      ghAvailable: true,
      pr: {
        number: 42,
        title: 'Adapt Touch-H5 Git PR status',
        url: 'https://github.com/example/repo/pull/42',
        state: 'open',
        isDraft: false,
        baseBranch: 'main',
        headBranch: 'feat/touch-h5-pr',
        headSha: 'abc1234',
        mergedAt: null,
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'UNSTABLE',
        reviewDecision: null,
        canMerge: false,
        ciStatus: 'failing',
        checksSummary: {
          total: 2,
          passed: 1,
          failed: 1,
          pending: 0,
          failedNames: ['unit-tests'],
        },
        checks: [
          { name: 'lint', status: 'passing', workflow: 'CI', detailsUrl: null },
          { name: 'unit-tests', status: 'failing', workflow: 'CI', detailsUrl: 'https://github.com/example/repo/actions/1' },
        ],
      },
    }
    seed()
    mocks.getGitPrStatuses.mockResolvedValue({ statuses: { 's-login': prStatus } })

    renderShell()

    // Row displays the PR/CI pill once statuses arrive.
    const rowPill = await screen.findByTestId('mobile-git-pr-pill')
    expect(rowPill).toHaveAttribute('data-git-pr-state', 'pr_ci_failed')
    expect(rowPill).toHaveTextContent('#42')

    // Open session -> MobileSessionBar shows the tappable PR pill.
    fireEvent.click(screen.getByText('Fix login i18n').closest('button')!)
    const barPill = await screen.findByTestId('mobile-session-git-pr-pill')
    expect(barPill).toHaveTextContent('#42')

    // Tapping opens the compact bottom sheet with branch, PR title, checks, and Open PR action.
    fireEvent.click(barPill)
    const sheet = screen.getByTestId('mobile-git-pr-sheet')
    expect(sheet).toHaveTextContent('feat/touch-h5-pr')
    expect(sheet).toHaveTextContent('Adapt Touch-H5 Git PR status')
    expect(sheet).toHaveTextContent('unit-tests')

    fireEvent.click(screen.getByTestId('mobile-git-pr-open-link'))
    expect(mocks.openExternalHttpUrl).toHaveBeenCalledWith('https://github.com/example/repo/pull/42')
  })

  it('shows worktree badge in MobileSessionRow and worktree details in MobileGitPrSheet for clean worktrees', async () => {
    const worktreeDir = '/work/cc-haha/.claude/worktrees/desktop-main-65a5d856'
    const cleanWorktreeStatus: SessionGitPrStatus = {
      sessionId: 's-login',
      workDir: worktreeDir,
      isGitRepo: true,
      branch: 'main',
      defaultBranch: 'main',
      isDefaultBranch: true,
      isDetachedHead: false,
      headSha: 'abc1234',
      dirtyFiles: 0,
      ahead: 0,
      behind: 0,
      mergedLocally: false,
      repoFullName: 'example/repo',
      state: 'default_clean',
      updatedAt: Date.now(),
      ghAvailable: true,
      pr: null,
    }
    seed()
    useSessionStore.setState((state) => ({
      sessions: state.sessions.map((item) => (
        item.id === 's-login'
          ? { ...item, projectRoot: '/work/cc-haha', workDir: worktreeDir }
          : item
      )),
    }))
    mocks.getGitPrStatuses.mockResolvedValue({ statuses: { 's-login': cleanWorktreeStatus } })

    renderShell()

    expect(await screen.findByTestId('mobile-worktree-badge')).toHaveTextContent('sidebar.worktree')
    const rowPill = await screen.findByTestId('mobile-git-pr-pill')
    expect(rowPill).toHaveTextContent('main')

    fireEvent.click(screen.getByText('Fix login i18n').closest('button')!)
    const barPill = await screen.findByTestId('mobile-session-git-pr-pill')
    expect(barPill).toHaveTextContent('main')

    fireEvent.click(barPill)
    const sheet = screen.getByTestId('mobile-git-pr-sheet')
    expect(within(sheet).getByTestId('mobile-git-pr-sheet-worktree')).toHaveTextContent('desktop-main-65a5d856')
  })

  it('deduplicates shared main-workspace PR/CI pills across non-worktree rows in MobileSessionList', async () => {
    seed()
    const makeSharedPrStatus = (sessionId: string, updatedAt: number): SessionGitPrStatus => ({
      sessionId,
      workDir: '/work/cc-haha',
      isGitRepo: true,
      branch: 'release/v0.9.5',
      defaultBranch: 'main',
      isDefaultBranch: false,
      isDetachedHead: false,
      headSha: 'abc1234',
      dirtyFiles: 0,
      ahead: 0,
      behind: 0,
      mergedLocally: false,
      repoFullName: 'example/repo',
      state: 'pr_open_pending',
      updatedAt,
      ghAvailable: true,
      pr: {
        number: 2166,
        url: 'https://github.com/example/repo/pull/2166',
        title: 'release: v0.9.5',
        state: 'open',
        isDraft: false,
        baseBranch: 'main',
        headBranch: 'release/v0.9.5',
        headSha: 'abc1234',
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'BLOCKED',
        reviewDecision: null,
        canMerge: false,
        ciStatus: 'pending',
        checksSummary: { total: 20, passed: 5, failed: 0, pending: 15, failedNames: [] },
        checks: [],
        mergedAt: null,
      },
    })

    const existing = useSessionStore.getState().sessions
    const baseSession = existing.find((s) => s.id === 's-login')!
    useSessionStore.setState({
      sessions: [
        { ...baseSession, id: 's-main-new', title: 'Release newest', projectRoot: '/work/cc-haha', workDir: '/work/cc-haha', modifiedAt: '2026-05-15T12:00:00.000Z' },
        { ...baseSession, id: 's-main-old', title: 'Old main session', projectRoot: '/work/cc-haha', workDir: '/work/cc-haha', modifiedAt: '2026-05-15T10:00:00.000Z' },
      ],
    })
    mocks.getGitPrStatuses.mockResolvedValue({
      statuses: {
        's-main-new': makeSharedPrStatus('s-main-new', 2_000),
        's-main-old': makeSharedPrStatus('s-main-old', 1_000),
      },
    })

    renderShell()

    const pills = await screen.findAllByTestId('mobile-git-pr-pill')
    expect(pills).toHaveLength(1)
    expect(pills[0]).toHaveTextContent('#2166')
  })
})
