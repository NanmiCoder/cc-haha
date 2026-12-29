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
import {
  isRuntimeSelectionConfirmed,
  isRuntimeSelectionPending,
  useSessionRuntimeStore,
} from './sessionRuntimeStore'
import { useSettingsStore } from './settingsStore'
import { useTabStore } from './tabStore'
import type { LocalIndexStatus, SessionListItem } from '../types/session'
import type { PermissionMode } from '../types/settings'
import type { RuntimeSelection } from '../types/runtime'
import { isPlaceholderSessionTitle } from '../lib/sessionTitle'
import { invalidateRecentProjectsCache } from '../lib/recentProjectsCache'
import { releaseWorkspaceSession } from '../lib/workspace/releaseSession'
import { SIDEBAR_PROJECT_SESSION_PREVIEW_LIMIT } from '../lib/sessionListPagination'
import { resetLiveSessionActivity } from '../hooks/useLiveSessionActivity'
import {
  normalizeProjectKeyList,
  readStoredSessionPins,
  writeStoredSessionPins,
} from '../components/layout/sidebarProjectPreferenceStorage'

const PROJECT_HISTORY_PAGE_SIZE = 50
const RECENT_HISTORY_PAGE_SIZE = 50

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
export type RecentHistoryState = ProjectHistoryState & {
  loadedPages: number
}
type RecentProjectBoundary = { beforeModifiedAt: string; beforeId: string }

function createEmptyRecentHistoryState(): RecentHistoryState {
  return {
    isLoading: false,
    error: null,
    initialized: false,
    hasMore: true,
    nextCursor: null,
    sessionIds: new Set(),
    excludedSessionIds: new Set(),
    loadedPages: 0,
    requestId: 0,
  }
}

type CreateSessionOptions = Omit<CreateSessionRequest, 'workDir'>

type BranchSessionResult = Pick<BranchSessionResponse, 'sessionId' | 'title' | 'workDir'>

export type ArchiveSessionsFailure = { id: string; error: unknown }
export type ArchiveSessionsResult = { successes: string[]; failures: ArchiveSessionsFailure[] }

type SessionStore = {
  sessions: SessionListItem[]
  activeSessionId: string | null
  isLoading: boolean
  error: string | null
  consecutiveRefreshFailures: number
  lastRefreshErrorCode: string | null
  indexStatus: LocalIndexStatus | null
  sessionListRequestId: number
  isBatchMode: boolean
  selectedSessionIds: Set<string>
  pinnedSessionIds: string[]
  historicalSessionIds: Set<string>
  recentSessionIds: Set<string>
  /** Session IDs freshly created locally via `createSession` and still known empty (0 messages). */
  locallyCreatedEmptySessionIds: Set<string>
  recentProjectBoundaries: Record<string, RecentProjectBoundary>
  projectSessionTotals: Record<string, number>
  projectArchivedTotals: Record<string, number>
  projectHistory: Record<string, ProjectHistoryState>
  recentHistory: RecentHistoryState

  fetchSessions: (project?: string) => Promise<void>
  resetForServerSwitch: () => void
  setPinnedSessionIds: (ids: readonly string[]) => void
  hydratePinnedSessionsFromPreferences: (ids: readonly string[], options?: { authoritative?: boolean }) => void
  hydratePinnedSessionsFromCache: () => void
  pruneLocalPinnedSessions: (ids: readonly string[]) => void
  setSessionPinned: (
    id: string,
    pinned: boolean,
    options?: { replaceSessionId?: string },
  ) => Promise<string[]>
  migratePinnedSession: (oldSessionId: string, newSessionId: string) => Promise<void>
  loadMoreProjectSessions: (projectRoot: string) => Promise<void>
  releaseProjectHistory: (projectRoot: string) => void
  loadMoreRecentSessions: () => Promise<void>
  releaseRecentHistory: () => void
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
  updateSessionRuntime: (id: string, selection: RuntimeSelection) => void
  updateSessionWorkDir: (id: string, workDir: string) => void
  clearLocallyCreatedEmptySession: (id: string) => void
  setActiveSession: (id: string | null) => void
}

let fetchSessionsRequestId = 0
let sessionListMutationEpoch = 0
const fetchSessionsInFlight = new Map<string, {
  key: string
  project: string | undefined
  generation: number
  requestId: number
  mutationEpoch: number
  trailingRequested: boolean
  promise: Promise<void>
}>()
let projectHistoryRequestId = 0
let recentHistoryRequestId = 0
let recentHistoryGeneration = 0
const projectHistoryRequests = new Map<string, {
  controller: AbortController
  requestId: number
  excludedSessionIds: Set<string>
}>()
let activeRecentHistoryRequest: {
  controller: AbortController
  requestId: number
  excludedSessionIds: Set<string>
} | null = null
// The local index can lag the create response by one refresh. Keep explicit
// ids from that response until the list has observed them at least once.
const pendingCreatedSessionIds = new Set<string>()
// Track atomic pin/unpin mutations so concurrent clicks never clobber each
// other, failed writes roll back cleanly, and freshly pinned older sessions
// stay retained until a fresh `fetchSessions` started after the server write
// settles observes them.
type PendingPinMutation = {
  token: number
  sessionId: string
  pinned: boolean
  replaceSessionId?: string
  settledAfterRequestId: number | null
}
let nextPinMutationToken = 0
let pinSyncGeneration = 0
let pinMutationQueue: Promise<void> = Promise.resolve()
const pendingPinMutations: PendingPinMutation[] = []
const deletedSessionIdsDuringPinSync = new Set<string>()
let lastServerPinnedSessionIds: string[] | null = null
let hasServerPinnedSync = false

function applySinglePinMutation(
  base: readonly string[],
  mutation: Pick<PendingPinMutation, 'sessionId' | 'pinned' | 'replaceSessionId'>,
): string[] {
  const current = normalizeProjectKeyList(base)
  if (!mutation.pinned) {
    return current.filter((id) => id !== mutation.sessionId)
  }
  if (mutation.replaceSessionId && mutation.replaceSessionId !== mutation.sessionId) {
    const withoutTarget = current.filter((id) => id !== mutation.sessionId)
    const replaceIndex = withoutTarget.indexOf(mutation.replaceSessionId)
    const replaced = replaceIndex >= 0
      ? [
          ...withoutTarget.slice(0, replaceIndex),
          mutation.sessionId,
          ...withoutTarget.slice(replaceIndex + 1),
        ]
      : [mutation.sessionId, ...withoutTarget]
    return normalizeProjectKeyList(replaced)
  }
  if (current.includes(mutation.sessionId)) return current
  return normalizeProjectKeyList([mutation.sessionId, ...current])
}

function applyPinMutations(base: readonly string[], mutations: readonly PendingPinMutation[]): string[] {
  let next = normalizeProjectKeyList(base)
  for (const mutation of mutations) {
    next = applySinglePinMutation(next, mutation)
  }
  return next
}

function getInFlightPinMutations(): PendingPinMutation[] {
  return pendingPinMutations.filter((entry) => entry.settledAfterRequestId === null)
}

function pruneObservedPinMutations(requestId: number): PendingPinMutation[] {
  for (let i = pendingPinMutations.length - 1; i >= 0; i -= 1) {
    const entry = pendingPinMutations[i]!
    if (entry.settledAfterRequestId !== null && requestId > entry.settledAfterRequestId) {
      pendingPinMutations.splice(i, 1)
    }
  }
  return pendingPinMutations
}

function removePinMutationsForSessions(ids: readonly string[]): void {
  if (ids.length === 0) return
  const removed = new Set(ids)
  const hasInFlight = getInFlightPinMutations().length > 0
  for (let i = pendingPinMutations.length - 1; i >= 0; i -= 1) {
    const entry = pendingPinMutations[i]!
    if (removed.has(entry.sessionId)) {
      pendingPinMutations.splice(i, 1)
    }
  }
  if (hasInFlight || pendingPinMutations.length > 0) {
    for (const id of removed) deletedSessionIdsDuringPinSync.add(id)
  }
  if (lastServerPinnedSessionIds !== null) {
    lastServerPinnedSessionIds = lastServerPinnedSessionIds.filter((id) => !removed.has(id))
  }
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index])
}
// Title notifications and collaboration tool results can arrive before the
// session-list projection has observed a newly-created transcript. Remember
// those authoritative names so a later stale `Untitled Session` row cannot
// erase them while the local index reconciles.
const pendingSessionTitles = new Map<string, string>()
const pendingSessionWorkDirs = new Map<string, string>()

function extractSessionListErrorCode(error: unknown): string | null {
  if (error instanceof ApiError) {
    if (error.body && typeof error.body === 'object') {
      if ('code' in error.body && typeof error.body.code === 'string' && error.body.code) {
        return error.body.code
      }
      if ('error' in error.body && typeof error.body.error === 'string' && error.body.error) {
        return error.body.error
      }
    }
    return `HTTP_${error.status}`
  }
  if (error instanceof Error && error.name) return error.name
  return 'UNKNOWN_ERROR'
}

export const useSessionStore = create<SessionStore>((set, get) => ({
  sessions: [],
  activeSessionId: null,
  isLoading: false,
  error: null,
  consecutiveRefreshFailures: 0,
  lastRefreshErrorCode: null,
  indexStatus: null,
  sessionListRequestId: 0,
  isBatchMode: false,
  selectedSessionIds: new Set(),
  pinnedSessionIds: readStoredSessionPins(),
  historicalSessionIds: new Set(),
  recentSessionIds: new Set(),
  locallyCreatedEmptySessionIds: new Set(),
  recentProjectBoundaries: {},
  projectSessionTotals: {},
  projectArchivedTotals: {},
  projectHistory: {},
  recentHistory: createEmptyRecentHistoryState(),

  resetForServerSwitch: () => {
    pinSyncGeneration += 1
    fetchSessionsRequestId += 1
    sessionListMutationEpoch += 1
    fetchSessionsInFlight.clear()
    recentHistoryGeneration += 1
    pinMutationQueue = Promise.resolve()
    pendingPinMutations.length = 0
    deletedSessionIdsDuringPinSync.clear()
    lastServerPinnedSessionIds = null
    hasServerPinnedSync = false
    pendingCreatedSessionIds.clear()
    pendingSessionTitles.clear()
    pendingSessionWorkDirs.clear()
    for (const request of projectHistoryRequests.values()) request.controller.abort()
    projectHistoryRequests.clear()
    activeRecentHistoryRequest?.controller.abort()
    activeRecentHistoryRequest = null
    resetLiveSessionActivity()
    writeStoredSessionPins([])
    set({
      sessions: [],
      activeSessionId: null,
      pinnedSessionIds: [],
      historicalSessionIds: new Set(),
      recentSessionIds: new Set(),
      locallyCreatedEmptySessionIds: new Set(),
      recentProjectBoundaries: {},
      projectHistory: {},
      recentHistory: createEmptyRecentHistoryState(),
      projectSessionTotals: {},
      projectArchivedTotals: {},
      isBatchMode: false,
      selectedSessionIds: new Set(),
      indexStatus: null,
      sessionListRequestId: fetchSessionsRequestId,
      isLoading: false,
      error: null,
      consecutiveRefreshFailures: 0,
      lastRefreshErrorCode: null,
    })
  },

  setPinnedSessionIds: (ids) => {
    const normalized = normalizeProjectKeyList(ids)
    pinSyncGeneration += 1
    pinMutationQueue = Promise.resolve()
    pendingPinMutations.length = 0
    deletedSessionIdsDuringPinSync.clear()
    lastServerPinnedSessionIds = null
    hasServerPinnedSync = false
    set({ pinnedSessionIds: normalized })
  },

  hydratePinnedSessionsFromPreferences: (ids, options) => {
    const normalized = normalizeProjectKeyList(ids)
    const authoritative = options?.authoritative === true
    if (hasServerPinnedSync) return
    const inFlight = getInFlightPinMutations()
    if (inFlight.length > 0) {
      if (!authoritative) return
      lastServerPinnedSessionIds = normalized
      const merged = applyPinMutations(normalized, inFlight)
      writeStoredSessionPins(merged)
      set({ pinnedSessionIds: merged })
      return
    }
    if (authoritative) {
      lastServerPinnedSessionIds = normalized
    }
    writeStoredSessionPins(normalized)
    set({ pinnedSessionIds: normalized })
  },

  hydratePinnedSessionsFromCache: () => {
    if (hasServerPinnedSync || pendingPinMutations.length > 0) return
    if (get().pinnedSessionIds.length > 0) return
    const cached = readStoredSessionPins()
    if (cached.length > 0) {
      set({ pinnedSessionIds: cached })
    }
  },

  pruneLocalPinnedSessions: (ids) => {
    if (ids.length === 0) return
    const removed = new Set(ids)
    removePinMutationsForSessions(ids)
    let nextToCache: string[] | null = null
    set((state) => {
      const next = state.pinnedSessionIds.filter((id) => !removed.has(id))
      if (next.length === state.pinnedSessionIds.length) return state
      nextToCache = next
      return { pinnedSessionIds: next }
    })
    if (nextToCache !== null) {
      writeStoredSessionPins(nextToCache)
    }
  },

  setSessionPinned: async (id, pinned, options) => {
    const generation = pinSyncGeneration
    const previous = get().pinnedSessionIds
    const wasPinned = previous.includes(id)
    const previousIndex = previous.indexOf(id)
    const replaceSessionId = options?.replaceSessionId
    const wasReplacePinned = Boolean(replaceSessionId && previous.includes(replaceSessionId))
    const replacePreviousIndex = replaceSessionId ? previous.indexOf(replaceSessionId) : -1

    const entry: PendingPinMutation = {
      token: ++nextPinMutationToken,
      sessionId: id,
      pinned,
      ...(replaceSessionId ? { replaceSessionId } : {}),
      settledAfterRequestId: null,
    }
    pendingPinMutations.push(entry)

    const optimistic = applySinglePinMutation(previous, entry)
    writeStoredSessionPins(optimistic)
    set({ pinnedSessionIds: optimistic })

    // Serialize network mutations FIFO so rapid Pin/Unpin clicks reach the
    // server in click order and responses advance `lastServerPinnedSessionIds`
    // monotonically without out-of-order overwrites. Skip queued entries that
    // were cancelled by a server switch or local deletion.
    const runNetwork = pinMutationQueue.then(async () => {
      if (generation !== pinSyncGeneration || !pendingPinMutations.includes(entry)) return null
      return await sessionsApi.setPinned(id, pinned, options)
    })
    pinMutationQueue = runNetwork.then(() => {}, () => {})

    try {
      const response = await runNetwork
      if (generation !== pinSyncGeneration || response === null) {
        if (generation === pinSyncGeneration && getInFlightPinMutations().length === 0) {
          deletedSessionIdsDuringPinSync.clear()
        }
        return get().pinnedSessionIds
      }
      const entryStillActive = pendingPinMutations.includes(entry)
      const serverPinned = normalizeProjectKeyList(response.pinnedSessionIds)
        .filter((sessionId) => !deletedSessionIdsDuringPinSync.has(sessionId))
      if (entryStillActive) {
        entry.settledAfterRequestId = fetchSessionsRequestId
      }
      lastServerPinnedSessionIds = serverPinned
      hasServerPinnedSync = true
      const inFlight = getInFlightPinMutations()
      const merged = applyPinMutations(serverPinned, inFlight)
      if (inFlight.length === 0) {
        deletedSessionIdsDuringPinSync.clear()
      }
      writeStoredSessionPins(merged)
      set({ pinnedSessionIds: merged })

      if (entryStillActive) {
        const currentState = get()
        const session = currentState.sessions.find((item) => item.id === id)
        const root = session ? (session.projectRoot || session.workDir || session.projectPath) : ''
        if (root) {
          const projectTotal = currentState.projectSessionTotals[root]
          const loadedForProject = currentState.sessions.filter((item) => (
            !item.archived && (item.projectRoot || item.workDir || item.projectPath) === root
          )).length
          const hasUnloadedInProject = typeof projectTotal === 'number' && projectTotal > loadedForProject
          const boundary = currentState.recentProjectBoundaries[root]
          const olderThanPreviewBoundary = !pinned
            && Boolean(session && boundary && isSessionOlderThanBoundary(session, boundary))
          if (hasUnloadedInProject || olderThanPreviewBoundary) {
            sessionListMutationEpoch += 1
            void get().fetchSessions()
          }
        }
      }
      return merged
    } catch (error) {
      if (generation !== pinSyncGeneration) {
        return get().pinnedSessionIds
      }
      const index = pendingPinMutations.indexOf(entry)
      if (index < 0) {
        // The session was deleted locally while this PATCH was in flight;
        // suppress spurious 404 rollback/toast noise.
        if (getInFlightPinMutations().length === 0) {
          deletedSessionIdsDuringPinSync.clear()
        }
        return get().pinnedSessionIds
      }
      pendingPinMutations.splice(index, 1)

      let rolledBack: string[]
      if (lastServerPinnedSessionIds !== null) {
        rolledBack = applyPinMutations(lastServerPinnedSessionIds, getInFlightPinMutations())
          .filter((sessionId) => !deletedSessionIdsDuringPinSync.has(sessionId))
      } else {
        const current = [...get().pinnedSessionIds]
        if (pinned) {
          if (replaceSessionId && wasReplacePinned && !wasPinned) {
            const targetIdx = current.indexOf(id)
            if (targetIdx >= 0) {
              current[targetIdx] = replaceSessionId
            } else if (!current.includes(replaceSessionId)) {
              current.splice(Math.min(replacePreviousIndex, current.length), 0, replaceSessionId)
            }
          } else if (!wasPinned) {
            const targetIdx = current.indexOf(id)
            if (targetIdx >= 0) current.splice(targetIdx, 1)
          }
        } else if (wasPinned && !current.includes(id)) {
          current.splice(Math.min(Math.max(previousIndex, 0), current.length), 0, id)
        }
        rolledBack = normalizeProjectKeyList(current)
          .filter((sessionId) => !deletedSessionIdsDuringPinSync.has(sessionId))
      }
      if (getInFlightPinMutations().length === 0) {
        deletedSessionIdsDuringPinSync.clear()
      }
      writeStoredSessionPins(rolledBack)
      set({ pinnedSessionIds: rolledBack })
      throw error
    }
  },

  migratePinnedSession: async (oldSessionId, newSessionId) => {
    if (!oldSessionId || !newSessionId || oldSessionId === newSessionId) return
    if (!get().pinnedSessionIds.includes(oldSessionId)) return
    await get().setSessionPinned(newSessionId, true, { replaceSessionId: oldSessionId })
  },

  fetchSessions: (project?: string) => {
    const key = project ? `project:${project}` : 'sidebar'
    const generation = pinSyncGeneration
    const currentRequestId = get().sessionListRequestId
    const existing = fetchSessionsInFlight.get(key)
    if (
      existing &&
      existing.generation === generation &&
      existing.requestId === currentRequestId
    ) {
      if (existing.mutationEpoch !== sessionListMutationEpoch) {
        existing.trailingRequested = true
      }
      return existing.promise
    }

    const executeOnce = async (requestId: number) => {
      const runtimeSelections = useSessionRuntimeStore.getState().selections
      const shouldRefreshRecentHead = !project
        && get().recentHistory.initialized
        && typeof sessionsApi.listRecentHistory === 'function'
      const capturedRecentGeneration = recentHistoryGeneration
      // A failed refresh must not clear the list or surface a banner. The sidebar
      // polls this endpoint, so painting the failure and clearing it on the next
      // attempt makes the whole pane flicker.
      set({ isLoading: true, sessionListRequestId: requestId })
      try {
      const recentHeadPromise = shouldRefreshRecentHead
        ? Promise.resolve(sessionsApi.listRecentHistory({ limit: RECENT_HISTORY_PAGE_SIZE }))
            .catch(() => null)
        : Promise.resolve(null)
      const [response, recentHead] = await Promise.all([
        sessionsApi.list(buildSessionListParams(project)),
        recentHeadPromise,
      ])
      if (generation !== pinSyncGeneration || requestId !== get().sessionListRequestId) return
      const raw = response.sessions
      const validRecentHead = recentHead && capturedRecentGeneration === recentHistoryGeneration
        ? recentHead
        : null
      const recentHeadRows = validRecentHead?.sessions ?? []
      // Only server rows can acknowledge a cwd notification. During index
      // building, mergeSessionList also visits retained local rows.
      for (const row of [...raw, ...recentHeadRows]) {
        if (pendingSessionWorkDirs.get(row.id) === row.workDir) pendingSessionWorkDirs.delete(row.id)
      }
      const archivedIds = response.archivedSessionIds ? new Set(response.archivedSessionIds) : null
      const serverPinnedIds = response.pinnedSessionIds !== undefined
        ? normalizeProjectKeyList(response.pinnedSessionIds)
        : null
      const indexStatus = response.index ?? null
      const serverRows = recentHeadRows.length > 0 ? [...raw, ...recentHeadRows] : raw
      const currentRuntimesBeforeSync = useSessionRuntimeStore.getState().selections
      useSessionRuntimeStore.getState().syncFromSessions(
        serverRows,
        runtimeSelections,
      )
      let syncedSessions: SessionListItem[] = []
      let pinnedToCache: string[] | null = null
      set((state) => {
        if (generation !== pinSyncGeneration || requestId !== state.sessionListRequestId) return state
        const openSessionIds = getOpenSessionIds()
        const projectSessionIds = getProjectHistorySessionIds(state.projectHistory)
        const activePinMutations = pruneObservedPinMutations(requestId)
        const syncingPinnedIds = new Set(
          activePinMutations
            .filter((entry) => entry.pinned)
            .map((entry) => entry.sessionId),
        )
        let nextPinnedSessionIds = state.pinnedSessionIds
        if (serverPinnedIds !== null) {
          const hasUnobservedSettledMutation = activePinMutations.some(
            (entry) => entry.settledAfterRequestId !== null && requestId <= entry.settledAfterRequestId,
          )
          hasServerPinnedSync = true
          if (hasUnobservedSettledMutation && lastServerPinnedSessionIds !== null) {
            // Keep the strictly newer `PATCH /pin` server snapshot (including
            // concurrent pins from other clients) instead of downgrading to a
            // stale `fetchSessions` response.
            nextPinnedSessionIds = applyPinMutations(lastServerPinnedSessionIds, getInFlightPinMutations())
          } else {
            lastServerPinnedSessionIds = serverPinnedIds
            nextPinnedSessionIds = applyPinMutations(serverPinnedIds, activePinMutations)
          }
          if (!sameStringList(nextPinnedSessionIds, state.pinnedSessionIds)) {
            pinnedToCache = nextPinnedSessionIds
          }
        }
        const nextPinnedSet = new Set(nextPinnedSessionIds)
        const boundaryExcludedIds = new Set([
          ...(serverPinnedIds ?? nextPinnedSessionIds),
          ...(response.liveSessionIds ?? []),
        ])
        let nextRecentHistory = state.recentHistory
        let appliedRecentHeadRows: SessionListItem[] = []
        if (
          validRecentHead
          && state.recentHistory.initialized
          && capturedRecentGeneration === recentHistoryGeneration
        ) {
          const excluded = state.recentHistory.excludedSessionIds ?? new Set<string>()
          appliedRecentHeadRows = validRecentHead.sessions.filter((session) => (
            !excluded.has(session.id) && !(archivedIds && archivedIds.has(session.id))
          ))
          const headIds = appliedRecentHeadRows.map((session) => session.id)
          const survivingExistingIds = [...state.recentHistory.sessionIds].filter(
            (id) => !(archivedIds && archivedIds.has(id)),
          )
          nextRecentHistory = state.recentHistory.loadedPages <= 1 && !state.recentHistory.isLoading
            ? {
                ...state.recentHistory,
                sessionIds: new Set(headIds),
                nextCursor: validRecentHead.nextCursor,
                hasMore: validRecentHead.nextCursor !== null,
              }
            : {
                ...state.recentHistory,
                sessionIds: new Set([...survivingExistingIds, ...headIds]),
              }
        }
        const recentHistoryIds = nextRecentHistory.sessionIds
        const sessionsWithArchive = state.sessions.map((session) => (
          archivedIds && Boolean(session.archived) !== archivedIds.has(session.id)
            ? { ...session, archived: archivedIds.has(session.id) }
            : session
        ))
        const serverIncoming = preserveUnobservedRuntimeSelections(
          appliedRecentHeadRows.length > 0
            ? [...raw, ...appliedRecentHeadRows]
            : raw,
          runtimeSelections,
          currentRuntimesBeforeSync,
        )
        const serverIncomingIds = new Set(serverIncoming.map((session) => session.id))
        const historicalSessionIds = new Set([
          ...[...state.historicalSessionIds].filter((id) => openSessionIds.has(id)),
          // Sessions created or opened while inside the preview window can age
          // past the per-project cap while their tab stays open; retain them
          // until the tab closes just like explicitly opened history.
          ...sessionsWithArchive
            .filter((session) => openSessionIds.has(session.id) && !serverIncomingIds.has(session.id))
            .map((session) => session.id),
        ])
        // Only explicitly opened history needs metadata outside the recent
        // page. Closing its tab releases it even while the index is building,
        // unless it is still loaded in project/recent history or pinned (non-archived).
        const retainedSessions = sessionsWithArchive.filter((session) => (
          !state.historicalSessionIds.has(session.id)
          || historicalSessionIds.has(session.id)
          || projectSessionIds.has(session.id)
          || recentHistoryIds.has(session.id)
          || (nextPinnedSet.has(session.id) && !session.archived)
        ))
        const incomingSessions = reconcilePendingCreatedSessions(serverIncoming, retainedSessions)
        const incomingIds = new Set(incomingSessions.map((session) => session.id))
        const retainedHistory = retainedSessions.filter((session) => (
          (
            historicalSessionIds.has(session.id)
            || projectSessionIds.has(session.id)
            || recentHistoryIds.has(session.id)
            || (syncingPinnedIds.has(session.id) && nextPinnedSet.has(session.id) && !session.archived)
          ) && !incomingIds.has(session.id)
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
          pinnedSessionIds: nextPinnedSessionIds,
          historicalSessionIds,
          recentHistory: nextRecentHistory,
          locallyCreatedEmptySessionIds: nonEmptyIds.length > 0
            ? removeIdsFromSet(state.locallyCreatedEmptySessionIds, nonEmptyIds)
            : state.locallyCreatedEmptySessionIds,
          recentSessionIds: new Set([
            ...(shouldRetainRenderedSessions(indexStatus) ? state.recentSessionIds : []),
            ...raw.map((session) => session.id),
          ]),
          recentProjectBoundaries: shouldRetainRenderedSessions(indexStatus)
            ? {}
            : buildRecentProjectBoundaries(raw, SIDEBAR_PROJECT_SESSION_PREVIEW_LIMIT, boundaryExcludedIds),
          projectSessionTotals: response.projects
            ? Object.fromEntries(response.projects.map((project) => [project.projectRoot, project.total]))
            : {},
          projectArchivedTotals: response.projects
            ? Object.fromEntries(response.projects.map((project) => [project.projectRoot, project.archivedTotal ?? 0]))
            : {},
          indexStatus,
          isLoading: indexStatus?.state === 'building' && sessions.length === 0,
          consecutiveRefreshFailures: 0,
          lastRefreshErrorCode: null,
        }
      })
      if (pinnedToCache !== null) {
        writeStoredSessionPins(pinnedToCache)
      }
      syncOpenSessionTabTitles(syncedSessions)
    } catch (err) {
      if (generation !== pinSyncGeneration || requestId !== get().sessionListRequestId) return
      console.error('[session-list] refresh failed', err)
      const errorCode = extractSessionListErrorCode(err)
      set((state) => ({
        isLoading: false,
        consecutiveRefreshFailures: state.consecutiveRefreshFailures + 1,
        lastRefreshErrorCode: errorCode,
      }))
    }
    }

    const entry = {
      key,
      project,
      generation,
      requestId: 0,
      mutationEpoch: sessionListMutationEpoch,
      trailingRequested: false,
      promise: Promise.resolve(),
    }
    entry.promise = (async () => {
      try {
        let shouldRun = true
        while (shouldRun) {
          if (generation !== pinSyncGeneration) break
          const requestId = ++fetchSessionsRequestId
          entry.requestId = requestId
          entry.mutationEpoch = sessionListMutationEpoch
          entry.trailingRequested = false
          await executeOnce(requestId)
          shouldRun =
            entry.trailingRequested &&
            generation === pinSyncGeneration &&
            fetchSessionsInFlight.get(key) === entry
        }
      } finally {
        if (fetchSessionsInFlight.get(key) === entry) {
          fetchSessionsInFlight.delete(key)
        }
      }
    })()
    fetchSessionsInFlight.set(key, entry)
    return entry.promise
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
    const runtimeSelections = useSessionRuntimeStore.getState().selections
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
      const reconciled = reconcileSessionSnapshots(
        response.sessions.filter((session) => !request.excludedSessionIds.has(session.id)),
        get().sessions,
      )
      const currentRuntimesBeforeSync = useSessionRuntimeStore.getState().selections
      const confirmedRows = reconciled.filter((session) => isRuntimeSelectionConfirmed(currentRuntimesBeforeSync[session.id]))
      if (confirmedRows.length > 0) {
        useSessionRuntimeStore.getState().syncFromSessions(confirmedRows, runtimeSelections)
      }
      const incoming = preserveUnobservedRuntimeSelections(
        reconciled,
        runtimeSelections,
        currentRuntimesBeforeSync,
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
      const pinnedIds = new Set(state.pinnedSessionIds)
      return {
        projectHistory,
        historicalSessionIds,
        sessions: state.sessions.filter((session) => (
          !history.sessionIds.has(session.id) || state.recentSessionIds.has(session.id) ||
          state.recentHistory.sessionIds.has(session.id) ||
          remainingProjectIds.has(session.id) || historicalSessionIds.has(session.id) ||
          pinnedIds.has(session.id) || pendingCreatedSessionIds.has(session.id)
        )),
      }
    })
  },

  loadMoreRecentSessions: async () => {
    if (typeof sessionsApi.listRecentHistory !== 'function') return
    const previous = get().recentHistory
    if (previous.isLoading || (previous.initialized && !previous.hasMore)) return
    const requestId = ++recentHistoryRequestId
    const generation = recentHistoryGeneration
    const controller = new AbortController()
    const request = { controller, requestId, excludedSessionIds: new Set(previous.excludedSessionIds) }
    activeRecentHistoryRequest = request
    set((state) => ({
      recentHistory: {
        ...state.recentHistory,
        isLoading: true,
        error: null,
        requestId,
      },
    }))
    const isCurrent = () => !controller.signal.aborted
      && generation === recentHistoryGeneration
      && get().recentHistory.requestId === requestId
    const cursor = previous.nextCursor
    const initialResumeBoundary = !cursor && previous.sessionIds.size > 0
      ? recentHistoryResumeBoundary(get())
      : null
    let resumedFromBoundary = initialResumeBoundary !== null
    let restartedFromFirstPage = false
    const runtimeSelections = useSessionRuntimeStore.getState().selections
    try {
      let response: ProjectSessionHistoryResponse
      try {
        response = await sessionsApi.listRecentHistory(
          cursor
            ? { limit: RECENT_HISTORY_PAGE_SIZE, cursor }
            : {
                limit: RECENT_HISTORY_PAGE_SIZE,
                ...(initialResumeBoundary ?? {}),
              },
          { signal: controller.signal },
        )
      } catch (error) {
        if (!isCurrent()) return
        if (!cursor || !(error instanceof ApiError) || error.status !== 409) throw error
        // Snapshot cursors can expire. Resume from the oldest loaded global
        // row so the user immediately advances to the next page on a single click,
        // and preserve `initialized` if rows are already loaded so a subsequent
        // failure still allows head refreshes and Retry continues from the tail.
        restartedFromFirstPage = true
        const resumeBoundary = recentHistoryResumeBoundary(get())
        resumedFromBoundary = resumeBoundary !== null
        set((state) => ({
          recentHistory: {
            ...state.recentHistory,
            nextCursor: null,
            initialized: state.recentHistory.sessionIds.size > 0,
            hasMore: true,
          },
        }))
        response = await sessionsApi.listRecentHistory(
          {
            limit: RECENT_HISTORY_PAGE_SIZE,
            ...(resumeBoundary ?? {}),
          },
          { signal: controller.signal },
        )
      }
      if (!isCurrent()) return
      const reconciled = reconcileSessionSnapshots(
        response.sessions.filter((session) => !request.excludedSessionIds.has(session.id)),
        get().sessions,
      )
      const currentRuntimesBeforeSync = useSessionRuntimeStore.getState().selections
      const confirmedRows = reconciled.filter((session) => isRuntimeSelectionConfirmed(currentRuntimesBeforeSync[session.id]))
      if (confirmedRows.length > 0) {
        useSessionRuntimeStore.getState().syncFromSessions(confirmedRows, runtimeSelections)
      }
      const incoming = preserveUnobservedRuntimeSelections(
        reconciled,
        runtimeSelections,
        currentRuntimesBeforeSync,
      )
      set((state) => {
        const history = state.recentHistory
        if (history.requestId !== requestId || generation !== recentHistoryGeneration) return state
        const nonEmptyIds = incoming.filter((session) => session.messageCount > 0).map((session) => session.id)
        const nextLoadedPages = restartedFromFirstPage && !resumedFromBoundary
          ? Math.max(1, history.loadedPages)
          : history.loadedPages + 1
        return {
          sessions: mergeSessionList([...incoming, ...state.sessions], state.sessions),
          locallyCreatedEmptySessionIds: nonEmptyIds.length > 0
            ? removeIdsFromSet(state.locallyCreatedEmptySessionIds, nonEmptyIds)
            : state.locallyCreatedEmptySessionIds,
          recentHistory: {
            ...history,
            sessionIds: new Set([...history.sessionIds, ...incoming.map((session) => session.id)]),
            nextCursor: response.nextCursor,
            hasMore: response.nextCursor !== null,
            initialized: true,
            loadedPages: nextLoadedPages,
            isLoading: false,
            error: null,
          },
        }
      })
      syncOpenSessionTabTitles(incoming)
    } catch (error) {
      if (!isCurrent()) return
      set((state) => ({
        recentHistory: {
          ...state.recentHistory,
          isLoading: false,
          error: error instanceof Error ? error.message : String(error),
        },
      }))
    } finally {
      if (activeRecentHistoryRequest === request) activeRecentHistoryRequest = null
    }
  },

  releaseRecentHistory: () => {
    recentHistoryGeneration += 1
    activeRecentHistoryRequest?.controller.abort()
    activeRecentHistoryRequest = null
    set((state) => {
      const history = state.recentHistory
      if (!history.initialized && !history.isLoading && history.sessionIds.size === 0 && !history.error) {
        return state
      }
      const openSessionIds = getOpenSessionIds()
      const historicalSessionIds = new Set([
        ...state.historicalSessionIds,
        ...[...history.sessionIds].filter((id) => openSessionIds.has(id)),
      ])
      const projectIds = getProjectHistorySessionIds(state.projectHistory)
      const pinnedIds = new Set(state.pinnedSessionIds)
      return {
        recentHistory: createEmptyRecentHistoryState(),
        historicalSessionIds,
        sessions: state.sessions.filter((session) => (
          !history.sessionIds.has(session.id) || state.recentSessionIds.has(session.id) ||
          projectIds.has(session.id) || historicalSessionIds.has(session.id) ||
          pinnedIds.has(session.id) || pendingCreatedSessionIds.has(session.id)
        )),
      }
    })
  },

  hydrateHistoricalSessions: (snapshots, runtimeSelections) => {
    if (snapshots.length === 0) return []
    const reconciled = reconcileSessionSnapshots(snapshots, get().sessions)
    const currentRuntimesBeforeSync = useSessionRuntimeStore.getState().selections
    const selected = reconciled.map((session) => {
      const current = currentRuntimesBeforeSync[session.id]
      if (!current || !isRuntimeSelectionConfirmed(current)) return session
      if (runtimeSelections && runtimeSelections[session.id] === current) return session
      return applyRuntimeSelectionToSession(session, current)
    })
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

    sessionListMutationEpoch += 1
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

    sessionListMutationEpoch += 1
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
    removePinMutationsForSessions([id])
    fetchSessionsInFlight.clear()
    let nextPinnedToCache: string[] | null = null
    set((s) => {
      const nextPinned = s.pinnedSessionIds.filter((pinnedId) => pinnedId !== id)
      if (nextPinned.length !== s.pinnedSessionIds.length) nextPinnedToCache = nextPinned
      return {
        sessions: s.sessions.filter((session) => session.id !== id),
        historicalSessionIds: removeIdsFromSet(s.historicalSessionIds, [id]),
        recentSessionIds: removeIdsFromSet(s.recentSessionIds, [id]),
        pinnedSessionIds: nextPinned,
        projectHistory: removeProjectHistorySessionIds(s.projectHistory, [id]),
        recentHistory: removeRecentHistorySessionIds(s.recentHistory, [id]),
        activeSessionId: s.activeSessionId === id ? null : s.activeSessionId,
        selectedSessionIds: removeIdsFromSet(s.selectedSessionIds, [id]),
        sessionListRequestId: ++fetchSessionsRequestId,
        isLoading: false,
      }
    })
    if (nextPinnedToCache !== null) writeStoredSessionPins(nextPinnedToCache)
  },

  deleteSessions: async (ids: string[]) => {
    const sessionIds = [...new Set(ids)].filter(Boolean)
    const result = await sessionsApi.batchDelete(sessionIds)
    await releaseDeletedSessions(result.successes)
    removePinMutationsForSessions(result.successes)
    if (result.successes.length > 0) fetchSessionsInFlight.clear()
    const removedSet = new Set(result.successes)
    let nextPinnedToCache: string[] | null = null
    set((s) => {
      const nextPinned = removedSet.size > 0
        ? s.pinnedSessionIds.filter((pinnedId) => !removedSet.has(pinnedId))
        : s.pinnedSessionIds
      if (nextPinned.length !== s.pinnedSessionIds.length) nextPinnedToCache = nextPinned
      return {
        sessions: s.sessions.filter((session) => !result.successes.includes(session.id)),
        historicalSessionIds: removeIdsFromSet(s.historicalSessionIds, result.successes),
        recentSessionIds: removeIdsFromSet(s.recentSessionIds, result.successes),
        pinnedSessionIds: nextPinned,
        projectHistory: removeProjectHistorySessionIds(s.projectHistory, result.successes),
        recentHistory: removeRecentHistorySessionIds(s.recentHistory, result.successes),
        activeSessionId: s.activeSessionId && result.successes.includes(s.activeSessionId)
          ? null
          : s.activeSessionId,
        selectedSessionIds: removeIdsFromSet(s.selectedSessionIds, result.successes),
        ...(result.successes.length > 0
          ? { sessionListRequestId: ++fetchSessionsRequestId, isLoading: false }
          : {}),
      }
    })
    if (nextPinnedToCache !== null) writeStoredSessionPins(nextPinnedToCache)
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
      if (activeRecentHistoryRequest) {
        for (const id of successes) activeRecentHistoryRequest.excludedSessionIds.delete(id)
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
      recentHistory: archived
        ? removeRecentHistorySessionIds(state.recentHistory, successes)
        : {
            ...state.recentHistory,
            sessionIds: state.recentHistory.initialized && restoredSessions.length > 0
              ? new Set([...state.recentHistory.sessionIds, ...restoredSessions.map((session) => session.id)])
              : state.recentHistory.sessionIds,
            excludedSessionIds: removeIdsFromSet(state.recentHistory.excludedSessionIds ?? new Set(), successes),
          },
      // A response begun before this mutation may still contain the old flag.
      sessionListRequestId: ++fetchSessionsRequestId,
      isLoading: false,
    }))
    fetchSessionsInFlight.clear()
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

  updateSessionRuntime: (id, selection) => {
    set((s) => {
      let changed = false
      const sessions = s.sessions.map((session) => {
        if (session.id !== id) return session
        const next = applyRuntimeSelectionToSession(session, selection)
        if (next !== session) changed = true
        return next
      })
      return changed ? { sessions } : s
    })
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

function recentHistoryResumeBoundary(
  state: Pick<SessionStore, 'sessions' | 'recentHistory'>,
): RecentProjectBoundary | null {
  const loadedIds = state.recentHistory.sessionIds
  if (loadedIds.size === 0) return null
  const loaded: Array<{ id: string; modifiedAt: string; timestamp: number }> = []
  for (const session of state.sessions) {
    if (!loadedIds.has(session.id) || session.archived) continue
    const timestamp = Date.parse(session.modifiedAt)
    if (!Number.isFinite(timestamp)) continue
    loaded.push({ id: session.id, modifiedAt: session.modifiedAt, timestamp })
  }
  if (loaded.length === 0) return null
  loaded.sort((a, b) => b.timestamp - a.timestamp || a.id.localeCompare(b.id))
  const oldest = loaded[loaded.length - 1]!
  return { beforeModifiedAt: oldest.modifiedAt, beforeId: oldest.id }
}

function buildRecentProjectBoundaries(
  sessions: SessionListItem[],
  perProjectLimit = SIDEBAR_PROJECT_SESSION_PREVIEW_LIMIT,
  excludedSessionIds: ReadonlySet<string> = new Set(),
): Record<string, RecentProjectBoundary> {
  // Sidebar previews hydrate up to `perProjectLimit` regular rows per project
  // separately from pinned and live always-included rows. Exclude those extra
  // rows before anchoring the history cursor so an older pinned or running row
  // never skips intermediate history when fewer than `perProjectLimit` regular
  // rows hydrate, and pinning/running the newest rows never forces skipped rows.
  const grouped = new Map<string, Array<{ id: string; modifiedAt: string; timestamp: number }>>()
  for (const session of sessions) {
    if (excludedSessionIds.has(session.id)) continue
    const root = session.projectRoot || session.workDir || session.projectPath
    const timestamp = Date.parse(session.modifiedAt)
    if (!root || !Number.isFinite(timestamp)) continue
    const items = grouped.get(root)
    const entry = { id: session.id, modifiedAt: session.modifiedAt, timestamp }
    if (items) items.push(entry)
    else grouped.set(root, [entry])
  }

  const boundaries: Record<string, RecentProjectBoundary> = {}
  for (const [root, items] of grouped) {
    items.sort((a, b) => b.timestamp - a.timestamp || a.id.localeCompare(b.id))
    const tail = items[Math.min(items.length, perProjectLimit) - 1]
    if (tail) {
      boundaries[root] = { beforeModifiedAt: tail.modifiedAt, beforeId: tail.id }
    }
  }
  return boundaries
}

function isSessionOlderThanBoundary(
  session: SessionListItem,
  boundary: RecentProjectBoundary,
): boolean {
  const boundaryTime = Date.parse(boundary.beforeModifiedAt)
  const sessionTime = Date.parse(session.modifiedAt)
  if (!Number.isFinite(boundaryTime) || !Number.isFinite(sessionTime)) return false
  return session.id !== boundary.beforeId && (
    sessionTime < boundaryTime
    || (sessionTime === boundaryTime && session.id.localeCompare(boundary.beforeId) > 0)
  )
}

async function releaseDeletedSessions(ids: string[]): Promise<void> {
  if (!ids.length) return
  // chatStore uses sessionStore to update titles during live turns.
  const [{ useChatStore }, { useTeamPlanStore }, { useTeamStore }] = await Promise.all([
    import('./chatStore'),
    import('./teamPlanStore'),
    import('./teamStore'),
  ])
  for (const id of ids) {
    useChatStore.getState().markSessionCompletionRead(id)
    useSessionStore.getState().clearLocallyCreatedEmptySession(id)
    useTeamPlanStore.getState().clearSession?.(id)
    useTeamStore.getState().clearSessionState?.(id, { closeCompanionTabs: true })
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
  if (activeRecentHistoryRequest) {
    for (const id of ids) activeRecentHistoryRequest.excludedSessionIds.add(id)
  }
}

function removeRecentHistorySessionIds(
  recentHistory: RecentHistoryState,
  ids: string[],
): RecentHistoryState {
  if (ids.length === 0) return recentHistory
  if (
    !recentHistory.initialized &&
    !recentHistory.isLoading &&
    recentHistory.sessionIds.size === 0 &&
    (recentHistory.excludedSessionIds?.size ?? 0) === 0
  ) {
    return recentHistory
  }
  return {
    ...recentHistory,
    sessionIds: removeIdsFromSet(recentHistory.sessionIds, ids),
    excludedSessionIds: new Set([...(recentHistory.excludedSessionIds ?? []), ...ids]),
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

function applyRuntimeSelectionToSession(
  session: SessionListItem,
  selection: RuntimeSelection,
): SessionListItem {
  const nextEffort = selection.effortLevel
  const nextFastMode = selection.openAIFastMode
  if (
    session.runtimeProviderId === selection.providerId &&
    session.runtimeModelId === selection.modelId &&
    session.effortLevel === nextEffort &&
    session.openAIFastMode === nextFastMode
  ) {
    return session
  }
  const { effortLevel: _prevEffort, openAIFastMode: _prevFastMode, ...rest } = session
  return {
    ...rest,
    runtimeProviderId: selection.providerId,
    runtimeModelId: selection.modelId,
    ...(nextEffort !== undefined ? { effortLevel: nextEffort } : {}),
    ...(nextFastMode !== undefined ? { openAIFastMode: nextFastMode } : {}),
  }
}

function preserveUnobservedRuntimeSelections(
  rows: SessionListItem[],
  startedWith: Record<string, RuntimeSelection>,
  currentSelections: Record<string, RuntimeSelection>,
): SessionListItem[] {
  let changed = false
  const next = rows.map((row) => {
    const current = currentSelections[row.id]
    if (!current) return row
    if (startedWith[row.id] === current && !isRuntimeSelectionPending(current)) {
      return row
    }
    const patched = applyRuntimeSelectionToSession(row, current)
    if (patched !== row) changed = true
    return patched
  })
  return changed ? next : rows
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
