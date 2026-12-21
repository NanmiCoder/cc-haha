import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { clearOAuthTokenCache } from '../auth.js'
import { resetSettingsCache } from '../settings/settingsCache.js'
import { _setGlobalConfigCacheForTesting, saveGlobalConfig } from '../config.js'
import { getModelOptions } from './modelOptions.js'

const envKeys = [
  'HOME',
  'CLAUDE_CONFIG_DIR',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'CC_HAHA_OPENAI_OAUTH_PROVIDER',
  'OPENAI_CODEX_OAUTH_FILE',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
] as const

let savedEnv: (string | undefined)[]
let temporaryHome: string

beforeEach(() => {
  savedEnv = envKeys.map(key => process.env[key])
  for (const key of envKeys) delete process.env[key]
  temporaryHome = mkdtempSync(join(tmpdir(), 'model-options-test-'))
  process.env.HOME = temporaryHome
  process.env.CLAUDE_CONFIG_DIR = join(temporaryHome, 'config')
  _setGlobalConfigCacheForTesting(null)
  resetSettingsCache()
  clearOAuthTokenCache()
})

afterEach(() => {
  _setGlobalConfigCacheForTesting(null)
  resetSettingsCache()
  clearOAuthTokenCache()
  rmSync(temporaryHome, { recursive: true, force: true })
  envKeys.forEach((key, index) => {
    const value = savedEnv[index]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  })
})

describe('getModelOptions with third-party Anthropic-compatible providers (e.g. Magpie)', () => {
  test('does not leak official additionalModelOptionsCache when Magpie is active', () => {
    process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:3425'
    process.env.ANTHROPIC_AUTH_TOKEN = 'magpie-cc-haha'
    process.env.ANTHROPIC_API_KEY = ''
    process.env.ANTHROPIC_MODEL = 'deepseek/pro'
    process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL = 'deepseek/pro'
    process.env.ANTHROPIC_DEFAULT_SONNET_MODEL = 'deepseek/pro'
    process.env.ANTHROPIC_DEFAULT_OPUS_MODEL = 'deepseek/pro'

    saveGlobalConfig(current => ({
      ...current,
      additionalModelOptionsCache: [
        { value: 'claude-official-cached', label: 'Cached Official', description: 'Official bootstrap cache' },
      ],
    }))

    const options = getModelOptions()
    const values = options.map(opt => opt.value)

    expect(values).not.toContain('claude-official-cached')
    expect(values).toContain('deepseek/pro')
  })
})
