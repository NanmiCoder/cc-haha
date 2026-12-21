import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import * as path from 'node:path'

export const MAX_PINNED_SESSION_ENTRIES = 2_000
const CURRENT_SESSION_PINS_SCHEMA_VERSION = 1

export type PinnedSessionsSnapshot = {
  orderedIds: readonly string[]
  ids: ReadonlySet<string>
  revision: string
}

type SessionPinsState = {
  schemaVersion: 1
  pinnedSessions: string[]
  [key: string]: unknown
}

const pinnedSessionSnapshots = new Map<string, { signature: string; snapshot: PinnedSessionsSnapshot }>()

function emptySnapshot(): PinnedSessionsSnapshot {
  return { orderedIds: [], ids: new Set(), revision: '[]' }
}

export function pinnedSessionsFilePath(configDir: string): string {
  return path.join(path.resolve(configDir), 'cc-haha', 'session-pins.json')
}

function legacyDesktopUiPreferencesPath(configDir: string): string {
  return path.join(path.resolve(configDir), 'cc-haha', 'desktop-ui.json')
}

export function hasPinnedSessionsFile(configDir: string): boolean {
  return existsSync(pinnedSessionsFilePath(configDir))
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function normalizePinnedSessionIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const normalized: string[] = []

  for (const item of value) {
    if (typeof item !== 'string' || item.length === 0 || seen.has(item)) continue
    seen.add(item)
    normalized.push(item)
    if (normalized.length >= MAX_PINNED_SESSION_ENTRIES) break
  }

  return normalized
}

function cacheSnapshot(filePath: string, signature: string, snapshot: PinnedSessionsSnapshot): PinnedSessionsSnapshot {
  pinnedSessionSnapshots.delete(filePath)
  pinnedSessionSnapshots.set(filePath, { signature, snapshot })
  while (pinnedSessionSnapshots.size > 16) {
    pinnedSessionSnapshots.delete(pinnedSessionSnapshots.keys().next().value!)
  }
  return snapshot
}

export function invalidatePinnedSessionIdsCache(filePath?: string): void {
  if (!filePath) {
    pinnedSessionSnapshots.clear()
    return
  }
  pinnedSessionSnapshots.delete(path.resolve(filePath))
  pinnedSessionSnapshots.delete(filePath)
}

function parseSessionPinsFile(raw: string): SessionPinsState {
  const parsed: unknown = JSON.parse(raw)
  if (!isPlainObject(parsed)) {
    throw new Error('Invalid session pins state; existing pinned sessions were preserved')
  }
  if (
    parsed.schemaVersion !== undefined
    && parsed.schemaVersion !== 0
    && parsed.schemaVersion !== CURRENT_SESSION_PINS_SCHEMA_VERSION
  ) {
    throw new Error('Unsupported session pins state version; update the app before modifying pinned sessions')
  }
  if (parsed.pinnedSessions !== undefined && !Array.isArray(parsed.pinnedSessions)) {
    throw new Error('Invalid pinnedSessions list; existing pinned sessions were preserved')
  }
  return {
    ...parsed,
    schemaVersion: CURRENT_SESSION_PINS_SCHEMA_VERSION,
    pinnedSessions: normalizePinnedSessionIds(parsed.pinnedSessions),
  }
}

/**
 * Best-effort fallback reader for legacy `desktop-ui.json` `sidebar.pinnedSessions`
 * when `cc-haha/session-pins.json` has not been created yet. Never fails closed
 * on corrupt or historical quarantined `desktop-ui.json` files so users with an
 * older `.invalid-*` recovery artifact can still pin conversations and run
 * retention cleanup normally; strict fail-closed protection applies to
 * authoritative `cc-haha/session-pins.json`.
 */
function readLegacyDesktopUiPinnedSessions(legacyPath: string): PinnedSessionsSnapshot {
  let signature: string
  try {
    const stat = statSync(legacyPath)
    signature = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return emptySnapshot()
  }

  const previous = pinnedSessionSnapshots.get(legacyPath)
  if (previous?.signature === signature) return previous.snapshot

  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(legacyPath, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) {
      return emptySnapshot()
    }
    throw error
  }

  if (!isPlainObject(parsed)) return emptySnapshot()
  const sidebar = parsed.sidebar
  if (!isPlainObject(sidebar)) return emptySnapshot()
  if (!Array.isArray(sidebar.pinnedSessions)) return emptySnapshot()

  const pinnedSessions = normalizePinnedSessionIds(sidebar.pinnedSessions)
  return cacheSnapshot(legacyPath, signature, {
    orderedIds: pinnedSessions,
    ids: new Set(pinnedSessions),
    revision: JSON.stringify(pinnedSessions),
  })
}

/**
 * Synchronous read of pinned session IDs.
 *
 * Authoritative durable state lives in `cc-haha/session-pins.json`, which is
 * never auto-quarantined or overwritten by unrelated `desktop-ui.json` writes.
 * When `session-pins.json` does not yet exist, falls back to reading legacy
 * `cc-haha/desktop-ui.json` `sidebar.pinnedSessions`.
 *
 * - Default (`strict: false`): falls back to an empty set on corrupt JSON
 *   without rewriting files or caching the corrupt result.
 * - Strict (`strict: true`, used by destructive retention cleanup and writes):
 *   throws if authoritative `cc-haha/session-pins.json` is corrupt, malformed,
 *   or an unsupported future schema version so cleanup stops rather than
 *   silently deleting pinned history.
 */
export function readPinnedSessionIds(
  configDir: string,
  options?: { strict?: boolean },
): PinnedSessionsSnapshot {
  const strict = options?.strict === true
  const resolvedConfigDir = path.resolve(configDir)
  const pinsPath = pinnedSessionsFilePath(resolvedConfigDir)
  let signature: string
  try {
    const stat = statSync(pinsPath)
    signature = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return readLegacyDesktopUiPinnedSessions(legacyDesktopUiPreferencesPath(resolvedConfigDir))
  }

  const previous = pinnedSessionSnapshots.get(pinsPath)
  if (previous?.signature === signature) return previous.snapshot

  try {
    const state = parseSessionPinsFile(readFileSync(pinsPath, 'utf8'))
    return cacheSnapshot(pinsPath, signature, {
      orderedIds: state.pinnedSessions,
      ids: new Set(state.pinnedSessions),
      revision: JSON.stringify(state.pinnedSessions),
    })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return readLegacyDesktopUiPinnedSessions(legacyDesktopUiPreferencesPath(resolvedConfigDir))
    }
    if (strict) throw error
    return emptySnapshot()
  }
}

/**
 * Atomically write `cc-haha/session-pins.json` (caller must hold
 * `withSessionArchiveLock(configDir)`). Refuses to overwrite a corrupt or
 * unsupported future-version pin file and preserves unknown extension fields.
 */
export function writePinnedSessions(
  configDir: string,
  sessionIds: readonly string[],
): string[] {
  const resolvedConfigDir = path.resolve(configDir)
  const pinsPath = pinnedSessionsFilePath(resolvedConfigDir)
  const legacyPath = legacyDesktopUiPreferencesPath(resolvedConfigDir)
  let existing: SessionPinsState = {
    schemaVersion: CURRENT_SESSION_PINS_SCHEMA_VERSION,
    pinnedSessions: [],
  }
  try {
    existing = parseSessionPinsFile(readFileSync(pinsPath, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }

  const normalized = normalizePinnedSessionIds(sessionIds)
  const next: SessionPinsState = {
    ...existing,
    schemaVersion: CURRENT_SESSION_PINS_SCHEMA_VERSION,
    pinnedSessions: normalized,
  }
  mkdirSync(path.dirname(pinsPath), { recursive: true, mode: 0o700 })
  const temporary = `${pinsPath}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 })
    renameSync(temporary, pinsPath)
  } finally {
    try {
      unlinkSync(temporary)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  pinnedSessionSnapshots.delete(pinsPath)
  pinnedSessionSnapshots.delete(legacyPath)
  return normalized
}
