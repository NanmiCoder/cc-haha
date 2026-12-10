import { create } from 'zustand'
import { sessionsApi, type SessionGitPrStatus } from '@/api/sessions'
import { normalizeGitPrWorkDirKey } from '@/lib/gitPrStatusPresentation'

const MAX_BATCH_IDS = 50

type GitPrStatusStoreState = {
  statusesBySessionId: Record<string, SessionGitPrStatus>
  refreshingSessionIds: Record<string, boolean>
  fetchStatuses: (
    sessionIds: readonly string[],
    options?: { force?: boolean; signal?: AbortSignal },
  ) => Promise<void>
  clearStatuses: () => void
}

let requestSequence = 0
let resetEpoch = 0

function normalizeSessionIds(sessionIds: readonly string[]): string[] {
  const unique: string[] = []
  const seen = new Set<string>()
  for (const id of sessionIds) {
    const trimmed = id.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    unique.push(trimmed)
  }
  return unique
}

export const useGitPrStatusStore = create<GitPrStatusStoreState>((set) => ({
  statusesBySessionId: {},
  refreshingSessionIds: {},

  async fetchStatuses(sessionIds, options) {
    if (typeof sessionsApi.getGitPrStatuses !== 'function') return
    const ids = normalizeSessionIds(sessionIds)
    if (ids.length === 0) return

    const reqId = ++requestSequence
    const epochAtStart = resetEpoch
    if (options?.force) {
      set((state) => {
        const nextRefreshing = { ...state.refreshingSessionIds }
        for (const id of ids) nextRefreshing[id] = true
        return { refreshingSessionIds: nextRefreshing }
      })
    }

    try {
      // Chunk large visible session lists (e.g., Task View or multiple expanded projects)
      // to respect the server's per-request batch limit without dropping rows 51+.
      for (let offset = 0; offset < ids.length; offset += MAX_BATCH_IDS) {
        if (options?.signal?.aborted || epochAtStart !== resetEpoch) return
        const chunk = ids.slice(offset, offset + MAX_BATCH_IDS)
        const response = await sessionsApi.getGitPrStatuses(chunk, options)
        if (options?.signal?.aborted || epochAtStart !== resetEpoch) return
        if (!response || typeof response.statuses !== 'object' || response.statuses === null) {
          continue
        }
        // Merging per-session by updatedAt keeps newer statuses even when a single-session
        // force refresh overlaps a sidebar batch, and propagates fresher live checkout
        // snapshots to sibling sessions cached for the same workDir.
        set((state) => {
          const nextStatuses = { ...state.statusesBySessionId }
          let changed = false
          const fresherByWorkDir = new Map<string, SessionGitPrStatus>()
          for (const id of chunk) {
            const incoming = response.statuses[id]
            if (!incoming) continue
            const existing = nextStatuses[id]
            if (existing && existing.updatedAt > incoming.updatedAt && reqId < requestSequence) {
              continue
            }
            nextStatuses[id] = incoming
            changed = true
            if (incoming.headSha !== null) {
              const workDirKey = normalizeGitPrWorkDirKey(incoming.workDir)
              if (workDirKey) {
                const currentBest = fresherByWorkDir.get(workDirKey)
                if (!currentBest || incoming.updatedAt >= currentBest.updatedAt) {
                  fresherByWorkDir.set(workDirKey, incoming)
                }
              }
            }
          }
          if (fresherByWorkDir.size > 0) {
            for (const [sessionId, existing] of Object.entries(nextStatuses)) {
              // Skip planned unmaterialized worktrees (headSha === null) so they keep their own branch view.
              if (existing.headSha === null) continue
              const workDirKey = normalizeGitPrWorkDirKey(existing.workDir)
              const fresher = workDirKey ? fresherByWorkDir.get(workDirKey) : undefined
              if (!fresher || existing.updatedAt >= fresher.updatedAt) continue
              nextStatuses[sessionId] = { ...fresher, sessionId }
              changed = true
            }
          }
          return changed ? { statusesBySessionId: nextStatuses } : state
        })
      }
    } catch {
      // Git/PR status is best-effort operational context; keep last known statuses on transient failures.
    } finally {
      if (options?.force && epochAtStart === resetEpoch) {
        set((state) => {
          const nextRefreshing = { ...state.refreshingSessionIds }
          let changed = false
          for (const id of ids) {
            if (nextRefreshing[id]) {
              delete nextRefreshing[id]
              changed = true
            }
          }
          return changed ? { refreshingSessionIds: nextRefreshing } : state
        })
      }
    }
  },

  clearStatuses() {
    resetEpoch += 1
    set({ statusesBySessionId: {}, refreshingSessionIds: {} })
  },
}))
