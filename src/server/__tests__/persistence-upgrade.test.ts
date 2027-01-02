import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as fs from 'fs/promises'
import * as os from 'os'
import * as path from 'path'
import { ProviderService } from '../services/providerService.js'
import { SettingsService } from '../services/settingsService.js'
import { readActiveProviderManagedEnv } from '../services/providerRuntimeEnv.js'
import { getImageGenerationRuntimeConfig } from '../../services/imageGeneration/config.js'
import {
  CURRENT_PROVIDER_INDEX_SCHEMA_VERSION,
  ensurePersistentStorageUpgraded,
  resetPersistentStorageMigrationsForTests,
} from '../services/persistentStorageMigrations.js'

let tempDir: string

async function listFiles(dir: string) {
  try {
    return await fs.readdir(dir)
  } catch {
    return []
  }
}

describe('persistent storage upgrade migrations', () => {
  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-haha-persistence-'))
    process.env.CLAUDE_CONFIG_DIR = tempDir
    resetPersistentStorageMigrationsForTests()
  })

  afterEach(async () => {
    resetPersistentStorageMigrationsForTests()
    delete process.env.CLAUDE_CONFIG_DIR
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  test('upgrades v9 subagent env ownership with a backup and preserves unknown settings', async () => {
    const dir = path.join(tempDir, 'cc-haha')
    await fs.mkdir(dir, { recursive: true })
    const provider = { id: 'legacy', presetId: 'custom', name: 'Legacy', apiKey: 'fake', baseUrl: 'https://fixture.invalid',
      models: { main: 'main', haiku: 'small', sonnet: 'medium', opus: 'large' } }
    const legacy = { futureSetting: { keep: true }, env: { CLAUDE_CODE_SUBAGENT_MODEL: 'selected-subagent', CUSTOM_ENV: 'keep' } }
    await fs.writeFile(path.join(dir, 'providers.json'), JSON.stringify({ schemaVersion: 9, activeId: 'legacy', providers: [provider] }))
    await fs.writeFile(path.join(dir, 'settings.json'), JSON.stringify(legacy))
    expect((await ensurePersistentStorageUpgraded()).failures).toEqual([])
    const service = new ProviderService()
    expect(await service.getManagedSettings()).toEqual({ ...legacy, providerEnvOwner: 'legacy' })
    expect((await service.getProviderRuntimeEnv('legacy')).CLAUDE_CODE_SUBAGENT_MODEL).toBe('selected-subagent')
    const backup = (await listFiles(dir)).find(name => name.startsWith('settings.json.bak-before-migration-'))
    expect(backup).toBeDefined()
    expect(JSON.parse(await fs.readFile(path.join(dir, backup!), 'utf8'))).toEqual(legacy)
    resetPersistentStorageMigrationsForTests()
    expect((await ensurePersistentStorageUpgraded()).migratedEntries).toEqual([])
  })

  test.each([9, 10])('upgrades the pre-usage-script v%i index with a backup while preserving optional scripts and unknown fields', async (schemaVersion) => {
    const dir = path.join(tempDir, 'cc-haha')
    const file = path.join(dir, 'providers.json')
    await fs.mkdir(dir, { recursive: true })
    const provider = {
      id: 'old', presetId: 'custom', name: 'Old', apiKey: 'fake-key', baseUrl: 'https://example.test',
      models: { main: 'fixture', haiku: '', sonnet: '', opus: '' },
      futureOwnership: { preserve: true }, futureProvider: { keep: true },
    }
    const script = { enabled: true, code: 'fake stored script', accessToken: 'fake-usage-token', futureTemplate: { keep: true } }
    const old = { schemaVersion, activeId: 'old', providers: [provider, { ...provider, id: 'scripted', usageScript: script }], futureRoot: true }
    const managed = {
      ...(schemaVersion === 10 ? { providerEnvOwner: 'scripted' } : {}),
      env: { CLAUDE_CODE_SUBAGENT_MODEL: 'fixture-subagent', CUSTOM_ENV: 'keep' },
      futureSetting: { keep: true },
    }
    await fs.writeFile(file, JSON.stringify(old))
    await fs.writeFile(path.join(dir, 'settings.json'), JSON.stringify(managed))
    expect((await ensurePersistentStorageUpgraded()).failures).toEqual([])
    const upgraded = JSON.parse(await fs.readFile(file, 'utf8'))
    expect(upgraded.schemaVersion).toBeGreaterThan(10)
    expect(upgraded.schemaVersion).toBe(CURRENT_PROVIDER_INDEX_SCHEMA_VERSION)
    expect(upgraded.providers[0]).not.toHaveProperty('usageScript')
    expect(upgraded.providers[0].futureOwnership).toEqual(provider.futureOwnership)
    expect(upgraded.providers[0].futureProvider).toEqual(provider.futureProvider)
    expect(upgraded.providers[1].usageScript).toEqual(script)
    expect(upgraded.futureRoot).toBe(true)
    expect(JSON.parse(await fs.readFile(path.join(dir, 'settings.json'), 'utf8'))).toEqual({
      ...managed,
      providerEnvOwner: schemaVersion === 10 ? 'scripted' : 'old',
    })
    const backups = (await listFiles(dir)).filter(name => name.startsWith('providers.json.bak-before-migration-'))
    expect(backups).toHaveLength(1)
    expect(JSON.parse(await fs.readFile(path.join(dir, backups[0]!), 'utf8'))).toEqual(old)
    resetPersistentStorageMigrationsForTests()
    expect((await ensurePersistentStorageUpgraded()).migratedEntries).toEqual([])
  })

  test('upgrades v6 image settings to an explicit protocol and preserves unknown fields on later edits', async () => {
    const dir = path.join(tempDir, 'cc-haha')
    const file = path.join(dir, 'providers.json')
    await fs.mkdir(dir, { recursive: true })
    const fixture = {
      presetId: 'custom', name: 'Fixture', apiKey: 'fixture-key',
      baseUrl: 'https://images.example.test', apiFormat: 'anthropic',
      runtimeKind: 'anthropic_compatible', toolSearchEnabled: false,
      models: { main: 'chat-model', haiku: 'chat-model', sonnet: 'chat-model', opus: 'chat-model' },
    }
    const legacy = {
      schemaVersion: 6, activeId: 'legacy', futureRoot: { keep: true },
      officialProviderModels: {},
      providerOrder: ['legacy', 'native', 'future', 'claude-official', 'openai-official', 'grok-official'],
      providers: [
        { ...fixture, id: 'legacy', futureProvider: 'keep', imageGeneration: { model: 'image-model', futureImage: { keep: true } } },
        { ...fixture, id: 'native', imageGeneration: { model: 'gemini-image', protocol: 'gemini_native' } },
        { ...fixture, id: 'future', imageGeneration: { model: 'future-image', protocol: 'future_protocol' } },
      ],
    }
    await fs.writeFile(file, JSON.stringify(legacy))
    expect((await ensurePersistentStorageUpgraded()).failures).toEqual([])
    const migrated = JSON.parse(await fs.readFile(file, 'utf8'))
    expect(migrated.schemaVersion).toBeGreaterThan(6)
    expect(migrated.schemaVersion).toBe(CURRENT_PROVIDER_INDEX_SCHEMA_VERSION)
    expect(migrated.providers[0].imageGeneration).toEqual({ ...legacy.providers[0]!.imageGeneration, protocol: 'openai_images' })
    expect(migrated.providers[1].imageGeneration.protocol).toBe('gemini_native')
    expect(migrated.providers[2].imageGeneration.protocol).toBe('future_protocol')
    const backups = (await listFiles(dir)).filter(name => name.startsWith('providers.json.bak-before-migration-'))
    expect(backups).toHaveLength(1)
    expect(JSON.parse(await fs.readFile(path.join(dir, backups[0]!), 'utf8'))).toEqual(legacy)
    resetPersistentStorageMigrationsForTests()
    expect((await ensurePersistentStorageUpgraded()).migratedEntries).toEqual([])
    const service = new ProviderService()
    await service.updateProvider('legacy', { name: 'Renamed' })
    const rewritten = JSON.parse(await fs.readFile(file, 'utf8'))
    expect(rewritten.futureRoot).toEqual({ keep: true })
    expect(rewritten.providers[0].futureProvider).toBe('keep')
    expect(rewritten.providers[0].imageGeneration.futureImage).toEqual({ keep: true })
    await service.activateProvider('future')
    const env = readActiveProviderManagedEnv(tempDir)
    expect(env.CC_HAHA_IMAGE_PROTOCOL).toBe('future_protocol')
    expect(getImageGenerationRuntimeConfig(env)).toBeNull()
  })

  test('reads an index saved before ChatGPT window overrides existed and keeps unknown fields beside the new one', async () => {
    const dir = path.join(tempDir, 'cc-haha')
    const file = path.join(dir, 'providers.json')
    await fs.mkdir(dir, { recursive: true })
    const mapping = { main: 'gpt-6-astra', haiku: 'gpt-6-luna', sonnet: 'gpt-6-astra', opus: 'gpt-6-astra' }
    // Shape written by a build that predates `officialProviderContextWindows`.
    await fs.writeFile(file, JSON.stringify({
      schemaVersion: 7,
      activeId: 'openai-official',
      providers: [],
      officialProviderModels: { 'openai-official': mapping },
      futureRoot: { keep: true },
    }))

    const service = new ProviderService()
    expect(await service.getOfficialProviderContextWindows('openai-official')).toEqual({})
    // No overrides means the built-in windows, unchanged from before the upgrade.
    const before = JSON.parse(readActiveProviderManagedEnv(tempDir)!.CLAUDE_CODE_MODEL_CONTEXT_WINDOWS!)
    expect(before['gpt-6-astra']).toBe(258_400)
    expect(before['gpt-6.1-terra']).toBe(475_000)

    await service.updateOfficialProviderModels('openai-official', mapping, {
      modelContextWindows: { 'gpt-6-astra': 600_000 },
    })
    const rewritten = JSON.parse(await fs.readFile(file, 'utf8'))
    expect(rewritten.futureRoot).toEqual({ keep: true })
    expect(rewritten.officialProviderContextWindows).toEqual({ 'openai-official': { 'gpt-6-astra': 600_000 } })

    // A hand-edited index loses only its bad values, never the good ones beside them.
    await fs.writeFile(file, JSON.stringify({
      ...rewritten,
      officialProviderContextWindows: {
        'openai-official': { 'gpt-6-astra': 'big', 'gpt-6-sol': 300_000, 'gpt-6-luna': 100, '': 50_000 },
        'not-a-record': 7,
      },
    }))
    expect(await new ProviderService().getOfficialProviderContextWindows('openai-official'))
      .toEqual({ 'gpt-6-sol': 300_000 })
  })

  test('upgrades legacy team preferences on read and preserves the original settings on save', async () => {
    const userPath = path.join(tempDir, 'settings.json')
    const managedDir = path.join(tempDir, 'cc-haha')
    await fs.mkdir(managedDir, { recursive: true })
    const legacy = {
      env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1', LEGACY_OTHER_ENV: 'preserved' },
      unknownFuturePreference: { keep: true },
    }
    const original = JSON.stringify(legacy)
    await fs.writeFile(userPath, original)
    await fs.writeFile(path.join(managedDir, 'settings.json'), JSON.stringify({
      env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '0' },
    }))
    const service = new SettingsService()
    expect(await service.getAgentTeamsEnabled()).toBe(false)
    expect(await fs.readFile(userPath, 'utf-8')).toBe(original)
    await service.updateUserSettings({ agentTeamsEnabled: true })
    expect(await new SettingsService().getAgentTeamsEnabled()).toBe(true)
    expect(JSON.parse(await fs.readFile(userPath, 'utf-8'))).toEqual({ ...legacy, agentTeamsEnabled: true })
    await service.updateUserSettings({ agentTeamsEnabled: false })
    expect(await new SettingsService().getAgentTeamsEnabled()).toBe(false)
  })

  test('reads legacy settings without agentTeamsDefaultForNewSessions unchanged, persists booleans, and preserves unknown fields', async () => {
    const userPath = path.join(tempDir, 'settings.json')
    const legacy = {
      env: { LEGACY_OTHER_ENV: 'preserved' },
      unknownFuturePreference: { keep: true },
    }
    const original = JSON.stringify(legacy)
    await fs.writeFile(userPath, original)

    const service = new SettingsService()
    expect((await service.getUserSettings()).agentTeamsDefaultForNewSessions).toBeUndefined()
    expect(await fs.readFile(userPath, 'utf-8')).toBe(original)

    await expect(service.updateUserSettings({ agentTeamsDefaultForNewSessions: 'true' }))
      .rejects.toThrow('agentTeamsDefaultForNewSessions must be a boolean')
    expect(await fs.readFile(userPath, 'utf-8')).toBe(original)

    await service.updateUserSettings({ agentTeamsDefaultForNewSessions: true })
    expect(JSON.parse(await fs.readFile(userPath, 'utf-8'))).toEqual({
      ...legacy,
      agentTeamsDefaultForNewSessions: true,
    })
    await service.updateUserSettings({ agentTeamsDefaultForNewSessions: false })
    expect(JSON.parse(await fs.readFile(userPath, 'utf-8'))).toEqual({
      ...legacy,
      agentTeamsDefaultForNewSessions: false,
    })
  })

  test('upgrades the legacy lean mode preference on read without rewriting shared user settings', async () => {
    const userPath = path.join(tempDir, 'settings.json')
    const legacy = {
      env: { UNKNOWN_ENV: 'preserved' },
      updateProxy: { mode: 'manual', url: 'http://127.0.0.1:7890' },
      unknownFuturePreference: { keep: true },
    }
    const original = JSON.stringify(legacy)
    await fs.writeFile(userPath, original)
    const service = new SettingsService()

    expect(await service.getLeanModeEnabled()).toBe(false)
    expect(await fs.readFile(userPath, 'utf-8')).toBe(original)
    await service.updateUserSettings({ leanModeEnabled: false })

    expect(await new SettingsService().getLeanModeEnabled()).toBe(false)
    expect(JSON.parse(await fs.readFile(userPath, 'utf-8'))).toEqual({ ...legacy, leanModeEnabled: false })
    await service.updateUserSettings({ leanModeEnabled: true })
    expect(await new SettingsService().getLeanModeEnabled()).toBe(true)
  })

  test('rejects a non-boolean lean mode choice without changing the settings file', async () => {
    const userPath = path.join(tempDir, 'settings.json')
    const original = JSON.stringify({ leanModeEnabled: false, unknownFuturePreference: 'keep' })
    await fs.writeFile(userPath, original)

    await expect(new SettingsService().updateUserSettings({ leanModeEnabled: 'false' })).rejects.toThrow('leanModeEnabled must be a boolean')
    expect(await fs.readFile(userPath, 'utf-8')).toBe(original)
  })

  test('reads legacy settings without includeCyberRiskInstruction without rewriting shared user settings', async () => {
    const userPath = path.join(tempDir, 'settings.json')
    const legacy = {
      env: { UNKNOWN_ENV: 'preserved' },
      updateProxy: { mode: 'manual', url: 'http://127.0.0.1:7890' },
      unknownFuturePreference: { keep: true },
    }
    const original = JSON.stringify(legacy)
    await fs.writeFile(userPath, original)
    const service = new SettingsService()

    const before = await service.getUserSettings()
    expect(before.includeCyberRiskInstruction).toBeUndefined()
    expect(await fs.readFile(userPath, 'utf-8')).toBe(original)

    await service.updateUserSettings({ includeCyberRiskInstruction: false })
    expect((await new SettingsService().getUserSettings()).includeCyberRiskInstruction).toBe(false)
    expect(JSON.parse(await fs.readFile(userPath, 'utf-8'))).toEqual({
      ...legacy,
      includeCyberRiskInstruction: false,
    })

    await service.updateUserSettings({ includeCyberRiskInstruction: true })
    expect((await new SettingsService().getUserSettings()).includeCyberRiskInstruction).toBe(true)
  })

  test('rejects a non-boolean cyber-risk instruction choice without changing the settings file', async () => {
    const userPath = path.join(tempDir, 'settings.json')
    const original = JSON.stringify({ includeCyberRiskInstruction: true, unknownFuturePreference: 'keep' })
    await fs.writeFile(userPath, original)

    await expect(
      new SettingsService().updateUserSettings({ includeCyberRiskInstruction: 'false' }),
    ).rejects.toThrow('includeCyberRiskInstruction must be a boolean')
    expect(await fs.readFile(userPath, 'utf-8')).toBe(original)
  })

  test('reads legacy settings without includeCliSyspromptPrefix without rewriting shared user settings', async () => {
    const userPath = path.join(tempDir, 'settings.json')
    const legacy = {
      env: { UNKNOWN_ENV: 'preserved' },
      updateProxy: { mode: 'manual', url: 'http://127.0.0.1:7890' },
      unknownFuturePreference: { keep: true },
    }
    const original = JSON.stringify(legacy)
    await fs.writeFile(userPath, original)
    const service = new SettingsService()

    const before = await service.getUserSettings()
    expect(before.includeCliSyspromptPrefix).toBeUndefined()
    expect(await fs.readFile(userPath, 'utf-8')).toBe(original)

    await service.updateUserSettings({ includeCliSyspromptPrefix: false })
    expect((await new SettingsService().getUserSettings()).includeCliSyspromptPrefix).toBe(false)
    expect(JSON.parse(await fs.readFile(userPath, 'utf-8'))).toEqual({
      ...legacy,
      includeCliSyspromptPrefix: false,
    })

    await service.updateUserSettings({ includeCliSyspromptPrefix: true })
    expect((await new SettingsService().getUserSettings()).includeCliSyspromptPrefix).toBe(true)
  })

  test('rejects a non-boolean CLI sysprompt prefix choice without changing the settings file', async () => {
    const userPath = path.join(tempDir, 'settings.json')
    const original = JSON.stringify({ includeCliSyspromptPrefix: true, unknownFuturePreference: 'keep' })
    await fs.writeFile(userPath, original)

    await expect(
      new SettingsService().updateUserSettings({ includeCliSyspromptPrefix: 'false' }),
    ).rejects.toThrow('includeCliSyspromptPrefix must be a boolean')
    expect(await fs.readFile(userPath, 'utf-8')).toBe(original)
  })

  test('upgrades the legacy automatic update preference on read without rewriting shared user settings', async () => {
    const userPath = path.join(tempDir, 'settings.json')
    const legacy = {
      env: { UNKNOWN_ENV: 'preserved' },
      updateProxy: { mode: 'manual', url: 'http://127.0.0.1:7890' },
      unknownFuturePreference: { keep: true },
    }
    const original = JSON.stringify(legacy)
    await fs.writeFile(userPath, original)
    const service = new SettingsService()

    expect(await service.getAutoUpdateEnabled()).toBe(true)
    expect(await fs.readFile(userPath, 'utf-8')).toBe(original)
    await service.updateUserSettings({ autoUpdateEnabled: false })

    expect(await new SettingsService().getAutoUpdateEnabled()).toBe(false)
    expect(JSON.parse(await fs.readFile(userPath, 'utf-8'))).toEqual({ ...legacy, autoUpdateEnabled: false })
    await service.updateUserSettings({ autoUpdateEnabled: true })
    expect(await new SettingsService().getAutoUpdateEnabled()).toBe(true)
  })

  test('reads auto escalation mode for missing field and preserves unknown fields on save', async () => {
    const userPath = path.join(tempDir, 'settings.json')
    const legacy = {
      env: { UNKNOWN_ENV: 'preserved' },
      unknownFuturePreference: { keep: true },
    }
    const original = JSON.stringify(legacy)
    await fs.writeFile(userPath, original)
    const service = new SettingsService()

    expect(await service.getMaxOutputTokensEscalationMode()).toBe('auto')
    expect(await fs.readFile(userPath, 'utf-8')).toBe(original)
    await service.updateUserSettings({ maxOutputTokensEscalationMode: 'enabled' })

    expect(await new SettingsService().getMaxOutputTokensEscalationMode()).toBe('enabled')
    expect(JSON.parse(await fs.readFile(userPath, 'utf-8'))).toEqual({ ...legacy, maxOutputTokensEscalationMode: 'enabled' })
    await service.updateUserSettings({ maxOutputTokensEscalationMode: 'disabled' })
    expect(await new SettingsService().getMaxOutputTokensEscalationMode()).toBe('disabled')
  })

  test('rejects an invalid escalation mode without changing the settings file', async () => {
    const userPath = path.join(tempDir, 'settings.json')
    const original = JSON.stringify({ maxOutputTokensEscalationMode: 'auto', unknownFuturePreference: 'keep' })
    await fs.writeFile(userPath, original)

    await expect(new SettingsService().updateUserSettings({ maxOutputTokensEscalationMode: 'bogus' })).rejects.toThrow('maxOutputTokensEscalationMode')
    expect(await fs.readFile(userPath, 'utf-8')).toBe(original)
  })

  test('rejects a non-boolean automatic update choice without changing the settings file', async () => {
    const userPath = path.join(tempDir, 'settings.json')
    const original = JSON.stringify({ autoUpdateEnabled: false, unknownFuturePreference: 'keep' })
    await fs.writeFile(userPath, original)

    await expect(new SettingsService().updateUserSettings({ autoUpdateEnabled: 'false' })).rejects.toThrow('autoUpdateEnabled must be a boolean')
    expect(await fs.readFile(userPath, 'utf-8')).toBe(original)
  })

  test('旧配置读取为不限，保存并发上限再恢复不限时保留未知设置', async () => {
    const userPath = path.join(tempDir, 'settings.json')
    const legacy = {
      env: { UNKNOWN_ENV: 'preserved' },
      unknownFuturePreference: { keep: true },
    }
    const original = JSON.stringify(legacy)
    await fs.writeFile(userPath, original)
    const service = new SettingsService()

    expect(await service.getMaxConcurrentSubagents()).toBeNull()
    expect(await fs.readFile(userPath, 'utf-8')).toBe(original)
    for (const limit of [3, 1, null]) {
      await service.updateUserSettings({ maxConcurrentSubagents: limit })
      expect(await new SettingsService().getMaxConcurrentSubagents()).toBe(limit)
      expect(JSON.parse(await fs.readFile(userPath, 'utf-8'))).toEqual({ ...legacy, maxConcurrentSubagents: limit })
    }
  })

  test.each([0, -1, 1.5, '3', false, Number.MAX_SAFE_INTEGER + 1])('拒绝非法并发上限 %j 且不改写旧设置', async value => {
    const userPath = path.join(tempDir, 'settings.json')
    const original = JSON.stringify({ maxConcurrentSubagents: 2, unknownFuturePreference: 'keep' })
    await fs.writeFile(userPath, original)

    await expect(new SettingsService().updateUserSettings({ maxConcurrentSubagents: value })).rejects.toThrow(
      'maxConcurrentSubagents must be null or a positive safe integer',
    )
    expect(await fs.readFile(userPath, 'utf-8')).toBe(original)
  })

  test('migrates legacy providers index and writes a backup before changing it', async () => {
    const ccHahaDir = path.join(tempDir, 'cc-haha')
    await fs.mkdir(ccHahaDir, { recursive: true })
    await fs.writeFile(
      path.join(ccHahaDir, 'providers.json'),
      JSON.stringify({
        activeProviderId: 'provider-1',
        rootFutureField: { keep: true },
        providers: [{
          id: 'provider-1',
          presetId: 'custom',
          name: 'Legacy Provider',
          apiKey: 'token',
          baseUrl: 'https://example.test',
          models: { main: 'model-main', haiku: '', sonnet: '', opus: '' },
          extraFutureField: 'keep-me',
        }],
      }, null, 2),
      'utf-8',
    )

    const report = await ensurePersistentStorageUpgraded()

    expect(report.failures).toEqual([])
    expect(report.migratedEntries).toContain('cc-haha/providers.json')

    const migrated = JSON.parse(await fs.readFile(path.join(ccHahaDir, 'providers.json'), 'utf-8')) as {
      schemaVersion?: number
      activeId?: string | null
      activeProviderId?: string
      providerOrder?: string[]
      rootFutureField?: unknown
      providers?: Array<Record<string, unknown>>
    }
    expect(migrated.schemaVersion).toBe(CURRENT_PROVIDER_INDEX_SCHEMA_VERSION)
    expect(migrated.activeId).toBe('provider-1')
    expect(migrated.providerOrder).toEqual(['provider-1', 'claude-official', 'openai-official', 'grok-official', 'deepseek-account'])
    expect(migrated.activeProviderId).toBeUndefined()
    expect(migrated.rootFutureField).toEqual({ keep: true })
    expect(migrated.providers?.[0]?.extraFutureField).toBe('keep-me')

    const backups = (await listFiles(ccHahaDir)).filter((file) => file.startsWith('providers.json.bak-before-migration-'))
    expect(backups.length).toBe(1)

    const service = new ProviderService()
    const { providers, activeId } = await service.listProviders()
    expect(providers).toHaveLength(1)
    expect(activeId).toBe('provider-1')

    await service.updateProvider('provider-1', { name: 'Renamed Provider' })
    const rewritten = JSON.parse(await fs.readFile(path.join(ccHahaDir, 'providers.json'), 'utf-8')) as {
      rootFutureField?: unknown
      providers?: Array<Record<string, unknown>>
    }
    expect(rewritten.rootFutureField).toEqual({ keep: true })
    expect(rewritten.providers?.[0]?.extraFutureField).toBe('keep-me')
  })

  test('keeps DeepSeek Account active and its model mapping across a provider index upgrade', async () => {
    const ccHahaDir = path.join(tempDir, 'cc-haha')
    await fs.mkdir(ccHahaDir, { recursive: true })
    await fs.writeFile(
      path.join(ccHahaDir, 'providers.json'),
      JSON.stringify({
        schemaVersion: 4,
        activeId: 'deepseek-account',
        providers: [],
        providerOrder: ['claude-official', 'openai-official', 'grok-official', 'deepseek-account'],
        officialProviderModels: {
          'deepseek-account': {
            main: 'deepseek-v4-flash',
            haiku: 'deepseek-v4-flash',
            sonnet: 'deepseek-v4-flash',
            opus: 'deepseek-v4-flash',
          },
        },
      }, null, 2),
      'utf-8',
    )

    const report = await ensurePersistentStorageUpgraded()

    expect(report.failures).toEqual([])
    const migrated = JSON.parse(
      await fs.readFile(path.join(ccHahaDir, 'providers.json'), 'utf-8'),
    ) as {
      activeId: string | null
      officialProviderModels: Record<string, { main: string }>
    }
    // Falling back to null here silently switched the user to Claude Official
    // on the next start while the managed env still pointed at DeepSeek.
    expect(migrated.activeId).toBe('deepseek-account')
    expect(migrated.officialProviderModels['deepseek-account']?.main).toBe('deepseek-flash')
  })

  test('points a saved DeepSeek Account mapping at the flash model the account lists', async () => {
    const ccHahaDir = path.join(tempDir, 'cc-haha')
    await fs.mkdir(ccHahaDir, { recursive: true })
    const savedMapping = {
      main: 'deepseek-v4-pro[1m]',
      haiku: 'deepseek-v4-flash',
      sonnet: ' deepseek-v4-flash ',
      opus: 'deepseek-v4-pro[1m]',
      futureSlot: 'keep-me',
    }
    await fs.writeFile(
      path.join(ccHahaDir, 'providers.json'),
      JSON.stringify({
        schemaVersion: 7,
        activeId: 'deepseek-account',
        providers: [],
        officialProviderModels: {
          'deepseek-account': savedMapping,
          // Only the account mapping moves to the account's listed flash model.
          'openai-official': {
            main: 'deepseek-v4-flash',
            haiku: 'deepseek-v4-flash',
            sonnet: 'deepseek-v4-flash',
            opus: 'deepseek-v4-flash',
          },
        },
      }, null, 2),
      'utf-8',
    )

    const report = await ensurePersistentStorageUpgraded()

    expect(report.failures).toEqual([])
    expect(report.migratedEntries).toContain('cc-haha/providers.json')
    const migrated = JSON.parse(
      await fs.readFile(path.join(ccHahaDir, 'providers.json'), 'utf-8'),
    ) as {
      schemaVersion: number
      officialProviderModels: Record<string, Record<string, string>>
    }
    expect(migrated.schemaVersion).toBe(CURRENT_PROVIDER_INDEX_SCHEMA_VERSION)
    expect(migrated.officialProviderModels['deepseek-account']).toEqual({
      main: 'deepseek-v4-pro[1m]',
      haiku: 'deepseek-flash',
      sonnet: 'deepseek-flash',
      opus: 'deepseek-v4-pro[1m]',
      futureSlot: 'keep-me',
    })
    expect(migrated.officialProviderModels['openai-official']?.haiku).toBe('deepseek-v4-flash')
    const backups = (await fs.readdir(ccHahaDir)).filter((name) =>
      name.startsWith('providers.json.bak-before-migration-'))
    expect(backups).toHaveLength(1)
    expect(JSON.parse(await fs.readFile(path.join(ccHahaDir, backups[0]!), 'utf-8'))
      .officialProviderModels['deepseek-account']).toEqual(savedMapping)
  })

  test('leaves a DeepSeek Account mapping saved under the current schema as the user chose it', async () => {
    const ccHahaDir = path.join(tempDir, 'cc-haha')
    await fs.mkdir(ccHahaDir, { recursive: true })
    const current = {
      schemaVersion: CURRENT_PROVIDER_INDEX_SCHEMA_VERSION,
      activeId: 'deepseek-account',
      providers: [],
      providerOrder: ['claude-official', 'openai-official', 'grok-official', 'deepseek-account'],
      officialProviderModels: {
        'deepseek-account': {
          main: 'deepseek-v4-flash',
          haiku: 'deepseek-v4-flash',
          sonnet: 'deepseek-v4-flash',
          opus: 'deepseek-v4-flash',
        },
      },
    }
    await fs.writeFile(path.join(ccHahaDir, 'providers.json'), JSON.stringify(current, null, 2), 'utf-8')

    const report = await ensurePersistentStorageUpgraded()

    expect(report.migratedEntries).not.toContain('cc-haha/providers.json')
    expect(JSON.parse(await fs.readFile(path.join(ccHahaDir, 'providers.json'), 'utf-8'))).toEqual(current)
  })

  test('upgrades a version 2 provider fixture without inventing image credentials', async () => {
    const ccHahaDir = path.join(tempDir, 'cc-haha')
    await fs.mkdir(ccHahaDir, { recursive: true })
    await fs.writeFile(
      path.join(ccHahaDir, 'providers.json'),
      JSON.stringify({
        schemaVersion: 2,
        activeId: 'provider-v2',
        providers: [{
          id: 'provider-v2',
          presetId: 'custom',
          name: 'Version 2 Provider',
          apiKey: 'chat-token',
          baseUrl: 'https://v2.example.test',
          apiFormat: 'anthropic',
          models: {
            main: 'chat-model',
            haiku: 'chat-model',
            sonnet: 'chat-model',
            opus: 'chat-model',
          },
          futureField: { preserved: true },
        }],
        providerOrder: ['provider-v2', 'claude-official', 'openai-official', 'grok-official'],
      }, null, 2),
      'utf-8',
    )

    const report = await ensurePersistentStorageUpgraded()

    expect(report.failures).toEqual([])
    const migrated = JSON.parse(
      await fs.readFile(path.join(ccHahaDir, 'providers.json'), 'utf-8'),
    ) as { schemaVersion: number; providers: Array<Record<string, unknown>> }
    expect(migrated.schemaVersion).toBe(CURRENT_PROVIDER_INDEX_SCHEMA_VERSION)
    expect(migrated.providers[0]?.imageGeneration).toBeUndefined()
    expect(migrated.providers[0]?.futureField).toEqual({ preserved: true })
  })

  test('turns legacy default Tool Search on into a safe opt-out during upgrade', async () => {
    const ccHahaDir = path.join(tempDir, 'cc-haha')
    await fs.mkdir(ccHahaDir, { recursive: true })
    await fs.writeFile(
      path.join(ccHahaDir, 'providers.json'),
      JSON.stringify({
        schemaVersion: 3,
        activeId: 'provider-v3',
        providers: [{
          id: 'provider-v3',
          presetId: 'custom',
          name: 'Version 3 Provider',
          apiKey: 'chat-token',
          baseUrl: 'https://v3.example.test',
          apiFormat: 'anthropic',
          toolSearchEnabled: true,
          models: {
            main: 'chat-model',
            haiku: 'chat-model',
            sonnet: 'chat-model',
            opus: 'chat-model',
          },
          futureField: { preserved: true },
        }],
        providerOrder: ['provider-v3', 'claude-official', 'openai-official', 'grok-official'],
      }, null, 2),
      'utf-8',
    )

    const report = await ensurePersistentStorageUpgraded()

    expect(report.failures).toEqual([])
    expect(report.migratedEntries).toContain('cc-haha/providers.json')
    const migrated = JSON.parse(
      await fs.readFile(path.join(ccHahaDir, 'providers.json'), 'utf-8'),
    ) as { schemaVersion: number; providers: Array<Record<string, unknown>> }
    expect(migrated.schemaVersion).toBe(CURRENT_PROVIDER_INDEX_SCHEMA_VERSION)
    expect(migrated.providers[0]?.toolSearchEnabled).toBe(false)
    expect(migrated.providers[0]?.futureField).toEqual({ preserved: true })
  })

  test('preserves Tool Search after explicit opt-in on the current provider schema', async () => {
    const ccHahaDir = path.join(tempDir, 'cc-haha')
    await fs.mkdir(ccHahaDir, { recursive: true })
    await fs.writeFile(
      path.join(ccHahaDir, 'providers.json'),
      JSON.stringify({
        schemaVersion: CURRENT_PROVIDER_INDEX_SCHEMA_VERSION,
        activeId: 'provider-current',
        providers: [{
          id: 'provider-current',
          presetId: 'custom',
          name: 'Current Provider',
          apiKey: 'chat-token',
          baseUrl: 'https://current.example.test',
          apiFormat: 'anthropic',
          toolSearchEnabled: true,
          models: {
            main: 'chat-model',
            haiku: 'chat-model',
            sonnet: 'chat-model',
            opus: 'chat-model',
          },
        }],
        providerOrder: ['provider-current', 'claude-official', 'openai-official', 'grok-official', 'deepseek-account'],
        officialProviderModels: {},
      }, null, 2),
      'utf-8',
    )

    const report = await ensurePersistentStorageUpgraded()

    expect(report.failures).toEqual([])
    expect(report.migratedEntries).not.toContain('cc-haha/providers.json')
    const current = JSON.parse(
      await fs.readFile(path.join(ccHahaDir, 'providers.json'), 'utf-8'),
    ) as { providers: Array<Record<string, unknown>> }
    expect(current.providers[0]?.toolSearchEnabled).toBe(true)
  })

  test('imports legacy root providers config into cc-haha storage without deleting the source', async () => {
    await fs.writeFile(
      path.join(tempDir, 'providers.json'),
      JSON.stringify({
        version: 1,
        activeModel: 'legacy-sonnet',
        providers: [{
          id: 'legacy-provider',
          name: 'Legacy Root Provider',
          baseUrl: 'https://legacy.example.test',
          apiKey: 'legacy-token',
          models: [
            { id: 'legacy-haiku', name: 'Legacy Haiku' },
            { id: 'legacy-sonnet', name: 'Legacy Sonnet' },
          ],
          isActive: true,
          createdAt: 1,
          updatedAt: 2,
          notes: 'keep note',
        }],
      }, null, 2),
      'utf-8',
    )

    const report = await ensurePersistentStorageUpgraded()

    expect(report.failures).toEqual([])
    expect(report.migratedEntries).toContain('providers.json -> cc-haha/providers.json')
    expect(report.migratedEntries).toContain('providers.json -> cc-haha/settings.json')
    expect(JSON.parse(await fs.readFile(path.join(tempDir, 'providers.json'), 'utf-8'))).toMatchObject({
      version: 1,
      activeModel: 'legacy-sonnet',
    })

    const migrated = JSON.parse(await fs.readFile(path.join(tempDir, 'cc-haha', 'providers.json'), 'utf-8')) as {
      activeId?: string | null
      providerOrder?: string[]
      providers?: Array<{
        id?: string
        presetId?: string
        apiFormat?: string
        models?: Record<string, string>
        notes?: string
      }>
    }
    expect(migrated.activeId).toBe('legacy-provider')
    expect(migrated.providerOrder).toEqual(['legacy-provider', 'claude-official', 'openai-official', 'grok-official', 'deepseek-account'])
    expect(migrated.providers?.[0]).toMatchObject({
      id: 'legacy-provider',
      presetId: 'custom',
      apiFormat: 'anthropic',
      notes: 'keep note',
      models: {
        main: 'legacy-sonnet',
        haiku: 'legacy-sonnet',
        sonnet: 'legacy-sonnet',
        opus: 'legacy-sonnet',
      },
    })

    const managedSettings = JSON.parse(await fs.readFile(path.join(tempDir, 'cc-haha', 'settings.json'), 'utf-8')) as {
      env?: Record<string, string>
    }
    expect(managedSettings.env).toMatchObject({
      ANTHROPIC_BASE_URL: 'https://legacy.example.test',
      ANTHROPIC_AUTH_TOKEN: 'legacy-token',
      ANTHROPIC_MODEL: 'legacy-sonnet',
    })

    const service = new ProviderService()
    const { providers, activeId } = await service.listProviders()
    expect(activeId).toBe('legacy-provider')
    expect(providers[0]?.models.main).toBe('legacy-sonnet')
  })

  test('does not overwrite current cc-haha provider storage with a legacy root config', async () => {
    const ccHahaDir = path.join(tempDir, 'cc-haha')
    await fs.mkdir(ccHahaDir, { recursive: true })
    await fs.writeFile(
      path.join(tempDir, 'providers.json'),
      JSON.stringify({
        version: 1,
        activeModel: 'legacy-model',
        providers: [{
          id: 'legacy-provider',
          name: 'Legacy Root Provider',
          baseUrl: 'https://legacy.example.test',
          apiKey: 'legacy-token',
          models: [{ id: 'legacy-model' }],
          isActive: true,
        }],
      }, null, 2),
      'utf-8',
    )
    await fs.writeFile(
      path.join(ccHahaDir, 'providers.json'),
      JSON.stringify({
        schemaVersion: CURRENT_PROVIDER_INDEX_SCHEMA_VERSION,
        activeId: null,
        providers: [],
      }, null, 2),
      'utf-8',
    )

    const report = await ensurePersistentStorageUpgraded()

    expect(report.failures).toEqual([])
    expect(report.migratedEntries).not.toContain('providers.json -> cc-haha/providers.json')
    const current = JSON.parse(await fs.readFile(path.join(ccHahaDir, 'providers.json'), 'utf-8')) as {
      activeId?: string | null
      providerOrder?: string[]
      providers?: unknown[]
    }
    expect(current.activeId).toBeNull()
    expect(current.providerOrder).toEqual(['claude-official', 'openai-official', 'grok-official', 'deepseek-account'])
    expect(current.providers).toEqual([])
  })

  test('does not write repo-owned schema metadata into shared user settings', async () => {
    await fs.writeFile(
      path.join(tempDir, 'settings.json'),
      JSON.stringify({
        defaultMode: 'acceptEdits',
        userOwnedFutureField: { nested: true },
      }, null, 2),
      'utf-8',
    )

    const report = await ensurePersistentStorageUpgraded()

    expect(report.failures).toEqual([])
    const settings = JSON.parse(await fs.readFile(path.join(tempDir, 'settings.json'), 'utf-8')) as Record<string, unknown>
    expect(settings.schemaVersion).toBeUndefined()
    expect(settings.userOwnedFutureField).toEqual({ nested: true })
  })

  test('quarantines malformed managed settings instead of blocking startup', async () => {
    const ccHahaDir = path.join(tempDir, 'cc-haha')
    await fs.mkdir(ccHahaDir, { recursive: true })
    await fs.writeFile(path.join(ccHahaDir, 'settings.json'), '{"env":', 'utf-8')

    const report = await ensurePersistentStorageUpgraded()

    expect(report.failures).toEqual([])
    expect(report.migratedEntries).toContain('cc-haha/settings.json')
    expect(JSON.parse(await fs.readFile(path.join(ccHahaDir, 'settings.json'), 'utf-8'))).toEqual({})
    const quarantined = (await listFiles(ccHahaDir)).filter((file) => file.startsWith('settings.json.invalid-'))
    expect(quarantined.length).toBe(1)
  })

  test('upgrades existing DeepSeek managed env to follow global thinking settings', async () => {
    const ccHahaDir = path.join(tempDir, 'cc-haha')
    await fs.mkdir(ccHahaDir, { recursive: true })
    await fs.writeFile(
      path.join(ccHahaDir, 'settings.json'),
      JSON.stringify({
        env: {
          ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
          ANTHROPIC_AUTH_TOKEN: 'test-token',
          ANTHROPIC_MODEL: 'deepseek-v4-pro',
          ANTHROPIC_DEFAULT_HAIKU_MODEL: 'deepseek-v4-flash',
          ANTHROPIC_DEFAULT_SONNET_MODEL: 'deepseek-v4-pro',
          ANTHROPIC_DEFAULT_OPUS_MODEL: 'deepseek-v4-pro',
          CC_HAHA_SEND_DISABLED_THINKING: '1',
          USER_CUSTOM_ENV: 'keep-me',
        },
      }, null, 2),
      'utf-8',
    )

    const report = await ensurePersistentStorageUpgraded()

    expect(report.failures).toEqual([])
    expect(report.migratedEntries).toContain('cc-haha/settings.json')

    const migrated = JSON.parse(await fs.readFile(path.join(ccHahaDir, 'settings.json'), 'utf-8')) as {
      env?: Record<string, string>
    }
    expect(migrated.env?.CC_HAHA_SEND_DISABLED_THINKING).toBeUndefined()
    expect(migrated.env?.ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES).toBe(
      'thinking,effort,adaptive_thinking,xhigh_effort,max_effort',
    )
    expect(migrated.env?.ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES).toBe(
      'thinking,effort,adaptive_thinking,xhigh_effort,max_effort',
    )
    expect(migrated.env?.ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES).toBe(
      'thinking,effort,adaptive_thinking,xhigh_effort,max_effort',
    )
    expect(migrated.env?.USER_CUSTOM_ENV).toBe('keep-me')

    const backups = (await listFiles(ccHahaDir)).filter((file) => file.startsWith('settings.json.bak-before-migration-'))
    expect(backups.length).toBe(1)
  })
  test('upgrades v4 providers to automatic defaults with a backup and preserves unknown fields', async () => {
    const dir = path.join(tempDir, 'cc-haha')
    const file = path.join(dir, 'providers.json')
    await fs.mkdir(dir, { recursive: true })
    const fixture = {
      presetId: 'custom', name: 'Fixture provider', apiKey: 'fake-test-token',
      baseUrl: 'https://provider.example.test/v1', apiFormat: 'openai_chat',
      models: { main: 'fixture-model', haiku: '', sonnet: '', opus: '' },
    }
    const compatibility = { maxOutputTokens: 96_000, outputTokenLimit: 128_000 }
    const legacy = {
      schemaVersion: 4,
      activeId: 'old',
      futureRoot: { keep: true },
      providers: [
        { ...fixture, id: 'old', toolSearchEnabled: true, futureProvider: 'keep' },
        { ...fixture, id: 'future', requestCompatibility: { ...compatibility, futureParameter: 'keep' } },
      ],
    }
    await fs.writeFile(file, JSON.stringify(legacy))
    const report = await ensurePersistentStorageUpgraded()
    expect(report.failures).toEqual([])
    const migrated = JSON.parse(await fs.readFile(file, 'utf8'))
    expect(migrated.schemaVersion).toBeGreaterThan(4)
    expect(migrated.schemaVersion).toBe(CURRENT_PROVIDER_INDEX_SCHEMA_VERSION)
    expect(migrated.providers[0].requestCompatibility).toBeUndefined()
    expect(migrated.providers[0].toolSearchEnabled).toBe(true)
    expect(migrated.providers[0].futureProvider).toBe('keep')
    expect(migrated.futureRoot).toEqual({ keep: true })
    expect(migrated.providers[1].requestCompatibility.futureParameter).toBe('keep')
    expect(migrated.officialProviderModels).toEqual({})
    const backups = (await fs.readdir(dir)).filter(name => name.startsWith('providers.json.bak-before-migration-'))
    expect(backups).toHaveLength(1)
    expect(JSON.parse(await fs.readFile(path.join(dir, backups[0]!), 'utf8'))).toEqual(legacy)
    resetPersistentStorageMigrationsForTests()
    expect((await ensurePersistentStorageUpgraded()).migratedEntries).toEqual([])
    const service = new ProviderService()
    await service.updateProvider('old', { name: 'Renamed fixture' })
    const rewritten = JSON.parse(await fs.readFile(file, 'utf8'))
    expect(rewritten.providers[1].requestCompatibility.futureParameter).toBe('keep')
    expect(rewritten.providers[0].futureProvider).toBe('keep')
  })

  test('preserves valid OAuth model mappings and unknown future entries while dropping malformed known entries', async () => {
    const dir = path.join(tempDir, 'cc-haha')
    const file = path.join(dir, 'providers.json')
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(file, JSON.stringify({
      schemaVersion: 5,
      activeId: 'openai-official',
      providers: [],
      providerOrder: ['openai-official'],
      officialProviderModels: {
        'openai-official': {
          main: 'gpt-6-astra',
          haiku: 'gpt-6-luna',
          sonnet: 'gpt-6-sol',
          opus: 'gpt-6-astra',
        },
        'grok-official': { main: 42 },
        'future-official': { main: 'future-model' },
      },
    }))

    const report = await ensurePersistentStorageUpgraded()
    expect(report.failures).toEqual([])
    const migrated = JSON.parse(await fs.readFile(file, 'utf8'))
    expect(migrated.schemaVersion).toBe(CURRENT_PROVIDER_INDEX_SCHEMA_VERSION)
    expect(migrated.officialProviderModels).toEqual({
      'openai-official': {
        main: 'gpt-6-astra',
        haiku: 'gpt-6-luna',
        sonnet: 'gpt-6-sol',
        opus: 'gpt-6-astra',
      },
      'future-official': { main: 'future-model' },
    })
  })

  test('keeps an imported usage script, and providers saved without one, unchanged through startup and edits', async () => {
    const dir = path.join(tempDir, 'cc-haha')
    const file = path.join(dir, 'providers.json')
    await fs.mkdir(dir, { recursive: true })
    const models = { main: 'chat-model', haiku: 'chat-model', sonnet: 'chat-model', opus: 'chat-model' }
    const usageScript = {
      enabled: true,
      language: 'javascript',
      code: '({ request: { url: "{{baseUrl}}/api/user/self" }, extractor: (r) => ({ remaining: r.quota }) })',
      templateType: 'newapi',
      accessToken: 'fake-usage-token',
      codingPlanProvider: 'kimi',
    }
    // `old` is an entry as cc-haha wrote it before usage scripts existed.
    const fixture = {
      schemaVersion: CURRENT_PROVIDER_INDEX_SCHEMA_VERSION,
      activeId: null,
      providers: [
        {
          id: 'old', presetId: 'custom', name: 'Old', apiKey: 'fake-old-key',
          baseUrl: 'https://old.example.test', apiFormat: 'anthropic',
          runtimeKind: 'anthropic_compatible', toolSearchEnabled: false, models,
          futureProvider: 'keep',
        },
        {
          id: 'scripted', presetId: 'custom', name: 'Scripted', apiKey: 'fake-relay-key',
          baseUrl: 'https://relay.example.test', apiFormat: 'anthropic',
          runtimeKind: 'anthropic_compatible', toolSearchEnabled: false, models, usageScript,
        },
      ],
      providerOrder: ['old', 'scripted', 'claude-official', 'openai-official', 'grok-official', 'deepseek-account'],
      officialProviderModels: {},
    }
    await fs.writeFile(file, JSON.stringify(fixture, null, 2))

    const report = await ensurePersistentStorageUpgraded()
    expect(report.failures).toEqual([])
    expect(report.migratedEntries).not.toContain('cc-haha/providers.json')

    const service = new ProviderService()
    await service.updateProvider('old', { notes: 'edited' })
    await service.updateProvider('scripted', { name: 'Renamed' })
    const gemini = await service.addProvider({
      presetId: 'custom',
      name: 'Saved Gemini',
      apiKey: 'fake-gemini-key',
      baseUrl: 'https://generativelanguage.googleapis.com',
      apiFormat: 'gemini',
      models,
    })
    const rewritten = JSON.parse(await fs.readFile(file, 'utf8')) as { providers: Array<Record<string, unknown>> }
    expect(rewritten.providers[0]).toEqual({ ...fixture.providers[0], notes: 'edited' })
    expect(rewritten.providers[0]).not.toHaveProperty('usageScript')
    expect(rewritten.providers[1]).toEqual({ ...fixture.providers[1], name: 'Renamed' })
    expect(rewritten.providers[2]).toMatchObject({ id: gemini.id, apiFormat: 'gemini' })
    expect((await service.getProvider(gemini.id)).apiFormat).toBe('gemini')
  })

  test('upgrades schema v11 providers.json without autoCompactPercent and preserves unknown fields', async () => {
    const dir = path.join(tempDir, 'cc-haha')
    const file = path.join(dir, 'providers.json')
    await fs.mkdir(dir, { recursive: true })
    const models = { main: 'group/work', haiku: 'group/work', sonnet: 'group/work', opus: 'group/work' }
    await fs.writeFile(file, JSON.stringify({
      schemaVersion: 11,
      activeId: 'magpie-v11',
      providers: [
        {
          id: 'magpie-v11',
          presetId: 'magpie',
          name: 'Magpie',
          apiKey: '',
          baseUrl: 'http://127.0.0.1:3425',
          apiFormat: 'anthropic',
          runtimeKind: 'anthropic_compatible',
          toolSearchEnabled: false,
          models,
          autoCompactWindow: 400000,
          futureField: 'preserve-me',
        },
      ],
      providerOrder: ['magpie-v11'],
      officialProviderModels: {},
    }, null, 2))

    const report = await ensurePersistentStorageUpgraded()
    expect(report.failures).toEqual([])
    const migrated = JSON.parse(await fs.readFile(file, 'utf8'))
    expect(migrated.schemaVersion).toBe(CURRENT_PROVIDER_INDEX_SCHEMA_VERSION)
    expect(migrated.providers[0]).toMatchObject({
      id: 'magpie-v11',
      autoCompactWindow: 400000,
      futureField: 'preserve-me',
    })
    expect(migrated.providers[0]).not.toHaveProperty('autoCompactPercent')

    const service = new ProviderService()
    const updated = await service.updateProvider('magpie-v11', {
      autoCompactWindow: null,
      autoCompactPercent: 40,
    })
    expect(updated.autoCompactWindow).toBeUndefined()
    expect(updated.autoCompactPercent).toBe(40)
  })

  test('keeps old cc-haha/settings.json fixtures unchanged until General preferences are saved and preserves unknown fields', async () => {
    const ccHahaDir = path.join(tempDir, 'cc-haha')
    const managedPath = path.join(ccHahaDir, 'settings.json')
    await fs.mkdir(ccHahaDir, { recursive: true })
    const oldFixture = {
      providerEnvOwner: 'legacy-provider',
      env: {
        ANTHROPIC_BASE_URL: 'https://legacy.example.test',
        ANTHROPIC_AUTH_TOKEN: 'fake-token',
      },
      futureManagedField: { keep: true },
    }
    await fs.writeFile(managedPath, JSON.stringify(oldFixture, null, 2) + '\n', 'utf-8')

    const report = await ensurePersistentStorageUpgraded()
    expect(report.failures).toEqual([])
    expect(report.migratedEntries).not.toContain('cc-haha/settings.json')
    expect(JSON.parse(await fs.readFile(managedPath, 'utf-8'))).toEqual(oldFixture)

    const settingsSvc = new SettingsService()
    await settingsSvc.updateUserSettings({ effort: 'xhigh', effortLevel: 'xhigh', language: 'chinese' })
    expect(JSON.parse(await fs.readFile(managedPath, 'utf-8'))).toEqual({
      ...oldFixture,
      defaultEffort: 'xhigh',
      language: 'chinese',
    })

    // Clearing active provider keeps both the General backups and unknown fields.
    await new ProviderService().activateOfficial()
    expect(JSON.parse(await fs.readFile(managedPath, 'utf-8'))).toEqual({
      futureManagedField: { keep: true },
      defaultEffort: 'xhigh',
      language: 'chinese',
    })
  })

  test('migrates legacy effort and strips malformed General fields in cc-haha/settings.json with a backup', async () => {
    const ccHahaDir = path.join(tempDir, 'cc-haha')
    const managedPath = path.join(ccHahaDir, 'settings.json')
    await fs.mkdir(ccHahaDir, { recursive: true })
    const legacyManaged = {
      effort: 'xhigh',
      language: '   ',
      futureManagedField: { keep: true },
    }
    await fs.writeFile(managedPath, JSON.stringify(legacyManaged, null, 2) + '\n', 'utf-8')

    const report = await ensurePersistentStorageUpgraded()
    expect(report.failures).toEqual([])
    expect(report.migratedEntries).toContain('cc-haha/settings.json')
    expect(JSON.parse(await fs.readFile(managedPath, 'utf-8'))).toEqual({
      defaultEffort: 'xhigh',
      futureManagedField: { keep: true },
    })

    const backups = (await listFiles(ccHahaDir)).filter((name) =>
      name.startsWith('settings.json.bak-before-migration-'),
    )
    expect(backups).toHaveLength(1)
    expect(JSON.parse(await fs.readFile(path.join(ccHahaDir, backups[0]!), 'utf-8'))).toEqual(legacyManaged)

    resetPersistentStorageMigrationsForTests()
    expect((await ensurePersistentStorageUpgraded()).migratedEntries).toEqual([])

    // Invalid defaultEffort values and non-object env fields are also cleaned up safely.
    await fs.writeFile(
      managedPath,
      JSON.stringify({ defaultEffort: 'turbo', env: 'not-an-object', futureManagedField: { keep: true } }, null, 2) + '\n',
      'utf-8',
    )
    resetPersistentStorageMigrationsForTests()
    const secondReport = await ensurePersistentStorageUpgraded()
    expect(secondReport.failures).toEqual([])
    expect(JSON.parse(await fs.readFile(managedPath, 'utf-8'))).toEqual({
      env: {},
      futureManagedField: { keep: true },
    })
  })

  test('upgrades legacy plaintext cc-haha/server-auth.json to hashed schema v1 with backup and preserves unknown fields', async () => {
    const ccHahaDir = path.join(tempDir, 'cc-haha')
    const authPath = path.join(ccHahaDir, 'server-auth.json')
    await fs.mkdir(ccHahaDir, { recursive: true })
    const legacyAuth = {
      tokens: [
        {
          id: 'tok-legacy',
          name: 'Early Ubuntu',
          token: 'cch_srv_legacy_plaintext_secret_987654321',
          futureTokenField: { keep: true },
        },
      ],
      futureRootField: { keep: true },
    }
    await fs.writeFile(authPath, JSON.stringify(legacyAuth, null, 2) + '\n', 'utf-8')

    const report = await ensurePersistentStorageUpgraded()
    expect(report.failures).toEqual([])
    expect(report.migratedEntries).toContain('cc-haha/server-auth.json')

    const rawAfter = await fs.readFile(authPath, 'utf-8')
    expect(rawAfter).not.toContain('cch_srv_legacy_plaintext_secret_987654321')
    const upgraded = JSON.parse(rawAfter)
    expect(upgraded.schemaVersion).toBe(1)
    expect(upgraded.futureRootField).toEqual({ keep: true })
    expect(upgraded.tokens).toHaveLength(1)
    expect(upgraded.tokens[0].id).toBe('tok-legacy')
    expect(upgraded.tokens[0].tokenHash).toMatch(/^[a-f0-9]{64}$/)
    expect(upgraded.tokens[0].futureTokenField).toEqual({ keep: true })
    expect(upgraded.tokens[0]).not.toHaveProperty('token')

    const backups = (await listFiles(ccHahaDir)).filter((name) =>
      name.startsWith('server-auth.json.bak-before-migration-'),
    )
    expect(backups).toHaveLength(1)
    expect(JSON.parse(await fs.readFile(path.join(ccHahaDir, backups[0]!), 'utf-8'))).toEqual(legacyAuth)

    resetPersistentStorageMigrationsForTests()
    expect((await ensurePersistentStorageUpgraded()).migratedEntries).toEqual([])
  })
})
