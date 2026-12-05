import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { runServerCli } from '../cli/serverCli.js'
import { startServer } from '../index.js'
import { H5AccessService } from '../services/h5AccessService.js'
import { ServerAdminAuthService } from '../services/serverAdminAuthService.js'
import {
  SERVER_PUBLIC_URL_ENV,
  serverPairingService,
  serverWsTicketService,
} from '../services/serverPairingService.js'
import { SERVER_MODE_ENV, WORKSPACE_ROOTS_ENV } from '../services/serverRuntimeMode.js'

describe('server pairing, admin auth API, and desktop Host Mode CORS preflight', () => {
  let tempRoot: string
  let configDir: string
  let workspaceDir: string
  let server: ReturnType<typeof startServer> | null = null
  const savedEnv: Record<string, string | undefined> = {}

  const envKeys = [
    'CLAUDE_CONFIG_DIR',
    'HOME',
    'USERPROFILE',
    SERVER_MODE_ENV,
    WORKSPACE_ROOTS_ENV,
    SERVER_PUBLIC_URL_ENV,
    'SERVER_AUTH_REQUIRED',
    'CC_HAHA_LOCAL_ACCESS_TOKEN',
  ]

  beforeEach(async () => {
    serverPairingService.clear()
    serverWsTicketService.clear()
    for (const key of envKeys) {
      savedEnv[key] = process.env[key]
    }
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-haha-pair-api-'))
    configDir = path.join(tempRoot, '.claude')
    workspaceDir = path.join(tempRoot, 'workspace')
    await fs.mkdir(configDir, { recursive: true })
    await fs.mkdir(workspaceDir, { recursive: true })

    process.env.HOME = tempRoot
    process.env.USERPROFILE = tempRoot
    process.env.CLAUDE_CONFIG_DIR = configDir
    process.env[WORKSPACE_ROOTS_ENV] = workspaceDir
    process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = 'local-host-secret-token-abcdef123456'
  })

  afterEach(async () => {
    serverPairingService.clear()
    serverWsTicketService.clear()
    server?.stop(true)
    server = null
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = savedEnv[key]
      }
    }
    await fs.rm(tempRoot, { recursive: true, force: true })
  })

  test('pairs a remote desktop client via one-time code, manages tokens, and isolates h5-browser', async () => {
    process.env[SERVER_MODE_ENV] = 'remote'
    const authService = new ServerAdminAuthService()
    const bootstrap = await authService.createToken('initial-admin')

    server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`

    // Unauthenticated claim fails when no pairing code is active
    const idleClaim = await fetch(`${baseUrl}/api/server-pair/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'AAAA-BBBB-CCCC-DDDD' }),
    })
    expect(idleClaim.status).toBe(401)

    // CLI `server pair` generates a pairing code without needing --token and cleans up its ephemeral token
    const cliLines: string[] = []
    const cliExit = await runServerCli(
      ['pair', '--url', baseUrl, '--json'],
      {
        stdout: (line) => cliLines.push(line),
        stderr: () => {},
      },
    )
    expect(cliExit).toBe(0)
    const pairPayload = JSON.parse(cliLines.join('\n')) as {
      ok: boolean
      code: string
      connectUri: string
    }
    expect(pairPayload.ok).toBe(true)
    expect(pairPayload.code).toBeTruthy()
    expect(pairPayload.connectUri).toContain(`#pair=${pairPayload.code}`)

    // Ephemeral CLI token was revoked cleanly
    const listedBeforeClaim = await authService.listTokens()
    expect(listedBeforeClaim.tokens.map((t) => t.name)).toEqual(['initial-admin'])

    // Remote Desktop claims pairing code and receives a dedicated Admin Token
    const claimRes = await fetch(`${baseUrl}/api/server-pair/claim`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'file://',
      },
      body: JSON.stringify({
        code: pairPayload.code,
        deviceName: 'Alice MacBook',
      }),
    })
    expect(claimRes.status).toBe(200)
    expect(claimRes.headers.get('Access-Control-Allow-Origin')).toBe('file://')
    const claimed = await claimRes.json() as {
      ok: boolean
      token: string
      tokenId: string
      tokenName: string
      serverMode: string
    }
    expect(claimed.ok).toBe(true)
    expect(claimed.token).toMatch(/^cch_srv_/)
    expect(claimed.tokenName).toBe('Alice MacBook')
    expect(claimed.serverMode).toBe('remote')

    // Claimed token accesses /api/server-auth/tokens and /api/status
    const tokensRes = await fetch(`${baseUrl}/api/server-auth/tokens`, {
      headers: { Authorization: `Bearer ${claimed.token}` },
    })
    expect(tokensRes.status).toBe(200)
    const tokensBody = await tokensRes.json() as {
      ok: boolean
      tokens: Array<{ id: string; name: string }>
    }
    expect(tokensBody.tokens.map((t) => t.name)).toContain('Alice MacBook')

    // H5 token cannot create pairing codes or inspect admin tokens
    const h5 = await new H5AccessService().enable()
    const h5PairCreate = await fetch(`${baseUrl}/api/server-pair/create`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${h5.token!}` },
    })
    expect(h5PairCreate.status).toBe(403)

    const h5TokensList = await fetch(`${baseUrl}/api/server-auth/tokens`, {
      headers: { Authorization: `Bearer ${h5.token!}` },
    })
    expect(h5TokensList.status).toBe(403)

    // Revoking the paired token immediately cuts off access
    const revokeRes = await fetch(`${baseUrl}/api/server-auth/tokens/${claimed.tokenId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${bootstrap.token}` },
    })
    expect(revokeRes.status).toBe(200)

    const revokedStatus = await fetch(`${baseUrl}/api/status`, {
      headers: { Authorization: `Bearer ${claimed.token}` },
    })
    expect(revokedStatus.status).toBe(401)
  })

  test('allows Desktop Host Mode CORS OPTIONS preflight when H5 is disabled while still blocking unauthenticated LAN requests', async () => {
    process.env[SERVER_MODE_ENV] = 'local'
    delete process.env.SERVER_AUTH_REQUIRED

    server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`

    // Before Host Mode / any Admin Token exists: cross-origin OPTIONS with Authorization is still blocked (403)
    const preHostOptions = await fetch(`${baseUrl}/api/status`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://192.168.1.99:1420',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'authorization, content-type',
      },
    })
    expect(preHostOptions.status).toBe(403)

    // Host Desktop user creates a pairing code using local access token
    const createPairRes = await fetch(`${baseUrl}/api/server-pair/create`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.CC_HAHA_LOCAL_ACCESS_TOKEN}`,
      },
    })
    expect(createPairRes.status).toBe(200)
    const { code } = await createPairRes.json() as { code: string }

    // Foreign browser Origin cannot abuse /api/server-pair/claim (prevents lockout DoS)
    const crossOriginClaim = await fetch(`${baseUrl}/api/server-pair/claim`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example',
      },
      body: JSON.stringify({ code: 'WRONG-CODE-0000' }),
    })
    expect(crossOriginClaim.status).toBe(403)

    // Remote Desktop claims pairing code
    const claimRes = await fetch(`${baseUrl}/api/server-pair/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, deviceName: 'Laptop Client' }),
    })
    expect(claimRes.status).toBe(200)
    const { token } = await claimRes.json() as { token: string }

    // Now CORS preflight OPTIONS with Authorization succeeds (204) even though H5 access is disabled
    const hostOptions = await fetch(`${baseUrl}/api/status`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'file://',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'authorization, content-type',
      },
    })
    expect(hostOptions.status).toBe(204)
    expect(hostOptions.headers.get('Access-Control-Allow-Origin')).toBe('file://')

    // Unauthenticated cross-origin GET STILL fails with 403
    const unauthGet = await fetch(`${baseUrl}/api/status`, {
      headers: { Origin: 'http://192.168.1.99:1420' },
    })
    expect(unauthGet.status).toBe(403)

    // Authenticated Remote Desktop GET from a non-loopback LAN client succeeds with remote-desktop identity & local host mode!
    const authGet = await fetch(`${baseUrl}/api/status`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: 'file://',
        'X-Forwarded-For': '192.168.1.99',
      },
    })
    expect(authGet.status).toBe(200)
    const statusBody = await authGet.json() as {
      serverMode: string
      authKind: string
      capabilities: { remoteAdmin: boolean; computerUse: boolean }
    }
    expect(statusBody.serverMode).toBe('local')
    expect(statusBody.authKind).toBe('remote-desktop')
    expect(statusBody.capabilities.remoteAdmin).toBe(true)
  })

  test('supports --public-url / CC_HAHA_PUBLIC_URL, Origin: null with H5 enabled, WS ticket auth, and immediate WS disconnect on token revoke', async () => {
    process.env[SERVER_MODE_ENV] = 'remote'
    process.env[SERVER_PUBLIC_URL_ENV] = 'https://env-vps.example.com'
    const authService = new ServerAdminAuthService()
    const admin = await authService.createToken('admin-owner')
    const desktop = await authService.createToken('desktop-client')

    server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    const wsBaseUrl = `ws://127.0.0.1:${server.port}`

    // 1. CLI `server pair --public-url` overrides env and embeds the public URL first
    const pairOut: string[] = []
    const pairExit = await runServerCli(
      ['pair', '--url', baseUrl, '--public-url', 'https://code.example.com/', '--json'],
      {
        stdout: (line) => pairOut.push(line),
        stderr: () => {},
      },
    )
    expect(pairExit).toBe(0)
    const pairPayload = JSON.parse(pairOut.join('\n')) as {
      ok: boolean
      publicUrl: string
      onlyPrivateAddresses: boolean
      connectUri: string
      addresses: Array<{ kind: string; url: string }>
    }
    expect(pairPayload.ok).toBe(true)
    expect(pairPayload.publicUrl).toBe('https://code.example.com')
    expect(pairPayload.onlyPrivateAddresses).toBe(false)
    expect(pairPayload.connectUri).toContain(encodeURIComponent('https://code.example.com'))
    expect(pairPayload.addresses[0]).toMatchObject({
      kind: 'public',
      url: 'https://code.example.com',
    })

    // Invalid --public-url is rejected with exit code 1
    const badErr: string[] = []
    const badExit = await runServerCli(
      ['pair', '--url', baseUrl, '--public-url', 'ftp://invalid.example'],
      {
        stdout: () => {},
        stderr: (line) => badErr.push(line),
      },
    )
    expect(badExit).toBe(1)
    expect(badErr.join('\n')).toContain('Invalid --public-url')

    // 2. Packaged Electron Origin: null works with Admin Token even when H5 is enabled
    await new H5AccessService().enable()
    const nullOriginAuth = await fetch(`${baseUrl}/api/status`, {
      headers: {
        Authorization: `Bearer ${desktop.token}`,
        Origin: 'null',
        'X-Forwarded-For': '203.0.113.5',
      },
    })
    expect(nullOriginAuth.status).toBe(200)
    expect(nullOriginAuth.headers.get('Access-Control-Allow-Origin')).toBe('null')

    // 3. Exchange Admin Token for a single-use WS ticket and open a WebSocket without ?token=
    const ticketRes = await fetch(`${baseUrl}/api/server-auth/ws-ticket`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${desktop.token}` },
    })
    expect(ticketRes.status).toBe(200)
    const ticketBody = await ticketRes.json() as { ok: boolean; ticket: string; ttlSeconds: number }
    expect(ticketBody.ok).toBe(true)
    expect(ticketBody.ticket).toMatch(/^wst_/)
    expect(ticketBody.ttlSeconds).toBe(30)

    const ws = new WebSocket(`${wsBaseUrl}/ws/ticket-session-1?ticket=${encodeURIComponent(ticketBody.ticket)}`)
    const opened = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 3_000)
      ws.addEventListener('open', () => {
        clearTimeout(timer)
        resolve(true)
      })
      ws.addEventListener('error', () => {
        clearTimeout(timer)
        resolve(false)
      })
    })
    expect(opened).toBe(true)

    // Replaying the same single-use WS ticket fails
    const replayUpgrade = await fetch(`${baseUrl}/ws/ticket-session-1?ticket=${encodeURIComponent(ticketBody.ticket)}`)
    expect(replayUpgrade.status).toBe(401)

    // 4. Revoking the desktop token immediately closes its live WebSocket with code 4001
    const closedPromise = new Promise<{ code: number; reason: string }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for WS close on revoke')), 3_000)
      ws.addEventListener('close', (event) => {
        clearTimeout(timer)
        resolve({ code: event.code, reason: event.reason })
      })
    })

    const revokeRes = await fetch(`${baseUrl}/api/server-auth/tokens/${desktop.record.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${admin.token}` },
    })
    expect(revokeRes.status).toBe(200)

    const closed = await closedPromise
    expect(closed.code).toBe(4001)
  })
})
