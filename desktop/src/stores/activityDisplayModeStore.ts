import { create } from 'zustand'
import {
  ACTIVITY_DISPLAY_MODE_STORAGE_KEY,
  DEFAULT_ACTIVITY_DISPLAY_MODE,
  getActivityDisplayModeStorage,
  normalizeActivityDisplayMode,
  persistActivityDisplayMode,
  readActivityDisplayMode,
  type ActivityDisplayMode,
} from '@/lib/activityDisplayMode'

export {
  ACTIVITY_DISPLAY_MODE_STORAGE_KEY,
  DEFAULT_ACTIVITY_DISPLAY_MODE,
  normalizeActivityDisplayMode,
  persistActivityDisplayMode,
  readActivityDisplayMode,
  type ActivityDisplayMode,
}

type ActivityDisplayModeState = {
  mode: ActivityDisplayMode
  setMode: (mode: ActivityDisplayMode) => void
}

export const useActivityDisplayModeStore = create<ActivityDisplayModeState>((set) => ({
  mode: readActivityDisplayMode(),
  setMode: (mode) => {
    const normalized = normalizeActivityDisplayMode(mode)
    persistActivityDisplayMode(normalized)
    set({ mode: normalized })
  },
}))

/** Called after persistence migrations, before the app renders. */
export function initializeActivityDisplayMode(): () => void {
  const refresh = () => {
    useActivityDisplayModeStore.setState({ mode: readActivityDisplayMode() })
  }
  refresh()
  if (typeof window === 'undefined') return () => {}
  const onStorage = (event: StorageEvent) => {
    if (event.storageArea !== null && event.storageArea !== getActivityDisplayModeStorage()) return
    if (event.key === ACTIVITY_DISPLAY_MODE_STORAGE_KEY || event.key === null) refresh()
  }
  window.addEventListener('storage', onStorage)
  return () => window.removeEventListener('storage', onStorage)
}
