import type { ServerProfileMode } from './desktopHost/types'

/**
 * Temporary UI gate for remote server connection entry points (left sidebar
 * environment switcher and Settings "Server & Cloud" tab). Set to `true` to
 * re-expose both entries after testing is complete.
 */
export const SERVER_CONNECTION_UI_ENABLED = false

let activeServerMode: ServerProfileMode = 'local'
let activeTabProfileScope = 'local'

export function getActiveServerMode(): ServerProfileMode {
  return activeServerMode
}

export function setActiveServerMode(mode: ServerProfileMode): void {
  activeServerMode = mode
}

export function isRemoteServerMode(): boolean {
  return activeServerMode === 'remote'
}

export function setActiveTabProfileScope(profileId: string): void {
  activeTabProfileScope = profileId.trim() || 'local'
}

export function getActiveTabProfileScope(): string {
  return activeTabProfileScope
}
