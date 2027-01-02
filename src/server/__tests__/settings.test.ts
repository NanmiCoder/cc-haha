/**
 * Unit tests for Settings, Models, and Status APIs
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach, spyOn } from 'bun:test'
import * as fs from 'fs/promises'
import * as path from 'path'
import * as os from 'os'
import { SettingsService } from '../services/settingsService.js'
import { conversationService } from '../services/conversationService.js'
import { handleSettingsApi } from '../api/settings.js'
import { handleModelsApi } from '../api/models.js'
import { handleStatusApi, resetUsage, addUsage } from '../api/status.js'
import { getRuntimeSettings } from '../ws/handler.js'
import { ProviderService } from '../services/providerService.js'
import { clearDeepSeekAccountModelCatalogCache } from '../../services/deepseekAuth/modelCatalog.js'
import { hahaOAuthService } from '../services/hahaOAuthService.js'
import * as claudeModelCatalog from '../services/claudeModelCatalog.js'
import { hahaOpenAIOAuthService } from '../services/hahaOpenAIOAuthService.js'
import { OPENAI_CODEX_CLIENT_VERSION } from '../../services/openaiAuth/client.js'
import { OPENAI_CODEX_RELEASE_SOURCES } from '../../services/openaiAuth/clientVersion.js'
import {
  clearOpenAICodexModelCatalogCache,
} from '../../services/openaiAuth/modelCatalog.js'
import {
  clearOpenAIOAuthTokenCache,
} from '../../services/openaiAuth/storage.js'
import { plainTextStorage } from '../../utils/secureStorage/plainTextStorage.js'
import {
  clearKeychainCache,
  primeKeychainCacheFromPrefetch,
} from '../../utils/secureStorage/macOsKeychainHelpers.js'
import type { OpenAIOAuthTokens } from '../../services/openaiAuth/types.js'
import {
  getMaxOpus46_1MOption,
  getMaxSonnet46_1MOption,
  getModelOptions,
  getOpus46_1MOption,
  getSonnet46_1MOption,
} from '../../utils/model/modelOptions.js'
import {
  getDefaultMainLoopModelSetting,
  parseUserSpecifiedModel,
} from '../../utils/model/model.js'
import {
  getSettingsForSource,
  updateSettingsForSource,
} from '../../utils/settings/settings.js'
import { resetSettingsCache } from '../../utils/settings/settingsCache.js'
import { clearAllOutputStylesCache } from '../../constants/outputStyles.js'
import { clearOutputStyleCaches } from '../../outputStyles/loadOutputStylesDir.js'
import * as terminalShellEnvironment from '../../utils/terminalShellEnvironment.js'
import { clearAntigravityTokenUsageCache } from '../services/antigravityTokenUsage.js'

// ─── Test helpers ─────────────────────────────────────────────────────────────

let tmpDir: string
let originalConfigDir: string | undefined
let originalHome: string | undefined
let originalUserProfile: string | undefined
let originalShell: string | undefined
let originalPath: string | undefined
let originalCliPath: string | undefined
let originalAnthropicApiKey: string | undefined
let originalAnthropicBaseUrl: string | undefined
let originalAnthropicModel: string | undefined
let originalAnthropicDefaultHaikuModel: string | undefined
let originalAnthropicDefaultSonnetModel: string | undefined
let originalAnthropicDefaultOpusModel: string | undefined
let originalAnthropicDefaultFableModel: string | undefined
let originalAnthropicDefaultFableModelName: string | undefined
let originalDisable1mContext: string | undefined
let originalAntigravityAppDataDir: string | undefined

async function setup() {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-test-'))
  resetSettingsCache()
  clearAllOutputStylesCache()
  clearOutputStyleCaches()
  clearAntigravityTokenUsageCache()
  originalConfigDir = process.env.CLAUDE_CONFIG_DIR
  originalHome = process.env.HOME
  originalUserProfile = process.env.USERPROFILE
  originalShell = process.env.SHELL
  originalPath = process.env.PATH
  originalCliPath = process.env.CLAUDE_CLI_PATH
  originalAnthropicApiKey = process.env.ANTHROPIC_API_KEY
  originalAnthropicBaseUrl = process.env.ANTHROPIC_BASE_URL
  originalAnthropicModel = process.env.ANTHROPIC_MODEL
  originalAnthropicDefaultHaikuModel = process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL
  originalAnthropicDefaultSonnetModel = process.env.ANTHROPIC_DEFAULT_SONNET_MODEL
  originalAnthropicDefaultOpusModel = process.env.ANTHROPIC_DEFAULT_OPUS_MODEL
  originalAnthropicDefaultFableModel = process.env.ANTHROPIC_DEFAULT_FABLE_MODEL
  originalAnthropicDefaultFableModelName = process.env.ANTHROPIC_DEFAULT_FABLE_MODEL_NAME
  originalDisable1mContext = process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT
  originalAntigravityAppDataDir = process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR
  process.env.CLAUDE_CONFIG_DIR = tmpDir
  process.env.HOME = tmpDir
  process.env.USERPROFILE = tmpDir
  process.env.SHELL = '/bin/zsh'
  process.env.PATH = ''
  delete process.env.ANTHROPIC_API_KEY
  delete process.env.ANTHROPIC_BASE_URL
  delete process.env.ANTHROPIC_MODEL
  delete process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL
  delete process.env.ANTHROPIC_DEFAULT_SONNET_MODEL
  delete process.env.ANTHROPIC_DEFAULT_OPUS_MODEL
  delete process.env.ANTHROPIC_DEFAULT_FABLE_MODEL
  delete process.env.ANTHROPIC_DEFAULT_FABLE_MODEL_NAME
  delete process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT
  delete process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR
  clearKeychainCache()
  primeKeychainCacheFromPrefetch(null)
  clearOpenAIOAuthTokenCache()
}

async function teardown() {
  plainTextStorage.delete()
  clearKeychainCache()
  clearOpenAIOAuthTokenCache()
  clearAntigravityTokenUsageCache()
  resetSettingsCache()
  clearAllOutputStylesCache()
  clearOutputStyleCaches()

  if (originalAntigravityAppDataDir !== undefined) {
    process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR = originalAntigravityAppDataDir
  } else {
    delete process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR
  }

  if (originalConfigDir !== undefined) {
    process.env.CLAUDE_CONFIG_DIR = originalConfigDir
  } else {
    delete process.env.CLAUDE_CONFIG_DIR
  }

  if (originalHome !== undefined) {
    process.env.HOME = originalHome
  } else {
    delete process.env.HOME
  }

  if (originalUserProfile !== undefined) {
    process.env.USERPROFILE = originalUserProfile
  } else {
    delete process.env.USERPROFILE
  }

  if (originalShell !== undefined) {
    process.env.SHELL = originalShell
  } else {
    delete process.env.SHELL
  }

  if (originalPath !== undefined) {
    process.env.PATH = originalPath
  } else {
    delete process.env.PATH
  }

  if (originalCliPath !== undefined) {
    process.env.CLAUDE_CLI_PATH = originalCliPath
  } else {
    delete process.env.CLAUDE_CLI_PATH
  }

  if (originalAnthropicApiKey !== undefined) {
    process.env.ANTHROPIC_API_KEY = originalAnthropicApiKey
  } else {
    delete process.env.ANTHROPIC_API_KEY
  }

  if (originalAnthropicBaseUrl !== undefined) {
    process.env.ANTHROPIC_BASE_URL = originalAnthropicBaseUrl
  } else {
    delete process.env.ANTHROPIC_BASE_URL
  }

  if (originalAnthropicModel !== undefined) {
    process.env.ANTHROPIC_MODEL = originalAnthropicModel
  } else {
    delete process.env.ANTHROPIC_MODEL
  }

  if (originalAnthropicDefaultHaikuModel !== undefined) {
    process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL = originalAnthropicDefaultHaikuModel
  } else {
    delete process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL
  }

  if (originalAnthropicDefaultSonnetModel !== undefined) {
    process.env.ANTHROPIC_DEFAULT_SONNET_MODEL = originalAnthropicDefaultSonnetModel
  } else {
    delete process.env.ANTHROPIC_DEFAULT_SONNET_MODEL
  }

  if (originalAnthropicDefaultOpusModel !== undefined) {
    process.env.ANTHROPIC_DEFAULT_OPUS_MODEL = originalAnthropicDefaultOpusModel
  } else {
    delete process.env.ANTHROPIC_DEFAULT_OPUS_MODEL
  }

  if (originalAnthropicDefaultFableModel !== undefined) {
    process.env.ANTHROPIC_DEFAULT_FABLE_MODEL = originalAnthropicDefaultFableModel
  } else {
    delete process.env.ANTHROPIC_DEFAULT_FABLE_MODEL
  }

  if (originalAnthropicDefaultFableModelName !== undefined) {
    process.env.ANTHROPIC_DEFAULT_FABLE_MODEL_NAME = originalAnthropicDefaultFableModelName
  } else {
    delete process.env.ANTHROPIC_DEFAULT_FABLE_MODEL_NAME
  }

  if (originalDisable1mContext !== undefined) {
    process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT = originalDisable1mContext
  } else {
    delete process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT
  }

  await fs.rm(tmpDir, { recursive: true, force: true })
}

function saveTestOpenAIOAuthTokens(tokens: OpenAIOAuthTokens) {
  plainTextStorage.update({ openaiCodexOauth: tokens })
  clearOpenAIOAuthTokenCache()
}

/** 创建一个模拟 Request */
function makeRequest(
  method: string,
  urlStr: string,
  body?: Record<string, unknown>,
): { req: Request; url: URL; segments: string[] } {
  const url = new URL(urlStr, 'http://localhost:3456')
  const init: RequestInit = { method }
  if (body) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  const req = new Request(url.toString(), init)
  const segments = url.pathname.split('/').filter(Boolean)
  return { req, url, segments }
}

// =============================================================================
// SettingsService
// =============================================================================

describe('SettingsService', () => {
  beforeEach(setup)
  afterEach(teardown)

  it('should return empty object when settings file does not exist', async () => {
    const svc = new SettingsService()
    const settings = await svc.getUserSettings()
    expect(settings).toEqual({})
  })

  it('reads the same legacy shell opt-out used when spawning desktop sessions', async () => {
    const shellEnv = spyOn(terminalShellEnvironment, 'getProcessEnvWithTerminalShellEnvironment')
      .mockResolvedValue({ CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '0' })
    try {
      const service = new SettingsService()
      expect(await service.getAgentTeamsEnabled()).toBe(false)
      await service.updateUserSettings({ agentTeamsEnabled: true })
      expect(await service.getAgentTeamsEnabled()).toBe(true)
    } finally {
      shellEnv.mockRestore()
    }
  })

  it('should recover from malformed user settings after an upgrade', async () => {
    await fs.writeFile(path.join(tmpDir, 'settings.json'), '{not json', 'utf-8')

    const svc = new SettingsService()
    const settings = await svc.getUserSettings()
    const files = await fs.readdir(tmpDir)

    expect(settings).toEqual({})
    expect(files.some((name) => name.startsWith('settings.json.invalid-'))).toBe(true)
  })

  it('should write and read user settings', async () => {
    const svc = new SettingsService()
    await svc.updateUserSettings({ theme: 'dark', model: 'claude-opus-4-7' })

    const settings = await svc.getUserSettings()
    expect(settings.theme).toBe('dark')
    expect(settings.model).toBe('claude-opus-4-7')
  })

  it('should write and read the pure white theme setting', async () => {
    const svc = new SettingsService()
    await svc.updateUserSettings({ theme: 'white' })

    const settings = await svc.getUserSettings()
    expect(settings.theme).toBe('white')
  })

  it('should merge settings on update (shallow merge)', async () => {
    const svc = new SettingsService()
    await svc.updateUserSettings({ theme: 'dark' })
    await svc.updateUserSettings({ model: 'claude-haiku-4-5' })

    const settings = await svc.getUserSettings()
    expect(settings.theme).toBe('dark')
    expect(settings.model).toBe('claude-haiku-4-5')
  })

  it('should preserve unknown desktop terminal fields from older or future settings', async () => {
    await fs.writeFile(
      path.join(tmpDir, 'settings.json'),
      JSON.stringify({
        desktopTerminal: {
          startupShell: 'system',
          customShellPath: '',
          legacyEncoding: 'utf-8',
          futureProfile: {
            id: 'work',
            inheritEnvironment: false,
          },
        },
      }),
      'utf-8',
    )

    const svc = new SettingsService()
    await svc.updateUserSettings({ desktopTerminal: { fontFamily: 'MesloLGS NF', fontSize: 18 } })
    await svc.updateUserSettings({
      desktopTerminal: {
        startupShell: 'pwsh',
        customShellPath: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
      },
    })

    expect(await svc.getUserSettings()).toMatchObject({
      desktopTerminal: {
        startupShell: 'pwsh',
        customShellPath: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
        legacyEncoding: 'utf-8',
        fontFamily: 'MesloLGS NF',
        fontSize: 18,
        futureProfile: {
          id: 'work',
          inheritEnvironment: false,
        },
      },
    })
    expect(JSON.parse(await fs.readFile(path.join(tmpDir, 'settings.json'), 'utf-8')).desktopTerminal)
      .toMatchObject({ fontFamily: 'MesloLGS NF', fontSize: 18, startupShell: 'pwsh', legacyEncoding: 'utf-8' })
  })

  it('should not let cached CLI settings overwrite desktop settings updates', async () => {
    const svc = new SettingsService()
    await svc.updateUserSettings({
      enabledPlugins: {
        'demo@test-market': false,
      },
    })

    expect(getSettingsForSource('userSettings')?.enabledPlugins?.['demo@test-market']).toBe(false)

    await svc.updateUserSettings({
      language: 'chinese',
      desktopNotificationsEnabled: true,
      alwaysThinkingEnabled: false,
    })

    const { error } = updateSettingsForSource('userSettings', {
      enabledPlugins: {
        ...getSettingsForSource('userSettings')?.enabledPlugins,
        'demo@test-market': true,
      },
    })
    expect(error).toBeNull()

    const settings = await svc.getUserSettings()
    expect(settings.language).toBe('chinese')
    expect(settings.desktopNotificationsEnabled).toBe(true)
    expect(settings.alwaysThinkingEnabled).toBe(false)
    expect((settings.enabledPlugins as Record<string, unknown>)['demo@test-market']).toBe(true)
  })

  it('should read and write project settings', async () => {
    const projectRoot = path.join(tmpDir, 'myproject')
    await fs.mkdir(path.join(projectRoot, '.claude'), { recursive: true })

    const svc = new SettingsService(projectRoot)
    await svc.updateProjectSettings({ outputStyle: 'verbose' })

    const settings = await svc.getProjectSettings()
    expect(settings.outputStyle).toBe('verbose')
  })

  it('should read and write project-local settings', async () => {
    const projectRoot = path.join(tmpDir, 'myproject')
    const svc = new SettingsService(projectRoot)

    await svc.updateLocalSettings({
      outputStyle: 'Learning',
      preserved: true,
    })
    await svc.updateLocalSettings({
      theme: 'dark',
    })

    const settings = await svc.getLocalSettings()
    expect(settings.outputStyle).toBe('Learning')
    expect(settings.preserved).toBe(true)
    expect(settings.theme).toBe('dark')
  })

  it('should merge user and project settings', async () => {
    const projectRoot = path.join(tmpDir, 'myproject')
    await fs.mkdir(path.join(projectRoot, '.claude'), { recursive: true })

    const svc = new SettingsService(projectRoot)
    await svc.updateUserSettings({ theme: 'dark', model: 'claude-opus-4-7' })
    await svc.updateProjectSettings({ theme: 'light' })

    const merged = await svc.getSettings()
    // project overrides user
    expect(merged.theme).toBe('light')
    // user value preserved when not overridden
    expect(merged.model).toBe('claude-opus-4-7')
  })

  it('should get default permission mode', async () => {
    const svc = new SettingsService()
    const mode = await svc.getPermissionMode()
    expect(mode).toBe('default')
  })

  it('should ignore stale invalid permission modes from older installs', async () => {
    await fs.writeFile(
      path.join(tmpDir, 'settings.json'),
      JSON.stringify({ defaultMode: 'legacy-yolo' }),
      'utf-8',
    )

    const svc = new SettingsService()
    const mode = await svc.getPermissionMode()

    expect(mode).toBe('default')
  })

  it('should set and get permission mode', async () => {
    const svc = new SettingsService()
    await svc.setPermissionMode('plan')
    const mode = await svc.getPermissionMode()
    expect(mode).toBe('plan')
  })

  it('should persist auto as the user default permission mode', async () => {
    const svc = new SettingsService()

    await svc.setPermissionMode('auto')

    expect(await svc.getPermissionMode()).toBe('auto')
    expect(await svc.getUserSettings()).toMatchObject({ defaultMode: 'auto' })
  })

  it('should reject invalid permission mode', async () => {
    const svc = new SettingsService()
    await expect(svc.setPermissionMode('invalid')).rejects.toThrow('Invalid permission mode')
  })

  it('should preserve other settings when updating permission mode', async () => {
    const svc = new SettingsService()
    await svc.updateUserSettings({ theme: 'dark' })
    await svc.setPermissionMode('acceptEdits')

    const settings = await svc.getUserSettings()
    expect(settings.theme).toBe('dark')
    expect(settings.defaultMode).toBe('acceptEdits')
  })

  it('should serialize concurrent user settings writes to the same file', async () => {
    const svc = new SettingsService()
    const originalNow = Date.now
    Date.now = () => 1776695497171

    try {
      await Promise.all([
        svc.updateUserSettings({ theme: 'dark' }),
        svc.setPermissionMode('bypassPermissions'),
      ])
    } finally {
      Date.now = originalNow
    }

    const settings = await svc.getUserSettings()
    expect(settings.theme).toBe('dark')
    expect(settings.defaultMode).toBe('bypassPermissions')
  })
})

// =============================================================================
// Settings API
// =============================================================================

describe('Settings API', () => {
  beforeEach(setup)
  afterEach(teardown)

  it('GET /api/settings should return merged settings', async () => {
    // Seed some user settings
    const settingsPath = path.join(tmpDir, 'settings.json')
    await fs.writeFile(settingsPath, JSON.stringify({ theme: 'dark' }))

    const { req, url, segments } = makeRequest('GET', '/api/settings')
    const res = await handleSettingsApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.theme).toBe('dark')
  })

  it('GET /api/settings/user should return user settings', async () => {
    const { req, url, segments } = makeRequest('GET', '/api/settings/user')
    const res = await handleSettingsApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual({ agentTeamsEnabled: true, leanModeEnabled: false, autoUpdateEnabled: true, maxConcurrentSubagents: null })
  })

  it('读取旧设置为不限，并通过 API 保存数量和恢复不限', async () => {
    const settingsPath = path.join(tmpDir, 'settings.json')
    const legacy = { env: { KEEP_ME: 'unchanged' }, futureSetting: { keep: true } }
    const original = JSON.stringify(legacy)
    await fs.writeFile(settingsPath, original)
    const initial = makeRequest('GET', '/api/settings/user')
    const response = await handleSettingsApi(initial.req, initial.url, initial.segments)
    expect(await response.json()).toMatchObject({ maxConcurrentSubagents: null, ...legacy })
    expect(await fs.readFile(settingsPath, 'utf-8')).toBe(original)

    for (const limit of [4, 1, null]) {
      const put = makeRequest('PUT', '/api/settings/user', { maxConcurrentSubagents: limit })
      expect((await handleSettingsApi(put.req, put.url, put.segments)).status).toBe(200)
      const get = makeRequest('GET', '/api/settings/user')
      const saved = await handleSettingsApi(get.req, get.url, get.segments)
      expect(await saved.json()).toMatchObject({ maxConcurrentSubagents: limit, ...legacy })
      expect(JSON.parse(await fs.readFile(settingsPath, 'utf-8'))).toEqual({ ...legacy, maxConcurrentSubagents: limit })
    }
  })

  it.each([0, -1, 1.5, '3', false, {}, Number.MAX_SAFE_INTEGER + 1])('API 拒绝非法并发上限 %j 且不改写设置', async value => {
    const put = makeRequest('PUT', '/api/settings/user', { maxConcurrentSubagents: value })
    expect((await handleSettingsApi(put.req, put.url, put.segments)).status).toBe(400)
    expect(await new SettingsService().getUserSettings()).toEqual({})
  })

  it('persists lean mode through the user settings API and preserves unrelated fields', async () => {
    const settingsPath = path.join(tmpDir, 'settings.json')
    const original = JSON.stringify({ futureSetting: { keep: true } })
    await fs.writeFile(settingsPath, original)
    const initial = makeRequest('GET', '/api/settings/user')
    const oldSettings = await handleSettingsApi(initial.req, initial.url, initial.segments)
    expect(await oldSettings.json()).toMatchObject({ leanModeEnabled: false, futureSetting: { keep: true } })
    expect(await fs.readFile(settingsPath, 'utf-8')).toBe(original)

    for (const enabled of [true, false]) {
      const put = makeRequest('PUT', '/api/settings/user', { leanModeEnabled: enabled })
      expect((await handleSettingsApi(put.req, put.url, put.segments)).status).toBe(200)
      const get = makeRequest('GET', '/api/settings/user')
      const response = await handleSettingsApi(get.req, get.url, get.segments)
      expect(await response.json()).toMatchObject({ leanModeEnabled: enabled, futureSetting: { keep: true } })
      expect(JSON.parse(await fs.readFile(settingsPath, 'utf-8'))).toEqual({ futureSetting: { keep: true }, leanModeEnabled: enabled })
    }
  })

  it.each(['false', null, 1])('rejects invalid lean mode preference %j without changing settings', async value => {
    const put = makeRequest('PUT', '/api/settings/user', { leanModeEnabled: value })
    expect((await handleSettingsApi(put.req, put.url, put.segments)).status).toBe(400)
    expect(await new SettingsService().getUserSettings()).toEqual({})
  })

  it('persists includeCyberRiskInstruction through the user settings API and preserves unrelated fields', async () => {
    const settingsPath = path.join(tmpDir, 'settings.json')
    const original = JSON.stringify({ futureSetting: { keep: true } })
    await fs.writeFile(settingsPath, original)

    for (const included of [false, true]) {
      const put = makeRequest('PUT', '/api/settings/user', { includeCyberRiskInstruction: included })
      expect((await handleSettingsApi(put.req, put.url, put.segments)).status).toBe(200)
      const get = makeRequest('GET', '/api/settings/user')
      const response = await handleSettingsApi(get.req, get.url, get.segments)
      expect(await response.json()).toMatchObject({ includeCyberRiskInstruction: included, futureSetting: { keep: true } })
      expect(JSON.parse(await fs.readFile(settingsPath, 'utf-8'))).toEqual({
        futureSetting: { keep: true },
        includeCyberRiskInstruction: included,
      })
    }
  })

  it.each(['false', null, 1])('rejects invalid includeCyberRiskInstruction preference %j without changing settings', async value => {
    const put = makeRequest('PUT', '/api/settings/user', { includeCyberRiskInstruction: value })
    expect((await handleSettingsApi(put.req, put.url, put.segments)).status).toBe(400)
    expect(await new SettingsService().getUserSettings()).toEqual({})
  })

  it('persists includeCliSyspromptPrefix through the user settings API and preserves unrelated fields', async () => {
    const settingsPath = path.join(tmpDir, 'settings.json')
    const original = JSON.stringify({ futureSetting: { keep: true } })
    await fs.writeFile(settingsPath, original)

    for (const included of [false, true]) {
      const put = makeRequest('PUT', '/api/settings/user', { includeCliSyspromptPrefix: included })
      expect((await handleSettingsApi(put.req, put.url, put.segments)).status).toBe(200)
      const get = makeRequest('GET', '/api/settings/user')
      const response = await handleSettingsApi(get.req, get.url, get.segments)
      expect(await response.json()).toMatchObject({ includeCliSyspromptPrefix: included, futureSetting: { keep: true } })
      expect(JSON.parse(await fs.readFile(settingsPath, 'utf-8'))).toEqual({
        futureSetting: { keep: true },
        includeCliSyspromptPrefix: included,
      })
    }
  })

  it.each(['false', null, 1])('rejects invalid includeCliSyspromptPrefix preference %j without changing settings', async value => {
    const put = makeRequest('PUT', '/api/settings/user', { includeCliSyspromptPrefix: value })
    expect((await handleSettingsApi(put.req, put.url, put.segments)).status).toBe(400)
    expect(await new SettingsService().getUserSettings()).toEqual({})
  })

  it('persists automatic updates through the user settings API and preserves unrelated fields', async () => {
    const settingsPath = path.join(tmpDir, 'settings.json')
    const original = JSON.stringify({ futureSetting: { keep: true } })
    await fs.writeFile(settingsPath, original)
    const initial = makeRequest('GET', '/api/settings/user')
    const oldSettings = await handleSettingsApi(initial.req, initial.url, initial.segments)
    expect(await oldSettings.json()).toMatchObject({ autoUpdateEnabled: true, futureSetting: { keep: true } })
    expect(await fs.readFile(settingsPath, 'utf-8')).toBe(original)

    for (const enabled of [false, true]) {
      const put = makeRequest('PUT', '/api/settings/user', { autoUpdateEnabled: enabled })
      expect((await handleSettingsApi(put.req, put.url, put.segments)).status).toBe(200)
      const get = makeRequest('GET', '/api/settings/user')
      const response = await handleSettingsApi(get.req, get.url, get.segments)
      expect(await response.json()).toMatchObject({ autoUpdateEnabled: enabled, futureSetting: { keep: true } })
      expect(JSON.parse(await fs.readFile(settingsPath, 'utf-8'))).toEqual({ futureSetting: { keep: true }, autoUpdateEnabled: enabled })
    }
  })

  it.each(['false', null, 1])('rejects invalid automatic update preference %j without changing settings', async value => {
    const put = makeRequest('PUT', '/api/settings/user', { autoUpdateEnabled: value })
    expect((await handleSettingsApi(put.req, put.url, put.segments)).status).toBe(400)
    expect(await new SettingsService().getUserSettings()).toEqual({})
  })

  it('persists the General team preference across reads and overrides legacy env', async () => {
    await fs.writeFile(path.join(tmpDir, 'settings.json'), JSON.stringify({
      env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '0', KEEP_ME: 'unchanged' },
      futureSetting: { keep: true },
    }))
    for (const enabled of [true, false]) {
      const put = makeRequest('PUT', '/api/settings/user', { agentTeamsEnabled: enabled })
      expect((await handleSettingsApi(put.req, put.url, put.segments)).status).toBe(200)
      const get = makeRequest('GET', '/api/settings/user')
      const response = await handleSettingsApi(get.req, get.url, get.segments)
      expect(await response.json()).toMatchObject({ agentTeamsEnabled: enabled, futureSetting: { keep: true } })
      const persisted = JSON.parse(await fs.readFile(path.join(tmpDir, 'settings.json'), 'utf-8'))
      expect(persisted.agentTeamsEnabled).toBe(enabled)
      expect(persisted.env.KEEP_ME).toBe('unchanged')
      expect(persisted.schemaVersion).toBeUndefined()
    }
  })

  it.each(['false', null, 1])('rejects invalid team preference %j without changing settings', async value => {
    const put = makeRequest('PUT', '/api/settings/user', { agentTeamsEnabled: value })
    expect((await handleSettingsApi(put.req, put.url, put.segments)).status).toBe(400)
    expect(await new SettingsService().getUserSettings()).toEqual({})
  })

  it('reads legacy settings without agentTeamsDefaultForNewSessions as false without rewriting and round-trips booleans', async () => {
    const settingsPath = path.join(tmpDir, 'settings.json')
    const legacy = { env: { KEEP_ME: 'unchanged' }, futureSetting: { keep: true } }
    const original = JSON.stringify(legacy)
    await fs.writeFile(settingsPath, original)

    const service = new SettingsService()
    expect((await service.getUserSettings()).agentTeamsDefaultForNewSessions).toBeUndefined()
    expect(await fs.readFile(settingsPath, 'utf-8')).toBe(original)

    for (const enabled of [true, false]) {
      const put = makeRequest('PUT', '/api/settings/user', { agentTeamsDefaultForNewSessions: enabled })
      expect((await handleSettingsApi(put.req, put.url, put.segments)).status).toBe(200)
      const get = makeRequest('GET', '/api/settings/user')
      const response = await handleSettingsApi(get.req, get.url, get.segments)
      expect(await response.json()).toMatchObject({
        agentTeamsDefaultForNewSessions: enabled,
        futureSetting: { keep: true },
      })
      const persisted = JSON.parse(await fs.readFile(settingsPath, 'utf-8'))
      expect(persisted.agentTeamsDefaultForNewSessions).toBe(enabled)
      expect(persisted.env.KEEP_ME).toBe('unchanged')
      expect(persisted.futureSetting).toEqual({ keep: true })
      expect(persisted.schemaVersion).toBeUndefined()
    }
  })

  it.each(['true', null, 1])('rejects invalid agentTeamsDefaultForNewSessions preference %j without changing settings', async value => {
    const put = makeRequest('PUT', '/api/settings/user', { agentTeamsDefaultForNewSessions: value })
    expect((await handleSettingsApi(put.req, put.url, put.segments)).status).toBe(400)
    expect(await new SettingsService().getUserSettings()).toEqual({})
  })

  it('PUT /api/settings/user should update user settings', async () => {
    const { req, url, segments } = makeRequest('PUT', '/api/settings/user', {
      model: 'claude-opus-4-7',
    })
    const res = await handleSettingsApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.ok).toBe(true)

    // Verify persisted
    const { req: r2, url: u2, segments: s2 } = makeRequest('GET', '/api/settings/user')
    const res2 = await handleSettingsApi(r2, u2, s2)
    const body2 = await res2.json()
    expect(body2.model).toBe('claude-opus-4-7')
  })

  it('PUT /api/settings/user should sync thinking changes to active CLI sessions', async () => {
    const syncSpy = spyOn(conversationService, 'setMaxThinkingTokensForActiveSessions')
      .mockImplementation(() => 0)

    try {
      const disabled = makeRequest('PUT', '/api/settings/user', {
        alwaysThinkingEnabled: false,
      })
      expect((await handleSettingsApi(disabled.req, disabled.url, disabled.segments)).status).toBe(200)

      const enabled = makeRequest('PUT', '/api/settings/user', {
        alwaysThinkingEnabled: true,
      })
      expect((await handleSettingsApi(enabled.req, enabled.url, enabled.segments)).status).toBe(200)

      expect(syncSpy).toHaveBeenNthCalledWith(1, 0)
      expect(syncSpy).toHaveBeenNthCalledWith(2, null)
    } finally {
      syncSpy.mockRestore()
    }
  })

  it('GET /api/settings/output-styles should include built-in, user, and project styles', async () => {
    const projectRoot = path.join(tmpDir, 'myproject')
    await fs.mkdir(path.join(tmpDir, 'output-styles'), { recursive: true })
    await fs.mkdir(path.join(projectRoot, '.claude', 'output-styles'), { recursive: true })
    await fs.writeFile(
      path.join(tmpDir, 'output-styles', 'user-style.md'),
      [
        '---',
        'name: User Style',
        'description: User custom voice',
        'keep-coding-instructions: true',
        '---',
        'User prompt',
      ].join('\n'),
      'utf-8',
    )
    await fs.writeFile(
      path.join(projectRoot, '.claude', 'output-styles', 'project-style.md'),
      [
        '---',
        'name: Project Style',
        'description: Project custom voice',
        '---',
        'Project prompt',
      ].join('\n'),
      'utf-8',
    )
    await fs.writeFile(
      path.join(projectRoot, '.claude', 'settings.local.json'),
      JSON.stringify({ outputStyle: 'Project Style' }),
      'utf-8',
    )

    clearAllOutputStylesCache()
    clearOutputStyleCaches()

    const { req, url, segments } = makeRequest(
      'GET',
      `/api/settings/output-styles?workDir=${encodeURIComponent(projectRoot)}`,
    )
    const res = await handleSettingsApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.outputStyle).toBe('Project Style')
    expect(body.scope).toBe('localSettings')
    expect(body.workDir).toBe(projectRoot)
    expect(body.styles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ value: 'default', source: 'built-in' }),
        expect.objectContaining({ value: 'Explanatory', source: 'built-in' }),
        expect.objectContaining({ value: 'Learning', source: 'built-in' }),
        expect.objectContaining({ value: 'User Style', source: 'userSettings' }),
        expect.objectContaining({ value: 'Project Style', source: 'projectSettings' }),
      ]),
    )
  })

  it('PUT /api/settings/output-style should save to project-local settings and preserve fields', async () => {
    const projectRoot = path.join(tmpDir, 'myproject')
    await fs.mkdir(path.join(projectRoot, '.claude'), { recursive: true })
    await fs.writeFile(
      path.join(projectRoot, '.claude', 'settings.local.json'),
      JSON.stringify({ preserved: 'yes' }),
      'utf-8',
    )

    const { req, url, segments } = makeRequest('PUT', '/api/settings/output-style', {
      outputStyle: 'Learning',
      workDir: projectRoot,
    })
    const res = await handleSettingsApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({
      ok: true,
      outputStyle: 'Learning',
      scope: 'localSettings',
      workDir: projectRoot,
    })

    const raw = await fs.readFile(
      path.join(projectRoot, '.claude', 'settings.local.json'),
      'utf-8',
    )
    const settings = JSON.parse(raw)
    expect(settings.outputStyle).toBe('Learning')
    expect(settings.preserved).toBe('yes')
  })

  it('PUT /api/settings/output-style should reject unavailable styles', async () => {
    const { req, url, segments } = makeRequest('PUT', '/api/settings/output-style', {
      outputStyle: 'Missing Style',
    })
    const res = await handleSettingsApi(req, url, segments)

    expect(res.status).toBe(400)
  })

  it('GET /api/settings/cli-launcher should expose bundled launcher status', async () => {
    if (process.platform === 'win32') return

    const sidecarPath = path.join(tmpDir, 'claude-sidecar')
    await fs.writeFile(sidecarPath, '#!/bin/sh\necho desktop-sidecar\n', {
      encoding: 'utf8',
      mode: 0o755,
    })
    process.env.CLAUDE_CLI_PATH = sidecarPath

    const { req, url, segments } = makeRequest('GET', '/api/settings/cli-launcher')
    const res = await handleSettingsApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.command).toBe('claude-haha')
    expect(body.installed).toBe(true)
    expect(body.availableInNewTerminals).toBe(true)
  })

  it('GET /api/permissions/mode should return default mode', async () => {
    const { req, url, segments } = makeRequest('GET', '/api/permissions/mode')
    const res = await handleSettingsApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.mode).toBe('default')
  })

  it('PUT /api/permissions/mode should set mode', async () => {
    const { req, url, segments } = makeRequest('PUT', '/api/permissions/mode', {
      mode: 'bypassPermissions',
    })
    const res = await handleSettingsApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.ok).toBe(true)
    expect(body.mode).toBe('bypassPermissions')
  })

  it('PUT /api/permissions/mode should accept auto', async () => {
    const { req, url, segments } = makeRequest('PUT', '/api/permissions/mode', {
      mode: 'auto',
    })

    const res = await handleSettingsApi(req, url, segments)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, mode: 'auto' })
    expect(await new SettingsService().getPermissionMode()).toBe('auto')
  })

  it('PUT /api/permissions/mode should reject invalid mode', async () => {
    const { req, url, segments } = makeRequest('PUT', '/api/permissions/mode', {
      mode: 'yolo',
    })
    const res = await handleSettingsApi(req, url, segments)

    expect(res.status).toBe(400)
  })

  it('should return 404 for unknown settings endpoint', async () => {
    const { req, url, segments } = makeRequest('GET', '/api/settings/unknown')
    const res = await handleSettingsApi(req, url, segments)
    expect(res.status).toBe(404)
  })
})

// =============================================================================
// Session cleanup API
// =============================================================================

describe('POST /api/settings/session-cleanup', () => {
  beforeEach(setup)
  afterEach(teardown)

  const MS_PER_DAY = 24 * 60 * 60 * 1000

  async function seedTranscript(name: string, ageDays: number): Promise<string> {
    const projectDir = path.join(tmpDir, 'projects', 'test-project')
    await fs.mkdir(projectDir, { recursive: true })
    const filePath = path.join(projectDir, name)
    await fs.writeFile(filePath, '{"type":"summary"}\n')
    const mtime = new Date(Date.now() - ageDays * MS_PER_DAY)
    await fs.utimes(filePath, mtime, mtime)
    return filePath
  }

  it('dryRun counts matching transcripts without deleting them', async () => {
    const oldFile = await seedTranscript('old.jsonl', 400)
    const newFile = await seedTranscript('new.jsonl', 1)

    const { req, url, segments } = makeRequest('POST', '/api/settings/session-cleanup', {
      days: 365,
      dryRun: true,
    })
    const res = await handleSettingsApi(req, url, segments)

    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({
      ok: true,
      days: 365,
      dryRun: true,
      files: 1,
    })
    await expect(fs.stat(oldFile)).resolves.toBeDefined()
    await expect(fs.stat(newFile)).resolves.toBeDefined()
  })

  it('deletes transcripts older than the cutoff and keeps newer ones', async () => {
    const oldFile = await seedTranscript('old.jsonl', 400)
    const newFile = await seedTranscript('new.jsonl', 1)

    const { req, url, segments } = makeRequest('POST', '/api/settings/session-cleanup', {
      days: 365,
    })
    const res = await handleSettingsApi(req, url, segments)

    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({ ok: true, dryRun: false, files: 1 })
    await expect(fs.stat(oldFile)).rejects.toThrow()
    await expect(fs.stat(newFile)).resolves.toBeDefined()
  })

  it('treats 0 as "delete every transcript"', async () => {
    const recentFile = await seedTranscript('recent.jsonl', 1)

    const { req, url, segments } = makeRequest('POST', '/api/settings/session-cleanup', {
      days: 0,
    })
    const res = await handleSettingsApi(req, url, segments)

    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({ days: 0, files: 1 })
    await expect(fs.stat(recentFile)).rejects.toThrow()
  })

  it('uses the requested days rather than the stored retention setting', async () => {
    // Stored value is 30 days: a 40-day-old transcript would be deleted if the
    // endpoint read the setting back instead of using the request. 365 keeps it.
    await fs.writeFile(
      path.join(tmpDir, 'settings.json'),
      JSON.stringify({ cleanupPeriodDays: 30 }),
      'utf-8',
    )
    const file = await seedTranscript('forty-days.jsonl', 40)

    const { req, url, segments } = makeRequest('POST', '/api/settings/session-cleanup', {
      days: 365,
    })
    const res = await handleSettingsApi(req, url, segments)

    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({ days: 365, files: 0 })
    await expect(fs.stat(file)).resolves.toBeDefined()
  })

  it('removes expired subagent transcripts alongside the parent session', async () => {
    const sessionDir = path.join(tmpDir, 'projects', 'test-project', 'session-a')
    const nestedDir = path.join(sessionDir, 'subagents', 'workflows', 'wf-1')
    await fs.mkdir(nestedDir, { recursive: true })
    const oldAgent = path.join(nestedDir, 'agent-1.jsonl')
    await fs.writeFile(oldAgent, '{}\n')
    const oldMtime = new Date(Date.now() - 400 * MS_PER_DAY)
    await fs.utimes(oldAgent, oldMtime, oldMtime)
    const freshAgent = path.join(sessionDir, 'subagents', 'agent-2.jsonl')
    await fs.writeFile(freshAgent, '{}\n')

    const { req, url, segments } = makeRequest('POST', '/api/settings/session-cleanup', {
      days: 365,
    })
    const res = await handleSettingsApi(req, url, segments)

    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({ files: 1 })
    await expect(fs.stat(oldAgent)).rejects.toThrow()
    await expect(fs.stat(freshAgent)).resolves.toBeDefined()
  })

  it('dryRun counts nested subagent transcripts without deleting them', async () => {
    const nestedDir = path.join(
      tmpDir,
      'projects',
      'test-project',
      'session-b',
      'subagents',
      'workflows',
      'wf-2',
    )
    await fs.mkdir(nestedDir, { recursive: true })
    const oldAgent = path.join(nestedDir, 'agent-1.jsonl')
    await fs.writeFile(oldAgent, '{}\n')
    const oldMtime = new Date(Date.now() - 400 * MS_PER_DAY)
    await fs.utimes(oldAgent, oldMtime, oldMtime)

    const { req, url, segments } = makeRequest('POST', '/api/settings/session-cleanup', {
      days: 365,
      dryRun: true,
    })
    const res = await handleSettingsApi(req, url, segments)

    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({ files: 1, dryRun: true })
    await expect(fs.stat(oldAgent)).resolves.toBeDefined()
    // dryRun must not prune the now-empty directories either.
    await expect(fs.stat(nestedDir)).resolves.toBeDefined()
  })

  it('keeps non-transcript cleanup on 30 days even when transcripts are kept for 3650', async () => {
    await fs.writeFile(
      path.join(tmpDir, 'settings.json'),
      JSON.stringify({ cleanupPeriodDays: 3650 }),
      'utf-8',
    )
    const plansDir = path.join(tmpDir, 'plans')
    await fs.mkdir(plansDir, { recursive: true })
    const oldPlan = path.join(plansDir, 'old-plan.md')
    await fs.writeFile(oldPlan, '# plan\n', 'utf-8')
    const oldMtime = new Date(Date.now() - 60 * MS_PER_DAY)
    await fs.utimes(oldPlan, oldMtime, oldMtime)

    const { cleanupOldPlanFiles } = await import('../../utils/cleanup.js')
    const result = await cleanupOldPlanFiles()

    // Plans must not inherit the transcript retention window.
    expect(result.messages).toBe(1)
    await expect(fs.stat(oldPlan)).rejects.toThrow()
  })

  it('rejects invalid day values', async () => {
    for (const days of [-1, 1.5, 3651, '30', null]) {
      const { req, url, segments } = makeRequest('POST', '/api/settings/session-cleanup', {
        days,
      })
      const res = await handleSettingsApi(req, url, segments)
      expect(res.status).toBe(400)
    }
  })

  it('rejects non-POST methods', async () => {
    const { req, url, segments } = makeRequest('GET', '/api/settings/session-cleanup')
    const res = await handleSettingsApi(req, url, segments)
    expect(res.status).toBe(405)
  })
})

// =============================================================================
// Models API
// =============================================================================

describe('Models API', () => {
  beforeEach(setup)
  afterEach(teardown)
  let claudeCatalogSpy: ReturnType<typeof spyOn<typeof claudeModelCatalog, 'getDesktopClaudeModelCatalog'>>
  beforeEach(() => {
    // These cases exercise settings/defaults. Real catalog wiring is covered by
    // models.catalog.test.ts; fake OAuth tokens must never reach a public host.
    claudeCatalogSpy = spyOn(claudeModelCatalog, 'getDesktopClaudeModelCatalog')
      .mockResolvedValue(claudeModelCatalog.CLAUDE_MODEL_CATALOG)
  })
  afterEach(() => claudeCatalogSpy.mockRestore())

  it('GET /api/models should return available models', async () => {
    const { req, url, segments } = makeRequest('GET', '/api/models')
    const res = await handleModelsApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.models).toEqual([
      {
        id: 'claude-fable-5-2',
        name: 'Fable 5.2',
        description: 'Highest capability for long-running tasks',
        context: '1m',
        defaultReasoningEffort: 'medium',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
      {
        id: 'claude-fable-5-1',
        name: 'Fable 5.1',
        description: 'Highest capability for long-running tasks',
        context: '1m',
        defaultReasoningEffort: 'high',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
      {
        id: 'claude-fable-5',
        name: 'Fable 5',
        description: 'Highest capability for long-running tasks',
        context: '1m',
      },
      {
        id: 'claude-opus-5-5',
        name: 'Opus 5.5',
        description: 'Best for complex agentic coding and enterprise work',
        context: '1m',
        defaultReasoningEffort: 'medium',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
      {
        id: 'claude-opus-5',
        name: 'Opus 5',
        description: 'Best for complex agentic coding and enterprise work',
        context: '1m',
        defaultReasoningEffort: 'high',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
      {
        id: 'claude-opus-4-8',
        name: 'Opus 4.8',
        description: 'Best for complex agentic coding and enterprise work',
        context: '1m',
        defaultReasoningEffort: 'high',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
      {
        id: 'claude-sonnet-5-5',
        name: 'Sonnet 5.5',
        description: 'Best combination of speed and intelligence',
        context: '1m',
        defaultReasoningEffort: 'medium',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
      {
        id: 'claude-sonnet-5',
        name: 'Sonnet 5',
        description: 'Best combination of speed and intelligence',
        context: '1m',
        defaultReasoningEffort: 'high',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
      {
        id: 'claude-haiku-5-5',
        name: 'Haiku 5.5',
        description: 'Fastest for high-volume, latency-sensitive tasks',
        context: '1m',
        defaultReasoningEffort: 'medium',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
      {
        id: 'claude-haiku-4-5',
        name: 'Haiku 4.5',
        description: 'Fastest with near-frontier intelligence',
        context: '200k',
      },
    ])
  })

  it('GET /api/models should expose the active provider model effort catalog', async () => {
    const providerSvc = new ProviderService()
    const provider = await providerSvc.addProvider({
      presetId: 'kimi',
      name: 'Kimi',
      baseUrl: 'https://api.kimi.com/coding/',
      apiKey: 'test-key',
      apiFormat: 'anthropic',
      models: {
        main: 'k3',
        haiku: 'k3',
        sonnet: 'k3',
        opus: 'k3',
      },
    })
    await providerSvc.activateProvider(provider.id)

    const { req, url, segments } = makeRequest('GET', '/api/models')
    const res = await handleModelsApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.models).toEqual([{
      id: 'k3',
      name: 'k3',
      description: 'Main model',
      context: '',
      supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    }])
  })

  it('GET /api/models should expose only standard API effort for GLM 5.3', async () => {
    const providerSvc = new ProviderService()
    const provider = await providerSvc.addProvider({
      presetId: 'zhipuglm',
      name: 'Zhipu GLM',
      baseUrl: 'https://open.bigmodel.cn/api/anthropic',
      apiKey: 'test-key',
      apiFormat: 'anthropic',
      models: {
        main: 'glm-5.3-flash[1m]',
        haiku: 'glm-5.3-flash[1m]',
        sonnet: 'glm-5.3[1m]',
        opus: 'glm-5.3[1m]',
      },
    })
    await providerSvc.activateProvider(provider.id)

    const { req, url, segments } = makeRequest('GET', '/api/models')
    const res = await handleModelsApi(req, url, segments)
    const body = await res.json() as { models: Array<{
      id: string
      defaultReasoningEffort?: string
      supportedReasoningEfforts?: string[]
    }> }

    expect(res.status).toBe(200)
    expect(body.models).toEqual([
      expect.objectContaining({
        id: 'glm-5.3-flash[1m]',
        defaultReasoningEffort: 'max',
        supportedReasoningEfforts: ['low', 'high', 'max'],
      }),
      expect.objectContaining({
        id: 'glm-5.3[1m]',
        defaultReasoningEffort: 'max',
        supportedReasoningEfforts: ['low', 'high', 'max'],
      }),
    ])
  })

  it('GET /api/models should keep generic effort for compatible preset models', async () => {
    const providerSvc = new ProviderService()
    const provider = await providerSvc.addProvider({
      presetId: 'xuanshuapi',
      name: 'XuanShu API',
      baseUrl: 'https://www.xuanshuapi.com',
      apiKey: 'test-key',
      apiFormat: 'anthropic',
      models: {
        main: 'claude-opus-5',
        haiku: 'claude-haiku-4-5',
        sonnet: 'claude-sonnet-5',
        opus: 'claude-opus-5',
      },
    })
    await providerSvc.activateProvider(provider.id)

    const { req, url, segments } = makeRequest('GET', '/api/models')
    const res = await handleModelsApi(req, url, segments)
    const body = await res.json() as {
      models: Array<{ id: string; supportedReasoningEfforts?: string[] }>
    }
    const modelsById = new Map(body.models.map(model => [model.id, model]))

    expect(modelsById.get('claude-opus-5')?.supportedReasoningEfforts).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
    expect(modelsById.get('claude-sonnet-5')?.supportedReasoningEfforts).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
  })

  it('GET /api/models should merge env-configured provider models with saved OpenAI OAuth models', async () => {
    process.env.ANTHROPIC_API_KEY = 'deepseek-key'
    process.env.ANTHROPIC_BASE_URL = 'https://api.deepseek.com/anthropic'
    process.env.ANTHROPIC_MODEL = 'deepseek-v4-pro'
    process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL = 'deepseek-v4-flash'
    process.env.ANTHROPIC_DEFAULT_SONNET_MODEL = 'deepseek-v4-pro'
    process.env.ANTHROPIC_DEFAULT_OPUS_MODEL = 'deepseek-v4-pro'
    saveTestOpenAIOAuthTokens({
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      expiresAt: Date.now() + 60_000,
    })

    const originalFetch = globalThis.fetch
    clearOpenAICodexModelCatalogCache()
    globalThis.fetch = async () => new Response('offline', { status: 503 })
    const { req, url, segments } = makeRequest('GET', '/api/models')
    const res = await handleModelsApi(req, url, segments).finally(() => {
      globalThis.fetch = originalFetch
      clearOpenAICodexModelCatalogCache()
    })

    expect(res.status).toBe(200)
    const body = await res.json()
    const ids = body.models.map((model: { id: string }) => model.id)

    expect(ids).toContain('deepseek-v4-pro')
    expect(ids).toContain('deepseek-v4-flash')
    expect(ids).toContain('gpt-5.6-sol')
    expect(ids).toContain('gpt-5.3-codex')
    expect(ids).toContain('gpt-5.4')
    expect(ids).toContain('gpt-5.4-mini')
    expect(ids.filter((id: string) => id === 'deepseek-v4-pro')).toHaveLength(1)
  })

  it('GET /api/models should merge user settings model roles with runtime env and include Fable', async () => {
    await new SettingsService().updateUserSettings({
      env: {
        ANTHROPIC_MODEL: 'claude-opus-4-8',
        ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-haiku-4-5-20251001',
        ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-sonnet-4-6',
        ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-4-8',
        ANTHROPIC_DEFAULT_FABLE_MODEL: 'claude-fable-5',
      },
    })
    process.env.ANTHROPIC_MODEL = 'claude-opus-4-8'

    const { req, url, segments } = makeRequest('GET', '/api/models')
    const res = await handleModelsApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.models.map((model: { id: string }) => model.id)).toEqual([
      'claude-opus-4-8',
      'claude-haiku-4-5-20251001',
      'claude-sonnet-4-6',
      'claude-fable-5',
    ])
  })

  it('GET /api/models/current should use the configured user env model without a runtime override', async () => {
    await new SettingsService().updateUserSettings({
      env: { ANTHROPIC_MODEL: 'claude-sonnet-from-settings' },
    })
    delete process.env.ANTHROPIC_MODEL

    const { req, url, segments } = makeRequest('GET', '/api/models/current')
    const res = await handleModelsApi(req, url, segments)

    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({
      model: { id: 'claude-sonnet-from-settings' },
    })
  })

  it('GET /api/models/current should return default model when not set', async () => {
    const { req, url, segments } = makeRequest('GET', '/api/models/current')
    const res = await handleModelsApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json()
    // The CLI launches without an explicit model here and its `opus` alias is Opus 5.5.
    expect(body.model).toMatchObject({ id: 'claude-opus-5-5', name: 'Opus 5.5' })
  })

  it('GET /api/models/current should replace the legacy opus[1m] default with the Claude OAuth Pro default', async () => {
    await hahaOAuthService.saveTokens({
      accessToken: 'claude-pro-access',
      refreshToken: 'claude-pro-refresh',
      expiresAt: Date.now() + 60 * 60_000,
      scopes: ['user:inference'],
      subscriptionType: 'pro',
    })
    await new SettingsService().updateUserSettings({ model: 'opus[1m]' })
    process.env.ANTHROPIC_MODEL = 'third-party-model-must-not-leak'

    const currentRequest = makeRequest('GET', '/api/models/current')
    const currentResponse = await handleModelsApi(
      currentRequest.req,
      currentRequest.url,
      currentRequest.segments,
    )
    const currentBody = await currentResponse.json()

    expect(currentBody.model).toMatchObject({
      id: 'claude-sonnet-5-5',
      name: 'Sonnet 5.5',
      defaultReasoningEffort: 'medium',
    })

    const listRequest = makeRequest('GET', '/api/models')
    const listResponse = await handleModelsApi(
      listRequest.req,
      listRequest.url,
      listRequest.segments,
    )
    const listBody = await listResponse.json()
    expect(listBody.models.map((model: { id: string }) => model.id)).toEqual([
      'claude-fable-5-2',
      'claude-fable-5-1',
      'claude-fable-5',
      'claude-opus-5-5',
      'claude-opus-5',
      'claude-opus-4-8',
      'claude-sonnet-5-5',
      'claude-sonnet-5',
      'claude-haiku-5-5',
      'claude-haiku-4-5',
    ])
  })

  it('GET /api/models/current should use Opus for a Claude OAuth Max account without a full model selection', async () => {
    await hahaOAuthService.saveTokens({
      accessToken: 'claude-max-access',
      refreshToken: 'claude-max-refresh',
      expiresAt: Date.now() + 60 * 60_000,
      scopes: ['user:inference'],
      subscriptionType: 'max',
    })
    await new SettingsService().updateUserSettings({ model: 'opus[1m]' })

    const { req, url, segments } = makeRequest('GET', '/api/models/current')
    const response = await handleModelsApi(req, url, segments)
    const body = await response.json()

    expect(body.model).toMatchObject({
      id: 'claude-opus-5-5',
      name: 'Opus 5.5',
      defaultReasoningEffort: 'medium',
    })
  })

  it('GET /api/models/current should preserve an explicit full Claude model selection across subscription defaults', async () => {
    await hahaOAuthService.saveTokens({
      accessToken: 'claude-pro-explicit-access',
      refreshToken: 'claude-pro-explicit-refresh',
      expiresAt: Date.now() + 60 * 60_000,
      scopes: ['user:inference'],
      subscriptionType: 'pro',
    })
    await new SettingsService().updateUserSettings({ model: 'claude-opus-4-8' })

    const { req, url, segments } = makeRequest('GET', '/api/models/current')
    const response = await handleModelsApi(req, url, segments)
    const body = await response.json()

    expect(body.model).toMatchObject({
      id: 'claude-opus-4-8',
      name: 'Opus 4.8',
    })
  })

  it('GET /api/models/current should respect env-configured default model when no provider is active', async () => {
    process.env.ANTHROPIC_MODEL = 'deepseek-v4-pro'

    const { req, url, segments } = makeRequest('GET', '/api/models/current')
    const res = await handleModelsApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.model.id).toBe('deepseek-v4-pro')
  })

  it('PUT /api/models/current should switch model', async () => {
    const { req, url, segments } = makeRequest('PUT', '/api/models/current', {
      modelId: 'claude-opus-4-7',
    })
    const res = await handleModelsApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.ok).toBe(true)
    expect(body.model).toBe('claude-opus-4-7')

    // Verify persisted
    const { req: r2, url: u2, segments: s2 } = makeRequest('GET', '/api/models/current')
    const res2 = await handleModelsApi(r2, u2, s2)
    const body2 = await res2.json()
    expect(body2.model.id).toBe('claude-opus-4-7')
  })

  it('PUT /api/models/current should reject missing modelId', async () => {
    const { req, url, segments } = makeRequest('PUT', '/api/models/current', {})
    const res = await handleModelsApi(req, url, segments)
    expect(res.status).toBe(400)
  })

  it('GET /api/models/current should prefer cc-haha managed model over global user model when provider is active', async () => {
    await hahaOAuthService.saveTokens({
      accessToken: 'unrelated-claude-access',
      refreshToken: 'unrelated-claude-refresh',
      expiresAt: Date.now() + 60 * 60_000,
      scopes: ['user:inference'],
      subscriptionType: 'pro',
    })
    const settingsSvc = new SettingsService()
    await settingsSvc.updateUserSettings({ model: 'kimi-k2.6' })

    const providerSvc = new ProviderService()
    const provider = await providerSvc.addProvider({
      presetId: 'zhipuglm',
      name: 'Zhipu GLM',
      baseUrl: 'https://open.bigmodel.cn/api/anthropic',
      apiKey: 'test-key',
      apiFormat: 'anthropic',
      models: {
        main: 'glm-5.1',
        haiku: 'glm-4.5-air',
        sonnet: 'glm-5-turbo',
        opus: 'glm-5.1',
      },
    })
    await providerSvc.activateProvider(provider.id)
    await providerSvc.updateManagedSettings({ model: 'glm-5-turbo' })

    const { req, url, segments } = makeRequest('GET', '/api/models/current')
    const res = await handleModelsApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.model.id).toBe('glm-5-turbo')
  })

  it('PUT /api/models/current should persist to cc-haha managed settings when provider is active', async () => {
    const settingsSvc = new SettingsService()
    const providerSvc = new ProviderService()
    const provider = await providerSvc.addProvider({
      presetId: 'zhipuglm',
      name: 'Zhipu GLM',
      baseUrl: 'https://open.bigmodel.cn/api/anthropic',
      apiKey: 'test-key',
      apiFormat: 'anthropic',
      models: {
        main: 'glm-5.1',
        haiku: 'glm-4.5-air',
        sonnet: 'glm-5-turbo',
        opus: 'glm-5.1',
      },
    })
    await providerSvc.activateProvider(provider.id)

    const putReq = makeRequest('PUT', '/api/models/current', {
      modelId: 'glm-5-turbo',
    })
    const putRes = await handleModelsApi(putReq.req, putReq.url, putReq.segments)
    expect(putRes.status).toBe(200)

    const managedSettings = await providerSvc.getManagedSettings()
    expect(managedSettings.model).toBe('glm-5-turbo')
    expect((managedSettings.env as Record<string, string>).CLAUDE_CODE_ATTRIBUTION_HEADER).toBe('0')

    const globalSettings = await settingsSvc.getUserSettings()
    expect(globalSettings.model).toBeUndefined()
  })

  it('PUT /api/models/current preserves colon-tagged model IDs while splitting explicit :1m context tiers', async () => {
    const providerSvc = new ProviderService()
    const magpie = await providerSvc.addProvider({
      presetId: 'magpie',
      name: 'Magpie',
      baseUrl: 'http://127.0.0.1:3425',
      apiKey: '',
      apiFormat: 'anthropic',
      models: {
        main: 'ollama/qwen3.6:27b',
        haiku: 'ollama/qwen3.6:27b',
        sonnet: 'ollama/qwen3.6:27b',
        opus: 'ollama/qwen3.6:27b',
      },
    })
    await providerSvc.activateProvider(magpie.id)

    for (const modelId of ['ollama/qwen3.6:27b', 'openrouter/deepseek/deepseek-r1:free', 'provider/model:high']) {
      const putReq = makeRequest('PUT', '/api/models/current', { modelId })
      expect((await handleModelsApi(putReq.req, putReq.url, putReq.segments)).status).toBe(200)

      const managed = await providerSvc.getManagedSettings()
      expect(managed.model).toBe(modelId)
      expect(managed.modelContext).toBeUndefined()

      const getReq = makeRequest('GET', '/api/models/current')
      const getBody = await (await handleModelsApi(getReq.req, getReq.url, getReq.segments)).json()
      expect(getBody.model.id).toBe(modelId)
    }

    const tierPut = makeRequest('PUT', '/api/models/current', { modelId: 'claude-opus-4-7-20250610:1m' })
    expect((await handleModelsApi(tierPut.req, tierPut.url, tierPut.segments)).status).toBe(200)
    const managedTier = await providerSvc.getManagedSettings()
    expect(managedTier.model).toBe('claude-opus-4-7-20250610')
    expect(managedTier.modelContext).toBe('1m')
  })

  it('GET /api/models/current ignores stale cc-haha/settings.json model after external Connect, model switch, or Disconnect', async () => {
    const providerSvc = new ProviderService()
    const glm = await providerSvc.addProvider({
      presetId: 'zhipuglm',
      name: 'Zhipu GLM',
      baseUrl: 'https://open.bigmodel.cn/api/anthropic',
      apiKey: 'test-key',
      apiFormat: 'anthropic',
      models: { main: 'glm-5.1', haiku: 'glm-4.5-air', sonnet: 'glm-5-turbo', opus: 'glm-5.1' },
    })
    await providerSvc.activateProvider(glm.id)
    const setGlmModel = makeRequest('PUT', '/api/models/current', { modelId: 'glm-5-turbo' })
    expect((await handleModelsApi(setGlmModel.req, setGlmModel.url, setGlmModel.segments)).status).toBe(200)

    // Simulate external Magpie Connect: providers.json switches activeId to "magpie"
    // without touching cc-haha/settings.json (which still has providerEnvOwner: glm.id, model: glm-5-turbo).
    const providersPath = path.join(tmpDir, 'cc-haha', 'providers.json')
    const index = JSON.parse(await fs.readFile(providersPath, 'utf-8')) as {
      activeId: string | null
      providers: Array<Record<string, unknown>>
    }
    index.providers.push({
      id: 'magpie',
      presetId: 'magpie',
      name: 'Magpie',
      apiKey: '',
      baseUrl: 'http://127.0.0.1:3425',
      apiFormat: 'anthropic',
      runtimeKind: 'anthropic_compatible',
      models: { main: 'deepseek/pro', haiku: 'kimi/kimi-k3', sonnet: 'deepseek/pro', opus: 'deepseek/pro' },
    })
    index.activeId = 'magpie'
    await fs.writeFile(providersPath, JSON.stringify(index, null, 2))

    // Chain 3A: GET /api/models/current must return Magpie's main model, not stale glm-5-turbo.
    const afterConnect = await (await handleModelsApi(...Object.values(makeRequest('GET', '/api/models/current')) as [Request, URL, string[]])).json()
    expect(afterConnect.model.id).toBe('deepseek/pro')

    // Picking a model explicitly in Desktop after external Connect syncs providerEnvOwner so it sticks.
    const pickAfterConnect = makeRequest('PUT', '/api/models/current', { modelId: 'kimi/kimi-k3' })
    expect((await handleModelsApi(pickAfterConnect.req, pickAfterConnect.url, pickAfterConnect.segments)).status).toBe(200)
    expect((await providerSvc.getManagedSettings()).providerEnvOwner).toBe('magpie')
    const afterPick = await (await handleModelsApi(...Object.values(makeRequest('GET', '/api/models/current')) as [Request, URL, string[]])).json()
    expect(afterPick.model.id).toBe('kimi/kimi-k3')

    // Chain 3B: Simulate external Magpie model switch (main -> claude/claude-opus-5-5[1m], haiku stays kimi/kimi-k3).
    const switchedIndex = JSON.parse(await fs.readFile(providersPath, 'utf-8')) as {
      providers: Array<{ id: string; models: Record<string, string> }>
    }
    const magpieEntry = switchedIndex.providers.find((p) => p.id === 'magpie')!
    magpieEntry.models.main = 'claude/claude-opus-5-5[1m]'
    await fs.writeFile(providersPath, JSON.stringify(switchedIndex, null, 2))

    const afterSwitch = await (await handleModelsApi(...Object.values(makeRequest('GET', '/api/models/current')) as [Request, URL, string[]])).json()
    expect(afterSwitch.model.id).toBe('claude/claude-opus-5-5[1m]')

    // Chain 3C: Simulate external Magpie Disconnect clearing providerEnvOwner & env
    // while leaving top-level model in settings.json and restoring activeId to openai-official.
    const settingsPath = path.join(tmpDir, 'cc-haha', 'settings.json')
    await fs.writeFile(settingsPath, JSON.stringify({ model: 'kimi/kimi-k3' }, null, 2))
    const disconnectedIndex = JSON.parse(await fs.readFile(providersPath, 'utf-8')) as {
      activeId: string | null
    }
    disconnectedIndex.activeId = 'openai-official'
    await fs.writeFile(providersPath, JSON.stringify(disconnectedIndex, null, 2))

    const afterDisconnect = await (await handleModelsApi(...Object.values(makeRequest('GET', '/api/models/current')) as [Request, URL, string[]])).json()
    expect(afterDisconnect.model.id).toBe('gpt-6-sol')

    // activateOfficial() also clears top-level model & modelContext from cc-haha/settings.json.
    await providerSvc.activateProvider(glm.id)
    const setModelCtx = makeRequest('PUT', '/api/models/current', { modelId: 'glm-5.1:1m' })
    expect((await handleModelsApi(setModelCtx.req, setModelCtx.url, setModelCtx.segments)).status).toBe(200)
    await providerSvc.activateOfficial()
    const clearedSettings = await providerSvc.getManagedSettings()
    expect(clearedSettings.model).toBeUndefined()
    expect(clearedSettings.modelContext).toBeUndefined()
  })

  it('GET /api/models should return the OpenAI model catalog when ChatGPT Official is active', async () => {
    const providerSvc = new ProviderService()
    await providerSvc.activateProvider('openai-official')

    const { req, url, segments } = makeRequest('GET', '/api/models')
    const res = await handleModelsApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json() as {
      models: Array<{ id: string; name: string }>
      provider: { id: string; name: string } | null
    }
    expect(body.provider).toEqual({
      id: 'openai-official',
      name: 'ChatGPT Official',
    })
    expect(body.models.map((model) => model.id)).toEqual([
      'gpt-6-astra',
      'gpt-6-sol',
      'gpt-6-luna',
      'gpt-6.1-sol',
      'gpt-6.1-terra',
      'gpt-5.6-sol',
      'gpt-5.6-terra',
      'gpt-5.6-luna',
      'gpt-5.3-codex',
      'gpt-5.4',
      'gpt-5.5',
      'gpt-5.4-mini',
    ])
    expect(body.models[0]).toMatchObject({
      id: 'gpt-6-astra',
      defaultReasoningEffort: 'low',
      supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    })
    expect(body.models.find(model => model.id === 'gpt-6.1-sol')).toMatchObject({
      id: 'gpt-6.1-sol',
      // Codex's default for GPT-6.1 Sol is 500K, at 95%.
      context: '475000',
      defaultReasoningEffort: 'low',
      supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    })
    expect(body.models[1]).toMatchObject({
      id: 'gpt-6-sol',
      defaultReasoningEffort: 'medium',
      supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    })
  })

  it('GET /api/models discovers models using the desktop ChatGPT account', async () => {
    const providerSvc = new ProviderService()
    await providerSvc.activateProvider('openai-official')
    await hahaOpenAIOAuthService.saveTokens({
      accessToken: 'desktop-catalog-token',
      refreshToken: null,
      expiresAt: null,
      accountId: 'desktop-account',
      email: 'desktop@example.test',
    })
    const originalFetch = globalThis.fetch
    const requests: Headers[] = []
    clearOpenAICodexModelCatalogCache()
    globalThis.fetch = (async (input, init) => {
      if ((OPENAI_CODEX_RELEASE_SOURCES as readonly string[]).includes(String(input))) {
        return Response.json({ version: OPENAI_CODEX_CLIENT_VERSION })
      }
      requests.push(new Headers(init?.headers))
      return Response.json({ models: [{
        slug: 'gpt-desktop-account-only',
        display_name: 'Desktop account model',
        visibility: 'list',
        default_reasoning_level: 'high',
        supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }],
        context_window: 300_000,
      }] })
    }) as typeof fetch
    try {
      const { req, url, segments } = makeRequest('GET', '/api/models')
      expect((await handleModelsApi(req, url, segments)).status).toBe(200)
      // Let the immediate background catalog response settle before reading it.
      await new Promise(resolve => setTimeout(resolve, 0))
      const res = await handleModelsApi(req, url, segments)
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body.models).toEqual([{
        id: 'gpt-desktop-account-only',
        name: 'Desktop account model',
        description: '',
        context: '285000',
        defaultReasoningEffort: 'high',
        supportedReasoningEfforts: ['low', 'high'],
      }])
      expect(requests).toHaveLength(1)
      expect(requests[0]?.get('Authorization')).toBe('Bearer desktop-catalog-token')
      expect(requests[0]?.get('ChatGPT-Account-Id')).toBe('desktop-account')
    } finally {
      globalThis.fetch = originalFetch
      clearOpenAICodexModelCatalogCache()
    }
  })

  it('PUT /api/models/current should persist GPT model to managed settings when ChatGPT Official is active', async () => {
    const settingsSvc = new SettingsService()
    const providerSvc = new ProviderService()
    await settingsSvc.updateUserSettings({ model: 'claude-haiku-4-5' })
    await providerSvc.activateProvider('openai-official')

    const { req, url, segments } = makeRequest('PUT', '/api/models/current', {
      modelId: 'gpt-5.5',
    })
    const res = await handleModelsApi(req, url, segments)

    expect(res.status).toBe(200)
    const managedSettings = await providerSvc.getManagedSettings()
    expect(managedSettings.model).toBe('gpt-5.5')

    const globalSettings = await settingsSvc.getUserSettings()
    expect(globalSettings.model).toBe('claude-haiku-4-5')
  })

  it('GET /api/models/current should read current GPT model from managed settings when ChatGPT Official is active', async () => {
    const providerSvc = new ProviderService()
    await providerSvc.activateProvider('openai-official')
    await providerSvc.updateManagedSettings({ model: 'gpt-5.5' })

    const { req, url, segments } = makeRequest('GET', '/api/models/current')
    const res = await handleModelsApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.model).toMatchObject({
      id: 'gpt-5.5',
      name: 'GPT-5.5',
    })
  })

  it('GET /api/models should return the Grok fallback catalog when Grok Official is active', async () => {
    const providerSvc = new ProviderService()
    await providerSvc.activateProvider('grok-official')

    const { req, url, segments } = makeRequest('GET', '/api/models')
    const res = await handleModelsApi(req, url, segments)
    const body = await res.json() as {
      models: Array<{ id: string; context: string }>
      provider: { id: string; name: string }
    }
    expect(body.provider).toEqual({ id: 'grok-official', name: 'Grok Official' })
    expect(body.models.map((model) => model.id)).toEqual([
      'grok-4.7',
      'grok-4.7-build-fast',
      'grok-4.6',
      'grok-4.5',
    ])
    expect(body.models.find((model) => model.id === 'grok-4.7')?.context).toBe('500000')
    expect(body.models.find((model) => model.id === 'grok-4.7-build-fast')?.context).toBe('500000')
    expect(body.models.find((model) => model.id === 'grok-4.6')?.context).toBe('500000')
    expect(body.models.find((model) => model.id === 'grok-4.5')?.context).toBe('500000')
  })

  it('persists and reads a Grok model from managed settings', async () => {
    const providerSvc = new ProviderService()
    await providerSvc.activateProvider('grok-official')
    const put = makeRequest('PUT', '/api/models/current', { modelId: 'grok-4.5' })
    expect((await handleModelsApi(put.req, put.url, put.segments)).status).toBe(200)

    const get = makeRequest('GET', '/api/models/current')
    const body = await (await handleModelsApi(get.req, get.url, get.segments)).json()
    expect(body.model).toMatchObject({ id: 'grok-4.5', name: 'Grok 4.5' })
  })

  it('GET /api/models deduplicates the default Flash aliases and retains the account catalog', async () => {
    const providerSvc = new ProviderService()
    await providerSvc.activateProvider('deepseek-account')

    const { req, url, segments } = makeRequest('GET', '/api/models')
    const res = await handleModelsApi(req, url, segments)
    const body = await res.json() as {
      models: Array<{ id: string; name: string; description: string; supportedReasoningEfforts?: string[] }>
      provider: { id: string; name: string }
    }
    expect(body.provider).toEqual({ id: 'deepseek-account', name: 'DeepSeek Account' })
    // All five default slots collapse to one Flash row with its 1M marker;
    // Pro remains available as an explicit choice from the account catalog.
    expect(body.models.map((model) => [model.id, model.name])).toEqual([
      ['deepseek-flash[1m]', 'DeepSeek-V4.1-Flash'],
      ['deepseek-v4-pro', 'DeepSeek-V4-Pro'],
    ])
    expect(body.models[0]?.description).toBe('Main model')
    expect(body.models[1]?.supportedReasoningEfforts).toEqual(
      body.models[0]?.supportedReasoningEfforts,
    )
  })

  it.each(['deepseek-flash', 'deepseek-flash[1m]', 'deepseek-v4-pro[1m]'])('preserves the DeepSeek Account selection and catalog metadata for %s', async (modelId) => {
    const providerSvc = new ProviderService()
    await providerSvc.activateProvider('deepseek-account')
    const put = makeRequest('PUT', '/api/models/current', { modelId })
    expect((await handleModelsApi(put.req, put.url, put.segments)).status).toBe(200)

    const get = makeRequest('GET', '/api/models/current')
    const body = await (await handleModelsApi(get.req, get.url, get.segments)).json()
    expect(body.model).toMatchObject({
      id: modelId,
      name: modelId.startsWith('deepseek-flash') ? 'DeepSeek-V4.1-Flash' : 'DeepSeek-V4-Pro',
      context: '1000000',
    })
  })

  describe('GET /api/models/catalog', () => {
    afterEach(() => {
      clearDeepSeekAccountModelCatalogCache()
    })

    it('reads the signed-in DeepSeek account listing even while another provider is active', async () => {
      const providerSvc = new ProviderService()
      await providerSvc.activateProvider('grok-official')
      await fs.mkdir(path.join(tmpDir, 'cc-haha'), { recursive: true })
      await fs.writeFile(
        path.join(tmpDir, 'cc-haha', 'deepseek-oauth.json'),
        JSON.stringify({ token: 'fake-account-token', issuer: 'https://platform.deepseek.com', deviceId: 'fake-device' }),
      )
      await fs.writeFile(
        path.join(tmpDir, 'settings.json'),
        JSON.stringify({ network: { proxy: { mode: 'manual', url: 'http://127.0.0.1:7890' } } }),
      )
      const seen: Array<{ url: string; token: string | null; proxy?: string }> = []
      const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (
        input: RequestInfo | URL,
        init?: RequestInit,
      ) => {
        seen.push({
          url: String(input),
          token: new Headers(init?.headers).get('x-dsh-auth-token'),
          proxy: (init as RequestInit & { proxy?: string } | undefined)?.proxy,
        })
        return Response.json({
          data: [
            {
              id: 'deepseek-flash',
              name: 'DeepSeek-V4.1-Flash',
              context_window: 1048576,
              api_capabilities: { anthropic_messages: {} },
            },
            { id: 'deepseek-v5-preview', name: 'DeepSeek-V5-Preview', api_capabilities: { anthropic_messages: {} } },
          ],
        })
      }) as typeof fetch)

      try {
        const { req, url, segments } = makeRequest('GET', '/api/models/catalog?provider=deepseek-account')
        const res = await handleModelsApi(req, url, segments)
        expect(res.status).toBe(200)
        const body = await res.json() as { models: Array<{ id: string; name: string; context: string }> }
        expect(body.models.map((model) => [model.id, model.name, model.context])).toEqual([
          ['deepseek-flash', 'DeepSeek-V4.1-Flash', '1048576'],
          ['deepseek-v5-preview', 'DeepSeek-V5-Preview', ''],
        ])
        // Through the manual proxy from Network settings, like the sign-in requests.
        expect(seen).toEqual([{
          url: 'https://api.deepseek.com/models',
          token: 'fake-account-token',
          proxy: 'http://127.0.0.1:7890',
        }])
      } finally {
        fetchSpy.mockRestore()
      }
    })

    it('lists the Claude models for the Claude card and rejects unknown providers', async () => {
      const claude = makeRequest('GET', '/api/models/catalog?provider=claude-official')
      const claudeBody = await (await handleModelsApi(claude.req, claude.url, claude.segments)).json() as {
        models: Array<{ id: string }>
      }
      expect(claudeBody.models.map((model) => model.id)).toContain('claude-opus-5-5')

      for (const target of ['/api/models/catalog?provider=saved-provider', '/api/models/catalog']) {
        const request = makeRequest('GET', target)
        expect((await handleModelsApi(request.req, request.url, request.segments)).status).toBe(404)
      }
    })
  })

  it('GET /api/effort should return default effort level', async () => {
    const { req, url, segments } = makeRequest('GET', '/api/effort')
    const res = await handleModelsApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.level).toBe('low')
    expect(body.available).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
  })

  it('GET /api/effort should fall back when stored effort is stale', async () => {
    const settingsSvc = new SettingsService()
    await settingsSvc.updateUserSettings({ effort: 'turbo' })

    const { req, url, segments } = makeRequest('GET', '/api/effort')
    const res = await handleModelsApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.level).toBe('low')
    expect(body.available).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
  })

  it('PUT /api/effort should set effort level with schema-valid settings.json fields', async () => {
    const putHigh = makeRequest('PUT', '/api/effort', { level: 'high' })
    expect((await handleModelsApi(putHigh.req, putHigh.url, putHigh.segments)).status).toBe(200)
    const rawAfterHigh = JSON.parse(await fs.readFile(path.join(tmpDir, 'settings.json'), 'utf-8'))
    expect(rawAfterHigh.effort).toBe('high')
    expect(rawAfterHigh.effortLevel).toBe('high')

    const { req, url, segments } = makeRequest('PUT', '/api/effort', { level: 'xhigh' })
    const res = await handleModelsApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.ok).toBe(true)
    expect(body.level).toBe('xhigh')

    const userRaw = JSON.parse(await fs.readFile(path.join(tmpDir, 'settings.json'), 'utf-8'))
    expect(userRaw.effort).toBe('xhigh')
    expect(userRaw).not.toHaveProperty('effortLevel')

    const managedRaw = JSON.parse(await fs.readFile(path.join(tmpDir, 'cc-haha', 'settings.json'), 'utf-8'))
    expect(managedRaw.defaultEffort).toBe('xhigh')
  })

  it('GET /api/effort and session runtime should resolve effort and effortLevel with deterministic precedence', async () => {
    await fs.writeFile(
      path.join(tmpDir, 'settings.json'),
      JSON.stringify({ effortLevel: 'high' }, null, 2),
      'utf-8',
    )

    const { req, url, segments } = makeRequest('GET', '/api/effort')
    const res = await handleModelsApi(req, url, segments)
    expect(res.status).toBe(200)
    expect((await res.json()).level).toBe('high')

    const runtime = await getRuntimeSettings(`official-effort-level-${crypto.randomUUID()}`)
    expect(runtime.effort).toBe('high')

    // Official CLI effortLevel ('low'|'medium'|'high') wins over stale standard `effort` on disk.
    await fs.writeFile(
      path.join(tmpDir, 'settings.json'),
      JSON.stringify({ effort: 'high', effortLevel: 'low' }, null, 2),
      'utf-8',
    )
    const lowReq = makeRequest('GET', '/api/effort')
    expect((await (await handleModelsApi(lowReq.req, lowReq.url, lowReq.segments)).json()).level).toBe('low')
    expect((await getRuntimeSettings(`conflict-low-${crypto.randomUUID()}`)).effort).toBe('low')

    // Desktop `xhigh`/`max` in `effort` wins over a stale schema-limited `effortLevel: 'low'`.
    await fs.writeFile(
      path.join(tmpDir, 'settings.json'),
      JSON.stringify({ effortLevel: 'low', effort: 'xhigh' }, null, 2),
      'utf-8',
    )
    const xhighReq = makeRequest('GET', '/api/effort')
    expect((await (await handleModelsApi(xhighReq.req, xhighReq.url, xhighReq.segments)).json()).level).toBe('xhigh')
    expect((await getRuntimeSettings(`conflict-xhigh-${crypto.randomUUID()}`)).effort).toBe('xhigh')
  })

  it('preserves default effort and response language across external PROXY_MANAGED settings.json overwrite and supports explicit language reset', async () => {
    const putEffort = makeRequest('PUT', '/api/effort', { level: 'xhigh' })
    expect((await handleModelsApi(putEffort.req, putEffort.url, putEffort.segments)).status).toBe(200)

    const putLang = makeRequest('PUT', '/api/settings/user', { language: 'chinese' })
    expect((await handleSettingsApi(putLang.req, putLang.url, putLang.segments)).status).toBe(200)

    // When both values already live on disk, ccHahaFallbackKeys must not be emitted.
    const getUserBeforeOverwrite = makeRequest('GET', '/api/settings/user')
    const beforeOverwriteBody = await (
      await handleSettingsApi(getUserBeforeOverwrite.req, getUserBeforeOverwrite.url, getUserBeforeOverwrite.segments)
    ).json()
    expect(beforeOverwriteBody.ccHahaFallbackKeys).toBeUndefined()

    // Simulate external CC Switch overwriting ~/.claude/settings.json on reboot (#1916).
    const ccSwitchSnapshot = {
      $schema: 'https://json.schemastore.org/claude-code-settings.json',
      cleanupPeriodDays: 36500,
      env: {
        ANTHROPIC_API_KEY: 'PROXY_MANAGED',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:15721',
      },
      hooks: {},
      includeCoAuthoredBy: false,
      outputStyle: 'engineer-professional',
      permissions: { allow: ['Bash', 'Read'], deny: [] },
      statusLine: { command: '~/.claude/ccline/ccline', padding: 0, type: 'command' },
    }
    const overwrittenJson = JSON.stringify(ccSwitchSnapshot, null, 2)
    await fs.writeFile(path.join(tmpDir, 'settings.json'), overwrittenJson, 'utf-8')
    resetSettingsCache()

    const getEffortAfterReboot = makeRequest('GET', '/api/effort')
    const effortRes = await handleModelsApi(
      getEffortAfterReboot.req,
      getEffortAfterReboot.url,
      getEffortAfterReboot.segments,
    )
    expect((await effortRes.json()).level).toBe('xhigh')

    const getUserAfterReboot = makeRequest('GET', '/api/settings/user')
    const userRes = await handleSettingsApi(
      getUserAfterReboot.req,
      getUserAfterReboot.url,
      getUserAfterReboot.segments,
    )
    const userBody = await userRes.json()
    expect(userBody.language).toBe('chinese')
    expect(userBody.effort).toBe('xhigh')
    expect(userBody.ccHahaFallbackKeys).toEqual(['language', 'effort'])

    // Read-time fallback must not rewrite user-owned ~/.claude/settings.json.
    expect(await fs.readFile(path.join(tmpDir, 'settings.json'), 'utf-8')).toBe(overwrittenJson)

    // New session runtime must also launch with the preserved xhigh effort.
    const runtime = await getRuntimeSettings(`reboot-session-${crypto.randomUUID()}`)
    expect(runtime.effort).toBe('xhigh')

    // Explicit reset to Default (English, '') must delete language from BOTH settings.json and cc-haha/settings.json,
    // and never persist ccHahaFallbackKeys if round-tripped.
    await fs.writeFile(
      path.join(tmpDir, 'settings.json'),
      JSON.stringify({ ...ccSwitchSnapshot, language: 'chinese' }, null, 2),
      'utf-8',
    )
    const resetLang = makeRequest('PUT', '/api/settings/user', {
      language: '',
      ccHahaFallbackKeys: ['language', 'effort'],
    })
    expect((await handleSettingsApi(resetLang.req, resetLang.url, resetLang.segments)).status).toBe(200)

    const userDiskAfterLangReset = JSON.parse(await fs.readFile(path.join(tmpDir, 'settings.json'), 'utf-8'))
    expect(userDiskAfterLangReset.language).toBe('')
    expect(userDiskAfterLangReset).not.toHaveProperty('ccHahaFallbackKeys')

    await fs.writeFile(path.join(tmpDir, 'settings.json'), overwrittenJson, 'utf-8')
    resetSettingsCache()

    const getUserAfterReset = makeRequest('GET', '/api/settings/user')
    const resetBody = await (
      await handleSettingsApi(getUserAfterReset.req, getUserAfterReset.url, getUserAfterReset.segments)
    ).json()
    expect(resetBody.language).toBeUndefined()
    expect(resetBody.ccHahaFallbackKeys).toEqual(['effort'])

    // Direct SettingsService updates via effortLevel or null/undefined delete keys instead of writing literal null.
    const settingsSvc = new SettingsService()
    await settingsSvc.updateUserSettings({ effortLevel: 'high', language: 'japanese' })
    await settingsSvc.updateUserSettings({ effortLevel: null, language: undefined })
    const userAfterNullClear = JSON.parse(
      await fs.readFile(path.join(tmpDir, 'settings.json'), 'utf-8'),
    )
    expect(userAfterNullClear).not.toHaveProperty('effort')
    expect(userAfterNullClear).not.toHaveProperty('effortLevel')
    expect(userAfterNullClear).not.toHaveProperty('language')

    const managedAfterClear = JSON.parse(
      await fs.readFile(path.join(tmpDir, 'cc-haha', 'settings.json'), 'utf-8'),
    )
    expect(managedAfterClear.defaultEffort).toBeUndefined()
    expect(managedAfterClear.language).toBeUndefined()
  })

  it('PUT /api/effort should reject invalid level', async () => {
    const { req, url, segments } = makeRequest('PUT', '/api/effort', { level: 'turbo' })
    const res = await handleModelsApi(req, url, segments)
    expect(res.status).toBe(400)
  })

  it('should return 404 for unknown models endpoint', async () => {
    const { req, url, segments } = makeRequest('GET', '/api/models/unknown')
    const res = await handleModelsApi(req, url, segments)
    expect(res.status).toBe(404)
  })
})

describe('Model Options', () => {
  beforeEach(setup)
  afterEach(teardown)

  it('defaults Anthropic API users to Opus 5.5 and exposes the current official options once', () => {
    process.env.ANTHROPIC_API_KEY = 'test-api-key'

    expect(getDefaultMainLoopModelSetting()).toBe('claude-opus-5-5')

    const options = getModelOptions()
    const values = options.map(option => option.value)

    expect(options[0]?.description).toContain('Opus 5.5')
    // Opus 5.5 is $4/$20, not the $5/$25 of the Opus 5 it replaces as the default.
    expect(options[0]?.description).toContain('$4/$20 per Mtok')
    expect(values).toContain('fable')
    expect(values).toContain('sonnet')
    expect(values).not.toContain('opus')
    expect(values).not.toContain('opus[1m]')
  })

  it('keeps Anthropic-compatible third-party URLs on lag-safe defaults', () => {
    process.env.ANTHROPIC_API_KEY = 'third-party-key'
    process.env.ANTHROPIC_BASE_URL = 'https://api.deepseek.com/anthropic'

    expect(getDefaultMainLoopModelSetting()).toBe('claude-sonnet-4-5-20250929')
    expect(parseUserSpecifiedModel('best')).toBe('claude-opus-4-7')
    expect(parseUserSpecifiedModel('fable')).toBe('claude-opus-4-7')

    const options = getModelOptions()
    const values = options.map(option => option.value)

    expect(options[0]?.description).toContain('Sonnet 4.5')
    expect(values).not.toContain('fable')
    expect(values).not.toContain('claude-fable-5')
  })

  it('exposes a custom Fable alias only when a third-party provider configures it', () => {
    process.env.ANTHROPIC_API_KEY = 'third-party-key'
    process.env.ANTHROPIC_BASE_URL = 'https://api.deepseek.com/anthropic'
    process.env.ANTHROPIC_DEFAULT_FABLE_MODEL = 'deepseek-v4-fable'
    process.env.ANTHROPIC_DEFAULT_FABLE_MODEL_NAME = 'DeepSeek Fable'

    expect(parseUserSpecifiedModel('fable')).toBe('deepseek-v4-fable')
    expect(parseUserSpecifiedModel('best')).toBe('deepseek-v4-fable')
    expect(getModelOptions()).toContainEqual(expect.objectContaining({
      value: 'fable',
      label: 'DeepSeek Fable',
    }))
  })

  it('labels extended-context options with current first-party and conservative third-party names', () => {
    process.env.ANTHROPIC_API_KEY = 'test-api-key'

    expect(getSonnet46_1MOption().description).toContain('Sonnet 5.5')
    expect(getOpus46_1MOption().description).toContain('Opus 5.5')
    expect(getMaxSonnet46_1MOption().description).toContain('Sonnet 5.5')
    expect(getMaxOpus46_1MOption().description).toContain('Opus 5.5')

    process.env.ANTHROPIC_BASE_URL = 'https://api.deepseek.com/anthropic'

    expect(getSonnet46_1MOption().description).toContain('Sonnet 4.6')
    expect(getOpus46_1MOption().description).toContain('Opus 4.7')
  })

  it('does not offer redundant Sonnet 1M choices when extended context is disabled', () => {
    process.env.ANTHROPIC_API_KEY = 'test-api-key'
    process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT = '1'

    expect(getModelOptions().map(option => option.value)).not.toContain('sonnet[1m]')
  })

  it('renders explicit current aliases and Fable model IDs with current marketing names', () => {
    process.env.ANTHROPIC_API_KEY = 'test-api-key'

    process.env.ANTHROPIC_MODEL = 'opus'
    expect(getModelOptions().find(option => option.value === 'opus')?.description)
      .toContain('Opus 5')

    process.env.ANTHROPIC_MODEL = 'opus[1m]'
    expect(getModelOptions().find(option => option.value === 'opus[1m]')?.description)
      .toContain('Opus 5')

    // The Fable alias now resolves to 5.2, so an older pinned Fable is offered the upgrade.
    process.env.ANTHROPIC_MODEL = 'claude-fable-5'
    expect(getModelOptions()).toContainEqual(expect.objectContaining({
      value: 'claude-fable-5',
      label: 'Fable 5',
      description: 'Newer version available · select Fable for Fable 5.2',
    }))

    process.env.ANTHROPIC_MODEL = 'claude-fable-5-2'
    expect(getModelOptions()).toContainEqual(expect.objectContaining({
      value: 'claude-fable-5-2',
      label: 'Fable 5.2',
      description: 'claude-fable-5-2',
    }))
  })

  it('should keep OpenAI OAuth models visible alongside env-configured provider models', () => {
    process.env.ANTHROPIC_API_KEY = 'deepseek-key'
    process.env.ANTHROPIC_BASE_URL = 'https://api.deepseek.com/anthropic'
    process.env.ANTHROPIC_MODEL = 'deepseek-v4-pro'
    process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL = 'deepseek-v4-flash'
    process.env.ANTHROPIC_DEFAULT_SONNET_MODEL = 'deepseek-v4-pro'
    process.env.ANTHROPIC_DEFAULT_OPUS_MODEL = 'deepseek-v4-pro'
    saveTestOpenAIOAuthTokens({
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      expiresAt: Date.now() + 60_000,
    })

    const options = getModelOptions()
    const values = options
      .map(option => option.value)
      .filter((value): value is string => typeof value === 'string')
    const labels = options.map(option => option.label)

    expect(values).toContain('gpt-5.3-codex')
    expect(values).toContain('gpt-6-sol')
    expect(values).toContain('gpt-6-luna')
    expect(values).toContain('gpt-5.6-sol')
    expect(values).toContain('gpt-5.6-terra')
    expect(values).toContain('gpt-5.6-luna')
    expect(values).toContain('gpt-5.4')
    expect(values).toContain('gpt-5.4-mini')
    expect(labels).toContain('deepseek-v4-pro')
    expect(labels).toContain('deepseek-v4-flash')
  })
})

// =============================================================================
// Status API
// =============================================================================

describe('Status API', () => {
  beforeEach(async () => {
    await setup()
    resetUsage()
  })
  afterEach(teardown)

  it('GET /api/status should return health check', async () => {
    const { req, url, segments } = makeRequest('GET', '/api/status')
    const res = await handleStatusApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.status).toBe('ok')
    expect(body.version).toBeDefined()
    expect(body.uptime).toBeGreaterThanOrEqual(0)
  })

  it('GET /api/status/diagnostics should return system info', async () => {
    const { req, url, segments } = makeRequest('GET', '/api/status/diagnostics')
    const res = await handleStatusApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.platform).toBeDefined()
    expect(body.arch).toBeDefined()
    expect(body.configDir).toBeDefined()
  })

  it('GET /api/status/usage should return token usage', async () => {
    addUsage(100, 50, 0.005)
    addUsage(200, 100, 0.01)

    const { req, url, segments } = makeRequest('GET', '/api/status/usage')
    const res = await handleStatusApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.totalInputTokens).toBe(300)
    expect(body.totalOutputTokens).toBe(150)
    expect(body.totalCost).toBeCloseTo(0.015)
  })

  it('GET /api/status/user should return user info', async () => {
    const { req, url, segments } = makeRequest('GET', '/api/status/user')
    const res = await handleStatusApi(req, url, segments)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.configDir).toBe(tmpDir)
    expect(body.projects).toBeArray()
  })

  it('should reject non-GET methods', async () => {
    const { req, url, segments } = makeRequest('POST', '/api/status')
    const res = await handleStatusApi(req, url, segments)
    expect(res.status).toBe(405)
  })

  it('should return 404 for unknown status endpoint', async () => {
    const { req, url, segments } = makeRequest('GET', '/api/status/nonexistent')
    const res = await handleStatusApi(req, url, segments)
    expect(res.status).toBe(404)
  })
})

// =============================================================================
// Activity Stats API
// =============================================================================

describe('Activity Stats API', () => {
  let handleApiRequest: typeof import('../router.js').handleApiRequest

  beforeAll(async () => {
    ;({ handleApiRequest } = await import('../router.js'))
  })

  beforeEach(async () => {
    await setup()
  })

  afterEach(teardown)

  it('GET /api/activity-stats should default to the all range and all source', async () => {
    const { req, url } = makeRequest('GET', '/api/activity-stats')
    const res = await handleApiRequest(req, url)

    expect(res.status).toBe(200)

    const body = await res.json()
    expect(body.range).toBe('all')
    expect(body.source).toBe('all')
    expect(body.stats.totalSessions).toBe(0)
    expect(body.stats.toolUsage).toEqual({})
    expect(body.stats.skillUsage).toEqual({})
    expect(new Date(body.generatedAt).toString()).not.toBe('Invalid Date')
  })

  it('GET /api/activity-stats/:range should return stats for supported ranges and sources', async () => {
    for (const range of ['7d', '30d', 'all'] as const) {
      for (const source of ['all', 'claude', 'antigravity'] as const) {
        const { req, url } = makeRequest('GET', `/api/activity-stats/${range}?source=${source}`)
        const res = await handleApiRequest(req, url)

        expect(res.status).toBe(200)
        const body = await res.json()
        expect(body.range).toBe(range)
        expect(body.source).toBe(source)
        expect(body.stats).toBeDefined()
      }
    }
  })

  it('should reject non-GET methods', async () => {
    const { req, url } = makeRequest('POST', '/api/activity-stats')
    const res = await handleApiRequest(req, url)

    expect(res.status).toBe(405)
  })

  it('should reject unknown activity stats ranges and sources', async () => {
    const { req, url } = makeRequest('GET', '/api/activity-stats/90d')
    const res = await handleApiRequest(req, url)
    expect(res.status).toBe(400)

    const { req: badSourceReq, url: badSourceUrl } = makeRequest('GET', '/api/activity-stats?source=codex')
    const badSourceRes = await handleApiRequest(badSourceReq, badSourceUrl)
    expect(badSourceRes.status).toBe(400)
  })
})
