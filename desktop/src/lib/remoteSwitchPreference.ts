export const REMOTE_SWITCH_PREFERENCE_STORAGE_KEY = 'cc-haha-remote-switch-preference'
export const REMOTE_SWITCH_PREFERENCE_VERSION = 1

export const BUSY_POLICIES = ['ask', 'keep', 'stop'] as const
export type BusyPolicy = (typeof BUSY_POLICIES)[number]

export const WINDOW_MODES = ['ask', 'newWindow', 'currentWindow'] as const
export type WindowMode = (typeof WINDOW_MODES)[number]

export type RemoteSwitchPreference = {
  /** What to do with the local service when switching to a remote environment. */
  busyPolicy: BusyPolicy
  /** Where an opened remote environment should be shown. */
  windowMode: WindowMode
}

/** Nobody's switching behavior changes until they opt in. */
export const DEFAULT_REMOTE_SWITCH_PREFERENCE: RemoteSwitchPreference = {
  busyPolicy: 'ask',
  windowMode: 'ask',
}

type RemoteSwitchStorage = Pick<Storage, 'getItem' | 'setItem'>

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function isBusyPolicy(value: unknown): value is BusyPolicy {
  return BUSY_POLICIES.includes(value as BusyPolicy)
}

export function isWindowMode(value: unknown): value is WindowMode {
  return WINDOW_MODES.includes(value as WindowMode)
}

/**
 * Coerces any stored or partial value into a usable preference. Each field
 * falls back independently, so one corrupt value never discards the other
 * choice the user made.
 */
export function normalizeRemoteSwitchPreference(value: unknown): RemoteSwitchPreference {
  const record = isRecord(value) ? value : {}
  return {
    busyPolicy: isBusyPolicy(record.busyPolicy) ? record.busyPolicy : 'ask',
    windowMode: isWindowMode(record.windowMode) ? record.windowMode : 'ask',
  }
}

function getStorage(): RemoteSwitchStorage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

/**
 * A missing, unreadable, or newer-version document reads as the defaults. A
 * newer document is left untouched because it belongs to a newer build; this
 * only decides what the current build reads.
 */
export function readRemoteSwitchPreference(
  storage: RemoteSwitchStorage | null = getStorage(),
): RemoteSwitchPreference {
  try {
    const raw = storage?.getItem(REMOTE_SWITCH_PREFERENCE_STORAGE_KEY)
    if (!raw) return { ...DEFAULT_REMOTE_SWITCH_PREFERENCE }
    const parsed: unknown = JSON.parse(raw)
    if (isRecord(parsed) && typeof parsed.version === 'number' && parsed.version > REMOTE_SWITCH_PREFERENCE_VERSION) {
      return { ...DEFAULT_REMOTE_SWITCH_PREFERENCE }
    }
    return normalizeRemoteSwitchPreference(parsed)
  } catch {
    return { ...DEFAULT_REMOTE_SWITCH_PREFERENCE }
  }
}

export function serializeRemoteSwitchPreference(preference: RemoteSwitchPreference): string {
  return JSON.stringify({
    version: REMOTE_SWITCH_PREFERENCE_VERSION,
    ...normalizeRemoteSwitchPreference(preference),
  })
}

export function persistRemoteSwitchPreference(
  preference: RemoteSwitchPreference,
  storage: RemoteSwitchStorage | null = getStorage(),
): void {
  try {
    storage?.setItem(
      REMOTE_SWITCH_PREFERENCE_STORAGE_KEY,
      serializeRemoteSwitchPreference(preference),
    )
  } catch {
    /* Storage unavailable (private mode, quota). The in-memory choice still applies. */
  }
}

/**
 * Normalizes a persisted document in place for `runDesktopPersistenceMigrations`.
 * Returns true when it rewrote the key. Documents from a newer schema are left
 * alone so a downgrade cannot destroy them.
 */
export function migrateRemoteSwitchPreferenceKey(storage: RemoteSwitchStorage): boolean {
  const raw = storage.getItem(REMOTE_SWITCH_PREFERENCE_STORAGE_KEY)
  if (raw === null) return false
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    parsed = undefined
  }
  if (isRecord(parsed) && typeof parsed.version === 'number' && parsed.version > REMOTE_SWITCH_PREFERENCE_VERSION) {
    return false
  }
  const canonical = serializeRemoteSwitchPreference(normalizeRemoteSwitchPreference(parsed))
  if (raw === canonical) return false
  storage.setItem(REMOTE_SWITCH_PREFERENCE_STORAGE_KEY, canonical)
  return true
}
