import { create } from 'zustand'
import {
  sessionsApi,
  type WorkspaceReadFileResult,
  type WorkspaceStatusResult,
  type WorkspaceTreeResult,
} from '../api/sessions'
import { forgetDocumentBlobs } from '../lib/workspace/documentBlobCache'

/**
 * Layer 2 of the workspace: content data.
 *
 * It knows nothing about panels, docks or which tab is active — those belong to
 * `workspaceStore`. Keeping them apart is what lets a file stay loaded while
 * its panel is hidden, and lets a tab be closed without cancelling an unrelated
 * read.
 *
 * Everything is keyed by `sessionId::path` rather than by tab id, because the
 * same file opened from two entry points is one piece of content.
 */

export type WorkspaceFileState = WorkspaceReadFileResult['state'] | 'loading'

export type WorkspaceFileEntry = {
  path: string
  /** Server-validated identity used by watch events; the cache keeps its request path. */
  watchPath?: string
  state: WorkspaceFileState
  content?: string
  dataUrl?: string
  mimeType?: string
  previewType?: NonNullable<WorkspaceReadFileResult['previewType']>
  /**
   * Document/media types only. A viewer fetches or streams again when this
   * changes, and only then — a watcher reload that finds the same version costs
   * no download.
   */
  version?: string
  /** Video/audio only: short-lived single-file grant for HTTP byte-range streaming. */
  mediaToken?: string
  language?: string
  size?: number
  truncated?: boolean
  error?: string
  /** Set when a refresh failed while a good payload is still on screen. */
  refreshError?: string | null
}

export type WorkspaceTreeView = {
  filter: string
  mode: 'all' | 'changed'
  scrollTop: number
  open: boolean
}

export const EMPTY_WORKSPACE_TREE_VIEW: WorkspaceTreeView = { filter: '', mode: 'all', scrollTop: 0, open: true }
export type WorkspaceFileView = {
  scrollTop: number
  scrollLeft: number
  revealNonce?: number
  /**
   * Zoom of a rendered document or image, as a scale factor. In memory only,
   * like the scroll position it travels with, so it needs no persisted-shape
   * migration; `undefined` means "the viewer's default".
   */
  zoom?: number
  /**
   * The worksheet a workbook was left on, by name. In memory only, for the same reason;
   * `undefined` means the first one.
   */
  sheet?: string
}

type WorkspaceContentStore = {
  filesByKey: Record<string, WorkspaceFileEntry | undefined>
  treeByKey: Record<string, WorkspaceTreeResult | undefined>
  /** Accepted watch refreshes, in memory only; searches may have no cached parent tree. */
  watchRevisionBySession: Record<string, number | undefined>
  treeLoadingByKey: Record<string, boolean | undefined>
  expandedBySession: Record<string, string[] | undefined>
  statusBySession: Record<string, WorkspaceStatusResult | undefined>
  treeViewBySession: Record<string, WorkspaceTreeView | undefined>
  fileViewByKey: Record<string, WorkspaceFileView | undefined>
  setTreeView: (sessionId: string, patch: Partial<WorkspaceTreeView>) => void
  setFileView: (sessionId: string, path: string, view: WorkspaceFileView) => void
  /** Remember the zoom a viewer settled on; `undefined` returns to the viewer's default. */
  setFileZoom: (sessionId: string, path: string, zoom: number | undefined) => void
  /** Remember the worksheet a workbook was left on, by name. */
  setFileSheet: (sessionId: string, path: string, sheet: string) => void

  getFile: (sessionId: string, path: string) => WorkspaceFileEntry | undefined
  getTree: (sessionId: string, path: string) => WorkspaceTreeResult | undefined
  isTreeLoading: (sessionId: string, path: string) => boolean
  isExpanded: (sessionId: string, path: string) => boolean

  loadStatus: (sessionId: string, options?: { force?: boolean; signal?: AbortSignal }) => Promise<void>
  loadFile: (sessionId: string, path: string, options?: { force?: boolean; signal?: AbortSignal }) => Promise<void>
  loadTree: (sessionId: string, path?: string, options?: { force?: boolean; signal?: AbortSignal }) => Promise<void>
  toggleDirectory: (sessionId: string, path: string) => Promise<void>
  /** Drop caches for paths a watcher reported as changed, keeping tree shape. */
  invalidatePaths: (sessionId: string, paths: string[]) => void
  refreshWatchedPaths: (sessionId: string, paths: string[], directories: string[], signal: AbortSignal) => Promise<void>
  forgetFile: (sessionId: string, path: string) => void
  clearSession: (sessionId: string) => void
}

/** The identity of a file's content and view state: one entry however it was opened. */
export function workspaceFileKey(sessionId: string, path: string) {
  return `${sessionId}::${path}`
}

const key = workspaceFileKey

type ContentRequest = {
  promise: Promise<void>
  complete: () => void
  signal?: AbortSignal
}

const fileRequests = new Map<string, ContentRequest>()
const treeRequests = new Map<string, ContentRequest>()
const statusLoads = new Map<string, ContentRequest>()
/** Sessions whose status probe has been attempted, successfully or not. */
const statusRequests = new Set<string>()

function nextRequest(store: Map<string, ContentRequest>, id: string, signal?: AbortSignal) {
  let complete!: () => void
  const promise = new Promise<void>((resolve) => { complete = resolve })
  const request = { promise, complete, signal }
  store.set(id, request)
  return request
}

function isCurrent(store: Map<string, ContentRequest>, id: string, request: ContentRequest) {
  return store.get(id) === request
}

function finishRequest(store: Map<string, ContentRequest>, id: string, request: ContentRequest) {
  // Object identity stays unique after deletion, including a close/reopen race.
  if (isCurrent(store, id, request)) store.delete(id)
  request.complete()
}

function invalidate(store: Map<string, ContentRequest>, id: string) {
  store.delete(id)
}

function dropSessionKeys<T>(record: Record<string, T>, sessionId: string) {
  const prefix = `${sessionId}::`
  return Object.fromEntries(
    Object.entries(record).filter(([entryKey]) => !entryKey.startsWith(prefix)),
  ) as Record<string, T>
}

export const useWorkspaceContentStore = create<WorkspaceContentStore>((set, get) => ({
  filesByKey: {},
  treeByKey: {},
  watchRevisionBySession: {},
  treeLoadingByKey: {},
  expandedBySession: {},
  statusBySession: {},
  treeViewBySession: {},
  fileViewByKey: {},

  setTreeView: (sessionId, patch) => set((state) => ({
    treeViewBySession: {
      ...state.treeViewBySession,
      [sessionId]: { ...EMPTY_WORKSPACE_TREE_VIEW, ...state.treeViewBySession[sessionId], ...patch },
    },
  })),
  // Merged, not replaced: the scroll handlers write only the scroll fields, and a
  // replace there would silently reset the zoom the viewer stored beside them.
  setFileView: (sessionId, path, view) => set((state) => ({
    fileViewByKey: {
      ...state.fileViewByKey,
      [key(sessionId, path)]: { ...state.fileViewByKey[key(sessionId, path)], ...view },
    },
  })),
  setFileZoom: (sessionId, path, zoom) => set((state) => {
    const existing = state.fileViewByKey[key(sessionId, path)]
    // Nothing to say about a file that has no view state and is being reset to
    // the default: do not create an entry only to hold `undefined`.
    if (!existing && zoom === undefined) return state
    return {
      fileViewByKey: {
        ...state.fileViewByKey,
        [key(sessionId, path)]: { scrollTop: 0, scrollLeft: 0, ...existing, zoom },
      },
    }
  }),
  setFileSheet: (sessionId, path, sheet) => set((state) => ({
    fileViewByKey: {
      ...state.fileViewByKey,
      [key(sessionId, path)]: { scrollTop: 0, scrollLeft: 0, ...state.fileViewByKey[key(sessionId, path)], sheet },
    },
  })),

  getFile: (sessionId, path) => get().filesByKey[key(sessionId, path)],
  getTree: (sessionId, path) => get().treeByKey[key(sessionId, path)],
  isTreeLoading: (sessionId, path) => get().treeLoadingByKey[key(sessionId, path)] === true,
  isExpanded: (sessionId, path) => (get().expandedBySession[sessionId] ?? []).includes(path),

  loadStatus: async (sessionId, options) => {
    if (options?.signal?.aborted) return
    if (get().statusBySession[sessionId] && !options?.force) return
    // Guard the *request*, not just the result: a probe that fails caches
    // nothing, so without this every remount of the file tab fires another one.
    if (statusRequests.has(sessionId) && !options?.force) return
    statusRequests.add(sessionId)
    const request = nextRequest(statusLoads, sessionId, options?.signal)
    try {
      // File reading, launcher hints, and breadcrumbs only need lightweight
      // metadata (`workDir`, `repoName`, `branch`, `isGitRepo`), never a full
      // `git status` + untracked file scan.
      const fetchMeta = sessionsApi.getWorkspaceMeta
      if (typeof fetchMeta !== 'function') return
      const result = await fetchMeta(sessionId, options?.signal)
      if (options?.signal?.aborted || !isCurrent(statusLoads, sessionId, request)) return
      set((state) => ({ statusBySession: { ...state.statusBySession, [sessionId]: result } }))
    } catch {
      // The launcher only needs this to explain why review is unavailable; a
      // failed probe leaves the entry enabled rather than blaming the folder.
    } finally {
      finishRequest(statusLoads, sessionId, request)
    }
  },

  loadFile: async (sessionId, path, options) => {
    if (options?.signal?.aborted) return
    const entryKey = key(sessionId, path)
    const pending = fileRequests.get(entryKey)
    if (pending && !pending.signal?.aborted && !options?.force) return pending.promise
    const existing = get().filesByKey[entryKey]
    if (existing && existing.state !== 'loading' && !options?.force) return

    const request = nextRequest(fileRequests, entryKey, options?.signal)
    set((state) => ({
      filesByKey: {
        ...state.filesByKey,
        [entryKey]: existing
          ? { ...existing, refreshError: null }
          : { path, state: 'loading', refreshError: null },
      },
    }))

    try {
      const result = await sessionsApi.getWorkspaceFile(sessionId, path, options?.signal)
      if (options?.signal?.aborted || !isCurrent(fileRequests, entryKey, request)) return
      set((state) => {
        const current = state.filesByKey[entryKey]
        // A failed refresh must not blank a file the user is reading; keep the
        // last good payload and surface the failure alongside it.
        if (current?.state === 'ok' && result.state !== 'ok') {
          return {
            filesByKey: {
              ...state.filesByKey,
              [entryKey]: { ...current, refreshError: result.error ?? result.state },
            },
          }
        }
        return {
          filesByKey: {
            ...state.filesByKey,
            [entryKey]: {
              path,
              watchPath: result.path,
              state: result.state,
              content: result.content,
              dataUrl: result.dataUrl,
              mimeType: result.mimeType,
              previewType: result.previewType ?? 'text',
              version: result.version,
              mediaToken: result.mediaToken,
              language: result.language,
              size: result.size,
              truncated: result.truncated,
              error: result.error,
              refreshError: null,
            },
          },
        }
      })
    } catch (error) {
      if (options?.signal?.aborted || !isCurrent(fileRequests, entryKey, request)) return
      const message = error instanceof Error ? error.message : 'Failed to read file'
      set((state) => {
        const current = state.filesByKey[entryKey]
        if (current?.state === 'ok') {
          return {
            filesByKey: { ...state.filesByKey, [entryKey]: { ...current, refreshError: message } },
          }
        }
        return {
          filesByKey: {
            ...state.filesByKey,
            [entryKey]: { path, state: 'error', error: message, refreshError: null },
          },
        }
      })
    } finally {
      if (options?.signal?.aborted && isCurrent(fileRequests, entryKey, request)) {
        set((state) => {
          if (state.filesByKey[entryKey]?.state !== 'loading') return state
          const { [entryKey]: _removed, ...filesByKey } = state.filesByKey
          return { filesByKey }
        })
      }
      finishRequest(fileRequests, entryKey, request)
    }
  },

  loadTree: async (sessionId, path = '', options) => {
    if (options?.signal?.aborted) return
    const entryKey = key(sessionId, path)
    const pending = treeRequests.get(entryKey)
    if (pending && !pending.signal?.aborted && !options?.force) return pending.promise
    if (get().treeByKey[entryKey]?.state === 'ok' && !options?.force) return

    const request = nextRequest(treeRequests, entryKey, options?.signal)
    set((state) => ({
      treeLoadingByKey: { ...state.treeLoadingByKey, [entryKey]: true },
    }))

    try {
      const result = await sessionsApi.getWorkspaceTree(sessionId, path, options?.signal)
      if (options?.signal?.aborted || !isCurrent(treeRequests, entryKey, request)) return
      set((state) => ({
        treeByKey: { ...state.treeByKey, [entryKey]: result },
        treeLoadingByKey: { ...state.treeLoadingByKey, [entryKey]: false },
      }))
    } catch (error) {
      if (options?.signal?.aborted || !isCurrent(treeRequests, entryKey, request)) return
      set((state) => ({
        treeByKey: {
          ...state.treeByKey,
          [entryKey]: {
            state: 'error',
            path,
            entries: [],
            error: error instanceof Error ? error.message : 'Failed to read directory',
          },
        },
        treeLoadingByKey: { ...state.treeLoadingByKey, [entryKey]: false },
      }))
    } finally {
      if (options?.signal?.aborted && isCurrent(treeRequests, entryKey, request)) {
        set((state) => ({ treeLoadingByKey: { ...state.treeLoadingByKey, [entryKey]: false } }))
      }
      finishRequest(treeRequests, entryKey, request)
    }
  },

  toggleDirectory: async (sessionId, path) => {
    let shouldLoad = false
    set((state) => {
      const expanded = new Set(state.expandedBySession[sessionId] ?? [])
      if (expanded.has(path)) {
        expanded.delete(path)
      } else {
        expanded.add(path)
        if (state.treeByKey[key(sessionId, path)]?.state !== 'ok') shouldLoad = true
      }
      return { expandedBySession: { ...state.expandedBySession, [sessionId]: [...expanded] } }
    })
    if (shouldLoad) await get().loadTree(sessionId, path)
  },

  invalidatePaths: (sessionId, paths) => {
    if (paths.length === 0) return
    set((state) => {
      const filesByKey = { ...state.filesByKey }
      const treeByKey = { ...state.treeByKey }
      for (const path of paths) {
        const entryKey = key(sessionId, path)
        invalidate(fileRequests, entryKey)
        delete filesByKey[entryKey]
        // The directory listing that contains the path is stale too, but the
        // expansion state is not: re-reading a directory must not collapse the
        // tree the user is looking at.
        const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
        const parentKey = key(sessionId, parent)
        invalidate(treeRequests, parentKey)
        delete treeByKey[parentKey]
      }
      return { filesByKey, treeByKey }
    })
  },

  refreshWatchedPaths: async (sessionId, paths, directories, signal) => {
    if (signal.aborted) return
    // A watched file parent need not be loaded (for example, a restored search
    // already has its remote results). Notify query consumers independently of
    // whether any cached directory listing can be replaced by this refresh.
    set(state => ({ watchRevisionBySession: {
      ...state.watchRevisionBySession,
      [sessionId]: (state.watchRevisionBySession[sessionId] ?? 0) + 1,
    } }))
    const prefix = `${sessionId}::`
    const changed = (candidate: string) => paths.some((path) => candidate === path || candidate.startsWith(`${path}/`))
    // Directory invalidations remain authoritative when either batching layer
    // also receives named paths. An unnamed child can be a replaced directory,
    // so refresh cached descendants too; never enumerate unopened descendants.
    const inChangedDirectory = (candidate: string) => directories.some((directory) => directory === ''
      ? !/^(?:[\\/]|[a-z]:[\\/])/i.test(candidate)
      : candidate === directory || candidate.startsWith(`${directory}/`))
    const state = get()
    // Refresh in place. Dropping the cache first would unmount the code/tree
    // surfaces and lose scroll, selection, and expanded-directory context.
    const reads: Promise<void>[] = []
    for (const entryKey of Object.keys(state.filesByKey)) {
      if (!entryKey.startsWith(prefix)) continue
      const path = entryKey.slice(prefix.length)
      const watchPath = state.filesByKey[entryKey]?.watchPath ?? path
      if (changed(path) || changed(watchPath) || inChangedDirectory(path) || inChangedDirectory(watchPath)) {
        reads.push(get().loadFile(sessionId, path, { force: true, signal }))
      }
    }
    for (const entryKey of Object.keys(state.treeByKey)) {
      if (!entryKey.startsWith(prefix)) continue
      const path = entryKey.slice(prefix.length)
      const watchPath = state.treeByKey[entryKey]?.path ?? path
      if (changed(path) || changed(watchPath) || inChangedDirectory(path) || inChangedDirectory(watchPath)) {
        reads.push(get().loadTree(sessionId, path, { force: true, signal }))
      }
    }
    await Promise.allSettled(reads)
  },

  forgetFile: (sessionId, path) => {
    const entryKey = key(sessionId, path)
    invalidate(fileRequests, entryKey)
    forgetDocumentBlobs(sessionId, path)
    set((state) => {
      if (!(entryKey in state.filesByKey)) return state
      const { [entryKey]: _removed, ...rest } = state.filesByKey
      return { filesByKey: rest }
    })
  },

  clearSession: (sessionId) => {
    statusRequests.delete(sessionId)
    statusLoads.delete(sessionId)
    forgetDocumentBlobs(sessionId)
    const prefix = `${sessionId}::`
    for (const store of [fileRequests, treeRequests]) {
      for (const entryKey of store.keys()) {
        if (entryKey.startsWith(prefix)) invalidate(store, entryKey)
      }
    }
    set((state) => {
      const { [sessionId]: _removed, ...expandedBySession } = state.expandedBySession
      const { [sessionId]: _status, ...statusBySession } = state.statusBySession
      const { [sessionId]: _treeView, ...treeViewBySession } = state.treeViewBySession
      const { [sessionId]: _watchRevision, ...watchRevisionBySession } = state.watchRevisionBySession
      return {
        filesByKey: dropSessionKeys(state.filesByKey, sessionId),
        treeByKey: dropSessionKeys(state.treeByKey, sessionId),
        treeLoadingByKey: dropSessionKeys(state.treeLoadingByKey, sessionId),
        expandedBySession,
        statusBySession,
        treeViewBySession,
        watchRevisionBySession,
        fileViewByKey: dropSessionKeys(state.fileViewByKey, sessionId),
      }
    })
  },
}))
