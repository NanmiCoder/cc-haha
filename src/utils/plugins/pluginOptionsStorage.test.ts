import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resetSettingsCache } from '../settings/settingsCache.js'
import { PluginManifestSchema } from './schemas.js'
import {
  clearPluginOptionsCache,
  deletePluginOptions,
  getPluginOptionSummary,
  listPluginSecretKeys,
  loadPluginOptions,
  savePluginOptions,
  type PluginOptionSchema,
} from './pluginOptionsStorage.js'
import { hasPluginSecretFile, readPluginSecrets } from './pluginSecretStore.js'

describe('pluginOptionsStorage vault integration & legacy migration', () => {
  let root: string
  let prevHome: string | undefined
  let prevConfigDir: string | undefined

  const schema: PluginOptionSchema = {
    baseUrl: {
      type: 'string',
      title: 'Base URL',
      description: 'Intranet host',
      required: true,
    },
    env: {
      type: 'string',
      title: 'Environment',
      description: 'Target deployment env',
      options: ['prod', 'staging', 'dev'],
    },
    apiToken: {
      type: 'string',
      title: 'API Token',
      description: 'Bearer token',
      sensitive: true,
      required: true,
    },
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'plugin-options-storage-'))
    prevHome = process.env.HOME
    prevConfigDir = process.env.CLAUDE_CONFIG_DIR
    process.env.HOME = root
    process.env.CLAUDE_CONFIG_DIR = root
    writeFileSync(join(root, 'settings.json'), JSON.stringify({}))
    resetSettingsCache()
    clearPluginOptionsCache()
  })

  afterEach(() => {
    clearPluginOptionsCache()
    resetSettingsCache()
    if (prevHome === undefined) delete process.env.HOME
    else process.env.HOME = prevHome
    if (prevConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = prevConfigDir
    rmSync(root, { recursive: true, force: true })
  })

  test('splits non-sensitive to settings.json and sensitive to per-plugin encrypted vault', () => {
    const pluginId = 'corp-erp@haha-custom'
    savePluginOptions(
      pluginId,
      { baseUrl: 'http://erp.internal', env: 'prod', apiToken: 'tok-live-999' },
      schema,
    )

    expect(hasPluginSecretFile(pluginId)).toBe(true)
    const rawSettings = readFileSync(join(root, 'settings.json'), 'utf8')
    expect(rawSettings).toContain('http://erp.internal')
    expect(rawSettings).not.toContain('tok-live-999')

    expect(loadPluginOptions(pluginId)).toEqual({
      baseUrl: 'http://erp.internal',
      env: 'prod',
      apiToken: 'tok-live-999',
    })

    // Summary must never leak secret values
    const summary = getPluginOptionSummary(pluginId, schema)
    expect(summary).toEqual({
      configuredFields: { baseUrl: 'http://erp.internal', env: 'prod' },
      configuredSecretKeys: ['apiToken'],
    })
    expect(JSON.stringify(summary)).not.toContain('tok-live-999')
    expect(listPluginSecretKeys(pluginId)).toEqual(['apiToken'])
  })

  test('reads legacy .credentials.json secrets and transparently migrates on write', () => {
    const pluginId = 'legacy-plugin@market'
    writeFileSync(
      join(root, '.credentials.json'),
      JSON.stringify({
        pluginSecrets: {
          [pluginId]: { apiToken: 'legacy-secret-value' },
          'other@market': { apiToken: 'keep-other' },
        },
      }),
      { mode: 0o600 },
    )

    // Backward-compatible read before migration
    expect(loadPluginOptions(pluginId)).toEqual({ apiToken: 'legacy-secret-value' })
    expect(hasPluginSecretFile(pluginId)).toBe(false)

    // Saving non-sensitive or new secret migrates legacy secret into vault and removes it from .credentials.json
    savePluginOptions(pluginId, { baseUrl: 'http://legacy.local' }, schema)

    expect(hasPluginSecretFile(pluginId)).toBe(true)
    expect(readPluginSecrets(pluginId)).toEqual({ apiToken: 'legacy-secret-value' })
    const remainingCreds = JSON.parse(readFileSync(join(root, '.credentials.json'), 'utf8'))
    expect(remainingCreds.pluginSecrets[pluginId]).toBeUndefined()
    expect(remainingCreds.pluginSecrets['other@market']).toEqual({ apiToken: 'keep-other' })

    // Delete removes both settings and encrypted vault file
    deletePluginOptions(pluginId)
    expect(hasPluginSecretFile(pluginId)).toBe(false)
    expect(loadPluginOptions(pluginId)).toEqual({})
  })

  test('PluginManifestSchema accepts userConfig enum options[] and placeholder', () => {
    const parsed = PluginManifestSchema().safeParse({
      name: 'corp-erp',
      version: '1.0.0',
      userConfig: {
        env: {
          type: 'string',
          title: 'Environment',
          description: 'Select deployment environment',
          options: ['prod', 'staging', 'dev'],
          placeholder: 'prod',
          default: 'prod',
        },
      },
    })
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.userConfig?.env?.options).toEqual(['prod', 'staging', 'dev'])
    }
  })
})
