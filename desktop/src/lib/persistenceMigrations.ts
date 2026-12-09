import { DARK_THEME_MODES, LEGACY_THEME_MIGRATIONS, LIGHT_THEME_MODES, THEME_MODES } from '../types/settings'
import {
  WORKSPACE_STORAGE_KEY,
  WORKSPACE_STORAGE_VERSION,
} from './workspace/storageKey'
import {
  APP_ZOOM_STORAGE_KEY,
  LEGACY_UI_ZOOM_STORAGE_KEY,
  isValidStoredAppZoomLevel,
  normalizeAppZoomLevel,
} from './appZoom'

import {
  ACTIVITY_DISPLAY_MODE_STORAGE_KEY,
  ACTIVITY_DISPLAY_MODES,
} from './activityDisplayMode'
import { CHAT_APPEARANCE_STORAGE_KEY, migrateChatAppearance } from './chatAppearance'
import { COMPLETION_SOUND_STORAGE_KEY } from './completionSound'
import { PREVENT_SLEEP_STORAGE_KEY } from './preventSleepPreference'
import { SIDEBAR_POSITIONS, SIDEBAR_POSITION_STORAGE_KEY } from './sidebarPosition'
import {
  REMOTE_SWITCH_PREFERENCE_STORAGE_KEY,
  migrateRemoteSwitchPreferenceKey,
} from './remoteSwitchPreference'
import {
  ANTIGRAVITY_ENABLED_STORAGE_KEY,
  ANTIGRAVITY_LAST_ENGINE_STORAGE_KEY,
  ANTIGRAVITY_LAST_SELECTION_STORAGE_KEY,
  parseAntigravitySavedSelection,
} from './antigravityPreferences'
import {
  CUSTOM_THEME_OVERLAY_STORAGE_KEY,
  parseCustomThemeOverlay,
} from '../theme/customThemeRuntime'
import {
  OPEN_TARGET_PREFERENCES_STORAGE_KEY,
  migrateOpenTargetPreferences,
} from './openTargetPreferences'

export const CURRENT_DESKTOP_PERSISTENCE_SCHEMA_VERSION = 15
export const DESKTOP_PERSISTENCE_VERSION_KEY = 'cc-haha.persistence.schemaVersion'

type DesktopMigrationReport = {
  migratedKeys: string[]
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

const TAB_STORAGE_KEY = 'cc-haha-open-tabs'
export const SERVER_PROFILE_TABS_STORAGE_KEY = 'cc-haha-server-profile-tabs'
const SERVER_PROFILE_TABS_KEY_PREFIX = `${SERVER_PROFILE_TABS_STORAGE_KEY}:`

/**
 * Each remote profile owns its own storage slot, so two windows on different
 * profiles never read-modify-write the same document. Kept in sync with the
 * identical builder in `tabStore.ts`; `persistenceMigrations.test.ts` pins that
 * the two agree.
 */
export function serverProfileTabsStorageKey(profileId: string): string {
  return `${SERVER_PROFILE_TABS_KEY_PREFIX}${profileId}`
}
const SESSION_RUNTIME_STORAGE_KEY = 'cc-haha-session-runtime'
const THEME_STORAGE_KEY = 'cc-haha-theme'
const FOLLOW_SYSTEM_THEME_STORAGE_KEY = 'cc-haha-follow-system-theme'
const LIGHT_THEME_STORAGE_KEY = 'cc-haha-light-theme'
const DARK_THEME_STORAGE_KEY = 'cc-haha-dark-theme'
const LOCALE_STORAGE_KEY = 'cc-haha-locale'
const ACTIVE_SETTINGS_TAB_STORAGE_KEY = 'cc-haha-active-settings-tab'
// Schema 6 retired the standalone Trace page: its list tab, its per-session
// tabs and its Settings rail entry. Per-session traces now live in the chat's
// 轨迹 view, so a trace tab reopens as that session's chat tab.
const LEGACY_TRACE_LIST_TAB_ID = '__traces__'
const LEGACY_TRACE_TAB_PREFIX = '__trace__'
const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']
const PERSISTED_SPECIAL_TAB_TYPES = ['settings', 'scheduled', 'market', 'connectors'] as const
const PERSISTED_SPECIAL_TAB_IDS: Record<(typeof PERSISTED_SPECIAL_TAB_TYPES)[number], string> = {
  settings: '__settings__',
  scheduled: '__scheduled__',
  market: '__market__',
  connectors: '__connectors__',
}
const SUPPORTED_LOCALES = ['en', 'zh', 'zh-TW', 'jp', 'kr']
const WORKSPACE_PERSISTED_TAB_KINDS = ['file', 'browser', 'review', 'terminal']

function readJson(storage: StorageLike, key: string): unknown {
  const raw = storage.getItem(key)
  if (!raw) return null
  return JSON.parse(raw)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isPersistedSpecialTabType(value: unknown): value is (typeof PERSISTED_SPECIAL_TAB_TYPES)[number] {
  return typeof value === 'string' && (PERSISTED_SPECIAL_TAB_TYPES as readonly string[]).includes(value)
}

function getPersistedSpecialTabType(tab: Record<string, unknown>): (typeof PERSISTED_SPECIAL_TAB_TYPES)[number] | null {
  if (tab.sessionId === '__settings__') return 'settings'
  if (tab.sessionId === '__scheduled__') return 'scheduled'
  if (tab.sessionId === '__connectors__') return 'market'
  if (tab.sessionId === '__market__') return 'market'
  return isPersistedSpecialTabType(tab.type) ? tab.type === 'connectors' ? 'market' : tab.type : null
}

function isLegacyTraceListTab(tab: Record<string, unknown>): boolean {
  return tab.sessionId === LEGACY_TRACE_LIST_TAB_ID || tab.type === 'traces'
}

function isLegacyTraceTab(tab: Record<string, unknown>): boolean {
  return tab.type === 'trace' || String(tab.sessionId).startsWith(LEGACY_TRACE_TAB_PREFIX)
}

/** The session a retired per-session trace tab pointed at, or null. */
function getLegacyTraceSessionId(tab: Record<string, unknown>): string | null {
  if (!isLegacyTraceTab(tab)) return null
  const sessionId = String(tab.sessionId)
  const traced = typeof tab.traceSessionId === 'string' && tab.traceSessionId
    ? tab.traceSessionId
    : sessionId.slice(LEGACY_TRACE_TAB_PREFIX.length)
  return traced && !traced.startsWith(LEGACY_TRACE_TAB_PREFIX) ? traced : null
}

function writeJson(storage: StorageLike, key: string, value: unknown): void {
  storage.setItem(key, JSON.stringify(value))
}

function normalizeTabPersistenceDocument(parsed: unknown): {
  openTabs: Array<{ sessionId: string; title: string; type: string }>
  activeTabId: string | null
} {
  const rawTabs = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.openTabs)
      ? parsed.openTabs
      : []
  const openTabs = rawTabs
    .filter((tab): tab is Record<string, unknown> => isRecord(tab))
    .filter((tab) => typeof tab.sessionId === 'string' && typeof tab.title === 'string')
    .filter((tab) => tab.type !== 'terminal' && !String(tab.sessionId).startsWith('__terminal__'))
    .filter((tab) => !isLegacyTraceListTab(tab))
    .filter((tab) => !isLegacyTraceTab(tab) || getLegacyTraceSessionId(tab) !== null)
    .map((tab) => {
      const specialType = getPersistedSpecialTabType(tab)
      const tracedSessionId = getLegacyTraceSessionId(tab)
      return {
        sessionId: specialType
          ? PERSISTED_SPECIAL_TAB_IDS[specialType]
          : tracedSessionId ?? tab.sessionId as string,
        title: tab.title as string,
        type: specialType ?? 'session',
      }
    })
    .filter((tab, index, tabs) => tabs.findIndex(other => other.sessionId === tab.sessionId) === index)
  const legacyActive = isRecord(parsed) ? rawTabs.find(tab => isRecord(tab) && tab.sessionId === parsed.activeTabId) : undefined
  const activeType = isRecord(legacyActive) ? getPersistedSpecialTabType(legacyActive) : null
  const activeTracedSessionId = isRecord(parsed) && typeof parsed.activeTabId === 'string'
    ? getLegacyTraceSessionId(isRecord(legacyActive) ? legacyActive : { sessionId: parsed.activeTabId })
    : null
  const normalizedActive = activeType
    ? PERSISTED_SPECIAL_TAB_IDS[activeType]
    : activeTracedSessionId ?? (isRecord(parsed) ? parsed.activeTabId : null)
  const activeTabId =
    isRecord(parsed) &&
    typeof normalizedActive === 'string' &&
    openTabs.some((tab) => tab.sessionId === normalizedActive)
      ? normalizedActive
      : (openTabs[0]?.sessionId ?? null)
  return { openTabs, activeTabId }
}

function migrateTabs(storage: StorageLike, report: DesktopMigrationReport): void {
  const raw = storage.getItem(TAB_STORAGE_KEY)
  if (!raw) return

  try {
    const parsed = readJson(storage, TAB_STORAGE_KEY)
    const { openTabs, activeTabId } = normalizeTabPersistenceDocument(parsed)

    if (openTabs.length === 0) {
      storage.removeItem(TAB_STORAGE_KEY)
    } else {
      writeJson(storage, TAB_STORAGE_KEY, { openTabs, activeTabId })
    }
  } catch {
    storage.removeItem(TAB_STORAGE_KEY)
  }
  report.migratedKeys.push(TAB_STORAGE_KEY)
}

/**
 * Splits the legacy shared `{profileId: tabs}` map into one storage slot per
 * remote profile. Every launch re-runs the migration steps, so the legacy key
 * must be removed once split — otherwise a tab closed after the upgrade would
 * come back from the stale map on the next launch.
 *
 * A legacy map that cannot be parsed is dropped without touching any
 * per-profile slot, so corrupt shared data can never wipe the tabs of a profile
 * that already saved its own.
 */
function migrateServerProfileTabs(storage: StorageLike, report: DesktopMigrationReport): void {
  const raw = storage.getItem(SERVER_PROFILE_TABS_STORAGE_KEY)
  if (raw === null) return

  const dropLegacyKey = () => {
    storage.removeItem(SERVER_PROFILE_TABS_STORAGE_KEY)
    report.migratedKeys.push(SERVER_PROFILE_TABS_STORAGE_KEY)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    dropLegacyKey()
    return
  }
  if (!isRecord(parsed)) {
    dropLegacyKey()
    return
  }

  for (const [profileId, entry] of Object.entries(parsed)) {
    // `local` owns `cc-haha-open-tabs`; a bucket under that id is a duplicate.
    if (!profileId || profileId === 'local' || profileId.length > 128) continue
    const normalized = normalizeTabPersistenceDocument(entry)
    if (normalized.openTabs.length === 0) continue
    // The legacy map is the authoritative pre-upgrade source, so a slot left
    // behind by an interrupted run is replaced rather than merged.
    writeJson(storage, serverProfileTabsStorageKey(profileId), normalized)
  }
  dropLegacyKey()
}

function migrateActiveSettingsTab(storage: StorageLike, report: DesktopMigrationReport): void {
  // The Trace rail entry is gone; its capture toggle lives under General.
  if (storage.getItem(ACTIVE_SETTINGS_TAB_STORAGE_KEY) !== 'trace') return
  storage.setItem(ACTIVE_SETTINGS_TAB_STORAGE_KEY, 'general')
  report.migratedKeys.push(ACTIVE_SETTINGS_TAB_STORAGE_KEY)
}

function migrateSessionRuntime(storage: StorageLike, report: DesktopMigrationReport): void {
  const raw = storage.getItem(SESSION_RUNTIME_STORAGE_KEY)
  if (!raw) return

  try {
    const parsed = readJson(storage, SESSION_RUNTIME_STORAGE_KEY)
    if (!isRecord(parsed)) {
      storage.removeItem(SESSION_RUNTIME_STORAGE_KEY)
      report.migratedKeys.push(SESSION_RUNTIME_STORAGE_KEY)
      return
    }

    const next = Object.fromEntries(
      Object.entries(parsed).filter(([, selection]) => (
        isRecord(selection) &&
        typeof selection.modelId === 'string' &&
        (selection.providerId === null || typeof selection.providerId === 'string') &&
        (
          selection.effortLevel === undefined ||
          (
            typeof selection.effortLevel === 'string' &&
            EFFORT_LEVELS.includes(selection.effortLevel)
          )
        )
      )),
    )

    if (Object.keys(next).length === 0) {
      storage.removeItem(SESSION_RUNTIME_STORAGE_KEY)
    } else {
      writeJson(storage, SESSION_RUNTIME_STORAGE_KEY, next)
    }

    if (JSON.stringify(next) !== JSON.stringify(parsed)) {
      report.migratedKeys.push(SESSION_RUNTIME_STORAGE_KEY)
    }
  } catch {
    storage.removeItem(SESSION_RUNTIME_STORAGE_KEY)
    report.migratedKeys.push(SESSION_RUNTIME_STORAGE_KEY)
  }
}

/**
 * Direction C consolidated the desktop palettes into two canonical grounds:
 * pure white (`white`) and matte charcoal (`dark`). Forward-migrate every
 * legacy light/dark theme key to its matching ground so upgrading users keep
 * their light/dark preference instead of silently resetting.
 */
const RENAMED_THEMES: Readonly<Record<string, string>> = LEGACY_THEME_MIGRATIONS

/**
 * Rename-aware normalization for any key holding a theme name. The applied
 * theme is not the only one: following the system stores a preference per
 * ground, and those hold theme names too, so a rename has to reach them or
 * the preference silently resets.
 */
function migrateThemeKey(
  storage: StorageLike,
  key: string,
  allowedValues: readonly string[],
  report: DesktopMigrationReport,
): void {
  const stored = storage.getItem(key)
  const renamed = stored === null ? null : RENAMED_THEMES[stored]
  if (renamed && allowedValues.includes(renamed)) {
    storage.setItem(key, renamed)
    report.migratedKeys.push(key)
    return
  }
  normalizeEnumKey(storage, key, [...allowedValues], report)
}

/**
 * Schema 2 introduced the unified workspace store. Schema 3 adds review viewed
 * paths and the turn checkpoint index to its descriptors. Old workspaces keep
 * their tabs, including the Files picker whose path is deliberately empty.
 *
 * Terminal descriptors are the reason this cannot be left to the hydrator
 * alone: a stale entry carrying a live-looking runtime id is exactly the shape
 * that would make a restored shell look like a running process.
 */
function migrateWorkspaceState(storage: StorageLike, report: DesktopMigrationReport): void {
  const raw = storage.getItem(WORKSPACE_STORAGE_KEY)
  if (!raw) return

  try {
    const parsed = JSON.parse(raw)
    if (!isRecord(parsed) || !isRecord(parsed.sessions)) {
      storage.removeItem(WORKSPACE_STORAGE_KEY)
      report.migratedKeys.push(WORKSPACE_STORAGE_KEY)
      return
    }
    if (parsed.version !== 1 && parsed.version !== WORKSPACE_STORAGE_VERSION) {
      // A newer build wrote this. The hydrator already refuses a version it
      // does not know, so leave the entry alone — deleting it would mean that
      // downgrading once, briefly, permanently discards the workspace the newer
      // build is still using.
      return
    }

    let changed = parsed.version !== WORKSPACE_STORAGE_VERSION
    const sessions: Record<string, unknown> = {}
    for (const [sessionId, value] of Object.entries(parsed.sessions)) {
      if (!isRecord(value) || !Array.isArray(value.tabs)) {
        changed = true
        continue
      }
      const tabs = value.tabs.filter((tab) =>
        isRecord(tab) &&
        typeof tab.id === 'string' &&
        // Anything naming a host resource is stale by definition once the
        // process that owned it is gone.
        !('runtimeId' in tab) &&
        !('browserTabId' in tab) &&
        WORKSPACE_PERSISTED_TAB_KINDS.includes(tab.kind as string))
        .map((tab) => parsed.version === 1 && tab.kind === 'review'
          ? { ...tab, viewedPaths: [] }
          : tab)
      if (tabs.length !== value.tabs.length) changed = true
      if (tabs.length === 0) {
        changed = true
        continue
      }
      sessions[sessionId] = { ...value, tabs }
    }

    // Closing the last tab still leaves a valid document owning the user's
    // panel sizes. The hydrator applies the readable bounds when restoring it.
    const hasStoredSizes = typeof parsed.sideWidth === 'number' &&
      Number.isFinite(parsed.sideWidth) && parsed.sideWidth > 0 &&
      typeof parsed.bottomHeight === 'number' &&
      Number.isFinite(parsed.bottomHeight) && parsed.bottomHeight > 0
    if (Object.keys(sessions).length === 0 && !hasStoredSizes) {
      storage.removeItem(WORKSPACE_STORAGE_KEY)
      report.migratedKeys.push(WORKSPACE_STORAGE_KEY)
      return
    }
    if (changed) {
      writeJson(storage, WORKSPACE_STORAGE_KEY, { ...parsed, version: WORKSPACE_STORAGE_VERSION, sessions })
      report.migratedKeys.push(WORKSPACE_STORAGE_KEY)
    }
  } catch {
    storage.removeItem(WORKSPACE_STORAGE_KEY)
    report.migratedKeys.push(WORKSPACE_STORAGE_KEY)
  }
}

function normalizeEnumKey(
  storage: StorageLike,
  key: string,
  allowedValues: string[],
  report: DesktopMigrationReport,
): void {
  const value = storage.getItem(key)
  if (value !== null && !allowedValues.includes(value)) {
    storage.removeItem(key)
    report.migratedKeys.push(key)
  }
}

function normalizeAppZoomKey(storage: StorageLike, report: DesktopMigrationReport): void {
  const value = storage.getItem(APP_ZOOM_STORAGE_KEY)
  if (!isValidStoredAppZoomLevel(value)) {
    storage.removeItem(APP_ZOOM_STORAGE_KEY)
    report.migratedKeys.push(APP_ZOOM_STORAGE_KEY)
  }

  const currentValue = storage.getItem(APP_ZOOM_STORAGE_KEY)
  const legacyValue = storage.getItem(LEGACY_UI_ZOOM_STORAGE_KEY)
  if (currentValue === null && legacyValue !== null && isValidStoredAppZoomLevel(legacyValue)) {
    storage.setItem(APP_ZOOM_STORAGE_KEY, String(normalizeAppZoomLevel(legacyValue)))
    report.migratedKeys.push(APP_ZOOM_STORAGE_KEY)
  }
  if (legacyValue !== null) {
    storage.removeItem(LEGACY_UI_ZOOM_STORAGE_KEY)
    report.migratedKeys.push(LEGACY_UI_ZOOM_STORAGE_KEY)
  }
}

function runMigrationStep(
  report: DesktopMigrationReport,
  fallbackKey: string,
  step: () => void,
): void {
  try {
    step()
  } catch {
    report.migratedKeys.push(fallbackKey)
  }
}

function getDefaultStorage(): StorageLike | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

export function runDesktopPersistenceMigrations(storage: StorageLike | null = getDefaultStorage()): DesktopMigrationReport {
  const report: DesktopMigrationReport = { migratedKeys: [] }
  if (!storage) return report

  runMigrationStep(report, TAB_STORAGE_KEY, () => migrateTabs(storage, report))
  // Schema 11 splits the shared `{profileId: tabs}` remote map into one slot
  // per profile, so two windows on different profiles stop overwriting each
  // other's saved tabs. The legacy key is dropped once split.
  runMigrationStep(report, SERVER_PROFILE_TABS_STORAGE_KEY, () => migrateServerProfileTabs(storage, report))
  runMigrationStep(report, ACTIVE_SETTINGS_TAB_STORAGE_KEY, () => migrateActiveSettingsTab(storage, report))
  runMigrationStep(report, SESSION_RUNTIME_STORAGE_KEY, () => migrateSessionRuntime(storage, report))
  runMigrationStep(report, THEME_STORAGE_KEY, () =>
    migrateThemeKey(storage, THEME_STORAGE_KEY, THEME_MODES, report))
  // A junk value here would otherwise be read as "never chosen", which is what
  // tells a fresh install to follow the system.
  runMigrationStep(report, FOLLOW_SYSTEM_THEME_STORAGE_KEY, () =>
    normalizeEnumKey(storage, FOLLOW_SYSTEM_THEME_STORAGE_KEY, ['0', '1'], report))
  runMigrationStep(report, LIGHT_THEME_STORAGE_KEY, () =>
    migrateThemeKey(storage, LIGHT_THEME_STORAGE_KEY, LIGHT_THEME_MODES, report))
  runMigrationStep(report, DARK_THEME_STORAGE_KEY, () =>
    migrateThemeKey(storage, DARK_THEME_STORAGE_KEY, DARK_THEME_MODES, report))
  runMigrationStep(report, CUSTOM_THEME_OVERLAY_STORAGE_KEY, () => {
    const raw = storage.getItem(CUSTOM_THEME_OVERLAY_STORAGE_KEY)
    if (raw === null) return
    if (!parseCustomThemeOverlay(raw)) {
      storage.removeItem(CUSTOM_THEME_OVERLAY_STORAGE_KEY)
      report.migratedKeys.push(CUSTOM_THEME_OVERLAY_STORAGE_KEY)
    }
  })
  runMigrationStep(report, LOCALE_STORAGE_KEY, () => normalizeEnumKey(storage, LOCALE_STORAGE_KEY, SUPPORTED_LOCALES, report))
  runMigrationStep(report, APP_ZOOM_STORAGE_KEY, () => normalizeAppZoomKey(storage, report))
  runMigrationStep(report, WORKSPACE_STORAGE_KEY, () => migrateWorkspaceState(storage, report))
  runMigrationStep(report, CHAT_APPEARANCE_STORAGE_KEY, () => {
    if (migrateChatAppearance(storage)) report.migratedKeys.push(CHAT_APPEARANCE_STORAGE_KEY)
  })
  // Schema 7 adds an opt-in power preference. Old installs stay off; upgrades
  // preserve either explicit choice and normalize incomplete/invalid values.
  runMigrationStep(report, PREVENT_SLEEP_STORAGE_KEY, () => {
    const stored = storage.getItem(PREVENT_SLEEP_STORAGE_KEY)
    if (stored !== '0' && stored !== '1') {
      storage.setItem(PREVENT_SLEEP_STORAGE_KEY, '0')
      report.migratedKeys.push(PREVENT_SLEEP_STORAGE_KEY)
    }
  })
  // Schema 8 adds local Antigravity dual-engine UI preferences. Unset keys
  // mean defaults (enabled when installed, cc-haha engine); only invalid values
  // are removed so upgrades stay idempotent and preserve user choices.
  runMigrationStep(report, ANTIGRAVITY_ENABLED_STORAGE_KEY, () =>
    normalizeEnumKey(storage, ANTIGRAVITY_ENABLED_STORAGE_KEY, ['0', '1'], report))
  runMigrationStep(report, ANTIGRAVITY_LAST_ENGINE_STORAGE_KEY, () =>
    normalizeEnumKey(storage, ANTIGRAVITY_LAST_ENGINE_STORAGE_KEY, ['cc-haha', 'antigravity'], report))
  runMigrationStep(report, ANTIGRAVITY_LAST_SELECTION_STORAGE_KEY, () => {
    const raw = storage.getItem(ANTIGRAVITY_LAST_SELECTION_STORAGE_KEY)
    if (raw === null) return
    if (!parseAntigravitySavedSelection(raw)) {
      storage.removeItem(ANTIGRAVITY_LAST_SELECTION_STORAGE_KEY)
      report.migratedKeys.push(ANTIGRAVITY_LAST_SELECTION_STORAGE_KEY)
    }
  })
  // Schema 10 adds an opt-in task completion sound preference. Old installs
  // stay off; upgrades preserve explicit choices and normalize invalid values.
  runMigrationStep(report, COMPLETION_SOUND_STORAGE_KEY, () => {
    const stored = storage.getItem(COMPLETION_SOUND_STORAGE_KEY)
    if (stored !== '0' && stored !== '1') {
      storage.setItem(COMPLETION_SOUND_STORAGE_KEY, '0')
      report.migratedKeys.push(COMPLETION_SOUND_STORAGE_KEY)
    }
  })
  // Schema 11 adds an opt-in activity display mode (`compact` | `detailed`).
  // Unset stays `compact` (the existing calm default); only invalid values are
  // cleared so upgrades stay idempotent and preserve user choices.
  runMigrationStep(report, ACTIVITY_DISPLAY_MODE_STORAGE_KEY, () =>
    normalizeEnumKey(storage, ACTIVITY_DISPLAY_MODE_STORAGE_KEY, ACTIVITY_DISPLAY_MODES, report))
  // Schema 12 adds primary sidebar docking position ('left' | 'right').
  // Unset means the default ('left'); valid choices survive upgrades and invalid values are cleared.
  runMigrationStep(report, SIDEBAR_POSITION_STORAGE_KEY, () =>
    normalizeEnumKey(storage, SIDEBAR_POSITION_STORAGE_KEY, [...SIDEBAR_POSITIONS], report))
  // Schema 13 extends open-target preferences with `fileLinkOpenMode`
  // (defaulting to `'workspace'`). Existing records that only persisted
  // `editorTargetId` gain the default in place; untouched installs stay absent.
  runMigrationStep(report, OPEN_TARGET_PREFERENCES_STORAGE_KEY, () => {
    if (migrateOpenTargetPreferences(storage)) {
      report.migratedKeys.push(OPEN_TARGET_PREFERENCES_STORAGE_KEY)
    }
  })
  // Schema 14 adds the remote-switch preference document. Missing keys mean
  // defaults; only an incomplete, invalid, or unversioned document is rewritten
  // so either explicit choice survives upgrades and the step stays idempotent.
  // Schema 15 splits the legacy shared remote tab map into one slot per profile
  // (handled in the tab migration step above).
  runMigrationStep(report, REMOTE_SWITCH_PREFERENCE_STORAGE_KEY, () => {
    if (migrateRemoteSwitchPreferenceKey(storage)) {
      report.migratedKeys.push(REMOTE_SWITCH_PREFERENCE_STORAGE_KEY)
    }
  })
  try {
    storage.setItem(DESKTOP_PERSISTENCE_VERSION_KEY, String(CURRENT_DESKTOP_PERSISTENCE_SCHEMA_VERSION))
  } catch {
    report.migratedKeys.push(DESKTOP_PERSISTENCE_VERSION_KEY)
  }

  return report
}
