import { create } from 'zustand'
import {
  sessionsApi,
  type BatchDeleteSessionsResponse,
  type BranchSessionResponse,
  type CreateSessionRequest,
  type ProjectSessionHistoryParams,
  type ProjectSessionHistoryResponse,
} from '../api/sessions'
import { ApiError } from '../api/client'
import { useSessionRuntimeStore } from './sessionRuntimeStore'
import { useSettingsStore } from './settingsStore'
import { useTabStore } from './tabStore'
import type { LocalIndexStatus, SessionListItem } from '../types/session'
import type { PermissionMode } from '../types/settings'
import type { RuntimeSelection } from '../types/runtime'
import { isPlaceholderSessionTitle } from '../lib/sessionTitle'
import { invalidateRecentProjectsCache } from '../lib/recentProjectsCache'
import { releaseWorkspaceSession } from '../lib/workspace/releaseSession'
import { SIDEBAR_PROJECT_SESSION_PREVIEW_LIMIT } from '../lib/sessionListPagination'

const PROJECT_HISTORY_PAGE_SIZE = 50

export type ProjectHistoryState = {
  isLoading: boolean
  error: string | null
  initialized: boolean
  hasMore: boolean
  nextCursor: string | null
  sessionIds: Set<string>
  excludedSessionIds?: Set<string>
  requestId: number
}
type RecentProjectBoundary = { beforeModifiedAt: string; beforeId: string }

type CreateSessionOptions = Omit<CreateSessionRequest, 'workDir'>

type BranchSessionResult = Pick<BranchSessionResponse, 'sessionId' | 'title' | 'workDir'>

export type ArchiveSessionsFailure = { id: string; error: unknown }
export type ArchiveSessionsResult = { successes: string[]; failures: ArchiveSessionsFailure[] }

type SessionStore = {
  sessions: SessionListItem[]
  activeSessionId: string | null
  isLoading: boolean
  error: string | null
  indexStatus: LocalIndexStatus | null
  sessionListRequestId: number
  isBatchMode: boolean
  selectedSessionIds: Set<string>
  historicalSessionIds: Set<string>
  recentSessionIds: Set<string>
  /** Session IDs freshly created locally via `createSession` and still known empty (0 messages). */
  locallyCreatedEmptySessionIds: Set<string>
  recentProjectBoundaries: Record<string, RecentProjectBoundary>
  projectSessionTotals: Record<string, number>
  projectArchivedTotals: Record<string, number>
  projectHistory: Record<string, ProjectHistoryState>

  fetchSessions: (project?: string) => Promise<void>
  loadMoreProjectSessions: (projectRoot: string) => Promise<void>
  releaseProjectHistory: (projectRoot: string) => void
  hydrateHistoricalSessions: (sessions: SessionListItem[], runtimeSelections?: Record<string, RuntimeSelection>) => SessionListItem[]
  openHistoricalSession: (session: SessionListItem, runtimeSelections?: Record<string, RuntimeSelection>) => void
  createSession: (workDir?: string, options?: CreateSessionOptions) => Promise<string>
  branchSession: (
    sourceSessionId: string,
    targetMessageId: string,
    options?: { title?: string },
  ) => Promise<BranchSessionResult>
  deleteSession: (id: string) => Promise<void>
  deleteSessions: (ids: string[]) => Promise<BatchDeleteSessionsResponse>
  enterBatchMode: () => void
  exitBatchMode: () => void
  toggleSessionSelected: (id: string) => void
  selectSessions: (ids: string[]) => void
  deselectSessions: (ids: string[]) => void
  clearSessionSelection: () => void
  renameSession: (id: string, title: string) => Promise<void>
  setSessionArchived: (id: string, archived: boolean) => Promise<void>
  /** Archives or restores each id in order and refreshes the list once. */
  setSessionsArchived: (ids: string[], archived: boolean) => Promise<ArchiveSessionsResult>
  updateSessionTitle: (id: string, title: string) => void
  updateSessionMessageCount: (id: string, messageCount: number) => void
  updateSessionPermissionMode: (id: string, mode: PermissionMode) => void
  updateSessionWorkDir: (id: string, workDir: string) => void
  clearLocallyCreatedEmptySession: (id: string) => void
  setActiveSession: (id: string | null) => void
}

let fetchSessionsRequestId = 0
let projectHistoryRequestId = 0
const projectHistoryRequests = new Map<string, {
  controller: AbortController
  requestId: number
  excludedSessionIds: Set<string>
}>()
// The local index can lag the create response by one refresh. Keep explicit
// ids from that response until the list has observed them at least once.
const pendingCreatedSessionIds = new Set<string>()
// Title notifications and collaboration tool results can arrive before the
// session-list projection has observed a newly-created transcript. Remember
// those authoritative names so a later stale `Untitled Session` row cannot
// erase them while the local index reconciles.
const pendingSessionTitles = new Map<string, string>()
const pendingSessionWorkDirs = new Map<string, string>()

export const useSessionStore = create<SessionStore>((set, get) => ({
  sessions: [],
  activeSessionId: null,
  isLoading: false,
  error: null,
  indexStatus: null,
  sessionListRequestId: 0,
  isBatchMode: false,
  selectedSessionIds: new Set(),
  historicalSessionIds: new Set(),
  recentSessionIds: new Set(),
  locallyCreatedEmptySessionIds: new Set(),
  recentProjectBoundaries: {},
  projectSessionTotals: {},
  projectArchivedTotals: {},
  projectHistory: {},

  fetchSessions: async (project?: string) => {
    const requestId = ++fetchSessionsRequestId
    const runtimeSelections = useSessionRuntimeStore.getState().selections
    // A failed refresh must not clear the list or surface a banner. The sidebar
    // polls this endpoint, so painting the failure and clearing it on the next
    // attempt makes the whole pane flicker.
    set({ isLoading: true, sessionListRequestId: requestId })
    try {
      const response = await sessionsApi.list(buildSessionListParams(project))
      if (requestId !== get().sessionListRequestId) return
      const raw = response.sessions
      // Only server rows can acknowledge a cwd notification. During index
      // building, mergeSessionList also visits retained local rows.
      for (const row of raw) {
        if (pendingSessionWorkDirs.get(row.id) === row.workDir) pendingSessionWorkDirs.delete(row.id)
      }
      const archivedIds = response.archivedSessionIds ? new Set(response.archivedSessionIds) : null
      const indexStatus = response.index ?? null
      useSessionRuntimeStore.getState().syncFromSessions(raw, runtimeSelections)
      let syncedSessions: SessionListItem[] = []
      set((state) => {
        if (requestId !== state.sessionListRequestId) return state
        const openSessionIds = getOpenSessionIds()
        const projectSessionIds = getProjectHistorySessionIds(state.projectHistory)
        const historicalSessionIds = new Set([...state.historicalSessionIds]
          .filter((id) => openSessionIds.has(id)))
        // Only explicitly opened history needs metadata outside the recent
        // page. Closing its tab releases it even while the index is building.
        const retainedSessions = state.sessions.filter((session) => (
          !state.historicalSessionIds.has(session.id) || historicalSessionIds.has(session.id) || projectSessionIds.has(session.id)
        )).map((session) => archivedIds && Boolean(session.archived) !== archivedIds.has(session.id)
          ? { ...session, archived: archivedIds.has(session.id) }
          : session)
        const incomingSessions = reconcilePendingCreatedSessions(raw, retainedSessions)
        const incomingIds = new Set(incomingSessions.map((session) => session.id))
        const retainedHistory = retainedSessions.filter((session) => (
          (historicalSessionIds.has(session.id) || projectSessionIds.has(session.id)) && !incomingIds.has(session.id)
        ))
        const sessions = mergeSessionList(
          shouldRetainRenderedSessions(indexStatus)
            ? [...incomingSessions, ...retainedSessions]
            : [...incomingSessions, ...retainedHistory],
          state.sessions,
        )
        syncedSessions = sessions
        const nonEmptyIds = sessions.filter((session) => session.messageCount > 0).map((session) => session.id)
        return {
          sessions,
          historicalSessionIds,
          locallyCreatedEmptySessionIds: nonEmptyIds.length > 0
            ? removeIdsFromSet(state.locallyCreatedEmptySessionIds, nonEmptyIds)
            : state.locallyCreatedEmptySessionIds,
          recentSessionIds: new Set([
            ...(shouldRetainRenderedSessions(indexStatus) ? state.recentSessionIds : []),
            ...raw.map((session) => session.id),
          ]),
          recentProjectBoundaries: shouldRetainRenderedSessions(indexStatus) ? {} : buildRecentProjectBoundaries(raw),
          projectSessionTotals: response.projects
            ? Object.fromEntries(response.projects.map((project) => [project.projectRoot, project.total]))
            : {},
          projectArchivedTotals: response.projects
            ? Object.fromEntries(response.projects.map((project) => [project.projectRoot, project.archivedTotal ?? 0]))
            : {},
          indexStatus,
          isLoading: indexStatus?.state === 'building' && sessions.length === 0,
        }
      })
      syncOpenSessionTabTitles(syncedSessions)
    } catch (err) {
      if (requestId !== get().sessionListRequestId) return
      console.error('[session-list] refresh failed', err)
      set({ isLoading: false })
    }
  },

  loadMoreProjectSessions: async (projectRoot) => {
    if (!projectRoot) return
    const previous = get().projectHistory[projectRoot]
    if (previous?.isLoading || (previous?.initialized && !previous.hasMore)) return
    const requestId = ++projectHistoryRequestId
    const controller = new AbortController()
    const request = { controller, requestId, excludedSessionIds: new Set(previous?.excludedSessionIds) }
    projectHistoryRequests.set(projectRoot, request)
    set((state) => ({
      projectHistory: {
        ...state.projectHistory,
        [projectRoot]: {
          initialized: false,
          hasMore: true,
          nextCursor: null,
          sessionIds: new Set(),
          ...state.projectHistory[projectRoot],
          isLoading: true,
          error: null,
          requestId,
        },
      },
    }))
    const isCurrent = () => !controller.signal.aborted &&
      get().projectHistory[projectRoot]?.requestId === requestId
    const cursor = previous?.nextCursor
    try {
      let response: ProjectSessionHistoryResponse
      try {
        response = await sessionsApi.listProjectHistory(
          cursor
            ? { projectRoot, limit: PROJECT_HISTORY_PAGE_SIZE, cursor }
            : initialProjectHistoryParams(projectRoot, get()),
          { signal: controller.signal },
        )
      } catch (error) {
        if (!isCurrent()) return
        if (!cursor || !(error instanceof ApiError) || error.status !== 409) throw error
        // Snapshot cursors can expire. Restart once, keeping visible rows and
        // discarding the expired cursor even if the replacement request fails.
        set((state) => ({
          projectHistory: {
            ...state.projectHistory,
            [projectRoot]: { ...state.projectHistory[projectRoot]!, nextCursor: null, initialized: false, hasMore: true },
          },
        }))
        response = await sessionsApi.listProjectHistory(initialProjectHistoryParams(projectRoot, get()), { signal: controller.signal })
      }
      if (!isCurrent()) return
      const incoming = reconcileSessionSnapshots(
        response.sessions.filter((session) => !request.excludedSessionIds.has(session.id)),
        get().sessions,
      )
      set((state) => {
        const history = state.projectHistory[projectRoot]
        if (history?.requestId !== requestId) return state
        const nonEmptyIds = incoming.filter((session) => session.messageCount > 0).map((session) => session.id)
        return {
          sessions: mergeSessionList([...incoming, ...state.sessions], state.sessions),
          locallyCreatedEmptySessionIds: nonEmptyIds.length > 0
            ? removeIdsFromSet(state.locallyCreatedEmptySessionIds, nonEmptyIds)
            : state.locallyCreatedEmptySessionIds,
          projectHistory: {
            ...state.projectHistory,
            [projectRoot]: {
              ...history,
              sessionIds: new Set([...history.sessionIds, ...incoming.map((session) => session.id)]),
              nextCursor: response.nextCursor,
              hasMore: response.nextCursor !== null,
              initialized: true,
              isLoading: false,
              error: null,
            },
          },
        }
      })
      syncOpenSessionTabTitles(incoming)
    } catch (error) {
      if (!isCurrent()) return
      set((state) => ({
        projectHistory: {
          ...state.projectHistory,
          [projectRoot]: { ...state.projectHistory[projectRoot]!, isLoading: false, error: error instanceof Error ? error.message : String(error) },
        },
      }))
    } finally {
      if (projectHistoryRequests.get(projectRoot) === request) projectHistoryRequests.delete(projectRoot)
    }
  },

  releaseProjectHistory: (projectRoot) => {
    projectHistoryRequests.get(projectRoot)?.controller.abort()
    projectHistoryRequests.delete(projectRoot)
    set((state) => {
      const history = state.projectHistory[projectRoot]
      if (!history) return state
      const { [projectRoot]: _released, ...projectHistory } = state.projectHistory
      const openSessionIds = getOpenSessionIds()
      const historicalSessionIds = new Set([
        ...state.historicalSessionIds,
        ...[...history.sessionIds].filter((id) => openSessionIds.has(id)),
      ])
      const remainingProjectIds = getProjectHistorySessionIds(projectHistory)
      return {
        projectHistory,
        historicalSessionIds,
        sessions: state.sessions.filter((session) => (
          !history.sessionIds.has(session.id) || state.recentSessionIds.has(session.id) ||
          remainingProjectIds.has(session.id) || historicalSessionIds.has(session.id) ||
          pendingCreatedSessionIds.has(session.id)
        )),
      }
    })
  },

  hydrateHistoricalSessions: (snapshots, runtimeSelections) => {
    if (snapshots.length === 0) return []
    const selected = reconcileSessionSnapshots(snapshots, get().sessions)
    const selectedIds = new Set(selected.map((session) => session.id))
    // Hydrate before activating the tab: connecting immediately applies its
    // runtime selection and the composer reads workspace/permission metadata.
    useSessionRuntimeStore.getState().syncFromSessions(selected, runtimeSelections)
    const nonEmptyIds = selected.filter((session) => session.messageCount > 0).map((session) => session.id)
    set((state) => ({
      sessions: mergeSessionList([
        ...selected,
        ...state.sessions.filter((item) => !selectedIds.has(item.id)),
      ], state.sessions),
      historicalSessionIds: new Set([...state.historicalSessionIds, ...selectedIds]),
      ...(nonEmptyIds.length > 0
        ? { locallyCreatedEmptySessionIds: removeIdsFromSet(state.locallyCreatedEmptySessionIds, nonEmptyIds) }
        : {}),
    }))
    return selected
  },

  openHistoricalSession: (session, runtimeSelections) => {
    const [selected] = get().hydrateHistoricalSessions([session], runtimeSelections)
    if (!selected) return
    set({ activeSessionId: selected.id })
    useTabStore.getState().openTab(selected.id, selected.title)
  },

  createSession: async (workDir?: string, options?: CreateSessionOptions) => {
    const requestedPermissionMode = options?.permissionMode ?? getDefaultSessionPermissionMode()
    const { sessionId: id, workDir: resolvedWorkDir } = await sessionsApi.create({
      ...(workDir ? { workDir } : {}),
      ...(options?.agentProfile ? { agentProfile: options.agentProfile } : {}),
      ...(options?.repository ? { repository: options.repository } : {}),
      ...(requestedPermissionMode ? { permissionMode: requestedPermissionMode } : {}),
      ...(options?.launchProviderId ? { launchProviderId: options.launchProviderId } : {}),
      ...(options?.providerId ? { providerId: options.providerId } : {}),
      ...(options?.modelId ? { modelId: options.modelId } : {}),
      ...(options?.effortLevel ? { effortLevel: options.effortLevel } : {}),
    })
    invalidateRecentProjectsCache()
    const now = new Date().toISOString()
    const launchProviderId = options?.launchProviderId ?? options?.providerId
    const optimisticSession: SessionListItem = {
      id,
      title: 'New Session',
      createdAt: now,
      modifiedAt: now,
      messageCount: 0,
      projectPath: '',
      workDir: resolvedWorkDir ?? workDir ?? null,
      projectRoot: resolvedWorkDir ?? workDir ?? null,
      workDirExists: true,
      permissionMode: requestedPermissionMode,
      agentProfile: options?.agentProfile ?? 'standard',
      ...(launchProviderId ? { runtimeProviderId: launchProviderId } : {}),
      ...(options?.modelId ? { runtimeModelId: options.modelId } : {}),
    }

    pendingCreatedSessionIds.add(id)
    set((state) => {
      const locallyCreatedEmptySessionIds = new Set(state.locallyCreatedEmptySessionIds)
      locallyCreatedEmptySessionIds.add(id)
      return {
        sessions: state.sessions.some((session) => session.id === id)
          ? state.sessions
          : [optimisticSession, ...state.sessions],
        locallyCreatedEmptySessionIds,
        activeSessionId: id,
      }
    })

    void get().fetchSessions()
    return id
  },

  branchSession: async (sourceSessionId, targetMessageId, options) => {
    const result = await sessionsApi.branch(sourceSessionId, {
      targetMessageId,
      ...(options?.title ? { title: options.title } : {}),
    })
    invalidateRecentProjectsCache()
    const sourceSession = get().sessions.find((session) => session.id === sourceSessionId)
    const sourceRuntimeSelection = useSessionRuntimeStore.getState().selections[sourceSessionId]
    const now = new Date().toISOString()
    const runtimeProviderId =
      result.runtimeProviderId !== undefined
        ? result.runtimeProviderId
        : sourceRuntimeSelection?.providerId !== undefined
          ? sourceRuntimeSelection.providerId
          : sourceSession?.runtimeProviderId
    const runtimeModelId =
      result.runtimeModelId ?? sourceRuntimeSelection?.modelId ?? sourceSession?.runtimeModelId
    const effortLevel =
      result.effortLevel ?? sourceRuntimeSelection?.effortLevel ?? sourceSession?.effortLevel
    const permissionMode = result.permissionMode ?? sourceSession?.permissionMode
    const optimisticSession: SessionListItem = {
      id: result.sessionId,
      title: result.title || 'New Session',
      createdAt: now,
      modifiedAt: now,
      messageCount: typeof result.messageCount === 'number' && result.messageCount > 0
        ? result.messageCount
        : Math.max(1, sourceSession?.messageCount ?? 1),
      projectPath: sourceSession?.projectPath ?? '',
      projectRoot: sourceSession?.projectRoot ?? sourceSession?.workDir ?? result.workDir ?? null,
      workDir: result.workDir ?? sourceSession?.workDir ?? null,
      workDirExists: true,
      ...(permissionMode ? { permissionMode } : {}),
      ...(runtimeProviderId !== undefined ? { runtimeProviderId } : {}),
      ...(runtimeModelId ? { runtimeModelId } : {}),
      ...(effortLevel ? { effortLevel } : {}),
    }

    pendingCreatedSessionIds.add(result.sessionId)
    useSessionRuntimeStore.getState().syncFromSessions([optimisticSession])
    set((state) => ({
      sessions: state.sessions.some((session) => session.id === result.sessionId)
        ? state.sessions.map((session) =>
            session.id === result.sessionId
              ? { ...session, ...optimisticSession }
              : session)
        : [optimisticSession, ...state.sessions],
      activeSessionId: result.sessionId,
    }))

    void get().fetchSessions()
    return {
      sessionId: result.sessionId,
      title: result.title,
      workDir: result.workDir,
    }
  },

  deleteSession: async (id: string) => {
    await sessionsApi.delete(id)
    await releaseDeletedSessions([id])
    set((s) => ({
      sessions: s.sessions.filter((session) => session.id !== id),
      historicalSessionIds: removeIdsFromSet(s.historicalSessionIds, [id]),
      recentSessionIds: removeIdsFromSet(s.recentSessionIds, [id]),
      projectHistory: removeProjectHistorySessionIds(s.projectHistory, [id]),
      activeSessionId: s.activeSessionId === id ? null : s.activeSessionId,
      selectedSessionIds: removeIdsFromSet(s.selectedSessionIds, [id]),
      sessionListRequestId: ++fetchSessionsRequestId,
      isLoading: false,
    }))
  },

  deleteSessions: async (ids: string[]) => {
    const sessionIds = [...new Set(ids)].filter(Boolean)
    const result = await sessionsApi.batchDelete(sessionIds)
    await releaseDeletedSessions(result.successes)
    set((s) => ({
      sessions: s.sessions.filter((session) => !result.successes.includes(session.id)),
      historicalSessionIds: removeIdsFromSet(s.historicalSessionIds, result.successes),
      recentSessionIds: removeIdsFromSet(s.recentSessionIds, result.successes),
      projectHistory: removeProjectHistorySessionIds(s.projectHistory, result.successes),
      activeSessionId: s.activeSessionId && result.successes.includes(s.activeSessionId)
        ? null
        : s.activeSessionId,
      selectedSessionIds: removeIdsFromSet(s.selectedSessionIds, result.successes),
      ...(result.successes.length > 0
        ? { sessionListRequestId: ++fetchSessionsRequestId, isLoading: false }
        : {}),
    }))
    return result
  },

  enterBatchMode: () => set({ isBatchMode: true }),
  exitBatchMode: () => set({ isBatchMode: false, selectedSessionIds: new Set() }),
  toggleSessionSelected: (id) => set((s) => {
    const selectedSessionIds = new Set(s.selectedSessionIds)
    if (selectedSessionIds.has(id)) {
      selectedSessionIds.delete(id)
    } else {
      selectedSessionIds.add(id)
    }
    return { selectedSessionIds }
  }),
  selectSessions: (ids) => set((s) => {
    const selectedSessionIds = new Set(s.selectedSessionIds)
    for (const id of ids) selectedSessionIds.add(id)
    return { selectedSessionIds }
  }),
  deselectSessions: (ids) => set((s) => ({
    selectedSessionIds: removeIdsFromSet(s.selectedSessionIds, ids),
  })),
  clearSessionSelection: () => set({ selectedSessionIds: new Set() }),

  setSessionArchived: async (id, archived) => {
    const { failures } = await get().setSessionsArchived([id], archived)
    if (failures.length > 0) throw failures[0]!.error
  },

  setSessionsArchived: async (ids, archived) => {
    const successes: string[] = []
    const failures: ArchiveSessionsFailure[] = []
    const restoredSessions: SessionListItem[] = []
    // One request at a time: each archive is checked against the session's
    // activity on the server, and a batch must not race its own refresh.
    for (const id of ids) {
      try {
        // The restored row can be older than the sidebar preview and absent
        // from the cache. Read its metadata before the mutation, so a failed
        // read leaves the archive intact and a fully loaded project can regain
        // the actual row.
        const restored = archived ? null : { ...await sessionsApi.getSummary(id), archived: false }
        await sessionsApi.setArchived(id, archived)
        if (restored) restoredSessions.push(restored)
        successes.push(id)
      } catch (error) {
        failures.push({ id, error })
      }
    }
    if (successes.length === 0) return { successes, failures }

    // This is a reversible visibility change. Keep open tabs, workspace state,
    // runtime selections and connections intact; only delete releases them.
    if (archived) {
      for (const id of successes) pendingCreatedSessionIds.delete(id)
      excludeDeletedProjectSessions(successes)
    } else {
      for (const request of projectHistoryRequests.values()) {
        for (const id of successes) request.excludedSessionIds.delete(id)
      }
    }
    invalidateRecentProjectsCache()
    const changed = new Set(successes)
    const openIds = getOpenSessionIds()
    const restoredIdsByRoot = new Map<string, string[]>()
    for (const session of restoredSessions) {
      const root = session.projectRoot || session.workDir || session.projectPath
      restoredIdsByRoot.set(root, [...restoredIdsByRoot.get(root) ?? [], session.id])
    }
    set((state) => ({
      sessions: archived
        ? state.sessions.map((session) => changed.has(session.id) ? { ...session, archived } : session)
        : mergeSessionList([...restoredSessions, ...state.sessions.filter((session) => !changed.has(session.id))], state.sessions),
      recentSessionIds: archived ? removeIdsFromSet(state.recentSessionIds, successes) : state.recentSessionIds,
      locallyCreatedEmptySessionIds: archived
        ? removeIdsFromSet(state.locallyCreatedEmptySessionIds, successes)
        : state.locallyCreatedEmptySessionIds,
      historicalSessionIds: successes.some((id) => openIds.has(id))
        ? new Set([...state.historicalSessionIds, ...successes.filter((id) => openIds.has(id))])
        : state.historicalSessionIds,
      selectedSessionIds: removeIdsFromSet(state.selectedSessionIds, successes),
      projectHistory: archived
        ? removeProjectHistorySessionIds(state.projectHistory, successes)
        : Object.fromEntries(Object.entries(state.projectHistory).map(([root, history]) => [root, {
          ...history,
          sessionIds: restoredIdsByRoot.has(root)
            ? new Set([...history.sessionIds, ...restoredIdsByRoot.get(root)!])
            : history.sessionIds,
          excludedSessionIds: removeIdsFromSet(history.excludedSessionIds ?? new Set(), successes),
        }])),
      // A response begun before this mutation may still contain the old flag.
      sessionListRequestId: ++fetchSessionsRequestId,
      isLoading: false,
    }))
    await get().fetchSessions()
    return { successes, failures }
  },

  renameSession: async (id: string, title: string) => {
    await sessionsApi.rename(id, title)
    pendingSessionTitles.set(id, title)
    set((s) => ({
      sessions: s.sessions.map((session) =>
        session.id === id ? { ...session, title } : session,
      ),
    }))
  },

  updateSessionTitle: (id, title) => {
    const normalizedTitle = title.trim()
    if (!normalizedTitle) return
    pendingSessionTitles.set(id, normalizedTitle)
    set((s) => {
      let changed = false
      const sessions = s.sessions.map((session) => {
        if (session.id !== id || session.title === normalizedTitle) return session
        changed = true
        return { ...session, title: normalizedTitle }
      })
      return changed ? { sessions } : s
    })
  },

  updateSessionMessageCount: (id, messageCount) => {
    set((s) => ({
      sessions: s.sessions.map((session) =>
        session.id === id ? { ...session, messageCount } : session,
      ),
      ...(messageCount > 0 && s.locallyCreatedEmptySessionIds.has(id)
        ? { locallyCreatedEmptySessionIds: removeIdsFromSet(s.locallyCreatedEmptySessionIds, [id]) }
        : {}),
    }))
  },

  updateSessionPermissionMode: (id, mode) => {
    set((s) => ({
      sessions: s.sessions.map((session) =>
        session.id === id ? { ...session, permissionMode: mode } : session,
      ),
    }))
  },

  updateSessionWorkDir: (id, workDir) => {
    if (!workDir.trim()) return
    pendingSessionWorkDirs.set(id, workDir)
    if (get().sessions.find(row => row.id === id)?.workDir === workDir) return
    sessionsApi.invalidateGitInfo(id)
    set((state) => {
      const session = state.sessions.find(row => row.id === id)
      if (!session || session.workDir === workDir) return state
      return { sessions: state.sessions.map(row => row.id === id
        ? { ...row, workDir, workDirExists: true, workspaceState: 'available' as const }
        : row) }
    })
  },

  clearLocallyCreatedEmptySession: (id) => {
    if (!get().locallyCreatedEmptySessionIds.has(id)) return
    set((s) => ({
      locallyCreatedEmptySessionIds: removeIdsFromSet(s.locallyCreatedEmptySessionIds, [id]),
    }))
  },

  setActiveSession: (id) => set({ activeSessionId: id }),
}))

function removeIdsFromSet(selected: Set<string>, ids: string[]): Set<string> {
  if (ids.length === 0) return selected
  const next = new Set(selected)
  for (const id of ids) next.delete(id)
  return next
}

function getOpenSessionIds(): Set<string> {
  return new Set(useTabStore.getState().tabs.flatMap((tab) => tab.type === 'session' ? [tab.sessionId] : []))
}

function getProjectHistorySessionIds(projectHistory: Record<string, ProjectHistoryState>): Set<string> {
  return new Set(Object.values(projectHistory).flatMap((history) => [...history.sessionIds]))
}

function initialProjectHistoryParams(
  projectRoot: string,
  state: Pick<SessionStore, 'recentProjectBoundaries'>,
): ProjectSessionHistoryParams {
  // Only the recent page forms a contiguous prefix. An individually restored
  // old tab cannot serve as the boundary without skipping the history gap.
  return {
    projectRoot,
    limit: PROJECT_HISTORY_PAGE_SIZE,
    ...state.recentProjectBoundaries[projectRoot],
  }
}

function buildRecentProjectBoundaries(sessions: SessionListItem[]): Record<string, RecentProjectBoundary> {
  const boundaries: Record<string, RecentProjectBoundary> = {}
  for (const session of sessions) {
    const root = session.projectRoot || session.workDir || session.projectPath
    const modifiedAt = Date.parse(session.modifiedAt)
    if (!root || !Number.isFinite(modifiedAt)) continue
    const existing = boundaries[root]
    if (!existing || modifiedAt < Date.parse(existing.beforeModifiedAt) ||
      (modifiedAt === Date.parse(existing.beforeModifiedAt) && session.id.localeCompare(existing.beforeId) > 0)) {
      boundaries[root] = { beforeModifiedAt: session.modifiedAt, beforeId: session.id }
    }
  }
  return boundaries
}

async function releaseDeletedSessions(ids: string[]): Promise<void> {
  if (!ids.length) return
  // chatStore uses sessionStore to update titles during live turns.
  const { useChatStore } = await import('./chatStore')
  for (const id of ids) {
    useChatStore.getState().markSessionCompletionRead(id)
    useSessionStore.getState().clearLocallyCreatedEmptySession(id)
    releaseWorkspaceSession(id)
    pendingCreatedSessionIds.delete(id)
    pendingSessionTitles.delete(id)
    pendingSessionWorkDirs.delete(id)
    useSessionRuntimeStore.getState().clearSelection(id)
  }
  invalidateRecentProjectsCache()
  useTabStore.getState().markSessionsDeleted(ids)
  excludeDeletedProjectSessions(ids)
}

function excludeDeletedProjectSessions(ids: string[]): void {
  for (const request of projectHistoryRequests.values()) {
    for (const id of ids) request.excludedSessionIds.add(id)
  }
}

function removeProjectHistorySessionIds(
  projectHistory: Record<string, ProjectHistoryState>,
  ids: string[],
): Record<string, ProjectHistoryState> {
  if (ids.length === 0) return projectHistory
  return Object.fromEntries(Object.entries(projectHistory).map(([root, history]) => [
    root,
    {
      ...history,
      sessionIds: removeIdsFromSet(history.sessionIds, ids),
      excludedSessionIds: new Set([...(history.excludedSessionIds ?? []), ...ids]),
    },
  ]))
}

function buildSessionListParams(project: string | undefined) {
  return project
    ? { project, limit: SIDEBAR_PROJECT_SESSION_PREVIEW_LIMIT }
    : { view: 'sidebar' as const, perProjectLimit: SIDEBAR_PROJECT_SESSION_PREVIEW_LIMIT }
}

function getDefaultSessionPermissionMode(): PermissionMode | undefined {
  const mode = useSettingsStore.getState().permissionMode
  return mode === 'default' ? undefined : mode
}

export function reconcileSessionSnapshots(
  snapshots: SessionListItem[],
  currentSessions: SessionListItem[],
): SessionListItem[] {
  const currentById = new Map(currentSessions.map((session) => [session.id, session]))
  // History pages and tab restoration both outlive sidebar refreshes. Keep
  // newer local data, including metadata edits with unchanged activity time.
  return snapshots.map((snapshot) => {
    const current = currentById.get(snapshot.id)
    return current && sessionModifiedTime(current) >= sessionModifiedTime(snapshot)
      ? (snapshot.archived !== undefined ? { ...current, archived: snapshot.archived } : current)
      : snapshot
  })
}

function mergeSessionList(
  incoming: SessionListItem[],
  currentForTitle: SessionListItem[],
): SessionListItem[] {
  const currentById = new Map(currentForTitle.map((session) => [session.id, session]))
  const byId = new Map<string, SessionListItem>()

  for (const item of incoming) {
    const current = currentById.get(item.id)
    const candidate = applyPendingSessionWorkDir(applyPendingSessionTitle(preserveLocalTitle(current, item)))
    const existing = byId.get(candidate.id)
    if (!existing || sessionModifiedTime(candidate) > sessionModifiedTime(existing)) {
      byId.set(candidate.id, candidate)
    }
  }

  return [...byId.values()].sort((a, b) => sessionModifiedTime(b) - sessionModifiedTime(a))
}

function applyPendingSessionWorkDir(session: SessionListItem): SessionListItem {
  const workDir = pendingSessionWorkDirs.get(session.id)
  if (!workDir) return session
  if (session.workDir === workDir) return session
  return { ...session, workDir, workDirExists: true, workspaceState: 'available' }
}

function applyPendingSessionTitle(session: SessionListItem): SessionListItem {
  const pendingTitle = pendingSessionTitles.get(session.id)
  if (!pendingTitle) return session
  if (session.title === pendingTitle) {
    pendingSessionTitles.delete(session.id)
    return session
  }
  return { ...session, title: pendingTitle }
}

function reconcilePendingCreatedSessions(
  incoming: SessionListItem[],
  current: SessionListItem[],
): SessionListItem[] {
  const incomingIds = new Set(incoming.map((session) => session.id))
  for (const id of incomingIds) pendingCreatedSessionIds.delete(id)

  const pending = current.filter((session) => (
    pendingCreatedSessionIds.has(session.id) && !incomingIds.has(session.id)
  ))
  return pending.length > 0 ? [...incoming, ...pending] : incoming
}

function shouldRetainRenderedSessions(indexStatus: LocalIndexStatus | null): boolean {
  return indexStatus?.mode === 'on' && indexStatus.state === 'building'
}

function sessionModifiedTime(session: SessionListItem): number {
  const timestamp = new Date(session.modifiedAt).getTime()
  return Number.isFinite(timestamp) ? timestamp : 0
}

function preserveLocalTitle(
  current: SessionListItem | undefined,
  incoming: SessionListItem,
): SessionListItem {
  if (!current) return incoming
  if (isPlaceholderSessionTitle(incoming.title) && !isPlaceholderSessionTitle(current.title)) {
    return { ...incoming, title: current.title }
  }
  return incoming
}

function syncOpenSessionTabTitles(sessions: SessionListItem[]): void {
  const titleById = new Map(sessions.map((session) => [session.id, session.title]))
  const { tabs, updateTabTitle } = useTabStore.getState()
  for (const tab of tabs) {
    if (tab.type !== 'session') continue
    const title = titleById.get(tab.sessionId)
    if (title && title !== tab.title) {
      updateTabTitle(tab.sessionId, title)
    }
  }
}
