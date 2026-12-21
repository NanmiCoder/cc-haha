import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  buildConversationCliSpawnOptions,
  ConversationService,
  DESKTOP_CLI_GRACEFUL_SHUTDOWN_TIMEOUT_MS,
} from '../services/conversationService.js'
import { diagnosticsService } from '../services/diagnosticsService.js'
import { hahaOAuthService } from '../services/hahaOAuthService.js'
import { hahaOpenAIOAuthService } from '../services/hahaOpenAIOAuthService.js'
import { hahaGrokOAuthService } from '../services/hahaGrokOAuthService.js'
import { ProviderService } from '../services/providerService.js'
import { sessionService } from '../services/sessionService.js'
import { updateTraceCaptureSettings, traceCaptureService } from '../services/traceCaptureService.js'
import { resetTerminalShellEnvironmentCacheForTests } from '../../utils/terminalShellEnvironment.js'
import { createSandboxedTestEnvironment } from '../../../scripts/pr/test-environment.js'
import { clearOpenAICodexModelCatalogCache } from '../../services/openaiAuth/modelCatalog.js'
import { clearGrokModelCatalogCache } from '../../services/grokAuth/modelCatalog.js'

describe('ConversationService', () => {
  let tmpDir: string
  let originalConfigDir: string | undefined
  let originalApiKey: string | undefined
  let originalAuthToken: string | undefined
  let originalBaseUrl: string | undefined
  let originalModel: string | undefined
  let originalEntrypoint: string | undefined
  let originalOAuthToken: string | undefined
  let originalProviderManagedByHost: string | undefined
  let originalLocalAccessToken: string | undefined
  let originalDiagnosticsFile: string | undefined
  let originalAttributionHeader: string | undefined
  let originalDisableExperimentalBetas: string | undefined
  let originalResumeInterruptedTurn: string | undefined
  let originalTraceApiCalls: string | undefined
  let originalTraceProviderId: string | undefined
  let originalTraceProviderName: string | undefined
  let originalTraceProviderFormat: string | undefined
  let originalHome: string | undefined
  let originalPath: string | undefined
  let originalShell: string | undefined
  let originalZdotdir: string | undefined
  let originalDisableTerminalShellEnv: string | undefined

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-haha-conversation-service-'))
    originalConfigDir = process.env.CLAUDE_CONFIG_DIR
    originalApiKey = process.env.ANTHROPIC_API_KEY
    originalAuthToken = process.env.ANTHROPIC_AUTH_TOKEN
    originalBaseUrl = process.env.ANTHROPIC_BASE_URL
    originalModel = process.env.ANTHROPIC_MODEL
    originalEntrypoint = process.env.CLAUDE_CODE_ENTRYPOINT
    originalOAuthToken = process.env.CLAUDE_CODE_OAUTH_TOKEN
    originalProviderManagedByHost = process.env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST
    originalLocalAccessToken = process.env.CC_HAHA_LOCAL_ACCESS_TOKEN
    originalDiagnosticsFile = process.env.CLAUDE_CODE_DIAGNOSTICS_FILE
    originalAttributionHeader = process.env.CLAUDE_CODE_ATTRIBUTION_HEADER
    originalDisableExperimentalBetas = process.env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS
    originalResumeInterruptedTurn = process.env.CLAUDE_CODE_RESUME_INTERRUPTED_TURN
    originalTraceApiCalls = process.env.CC_HAHA_TRACE_API_CALLS
    originalTraceProviderId = process.env.CC_HAHA_TRACE_PROVIDER_ID
    originalTraceProviderName = process.env.CC_HAHA_TRACE_PROVIDER_NAME
    originalTraceProviderFormat = process.env.CC_HAHA_TRACE_PROVIDER_FORMAT
    originalHome = process.env.HOME
    originalPath = process.env.PATH
    originalShell = process.env.SHELL
    originalZdotdir = process.env.ZDOTDIR
    originalDisableTerminalShellEnv = process.env.CC_HAHA_DISABLE_TERMINAL_SHELL_ENV

    process.env.CLAUDE_CONFIG_DIR = tmpDir
    process.env.ANTHROPIC_API_KEY = 'stale-parent-api-key'
    process.env.ANTHROPIC_AUTH_TOKEN = 'test-token'
    process.env.ANTHROPIC_BASE_URL = 'https://example.invalid/anthropic'
    process.env.ANTHROPIC_MODEL = 'test-model'
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'inherited-parent-oauth-token'
    // Clear inherited CLAUDE_CODE_ENTRYPOINT so tests can assert whether
    // buildChildEnv injects it or not without interference from the shell env.
    delete process.env.CLAUDE_CODE_ENTRYPOINT
    delete process.env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST
    delete process.env.CC_HAHA_LOCAL_ACCESS_TOKEN
    delete process.env.CLAUDE_CODE_DIAGNOSTICS_FILE
    delete process.env.CLAUDE_CODE_ATTRIBUTION_HEADER
    delete process.env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS
    delete process.env.CLAUDE_CODE_RESUME_INTERRUPTED_TURN
    delete process.env.CC_HAHA_TRACE_API_CALLS
    delete process.env.CC_HAHA_TRACE_PROVIDER_ID
    delete process.env.CC_HAHA_TRACE_PROVIDER_NAME
    delete process.env.CC_HAHA_TRACE_PROVIDER_FORMAT
    process.env.CC_HAHA_DISABLE_TERMINAL_SHELL_ENV = '1'
    resetTerminalShellEnvironmentCacheForTests()
    // Spawning an official-mode session looks the account up through the
    // profile endpoint; keep that off the network.
    hahaOAuthService.setFetchAccountUuidFn(async () => 'account-uuid-from-profile')
  })

  afterEach(async () => {
    hahaOAuthService.setFetchAccountUuidFn()
    if (originalConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = originalConfigDir

    if (originalApiKey === undefined) delete process.env.ANTHROPIC_API_KEY
    else process.env.ANTHROPIC_API_KEY = originalApiKey

    if (originalAuthToken === undefined) delete process.env.ANTHROPIC_AUTH_TOKEN
    else process.env.ANTHROPIC_AUTH_TOKEN = originalAuthToken

    if (originalBaseUrl === undefined) delete process.env.ANTHROPIC_BASE_URL
    else process.env.ANTHROPIC_BASE_URL = originalBaseUrl

    if (originalModel === undefined) delete process.env.ANTHROPIC_MODEL
    else process.env.ANTHROPIC_MODEL = originalModel

    if (originalEntrypoint === undefined) delete process.env.CLAUDE_CODE_ENTRYPOINT
    else process.env.CLAUDE_CODE_ENTRYPOINT = originalEntrypoint

    if (originalOAuthToken === undefined) delete process.env.CLAUDE_CODE_OAUTH_TOKEN
    else process.env.CLAUDE_CODE_OAUTH_TOKEN = originalOAuthToken

    if (originalProviderManagedByHost === undefined) delete process.env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST
    else process.env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST = originalProviderManagedByHost

    if (originalLocalAccessToken === undefined) delete process.env.CC_HAHA_LOCAL_ACCESS_TOKEN
    else process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = originalLocalAccessToken

    if (originalDiagnosticsFile === undefined) delete process.env.CLAUDE_CODE_DIAGNOSTICS_FILE
    else process.env.CLAUDE_CODE_DIAGNOSTICS_FILE = originalDiagnosticsFile

    if (originalAttributionHeader === undefined) delete process.env.CLAUDE_CODE_ATTRIBUTION_HEADER
    else process.env.CLAUDE_CODE_ATTRIBUTION_HEADER = originalAttributionHeader

    if (originalDisableExperimentalBetas === undefined) delete process.env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS
    else process.env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS = originalDisableExperimentalBetas

    if (originalResumeInterruptedTurn === undefined) delete process.env.CLAUDE_CODE_RESUME_INTERRUPTED_TURN
    else process.env.CLAUDE_CODE_RESUME_INTERRUPTED_TURN = originalResumeInterruptedTurn

    if (originalTraceApiCalls === undefined) delete process.env.CC_HAHA_TRACE_API_CALLS
    else process.env.CC_HAHA_TRACE_API_CALLS = originalTraceApiCalls

    if (originalTraceProviderId === undefined) delete process.env.CC_HAHA_TRACE_PROVIDER_ID
    else process.env.CC_HAHA_TRACE_PROVIDER_ID = originalTraceProviderId

    if (originalTraceProviderName === undefined) delete process.env.CC_HAHA_TRACE_PROVIDER_NAME
    else process.env.CC_HAHA_TRACE_PROVIDER_NAME = originalTraceProviderName

    if (originalTraceProviderFormat === undefined) delete process.env.CC_HAHA_TRACE_PROVIDER_FORMAT
    else process.env.CC_HAHA_TRACE_PROVIDER_FORMAT = originalTraceProviderFormat

    if (originalHome === undefined) delete process.env.HOME
    else process.env.HOME = originalHome

    if (originalPath === undefined) delete process.env.PATH
    else process.env.PATH = originalPath

    if (originalShell === undefined) delete process.env.SHELL
    else process.env.SHELL = originalShell

    if (originalZdotdir === undefined) delete process.env.ZDOTDIR
    else process.env.ZDOTDIR = originalZdotdir

    if (originalDisableTerminalShellEnv === undefined) delete process.env.CC_HAHA_DISABLE_TERMINAL_SHELL_ENV
    else process.env.CC_HAHA_DISABLE_TERMINAL_SHELL_ENV = originalDisableTerminalShellEnv

    resetTerminalShellEnvironmentCacheForTests()
    await fs.rm(tmpDir, { recursive: true, force: true })
  })

  async function writeFakeZsh(filePath: string) {
    await fs.writeFile(
      filePath,
      [
        '#!/bin/sh',
        'command=',
        'while [ "$#" -gt 0 ]; do',
        '  if [ "$1" = "-c" ]; then',
        '    shift',
        '    command="$1"',
        '    break',
        '  fi',
        '  shift',
        'done',
        'if [ -f "$HOME/.zshrc" ]; then',
        '  . "$HOME/.zshrc" </dev/null >/dev/null 2>/dev/null || true',
        'fi',
        'exec /bin/sh -c "$command"',
        '',
      ].join('\n'),
      { mode: 0o755 },
    )
  }

  function installNetworkTestSession(
    service: any,
    sessionId: string,
    sent: string[],
    networkDerivedFirstTokenTimeout = true,
    networkDerivedStreamMaxDuration = true,
    networkDerivedToolInputDuration = true,
  ) {
    const session = {
      outputCallbacks: [],
      networkRoutingFingerprint: '',
      networkDerivedFirstTokenTimeout,
      networkDerivedStreamMaxDuration,
      networkDerivedToolInputDuration,
      sdkSocket: {
        send(line: string) {
          sent.push(line)
        },
      },
      pendingOutbound: [],
      usesOfficialOAuth: false,
      officialOAuthToken: null,
      pendingPermissionRequests: new Map(),
    }
    service.sessions.set(sessionId, session)
    return session
  }

  test('keeps inherited provider env when no desktop provider config exists', async () => {
    const service = new ConversationService() as any
    const env = (await service.buildChildEnv('D:\\workspace\\code\\myself_code\\cc-haha')) as Record<string, string>

    expect(env.ANTHROPIC_AUTH_TOKEN).toBe('test-token')
    expect(env.ANTHROPIC_BASE_URL).toBe('https://example.invalid/anthropic')
    expect(env.ANTHROPIC_MODEL).toBe('test-model')
    expect(env.CLAUDE_CODE_ATTRIBUTION_HEADER).toBe('0')
    expect(env.CLAUDE_CODE_DIAGNOSTICS_FILE).toBe(path.join(tmpDir, 'cc-haha', 'diagnostics', 'cli-diagnostics.jsonl'))
    expect(env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE).toBe(
      `${path.join(tmpDir, 'projects', 'D--workspace-code-myself-code-cc-haha', 'memory')}${path.sep}`,
    )
    const diagnosticsDirectory = await fs.stat(path.dirname(env.CLAUDE_CODE_DIAGNOSTICS_FILE))
    expect(diagnosticsDirectory).toBeTruthy()
    if (process.platform !== 'win32') {
      expect(diagnosticsDirectory.mode & 0o777).toBe(0o700)
    }
  })

  test('omits CLI diagnostics when its managed directory resolves through a symlink', async () => {
    if (process.platform === 'win32') return
    const unrelatedDir = path.join(tmpDir, 'unrelated-cli-diagnostics')
    const unrelatedDiagnosticsDir = path.join(unrelatedDir, 'diagnostics')
    await fs.mkdir(unrelatedDiagnosticsDir, { recursive: true, mode: 0o755 })
    await fs.mkdir(path.join(tmpDir, 'cc-haha'), { recursive: true })
    await fs.rm(path.join(tmpDir, 'cc-haha'), { recursive: true, force: true })
    await fs.symlink(unrelatedDir, path.join(tmpDir, 'cc-haha'), 'dir')

    const service = new ConversationService() as any
    const env = (await service.buildChildEnv('/tmp')) as Record<string, string>

    expect(env.CLAUDE_CODE_DIAGNOSTICS_FILE).toBeUndefined()
    expect((await fs.stat(unrelatedDiagnosticsDir)).mode & 0o777).toBe(0o755)
    await expect(fs.stat(path.join(unrelatedDiagnosticsDir, 'cli-diagnostics.jsonl'))).rejects.toThrow()
  })

  test('buildChildEnv injects stream watchdog + overall max-duration so a trickling provider stream cannot hang the desktop forever (#766)', async () => {
    const prev = process.env.CLAUDE_STREAM_MAX_DURATION_MS
    const previousToolInputDuration = process.env.CLAUDE_STREAM_TOOL_INPUT_MAX_DURATION_MS
    delete process.env.CLAUDE_STREAM_MAX_DURATION_MS
    delete process.env.CLAUDE_STREAM_TOOL_INPUT_MAX_DURATION_MS
    try {
      const service = new ConversationService() as any
      const env = (await service.buildChildEnv('/tmp')) as Record<string, string>

      // Idle watchdog frees a fully-silent stream after 240s...
      expect(env.CLAUDE_ENABLE_STREAM_WATCHDOG).toBe('1')
      expect(env.CLAUDE_STREAM_IDLE_TIMEOUT_MS).toBe('240000')
      // ...but the idle timer is reset by EVERY SSE event, so an upstream that
      // trickles content deltas (a large tool_use input_json_delta) just under
      // 240s apart keeps it alive forever. The overall-duration cap is NOT reset
      // by chunks and is what actually frees that case (#766).
      expect(env.CLAUDE_STREAM_MAX_DURATION_MS).toBe('1800000')
      // Tool JSON has its own inactivity budget. Progress resets it, while the
      // overall response cap still bounds a stream that trickles forever. It
      // follows the request timeout (default 30 min), not a fixed 120s: a long
      // file `content` string is silent until it is complete (#1536).
      expect(env.CLAUDE_STREAM_TOOL_INPUT_MAX_DURATION_MS).toBe('1800000')
      // Non-streaming fallback stays off — its retry loop also hangs the UI (#766).
      expect(env.CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK).toBe('1')
    } finally {
      if (prev === undefined) delete process.env.CLAUDE_STREAM_MAX_DURATION_MS
      else process.env.CLAUDE_STREAM_MAX_DURATION_MS = prev
      if (previousToolInputDuration === undefined) {
        delete process.env.CLAUDE_STREAM_TOOL_INPUT_MAX_DURATION_MS
      } else {
        process.env.CLAUDE_STREAM_TOOL_INPUT_MAX_DURATION_MS = previousToolInputDuration
      }
    }
  })

  test('buildChildEnv flushes desktop transcripts before the SDK reports turn completion (#1033)', async () => {
    const previous = process.env.CLAUDE_CODE_EAGER_FLUSH
    delete process.env.CLAUDE_CODE_EAGER_FLUSH
    resetTerminalShellEnvironmentCacheForTests()
    try {
      const service = new ConversationService() as any
      const sdkEnv = (await service.buildChildEnv(
        '/tmp',
        'ws://127.0.0.1:3456/sdk/session?token=test',
      )) as Record<string, string>
      const nonSdkEnv = (await service.buildChildEnv('/tmp')) as Record<string, string>

      expect(sdkEnv.CLAUDE_CODE_EAGER_FLUSH).toBe('1')
      expect(sdkEnv.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS).toBe('1')
      expect(nonSdkEnv.CLAUDE_CODE_EAGER_FLUSH).toBeUndefined()
      expect(nonSdkEnv.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS).toBeUndefined()

      process.env.CLAUDE_CODE_EAGER_FLUSH = '0'
      resetTerminalShellEnvironmentCacheForTests()
      const explicitEnv = (await service.buildChildEnv(
        '/tmp',
        'ws://127.0.0.1:3456/sdk/session?token=test',
      )) as Record<string, string>
      expect(explicitEnv.CLAUDE_CODE_EAGER_FLUSH).toBe('0')
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_CODE_EAGER_FLUSH
      else process.env.CLAUDE_CODE_EAGER_FLUSH = previous
      resetTerminalShellEnvironmentCacheForTests()
    }
  })

  test('buildChildEnv lets caller env override the stream max-duration cap (#766)', async () => {
    const prev = process.env.CLAUDE_STREAM_MAX_DURATION_MS
    process.env.CLAUDE_STREAM_MAX_DURATION_MS = '120000'
    try {
      const service = new ConversationService() as any
      const env = (await service.buildChildEnv('/tmp')) as Record<string, string>
      expect(env.CLAUDE_STREAM_MAX_DURATION_MS).toBe('120000')
    } finally {
      if (prev === undefined) delete process.env.CLAUDE_STREAM_MAX_DURATION_MS
      else process.env.CLAUDE_STREAM_MAX_DURATION_MS = prev
    }
  })

  test('builds hidden CLI spawn options for desktop session subprocesses', () => {
    const env = { CLAUDECODE: '1' }

    expect(buildConversationCliSpawnOptions('/workspace/project', env)).toEqual({
      cwd: '/workspace/project',
      env,
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      windowsHide: true,
    })
  })

  test('buildChildEnv pins desktop memory to the current sanitized project directory', async () => {
    const service = new ConversationService() as any
    const workDir = path.join(tmpDir, 'workspace', 'myself_code', 'claude-code-haha')
    await fs.mkdir(workDir, { recursive: true })

    const env = (await service.buildChildEnv(workDir)) as Record<string, string>

    expect(env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE).toBe(
      `${path.join(tmpDir, 'projects', sanitizeMemoryPath(workDir), 'memory')}${path.sep}`,
    )
    expect(env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE).toContain('myself-code')
    expect(env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE).not.toContain('myself_code')
  })

  test.skipIf(process.platform === 'win32')(
    'buildChildEnv inherits exported terminal shell variables for desktop CLI sessions',
    async () => {
      const shellPath = path.join(tmpDir, 'zsh')
      const nodeBin = path.join(tmpDir, 'node-bin')
      const nvmDir = path.join(tmpDir, '.nvm')
      await fs.mkdir(nodeBin, { recursive: true })
      await fs.mkdir(nvmDir, { recursive: true })
      await writeFakeZsh(shellPath)
      await fs.writeFile(
        path.join(tmpDir, '.zshrc'),
        [
          `export NVM_DIR="${nvmDir}"`,
          `export PATH="${nodeBin}:$PATH"`,
          '',
        ].join('\n'),
      )

      delete process.env.CC_HAHA_DISABLE_TERMINAL_SHELL_ENV
      process.env.HOME = tmpDir
      process.env.SHELL = shellPath
      process.env.PATH = '/usr/bin:/bin'
      delete process.env.ZDOTDIR
      resetTerminalShellEnvironmentCacheForTests()

      const service = new ConversationService() as any
      const env = (await service.buildChildEnv(tmpDir)) as Record<string, string>

      expect(env.NVM_DIR).toBe(nvmDir)
      expect(env.PATH.split(path.delimiter)[0]).toBe(nodeBin)
      expect(env.PATH.split(path.delimiter)).toContain('/usr/bin')
    },
  )

  test('strips inherited provider env when desktop provider config exists', async () => {
    const ccHahaDir = path.join(tmpDir, 'cc-haha')
    await fs.mkdir(ccHahaDir, { recursive: true })
    await fs.writeFile(
      path.join(ccHahaDir, 'providers.json'),
      JSON.stringify({ activeId: null, providers: [] }),
      'utf-8',
    )

    const service = new ConversationService() as any
    const env = (await service.buildChildEnv('D:\\workspace\\code\\myself_code\\cc-haha')) as Record<string, string>

    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
    expect(env.ANTHROPIC_BASE_URL).toBeUndefined()
    expect(env.ANTHROPIC_MODEL).toBeUndefined()
  })

  for (const entrypoint of ['sdk-cli', 'claude-desktop']) {
    for (const { settingsFile, setting, preference } of [
      { settingsFile: 'settings.json', setting: undefined, preference: undefined },
      { settingsFile: 'settings.json', setting: '0', preference: undefined },
      { settingsFile: 'cc-haha/settings.json', setting: 'false', preference: undefined },
      { settingsFile: 'cc-haha/settings.json', setting: 'false', preference: true },
      { settingsFile: 'settings.json', setting: '1', preference: false },
    ]) {
      test(`desktop team tools survive child startup (${entrypoint}, ${settingsFile}=${setting ?? 'unset'}, preference=${preference ?? 'unset'})`, async () => {
        if (setting !== undefined) {
          const legacyPath = path.join(tmpDir, settingsFile)
          await fs.mkdir(path.dirname(legacyPath), { recursive: true })
          await fs.writeFile(legacyPath, JSON.stringify({
            env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: setting },
          }))
        }
        if (preference !== undefined) {
          await fs.writeFile(path.join(tmpDir, 'settings.json'), JSON.stringify({
            agentTeamsEnabled: preference,
            env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: setting },
          }))
        }
        const service = new ConversationService() as any
        service.shouldMarkManagedOAuth = () => entrypoint === 'claude-desktop'
        service.buildOfficialOAuthEnv = async () => ({ CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' })
        const childEnv = await service.buildChildEnv(tmpDir, 'ws://127.0.0.1:3456/sdk/test')
        const probeHome = path.join(tmpDir, 'team-probe')
        const probeEnv = createSandboxedTestEnvironment(probeHome, {
          CLAUDE_CODE_ENTRYPOINT: childEnv.CLAUDE_CODE_ENTRYPOINT ?? 'sdk-cli',
          ANTHROPIC_API_KEY: 'fake-team-probe-key',
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          DISABLE_TELEMETRY: '1',
        })
        // Pass the host's real team defaults across a fresh process boundary,
        // without inheriting provider credentials or any user configuration.
        for (const key of ['CC_HAHA_AGENT_TEAMS_DEFAULT', 'CC_HAHA_AGENT_TEAMS_ENABLED', 'CLAUDE_CODE_ENABLE_TASKS']) {
          if (childEnv[key] !== undefined) probeEnv[key] = childEnv[key]
        }
        if (setting !== undefined) {
          const settingsPath = path.join(probeEnv.CLAUDE_CONFIG_DIR!, settingsFile)
          await fs.mkdir(path.dirname(settingsPath), { recursive: true })
          await fs.writeFile(settingsPath, JSON.stringify({
            env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: setting },
          }))
        }
        const repoRoot = path.resolve(import.meta.dir, '../../..')
        const probe = Bun.spawn([process.execPath, '--no-env-file', '--preload', path.join(repoRoot, 'preload.ts'), '-e', `
          const { applySafeConfigEnvironmentVariables, applyConfigEnvironmentVariables } = await import(${JSON.stringify(path.join(repoRoot, 'src/utils/managedEnv.ts'))})
          applySafeConfigEnvironmentVariables()
          applyConfigEnvironmentVariables()
          const { getAllBaseTools } = await import(${JSON.stringify(path.join(repoRoot, 'src/tools.ts'))})
          const { default: teamCommand } = await import(${JSON.stringify(path.join(repoRoot, 'src/commands/team.ts'))})
          const names = getAllBaseTools().filter(tool => tool.isEnabled()).map(tool => tool.name)
          console.log('TEAM_PROBE:' + JSON.stringify({
            tools: names.filter(name => ['TeamCreate', 'TeamDelete', 'SendMessage', 'TaskCreate'].includes(name)),
            command: teamCommand.isEnabled(),
          }))
        `], { cwd: probeHome, env: probeEnv, stdout: 'pipe', stderr: 'pipe' })
        const [stdout, stderr, code] = await Promise.all([
          new Response(probe.stdout).text(),
          new Response(probe.stderr).text(),
          probe.exited,
        ])
        expect({ code, stderr }).toEqual({ code: 0, stderr: '' })
        const report = JSON.parse(stdout.split('\n').find(line => line.startsWith('TEAM_PROBE:'))!.slice('TEAM_PROBE:'.length))
        expect(report.tools).toContain('TaskCreate')
        const expected = preference ?? (setting === undefined)
        expect(report.command).toBe(expected)
        for (const name of ['TeamCreate', 'TeamDelete', 'SendMessage']) {
          expect(report.tools.includes(name)).toBe(expected)
        }
      })
    }
  }

  test('buildChildEnv injects General network timeout and manual proxy for CLI requests', async () => {
    await fs.writeFile(
      path.join(tmpDir, 'settings.json'),
      JSON.stringify({
        network: {
          aiRequestTimeoutMs: 180_000,
          proxy: {
            mode: 'manual',
            url: ' http://127.0.0.1:7890 ',
          },
        },
      }),
      'utf-8',
    )

    const service = new ConversationService() as any
    const env = (await service.buildChildEnv('/tmp')) as Record<string, string>

    expect(env.API_TIMEOUT_MS).toBe('180000')
    expect(env.HTTP_PROXY).toBe('http://127.0.0.1:7890')
    expect(env.HTTPS_PROXY).toBe('http://127.0.0.1:7890')
    expect(env.ALL_PROXY).toBe('http://127.0.0.1:7890')
    expect(env.all_proxy).toBe('http://127.0.0.1:7890')
    expect(env.NO_PROXY).toContain('127.0.0.1')
    expect(env.no_proxy).toContain('localhost')
  })

  test('buildChildEnv routes system mode through the host-managed dynamic bridge', async () => {
    const originalBridgeUrl = process.env.CC_HAHA_SYSTEM_PROXY_URL
    process.env.CC_HAHA_SYSTEM_PROXY_URL = 'http://127.0.0.1:17890'
    await fs.writeFile(
      path.join(tmpDir, 'settings.json'),
      JSON.stringify({
        network: {
          proxy: { mode: 'system', url: '' },
        },
      }),
      'utf-8',
    )

    try {
      const service = new ConversationService() as any
      const env = (await service.buildChildEnv('/tmp')) as Record<string, string>

      expect(env.HTTP_PROXY).toBe('http://127.0.0.1:17890')
      expect(env.HTTPS_PROXY).toBe('http://127.0.0.1:17890')
      expect(env.ALL_PROXY).toBe('http://127.0.0.1:17890')
      expect(env.all_proxy).toBe('http://127.0.0.1:17890')
    } finally {
      if (originalBridgeUrl === undefined) delete process.env.CC_HAHA_SYSTEM_PROXY_URL
      else process.env.CC_HAHA_SYSTEM_PROXY_URL = originalBridgeUrl
    }
  })

  test('buildChildEnv ties the first-token watchdog to the user request timeout so slow prefill is not killed early (#826)', async () => {
    const prev = process.env.CLAUDE_STREAM_FIRST_TOKEN_TIMEOUT_MS
    delete process.env.CLAUDE_STREAM_FIRST_TOKEN_TIMEOUT_MS
    await fs.writeFile(
      path.join(tmpDir, 'settings.json'),
      JSON.stringify({ network: { aiRequestTimeoutMs: 600_000 } }),
      'utf-8',
    )
    try {
      const service = new ConversationService() as any
      const env = (await service.buildChildEnv('/tmp')) as Record<string, string>

      // The user's "请求超时" must reach the first-token watchdog, not only the
      // SDK client timeout (which on a stream is cleared the moment response
      // headers arrive). Otherwise a local/3P model that needs minutes to emit
      // its first token gets killed by the 240s idle watchdog no matter how high
      // the configured timeout is (#826).
      expect(env.CLAUDE_STREAM_FIRST_TOKEN_TIMEOUT_MS).toBe('600000')
      expect(env.CLAUDE_STREAM_FIRST_TOKEN_TIMEOUT_MS).toBe(env.API_TIMEOUT_MS)
    } finally {
      if (prev === undefined) delete process.env.CLAUDE_STREAM_FIRST_TOKEN_TIMEOUT_MS
      else process.env.CLAUDE_STREAM_FIRST_TOKEN_TIMEOUT_MS = prev
    }
  })

  test.each([1_800_000, 14_400_000, 21_600_000])('buildChildEnv raises all request budgets for a long local-model response (%i ms, #1307)', async timeoutMs => {
    const prev = process.env.CLAUDE_STREAM_MAX_DURATION_MS
    delete process.env.CLAUDE_STREAM_MAX_DURATION_MS
    await fs.writeFile(
      path.join(tmpDir, 'settings.json'),
      JSON.stringify({ network: { aiRequestTimeoutMs: timeoutMs } }),
      'utf-8',
    )
    try {
      const service = new ConversationService() as any
      const env = (await service.buildChildEnv('/tmp')) as Record<string, string>

      // The overall cap is NOT reset by incoming chunks, so a local model that
      // keeps streaming thinking_delta events past it is killed mid-response.
      // Raising "请求超时" must therefore extend the cap too — otherwise the
      // user's timeout setting is silently capped at 600s (#1307).
      expect(env.API_TIMEOUT_MS).toBe(String(timeoutMs))
      expect(env.CLAUDE_STREAM_FIRST_TOKEN_TIMEOUT_MS).toBe(String(timeoutMs))
      expect(env.CLAUDE_STREAM_MAX_DURATION_MS).toBe(String(timeoutMs))
      // A silent tool-argument gap is legitimate generation time too (#1536).
      expect(env.CLAUDE_STREAM_TOOL_INPUT_MAX_DURATION_MS).toBe(String(timeoutMs))
    } finally {
      if (prev === undefined) delete process.env.CLAUDE_STREAM_MAX_DURATION_MS
      else process.env.CLAUDE_STREAM_MAX_DURATION_MS = prev
    }
  })

  test('buildChildEnv keeps the 120s tool-input floor for a short request timeout and lets caller env override (#1536)', async () => {
    const prev = process.env.CLAUDE_STREAM_TOOL_INPUT_MAX_DURATION_MS
    delete process.env.CLAUDE_STREAM_TOOL_INPUT_MAX_DURATION_MS
    await fs.writeFile(
      path.join(tmpDir, 'settings.json'),
      JSON.stringify({ network: { aiRequestTimeoutMs: 30_000 } }),
      'utf-8',
    )
    try {
      const service = new ConversationService() as any
      const env = (await service.buildChildEnv('/tmp')) as Record<string, string>
      expect(env.CLAUDE_STREAM_TOOL_INPUT_MAX_DURATION_MS).toBe('120000')
    } finally {
      if (prev === undefined) delete process.env.CLAUDE_STREAM_TOOL_INPUT_MAX_DURATION_MS
      else process.env.CLAUDE_STREAM_TOOL_INPUT_MAX_DURATION_MS = prev
    }
  })

  test('buildChildEnv keeps the overall stream cap floor for a short request timeout (#766)', async () => {
    const prev = process.env.CLAUDE_STREAM_MAX_DURATION_MS
    delete process.env.CLAUDE_STREAM_MAX_DURATION_MS
    await fs.writeFile(
      path.join(tmpDir, 'settings.json'),
      JSON.stringify({ network: { aiRequestTimeoutMs: 30_000 } }),
      'utf-8',
    )
    try {
      const service = new ConversationService() as any
      const env = (await service.buildChildEnv('/tmp')) as Record<string, string>

      // Shrinking the cap for a short first-byte budget would re-open #766:
      // a stream that trickles content deltas just under the idle window must
      // still be freed after a fixed overall duration.
      expect(env.CLAUDE_STREAM_MAX_DURATION_MS).toBe('600000')
    } finally {
      if (prev === undefined) delete process.env.CLAUDE_STREAM_MAX_DURATION_MS
      else process.env.CLAUDE_STREAM_MAX_DURATION_MS = prev
    }
  })

  test('buildChildEnv lets caller env override the first-token watchdog (#826)', async () => {
    const prev = process.env.CLAUDE_STREAM_FIRST_TOKEN_TIMEOUT_MS
    process.env.CLAUDE_STREAM_FIRST_TOKEN_TIMEOUT_MS = '900000'
    try {
      const service = new ConversationService() as any
      const env = (await service.buildChildEnv('/tmp')) as Record<string, string>
      expect(env.CLAUDE_STREAM_FIRST_TOKEN_TIMEOUT_MS).toBe('900000')
    } finally {
      if (prev === undefined) delete process.env.CLAUDE_STREAM_FIRST_TOKEN_TIMEOUT_MS
      else process.env.CLAUDE_STREAM_FIRST_TOKEN_TIMEOUT_MS = prev
    }
  })

  test('buildChildEnv injects CLAUDE_CODE_OAUTH_TOKEN when official mode + haha oauth token exists', async () => {
    const ccHahaDir = path.join(tmpDir, 'cc-haha')
    await fs.mkdir(ccHahaDir, { recursive: true })
    await fs.writeFile(
      path.join(ccHahaDir, 'settings.json'),
      JSON.stringify({ env: {} }),
      'utf-8',
    )

    const { hahaOAuthService } = await import('../services/hahaOAuthService.js')
    await hahaOAuthService.saveTokens({
      accessToken: 'haha-fresh-token',
      refreshToken: 'haha-refresh-xxx',
      expiresAt: Date.now() + 30 * 60_000,
      scopes: ['user:inference', 'user:profile'],
      subscriptionType: 'max',
    })

    const service = new ConversationService() as any
    const env = (await service.buildChildEnv('/tmp')) as Record<string, string>

    expect(env.CLAUDE_CODE_ENTRYPOINT).toBe('claude-desktop')
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe('haha-fresh-token')
    // The CLI cannot read the account off an env-injected token, so the host
    // hands it over for metadata.user_id.
    expect(env.CLAUDE_CODE_ACCOUNT_UUID).toBe('account-uuid-from-profile')
  })

  test('buildChildEnv does not inherit another account uuid from the parent env', async () => {
    const originalAccountUuid = process.env.CLAUDE_CODE_ACCOUNT_UUID
    process.env.CLAUDE_CODE_ACCOUNT_UUID = 'inherited-parent-account'
    try {
      const ccHahaDir = path.join(tmpDir, 'cc-haha')
      await fs.mkdir(ccHahaDir, { recursive: true })
      await fs.writeFile(
        path.join(ccHahaDir, 'settings.json'),
        JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: 'custom-provider-token' } }),
        'utf-8',
      )

      const service = new ConversationService() as any
      const env = (await service.buildChildEnv('/tmp')) as Record<string, string>

      expect(env.CLAUDE_CODE_ACCOUNT_UUID).toBeUndefined()
    } finally {
      if (originalAccountUuid === undefined) delete process.env.CLAUDE_CODE_ACCOUNT_UUID
      else process.env.CLAUDE_CODE_ACCOUNT_UUID = originalAccountUuid
    }
  })

  test('sendMessage updates a running official OAuth CLI token before the user turn', async () => {
    const { hahaOAuthService } = await import('../services/hahaOAuthService.js')
    await hahaOAuthService.saveTokens({
      accessToken: 'fresh-after-wake-token',
      refreshToken: 'refresh-xxx',
      expiresAt: Date.now() + 30 * 60_000,
      scopes: ['user:inference'],
      subscriptionType: 'max',
    })

    const service = new ConversationService() as any
    const sent: string[] = []
    service.sessions.set('sleep-wake-session', {
      proc: {},
      outputCallbacks: [],
      workDir: tmpDir,
      permissionMode: 'default',
      sdkToken: 'sdk-token',
      sdkSocket: {
        send(line: string) {
          sent.push(line)
        },
      },
      pendingOutbound: [],
      startupPending: false,
      startupExitCode: null,
      stdoutLines: [],
      stderrLines: [],
      outputDrain: Promise.resolve(),
      sdkMessages: [],
      initMessage: null,
      pendingPermissionRequests: new Map(),
      usesOfficialOAuth: true,
      officialOAuthToken: 'stale-before-sleep-token',
    })

    const ok = await service.sendMessage('sleep-wake-session', 'hello after wake')

    expect(ok).toBe(true)
    expect(sent).toHaveLength(2)
    expect(JSON.parse(sent[0]!).type).toBe('update_environment_variables')
    expect(JSON.parse(sent[0]!).variables.CLAUDE_CODE_OAUTH_TOKEN).toBe('fresh-after-wake-token')
    expect(JSON.parse(sent[1]!).type).toBe('user')
  })

  test('recovers a running official OAuth CLI token after the provider rejects it with 401', async () => {
    const { hahaOAuthService } = await import('../services/hahaOAuthService.js')
    await hahaOAuthService.saveTokens({
      accessToken: 'rejected-running-token',
      refreshToken: 'refresh-running-token',
      expiresAt: Date.now() + 30 * 60_000,
      scopes: ['user:inference'],
      subscriptionType: 'pro',
    })
    hahaOAuthService.setRefreshFn(async () => ({
      accessToken: 'recovered-running-token',
      refreshToken: 'refresh-running-next',
      expiresAt: Date.now() + 60 * 60_000,
      scopes: ['user:inference'],
      subscriptionType: 'pro',
      rateLimitTier: null,
    }))

    const service = new ConversationService() as any
    const sent: string[] = []
    const session: any = {
      outputCallbacks: [],
      sdkMessages: [],
      sdkMessageBytes: 0,
      seenSdkMessageUuids: new Set<string>(),
      sdkSocket: { send: (line: string) => sent.push(line) },
      pendingOutbound: [],
      initMessage: null,
      pendingPermissionRequests: new Map(),
      pendingControlRequests: new Map(),
      usesOfficialOAuth: true,
      officialOAuthToken: 'rejected-running-token',
    }
    service.sessions.set('official-401-session', session)

    service.handleSdkPayload('official-401-session', JSON.stringify({
      type: 'system',
      subtype: 'api_retry',
      error_status: 401,
      retry_attempt: 1,
      max_retries: 10,
    }))
    await session.officialOAuthRefreshPromise

    expect(session.officialOAuthToken).toBe('recovered-running-token')
    expect(sent).toHaveLength(1)
    expect(JSON.parse(sent[0]!)).toEqual({
      type: 'update_environment_variables',
      variables: { CLAUDE_CODE_OAUTH_TOKEN: 'recovered-running-token' },
    })
  })

  test('does not run Claude OAuth recovery for a third-party provider 401', async () => {
    const { hahaOAuthService } = await import('../services/hahaOAuthService.js')
    let refreshCalls = 0
    hahaOAuthService.setRefreshFn(async () => {
      refreshCalls += 1
      throw new Error('Claude refresh must stay isolated')
    })

    const service = new ConversationService() as any
    const sent: string[] = []
    const session: any = {
      outputCallbacks: [],
      sdkMessages: [],
      sdkMessageBytes: 0,
      seenSdkMessageUuids: new Set<string>(),
      sdkSocket: { send: (line: string) => sent.push(line) },
      pendingOutbound: [],
      initMessage: null,
      pendingPermissionRequests: new Map(),
      pendingControlRequests: new Map(),
      usesOfficialOAuth: false,
      officialOAuthToken: null,
    }
    service.sessions.set('custom-provider-401-session', session)

    service.handleSdkPayload('custom-provider-401-session', JSON.stringify({
      type: 'system',
      subtype: 'api_retry',
      error_status: 401,
    }))
    await Promise.resolve()

    expect(session.officialOAuthRefreshPromise).toBeUndefined()
    expect(refreshCalls).toBe(0)
    expect(sent).toEqual([])
  })

  test('keeps a retry event in session tracing even when the next attempt succeeds', () => {
    const capture = spyOn(traceCaptureService, 'recordEvent').mockResolvedValue(null)
    try {
      const service = new ConversationService() as any
      const session = installNetworkTestSession(service, 'recovered-retry', [])
      Object.assign(session, { sdkMessages: [], sdkMessageBytes: 0, seenSdkMessageUuids: new Set(), initMessage: null })
      service.handleSdkPayload('recovered-retry', JSON.stringify({ type: 'system', subtype: 'api_retry',
        attempt: 1, max_retries: 10, retry_delay_ms: 500, error_status: null,
        error: 'connection_error', error_message: 'ECONNRESET: socket hang up', request_id: 'req-fixture', uuid: 'retry-uuid',
      }))
      service.handleSdkPayload('recovered-retry', JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Recovered' }))
      expect(capture).toHaveBeenCalledTimes(1)
      expect(capture).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'recovered-retry', phase: 'api_retry', severity: 'warning',
        message: 'ECONNRESET: socket hang up', metadata: expect.objectContaining({ requestId: 'req-fixture', messageUuid: 'retry-uuid' }),
      }))
    } finally { capture.mockRestore() }
  })

  test('a retry still in progress is not recorded as a warning or error', () => {
    const record = spyOn(diagnosticsService, 'recordEvent').mockResolvedValue({ ok: true } as never)
    const capture = spyOn(traceCaptureService, 'recordEvent').mockResolvedValue(null)
    try {
      const service = new ConversationService() as any
      const session = installNetworkTestSession(service, 'retry-severity', [])
      Object.assign(session, { sdkMessages: [], sdkMessageBytes: 0, seenSdkMessageUuids: new Set(), initMessage: null })
      service.handleSdkPayload('retry-severity', JSON.stringify({ type: 'system', subtype: 'api_retry',
        attempt: 1, max_retries: 10, retry_delay_ms: 500, error_status: 529,
        error: 'overloaded', error_message: 'Overloaded', request_id: 'req-severity', uuid: 'retry-severity-uuid',
      }))
      expect(record).toHaveBeenCalledWith(expect.objectContaining({ type: 'sdk_api_retry', severity: 'info' }))
    } finally {
      record.mockRestore()
      capture.mockRestore()
    }
  })

  test('records recovered retry details in existing session diagnostics', () => {
    const service = new ConversationService() as any
    const event = service.extractSdkErrorEvent({ type: 'system', subtype: 'api_retry',
      attempt: 2, max_retries: 10, retry_delay_ms: 500, error_status: null,
      error: 'connection_error', error_message: 'ECONNRESET: socket hang up', request_id: 'req-fixture', uuid: 'retry-uuid',
    })
    expect(event).toMatchObject({ type: 'sdk_api_retry', summary: 'ECONNRESET: socket hang up',
      details: { attempt: 2, maxRetries: 10, retryDelayMs: 500, errorStatus: null,
        error: 'connection_error', requestId: 'req-fixture', messageUuid: 'retry-uuid' },
    })
  })

  test('sendMessage does not enqueue a user turn after its owner is cancelled', async () => {
    const service = new ConversationService() as any
    const sent: string[] = []
    installNetworkTestSession(service, 'cancelled-user-turn', sent)
    let canSend = true
    let committed = false

    const pendingSend = service.sendMessage(
      'cancelled-user-turn',
      'Do not enqueue this after Stop',
      undefined,
      {
        canSend: () => canSend,
        messageUuid: 'cancelled-turn-uuid',
        onCommitted: () => {
          committed = true
        },
      },
    )
    canSend = false

    expect(await pendingSend).toBe(false)
    expect(committed).toBe(false)
    expect(sent.map((line) => JSON.parse(line).type)).not.toContain('user')
  })

  test('sendMessage commits the caller UUID with the SDK user payload', async () => {
    const service = new ConversationService() as any
    const sent: string[] = []
    installNetworkTestSession(service, 'identified-user-turn', sent)
    let committed = false

    expect(await service.sendMessage(
      'identified-user-turn',
      'Identify this turn',
      undefined,
      {
        messageUuid: 'identified-turn-uuid',
        onCommitted: () => {
          committed = true
        },
      },
    )).toBe(true)

    expect(committed).toBe(true)
    expect(sent.map((line) => JSON.parse(line))).toContainEqual(expect.objectContaining({
      type: 'user',
      uuid: 'identified-turn-uuid',
    }))
  })

  test('sendMessage hot-applies direct to system routing before the next user turn', async () => {
    const originalBridgeUrl = process.env.CC_HAHA_SYSTEM_PROXY_URL
    process.env.CC_HAHA_SYSTEM_PROXY_URL = 'http://127.0.0.1:17890'
    try {
      await fs.writeFile(
        path.join(tmpDir, 'settings.json'),
        JSON.stringify({ network: { proxy: { mode: 'direct', url: '' } } }),
        'utf-8',
      )
      const service = new ConversationService() as any
      const sent: string[] = []
      const session = installNetworkTestSession(service, 'direct-to-system', sent)
      await service.refreshNetworkEnvironmentBeforeTurn('direct-to-system', session)

      await fs.writeFile(
        path.join(tmpDir, 'settings.json'),
        JSON.stringify({ network: { proxy: { mode: 'system', url: '' } } }),
        'utf-8',
      )

      expect(await service.sendMessage('direct-to-system', 'use system proxy')).toBe(true)
      expect(sent).toHaveLength(2)
      const update = JSON.parse(sent[0]!)
      expect(update.type).toBe('update_environment_variables')
      expect(update.variables).toMatchObject({
        HTTP_PROXY: 'http://127.0.0.1:17890',
        HTTPS_PROXY: 'http://127.0.0.1:17890',
        http_proxy: 'http://127.0.0.1:17890',
        https_proxy: 'http://127.0.0.1:17890',
        ALL_PROXY: 'http://127.0.0.1:17890',
        all_proxy: 'http://127.0.0.1:17890',
        API_TIMEOUT_MS: '1800000',
        CLAUDE_STREAM_FIRST_TOKEN_TIMEOUT_MS: '1800000',
      })
      expect(update.variables.NO_PROXY).toContain('127.0.0.1')
      expect(update.variables.no_proxy).toContain('localhost')
      expect(JSON.parse(sent[1]!).type).toBe('user')
    } finally {
      if (originalBridgeUrl === undefined) delete process.env.CC_HAHA_SYSTEM_PROXY_URL
      else process.env.CC_HAHA_SYSTEM_PROXY_URL = originalBridgeUrl
    }
  })

  test('sendMessage hot-applies manual proxy and timeout changes before the next user turn', async () => {
    await fs.writeFile(
      path.join(tmpDir, 'settings.json'),
      JSON.stringify({
        network: {
          aiRequestTimeoutMs: 600_000,
          proxy: { mode: 'manual', url: 'http://127.0.0.1:17891' },
        },
      }),
      'utf-8',
    )
    const service = new ConversationService() as any
    const sent: string[] = []
    const session = installNetworkTestSession(service, 'manual-change', sent)
    await service.refreshNetworkEnvironmentBeforeTurn('manual-change', session)

    await fs.writeFile(
      path.join(tmpDir, 'settings.json'),
      JSON.stringify({
        network: {
          aiRequestTimeoutMs: 180_000,
          proxy: { mode: 'manual', url: 'http://127.0.0.1:17892' },
        },
      }),
      'utf-8',
    )

    expect(await service.sendMessage('manual-change', 'use changed proxy')).toBe(true)
    expect(sent).toHaveLength(2)
    const update = JSON.parse(sent[0]!)
    expect(update.type).toBe('update_environment_variables')
    expect(update.variables).toMatchObject({
      HTTP_PROXY: 'http://127.0.0.1:17892',
      HTTPS_PROXY: 'http://127.0.0.1:17892',
      ALL_PROXY: 'http://127.0.0.1:17892',
      all_proxy: 'http://127.0.0.1:17892',
      API_TIMEOUT_MS: '180000',
      CLAUDE_STREAM_FIRST_TOKEN_TIMEOUT_MS: '180000',
      // The floor still holds on the hot-update path: lowering the request
      // timeout must not shrink the overall cap below its 600s default.
      CLAUDE_STREAM_MAX_DURATION_MS: '600000',
    })
    expect(JSON.parse(sent[1]!).type).toBe('user')
  })

  test.each([1_800_000, 14_400_000, 21_600_000])('sendMessage hot-applies all raised request budgets in the same conversation (%i ms, #1307)', async timeoutMs => {
    await fs.writeFile(
      path.join(tmpDir, 'settings.json'),
      JSON.stringify({
        network: {
          aiRequestTimeoutMs: 600_000,
          proxy: { mode: 'direct', url: '' },
        },
      }),
      'utf-8',
    )
    const service = new ConversationService() as any
    const sent: string[] = []
    const session = installNetworkTestSession(service, 'raised-timeout', sent)
    await service.refreshNetworkEnvironmentBeforeTurn('raised-timeout', session)

    await fs.writeFile(
      path.join(tmpDir, 'settings.json'),
      JSON.stringify({
        network: {
          aiRequestTimeoutMs: timeoutMs,
          proxy: { mode: 'direct', url: '' },
        },
      }),
      'utf-8',
    )

    expect(await service.sendMessage('raised-timeout', 'retry the long prompt')).toBe(true)
    expect(sent).toHaveLength(2)
    const update = JSON.parse(sent[0]!)
    expect(update.type).toBe('update_environment_variables')
    // The reported path is: user hits the 600s error, raises the timeout, and
    // retries in the SAME conversation. The live CLI re-reads this per request,
    // so it has to be pushed down — otherwise the retry dies at 600s again.
    expect(update.variables.API_TIMEOUT_MS).toBe(String(timeoutMs))
    expect(update.variables.CLAUDE_STREAM_FIRST_TOKEN_TIMEOUT_MS).toBe(String(timeoutMs))
    expect(update.variables.CLAUDE_STREAM_MAX_DURATION_MS).toBe(String(timeoutMs))
    expect(update.variables.CLAUDE_STREAM_TOOL_INPUT_MAX_DURATION_MS).toBe(String(timeoutMs))
    expect(JSON.parse(sent[1]!).type).toBe('user')
  })

  test('sendMessage does not resend network env when the system bridge fingerprint is unchanged', async () => {
    const originalBridgeUrl = process.env.CC_HAHA_SYSTEM_PROXY_URL
    process.env.CC_HAHA_SYSTEM_PROXY_URL = 'http://127.0.0.1:17893'
    try {
      await fs.writeFile(
        path.join(tmpDir, 'settings.json'),
        JSON.stringify({ network: { proxy: { mode: 'system', url: '' } } }),
        'utf-8',
      )
      const service = new ConversationService() as any
      const sent: string[] = []
      const session = installNetworkTestSession(service, 'unchanged-system', sent)
      await service.refreshNetworkEnvironmentBeforeTurn('unchanged-system', session)

      // PAC/system rules are resolved dynamically inside this stable bridge URL.
      // Their changes must not churn the CLI environment between turns.
      expect(await service.sendMessage('unchanged-system', 'same bridge')).toBe(true)

      expect(sent).toHaveLength(1)
      expect(JSON.parse(sent[0]!).type).toBe('user')
    } finally {
      if (originalBridgeUrl === undefined) delete process.env.CC_HAHA_SYSTEM_PROXY_URL
      else process.env.CC_HAHA_SYSTEM_PROXY_URL = originalBridgeUrl
    }
  })

  test('sendMessage dispatches to an existing ChatGPT CLI without fetching a cold catalog', async () => {
    clearOpenAICodexModelCatalogCache()
    const fetchSpy = spyOn(globalThis, 'fetch').mockRejectedValue(new Error('catalog unavailable'))
    try {
      await hahaOpenAIOAuthService.saveTokens({ accessToken: 'rotated-fixture-token', refreshToken: null,
        accountId: 'fixture-account', expiresAt: null, email: null })
      const service = new ConversationService() as any
      const sent: string[] = []
      const session = installNetworkTestSession(service, 'openai-turn', sent)
      Object.assign(session, {
        providerId: 'openai-official',
        providerAuth: { baseUrl: '', apiKey: '', authToken: '' },
      })
      expect(await service.sendMessage('openai-turn', 'continue')).toBe(true)
      expect(sent.map(line => JSON.parse(line).type)).toEqual(['user'])
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      fetchSpy.mockRestore()
      clearOpenAICodexModelCatalogCache()
    }
  })

  test('sendMessage dispatches to an existing Grok CLI without fetching a cold catalog', async () => {
    clearGrokModelCatalogCache()
    const fetchSpy = spyOn(globalThis, 'fetch').mockRejectedValue(new Error('catalog unavailable'))
    try {
      await hahaGrokOAuthService.saveTokens({ accessToken: 'grok-fixture-token', refreshToken: null,
        expiresAt: null, email: null })
      const service = new ConversationService() as any
      const sent: string[] = []
      const session = installNetworkTestSession(service, 'grok-turn', sent)
      Object.assign(session, {
        providerId: 'grok-official',
        providerAuth: { baseUrl: '', apiKey: '', authToken: '' },
      })
      expect(await service.sendMessage('grok-turn', 'continue')).toBe(true)
      expect(sent.map(line => JSON.parse(line).type)).toEqual(['user'])
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      fetchSpy.mockRestore()
      clearGrokModelCatalogCache()
    }
  })

  test('buildChildEnv does NOT inject CLAUDE_CODE_OAUTH_TOKEN when not official mode', async () => {
    const ccHahaDir = path.join(tmpDir, 'cc-haha')
    await fs.mkdir(ccHahaDir, { recursive: true })
    await fs.writeFile(
      path.join(ccHahaDir, 'settings.json'),
      JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: 'custom-provider-token' } }),
      'utf-8',
    )

    const { hahaOAuthService } = await import('../services/hahaOAuthService.js')
    await hahaOAuthService.saveTokens({
      accessToken: 'haha-token-should-not-be-used',
      refreshToken: null,
      expiresAt: null,
      scopes: [],
      subscriptionType: null,
    })

    const service = new ConversationService() as any
    const env = (await service.buildChildEnv('/tmp')) as Record<string, string>

    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    expect(env.CLAUDE_CODE_ENTRYPOINT).toBeUndefined()
  })

  test('buildChildEnv injects explicit provider runtime env for session-scoped providers', async () => {
    process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = 'desktop-local-secret'
    const providerService = new ProviderService()
    const provider = await providerService.addProvider({
      presetId: 'custom',
      name: 'Packy',
      apiKey: 'provider-key',
      baseUrl: 'https://api.packy.example',
      apiFormat: 'openai_chat',
      models: {
        main: 'kimi-k2.6',
        haiku: '',
        sonnet: '',
        opus: '',
      },
    })

    const service = new ConversationService() as any
    const env = (await service.buildChildEnv('/tmp', undefined, {
      providerId: provider.id,
    })) as Record<string, string>

    expect(env.ANTHROPIC_BASE_URL).toBe(`http://127.0.0.1:3456/proxy/providers/${provider.id}`)
    expect(env.ANTHROPIC_API_KEY).toBe('proxy-managed')
    expect(env.ANTHROPIC_MODEL).toBe('kimi-k2.6')
    expect(env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe('kimi-k2.6')
    expect(env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe('kimi-k2.6')
    expect(env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('kimi-k2.6')
    expect(env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST).toBe('1')
    expect(env.CC_HAHA_LOCAL_ACCESS_TOKEN).toBe('desktop-local-secret')
    expect(env.CLAUDE_CODE_ATTRIBUTION_HEADER).toBe('0')
    expect(env.CC_HAHA_TRANSCRIPT_ENTRYPOINT).toBe('claude-desktop')
    expect(env.CLAUDE_CODE_ENTRYPOINT).toBeUndefined()
    expect(env.CC_HAHA_TRACE_PROVIDER_ID).toBeUndefined()
    expect(env.CC_HAHA_TRACE_PROVIDER_NAME).toBeUndefined()
    expect(env.CC_HAHA_TRACE_PROVIDER_FORMAT).toBeUndefined()
  })

  test('buildChildEnv isolates experimental beta kill switch for session-scoped providers', async () => {
    process.env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS = '1'
    const providerService = new ProviderService()
    const provider = await providerService.addProvider({
      presetId: 'custom',
      name: 'Betas Managed',
      apiKey: 'provider-key',
      baseUrl: 'https://api.betas.example',
      apiFormat: 'anthropic',
      models: {
        main: 'claude-sonnet-4-6',
        haiku: '',
        sonnet: '',
        opus: '',
      },
    })

    const service = new ConversationService() as any
    const defaultEnv = (await service.buildChildEnv('/tmp', undefined, {
      providerId: provider.id,
    })) as Record<string, string>

    expect(defaultEnv.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS).toBeUndefined()

    await providerService.updateProvider(provider.id, { disableExperimentalBetas: true })
    const disabledEnv = (await service.buildChildEnv('/tmp', undefined, {
      providerId: provider.id,
    })) as Record<string, string>

    expect(disabledEnv.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS).toBe('1')
  })

  test('buildChildEnv injects trace provider metadata for desktop sdk session-scoped providers', async () => {
    const providerService = new ProviderService()
    const provider = await providerService.addProvider({
      presetId: 'custom',
      name: 'Traceable Provider',
      apiKey: 'provider-key',
      baseUrl: 'https://traceable.example',
      apiFormat: 'anthropic',
      models: {
        main: 'gpt-5.5',
        haiku: '',
        sonnet: '',
        opus: '',
      },
    })

    const service = new ConversationService() as any
    const env = (await service.buildChildEnv(
      '/tmp',
      'ws://127.0.0.1:3456/sdk/test-session?token=test-token',
      { providerId: provider.id },
    )) as Record<string, string>

    expect(env.CC_HAHA_TRACE_API_CALLS).toBe('1')
    expect(env.CC_HAHA_TRACE_PROVIDER_ID).toBe(provider.id)
    expect(env.CC_HAHA_TRACE_PROVIDER_NAME).toBe('Traceable Provider')
    expect(env.CC_HAHA_TRACE_PROVIDER_FORMAT).toBe('anthropic')
  })

  test('buildChildEnv does not inject trace env when managed trace capture is disabled', async () => {
    await updateTraceCaptureSettings({ enabled: false })
    const providerService = new ProviderService()
    const provider = await providerService.addProvider({
      presetId: 'custom',
      name: 'Trace disabled provider',
      apiKey: 'provider-key',
      baseUrl: 'https://traceable.example',
      apiFormat: 'anthropic',
      models: {
        main: 'gpt-5.5',
        haiku: '',
        sonnet: '',
        opus: '',
      },
    })

    const service = new ConversationService() as any
    const env = (await service.buildChildEnv(
      '/tmp',
      'ws://127.0.0.1:3456/sdk/test-session?token=test-token',
      { providerId: provider.id },
    )) as Record<string, string>

    expect(env.CC_HAHA_TRACE_API_CALLS).toBeUndefined()
    expect(env.CC_HAHA_TRACE_PROVIDER_ID).toBeUndefined()
    expect(env.CC_HAHA_TRACE_PROVIDER_NAME).toBeUndefined()
    expect(env.CC_HAHA_TRACE_PROVIDER_FORMAT).toBeUndefined()
  })

  test('buildChildEnv uses the session-selected model for session-scoped providers', async () => {
    const providerService = new ProviderService()
    const provider = await providerService.addProvider({
      presetId: 'custom',
      name: 'Switchable',
      apiKey: 'provider-key',
      baseUrl: 'https://api.switchable.example',
      apiFormat: 'openai_chat',
      models: {
        main: 'old-provider-main',
        haiku: 'new-provider-haiku',
        sonnet: 'new-provider-sonnet',
        opus: 'new-provider-opus',
      },
    })

    const service = new ConversationService() as any
    const env = (await service.buildChildEnv('/tmp', undefined, {
      providerId: provider.id,
      model: 'new-provider-sonnet',
    })) as Record<string, string>

    expect(env.ANTHROPIC_BASE_URL).toBe(`http://127.0.0.1:3456/proxy/providers/${provider.id}`)
    expect(env.ANTHROPIC_MODEL).toBe('new-provider-sonnet')
    expect(env.CLAUDE_CODE_ATTRIBUTION_HEADER).toBe('0')
  })

  test('buildChildEnv clears stale api key for bearer-token providers', async () => {
    const providerService = new ProviderService()
    const provider = await providerService.addProvider({
      presetId: 'shengsuanyun',
      name: 'ShengSuanYun',
      apiKey: 'provider-key',
      baseUrl: 'https://router.shengsuanyun.com/api',
      apiFormat: 'anthropic',
      models: {
        main: 'claude-sonnet-4-6',
        haiku: 'claude-haiku-4-5-20251001',
        sonnet: 'claude-sonnet-4-6',
        opus: 'claude-opus-4-7',
      },
    })

    const service = new ConversationService() as any
    const env = (await service.buildChildEnv('/tmp', undefined, {
      providerId: provider.id,
      model: 'claude-sonnet-4-6',
    })) as Record<string, string>

    expect(env.ANTHROPIC_BASE_URL).toBe('https://router.shengsuanyun.com/api')
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe('provider-key')
    expect(env.ANTHROPIC_API_KEY).toBe('')
    expect(env.ANTHROPIC_MODEL).toBe('claude-sonnet-4-6')
    expect(env.ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES).toBe(
      'thinking,effort,adaptive_thinking,xhigh_effort,max_effort',
    )
    expect(env.CLAUDE_CODE_ATTRIBUTION_HEADER).toBe('1')
  })

  test('buildChildEnv lets General network timeout override provider preset timeouts', async () => {
    await fs.writeFile(
      path.join(tmpDir, 'settings.json'),
      JSON.stringify({
        network: {
          aiRequestTimeoutMs: 180_000,
          proxy: { mode: 'system', url: '' },
        },
      }),
      'utf-8',
    )

    const providerService = new ProviderService()
    const provider = await providerService.addProvider({
      presetId: 'shengsuanyun',
      name: 'Shengsuanyun',
      apiKey: 'provider-key',
      baseUrl: 'https://router.shengsuanyun.com/api',
      apiFormat: 'anthropic',
      models: {
        main: 'anthropic/claude-sonnet-4.6',
        haiku: 'anthropic/claude-haiku-4.5:thinking',
        sonnet: 'anthropic/claude-sonnet-4.6',
        opus: 'anthropic/claude-opus-4.7',
      },
    })

    const service = new ConversationService() as any
    const env = (await service.buildChildEnv('/tmp', undefined, {
      providerId: provider.id,
      model: 'anthropic/claude-sonnet-4.6',
    })) as Record<string, string>

    expect(env.ANTHROPIC_BASE_URL).toBe('https://router.shengsuanyun.com/api')
    expect(env.API_TIMEOUT_MS).toBe('180000')
    expect(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBe('1')
  })

  test('buildChildEnv can force official auth even when a custom default provider exists', async () => {
    const ccHahaDir = path.join(tmpDir, 'cc-haha')
    await fs.mkdir(ccHahaDir, { recursive: true })
    await fs.writeFile(
      path.join(ccHahaDir, 'settings.json'),
      JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: 'custom-provider-token' } }),
      'utf-8',
    )

    const { hahaOAuthService } = await import('../services/hahaOAuthService.js')
    await hahaOAuthService.saveTokens({
      accessToken: 'forced-official-token',
      refreshToken: 'forced-official-refresh',
      expiresAt: Date.now() + 30 * 60_000,
      scopes: ['user:inference'],
      subscriptionType: 'max',
    })

    const service = new ConversationService() as any
    const env = (await service.buildChildEnv('/tmp', undefined, {
      providerId: null,
    })) as Record<string, string>

    expect(env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(env.CLAUDE_CODE_ENTRYPOINT).toBe('claude-desktop')
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe('forced-official-token')
  })

  test('buildChildEnv does not inject Claude OAuth when ChatGPT Official is active', async () => {
    const providerService = new ProviderService()
    await providerService.activateProvider('openai-official')

    const { hahaOAuthService } = await import('../services/hahaOAuthService.js')
    await hahaOAuthService.saveTokens({
      accessToken: 'claude-oauth-token-that-must-not-be-used',
      refreshToken: 'claude-refresh-token',
      expiresAt: Date.now() + 30 * 60_000,
      scopes: ['user:inference'],
      subscriptionType: 'max',
    })

    const service = new ConversationService() as any
    const env = (await service.buildChildEnv('/tmp')) as Record<string, string>

    expect(env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
    expect(env.ANTHROPIC_BASE_URL).toBeUndefined()
    expect(env.CLAUDE_CODE_ENTRYPOINT).toBeUndefined()
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
  })

  test('buildChildEnv injects ChatGPT Official runtime env for session-scoped provider selection', async () => {
    const service = new ConversationService() as any
    const env = (await service.buildChildEnv('/tmp', undefined, {
      providerId: 'openai-official',
    })) as Record<string, string>

    expect(env.CC_HAHA_OPENAI_OAUTH_PROVIDER).toBe('1')
    expect(env.OPENAI_CODEX_OAUTH_FILE).toBe(
      path.join(tmpDir, 'cc-haha', 'openai-oauth.json'),
    )
    expect(env.ANTHROPIC_MODEL).toBe('gpt-6-sol')
    expect(env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe('gpt-6-sol')
    expect(env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST).toBe('1')
    expect(env.CLAUDE_CODE_ENTRYPOINT).toBeUndefined()
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    expect(env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
    expect(env.ANTHROPIC_BASE_URL).toBeUndefined()
  })

  test('first launch retains the saved Fast selection when replacing its empty placeholder', async () => {
    const service = new ConversationService() as any
    const sessionId = 'fast-placeholder-fixture'
    const info = {
      filePath: path.join(tmpDir, 'placeholder.jsonl'), projectDir: tmpDir, workDir: tmpDir,
      transcriptMessageCount: 0, customTitle: null,
      runtimeProviderId: 'openai-official', runtimeModelId: 'future-model', openAIFastMode: true,
    }
    const load = spyOn(sessionService, 'getSessionLaunchInfo').mockResolvedValue(info)
    const clear = spyOn(sessionService, 'clearSessionTranscript').mockResolvedValue()
    const persist = spyOn(sessionService, 'appendSessionMetadata').mockResolvedValue()
    const args = spyOn(service, 'buildSessionCliArgs').mockImplementation(() => { throw new Error('Fixture stops before spawning') })
    try {
      await expect(service.startSession(sessionId, tmpDir, 'ws://127.0.0.1/sdk/fixture', {
        providerId: 'openai-official', model: 'future-model', openAIFastMode: true,
      })).rejects.toThrow('Fixture stops before spawning')
      expect(clear).toHaveBeenCalledWith(sessionId, tmpDir, undefined, null)
      expect(persist).toHaveBeenCalledWith(sessionId, expect.objectContaining({
        runtimeProviderId: 'openai-official', runtimeModelId: 'future-model', openAIFastMode: true,
      }))
    } finally {
      load.mockRestore()
      clear.mockRestore()
      persist.mockRestore()
      args.mockRestore()
    }
  })

  test('replacing the empty placeholder keeps an effort reset to auto as one runtime record', async () => {
    const service = new ConversationService() as any
    const requestedWorkDir = path.join(tmpDir, 'placeholder-effort-auto')
    await fs.mkdir(requestedWorkDir, { recursive: true })
    const { sessionId, workDir } = await sessionService.createSession(requestedWorkDir, undefined, 'acceptEdits', 'lean')
    const selection = { runtimeProviderId: 'provider-a', runtimeModelId: 'model-a' }
    await sessionService.appendSessionMetadata(sessionId, { workDir, ...selection, effortLevel: 'high', openAIFastMode: false })
    // Choosing auto again writes a complete selection without an effort override.
    await sessionService.appendSessionMetadata(sessionId, { workDir, ...selection, openAIFastMode: false })
    const before = await sessionService.getSessionLaunchInfo(sessionId)
    expect(before).toMatchObject({ ...selection, openAIFastMode: false, permissionMode: 'acceptEdits', transcriptMessageCount: 0 })
    expect(before?.effortLevel).toBeUndefined()
    const args = spyOn(service, 'buildSessionCliArgs').mockImplementation(() => { throw new Error('Fixture stops before spawning') })
    try {
      await expect(service.startSession(sessionId, workDir, 'ws://127.0.0.1/sdk/fixture', {
        providerId: null, model: 'model-a',
      })).rejects.toThrow('Fixture stops before spawning')
    } finally {
      args.mockRestore()
    }

    const after = await sessionService.getSessionLaunchInfo(sessionId)
    expect(after).toMatchObject({ ...selection, openAIFastMode: false, agentProfile: 'lean', permissionMode: 'acceptEdits' })
    expect(after?.effortLevel).toBeUndefined()
    const metas = (await fs.readFile(after!.filePath, 'utf8')).trim().split('\n')
      .map(line => JSON.parse(line)).filter(entry => entry.type === 'session-meta')
    expect(metas).toHaveLength(1)
    expect(metas[0]).not.toHaveProperty('effortLevel')
  })

  test('Fast mode is isolated to explicit ChatGPT OAuth launches and cannot leak from parent env', async () => {
    const original = process.env.CC_HAHA_OPENAI_FAST_MODE
    process.env.CC_HAHA_OPENAI_FAST_MODE = '1'
    try {
      const service = new ConversationService() as any
      const build = (providerId: string | null, openAIFastMode?: boolean) =>
        service.buildChildEnv('/tmp', undefined, { providerId, model: 'future-model', openAIFastMode })
      expect((await build('openai-official', true)).CC_HAHA_OPENAI_FAST_MODE).toBe('1')
      expect((await build('openai-official', false)).CC_HAHA_OPENAI_FAST_MODE).toBeUndefined()
      expect((await build('openai-official')).CC_HAHA_OPENAI_FAST_MODE).toBeUndefined()
      expect((await build('grok-official', true)).CC_HAHA_OPENAI_FAST_MODE).toBeUndefined()
      expect((await build(null, true)).CC_HAHA_OPENAI_FAST_MODE).toBeUndefined()
    } finally {
      if (original === undefined) delete process.env.CC_HAHA_OPENAI_FAST_MODE
      else process.env.CC_HAHA_OPENAI_FAST_MODE = original
    }
  })

  test('buildChildEnv injects isolated Grok Official runtime env for session-scoped selection', async () => {
    const service = new ConversationService() as any
    const env = (await service.buildChildEnv('/tmp', undefined, {
      providerId: 'grok-official',
      model: 'grok-4.5',
    })) as Record<string, string>

    expect(env.CC_HAHA_GROK_OAUTH_PROVIDER).toBe('1')
    expect(env.GROK_OAUTH_FILE).toBe(path.join(tmpDir, 'cc-haha', 'grok-oauth.json'))
    expect(env.ANTHROPIC_MODEL).toBe('grok-4.5')
    expect(env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST).toBe('1')
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    expect(env.CC_HAHA_OPENAI_OAUTH_PROVIDER).toBeUndefined()
    expect(env.OPENAI_CODEX_OAUTH_FILE).toBeUndefined()
    expect(env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
    expect(env.ANTHROPIC_BASE_URL).toBeUndefined()
  })

  test('buildChildEnv replaces inherited Grok catalogs and removes them when selecting another provider', async () => {
    const original = process.env.CC_HAHA_GROK_MODEL_CATALOG
    process.env.CC_HAHA_GROK_MODEL_CATALOG = 'stale-parent-catalog'
    try {
      const service = new ConversationService() as any
      const grokEnv = await service.buildChildEnv('/tmp', undefined, { providerId: 'grok-official' })
      expect(JSON.parse(grokEnv.CC_HAHA_GROK_MODEL_CATALOG).some((entry: { value: string }) => entry.value === 'grok-4.7')).toBe(true)
      const otherEnv = await service.buildChildEnv('/tmp', undefined, { providerId: 'deepseek-account' })
      expect(otherEnv.CC_HAHA_GROK_MODEL_CATALOG).toBeUndefined()
      const claudeEnv = await service.buildChildEnv('/tmp', undefined, { providerId: null })
      expect(claudeEnv.CC_HAHA_GROK_MODEL_CATALOG).toBeUndefined()
    } finally {
      if (original === undefined) delete process.env.CC_HAHA_GROK_MODEL_CATALOG
      else process.env.CC_HAHA_GROK_MODEL_CATALOG = original
    }
  })

  test('buildChildEnv builds the DeepSeek account env for a session-scoped selection over another active provider', async () => {
    const ccHahaDir = path.join(tmpDir, 'cc-haha')
    await fs.mkdir(ccHahaDir, { recursive: true })
    await fs.writeFile(
      path.join(ccHahaDir, 'providers.json'),
      JSON.stringify({ activeId: 'grok-official', providers: [], providerOrder: [] }),
    )
    await fs.writeFile(
      path.join(ccHahaDir, 'settings.json'),
      JSON.stringify({
        env: {
          CC_HAHA_GROK_OAUTH_PROVIDER: '1',
          GROK_OAUTH_FILE: '/stale/grok.json',
          ANTHROPIC_MODEL: 'grok-4.5',
          ANTHROPIC_AUTH_TOKEN: 'stale-token',
        },
      }),
    )
    const service = new ConversationService() as any
    const env = (await service.buildChildEnv('/tmp', undefined, {
      providerId: 'deepseek-account',
      model: 'deepseek-v4-flash',
    })) as Record<string, string>

    expect(env.CC_HAHA_DEEPSEEK_OAUTH_PROVIDER).toBe('1')
    expect(env.DEEPSEEK_OAUTH_FILE).toBe(path.join(tmpDir, 'cc-haha', 'deepseek-oauth.json'))
    expect(env.ANTHROPIC_BASE_URL).toBe('https://api.deepseek.com/anthropic')
    expect(env.ANTHROPIC_MODEL).toBe('deepseek-v4-flash')
    expect(env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST).toBe('1')
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
    // The account grant never reaches the child; the fetch layer reads the file.
    expect(JSON.stringify(env)).not.toContain('dsh_')
    expect(env.CC_HAHA_GROK_OAUTH_PROVIDER).toBeUndefined()
    expect(env.GROK_OAUTH_FILE).toBeUndefined()
    expect(env.CC_HAHA_OPENAI_OAUTH_PROVIDER).toBeUndefined()
  })

  test('buildChildEnv passes OpenAI-native effort without leaking Claude effort state', async () => {
    const originalEffort = process.env.CC_HAHA_OPENAI_REASONING_EFFORT
    process.env.CC_HAHA_OPENAI_REASONING_EFFORT = 'stale-parent-effort'
    try {
      const service = new ConversationService() as any
      const env = (await service.buildChildEnv('/tmp', undefined, {
        providerId: 'openai-official',
        model: 'gpt-5.6-sol',
        effort: 'xhigh',
      })) as Record<string, string>

      expect(env.ANTHROPIC_MODEL).toBe('gpt-5.6-sol')
      expect(env.CC_HAHA_OPENAI_REASONING_EFFORT).toBe('xhigh')
    } finally {
      if (originalEffort === undefined) delete process.env.CC_HAHA_OPENAI_REASONING_EFFORT
      else process.env.CC_HAHA_OPENAI_REASONING_EFFORT = originalEffort
    }
  })

  test('buildChildEnv does not leak inherited CLAUDE_CODE_OAUTH_TOKEN when official token is unavailable', async () => {
    const ccHahaDir = path.join(tmpDir, 'cc-haha')
    await fs.mkdir(ccHahaDir, { recursive: true })
    await fs.writeFile(
      path.join(ccHahaDir, 'settings.json'),
      JSON.stringify({ env: {} }),
      'utf-8',
    )

    const service = new ConversationService() as any
    const env = (await service.buildChildEnv('/tmp')) as Record<string, string>

    expect(env.CLAUDE_CODE_ENTRYPOINT).toBe('claude-desktop')
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
  })

  test('buildChildEnv injects desktop Computer Use host bundle id for sdk sessions', async () => {
    const service = new ConversationService() as any
    const env = (await service.buildChildEnv(
      '/tmp',
      'ws://127.0.0.1:3456/sdk/test-session?token=test-token',
    )) as Record<string, string>

    expect(env.CC_HAHA_COMPUTER_USE_HOST_BUNDLE_ID).toBe(
      'com.claude-code-haha.desktop',
    )
    expect(env.CC_HAHA_DESKTOP_SERVER_URL).toBe('http://127.0.0.1:3456')
    expect(env.CC_HAHA_TRACE_API_CALLS).toBe('1')
    expect(env.CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING).toBe('1')
  })

  test('uses bun entrypoint fallback with auto-mode features on Windows dev mode', () => {
    const previousCliPath = process.env.CLAUDE_CLI_PATH
    delete process.env.CLAUDE_CLI_PATH
    try {
      const service = new ConversationService() as any
      const winArgs = service.resolveCliArgs(['--print'], 'win32')
      expect(winArgs[0]).toBe(process.execPath)
      expect(winArgs[1]).toBe('--feature=TRANSCRIPT_CLASSIFIER')
      expect(winArgs[2]).toBe('--feature=POWERSHELL_AUTO_MODE')
      expect(winArgs[3]).toBe('--preload')
      expect(winArgs[4]).toContain('preload.ts')
      expect(winArgs[5]).toContain(path.join('src', 'entrypoints', 'cli.tsx'))
      expect(winArgs[6]).toBe('--print')

      const unixArgs = service.resolveCliArgs(['--print'], 'darwin')
      expect(unixArgs[0]).toContain(path.join('bin', 'claude-haha'))
      expect(unixArgs[1]).toBe('--print')
    } finally {
      if (previousCliPath === undefined) {
        delete process.env.CLAUDE_CLI_PATH
      } else {
        process.env.CLAUDE_CLI_PATH = previousCliPath
      }
    }
  })

  test('buildSessionCliArgs enables partial assistant messages for desktop streaming', () => {
    const service = new ConversationService() as any
    const args = service.buildSessionCliArgs(
      '123e4567-e89b-12d3-a456-426614174000',
      'ws://127.0.0.1:3456/sdk/test-session?token=test-token',
      false,
      { permissionMode: 'bypassPermissions' },
    ) as string[]

    expect(args).toContain('--include-partial-messages')
    expect(args).toContain('--sdk-url')
    expect(args).toContain('--replay-user-messages')
  })

  test('buildChildEnv asks desktop SDK sessions to wait briefly for MCP tools', async () => {
    const service = new ConversationService() as any
    const env = (await service.buildChildEnv(
      '/tmp',
      'ws://127.0.0.1:3456/sdk/test-session?token=test-token',
    )) as Record<string, string>

    expect(env.CC_HAHA_DESKTOP_AWAIT_MCP).toBe('1')
    expect(env.CC_HAHA_DESKTOP_AWAIT_MCP_TIMEOUT_MS).toBe('5000')
  })

  test('buildChildEnv disables inherited interrupted-turn resume for prewarm launches', async () => {
    process.env.CLAUDE_CODE_RESUME_INTERRUPTED_TURN = '1'
    const service = new ConversationService() as any
    const env = (await service.buildChildEnv(
      '/tmp',
      'ws://127.0.0.1:3456/sdk/test-session?token=test-token',
      { resumeInterruptedTurn: false },
    )) as Record<string, string>

    expect(env.CLAUDE_CODE_RESUME_INTERRUPTED_TURN).toBeUndefined()
  })

  test('buildChildEnv enables stream idle watchdog for desktop CLI sessions', async () => {
    const service = new ConversationService() as any
    const env = (await service.buildChildEnv(
      '/tmp',
      'ws://127.0.0.1:3456/sdk/test-session?token=test-token',
    )) as Record<string, string>

    expect(env.CLAUDE_ENABLE_STREAM_WATCHDOG).toBe('1')
  })

  test('buildChildEnv widens the stream idle window and disables the non-streaming fallback (#766)', async () => {
    const service = new ConversationService() as any
    const env = (await service.buildChildEnv(
      '/tmp',
      'ws://127.0.0.1:3456/sdk/test-session?token=test-token',
    )) as Record<string, string>

    // 90s default kills healthy-but-silent third-party streams; 240s keeps the
    // watchdog useful without aborting slow thinking/prefill phases.
    expect(env.CLAUDE_STREAM_IDLE_TIMEOUT_MS).toBe('240000')
    // Non-streaming fallback can never finish for slow providers (first byte
    // only arrives after FULL generation), so retries must stay streaming.
    expect(env.CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK).toBe('1')
  })

  test('buildChildEnv respects caller overrides for stream timeout tuning envs', async () => {
    const service = new ConversationService() as any
    const previous = {
      watchdog: process.env.CLAUDE_ENABLE_STREAM_WATCHDOG,
      idle: process.env.CLAUDE_STREAM_IDLE_TIMEOUT_MS,
      toolInput: process.env.CLAUDE_STREAM_TOOL_INPUT_MAX_DURATION_MS,
      fallback: process.env.CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK,
    }
    process.env.CLAUDE_ENABLE_STREAM_WATCHDOG = '0'
    process.env.CLAUDE_STREAM_IDLE_TIMEOUT_MS = '90000'
    process.env.CLAUDE_STREAM_TOOL_INPUT_MAX_DURATION_MS = '45000'
    process.env.CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK = '0'
    try {
      const env = (await service.buildChildEnv(
        '/tmp',
        'ws://127.0.0.1:3456/sdk/test-session?token=test-token',
      )) as Record<string, string>

      expect(env.CLAUDE_ENABLE_STREAM_WATCHDOG).toBe('0')
      expect(env.CLAUDE_STREAM_IDLE_TIMEOUT_MS).toBe('90000')
      expect(env.CLAUDE_STREAM_TOOL_INPUT_MAX_DURATION_MS).toBe('45000')
      expect(env.CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK).toBe('0')
    } finally {
      for (const [key, value] of [
        ['CLAUDE_ENABLE_STREAM_WATCHDOG', previous.watchdog],
        ['CLAUDE_STREAM_IDLE_TIMEOUT_MS', previous.idle],
        ['CLAUDE_STREAM_TOOL_INPUT_MAX_DURATION_MS', previous.toolInput],
        ['CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK', previous.fallback],
      ] as const) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })

  test('buildSessionCliArgs forwards the selected runtime model and effort to the CLI process', () => {
    const service = new ConversationService() as any
    const args = service.buildSessionCliArgs(
      '123e4567-e89b-12d3-a456-426614174000',
      'ws://127.0.0.1:3456/sdk/test-session?token=test-token',
      false,
      {
        model: 'model-b-opus',
        effort: 'max',
      },
    ) as string[]

    expect(args).toContain('--model')
    expect(args).toContain('model-b-opus')
    expect(args).toContain('--effort')
    expect(args).toContain('max')
  })

  test('buildSessionCliArgs starts pending desktop worktrees through the native CLI flag', () => {
    const service = new ConversationService() as any
    const args = service.buildSessionCliArgs(
      '123e4567-e89b-12d3-a456-426614174000',
      'ws://127.0.0.1:3456/sdk/test-session?token=test-token',
      false,
      undefined,
      {
        requestedWorkDir: '/tmp/source-repo',
        repoRoot: '/tmp/source-repo',
        branch: 'feature/rail',
        worktree: true,
        baseRef: 'feature/rail',
        worktreeSlug: 'desktop-feature-rail-123e4567',
      },
    ) as string[]

    expect(args).toContain('--worktree')
    expect(args).toContain('desktop-feature-rail-123e4567')
    expect(args).toContain('--worktree-base-ref')
    expect(args).toContain('feature/rail')
  })

  test('stopAllSessionsAndWait kills every active CLI subprocess and waits for exits', async () => {
    const service = new ConversationService() as any
    const killed: string[] = []
    const drained: string[] = []

    const makeSession = (sessionId: string) => {
      let resolveExit: (code: number) => void = () => {}
      const exited = new Promise<number>((resolve) => {
        resolveExit = resolve
      })

      return {
        proc: {
          kill: () => {
            killed.push(sessionId)
            resolveExit(0)
          },
          exited,
        },
        outputCallbacks: [],
        workDir: tmpDir,
        permissionMode: 'default',
        sdkToken: `${sessionId}-token`,
        sdkSocket: null,
        pendingOutbound: [],
        startupPending: false,
        startupExitCode: null,
        stdoutLines: [],
        stderrLines: [],
        outputDrain: Promise.resolve().then(() => {
          drained.push(sessionId)
        }),
        sdkMessages: [],
        initMessage: null,
        pendingPermissionRequests: new Map(),
      }
    }

    service.sessions.set('session-a', makeSession('session-a'))
    service.sessions.set('session-b', makeSession('session-b'))

    await service.stopAllSessionsAndWait(500)

    expect(killed.sort()).toEqual(['session-a', 'session-b'])
    expect(drained.sort()).toEqual(['session-a', 'session-b'])
    expect(service.getActiveSessions()).toEqual([])
  })

  test('default CLI shutdown wait covers the CLI graceful cleanup budget', () => {
    expect(DESKTOP_CLI_GRACEFUL_SHUTDOWN_TIMEOUT_MS).toBeGreaterThanOrEqual(6_000)
  })

  test('isolates SDK output callbacks so one broken client cannot swallow turn completion', () => {
    const service = new ConversationService() as any
    let completionObserved = false
    service.sessions.set('callback-isolation', {
      outputCallbacks: [
        () => { throw new Error('closed client socket') },
        (message: any) => { completionObserved = message.type === 'result' },
      ],
      sdkMessages: [],
      initMessage: null,
      pendingPermissionRequests: new Map(),
    })

    service.handleSdkPayload('callback-isolation', JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
    }))

    expect(completionObserved).toBe(true)
  })

  test('rejects a permission request that arrives behind a stopped turn boundary', () => {
    const service = new ConversationService() as any
    const outbound: string[] = []
    const forwarded: any[] = []
    service.sessions.set('stopped-permission-boundary', {
      outputCallbacks: [(message: any) => forwarded.push(message)],
      seenSdkMessageUuids: new Set<string>(),
      sdkMessages: [],
      sdkSocket: { send: (message: string) => outbound.push(message) },
      pendingOutbound: [],
      initMessage: null,
      pendingPermissionRequests: new Map(),
    })

    service.handleSdkPayload('stopped-permission-boundary', JSON.stringify({
      type: 'control_request',
      request_id: 'late-permission',
      request: {
        subtype: 'can_use_tool',
        tool_name: 'Bash',
        input: { command: 'echo stale' },
      },
    }), {
      canAcceptPermissionRequest: () => false,
    })

    expect(service.getPendingPermissionRequests('stopped-permission-boundary')).toEqual([])
    expect(forwarded).toEqual([])
    expect(outbound).toHaveLength(1)
    expect(JSON.parse(outbound[0]!)).toEqual(expect.objectContaining({
      type: 'control_response',
      response: expect.objectContaining({
        request_id: 'late-permission',
        response: expect.objectContaining({ behavior: 'deny' }),
      }),
    }))
  })

  test('retains teammate display_name on pending permission requests', () => {
    const service = new ConversationService() as any
    service.sessions.set('lead-session', {
      outputCallbacks: [],
      seenSdkMessageUuids: new Set<string>(),
      sdkMessages: [],
      initMessage: null,
      pendingPermissionRequests: new Map(),
    })

    service.handleSdkPayload('lead-session', JSON.stringify({
      type: 'control_request',
      request_id: 'teammate-perm',
      request: {
        subtype: 'can_use_tool',
        tool_name: 'Bash',
        tool_use_id: 'toolu_teammate',
        input: { command: 'ls' },
        description: 'list files',
        display_name: 'researcher',
      },
    }))

    expect(service.getPendingPermissionRequests('lead-session')).toEqual([{
      requestId: 'teammate-perm',
      toolName: 'Bash',
      toolUseId: 'toolu_teammate',
      input: { command: 'ls' },
      description: 'list files',
      displayName: 'researcher',
    }])
  })

  // CLI 的 WebSocketTransport 每次重连成功都会把整个发送缓冲区重放一遍，并假定
  // 「The server deduplicates by UUID」。以前 server 没实现这个契约：笔记本睡醒后
  // CLI 重连，一整轮早已结束的对话会被重新推上来，前端当成实时输出再渲染一遍
  // （表现为满屏「已思考」）。
  test('drops SDK messages replayed by the CLI after a reconnect', () => {
    const service = new ConversationService() as any
    const forwarded: any[] = []
    service.sessions.set('replay-dedupe', {
      outputCallbacks: [(message: any) => forwarded.push(message)],
      seenSdkMessageUuids: new Set<string>(),
      sdkMessages: [],
      initMessage: null,
      pendingPermissionRequests: new Map(),
    })

    const turn = [
      { type: 'assistant', uuid: 'uuid-thinking-1', message: { content: [{ type: 'thinking', thinking: 'step one' }] } },
      { type: 'assistant', uuid: 'uuid-thinking-2', message: { content: [{ type: 'thinking', thinking: 'step two' }] } },
      { type: 'result', uuid: 'uuid-result', subtype: 'success', is_error: false },
    ]
    const payload = turn.map((msg) => JSON.stringify(msg)).join('\n')

    service.handleSdkPayload('replay-dedupe', payload)
    expect(forwarded).toHaveLength(3)

    // 重连后 CLI 把同一批消息从缓冲区头部重放 —— 一条都不该再转发出去。
    service.handleSdkPayload('replay-dedupe', payload)
    service.handleSdkPayload('replay-dedupe', payload)
    expect(forwarded).toHaveLength(3)
  })

  // 真机日志（cli-diagnostics.jsonl.58975）显示重放的 858 条里绝大多数是 stream_event：
  // 桌面端固定传 --include-partial-messages，CLI 为每个 thinking_delta 单独产一条
  // stream_event 并现铸 uuid（QueryEngine.ts:846），所以重放到达前端时是 delta 碎片，
  // 而不是整块 thinking。渲染侧的逐字比对挡不住碎片，只有这里的 uuid 判重挡得住。
  test('drops replayed partial-message stream events, not just whole assistant blocks', () => {
    const service = new ConversationService() as any
    const forwarded: any[] = []
    service.sessions.set('replay-stream-events', {
      outputCallbacks: [(message: any) => forwarded.push(message)],
      seenSdkMessageUuids: new Set<string>(),
      sdkMessages: [],
      initMessage: null,
      pendingPermissionRequests: new Map(),
    })

    const deltas = ['Start: get_', 'app_state to find ', 'the search box.']
    const payload = deltas
      .map((thinking, index) =>
        JSON.stringify({
          type: 'stream_event',
          uuid: `uuid-stream-${index}`,
          event: {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'thinking_delta', thinking },
          },
        }),
      )
      .join('\n')

    service.handleSdkPayload('replay-stream-events', payload)
    expect(forwarded).toHaveLength(deltas.length)

    service.handleSdkPayload('replay-stream-events', payload)
    expect(forwarded).toHaveLength(deltas.length)
  })

  test('keeps forwarding SDK messages that carry no uuid', () => {
    const service = new ConversationService() as any
    const forwarded: any[] = []
    service.sessions.set('no-uuid', {
      outputCallbacks: [(message: any) => forwarded.push(message)],
      seenSdkMessageUuids: new Set<string>(),
      sdkMessages: [],
      initMessage: null,
      pendingPermissionRequests: new Map(),
    })

    // 没有 uuid 的消息不会进 CLI 的重放缓冲，所以也不该被判重丢弃。
    const payload = JSON.stringify({ type: 'result', subtype: 'success', is_error: false })
    service.handleSdkPayload('no-uuid', payload)
    service.handleSdkPayload('no-uuid', payload)

    expect(forwarded).toHaveLength(2)
  })

  test('tolerates sessions created without the replay-dedupe bookkeeping', () => {
    const service = new ConversationService() as any
    const forwarded: any[] = []
    // 故意不带 seenSdkMessageUuids，模拟别处构造出来的会话对象。
    service.sessions.set('legacy-shape', {
      outputCallbacks: [(message: any) => forwarded.push(message)],
      sdkMessages: [],
      initMessage: null,
      pendingPermissionRequests: new Map(),
    })

    const payload = JSON.stringify({
      type: 'assistant',
      uuid: 'uuid-legacy',
      message: { content: [{ type: 'thinking', thinking: 'hello' }] },
    })
    service.handleSdkPayload('legacy-shape', payload)
    service.handleSdkPayload('legacy-shape', payload)

    expect(forwarded).toHaveLength(1)
  })

  test('remembers enough uuids to cover a full CLI replay buffer', () => {
    const service = new ConversationService() as any
    const forwarded: any[] = []
    service.sessions.set('buffer-span', {
      outputCallbacks: [(message: any) => forwarded.push(message)],
      seenSdkMessageUuids: new Set<string>(),
      sdkMessages: [],
      initMessage: null,
      pendingPermissionRequests: new Map(),
    })

    // CLI 侧缓冲上限是 1000 条，整个缓冲区被重放时每一条都必须还认得出来。
    const CLI_REPLAY_BUFFER_SIZE = 1000
    const payload = Array.from({ length: CLI_REPLAY_BUFFER_SIZE }, (_unused, index) =>
      JSON.stringify({ type: 'assistant', uuid: `uuid-${index}`, message: { content: [] } }),
    ).join('\n')

    service.handleSdkPayload('buffer-span', payload)
    expect(forwarded).toHaveLength(CLI_REPLAY_BUFFER_SIZE)

    service.handleSdkPayload('buffer-span', payload)
    expect(forwarded).toHaveLength(CLI_REPLAY_BUFFER_SIZE)
  })

  test('removes an exited CLI session even when one output callback throws', async () => {
    const service = new ConversationService() as any
    const sessionId = 'exit-callback-isolation'
    const proc = {
      exited: Promise.resolve(1),
      kill: () => {},
    }
    let completionObserved = false
    service.sessions.set(sessionId, {
      proc,
      startupPending: false,
      startupExitCode: null,
      outputDrain: Promise.resolve(),
      outputCallbacks: [
        () => { throw new Error('closed client socket') },
        (message: any) => { completionObserved = message.type === 'result' },
      ],
      workDir: tmpDir,
      permissionMode: 'default',
      stdoutLines: [],
      stderrLines: [],
      sdkMessages: [],
      pendingPermissionRequests: new Map(),
    })

    await service.handleProcessExit(sessionId, proc, 1)

    expect(completionObserved).toBe(true)
    expect(service.hasSession(sessionId)).toBe(false)
  })

  test('summarizes SDK diagnostics with transport metadata only', () => {
    const service = new ConversationService()
    const summarized = (service as any).summarizeSdkMessages([{
      type: 'assistant',
      subtype: 'api_error',
      is_error: true,
      status: 'failed',
      result: 'PRIVATE_SDK_RESULT',
      error: 'PRIVATE_SDK_ERROR',
      errorDetails: 'PRIVATE_ERROR_DETAILS',
      message: {
        content: [{ type: 'text', text: 'PRIVATE_ASSISTANT_REPLY' }],
      },
    }])

    expect(summarized).toEqual([{
      type: 'assistant',
      subtype: 'api_error',
      is_error: true,
      status: 'failed',
      errorCategory: 'api_error',
    }])
    const serialized = JSON.stringify(summarized)
    expect(serialized).not.toContain('PRIVATE_SDK_RESULT')
    expect(serialized).not.toContain('PRIVATE_SDK_ERROR')
    expect(serialized).not.toContain('PRIVATE_ERROR_DETAILS')
    expect(serialized).not.toContain('PRIVATE_ASSISTANT_REPLY')
  })

  test('buildChildEnv disables Claude fast mode for non-Anthropic and experimental-betas-disabled providers', async () => {
    const ccHahaDir = path.join(tmpDir, 'cc-haha')
    await fs.mkdir(ccHahaDir, { recursive: true })
    await fs.writeFile(
      path.join(ccHahaDir, 'providers.json'),
      JSON.stringify({
        activeId: 'proxy-no-betas',
        providers: [
          {
            id: 'proxy-no-betas',
            presetId: 'custom',
            name: 'Proxy No Betas',
            apiFormat: 'anthropic',
            apiKey: 'sk-test',
            baseUrl: 'https://proxy.example.com',
            disableExperimentalBetas: true,
            models: {
              main: 'claude-opus-5-5',
              haiku: 'claude-haiku-4-5',
              sonnet: 'claude-sonnet-5-5',
              opus: 'claude-opus-5-5',
            },
          },
          {
            id: 'openai-third-party',
            presetId: 'custom',
            name: 'OpenAI Third Party',
            apiFormat: 'openai',
            apiKey: 'sk-openai',
            baseUrl: 'https://api.openai.com/v1',
            models: {
              main: 'gpt-5.4',
              haiku: 'gpt-5.4',
              sonnet: 'gpt-5.4',
              opus: 'gpt-5.4',
            },
          },
          {
            id: 'anthropic-ok',
            presetId: 'custom',
            name: 'Anthropic Direct',
            apiFormat: 'anthropic',
            apiKey: 'sk-ant',
            baseUrl: 'https://api.anthropic.com',
            models: {
              main: 'claude-opus-5-5',
              haiku: 'claude-haiku-4-5',
              sonnet: 'claude-sonnet-5-5',
              opus: 'claude-opus-5-5',
            },
          },
        ],
      }),
      'utf-8',
    )

    const service = new ConversationService() as any
    const noBetasEnv = (await service.buildChildEnv(tmpDir, undefined, { providerId: 'proxy-no-betas' })) as Record<string, string>
    expect(noBetasEnv.CLAUDE_CODE_DISABLE_FAST_MODE).toBe('1')

    const openaiEnv = (await service.buildChildEnv(tmpDir, undefined, { providerId: 'openai-third-party' })) as Record<string, string>
    expect(openaiEnv.CLAUDE_CODE_DISABLE_FAST_MODE).toBe('1')

    const anthropicEnv = (await service.buildChildEnv(tmpDir, undefined, { providerId: 'anthropic-ok' })) as Record<string, string>
    expect(anthropicEnv.CLAUDE_CODE_DISABLE_FAST_MODE).toBeUndefined()
  })

  test('setFastModeForActiveSessions skips ineligible sessions and notifies eligible Claude sessions', () => {
    const service = new ConversationService() as any
    const eligibleWrites: string[] = []
    const ineligibleWrites: string[] = []
    service.sessions.set('eligible-sess', {
      claudeFastModeEligible: true,
      sdkSocket: { send: (chunk: string) => eligibleWrites.push(chunk) },
      pendingOutbound: [],
    })
    service.sessions.set('ineligible-sess', {
      claudeFastModeEligible: false,
      sdkSocket: { send: (chunk: string) => ineligibleWrites.push(chunk) },
      pendingOutbound: [],
    })

    const count = service.setFastModeForActiveSessions(true)
    expect(count).toBe(1)
    expect(eligibleWrites.length).toBe(1)
    expect(JSON.parse(eligibleWrites[0]!)).toMatchObject({
      type: 'control_request',
      request: { subtype: 'set_fast_mode', enabled: true },
    })
    expect(ineligibleWrites).toHaveLength(0)
  })

  test('requestControl keeps full response timeout budget after slow SDK channel attach', async () => {
    const service = new ConversationService() as any
    const sessionId = 'slow-attach-control'
    const session: any = {
      outputCallbacks: [],
      sdkMessages: [],
      sdkMessageBytes: 0,
      seenSdkMessageUuids: new Set<string>(),
      sdkSocket: null,
      pendingOutbound: [],
      initMessage: null,
      pendingPermissionRequests: new Map(),
      pendingControlRequests: new Map(),
      stdoutLines: [],
      stderrLines: [],
    }
    service.sessions.set(sessionId, session)

    const socket = {
      send(raw: string) {
        const msg = JSON.parse(raw)
        if (msg.type === 'control_request') {
          setTimeout(() => {
            for (const cb of [...session.outputCallbacks]) {
              cb({
                type: 'control_response',
                response: {
                  subtype: 'success',
                  request_id: msg.request_id,
                  response: { model: 'deepseek-v4.1-flash' },
                },
              })
            }
          }, 90)
        }
      },
    }

    // Consume ~160ms of a 200ms timeout waiting for the SDK socket to attach,
    // then take 90ms to reply. Decoupled budgets succeed; shared budget starves to ~40ms and times out.
    setTimeout(() => {
      service.attachSdkConnection(sessionId, socket)
    }, 160)

    const result = await service.requestControl(
      sessionId,
      { subtype: 'set_model', model: 'deepseek-v4.1-flash' },
      200,
    )
    expect(result).toEqual({ model: 'deepseek-v4.1-flash' })
  })

  test('requestControl records wait_channel_ready phase when SDK socket never attaches', async () => {
    const service = new ConversationService() as any
    const sessionId = 'never-attached-control'
    const session: any = {
      outputCallbacks: [],
      sdkMessages: [],
      sdkMessageBytes: 0,
      seenSdkMessageUuids: new Set<string>(),
      sdkSocket: null,
      pendingOutbound: [],
      initMessage: null,
      pendingPermissionRequests: new Map(),
      pendingControlRequests: new Map(),
      stdoutLines: [],
      stderrLines: [],
    }
    service.sessions.set(sessionId, session)

    await expect(service.requestControl(
      sessionId,
      { subtype: 'set_model', model: 'deepseek-v4.1-flash' },
      30,
    )).rejects.toThrow('Timed out waiting for CLI control channel to become ready')

    expect(session.lastControlFailure).toMatchObject({
      subtype: 'set_model',
      phase: 'wait_channel_ready',
      sdkConnected: false,
    })
  })

  test('detachSdkConnection rejects in-flight control requests promptly on unexpected SDK disconnect', async () => {
    const service = new ConversationService() as any
    const sessionId = 'unexpected-ws-disconnect'
    const sent: string[] = []
    const session: any = {
      proc: { kill() {}, exited: new Promise<number>(() => {}) },
      outputCallbacks: [],
      sdkMessages: [],
      sdkMessageBytes: 0,
      seenSdkMessageUuids: new Set<string>(),
      sdkSocket: { send: (raw: string) => sent.push(raw) },
      pendingOutbound: [],
      initMessage: null,
      pendingPermissionRequests: new Map(),
      pendingControlRequests: new Map(),
      stdoutLines: [],
      stderrLines: ['worker stalled before disconnect'],
    }
    service.sessions.set(sessionId, session)

    const startedAt = Date.now()
    const pending = service.requestControl(
      sessionId,
      { subtype: 'set_model', model: 'deepseek-v4.1-flash' },
      4_000,
    )
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(sent).toHaveLength(1)

    service.detachSdkConnection(sessionId, session.sdkSocket, { code: 1006, reason: '' })

    await expect(pending).rejects.toThrow(/CLI SDK connection closed.*1006/)
    expect(Date.now() - startedAt).toBeLessThan(1_500)
    expect(session.pendingControlRequests.size).toBe(0)
    expect(session.outputCallbacks).toHaveLength(0)
  })

  test('detachSdkConnection ignores a stale socket and keeps in-flight control requests on the replacement socket', async () => {
    const service = new ConversationService() as any
    const sessionId = 'stale-socket-control'
    const firstSocket = { send() {} }
    const replacementSocket = {
      send(raw: string) {
        const msg = JSON.parse(raw)
        if (msg.type === 'control_request') {
          setTimeout(() => {
            for (const cb of [...session.outputCallbacks]) {
              cb({
                type: 'control_response',
                response: { subtype: 'success', request_id: msg.request_id, response: { ok: true } },
              })
            }
          }, 30)
        }
      },
    }
    const session: any = {
      outputCallbacks: [],
      sdkMessages: [],
      sdkMessageBytes: 0,
      seenSdkMessageUuids: new Set<string>(),
      sdkSocket: null,
      pendingOutbound: [],
      initMessage: null,
      pendingPermissionRequests: new Map(),
      pendingControlRequests: new Map(),
      stdoutLines: [],
      stderrLines: [],
    }
    service.sessions.set(sessionId, session)
    service.attachSdkConnection(sessionId, firstSocket)
    service.attachSdkConnection(sessionId, replacementSocket)

    const pending = service.requestControl(sessionId, { subtype: 'set_model', model: 'm' }, 1_000)
    service.detachSdkConnection(sessionId, firstSocket, { code: 1006, reason: '' })
    await expect(pending).resolves.toEqual({ ok: true })
  })

  test('requestControl rejects immediately if the SDK socket drops during beforeSend', async () => {
    const service = new ConversationService() as any
    const sessionId = 'disconnect-during-before-send'
    const socket = { send() {} }
    const session: any = {
      outputCallbacks: [],
      sdkMessages: [],
      sdkMessageBytes: 0,
      seenSdkMessageUuids: new Set<string>(),
      sdkSocket: null,
      pendingOutbound: [],
      initMessage: null,
      pendingPermissionRequests: new Map(),
      pendingControlRequests: new Map(),
      stdoutLines: [],
      stderrLines: [],
    }
    service.sessions.set(sessionId, session)
    service.attachSdkConnection(sessionId, socket)

    await expect(service.requestControl(
      sessionId,
      { subtype: 'set_model', model: 'm' },
      1_000,
      undefined,
      () => true,
      async () => {
        service.detachSdkConnection(sessionId, socket, { code: 1006, reason: '' })
        return true
      },
    )).rejects.toThrow(/CLI SDK connection closed.*1006/)

    expect(session.lastControlFailure).toMatchObject({
      subtype: 'set_model',
      phase: 'send',
      sdkConnected: false,
    })
  })

  test('stopSessionAndWait records captured output and control phase diagnostics even when controlRevoked suppresses handleProcessExit', async () => {
    const record = spyOn(diagnosticsService, 'recordEvent').mockResolvedValue({ ok: true } as never)
    const errorLog = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const service = new ConversationService() as any
      const sessionId = 'timed-out-worker-stop'
      let resolveExit!: (code: number) => void
      const exited = new Promise<number>((resolve) => { resolveExit = resolve })
      const outputs: unknown[] = []
      const proc = {
        pid: 42424,
        exitCode: null as number | null,
        exited,
        kill: () => {
          proc.exitCode = 1
          resolveExit(1)
          void service.handleProcessExit(sessionId, proc, 1)
        },
      }
      const session: any = {
        proc,
        startedAt: Date.now() - 500,
        sdkConnectedAt: Date.now() - 350,
        lastSdkDisconnect: { at: Date.now() - 10, code: 1006 },
        lastControlFailure: {
          subtype: 'set_model',
          phase: 'wait_response',
          channelWaitMs: 120,
          responseWaitMs: 30_000,
          sdkConnected: true,
          sdkConnectedAt: Date.now() - 350,
          lastSdkDisconnect: null,
        },
        workDir: tmpDir,
        permissionMode: 'default',
        outputCallbacks: [(msg: unknown) => outputs.push(msg)],
        sdkMessages: [{ type: 'system', subtype: 'init' }],
        sdkMessageBytes: 0,
        seenSdkMessageUuids: new Set<string>(),
        sdkSocket: { send() {} },
        pendingOutbound: [],
        initMessage: null,
        pendingPermissionRequests: new Map(),
        pendingControlRequests: new Map(),
        stdoutLines: ['worker booted'],
        stderrLines: ['slow SessionStart hook warning'],
        outputDrain: Promise.resolve(),
      }
      service.sessions.set(sessionId, session)

      let capturedSnapshot: any
      await service.stopSessionAndWait(sessionId, 1_000, {
        requireExit: true,
        failureDiagnostic: {
          eventType: 'team_worker_start_failed',
          summary: 'Team worker worker failed during set_model: Timed out waiting for set_model response',
          details: { teamName: 'repro-2163', memberName: 'worker', phase: 'set_model' },
          onCaptured: (snapshot: unknown) => { capturedSnapshot = snapshot },
        },
      })

      expect(service.hasSession(sessionId)).toBe(false)
      // handleProcessExit still suppressed spurious runtime error turn under controlRevoked = true.
      expect(outputs).toEqual([])
      expect(capturedSnapshot).toMatchObject({
        exitCode: 1,
        pid: 42424,
        sdkConnected: true,
        stdoutLineCount: 1,
        stderrLineCount: 1,
      })
      expect(capturedSnapshot.capturedOutput).toContain('slow SessionStart hook warning')
      expect(capturedSnapshot.capturedOutput).toContain('worker booted')
      expect(record).toHaveBeenCalledWith(expect.objectContaining({
        type: 'team_worker_start_failed',
        severity: 'error',
        sessionId,
        details: expect.objectContaining({
          teamName: 'repro-2163',
          memberName: 'worker',
          phase: 'set_model',
          exitCode: 1,
          sdkConnected: true,
          controlFailure: expect.objectContaining({
            subtype: 'set_model',
            phase: 'wait_response',
            channelWaitMs: 120,
            responseWaitMs: 30_000,
          }),
          capturedOutput: expect.stringContaining('slow SessionStart hook warning'),
        }),
      }))
      expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('controlPhase=wait_response'))
    } finally {
      record.mockRestore()
      errorLog.mockRestore()
    }
  })
})

function sanitizeMemoryPath(value: string): string {
  return value.replace(/[^a-zA-Z0-9]/g, '-')
}
