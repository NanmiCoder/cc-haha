import { beforeEach, describe, expect, test } from 'vitest'
import {
  CURRENT_DESKTOP_PERSISTENCE_SCHEMA_VERSION,
  DESKTOP_PERSISTENCE_VERSION_KEY,
  runDesktopPersistenceMigrations,
  serverProfileTabsStorageKey,
} from './persistenceMigrations'
import { serverProfileTabsStorageKey as serverProfileTabsStorageKeyFromStore } from '../stores/tabStore'
import { WORKSPACE_STORAGE_VERSION } from './workspace/storageKey'
import {
  hydrateWorkspace,
  readWorkspaceStorage,
  serializeWorkspace,
  writeWorkspaceStorage,
} from './workspace/persistence'
import { ACTIVITY_DISPLAY_MODE_STORAGE_KEY } from './activityDisplayMode'
import { CHAT_APPEARANCE_STORAGE_KEY, DEFAULT_CHAT_APPEARANCE } from './chatAppearance'
import { COMPLETION_SOUND_STORAGE_KEY } from './completionSound'
import { OPEN_TARGET_PREFERENCES_STORAGE_KEY } from './openTargetPreferences'
import { PREVENT_SLEEP_STORAGE_KEY } from './preventSleepPreference'
import { SIDEBAR_POSITION_STORAGE_KEY } from './sidebarPosition'
import {
  ANTIGRAVITY_ENABLED_STORAGE_KEY,
  ANTIGRAVITY_LAST_ENGINE_STORAGE_KEY,
  ANTIGRAVITY_LAST_SELECTION_STORAGE_KEY,
} from './antigravityPreferences'
import {
  REMOTE_SWITCH_PREFERENCE_STORAGE_KEY,
  REMOTE_SWITCH_PREFERENCE_VERSION,
} from './remoteSwitchPreference'

describe('desktop persistence migrations', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  test('upgrades a frozen schema-6 install with prevent sleep off and migrates legacy themes', () => {
    localStorage.setItem(DESKTOP_PERSISTENCE_VERSION_KEY, '6')
    localStorage.setItem('cc-haha-theme', 'ink-blue')
    localStorage.setItem('unrelated-user-key', 'keep')
    expect(runDesktopPersistenceMigrations().migratedKeys).toContain(PREVENT_SLEEP_STORAGE_KEY)
    expect(localStorage.getItem(PREVENT_SLEEP_STORAGE_KEY)).toBe('0')
    expect(localStorage.getItem('cc-haha-theme')).toBe('dark')
    expect(localStorage.getItem('unrelated-user-key')).toBe('keep')
    expect(runDesktopPersistenceMigrations().migratedKeys).not.toContain(PREVENT_SLEEP_STORAGE_KEY)
    localStorage.setItem(PREVENT_SLEEP_STORAGE_KEY, '1')
    runDesktopPersistenceMigrations()
    expect(localStorage.getItem(PREVENT_SLEEP_STORAGE_KEY)).toBe('1')
    localStorage.setItem(PREVENT_SLEEP_STORAGE_KEY, 'true')
    runDesktopPersistenceMigrations()
    expect(localStorage.getItem(PREVENT_SLEEP_STORAGE_KEY)).toBe('0')
  })

  test('upgrades a frozen schema-4 install with reading defaults without changing zoom and migrates legacy theme', () => {
    localStorage.setItem(DESKTOP_PERSISTENCE_VERSION_KEY, '4')
    localStorage.setItem('cc-haha-app-zoom', '1.25')
    localStorage.setItem('cc-haha-theme', 'ink-blue')
    localStorage.setItem('unrelated-user-key', 'keep')
    runDesktopPersistenceMigrations()
    expect(JSON.parse(localStorage.getItem(CHAT_APPEARANCE_STORAGE_KEY)!)).toEqual({ version: 1, ...DEFAULT_CHAT_APPEARANCE })
    expect(localStorage.getItem('cc-haha-app-zoom')).toBe('1.25')
    expect(localStorage.getItem('cc-haha-theme')).toBe('dark')
    expect(localStorage.getItem('unrelated-user-key')).toBe('keep')
    expect(runDesktopPersistenceMigrations().migratedKeys).not.toContain(CHAT_APPEARANCE_STORAGE_KEY)
  })

  test('normalizes unversioned reading preferences and preserves a future schema', () => {
    localStorage.setItem(CHAT_APPEARANCE_STORAGE_KEY, JSON.stringify({ font: 'serif', fontSize: 80, extra: true }))
    runDesktopPersistenceMigrations()
    expect(JSON.parse(localStorage.getItem(CHAT_APPEARANCE_STORAGE_KEY)!)).toEqual({ version: 1, font: 'serif', fontSize: 24, width: 'standard', extra: true })
    const future = '{"version":2,"font":"future","extra":true}'
    localStorage.setItem(CHAT_APPEARANCE_STORAGE_KEY, future)
    runDesktopPersistenceMigrations()
    expect(localStorage.getItem(CHAT_APPEARANCE_STORAGE_KEY)).toBe(future)
  })

  test('migrates legacy open-tab arrays into the current tab persistence shape', () => {
    window.localStorage.setItem('cc-haha-open-tabs', JSON.stringify([
      { sessionId: 'session-1', title: 'Old tab' },
      { sessionId: '__terminal__legacy', title: 'Terminal 1', type: 'terminal' },
      { sessionId: 123, title: 'bad' },
    ]))

    const report = runDesktopPersistenceMigrations()

    expect(report.migratedKeys).toContain('cc-haha-open-tabs')
    expect(JSON.parse(window.localStorage.getItem('cc-haha-open-tabs') || '{}')).toEqual({
      openTabs: [{ sessionId: 'session-1', title: 'Old tab', type: 'session' }],
      activeTabId: 'session-1',
    })
    expect(window.localStorage.getItem(DESKTOP_PERSISTENCE_VERSION_KEY)).toBe(String(CURRENT_DESKTOP_PERSISTENCE_SCHEMA_VERSION))
  })

  test.each([undefined, 'session', 'connectors'])('preserves connector identities from legacy startup fixtures with type %s', (type) => {
    window.localStorage.setItem('cc-haha-open-tabs', JSON.stringify({
      openTabs: [
        { sessionId: 'session-1', title: 'Task' },
        { sessionId: '__connectors__', title: 'Connectors', ...(type ? { type } : {}) },
      ],
      activeTabId: '__connectors__',
    }))
    runDesktopPersistenceMigrations()
    const expected = {
      openTabs: [
        { sessionId: 'session-1', title: 'Task', type: 'session' },
        { sessionId: '__market__', title: 'Connectors', type: 'market' },
      ],
      activeTabId: '__market__',
    }
    expect(JSON.parse(window.localStorage.getItem('cc-haha-open-tabs')!)).toEqual(expected)
    runDesktopPersistenceMigrations()
    expect(JSON.parse(window.localStorage.getItem('cc-haha-open-tabs')!)).toEqual(expected)
  })

  test('preserves persisted market tabs during startup migration', () => {
    window.localStorage.setItem('cc-haha-open-tabs', JSON.stringify({
      openTabs: [
        { sessionId: '__market__', title: 'Market', type: 'market' },
      ],
      activeTabId: '__market__',
    }))

    const report = runDesktopPersistenceMigrations()

    expect(report.migratedKeys).toContain('cc-haha-open-tabs')
    expect(JSON.parse(window.localStorage.getItem('cc-haha-open-tabs') || '{}')).toEqual({
      openTabs: [
        { sessionId: '__market__', title: 'Market', type: 'market' },
      ],
      activeTabId: '__market__',
    })
  })

  test('upgrades a frozen schema-5 install with retired Trace tabs and Settings entry', () => {
    // Exactly what a schema-5 build persisted with the Trace list open, two
    // per-session trace tabs (one of whose sessions also has a chat tab), and
    // a trace tab focused. The Trace page is gone; traces live in the chat's
    // 轨迹 view, so a trace tab must reopen as its session's chat tab.
    localStorage.setItem(DESKTOP_PERSISTENCE_VERSION_KEY, '5')
    localStorage.setItem('cc-haha-open-tabs', JSON.stringify({
      openTabs: [
        { sessionId: 'session-a', title: 'Chat A', type: 'session' },
        { sessionId: '__traces__', title: 'Traces', type: 'traces' },
        { sessionId: '__trace__session-a', title: 'Chat A', type: 'trace', traceSessionId: 'session-a' },
        { sessionId: '__trace__session-b', title: 'Chat B', type: 'trace', traceSessionId: 'session-b' },
        { sessionId: '__settings__', title: 'Settings', type: 'settings' },
      ],
      activeTabId: '__trace__session-b',
    }))
    localStorage.setItem('cc-haha-active-settings-tab', 'trace')

    const report = runDesktopPersistenceMigrations()

    const expected = {
      openTabs: [
        { sessionId: 'session-a', title: 'Chat A', type: 'session' },
        { sessionId: 'session-b', title: 'Chat B', type: 'session' },
        { sessionId: '__settings__', title: 'Settings', type: 'settings' },
      ],
      activeTabId: 'session-b',
    }
    expect(JSON.parse(localStorage.getItem('cc-haha-open-tabs')!)).toEqual(expected)
    expect(localStorage.getItem('cc-haha-active-settings-tab')).toBe('general')
    expect(report.migratedKeys).toContain('cc-haha-active-settings-tab')
    expect(localStorage.getItem(DESKTOP_PERSISTENCE_VERSION_KEY)).toBe(String(CURRENT_DESKTOP_PERSISTENCE_SCHEMA_VERSION))

    // Idempotent: a second launch leaves both keys alone.
    const second = runDesktopPersistenceMigrations()
    expect(JSON.parse(localStorage.getItem('cc-haha-open-tabs')!)).toEqual(expected)
    expect(second.migratedKeys).not.toContain('cc-haha-active-settings-tab')
  })

  test.each([
    ['the Trace list', '__traces__'],
    ['an unresolvable trace tab', '__trace__'],
  ])('falls back to the first surviving tab when %s was focused', (_label, activeTabId) => {
    localStorage.setItem('cc-haha-open-tabs', JSON.stringify({
      openTabs: [
        { sessionId: '__traces__', title: 'Traces', type: 'traces' },
        { sessionId: '__trace__', title: 'Broken', type: 'trace' },
        { sessionId: 'session-a', title: 'Chat A', type: 'session' },
      ],
      activeTabId,
    }))

    runDesktopPersistenceMigrations()

    expect(JSON.parse(localStorage.getItem('cc-haha-open-tabs')!)).toEqual({
      openTabs: [{ sessionId: 'session-a', title: 'Chat A', type: 'session' }],
      activeTabId: 'session-a',
    })
  })

  test('drops the open-tabs key when only retired Trace tabs were open', () => {
    localStorage.setItem('cc-haha-open-tabs', JSON.stringify({
      openTabs: [{ sessionId: '__traces__', title: 'Traces', type: 'traces' }],
      activeTabId: '__traces__',
    }))

    runDesktopPersistenceMigrations()

    expect(localStorage.getItem('cc-haha-open-tabs')).toBeNull()
  })

  test('canonicalizes mismatched persisted special tab ids and types during startup migration', () => {
    window.localStorage.setItem('cc-haha-open-tabs', JSON.stringify({
      openTabs: [
        { sessionId: '__settings__', title: 'Settings', type: 'market' },
        { sessionId: '__market__', title: 'Skills', type: 'settings' },
      ],
      activeTabId: '__settings__',
    }))

    runDesktopPersistenceMigrations()

    expect(JSON.parse(window.localStorage.getItem('cc-haha-open-tabs') || '{}')).toEqual({
      openTabs: [
        { sessionId: '__settings__', title: 'Settings', type: 'settings' },
        { sessionId: '__market__', title: 'Skills', type: 'market' },
      ],
      activeTabId: '__settings__',
    })
  })

  test('filters stale session runtime selections without clearing unrelated keys', () => {
    window.localStorage.setItem('unrelated-user-key', 'keep')
    window.localStorage.setItem('cc-haha-session-runtime', JSON.stringify({
      good: { providerId: null, modelId: 'claude-sonnet' },
      alsoGood: { providerId: 'openai-official', modelId: 'gpt-5.6-sol', effortLevel: 'xhigh' },
      bad: { providerId: 'provider-2' },
    }))

    runDesktopPersistenceMigrations()

    expect(JSON.parse(window.localStorage.getItem('cc-haha-session-runtime') || '{}')).toEqual({
      alsoGood: { providerId: 'openai-official', modelId: 'gpt-5.6-sol', effortLevel: 'xhigh' },
      good: { providerId: null, modelId: 'claude-sonnet' },
    })
    expect(window.localStorage.getItem('unrelated-user-key')).toBe('keep')
  })

  test('removes malformed known keys without throwing during startup', () => {
    window.localStorage.setItem('cc-haha-open-tabs', '{"openTabs":')
    window.localStorage.setItem('cc-haha-theme', 'sepia')

    const report = runDesktopPersistenceMigrations()

    expect(report.migratedKeys).toContain('cc-haha-open-tabs')
    expect(report.migratedKeys).toContain('cc-haha-theme')
    expect(window.localStorage.getItem('cc-haha-open-tabs')).toBeNull()
    expect(window.localStorage.getItem('cc-haha-theme')).toBeNull()
  })

  test('preserves the pure white theme as a valid persisted theme', () => {
    window.localStorage.setItem('cc-haha-theme', 'white')

    const report = runDesktopPersistenceMigrations()

    expect(report.migratedKeys).not.toContain('cc-haha-theme')
    expect(window.localStorage.getItem('cc-haha-theme')).toBe('white')
  })

  test('forward-migrates all legacy light themes to white instead of resetting them', () => {
    for (const legacyLight of ['light', 'paper', 'warm-classic', 'celadon']) {
      window.localStorage.setItem('cc-haha-theme', legacyLight)

      const report = runDesktopPersistenceMigrations()

      expect(report.migratedKeys, legacyLight).toContain('cc-haha-theme')
      expect(window.localStorage.getItem('cc-haha-theme'), legacyLight).toBe('white')
    }
  })

  test('forward-migrates all legacy dark themes to dark instead of resetting them', () => {
    for (const legacyDark of ['ink-blue', 'neutral-dark']) {
      window.localStorage.setItem('cc-haha-theme', legacyDark)

      const report = runDesktopPersistenceMigrations()

      expect(report.migratedKeys, legacyDark).toContain('cc-haha-theme')
      expect(window.localStorage.getItem('cc-haha-theme'), legacyDark).toBe('dark')
    }
  })

  test('applies legacy theme migrations to the light and dark halves of follow-the-system', () => {
    window.localStorage.setItem('cc-haha-light-theme', 'light')
    window.localStorage.setItem('cc-haha-dark-theme', 'ink-blue')

    const report = runDesktopPersistenceMigrations()

    expect(report.migratedKeys).toContain('cc-haha-light-theme')
    expect(report.migratedKeys).toContain('cc-haha-dark-theme')
    expect(window.localStorage.getItem('cc-haha-light-theme')).toBe('white')
    expect(window.localStorage.getItem('cc-haha-dark-theme')).toBe('dark')
  })

  test('preserves both canonical Direction C palettes', () => {
    for (const theme of ['white', 'dark']) {
      window.localStorage.setItem('cc-haha-theme', theme)

      const report = runDesktopPersistenceMigrations()

      expect(report.migratedKeys, `${theme} should survive startup migration`).not.toContain('cc-haha-theme')
      expect(window.localStorage.getItem('cc-haha-theme')).toBe(theme)
    }
  })

  test.each([undefined, '4', '6', String(CURRENT_DESKTOP_PERSISTENCE_SCHEMA_VERSION)])('migrates neutral dark to dark with schema %s and keeps migration idempotent', (schema) => {
    if (schema !== undefined) localStorage.setItem(DESKTOP_PERSISTENCE_VERSION_KEY, schema)
    localStorage.setItem('cc-haha-theme', 'neutral-dark')
    localStorage.setItem('cc-haha-follow-system-theme', '1')
    localStorage.setItem('cc-haha-light-theme', 'light')
    localStorage.setItem('cc-haha-dark-theme', 'neutral-dark')
    localStorage.setItem('unrelated-user-key', 'keep')
    runDesktopPersistenceMigrations()

    expect(localStorage.getItem('cc-haha-theme')).toBe('dark')
    expect(localStorage.getItem('cc-haha-follow-system-theme')).toBe('1')
    expect(localStorage.getItem('cc-haha-light-theme')).toBe('white')
    expect(localStorage.getItem('cc-haha-dark-theme')).toBe('dark')
    expect(localStorage.getItem('unrelated-user-key')).toBe('keep')
    expect(runDesktopPersistenceMigrations().migratedKeys).toEqual([])
  })

  test('drops a malformed follow-the-system flag rather than reading it as opted in', () => {
    // Anything but 0/1 has to go: an unset flag is how a fresh install is
    // recognised, and a junk value would make that inference unpredictable.
    window.localStorage.setItem('cc-haha-follow-system-theme', 'yes')
    // A dark palette is not a valid light half, and vice versa.
    window.localStorage.setItem('cc-haha-light-theme', 'ink-blue')
    window.localStorage.setItem('cc-haha-dark-theme', 'celadon')

    const report = runDesktopPersistenceMigrations()

    expect(report.migratedKeys).toContain('cc-haha-follow-system-theme')
    expect(report.migratedKeys).toContain('cc-haha-light-theme')
    expect(report.migratedKeys).toContain('cc-haha-dark-theme')
    expect(window.localStorage.getItem('cc-haha-follow-system-theme')).toBeNull()
    expect(window.localStorage.getItem('cc-haha-light-theme')).toBeNull()
    expect(window.localStorage.getItem('cc-haha-dark-theme')).toBeNull()
  })

  test('preserves a valid follow-the-system flag and both ground preferences', () => {
    window.localStorage.setItem('cc-haha-follow-system-theme', '1')
    window.localStorage.setItem('cc-haha-light-theme', 'white')
    window.localStorage.setItem('cc-haha-dark-theme', 'dark')

    const report = runDesktopPersistenceMigrations()

    expect(report.migratedKeys).not.toContain('cc-haha-follow-system-theme')
    expect(report.migratedKeys).not.toContain('cc-haha-light-theme')
    expect(report.migratedKeys).not.toContain('cc-haha-dark-theme')
    expect(window.localStorage.getItem('cc-haha-follow-system-theme')).toBe('1')
    expect(window.localStorage.getItem('cc-haha-light-theme')).toBe('white')
    expect(window.localStorage.getItem('cc-haha-dark-theme')).toBe('dark')
  })

  test('preserves every supported locale during startup migration', () => {
    for (const locale of ['en', 'zh', 'zh-TW', 'jp', 'kr']) {
      window.localStorage.setItem('cc-haha-locale', locale)

      const report = runDesktopPersistenceMigrations()

      expect(report.migratedKeys).not.toContain('cc-haha-locale')
      expect(window.localStorage.getItem('cc-haha-locale')).toBe(locale)
    }
  })

  test('preserves valid app zoom and removes invalid app zoom values', () => {
    window.localStorage.setItem('cc-haha-app-zoom', '1.2')

    const validReport = runDesktopPersistenceMigrations()

    expect(validReport.migratedKeys).not.toContain('cc-haha-app-zoom')
    expect(window.localStorage.getItem('cc-haha-app-zoom')).toBe('1.2')

    window.localStorage.setItem('cc-haha-app-zoom', '4')

    const invalidReport = runDesktopPersistenceMigrations()

    expect(invalidReport.migratedKeys).toContain('cc-haha-app-zoom')
    expect(window.localStorage.getItem('cc-haha-app-zoom')).toBeNull()
  })

  test('migrates the legacy UI zoom key into app zoom storage', () => {
    window.localStorage.setItem('cc-haha-ui-zoom', '1.25')

    const report = runDesktopPersistenceMigrations()

    expect(report.migratedKeys).toEqual(expect.arrayContaining([
      'cc-haha-app-zoom',
      'cc-haha-ui-zoom',
    ]))
    expect(window.localStorage.getItem('cc-haha-app-zoom')).toBe('1.25')
    expect(window.localStorage.getItem('cc-haha-ui-zoom')).toBeNull()
  })

  test('does not throw if schema version persistence is blocked', () => {
    const storage = {
      getItem: window.localStorage.getItem.bind(window.localStorage),
      removeItem: window.localStorage.removeItem.bind(window.localStorage),
      setItem: (key: string, value: string) => {
        if (key === DESKTOP_PERSISTENCE_VERSION_KEY) {
          throw new Error('storage blocked')
        }
        window.localStorage.setItem(key, value)
      },
    }

    expect(() => runDesktopPersistenceMigrations(storage)).not.toThrow()
    expect(runDesktopPersistenceMigrations(storage).migratedKeys).toContain(DESKTOP_PERSISTENCE_VERSION_KEY)
  })

  test('does not throw if storage reads and writes are blocked', () => {
    const storage = {
      getItem: () => {
        throw new Error('storage unavailable')
      },
      removeItem: () => {
        throw new Error('storage unavailable')
      },
      setItem: () => {
        throw new Error('storage unavailable')
      },
    }

    const report = runDesktopPersistenceMigrations(storage)

    expect(report.migratedKeys).toEqual(expect.arrayContaining([
      'cc-haha-open-tabs',
      'cc-haha-session-runtime',
      'cc-haha-theme',
      'cc-haha-locale',
      'cc-haha-app-zoom',
      DESKTOP_PERSISTENCE_VERSION_KEY,
    ]))
  })
  test('keeps a schema-1 install usable: no workspace key means nothing to migrate', () => {
    window.localStorage.setItem('cc-haha-open-tabs', JSON.stringify({
      openTabs: [{ sessionId: 'session-1', title: 'Chat', type: 'session' }],
      activeTabId: 'session-1',
    }))
    window.localStorage.setItem('cc-haha-theme', 'ink-blue')

    const report = runDesktopPersistenceMigrations()

    expect(report.migratedKeys).not.toContain('cc-haha.workspace')
    expect(window.localStorage.getItem('cc-haha.workspace')).toBeNull()
    // The schema-1 keys a v0.6.2 install carries must survive (with legacy dark theme migrated to dark).
    expect(window.localStorage.getItem('cc-haha-theme')).toBe('dark')
    expect(JSON.parse(window.localStorage.getItem('cc-haha-open-tabs')!).openTabs).toHaveLength(1)
    expect(window.localStorage.getItem(DESKTOP_PERSISTENCE_VERSION_KEY)).toBe(String(CURRENT_DESKTOP_PERSISTENCE_SCHEMA_VERSION))
  })

  test('leaves a workspace entry written by a newer schema untouched', () => {
    const future = JSON.stringify({
      version: WORKSPACE_STORAGE_VERSION + 1,
      sessions: { s1: { tabs: [{ kind: 'file', id: 'f1', path: 'a.ts' }] } },
    })
    window.localStorage.setItem('cc-haha.workspace', future)

    const report = runDesktopPersistenceMigrations()

    // The hydrator already refuses an unknown version. Deleting it here would
    // mean a single downgrade launch permanently discards the workspace the
    // newer build is still using.
    expect(report.migratedKeys).not.toContain('cc-haha.workspace')
    expect(window.localStorage.getItem('cc-haha.workspace')).toBe(future)
  })

  test('preserves a frozen size-only workspace through startup migration, hydration and writing', () => {
    // Closing the last workspace tab writes this valid v2 document. Startup
    // used to delete it before the persistence bridge could restore its sizes.
    const frozen = JSON.stringify({
      version: 2,
      sideWidth: 972,
      bottomHeight: 356,
      sessions: {},
      futureMetadata: { keep: true },
    })
    localStorage.setItem(DESKTOP_PERSISTENCE_VERSION_KEY, String(CURRENT_DESKTOP_PERSISTENCE_SCHEMA_VERSION))
    localStorage.setItem('cc-haha.workspace', frozen)

    const migration = runDesktopPersistenceMigrations()

    expect(migration.migratedKeys).not.toContain('cc-haha.workspace')
    expect(localStorage.getItem('cc-haha.workspace')).toBe(frozen)
    const restored = hydrateWorkspace(readWorkspaceStorage(localStorage), (prefix) => `${prefix}-restored`)
    expect(restored).toEqual({ bySession: {}, sideWidth: 972, bottomHeight: 356 })

    writeWorkspaceStorage(localStorage, serializeWorkspace(restored.bySession, restored))
    const written = localStorage.getItem('cc-haha.workspace')
    expect(JSON.parse(written!)).toEqual({
      version: WORKSPACE_STORAGE_VERSION,
      sideWidth: 972,
      bottomHeight: 356,
      sessions: {},
    })
    // A second startup must retain the same preference even with no tabs.
    expect(runDesktopPersistenceMigrations().migratedKeys).not.toContain('cc-haha.workspace')
    expect(localStorage.getItem('cc-haha.workspace')).toBe(written)
  })

  test('keeps workspace sizes when startup removes the last stale host-resource tab', () => {
    localStorage.setItem('cc-haha.workspace', JSON.stringify({
      version: 2,
      sideWidth: 980,
      bottomHeight: 360,
      futureMetadata: { keep: true },
      sessions: {
        s1: {
          tabs: [{ kind: 'terminal', id: 't1', runtimeId: 'stale-pty', cwd: '/fixture' }],
        },
      },
    }))

    const migration = runDesktopPersistenceMigrations()

    expect(migration.migratedKeys).toContain('cc-haha.workspace')
    expect(readWorkspaceStorage(localStorage)).toEqual({
      version: WORKSPACE_STORAGE_VERSION,
      sideWidth: 980,
      bottomHeight: 360,
      futureMetadata: { keep: true },
      sessions: {},
    })
    const restored = hydrateWorkspace(readWorkspaceStorage(localStorage), (prefix) => `${prefix}-restored`)
    expect(restored).toEqual({ bySession: {}, sideWidth: 980, bottomHeight: 360 })
    writeWorkspaceStorage(localStorage, serializeWorkspace(restored.bySession, restored))
    const written = localStorage.getItem('cc-haha.workspace')
    runDesktopPersistenceMigrations()
    expect(localStorage.getItem('cc-haha.workspace')).toBe(written)
  })

  test.each([
    { sideWidth: '972', bottomHeight: 356 },
    { sideWidth: null, bottomHeight: 356 },
    { sideWidth: 972, bottomHeight: null },
    { sideWidth: 0, bottomHeight: 356 },
    { sideWidth: -972, bottomHeight: 356 },
    { sideWidth: 972, bottomHeight: -356 },
    {},
  ])('removes an empty workspace without valid stored sizes: %j', (sizes) => {
    localStorage.setItem('cc-haha.workspace', JSON.stringify({
      version: WORKSPACE_STORAGE_VERSION,
      sessions: {},
      ...sizes,
    }))

    expect(runDesktopPersistenceMigrations().migratedKeys).toContain('cc-haha.workspace')
    expect(localStorage.getItem('cc-haha.workspace')).toBeNull()
  })

  test.each([
    '{"version":2,"sideWidth":1e999,"bottomHeight":356,"sessions":{}}',
    '{"version":2,"sideWidth":972,"bottomHeight":1e999,"sessions":{}}',
  ])('removes an empty workspace with a non-finite JSON number: %s', (raw) => {
    localStorage.setItem('cc-haha.workspace', raw)

    expect(runDesktopPersistenceMigrations().migratedKeys).toContain('cc-haha.workspace')
    expect(localStorage.getItem('cc-haha.workspace')).toBeNull()
  })

  test('leaves a future size-only workspace untouched even when its size format is unknown', () => {
    const future = JSON.stringify({
      version: WORKSPACE_STORAGE_VERSION + 1,
      sessions: {},
      sideWidth: { futureUnit: 70 },
      bottomHeight: 'future-format',
    })
    localStorage.setItem('cc-haha.workspace', future)

    expect(runDesktopPersistenceMigrations().migratedKeys).not.toContain('cc-haha.workspace')
    expect(localStorage.getItem('cc-haha.workspace')).toBe(future)
  })

  test('upgrades workspace v1 without losing the Files launcher, turns, or unknown metadata', () => {
    window.localStorage.setItem(DESKTOP_PERSISTENCE_VERSION_KEY, '2')
    window.localStorage.setItem('cc-haha.workspace', JSON.stringify({
      version: 1,
      futureMetadata: { keep: true },
      sessions: {
        s1: {
          layout: 'full',
          activeSideTabId: 'files',
          futureSetting: 42,
          tabs: [
            { kind: 'file', id: 'files', path: '', preview: true },
            { kind: 'review', id: 'review', source: { kind: 'turn', turnKey: 'message-1' }, selectedPath: 'a.ts' },
          ],
        },
      },
    }))

    runDesktopPersistenceMigrations()
    const stored = JSON.parse(window.localStorage.getItem('cc-haha.workspace')!)
    expect(stored).toMatchObject({
      version: WORKSPACE_STORAGE_VERSION,
      futureMetadata: { keep: true },
      sessions: {
        s1: {
          layout: 'full',
          activeSideTabId: 'files',
          futureSetting: 42,
          tabs: [
            { id: 'files', path: '', preview: true },
            { id: 'review', source: { kind: 'turn', turnKey: 'message-1' }, viewedPaths: [] },
          ],
        },
      },
    })
    expect(window.localStorage.getItem(DESKTOP_PERSISTENCE_VERSION_KEY))
      .toBe(String(CURRENT_DESKTOP_PERSISTENCE_SCHEMA_VERSION))
    const once = window.localStorage.getItem('cc-haha.workspace')
    runDesktopPersistenceMigrations()
    expect(window.localStorage.getItem('cc-haha.workspace')).toBe(once)
  })

  test('strips tab entries that name a host resource the previous run owned', () => {
    window.localStorage.setItem('cc-haha.workspace', JSON.stringify({
      version: 1,
      sideWidth: 860,
      bottomHeight: 420,
      sessions: {
        s1: {
          layout: 'split',
          bottomOpen: false,
          activeSideTabId: 'f1',
          activeBottomTabId: null,
          nextTerminalOrdinal: 2,
          tabs: [
            { kind: 'file', id: 'f1', preview: false, path: 'a.ts' },
            { kind: 'terminal', id: 't1', dock: 'side', cwd: '/repo', ordinal: 1, runtimeId: 'stale-pty' },
            { kind: 'browser', id: 'b1', preview: false, storageId: 'p1', restoreUrl: null, title: null, browserTabId: 'stale-view' },
          ],
        },
      },
    }))

    const report = runDesktopPersistenceMigrations()

    expect(report.migratedKeys).toContain('cc-haha.workspace')
    const stored = JSON.parse(window.localStorage.getItem('cc-haha.workspace')!)
    expect(stored.sessions.s1.tabs.map((tab: { id: string }) => tab.id)).toEqual(['f1'])
  })

  test('removes a corrupt workspace entry rather than throwing at startup', () => {
    window.localStorage.setItem('cc-haha.workspace', '{not json')

    const report = runDesktopPersistenceMigrations()

    expect(report.migratedKeys).toContain('cc-haha.workspace')
    expect(window.localStorage.getItem('cc-haha.workspace')).toBeNull()
  })

  test('upgrades a frozen schema-7 install and normalizes Antigravity preferences idempotently', () => {
    window.localStorage.setItem(DESKTOP_PERSISTENCE_VERSION_KEY, '7')
    window.localStorage.setItem('unrelated-user-key', 'keep')

    const report = runDesktopPersistenceMigrations()
    expect(window.localStorage.getItem(DESKTOP_PERSISTENCE_VERSION_KEY)).toBe(String(CURRENT_DESKTOP_PERSISTENCE_SCHEMA_VERSION))
    expect(window.localStorage.getItem('unrelated-user-key')).toBe('keep')
    expect(window.localStorage.getItem(ANTIGRAVITY_ENABLED_STORAGE_KEY)).toBeNull()
    expect(report.migratedKeys).not.toContain(ANTIGRAVITY_ENABLED_STORAGE_KEY)

    // Preserves valid Antigravity preferences
    window.localStorage.setItem(ANTIGRAVITY_ENABLED_STORAGE_KEY, '0')
    window.localStorage.setItem(ANTIGRAVITY_LAST_ENGINE_STORAGE_KEY, 'antigravity')
    window.localStorage.setItem(ANTIGRAVITY_LAST_SELECTION_STORAGE_KEY, JSON.stringify({ modelId: 'gemini-3.8-pro', effortLevel: 'high' }))
    expect(runDesktopPersistenceMigrations().migratedKeys).toEqual([])
    expect(window.localStorage.getItem(ANTIGRAVITY_ENABLED_STORAGE_KEY)).toBe('0')
    expect(window.localStorage.getItem(ANTIGRAVITY_LAST_ENGINE_STORAGE_KEY)).toBe('antigravity')
    expect(JSON.parse(window.localStorage.getItem(ANTIGRAVITY_LAST_SELECTION_STORAGE_KEY)!)).toEqual({
      modelId: 'gemini-3.8-pro',
      effortLevel: 'high',
    })

    // Drops malformed Antigravity preference values cleanly
    window.localStorage.setItem(ANTIGRAVITY_ENABLED_STORAGE_KEY, 'maybe')
    window.localStorage.setItem(ANTIGRAVITY_LAST_ENGINE_STORAGE_KEY, 'unknown')
    window.localStorage.setItem(ANTIGRAVITY_LAST_SELECTION_STORAGE_KEY, '{bad')
    const cleaned = runDesktopPersistenceMigrations()
    expect(cleaned.migratedKeys).toEqual(expect.arrayContaining([
      ANTIGRAVITY_ENABLED_STORAGE_KEY,
      ANTIGRAVITY_LAST_ENGINE_STORAGE_KEY,
      ANTIGRAVITY_LAST_SELECTION_STORAGE_KEY,
    ]))
    expect(window.localStorage.getItem(ANTIGRAVITY_ENABLED_STORAGE_KEY)).toBeNull()
    expect(window.localStorage.getItem(ANTIGRAVITY_LAST_ENGINE_STORAGE_KEY)).toBeNull()
    expect(window.localStorage.getItem(ANTIGRAVITY_LAST_SELECTION_STORAGE_KEY)).toBeNull()
    expect(runDesktopPersistenceMigrations().migratedKeys).toEqual([])
  })

  test('upgrades schema-8 per-profile remote tabs into independent slots and drops malformed buckets idempotently', () => {
    window.localStorage.setItem(DESKTOP_PERSISTENCE_VERSION_KEY, '8')
    window.localStorage.setItem('cc-haha-server-profile-tabs', JSON.stringify({
      'srv-ubuntu': {
        openTabs: [
          { sessionId: 'remote-session-1', title: 'Remote Task' },
          { sessionId: '__terminal__old', title: 'Old Terminal', type: 'terminal' },
          { sessionId: '__connectors__', title: 'Connectors', type: 'connectors' },
        ],
        activeTabId: '__connectors__',
      },
      local: {
        openTabs: [{ sessionId: 'should-not-duplicate-local', title: 'Local' }],
        activeTabId: 'should-not-duplicate-local',
      },
      'srv-corrupt': 'not-an-object',
    }))

    const report = runDesktopPersistenceMigrations()
    expect(window.localStorage.getItem(DESKTOP_PERSISTENCE_VERSION_KEY)).toBe(String(CURRENT_DESKTOP_PERSISTENCE_SCHEMA_VERSION))
    expect(report.migratedKeys).toContain('cc-haha-server-profile-tabs')
    expect(JSON.parse(window.localStorage.getItem(serverProfileTabsStorageKey('srv-ubuntu'))!)).toEqual({
      openTabs: [
        { sessionId: 'remote-session-1', title: 'Remote Task', type: 'session' },
        { sessionId: '__market__', title: 'Connectors', type: 'market' },
      ],
      activeTabId: '__market__',
    })
    // The shared map is gone, so a tab closed after the upgrade cannot come
    // back from a stale copy on the next launch.
    expect(window.localStorage.getItem('cc-haha-server-profile-tabs')).toBeNull()
    // `local` keeps its own key and the corrupt bucket never got a slot.
    expect(window.localStorage.getItem(serverProfileTabsStorageKey('local'))).toBeNull()
    expect(window.localStorage.getItem(serverProfileTabsStorageKey('srv-corrupt'))).toBeNull()

    // Idempotent on second run
    expect(runDesktopPersistenceMigrations().migratedKeys).toEqual([])
  })

  test('splits a shared remote tab map into one slot per profile and keeps both profiles intact', () => {
    window.localStorage.setItem(DESKTOP_PERSISTENCE_VERSION_KEY, '14')
    window.localStorage.setItem('cc-haha-server-profile-tabs', JSON.stringify({
      'srv-ubuntu': {
        openTabs: [{ sessionId: 'ubuntu-session', title: 'Ubuntu Task', type: 'session' }],
        activeTabId: 'ubuntu-session',
      },
      'srv-mac': {
        openTabs: [{ sessionId: 'mac-session', title: 'Mac Task', type: 'session' }],
        activeTabId: 'mac-session',
      },
    }))

    runDesktopPersistenceMigrations()

    expect(JSON.parse(window.localStorage.getItem(serverProfileTabsStorageKey('srv-ubuntu'))!)).toEqual({
      openTabs: [{ sessionId: 'ubuntu-session', title: 'Ubuntu Task', type: 'session' }],
      activeTabId: 'ubuntu-session',
    })
    expect(JSON.parse(window.localStorage.getItem(serverProfileTabsStorageKey('srv-mac'))!)).toEqual({
      openTabs: [{ sessionId: 'mac-session', title: 'Mac Task', type: 'session' }],
      activeTabId: 'mac-session',
    })
  })

  test('drops an unparsable shared remote tab map without touching per-profile slots', () => {
    window.localStorage.setItem(DESKTOP_PERSISTENCE_VERSION_KEY, '14')
    const ubuntuTabs = JSON.stringify({
      openTabs: [{ sessionId: 'ubuntu-session', title: 'Ubuntu Task', type: 'session' }],
      activeTabId: 'ubuntu-session',
    })
    window.localStorage.setItem(serverProfileTabsStorageKey('srv-ubuntu'), ubuntuTabs)
    window.localStorage.setItem('cc-haha-server-profile-tabs', '{not json')

    const report = runDesktopPersistenceMigrations()

    expect(report.migratedKeys).toContain('cc-haha-server-profile-tabs')
    expect(window.localStorage.getItem('cc-haha-server-profile-tabs')).toBeNull()
    expect(window.localStorage.getItem(serverProfileTabsStorageKey('srv-ubuntu'))).toBe(ubuntuTabs)
  })

  test('pins the per-profile key builder shared by the store and the migration', () => {
    expect(serverProfileTabsStorageKey('srv-ubuntu')).toBe('cc-haha-server-profile-tabs:srv-ubuntu')
    expect(serverProfileTabsStorageKeyFromStore('srv-ubuntu')).toBe(
      serverProfileTabsStorageKey('srv-ubuntu'),
    )
  })

  test('upgrades a frozen schema-9 install with completion sound off, preserves explicit opt-in, and normalizes invalid values', () => {
    window.localStorage.setItem(DESKTOP_PERSISTENCE_VERSION_KEY, '9')
    window.localStorage.setItem('cc-haha-theme', 'white')
    window.localStorage.setItem(PREVENT_SLEEP_STORAGE_KEY, '0')
    window.localStorage.setItem('unrelated-user-key', 'keep')

    const report = runDesktopPersistenceMigrations()
    expect(window.localStorage.getItem(DESKTOP_PERSISTENCE_VERSION_KEY)).toBe(String(CURRENT_DESKTOP_PERSISTENCE_SCHEMA_VERSION))
    expect(report.migratedKeys).toContain(COMPLETION_SOUND_STORAGE_KEY)
    expect(window.localStorage.getItem(COMPLETION_SOUND_STORAGE_KEY)).toBe('0')
    expect(window.localStorage.getItem('unrelated-user-key')).toBe('keep')

    // Idempotent on second run
    expect(runDesktopPersistenceMigrations().migratedKeys).toEqual([])

    // Preserves explicit opt-in ('1')
    window.localStorage.setItem(COMPLETION_SOUND_STORAGE_KEY, '1')
    expect(runDesktopPersistenceMigrations().migratedKeys).toEqual([])
    expect(window.localStorage.getItem(COMPLETION_SOUND_STORAGE_KEY)).toBe('1')

    // Normalizes malformed values back to '0'
    window.localStorage.setItem(COMPLETION_SOUND_STORAGE_KEY, 'true')
    const normalized = runDesktopPersistenceMigrations()
    expect(normalized.migratedKeys).toContain(COMPLETION_SOUND_STORAGE_KEY)
    expect(window.localStorage.getItem(COMPLETION_SOUND_STORAGE_KEY)).toBe('0')
  })

  test('upgrades a frozen schema-10 install with compact default, preserves explicit detailed mode, and drops invalid values', () => {
    window.localStorage.setItem(DESKTOP_PERSISTENCE_VERSION_KEY, '10')
    window.localStorage.setItem('cc-haha-theme', 'white')
    window.localStorage.setItem(PREVENT_SLEEP_STORAGE_KEY, '0')
    window.localStorage.setItem(COMPLETION_SOUND_STORAGE_KEY, '0')
    window.localStorage.setItem('unrelated-user-key', 'keep')

    const report = runDesktopPersistenceMigrations()
    expect(window.localStorage.getItem(DESKTOP_PERSISTENCE_VERSION_KEY)).toBe(String(CURRENT_DESKTOP_PERSISTENCE_SCHEMA_VERSION))
    expect(report.migratedKeys).not.toContain(ACTIVITY_DISPLAY_MODE_STORAGE_KEY)
    expect(window.localStorage.getItem(ACTIVITY_DISPLAY_MODE_STORAGE_KEY)).toBeNull()
    expect(window.localStorage.getItem('unrelated-user-key')).toBe('keep')

    // Idempotent on second run
    expect(runDesktopPersistenceMigrations().migratedKeys).toEqual([])

    // Preserves explicit user choices
    for (const choice of ['compact', 'detailed']) {
      window.localStorage.setItem(ACTIVITY_DISPLAY_MODE_STORAGE_KEY, choice)
      expect(runDesktopPersistenceMigrations().migratedKeys).toEqual([])
      expect(window.localStorage.getItem(ACTIVITY_DISPLAY_MODE_STORAGE_KEY)).toBe(choice)
    }

    // Removes malformed values back to default unset
    window.localStorage.setItem(ACTIVITY_DISPLAY_MODE_STORAGE_KEY, 'verbose')
    const cleaned = runDesktopPersistenceMigrations()
    expect(cleaned.migratedKeys).toContain(ACTIVITY_DISPLAY_MODE_STORAGE_KEY)
    expect(window.localStorage.getItem(ACTIVITY_DISPLAY_MODE_STORAGE_KEY)).toBeNull()
    expect(runDesktopPersistenceMigrations().migratedKeys).toEqual([])
  })

  test('upgrades a frozen schema-11 install with sidebar position unset, preserves left/right, and drops invalid values', () => {
    window.localStorage.setItem(DESKTOP_PERSISTENCE_VERSION_KEY, '11')
    window.localStorage.setItem('cc-haha-theme', 'white')
    window.localStorage.setItem(PREVENT_SLEEP_STORAGE_KEY, '0')
    window.localStorage.setItem(COMPLETION_SOUND_STORAGE_KEY, '0')
    window.localStorage.setItem(ACTIVITY_DISPLAY_MODE_STORAGE_KEY, 'detailed')
    window.localStorage.setItem('unrelated-user-key', 'keep')

    const report = runDesktopPersistenceMigrations()
    expect(window.localStorage.getItem(DESKTOP_PERSISTENCE_VERSION_KEY)).toBe(String(CURRENT_DESKTOP_PERSISTENCE_SCHEMA_VERSION))
    expect(report.migratedKeys).not.toContain(SIDEBAR_POSITION_STORAGE_KEY)
    expect(window.localStorage.getItem(SIDEBAR_POSITION_STORAGE_KEY)).toBeNull()
    expect(window.localStorage.getItem(ACTIVITY_DISPLAY_MODE_STORAGE_KEY)).toBe('detailed')
    expect(window.localStorage.getItem('unrelated-user-key')).toBe('keep')

    // Preserves valid 'left' and 'right' selections idempotently.
    for (const valid of ['left', 'right'] as const) {
      window.localStorage.setItem(SIDEBAR_POSITION_STORAGE_KEY, valid)
      expect(runDesktopPersistenceMigrations().migratedKeys).toEqual([])
      expect(window.localStorage.getItem(SIDEBAR_POSITION_STORAGE_KEY)).toBe(valid)
    }

    // Strips invalid values so the store falls back cleanly to 'left'.
    window.localStorage.setItem(SIDEBAR_POSITION_STORAGE_KEY, 'top')
    const normalized = runDesktopPersistenceMigrations()
    expect(normalized.migratedKeys).toContain(SIDEBAR_POSITION_STORAGE_KEY)
    expect(window.localStorage.getItem(SIDEBAR_POSITION_STORAGE_KEY)).toBeNull()
    expect(runDesktopPersistenceMigrations().migratedKeys).toEqual([])
  })

  test('upgrades a frozen schema-12 install with legacy open-target preferences, preserves choices and future schemas', () => {
    window.localStorage.setItem(DESKTOP_PERSISTENCE_VERSION_KEY, '12')
    window.localStorage.setItem(COMPLETION_SOUND_STORAGE_KEY, '0')
    window.localStorage.setItem(PREVENT_SLEEP_STORAGE_KEY, '0')
    window.localStorage.setItem(ACTIVITY_DISPLAY_MODE_STORAGE_KEY, 'compact')
    window.localStorage.setItem(SIDEBAR_POSITION_STORAGE_KEY, 'left')
    window.localStorage.setItem(OPEN_TARGET_PREFERENCES_STORAGE_KEY, JSON.stringify({
      version: 1,
      editorTargetId: 'vscode',
      extraMetadata: 'keep',
    }))
    window.localStorage.setItem('unrelated-user-key', 'keep')

    const report = runDesktopPersistenceMigrations()
    expect(window.localStorage.getItem(DESKTOP_PERSISTENCE_VERSION_KEY)).toBe(String(CURRENT_DESKTOP_PERSISTENCE_SCHEMA_VERSION))
    expect(report.migratedKeys).toContain(OPEN_TARGET_PREFERENCES_STORAGE_KEY)
    expect(JSON.parse(window.localStorage.getItem(OPEN_TARGET_PREFERENCES_STORAGE_KEY)!)).toEqual({
      version: 1,
      editorTargetId: 'vscode',
      fileLinkOpenMode: 'workspace',
      extraMetadata: 'keep',
    })
    expect(window.localStorage.getItem(ACTIVITY_DISPLAY_MODE_STORAGE_KEY)).toBe('compact')
    expect(window.localStorage.getItem(SIDEBAR_POSITION_STORAGE_KEY)).toBe('left')
    expect(window.localStorage.getItem('unrelated-user-key')).toBe('keep')

    // Idempotent on second run
    expect(runDesktopPersistenceMigrations().migratedKeys).toEqual([])

    // Preserves explicit user choices ('system' / 'fileManager')
    for (const mode of ['system', 'fileManager'] as const) {
      window.localStorage.setItem(OPEN_TARGET_PREFERENCES_STORAGE_KEY, JSON.stringify({
        version: 1,
        editorTargetId: 'cursor',
        fileLinkOpenMode: mode,
      }))
      expect(runDesktopPersistenceMigrations().migratedKeys).toEqual([])
      expect(JSON.parse(window.localStorage.getItem(OPEN_TARGET_PREFERENCES_STORAGE_KEY)!)).toEqual({
        version: 1,
        editorTargetId: 'cursor',
        fileLinkOpenMode: mode,
      })
    }

    // Normalizes invalid mode while keeping editorTargetId
    window.localStorage.setItem(OPEN_TARGET_PREFERENCES_STORAGE_KEY, JSON.stringify({
      version: 1,
      editorTargetId: 'zed',
      fileLinkOpenMode: 'unknown',
    }))
    const normalized = runDesktopPersistenceMigrations()
    expect(normalized.migratedKeys).toContain(OPEN_TARGET_PREFERENCES_STORAGE_KEY)
    expect(JSON.parse(window.localStorage.getItem(OPEN_TARGET_PREFERENCES_STORAGE_KEY)!)).toEqual({
      version: 1,
      editorTargetId: 'zed',
      fileLinkOpenMode: 'workspace',
    })

    // Leaves a future schema untouched
    const future = JSON.stringify({ version: 2, editorTargetId: 'vscode', fileLinkOpenMode: 'future' })
    window.localStorage.setItem(OPEN_TARGET_PREFERENCES_STORAGE_KEY, future)
    expect(runDesktopPersistenceMigrations().migratedKeys).not.toContain(OPEN_TARGET_PREFERENCES_STORAGE_KEY)
    expect(window.localStorage.getItem(OPEN_TARGET_PREFERENCES_STORAGE_KEY)).toBe(future)

    // Drops corrupt JSON cleanly
    window.localStorage.setItem(OPEN_TARGET_PREFERENCES_STORAGE_KEY, '{corrupt')
    const cleaned = runDesktopPersistenceMigrations()
    expect(cleaned.migratedKeys).toContain(OPEN_TARGET_PREFERENCES_STORAGE_KEY)
    expect(window.localStorage.getItem(OPEN_TARGET_PREFERENCES_STORAGE_KEY)).toBeNull()
  })

})

test('merges legacy connector and skill market tabs while preserving the active market and unrelated user state', () => {
  localStorage.clear()
  localStorage.setItem(DESKTOP_PERSISTENCE_VERSION_KEY, '3')
  localStorage.setItem('custom-user-state', JSON.stringify({ selectedSkill: 'my-skill' }))
  localStorage.setItem('cc-haha-open-tabs', JSON.stringify({ openTabs: [
    { sessionId: 'session-1', title: 'Work', type: 'session' },
    { sessionId: '__market__', title: 'Skills', type: 'market' },
    { sessionId: '__connectors__', title: 'Connectors', type: 'connectors' },
  ], activeTabId: '__connectors__' }))
  runDesktopPersistenceMigrations()
  expect(JSON.parse(localStorage.getItem('cc-haha-open-tabs')!)).toEqual({ openTabs: [
    { sessionId: 'session-1', title: 'Work', type: 'session' },
    { sessionId: '__market__', title: 'Skills', type: 'market' },
  ], activeTabId: '__market__' })
  expect(JSON.parse(localStorage.getItem('custom-user-state')!)).toEqual({ selectedSkill: 'my-skill' })
})

test('migrates the remote-switch preference to a versioned, validated document', () => {
  localStorage.clear()
  localStorage.setItem(DESKTOP_PERSISTENCE_VERSION_KEY, '9')
  localStorage.setItem(
    REMOTE_SWITCH_PREFERENCE_STORAGE_KEY,
    JSON.stringify({ busyPolicy: 'stop', windowMode: 'unknown' }),
  )

  const report = runDesktopPersistenceMigrations()
  expect(report.migratedKeys).toContain(REMOTE_SWITCH_PREFERENCE_STORAGE_KEY)
  expect(JSON.parse(localStorage.getItem(REMOTE_SWITCH_PREFERENCE_STORAGE_KEY)!)).toEqual({
    version: REMOTE_SWITCH_PREFERENCE_VERSION,
    busyPolicy: 'stop',
    windowMode: 'ask',
  })

  // Idempotent: an already-normalized document is not rewritten again.
  expect(runDesktopPersistenceMigrations().migratedKeys).not.toContain(REMOTE_SWITCH_PREFERENCE_STORAGE_KEY)

  localStorage.setItem(
    REMOTE_SWITCH_PREFERENCE_STORAGE_KEY,
    JSON.stringify({ busyPolicy: 'keep', windowMode: 'newWindow' }),
  )
  runDesktopPersistenceMigrations()
  expect(JSON.parse(localStorage.getItem(REMOTE_SWITCH_PREFERENCE_STORAGE_KEY)!)).toEqual({
    version: REMOTE_SWITCH_PREFERENCE_VERSION,
    busyPolicy: 'keep',
    windowMode: 'newWindow',
  })
})
