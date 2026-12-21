export const SIDEBAR_POSITION_STORAGE_KEY = 'cc-haha-sidebar-position'

export const SIDEBAR_POSITIONS = ['left', 'right'] as const
export type SidebarPosition = (typeof SIDEBAR_POSITIONS)[number]

export const DEFAULT_SIDEBAR_POSITION: SidebarPosition = 'left'

function getDefaultStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

export function normalizeSidebarPosition(value: unknown): SidebarPosition {
  return value === 'right' ? 'right' : 'left'
}

export function readStoredSidebarPosition(
  storage: Pick<Storage, 'getItem'> | null = getDefaultStorage(),
): SidebarPosition {
  try {
    return normalizeSidebarPosition(storage?.getItem(SIDEBAR_POSITION_STORAGE_KEY))
  } catch {
    return DEFAULT_SIDEBAR_POSITION
  }
}

export function writeStoredSidebarPosition(
  position: SidebarPosition,
  storage: Pick<Storage, 'setItem'> | null = getDefaultStorage(),
): void {
  if (!storage) return
  try {
    storage.setItem(SIDEBAR_POSITION_STORAGE_KEY, normalizeSidebarPosition(position))
  } catch {
    /* localStorage unavailable */
  }
}
