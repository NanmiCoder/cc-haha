export const THEME_DIY_PARENT_SENTINEL = '__theme_diy__'

// Lifetime-only identity registry. Closed side chats stay classified as
// ephemeral so late events cannot persist their settings as normal sessions.
const parents = new Map<string, string>()
const workDirs = new Map<string, string>()
const known = new Set<string>()

export function registerSideChatSession(sessionId: string, parentSessionId: string, workDir?: string | null) {
  known.add(sessionId)
  parents.set(sessionId, parentSessionId)
  if (workDir) workDirs.set(sessionId, workDir)
  else workDirs.delete(sessionId)
}

export function unregisterSideChatSession(sessionId: string) {
  parents.delete(sessionId)
  workDirs.delete(sessionId)
}

export function isSideChatSession(sessionId: string) {
  return sessionId.startsWith('side-') || known.has(sessionId)
}

export function getSideChatParentSessionId(sessionId: string) {
  return parents.get(sessionId)
}

export function getSideChatWorkDir(sessionId: string) {
  return workDirs.get(sessionId)
}

/**
 * Resolve the session that owns the right-hand workspace for a chat session.
 * Side chats render inside their parent session's workspace, so files and
 * browser previews opened from a side chat must land in the parent workspace.
 * Theme DIY side chats have no parent workspace tab and keep their own ID.
 */
export function resolveWorkspaceSessionId(sessionId: string): string {
  const parent = parents.get(sessionId)
  return parent && parent !== THEME_DIY_PARENT_SENTINEL ? parent : sessionId
}
