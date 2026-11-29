import type { ServerProfileMode } from './desktopHost/types'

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
