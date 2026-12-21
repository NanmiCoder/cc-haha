import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  getCwdState,
  getOriginalCwd,
  setCwdState,
  setOriginalCwd,
} from '../../bootstrap/state.js'
import { startServer, stopServerRuntimeForShutdown } from '../index.js'
import {
  clearFilesystemAccessRootsForTests,
  registerFilesystemAccessRoot,
} from '../services/filesystemAccessRoots.js'
import { H5AccessService } from '../services/h5AccessService.js'
import { ProviderService } from '../services/providerService.js'
import { sessionService } from '../services/sessionService.js'
import { hasPowerActivityLeases, releasePowerActivityLease } from '../services/powerActivityLease.js'
import { sendToSession } from '../ws/handler.js'

let server: ReturnType<typeof Bun.serve> | undefined
let baseUrl = ''
let wsBaseUrl = ''
let lanBaseUrl = ''
let lanWsBaseUrl = ''
let tmpDir = ''
let originalConfigDir: string | undefined
let originalAnthropicApiKey: string | undefined
let originalH5DistDir: string | undefined
let originalClaudeAppRoot: string | undefined
let originalServerAuthRequired: string | undefined
let originalLocalAccessToken: string | undefined
let originalTrustedRendererOrigin: string | undefined
let originalPetAccessToken: string | undefined
let originalServerPort = 3456
let originalCwdState = ''
let originalOriginalCwd = ''
const PHONE_ORIGIN = 'https://phone.example'
const SERVER_STOP_WAIT_MS = 500

async function waitForServer(url: string): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(url)
      if (response.ok) {
        return
      }
    } catch {}

    await Bun.sleep(50)
  }

  throw new Error(`Timed out waiting for server at ${url}`)
}

function resolvePrivateLanBaseUrl(port: number): string | null {
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal) {
        continue
      }

      if (
        entry.address.startsWith('10.') ||
        entry.address.startsWith('192.168.') ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(entry.address)
      ) {
        return `http://${entry.address}:${port}`
      }
    }
  }

  return null
}

async function startRemoteServer(options: { authRequired?: boolean } = {}): Promise<void> {
  if (options.authRequired) {
    process.env.SERVER_AUTH_REQUIRED = '1'
  } else {
    delete process.env.SERVER_AUTH_REQUIRED
  }

  server = startServer(0, '0.0.0.0')
  const port = server.port
  baseUrl = `http://127.0.0.1:${port}`
  wsBaseUrl = `ws://127.0.0.1:${port}`
  lanBaseUrl = resolvePrivateLanBaseUrl(port) ?? ''
  lanWsBaseUrl = lanBaseUrl.replace(/^http/, 'ws')
  await waitForServer(`${baseUrl}/health`)
}

async function stopRemoteServer(): Promise<void> {
  const runningServer = server
  server = undefined
  await stopServerRuntimeForShutdown({ waitForCli: false })
  if (!runningServer) return

  let timeout: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    runningServer.stop(true),
    new Promise<void>((resolve) => {
      timeout = setTimeout(resolve, SERVER_STOP_WAIT_MS)
    }),
  ])
  if (timeout) clearTimeout(timeout)
}

async function restartRemoteServer(options: { authRequired?: boolean } = {}): Promise<void> {
  await stopRemoteServer()
  await startRemoteServer(options)
}

function makeUpgradeHeaders(origin?: string): HeadersInit {
  return {
    Connection: 'Upgrade',
    Upgrade: 'websocket',
    ...(origin ? { Origin: origin } : {}),
  }
}

function spoofedLoopbackHeaders(port: string): Record<string, string> {
  return {
    Host: `127.0.0.1:${port}`,
    Origin: 'http://127.0.0.1:5179',
  }
}

function localFileUrl(base: string, absPath: string): string {
  const normalized = absPath.replace(/\\/g, '/')
  const rooted = normalized.startsWith('/') ? normalized : `/${normalized}`
  const encoded = rooted
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return `${base}/local-file${encoded}`
}

async function enableH5Access(options: {
  allowedOrigins?: string[]
  publicBaseUrl?: string | null
} = {}): Promise<string> {
  const service = new H5AccessService()
  if (options.allowedOrigins || options.publicBaseUrl !== undefined) {
    await service.updateSettings({
      allowedOrigins: options.allowedOrigins,
      publicBaseUrl: options.publicBaseUrl,
    })
  }
  const { token } = await service.enable()
  if (options.allowedOrigins || options.publicBaseUrl !== undefined) {
    await service.updateSettings({
      allowedOrigins: options.allowedOrigins,
      publicBaseUrl: options.publicBaseUrl,
    })
  }
  return token
}

function expectWebSocketOpen(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    let opened = false
    const timeout = setTimeout(() => {
      ws.close()
      reject(new Error(`Timed out opening websocket: ${url}`))
    }, 5000)

    ws.addEventListener('open', () => {
      opened = true
      ws.close()
    })

    ws.addEventListener('close', () => {
      clearTimeout(timeout)
      if (opened) {
        resolve()
      } else {
        reject(new Error(`WebSocket closed before upgrade completed: ${url}`))
      }
    })

    ws.addEventListener('error', () => {
      clearTimeout(timeout)
      reject(new Error(`WebSocket failed to open: ${url}`))
    })
  })
}

function expectWebSocketUpgradeThenClose(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    let opened = false
    const timeout = setTimeout(() => {
      ws.close()
      reject(new Error(`Timed out waiting for websocket close: ${url}`))
    }, 5000)

    ws.addEventListener('open', () => {
      opened = true
    })

    ws.addEventListener('close', () => {
      clearTimeout(timeout)
      if (opened) {
        resolve()
      } else {
        reject(new Error(`WebSocket closed before upgrade completed: ${url}`))
      }
    })

    ws.addEventListener('error', () => {
      clearTimeout(timeout)
      reject(new Error(`WebSocket failed before upgrade completed: ${url}`))
    })
  })
}

const settingsSurfaceEndpoints = [
  { path: '/api/mcp', expected: { servers: [] } },
  { path: '/api/plugins', expected: { plugins: [] } },
  { path: '/api/agents', expectedKey: 'activeAgents' },
] as const

beforeEach(async () => {
  clearFilesystemAccessRootsForTests()
  originalCwdState = getCwdState()
  originalOriginalCwd = getOriginalCwd()
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'h5-access-auth-test-'))
  setOriginalCwd(tmpDir)
  setCwdState(tmpDir)
  registerFilesystemAccessRoot(process.cwd())
  originalConfigDir = process.env.CLAUDE_CONFIG_DIR
  originalAnthropicApiKey = process.env.ANTHROPIC_API_KEY
  originalH5DistDir = process.env.CLAUDE_H5_DIST_DIR
  originalClaudeAppRoot = process.env.CLAUDE_APP_ROOT
  originalServerAuthRequired = process.env.SERVER_AUTH_REQUIRED
  originalLocalAccessToken = process.env.CC_HAHA_LOCAL_ACCESS_TOKEN
  originalTrustedRendererOrigin = process.env.CC_HAHA_TRUSTED_RENDERER_ORIGIN
  delete process.env.CC_HAHA_TRUSTED_RENDERER_ORIGIN
  originalPetAccessToken = process.env.CC_HAHA_PET_ACCESS_TOKEN
  originalServerPort = ProviderService.getServerPort()
  process.env.CLAUDE_CONFIG_DIR = tmpDir
  const h5DistDir = path.join(tmpDir, 'dist')
  process.env.CLAUDE_H5_DIST_DIR = h5DistDir
  delete process.env.ANTHROPIC_API_KEY
  delete process.env.CC_HAHA_LOCAL_ACCESS_TOKEN
  delete process.env.CC_HAHA_PET_ACCESS_TOKEN
  await fs.mkdir(path.join(h5DistDir, 'assets'), { recursive: true })
  await fs.writeFile(
    path.join(h5DistDir, 'index.html'),
    '<!doctype html><html><head><script type="module" src="/assets/app.js"></script></head><body>H5 Shell</body></html>',
    'utf-8',
  )
  await fs.writeFile(path.join(h5DistDir, 'assets/app.js'), 'window.__h5 = true', 'utf-8')
  await startRemoteServer()
})

afterEach(async () => {
  await stopRemoteServer()
  clearFilesystemAccessRootsForTests()
  ProviderService.setServerPort(originalServerPort)
  setOriginalCwd(originalOriginalCwd)
  setCwdState(originalCwdState)

  if (originalConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = originalConfigDir

  if (originalAnthropicApiKey === undefined) delete process.env.ANTHROPIC_API_KEY
  else process.env.ANTHROPIC_API_KEY = originalAnthropicApiKey
  if (originalH5DistDir === undefined) delete process.env.CLAUDE_H5_DIST_DIR
  else process.env.CLAUDE_H5_DIST_DIR = originalH5DistDir
  if (originalClaudeAppRoot === undefined) delete process.env.CLAUDE_APP_ROOT
  else process.env.CLAUDE_APP_ROOT = originalClaudeAppRoot
  if (originalServerAuthRequired === undefined) delete process.env.SERVER_AUTH_REQUIRED
  else process.env.SERVER_AUTH_REQUIRED = originalServerAuthRequired
  if (originalLocalAccessToken === undefined) delete process.env.CC_HAHA_LOCAL_ACCESS_TOKEN
  else process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = originalLocalAccessToken
  if (originalTrustedRendererOrigin === undefined) delete process.env.CC_HAHA_TRUSTED_RENDERER_ORIGIN
  else process.env.CC_HAHA_TRUSTED_RENDERER_ORIGIN = originalTrustedRendererOrigin
  if (originalPetAccessToken === undefined) delete process.env.CC_HAHA_PET_ACCESS_TOKEN
  else process.env.CC_HAHA_PET_ACCESS_TOKEN = originalPetAccessToken

  await fs.rm(tmpDir, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 50,
  })
})

describe('remote H5 auth and CORS integration', () => {
  test('power lease handoff requires the machine token even for a full loopback WebSocket', async () => {
    process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = 'power-auth-fixture'
    const leaseId = 'power-upgrade:message'
    const acquired = await fetch(`${baseUrl}/api/sessions/power-activity-lease`, {
      method: 'POST', headers: { Authorization: 'Bearer power-auth-fixture', 'Content-Type': 'application/json' },
      body: JSON.stringify({ leaseId, active: true }),
    })
    expect(acquired.status).toBe(200)
    async function rejectedCommand(token?: string) {
      await new Promise<void>((resolve, reject) => {
        const socket = new WebSocket(`${wsBaseUrl}/ws/power-auth-test${token ? `?token=${token}` : ''}`)
        const timer = setTimeout(() => { socket.close(); reject(new Error('Power WS fixture timed out')) }, 2_000)
        socket.onopen = () => socket.send(JSON.stringify({ type: 'user_message', content: '/clear extra', powerActivityLeaseId: leaseId }))
        socket.onerror = () => { clearTimeout(timer); socket.close(); reject(new Error('Power WS fixture failed')) }
        socket.onmessage = event => {
          const message = JSON.parse(String(event.data))
          if (message.type !== 'error' || message.code !== 'INVALID_SLASH_COMMAND_ARGS') return
          clearTimeout(timer)
          socket.close()
          resolve()
        }
      })
      await Bun.sleep(0)
    }
    try {
      await rejectedCommand()
      expect(hasPowerActivityLeases()).toBe(true)
      await rejectedCommand('power-auth-fixture')
      expect(hasPowerActivityLeases()).toBe(false)
    } finally {
      releasePowerActivityLease(leaseId)
    }
  })

  test('allows configured dev renderer H5 preflight but requires the process token for requests', async () => {
    process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = 'fixture-desktop-token'
    process.env.CC_HAHA_TRUSTED_RENDERER_ORIGIN = 'http://localhost:1420'
    await restartRemoteServer()
    const headers = {
      Origin: 'http://localhost:1420',
      'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': 'authorization,content-type',
    }
    const preflight = await fetch(`${baseUrl}/api/settings`, { method: 'OPTIONS', headers })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe(headers.Origin)
    const authenticated = await fetch(`${baseUrl}/api/settings`, {
      headers: { Origin: headers.Origin, Authorization: 'Bearer fixture-desktop-token' },
    })
    expect(authenticated.status).toBe(200)
    const unauthenticated = await fetch(`${baseUrl}/api/settings`, { headers: { Origin: headers.Origin } })
    expect(unauthenticated.status).toBe(403)
    for (const origin of ['http://localhost:5173', 'http://127.0.0.1:1420', 'http://localhost:1421', 'http://[::1]:1420']) {
      const response = await fetch(`${baseUrl}/api/settings`, { method: 'OPTIONS', headers: { ...headers, Origin: origin } })
      expect(response.status).toBe(403)
    }
    for (const [endpoint, method] of [
      ['/api/h5-access', 'GET'],
      ['/api/h5-access', 'PUT'],
      ['/api/h5-access/enable', 'POST'],
      ['/api//h5-access', 'PUT'],
      ['/api//h5-access/regenerate/', 'POST'],
    ]) {
      const response = await fetch(`${baseUrl}${endpoint}`, {
        method: 'OPTIONS',
        headers: { ...headers, 'Access-Control-Request-Method': method },
      })
      expect(response.status).toBe(204)
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe(headers.Origin)
    }
    for (const method of ['GET', 'PUT']) {
      const response = await fetch(`${baseUrl}/api/h5-access`, {
        method,
        headers: { Origin: headers.Origin },
      })
      expect(response.status).toBe(403)
    }
    const desktopRead = await fetch(`${baseUrl}/api/h5-access`, {
      headers: { Origin: headers.Origin, Authorization: 'Bearer fixture-desktop-token' },
    })
    expect(desktopRead.status).toBe(200)
    const desktopUpdate = await fetch(`${baseUrl}/api/h5-access`, {
      method: 'PUT',
      headers: {
        Origin: headers.Origin,
        Authorization: 'Bearer fixture-desktop-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ allowedOrigins: [] }),
    })
    expect(desktopUpdate.status).toBe(200)
    for (const origin of ['https://evil.example', 'http://localhost:1421']) {
      const response = await fetch(`${baseUrl}/api/h5-access`, {
        method: 'OPTIONS',
        headers: { ...headers, Origin: origin },
      })
      expect(response.status).toBe(403)
    }
    const proxiedPreflight = await fetch(`${baseUrl}/api/h5-access`, {
      method: 'OPTIONS',
      headers: { ...headers, 'X-Forwarded-For': '192.168.0.44' },
    })
    expect(proxiedPreflight.status).toBe(403)
    const cleanupPreflight = await fetch(`${baseUrl}/api/settings/session-cleanup`, { method: 'OPTIONS', headers })
    expect(cleanupPreflight.status).toBe(403)
  })

  test('rejects loopback preflight when no renderer origin is trusted', async () => {
    process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = 'fixture-desktop-token'
    await restartRemoteServer()

    const response = await fetch(`${baseUrl}/api/settings`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:1420',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'authorization',
      },
    })

    expect(response.status).toBe(403)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull()
  })

  test('serves the packaged H5 shell and static assets from the remote server', async () => {
    const shellResponse = await fetch(`${baseUrl}/`)
    expect(shellResponse.status).toBe(200)
    expect(shellResponse.headers.get('Content-Type')).toContain('text/html')
    await expect(shellResponse.text()).resolves.toContain('H5 Shell')

    const assetResponse = await fetch(`${baseUrl}/assets/app.js`)
    expect(assetResponse.status).toBe(200)
    expect(assetResponse.headers.get('Cache-Control')).toContain('immutable')
    await expect(assetResponse.text()).resolves.toContain('window.__h5')
  })

  test('finds legacy packaged H5 resources under Resources/_up_/dist', async () => {
    const appRoot = path.join(tmpDir, 'Fake.app', 'Contents', 'MacOS')
    const mappedDistDir = path.join(tmpDir, 'Fake.app', 'Contents', 'Resources', '_up_', 'dist')
    delete process.env.CLAUDE_H5_DIST_DIR
    process.env.CLAUDE_APP_ROOT = appRoot

    await fs.mkdir(mappedDistDir, { recursive: true })
    await fs.writeFile(path.join(mappedDistDir, 'index.html'), 'Mapped H5 Shell', 'utf-8')

    const response = await fetch(`${baseUrl}/`)

    expect(response.status).toBe(200)
    await expect(response.text()).resolves.toContain('Mapped H5 Shell')
  })

  test('finds Electron packaged H5 resources from app.asar.unpacked when the sidecar points at app.asar', async () => {
    const asarDistDir = path.join(tmpDir, 'Fake.app', 'Contents', 'Resources', 'app.asar', 'dist')
    const unpackedDistDir = path.join(tmpDir, 'Fake.app', 'Contents', 'Resources', 'app.asar.unpacked', 'dist')
    process.env.CLAUDE_H5_DIST_DIR = asarDistDir

    await fs.mkdir(unpackedDistDir, { recursive: true })
    await fs.writeFile(path.join(unpackedDistDir, 'index.html'), 'Electron H5 Shell', 'utf-8')

    const response = await fetch(`${baseUrl}/`)

    expect(response.status).toBe(200)
    await expect(response.text()).resolves.toContain('Electron H5 Shell')
  })

  test('allows /api/status by default without H5 token or Anthropic key', async () => {
    const response = await fetch(`${baseUrl}/api/status`)

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      status: 'ok',
    })
  })

  test('allows loopback browser capability requests while H5 access is disabled', async () => {
    for (const origin of ['http://127.0.0.1:2024', 'http://localhost:5179', 'http://[::1]:5173']) {
      const response = await fetch(`${baseUrl}/api/status`, {
        headers: { Origin: origin },
      })

      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toMatchObject({
        status: 'ok',
      })
    }
  })

  test('keeps tokenless loopback capabilities working when desktop local auth is configured', async () => {
    // The desktop shell injects a process token, but the browser windows it
    // opens (OAuth success pages, `/preview-fs` links) and local scripts cannot
    // carry it. Loopback must stay trusted on its own.
    process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = 'desktop-local-secret'
    await restartRemoteServer()

    const tokenlessResponse = await fetch(`${baseUrl}/api/status`)
    expect(tokenlessResponse.status).toBe(200)
    await expect(tokenlessResponse.json()).resolves.toMatchObject({ status: 'ok' })

    const oauthSuccessResponse = await fetch(`${baseUrl}/api/haha-grok-oauth/success`)
    expect(oauthSuccessResponse.status).toBe(200)
    expect(oauthSuccessResponse.headers.get('Content-Type')).toContain('text/html')

    const desktopResponse = await fetch(`${baseUrl}/api/status`, {
      headers: { Authorization: 'Bearer desktop-local-secret' },
    })
    expect(desktopResponse.status).toBe(200)
    await expect(desktopResponse.json()).resolves.toMatchObject({ status: 'ok' })
  })

  test('rejects tokenless loopback browser origins when desktop local auth is configured', async () => {
    process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = 'desktop-local-secret'
    await restartRemoteServer()

    const browserResponse = await fetch(`${baseUrl}/api/status`, {
      headers: { Origin: 'http://localhost:5173' },
    })
    expect(browserResponse.status).toBe(403)

    const desktopResponse = await fetch(`${baseUrl}/api/status`, {
      headers: {
        Origin: 'http://localhost:5173',
        Authorization: 'Bearer desktop-local-secret',
      },
    })
    expect(desktopResponse.status).toBe(200)
  })

  test('still requires the desktop process token for the H5 control plane', async () => {
    process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = 'desktop-local-secret'
    await restartRemoteServer()

    // Another browser or script on the same machine must not be able to publish
    // the user's sessions to the network.
    const tokenlessRead = await fetch(`${baseUrl}/api/h5-access`)
    expect(tokenlessRead.status).toBe(403)

    const tokenlessEnable = await fetch(`${baseUrl}/api/h5-access/enable`, { method: 'POST' })
    expect(tokenlessEnable.status).toBe(403)

    const desktopEnable = await fetch(`${baseUrl}/api/h5-access/enable`, {
      method: 'POST',
      headers: { Authorization: 'Bearer desktop-local-secret' },
    })
    expect(desktopEnable.status).toBe(200)
    await expect(desktopEnable.json()).resolves.toHaveProperty('token')
  })

  test.each([
    ['POST', '/regenerate'],
    ['GET', ''],
    ['PUT', ''],
    ['POST', '/enable'],
    ['POST', '/disable'],
  ])('blocks H5 bearer %s on control-plane slash variants %s without changing settings', async (method, endpoint) => {
    process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = 'desktop-local-secret'
    await restartRemoteServer()
    const token = await enableH5Access({ allowedOrigins: [PHONE_ORIGIN] })
    const service = new H5AccessService()
    const settingsBefore = await service.getSettings()

    for (const pathname of [
      `/api/h5-access${endpoint}`,
      `/api//h5-access${endpoint}`,
      `/api///h5-access/${endpoint}//`,
    ]) {
      const response = await fetch(`${baseUrl}${pathname}`, {
        method,
        headers: {
          Origin: PHONE_ORIGIN,
          'X-Forwarded-For': '203.0.113.9',
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        ...(method === 'PUT' ? { body: JSON.stringify({ disconnectGraceSeconds: 123 }) } : {}),
      })
      expect(response.status).toBe(403)
      await expect(response.json()).resolves.toMatchObject({ error: 'Forbidden' })
      expect(await service.getSettings()).toEqual(settingsBefore)
      expect(await service.validateToken(token)).toBe(true)
    }
  })

  test('keeps slash-variant control planes local-only on tokenless servers and when H5 is disabled', async () => {
    const token = await enableH5Access({ allowedOrigins: [PHONE_ORIGIN] })
    const headers = { Origin: PHONE_ORIGIN, Authorization: `Bearer ${token}` }
    const remoteRead = await fetch(`${baseUrl}/api//h5-access`, { headers })
    expect(remoteRead.status).toBe(403)
    await remoteRead.text()

    process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = 'desktop-local-secret'
    await new H5AccessService().disable()
    await restartRemoteServer()
    const localEnable = await fetch(`${baseUrl}/api//h5-access/enable`, { method: 'POST' })
    expect(localEnable.status).toBe(403)
    await localEnable.text()
    expect((await new H5AccessService().getSettings()).enabled).toBe(false)
  })

  test('preserves phone verification and desktop token lifecycle across slash variants', async () => {
    process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = 'desktop-local-secret'
    await restartRemoteServer()
    const token = await enableH5Access({ allowedOrigins: [PHONE_ORIGIN] })
    const phoneHeaders = { Origin: PHONE_ORIGIN, Authorization: `Bearer ${token}` }
    for (const pathname of ['/api/h5-access/verify', '/api/h5-access/verify/', '/api//h5-access//verify//']) {
      const response = await fetch(`${baseUrl}${pathname}`, { method: 'POST', headers: phoneHeaders })
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toEqual({ ok: true })
    }
    const invalidToken = await fetch(`${baseUrl}/api//h5-access/verify`, {
      method: 'POST',
      headers: { Origin: PHONE_ORIGIN, Authorization: 'Bearer invalid-h5-token' },
    })
    expect(invalidToken.status).toBe(401)
    await invalidToken.text()
    const phoneStatus = await fetch(`${baseUrl}/api/status`, { headers: phoneHeaders })
    expect(phoneStatus.status).toBe(200)
    await phoneStatus.text()

    const desktopHeaders = { Authorization: 'Bearer desktop-local-secret', 'Content-Type': 'application/json' }
    const desktopRead = await fetch(`${baseUrl}/api//h5-access/`, { headers: desktopHeaders })
    expect(desktopRead.status).toBe(200)
    await expect(desktopRead.json()).resolves.toHaveProperty('settings.token', token)
    const desktopUpdate = await fetch(`${baseUrl}/api//h5-access/`, {
      method: 'PUT', headers: desktopHeaders, body: JSON.stringify({ disconnectGraceSeconds: 123 }),
    })
    expect(desktopUpdate.status).toBe(200)
    await expect(desktopUpdate.json()).resolves.toHaveProperty('settings.disconnectGraceSeconds', 123)
    const desktopRotate = await fetch(`${baseUrl}/api//h5-access/regenerate`, { method: 'POST', headers: desktopHeaders })
    expect(desktopRotate.status).toBe(200)
    const { token: rotatedToken } = await desktopRotate.json() as { token: string }
    expect(rotatedToken).not.toBe(token)
    const service = new H5AccessService()
    expect(await service.validateToken(token)).toBe(false)
    expect(await service.validateToken(rotatedToken)).toBe(true)
    const desktopDisable = await fetch(`${baseUrl}/api/h5-access/disable`, { method: 'POST', headers: desktopHeaders })
    expect(desktopDisable.status).toBe(200)
    await desktopDisable.text()
    const desktopEnable = await fetch(`${baseUrl}/api/h5-access/enable`, { method: 'POST', headers: desktopHeaders })
    expect(desktopEnable.status).toBe(200)
    await expect(desktopEnable.json()).resolves.toHaveProperty('token')
  })

  test('does not extend tokenless loopback trust to cross-site subresource loads', async () => {
    process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = 'desktop-local-secret'
    await restartRemoteServer()

    // A malicious page embedding `<img src="http://127.0.0.1:<port>/api/...">`
    // sends no Origin, so Fetch Metadata is what marks it as not-a-navigation.
    const subresourceResponse = await fetch(`${baseUrl}/api/status`, {
      headers: {
        'Sec-Fetch-Site': 'cross-site',
        'Sec-Fetch-Mode': 'no-cors',
        'Sec-Fetch-Dest': 'image',
      },
    })
    expect(subresourceResponse.status).toBe(403)

    const navigationResponse = await fetch(`${baseUrl}/api/status`, {
      headers: {
        'Sec-Fetch-Site': 'cross-site',
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-Dest': 'document',
      },
    })
    expect(navigationResponse.status).toBe(200)
  })

  test('serves same-capability preview assets without opening ordinary local APIs', async () => {
    process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = 'desktop-local-secret'
    await restartRemoteServer()

    const workDir = path.join(tmpDir, 'preview-workspace')
    const previewDir = path.join(workDir, 'site')
    await fs.mkdir(path.join(previewDir, 'assets'), { recursive: true })
    await fs.writeFile(path.join(previewDir, 'index.html'), '<script type="module" src="./assets/app.js"></script>')
    await fs.writeFile(path.join(previewDir, 'assets', 'app.js'), 'document.body.textContent = "preview-ready"')
    const { sessionId } = await sessionService.createSession(workDir)
    const previewDocumentUrl = `${baseUrl}/preview-fs/${sessionId}/site/index.html`
    const previewAssetUrl = `${baseUrl}/preview-fs/${sessionId}/site/assets/app.js`
    const previewHeaders = {
      Origin: baseUrl,
      Referer: previewDocumentUrl,
      'Sec-Fetch-Site': 'same-origin',
      'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Dest': 'script',
    }

    const previewAsset = await fetch(previewAssetUrl, { headers: previewHeaders })
    expect(previewAsset.status).toBe(200)
    await expect(previewAsset.text()).resolves.toContain('preview-ready')

    const localSiteDir = path.join(tmpDir, 'local-site')
    await fs.mkdir(path.join(localSiteDir, 'assets'), { recursive: true })
    await fs.writeFile(path.join(localSiteDir, 'index.html'), '<script type="module" src="./assets/app.js"></script>')
    await fs.writeFile(path.join(localSiteDir, 'assets', 'app.js'), 'document.body.textContent = "local-ready"')
    registerFilesystemAccessRoot(localSiteDir)
    const localDocumentUrl = localFileUrl(baseUrl, path.join(localSiteDir, 'index.html'))
    const localAssetUrl = localFileUrl(baseUrl, path.join(localSiteDir, 'assets', 'app.js'))
    const localAsset = await fetch(localAssetUrl, {
      headers: {
        ...previewHeaders,
        Referer: localDocumentUrl,
      },
    })
    expect(localAsset.status).toBe(200)
    await expect(localAsset.text()).resolves.toContain('local-ready')

    for (const pathname of [
      '/api/status',
      '/api/h5-access',
      '/proxy/provider/v1/messages',
    ]) {
      const blocked = await fetch(`${baseUrl}${pathname}`, { headers: previewHeaders })
      expect(blocked.status).toBe(403)
    }

    const externalAsset = await fetch(previewAssetUrl, {
      headers: {
        ...previewHeaders,
        Origin: 'https://attacker.example',
        Referer: 'https://attacker.example/',
        'Sec-Fetch-Site': 'cross-site',
      },
    })
    expect(externalAsset.status).toBe(403)
  })

  test('enforces the pet bearer capability allowlist before API routing', async () => {
    process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = 'desktop-local-secret'
    process.env.CC_HAHA_PET_ACCESS_TOKEN = 'pet-capability-secret'
    await restartRemoteServer()
    const petHeaders = { Authorization: 'Bearer pet-capability-secret' }
    const privateWorkDir = path.join(tmpDir, 'private-workspace')
    await fs.mkdir(privateWorkDir, { recursive: true })
    const { sessionId } = await sessionService.createSession(privateWorkDir)

    for (const pathName of [
      '/api/desktop-ui/preferences/pet',
      `/api/sessions/${sessionId}/chat/status`,
    ]) {
      const response = await fetch(`${baseUrl}${pathName}`, { headers: petHeaders })
      expect(response.status).toBe(200)
    }

    const sessionsResponse = await fetch(`${baseUrl}/api/sessions?limit=400`, {
      headers: petHeaders,
    })
    expect(sessionsResponse.status).toBe(200)
    const sessionsBody = await sessionsResponse.json() as {
      sessions: Array<Record<string, unknown>>
      total: number
    }
    const projectedSession = sessionsBody.sessions.find((session) => session.id === sessionId)
    expect(projectedSession).toMatchObject({
      id: sessionId,
      title: 'Untitled Session',
      messageCount: 0,
      projectPath: '',
      workDir: null,
      workDirExists: false,
    })
    expect(typeof projectedSession?.createdAt).toBe('string')
    expect(typeof projectedSession?.modifiedAt).toBe('string')
    expect(JSON.stringify(sessionsBody)).not.toContain(privateWorkDir)
    expect(sessionsBody.sessions.length).toBeLessThanOrEqual(9)

    const desktopSessionsResponse = await fetch(`${baseUrl}/api/sessions?limit=400`, {
      headers: { Authorization: 'Bearer desktop-local-secret' },
    })
    expect(desktopSessionsResponse.status).toBe(200)
    const desktopSessionsBody = await desktopSessionsResponse.json() as {
      sessions: Array<Record<string, unknown>>
    }
    const realPrivateWorkDir = await fs.realpath(privateWorkDir)
    expect(desktopSessionsBody.sessions.find((session) => session.id === sessionId)).toMatchObject({
      workDir: realPrivateWorkDir,
      projectRoot: realPrivateWorkDir,
    })

    const updateResponse = await fetch(`${baseUrl}/api/desktop-ui/preferences/pet`, {
      method: 'PUT',
      headers: { ...petHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ collapsed: true }),
    })
    expect(updateResponse.status).toBe(200)
    const updateBody = await updateResponse.json() as Record<string, unknown>
    expect(updateBody).toEqual({
      ok: true,
      pet: {
        enabled: false,
        selectedPetId: 'dada-code',
        size: 144,
        showTaskPanel: false,
        collapsed: true,
        motionEnabled: true,
        lastSessionId: null,
      },
    })
    expect(updateBody).not.toHaveProperty('preferences')
    const hiddenSessionStatus = await fetch(`${baseUrl}/api/sessions/pet-test/chat/status`, {
      headers: petHeaders,
    })
    expect(hiddenSessionStatus.status).toBe(403)
    await expect(hiddenSessionStatus.json()).resolves.toMatchObject({
      error: 'Forbidden',
      message: 'The pet token cannot access this session.',
    })

    const hiddenSessionSocket = await fetch(
      `${baseUrl}/ws/pet-test?token=pet-capability-secret`,
      { headers: makeUpgradeHeaders() },
    )
    expect(hiddenSessionSocket.status).toBe(403)
    await expectWebSocketOpen(`${wsBaseUrl}/ws/${sessionId}?token=pet-capability-secret`)

    for (const [method, pathName] of [
      ['GET', '/api/providers'],
      ['GET', '/api/desktop-ui/preferences'],
      ['PUT', '/api/desktop-ui/preferences/project-display-name'],
      ['GET', '/api/filesystem'],
      ['GET', '/api/computer-use/authorized-apps'],
      ['GET', '/api/settings/user'],
      ['POST', '/api/doctor/repair'],
      ['GET', '/preview-fs/pet-test/index.html'],
      ['GET', '/local-file/tmp/private.txt'],
      ['POST', '/proxy/v1/messages'],
    ]) {
      const response = await fetch(`${baseUrl}${pathName}`, {
        method,
        headers: petHeaders,
      })
      expect(response.status).toBe(403)
      await expect(response.json()).resolves.toMatchObject({
        error: 'Forbidden',
        message: 'The pet token cannot access this capability.',
      })
    }

    const desktopResponse = await fetch(`${baseUrl}/api/settings/user`, {
      headers: { Authorization: 'Bearer desktop-local-secret' },
    })
    expect(desktopResponse.status).toBe(200)
  })

  test('keeps the host-managed provider proxy working with local auth across H5 modes', async () => {
    process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = 'desktop-local-secret'
    await restartRemoteServer()

    const requestProxy = (authorized: boolean) => fetch(`${baseUrl}/proxy/v1/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': 'proxy-managed',
        ...(authorized
          ? { Authorization: 'Bearer desktop-local-secret' }
          : {}),
      },
      body: JSON.stringify({ model: 'test', max_tokens: 8, messages: [] }),
    })

    // Loopback reaches the proxy with or without the process token; only the
    // provider configuration decides the outcome.
    const disabledTokenlessResponse = await requestProxy(false)
    expect(disabledTokenlessResponse.status).toBe(400)

    const disabledAuthorizedResponse = await requestProxy(true)
    expect(disabledAuthorizedResponse.status).toBe(400)
    await expect(disabledAuthorizedResponse.json()).resolves.toMatchObject({
      error: { message: 'No active provider configured for proxy' },
    })

    await new H5AccessService().enable()

    // Remote browsers on this same route still need the H5 token — covered by
    // 'requires H5 token for remote browser proxy requests when H5 access is
    // enabled'.
    const enabledTokenlessResponse = await requestProxy(false)
    expect(enabledTokenlessResponse.status).toBe(400)

    const enabledAuthorizedResponse = await requestProxy(true)
    expect(enabledAuthorizedResponse.status).toBe(400)
    await expect(enabledAuthorizedResponse.json()).resolves.toMatchObject({
      error: { message: 'No active provider configured for proxy' },
    })
  })

  test('does not keep retired Tauri origins trusted after Electron replacement', async () => {
    const response = await fetch(`${baseUrl}/api/status`, {
      headers: {
        Origin: 'http://tauri.localhost',
      },
    })

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({
      error: 'Forbidden',
    })
  })

  test('blocks remote browser capability requests while H5 access is disabled', async () => {
    const apiResponse = await fetch(`${baseUrl}/api/status`, {
      headers: {
        Origin: PHONE_ORIGIN,
      },
    })
    expect(apiResponse.status).toBe(403)
    await expect(apiResponse.json()).resolves.toMatchObject({
      error: 'Forbidden',
    })

    const proxyResponse = await fetch(`${baseUrl}/proxy/openai/v1/chat/completions`, {
      method: 'POST',
      headers: {
        Origin: PHONE_ORIGIN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ model: 'test', messages: [] }),
    })
    expect(proxyResponse.status).toBe(403)

    const wsResponse = await fetch(`${baseUrl}/ws/h5-auth-test`, {
      headers: makeUpgradeHeaders(PHONE_ORIGIN),
    })
    expect(wsResponse.status).toBe(403)
  })

  test('blocks remote browser local-file and preview-fs requests while H5 access is disabled', async () => {
    const localFileResponse = await fetch(localFileUrl(baseUrl, path.join(tmpDir, 'dist', 'index.html')), {
      headers: {
        Origin: PHONE_ORIGIN,
      },
    })
    expect(localFileResponse.status).toBe(403)

    const previewResponse = await fetch(`${baseUrl}/preview-fs/h5-auth-test/index.html`, {
      headers: {
        Origin: PHONE_ORIGIN,
      },
    })
    expect(previewResponse.status).toBe(403)
  })

  test('allows loopback browser local-file and preview-fs requests through the H5 gate while H5 access is disabled', async () => {
    const loopbackBrowserOrigin = 'http://localhost:5173'
    const localFileResponse = await fetch(localFileUrl(baseUrl, path.join(process.cwd(), 'package.json')), {
      headers: {
        Origin: loopbackBrowserOrigin,
      },
    })
    expect(localFileResponse.status).toBe(200)

    const previewResponse = await fetch(`${baseUrl}/preview-fs/h5-auth-test/index.html`, {
      headers: {
        Origin: loopbackBrowserOrigin,
      },
    })
    expect(previewResponse.status).not.toBe(401)
    expect(previewResponse.status).not.toBe(403)
  })

  test('blocks remote browser SDK requests while H5 access is disabled', async () => {
    const response = await fetch(`${baseUrl}/sdk/h5-auth-test`, {
      headers: makeUpgradeHeaders(PHONE_ORIGIN),
    })

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({
      error: 'Forbidden',
    })
  })

  test('blocks remote preflight requests to capability routes while H5 access is disabled', async () => {
    const response = await fetch(`${baseUrl}/api/status`, {
      method: 'OPTIONS',
      headers: {
        Origin: PHONE_ORIGIN,
        'Access-Control-Request-Method': 'GET',
      },
    })

    expect(response.status).toBe(403)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull()
  })

  test('blocks same-origin LAN capability requests while H5 access is disabled when a LAN interface is available', async () => {
    if (!lanBaseUrl) {
      return
    }

    const apiResponse = await fetch(`${lanBaseUrl}/api/status`)

    expect(apiResponse.status).toBe(403)
    await expect(apiResponse.json()).resolves.toMatchObject({
      error: 'Forbidden',
      message: 'H5 access is disabled. Enable H5 access from the local desktop app first.',
    })

    const proxyResponse = await fetch(`${lanBaseUrl}/proxy/v1/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ model: 'test', messages: [] }),
    })
    expect(proxyResponse.status).toBe(403)
    await expect(proxyResponse.json()).resolves.toMatchObject({
      error: 'Forbidden',
      message: 'H5 access is disabled. Enable H5 access from the local desktop app first.',
    })

    const wsResponse = await fetch(`${lanBaseUrl}/ws/h5-auth-test`, {
      headers: makeUpgradeHeaders(),
    })
    expect(wsResponse.status).toBe(403)
    await expect(wsResponse.json()).resolves.toMatchObject({
      error: 'Forbidden',
      message: 'H5 access is disabled. Enable H5 access from the local desktop app first.',
    })
  })

  test('does not trust spoofed localhost Host and Origin headers from LAN clients while H5 access is disabled', async () => {
    if (!lanBaseUrl) {
      return
    }

    const spoofedHeaders = spoofedLoopbackHeaders(new URL(lanBaseUrl).port)

    const apiResponse = await fetch(`${lanBaseUrl}/api/status`, {
      headers: spoofedHeaders,
    })
    if (apiResponse.status === 200) {
      // Some local stacks route a request to the machine's own LAN IP as a
      // loopback peer. In that case this test cannot simulate a distinct LAN
      // client; the policy-level spoof regression still covers that boundary.
      return
    }
    expect(apiResponse.status).toBe(403)

    const proxyResponse = await fetch(`${lanBaseUrl}/proxy/v1/messages`, {
      method: 'POST',
      headers: {
        ...spoofedHeaders,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ model: 'test', messages: [] }),
    })
    expect(proxyResponse.status).toBe(403)

    const wsResponse = await fetch(`${lanBaseUrl}/ws/h5-auth-test`, {
      headers: {
        ...makeUpgradeHeaders(spoofedHeaders.Origin),
        Host: spoofedHeaders.Host,
      },
    })
    expect(wsResponse.status).toBe(403)

    const controlResponse = await fetch(`${lanBaseUrl}/api/h5-access/enable`, {
      method: 'POST',
      headers: spoofedHeaders,
    })
    expect(controlResponse.status).toBe(403)
  })

  test('opens the P2P endpoint link only with its own launch token, never the local access token', async () => {
    const original = process.env.CC_HAHA_P2P_ENDPOINT_TOKEN
    process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = 'p2p-local-fixture'
    const status = async (base: string, query: string) =>
      (await fetch(`${base}/api/public-access/p2p/endpoint${query}`, { headers: makeUpgradeHeaders() })).status
    try {
      delete process.env.CC_HAHA_P2P_ENDPOINT_TOKEN
      expect(await status(baseUrl, '?endpointToken=anything')).toBe(403)
      process.env.CC_HAHA_P2P_ENDPOINT_TOKEN = 'p2p-endpoint-fixture'
      expect(await status(baseUrl, '')).toBe(403)
      expect(await status(baseUrl, '?endpointToken=wrong')).toBe(403)
      expect(await status(baseUrl, '?localToken=p2p-local-fixture')).toBe(403)
      expect(await status(baseUrl, '?endpointToken=p2p-local-fixture')).toBe(403)
      await expectWebSocketOpen(`${wsBaseUrl}/api/public-access/p2p/endpoint?endpointToken=p2p-endpoint-fixture`)
      if (lanBaseUrl && (await fetch(`${lanBaseUrl}/api/status`)).status === 403) {
        // A distinct LAN peer (see the spoofing test above): the right token is still not enough.
        expect(await status(lanBaseUrl, '?endpointToken=p2p-endpoint-fixture')).toBe(403)
      }
    } finally {
      if (original === undefined) delete process.env.CC_HAHA_P2P_ENDPOINT_TOKEN
      else process.env.CC_HAHA_P2P_ENDPOINT_TOKEN = original
    }
  })

  test('keeps local loopback SDK requests tokenless while H5 access is disabled', async () => {
    await expectWebSocketUpgradeThenClose(`${wsBaseUrl}/sdk/h5-auth-test`)
  })

  test('keeps local loopback adapter requests tokenless while H5 access is disabled', async () => {
    const response = await fetch(`${baseUrl}/api/adapters`)

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({})
  })

  test('keeps local loopback settings surface requests tokenless while H5 access is disabled', async () => {
    for (const endpoint of settingsSurfaceEndpoints) {
      const response = await fetch(`${baseUrl}${endpoint.path}`)

      expect(response.status).toBe(200)
    }
  })

  test('lets explicitly authenticated deployments use remote capability routes while H5 access is disabled', async () => {
    await restartRemoteServer({ authRequired: true })
    process.env.ANTHROPIC_API_KEY = 'test-server-key'

    const missingResponse = await fetch(`${baseUrl}/api/status`, {
      headers: {
        Origin: PHONE_ORIGIN,
      },
    })
    expect(missingResponse.status).toBe(401)

    const validResponse = await fetch(`${baseUrl}/api/status`, {
      headers: {
        Origin: PHONE_ORIGIN,
        Authorization: 'Bearer test-server-key',
      },
    })
    expect(validResponse.status).toBe(200)
  })

  test('keeps /api/status open by default even when a stale bearer token is sent', async () => {
    await enableH5Access()

    const response = await fetch(`${baseUrl}/api/status`, {
      headers: {
        Authorization: 'Bearer wrong-token',
      },
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      status: 'ok',
    })
  })

  test('allows /api/status with a bearer token while default auth is open', async () => {
    const token = await enableH5Access()

    const response = await fetch(`${baseUrl}/api/status`, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      status: 'ok',
    })
  })

  test('rejects arbitrary CORS origins when H5 access is enabled', async () => {
    await enableH5Access({
      allowedOrigins: ['https://allowed.example.com'],
    })

    const response = await fetch(`${baseUrl}/api/status`, {
      method: 'OPTIONS',
      headers: {
        ...makeUpgradeHeaders('https://blocked.example.com'),
        'Access-Control-Request-Method': 'GET',
      },
    })

    expect(response.status).toBe(403)
  })

  test('blocks remote browsers from enabling H5 access before the local desktop opts in', async () => {
    const response = await fetch(`${baseUrl}/api/h5-access/enable`, {
      method: 'POST',
      headers: {
        Origin: PHONE_ORIGIN,
      },
    })

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({
      error: 'Forbidden',
    })
  })

  test('keeps the recoverable token readable for loopback but blocked for remote browsers', async () => {
    const h5AccessService = new H5AccessService()
    const { token } = await h5AccessService.enable()

    // Local desktop (loopback, no foreign Origin) can recover the full token
    // at any time — this is what keeps the QR code alive across restarts.
    const localResponse = await fetch(`${baseUrl}/api/h5-access`)
    expect(localResponse.status).toBe(200)
    const localPayload = await localResponse.json() as { settings: { token: string | null } }
    expect(localPayload.settings.token).toBe(token)

    // A remote H5 browser must never reach the settings surface, even with
    // the valid token: the control plane stays local-only.
    const remoteResponse = await fetch(`${baseUrl}/api/h5-access`, {
      headers: {
        Origin: PHONE_ORIGIN,
        Authorization: `Bearer ${token}`,
      },
    })
    expect(remoteResponse.status).toBe(403)

    await h5AccessService.disable()
  })

  test('blocks remote preflight requests to the local H5 access control plane', async () => {
    const response = await fetch(`${baseUrl}/api/h5-access/enable`, {
      method: 'OPTIONS',
      headers: {
        Origin: PHONE_ORIGIN,
        'Access-Control-Request-Method': 'POST',
      },
    })

    expect(response.status).toBe(403)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull()
  })

  test('blocks authenticated remote browsers from changing H5 access settings under explicit server auth', async () => {
    await restartRemoteServer({ authRequired: true })
    process.env.ANTHROPIC_API_KEY = 'test-server-key'

    const response = await fetch(`${baseUrl}/api/h5-access/enable`, {
      method: 'POST',
      headers: {
        Origin: PHONE_ORIGIN,
        Authorization: 'Bearer test-server-key',
      },
    })

    expect(response.status).toBe(403)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull()
  })

  test('allows local desktop H5 access settings under explicit server auth with a valid bearer', async () => {
    await restartRemoteServer({ authRequired: true })
    process.env.ANTHROPIC_API_KEY = 'test-server-key'

    const response = await fetch(`${baseUrl}/api/h5-access/enable`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer test-server-key',
      },
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toHaveProperty('token')
  })

  test('allows H5 browser requests from the configured public base URL origin', async () => {
    const token = await enableH5Access({
      publicBaseUrl: `${PHONE_ORIGIN}/h5`,
    })

    const response = await fetch(`${baseUrl}/api/status`, {
      headers: {
        Origin: PHONE_ORIGIN,
        Authorization: `Bearer ${token}`,
      },
    })

    expect(response.status).toBe(200)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(PHONE_ORIGIN)
  })

  test('allows configured CORS origins and includes Vary: Origin', async () => {
    const token = await enableH5Access({
      allowedOrigins: ['https://allowed.example.com'],
    })

    const response = await fetch(`${baseUrl}/api/status`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://allowed.example.com',
        Authorization: `Bearer ${token}`,
        'Access-Control-Request-Method': 'GET',
      },
    })

    expect(response.status).toBe(204)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(
      'https://allowed.example.com',
    )
    expect(response.headers.get('Vary')).toBe('Origin')
  })

  test('opens websocket upgrades without H5 token by default', async () => {
    await expectWebSocketOpen(`${wsBaseUrl}/ws/h5-auth-test`)
  })

  test('requires H5 token for remote browser REST requests when H5 access is enabled', async () => {
    const token = await enableH5Access({
      allowedOrigins: [PHONE_ORIGIN],
    })

    const missingTokenResponse = await fetch(`${baseUrl}/api/status`, {
      headers: {
        Origin: PHONE_ORIGIN,
      },
    })
    expect(missingTokenResponse.status).toBe(401)

    const validTokenResponse = await fetch(`${baseUrl}/api/status`, {
      headers: {
        Origin: PHONE_ORIGIN,
        Authorization: `Bearer ${token}`,
      },
    })
    expect(validTokenResponse.status).toBe(200)
  })

  test('requires H5 token for remote browser settings surface requests when H5 access is enabled', async () => {
    const token = await enableH5Access({
      allowedOrigins: [PHONE_ORIGIN],
    })

    for (const endpoint of settingsSurfaceEndpoints) {
      const missingTokenResponse = await fetch(`${baseUrl}${endpoint.path}`, {
        headers: {
          Origin: PHONE_ORIGIN,
        },
      })
      expect(missingTokenResponse.status).toBe(401)

      const wrongTokenResponse = await fetch(`${baseUrl}${endpoint.path}`, {
        headers: {
          Origin: PHONE_ORIGIN,
          Authorization: 'Bearer wrong-token',
        },
      })
      expect(wrongTokenResponse.status).toBe(401)

      const validTokenResponse = await fetch(`${baseUrl}${endpoint.path}`, {
        headers: {
          Origin: PHONE_ORIGIN,
          Authorization: `Bearer ${token}`,
        },
      })
      expect(validTokenResponse.status).toBe(200)
      expect(validTokenResponse.headers.get('Access-Control-Allow-Origin')).toBe(PHONE_ORIGIN)
      const body = await validTokenResponse.json()
      if ('expected' in endpoint) {
        expect(body).toMatchObject(endpoint.expected)
      } else {
        expect(body).toHaveProperty(endpoint.expectedKey)
      }
    }
  })

  test('requires H5 token for remote browser local-file and preview-fs requests when H5 access is enabled', async () => {
    const token = await enableH5Access({
      allowedOrigins: [PHONE_ORIGIN],
    })
    const localFile = localFileUrl(baseUrl, path.join(process.cwd(), 'package.json'))

    const missingLocalFileToken = await fetch(localFile, {
      headers: {
        Origin: PHONE_ORIGIN,
      },
    })
    expect(missingLocalFileToken.status).toBe(401)

    const wrongLocalFileToken = await fetch(localFile, {
      headers: {
        Origin: PHONE_ORIGIN,
        Authorization: 'Bearer wrong-token',
      },
    })
    expect(wrongLocalFileToken.status).toBe(401)

    const validLocalFileToken = await fetch(localFile, {
      headers: {
        Origin: PHONE_ORIGIN,
        Authorization: `Bearer ${token}`,
      },
    })
    expect(validLocalFileToken.status).toBe(200)
    await expect(validLocalFileToken.text()).resolves.toContain('"name"')

    const missingPreviewToken = await fetch(`${baseUrl}/preview-fs/h5-auth-test/index.html`, {
      headers: {
        Origin: PHONE_ORIGIN,
      },
    })
    expect(missingPreviewToken.status).toBe(401)
  })

  test('keeps loopback browser local-file and preview-fs requests tokenless when H5 access is enabled', async () => {
    const loopbackBrowserOrigin = 'http://localhost:5173'
    await enableH5Access()
    const localFile = localFileUrl(baseUrl, path.join(process.cwd(), 'package.json'))

    const localFileResponse = await fetch(localFile, {
      headers: {
        Origin: loopbackBrowserOrigin,
      },
    })
    expect(localFileResponse.status).toBe(200)
    await expect(localFileResponse.text()).resolves.toContain('"name"')

    const previewResponse = await fetch(`${baseUrl}/preview-fs/h5-auth-test/index.html`, {
      headers: {
        Origin: loopbackBrowserOrigin,
      },
    })
    expect(previewResponse.status).not.toBe(401)
    expect(previewResponse.status).not.toBe(403)
  })

  test('does not allow the server API key to replace the H5 token for remote browser requests', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-server-key'
    await enableH5Access({
      allowedOrigins: [PHONE_ORIGIN],
    })

    const apiResponse = await fetch(`${baseUrl}/api/status`, {
      headers: {
        Origin: PHONE_ORIGIN,
        Authorization: 'Bearer test-server-key',
      },
    })
    expect(apiResponse.status).toBe(401)
    await expect(apiResponse.json()).resolves.toMatchObject({
      message: 'Invalid H5 access token',
    })

    const proxyResponse = await fetch(`${baseUrl}/proxy/v1/messages`, {
      method: 'POST',
      headers: {
        Origin: PHONE_ORIGIN,
        Authorization: 'Bearer test-server-key',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ model: 'test', messages: [] }),
    })
    expect(proxyResponse.status).toBe(401)

    const wsResponse = await fetch(`${baseUrl}/ws/h5-auth-test`, {
      headers: {
        ...makeUpgradeHeaders(PHONE_ORIGIN),
        Authorization: 'Bearer test-server-key',
      },
    })
    expect(wsResponse.status).toBe(401)
  })

  test('requires H5 token for remote browser proxy requests when H5 access is enabled', async () => {
    const token = await enableH5Access({
      allowedOrigins: [PHONE_ORIGIN],
    })

    const missingTokenResponse = await fetch(`${baseUrl}/proxy/v1/messages`, {
      method: 'POST',
      headers: {
        Origin: PHONE_ORIGIN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ model: 'test', messages: [] }),
    })
    expect(missingTokenResponse.status).toBe(401)

    const validTokenResponse = await fetch(`${baseUrl}/proxy/v1/messages`, {
      method: 'POST',
      headers: {
        Origin: PHONE_ORIGIN,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ model: 'test', messages: [] }),
    })
    expect(validTokenResponse.status).toBe(400)
    expect(validTokenResponse.headers.get('Access-Control-Allow-Origin')).toBe(PHONE_ORIGIN)
    await expect(validTokenResponse.json()).resolves.toMatchObject({
      error: {
        type: 'invalid_request_error',
      },
    })
  })

  test('does not keep retired Tauri loopback REST requests tokenless when H5 access is enabled', async () => {
    await enableH5Access()

    const response = await fetch(`${baseUrl}/api/status`, {
      headers: {
        Origin: 'http://tauri.localhost',
      },
    })

    expect(response.status).toBe(403)
  })

  test('keeps local loopback websocket and SDK requests tokenless when H5 access is enabled', async () => {
    await enableH5Access()

    await expectWebSocketOpen(`${wsBaseUrl}/ws/h5-auth-test`)
    await expectWebSocketUpgradeThenClose(`${wsBaseUrl}/sdk/h5-auth-test`)
  })

  test('keeps local loopback adapter requests tokenless when H5 access is enabled', async () => {
    await enableH5Access()

    const response = await fetch(`${baseUrl}/api/adapters`)

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({})
  })

  test('keeps local loopback settings surface requests tokenless when H5 access is enabled', async () => {
    await enableH5Access()

    for (const endpoint of settingsSurfaceEndpoints) {
      const response = await fetch(`${baseUrl}${endpoint.path}`)

      expect(response.status).toBe(200)
    }
  })

  test('keeps local loopback local-file navigations tokenless when H5 access is enabled', async () => {
    await enableH5Access()

    const response = await fetch(localFileUrl(baseUrl, path.join(process.cwd(), 'package.json')))

    expect(response.status).toBe(200)
    await expect(response.text()).resolves.toContain('"name"')
  })

  test('blocks adapter requests from non-local browser origins when H5 access is enabled', async () => {
    await enableH5Access()

    const response = await fetch(`${baseUrl}/api/adapters`, {
      headers: {
        Origin: PHONE_ORIGIN,
      },
    })

    expect(response.status).toBe(403)
  })

  test('blocks settings surface requests from untrusted browser origins when H5 access is enabled', async () => {
    await enableH5Access()

    for (const endpoint of settingsSurfaceEndpoints) {
      const response = await fetch(`${baseUrl}${endpoint.path}`, {
        headers: {
          Origin: PHONE_ORIGIN,
        },
      })

      expect(response.status).toBe(403)
    }
  })

  test('requires H5 token for remote browser websocket requests when H5 access is enabled', async () => {
    const token = await enableH5Access({
      allowedOrigins: [PHONE_ORIGIN],
    })

    const missingTokenResponse = await fetch(`${baseUrl}/ws/h5-auth-test`, {
      headers: makeUpgradeHeaders(PHONE_ORIGIN),
    })
    expect(missingTokenResponse.status).toBe(401)

    const validTokenResponse = await fetch(`${baseUrl}/ws/h5-auth-test?token=${token}`, {
      headers: makeUpgradeHeaders(PHONE_ORIGIN),
    })
    expect(validTokenResponse.status).toBe(400)
    await expect(validTokenResponse.text()).resolves.toBe('WebSocket upgrade failed')
  })

  test('requires H5 token for remote browser SDK requests when H5 access is enabled', async () => {
    const token = await enableH5Access({
      allowedOrigins: [PHONE_ORIGIN],
    })

    const missingTokenResponse = await fetch(`${baseUrl}/sdk/h5-auth-test`, {
      headers: makeUpgradeHeaders(PHONE_ORIGIN),
    })
    expect(missingTokenResponse.status).toBe(403)

    const validTokenResponse = await fetch(`${baseUrl}/sdk/h5-auth-test?token=${token}`, {
      headers: makeUpgradeHeaders(PHONE_ORIGIN),
    })
    expect(validTokenResponse.status).toBe(403)
  })

  test('blocks remote browser SDK requests even under explicit server auth', async () => {
    await restartRemoteServer({ authRequired: true })
    process.env.ANTHROPIC_API_KEY = 'test-server-key'

    const response = await fetch(`${baseUrl}/sdk/h5-auth-test`, {
      headers: {
        ...makeUpgradeHeaders(PHONE_ORIGIN),
        Authorization: 'Bearer test-server-key',
      },
    })

    expect(response.status).toBe(403)
  })

  test('honors explicit auth opt-in for REST and websocket requests', async () => {
    await restartRemoteServer({ authRequired: true })
    const token = await enableH5Access()

    const missingStatusResponse = await fetch(`${baseUrl}/api/status`)
    expect(missingStatusResponse.status).toBe(401)

    const wrongStatusResponse = await fetch(`${baseUrl}/api/status`, {
      headers: {
        Authorization: 'Bearer wrong-token',
      },
    })
    expect(wrongStatusResponse.status).toBe(401)

    const validStatusResponse = await fetch(`${baseUrl}/api/status`, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    })
    expect(validStatusResponse.status).toBe(200)

    const missingTokenResponse = await fetch(`${baseUrl}/ws/h5-auth-test`, {
      headers: makeUpgradeHeaders(),
    })
    expect(missingTokenResponse.status).toBe(401)

    const wrongTokenResponse = await fetch(`${baseUrl}/ws/h5-auth-test?token=wrong-token`, {
      headers: makeUpgradeHeaders(),
    })
    expect(wrongTokenResponse.status).toBe(401)

    await expectWebSocketOpen(`${wsBaseUrl}/ws/h5-auth-test?token=${token}`)
  })

  test('grants livePreview WS opt-in only to local-trusted or remote-desktop sockets, never h5-browser', async () => {
    const token = await enableH5Access({
      allowedOrigins: [PHONE_ORIGIN],
    })
    const sessionId = 'live-preview-upgrade-test'

    const openAndCollect = async (url: string, headers?: Record<string, string>) => {
      const messages: Record<string, unknown>[] = []
      const ws = new WebSocket(url, headers ? { headers } : undefined)
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out opening ${url}`)), 3000)
        ws.addEventListener('open', () => {
          clearTimeout(timer)
          resolve()
        })
        ws.addEventListener('message', (event) => {
          try {
            messages.push(JSON.parse(String(event.data)) as Record<string, unknown>)
          } catch {
            // ignore non-json
          }
        })
        ws.addEventListener('error', () => {
          clearTimeout(timer)
          reject(new Error(`Failed opening ${url}`))
        })
      })
      return { ws, messages }
    }

    const localOptIn = await openAndCollect(`${wsBaseUrl}/ws/${sessionId}?livePreview=1`)
    const localDefault = await openAndCollect(`${wsBaseUrl}/ws/${sessionId}`)
    const h5Browser = await openAndCollect(
      `${wsBaseUrl}/ws/${sessionId}?livePreview=1&media=ref&token=${token}`,
      { Origin: PHONE_ORIGIN },
    )

    try {
      await Bun.sleep(20)
      localOptIn.messages.length = 0
      localDefault.messages.length = 0
      h5Browser.messages.length = 0

      sendToSession(sessionId, {
        type: 'computer_use_preview',
        preview: {
          sessionId,
          status: 'active',
          platform: 'darwin',
          appName: 'Notes',
          frameDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
          timestamp: Date.now(),
        },
      })
      sendToSession(sessionId, {
        type: 'browser_use_activity',
        activity: {
          id: 'act-upgrade',
          timestamp: Date.now(),
          sessionId,
          tabId: 'tab-1',
          target: 'chrome',
          kind: 'snapshot',
          humanLabel: 'Inspect page',
          status: 'completed',
          screenshotDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
        },
      })
      await Bun.sleep(40)

      expect(localOptIn.messages.some((m) => m.type === 'computer_use_preview')).toBe(true)
      expect(localDefault.messages.some((m) => m.type === 'computer_use_preview')).toBe(false)
      expect(h5Browser.messages.some((m) => m.type === 'computer_use_preview')).toBe(false)

      const h5Activity = h5Browser.messages.find((m) => m.type === 'browser_use_activity')
      expect(h5Activity).toBeDefined()
      expect('screenshotDataUrl' in (h5Activity!.activity as Record<string, unknown>)).toBe(false)
    } finally {
      localOptIn.ws.close()
      localDefault.ws.close()
      h5Browser.ws.close()
    }
  })
})
