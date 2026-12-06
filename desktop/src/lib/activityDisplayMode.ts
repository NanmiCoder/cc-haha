/**
 * Deliberately its own key rather than a field on `cc-haha-chat-appearance`:
 * execution-step expansion is an activity layout preference rather than a
 * typography style, so changing it must not rewrite the reading appearance
 * record, and "Reset chat appearance" must not clear it.
 */
export const ACTIVITY_DISPLAY_MODE_STORAGE_KEY = 'cc-haha-activity-display-mode'

/**
 * How model execution steps and reasoning rows present in chat:
 * - `compact` (default): quiet Codex-style single-line collapsed summaries.
 * - `detailed`: expanded step timelines, live streaming thinking content with
 *   settled one-line previews, and fuller tool target / command descriptions.
 */
export type ActivityDisplayMode = 'compact' | 'detailed'

export const ACTIVITY_DISPLAY_MODES: ActivityDisplayMode[] = ['compact', 'detailed']

export const DEFAULT_ACTIVITY_DISPLAY_MODE: ActivityDisplayMode = 'compact'

export type ActivityDisplayModeStorage = Pick<Storage, 'getItem' | 'setItem'>

export function normalizeActivityDisplayMode(value: unknown): ActivityDisplayMode {
  return value === 'detailed' ? 'detailed' : 'compact'
}

export function getActivityDisplayModeStorage(): ActivityDisplayModeStorage | null {
  try { return globalThis.localStorage ?? null } catch { return null }
}

export function readActivityDisplayMode(
  storage: ActivityDisplayModeStorage | null = getActivityDisplayModeStorage(),
): ActivityDisplayMode {
  try {
    return normalizeActivityDisplayMode(storage?.getItem(ACTIVITY_DISPLAY_MODE_STORAGE_KEY))
  } catch {
    return DEFAULT_ACTIVITY_DISPLAY_MODE
  }
}

export function persistActivityDisplayMode(
  mode: ActivityDisplayMode,
  storage: ActivityDisplayModeStorage | null = getActivityDisplayModeStorage(),
): void {
  if (!storage) return
  try {
    storage.setItem(ACTIVITY_DISPLAY_MODE_STORAGE_KEY, normalizeActivityDisplayMode(mode))
  } catch { /* Keep the control usable when storage is unavailable. */ }
}
