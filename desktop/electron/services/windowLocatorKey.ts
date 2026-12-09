/**
 * The one place a workspace window's string key is built or parsed.
 *
 * The key names one window kind: `local` for the single local window and
 * `remote:<profileId>` for each remote one. It is used for three things that
 * must never disagree — the registry's entry map, the host's native window map,
 * and the persisted window-state file — so they all share these functions
 * instead of spelling the format out again.
 *
 * A profile id may itself contain `:`, so parsing strips the fixed prefix with
 * `slice` rather than splitting on every colon.
 */

export type WorkspaceWindowLocator =
  | { mode: 'local' }
  | { mode: 'remote'; profileId: string }

export const LOCAL_WINDOW_KEY = 'local'
export const REMOTE_WINDOW_KEY_PREFIX = 'remote:'

export function workspaceWindowLocatorKey(locator: WorkspaceWindowLocator): string {
  return locator.mode === 'local' ? LOCAL_WINDOW_KEY : `${REMOTE_WINDOW_KEY_PREFIX}${locator.profileId}`
}

export function parseWorkspaceWindowLocatorKey(key: string): WorkspaceWindowLocator {
  return key === LOCAL_WINDOW_KEY
    ? { mode: 'local' }
    : { mode: 'remote', profileId: key.slice(REMOTE_WINDOW_KEY_PREFIX.length) }
}
