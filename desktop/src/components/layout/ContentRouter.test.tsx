vi.mock('../../pages/ExtensionMarket', () => ({ ExtensionMarket: () => <div data-testid="extension-market-page" /> }))
vi.mock('../../pages/Connectors', () => ({ Connectors: () => <div data-testid="connectors-page" /> }))
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../pages/EmptySession', () => ({
  EmptySession: ({ initialWorkDir, draftRevision }: { initialWorkDir?: string; draftRevision?: number }) => (
    <div data-testid="empty-session" data-workdir={initialWorkDir ?? ''} data-draft-revision={draftRevision ?? ''}>
      <input aria-label="Draft text" />
    </div>
  ),
}))

vi.mock('../../pages/ActiveSession', () => ({
  ActiveSession: () => <div data-testid="active-session" />,
}))

vi.mock('../../pages/ScheduledTasks', () => ({
  ScheduledTasks: () => <div data-testid="scheduled-tasks" />,
}))

vi.mock('../../pages/Settings', () => ({
  Settings: () => (
    <div data-testid="settings-page">
      <button type="button" data-testid="settings-inner-last">Settings action</button>
    </div>
  ),
}))

vi.mock('../../pages/Market', () => ({
  Market: () => <div data-testid="market-page" />,
}))

vi.mock('../../pages/TerminalSettings', () => ({
  TerminalSettings: ({ active, cwd, onNewTerminal, runtimeId, testId }: { active: boolean; cwd?: string; onNewTerminal: () => void; runtimeId?: string; testId: string }) => (
    <div data-active={active ? 'true' : 'false'} data-cwd={cwd ?? ''} data-runtime-id={runtimeId ?? ''} data-testid={testId}>
      <button type="button" onClick={onNewTerminal}>New Terminal</button>
    </div>
  ),
}))

vi.mock('../../pages/SubagentRunPage', () => ({
  SubagentRunPage: ({ sourceSessionId, taskId, toolUseId, title }: { sourceSessionId: string; taskId?: string; toolUseId: string; title: string }) => (
    <div data-testid="subagent-run-page">{sourceSessionId}:{toolUseId}:{taskId}:{title}</div>
  ),
  TeamMemberRunPage: ({ tabId, leadSessionId, agentId, title }: { tabId: string; leadSessionId: string; agentId: string; title: string }) => (
    <div data-testid="team-member-run-page">{tabId}:{leadSessionId}:{agentId}:{title}</div>
  ),
}))

import { ContentRouter } from './ContentRouter'
import { MARKET_TAB_ID, SETTINGS_TAB_ID, useTabStore } from '../../stores/tabStore'
import { useUIStore } from '../../stores/uiStore'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { browserHost } from '../../lib/desktopHost/browserHost'
import type { WorkspaceBrowserEvent } from '../../lib/desktopHost/types'
import type { WorkspaceBrowserTab } from '../../lib/workspace/types'

describe('ContentRouter tab surfaces', () => {
  afterEach(() => {
    cleanup()
    useTabStore.setState({ tabs: [], activeTabId: null })
    useUIStore.setState({ pendingSettingsTab: null, newSessionDraft: null })
  })

  it('renders a new-chat draft with its project seed while retaining existing session tabs', () => {
    useTabStore.setState({ tabs: [{ sessionId: 'existing', title: 'Existing', type: 'session', status: 'idle' }], activeTabId: null })
    useUIStore.getState().startNewSessionDraft('/workspace/project')
    render(<ContentRouter />)
    const draft = useUIStore.getState().newSessionDraft!
    expect(screen.getByTestId('empty-session')).toHaveAttribute('data-workdir', '/workspace/project')
    expect(screen.getByTestId('empty-session')).toHaveAttribute('data-draft-revision', String(draft.revision))
    expect(useTabStore.getState().tabs[0]?.sessionId).toBe('existing')
  })

  // A desktop browser narrowed below 768px swaps in the phone shell, whose home
  // is the session list. The desktop draft used to cover it, with no Back.
  it('keeps the phone home on screen when a desktop draft exists', () => {
    useUIStore.getState().startNewSessionDraft('/workspace/project')
    render(<ContentRouter homePage={<div data-testid="mobile-home" />} />)
    expect(screen.getByTestId('mobile-home')).toBeInTheDocument()
    expect(screen.queryByTestId('new-session-draft-panel')).not.toBeInTheDocument()
    expect(screen.queryByTestId('empty-session')).not.toBeInTheDocument()
  })

  it('does not start a desktop draft under a shell that has its own home', () => {
    render(<ContentRouter homePage={<div data-testid="mobile-home" />} />)
    expect(useUIStore.getState().newSessionDraft).toBeNull()
  })

  it('moves an empty draft to a requested project without remounting it', () => {
    useTabStore.setState({ tabs: [{ sessionId: 'existing', title: 'Existing', type: 'session', status: 'idle' }], activeTabId: 'existing' })
    render(<ContentRouter />)
    act(() => {
      useUIStore.getState().startNewSessionDraft('')
      useTabStore.getState().setActiveTab(null)
    })
    const composer = screen.getByTestId('empty-session')
    act(() => {
      useUIStore.getState().startNewSessionDraft('/workspace/target')
    })
    expect(screen.getByTestId('empty-session')).toBe(composer)
    expect(composer).toHaveAttribute('data-workdir', '/workspace/target')
  })

  it('retains the initial desktop draft when visiting settings before creating any session', () => {
    useTabStore.setState({ tabs: [], activeTabId: null })
    render(<ContentRouter />)
    const draft = screen.getByTestId('empty-session')
    fireEvent.change(screen.getByLabelText('Draft text'), { target: { value: 'first draft' } })
    act(() => useTabStore.setState({ tabs: [{ sessionId: SETTINGS_TAB_ID, title: 'Settings', type: 'settings', status: 'idle' }], activeTabId: SETTINGS_TAB_ID }))
    expect(screen.getByTestId('empty-session')).toBe(draft)
    act(() => useTabStore.getState().setActiveTab(null))
    expect(screen.getByLabelText('Draft text')).toHaveValue('first draft')
  })

  it('keeps the draft mounted and inert through settings and existing tabs', () => {
    useTabStore.setState({ tabs: [
      { sessionId: 'existing', title: 'Existing', type: 'session', status: 'idle' },
      { sessionId: SETTINGS_TAB_ID, title: 'Settings', type: 'settings', status: 'idle' },
    ], activeTabId: null })
    useUIStore.getState().startNewSessionDraft('/workspace/project')
    render(<ContentRouter />)
    const draft = screen.getByTestId('empty-session')
    fireEvent.change(screen.getByLabelText('Draft text'), { target: { value: 'unsent edits' } })
    act(() => useTabStore.getState().setActiveTab(SETTINGS_TAB_ID))
    expect(screen.getByTestId('new-session-draft-panel')).toHaveAttribute('inert')
    expect(screen.getByTestId('empty-session')).toBe(draft)
    act(() => useTabStore.getState().setActiveTab('existing'))
    expect(screen.getByTestId('empty-session')).toBe(draft)
    act(() => useTabStore.getState().setActiveTab(null))
    expect(screen.getByTestId('new-session-draft-panel')).not.toHaveAttribute('inert')
    expect(screen.getByLabelText('Draft text')).toHaveValue('unsent edits')
  })

  it('renders the active terminal tab as main content', () => {
    useTabStore.setState({
      tabs: [{ sessionId: '__terminal__1', title: 'Terminal 1', type: 'terminal', status: 'idle', terminalCwd: '/tmp/project' }],
      activeTabId: '__terminal__1',
    })

    render(<ContentRouter />)

    expect(screen.getByTestId('terminal-host-__terminal__1')).toHaveAttribute('data-active', 'true')
    expect(screen.getByTestId('terminal-host-__terminal__1')).toHaveAttribute('data-cwd', '/tmp/project')
    expect(screen.getByTestId('terminal-host-__terminal__1')).toHaveAttribute('data-runtime-id', '__terminal__1')
    expect(screen.queryByTestId('active-session')).not.toBeInTheDocument()
  })

  it('uses a promoted docked runtime when rendering a terminal tab', () => {
    useTabStore.setState({
      tabs: [{
        sessionId: '__terminal__1',
        title: 'Terminal 1',
        type: 'terminal',
        status: 'idle',
        terminalCwd: '/tmp/project',
        terminalRuntimeId: '__session_terminal__session-1',
      }],
      activeTabId: '__terminal__1',
    })

    render(<ContentRouter />)

    expect(screen.getByTestId('terminal-host-__terminal__1')).toHaveAttribute('data-runtime-id', '__session_terminal__session-1')
  })

  it('keeps one browser page layer for the life of the window, inside the session panel', () => {
    // A workspace browser page dies when its element leaves the DOM and
    // reloads when it moves, so the layer holding them must never be
    // re-created — not on a page switch, a task switch, or with no task open.
    useTabStore.setState({
      tabs: [
        { sessionId: 'session-1', title: 'One', type: 'session', status: 'idle' },
        { sessionId: 'session-2', title: 'Two', type: 'session', status: 'idle' },
        { sessionId: MARKET_TAB_ID, title: 'Market', type: 'market', status: 'idle' },
      ],
      activeTabId: 'session-1',
    })
    render(<ContentRouter />)
    const layer = screen.getByTestId('workspace-browser-guest-layer')
    // Same stacking context as the session content: it fades and goes inert
    // with the panel when another page takes the window, and must not establish
    // its own z-0 stacking context that would trap negative-z background
    // composited <webview> slots above ActiveSession's opaque canvas.
    expect(screen.getByTestId('session-tab-panel')).toContainElement(layer)
    expect(layer).not.toHaveClass('z-0')

    act(() => useTabStore.getState().setActiveTab(MARKET_TAB_ID))
    expect(screen.getByTestId('session-tab-panel')).toHaveAttribute('inert')
    expect(screen.getByTestId('workspace-browser-guest-layer')).toBe(layer)

    act(() => useTabStore.getState().setActiveTab('session-2'))
    expect(screen.getByTestId('workspace-browser-guest-layer')).toBe(layer)

    act(() => useTabStore.setState({
      tabs: [{ sessionId: MARKET_TAB_ID, title: 'Market', type: 'market', status: 'idle' }],
      activeTabId: MARKET_TAB_ID,
    }))
    expect(screen.queryByTestId('active-session')).toBeNull()
    expect(screen.getByTestId('workspace-browser-guest-layer')).toBe(layer)
  })

  it('keeps terminal tabs mounted while chat content is active', () => {
    useTabStore.setState({
      tabs: [
        { sessionId: '__terminal__1', title: 'Terminal 1', type: 'terminal', status: 'idle' },
        { sessionId: 'session-1', title: 'Chat', type: 'session', status: 'idle' },
      ],
      activeTabId: 'session-1',
    })

    render(<ContentRouter />)

    expect(screen.getByTestId('terminal-host-__terminal__1')).toHaveAttribute('data-active', 'false')
    expect(screen.getByTestId('active-session')).toBeInTheDocument()
  })

  it('can open another terminal tab from a terminal page', () => {
    useTabStore.setState({
      tabs: [{ sessionId: '__terminal__1', title: 'Terminal 1', type: 'terminal', status: 'idle', terminalCwd: '/tmp/project' }],
      activeTabId: '__terminal__1',
    })

    render(<ContentRouter />)
    fireEvent.click(screen.getByRole('button', { name: 'New Terminal' }))

    expect(useTabStore.getState().tabs.filter((tab) => tab.type === 'terminal')).toHaveLength(2)
    expect(useTabStore.getState().activeTabId).not.toBe('__terminal__1')
    expect(useTabStore.getState().tabs.find((tab) => tab.sessionId === useTabStore.getState().activeTabId)?.terminalCwd).toBe('/tmp/project')
  })

  it('renders SubAgent run tabs', () => {
    useTabStore.setState({
      tabs: [{
        sessionId: '__subagent__session-1__tool-1',
        title: 'Kuhn',
        type: 'subagent',
        status: 'idle',
        sourceSessionId: 'session-1',
        subagentToolUseId: 'tool-1',
        subagentTaskId: 'agent-1',
      }],
      activeTabId: '__subagent__session-1__tool-1',
    })

    render(<ContentRouter />)

    expect(screen.getByTestId('subagent-run-page')).toHaveTextContent('session-1:tool-1:agent-1:Kuhn')
    expect(screen.queryByTestId('active-session')).not.toBeInTheDocument()
  })

  it('falls back to the empty session for malformed SubAgent tab metadata', () => {
    useTabStore.setState({
      tabs: [{
        sessionId: '__subagent__session-1__tool-1',
        title: 'Kuhn',
        type: 'subagent',
        status: 'idle',
      }],
      activeTabId: '__subagent__session-1__tool-1',
    })

    render(<ContentRouter />)

    expect(screen.getByTestId('empty-session')).toBeInTheDocument()
    expect(screen.queryByTestId('subagent-run-page')).not.toBeInTheDocument()
  })

  it('renders Agent Teams members through the shared agent run desktop route', () => {
    useTabStore.setState({
      tabs: [{
        sessionId: 'team-member:reviewer@review-team',
        title: 'Reviewer',
        type: 'team-member',
        status: 'idle',
        sourceSessionId: 'lead-session',
        teamLeadSessionId: 'lead-session',
        teamMemberAgentId: 'reviewer@review-team',
        returnTabId: '__team__lead-session',
      }],
      activeTabId: 'team-member:reviewer@review-team',
    })

    render(<ContentRouter />)

    expect(screen.getByTestId('team-member-run-page')).toHaveTextContent(
      'team-member:reviewer@review-team:lead-session:reviewer@review-team:Reviewer',
    )
    expect(screen.queryByTestId('active-session')).not.toBeInTheDocument()
  })

  it('renders the market tab without mounting the chat session surface', () => {
    useTabStore.setState({
      tabs: [{
        sessionId: MARKET_TAB_ID,
        title: 'Market',
        type: 'market',
        status: 'idle',
      }],
      activeTabId: MARKET_TAB_ID,
    })

    render(<ContentRouter />)

    expect(screen.getByTestId('extension-market-page')).toBeInTheDocument()
    expect(screen.queryByTestId('active-session')).not.toBeInTheDocument()
  })

  it('returns an old in-memory workbench tab to its source task', () => {
    useTabStore.setState({
      tabs: [{
        sessionId: '__workbench__session-1',
        title: 'Workbench',
        type: 'workbench',
        status: 'idle',
        workbenchSessionId: 'session-1',
      }],
      activeTabId: '__workbench__session-1',
    })

    render(<ContentRouter />)

    expect(screen.getByTestId('active-session')).toBeInTheDocument()
    expect(useTabStore.getState().activeTabId).toBe('session-1')
    expect(useTabStore.getState().tabs.some(tab => tab.type === 'workbench')).toBe(false)
  })

  it('switches to settings without dropping the source task', async () => {
    useTabStore.setState({
      tabs: [
        { sessionId: 'session-1', title: 'Chat', type: 'session', status: 'idle' },
        { sessionId: '__settings__', title: 'Settings', type: 'settings', status: 'idle' },
      ],
      activeTabId: 'session-1',
    })

    render(<ContentRouter />)
    expect(screen.getByTestId('active-session')).toBeInTheDocument()

    act(() => {
      useTabStore.setState({ activeTabId: '__settings__' })
    })

    expect(screen.getByTestId('settings-page')).toBeInTheDocument()
    expect(useTabStore.getState().tabs.find(tab => tab.sessionId === 'session-1')).toMatchObject({ type: 'session' })
  })

  it('keeps the current conversation mounted while settings is open', () => {
    useTabStore.setState({
      tabs: [
        { sessionId: 'session-1', title: 'Chat', type: 'session', status: 'idle' },
        { sessionId: SETTINGS_TAB_ID, title: 'Settings', type: 'settings', status: 'idle' },
      ],
      activeTabId: 'session-1',
    })

    render(<ContentRouter />)
    const conversation = screen.getByTestId('active-session')

    act(() => useTabStore.getState().setActiveTab(SETTINGS_TAB_ID))
    expect(screen.getByTestId('settings-page')).toBeInTheDocument()
    expect(conversation).toBeInTheDocument()
    expect(conversation.closest('[aria-hidden]')).toHaveAttribute('aria-hidden', 'true')
    expect(conversation.closest('[aria-hidden]')).toHaveAttribute('inert')

    act(() => useTabStore.getState().setActiveTab('session-1'))
    expect(screen.getByTestId('active-session')).toBe(conversation)
    expect(screen.queryByTestId('settings-page')).not.toBeInTheDocument()
  })

  it('renders Settings inline in the main pane on desktop instead of a floating modal dialog', () => {
    useTabStore.setState({
      tabs: [
        { sessionId: 'session-1', title: 'Chat', type: 'session', status: 'idle' },
        { sessionId: SETTINGS_TAB_ID, title: 'Settings', type: 'settings', status: 'idle' },
      ],
      activeTabId: 'session-1',
    })

    const { container } = render(<ContentRouter />)
    const conversation = screen.getByTestId('active-session')

    act(() => useTabStore.getState().setActiveTab(SETTINGS_TAB_ID))
    const settingsPage = screen.getByTestId('settings-page')
    expect(container).toContainElement(settingsPage)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByTestId('settings-route-modal')).not.toBeInTheDocument()
    expect(screen.getByTestId('session-tab-panel')).toHaveClass('opacity-0')
    expect(screen.getByTestId('session-tab-panel')).toHaveAttribute('inert')
    expect(conversation).toBeInTheDocument()

    act(() => useTabStore.getState().setActiveTab('session-1'))
    expect(screen.queryByTestId('settings-page')).not.toBeInTheDocument()
    expect(screen.getByTestId('session-tab-panel')).toHaveClass('opacity-100')
    expect(screen.getByTestId('session-tab-panel')).not.toHaveAttribute('inert')
  })

  it('keeps Settings inline on mobile H5 shells and touch-H5 documents', () => {
    useTabStore.setState({
      tabs: [{ sessionId: SETTINGS_TAB_ID, title: 'Settings', type: 'settings', status: 'idle' }],
      activeTabId: SETTINGS_TAB_ID,
    })

    const { container, unmount } = render(<ContentRouter homePage={<div data-testid="mobile-home" />} />)
    expect(container).toContainElement(screen.getByTestId('settings-page'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    unmount()

    document.documentElement.setAttribute('data-touch-h5', '')
    try {
      const rendered = render(<ContentRouter />)
      expect(rendered.container).toContainElement(screen.getByTestId('settings-page'))
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    } finally {
      document.documentElement.removeAttribute('data-touch-h5')
    }
  })
})

it('routes the independent connectors tab', () => {
  useTabStore.setState({ tabs: [{ sessionId: '__connectors__', title: 'Connectors', type: 'connectors', status: 'idle' }], activeTabId: '__connectors__' })
  render(<ContentRouter />)
  expect(screen.getByTestId('extension-market-page')).toBeInTheDocument()
})

it('keeps applying workspace browser state events while Settings is active', async () => {
  let handler: ((event: WorkspaceBrowserEvent) => void) | null = null
  window.desktopHost = {
    ...browserHost,
    kind: 'electron',
    isDesktop: true,
    capabilities: { ...browserHost.capabilities, workspaceBrowser: true },
    browser: {
      ...browserHost.browser,
      onEvent: async (listener) => {
        handler = listener
        return () => { handler = null }
      },
    },
  }
  try {
    useWorkspaceStore.setState({ bySession: {} })
    const tabId = useWorkspaceStore.getState().openTarget('session-1', { kind: 'browser' })!
    const browserTabId = (useWorkspaceStore.getState().getTab('session-1', tabId) as WorkspaceBrowserTab).browserTabId
    useTabStore.setState({
      tabs: [
        { sessionId: 'session-1', title: 'Chat', type: 'session', status: 'idle' },
        { sessionId: SETTINGS_TAB_ID, title: 'Settings', type: 'settings', status: 'idle' },
      ],
      activeTabId: SETTINGS_TAB_ID,
    })

    render(<ContentRouter />)
    await act(async () => { await Promise.resolve() })
    expect(handler).not.toBeNull()

    act(() => {
      handler!({
        type: 'state',
        tabId: browserTabId,
        url: 'https://modeldial.com/subscriptions',
        title: 'ModelDial',
        canGoBack: false,
        canGoForward: false,
        loading: false,
        navigationId: 1,
        navigationOutcome: 'succeeded',
      })
    })

    expect(useWorkspaceStore.getState().getTab('session-1', tabId)).toMatchObject({
      url: 'https://modeldial.com/subscriptions',
      title: 'ModelDial',
    })
  } finally {
    useWorkspaceStore.setState({ bySession: {} })
    Reflect.deleteProperty(window, 'desktopHost')
  }
})
