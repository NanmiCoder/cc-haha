import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sessionsApi } from '../api/sessions'
import { ApiError } from '../api/client'
import { useSessionRuntimeStore } from './sessionRuntimeStore'
import { useSessionStore } from './sessionStore'
import { useUIStore } from './uiStore'
import {
  SETTINGS_TAB_ID,
  MARKET_TAB_ID,
  CONNECTORS_TAB_ID,
  serverProfileTabsStorageKey,
  setActiveTabProfileScope,
  useTabStore,
} from './tabStore'

vi.mock('../api/sessions', () => ({
  sessionsApi: {
    list: vi.fn(async () => ({ sessions: [] })),
    getSummary: vi.fn(),
  },
}))

const initialSessionState = useSessionStore.getState()

function historicalSummary(id = 'historical-session') {
  return {
    id,
    title: 'Historical worktree',
    createdAt: '2020-01-01T00:00:00.000Z',
    modifiedAt: '2020-01-02T00:00:00.000Z',
    messageCount: 10,
    projectPath: '-workspace-repo-worktree',
    projectRoot: '/workspace/repo',
    workDir: '/workspace/repo/.claude/worktrees/old',
    workDirExists: false,
    workspaceState: 'worktree_removed' as const,
    permissionMode: 'plan',
    runtimeProviderId: 'historical-provider',
    runtimeModelId: 'historical-model',
    effortLevel: 'high' as const,
  }
}

describe('tabStore', () => {
  it('migrates an untyped connector tab identity and restores it without a server session', async () => {
    localStorage.setItem('cc-haha-open-tabs', JSON.stringify({ openTabs: [{ sessionId: CONNECTORS_TAB_ID, title: 'Connectors' }], activeTabId: CONNECTORS_TAB_ID }))
    await useTabStore.getState().restoreTabs()
    expect(useTabStore.getState().tabs[0]).toMatchObject({ sessionId: MARKET_TAB_ID, type: 'market' })
    useTabStore.getState().saveTabs()
    expect(JSON.parse(localStorage.getItem('cc-haha-open-tabs')!).openTabs[0].type).toBe('market')
  })

  beforeEach(() => {
    vi.restoreAllMocks()
    useUIStore.setState({ toasts: [] })
    useTabStore.setState({ tabs: [], activeTabId: null, closedSessionTabs: [] })
    useSessionStore.setState({ ...initialSessionState, sessions: [], historicalSessionIds: new Set() })
    localStorage.clear()
    useSessionRuntimeStore.setState({ selections: {} })
    vi.mocked(sessionsApi.list).mockReset().mockResolvedValue({ sessions: [] } as never)
    vi.mocked(sessionsApi.getSummary).mockReset().mockRejectedValue(new ApiError(404, 'Session not found'))
  })

  it.each([undefined, 'lean'] as const)('restores legacy tabs with server-owned profile %s before activation', async (agentProfile) => {
    const session = { ...historicalSummary(), ...(agentProfile ? { agentProfile } : {}) }
    // Old tab fixtures contain no profile; the server is authoritative after a restart.
    localStorage.setItem('cc-haha-open-tabs', JSON.stringify({ openTabs: [{ sessionId: session.id, title: session.title }], activeTabId: session.id }))
    vi.mocked(sessionsApi.getSummary).mockResolvedValue(session)
    await useTabStore.getState().restoreTabs()
    const restored = useSessionStore.getState().sessions.find(item => item.id === session.id)
    expect(restored?.agentProfile ?? 'standard').toBe(agentProfile ?? 'standard')
    expect(useTabStore.getState().activeTabId).toBe(session.id)
    useTabStore.getState().saveTabs()
    expect(JSON.parse(localStorage.getItem('cc-haha-open-tabs')!).openTabs[0]).not.toHaveProperty('agentProfile')
  })

  it.each([false, true])('preserves a confirmed model switch during tab restoration (historical=%s)', async (historical) => {
    const summary = historicalSummary()
    localStorage.setItem('cc-haha-open-tabs', JSON.stringify({
      openTabs: [{ sessionId: summary.id, title: summary.title }], activeTabId: summary.id,
    }))
    let resolveList!: (value: Awaited<ReturnType<typeof sessionsApi.list>>) => void
    vi.mocked(sessionsApi.list).mockImplementationOnce(() => new Promise((resolve) => { resolveList = resolve }))
    vi.mocked(sessionsApi.getSummary).mockResolvedValue(summary)
    const restore = useTabStore.getState().restoreTabs()
    const next = { providerId: 'deepseek', modelId: 'deepseek-v4-flash' }
    useSessionRuntimeStore.getState().setSelection(summary.id, next)
    useSessionRuntimeStore.getState().settleSelection(summary.id)
    resolveList({ sessions: historical ? [] : [summary], total: historical ? 0 : 1 })
    await restore
    expect(useSessionRuntimeStore.getState().selections[summary.id]).toEqual(next)
    expect(useTabStore.getState().activeTabId).toBe(summary.id)
  })

  it('starts with no tabs when restoring on launch is turned off, and keeps the saved tabs for later', async () => {
    const summary = historicalSummary('session-left-open')
    const saved = JSON.stringify({ openTabs: [{ sessionId: summary.id, title: summary.title, type: 'session' }], activeTabId: summary.id })
    localStorage.setItem('cc-haha-open-tabs', saved)
    localStorage.setItem('cc-haha-tab-behavior', JSON.stringify({ version: 1, sessionTabLimit: null, restoreOnLaunch: false }))
    vi.mocked(sessionsApi.list).mockResolvedValue({ sessions: [summary], total: 1 } as never)

    await useTabStore.getState().restoreTabs()

    expect(useTabStore.getState().tabs).toEqual([])
    expect(useTabStore.getState().activeTabId).toBeNull()
    expect(sessionsApi.list).not.toHaveBeenCalled()
    expect(localStorage.getItem('cc-haha-open-tabs')).toBe(saved)

    // Turning it back on brings those tabs back on the next launch.
    localStorage.setItem('cc-haha-tab-behavior', JSON.stringify({ version: 1, sessionTabLimit: null, restoreOnLaunch: true }))
    await useTabStore.getState().restoreTabs()
    expect(useTabStore.getState().tabs.map((tab) => tab.sessionId)).toEqual([summary.id])
  })

  it('remembers closed chat tabs, newest last, without duplicates or page tabs', () => {
    useTabStore.getState().openTab('session-a', 'A')
    useTabStore.getState().openTab('session-b', 'B')
    useTabStore.getState().openTab(SETTINGS_TAB_ID, 'Settings', 'settings')
    const terminalId = useTabStore.getState().openTerminalTab('/tmp')

    useTabStore.getState().closeTab('session-a')
    useTabStore.getState().closeTab(SETTINGS_TAB_ID)
    useTabStore.getState().closeTab(terminalId)
    useTabStore.getState().closeTab('session-b')
    useTabStore.getState().openTab('session-a', 'A')
    useTabStore.getState().closeTab('session-a')

    expect(useTabStore.getState().closedSessionTabs).toEqual([
      { sessionId: 'session-b', title: 'B' },
      { sessionId: 'session-a', title: 'A' },
    ])
    expect(useTabStore.getState().takeClosedSessionTab()).toEqual({ sessionId: 'session-a', title: 'A' })
    expect(useTabStore.getState().closedSessionTabs).toEqual([{ sessionId: 'session-b', title: 'B' }])
  })

  it('keeps only the ten most recently closed chat tabs', () => {
    for (let index = 0; index < 12; index++) {
      useTabStore.getState().openTab(`session-${index}`, `S${index}`)
      useTabStore.getState().closeTab(`session-${index}`)
    }
    const closed = useTabStore.getState().closedSessionTabs.map((tab) => tab.sessionId)
    expect(closed).toHaveLength(10)
    expect(closed[0]).toBe('session-2')
    expect(closed[9]).toBe('session-11')
  })

  it('refreshes an existing tab title when opening the same session again', () => {
    useTabStore.getState().openTab('session-1', '```json {"title":')
    useTabStore.getState().openTab('session-1', '使用bash写一个shell，随便写点什么东西')

    expect(useTabStore.getState().tabs).toHaveLength(1)
    expect(useTabStore.getState().tabs[0]).toMatchObject({
      sessionId: 'session-1',
      title: '使用bash写一个shell，随便写点什么东西',
      type: 'session',
    })
    expect(useTabStore.getState().activeTabId).toBe('session-1')
  })

  it('repairs an existing special tab type when opened through its canonical entrypoint', () => {
    useTabStore.setState({
      tabs: [{ sessionId: SETTINGS_TAB_ID, title: 'Market', type: 'market', status: 'idle' }],
      activeTabId: SETTINGS_TAB_ID,
    })

    useTabStore.getState().openTab(SETTINGS_TAB_ID, 'Settings', 'settings')

    expect(useTabStore.getState().tabs).toEqual([
      {
        sessionId: SETTINGS_TAB_ID,
        title: 'Settings',
        type: 'settings',
        status: 'idle',
      },
    ])
    expect(useTabStore.getState().activeTabId).toBe(SETTINGS_TAB_ID)
  })

  it('stores a promoted terminal runtime id on new terminal tabs', () => {
    const tabId = useTabStore.getState().openTerminalTab('/tmp/project', '__session_terminal__session-1')

    expect(useTabStore.getState().tabs).toEqual([
      {
        sessionId: tabId,
        title: 'Terminal 1',
        type: 'terminal',
        status: 'idle',
        terminalCwd: '/tmp/project',
        terminalRuntimeId: '__session_terminal__session-1',
      },
    ])
    expect(useTabStore.getState().activeTabId).toBe(tabId)
  })



  it('returns a subagent tab to its source session before closing it', () => {
    useTabStore.getState().openTab('session-a', 'Session A')
    useTabStore.getState().openTab('session-b', 'Session B')
    const tabId = useTabStore.getState().openSubagentTab('session-b', 'tool-1', 'SubAgent run')

    useTabStore.getState().returnFromSubagent(tabId)

    expect(useTabStore.getState().activeTabId).toBe('session-b')
    expect(useTabStore.getState().tabs.map((tab) => tab.sessionId)).toEqual(['session-a', 'session-b'])
  })

  it('returns a nested subagent to the agent tab that opened it', () => {
    useTabStore.getState().openTab('session-root', 'Root session')
    const parentTabId = useTabStore.getState().openSubagentTab(
      'session-root',
      'agent-a',
      'Agent A',
    )
    const nestedTabId = useTabStore.getState().openSubagentTab(
      'session-root',
      'agent-a/worker-a/agent-b',
      'Agent B',
      undefined,
      parentTabId,
    )

    useTabStore.getState().returnFromSubagent(nestedTabId)

    expect(useTabStore.getState().activeTabId).toBe(parentTabId)
    expect(useTabStore.getState().tabs.map((tab) => tab.sessionId)).toEqual([
      'session-root',
      parentTabId,
    ])
  })

  it('closes a subagent tab even when its source session is gone', () => {
    useTabStore.getState().openTab('session-a', 'Session A')
    const tabId = useTabStore.getState().openSubagentTab('session-missing', 'tool-1', 'SubAgent run')

    useTabStore.getState().returnFromSubagent(tabId)

    expect(useTabStore.getState().tabs.map((tab) => tab.sessionId)).toEqual(['session-a'])
    expect(useTabStore.getState().activeTabId).toBe('session-a')
  })

  it('ignores returnFromSubagent for non-subagent tabs', () => {
    useTabStore.getState().openTab('session-a', 'Session A')

    useTabStore.getState().returnFromSubagent('session-a')

    expect(useTabStore.getState().tabs.map((tab) => tab.sessionId)).toEqual(['session-a'])
    expect(useTabStore.getState().activeTabId).toBe('session-a')
  })



  it('keeps legacy workbench descriptors ephemeral and restores their active source', () => {
    useTabStore.setState({
      tabs: [
        { sessionId: 'session-a', title: 'Task A', type: 'session', status: 'idle' },
        { sessionId: '__workbench__session-a', title: 'Workbench', type: 'workbench', status: 'idle', workbenchSessionId: 'session-a', sourceSessionId: 'session-a' },
      ],
      activeTabId: '__workbench__session-a',
    })
    useTabStore.getState().saveTabs()
    expect(JSON.parse(localStorage.getItem('cc-haha-open-tabs')!)).toEqual({
      openTabs: [{ sessionId: 'session-a', title: 'Task A', type: 'session' }], activeTabId: 'session-a',
    })
  })

  it('opens one ephemeral SubAgent tab per source session and tool use', () => {
    const tabId = useTabStore.getState().openSubagentTab('session-1', 'tool-1', 'Kuhn', 'agent-1')
    const sameTabId = useTabStore.getState().openSubagentTab('session-1', 'tool-1', 'Kuhn updated', 'agent-1')

    expect(tabId).toBe('__subagent__session-1__tool-1')
    expect(sameTabId).toBe(tabId)
    expect(useTabStore.getState().tabs).toEqual([
      {
        sessionId: '__subagent__session-1__tool-1',
        title: 'Kuhn updated',
        type: 'subagent',
        status: 'idle',
        sourceSessionId: 'session-1',
        subagentToolUseId: 'tool-1',
        subagentTaskId: 'agent-1',
      },
    ])
    expect(useTabStore.getState().activeTabId).toBe('__subagent__session-1__tool-1')
    expect(localStorage.getItem('cc-haha-open-tabs')).toBe(JSON.stringify({
      openTabs: [],
      activeTabId: null,
    }))
  })

  it('returns an ephemeral Agent Teams member to its workbench tab', () => {
    useTabStore.getState().openTab('session-1', 'Lead session')
    const workbenchTabId = useTabStore.getState().openTeamWorkbenchTab('session-1', 'Review team')
    const memberTabId = useTabStore.getState().openTeamMemberTab(
      'session-1',
      'reviewer@review-team',
      'Reviewer',
      workbenchTabId,
    )

    expect(useTabStore.getState().tabs.find((tab) => tab.sessionId === memberTabId)).toMatchObject({
      type: 'team-member',
      sourceSessionId: 'session-1',
      teamLeadSessionId: 'session-1',
      teamMemberAgentId: 'reviewer@review-team',
      returnTabId: workbenchTabId,
    })
    expect(localStorage.getItem('cc-haha-open-tabs')).toBe(JSON.stringify({
      openTabs: [{ sessionId: 'session-1', title: 'Lead session', type: 'session' }],
      activeTabId: 'session-1',
    }))

    useTabStore.getState().returnFromTeamMember(memberTabId)

    expect(useTabStore.getState().activeTabId).toBe(workbenchTabId)
    expect(useTabStore.getState().tabs.some((tab) => tab.sessionId === memberTabId)).toBe(false)
  })

  it('isolates the same member id across Team incarnations', () => {
    const oldTabId = useTabStore.getState().openTeamMemberTab(
      'shared-lead',
      'reviewer@same-name',
      'Old reviewer',
      undefined,
      'old-incarnation',
    )
    const newTabId = useTabStore.getState().openTeamMemberTab(
      'shared-lead',
      'reviewer@same-name',
      'New reviewer',
      undefined,
      'new-incarnation',
    )

    expect(newTabId).not.toBe(oldTabId)
    expect(useTabStore.getState().tabs.filter((tab) => tab.type === 'team-member')).toEqual([
      expect.objectContaining({ sessionId: oldTabId, teamIncarnationId: 'old-incarnation' }),
      expect.objectContaining({ sessionId: newTabId, teamIncarnationId: 'new-incarnation' }),
    ])
  })

  it('does not let async tab restore overwrite tabs opened while restore is in flight', async () => {
    let resolveSessions: (value: unknown) => void = () => {}
    vi.mocked(sessionsApi.list).mockReturnValueOnce(new Promise((resolve) => {
      resolveSessions = resolve
    }) as never)
    localStorage.setItem('cc-haha-open-tabs', JSON.stringify({
      openTabs: [{ sessionId: 'session-1', title: 'Old Session', type: 'session' }],
      activeTabId: 'session-1',
    }))

    const restore = useTabStore.getState().restoreTabs()
    useTabStore.getState().openTab(SETTINGS_TAB_ID, 'Settings', 'settings')
    resolveSessions({ sessions: [{ id: 'session-1', title: 'Old Session' }] })
    await restore

    expect(useTabStore.getState().activeTabId).toBe(SETTINGS_TAB_ID)
    expect(useTabStore.getState().tabs).toEqual([
      {
        sessionId: SETTINGS_TAB_ID,
        title: 'Settings',
        type: 'settings',
        status: 'idle',
      },
    ])
  })

  it('restores the market tab without requiring a server session', async () => {
    localStorage.setItem('cc-haha-open-tabs', JSON.stringify({
      openTabs: [{ sessionId: MARKET_TAB_ID, title: 'Market', type: 'market' }],
      activeTabId: MARKET_TAB_ID,
    }))

    await useTabStore.getState().restoreTabs()

    expect(useTabStore.getState().tabs).toEqual([
      {
        sessionId: MARKET_TAB_ID,
        title: 'Market',
        type: 'market',
        status: 'idle',
      },
    ])
    expect(useTabStore.getState().activeTabId).toBe(MARKET_TAB_ID)
  })

  it('restores historical session tabs by id with metadata ready before activation', async () => {
    const historical = historicalSummary()
    localStorage.setItem('cc-haha-open-tabs', JSON.stringify({
      openTabs: [
        { sessionId: historical.id, title: 'Saved old title', type: 'session' },
      ],
      activeTabId: historical.id,
    }))
    vi.mocked(sessionsApi.list).mockResolvedValue({ sessions: [], total: 5000 })
    vi.mocked(sessionsApi.getSummary).mockResolvedValue(historical)
    let metadataAtActivation: unknown
    const unsubscribe = useTabStore.subscribe((state) => {
      if (state.activeTabId !== historical.id) return
      metadataAtActivation = {
        session: useSessionStore.getState().sessions.find((session) => session.id === historical.id),
        runtime: useSessionRuntimeStore.getState().selections[historical.id],
      }
    })

    try {
      await useTabStore.getState().restoreTabs()
    } finally {
      unsubscribe()
    }

    expect(sessionsApi.list).toHaveBeenCalledExactlyOnceWith({ limit: 200 })
    expect(sessionsApi.getSummary).toHaveBeenCalledExactlyOnceWith(historical.id)
    expect(metadataAtActivation).toEqual({
      session: historical,
      runtime: { providerId: 'historical-provider', modelId: 'historical-model', effortLevel: 'high' },
    })
    expect(useTabStore.getState().tabs).toEqual([
      { sessionId: historical.id, title: historical.title, type: 'session', status: 'idle' },
    ])

    useTabStore.getState().closeTab(historical.id)
    await useSessionStore.getState().fetchSessions()
    expect(sessionsApi.list).toHaveBeenLastCalledWith({ view: 'sidebar', perProjectLimit: 6 })
    expect(useSessionStore.getState().sessions).toEqual([])
  })

  it('hydrates a restored session inside the recent page but outside the sidebar preview', async () => {
    const restored = historicalSummary('restored-eighth-session')
    const recent = Array.from({ length: 7 }, (_, index) => ({
      ...historicalSummary(`newer-session-${index}`),
      modifiedAt: '2026-08-01T00:00:00.000Z',
    }))
    useSessionStore.setState({ sessions: recent.slice(0, 6) })
    localStorage.setItem('cc-haha-open-tabs', JSON.stringify({
      openTabs: [{ sessionId: restored.id, title: 'Saved title', type: 'session' }],
      activeTabId: restored.id,
    }))
    vi.mocked(sessionsApi.list)
      .mockResolvedValueOnce({ sessions: [...recent, restored], total: 8 })
      .mockResolvedValue({ sessions: recent.slice(0, 6), total: 8 })
    let metadataAtActivation: unknown
    const unsubscribe = useTabStore.subscribe((state) => {
      if (state.activeTabId === restored.id) {
        metadataAtActivation = useSessionStore.getState().sessions.find((session) => session.id === restored.id)
      }
    })
    try {
      await useTabStore.getState().restoreTabs()
    } finally {
      unsubscribe()
    }

    expect(metadataAtActivation).toEqual(restored)
    expect(sessionsApi.getSummary).not.toHaveBeenCalled()
    expect(useSessionStore.getState().historicalSessionIds).toEqual(new Set([restored.id]))
    expect(useSessionStore.getState().sessions).not.toContainEqual(recent[6])
    await useSessionStore.getState().fetchSessions()
    expect(useSessionStore.getState().sessions).toContainEqual(restored)
    expect(useTabStore.getState().tabs[0]?.title).toBe(restored.title)
    useTabStore.getState().closeTab(restored.id)
    await useSessionStore.getState().fetchSessions()
    expect(useSessionStore.getState().sessions).not.toContainEqual(restored)
  })

  it('restores un-migrated retired Trace tabs as the traced session chat tab', async () => {
    // Second guard behind persistenceMigrations: a schema-5 payload that
    // reaches restore unchanged must not resurrect the removed Trace page.
    const historical = historicalSummary()
    localStorage.setItem('cc-haha-open-tabs', JSON.stringify({
      openTabs: [
        { sessionId: '__traces__', title: 'Traces', type: 'traces' },
        { sessionId: `__trace__${historical.id}`, title: 'Saved trace title', type: 'trace', traceSessionId: historical.id },
        { sessionId: historical.id, title: 'Saved chat title', type: 'session' },
      ],
      activeTabId: `__trace__${historical.id}`,
    }))
    vi.mocked(sessionsApi.list).mockResolvedValue({ sessions: [], total: 0 })
    vi.mocked(sessionsApi.getSummary).mockResolvedValue(historical)

    await useTabStore.getState().restoreTabs()

    expect(sessionsApi.getSummary).toHaveBeenCalledExactlyOnceWith(historical.id)
    expect(useTabStore.getState().tabs).toEqual([
      { sessionId: historical.id, title: historical.title, type: 'session', status: 'idle' },
    ])
    expect(useTabStore.getState().activeTabId).toBe(historical.id)

    useTabStore.getState().saveTabs()
    expect(JSON.parse(localStorage.getItem('cc-haha-open-tabs')!)).toEqual({
      openTabs: [{ sessionId: historical.id, title: historical.title, type: 'session' }],
      activeTabId: historical.id,
    })
  })

  it('clears the saved tabs when only the retired Trace list was open', async () => {
    localStorage.setItem('cc-haha-open-tabs', JSON.stringify({
      openTabs: [{ sessionId: '__traces__', title: 'Traces', type: 'traces' }],
      activeTabId: '__traces__',
    }))

    await useTabStore.getState().restoreTabs()

    expect(useTabStore.getState().tabs).toEqual([])
    expect(sessionsApi.list).not.toHaveBeenCalled()
    expect(localStorage.getItem('cc-haha-open-tabs')).toBeNull()
  })

  it('drops only tabs whose individual historical summary returns 404', async () => {
    const available = historicalSummary('history-available')
    localStorage.setItem('cc-haha-open-tabs', JSON.stringify({
      openTabs: [
        { sessionId: 'history-missing', title: 'Deleted session', type: 'session' },
        { sessionId: available.id, title: 'Available session', type: 'session' },
      ],
      activeTabId: 'history-missing',
    }))
    vi.mocked(sessionsApi.getSummary)
      .mockRejectedValueOnce(new ApiError(404, 'Session not found'))
      .mockResolvedValueOnce(available)

    await useTabStore.getState().restoreTabs()

    expect(useTabStore.getState().tabs.map((tab) => tab.sessionId)).toEqual([available.id])
    expect(useTabStore.getState().activeTabId).toBe(available.id)
    expect(sessionsApi.list).toHaveBeenCalledExactlyOnceWith({ limit: 200 })
  })

  it('preserves saved tabs when a historical lookup has a transient failure', async () => {
    const persisted = JSON.stringify({
      openTabs: [{ sessionId: 'history-offline', title: 'Saved session', type: 'session' }],
      activeTabId: 'history-offline',
    })
    localStorage.setItem('cc-haha-open-tabs', persisted)
    vi.mocked(sessionsApi.getSummary).mockRejectedValueOnce(new ApiError(503, 'Server unavailable'))

    await useTabStore.getState().restoreTabs()

    expect(localStorage.getItem('cc-haha-open-tabs')).toBe(persisted)
    expect(useSessionStore.getState().sessions).toEqual([])
    expect(useUIStore.getState().toasts[0]).toMatchObject({ type: 'error', action: { onClick: expect.any(Function) } })
    vi.mocked(sessionsApi.getSummary).mockResolvedValueOnce(historicalSummary('history-offline'))
    useUIStore.getState().toasts[0]!.action!.onClick()
    await vi.waitFor(() => expect(useTabStore.getState().activeTabId).toBe('history-offline'))
  })

  it('retains the snapshot when every saved session is unavailable', async () => {
    const saved = JSON.stringify({ openTabs: [{ sessionId: 'missing-all', title: 'Saved' }], activeTabId: 'missing-all' })
    localStorage.setItem('cc-haha-open-tabs', saved)
    await useTabStore.getState().restoreTabs()
    expect(useTabStore.getState().tabs).toEqual([])
    expect(localStorage.getItem('cc-haha-open-tabs')).toBe(saved)
    expect(useUIStore.getState().toasts[0]).toMatchObject({ type: 'error', action: { onClick: expect.any(Function) } })
    vi.mocked(sessionsApi.getSummary).mockResolvedValueOnce(historicalSummary('missing-all'))
    await useTabStore.getState().restoreTabs()
    expect(useTabStore.getState().activeTabId).toBe('missing-all')
  })

  it.each(['{broken', '{"openTabs":null}', '{"openTabs":[null]}'])('reports malformed saved data without deleting it: %s', async (saved) => {
    localStorage.setItem('cc-haha-open-tabs', saved)
    await useTabStore.getState().restoreTabs()
    expect(localStorage.getItem('cc-haha-open-tabs')).toBe(saved)
    expect(useUIStore.getState().toasts[0]?.type).toBe('error')
  })

  it('keeps saved tabs and offers retry when the recent session list is offline', async () => {
    const saved = JSON.stringify({ openTabs: [{ sessionId: 'list-offline', title: 'Saved' }], activeTabId: 'list-offline' })
    localStorage.setItem('cc-haha-open-tabs', saved)
    vi.mocked(sessionsApi.list).mockRejectedValueOnce(new ApiError(503, 'offline'))
    await useTabStore.getState().restoreTabs()
    expect(localStorage.getItem('cc-haha-open-tabs')).toBe(saved)
    expect(useUIStore.getState().toasts[0]).toMatchObject({ type: 'error', action: { onClick: expect.any(Function) } })
  })

  it('reports storage write failures and offers to retry saving current tabs', async () => {
    useTabStore.getState().openTab('save-before', 'Before')
    const saved = localStorage.getItem('cc-haha-open-tabs')
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota exceeded') })
    useTabStore.getState().openTab('save-after', 'After')
    expect(localStorage.getItem('cc-haha-open-tabs')).toBe(saved)
    expect(useTabStore.getState().activeTabId).toBe('save-after')
    expect(useUIStore.getState().toasts[0]?.type).toBe('error')
    write.mockRestore()
    useUIStore.getState().toasts[0]!.action!.onClick()
    expect(JSON.parse(localStorage.getItem('cc-haha-open-tabs')!).activeTabId).toBe('save-after')
  })

  it('does not activate or hydrate restored history after a user opens a tab during its lookup', async () => {
    const historical = historicalSummary()
    let resolveSummary!: (session: typeof historical) => void
    vi.mocked(sessionsApi.getSummary).mockReturnValueOnce(new Promise((resolve) => {
      resolveSummary = resolve
    }))
    localStorage.setItem('cc-haha-open-tabs', JSON.stringify({
      openTabs: [{ sessionId: historical.id, title: 'Saved session', type: 'session' }],
      activeTabId: historical.id,
    }))
    const restoring = useTabStore.getState().restoreTabs()
    await vi.waitFor(() => expect(sessionsApi.getSummary).toHaveBeenCalledOnce())
    useTabStore.getState().openTab(SETTINGS_TAB_ID, 'Settings', 'settings')
    resolveSummary(historical)
    await restoring

    expect(useTabStore.getState().activeTabId).toBe(SETTINGS_TAB_ID)
    expect(useTabStore.getState().tabs.map((tab) => tab.sessionId)).toEqual([SETTINGS_TAB_ID])
    expect(useSessionStore.getState().sessions).toEqual([])
    expect(useSessionRuntimeStore.getState().selections[historical.id]).toBeUndefined()
  })

  it('bounds simultaneous historical summary lookups while restoring several tabs', async () => {
    const ids = ['history-a', 'history-b', 'history-c']
    localStorage.setItem('cc-haha-open-tabs', JSON.stringify({
      openTabs: ids.map((sessionId) => ({ sessionId, title: sessionId, type: 'session' })),
      activeTabId: ids[0],
    }))
    let activeRequests = 0
    let maximumActiveRequests = 0
    vi.mocked(sessionsApi.getSummary).mockImplementation(async (id) => {
      activeRequests += 1
      maximumActiveRequests = Math.max(maximumActiveRequests, activeRequests)
      await new Promise((resolve) => setTimeout(resolve, 0))
      activeRequests -= 1
      return historicalSummary(id)
    })

    await useTabStore.getState().restoreTabs()

    expect(sessionsApi.getSummary).toHaveBeenCalledTimes(ids.length)
    expect(maximumActiveRequests).toBe(1)
    expect(useTabStore.getState().tabs.map((tab) => tab.sessionId)).toEqual(ids)
    expect(sessionsApi.list).toHaveBeenCalledExactlyOnceWith({ limit: 200 })
  })

  it.each(['2026-08-01T00:00:00.000Z', '2026-08-02T00:00:00.000Z'])(
    'keeps recent metadata refreshed while restoring historical tabs (%s)',
    async (refreshedAt) => {
      const historical = historicalSummary()
      const savedRecent = {
        ...historicalSummary('recent-session'),
        modifiedAt: '2026-08-01T00:00:00.000Z',
        title: 'Before refresh',
        runtimeProviderId: 'provider-before',
        runtimeModelId: 'model-before',
      }
      const freshRecent = {
        ...savedRecent,
        modifiedAt: refreshedAt,
        title: 'After refresh',
        permissionMode: 'acceptEdits',
        runtimeProviderId: 'provider-after',
        runtimeModelId: 'model-after',
      }
      localStorage.setItem('cc-haha-open-tabs', JSON.stringify({
        openTabs: [
          { sessionId: savedRecent.id, title: savedRecent.title, type: 'session' },
          { sessionId: historical.id, title: historical.title, type: 'session' },
        ],
        activeTabId: savedRecent.id,
      }))
      vi.mocked(sessionsApi.list)
        .mockResolvedValueOnce({ sessions: [savedRecent], total: 5000 })
        .mockResolvedValueOnce({ sessions: [freshRecent], total: 5000 })
      let resolveSummary!: (session: typeof historical) => void
      vi.mocked(sessionsApi.getSummary).mockReturnValueOnce(new Promise((resolve) => {
        resolveSummary = resolve
      }))

      const restoring = useTabStore.getState().restoreTabs()
      await vi.waitFor(() => expect(sessionsApi.getSummary).toHaveBeenCalledOnce())
      await useSessionStore.getState().fetchSessions()
      resolveSummary(historical)
      await restoring

      expect(sessionsApi.list).toHaveBeenNthCalledWith(1, { limit: 200 })
      expect(sessionsApi.list).toHaveBeenNthCalledWith(2, { view: 'sidebar', perProjectLimit: 6 })
      expect(useSessionStore.getState().sessions.find((session) => session.id === freshRecent.id))
        .toEqual(freshRecent)
      expect(useSessionRuntimeStore.getState().selections[freshRecent.id]).toEqual({
        providerId: freshRecent.runtimeProviderId,
        modelId: freshRecent.runtimeModelId,
        effortLevel: freshRecent.effortLevel,
      })
      expect(useTabStore.getState().tabs.find((tab) => tab.sessionId === freshRecent.id)?.title)
        .toBe(freshRecent.title)
    },
  )

  it('hydrates restored tabs with authoritative transcript runtime metadata', async () => {
    useSessionRuntimeStore.setState({ selections: { 'session-1': {
      providerId: null,
      modelId: 'gpt-5.4',
      effortLevel: 'max',
    } } })
    localStorage.setItem('cc-haha-open-tabs', JSON.stringify({
      openTabs: [{ sessionId: 'session-1', title: 'Runtime session', type: 'session' }],
      activeTabId: 'session-1',
    }))
    vi.mocked(sessionsApi.list).mockResolvedValue({
      sessions: [{
        id: 'session-1',
        title: 'Runtime session',
        runtimeProviderId: 'provider-latest',
        runtimeModelId: 'anthropic/claude-opus-4.7',
        effortLevel: 'max',
      }],
      total: 1,
    } as never)

    await useTabStore.getState().restoreTabs()

    expect(useSessionRuntimeStore.getState().selections['session-1']).toEqual({
      providerId: 'provider-latest',
      modelId: 'anthropic/claude-opus-4.7',
      effortLevel: 'max',
    })
  })

  it('canonicalizes mismatched persisted special tab ids and types during restore', async () => {
    localStorage.setItem('cc-haha-open-tabs', JSON.stringify({
      openTabs: [
        { sessionId: SETTINGS_TAB_ID, title: 'Settings', type: 'market' },
        { sessionId: MARKET_TAB_ID, title: 'Market', type: 'settings' },
      ],
      activeTabId: SETTINGS_TAB_ID,
    }))

    await useTabStore.getState().restoreTabs()

    expect(useTabStore.getState().tabs).toEqual([
      {
        sessionId: SETTINGS_TAB_ID,
        title: 'Settings',
        type: 'settings',
        status: 'idle',
      },
      {
        sessionId: MARKET_TAB_ID,
        title: 'Market',
        type: 'market',
        status: 'idle',
      },
    ])
    expect(useTabStore.getState().activeTabId).toBe(SETTINGS_TAB_ID)
  })
})

it('maps both legacy market entry points to one canonical tab', () => {
  useTabStore.setState({ tabs: [], activeTabId: null })
  useTabStore.getState().openTab(MARKET_TAB_ID, 'Skills', 'market')
  useTabStore.getState().openTab(CONNECTORS_TAB_ID, 'Extensions', 'connectors')
  expect(useTabStore.getState().tabs).toHaveLength(1)
  expect(useTabStore.getState().tabs[0]).toMatchObject({ sessionId: MARKET_TAB_ID, type: 'market' })
  expect(useTabStore.getState().activeTabId).toBe(MARKET_TAB_ID)
})

it('restores duplicate legacy markets as one tab and retains their active selection', async () => {
  useTabStore.setState({ tabs: [], activeTabId: null })
  vi.mocked(sessionsApi.list).mockResolvedValue({ sessions: [] } as never)
  localStorage.setItem('cc-haha-open-tabs', JSON.stringify({ openTabs: [
    { sessionId: SETTINGS_TAB_ID, title: 'Settings', type: 'settings' },
    { sessionId: MARKET_TAB_ID, title: 'Skills', type: 'market' },
    { sessionId: CONNECTORS_TAB_ID, title: 'Connectors', type: 'connectors' },
  ], activeTabId: CONNECTORS_TAB_ID }))
  await useTabStore.getState().restoreTabs()
  expect(useTabStore.getState().tabs.map(tab => tab.sessionId)).toEqual([SETTINGS_TAB_ID, MARKET_TAB_ID])
  expect(useTabStore.getState().activeTabId).toBe(MARKET_TAB_ID)
})

describe('per-profile remote tab storage', () => {
  afterEach(() => {
    setActiveTabProfileScope('local')
  })

  // Regression: the shared `{profileId: tabs}` map was rewritten whole on every
  // save, so whichever window saved second dropped the other profile's tabs.
  it('keeps both profiles when two windows save in turn', () => {
    useTabStore.setState({ tabs: [], activeTabId: null })
    setActiveTabProfileScope('srv-ubuntu')
    useTabStore.getState().openTab('ubuntu-session', 'Ubuntu Task', 'session')
    useTabStore.getState().saveTabs()

    // The second window reads storage before the first one wrote, then saves.
    setActiveTabProfileScope('srv-mac')
    useTabStore.setState({ tabs: [], activeTabId: null })
    useTabStore.getState().openTab('mac-session', 'Mac Task', 'session')
    useTabStore.getState().saveTabs()

    expect(JSON.parse(localStorage.getItem(serverProfileTabsStorageKey('srv-ubuntu'))!)).toEqual({
      openTabs: [{ sessionId: 'ubuntu-session', title: 'Ubuntu Task', type: 'session' }],
      activeTabId: 'ubuntu-session',
    })
    expect(JSON.parse(localStorage.getItem(serverProfileTabsStorageKey('srv-mac'))!)).toEqual({
      openTabs: [{ sessionId: 'mac-session', title: 'Mac Task', type: 'session' }],
      activeTabId: 'mac-session',
    })
    expect(localStorage.getItem('cc-haha-server-profile-tabs')).toBeNull()
  })

  it('reads back only the tabs of the active profile and removes its slot when emptied', async () => {
    vi.mocked(sessionsApi.list).mockResolvedValue({ sessions: [] } as never)
    localStorage.setItem(serverProfileTabsStorageKey('srv-ubuntu'), JSON.stringify({
      openTabs: [{ sessionId: SETTINGS_TAB_ID, title: 'Settings', type: 'settings' }],
      activeTabId: SETTINGS_TAB_ID,
    }))
    localStorage.setItem(serverProfileTabsStorageKey('srv-mac'), JSON.stringify({
      openTabs: [{ sessionId: MARKET_TAB_ID, title: 'Skills', type: 'market' }],
      activeTabId: MARKET_TAB_ID,
    }))

    useTabStore.setState({ tabs: [], activeTabId: null })
    setActiveTabProfileScope('srv-mac')
    await useTabStore.getState().restoreTabs()
    expect(useTabStore.getState().tabs.map(tab => tab.sessionId)).toEqual([MARKET_TAB_ID])

    // Closing the last tab clears this profile's slot and leaves the other alone.
    useTabStore.setState({ tabs: [], activeTabId: null })
    useTabStore.getState().saveTabs()
    expect(localStorage.getItem(serverProfileTabsStorageKey('srv-mac'))).toBeNull()
    expect(localStorage.getItem(serverProfileTabsStorageKey('srv-ubuntu'))).not.toBeNull()
  })
})
