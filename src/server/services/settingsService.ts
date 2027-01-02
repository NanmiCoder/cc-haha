/**
 * Settings Service — 读写用户级和项目级设置文件
 *
 * 设置文件为 JSON 格式：
 *   - 用户级: ~/.claude/settings.json
 *   - 项目级: {projectRoot}/.claude/settings.json
 *
 * 合并策略：Object.assign({}, userSettings, projectSettings)
 */

import * as fs from 'fs/promises'
import { randomBytes } from 'node:crypto'
import * as path from 'path'
import * as os from 'os'
import { ApiError } from '../middleware/errorHandler.js'
import { ManagedSettingsService } from './managedSettingsService.js'
import { normalizeJsonObject, readRecoverableJsonFile } from './recoverableJsonFile.js'
import { ensurePersistentStorageUpgraded } from './persistentStorageMigrations.js'
import {
  isModelReasoningEffort,
  isSchemaEffortLevel,
} from '../../shared/modelReasoning.js'
import {
  CUSTOM_SYSTEM_PROMPT_MODES,
  normalizeCustomSystemPromptSettings,
  type CustomSystemPromptMode,
} from '../../shared/customSystemPromptSettings.js'
import { resetSettingsCache } from '../../utils/settings/settingsCache.js'
import { addFileGlobRuleToGitignore } from '../../utils/git/gitignore.js'
import { isEnvTruthy } from '../../utils/envUtils.js'
import { getProcessEnvWithTerminalShellEnvironment } from '../../utils/terminalShellEnvironment.js'
import type { ModelMapping } from '../types/provider.js'

export const VALID_PERMISSION_MODES = [
  'default',
  'acceptEdits',
  'plan',
  'bypassPermissions',
  'dontAsk',
  'auto',
] as const

export type PermissionMode = (typeof VALID_PERMISSION_MODES)[number]

const CC_HAHA_FALLBACK_KEYS = Symbol('ccHahaFallbackKeys')

export type CcHahaFallbackKey = 'effort' | 'language'

export function getCcHahaFallbackKeys(
  settings: Record<string, unknown> | null | undefined,
): CcHahaFallbackKey[] {
  if (!settings) return []
  const raw = (settings as Record<symbol, unknown>)[CC_HAHA_FALLBACK_KEYS]
  return Array.isArray(raw) ? raw.filter((key): key is CcHahaFallbackKey => key === 'effort' || key === 'language') : []
}

export function isValidPermissionMode(mode: unknown): mode is PermissionMode {
  return typeof mode === 'string' && VALID_PERMISSION_MODES.includes(mode as PermissionMode)
}

export class SettingsService {
  private static writeLocks = new Map<string, Promise<void>>()
  private managedSettingsService = new ManagedSettingsService()
  private projectRoot?: string

  constructor(projectRoot?: string) {
    this.projectRoot = projectRoot
  }

  /** 配置目录，支持通过环境变量覆盖（便于测试） */
  private getConfigDir(): string {
    return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
  }

  /** 用户级设置文件路径 */
  private getUserSettingsPath(): string {
    return path.join(this.getConfigDir(), 'settings.json')
  }

  /** 项目级设置文件路径 */
  private getProjectSettingsPath(projectRoot?: string): string {
    const root = projectRoot || this.projectRoot
    if (!root) {
      throw ApiError.badRequest('Project root is required for project settings')
    }
    return path.join(root, '.claude', 'settings.json')
  }

  /** 项目本地设置文件路径（不建议提交到仓库） */
  private getLocalSettingsPath(projectRoot?: string): string {
    const root = projectRoot || this.projectRoot
    if (!root) {
      throw ApiError.badRequest('Project root is required for local settings')
    }
    return path.join(root, '.claude', 'settings.local.json')
  }

  // ---------------------------------------------------------------------------
  // 读取
  // ---------------------------------------------------------------------------

  /** 安全读取 JSON 文件，文件不存在时返回空对象 */
  private async readJsonFile(filePath: string): Promise<Record<string, unknown>> {
    await ensurePersistentStorageUpgraded()
    return readRecoverableJsonFile({
      filePath,
      label: 'settings',
      defaultValue: {},
      normalize: normalizeJsonObject,
    })
  }

  /** 获取合并后的设置（user + project） */
  async getSettings(projectRoot?: string): Promise<Record<string, unknown>> {
    const user = await this.getUserSettings()
    try {
      const project = await this.getProjectSettings(projectRoot)
      return Object.assign({}, user, project)
    } catch {
      // project root 未指定时，仅返回 user settings
      return user
    }
  }

  /** 获取用户级设置 */
  async getUserSettings(): Promise<Record<string, unknown>> {
    const user = await this.readJsonFile(this.getUserSettingsPath())
    const needsLanguageFallback = !Object.hasOwn(user, 'language')
    const needsEffortFallback = !Object.hasOwn(user, 'effort') && !Object.hasOwn(user, 'effortLevel')
    if (!needsLanguageFallback && !needsEffortFallback) {
      return user
    }

    const managed = await this.managedSettingsService.readSettings()
    const fallbackLanguage =
      needsLanguageFallback && typeof managed.language === 'string' && managed.language.trim().length > 0
        ? managed.language
        : undefined
    const fallbackEffort =
      needsEffortFallback && typeof managed.defaultEffort === 'string' && isModelReasoningEffort(managed.defaultEffort)
        ? managed.defaultEffort
        : undefined
    if (fallbackLanguage === undefined && fallbackEffort === undefined) {
      return user
    }

    const fallbackKeys: CcHahaFallbackKey[] = []
    if (fallbackLanguage !== undefined) fallbackKeys.push('language')
    if (fallbackEffort !== undefined) fallbackKeys.push('effort')

    const hydrated: Record<string, unknown> = {
      ...user,
      ...(fallbackLanguage !== undefined ? { language: fallbackLanguage } : {}),
      ...(fallbackEffort !== undefined ? { effort: fallbackEffort } : {}),
    }
    Object.defineProperty(hydrated, CC_HAHA_FALLBACK_KEYS, {
      value: fallbackKeys,
      enumerable: false,
    })
    return hydrated
  }

  /** Read-time upgrade for settings written before the desktop update toggle.
   * Do not rewrite the user-owned file until an explicit preference is saved.
   */
  async getAutoUpdateEnabled(settings?: Record<string, unknown>): Promise<boolean> {
    const user = settings ?? await this.getUserSettings()
    return user.autoUpdateEnabled !== false
  }

  /** Forward read migration: the desktop experiment is opt-in for legacy files. */
  async getLeanModeEnabled(settings?: Record<string, unknown>): Promise<boolean> {
    const user = settings ?? await this.getUserSettings()
    return user.leanModeEnabled === true
  }

  /** 旧设置缺少并发上限时按不限读取，不自动改写用户文件。 */
  async getMaxConcurrentSubagents(settings?: Record<string, unknown>): Promise<number | null> {
    const user = settings ?? await this.getUserSettings()
    const value = user.maxConcurrentSubagents
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
  }

  /** Desktop composer next-prompt suggestions; opt-in because each turn costs an extra request. */
  async getNextPromptSuggestionsEnabled(): Promise<boolean> {
    return (await this.getUserSettings()).nextPromptSuggestionsEnabled === true
  }

  /** Max output tokens escalation mode; missing means 'auto' (follow GrowthBook). */
  async getMaxOutputTokensEscalationMode(): Promise<'auto' | 'enabled' | 'disabled'> {
    const user = await this.getUserSettings()
    const value = user.maxOutputTokensEscalationMode
    return value === 'enabled' || value === 'disabled' ? value : 'auto'
  }

  /** Read-time upgrade for older settings that only stored the team env flag.
   * Keep the original file intact until the user explicitly saves a choice.
   */
  async getAgentTeamsEnabled(): Promise<boolean> {
    const user = await this.getUserSettings()
    if (typeof user.agentTeamsEnabled === 'boolean') return user.agentTeamsEnabled
    const managed = await this.readJsonFile(path.join(this.getConfigDir(), 'cc-haha', 'settings.json'))
    const inherited = await getProcessEnvWithTerminalShellEnvironment()
    const key = 'CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS'
    const legacyValue = normalizeJsonObject(managed.env)?.[key] ??
      normalizeJsonObject(user.env)?.[key] ?? inherited[key]
    return typeof legacyValue === 'string' ? isEnvTruthy(legacyValue) : true
  }

  /** 获取项目级设置 */
  async getProjectSettings(projectRoot?: string): Promise<Record<string, unknown>> {
    return this.readJsonFile(this.getProjectSettingsPath(projectRoot))
  }

  /** 获取项目本地设置 */
  async getLocalSettings(projectRoot?: string): Promise<Record<string, unknown>> {
    return this.readJsonFile(this.getLocalSettingsPath(projectRoot))
  }

  // ---------------------------------------------------------------------------
  // 写入（原子写入：先写临时文件，再 rename）
  // ---------------------------------------------------------------------------

  /** 原子写入 JSON 文件 */
  private async withWriteLock<T>(
    filePath: string,
    task: () => Promise<T>,
  ): Promise<T> {
    const lockKey = path.resolve(filePath)
    const previousWrite = SettingsService.writeLocks.get(lockKey) ?? Promise.resolve()
    const nextWrite = previousWrite
      .catch(() => {})
      .then(task)
    const trackedWrite = nextWrite.then(() => {}, () => {})

    SettingsService.writeLocks.set(lockKey, trackedWrite)

    try {
      return await nextWrite
    } finally {
      if (SettingsService.writeLocks.get(lockKey) === trackedWrite) {
        SettingsService.writeLocks.delete(lockKey)
      }
    }
  }

  private async writeJsonFile(
    filePath: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    const dir = path.dirname(filePath)
    const contents = JSON.stringify(data, null, 2) + '\n'
    let lastError: unknown

    for (let attempt = 0; attempt < 2; attempt++) {
      const tmpFile = `${filePath}.tmp.${process.pid}.${Date.now()}.${randomBytes(6).toString('hex')}`
      try {
        await fs.mkdir(dir, { recursive: true })
        await fs.writeFile(tmpFile, contents, 'utf-8')
        await fs.rename(tmpFile, filePath)
        resetSettingsCache()
        return
      } catch (err) {
        lastError = err
        await fs.unlink(tmpFile).catch(() => {})

        if (
          (err as NodeJS.ErrnoException).code !== 'ENOENT' ||
          attempt === 1
        ) {
          break
        }
      }
    }

    throw ApiError.internal(
      `Failed to write settings to ${filePath}: ${lastError}`,
    )
  }

  /** 更新用户级设置（顶层浅合并，并保留桌面终端的未知子字段） */
  async updateUserSettings(settings: Record<string, unknown>): Promise<void> {
    if (Object.hasOwn(settings, 'leanModeEnabled') && typeof settings.leanModeEnabled !== 'boolean') {
      throw ApiError.badRequest('leanModeEnabled must be a boolean')
    }
    if (Object.hasOwn(settings, 'includeCyberRiskInstruction') && typeof settings.includeCyberRiskInstruction !== 'boolean') {
      throw ApiError.badRequest('includeCyberRiskInstruction must be a boolean')
    }
    if (Object.hasOwn(settings, 'includeCliSyspromptPrefix') && typeof settings.includeCliSyspromptPrefix !== 'boolean') {
      throw ApiError.badRequest('includeCliSyspromptPrefix must be a boolean')
    }
    if (Object.hasOwn(settings, 'autoUpdateEnabled') && typeof settings.autoUpdateEnabled !== 'boolean') {
      throw ApiError.badRequest('autoUpdateEnabled must be a boolean')
    }
    if (Object.hasOwn(settings, 'agentTeamsEnabled') && typeof settings.agentTeamsEnabled !== 'boolean') {
      throw ApiError.badRequest('agentTeamsEnabled must be a boolean')
    }
    if (
      Object.hasOwn(settings, 'agentTeamsDefaultForNewSessions') &&
      typeof settings.agentTeamsDefaultForNewSessions !== 'boolean'
    ) {
      throw ApiError.badRequest('agentTeamsDefaultForNewSessions must be a boolean')
    }
    if (Object.hasOwn(settings, 'maxConcurrentSubagents')) {
      const value = settings.maxConcurrentSubagents
      if (value !== null && !(typeof value === 'number' && Number.isSafeInteger(value) && value > 0)) {
        throw ApiError.badRequest('maxConcurrentSubagents must be null or a positive safe integer')
      }
    }
    if (Object.hasOwn(settings, 'maxOutputTokensEscalationMode')) {
      const value = settings.maxOutputTokensEscalationMode
      if (value !== 'auto' && value !== 'enabled' && value !== 'disabled') {
        throw ApiError.badRequest('maxOutputTokensEscalationMode must be auto, enabled, or disabled')
      }
    }
    if (Object.hasOwn(settings, 'fastMode')) {
      const value = settings.fastMode
      if (value !== undefined && value !== null && typeof value !== 'boolean') {
        throw ApiError.badRequest('fastMode must be a boolean or null')
      }
    }
    if (Object.hasOwn(settings, 'customSystemPrompt')) {
      const value = settings.customSystemPrompt
      if (value !== undefined && value !== null) {
        if (typeof value !== 'object' || Array.isArray(value)) {
          throw ApiError.badRequest('customSystemPrompt must be an object with mode and text')
        }
        const { mode, text } = value as { mode?: unknown; text?: unknown }
        if (
          mode !== undefined &&
          !CUSTOM_SYSTEM_PROMPT_MODES.includes(mode as CustomSystemPromptMode)
        ) {
          throw ApiError.badRequest('customSystemPrompt.mode must be off, append, or replace')
        }
        if (text !== undefined && typeof text !== 'string') {
          throw ApiError.badRequest('customSystemPrompt.text must be a string')
        }
      }
    }
    const filePath = this.getUserSettingsPath()
    await this.withWriteLock(filePath, async () => {
      const current = await this.readJsonFile(filePath)
      const merged = Object.assign({}, current, settings)
      delete merged.ccHahaFallbackKeys

      if (
        Object.hasOwn(settings, 'language') &&
        (settings.language === undefined || settings.language === null)
      ) {
        delete merged.language
      }

      if (
        Object.hasOwn(settings, 'fastMode') &&
        (settings.fastMode === undefined || settings.fastMode === null)
      ) {
        delete merged.fastMode
      }

      if (Object.hasOwn(settings, 'customSystemPrompt')) {
        if (
          settings.customSystemPrompt === undefined ||
          settings.customSystemPrompt === null
        ) {
          delete merged.customSystemPrompt
        } else {
          merged.customSystemPrompt = normalizeCustomSystemPromptSettings(
            settings.customSystemPrompt,
          )
        }
      }

      const hasEffort = Object.hasOwn(settings, 'effort')
      const hasEffortLevel = Object.hasOwn(settings, 'effortLevel')
      if (hasEffort) {
        if (settings.effort === undefined || settings.effort === null || settings.effort === '') {
          delete merged.effort
          if (
            !hasEffortLevel ||
            settings.effortLevel === undefined ||
            settings.effortLevel === null ||
            settings.effortLevel === ''
          ) {
            delete merged.effortLevel
          } else if (typeof settings.effortLevel === 'string' && isModelReasoningEffort(settings.effortLevel)) {
            merged.effort = settings.effortLevel
            if (isSchemaEffortLevel(settings.effortLevel)) {
              merged.effortLevel = settings.effortLevel
            } else {
              delete merged.effortLevel
            }
          }
        } else if (typeof settings.effort === 'string' && isModelReasoningEffort(settings.effort)) {
          merged.effort = settings.effort
          if (isSchemaEffortLevel(settings.effort)) {
            merged.effortLevel = settings.effort
          } else {
            delete merged.effortLevel
          }
        }
      } else if (hasEffortLevel) {
        if (
          settings.effortLevel === undefined ||
          settings.effortLevel === null ||
          settings.effortLevel === ''
        ) {
          delete merged.effortLevel
          delete merged.effort
        } else if (typeof settings.effortLevel === 'string' && isModelReasoningEffort(settings.effortLevel)) {
          merged.effort = settings.effortLevel
          if (isSchemaEffortLevel(settings.effortLevel)) {
            merged.effortLevel = settings.effortLevel
          } else {
            delete merged.effortLevel
          }
        }
      }
      const currentDesktopTerminal = normalizeJsonObject(current.desktopTerminal)
      const updatedDesktopTerminal = normalizeJsonObject(settings.desktopTerminal)
      if (currentDesktopTerminal && updatedDesktopTerminal) {
        merged.desktopTerminal = Object.assign(
          {},
          currentDesktopTerminal,
          updatedDesktopTerminal,
        )
      }
      await this.writeJsonFile(filePath, merged)
    })
    await this.syncGeneralPreferencesBackup(settings)
  }

  private async syncGeneralPreferencesBackup(settings: Record<string, unknown>): Promise<void> {
    const hasEffort = Object.hasOwn(settings, 'effort')
    const hasEffortLevel = Object.hasOwn(settings, 'effortLevel')
    const hasLanguage = Object.hasOwn(settings, 'language')
    if (!hasEffort && !hasEffortLevel && !hasLanguage) {
      return
    }

    const nextDefaultEffort =
      hasEffort || hasEffortLevel
        ? hasEffort && typeof settings.effort === 'string' && isModelReasoningEffort(settings.effort)
          ? settings.effort
          : hasEffortLevel && typeof settings.effortLevel === 'string' && isModelReasoningEffort(settings.effortLevel)
            ? settings.effortLevel
            : null
        : undefined
    const nextLanguage = hasLanguage
      ? (typeof settings.language === 'string' && settings.language.trim().length > 0 ? settings.language : null)
      : undefined

    const onlyClearing =
      (nextDefaultEffort === undefined || nextDefaultEffort === null) &&
      (nextLanguage === undefined || nextLanguage === null)
    if (onlyClearing) {
      const managedPath = path.join(this.getConfigDir(), 'cc-haha', 'settings.json')
      const exists = await fs.access(managedPath).then(() => true, () => false)
      if (!exists) {
        return
      }
    }

    await this.managedSettingsService.updateSettings((current) => {
      const next: Record<string, unknown> = { ...current }
      if (nextDefaultEffort !== undefined) {
        if (nextDefaultEffort === null) {
          delete next.defaultEffort
        } else {
          next.defaultEffort = nextDefaultEffort
        }
      }
      if (nextLanguage !== undefined) {
        if (nextLanguage === null) {
          delete next.language
        } else {
          next.language = nextLanguage
        }
      }
      return { settings: next, result: undefined }
    })
  }

  /**
   * Persist the model aliases owned by the built-in Claude OAuth provider while
   * preserving unrelated user env keys. The provider picker writes all aliases
   * as one locked update so two settings actions cannot lose each other's env.
   */
  async updateOfficialModelMapping(
    modelsOrResolver: ModelMapping | (() => Promise<ModelMapping | null> | ModelMapping | null),
  ): Promise<void> {
    const filePath = this.getUserSettingsPath()
    await this.withWriteLock(filePath, async () => {
      const models = typeof modelsOrResolver === 'function'
        ? await modelsOrResolver()
        : modelsOrResolver
      if (!models) return

      const current = await this.readJsonFile(filePath)
      const env = {
        ...(normalizeJsonObject(current.env) as Record<string, string> | undefined),
        ANTHROPIC_MODEL: models.main,
        ANTHROPIC_DEFAULT_HAIKU_MODEL: models.haiku,
        ANTHROPIC_DEFAULT_SONNET_MODEL: models.sonnet,
        ANTHROPIC_DEFAULT_OPUS_MODEL: models.opus,
      }
      if (models.fable) {
        env.ANTHROPIC_DEFAULT_FABLE_MODEL = models.fable
      } else {
        delete env.ANTHROPIC_DEFAULT_FABLE_MODEL
      }

      const next = {
        ...current,
        model: models.main,
        env,
      }
      delete next.modelContext
      await this.writeJsonFile(filePath, next)
    })
  }

  /** 更新项目级设置（浅合并） */
  async updateProjectSettings(
    settings: Record<string, unknown>,
    projectRoot?: string,
  ): Promise<void> {
    const filePath = this.getProjectSettingsPath(projectRoot)
    await this.withWriteLock(filePath, async () => {
      const current = await this.readJsonFile(filePath)
      const merged = Object.assign({}, current, settings)
      await this.writeJsonFile(filePath, merged)
    })
  }

  /** 更新项目本地设置（浅合并） */
  async updateLocalSettings(
    settings: Record<string, unknown>,
    projectRoot?: string,
  ): Promise<void> {
    const root = projectRoot || this.projectRoot
    const filePath = this.getLocalSettingsPath(projectRoot)
    await this.withWriteLock(filePath, async () => {
      const current = await this.readJsonFile(filePath)
      const merged = Object.assign({}, current, settings)
      await this.writeJsonFile(filePath, merged)
    })
    if (root) {
      void addFileGlobRuleToGitignore('.claude/settings.local.json', root)
    }
  }

  /**
   * 合并单个内置 Agent 的 model/provider/effort 覆盖。
   *
   * `patch` 为 null 时删除 model/provider/effort；字段值为 null 时只删该字段。
   * 条目清空后连同条目一起删除，`builtInAgentOverrides` 变空时删掉这个 key，
   * 不在用户的 settings.json 里留下空壳。
   *
   * 不走 updateUserSettings：那是顶层浅合并，传一个 builtInAgentOverrides 会
   * 整体替换 record。若在调用方先读再算差量，读改写就落在写锁之外，连点两个
   * Agent 会丢掉一次更新。
   */
  async updateBuiltInAgentOverride(
    agentType: string,
    patch: {
      model?: string | null
      provider?: string | null
      effort?: string | number | null
    } | null,
  ): Promise<void> {
    const filePath = this.getUserSettingsPath()
    await this.withWriteLock(filePath, async () => {
      const current = await this.readJsonFile(filePath)
      const overrides = { ...(normalizeJsonObject(current.builtInAgentOverrides) ?? {}) }

      const entry = { ...(normalizeJsonObject(overrides[agentType]) ?? {}) }
      if (patch === null) {
        // Clear only the fields this API owns. The schema deliberately allows
        // future per-agent fields, so reset must not erase data written by a
        // newer client or another settings editor.
        delete entry.model
        delete entry.provider
        delete entry.effort
      } else {
        for (const field of ['model', 'provider', 'effort'] as const) {
          if (!Object.hasOwn(patch, field)) continue
          if (patch[field] === null) {
            delete entry[field]
          } else {
            entry[field] = patch[field]
          }
        }
      }
      if (Object.keys(entry).length === 0) {
        delete overrides[agentType]
      } else {
        overrides[agentType] = entry
      }

      const merged = Object.assign({}, current)
      if (Object.keys(overrides).length === 0) {
        delete merged.builtInAgentOverrides
      } else {
        merged.builtInAgentOverrides = overrides
      }
      await this.writeJsonFile(filePath, merged)
    })
  }

  // ---------------------------------------------------------------------------
  // 权限模式
  // ---------------------------------------------------------------------------

  /** 获取当前权限模式 */
  async getPermissionMode(): Promise<string> {
    const settings = await this.getUserSettings()
    const mode = settings.defaultMode
    return isValidPermissionMode(mode)
      ? mode
      : 'default'
  }

  /** 设置权限模式 */
  async setPermissionMode(mode: string): Promise<void> {
    if (!isValidPermissionMode(mode)) {
      throw ApiError.badRequest(
        `Invalid permission mode: "${mode}". Valid modes: ${VALID_PERMISSION_MODES.join(', ')}`,
      )
    }
    await this.updateUserSettings({ defaultMode: mode })
  }
}
