import { create } from 'zustand'
import { openTargetsApi, type OpenTarget } from '../api/openTargets'
import {
  DEFAULT_FILE_LINK_OPEN_MODE,
  OPEN_TARGET_PREFERENCES_VERSION,
  readOpenTargetPreferences,
  writeOpenTargetPreferences,
  type FileLinkOpenMode,
} from '../lib/openTargetPreferences'

export type { OpenTarget } from '../api/openTargets'
export {
  DEFAULT_FILE_LINK_OPEN_MODE,
  FILE_LINK_OPEN_MODES,
  readOpenTargetPreferences,
  type FileLinkOpenMode,
} from '../lib/openTargetPreferences'

const CLIENT_CACHE_TTL_MS = 60_000

type OpenTargetState = {
  targets: OpenTarget[]
  platform: string | null
  primaryTargetId: string | null
  lastSuccessfulTargetId: string | null
  /**
   * Which editor gets the single slot in the open-with menu. Null means "the
   * first one detected" — a stable answer, unlike the last one used.
   */
  editorTargetId: string | null
  /**
   * Default action when left-clicking a local file link or file output card in
   * chat: preview in the built-in workspace, open with the system default app,
   * or reveal in the OS file manager.
   */
  fileLinkOpenMode: FileLinkOpenMode
  loading: boolean
  error: string | null
  fetchedAt: number
  ensureTargets: () => Promise<void>
  refreshTargets: () => Promise<void>
  getTargetsForPath: (path: string) => Promise<OpenTarget[]>
  openTarget: (targetId: string, path: string) => Promise<void>
  setEditorTargetId: (targetId: string | null) => void
  setFileLinkOpenMode: (mode: FileLinkOpenMode) => void
}

function choosePrimaryTarget(targets: OpenTarget[], apiPrimary: string | null, lastSuccessful: string | null) {
  if (lastSuccessful && targets.some((target) => target.id === lastSuccessful)) return lastSuccessful
  if (apiPrimary && targets.some((target) => target.id === apiPrimary)) return apiPrimary
  return targets[0]?.id ?? null
}

const initialPreferences = readOpenTargetPreferences()

export const useOpenTargetStore = create<OpenTargetState>((set, get) => ({
  targets: [],
  platform: null,
  primaryTargetId: null,
  lastSuccessfulTargetId: null,
  editorTargetId: initialPreferences.editorTargetId,
  fileLinkOpenMode: initialPreferences.fileLinkOpenMode ?? DEFAULT_FILE_LINK_OPEN_MODE,
  loading: false,
  error: null,
  fetchedAt: 0,

  setEditorTargetId: (targetId) => {
    const fileLinkOpenMode = get().fileLinkOpenMode
    writeOpenTargetPreferences({
      version: OPEN_TARGET_PREFERENCES_VERSION,
      editorTargetId: targetId,
      fileLinkOpenMode,
    })
    set({ editorTargetId: targetId })
  },

  setFileLinkOpenMode: (mode) => {
    const editorTargetId = get().editorTargetId
    writeOpenTargetPreferences({
      version: OPEN_TARGET_PREFERENCES_VERSION,
      editorTargetId,
      fileLinkOpenMode: mode,
    })
    set({ fileLinkOpenMode: mode })
  },

  ensureTargets: async () => {
    const state = get()
    if (state.loading) return
    if (state.fetchedAt > 0 && Date.now() - state.fetchedAt < CLIENT_CACHE_TTL_MS) return
    await get().refreshTargets()
  },

  refreshTargets: async () => {
    set({ loading: true, error: null })
    try {
      const result = await openTargetsApi.list()
      const primaryTargetId = choosePrimaryTarget(
        result.targets,
        result.primaryTargetId,
        get().lastSuccessfulTargetId,
      )
      set({
        targets: result.targets,
        platform: result.platform,
        primaryTargetId,
        fetchedAt: Date.now(),
        loading: false,
        error: null,
      })
    } catch (error) {
      set({
        loading: false,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  },

  getTargetsForPath: async (path) => {
    const result = await openTargetsApi.listForPath(path)
    return result.targets
  },

  openTarget: async (targetId, path) => {
    try {
      await openTargetsApi.open(targetId, path)
      set({ lastSuccessfulTargetId: targetId, primaryTargetId: targetId, error: null })
    } catch (error) {
      await get().refreshTargets()
      set({ error: error instanceof Error ? error.message : String(error) })
      throw error
    }
  },
}))
