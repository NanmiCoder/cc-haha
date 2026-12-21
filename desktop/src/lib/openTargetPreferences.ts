export const OPEN_TARGET_PREFERENCES_STORAGE_KEY = 'cc-haha-open-target-preferences'
export const OPEN_TARGET_PREFERENCES_VERSION = 1

export const FILE_LINK_OPEN_MODES = ['workspace', 'system', 'fileManager'] as const
export type FileLinkOpenMode = (typeof FILE_LINK_OPEN_MODES)[number]
export const DEFAULT_FILE_LINK_OPEN_MODE: FileLinkOpenMode = 'workspace'

/**
 * Stored as a versioned object so open-target preferences (`editorTargetId`,
 * `fileLinkOpenMode`, …) share one record and tolerate older fixtures that
 * predate newer fields.
 */
export type OpenTargetPreferences = {
  version: 1
  editorTargetId: string | null
  fileLinkOpenMode: FileLinkOpenMode
}

export const DEFAULT_OPEN_TARGET_PREFERENCES: OpenTargetPreferences = {
  version: OPEN_TARGET_PREFERENCES_VERSION,
  editorTargetId: null,
  fileLinkOpenMode: DEFAULT_FILE_LINK_OPEN_MODE,
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function getDefaultStorage(): StorageLike | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

function parseStoredRecord(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

function isFutureVersion(record: Record<string, unknown> | null): boolean {
  return record?.version !== undefined && record.version !== OPEN_TARGET_PREFERENCES_VERSION
}

export function isFileLinkOpenMode(value: unknown): value is FileLinkOpenMode {
  return typeof value === 'string' && (FILE_LINK_OPEN_MODES as readonly string[]).includes(value)
}

export function normalizeOpenTargetPreferences(value: unknown): OpenTargetPreferences {
  const record = isRecord(value) ? value : {}
  return {
    version: OPEN_TARGET_PREFERENCES_VERSION,
    editorTargetId: typeof record.editorTargetId === 'string' && record.editorTargetId.length > 0
      ? record.editorTargetId
      : null,
    fileLinkOpenMode: isFileLinkOpenMode(record.fileLinkOpenMode)
      ? record.fileLinkOpenMode
      : DEFAULT_FILE_LINK_OPEN_MODE,
  }
}

export function readOpenTargetPreferences(
  storage: Pick<Storage, 'getItem'> | null = getDefaultStorage(),
): OpenTargetPreferences {
  try {
    const raw = storage?.getItem(OPEN_TARGET_PREFERENCES_STORAGE_KEY) ?? null
    const parsed = parseStoredRecord(raw)
    if (!parsed || isFutureVersion(parsed)) {
      return { ...DEFAULT_OPEN_TARGET_PREFERENCES }
    }
    return normalizeOpenTargetPreferences(parsed)
  } catch {
    // Unavailable, or written by a shape we no longer understand. Either way the
    // preference is regenerable, so a bad read is not worth surfacing.
    return { ...DEFAULT_OPEN_TARGET_PREFERENCES }
  }
}

export function writeOpenTargetPreferences(
  preferences: OpenTargetPreferences,
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = getDefaultStorage(),
): void {
  if (!storage) return
  try {
    const existing = parseStoredRecord(storage.getItem(OPEN_TARGET_PREFERENCES_STORAGE_KEY))
    const preserved = existing && !isFutureVersion(existing) ? existing : {}
    const normalized = normalizeOpenTargetPreferences(preferences)
    storage.setItem(
      OPEN_TARGET_PREFERENCES_STORAGE_KEY,
      JSON.stringify({ ...preserved, ...normalized }),
    )
  } catch {
    /* localStorage unavailable */
  }
}

/**
 * Forward-migrate an existing open-target preference record so older fixtures
 * (which only stored `editorTargetId`) explicitly carry `fileLinkOpenMode`,
 * while preserving unknown v1 fields and leaving future schema versions intact.
 * Absent keys stay absent so fresh/untouched installs stay clean.
 */
export function migrateOpenTargetPreferences(storage: StorageLike): boolean {
  const raw = storage.getItem(OPEN_TARGET_PREFERENCES_STORAGE_KEY)
  if (raw === null) return false

  const parsed = parseStoredRecord(raw)
  if (!parsed) {
    storage.removeItem(OPEN_TARGET_PREFERENCES_STORAGE_KEY)
    return true
  }
  if (isFutureVersion(parsed)) return false

  const next = JSON.stringify({ ...parsed, ...normalizeOpenTargetPreferences(parsed) })
  if (next === raw) return false
  storage.setItem(OPEN_TARGET_PREFERENCES_STORAGE_KEY, next)
  return true
}
