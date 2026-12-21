import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/workspace/useWorkspaceFileWatch', () => ({ useWorkspaceFileWatch: () => null }))

const mocks = vi.hoisted(() => ({
  closeSideChat: vi.fn(async () => {}),
  subscribeWorkspaceBrowserEvents: vi.fn(),
  releaseWorkspaceBrowserTab: vi.fn(),
  isWorkspaceBrowserAvailable: vi.fn(() => false),
  workspaceBrowserHost: {
    create: vi.fn(async () => ({ ok: true })),
    navigate: vi.fn(async () => ({ ok: true })),
    setVisible: vi.fn(async () => ({ ok: true })),
    close: vi.fn(async () => ({ ok: true })),
    message: vi.fn(async () => ({ ok: true })),
  },
}))

vi.mock('@/stores/sideChatStore', () => ({ useSideChatStore: { getState: () => ({ close: mocks.closeSideChat }) } }))
vi.mock('@/components/sideChat/SideChatSurface', () => ({ SideChatSurface: ({ sideChatId }: { sideChatId: string }) => <div data-testid="side-chat-surface">{sideChatId}</div> }))

vi.mock('../../lib/workspace/browserHost', () => ({
  subscribeWorkspaceBrowserEvents: mocks.subscribeWorkspaceBrowserEvents,
  releaseWorkspaceBrowserTab: mocks.releaseWorkspaceBrowserTab,
  isWorkspaceBrowserAvailable: mocks.isWorkspaceBrowserAvailable,
  workspaceBrowserHost: mocks.workspaceBrowserHost,
}))

vi.mock('../../pages/TerminalSettings', () => ({
  TerminalSettings: ({ testId }: { testId: string }) => <div data-testid={testId} />,
}))

vi.mock('../../api/sessions', () => ({
  sessionsApi: {
    getWorkspaceTree: vi.fn(async () => ({ state: 'ok', path: '', entries: [] })),
    getWorkspaceFile: vi.fn(async () => ({ state: 'ok', path: '', content: '', language: 'text', size: 0 })),
    getWorkspaceStatus: vi.fn(),
  },
}))

vi.mock('../../api/review', () => ({
  reviewApi: {
    getStatus: vi.fn(async () => ({
      state: 'ok',
      source: { kind: 'unstaged' },
      snapshot: 's1',
      files: [],
      untracked: [],
      totals: { additions: 0, deletions: 0, files: 0 },
    })),
    getDiff: vi.fn(),
    stage: vi.fn(),
    unstage: vi.fn(),
    stageHunk: vi.fn(),
    unstageHunk: vi.fn(),
    revert: vi.fn(),
  },
}))

import { useTabStore } from '../../stores/tabStore'
import { useBrowserUseStore } from '../../stores/browserUseStore'
import { useServerConnectionStore } from '../../stores/serverConnectionStore'
import { useWorkspaceBrowserStore } from '../../stores/workspaceBrowserStore'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { WorkspaceSurface, useBrowserUseEventBridge, useWorkspaceBrowserEventBridge } from './WorkspaceSurface'
import { browserHost } from '../../lib/desktopHost/browserHost'
import type { BrowserUseHostEvent } from '../../lib/desktopHost/types'
import { WorkspaceHeaderProvider } from '../layout/WorkspaceHeaderContext'
import { TabBar } from '../layout/TabBar'
import type { WorkspaceBrowserTab } from '../../lib/workspace/types'
import { registerSideChatSession, unregisterSideChatSession } from '../../lib/sideChatSessions'
import { installFakeBrowserGuests } from '../../test/fakeBrowserGuests'

const SESSION = 'session-a'

function renderSurface(props: Partial<Parameters<typeof WorkspaceSurface>[0]> = {}) {
  return render(
    <WorkspaceSurface sessionId={SESSION} dock="side" cwd="/repo" {...props} />,
  )
}

beforeEach(() => {
  useWorkspaceStore.setState({ bySession: {} })
  useTabStore.setState({ tabs: [], activeTabId: SESSION })
  mocks.subscribeWorkspaceBrowserEvents.mockReset()
  mocks.subscribeWorkspaceBrowserEvents.mockResolvedValue(() => {})
  mocks.releaseWorkspaceBrowserTab.mockClear()
  mocks.isWorkspaceBrowserAvailable.mockReturnValue(false)
  Object.values(mocks.workspaceBrowserHost).forEach(mock => mock.mockClear())
  disposeGuests = installFakeBrowserGuests()
})

let disposeGuests: () => void

afterEach(() => {
  cleanup()
  disposeGuests()
  vi.unstubAllGlobals()
})

it('leaves the first Files quick-open search focused after the parent consumes its focus request', async () => {
  useWorkspaceStore.getState().openTarget(SESSION, { kind: 'file', path: '' }, { preview: true })
  renderSurface()
  await act(async () => { await Promise.resolve() })
  expect(screen.getByRole('searchbox')).toHaveFocus()
})

it('reveals successful navigation and ignores old failures and stopped error documents', async () => {
  const tabId = useWorkspaceStore.getState().openTarget(SESSION, { kind: 'browser', url: 'https://bad.test/' })!
  const browserTabId = (useWorkspaceStore.getState().getTab(SESSION, tabId) as WorkspaceBrowserTab).browserTabId
  renderHook(() => useWorkspaceBrowserEventBridge(true))
  await act(async () => { await Promise.resolve() })
  const emitEvent = (event: unknown) => act(() => { mocks.subscribeWorkspaceBrowserEvents.mock.calls[0]![0](event) })
  emitEvent({ type: 'failed', tabId: browserTabId, url: 'https://bad.test/', errorCode: -105, errorDescription: 'NAME_NOT_RESOLVED', navigationId: 1 })
  const state = { type: 'state', tabId: browserTabId, url: 'https://bad.test/', title: '', canGoBack: true, canGoForward: true, loading: false, navigationId: 1, navigationOutcome: 'failed' }
  emitEvent(state)
  expect(useWorkspaceStore.getState().getTab(SESSION, tabId)).toMatchObject({ loadError: 'NAME_NOT_RESOLVED' })
  emitEvent({ ...state, navigationId: 2, navigationOutcome: 'pending', loading: true })
  emitEvent({ ...state, navigationId: 2, navigationOutcome: 'succeeded', url: 'https://good.test/' })
  expect(useWorkspaceStore.getState().getTab(SESSION, tabId)).toMatchObject({ loadError: null, url: 'https://good.test/' })
  emitEvent({ type: 'failed', tabId: browserTabId, url: 'https://bad.test/', errorCode: -105, errorDescription: 'LATE', navigationId: 1 })
  emitEvent({ ...state, navigationId: 1 })
  expect(useWorkspaceStore.getState().getTab(SESSION, tabId)).toMatchObject({ loadError: null, url: 'https://good.test/' })
})

it('reloads a crashed page in place but rebuilds a page whose guest was lost', async () => {
  mocks.isWorkspaceBrowserAvailable.mockReturnValue(true)
  const tabId = useWorkspaceStore.getState().openTarget(SESSION, { kind: 'browser', url: 'https://lost.test/' })!
  const browserTabId = (useWorkspaceStore.getState().getTab(SESSION, tabId) as WorkspaceBrowserTab).browserTabId
  renderSurface()
  await waitFor(() => expect(screen.getByTestId('workspace-browser-address')).toBeEnabled())
  renderHook(() => useWorkspaceBrowserEventBridge(true))
  await act(async () => { await Promise.resolve() })
  const emitEvent = (event: unknown) => act(() => { mocks.subscribeWorkspaceBrowserEvents.mock.calls[0]![0](event) })
  const [firstGuest] = Array.from(document.querySelectorAll('webview'))

  // A crashed guest still exists: retrying reloads it.
  emitEvent({ type: 'destroyed', tabId: browserTabId, reason: 'crashed' })
  expect(screen.getByRole('alert')).toBeInTheDocument()
  expect(firstGuest!.isConnected).toBe(true)

  // A lost guest is gone: retrying must build and register a new page.
  emitEvent({ type: 'destroyed', tabId: browserTabId, reason: 'closed' })
  expect(firstGuest!.isConnected).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await waitFor(() => expect(mocks.workspaceBrowserHost.create).toHaveBeenCalledTimes(2))
  const [first, second] = mocks.workspaceBrowserHost.create.mock.calls as unknown as Array<[string, { webContentsId: number, url?: string }]>
  expect(second![1].webContentsId).not.toBe(first![1].webContentsId)
  expect(second![1].url).toBe('https://lost.test/')
})

it('handles suspended and resource-limit destroyed events appropriately', async () => {
  mocks.isWorkspaceBrowserAvailable.mockReturnValue(true)
  const tabId = useWorkspaceStore.getState().openTarget(SESSION, { kind: 'browser', url: 'https://heavy.test/' })!
  const browserTabId = (useWorkspaceStore.getState().getTab(SESSION, tabId) as WorkspaceBrowserTab).browserTabId
  renderSurface()
  await waitFor(() => expect(screen.getByTestId('workspace-browser-address')).toBeEnabled())
  renderHook(() => useWorkspaceBrowserEventBridge(true))
  await act(async () => { await Promise.resolve() })
  const emitEvent = (event: unknown) => act(() => { mocks.subscribeWorkspaceBrowserEvents.mock.calls[0]![0](event) })

  // Idle suspension disposes the guest without setting a scary loadError.
  emitEvent({ type: 'destroyed', tabId: browserTabId, reason: 'suspended' })
  expect(useWorkspaceStore.getState().getTab(SESSION, tabId)).toMatchObject({ loadError: null })

  // Resource-limit termination disposes the guest and displays the resource-limit error with retry.
  emitEvent({ type: 'destroyed', tabId: browserTabId, reason: 'resource-limit' })
  expect(screen.getByRole('alert')).toHaveTextContent('memory or CPU')
  expect(document.querySelectorAll('webview').length).toBe(0)
})

it('updates downloads after close without resurrecting page state', async () => {
  const tabId = useWorkspaceStore.getState().openTarget(SESSION, { kind: 'browser' })!
  const browserTabId = (useWorkspaceStore.getState().getTab(SESSION, tabId) as WorkspaceBrowserTab).browserTabId
  renderHook(() => useWorkspaceBrowserEventBridge(true))
  await act(async () => { await Promise.resolve() })
  useWorkspaceStore.getState().closeTab(SESSION, tabId)
  useWorkspaceBrowserStore.getState().forgetTab(browserTabId)
  act(() => {
    const emitEvent = mocks.subscribeWorkspaceBrowserEvents.mock.calls[0]![0]
    emitEvent({ type: 'state', tabId: browserTabId, url: 'https://late.test/', title: 'late', loading: false, canGoBack: false, canGoForward: false })
    emitEvent({ type: 'download', tabId: browserTabId, download: { id: 'closed-download', filename: 'saved.pdf', savePath: '/tmp/saved.pdf', receivedBytes: 10, totalBytes: 10, state: 'completed' } })
  })
  expect(useWorkspaceBrowserStore.getState().pageByTabId[browserTabId]).toBeUndefined()
  expect(useWorkspaceBrowserStore.getState().downloads.find(item => item.id === 'closed-download')).toMatchObject({ state: 'completed' })
  expect(useWorkspaceStore.getState().getTab(SESSION, tabId)).toBeNull()
})

describe('WorkspaceSurface', () => {
  it('shows the four-entry launcher when the workspace is empty', () => {
    renderSurface()
    expect(screen.getByTestId('workspace-launcher')).toBeInTheDocument()
    // Reference: the first-open invitation has no empty tab row or + button.
    expect(screen.queryByTestId('workspace-tab-strip-side')).not.toBeInTheDocument()
  })

  it('opens the chosen kind from the launcher', () => {
    renderSurface()
    act(() => {
      fireEvent.click(screen.getByTestId('workspace-launcher-terminal'))
    })

    const tabs = useWorkspaceStore.getState().getTabs(SESSION, 'side')
    expect(tabs).toHaveLength(1)
    expect(tabs[0]).toMatchObject({ kind: 'terminal', cwd: '/repo' })
  })

  it.each(['side', 'bottom'] as const)('opens a non-replacing menu from + in the %s dock', (dock) => {
    const id = useWorkspaceStore.getState().openTarget(SESSION, { kind: 'terminal', cwd: '/repo', dock })!
    renderSurface({ dock })
    const content = screen.getByTestId(`workspace-terminal-${id}`)
    const add = screen.getByTestId(`workspace-add-tab-${dock}`)
    fireEvent.click(add)
    const menu = screen.getByRole('menu', { name: 'Open in workspace' })
    expect(menu).toHaveStyle({ position: 'fixed' })
    expect(within(menu).getAllByRole('menuitem')).toHaveLength(dock === 'side' ? 5 : 4)
    expect(screen.getByTestId(`workspace-terminal-${id}`)).toBe(content)
    expect(content).toBeVisible()
    expect(add).toHaveAttribute('aria-expanded', 'true')
    expect(add).toHaveAttribute('aria-controls', menu.id)
    expect(screen.queryByTestId('workspace-picker-cancel')).toBeNull()
  })

  it('re-opens the picker from the plus button and leaves no empty tab if nothing is chosen', () => {
    renderSurface()
    act(() => {
      fireEvent.click(screen.getByTestId('workspace-launcher-terminal'))
    })
    expect(screen.queryByTestId('workspace-launcher')).toBeNull()

    act(() => {
      fireEvent.click(screen.getByTestId('workspace-add-tab-side'))
    })
    expect(screen.getByTestId('workspace-add-menu')).toBeInTheDocument()
    // Cancelling by choosing nothing must not leave a placeholder behind.
    expect(useWorkspaceStore.getState().getTabs(SESSION, 'side')).toHaveLength(1)
  })

  it('closes the menu on a second plus click without changing the active resource', () => {
    renderSurface()
    act(() => { fireEvent.click(screen.getByTestId('workspace-launcher-terminal')) })
    act(() => { fireEvent.click(screen.getByTestId('workspace-add-tab-side')) })
    expect(screen.getByTestId('workspace-add-menu')).toBeInTheDocument()

    act(() => { fireEvent.click(screen.getByTestId('workspace-add-tab-side')) })

    // A second + click closes its menu; it must not create a placeholder tab.
    expect(screen.queryByTestId('workspace-add-menu')).toBeNull()
    expect(screen.getByTestId('workspace-terminal-host-1')).toBeInTheDocument()
    expect(useWorkspaceStore.getState().getTabs(SESSION, 'side')).toHaveLength(1)
    expect(screen.getByTestId('workspace-add-tab-side')).toHaveFocus()
  })

  it('cancels the picker when an existing tab is chosen instead', () => {
    renderSurface()
    act(() => { fireEvent.click(screen.getByTestId('workspace-launcher-terminal')) })
    const terminalTabId = useWorkspaceStore.getState().getTabs(SESSION, 'side')[0]!.id
    act(() => { fireEvent.click(screen.getByTestId('workspace-add-tab-side')) })

    act(() => { fireEvent.click(screen.getByTestId(`workspace-tab-${terminalTabId}`)) })

    expect(screen.queryByTestId('workspace-add-menu')).toBeNull()
  })

  it('keeps the Files search focused after a menu selection has finished cleaning up', async () => {
    useWorkspaceStore.getState().openTarget(SESSION, { kind: 'terminal', cwd: '/repo' })
    renderSurface()
    const add = screen.getByTestId('workspace-add-tab-side')
    fireEvent.click(add)
    fireEvent.click(screen.getByTestId('workspace-menu-file'))

    await waitFor(() => { expect(screen.getByRole('searchbox')).toHaveFocus() })
    await act(async () => { await Promise.resolve() })
    expect(screen.getByRole('searchbox')).toHaveFocus()
    expect(add).not.toHaveFocus()
    expect(screen.queryByTestId('workspace-add-menu')).toBeNull()
    expect(useWorkspaceStore.getState().getActiveTab(SESSION, 'side')).toMatchObject({ kind: 'file', path: '' })
  })

  it('leaves focus in the browser panel after opening it from the menu on a Web host', async () => {
    useWorkspaceStore.getState().openTarget(SESSION, { kind: 'terminal', cwd: '/repo' })
    renderSurface()
    const add = screen.getByTestId('workspace-add-tab-side')
    fireEvent.click(add)
    fireEvent.click(screen.getByTestId('workspace-menu-browser'))

    // The Web host has no native address bar; it must still focus the new
    // browser panel rather than the menu's old + trigger.
    await waitFor(() => { expect(screen.getByRole('tabpanel')).toHaveFocus() })
    await act(async () => { await Promise.resolve() })
    expect(screen.getByRole('tabpanel')).toHaveFocus()
    expect(add).not.toHaveFocus()
    expect(screen.queryByTestId('workspace-add-menu')).toBeNull()
    expect(useWorkspaceStore.getState().getActiveTab(SESSION, 'side')).toMatchObject({ kind: 'browser', url: null })
  })

  it('keeps a live browser component and its address draft while its plus menu opens and closes', async () => {
    mocks.isWorkspaceBrowserAvailable.mockReturnValue(true)
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
      unobserve() {}
    })
    const tabId = useWorkspaceStore.getState().openTarget(SESSION, { kind: 'browser', url: 'https://fixture.test/current' })!
    const tab = useWorkspaceStore.getState().getTab(SESSION, tabId) as WorkspaceBrowserTab
    renderSurface()
    const address = await screen.findByTestId('workspace-browser-address')
    await waitFor(() => { expect(address).toBeEnabled() })
    const toolbar = screen.getByTestId('workspace-browser-toolbar')
    const draft = 'https://fixture.test/not-yet-submitted'
    fireEvent.change(address, { target: { value: draft } })
    const add = screen.getByTestId('workspace-add-tab-side')
    fireEvent.click(add)

    expect(screen.getByTestId('workspace-browser-toolbar')).toBe(toolbar)
    expect(screen.getByTestId('workspace-browser-address')).toBe(address)
    expect(address).toHaveValue(draft)
    await act(async () => { await Promise.resolve() })
    fireEvent.keyDown(screen.getByTestId('workspace-add-menu'), { key: 'Escape' })
    await act(async () => { await Promise.resolve() })

    expect(screen.queryByTestId('workspace-add-menu')).toBeNull()
    expect(screen.getByTestId('workspace-browser-toolbar')).toBe(toolbar)
    expect(address).toHaveValue(draft)
    expect(add).toHaveFocus()
    expect(mocks.workspaceBrowserHost.create).toHaveBeenCalledTimes(1)
    expect(mocks.workspaceBrowserHost.create).toHaveBeenCalledWith(tab.browserTabId, expect.objectContaining({ storageId: tab.storageId }))
    expect(mocks.workspaceBrowserHost.close).not.toHaveBeenCalled()
    expect(mocks.releaseWorkspaceBrowserTab).not.toHaveBeenCalled()
    expect(useWorkspaceStore.getState().getTabs(SESSION, 'side')).toEqual([tab])
  })

  it.each(['review', 'file', 'terminal'] as const)('retains an existing blank browser when the side plus menu opens %s', async (kind) => {
    mocks.isWorkspaceBrowserAvailable.mockReturnValue(true)
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
      unobserve() {}
    })
    const tabId = useWorkspaceStore.getState().openTarget(SESSION, { kind: 'browser' })!
    const tab = useWorkspaceStore.getState().getTab(SESSION, tabId) as WorkspaceBrowserTab
    renderSurface()
    const address = await screen.findByTestId('workspace-browser-address')
    await waitFor(() => { expect(address).toBeEnabled() })
    const draft = 'https://fixture.test/unsubmitted-address'
    fireEvent.change(address, { target: { value: draft } })
    fireEvent.click(screen.getByTestId('workspace-add-tab-side'))
    expect(address).toHaveValue(draft)

    fireEvent.click(screen.getByTestId(`workspace-menu-${kind}`))
    await waitFor(() => {
      expect(useWorkspaceStore.getState().getActiveTab(SESSION, 'side')).toMatchObject({ kind })
    })

    // A plus menu creates a separate resource. Only a New Tab page's own
    // launcher may replace that page; an unset committed URL does not make a
    // user's existing browser an expendable placeholder.
    expect(useWorkspaceStore.getState().getTab(SESSION, tabId)).toEqual(tab)
    expect(useWorkspaceStore.getState().getTabs(SESSION, 'side')).toHaveLength(2)
    expect(mocks.releaseWorkspaceBrowserTab).not.toHaveBeenCalled()
    expect(mocks.workspaceBrowserHost.close).not.toHaveBeenCalled()
    expect(screen.queryByTestId('workspace-add-menu')).toBeNull()
  })

  it('offers all four content kinds in the bottom dock', () => {
    render(<WorkspaceSurface sessionId={SESSION} dock="bottom" cwd="/repo" />)

    for (const kind of ['review', 'terminal', 'browser', 'file']) {
      expect(screen.getByTestId(`workspace-launcher-${kind}`)).toBeEnabled()
    }
  })

  it('keeps the bottom review entry disabled outside a Git repository', () => {
    renderSurface({ dock: 'bottom', reviewUnavailableReason: 'Not a Git repository' })
    expect(screen.getByTestId('workspace-launcher-review')).toBeDisabled()
    expect(screen.getByTestId('workspace-launcher-review')).toHaveTextContent('Not a Git repository')
    expect(screen.getByTestId('workspace-launcher-browser')).toBeEnabled()
  })

  it.each(['side', 'bottom'] as const)('adds independent terminals to the %s dock while keeping the other dock intact', (dock) => {
    const otherDock = dock === 'side' ? 'bottom' : 'side'
    const existingId = useWorkspaceStore.getState().openTarget(SESSION, { kind: 'terminal', cwd: '/repo', dock: otherDock })!
    const existing = useWorkspaceStore.getState().getTab(SESSION, existingId)
    renderSurface({ dock })

    for (let index = 0; index < 3; index += 1) {
      if (index > 0) fireEvent.click(screen.getByTestId(`workspace-add-tab-${dock}`))
      fireEvent.click(screen.getByTestId(index === 0 ? 'workspace-launcher-terminal' : 'workspace-menu-terminal'))
      const tabs = useWorkspaceStore.getState().getTabs(SESSION, dock)
      const active = useWorkspaceStore.getState().getActiveTab(SESSION, dock)
      expect(tabs).toHaveLength(index + 1)
      expect(active).toMatchObject({ id: tabs.at(-1)?.id, kind: 'terminal', dock, cwd: '/repo' })
      expect(screen.getByTestId(`workspace-terminal-${active!.id}`)).toBeInTheDocument()
      expect(screen.queryByTestId('workspace-add-menu')).toBeNull()
    }

    const terminals = useWorkspaceStore.getState().getTabs(SESSION, dock)
    expect(new Set(terminals.map(tab => tab.kind === 'terminal' ? tab.runtimeId : null)).size).toBe(3)
    expect(useWorkspaceStore.getState().getTabs(SESSION, otherDock)).toEqual([existing])
    expect(useWorkspaceStore.getState().getSession(SESSION)).toMatchObject({ layout: 'split', bottomOpen: true })
  })

  it.each(['review', 'browser', 'file'] as const)('opens %s from the bottom plus in the side dock and preserves its terminal', async (kind) => {
    const terminalId = useWorkspaceStore.getState().openTarget(SESSION, { kind: 'terminal', cwd: '/repo', dock: 'bottom' })!
    const terminal = useWorkspaceStore.getState().getTab(SESSION, terminalId)
    renderSurface({ dock: 'bottom' })
    fireEvent.click(screen.getByTestId('workspace-add-tab-bottom'))
    fireEvent.click(screen.getByTestId(`workspace-menu-${kind}`))
    await act(async () => { await Promise.resolve() })

    expect(useWorkspaceStore.getState().getActiveTab(SESSION, 'side')).toMatchObject({ kind, dock: 'side' })
    expect(useWorkspaceStore.getState().getSession(SESSION)).toMatchObject({ layout: 'split', bottomOpen: true, activeBottomTabId: terminalId })
    expect(useWorkspaceStore.getState().getTabs(SESSION, 'bottom')).toEqual([terminal])
    expect(screen.getByTestId(`workspace-terminal-${terminalId}`)).toBeInTheDocument()
    expect(screen.queryByTestId('workspace-add-menu')).toBeNull()
  })

  it('does not consume a side browser placeholder when review is chosen from the bottom picker', () => {
    const browserId = useWorkspaceStore.getState().openTarget(SESSION, { kind: 'browser' })!
    const browser = useWorkspaceStore.getState().getTab(SESSION, browserId)
    useWorkspaceStore.getState().openTarget(SESSION, { kind: 'terminal', cwd: '/repo', dock: 'bottom' })
    renderSurface({ dock: 'bottom' })
    fireEvent.click(screen.getByTestId('workspace-add-tab-bottom'))
    fireEvent.click(screen.getByTestId('workspace-menu-review'))

    // An unrelated bottom picker must not close a side page whose first URL
    // has not committed yet, even though the host still describes it as blank.
    expect(useWorkspaceStore.getState().getTab(SESSION, browserId)).toEqual(browser)
    expect(useWorkspaceStore.getState().getTabs(SESSION, 'side')).toHaveLength(2)
    expect(mocks.releaseWorkspaceBrowserTab).not.toHaveBeenCalled()
  })

  it('cancels a bottom picker without adding a resource and keeps both active tabs', () => {
    const sideId = useWorkspaceStore.getState().openTarget(SESSION, { kind: 'terminal', cwd: '/repo', dock: 'side' })!
    const bottomId = useWorkspaceStore.getState().openTarget(SESSION, { kind: 'terminal', cwd: '/repo', dock: 'bottom' })!
    render(<><WorkspaceSurface sessionId={SESSION} dock="side" cwd="/repo" /><WorkspaceSurface sessionId={SESSION} dock="bottom" cwd="/repo" /></>)
    fireEvent.click(screen.getByTestId('workspace-add-tab-bottom'))
    const bottom = within(screen.getByTestId('workspace-surface-bottom'))
    expect(screen.getByTestId('workspace-menu-browser')).toBeInTheDocument()
    fireEvent.keyDown(screen.getByTestId('workspace-add-menu'), { key: 'Escape' })

    expect(screen.queryByTestId('workspace-add-menu')).toBeNull()
    expect(bottom.getByTestId('workspace-add-tab-bottom')).toHaveFocus()
    expect(useWorkspaceStore.getState().getSession(SESSION)).toMatchObject({ activeSideTabId: sideId, activeBottomTabId: bottomId })
    expect(screen.getByTestId(`workspace-terminal-${sideId}`)).toBeInTheDocument()
    expect(screen.getByTestId(`workspace-terminal-${bottomId}`)).toBeInTheDocument()
    expect(useWorkspaceStore.getState().getSession(SESSION).tabs).toHaveLength(2)
  })

  it('dismisses the picker on session changes without leaking it into the next session', () => {
    const otherSession = 'session-b'
    useWorkspaceStore.getState().openTarget(SESSION, { kind: 'terminal', cwd: '/repo', dock: 'bottom' })
    const otherId = useWorkspaceStore.getState().openTarget(otherSession, { kind: 'terminal', cwd: '/other', dock: 'bottom' })!
    const { rerender } = renderSurface({ dock: 'bottom' })
    fireEvent.click(screen.getByTestId('workspace-add-tab-bottom'))
    expect(screen.getByTestId('workspace-add-menu')).toBeInTheDocument()

    act(() => { useTabStore.setState({ activeTabId: otherSession }) })
    rerender(<WorkspaceSurface sessionId={otherSession} dock="bottom" cwd="/other" />)
    expect(screen.queryByTestId('workspace-add-menu')).toBeNull()
    expect(screen.getByTestId(`workspace-terminal-${otherId}`)).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('workspace-add-tab-bottom'))
    fireEvent.click(screen.getByTestId('workspace-menu-terminal'))
    expect(useWorkspaceStore.getState().getTabs(otherSession, 'bottom')).toHaveLength(2)
    expect(useWorkspaceStore.getState().getActiveTab(otherSession, 'bottom')).toMatchObject({ cwd: '/other' })
    expect(useWorkspaceStore.getState().getTabs(SESSION, 'bottom')).toHaveLength(1)
  })

  it('dismisses the chooser when its bottom dock is hidden and reopened', () => {
    const terminalId = useWorkspaceStore.getState().openTarget(SESSION, { kind: 'terminal', cwd: '/repo', dock: 'bottom' })!
    const { rerender } = renderSurface({ dock: 'bottom' })
    fireEvent.click(screen.getByTestId('workspace-add-tab-bottom'))
    expect(screen.getByTestId('workspace-add-menu')).toBeInTheDocument()

    rerender(<WorkspaceSurface sessionId={SESSION} dock="bottom" cwd="/repo" visible={false} />)
    rerender(<WorkspaceSurface sessionId={SESSION} dock="bottom" cwd="/repo" visible />)

    expect(screen.queryByTestId('workspace-add-menu')).toBeNull()
    expect(screen.getByTestId(`workspace-terminal-${terminalId}`)).toBeInTheDocument()
    expect(useWorkspaceStore.getState().getTabs(SESSION, 'bottom')).toHaveLength(1)
  })

  it.each(['side', 'bottom'] as const)('leaves window layout controls out of the %s resource strip', (dock) => {
    useWorkspaceStore.getState().openTarget(SESSION, { kind: 'terminal', cwd: '/repo', dock })
    renderSurface({ dock })
    expect(screen.getByTestId(`workspace-add-tab-${dock}`)).toBeInTheDocument()
    expect(screen.queryByTestId('workspace-toggle-side')).not.toBeInTheDocument()
    expect(screen.queryByTestId('workspace-toggle-bottom')).not.toBeInTheDocument()
    expect(screen.queryByTestId('workspace-toggle-fullscreen')).not.toBeInTheDocument()
    expect(screen.queryByTestId('workspace-hide-bottom')).not.toBeInTheDocument()
  })

  it('keeps side and bottom resource tabs inside their own compact h-10 surfaces instead of crowding the window TabBar', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
    const sideId = useWorkspaceStore.getState().openTarget(SESSION, { kind: 'terminal', cwd: '/repo', dock: 'side' })!
    useWorkspaceStore.getState().openTarget(SESSION, { kind: 'terminal', cwd: '/repo', dock: 'bottom' })
    render(<WorkspaceHeaderProvider>
      <TabBar />
      <WorkspaceSurface sessionId={SESSION} dock="side" cwd="/repo" />
      <WorkspaceSurface sessionId={SESSION} dock="bottom" cwd="/repo" />
    </WorkspaceHeaderProvider>)
    const header = screen.getByTestId('workspace-window-header')
    const sideSurface = screen.getByTestId('workspace-surface-side')
    const bottomSurface = screen.getByTestId('workspace-surface-bottom')

    // Side tabs stay decoupled inside WorkspaceSurface with a compact h-10
    // hairline header so the top 52px TabBar never crowds.
    expect(within(header).queryByTestId('workspace-tab-strip-side')).toBeNull()
    expect(screen.queryByTestId('workspace-header-slot')).toBeNull()
    expect(within(header).getByTestId('workspace-toggle-side')).toBeInTheDocument()

    const sideStrip = within(sideSurface).getByTestId('workspace-tab-strip-side')
    expect(sideStrip).toHaveClass('h-10', 'border-b')
    expect(sideStrip).not.toHaveAttribute('data-desktop-drag-region')
    expect(within(sideSurface).getByRole('tablist')).toBeInTheDocument()
    expect(within(bottomSurface).getByRole('tablist')).toBeInTheDocument()

    const content = sideSurface.querySelector('[role="tabpanel"]')
    act(() => useWorkspaceStore.getState().toggleFullscreen(SESSION))
    expect(sideSurface.querySelector('[role="tabpanel"]')).toBe(content)

    fireEvent.click(within(sideSurface).getByTestId('workspace-add-tab-side'))
    expect(screen.getByRole('menu')).toBeInTheDocument()
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.getByTestId('workspace-add-tab-side')).toHaveFocus()

    act(() => useWorkspaceStore.getState().closeTab(SESSION, sideId))
    expect(within(sideSurface).queryByRole('tablist')).toBeNull()
    expect(screen.getByTestId('workspace-launcher')).toBeInTheDocument()
    await act(async () => { await Promise.resolve() })
  })

  it('renders only the active tab and switches content on activation', () => {
    renderSurface()
    act(() => { fireEvent.click(screen.getByTestId('workspace-launcher-terminal')) })
    act(() => { fireEvent.click(screen.getByTestId('workspace-add-tab-side')) })
    act(() => { fireEvent.click(screen.getByTestId('workspace-menu-review')) })

    expect(screen.getByTestId('workspace-review-toolbar')).toBeInTheDocument()
    expect(screen.queryByTestId('workspace-terminal-host-1')).toBeNull()

    const terminalTabId = useWorkspaceStore.getState().getTabs(SESSION, 'side')[0]!.id
    act(() => { fireEvent.click(screen.getByTestId(`workspace-tab-${terminalTabId}`)) })

    expect(screen.getByTestId('workspace-terminal-host-1')).toBeInTheDocument()
  })
})

describe('useWorkspaceBrowserEventBridge', () => {
  function emit(event: unknown) {
    const handler = mocks.subscribeWorkspaceBrowserEvents.mock.calls.at(-1)?.[0] as
      | ((value: unknown) => void)
      | undefined
    act(() => { handler?.(event) })
  }

  it('records a committed navigation on the tab that owns the page', async () => {
    const tabId = useWorkspaceStore.getState().openTarget(SESSION, { kind: 'browser' })!
    const browserTabId = (useWorkspaceStore.getState().getTab(SESSION, tabId) as WorkspaceBrowserTab).browserTabId

    renderHook(() => useWorkspaceBrowserEventBridge(true))
    await act(async () => { await Promise.resolve() })

    emit({
      type: 'state',
      tabId: browserTabId,
      url: 'http://localhost:3000/',
      title: 'Dev',
      canGoBack: false,
      canGoForward: false,
      loading: false,
    })

    expect(useWorkspaceStore.getState().getTab(SESSION, tabId))
      .toMatchObject({ url: 'http://localhost:3000/', title: 'Dev' })
  })

  it('turns a popup into a sibling tab rather than an OS window', async () => {
    const tabId = useWorkspaceStore.getState().openTarget(SESSION, { kind: 'browser' })!
    const browserTabId = (useWorkspaceStore.getState().getTab(SESSION, tabId) as WorkspaceBrowserTab).browserTabId

    renderHook(() => useWorkspaceBrowserEventBridge(true))
    await act(async () => { await Promise.resolve() })

    emit({ type: 'new-window', tabId: browserTabId, url: 'https://example.test/popup' })

    const tabs = useWorkspaceStore.getState().getTabs(SESSION, 'side')
    expect(tabs).toHaveLength(2)
    expect(tabs[1]).toMatchObject({ kind: 'browser', url: 'https://example.test/popup' })
  })

  it('keeps a failure on the page that failed', async () => {
    const first = useWorkspaceStore.getState().openTarget(SESSION, { kind: 'browser', url: 'http://a.test/' })!
    const second = useWorkspaceStore.getState().openTarget(SESSION, { kind: 'browser', url: 'http://b.test/' })!
    const firstBrowserTabId = (useWorkspaceStore.getState().getTab(SESSION, first) as WorkspaceBrowserTab).browserTabId

    renderHook(() => useWorkspaceBrowserEventBridge(true))
    await act(async () => { await Promise.resolve() })

    emit({
      type: 'failed',
      tabId: firstBrowserTabId,
      url: 'http://a.test/',
      errorCode: -105,
      errorDescription: 'NAME_NOT_RESOLVED',
    })

    expect(useWorkspaceStore.getState().getTab(SESSION, first))
      .toMatchObject({ loadError: 'NAME_NOT_RESOLVED' })
    expect(useWorkspaceStore.getState().getTab(SESSION, second)).toMatchObject({ loadError: null })
  })

  it('routes an event to the task that owns the page, not the task on screen', async () => {
    const OTHER = 'session-b'
    const backgroundTab = useWorkspaceStore.getState().openTarget(OTHER, { kind: 'browser' })!
    const backgroundBrowserTabId = (useWorkspaceStore.getState()
      .getTab(OTHER, backgroundTab) as WorkspaceBrowserTab).browserTabId
    // `session-a` is the foreground task throughout.
    useTabStore.setState({ tabs: [], activeTabId: SESSION })

    renderHook(() => useWorkspaceBrowserEventBridge(true))
    await act(async () => { await Promise.resolve() })

    emit({
      type: 'state',
      tabId: backgroundBrowserTabId,
      url: 'http://background.test/',
      title: 'Background',
      canGoBack: false,
      canGoForward: false,
      loading: false,
    })

    // Routing by the foreground task would silently drop this.
    expect(useWorkspaceStore.getState().getTab(OTHER, backgroundTab))
      .toMatchObject({ url: 'http://background.test/', title: 'Background' })
  })

  it('opens a popup in the task whose page asked for it', async () => {
    const OTHER = 'session-b'
    const backgroundTab = useWorkspaceStore.getState().openTarget(OTHER, { kind: 'browser' })!
    const backgroundBrowserTabId = (useWorkspaceStore.getState()
      .getTab(OTHER, backgroundTab) as WorkspaceBrowserTab).browserTabId
    useTabStore.setState({ tabs: [], activeTabId: SESSION })

    renderHook(() => useWorkspaceBrowserEventBridge(true))
    await act(async () => { await Promise.resolve() })

    emit({ type: 'new-window', tabId: backgroundBrowserTabId, url: 'https://popup.test/' })

    // A background page's popup must not appear in the task the user is reading.
    expect(useWorkspaceStore.getState().getTabs(SESSION, 'side')).toHaveLength(0)
    expect(useWorkspaceStore.getState().getTabs(OTHER, 'side')).toHaveLength(2)
  })

  it('drops an event for a page that has already been closed', async () => {
    const first = useWorkspaceStore.getState().openTarget(SESSION, { kind: 'browser', url: 'http://a.test/' })!
    const closedBrowserTabId = (useWorkspaceStore.getState().getTab(SESSION, first) as WorkspaceBrowserTab).browserTabId
    useWorkspaceStore.getState().closeTab(SESSION, first)
    const second = useWorkspaceStore.getState().openTarget(SESSION, { kind: 'browser', url: 'http://b.test/' })!

    renderHook(() => useWorkspaceBrowserEventBridge(true))
    await act(async () => { await Promise.resolve() })

    emit({
      type: 'state',
      tabId: closedBrowserTabId,
      url: 'http://a.test/late',
      title: 'Late',
      canGoBack: false,
      canGoForward: false,
      loading: false,
    })

    // The slot the closed page occupied now belongs to another page; a late
    // event must not repaint it.
    expect(useWorkspaceStore.getState().getTab(SESSION, second)).toMatchObject({ url: 'http://b.test/' })
  })
})

describe('useBrowserUseEventBridge', () => {
  it('completes the first ensure-tab cleanly while WorkspaceBrowserTab mounts concurrently for the new tab', async () => {
    let listener: ((event: BrowserUseHostEvent) => void) | null = null
    const reportTabReady = vi.fn().mockResolvedValue(undefined)
    mocks.isWorkspaceBrowserAvailable.mockReturnValue(true)
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
      unobserve() {}
    })
    window.desktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
      browserUse: {
        ...browserHost.browserUse,
        reportTabReady,
        onEvent: async (handler) => {
          listener = handler
          return () => { listener = null }
        },
      },
    }
    try {
      useTabStore.setState({
        tabs: [{ sessionId: SESSION, title: 'Session A', type: 'session', status: 'idle' }],
        activeTabId: SESSION,
      })
      useWorkspaceStore.setState({ bySession: {} })

      // Mount both the live WorkspaceSurface (which will mount WorkspaceBrowserTab
      // as soon as openTarget adds the tab) and the Browser Use event bridge.
      renderSurface()
      renderHook(() => useBrowserUseEventBridge())
      await waitFor(() => expect(listener).not.toBeNull())

      // Regression anchor (#2150): ensure-tab opens the first browser tab and calls
      // ensureWorkspaceBrowserGuest before its attach microtask flushes; React then
      // mounts WorkspaceBrowserTab whose effect calls ensureWorkspaceBrowserGuest
      // for the same tabId. Both must share the single guest instead of dropping
      // the first one with "Browser page was closed before it attached".
      act(() => {
        listener!({
          type: 'ensure-tab',
          requestId: 'req-first-empty-session',
          sessionId: SESSION,
          url: 'https://panel.local/?t=one-time-token',
        })
      })

      await waitFor(() => {
        expect(reportTabReady).toHaveBeenCalledWith(expect.objectContaining({
          requestId: 'req-first-empty-session',
          ok: true,
        }))
      })

      const browserTabs = useWorkspaceStore.getState().getTabs(SESSION, 'side').filter((tab) => tab.kind === 'browser')
      expect(browserTabs).toHaveLength(1)
      const createdTab = browserTabs[0] as WorkspaceBrowserTab
      expect(reportTabReady).toHaveBeenCalledTimes(1)
      expect(reportTabReady).toHaveBeenCalledWith({
        requestId: 'req-first-empty-session',
        tabId: createdTab.browserTabId,
        ok: true,
      })
      expect(mocks.workspaceBrowserHost.create).toHaveBeenCalledTimes(1)
      expect(mocks.workspaceBrowserHost.create).toHaveBeenCalledWith(
        createdTab.browserTabId,
        expect.objectContaining({
          sessionId: SESSION,
          storageId: createdTab.storageId,
          url: 'https://panel.local/?t=one-time-token',
        }),
      )
      expect(mocks.workspaceBrowserHost.navigate).not.toHaveBeenCalled()
      expect(document.querySelectorAll('webview')).toHaveLength(1)
      expect(createdTab.loadError).toBeNull()
      await waitFor(() => {
        expect(screen.getByTestId('workspace-browser-address')).toBeEnabled()
      })

      // A follow-up `BrowserTabs(open)` (`createNew: true`, no URL) also mounts a
      // new WorkspaceBrowserTab concurrently and must attach without racing.
      act(() => {
        listener!({
          type: 'ensure-tab',
          requestId: 'req-open-blank',
          sessionId: SESSION,
          createNew: true,
        })
      })

      await waitFor(() => {
        expect(reportTabReady).toHaveBeenCalledWith(expect.objectContaining({
          requestId: 'req-open-blank',
          ok: true,
        }))
      })

      const tabsAfterOpen = useWorkspaceStore.getState().getTabs(SESSION, 'side').filter((tab) => tab.kind === 'browser')
      expect(tabsAfterOpen).toHaveLength(2)
      const secondTab = tabsAfterOpen[1] as WorkspaceBrowserTab
      expect(reportTabReady).toHaveBeenLastCalledWith({
        requestId: 'req-open-blank',
        tabId: secondTab.browserTabId,
        ok: true,
      })
      expect(mocks.workspaceBrowserHost.create).toHaveBeenCalledTimes(2)
      expect(mocks.workspaceBrowserHost.create).toHaveBeenLastCalledWith(
        secondTab.browserTabId,
        expect.objectContaining({
          sessionId: SESSION,
          storageId: secondTab.storageId,
        }),
      )
      expect(document.querySelectorAll('webview')).toHaveLength(2)
      expect(secondTab.loadError).toBeNull()
    } finally {
      Reflect.deleteProperty(window, 'desktopHost')
    }
  })

  it('resolves ensure-tab by sessionId even while Settings is active and honors createNew=true', async () => {
    let listener: ((event: BrowserUseHostEvent) => void) | null = null
    const reportTabReady = vi.fn().mockResolvedValue(undefined)
    window.desktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
      browserUse: {
        ...browserHost.browserUse,
        reportTabReady,
        onEvent: async (handler) => {
          listener = handler
          return () => { listener = null }
        },
      },
    }
    try {
      // User switched to Settings tab while a session has an existing browser tab.
      useTabStore.setState({
        tabs: [
          { sessionId: SESSION, title: 'Session A', type: 'session', status: 'idle' },
          { sessionId: '__settings__', title: 'Settings', type: 'settings', status: 'idle' },
        ],
        activeTabId: '__settings__',
      })
      const existingId = useWorkspaceStore.getState().openTarget(SESSION, { kind: 'browser', url: 'https://first.test/' })!
      expect(existingId).toBeTruthy()

      renderHook(() => useBrowserUseEventBridge())
      await act(async () => { await Promise.resolve() })
      expect(listener).not.toBeNull()

      // createNew: true must open a brand-new browser tab in SESSION even though Settings is active.
      act(() => {
        listener!({
          type: 'ensure-tab',
          requestId: 'req-new-1',
          sessionId: SESSION,
          url: 'https://second.test/',
          createNew: true,
        })
      })

      await waitFor(() => {
        expect(reportTabReady).toHaveBeenCalledWith(expect.objectContaining({
          requestId: 'req-new-1',
          ok: true,
        }))
      })
      const browserTabs = useWorkspaceStore.getState().getTabs(SESSION, 'side').filter((t) => t.kind === 'browser')
      expect(browserTabs).toHaveLength(2)
      expect(browserTabs.some((t) => t.url === 'https://second.test/')).toBe(true)
    } finally {
      Reflect.deleteProperty(window, 'desktopHost')
    }
  })

  it('handles reuse+navigate, missing session error, focus-tab, control-state, move-cursor, click-ripple, and close-tab', async () => {
    let listener: ((event: BrowserUseHostEvent) => void) | null = null
    const reportTabReady = vi.fn().mockResolvedValue(undefined)
    const reportCursorArrived = vi.fn().mockResolvedValue(undefined)
    window.desktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
      browserUse: {
        ...browserHost.browserUse,
        reportTabReady,
        reportCursorArrived,
        onEvent: async (handler) => {
          listener = handler
          return () => { listener = null }
        },
      },
    }
    try {
      useBrowserUseStore.getState().reset()
      useTabStore.setState({ tabs: [], activeTabId: null })
      useWorkspaceStore.setState({ bySession: {} })

      renderHook(() => useBrowserUseEventBridge())
      await act(async () => { await Promise.resolve() })

      // 1. Missing session reports ok: false
      act(() => {
        listener!({ type: 'ensure-tab', requestId: 'req-no-sess', url: 'https://a.test/' })
      })
      expect(reportTabReady).toHaveBeenCalledWith(expect.objectContaining({
        requestId: 'req-no-sess',
        ok: false,
      }))

      // 2. Existing tab registration + reuse with new URL
      useTabStore.setState({
        tabs: [{ sessionId: SESSION, title: 'Session A', type: 'session', status: 'idle' }],
        activeTabId: SESSION,
      })
      const openedId = useWorkspaceStore.getState().openTarget(SESSION, { kind: 'browser', url: 'https://one.test/' })!
      const browserTabId = (useWorkspaceStore.getState().getTab(SESSION, openedId) as WorkspaceBrowserTab).browserTabId
      useWorkspaceStore.getState().setLayout(SESSION, 'hidden')

      act(() => {
        listener!({ type: 'ensure-tab', requestId: 'req-first', sessionId: SESSION, tabId: browserTabId, url: 'https://one.test/' })
      })
      await waitFor(() => {
        expect(reportTabReady).toHaveBeenCalledWith(expect.objectContaining({
          requestId: 'req-first',
          tabId: browserTabId,
          ok: true,
        }))
      })

      // Reuse already-registered tab with a different URL
      act(() => {
        listener!({ type: 'ensure-tab', requestId: 'req-reuse', sessionId: SESSION, tabId: browserTabId, url: 'https://two.test/' })
      })
      await waitFor(() => {
        expect(reportTabReady).toHaveBeenCalledWith(expect.objectContaining({
          requestId: 'req-reuse',
          tabId: browserTabId,
          ok: true,
        }))
      })
      expect(mocks.workspaceBrowserHost.navigate).toHaveBeenCalledWith(browserTabId, 'https://two.test/')

      // 3. focus-tab expands hidden panel
      useWorkspaceStore.getState().setLayout(SESSION, 'hidden')
      act(() => {
        listener!({ type: 'focus-tab', tabId: browserTabId, revealWorkbench: true })
      })
      expect(useWorkspaceStore.getState().getSession(SESSION).layout).toBe('split')

      // 4. control-state auto-reveals hidden panel
      useWorkspaceStore.getState().setLayout(SESSION, 'hidden')
      act(() => {
        listener!({ type: 'control-state', tabId: browserTabId, state: 'active', actionLabel: 'Click', autoReveal: true })
      })
      expect(useWorkspaceStore.getState().getSession(SESSION).layout).toBe('split')
      expect(useBrowserUseStore.getState().tabStates[browserTabId]?.controlState).toBe('active')

      // 5. move-cursor on hidden slot ACKs synchronously in 0ms
      act(() => {
        listener!({ type: 'move-cursor', tabId: browserTabId, moveId: 'mv-hidden', x: 50, y: 60, durationMs: 200 })
      })
      expect(reportCursorArrived).toHaveBeenCalledWith({
        moveId: 'mv-hidden',
        tabId: browserTabId,
        skipped: true,
      })

      // 6. click-ripple updates store
      act(() => {
        listener!({ type: 'click-ripple', tabId: browserTabId, x: 50, y: 60, button: 'left' })
      })
      expect(useBrowserUseStore.getState().tabStates[browserTabId]?.ripple).toMatchObject({ x: 50, y: 60 })

      // 7. close-tab removes tab and clears overlay state
      act(() => {
        listener!({ type: 'close-tab', tabId: browserTabId })
      })
      expect(useWorkspaceStore.getState().findBrowserTabOwner(browserTabId)).toBeNull()
      expect(useBrowserUseStore.getState().tabStates[browserTabId]).toBeUndefined()
    } finally {
      Reflect.deleteProperty(window, 'desktopHost')
    }
  })

  it('never hijacks another session workspace tab when ensure-tab, focus-tab, or close-tab specifies a different sessionId', async () => {
    const SESSION_B = 'session-b'
    let listener: ((event: BrowserUseHostEvent) => void) | null = null
    const reportTabReady = vi.fn().mockResolvedValue(undefined)
    window.desktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
      browserUse: {
        ...browserHost.browserUse,
        reportTabReady,
        onEvent: async (handler) => {
          listener = handler
          return () => { listener = null }
        },
      },
    }
    try {
      useTabStore.setState({
        tabs: [
          { sessionId: SESSION, title: 'Session A', type: 'session', status: 'idle' },
          { sessionId: SESSION_B, title: 'Session B', type: 'session', status: 'idle' },
        ],
        activeTabId: SESSION_B,
      })
      const tabAId = useWorkspaceStore.getState().openTarget(SESSION, { kind: 'browser', url: 'https://modeldial.com/' })!
      const browserTabA = (useWorkspaceStore.getState().getTab(SESSION, tabAId) as WorkspaceBrowserTab).browserTabId
      const tabBId = useWorkspaceStore.getState().openTarget(SESSION_B, { kind: 'browser' })!
      const browserTabB = (useWorkspaceStore.getState().getTab(SESSION_B, tabBId) as WorkspaceBrowserTab).browserTabId

      renderHook(() => useBrowserUseEventBridge())
      await act(async () => { await Promise.resolve() })

      // Even if ensure-tab for SESSION_B passes SESSION A's browserTabId, it must stay in SESSION_B!
      act(() => {
        listener!({
          type: 'ensure-tab',
          requestId: 'req-cross-sess',
          sessionId: SESSION_B,
          tabId: browserTabA,
          url: 'https://modeldial.com/subscriptions',
        })
      })
      await waitFor(() => {
        expect(reportTabReady).toHaveBeenCalledWith(expect.objectContaining({
          requestId: 'req-cross-sess',
          tabId: browserTabB,
          ok: true,
        }))
      })
      expect(mocks.workspaceBrowserHost.create).toHaveBeenCalledWith(
        browserTabB,
        expect.objectContaining({ sessionId: SESSION_B }),
      )

      // focus-tab / close-tab / control-state carrying SESSION_B must ignore SESSION A's tab.
      useWorkspaceStore.getState().setLayout(SESSION, 'hidden')
      act(() => {
        listener!({ type: 'focus-tab', tabId: browserTabA, sessionId: SESSION_B, revealWorkbench: true })
        listener!({ type: 'close-tab', tabId: browserTabA, sessionId: SESSION_B })
        listener!({ type: 'control-state', tabId: browserTabA, sessionId: SESSION_B, state: 'active', autoReveal: true })
      })
      expect(useWorkspaceStore.getState().getSession(SESSION).layout).toBe('hidden')
      expect(useBrowserUseStore.getState().tabStates[browserTabA]).toBeUndefined()
      expect(useWorkspaceStore.getState().findBrowserTabOwner(browserTabA)).toEqual({
        sessionId: SESSION,
        tabId: tabAId,
      })

      // ensure-tab with a URL arriving while a blank tab's initial registration is still in flight
      // must still navigate once that in-flight registration settles.
      let resolvePendingCreate!: (value: { ok: true }) => void
      const pendingCreate = new Promise<{ ok: true }>((resolve) => {
        resolvePendingCreate = resolve
      })
      mocks.workspaceBrowserHost.create.mockReturnValueOnce(pendingCreate)
      mocks.workspaceBrowserHost.navigate.mockClear()

      const blankTabId = useWorkspaceStore.getState().openTarget('session-c', { kind: 'browser' })!
      const blankBrowserTabId = (useWorkspaceStore.getState().getTab('session-c', blankTabId) as WorkspaceBrowserTab).browserTabId
      mocks.isWorkspaceBrowserAvailable.mockReturnValue(true)
      render(<WorkspaceSurface sessionId="session-c" dock="side" cwd="/repo" />)
      await waitFor(() => {
        expect(mocks.workspaceBrowserHost.create).toHaveBeenCalledWith(
          blankBrowserTabId,
          expect.objectContaining({ sessionId: 'session-c' }),
        )
      })

      act(() => {
        listener!({
          type: 'ensure-tab',
          requestId: 'req-inflight-url',
          sessionId: 'session-c',
          url: 'https://modeldial.com/live',
        })
      })
      await act(async () => {
        resolvePendingCreate({ ok: true })
        await Promise.resolve()
      })
      await waitFor(() => {
        expect(reportTabReady).toHaveBeenCalledWith(expect.objectContaining({
          requestId: 'req-inflight-url',
          tabId: blankBrowserTabId,
          ok: true,
        }))
      })
      expect(mocks.workspaceBrowserHost.navigate).toHaveBeenCalledWith(
        blankBrowserTabId,
        'https://modeldial.com/live',
      )
    } finally {
      Reflect.deleteProperty(window, 'desktopHost')
    }
  })

  it('completes ensure-tab for a side chat without splitting store ownership or leaving an orphan parent tab', async () => {
    const sideChatId = 'side-browser-use'
    registerSideChatSession(sideChatId, SESSION, '/repo')
    let listener: ((event: BrowserUseHostEvent) => void) | null = null
    const reportTabReady = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(window, 'desktopHost', {
      configurable: true,
      value: {
        ...browserHost,
        browserUse: {
          ...browserHost.browserUse,
          onEvent: vi.fn(async (cb: (event: BrowserUseHostEvent) => void) => {
            listener = cb
            return () => { listener = null }
          }),
          reportTabReady,
          reportCursorArrived: vi.fn().mockResolvedValue(undefined),
        },
      },
    })

    try {
      useWorkspaceStore.getState().openTarget(SESSION, { kind: 'side-chat', sideChatId })
      renderHook(() => useBrowserUseEventBridge())
      await waitFor(() => expect(listener).not.toBeNull())

      act(() => {
        listener!({
          type: 'ensure-tab',
          requestId: 'req-side-chat',
          sessionId: sideChatId,
          url: 'https://side.example.test/',
        })
      })

      await waitFor(() => {
        expect(reportTabReady).toHaveBeenCalledWith(expect.objectContaining({
          requestId: 'req-side-chat',
          ok: true,
        }))
      })
      const sideBrowserTabs = useWorkspaceStore.getState().getTabs(sideChatId, 'side')
      expect(sideBrowserTabs).toHaveLength(1)
      expect(sideBrowserTabs[0]?.kind).toBe('browser')
      const createdBrowserTabId = (sideBrowserTabs[0] as WorkspaceBrowserTab).browserTabId
      expect(mocks.workspaceBrowserHost.create).toHaveBeenCalledWith(
        createdBrowserTabId,
        expect.objectContaining({ sessionId: sideChatId, url: 'https://side.example.test/' }),
      )
      // Parent workspace must keep only its side-chat tab, with no uninitialized orphan browser tab.
      expect(useWorkspaceStore.getState().getTabs(SESSION, 'side').map((tab) => tab.kind)).toEqual(['side-chat'])
    } finally {
      unregisterSideChatSession(sideChatId)
      Reflect.deleteProperty(window, 'desktopHost')
    }
  })

  it('auto-opens a remote-browser tab in the right workspace when remote Chrome Browser Use runs and updates on takeover', async () => {
    const prevMode = useServerConnectionStore.getState().activeMode
    const prevHostInfo = useServerConnectionStore.getState().hostInfo
    useServerConnectionStore.setState({
      activeMode: 'remote',
      hostInfo: { hostname: 'Mac-mini', platform: 'darwin', arch: 'arm64' } as never,
    })
    useTabStore.setState({
      tabs: [{ sessionId: SESSION, title: 'Remote Session', type: 'session', status: 'idle' }],
      activeTabId: SESSION,
    })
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

    try {
      renderHook(() => useBrowserUseEventBridge())

      act(() => {
        useBrowserUseStore.getState().applyActivityEvent(SESSION, {
          id: 'act-remote-1',
          timestamp: Date.now(),
          sessionId: SESSION,
          tabId: 'chrome-target-1',
          target: 'chrome',
          kind: 'navigate',
          action: 'goto',
          humanLabel: 'Opening github.com',
          url: 'https://github.com',
          title: 'GitHub',
          status: 'running',
        })
      })

      const sessionState = useWorkspaceStore.getState().getSession(SESSION)
      expect(sessionState.layout).toBe('split')
      const remoteTab = sessionState.tabs.find((tab) => tab.kind === 'remote-browser')
      expect(remoteTab).toBeDefined()
      expect(remoteTab?.kind === 'remote-browser' && remoteTab.remoteTabId).toBe('chrome-target-1')
      expect(remoteTab?.kind === 'remote-browser' && remoteTab.hostLabel).toBe('Mac-mini')
    } finally {
      useServerConnectionStore.setState({ activeMode: prevMode, hostInfo: prevHostInfo })
    }
  })
})


it('places side chat in the workspace tabs and confirms destructive close', () => {
  const id = useWorkspaceStore.getState().openTarget(SESSION, { kind: 'side-chat', sideChatId: 'side-child' })!
  renderSurface()
  expect(screen.getByTestId('side-chat-surface')).toHaveTextContent('side-child')
  const tab = screen.getByRole('tab', { name: 'Side chat' })
  fireEvent.click(within(tab.parentElement!).getByRole('button', { name: /Close/ }))
  expect(screen.getByRole('dialog')).toHaveTextContent('This temporary conversation will be deleted')
  expect(mocks.closeSideChat).not.toHaveBeenCalled()
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }))
  expect(useWorkspaceStore.getState().getTab(SESSION, id)).not.toBeNull()
  fireEvent.click(within(tab.parentElement!).getByRole('button', { name: /Close/ }))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }))
  expect(mocks.closeSideChat).toHaveBeenCalledWith('side-child')
  expect(useWorkspaceStore.getState().getTab(SESSION, id)).toBeNull()
})


it('confirms a keyboard close request and ignores requests for other parents', () => {
  const tabId = useWorkspaceStore.getState().openTarget(SESSION, { kind: 'side-chat', sideChatId: 'side-child' })!
  renderSurface()
  act(() => { window.dispatchEvent(new CustomEvent('workspace-close-request', { detail: { sessionId: 'other', tabId } })) })
  expect(screen.queryByRole('dialog')).toBeNull()
  act(() => { window.dispatchEvent(new CustomEvent('workspace-close-request', { detail: { sessionId: SESSION, tabId } })) })
  expect(screen.getByRole('dialog')).toHaveTextContent('Close side chat?')
  expect(useWorkspaceStore.getState().getTab(SESSION, tabId)).not.toBeNull()
})
