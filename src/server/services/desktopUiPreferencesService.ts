import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { randomBytes } from 'node:crypto'
import { ApiError } from '../middleware/errorHandler.js'
import { normalizeJsonObject, readRecoverableJsonFile } from './recoverableJsonFile.js'
import { ensurePersistentStorageUpgraded } from './persistentStorageMigrations.js'
import { normalizeVoicePreferences } from './voice/preferences.js'
import { normalizeProjectAdditionalDirectories, resolveProjectDirectories, validateProjectAdditionalDirectories, type ProjectAdditionalDirectories, type ProjectDirectories } from './projectDirectories.js'
import { normalizeExplicitProjectRoots } from './projectIdentity.js'
import { DEFAULT_VOICE_PREFERENCES, type VoicePreferences } from './voice/types.js'
import {
  hasPinnedSessionsFile,
  invalidatePinnedSessionIdsCache,
  pinnedSessionsFilePath,
  readPinnedSessionIds,
  writePinnedSessions,
  type PinnedSessionsSnapshot,
} from '../../utils/pinnedSessionsStore.js'
import { readSessionArchives, withSessionArchiveLock } from '../../utils/sessionArchiveStore.js'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'

export { readPinnedSessionIds, type PinnedSessionsSnapshot }

const CURRENT_DESKTOP_UI_PREFERENCES_SCHEMA_VERSION = 10
const MAX_PINNED_USAGE_METRICS = 24
const MAX_PINNED_USAGE_METRIC_KEY_LENGTH = 120
const MAX_PROJECT_PREFERENCE_ENTRIES = 2_000
const MAX_PROJECT_DISPLAY_NAME_ENTRIES = 2_000
const MAX_PROJECT_DISPLAY_NAME_KEY_LENGTH = 4_096
const MAX_PROJECT_DISPLAY_NAME_LENGTH = 80
const MAX_PROFILE_DISPLAY_NAME_LENGTH = 80
const MAX_PROFILE_SUBTITLE_LENGTH = 160
const MAX_PROFILE_AVATAR_BYTES = 2_000_000
const MAX_PET_ID_LENGTH = 80
const MIN_PET_SIZE = 96
const MAX_PET_SIZE = 192
const DEFAULT_PET_SIZE = 144
const MAX_PET_SESSION_ID_LENGTH = 200
const DEFAULT_PROFILE_SUBTITLE = 'github.com/NanmiCoder/cc-haha'
const DEFAULT_PET_ID = 'dada-code'

const AVATAR_CONTENT_TYPES = {
  'image/png': { extension: 'png', mediaType: 'image/png' },
  'image/jpeg': { extension: 'jpg', mediaType: 'image/jpeg' },
  'image/webp': { extension: 'webp', mediaType: 'image/webp' },
} as const

const SIDEBAR_SESSION_SECTIONS = ['favorites', 'history'] as const
export type SidebarSessionSections = Record<(typeof SIDEBAR_SESSION_SECTIONS)[number], {
  ids: string[]
  collapsed: boolean
}>

export type SidebarProjectPreferences = {
  sessionSections: SidebarSessionSections
  projectOrder: string[]
  pinnedProjects: string[]
  pinnedSessions: string[]
  hiddenProjects: string[]
  projectOrganization: 'project' | 'recentProject' | 'time'
  projectSortBy: 'createdAt' | 'updatedAt'
}

export type DesktopProfilePreferences = {
  displayName: string
  subtitle: string
  avatarFile: string | null
  avatarUpdatedAt: string | null
}

/** Read-only identity shared with connected phones; no local paths or unrelated preferences. */
export type DesktopProfileSummary = {
  displayName: string
  subtitle: string
  avatarDataUrl: string | null
}

export type DesktopPetPreferences = {
  enabled: boolean
  selectedPetId: string
  size: number
  showTaskPanel: boolean
  collapsed: boolean
  motionEnabled: boolean
  lastSessionId: string | null
}

export type DesktopVoiceInputPreferences = VoicePreferences

export type UsageSidebarVisibility = 'auto' | 'always' | 'hidden'
export type UsageDisplayMode = 'remaining' | 'used'

export type DesktopUsageWidgetPreferences = {
  /** 'auto' hides the sidebar widget for API-key-only users and reveals it when an official account is signed in. */
  sidebarVisibility: UsageSidebarVisibility
  displayMode: UsageDisplayMode
  showExactResetTime: boolean
  floatingEnabled: boolean
  floatingCompact: boolean
  floatingAlwaysOnTop: boolean
  menuBarEnabled: boolean
  pinnedMetricKeys: string[]
}

export type ProjectDisplayNames = Record<string, string>

export type DesktopUiPreferences = {
  schemaVersion: number
  sidebar: SidebarProjectPreferences
  profile: DesktopProfilePreferences
  pet: DesktopPetPreferences
  voiceInput: DesktopVoiceInputPreferences
  usageWidget: DesktopUsageWidgetPreferences
  projectDisplayNames: ProjectDisplayNames
  explicitProjectRoots: string[]
  projectAdditionalDirectories: ProjectAdditionalDirectories
  [key: string]: unknown
}

export type DesktopUiPreferencesReadResult = {
  preferences: DesktopUiPreferences
  exists: boolean
}

const DEFAULT_PROFILE_PREFERENCES: DesktopProfilePreferences = {
  displayName: 'cc-haha',
  subtitle: DEFAULT_PROFILE_SUBTITLE,
  avatarFile: null,
  avatarUpdatedAt: null,
}

const DEFAULT_PET_PREFERENCES: DesktopPetPreferences = {
  enabled: false,
  selectedPetId: DEFAULT_PET_ID,
  size: DEFAULT_PET_SIZE,
  showTaskPanel: false,
  collapsed: false,
  motionEnabled: true,
  lastSessionId: null,
}

export const DEFAULT_USAGE_WIDGET_PREFERENCES: DesktopUsageWidgetPreferences = {
  sidebarVisibility: 'auto',
  displayMode: 'remaining',
  showExactResetTime: false,
  floatingEnabled: false,
  floatingCompact: false,
  floatingAlwaysOnTop: true,
  menuBarEnabled: false,
  pinnedMetricKeys: ['claude-official:five_hour', 'openai-official:five_hour'],
}

function createProjectDisplayNames(): ProjectDisplayNames {
  return Object.fromEntries([]) as ProjectDisplayNames
}

function defaultPreferences(): DesktopUiPreferences {
  return {
    schemaVersion: CURRENT_DESKTOP_UI_PREFERENCES_SCHEMA_VERSION,
    sidebar: normalizeSidebarProjectPreferences(undefined),
    profile: { ...DEFAULT_PROFILE_PREFERENCES },
    pet: { ...DEFAULT_PET_PREFERENCES },
    voiceInput: { ...DEFAULT_VOICE_PREFERENCES },
    usageWidget: {
      ...DEFAULT_USAGE_WIDGET_PREFERENCES,
      pinnedMetricKeys: [...DEFAULT_USAGE_WIDGET_PREFERENCES.pinnedMetricKeys],
    },
    projectDisplayNames: createProjectDisplayNames(),
    explicitProjectRoots: [],
    projectAdditionalDirectories: {},
  }
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const normalized: string[] = []

  for (const item of value) {
    if (typeof item !== 'string' || item.length === 0 || seen.has(item)) continue
    seen.add(item)
    normalized.push(item)
    if (normalized.length >= MAX_PROJECT_PREFERENCE_ENTRIES) break
  }

  return normalized
}

function isValidProjectDisplayNameKey(value: unknown): value is string {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.trim().length > 0 &&
    value.length <= MAX_PROJECT_DISPLAY_NAME_KEY_LENGTH
}

function normalizeProjectDisplayName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const normalized = value.trim().replace(/\s+/g, ' ')
  if (normalized.length === 0 || normalized.length > MAX_PROJECT_DISPLAY_NAME_LENGTH) {
    return null
  }
  return normalized
}

function setProjectDisplayName(
  projectDisplayNames: ProjectDisplayNames,
  projectKey: string,
  displayName: string,
): void {
  Object.defineProperty(projectDisplayNames, projectKey, {
    value: displayName,
    enumerable: true,
    configurable: true,
    writable: true,
  })
}

export function normalizeProjectDisplayNames(value: unknown): ProjectDisplayNames {
  const normalized = createProjectDisplayNames()
  if (!value || typeof value !== 'object' || Array.isArray(value)) return normalized

  let entryCount = 0
  for (const [projectKey, displayName] of Object.entries(value)) {
    if (!isValidProjectDisplayNameKey(projectKey)) continue
    const normalizedDisplayName = normalizeProjectDisplayName(displayName)
    if (!normalizedDisplayName) continue

    setProjectDisplayName(normalized, projectKey, normalizedDisplayName)
    entryCount += 1
    if (entryCount >= MAX_PROJECT_DISPLAY_NAME_ENTRIES) break
  }

  return normalized
}

function validateProjectDisplayNameUpdate(value: unknown): {
  projectKey: string
  displayName: string | null
} {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw ApiError.badRequest('Project display name update must be an object')
  }

  const patch = value as Record<string, unknown>
  if (!isValidProjectDisplayNameKey(patch.projectKey)) {
    throw ApiError.badRequest(
      `projectKey must be a non-empty string up to ${MAX_PROJECT_DISPLAY_NAME_KEY_LENGTH} characters`,
    )
  }
  if (patch.displayName === null) {
    return { projectKey: patch.projectKey, displayName: null }
  }

  const displayName = normalizeProjectDisplayName(patch.displayName)
  if (!displayName) {
    throw ApiError.badRequest(
      `displayName must be a non-empty string up to ${MAX_PROJECT_DISPLAY_NAME_LENGTH} characters`,
    )
  }

  return { projectKey: patch.projectKey, displayName }
}

function normalizeSessionSections(value: unknown, previous?: SidebarSessionSections): SidebarSessionSections {
  const record = normalizeJsonObject(value)
  const section = (key: keyof SidebarSessionSections) => {
    const entry = { ...previous?.[key], ...normalizeJsonObject(record?.[key]) }
    return {
      ...entry,
      ids: normalizeStringArray(entry.ids),
      collapsed: typeof entry.collapsed === 'boolean' ? entry.collapsed : true,
    }
  }
  const favorites = section('favorites')
  const history = section('history')
  // Favorites wins if malformed data puts a session in both sections.
  const favoriteIds = new Set(favorites.ids)
  return {
    ...previous,
    ...record,
    favorites,
    history: { ...history, ids: history.ids.filter(id => !favoriteIds.has(id)) },
  }
}

type SessionSection = keyof SidebarSessionSections

type SessionSectionAction =
  | { type: 'collapse'; section: SessionSection; collapsed: boolean }
  | { type: 'assign'; id: string; section: SessionSection | null }
  | { type: 'reorder'; section: SessionSection; source: string; target: string }

function isSessionSection(value: unknown): value is SessionSection {
  return value === 'history' || value === 'favorites'
}

function isSessionSectionId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function parseSessionSectionAction(value: unknown): SessionSectionAction {
  const action = normalizeJsonObject(value) ?? {}
  const { type, section, collapsed, id, source, target } = action
  if (type === 'collapse' && isSessionSection(section) && typeof collapsed === 'boolean') {
    return { type, section, collapsed }
  }
  if (type === 'assign' && (section === null || isSessionSection(section)) && isSessionSectionId(id)) {
    return { type, id, section }
  }
  if (type === 'reorder' && isSessionSection(section) && isSessionSectionId(source) && isSessionSectionId(target)) {
    return { type, section, source, target }
  }
  throw ApiError.badRequest('Invalid sessionSectionAction')
}

function applySessionSectionAction(sections: SidebarSessionSections, action: SessionSectionAction): void {
  switch (action.type) {
    case 'collapse':
      sections[action.section].collapsed = action.collapsed
      break
    case 'assign':
      for (const key of SIDEBAR_SESSION_SECTIONS) {
        const section = sections[key]
        section.ids = section.ids.filter(id => id !== action.id)
        if (key === action.section) {
          section.ids.push(action.id)
          section.collapsed = false
        }
      }
      break
    case 'reorder': {
      const { ids } = sections[action.section]
      const from = ids.indexOf(action.source)
      const to = ids.indexOf(action.target)
      if (from === -1 || to === -1 || from === to) break
      ids.splice(from, 1)
      ids.splice(to, 0, action.source)
      break
    }
  }
}

export function normalizeSidebarProjectPreferences(value: unknown): SidebarProjectPreferences {
  const record = normalizeJsonObject(value) ?? {}
  return {
    ...record,
    sessionSections: normalizeSessionSections(record.sessionSections),
    projectOrder: normalizeStringArray(record.projectOrder),
    pinnedProjects: normalizeStringArray(record.pinnedProjects),
    pinnedSessions: normalizeStringArray(record.pinnedSessions),
    hiddenProjects: normalizeStringArray(record.hiddenProjects),
    projectOrganization: normalizeProjectOrganization(record.projectOrganization),
    projectSortBy: normalizeProjectSortBy(record.projectSortBy),
  }
}

function normalizeProfileDisplayName(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_PROFILE_PREFERENCES.displayName
  const trimmed = value.trim().replace(/\s+/g, ' ')
  if (trimmed.length === 0) return DEFAULT_PROFILE_PREFERENCES.displayName
  return trimmed.slice(0, MAX_PROFILE_DISPLAY_NAME_LENGTH)
}

function normalizeProfileSubtitle(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_PROFILE_PREFERENCES.subtitle
  const trimmed = value.trim().replace(/\s+/g, ' ')
  if (trimmed.length === 0) return DEFAULT_PROFILE_PREFERENCES.subtitle
  return trimmed.slice(0, MAX_PROFILE_SUBTITLE_LENGTH)
}

function normalizeAvatarFile(value: unknown): string | null {
  if (typeof value !== 'string') return null
  if (!/^profile\/avatar\.(png|jpg|webp)$/.test(value)) return null
  return value
}

function normalizeProfilePreferences(value: unknown): DesktopProfilePreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ...DEFAULT_PROFILE_PREFERENCES }
  }

  const record = value as Record<string, unknown>
  return {
    ...record,
    displayName: normalizeProfileDisplayName(record.displayName),
    subtitle: normalizeProfileSubtitle(record.subtitle),
    avatarFile: normalizeAvatarFile(record.avatarFile),
    avatarUpdatedAt: typeof record.avatarUpdatedAt === 'string' ? record.avatarUpdatedAt : null,
  }
}

function validateProfilePreferencesPatch(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw ApiError.badRequest('Profile preferences must be an object')
  }
  const patch = value as Record<string, unknown>
  for (const [field, maxLength] of [
    ['displayName', MAX_PROFILE_DISPLAY_NAME_LENGTH],
    ['subtitle', MAX_PROFILE_SUBTITLE_LENGTH],
  ] as const) {
    if (!Object.prototype.hasOwnProperty.call(patch, field)) continue
    const candidate = patch[field]
    if (typeof candidate !== 'string') {
      throw ApiError.badRequest(`${field} must be a string`)
    }
    const normalized = candidate.trim().replace(/\s+/g, ' ')
    if (normalized.length === 0 || normalized.length > maxLength) {
      throw ApiError.badRequest(`${field} must be between 1 and ${maxLength} characters`)
    }
  }
  return patch
}

function normalizePetId(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_PET_ID
  const trimmed = value.trim()
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_PET_ID_LENGTH ||
    !/^(?:custom:)?[a-z0-9]+(?:-[a-z0-9]+)*$/.test(trimmed)
  ) {
    return DEFAULT_PET_ID
  }
  return trimmed
}

function normalizePetSize(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) return DEFAULT_PET_SIZE
  return Math.min(MAX_PET_SIZE, Math.max(MIN_PET_SIZE, value))
}

function normalizePetSessionId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed.slice(0, MAX_PET_SESSION_ID_LENGTH) : null
}

export function normalizeDesktopPetPreferences(value: unknown): DesktopPetPreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ...DEFAULT_PET_PREFERENCES }
  }

  const record = value as Record<string, unknown>
  return {
    ...record,
    enabled: typeof record.enabled === 'boolean' ? record.enabled : DEFAULT_PET_PREFERENCES.enabled,
    selectedPetId: normalizePetId(record.selectedPetId),
    size: normalizePetSize(record.size),
    showTaskPanel: typeof record.showTaskPanel === 'boolean'
      ? record.showTaskPanel
      : DEFAULT_PET_PREFERENCES.showTaskPanel,
    collapsed: typeof record.collapsed === 'boolean' ? record.collapsed : DEFAULT_PET_PREFERENCES.collapsed,
    motionEnabled: typeof record.motionEnabled === 'boolean'
      ? record.motionEnabled
      : DEFAULT_PET_PREFERENCES.motionEnabled,
    lastSessionId: normalizePetSessionId(record.lastSessionId),
  }
}

function normalizeProjectOrganization(value: unknown): SidebarProjectPreferences['projectOrganization'] {
  return value === 'project' || value === 'recentProject' || value === 'time' ? value : 'recentProject'
}

function normalizeProjectSortBy(value: unknown): SidebarProjectPreferences['projectSortBy'] {
  return value === 'createdAt' || value === 'updatedAt' ? value : 'updatedAt'
}

function normalizePinnedMetricKeys(value: unknown): string[] {
  if (!Array.isArray(value)) return [...DEFAULT_USAGE_WIDGET_PREFERENCES.pinnedMetricKeys]
  const seen = new Set<string>()
  const normalized: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (
      trimmed.length === 0 ||
      trimmed.length > MAX_PINNED_USAGE_METRIC_KEY_LENGTH ||
      !/^[a-z0-9_:-]+$/i.test(trimmed) ||
      seen.has(trimmed)
    ) {
      continue
    }
    seen.add(trimmed)
    normalized.push(trimmed)
    if (normalized.length >= MAX_PINNED_USAGE_METRICS) break
  }
  return normalized
}

export function normalizeDesktopUsageWidgetPreferences(value: unknown): DesktopUsageWidgetPreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {
      ...DEFAULT_USAGE_WIDGET_PREFERENCES,
      pinnedMetricKeys: [...DEFAULT_USAGE_WIDGET_PREFERENCES.pinnedMetricKeys],
    }
  }
  const record = value as Record<string, unknown>
  const sidebarVisibility: UsageSidebarVisibility =
    record.sidebarVisibility === 'auto' || record.sidebarVisibility === 'always' || record.sidebarVisibility === 'hidden'
      ? record.sidebarVisibility
      : DEFAULT_USAGE_WIDGET_PREFERENCES.sidebarVisibility
  const displayMode: UsageDisplayMode =
    record.displayMode === 'remaining' || record.displayMode === 'used'
      ? record.displayMode
      : DEFAULT_USAGE_WIDGET_PREFERENCES.displayMode
  return {
    ...record,
    sidebarVisibility,
    displayMode,
    showExactResetTime: typeof record.showExactResetTime === 'boolean'
      ? record.showExactResetTime
      : DEFAULT_USAGE_WIDGET_PREFERENCES.showExactResetTime,
    floatingEnabled: typeof record.floatingEnabled === 'boolean'
      ? record.floatingEnabled
      : DEFAULT_USAGE_WIDGET_PREFERENCES.floatingEnabled,
    floatingCompact: typeof record.floatingCompact === 'boolean'
      ? record.floatingCompact
      : DEFAULT_USAGE_WIDGET_PREFERENCES.floatingCompact,
    floatingAlwaysOnTop: typeof record.floatingAlwaysOnTop === 'boolean'
      ? record.floatingAlwaysOnTop
      : DEFAULT_USAGE_WIDGET_PREFERENCES.floatingAlwaysOnTop,
    menuBarEnabled: typeof record.menuBarEnabled === 'boolean'
      ? record.menuBarEnabled
      : DEFAULT_USAGE_WIDGET_PREFERENCES.menuBarEnabled,
    pinnedMetricKeys: normalizePinnedMetricKeys(record.pinnedMetricKeys),
  }
}

function normalizeDesktopUiPreferences(value: unknown): DesktopUiPreferences | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }

  const record = value as Record<string, unknown>
  const sourceSchemaVersion = record.schemaVersion
  return {
    ...record,
    schemaVersion: typeof sourceSchemaVersion === 'number'
      && Number.isSafeInteger(sourceSchemaVersion)
      && sourceSchemaVersion > CURRENT_DESKTOP_UI_PREFERENCES_SCHEMA_VERSION
      ? sourceSchemaVersion
      : CURRENT_DESKTOP_UI_PREFERENCES_SCHEMA_VERSION,
    sidebar: normalizeSidebarProjectPreferences(record.sidebar),
    profile: normalizeProfilePreferences(record.profile),
    pet: normalizeDesktopPetPreferences(record.pet),
    voiceInput: normalizeVoicePreferences(record.voiceInput),
    usageWidget: normalizeDesktopUsageWidgetPreferences(record.usageWidget),
    projectDisplayNames: normalizeProjectDisplayNames(record.projectDisplayNames),
    explicitProjectRoots: normalizeExplicitProjectRoots(record.explicitProjectRoots),
    projectAdditionalDirectories: normalizeProjectAdditionalDirectories(record.projectAdditionalDirectories),
  }
}

function errnoCode(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined
}

export class DesktopUiPreferencesService {
  private static writeLocks = new Map<string, Promise<void>>()

  constructor(private readonly configDirOverride?: string) {}

  private getConfigDir(): string {
    return path.resolve(this.configDirOverride || getClaudeConfigHomeDir())
  }

  private getPreferencesPath(): string {
    return path.join(this.getConfigDir(), 'cc-haha', 'desktop-ui.json')
  }

  private getProfileDir(): string {
    return path.join(this.getConfigDir(), 'cc-haha', 'profile')
  }

  private getProfileAvatarPath(avatarFile: string): string {
    const normalized = normalizeAvatarFile(avatarFile)
    if (!normalized) {
      throw ApiError.badRequest('Invalid avatar file path')
    }
    return path.join(this.getConfigDir(), 'cc-haha', normalized)
  }

  private async fileExists(filePath: string): Promise<boolean> {
    try {
      await fs.access(filePath)
      return true
    } catch (error) {
      if (errnoCode(error) === 'ENOENT') return false
      throw ApiError.internal(`Failed to access desktop UI preferences: ${error}`)
    }
  }

  private async withWriteLock<T>(
    filePath: string,
    task: () => Promise<T>,
  ): Promise<T> {
    const previousWrite = DesktopUiPreferencesService.writeLocks.get(filePath) ?? Promise.resolve()
    const nextWrite = previousWrite.catch(() => {}).then(task)
    const trackedWrite = nextWrite.then(() => {}, () => {})

    DesktopUiPreferencesService.writeLocks.set(filePath, trackedWrite)

    try {
      return await nextWrite
    } finally {
      if (DesktopUiPreferencesService.writeLocks.get(filePath) === trackedWrite) {
        DesktopUiPreferencesService.writeLocks.delete(filePath)
      }
    }
  }

  // Lifecycle cleanup and compact previews must not recover or rewrite an
  // unrelated damaged preferences file merely because they looked at it.
  private async readStoredPreferences(): Promise<Record<string, unknown> | null> {
    try {
      return normalizeJsonObject(JSON.parse(await fs.readFile(this.getPreferencesPath(), 'utf-8')))
    } catch (error) {
      if (errnoCode(error) === 'ENOENT' || error instanceof SyntaxError) return null
      throw error
    }
  }

  async readSessionSectionIds(): Promise<ReadonlySet<string>> {
    const stored = await this.readStoredPreferences().catch(() => null)
    const sections = normalizeSessionSections(normalizeJsonObject(stored?.sidebar)?.sessionSections)
    return new Set(SIDEBAR_SESSION_SECTIONS.flatMap(key => sections[key].ids))
  }

  private async writePreferences(preferences: Record<string, unknown>): Promise<void> {
    const filePath = this.getPreferencesPath()
    const dir = path.dirname(filePath)
    const contents = JSON.stringify(preferences, null, 2) + '\n'
    const tmpFile = `${filePath}.tmp.${process.pid}.${Date.now()}.${randomBytes(6).toString('hex')}`

    await fs.mkdir(dir, { recursive: true })

    try {
      await fs.writeFile(tmpFile, contents, 'utf-8')
      await fs.rename(tmpFile, filePath)
      invalidatePinnedSessionIdsCache(filePath)
    } catch (error) {
      await fs.unlink(tmpFile).catch(() => {})
      throw ApiError.internal(`Failed to write desktop-ui.json: ${error}`)
    }
  }

  async readPreferences(): Promise<DesktopUiPreferencesReadResult> {
    await ensurePersistentStorageUpgraded()
    const configDir = this.getConfigDir()
    const filePath = this.getPreferencesPath()
    const existedBeforeRead = await this.fileExists(filePath)
    const preferences = await readRecoverableJsonFile({
      filePath,
      label: 'cc-haha desktop UI preferences',
      defaultValue: defaultPreferences(),
      normalize: normalizeDesktopUiPreferences,
    })
    const existsAfterRead = await this.fileExists(filePath)
    const mergedPreferences = hasPinnedSessionsFile(configDir)
      ? {
          ...preferences,
          sidebar: {
            ...preferences.sidebar,
            pinnedSessions: [...readPinnedSessionIds(configDir).orderedIds],
          },
        }
      : preferences

    return {
      preferences: mergedPreferences,
      exists: existedBeforeRead && existsAfterRead,
    }
  }

  async updateSidebarPreferences(
    sidebar: unknown,
    sessionExists?: (id: string) => Promise<boolean>,
  ): Promise<DesktopUiPreferences> {
    const configDir = this.getConfigDir()
    const filePath = this.getPreferencesPath()
    const { sessionSectionAction, ...sidebarPatch } = normalizeJsonObject(sidebar) ?? {}
    const action = sessionSectionAction === undefined ? undefined : parseSessionSectionAction(sessionSectionAction)
    const updatesPinnedSessions = Object.prototype.hasOwnProperty.call(sidebarPatch, 'pinnedSessions')
    const applyUpdate = () => this.withWriteLock(filePath, async () => withSessionArchiveLock(configDir, async () => {
      const { preferences } = await this.readPreferences()
      const previousSections = preferences.sidebar.sessionSections
      const sessionSections = normalizeSessionSections(action ? undefined : sidebarPatch.sessionSections, previousSections)
      if (action || Object.hasOwn(sidebarPatch, 'sessionSections')) {
        const existingIds = new Set(SIDEBAR_SESSION_SECTIONS.flatMap(key => previousSections[key].ids))
        let archivedIds: ReadonlySet<string> | undefined
        const canAddSession = async (id: string) => {
          archivedIds ??= readSessionArchives(configDir).ids
          return !archivedIds.has(id) && (!sessionExists || await sessionExists(id))
        }

        if (action) {
          // Moves within the stored sections don't introduce a new member.
          if (action.type !== 'assign' || action.section === null || existingIds.has(action.id) || await canAddSession(action.id)) {
            applySessionSectionAction(sessionSections, action)
          }
        } else {
          for (const key of SIDEBAR_SESSION_SECTIONS) {
            const ids = []
            for (const id of sessionSections[key].ids) {
              if (existingIds.has(id) || await canAddSession(id)) ids.push(id)
            }
            sessionSections[key].ids = ids
          }
        }
      }
      const nextPreferences: DesktopUiPreferences = {
        ...preferences,
        schemaVersion: preferences.schemaVersion,
        sidebar: normalizeSidebarProjectPreferences({
          ...preferences.sidebar,
          ...sidebarPatch,
          sessionSections,
        }),
        profile: normalizeProfilePreferences(preferences.profile),
        pet: normalizeDesktopPetPreferences(preferences.pet),
        voiceInput: normalizeVoicePreferences(preferences.voiceInput),
        projectDisplayNames: normalizeProjectDisplayNames(preferences.projectDisplayNames),
      }

      if (updatesPinnedSessions) {
        writePinnedSessions(configDir, nextPreferences.sidebar.pinnedSessions)
      }
      await this.writePreferences(nextPreferences)
      return nextPreferences
    }))

    // Acquire pinsPath synchronously before filePath (acyclic lock order:
    // pinsPath -> filePath -> withSessionArchiveLock) so concurrent
    // `prunePinnedSessions` / `setSessionPinned` never observe an unlocked
    // `pinsPath` fast path while a sidebar pin write is queued.
    return updatesPinnedSessions
      ? this.withWriteLock(pinnedSessionsFilePath(configDir), applyUpdate)
      : applyUpdate()
  }

  /** Run an archive/delete and its section cleanup in the same lock order as
   * a sidebar patch. Pin cleanup remains a separate operation after release. */
  async withSessionSectionPrune(sessionId: string, mutate: () => Promise<void>): Promise<void> {
    const configDir = this.getConfigDir()
    await this.withWriteLock(this.getPreferencesPath(), () => withSessionArchiveLock(configDir, async () => {
      await mutate()
      try {
        const stored = await this.readStoredPreferences()
        const sidebar = normalizeJsonObject(stored?.sidebar)
        if (!sidebar || !sidebar.sessionSections) return
        const sections = normalizeSessionSections(sidebar.sessionSections)
        let changed = false
        for (const key of SIDEBAR_SESSION_SECTIONS) {
          const section = sections[key]
          const ids = section.ids.filter(id => id !== sessionId)
          changed ||= ids.length !== section.ids.length
          section.ids = ids
        }
        if (changed) await this.writePreferences({ ...stored, sidebar: { ...sidebar, sessionSections: sections } })
      } catch (error) {
        // The transcript/archival mutation already succeeded. Do not report a
        // failed deletion or make the caller retry it on a preference IO error.
        console.warn('[desktop] Failed to prune sidebar session sections:', error)
      }
    }))
  }

  /**
   * Atomically pin or unpin a single conversation in durable `cc-haha/session-pins.json`.
   *
   * Acquires both the pin-store write lock and the cross-process retention lock
   * (`withSessionArchiveLock`) so concurrent clients cannot overwrite each other,
   * retention cleanup cannot race a pin write, and unrelated `desktop-ui.json`
   * quarantine/writes can never erase retention-protected pins.
   */
  async setSessionPinned(
    sessionId: string,
    pinned: boolean,
    options?: {
      replaceSessionId?: string
      beforeWrite?: () => Promise<void> | void
    },
  ): Promise<string[]> {
    const normalizedId = typeof sessionId === 'string' ? sessionId.trim() : ''
    if (!normalizedId) throw ApiError.badRequest('Invalid session ID')
    const replaceId = typeof options?.replaceSessionId === 'string'
      ? options.replaceSessionId.trim()
      : ''

    const configDir = this.getConfigDir()
    const pinsPath = pinnedSessionsFilePath(configDir)
    return this.withWriteLock(pinsPath, async () => withSessionArchiveLock(configDir, async () => {
      await options?.beforeWrite?.()
      const snapshot = readPinnedSessionIds(configDir, { strict: true })
      const current = [...snapshot.orderedIds]
      let next: string[]
      if (pinned) {
        if (replaceId && replaceId !== normalizedId) {
          const withoutTarget = current.filter((id) => id !== normalizedId)
          const replaceIndex = withoutTarget.indexOf(replaceId)
          next = replaceIndex >= 0
            ? [
                ...withoutTarget.slice(0, replaceIndex),
                normalizedId,
                ...withoutTarget.slice(replaceIndex + 1),
              ]
            : [normalizedId, ...withoutTarget]
        } else {
          next = current.includes(normalizedId) ? current : [normalizedId, ...current]
        }
      } else {
        next = current.filter((id) => id !== normalizedId)
      }

      const normalizedNext = normalizeStringArray(next)
      const changed = normalizedNext.length !== current.length
        || normalizedNext.some((id, index) => id !== current[index])

      if (!changed && (hasPinnedSessionsFile(configDir) || !pinned)) {
        return normalizedNext
      }

      return writePinnedSessions(configDir, normalizedNext)
    }))
  }

  /**
   * Remove deleted session IDs from durable `cc-haha/session-pins.json` without
   * creating the file if none of the IDs are pinned.
   */
  async prunePinnedSessions(sessionIds: readonly string[]): Promise<string[]> {
    const targets = new Set(sessionIds.filter((id): id is string => typeof id === 'string' && id.length > 0))
    if (targets.size === 0) return []

    const configDir = this.getConfigDir()
    const pinsPath = pinnedSessionsFilePath(configDir)
    if (!DesktopUiPreferencesService.writeLocks.has(pinsPath)) {
      const currentSnapshot = readPinnedSessionIds(configDir)
      let anyPinned = false
      for (const id of targets) {
        if (currentSnapshot.ids.has(id)) {
          anyPinned = true
          break
        }
      }
      if (!anyPinned) return [...currentSnapshot.orderedIds]
    }

    return this.withWriteLock(pinsPath, async () => withSessionArchiveLock(configDir, async () => {
      const current = [...readPinnedSessionIds(configDir, { strict: true }).orderedIds]
      if (current.length === 0) return current
      const next = current.filter((id) => !targets.has(id))
      if (next.length === current.length) return current

      return writePinnedSessions(configDir, next)
    }))
  }

  async updateProfilePreferences(profile: unknown): Promise<DesktopUiPreferences> {
    const filePath = this.getPreferencesPath()
    return this.withWriteLock(filePath, async () => {
      const { preferences } = await this.readPreferences()
      const currentProfile = normalizeProfilePreferences(preferences.profile)
      const patch = validateProfilePreferencesPatch(profile)
      const nextProfile = normalizeProfilePreferences({
        ...currentProfile,
        displayName: Object.prototype.hasOwnProperty.call(patch, 'displayName')
          ? patch.displayName
          : currentProfile.displayName,
        subtitle: Object.prototype.hasOwnProperty.call(patch, 'subtitle')
          ? patch.subtitle
          : currentProfile.subtitle,
      })
      const nextPreferences: DesktopUiPreferences = {
        ...preferences,
        schemaVersion: preferences.schemaVersion,
        sidebar: normalizeSidebarProjectPreferences(preferences.sidebar),
        profile: {
          ...nextProfile,
          avatarFile: currentProfile.avatarFile,
          avatarUpdatedAt: currentProfile.avatarUpdatedAt,
        },
        pet: normalizeDesktopPetPreferences(preferences.pet),
        voiceInput: normalizeVoicePreferences(preferences.voiceInput),
        projectDisplayNames: normalizeProjectDisplayNames(preferences.projectDisplayNames),
      }

      await this.writePreferences(nextPreferences)
      return nextPreferences
    })
  }

  async getProjectDirectories(workDir: unknown, options: { createProject?: boolean } = {}): Promise<ProjectDirectories> {
    const { preferences } = await this.readPreferences()
    const project = await resolveProjectDirectories(workDir, preferences.explicitProjectRoots, options.createProject)
    const directories = preferences.projectAdditionalDirectories
    return { ...project, additionalDirectories: [...(Object.hasOwn(directories, project.projectKey) ? directories[project.projectKey]! : [])] }
  }

  async updateProjectDirectories(value: unknown): Promise<ProjectDirectories> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw ApiError.badRequest('Project directories update must be an object')
    const patch = value as Record<string, unknown>
    if (patch.createProject !== undefined && typeof patch.createProject !== 'boolean') throw ApiError.badRequest('createProject must be a boolean')
    return this.withWriteLock(this.getPreferencesPath(), async () => {
      const { preferences } = await this.readPreferences()
      const project = await resolveProjectDirectories(patch.workDir, preferences.explicitProjectRoots, patch.createProject === true)
      const additionalDirectories = await validateProjectAdditionalDirectories(project.mainDirectory, patch.additionalDirectories)
      const explicitProjectRoots = patch.createProject === true
        ? [...new Set([...preferences.explicitProjectRoots, project.projectKey])]
        : preferences.explicitProjectRoots
      if (explicitProjectRoots.length > MAX_PROJECT_PREFERENCE_ENTRIES) throw ApiError.badRequest('Too many project roots')
      const projectAdditionalDirectories = {
        ...preferences.projectAdditionalDirectories,
        [project.projectKey]: additionalDirectories,
      }
      await this.writePreferences({ ...preferences, explicitProjectRoots, projectAdditionalDirectories })
      return { ...project, additionalDirectories }
    })
  }

  async updateProjectDisplayName(value: unknown): Promise<{
    projectKey: string
    displayName: string | null
  }> {
    const update = validateProjectDisplayNameUpdate(value)
    const filePath = this.getPreferencesPath()
    return this.withWriteLock(filePath, async () => {
      const { preferences } = await this.readPreferences()
      const projectDisplayNames = normalizeProjectDisplayNames(preferences.projectDisplayNames)
      if (update.displayName === null) {
        delete projectDisplayNames[update.projectKey]
      } else {
        if (
          !Object.hasOwn(projectDisplayNames, update.projectKey) &&
          Object.keys(projectDisplayNames).length >= MAX_PROJECT_DISPLAY_NAME_ENTRIES
        ) {
          throw ApiError.badRequest(
            `Project display names cannot exceed ${MAX_PROJECT_DISPLAY_NAME_ENTRIES} entries`,
          )
        }
        setProjectDisplayName(projectDisplayNames, update.projectKey, update.displayName)
      }

      const nextPreferences: DesktopUiPreferences = {
        ...preferences,
        schemaVersion: preferences.schemaVersion,
        sidebar: normalizeSidebarProjectPreferences(preferences.sidebar),
        profile: normalizeProfilePreferences(preferences.profile),
        pet: normalizeDesktopPetPreferences(preferences.pet),
        voiceInput: normalizeVoicePreferences(preferences.voiceInput),
        projectDisplayNames,
      }

      await this.writePreferences(nextPreferences)
      return update
    })
  }

  async updatePetPreferences(pet: unknown): Promise<DesktopUiPreferences> {
    const filePath = this.getPreferencesPath()
    return this.withWriteLock(filePath, async () => {
      const { preferences } = await this.readPreferences()
      const currentPet = normalizeDesktopPetPreferences(preferences.pet)
      const patch = pet && typeof pet === 'object' && !Array.isArray(pet)
        ? pet as Record<string, unknown>
        : {}
      const nextPreferences: DesktopUiPreferences = {
        ...preferences,
        schemaVersion: preferences.schemaVersion,
        sidebar: normalizeSidebarProjectPreferences(preferences.sidebar),
        profile: normalizeProfilePreferences(preferences.profile),
        pet: normalizeDesktopPetPreferences({
          ...currentPet,
          ...patch,
        }),
        voiceInput: normalizeVoicePreferences(preferences.voiceInput),
        projectDisplayNames: normalizeProjectDisplayNames(preferences.projectDisplayNames),
      }

      await this.writePreferences(nextPreferences)
      return nextPreferences
    })
  }

  async updateVoiceInputPreferences(voiceInput: unknown): Promise<DesktopUiPreferences> {
    const filePath = this.getPreferencesPath()
    return this.withWriteLock(filePath, async () => {
      const { preferences } = await this.readPreferences()
      const currentVoiceInput = normalizeVoicePreferences(preferences.voiceInput)
      const patch = voiceInput && typeof voiceInput === 'object' && !Array.isArray(voiceInput)
        ? voiceInput as Record<string, unknown>
        : {}
      const nextPreferences: DesktopUiPreferences = {
        ...preferences,
        schemaVersion: preferences.schemaVersion,
        sidebar: normalizeSidebarProjectPreferences(preferences.sidebar),
        profile: normalizeProfilePreferences(preferences.profile),
        pet: normalizeDesktopPetPreferences(preferences.pet),
        voiceInput: normalizeVoicePreferences({
          ...currentVoiceInput,
          ...patch,
        }),
        projectDisplayNames: normalizeProjectDisplayNames(preferences.projectDisplayNames),
      }

      await this.writePreferences(nextPreferences)
      return nextPreferences
    })
  }

  async updateUsageWidgetPreferences(usageWidget: unknown): Promise<DesktopUiPreferences> {
    const filePath = this.getPreferencesPath()
    return this.withWriteLock(filePath, async () => {
      const { preferences } = await this.readPreferences()
      const currentUsageWidget = normalizeDesktopUsageWidgetPreferences(preferences.usageWidget)
      const patch = usageWidget && typeof usageWidget === 'object' && !Array.isArray(usageWidget)
        ? usageWidget as Record<string, unknown>
        : {}
      const nextPreferences: DesktopUiPreferences = {
        ...preferences,
        schemaVersion: preferences.schemaVersion,
        sidebar: normalizeSidebarProjectPreferences(preferences.sidebar),
        profile: normalizeProfilePreferences(preferences.profile),
        pet: normalizeDesktopPetPreferences(preferences.pet),
        voiceInput: normalizeVoicePreferences(preferences.voiceInput),
        usageWidget: normalizeDesktopUsageWidgetPreferences({
          ...currentUsageWidget,
          ...patch,
        }),
        projectDisplayNames: normalizeProjectDisplayNames(preferences.projectDisplayNames),
      }

      await this.writePreferences(nextPreferences)
      return nextPreferences
    })
  }

  async updateProfileAvatar(bytes: Uint8Array, contentType: string | null): Promise<DesktopUiPreferences> {
    const type = contentType?.split(';')[0]?.trim().toLowerCase()
    const avatarType = type ? AVATAR_CONTENT_TYPES[type as keyof typeof AVATAR_CONTENT_TYPES] : undefined
    if (!avatarType) {
      throw ApiError.badRequest('Unsupported avatar type')
    }
    if (bytes.byteLength > MAX_PROFILE_AVATAR_BYTES) {
      throw ApiError.badRequest('Avatar image is too large')
    }

    const filePath = this.getPreferencesPath()
    return this.withWriteLock(filePath, async () => {
      const { preferences } = await this.readPreferences()
      const profileDir = this.getProfileDir()
      const avatarFile = `profile/avatar.${avatarType.extension}`
      const avatarPath = this.getProfileAvatarPath(avatarFile)
      const tmpFile = `${avatarPath}.tmp.${process.pid}.${Date.now()}.${randomBytes(6).toString('hex')}`

      await fs.mkdir(profileDir, { recursive: true })
      try {
        await fs.writeFile(tmpFile, bytes)
        await fs.rename(tmpFile, avatarPath)
      } catch (error) {
        await fs.unlink(tmpFile).catch(() => {})
        throw ApiError.internal(`Failed to write profile avatar: ${error}`)
      }

      await Promise.all(
        Object.values(AVATAR_CONTENT_TYPES)
          .filter((candidate) => candidate.extension !== avatarType.extension)
          .map((candidate) => fs.unlink(path.join(profileDir, `avatar.${candidate.extension}`)).catch(() => {})),
      )

      const nextPreferences: DesktopUiPreferences = {
        ...preferences,
        schemaVersion: preferences.schemaVersion,
        sidebar: normalizeSidebarProjectPreferences(preferences.sidebar),
        profile: {
          ...normalizeProfilePreferences(preferences.profile),
          avatarFile,
          avatarUpdatedAt: new Date().toISOString(),
        },
        pet: normalizeDesktopPetPreferences(preferences.pet),
        voiceInput: normalizeVoicePreferences(preferences.voiceInput),
        projectDisplayNames: normalizeProjectDisplayNames(preferences.projectDisplayNames),
      }

      await this.writePreferences(nextPreferences)
      return nextPreferences
    })
  }

  async clearProfileAvatar(): Promise<DesktopUiPreferences> {
    const filePath = this.getPreferencesPath()
    return this.withWriteLock(filePath, async () => {
      const { preferences } = await this.readPreferences()
      const profileDir = this.getProfileDir()
      await Promise.all(
        Object.values(AVATAR_CONTENT_TYPES)
          .map((candidate) => fs.unlink(path.join(profileDir, `avatar.${candidate.extension}`)).catch(() => {})),
      )
      const nextPreferences: DesktopUiPreferences = {
        ...preferences,
        schemaVersion: preferences.schemaVersion,
        sidebar: normalizeSidebarProjectPreferences(preferences.sidebar),
        profile: {
          ...normalizeProfilePreferences(preferences.profile),
          avatarFile: null,
          avatarUpdatedAt: null,
        },
        pet: normalizeDesktopPetPreferences(preferences.pet),
        voiceInput: normalizeVoicePreferences(preferences.voiceInput),
        projectDisplayNames: normalizeProjectDisplayNames(preferences.projectDisplayNames),
      }

      await this.writePreferences(nextPreferences)
      return nextPreferences
    })
  }

  async readProfileSummary(): Promise<DesktopProfileSummary> {
    const { preferences } = await this.readPreferences()
    const avatar = await this.readProfileAvatar()
    return {
      displayName: preferences.profile.displayName,
      subtitle: preferences.profile.subtitle,
      // Inline bytes keep authenticated native image loads inside the existing API transport.
      // Out-of-band files must not bypass the managed avatar upload size limit.
      avatarDataUrl: avatar && avatar.bytes.byteLength <= MAX_PROFILE_AVATAR_BYTES
        ? `data:${avatar.contentType};base64,${Buffer.from(avatar.bytes).toString('base64')}`
        : null,
    }
  }

  async readProfileAvatar(): Promise<{ bytes: Uint8Array; contentType: string } | null> {
    const { preferences } = await this.readPreferences()
    const avatarFile = normalizeAvatarFile(preferences.profile.avatarFile)
    if (!avatarFile) return null

    const extension = path.extname(avatarFile).slice(1)
    const contentType = Object.values(AVATAR_CONTENT_TYPES).find((candidate) => candidate.extension === extension)?.mediaType
    if (!contentType) return null

    try {
      return {
        bytes: await fs.readFile(this.getProfileAvatarPath(avatarFile)),
        contentType,
      }
    } catch (error) {
      if (errnoCode(error) === 'ENOENT') return null
      throw ApiError.internal(`Failed to read profile avatar: ${error}`)
    }
  }
}
