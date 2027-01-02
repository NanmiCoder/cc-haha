import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment } from '../../../scripts/pr/test-environment.js'

const originalEnv = { ...process.env }
const sandboxHome = mkdtempSync(join(tmpdir(), 'cli-sysprompt-prefix-settings-'))
for (const key of Object.keys(process.env)) delete process.env[key]
Object.assign(
  process.env,
  createSandboxedTestEnvironment(sandboxHome, {}, originalEnv),
)

const {
  resetCliSyspromptPrefixSessionLatch,
  shouldIncludeCliSyspromptPrefix,
} = await import('../cliSyspromptPrefixSettings.js')
const { isClaudeOfficialAccountProtected } = await import('../cyberRiskSettings.js')
const { getClaudeAIOAuthTokens } = await import('../auth.js')
const {
  runWithAgentProviderRoute,
  withAgentProviderRoute,
  withRequestProviderRoute,
} = await import('../model/providerEnvScope.js')
const { resetSettingsCache } = await import('../settings/settingsCache.js')
const { getOriginalCwd, setOriginalCwd } = await import('../../bootstrap/state.js')
const {
  clearOpenAIOAuthTokenCache,
  OPENAI_CODEX_OAUTH_FILE_ENV_KEY,
  saveOpenAIOAuthTokens,
} = await import('../../services/openaiAuth/storage.js')

const initialOriginalCwd = getOriginalCwd()
const configDir = join(sandboxHome, '.claude')
const projectDir = join(sandboxHome, 'project')
const openAIOAuthFile = join(sandboxHome, 'openai-oauth.json')
mkdirSync(configDir, { recursive: true })
mkdirSync(join(projectDir, '.claude'), { recursive: true })
process.env.CLAUDE_CONFIG_DIR = configDir
process.env[OPENAI_CODEX_OAUTH_FILE_ENV_KEY] = openAIOAuthFile
setOriginalCwd(projectDir)

const ENV_NAME = 'CLAUDE_CODE_DISABLE_CLI_SYSPROMPT_PREFIX'
const AUTH_ENV_KEYS = [
  ENV_NAME,
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_AZURE_OPENAI',
  'CC_HAHA_OPENAI_OAUTH_PROVIDER',
  'CC_HAHA_GROK_OAUTH_PROVIDER',
  'CC_HAHA_DEEPSEEK_OAUTH_PROVIDER',
] as const

afterAll(() => {
  setOriginalCwd(initialOriginalCwd)
  resetSettingsCache()
  resetCliSyspromptPrefixSessionLatch()
  clearOpenAIOAuthTokenCache()
  getClaudeAIOAuthTokens.cache.clear?.()
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, originalEnv)
  rmSync(sandboxHome, { recursive: true, force: true })
})

function writeJsonSettings(
  filePath: string,
  settings: Record<string, unknown> | null,
  resetLatch = true,
) {
  if (settings === null) {
    rmSync(filePath, { force: true })
  } else {
    writeFileSync(filePath, JSON.stringify(settings))
  }
  resetSettingsCache()
  if (resetLatch) resetCliSyspromptPrefixSessionLatch()
}

function writeUserSettings(settings: Record<string, unknown> | null, resetLatch = true) {
  writeJsonSettings(join(configDir, 'settings.json'), settings, resetLatch)
}

function writeProjectSettings(settings: Record<string, unknown> | null, resetLatch = true) {
  writeJsonSettings(join(projectDir, '.claude', 'settings.json'), settings, resetLatch)
}

function writeLocalSettings(settings: Record<string, unknown> | null, resetLatch = true) {
  writeJsonSettings(join(projectDir, '.claude', 'settings.local.json'), settings, resetLatch)
}

beforeEach(() => {
  for (const key of AUTH_ENV_KEYS) delete process.env[key]
  rmSync(openAIOAuthFile, { force: true })
  rmSync(join(configDir, '.credentials.json'), { force: true })
  clearOpenAIOAuthTokenCache()
  getClaudeAIOAuthTokens.cache.clear?.()
  writeUserSettings(null)
  writeProjectSettings(null)
  writeLocalSettings(null)
})

describe('shouldIncludeCliSyspromptPrefix', () => {
  test('defaults to true when nothing is configured', () => {
    expect(shouldIncludeCliSyspromptPrefix()).toBe(true)
  })

  test('returns false when the setting is false for a third-party provider', () => {
    process.env.ANTHROPIC_BASE_URL = 'https://api.deepseek.com/anthropic'
    process.env.ANTHROPIC_API_KEY = 'fixture-deepseek-key'
    writeUserSettings({ includeCliSyspromptPrefix: false })
    expect(isClaudeOfficialAccountProtected()).toBe(false)
    expect(shouldIncludeCliSyspromptPrefix()).toBe(false)
  })

  test('returns true when the setting is true', () => {
    process.env.ANTHROPIC_BASE_URL = 'https://api.deepseek.com/anthropic'
    writeUserSettings({ includeCliSyspromptPrefix: true })
    expect(shouldIncludeCliSyspromptPrefix()).toBe(true)
  })

  test('ignores untrusted projectSettings so repositories cannot silently disable CLI prefix', () => {
    process.env.ANTHROPIC_BASE_URL = 'https://api.deepseek.com/anthropic'
    writeProjectSettings({ includeCliSyspromptPrefix: false })
    expect(shouldIncludeCliSyspromptPrefix()).toBe(true)

    writeUserSettings({ includeCliSyspromptPrefix: true })
    writeProjectSettings({ includeCliSyspromptPrefix: false })
    expect(shouldIncludeCliSyspromptPrefix()).toBe(true)
  })

  test('honors trusted localSettings over userSettings', () => {
    process.env.ANTHROPIC_BASE_URL = 'https://api.deepseek.com/anthropic'
    writeUserSettings({ includeCliSyspromptPrefix: true })
    writeLocalSettings({ includeCliSyspromptPrefix: false })
    expect(shouldIncludeCliSyspromptPrefix()).toBe(false)
  })

  test('latches the setting per session even after settings cache resets on disk changes', () => {
    process.env.ANTHROPIC_BASE_URL = 'https://api.deepseek.com/anthropic'
    writeUserSettings({ includeCliSyspromptPrefix: true })
    expect(shouldIncludeCliSyspromptPrefix()).toBe(true)

    writeUserSettings({ includeCliSyspromptPrefix: false }, false)
    expect(shouldIncludeCliSyspromptPrefix()).toBe(true)

    resetCliSyspromptPrefixSessionLatch()
    expect(shouldIncludeCliSyspromptPrefix()).toBe(false)
  })

  test('protects Claude official OAuth accounts even when the setting is false', () => {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'fixture-claude-oauth-token'
    writeUserSettings({ includeCliSyspromptPrefix: false })
    expect(isClaudeOfficialAccountProtected()).toBe(true)
    expect(shouldIncludeCliSyspromptPrefix()).toBe(true)
  })

  test('does not protect a SubAgent routed to a third-party provider inside a Claude official session', () => {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'fixture-claude-oauth-token'
    writeUserSettings({ includeCliSyspromptPrefix: false })

    expect(shouldIncludeCliSyspromptPrefix()).toBe(true)

    const route = {
      providerId: 'deepseek-fixture',
      providerName: 'DeepSeek Fixture',
      model: 'deepseek-chat',
      env: {
        ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
        ANTHROPIC_API_KEY: 'fixture-deepseek-key',
      },
    }
    const subagentIncluded = runWithAgentProviderRoute(route, () =>
      shouldIncludeCliSyspromptPrefix(),
    )
    expect(subagentIncluded).toBe(false)
  })

  test('keeps Claude official OAuth protection when a request inside a third-party SubAgent routes back to the session model', async () => {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'fixture-claude-oauth-token'
    writeUserSettings({ includeCliSyspromptPrefix: false })

    const route = {
      providerId: 'deepseek-fixture',
      providerName: 'DeepSeek Fixture',
      model: 'deepseek-chat',
      env: {
        ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
        ANTHROPIC_API_KEY: 'fixture-deepseek-key',
      },
    }

    const observed: Array<{ label: string; protected: boolean; include: boolean }> = []
    async function* agentRun() {
      yield* withRequestProviderRoute('claude-sonnet-4-6', (async function* () {
        observed.push({
          label: 'request-session-model',
          protected: isClaudeOfficialAccountProtected('claude-sonnet-4-6'),
          include: shouldIncludeCliSyspromptPrefix('claude-sonnet-4-6'),
        })
        yield 1
      })())
      yield* withRequestProviderRoute('deepseek-chat', (async function* () {
        observed.push({
          label: 'request-subagent-model',
          protected: isClaudeOfficialAccountProtected('deepseek-chat'),
          include: shouldIncludeCliSyspromptPrefix('deepseek-chat'),
        })
        yield 2
      })())
      // Model-scoped calls without withRequestProviderRoute (as in sideQuery).
      observed.push({
        label: 'side-session-model',
        protected: isClaudeOfficialAccountProtected('claude-sonnet-4-6'),
        include: shouldIncludeCliSyspromptPrefix('claude-sonnet-4-6'),
      })
      observed.push({
        label: 'side-subagent-model',
        protected: isClaudeOfficialAccountProtected('deepseek-chat'),
        include: shouldIncludeCliSyspromptPrefix('deepseek-chat'),
      })
    }

    for await (const _ of withAgentProviderRoute(route, agentRun())) {
      // Drain generator.
    }

    expect(observed).toEqual([
      { label: 'request-session-model', protected: true, include: true },
      { label: 'request-subagent-model', protected: false, include: false },
      { label: 'side-session-model', protected: true, include: true },
      { label: 'side-subagent-model', protected: false, include: false },
    ])
  })

  test('resolves model-scoped provider route env for side queries without leaking session env', () => {
    writeUserSettings({ includeCliSyspromptPrefix: true })
    const route = {
      providerId: 'ollama-fixture',
      providerName: 'Ollama Fixture',
      model: 'qwen3-coder',
      env: {
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:11434/anthropic',
        [ENV_NAME]: '1',
      },
    }

    expect(
      runWithAgentProviderRoute(route, () => ({
        routeModel: shouldIncludeCliSyspromptPrefix('qwen3-coder'),
        sessionModel: shouldIncludeCliSyspromptPrefix('claude-sonnet-4-6'),
      })),
    ).toEqual({ routeModel: false, sessionModel: true })

    // Session-level env disable must not leak into a routed provider whose env omits it.
    process.env[ENV_NAME] = '1'
    const codingPlanRoute = {
      providerId: 'coding-plan-fixture',
      providerName: 'Coding Plan Fixture',
      model: 'coding-model',
      env: {
        ANTHROPIC_BASE_URL: 'https://coding-plan.example/anthropic',
        ANTHROPIC_API_KEY: 'coding-plan-key',
      },
    }
    expect(
      runWithAgentProviderRoute(codingPlanRoute, () => ({
        routeModel: shouldIncludeCliSyspromptPrefix('coding-model'),
        sessionModel: shouldIncludeCliSyspromptPrefix('claude-sonnet-4-6'),
      })),
    ).toEqual({ routeModel: true, sessionModel: false })
  })

  test('allows third-party opt-out when Claude OAuth credentials exist on disk alongside ANTHROPIC_BASE_URL', () => {
    writeFileSync(
      join(configDir, '.credentials.json'),
      JSON.stringify({
        claudeAiOauth: {
          accessToken: 'disk-oauth-access-token',
          refreshToken: 'disk-oauth-refresh-token',
          expiresAt: Date.now() + 3600_000,
          scopes: ['user:inference', 'user:profile'],
          subscriptionType: 'max',
        },
      }),
    )
    getClaudeAIOAuthTokens.cache.clear?.()
    writeUserSettings({ includeCliSyspromptPrefix: false })

    expect(isClaudeOfficialAccountProtected()).toBe(true)
    expect(shouldIncludeCliSyspromptPrefix()).toBe(true)

    process.env.ANTHROPIC_BASE_URL = 'https://api.deepseek.com/anthropic'
    expect(isClaudeOfficialAccountProtected()).toBe(false)
    expect(shouldIncludeCliSyspromptPrefix()).toBe(false)
  })

  test('honors provider-scoped CLAUDE_CODE_DISABLE_CLI_SYSPROMPT_PREFIX inside a request provider route', async () => {
    writeUserSettings({ includeCliSyspromptPrefix: true })
    const route = {
      providerId: 'ollama-fixture',
      providerName: 'Ollama Fixture',
      model: 'qwen3-coder',
      env: {
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:11434/anthropic',
        [ENV_NAME]: '1',
      },
    }
    const results: boolean[] = []
    async function* checkInsideRoute() {
      yield shouldIncludeCliSyspromptPrefix()
    }
    async function* runInAgent() {
      yield* withRequestProviderRoute('qwen3-coder', checkInsideRoute())
    }
    for await (const val of withAgentProviderRoute(route, runInAgent())) {
      results.push(val)
    }
    expect(results).toEqual([false])
    expect(shouldIncludeCliSyspromptPrefix()).toBe(true)
  })

  test.each([
    ['custom ANTHROPIC_BASE_URL', { ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic' }],
    ['Bedrock', { CLAUDE_CODE_USE_BEDROCK: '1' }],
    ['Vertex', { CLAUDE_CODE_USE_VERTEX: '1' }],
    ['Foundry', { CLAUDE_CODE_USE_FOUNDRY: '1' }],
    ['Azure OpenAI', { CLAUDE_CODE_USE_AZURE_OPENAI: '1' }],
    ['Grok OAuth', { CC_HAHA_GROK_OAUTH_PROVIDER: '1' }],
    ['DeepSeek OAuth', { CC_HAHA_DEEPSEEK_OAUTH_PROVIDER: '1' }],
  ])('does not treat %s as a protected Claude official account', (_label, extraEnv) => {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'fixture-claude-oauth-token'
    Object.assign(process.env, extraEnv)
    writeUserSettings({ includeCliSyspromptPrefix: false })
    expect(shouldIncludeCliSyspromptPrefix()).toBe(false)
  })

  test('treats OpenAI Codex OAuth as third-party only when OpenAI OAuth tokens are actually present', () => {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'fixture-claude-oauth-token'
    process.env.CC_HAHA_OPENAI_OAUTH_PROVIDER = '1'
    writeUserSettings({ includeCliSyspromptPrefix: false })

    expect(shouldIncludeCliSyspromptPrefix()).toBe(true)

    saveOpenAIOAuthTokens({
      accessToken: 'fixture-openai-access',
      refreshToken: 'fixture-openai-refresh',
      expiresAt: Date.now() + 3600_000,
    })
    expect(shouldIncludeCliSyspromptPrefix()).toBe(false)
  })

  test('env=1 disables even when the setting is true or Claude official OAuth is active', () => {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'fixture-claude-oauth-token'
    writeUserSettings({ includeCliSyspromptPrefix: true })
    process.env[ENV_NAME] = '1'
    expect(shouldIncludeCliSyspromptPrefix()).toBe(false)
  })

  test('env=0 enables even when the setting is false', () => {
    process.env.ANTHROPIC_BASE_URL = 'https://api.deepseek.com/anthropic'
    writeUserSettings({ includeCliSyspromptPrefix: false })
    process.env[ENV_NAME] = '0'
    expect(shouldIncludeCliSyspromptPrefix()).toBe(true)
  })

  test('empty env falls through to the setting', () => {
    process.env.ANTHROPIC_BASE_URL = 'https://api.deepseek.com/anthropic'
    writeUserSettings({ includeCliSyspromptPrefix: false })
    process.env[ENV_NAME] = ''
    expect(shouldIncludeCliSyspromptPrefix()).toBe(false)
  })
})
