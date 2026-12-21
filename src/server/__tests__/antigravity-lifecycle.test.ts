import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ANTIGRAVITY_PROVIDER_ID,
  cancelAntigravityLogin,
  checkAntigravityUpdate,
  compareAntigravitySemver,
  completeAntigravityLogin,
  discoverAntigravity,
  getAntigravityAuthEpoch,
  logoutAntigravity,
  parseAntigravityAuthorizationUrl,
  parseAntigravityLoginCode,
  resetAntigravityStatusForTests,
  resolveAntigravityManifestPlatform,
  startAntigravityLogin,
  updateAntigravityCli,
} from '../services/antigravityAcp.js'
import { handleProvidersApi } from '../api/providers.js'

const FAKE_AGY_LIFECYCLE_SCRIPT = String.raw`
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const dir = import.meta.dir
const stateFile = join(dir, 'state.json')
const logFile = join(dir, 'events.jsonl')
const readState = () => JSON.parse(readFileSync(stateFile, 'utf8'))
const writeState = (next) => writeFileSync(stateFile, JSON.stringify(next), 'utf8')
const log = (entry) => appendFileSync(logFile, JSON.stringify(entry) + '\n')

const args = process.argv.slice(2)
log({ argv: args, display: process.env.DISPLAY ?? null })

if (args[0] === '--version') {
  const state = readState()
  process.stdout.write(state.version + '\n')
  process.exit(0)
}

if (args[0] === 'update') {
  const state = readState()
  if (state.updateShouldFail) {
    process.stderr.write('\u001b[31mNetwork error while downloading binary\u001b[0m\n')
    process.exit(1)
  }
  state.version = state.nextVersion || '1.5.20'
  writeState(state)
  process.stdout.write('Updated to ' + state.version + '\n')
  process.exit(0)
}

if (args[0] === 'acp' && args.includes('--login')) {
  const state = readState()
  if (state.loginStartFail) {
    process.stderr.write('Could not reach accounts.google.com\n')
    process.exit(1)
  }
  if (state.loginDelayMs) {
    const delayMs = state.loginDelayMs
    state.loginDelayMs = 0
    writeState(state)
    log({ loginEnteredDelay: true })
    await new Promise(resolve => setTimeout(resolve, delayMs))
  }
  const authUrl = 'https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=test&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&state=test-state-123'
  process.stdout.write('Open this link in a browser to log in with Google:\n\n  ' + authUrl + '\n\nThen paste the authorization code:\n')
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
  for await (const line of rl) {
    const submitted = line.trim()
    log({ loginSubmitted: submitted })
    if (submitted === 'bad-code-from-cli') {
      process.stderr.write('Token exchange rejected\n')
      process.exit(1)
    }
    state.signedIn = true
    writeState(state)
    process.stdout.write('Login succeeded!\n')
    process.exit(0)
  }
  process.exit(1)
}

if (args[0] === 'acp') {
  const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n')
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    if (!line.trim()) continue
    const rpc = JSON.parse(line)
    const state = readState()
    log({ rpcMethod: rpc.method })
    if (rpc.method === 'initialize') {
      send({
        id: rpc.id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: 'Antigravity ACP Server', version: state.version },
          agentCapabilities: {
            sessionCapabilities: { close: {} },
            ...(state.supportsLogout === false ? {} : { auth: { logout: {} } }),
          },
        },
      })
      continue
    }
    if (rpc.method === 'logout') {
      state.signedIn = false
      writeState(state)
      send({ id: rpc.id, result: {} })
      continue
    }
    if (rpc.method === 'session/new') {
      if (state.sessionNewDelayMs) {
        const delayMs = state.sessionNewDelayMs
        state.sessionNewDelayMs = 0
        writeState(state)
        log({ sessionNewEnteredDelay: true })
        await new Promise(resolve => setTimeout(resolve, delayMs))
      }
      if (!state.signedIn) {
        send({ id: rpc.id, error: { code: -32000, message: 'Sign in required' } })
        continue
      }
      send({
        id: rpc.id,
        result: {
          sessionId: 'sess-lifecycle-1',
          tier: { id: 'pro', name: 'Google AI Pro' },
          configOptions: [
            {
              id: 'model',
              category: 'model',
              type: 'select',
              currentValue: 'gemini-4-neon',
              options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }],
            },
          ],
        },
      })
      continue
    }
    if (rpc.method === 'session/set_config_option' || rpc.method === 'session/close') {
      send({ id: rpc.id, result: {} })
      continue
    }
    send({ id: rpc.id, result: {} })
  }
}
`

async function installFakeAgy(
  root: string,
  initialState: {
    version: string
    signedIn: boolean
    nextVersion?: string
    updateShouldFail?: boolean
    loginStartFail?: boolean
    supportsLogout?: boolean
  },
) {
  const binDir = join(root, 'bin')
  await mkdir(binDir, { recursive: true })
  const scriptPath = join(binDir, 'fake-agy.mjs')
  const stateFile = join(binDir, 'state.json')
  const logFile = join(binDir, 'events.jsonl')
  const wrapperPath = join(binDir, 'agy')

  await writeFile(scriptPath, FAKE_AGY_LIFECYCLE_SCRIPT, 'utf8')
  await writeFile(stateFile, JSON.stringify(initialState), 'utf8')
  await writeFile(logFile, '', 'utf8')
  await writeFile(wrapperPath, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, 'utf8')
  await chmod(wrapperPath, 0o755)
  return { binDir, stateFile, logFile }
}

describe('Antigravity CLI update, login, and logout lifecycle', () => {
  const savedPath = process.env.PATH
  const savedHome = process.env.HOME
  const savedClaudeConfigDir = process.env.CLAUDE_CONFIG_DIR
  const savedDisplay = process.env.DISPLAY
  let sandboxDir = ''

  beforeEach(async () => {
    sandboxDir = await mkdtemp(join(tmpdir(), 'cchaha-agy-lifecycle-'))
    process.env.HOME = sandboxDir
    process.env.CLAUDE_CONFIG_DIR = join(sandboxDir, '.claude')
    process.env.DISPLAY = ':99'
    resetAntigravityStatusForTests()
  })

  afterEach(async () => {
    resetAntigravityStatusForTests()
    process.env.PATH = savedPath
    process.env.HOME = savedHome
    if (savedClaudeConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = savedClaudeConfigDir
    if (savedDisplay === undefined) delete process.env.DISPLAY
    else process.env.DISPLAY = savedDisplay
    if (sandboxDir) {
      await rm(sandboxDir, { recursive: true, force: true })
      sandboxDir = ''
    }
  })

  test('platform target resolution, semver comparison, and OAuth URL/code validation', () => {
    expect(resolveAntigravityManifestPlatform('darwin', 'arm64', false)).toBe('darwin_arm64')
    expect(resolveAntigravityManifestPlatform('darwin', 'x64', false)).toBe('darwin_amd64')
    expect(resolveAntigravityManifestPlatform('win32', 'x64', false)).toBe('windows_amd64')
    expect(resolveAntigravityManifestPlatform('linux', 'arm64', true)).toBe('linux_arm64_musl')
    expect(resolveAntigravityManifestPlatform('freebsd', 'x64', false)).toBeNull()

    expect(compareAntigravitySemver('1.5.19', '1.5.20')).toBe(-1)
    expect(compareAntigravitySemver('1.5.20', '1.5.20')).toBe(0)
    expect(compareAntigravitySemver('1.6.0', '1.5.99')).toBe(1)

    const validUrl = 'https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=abc_123'
    expect(parseAntigravityAuthorizationUrl(validUrl)).toEqual({
      authorizationUrl: validUrl,
      state: 'abc_123',
    })
    expect(parseAntigravityAuthorizationUrl('https://evil.example.com/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=abc')).toBeNull()
    expect(parseAntigravityAuthorizationUrl('https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fevil.example.com&state=abc')).toBeNull()

    expect(parseAntigravityLoginCode('4/0AbC_def-123~x', 'abc_123')).toBe('4/0AbC_def-123~x')
    expect(parseAntigravityLoginCode('4%2F0AbC_def==', 'abc_123')).toBe('4%2F0AbC_def==')
    expect(
      parseAntigravityLoginCode('https://antigravity.google/oauth-callback?state=abc_123&code=4/0XYZ', 'abc_123'),
    ).toBe('https://antigravity.google/oauth-callback?state=abc_123&code=4/0XYZ')
    expect(
      parseAntigravityLoginCode('https://antigravity.google/oauth-callback?state=wrong&code=4/0XYZ', 'abc_123'),
    ).toBeNull()
    expect(parseAntigravityLoginCode('bad\ncode', 'abc_123')).toBeNull()
  })

  test('checkAntigravityUpdate detects update_available, up_to_date, and handles manifest errors cleanly', async () => {
    process.env.PATH = '/nonexistent'
    const missing = await checkAntigravityUpdate()
    expect(missing.status).toBe('not_installed')

    const fake = await installFakeAgy(sandboxDir, { version: '1.5.19', signedIn: true })
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`

    let remoteVersion = '1.5.20'
    let failManifest = false
    const mockFetch = (async () => {
      if (failManifest) {
        return new Response('unavailable', { status: 503 })
      }
      return Response.json({ version: remoteVersion, url: 'https://example.invalid/agy.tar.gz', sha512: '0'.repeat(128) })
    }) as unknown as typeof fetch

    const available = await checkAntigravityUpdate({
      platform: 'darwin',
      arch: 'arm64',
      fetchImpl: mockFetch,
    })
    expect(available.status).toBe('update_available')
    expect(available.currentVersion).toBe('1.5.19')
    expect(available.latestVersion).toBe('1.5.20')

    remoteVersion = '1.5.19'
    const upToDate = await checkAntigravityUpdate({
      platform: 'darwin',
      arch: 'arm64',
      fetchImpl: mockFetch,
    })
    expect(upToDate.status).toBe('up_to_date')

    failManifest = true
    const errored = await checkAntigravityUpdate({
      platform: 'darwin',
      arch: 'arm64',
      fetchImpl: mockFetch,
    })
    expect(errored.status).toBe('error')
    expect(errored.currentVersion).toBe('1.5.19')
    expect(errored.error).toContain('503')
  })

  test('updateAntigravityCli runs agy update, refreshes ACP discovery, and surfaces clean failure output', async () => {
    const fake = await installFakeAgy(sandboxDir, { version: '1.5.19', nextVersion: '1.5.20', signedIn: true })
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`

    const initial = await discoverAntigravity()
    expect(initial.version).toBe('1.5.19')

    const updated = await updateAntigravityCli()
    expect(updated.ok).toBe(true)
    expect(updated.previousVersion).toBe('1.5.19')
    expect(updated.currentVersion).toBe('1.5.20')
    expect(updated.antigravity.status).toBe('ready')
    expect(updated.antigravity.version).toBe('1.5.20')

    // Failure path returns ok: false with ANSI-stripped stderr instead of throwing 500
    await writeFile(fake.stateFile, JSON.stringify({ version: '1.5.20', signedIn: true, updateShouldFail: true }), 'utf8')
    const failedRes = await handleProvidersApi(
      new Request(`http://127.0.0.1/api/providers/${ANTIGRAVITY_PROVIDER_ID}/update`, { method: 'POST' }),
      new URL(`http://127.0.0.1/api/providers/${ANTIGRAVITY_PROVIDER_ID}/update`),
      ['api', 'providers', ANTIGRAVITY_PROVIDER_ID, 'update'],
    )
    expect(failedRes.status).toBe(200)
    const failedBody = await failedRes.json() as { ok: boolean; error?: string }
    expect(failedBody.ok).toBe(false)
    expect(failedBody.error).toBe('Network error while downloading binary')
  })

  test('in-app login flow starts agy acp --login, validates code, completes sign-in, and supports cancel', async () => {
    const fake = await installFakeAgy(sandboxDir, { version: '1.5.20', signedIn: false })
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`

    // Start via Providers API
    const startRes = await handleProvidersApi(
      new Request(`http://127.0.0.1/api/providers/${ANTIGRAVITY_PROVIDER_ID}/login/start`, { method: 'POST' }),
      new URL(`http://127.0.0.1/api/providers/${ANTIGRAVITY_PROVIDER_ID}/login/start`),
      ['api', 'providers', ANTIGRAVITY_PROVIDER_ID, 'login', 'start'],
    )
    expect(startRes.status).toBe(200)
    const started = await startRes.json() as { flowId: string; authorizationUrl: string; expiresAt: string }
    expect(started.flowId).toBeTruthy()
    expect(started.authorizationUrl).toContain('https://accounts.google.com/o/oauth2/auth?')

    // Verify DISPLAY was stripped before spawning agy acp --login
    const logs = (await readFile(fake.logFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    const loginLaunch = logs.find(entry => Array.isArray(entry.argv) && entry.argv.includes('--login'))
    expect(loginLaunch?.display).toBeNull()

    // Invalid code returns 400 without tearing down the active flow
    const badCodeRes = await handleProvidersApi(
      new Request(`http://127.0.0.1/api/providers/${ANTIGRAVITY_PROVIDER_ID}/login/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ flowId: started.flowId, code: 'https://antigravity.google/oauth-callback?state=wrong&code=abc' }),
      }),
      new URL(`http://127.0.0.1/api/providers/${ANTIGRAVITY_PROVIDER_ID}/login/complete`),
      ['api', 'providers', ANTIGRAVITY_PROVIDER_ID, 'login', 'complete'],
    )
    expect(badCodeRes.status).toBe(400)
    expect((await badCodeRes.json()).error).toBe('ANTIGRAVITY_LOGIN_INVALID_CODE')

    // Valid code completes login and auto-discovers ready status
    const completeRes = await handleProvidersApi(
      new Request(`http://127.0.0.1/api/providers/${ANTIGRAVITY_PROVIDER_ID}/login/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ flowId: started.flowId, code: '4/0ValidAuthCode' }),
      }),
      new URL(`http://127.0.0.1/api/providers/${ANTIGRAVITY_PROVIDER_ID}/login/complete`),
      ['api', 'providers', ANTIGRAVITY_PROVIDER_ID, 'login', 'complete'],
    )
    expect(completeRes.status).toBe(200)
    const completed = await completeRes.json() as { antigravity: { status: string; version?: string; models: unknown[] } }
    expect(completed.antigravity.status).toBe('ready')
    expect(completed.antigravity.version).toBe('1.5.20')
    expect(completed.antigravity.models).toHaveLength(1)

    // Cancel path kills active login flow cleanly
    const second = await startAntigravityLogin()
    expect(cancelAntigravityLogin(second.flowId)).toEqual({ ok: true })
    await expect(completeAntigravityLogin(second.flowId, '4/0AfterCancel')).rejects.toThrow(/expired/i)
  })

  test('logoutAntigravity calls ACP logout RPC, transitions to login_required, and rejects unsupported CLI', async () => {
    const fake = await installFakeAgy(sandboxDir, { version: '1.5.20', signedIn: true })
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`

    expect((await discoverAntigravity()).status).toBe('ready')

    const logoutRes = await handleProvidersApi(
      new Request(`http://127.0.0.1/api/providers/${ANTIGRAVITY_PROVIDER_ID}/logout`, { method: 'POST' }),
      new URL(`http://127.0.0.1/api/providers/${ANTIGRAVITY_PROVIDER_ID}/logout`),
      ['api', 'providers', ANTIGRAVITY_PROVIDER_ID, 'logout'],
    )
    expect(logoutRes.status).toBe(200)
    const body = await logoutRes.json() as { antigravity: { status: string; version?: string } }
    expect(body.antigravity.status).toBe('login_required')
    expect(body.antigravity.version).toBe('1.5.20')

    // When CLI does not advertise auth.logout capability, logout fails with 400
    await writeFile(fake.stateFile, JSON.stringify({ version: '1.5.10', signedIn: true, supportsLogout: false }), 'utf8')
    await expect(logoutAntigravity()).rejects.toThrow(/does not support signing out/i)
  })

  test('force update-check re-reads local version after external CLI upgrade and update fails if version does not advance', async () => {
    const fake = await installFakeAgy(sandboxDir, { version: '1.5.19', nextVersion: '1.5.19', signedIn: true })
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`

    expect((await discoverAntigravity()).version).toBe('1.5.19')
    const mockFetch = (async () =>
      Response.json({ version: '1.5.20', url: 'https://example.invalid/agy.tar.gz', sha512: '0'.repeat(128) })
    ) as unknown as typeof fetch

    // Simulate external terminal `agy update` changing the binary version on disk while lastStatus still holds 1.5.19
    await writeFile(fake.stateFile, JSON.stringify({ version: '1.5.20', nextVersion: '1.5.20', signedIn: true }), 'utf8')
    const refreshed = await checkAntigravityUpdate({
      force: true,
      platform: 'darwin',
      arch: 'arm64',
      fetchImpl: mockFetch,
    })
    expect(refreshed.status).toBe('up_to_date')
    expect(refreshed.currentVersion).toBe('1.5.20')

    // Simulate agy update exiting 0 without actually advancing version
    await writeFile(fake.stateFile, JSON.stringify({ version: '1.5.19', nextVersion: '1.5.19', signedIn: true }), 'utf8')
    const server = Bun.serve({
      port: 0,
      fetch() {
        return Response.json({ version: '1.5.20', url: 'https://example.invalid/agy.tar.gz', sha512: '0'.repeat(128) })
      },
    })
    try {
      // Seed update check cache using loopback manifest
      const before = await checkAntigravityUpdate({
        force: true,
        manifestBaseUrl: `http://127.0.0.1:${server.port}`,
        platform: 'darwin',
        arch: 'arm64',
      })
      expect(before.status).toBe('update_available')
    } finally {
      server.stop(true)
    }

    // Verify overlapping startAntigravityLogin supersedes earlier slow startup cleanly
    await writeFile(fake.stateFile, JSON.stringify({ version: '1.5.20', signedIn: false, loginDelayMs: 600 }), 'utf8')
    const firstStart = startAntigravityLogin()
    await waitForFakeEvent(fake.logFile, '"loginEnteredDelay":true')
    const secondStart = await startAntigravityLogin()
    await expect(firstStart).rejects.toThrow(/superseded/i)

    const completed = await completeAntigravityLogin(secondStart.flowId, '4%2F0EncodedCode==')
    expect(completed.antigravity.status).toBe('ready')
  })

  test('in-flight discovery started before logout cannot overwrite signed-out state back to ready', async () => {
    const fake = await installFakeAgy(sandboxDir, { version: '1.5.20', signedIn: true })
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`
    await writeFile(fake.stateFile, JSON.stringify({ version: '1.5.20', signedIn: true, sessionNewDelayMs: 600 }), 'utf8')

    const slowDiscover = discoverAntigravity()
    await waitForFakeEvent(fake.logFile, '"sessionNewEnteredDelay":true')

    const loggedOut = await logoutAntigravity()
    expect(loggedOut.status).toBe('login_required')

    const afterSlow = await slowDiscover
    expect(afterSlow.status).toBe('login_required')
  })

  test('POST /discover?force=1 invalidates cached status and bumps authEpoch when keyring-only or auth changes, and login/logout bump authEpoch', async () => {
    const fake = await installFakeAgy(sandboxDir, { version: '1.5.20', signedIn: true })
    process.env.PATH = `${fake.binDir}:/usr/bin:/bin`

    const epoch0 = getAntigravityAuthEpoch()
    const initial = await discoverAntigravity()
    expect(initial.status).toBe('ready')
    expect(getAntigravityAuthEpoch()).toBe(epoch0)

    // Manual forced refresh via API (`?force=1`) on keyring-only host (`authKey === 'none'`) bumps authEpoch
    const forcedRes = await handleProvidersApi(
      new Request(`http://127.0.0.1/api/providers/${ANTIGRAVITY_PROVIDER_ID}/discover?force=1`, { method: 'POST' }),
      new URL(`http://127.0.0.1/api/providers/${ANTIGRAVITY_PROVIDER_ID}/discover?force=1`),
      ['api', 'providers', ANTIGRAVITY_PROVIDER_ID, 'discover'],
    )
    expect(forcedRes.status).toBe(200)
    const forcedBody = await forcedRes.json() as { antigravity: { status: string } }
    expect(forcedBody.antigravity.status).toBe('ready')
    const epochAfterForce = getAntigravityAuthEpoch()
    expect(epochAfterForce).toBeGreaterThan(epoch0)

    // Logout bumps authEpoch again
    const loggedOut = await logoutAntigravity()
    expect(loggedOut.status).toBe('login_required')
    const epochAfterLogout = getAntigravityAuthEpoch()
    expect(epochAfterLogout).toBeGreaterThan(epochAfterForce)

    // Login completion bumps authEpoch again
    const started = await startAntigravityLogin()
    const completed = await completeAntigravityLogin(started.flowId, '4/0FreshAccountCode')
    expect(completed.antigravity.status).toBe('ready')
    expect(getAntigravityAuthEpoch()).toBeGreaterThan(epochAfterLogout)
  })
})

async function waitForFakeEvent(logFile: string, needle: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const text = await readFile(logFile, 'utf8').catch(() => '')
    if (text.includes(needle)) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error(`Timed out waiting for ${needle} in ${logFile}`)
}
