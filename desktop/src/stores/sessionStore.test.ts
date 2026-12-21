import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { branchMock, createMock, deleteMock, batchDeleteMock, listMock, projectHistoryMock, recentHistoryMock, archiveMock, setPinnedMock, summaryMock, invalidateRecentProjectsCacheMock } = vi.hoisted(() => ({
  branchMock: vi.fn(),
  createMock: vi.fn(),
  deleteMock: vi.fn(),
  batchDeleteMock: vi.fn(),
  listMock: vi.fn(),
  projectHistoryMock: vi.fn(),
  recentHistoryMock: vi.fn(),
  archiveMock: vi.fn(),
  setPinnedMock: vi.fn(),
  summaryMock: vi.fn(),
  invalidateRecentProjectsCacheMock: vi.fn(),
}))

vi.mock('../api/sessions', () => ({
  sessionsApi: {
    branch: branchMock,
    create: createMock,
    list: listMock,
    listProjectHistory: projectHistoryMock,
    listRecentHistory: recentHistoryMock,
    delete: deleteMock,
    batchDelete: batchDeleteMock,
    rename: vi.fn(),
    setArchived: archiveMock,
    setPinned: setPinnedMock,
    getSummary: summaryMock,
    invalidateGitInfo: vi.fn(),
  },
}))

vi.mock('../lib/recentProjectsCache', () => ({
  invalidateRecentProjectsCache: invalidateRecentProjectsCacheMock,
}))

import { useSessionStore } from './sessionStore'
import { useSessionRuntimeStore } from './sessionRuntimeStore'
import { useSettingsStore } from './settingsStore'
import { useTabStore } from './tabStore'
import { ApiError } from '../api/client'
import type { SessionListItem } from '../types/session'

const initialState = useSessionStore.getState()

function makeSession(id: string, modifiedAt: string, title = id) {
  return {
    id,
    title,
    createdAt: modifiedAt,
    modifiedAt,
    messageCount: 1,
    projectPath: '/workspace/project',
    projectRoot: '/workspace/project',
    workDir: '/workspace/project',
    workDirExists: true,
  }
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeIndexStatus(
  state: 'off' | 'building' | 'ready' | 'degraded',
  indexed = 0,
  discovered = indexed,
) {
  return {
    mode: state === 'off' ? 'off' as const : 'on' as const,
    state,
    discovered,
    indexed,
    degradedSources: state === 'degraded' ? 1 : 0,
    databaseBytes: 4096,
    walBytes: 0,
    lastUpdatedAt: '2026-07-15T00:00:00.000Z',
    lastErrorCode: state === 'degraded' ? 'source_unreadable' : null,
  }
}

describe('sessionStore', () => {
  beforeEach(() => {
    branchMock.mockReset()
    createMock.mockReset()
    deleteMock.mockReset()
    batchDeleteMock.mockReset()
    listMock.mockReset()
    projectHistoryMock.mockReset()
    recentHistoryMock.mockReset()
    archiveMock.mockReset()
    setPinnedMock.mockReset()
    summaryMock.mockReset()
    invalidateRecentProjectsCacheMock.mockReset()
    localStorage.removeItem('cc-haha-sidebar-pinned-sessions')
    useSessionStore.getState().releaseRecentHistory()
    useSessionStore.getState().setPinnedSessionIds([])
    useSessionStore.setState({
      ...initialState,
      sessions: [],
      activeSessionId: null,
      isLoading: false,
      error: null,
      indexStatus: null,
      pinnedSessionIds: [],
      selectedSessionIds: new Set(),
    })
    useSettingsStore.setState({ permissionMode: 'default' })
    useTabStore.setState({ tabs: [], activeTabId: null })
    useSessionRuntimeStore.setState({ selections: {} })
  })

  afterEach(() => {
    useSessionStore.setState(initialState)
    useSettingsStore.setState({ permissionMode: 'default' })
    useTabStore.setState({ tabs: [], activeTabId: null })
    useSessionRuntimeStore.setState({ selections: {} })
  })

  it('archives a loaded session without releasing its open tab or runtime selection, and rejects a stale list', async () => {
    const item = makeSession('archive-open', '2026-10-01T00:00:00Z')
    useSessionStore.getState().openHistoricalSession(item)
    useSessionRuntimeStore.getState().setSelection(item.id, { providerId: 'fixture', modelId: 'test' })
    useSessionStore.setState({ recentSessionIds: new Set([item.id]), projectSessionTotals: { '/workspace/project': 1 } })
    const pending = createDeferred<{ sessions: typeof item[]; total: number }>()
    listMock.mockReturnValueOnce(pending.promise).mockResolvedValue({ sessions: [], total: 0, projects: [{ projectRoot: '/workspace/project', total: 0, archivedTotal: 1 }] })
    const refresh = useSessionStore.getState().fetchSessions()
    archiveMock.mockResolvedValue({ success: true, archived: true })
    await useSessionStore.getState().setSessionArchived(item.id, true)
    pending.resolve({ sessions: [item], total: 1 })
    await refresh
    expect(useSessionStore.getState().sessions.find(s => s.id === item.id)?.archived).toBe(true)
    expect(useSessionStore.getState().recentSessionIds.has(item.id)).toBe(false)
    expect(useSessionStore.getState().projectArchivedTotals['/workspace/project']).toBe(1)
    expect(useTabStore.getState().tabs.some(tab => tab.type === 'session' && tab.sessionId === item.id)).toBe(true)
    expect(useSessionRuntimeStore.getState().selections[item.id]).toEqual({ providerId: 'fixture', modelId: 'test' })
    expect(deleteMock).not.toHaveBeenCalled()
  })

  it('preserves a session on archive rejection and can restore archived metadata', async () => {
    const item = makeSession('archive-restore', '2026-10-01T00:00:00Z')
    useSessionStore.getState().openHistoricalSession(item)
    archiveMock.mockRejectedValueOnce(new ApiError(409, { code: 'SESSION_ACTIVE', message: 'Session is active' }))
    await expect(useSessionStore.getState().setSessionArchived(item.id, true)).rejects.toMatchObject({ status: 409 })
    expect(useSessionStore.getState().sessions[0]?.archived).not.toBe(true)
    useSessionStore.setState({ sessions: [{ ...item, archived: true }] })
    archiveMock.mockResolvedValue({ success: true, archived: false })
    summaryMock.mockResolvedValue({ ...item, archived: true })
    listMock.mockResolvedValue({ sessions: [{ ...item, archived: false }], total: 1 })
    await useSessionStore.getState().setSessionArchived(item.id, false)
    expect(useSessionStore.getState().sessions[0]?.archived).toBe(false)
    expect(archiveMock).toHaveBeenLastCalledWith(item.id, false)
  })

  it('archives a batch with one refresh, keeps refused sessions, and restores the batch together', async () => {
    const first = makeSession('batch-first', '2026-10-03T00:00:00Z')
    const busy = makeSession('batch-busy', '2026-10-02T00:00:00Z')
    const last = makeSession('batch-last', '2026-10-01T00:00:00Z')
    useSessionStore.setState({
      sessions: [first, busy, last],
      recentSessionIds: new Set([first.id, busy.id, last.id]),
      selectedSessionIds: new Set([first.id, busy.id, last.id]),
    })
    archiveMock.mockImplementation(async (id: string, archived: boolean) => {
      if (id === busy.id) throw new ApiError(409, { code: 'SESSION_ACTIVE', message: 'Session is active' })
      return { success: true, archived }
    })
    listMock.mockResolvedValue({ sessions: [busy], total: 1 })

    const archived = await useSessionStore.getState().setSessionsArchived([first.id, busy.id, last.id], true)

    expect(archived.successes).toEqual([first.id, last.id])
    expect(archived.failures).toEqual([{ id: busy.id, error: expect.objectContaining({ status: 409 }) }])
    expect(archiveMock.mock.calls).toEqual([[first.id, true], [busy.id, true], [last.id, true]])
    expect(listMock).toHaveBeenCalledTimes(1)
    const afterArchive = useSessionStore.getState()
    expect(afterArchive.sessions.find(s => s.id === busy.id)?.archived).not.toBe(true)
    expect([...afterArchive.recentSessionIds]).toEqual([busy.id])
    expect([...afterArchive.selectedSessionIds]).toEqual([busy.id])

    listMock.mockClear()
    summaryMock.mockImplementation(async (id: string) => ({ ...(id === first.id ? first : last), archived: true }))
    listMock.mockResolvedValue({ sessions: [first, busy, last], total: 3 })
    const restored = await useSessionStore.getState().setSessionsArchived(archived.successes, false)

    expect(restored).toEqual({ successes: [first.id, last.id], failures: [] })
    expect(listMock).toHaveBeenCalledTimes(1)
    expect(useSessionStore.getState().sessions.filter(s => s.archived).map(s => s.id)).toEqual([])
    expect(useSessionStore.getState().sessions.map(s => s.id)).toEqual(expect.arrayContaining([first.id, busy.id, last.id]))
  })

  it('refreshes archive flags on cached historical tabs when another client archives or restores them', async () => {
    const item = makeSession('archive-other-client', '2020-01-01T00:00:00Z')
    useSessionStore.getState().openHistoricalSession(item)
    listMock.mockResolvedValueOnce({ sessions: [], total: 0, archivedSessionIds: [item.id] })
    await useSessionStore.getState().fetchSessions()
    expect(useSessionStore.getState().sessions.find(s => s.id === item.id)?.archived).toBe(true)
    listMock.mockResolvedValueOnce({ sessions: [], total: 100, archivedSessionIds: [] })
    await useSessionStore.getState().fetchSessions()
    expect(useSessionStore.getState().sessions.find(s => s.id === item.id)?.archived).toBe(false)
  })

  it('honors an archive browser snapshot while preserving newer cached session metadata', () => {
    const item = makeSession('archive-open-snapshot', '2026-10-01T00:00:00Z', 'Newer local title')
    useSessionStore.setState({ sessions: [item] })
    useSessionStore.getState().openHistoricalSession({ ...item, title: 'Old title', modifiedAt: '2020-01-01T00:00:00Z', archived: true })
    expect(useSessionStore.getState().sessions[0]).toMatchObject({ id: item.id, title: item.title, archived: true })
  })

  it('puts a restored old session back into an expanded project even after its final history page', async () => {
    const root = '/workspace/project'
    const recent = Array.from({ length: 6 }, (_, index) => makeSession(`archive-recent-${index}`, `2026-10-0${index + 1}T00:00:00Z`))
    const old = makeSession('archive-old-last-page', '2020-01-01T00:00:00Z')
    listMock.mockResolvedValue({ sessions: recent, total: 7, projects: [{ projectRoot: root, total: 7 }] })
    projectHistoryMock.mockResolvedValue({ sessions: [old], nextCursor: null })
    archiveMock.mockResolvedValue({ success: true })
    summaryMock.mockResolvedValue({ ...old, archived: true })
    await useSessionStore.getState().fetchSessions()
    await useSessionStore.getState().loadMoreProjectSessions(root)
    await useSessionStore.getState().setSessionArchived(old.id, true)
    expect(useSessionStore.getState().sessions.some(session => session.id === old.id)).toBe(false)
    await useSessionStore.getState().setSessionArchived(old.id, false)
    expect(useSessionStore.getState().sessions.find(session => session.id === old.id)).toMatchObject({ archived: false })
    expect(useSessionStore.getState().projectHistory[root]?.sessionIds.has(old.id)).toBe(true)
    expect(useSessionStore.getState().projectHistory[root]?.hasMore).toBe(false)
  })

  it('returns a new session id before the background refresh completes', async () => {
    createMock.mockResolvedValue({ sessionId: 'session-optimistic-1' })
    listMock.mockImplementation(() => new Promise(() => {}))

    const result = await Promise.race([
      useSessionStore.getState().createSession('D:/workspace/code/myself_code/cc-haha'),
      delay(100).then(() => 'timed-out'),
    ])

    expect(result).toBe('session-optimistic-1')
    expect(useSessionStore.getState().activeSessionId).toBe('session-optimistic-1')
    expect(useSessionStore.getState().sessions[0]).toMatchObject({
      id: 'session-optimistic-1',
      title: 'New Session',
      workDir: 'D:/workspace/code/myself_code/cc-haha',
      workDirExists: true,
    })
    expect(invalidateRecentProjectsCacheMock).toHaveBeenCalledOnce()
    expect(createMock).toHaveBeenCalledWith({
      workDir: 'D:/workspace/code/myself_code/cc-haha',
    })
    expect(listMock).toHaveBeenCalledOnce()
  })

  it('retains a locally created session until the refreshed list has observed it', async () => {
    const existing = makeSession('session-existing', '2026-05-07T00:00:00.000Z')
    const created = {
      ...makeSession('session-created', '2026-05-07T00:00:01.000Z'),
      messageCount: 0,
      title: 'New Session',
    }
    createMock.mockResolvedValue({ sessionId: created.id, workDir: created.workDir })
    listMock
      .mockResolvedValueOnce({ sessions: [existing], total: 1 })
      .mockResolvedValueOnce({ sessions: [created, existing], total: 2 })
      .mockResolvedValueOnce({ sessions: [existing], total: 1 })

    await useSessionStore.getState().createSession(created.workDir)
    await delay(0)

    expect(useSessionStore.getState().sessions).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: created.id, workDir: created.workDir }),
    ]))

    await useSessionStore.getState().fetchSessions()
    await useSessionStore.getState().fetchSessions()

    expect(useSessionStore.getState().sessions.map((session) => session.id))
      .toEqual([existing.id])
  })

  it('keeps an optimistic local title when a background refresh still returns a placeholder', async () => {
    const refresh = createDeferred<{
      sessions: Array<{
        id: string
        title: string
        createdAt: string
        modifiedAt: string
        messageCount: number
        projectPath: string
        workDir: string | null
        workDirExists: boolean
      }>
      total: number
    }>()
    createMock.mockResolvedValue({ sessionId: 'session-title-1', workDir: '/workspace/project' })
    listMock.mockReturnValue(refresh.promise)

    await useSessionStore.getState().createSession('/workspace/project')
    useSessionStore.getState().updateSessionTitle('session-title-1', '开始优化UI')

    refresh.resolve({
      sessions: [{
        id: 'session-title-1',
        title: 'Untitled Session',
        createdAt: '2026-05-07T00:00:00.000Z',
        modifiedAt: '2026-05-07T00:00:01.000Z',
        messageCount: 0,
        projectPath: '',
        workDir: '/workspace/project',
        workDirExists: true,
      }],
      total: 1,
    })
    await refresh.promise
    await delay(0)

    expect(useSessionStore.getState().sessions[0]?.title).toBe('开始优化UI')
  })

  it.each(['off', 'building'] as const)('keeps an init directory through stale %s list refreshes until persistence catches up', async indexMode => {
    const row = makeSession(`workspace-refresh-${indexMode}`, '2026-11-11T00:00:00Z')
    const other = makeSession('workspace-other', '2026-11-11T00:00:00Z')
    useSessionStore.setState({ sessions: [row, other] })
    const pending = createDeferred<{ sessions: typeof row[]; total: number }>()
    listMock.mockReturnValueOnce(pending.promise)
    const refresh = useSessionStore.getState().fetchSessions()
    const workDir = '/workspace/project/.claude/worktrees/entered'
    useSessionStore.getState().updateSessionWorkDir(row.id, workDir)
    const stale = { sessions: [row, other], total: 2, index: makeIndexStatus(indexMode) }
    pending.resolve(stale)
    await refresh
    expect(useSessionStore.getState().sessions.find(item => item.id === row.id)?.workDir).toBe(workDir)
    expect(useSessionStore.getState().sessions.find(item => item.id === other.id)?.workDir).toBe(other.workDir)
    listMock.mockResolvedValueOnce(stale)
    await useSessionStore.getState().fetchSessions()
    expect(useSessionStore.getState().sessions.find(item => item.id === row.id)?.workDir).toBe(workDir)
    listMock.mockResolvedValueOnce({ sessions: [{ ...row, workDir }, other], total: 2 })
    await useSessionStore.getState().fetchSessions()
    useSessionStore.getState().updateSessionWorkDir(row.id, row.workDir)
    expect(useSessionStore.getState().sessions.find(item => item.id === row.id)?.workDir).toBe(row.workDir)
  })

  it('applies a collaboration title that arrives before the indexed session row', async () => {
    useSessionStore.getState().updateSessionTitle('session-late-index', '安全相关更新分析')
    listMock.mockResolvedValue({
      sessions: [{
        ...makeSession('session-late-index', '2026-09-22T00:00:01.000Z'),
        title: 'Untitled Session',
      }],
      total: 1,
    })

    await useSessionStore.getState().fetchSessions()

    expect(useSessionStore.getState().sessions[0]?.title).toBe('安全相关更新分析')
  })

  it('syncs refreshed session titles into already-open tabs', async () => {
    useTabStore.getState().openTab('session-title-2', '```json {"title":')
    listMock.mockResolvedValue({
      sessions: [{
        id: 'session-title-2',
        title: '使用bash写一个shell，随便写点什么东西',
        createdAt: '2026-05-07T00:00:00.000Z',
        modifiedAt: '2026-05-07T00:00:01.000Z',
        messageCount: 3,
        projectPath: '',
        workDir: '/workspace/project',
        workDirExists: true,
      }],
      total: 1,
    })

    await useSessionStore.getState().fetchSessions()

    expect(useTabStore.getState().tabs[0]?.title).toBe('使用bash写一个shell，随便写点什么东西')
  })

  it('syncs transcript runtime metadata before a session is opened from the sidebar', async () => {
    // Simulate a selection loaded from storage, not a choice made this run.
    useSessionRuntimeStore.setState({ selections: { 'session-runtime-1': {
      providerId: null,
      modelId: 'gpt-5.4',
      effortLevel: 'max',
    } } })
    listMock.mockResolvedValue({
      sessions: [{
        ...makeSession('session-runtime-1', '2026-07-13T05:57:05.818Z'),
        runtimeProviderId: 'provider-latest',
        runtimeModelId: 'anthropic/claude-opus-4.7',
        effortLevel: 'max',
      }],
      total: 1,
    })

    await useSessionStore.getState().fetchSessions()

    expect(useSessionRuntimeStore.getState().selections['session-runtime-1']).toEqual({
      providerId: 'provider-latest',
      modelId: 'anthropic/claude-opus-4.7',
      effortLevel: 'max',
    })
  })

  it('does not roll back a model selected while a session-list request is in flight', async () => {
    const response = {
      sessions: [{
        ...makeSession('model-switch', '2026-09-20T00:00:00Z'),
        runtimeProviderId: 'kimi', runtimeModelId: 'k3[1m]',
      }],
      total: 1,
    }
    const request = createDeferred<typeof response>()
    listMock.mockReturnValueOnce(request.promise)
    const refresh = useSessionStore.getState().fetchSessions()
    const selection = { providerId: 'deepseek', modelId: 'deepseek-v4-flash' }
    useSessionRuntimeStore.getState().setSelection('model-switch', selection)
    request.resolve(response)
    await refresh

    expect(useSessionRuntimeStore.getState().selections['model-switch']).toEqual(selection)
    expect(useSessionStore.getState().sessions[0]?.id).toBe('model-switch')
  })

  it('updates a session message count without changing other metadata', () => {
    useSessionStore.setState({
      sessions: [makeSession('session-count-1', '2026-05-07T00:00:00.000Z', 'Working session')],
    })

    useSessionStore.getState().updateSessionMessageCount('session-count-1', 0)

    expect(useSessionStore.getState().sessions[0]).toMatchObject({
      id: 'session-count-1',
      title: 'Working session',
      messageCount: 0,
      workDir: '/workspace/project',
    })
  })

  it('hydrates only the selected historical session before activating its tab', () => {
    const historical = {
      ...makeSession('history-opened', '2025-01-01T00:00:00.000Z', 'Old worktree'),
      workDir: '/workspace/project/.claude/worktrees/old',
      workDirExists: false,
      workspaceState: 'worktree_removed' as const,
      permissionMode: 'acceptEdits',
      runtimeProviderId: 'provider-current',
      runtimeModelId: 'model-current',
      effortLevel: 'high' as const,
    }
    useSessionRuntimeStore.setState({ selections: { [historical.id]: {
      providerId: 'provider-stale',
      modelId: 'model-stale',
    } } })
    let observedAtActivation: unknown
    const unsubscribe = useTabStore.subscribe((state) => {
      if (state.activeTabId !== historical.id) return
      observedAtActivation = {
        session: useSessionStore.getState().sessions.find((session) => session.id === historical.id),
        runtime: useSessionRuntimeStore.getState().selections[historical.id],
      }
    })

    try {
      useSessionStore.getState().openHistoricalSession(historical)
    } finally {
      unsubscribe()
    }

    expect(observedAtActivation).toEqual({
      session: historical,
      runtime: {
        providerId: 'provider-current',
        modelId: 'model-current',
        effortLevel: 'high',
      },
    })
    expect(useTabStore.getState().tabs).toEqual([
      expect.objectContaining({ sessionId: historical.id, title: historical.title, type: 'session' }),
    ])
    expect(useSessionStore.getState().historicalSessionIds).toEqual(new Set([historical.id]))
    expect(listMock).not.toHaveBeenCalled()
  })

  it.each(['2025-01-01T00:00:00.000Z', '2026-08-01T00:00:00.000Z'])(
    'keeps current metadata when the history snapshot is not newer (%s)',
    (snapshotTime) => {
      const current = {
        ...makeSession('history-current', '2026-08-01T00:00:00.000Z', 'Current title'),
        permissionMode: 'plan',
        runtimeProviderId: 'provider-current',
        runtimeModelId: 'model-current',
      }
      const snapshot = {
        ...current,
        title: 'Stale history title',
        modifiedAt: snapshotTime,
        workDir: '/workspace/stale-worktree',
        permissionMode: 'acceptEdits',
        runtimeProviderId: 'provider-stale',
        runtimeModelId: 'model-stale',
      }
      useSessionStore.setState({ sessions: [current] })

      useSessionStore.getState().openHistoricalSession(snapshot)

      expect(useSessionStore.getState().sessions).toEqual([current])
      expect(useSessionRuntimeStore.getState().selections[current.id]).toEqual({
        providerId: 'provider-current',
        modelId: 'model-current',
      })
      expect(useTabStore.getState().tabs[0]?.title).toBe(current.title)
    },
  )

  it.each(['ready', 'building'] as const)('retains opened history across bounded %s refreshes and releases closed tabs', async (indexState) => {
    const historical = makeSession('history-retained', '2025-01-01T00:00:00.000Z')
    const recent = makeSession('history-recent', '2026-08-01T00:00:00.000Z')
    listMock.mockResolvedValue({
      sessions: [recent],
      total: 2000,
      index: makeIndexStatus(indexState, 1000, 2000),
    })
    useSessionStore.getState().openHistoricalSession(historical)
    useSessionStore.getState().updateSessionPermissionMode(historical.id, 'plan')

    await useSessionStore.getState().fetchSessions()
    expect(useSessionStore.getState().sessions).toEqual([
      recent,
      { ...historical, permissionMode: 'plan' },
    ])
    expect(listMock).toHaveBeenLastCalledWith({ view: 'sidebar', perProjectLimit: 6 })

    useTabStore.getState().closeTab(historical.id)
    await useSessionStore.getState().fetchSessions()
    expect(useSessionStore.getState().sessions).toEqual([recent])
    expect(useSessionStore.getState().historicalSessionIds).toEqual(new Set())
    expect(listMock).toHaveBeenLastCalledWith({ view: 'sidebar', perProjectLimit: 6 })
  })

  it('uses fresh recent metadata when an opened historical session reenters the recent page', async () => {
    const historical = makeSession('history-updated', '2025-01-01T00:00:00.000Z')
    useSessionStore.getState().openHistoricalSession(historical)
    const refreshed = { ...historical, title: 'Updated elsewhere', permissionMode: 'plan' }
    listMock.mockResolvedValue({ sessions: [refreshed], total: 1 })

    await useSessionStore.getState().fetchSessions()
    useTabStore.getState().closeTab(historical.id)
    await useSessionStore.getState().fetchSessions()

    expect(useSessionStore.getState().sessions).toEqual([refreshed])
    expect(useSessionStore.getState().historicalSessionIds).toEqual(new Set())
  })

  it.each(['single', 'batch'] as const)('does not resurrect deleted history from a pending refresh after %s deletion', async (deletion) => {
    const historical = makeSession(`history-deleted-${deletion}`, '2025-01-01T00:00:00.000Z')
    const pending = createDeferred<{ sessions: ReturnType<typeof makeSession>[]; total: number }>()
    listMock.mockReturnValueOnce(pending.promise).mockResolvedValue({ sessions: [], total: 0 })
    deleteMock.mockResolvedValue({ ok: true })
    batchDeleteMock.mockResolvedValue({ ok: true, successes: [historical.id], failures: [] })
    useSessionStore.getState().openHistoricalSession(historical)
    const refresh = useSessionStore.getState().fetchSessions()

    if (deletion === 'single') await useSessionStore.getState().deleteSession(historical.id)
    else await useSessionStore.getState().deleteSessions([historical.id])
    pending.resolve({ sessions: [historical], total: 1 })
    await refresh

    expect(useSessionStore.getState().sessions).toEqual([])
    expect(useSessionStore.getState().historicalSessionIds).toEqual(new Set())
    expect(useSessionStore.getState().isLoading).toBe(false)
    await useSessionStore.getState().fetchSessions()
    expect(useSessionStore.getState().sessions).toEqual([])
  })

  it('requests a bounded preview for every project instead of a large global page', async () => {
    listMock.mockResolvedValue({
      sessions: [makeSession('session-newest', '2026-05-07T00:00:03.000Z')],
      total: 474,
      projects: [{ projectRoot: '/workspace/project', total: 474 }],
    })

    await useSessionStore.getState().fetchSessions()

    expect(listMock).toHaveBeenCalledWith({ view: 'sidebar', perProjectLimit: 6 })
    expect(useSessionStore.getState().projectSessionTotals).toEqual({
      '/workspace/project': 474,
    })
  })

  it('loads one project below its recent boundary without skipping restored old tabs and retains pages on refresh', async () => {
    const root = '/workspace/project'
    const recent = makeSession('project-recent', '2026-08-01T00:00:00.000Z')
    const old = makeSession('project-old', '2025-01-01T00:00:00.000Z')
    const restored = makeSession('project-restored', '2020-01-01T00:00:00.000Z')
    listMock.mockResolvedValue({ sessions: [recent], total: 5000 })
    await useSessionStore.getState().fetchSessions()
    useSessionStore.getState().openHistoricalSession(restored)
    projectHistoryMock.mockResolvedValue({ sessions: [old], nextCursor: 'next-project-page' })

    await useSessionStore.getState().loadMoreProjectSessions(root)
    await useSessionStore.getState().fetchSessions()

    expect(projectHistoryMock).toHaveBeenCalledExactlyOnceWith({
      projectRoot: root,
      limit: 50,
      beforeModifiedAt: recent.modifiedAt,
      beforeId: recent.id,
    }, expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect(useSessionStore.getState().sessions.map((session) => session.id))
      .toEqual([recent.id, old.id, restored.id])
    expect(useSessionStore.getState().projectHistory[root]).toMatchObject({
      initialized: true,
      hasMore: true,
      nextCursor: 'next-project-page',
      isLoading: false,
      error: null,
    })
    expect(listMock).toHaveBeenLastCalledWith({ view: 'sidebar', perProjectLimit: 6 })
  })

  it('uses cursor pages once, deduplicates overlapping rows, and keeps current titles and runtime metadata', async () => {
    const root = '/workspace/project'
    const first = {
      ...makeSession('project-first', '2025-01-01T00:00:00.000Z'),
      runtimeProviderId: 'current-provider',
      runtimeModelId: 'current-model',
    }
    const second = makeSession('project-second', '2024-01-01T00:00:00.000Z')
    const pending = createDeferred<{ sessions: typeof first[]; nextCursor: string | null }>()
    projectHistoryMock.mockReturnValueOnce(pending.promise)
    const initial = useSessionStore.getState().loadMoreProjectSessions(root)
    await useSessionStore.getState().loadMoreProjectSessions(root)
    expect(projectHistoryMock).toHaveBeenCalledOnce()
    pending.resolve({ sessions: [first], nextCursor: 'cursor-1' })
    await initial
    useSessionStore.getState().updateSessionTitle(first.id, 'Fresh rename')
    projectHistoryMock.mockResolvedValueOnce({
      sessions: [{ ...first, runtimeModelId: 'stale-model' }, second],
      nextCursor: null,
    })

    await useSessionStore.getState().loadMoreProjectSessions(root)
    await useSessionStore.getState().loadMoreProjectSessions(root)

    expect(projectHistoryMock).toHaveBeenCalledTimes(2)
    expect(projectHistoryMock).toHaveBeenLastCalledWith({ projectRoot: root, limit: 50, cursor: 'cursor-1' }, expect.anything())
    expect(useSessionStore.getState().sessions).toEqual([{ ...first, title: 'Fresh rename' }, second])
    expect(useSessionRuntimeStore.getState().selections).toEqual({})
    useSessionStore.getState().openHistoricalSession(first)
    expect(useSessionRuntimeStore.getState().selections[first.id]?.modelId).toBe('current-model')
    expect(useSessionStore.getState().projectHistory[root]).toMatchObject({ hasMore: false, nextCursor: null })
  })

  it('anchors project history to the original recent page even when a row later changes activity time', async () => {
    const root = '/workspace/project'
    const recent = makeSession('snapshot-boundary', '2026-08-01T00:00:00.000Z')
    listMock.mockResolvedValue({ sessions: [recent], total: 5000 })
    await useSessionStore.getState().fetchSessions()
    useSessionStore.getState().hydrateHistoricalSessions([{ ...recent, modifiedAt: '2026-09-01T00:00:00.000Z' }])
    projectHistoryMock.mockResolvedValue({ sessions: [], nextCursor: null })

    await useSessionStore.getState().loadMoreProjectSessions(root)

    expect(projectHistoryMock).toHaveBeenCalledWith({
      projectRoot: root, limit: 50, beforeModifiedAt: recent.modifiedAt, beforeId: recent.id,
    }, expect.anything())
  })

  it('anchors project history to the 6th newest session rather than an older hydrated pinned session', async () => {
    const root = '/workspace/project'
    const recentSix = Array.from({ length: 6 }, (_, index) =>
      makeSession(
        `recent-${index}`,
        new Date(Date.UTC(2026, 7, 10 - index)).toISOString(),
      ),
    )
    const oldPinned = makeSession('old-pinned', '2025-01-01T00:00:00.000Z')
    listMock.mockResolvedValue({
      sessions: [...recentSix, oldPinned],
      projects: [{ projectRoot: root, total: 12 }],
      total: 12,
    })
    await useSessionStore.getState().fetchSessions()
    projectHistoryMock.mockResolvedValue({ sessions: [], nextCursor: null })

    await useSessionStore.getState().loadMoreProjectSessions(root)

    expect(projectHistoryMock).toHaveBeenCalledWith({
      projectRoot: root,
      limit: 50,
      beforeModifiedAt: recentSix[5]!.modifiedAt,
      beforeId: recentSix[5]!.id,
    }, expect.anything())
  })

  it('retains pinned project-history sessions across releaseProjectHistory and in-flight pin sync refreshes', async () => {
    const root = '/workspace/project'
    const recent = makeSession('recent-1', '2026-08-10T00:00:00.000Z')
    const older = makeSession('older-pinned', '2025-01-01T00:00:00.000Z')
    listMock.mockResolvedValue({
      sessions: [recent],
      pinnedSessionIds: [],
      projects: [{ projectRoot: root, total: 2 }],
      total: 2,
    })
    projectHistoryMock.mockResolvedValue({ sessions: [older], nextCursor: null })

    await useSessionStore.getState().fetchSessions()
    await useSessionStore.getState().loadMoreProjectSessions(root)
    expect(useSessionStore.getState().sessions.map((s) => s.id)).toEqual(['recent-1', 'older-pinned'])

    const pinRequest = createDeferred<{ success: true; pinned: boolean; pinnedSessionIds: string[] }>()
    setPinnedMock.mockReturnValueOnce(pinRequest.promise)
    const pinPromise = useSessionStore.getState().setSessionPinned('older-pinned', true)

    // Collapsing project history must not evict the freshly pinned older session.
    useSessionStore.getState().releaseProjectHistory(root)
    expect(useSessionStore.getState().sessions.map((s) => s.id)).toEqual(['recent-1', 'older-pinned'])

    // Background refresh while the pin PATCH is still in flight retains the pinned session and pin ID.
    await useSessionStore.getState().fetchSessions()
    expect(useSessionStore.getState().sessions.map((s) => s.id)).toEqual(['recent-1', 'older-pinned'])
    expect(useSessionStore.getState().pinnedSessionIds).toEqual(['older-pinned'])

    // A refresh started before the pin PATCH settles still retains the pinned session
    // even if it resolves right after `setPinned` finishes.
    const staleRefresh = createDeferred<{
      sessions: SessionListItem[]
      pinnedSessionIds: string[]
      projects: Array<{ projectRoot: string; total: number }>
      total: number
    }>()
    listMock.mockReturnValueOnce(staleRefresh.promise)
    const staleRefreshPromise = useSessionStore.getState().fetchSessions()
    pinRequest.resolve({ success: true, pinned: true, pinnedSessionIds: ['older-pinned'] })
    await pinPromise
    staleRefresh.resolve({
      sessions: [recent],
      pinnedSessionIds: [],
      projects: [{ projectRoot: root, total: 2 }],
      total: 2,
    })
    await staleRefreshPromise
    expect(useSessionStore.getState().sessions.map((s) => s.id)).toEqual(['recent-1', 'older-pinned'])
    expect(useSessionStore.getState().pinnedSessionIds).toEqual(['older-pinned'])

    // Once a fresh request starts after the pin sync settled, the server preview is authoritative again.
    listMock.mockResolvedValue({
      sessions: [recent],
      pinnedSessionIds: ['older-pinned'],
      projects: [{ projectRoot: root, total: 1 }],
      total: 1,
    })
    await useSessionStore.getState().fetchSessions()
    expect(useSessionStore.getState().sessions.map((s) => s.id)).toEqual(['recent-1'])
  })

  it('excludes pinned rows from project history boundaries so sparse unpinned previews never skip history and pinned newest rows never re-page', async () => {
    const root = '/workspace/project'

    // Case A: fewer than 6 unpinned rows hydrated (#8..#11) alongside an older pinned row (#19).
    const unpinnedFour = Array.from({ length: 4 }, (_, index) => (
      makeSession(`row-${8 + index}`, new Date(Date.UTC(2026, 7, 10 - index)).toISOString())
    ))
    const olderPinned = makeSession('row-19', '2025-01-01T00:00:00.000Z')
    listMock.mockResolvedValueOnce({
      sessions: [...unpinnedFour, olderPinned],
      pinnedSessionIds: ['row-19'],
      projects: [{ projectRoot: root, total: 20 }],
      total: 20,
    })
    await useSessionStore.getState().fetchSessions()
    projectHistoryMock.mockResolvedValueOnce({ sessions: [], nextCursor: null })
    await useSessionStore.getState().loadMoreProjectSessions(root)
    expect(projectHistoryMock).toHaveBeenLastCalledWith({
      projectRoot: root,
      limit: 50,
      beforeModifiedAt: unpinnedFour[3]!.modifiedAt,
      beforeId: 'row-11',
    }, expect.anything())

    // Case B: 6 newest rows pinned (#0..#5) + 6 unpinned rows (#6..#11) anchors at #11, not #5.
    const pinnedSix = Array.from({ length: 6 }, (_, index) => (
      makeSession(`row-${index}`, new Date(Date.UTC(2026, 7, 20 - index)).toISOString())
    ))
    const unpinnedSix = Array.from({ length: 6 }, (_, index) => (
      makeSession(`row-${6 + index}`, new Date(Date.UTC(2026, 7, 14 - index)).toISOString())
    ))
    useSessionStore.setState({ projectHistory: {} })
    listMock.mockResolvedValueOnce({
      sessions: [...pinnedSix, ...unpinnedSix],
      pinnedSessionIds: pinnedSix.map((s) => s.id),
      projects: [{ projectRoot: root, total: 20 }],
      total: 20,
    })
    await useSessionStore.getState().fetchSessions()
    projectHistoryMock.mockResolvedValueOnce({ sessions: [], nextCursor: null })
    await useSessionStore.getState().loadMoreProjectSessions(root)
    expect(projectHistoryMock).toHaveBeenLastCalledWith({
      projectRoot: root,
      limit: 50,
      beforeModifiedAt: unpinnedSix[5]!.modifiedAt,
      beforeId: 'row-11',
    }, expect.anything())

    // Case C: 0 unpinned rows hydrated leaves no beforeId boundary so loading starts from page 1.
    useSessionStore.setState({ projectHistory: {} })
    listMock.mockResolvedValueOnce({
      sessions: pinnedSix,
      pinnedSessionIds: pinnedSix.map((s) => s.id),
      projects: [{ projectRoot: root, total: 10 }],
      total: 10,
    })
    await useSessionStore.getState().fetchSessions()
    projectHistoryMock.mockResolvedValueOnce({ sessions: [], nextCursor: null })
    await useSessionStore.getState().loadMoreProjectSessions(root)
    expect(projectHistoryMock).toHaveBeenLastCalledWith({
      projectRoot: root,
      limit: 50,
    }, expect.anything())
  })

  it('merges concurrent pin writes, rolls back failed writes, refills underfilled projects, migrates empty-session pins, and prunes on delete', async () => {
    const root = '/workspace/project'
    const sessions = Array.from({ length: 6 }, (_, index) => (
      makeSession(`s-${index}`, new Date(Date.UTC(2026, 7, 10 - index)).toISOString())
    ))
    listMock.mockResolvedValue({
      sessions,
      pinnedSessionIds: ['s-1'],
      projects: [{ projectRoot: root, total: 10 }],
      total: 10,
    })
    await useSessionStore.getState().fetchSessions()
    expect(useSessionStore.getState().pinnedSessionIds).toEqual(['s-1'])

    // Pinning s-0 sends atomic PATCH, merges server's concurrent s-2 pin, and refreshes previews because total > loaded.
    listMock.mockClear()
    const replacementUnpinned = makeSession('s-6', new Date(Date.UTC(2026, 7, 4)).toISOString())
    listMock.mockResolvedValueOnce({
      sessions: [...sessions, replacementUnpinned],
      pinnedSessionIds: ['s-0', 's-2', 's-1'],
      projects: [{ projectRoot: root, total: 10 }],
      total: 10,
    })
    setPinnedMock.mockResolvedValueOnce({
      success: true,
      pinned: true,
      pinnedSessionIds: ['s-0', 's-2', 's-1'],
    })
    await useSessionStore.getState().setSessionPinned('s-0', true)
    expect(setPinnedMock).toHaveBeenCalledWith('s-0', true, undefined)
    expect(useSessionStore.getState().pinnedSessionIds).toEqual(['s-0', 's-2', 's-1'])
    await vi.waitFor(() => expect(listMock).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => {
      expect(useSessionStore.getState().sessions.map((s) => s.id)).toContain('s-6')
    })

    // Failed pin write rolls back optimistic state and localStorage cleanly.
    setPinnedMock.mockRejectedValueOnce(new Error('HTTP 500'))
    await expect(useSessionStore.getState().setSessionPinned('s-3', true)).rejects.toThrow('HTTP 500')
    expect(useSessionStore.getState().pinnedSessionIds).toEqual(['s-0', 's-2', 's-1'])
    expect(JSON.parse(localStorage.getItem('cc-haha-sidebar-pinned-sessions') ?? '[]')).toEqual(['s-0', 's-2', 's-1'])

    // Migrating an empty session pin sends replaceSessionId and preserves slot order.
    setPinnedMock.mockResolvedValueOnce({
      success: true,
      pinned: true,
      pinnedSessionIds: ['s-0', 's-new', 's-1'],
    })
    await useSessionStore.getState().migratePinnedSession('s-2', 's-new')
    expect(setPinnedMock).toHaveBeenLastCalledWith('s-new', true, { replaceSessionId: 's-2' })
    expect(useSessionStore.getState().pinnedSessionIds).toEqual(['s-0', 's-new', 's-1'])

    // Deleting a pinned session prunes both store and localStorage.
    deleteMock.mockResolvedValueOnce(undefined)
    await useSessionStore.getState().deleteSession('s-new')
    expect(useSessionStore.getState().pinnedSessionIds).toEqual(['s-0', 's-1'])
    expect(JSON.parse(localStorage.getItem('cc-haha-sidebar-pinned-sessions') ?? '[]')).toEqual(['s-0', 's-1'])
  })

  it('serializes rapid setSessionPinned calls FIFO and preserves other-client pins when a stale fetchSessions settles after PATCH /pin', async () => {
    const sOld = makeSession('s-old', '2026-08-10T00:00:00.000Z')
    const sMobile = makeSession('s-mobile', '2026-08-09T00:00:00.000Z')
    const sNew = makeSession('s-new', '2026-08-08T00:00:00.000Z')

    // Part A: stale fetchSessions started with ['s-old']; meanwhile mobile pins 's-mobile'
    // and desktop unpins 's-old' (PATCH /pin returns ['s-mobile']). When stale fetchSessions
    // resolves with ['s-old'], 's-mobile' must not be erased.
    useSessionStore.getState().setPinnedSessionIds(['s-old'])
    const staleList = createDeferred<{
      sessions: SessionListItem[]
      pinnedSessionIds: string[]
      total: number
    }>()
    listMock.mockReturnValueOnce(staleList.promise)
    const staleFetchPromise = useSessionStore.getState().fetchSessions()

    setPinnedMock.mockResolvedValueOnce({
      success: true,
      pinned: false,
      pinnedSessionIds: ['s-mobile'],
    })
    await useSessionStore.getState().setSessionPinned('s-old', false)
    expect(useSessionStore.getState().pinnedSessionIds).toEqual(['s-mobile'])

    staleList.resolve({
      sessions: [sOld, sMobile, sNew],
      pinnedSessionIds: ['s-old'],
      total: 3,
    })
    await staleFetchPromise
    expect(useSessionStore.getState().pinnedSessionIds).toEqual(['s-mobile'])
    expect(JSON.parse(localStorage.getItem('cc-haha-sidebar-pinned-sessions') ?? '[]')).toEqual(['s-mobile'])

    // Part B: rapid Pin -> Unpin is serialized FIFO so the second PATCH is not sent until the first completes.
    const firstPin = createDeferred<{ success: true; pinned: boolean; pinnedSessionIds: string[] }>()
    const secondUnpin = createDeferred<{ success: true; pinned: boolean; pinnedSessionIds: string[] }>()
    setPinnedMock
      .mockReturnValueOnce(firstPin.promise)
      .mockReturnValueOnce(secondUnpin.promise)

    const p1 = useSessionStore.getState().setSessionPinned('s-new', true)
    const p2 = useSessionStore.getState().setSessionPinned('s-new', false)

    // Optimistic state reflects final click immediately, while only the first PATCH is in flight.
    expect(useSessionStore.getState().pinnedSessionIds).toEqual(['s-mobile'])
    await Promise.resolve()
    expect(setPinnedMock).toHaveBeenCalledTimes(2) // 1 from Part A + 1 for firstPin; secondUnpin is still queued
    expect(setPinnedMock).toHaveBeenLastCalledWith('s-new', true, undefined)

    firstPin.resolve({ success: true, pinned: true, pinnedSessionIds: ['s-new', 's-mobile'] })
    await p1
    // Still shows final queued state ['s-mobile'] without flickering back to ['s-new', 's-mobile'].
    expect(useSessionStore.getState().pinnedSessionIds).toEqual(['s-mobile'])
    await vi.waitFor(() => expect(setPinnedMock).toHaveBeenCalledTimes(3))
    expect(setPinnedMock).toHaveBeenLastCalledWith('s-new', false, undefined)

    secondUnpin.resolve({ success: true, pinned: false, pinnedSessionIds: ['s-mobile'] })
    await p2
    expect(useSessionStore.getState().pinnedSessionIds).toEqual(['s-mobile'])
  })

  it('isolates pin state and ignores stale in-flight pin/fetch responses across resetForServerSwitch', async () => {
    const serverAPin = createDeferred<{ success: true; pinned: boolean; pinnedSessionIds: string[] }>()
    const serverAFetch = createDeferred<{
      sessions: SessionListItem[]
      pinnedSessionIds: string[]
      total: number
    }>()
    setPinnedMock.mockReturnValueOnce(serverAPin.promise)
    listMock.mockReturnValueOnce(serverAFetch.promise)

    const pinAPromise = useSessionStore.getState().setSessionPinned('server-a-1', true)
    const queuedAPromise = useSessionStore.getState().setSessionPinned('server-a-2', true)
    const fetchAPromise = useSessionStore.getState().fetchSessions()

    expect(useSessionStore.getState().pinnedSessionIds).toEqual(['server-a-2', 'server-a-1'])
    // Let the first FIFO PATCH actually start on the wire while the second remains queued.
    await Promise.resolve()
    expect(setPinnedMock).toHaveBeenCalledTimes(1)

    // Switching from Server A to Server B clears pins, localStorage cache, and sync flags immediately.
    useSessionStore.getState().resetForServerSwitch()
    expect(useSessionStore.getState().pinnedSessionIds).toEqual([])
    expect(JSON.parse(localStorage.getItem('cc-haha-sidebar-pinned-sessions') ?? '[]')).toEqual([])

    // Server A's late responses must be ignored and its queued second PATCH must never be sent to Server B.
    serverAPin.resolve({ success: true, pinned: true, pinnedSessionIds: ['server-a-1'] })
    serverAFetch.resolve({
      sessions: [makeSession('server-a-1', '2026-08-10T00:00:00.000Z')],
      pinnedSessionIds: ['server-a-1'],
      total: 1,
    })
    await Promise.all([pinAPromise, queuedAPromise, fetchAPromise])
    expect(setPinnedMock).toHaveBeenCalledTimes(1)
    expect(useSessionStore.getState().pinnedSessionIds).toEqual([])
    expect(JSON.parse(localStorage.getItem('cc-haha-sidebar-pinned-sessions') ?? '[]')).toEqual([])

    // Server B can hydrate preferences and pin immediately on its own fresh queue.
    useSessionStore.getState().hydratePinnedSessionsFromPreferences(['server-b-1'], { authoritative: true })
    expect(useSessionStore.getState().pinnedSessionIds).toEqual(['server-b-1'])

    // A rejected in-flight pin from a prior server resolves cleanly without triggering a stale error toast.
    const staleRejectPin = createDeferred<{ success: true; pinned: boolean; pinnedSessionIds: string[] }>()
    setPinnedMock.mockReturnValueOnce(staleRejectPin.promise)
    const staleRejectPromise = useSessionStore.getState().setSessionPinned('server-b-2', true)
    await Promise.resolve()
    useSessionStore.getState().resetForServerSwitch()
    staleRejectPin.reject(new Error('stale server error'))
    await expect(staleRejectPromise).resolves.toEqual([])
  })

  it('cancels queued pin mutations for deleted sessions and never resurrects deleted IDs from in-flight PATCH responses', async () => {
    useSessionStore.setState({
      sessions: [
        makeSession('s-1', '2026-08-10T00:00:00.000Z'),
        makeSession('s-2', '2026-08-09T00:00:00.000Z'),
      ],
    })
    const firstPin = createDeferred<{ success: true; pinned: boolean; pinnedSessionIds: string[] }>()
    setPinnedMock.mockReturnValueOnce(firstPin.promise)
    deleteMock.mockResolvedValue(undefined)

    // Pin s-1 (in-flight), then queue pin for s-2, then delete s-2 before its queued PATCH can start.
    const p1 = useSessionStore.getState().setSessionPinned('s-1', true)
    const p2 = useSessionStore.getState().setSessionPinned('s-2', true)
    await Promise.resolve()
    expect(setPinnedMock).toHaveBeenCalledTimes(1)
    expect(setPinnedMock).toHaveBeenLastCalledWith('s-1', true, undefined)

    await useSessionStore.getState().deleteSession('s-2')
    expect(useSessionStore.getState().pinnedSessionIds).toEqual(['s-1'])

    // In-flight PATCH for s-1 resolves with stale server list containing deleted s-2:
    // s-2 must stay filtered out and queued PATCH for s-2 must never be sent.
    firstPin.resolve({ success: true, pinned: true, pinnedSessionIds: ['s-1', 's-2'] })
    await expect(Promise.all([p1, p2])).resolves.toBeDefined()
    expect(setPinnedMock).toHaveBeenCalledTimes(1)
    expect(useSessionStore.getState().pinnedSessionIds).toEqual(['s-1'])
    expect(JSON.parse(localStorage.getItem('cc-haha-sidebar-pinned-sessions') ?? '[]')).toEqual(['s-1'])

    // Deleting s-1 while its own PATCH is in-flight suppresses spurious 404 rejection/toast.
    const doomedPin = createDeferred<{ success: true; pinned: boolean; pinnedSessionIds: string[] }>()
    setPinnedMock.mockReturnValueOnce(doomedPin.promise)
    const p3 = useSessionStore.getState().setSessionPinned('s-1', false)
    await Promise.resolve()
    await useSessionStore.getState().deleteSession('s-1')
    doomedPin.reject(new Error('HTTP 404'))
    await expect(p3).resolves.toEqual([])
    expect(useSessionStore.getState().pinnedSessionIds).toEqual([])
  })

  it('reconciles sessions via fetchSessions when unpinning an older hydrated session beyond the preview window', async () => {
    const root = '/workspace/project'
    const topSix = Array.from({ length: 6 }, (_, index) => (
      makeSession(`s-${index + 1}`, new Date(Date.UTC(2026, 7, 20 - index)).toISOString())
    ))
    const olderPinned = makeSession('s-20', new Date(Date.UTC(2026, 6, 1)).toISOString())

    // Case 1: project with unloaded history (total 30 > 7 loaded) reconciles immediately on unpin.
    listMock.mockResolvedValueOnce({
      sessions: [...topSix, olderPinned],
      pinnedSessionIds: ['s-20'],
      projects: [{ projectRoot: root, total: 30 }],
      total: 30,
    })
    await useSessionStore.getState().fetchSessions()
    expect(useSessionStore.getState().sessions.map((s) => s.id)).toContain('s-20')

    listMock.mockClear()
    listMock.mockResolvedValueOnce({
      sessions: topSix,
      pinnedSessionIds: [],
      projects: [{ projectRoot: root, total: 30 }],
      total: 30,
    })
    setPinnedMock.mockResolvedValueOnce({ success: true, pinned: false, pinnedSessionIds: [] })
    await useSessionStore.getState().setSessionPinned('s-20', false)
    await vi.waitFor(() => expect(listMock).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => {
      expect(useSessionStore.getState().sessions.map((s) => s.id)).toEqual(topSix.map((s) => s.id))
      expect(useSessionStore.getState().recentSessionIds.has('s-20')).toBe(false)
    })

    // Case 2: project where total === loaded (7 total: 6 recent + 1 older pinned) still refreshes
    // because the unpinned row is older than recentProjectBoundaries[root].
    const seventhPinned = makeSession('s-7', new Date(Date.UTC(2026, 7, 1)).toISOString())
    listMock.mockResolvedValueOnce({
      sessions: [...topSix, seventhPinned],
      pinnedSessionIds: ['s-7'],
      projects: [{ projectRoot: root, total: 7 }],
      total: 7,
    })
    await useSessionStore.getState().fetchSessions()
    listMock.mockClear()
    listMock.mockResolvedValueOnce({
      sessions: topSix,
      pinnedSessionIds: [],
      projects: [{ projectRoot: root, total: 7 }],
      total: 7,
    })
    setPinnedMock.mockResolvedValueOnce({ success: true, pinned: false, pinnedSessionIds: [] })
    await useSessionStore.getState().setSessionPinned('s-7', false)
    await vi.waitFor(() => expect(listMock).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => {
      expect(useSessionStore.getState().sessions.map((s) => s.id)).toEqual(topSix.map((s) => s.id))
    })
  })

  it('retains a pinned historical session after closing its tab while indexStatus is building, unless archived', async () => {
    const historical = makeSession('history-pinned', '2025-01-01T00:00:00.000Z')
    const recent = makeSession('history-recent', '2026-08-01T00:00:00.000Z')
    useSessionStore.getState().openHistoricalSession(historical)

    // Pin the opened historical session and settle a fresh fetch so syncingPinnedIds is cleared.
    setPinnedMock.mockResolvedValueOnce({
      success: true,
      pinned: true,
      pinnedSessionIds: [historical.id],
    })
    await useSessionStore.getState().setSessionPinned(historical.id, true)
    listMock.mockResolvedValueOnce({
      sessions: [recent],
      pinnedSessionIds: [historical.id],
      total: 2000,
      index: makeIndexStatus('building', 500, 2000),
    })
    await useSessionStore.getState().fetchSessions()
    expect(useSessionStore.getState().sessions.map((s) => s.id)).toEqual([recent.id, historical.id])

    // Closing the tab while indexStatus is still building must keep the pinned session in sessions.
    useTabStore.getState().closeTab(historical.id)
    listMock.mockResolvedValueOnce({
      sessions: [recent],
      pinnedSessionIds: [historical.id],
      total: 2000,
      index: makeIndexStatus('building', 1000, 2000),
    })
    await useSessionStore.getState().fetchSessions()
    expect(useSessionStore.getState().sessions.map((s) => s.id)).toEqual([recent.id, historical.id])

    // If the closed historical pinned session is archived on the server, building refreshes drop it.
    useSessionStore.getState().openHistoricalSession(historical)
    useTabStore.getState().closeTab(historical.id)
    listMock.mockResolvedValueOnce({
      sessions: [recent],
      pinnedSessionIds: [historical.id],
      archivedSessionIds: [historical.id],
      total: 2000,
      index: makeIndexStatus('building', 1500, 2000),
    })
    await useSessionStore.getState().fetchSessions()
    expect(useSessionStore.getState().sessions.map((s) => s.id)).toEqual([recent.id])

    // Once the index is ready and authoritative, an absent session is no longer retained via building fallback.
    useSessionStore.getState().openHistoricalSession(historical)
    useTabStore.getState().closeTab(historical.id)
    listMock.mockResolvedValueOnce({
      sessions: [recent],
      pinnedSessionIds: [historical.id],
      total: 1,
      index: makeIndexStatus('ready', 1, 1),
    })
    await useSessionStore.getState().fetchSessions()
    expect(useSessionStore.getState().sessions.map((s) => s.id)).toEqual([recent.id])
  })

  it('does not use an incomplete index-building page as a project history boundary', async () => {
    const root = '/workspace/project'
    listMock.mockResolvedValue({
      sessions: [makeSession('partial-old-row', '2020-01-01T00:00:00.000Z')],
      total: 1,
      index: makeIndexStatus('building', 1, 5000),
    })
    await useSessionStore.getState().fetchSessions()
    projectHistoryMock.mockResolvedValue({ sessions: [], nextCursor: null })

    await useSessionStore.getState().loadMoreProjectSessions(root)

    expect(projectHistoryMock).toHaveBeenCalledWith({ projectRoot: root, limit: 50 }, expect.anything())
  })

  it('releases a collapsed project page but keeps recent and open-tab metadata', async () => {
    const root = '/workspace/project'
    const recent = makeSession('collapse-recent', '2026-08-01T00:00:00.000Z')
    const opened = makeSession('collapse-opened', '2025-01-01T00:00:00.000Z')
    const extra = makeSession('collapse-extra', '2024-01-01T00:00:00.000Z')
    listMock.mockResolvedValue({ sessions: [recent], total: 5000 })
    await useSessionStore.getState().fetchSessions()
    projectHistoryMock.mockResolvedValue({ sessions: [recent, opened, extra], nextCursor: null })
    await useSessionStore.getState().loadMoreProjectSessions(root)
    useTabStore.getState().openTab(opened.id, opened.title)

    useSessionStore.getState().releaseProjectHistory(root)

    expect(useSessionStore.getState().projectHistory[root]).toBeUndefined()
    expect(useSessionStore.getState().sessions).toEqual([recent, opened])
    await useSessionStore.getState().fetchSessions()
    expect(useSessionStore.getState().sessions).toEqual([recent, opened])
    useTabStore.getState().closeTab(opened.id)
    await useSessionStore.getState().fetchSessions()
    expect(useSessionStore.getState().sessions).toEqual([recent])
  })

  it('ignores canceled project responses after collapse and keeps other project requests independent', async () => {
    const firstRoot = '/workspace/project'
    const secondRoot = '/workspace/another'
    const pending = createDeferred<{ sessions: ReturnType<typeof makeSession>[]; nextCursor: null }>()
    const stale = makeSession('collapsed-response', '2024-01-01T00:00:00.000Z')
    const other = { ...makeSession('other-project', '2025-01-01T00:00:00.000Z'), projectRoot: secondRoot }
    projectHistoryMock.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ sessions: [other], nextCursor: null })
    const loading = useSessionStore.getState().loadMoreProjectSessions(firstRoot)
    const signal = projectHistoryMock.mock.calls[0]![1].signal as AbortSignal
    await useSessionStore.getState().loadMoreProjectSessions(secondRoot)

    useSessionStore.getState().releaseProjectHistory(firstRoot)
    expect(signal.aborted).toBe(true)
    pending.resolve({ sessions: [stale], nextCursor: null })
    await loading

    expect(useSessionStore.getState().sessions).toEqual([other])
    expect(useSessionStore.getState().projectHistory[firstRoot]).toBeUndefined()
    expect(useSessionStore.getState().projectHistory[secondRoot]?.initialized).toBe(true)
  })

  it('keeps a reopened project request current when the canceled request finishes late', async () => {
    const root = '/workspace/project'
    const oldPage = createDeferred<{ sessions: ReturnType<typeof makeSession>[]; nextCursor: null }>()
    const newPage = createDeferred<{ sessions: ReturnType<typeof makeSession>[]; nextCursor: null }>()
    const stale = makeSession('project-canceled', '2024-01-01T00:00:00.000Z')
    const fresh = makeSession('project-reopened', '2025-01-01T00:00:00.000Z')
    projectHistoryMock.mockReturnValueOnce(oldPage.promise).mockReturnValueOnce(newPage.promise)
    const oldLoading = useSessionStore.getState().loadMoreProjectSessions(root)
    useSessionStore.getState().releaseProjectHistory(root)
    const newLoading = useSessionStore.getState().loadMoreProjectSessions(root)

    oldPage.resolve({ sessions: [stale], nextCursor: null })
    await oldLoading
    expect(useSessionStore.getState().projectHistory[root]?.isLoading).toBe(true)
    expect(useSessionStore.getState().sessions).toEqual([])
    newPage.resolve({ sessions: [fresh], nextCursor: null })
    await newLoading

    expect(useSessionStore.getState().sessions).toEqual([fresh])
    expect(useSessionStore.getState().projectHistory[root]).toMatchObject({ isLoading: false, hasMore: false })
  })

  it.each(['single', 'batch'] as const)('does not resurrect %s-deleted rows from an in-flight project page', async (deletion) => {
    const root = '/workspace/project'
    const deleted = makeSession(`project-delete-${deletion}`, '2025-01-01T00:00:00.000Z')
    const retained = makeSession('project-retained', '2024-01-01T00:00:00.000Z')
    const pending = createDeferred<{ sessions: ReturnType<typeof makeSession>[]; nextCursor: string | null }>()
    projectHistoryMock
      .mockResolvedValueOnce({ sessions: [deleted], nextCursor: 'cursor-1' })
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ sessions: [deleted], nextCursor: null })
    await useSessionStore.getState().loadMoreProjectSessions(root)
    const loading = useSessionStore.getState().loadMoreProjectSessions(root)
    deleteMock.mockResolvedValue({ ok: true })
    batchDeleteMock.mockResolvedValue({ ok: true, successes: [deleted.id], failures: [] })

    if (deletion === 'single') await useSessionStore.getState().deleteSession(deleted.id)
    else await useSessionStore.getState().deleteSessions([deleted.id])
    pending.resolve({ sessions: [deleted, retained], nextCursor: 'cursor-after-delete' })
    await loading
    await useSessionStore.getState().loadMoreProjectSessions(root)

    expect(useSessionStore.getState().sessions).toEqual([retained])
    expect(useSessionStore.getState().projectHistory[root]?.sessionIds).toEqual(new Set([retained.id]))
  })

  it('keeps the same project cursor on a retryable error', async () => {
    const root = '/workspace/project'
    projectHistoryMock
      .mockResolvedValueOnce({ sessions: [], nextCursor: 'retry-cursor' })
      .mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValueOnce({ sessions: [], nextCursor: null })
    await useSessionStore.getState().loadMoreProjectSessions(root)
    await useSessionStore.getState().loadMoreProjectSessions(root)

    expect(useSessionStore.getState().projectHistory[root]).toMatchObject({ isLoading: false, error: 'Offline', nextCursor: 'retry-cursor', hasMore: true })
    await useSessionStore.getState().loadMoreProjectSessions(root)
    expect(projectHistoryMock).toHaveBeenLastCalledWith({ projectRoot: root, limit: 50, cursor: 'retry-cursor' }, expect.anything())
    expect(useSessionStore.getState().projectHistory[root]).toMatchObject({ error: null, hasMore: false })
  })

  it('restarts an expired project cursor once without discarding visible rows', async () => {
    const root = '/workspace/project'
    const existing = makeSession('project-expired', '2025-01-01T00:00:00.000Z')
    projectHistoryMock
      .mockResolvedValueOnce({ sessions: [existing], nextCursor: 'expired-cursor' })
      .mockRejectedValueOnce(new ApiError(409, { code: 'PROJECT_HISTORY_CURSOR_EXPIRED' }))
      .mockResolvedValueOnce({ sessions: [existing], nextCursor: 'fresh-cursor' })

    await useSessionStore.getState().loadMoreProjectSessions(root)
    await useSessionStore.getState().loadMoreProjectSessions(root)

    expect(projectHistoryMock).toHaveBeenLastCalledWith({ projectRoot: root, limit: 50 }, expect.anything())
    expect(useSessionStore.getState().sessions).toEqual([existing])
    expect(useSessionStore.getState().projectHistory[root]).toMatchObject({ nextCursor: 'fresh-cursor', error: null })
  })

  it('allows a fresh retry when resetting an expired project cursor also fails', async () => {
    const root = '/workspace/project'
    projectHistoryMock
      .mockResolvedValueOnce({ sessions: [], nextCursor: 'expired-cursor' })
      .mockRejectedValueOnce(new ApiError(409, { code: 'PROJECT_HISTORY_CURSOR_EXPIRED' }))
      .mockRejectedValueOnce(new Error('Unavailable'))
      .mockResolvedValueOnce({ sessions: [], nextCursor: null })
    await useSessionStore.getState().loadMoreProjectSessions(root)
    await useSessionStore.getState().loadMoreProjectSessions(root)

    expect(projectHistoryMock).toHaveBeenCalledTimes(3)
    expect(useSessionStore.getState().projectHistory[root]).toMatchObject({ error: 'Unavailable', nextCursor: null, initialized: false, isLoading: false })
    await useSessionStore.getState().loadMoreProjectSessions(root)
    expect(projectHistoryMock).toHaveBeenLastCalledWith({ projectRoot: root, limit: 50 }, expect.anything())
    expect(useSessionStore.getState().projectHistory[root]).toMatchObject({ error: null, initialized: true, hasMore: false })
  })

  it('ignores stale session list responses when a newer refresh finishes first', async () => {
    const slow = createDeferred<{
      sessions: Array<{
        id: string
        title: string
        createdAt: string
        modifiedAt: string
        messageCount: number
        projectPath: string
        workDir: string | null
        workDirExists: boolean
      }>
      total: number
    }>()
    const fast = createDeferred<{
      sessions: Array<{
        id: string
        title: string
        createdAt: string
        modifiedAt: string
        messageCount: number
        projectPath: string
        workDir: string | null
        workDirExists: boolean
      }>
      total: number
    }>()
    listMock
      .mockReturnValueOnce(slow.promise)
      .mockReturnValueOnce(fast.promise)

    deleteMock.mockResolvedValue({ ok: true })
    const first = useSessionStore.getState().fetchSessions()
    await useSessionStore.getState().deleteSession('unrelated-session')
    const second = useSessionStore.getState().fetchSessions()

    fast.resolve({
      sessions: [{
        id: 'new-session',
        title: 'New session',
        createdAt: '2026-05-07T00:00:00.000Z',
        modifiedAt: '2026-05-07T00:00:02.000Z',
        messageCount: 1,
        projectPath: '',
        workDir: '/workspace/new',
        workDirExists: true,
      }],
      total: 1,
    })
    await second

    slow.resolve({
      sessions: [{
        id: 'old-session',
        title: 'Old session',
        createdAt: '2026-05-07T00:00:00.000Z',
        modifiedAt: '2026-05-07T00:00:01.000Z',
        messageCount: 1,
        projectPath: '',
        workDir: '/workspace/old',
        workDirExists: true,
      }],
      total: 1,
    })
    await first

    expect(useSessionStore.getState().sessions).toHaveLength(1)
    expect(useSessionStore.getState().sessions[0]?.id).toBe('new-session')
  })

  it('keeps older servers without index status backward compatible', async () => {
    useSessionStore.setState({
      indexStatus: makeIndexStatus('building', 3, 10),
    })
    listMock.mockResolvedValue({
      sessions: [makeSession('legacy-session', '2026-07-15T00:00:00.000Z')],
      total: 1,
    })

    await useSessionStore.getState().fetchSessions()

    expect(useSessionStore.getState().sessions.map((session) => session.id)).toEqual(['legacy-session'])
    expect(useSessionStore.getState().indexStatus).toBeNull()
  })

  it('merges partial building rows without clearing active or selected sessions', async () => {
    const retained = makeSession('retained-session', '2026-07-15T00:00:01.000Z')
    useSessionStore.setState({
      sessions: [retained],
      activeSessionId: retained.id,
      isBatchMode: true,
      selectedSessionIds: new Set([retained.id]),
    })
    listMock.mockResolvedValue({
      sessions: [makeSession('newly-indexed', '2026-07-15T00:00:02.000Z')],
      total: 2,
      index: makeIndexStatus('building', 1, 2),
    })

    await useSessionStore.getState().fetchSessions()

    const state = useSessionStore.getState()
    expect(state.sessions.map((session) => session.id)).toEqual(['newly-indexed', 'retained-session'])
    expect(state.activeSessionId).toBe(retained.id)
    expect([...state.selectedSessionIds]).toEqual([retained.id])
    expect(state.indexStatus).toMatchObject({ state: 'building', indexed: 1, discovered: 2 })
  })

  it('treats ready rows as an authoritative replacement', async () => {
    useSessionStore.setState({
      sessions: [makeSession('stale-session', '2026-07-15T00:00:01.000Z')],
    })
    listMock.mockResolvedValue({
      sessions: [makeSession('ready-session', '2026-07-15T00:00:02.000Z')],
      total: 1,
      index: makeIndexStatus('ready', 1, 1),
    })

    await useSessionStore.getState().fetchSessions()

    expect(useSessionStore.getState().sessions.map((session) => session.id)).toEqual(['ready-session'])
    expect(useSessionStore.getState().indexStatus?.state).toBe('ready')
  })

  it('treats off rows as an authoritative file-backed replacement', async () => {
    useSessionStore.setState({
      sessions: [makeSession('stale-session', '2026-07-15T00:00:01.000Z')],
    })
    listMock.mockResolvedValue({
      sessions: [makeSession('file-session', '2026-07-15T00:00:02.000Z')],
      total: 1,
      index: makeIndexStatus('off'),
    })

    await useSessionStore.getState().fetchSessions()

    expect(useSessionStore.getState().sessions.map((session) => session.id)).toEqual(['file-session'])
    expect(useSessionStore.getState().indexStatus?.state).toBe('off')
  })

  it('keeps loading without showing an error when the first building page is empty', async () => {
    listMock.mockResolvedValue({
      sessions: [],
      total: 10,
      index: makeIndexStatus('building', 0, 10),
    })

    await useSessionStore.getState().fetchSessions()

    expect(useSessionStore.getState()).toMatchObject({
      sessions: [],
      isLoading: true,
      error: null,
      indexStatus: { state: 'building', indexed: 0, discovered: 10 },
    })
  })

  it('rejects a slower old response for both rows and index progress', async () => {
    const slow = createDeferred<{
      sessions: ReturnType<typeof makeSession>[]
      total: number
      index: ReturnType<typeof makeIndexStatus>
    }>()
    const fast = createDeferred<{
      sessions: ReturnType<typeof makeSession>[]
      total: number
      index: ReturnType<typeof makeIndexStatus>
    }>()
    listMock.mockReturnValueOnce(slow.promise).mockReturnValueOnce(fast.promise)

    deleteMock.mockResolvedValue({ ok: true })
    const first = useSessionStore.getState().fetchSessions()
    await useSessionStore.getState().deleteSession('unrelated-session')
    const second = useSessionStore.getState().fetchSessions()

    fast.resolve({
      sessions: [makeSession('new-session', '2026-07-15T00:00:02.000Z')],
      total: 1,
      index: makeIndexStatus('building', 8, 10),
    })
    await second
    slow.resolve({
      sessions: [makeSession('old-session', '2026-07-15T00:00:01.000Z')],
      total: 1,
      index: makeIndexStatus('building', 2, 10),
    })
    await first

    expect(useSessionStore.getState().sessions.map((session) => session.id)).toEqual(['new-session'])
    expect(useSessionStore.getState().indexStatus).toMatchObject({ indexed: 8, discovered: 10 })
  })

  it('treats degraded fallback rows as an authoritative file-backed replacement', async () => {
    useSessionStore.setState({
      sessions: [makeSession('known-session', '2026-07-15T00:00:01.000Z')],
    })
    listMock.mockResolvedValue({
      sessions: [makeSession('fallback-session', '2026-07-15T00:00:02.000Z')],
      total: 2,
      index: makeIndexStatus('degraded', 1, 2),
    })

    await useSessionStore.getState().fetchSessions()

    expect(useSessionStore.getState().sessions.map((session) => session.id)).toEqual(['fallback-session'])
    expect(useSessionStore.getState().error).toBeNull()
    expect(useSessionStore.getState().indexStatus?.state).toBe('degraded')
  })

  it('keeps shadow building responses authoritative and bounded by the requested limit', async () => {
    useSessionStore.setState({
      sessions: [makeSession('stale-session', '2026-07-15T00:00:01.000Z')],
    })
    const fileSessions = Array.from({ length: 400 }, (_, index) => (
      makeSession(`file-session-${index}`, `2026-07-15T00:${String(index % 60).padStart(2, '0')}:02.000Z`)
    ))
    listMock.mockResolvedValue({
      sessions: fileSessions,
      total: fileSessions.length,
      index: {
        ...makeIndexStatus('building', 200, 400),
        mode: 'shadow',
      },
    })

    await useSessionStore.getState().fetchSessions()

    const sessions = useSessionStore.getState().sessions
    expect(sessions).toHaveLength(400)
    expect(sessions.some((session) => session.id === 'stale-session')).toBe(false)
    expect(useSessionStore.getState().indexStatus).toMatchObject({ mode: 'shadow', state: 'building' })
  })

  it('sends lean at creation and retains the server profile after refresh', async () => {
    createMock.mockResolvedValue({ sessionId: 'lean-session' })
    const initialRefresh = createDeferred<{ sessions: SessionListItem[]; total: number }>()
    listMock.mockReturnValueOnce(initialRefresh.promise)
    await useSessionStore.getState().createSession('/workspace/repo', { agentProfile: 'lean' })
    expect(createMock).toHaveBeenCalledWith({ workDir: '/workspace/repo', agentProfile: 'lean' })
    const created = useSessionStore.getState().sessions.find(s => s.id === 'lean-session')!
    expect(created.agentProfile).toBe('lean')
    initialRefresh.resolve({ sessions: [created], total: 1 })
    listMock.mockResolvedValue({ sessions: [created], total: 1 })
    await useSessionStore.getState().fetchSessions()
    expect(useSessionStore.getState().sessions[0]?.agentProfile).toBe('lean')
  })

  it('forwards direct branch switch repository options when creating a session', async () => {
    createMock.mockResolvedValue({ sessionId: 'session-branch-switch', workDir: '/workspace/repo' })
    listMock.mockImplementation(() => new Promise(() => {}))

    await useSessionStore.getState().createSession('/workspace/repo', {
      repository: { branch: 'feature/rail', worktree: false },
    })

    expect(createMock).toHaveBeenCalledWith({
      workDir: '/workspace/repo',
      repository: { branch: 'feature/rail', worktree: false },
    })
  })

  it('forwards isolated worktree repository options when creating a session', async () => {
    createMock.mockResolvedValue({
      sessionId: 'session-worktree-launch',
      workDir: '/workspace/repo/.claude/worktrees/desktop-feature-rail-12345678',
    })
    listMock.mockImplementation(() => new Promise(() => {}))

    await useSessionStore.getState().createSession('/workspace/repo', {
      repository: { branch: 'feature/rail', worktree: true },
    })

    expect(createMock).toHaveBeenCalledWith({
      workDir: '/workspace/repo',
      repository: { branch: 'feature/rail', worktree: true },
    })
    expect(useSessionStore.getState().sessions[0]?.workDir)
      .toBe('/workspace/repo/.claude/worktrees/desktop-feature-rail-12345678')
  })

  it('uses the global default permission mode for new sessions when no session override is provided', async () => {
    useSettingsStore.setState({ permissionMode: 'bypassPermissions' })
    createMock.mockResolvedValue({ sessionId: 'session-default-permission', workDir: '/workspace/repo' })
    listMock.mockImplementation(() => new Promise(() => {}))

    await useSessionStore.getState().createSession('/workspace/repo')

    expect(createMock).toHaveBeenCalledWith({
      workDir: '/workspace/repo',
      permissionMode: 'bypassPermissions',
    })
    expect(useSessionStore.getState().sessions[0]?.permissionMode).toBe('bypassPermissions')
  })

  it('keeps an explicit session permission override ahead of the global default', async () => {
    useSettingsStore.setState({ permissionMode: 'bypassPermissions' })
    createMock.mockResolvedValue({ sessionId: 'session-explicit-permission', workDir: '/workspace/repo' })
    listMock.mockImplementation(() => new Promise(() => {}))

    await useSessionStore.getState().createSession('/workspace/repo', {
      permissionMode: 'acceptEdits',
    })

    expect(createMock).toHaveBeenCalledWith({
      workDir: '/workspace/repo',
      permissionMode: 'acceptEdits',
    })
    expect(useSessionStore.getState().sessions[0]?.permissionMode).toBe('acceptEdits')
  })

  it('invalidates cached recent projects after deleting a session', async () => {
    deleteMock.mockResolvedValue({ ok: true })
    useSessionStore.setState({
      sessions: [makeSession('session-delete-1', '2026-05-07T00:00:00.000Z')],
      activeSessionId: 'session-delete-1',
    })

    await useSessionStore.getState().deleteSession('session-delete-1')

    expect(deleteMock).toHaveBeenCalledWith('session-delete-1')
    expect(invalidateRecentProjectsCacheMock).toHaveBeenCalledOnce()
    expect(useSessionStore.getState().sessions).toEqual([])
    expect(useSessionStore.getState().activeSessionId).toBeNull()
  })

  it('invalidates cached recent projects after successful batch deletion', async () => {
    batchDeleteMock.mockResolvedValue({
      ok: true,
      successes: ['session-delete-a'],
      failures: [{ sessionId: 'session-delete-b', message: 'locked' }],
    })
    useSessionStore.setState({
      sessions: [
        makeSession('session-delete-a', '2026-05-07T00:00:00.000Z'),
        makeSession('session-delete-b', '2026-05-07T00:00:01.000Z'),
      ],
      activeSessionId: 'session-delete-b',
    })

    const result = await useSessionStore.getState().deleteSessions([
      'session-delete-a',
      'session-delete-b',
      'session-delete-a',
    ])

    expect(batchDeleteMock).toHaveBeenCalledWith(['session-delete-a', 'session-delete-b'])
    expect(result.successes).toEqual(['session-delete-a'])
    expect(invalidateRecentProjectsCacheMock).toHaveBeenCalledOnce()
    expect(useSessionStore.getState().sessions.map((session) => session.id)).toEqual(['session-delete-b'])
    expect(useSessionStore.getState().activeSessionId).toBe('session-delete-b')
  })

  it('keeps cached recent projects when batch deletion has no successes', async () => {
    batchDeleteMock.mockResolvedValue({
      ok: false,
      successes: [],
      failures: [{ sessionId: 'session-delete-b', message: 'locked' }],
    })
    useSessionStore.setState({
      sessions: [makeSession('session-delete-b', '2026-05-07T00:00:01.000Z')],
      activeSessionId: 'session-delete-b',
    })

    await useSessionStore.getState().deleteSessions(['session-delete-b'])

    expect(invalidateRecentProjectsCacheMock).not.toHaveBeenCalled()
    expect(useSessionStore.getState().sessions.map((session) => session.id)).toEqual(['session-delete-b'])
  })

  it('returns the branched session before the background refresh completes', async () => {
    branchMock.mockResolvedValue({
      sessionId: 'session-branch-1',
      title: 'Branch from here',
      workDir: '/workspace/repo/branches/session-branch-1',
      sourceSessionId: 'session-source-1',
      targetMessageId: 'transcript-message-1',
    })
    listMock.mockImplementation(() => new Promise(() => {}))
    useSessionStore.setState({
      sessions: [{
        id: 'session-source-1',
        title: 'Source session',
        createdAt: '2026-05-19T00:00:00.000Z',
        modifiedAt: '2026-05-19T00:00:00.000Z',
        messageCount: 4,
        projectPath: '/workspace/repo',
        projectRoot: '/workspace/repo',
        workDir: '/workspace/repo',
        workDirExists: true,
      }],
    })

    const result = await Promise.race([
      useSessionStore.getState().branchSession('session-source-1', 'transcript-message-1'),
      delay(100).then(() => 'timed-out'),
    ])

    expect(result).toMatchObject({
      sessionId: 'session-branch-1',
      title: 'Branch from here',
      workDir: '/workspace/repo/branches/session-branch-1',
    })
    expect(branchMock).toHaveBeenCalledWith('session-source-1', {
      targetMessageId: 'transcript-message-1',
    })
    expect(invalidateRecentProjectsCacheMock).toHaveBeenCalledOnce()
    expect(useSessionStore.getState().activeSessionId).toBe('session-branch-1')
    expect(useSessionStore.getState().sessions[0]).toMatchObject({
      id: 'session-branch-1',
      title: 'Branch from here',
      projectPath: '/workspace/repo',
      workDir: '/workspace/repo/branches/session-branch-1',
      projectRoot: '/workspace/repo',
      workDirExists: true,
    })
    expect(listMock).toHaveBeenCalledOnce()
  })

  it('updates an existing optimistic branch row when the branch session id is already present', async () => {
    branchMock.mockResolvedValue({
      sessionId: 'session-branch-existing',
      title: 'Updated branch',
      workDir: '/workspace/repo/branches/session-branch-existing',
      sourceSessionId: 'session-source-1',
      targetMessageId: 'transcript-message-2',
    })
    listMock.mockImplementation(() => new Promise(() => {}))
    useSessionStore.setState({
      sessions: [
        {
          id: 'session-branch-existing',
          title: 'Old branch title',
          createdAt: '2026-05-18T00:00:00.000Z',
          modifiedAt: '2026-05-18T00:00:00.000Z',
          messageCount: 3,
          projectPath: '/workspace/old',
          projectRoot: '/workspace/old',
          workDir: '/workspace/old',
          workDirExists: true,
        },
        {
          id: 'session-source-1',
          title: 'Source session',
          createdAt: '2026-05-19T00:00:00.000Z',
          modifiedAt: '2026-05-19T00:00:00.000Z',
          messageCount: 4,
          projectPath: '/workspace/repo',
          projectRoot: '/workspace/repo',
          workDir: '/workspace/repo',
          workDirExists: true,
        },
      ],
    })

    await useSessionStore.getState().branchSession('session-source-1', 'transcript-message-2')

    expect(useSessionStore.getState().sessions).toHaveLength(2)
    expect(useSessionStore.getState().sessions[0]).toMatchObject({
      id: 'session-branch-existing',
      title: 'Updated branch',
      projectPath: '/workspace/repo',
      projectRoot: '/workspace/repo',
      workDir: '/workspace/repo/branches/session-branch-existing',
    })
  })

  it('preserves authoritative Antigravity metadata, messageCount, and syncs sessionRuntimeStore even when source session is absent', async () => {
    branchMock.mockResolvedValue({
      sessionId: 'session-agy-branch-1',
      title: 'Antigravity (Branch)',
      workDir: '/workspace/repo',
      sourceSessionId: 'session-agy-source-not-in-list',
      targetMessageId: 'transcript-agy-1',
      messageCount: 4,
      runtimeProviderId: 'antigravity-acp',
      runtimeModelId: 'gemini-3.8-pro',
      effortLevel: 'high',
      permissionMode: 'acceptEdits',
    })
    listMock.mockImplementation(() => new Promise(() => {}))
    useSessionStore.setState({ sessions: [] })

    await useSessionStore.getState().branchSession('session-agy-source-not-in-list', 'transcript-agy-1')

    expect(useSessionStore.getState().sessions[0]).toMatchObject({
      id: 'session-agy-branch-1',
      messageCount: 4,
      runtimeProviderId: 'antigravity-acp',
      runtimeModelId: 'gemini-3.8-pro',
      effortLevel: 'high',
      permissionMode: 'acceptEdits',
    })
    expect(useSessionRuntimeStore.getState().selections['session-agy-branch-1']).toMatchObject({
      providerId: 'antigravity-acp',
      modelId: 'gemini-3.8-pro',
      effortLevel: 'high',
    })
  })

  it('prunes non-empty sessions from locallyCreatedEmptySessionIds in loadMoreProjectSessions and hydrateHistoricalSessions', async () => {
    useSessionStore.setState({
      sessions: [],
      locallyCreatedEmptySessionIds: new Set(['s-hist-nonempty', 's-proj-nonempty', 's-still-empty']),
      projectHistory: {},
    })

    useSessionStore.getState().hydrateHistoricalSessions([
      { ...makeSession('s-hist-nonempty', '2026-12-03T00:00:00.000Z'), messageCount: 2 },
      { ...makeSession('s-still-empty', '2026-12-03T00:00:00.000Z'), messageCount: 0 },
    ])
    expect(useSessionStore.getState().locallyCreatedEmptySessionIds.has('s-hist-nonempty')).toBe(false)
    expect(useSessionStore.getState().locallyCreatedEmptySessionIds.has('s-still-empty')).toBe(true)

    projectHistoryMock.mockResolvedValueOnce({
      sessions: [{ ...makeSession('s-proj-nonempty', '2026-12-03T00:00:01.000Z'), workDir: '/repo', projectRoot: '/repo', messageCount: 3 }],
      nextCursor: null,
    })
    await useSessionStore.getState().loadMoreProjectSessions('/repo')
    expect(useSessionStore.getState().locallyCreatedEmptySessionIds.has('s-proj-nonempty')).toBe(false)
    expect(useSessionStore.getState().locallyCreatedEmptySessionIds.has('s-still-empty')).toBe(true)
  })

  it('retains open-tab sessions that age past the sidebar preview cap and releases them once closed', async () => {
    const aged = makeSession('created-open', '2026-12-01T00:00:00.000Z', 'Created Open')
    const newer = Array.from({ length: 6 }, (_, index) => (
      makeSession(`newer-${index + 1}`, `2026-12-02T00:00:0${6 - index}.000Z`, `Newer ${index + 1}`)
    ))
    useSessionStore.setState({
      sessions: [aged],
      recentSessionIds: new Set([aged.id]),
    })
    useTabStore.setState({
      tabs: [{ sessionId: aged.id, title: aged.title, type: 'session', status: 'idle' }],
      activeTabId: aged.id,
    })

    listMock.mockResolvedValueOnce({ sessions: newer, total: 7 })
    await useSessionStore.getState().fetchSessions()

    expect(useSessionStore.getState().sessions.map((session) => session.id)).toContain(aged.id)
    expect(useSessionStore.getState().historicalSessionIds.has(aged.id)).toBe(true)

    // Closing the tab releases it on the next sidebar refresh.
    useTabStore.setState({ tabs: [], activeTabId: null })
    listMock.mockResolvedValueOnce({ sessions: newer, total: 7 })
    await useSessionStore.getState().fetchSessions()

    expect(useSessionStore.getState().sessions.map((session) => session.id)).not.toContain(aged.id)
    expect(useSessionStore.getState().historicalSessionIds.has(aged.id)).toBe(false)
  })

  it('paginates global recentHistory, recovers from 409 expired cursors, refreshes page 1 head, and releases cleanly', async () => {
    const page1 = [
      makeSession('r-1', '2026-12-03T10:00:00.000Z', 'Recent 1'),
      makeSession('r-2', '2026-12-03T09:00:00.000Z', 'Recent 2'),
    ]
    const page2 = [
      makeSession('r-3', '2026-12-03T08:00:00.000Z', 'Recent 3'),
      makeSession('r-4', '2026-12-03T07:00:00.000Z', 'Recent 4'),
    ]
    const page3 = [
      makeSession('r-5', '2026-12-03T06:00:00.000Z', 'Recent 5'),
    ]
    const newerHead = [
      makeSession('r-0', '2026-12-03T11:00:00.000Z', 'Recent 0'),
      ...page1,
    ]

    recentHistoryMock.mockResolvedValueOnce({ sessions: page1, nextCursor: 'cursor-1' })
    await useSessionStore.getState().loadMoreRecentSessions()
    expect(recentHistoryMock).toHaveBeenCalledWith({ limit: 50 }, expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect(useSessionStore.getState().recentHistory).toMatchObject({
      initialized: true,
      hasMore: true,
      nextCursor: 'cursor-1',
      loadedPages: 1,
      isLoading: false,
      error: null,
    })
    expect(useSessionStore.getState().sessions.map((session) => session.id)).toEqual(['r-1', 'r-2'])

    // Page 2 succeeds normally.
    recentHistoryMock.mockResolvedValueOnce({ sessions: page2, nextCursor: 'cursor-2' })
    await useSessionStore.getState().loadMoreRecentSessions()
    expect(useSessionStore.getState().recentHistory).toMatchObject({
      initialized: true,
      hasMore: true,
      nextCursor: 'cursor-2',
      loadedPages: 2,
    })
    expect(useSessionStore.getState().sessions.map((session) => session.id)).toEqual(['r-1', 'r-2', 'r-3', 'r-4'])

    // Page 3 fails with 409 expired cursor AND its immediate resume request fails once:
    // initialized stays true (so head refresh still works) and Retry resumes from r-4 rather than page 1.
    recentHistoryMock
      .mockRejectedValueOnce(new ApiError(409, { code: 'PROJECT_HISTORY_CURSOR_EXPIRED' }))
      .mockRejectedValueOnce(new Error('transient network blip'))
    await useSessionStore.getState().loadMoreRecentSessions()
    expect(useSessionStore.getState().recentHistory).toMatchObject({
      initialized: true,
      hasMore: true,
      nextCursor: null,
      loadedPages: 2,
      error: 'transient network blip',
    })

    recentHistoryMock.mockResolvedValueOnce({ sessions: page3, nextCursor: null })
    await useSessionStore.getState().loadMoreRecentSessions()
    expect(recentHistoryMock).toHaveBeenLastCalledWith(
      { limit: 50, beforeModifiedAt: '2026-12-03T07:00:00.000Z', beforeId: 'r-4' },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(useSessionStore.getState().recentHistory).toMatchObject({
      initialized: true,
      hasMore: false,
      nextCursor: null,
      loadedPages: 3,
      error: null,
    })
    expect(useSessionStore.getState().sessions.map((session) => session.id)).toEqual(['r-1', 'r-2', 'r-3', 'r-4', 'r-5'])

    // Background fetchSessions refreshes page 1 head without discarding scrolled older pages.
    listMock.mockResolvedValueOnce({ sessions: [newerHead[0]!], total: 6 })
    recentHistoryMock.mockResolvedValueOnce({ sessions: newerHead, nextCursor: 'cursor-head' })
    await useSessionStore.getState().fetchSessions()
    expect(useSessionStore.getState().sessions.map((session) => session.id)).toEqual(['r-0', 'r-1', 'r-2', 'r-3', 'r-4', 'r-5'])
    expect(useSessionStore.getState().recentSessionIds).toEqual(new Set(['r-0']))

    // Releasing recentHistory keeps recentSessionIds and open tabs while pruning older global pages.
    useTabStore.setState({
      tabs: [{ sessionId: 'r-5', title: 'Recent 5', type: 'session', status: 'idle' }],
      activeTabId: 'r-5',
    })
    useSessionStore.getState().releaseRecentHistory()
    expect(useSessionStore.getState().recentHistory.initialized).toBe(false)
    expect(useSessionStore.getState().sessions.map((session) => session.id)).toEqual(['r-0', 'r-5'])
    expect(useSessionStore.getState().historicalSessionIds.has('r-5')).toBe(true)
  })

  it('excludes always-included liveSessionIds from recentProjectBoundaries so older running rows never skip history', async () => {
    const regular1 = makeSession('reg-1', '2026-12-03T10:00:00.000Z', 'Reg 1')
    const regular2 = makeSession('reg-2', '2026-12-03T09:00:00.000Z', 'Reg 2')
    const olderLive = makeSession('old-live', '2026-09-01T00:00:00.000Z', 'Old Live')
    listMock.mockResolvedValueOnce({
      sessions: [regular1, regular2, olderLive],
      liveSessionIds: [olderLive.id],
      total: 10,
    })

    await useSessionStore.getState().fetchSessions()

    expect(useSessionStore.getState().recentProjectBoundaries['/workspace/project']).toEqual({
      beforeModifiedAt: regular2.modifiedAt,
      beforeId: regular2.id,
    })
  })

  it('coalesces concurrent fetchSessions calls with matching project and pinSyncGeneration (#2235)', async () => {
    const pending = createDeferred<{ sessions: SessionListItem[]; total: number }>()
    listMock.mockReturnValueOnce(pending.promise)

    const p1 = useSessionStore.getState().fetchSessions()
    const p2 = useSessionStore.getState().fetchSessions()
    const p3 = useSessionStore.getState().fetchSessions()
    expect(p2).toBe(p1)
    expect(p3).toBe(p1)
    expect(listMock).toHaveBeenCalledTimes(1)

    pending.resolve({ sessions: [makeSession('shared-1', '2026-12-21T00:00:00.000Z')], total: 1 })
    await Promise.all([p1, p2, p3])
    expect(useSessionStore.getState().sessions.map((s) => s.id)).toEqual(['shared-1'])

    // Separate project scope runs independently.
    const otherProject = createDeferred<{ sessions: SessionListItem[]; total: number }>()
    const sidebar = createDeferred<{ sessions: SessionListItem[]; total: number }>()
    listMock.mockReturnValueOnce(sidebar.promise).mockReturnValueOnce(otherProject.promise)
    const s1 = useSessionStore.getState().fetchSessions()
    const s2 = useSessionStore.getState().fetchSessions('/workspace/other')
    expect(listMock).toHaveBeenCalledTimes(3)
    sidebar.resolve({ sessions: [], total: 0 })
    otherProject.resolve({ sessions: [], total: 0 })
    await Promise.all([s1, s2])
  })

  it('runs at most one trailing refresh when mutations occur mid-flight (#2235)', async () => {
    const first = createDeferred<{ sessions: SessionListItem[]; total: number }>()
    const trailing = createDeferred<{ sessions: SessionListItem[]; total: number }>()
    listMock
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(trailing.promise)
    createMock
      .mockResolvedValueOnce({ sessionId: 'created-1', workDir: '/workspace/project' })
      .mockResolvedValueOnce({ sessionId: 'created-2', workDir: '/workspace/project' })
    branchMock.mockResolvedValueOnce({
      sessionId: 'branched-1',
      title: 'Branched',
      workDir: '/workspace/project',
      messageCount: 1,
    })

    const initial = useSessionStore.getState().fetchSessions()
    await useSessionStore.getState().createSession('/workspace/project')
    await useSessionStore.getState().createSession('/workspace/project')
    await useSessionStore.getState().branchSession('created-1', 'msg-1')
    expect(listMock).toHaveBeenCalledTimes(1)

    first.resolve({ sessions: [], total: 0 })
    await vi.waitFor(() => expect(listMock).toHaveBeenCalledTimes(2))

    trailing.resolve({ sessions: [makeSession('created-2', '2026-12-21T00:00:00.000Z')], total: 1 })
    await initial
    expect(listMock).toHaveBeenCalledTimes(2)
  })

  it('tracks consecutive refresh failures and 409 error codes, resetting on success or server switch (#2235)', async () => {
    const conflict = new ApiError(409, {
      error: 'PROJECT_HISTORY_CHANGED',
      message: 'Project history changed during loading; retry',
    })
    listMock
      .mockRejectedValueOnce(conflict)
      .mockRejectedValueOnce(conflict)
      .mockResolvedValueOnce({ sessions: [], total: 0 })

    await useSessionStore.getState().fetchSessions()
    expect(useSessionStore.getState().consecutiveRefreshFailures).toBe(1)
    expect(useSessionStore.getState().lastRefreshErrorCode).toBe('PROJECT_HISTORY_CHANGED')

    await useSessionStore.getState().fetchSessions()
    expect(useSessionStore.getState().consecutiveRefreshFailures).toBe(2)
    expect(useSessionStore.getState().lastRefreshErrorCode).toBe('PROJECT_HISTORY_CHANGED')

    await useSessionStore.getState().fetchSessions()
    expect(useSessionStore.getState().consecutiveRefreshFailures).toBe(0)
    expect(useSessionStore.getState().lastRefreshErrorCode).toBeNull()

    listMock.mockRejectedValueOnce(conflict)
    await useSessionStore.getState().fetchSessions()
    expect(useSessionStore.getState().consecutiveRefreshFailures).toBe(1)

    useSessionStore.getState().resetForServerSwitch()
    expect(useSessionStore.getState().consecutiveRefreshFailures).toBe(0)
    expect(useSessionStore.getState().lastRefreshErrorCode).toBeNull()
  })
})
