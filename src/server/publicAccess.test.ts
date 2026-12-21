import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { createHash, createHmac } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createResumableSocketHandler } from './ws/resumableStreams.js'
import { PublicAccessServer, isPublicBusinessPathAllowed, migratePublicAccessStore } from './publicAccess.js'
import { handleVoiceApi } from './api/voice.js'
import { fakeProviderRecord, fakeTargets } from './services/voice/__tests__/fakeCorrection.js'
import { FakeProvider, makeWav, memoryPreferencesStore } from './services/voice/__tests__/fakeProvider.js'
import { VoiceServiceError } from './services/voice/errors.js'
import { VoiceProviderRegistry } from './services/voice/registry.js'
import { VOICE_LIMITS, type SpeechProvider } from './services/voice/types.js'
import { VoiceService } from './services/voice/voiceService.js'

const cleanups: Array<() => void> = []
afterEach(() => { while (cleanups.length) cleanups.pop()!() })

function fixture(
  handleApiRequest: (request: Request, url: URL) => Promise<Response> =
    async () => Response.json({ ok: true, env: { API_KEY: 'fake-provider-secret' }, language: 'en' }),
  origin = 'https://fixture.trycloudflare.com',
  connectivity: Pick<ConstructorParameters<typeof PublicAccessServer>[0], 'resolveProxy' | 'verifyGateway' | 'onOriginChanged' | 'networkInterfaces'> = {},
  sockets: Pick<ConstructorParameters<typeof PublicAccessServer>[0], 'websocket' | 'terminateDeviceStreams'> = {} as never,
) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'remote-access-test-'))
  const oldToken = process.env.CC_HAHA_LOCAL_ACCESS_TOKEN
  process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = 'fixture-process-credential'
  let clock = 1000
  const messages: unknown[] = []
  const storePath = path.join(dir, 'devices.json')
  const service = new PublicAccessServer({
    ...connectivity,
    storePath, now: () => clock, serverPort: () => 3456,
    handleApiRequest,
    handleStatic: async () => new Response('<html>fixture</html>'),
    websocket: { message: (_ws, payload) => { messages.push(payload) } },
    ...sockets,
  })
  service.enable(origin)
  const base = `http://127.0.0.1:${service.status().port}`
  cleanups.push(() => {
    service.disable()
    if (oldToken === undefined) delete process.env.CC_HAHA_LOCAL_ACCESS_TOKEN
    else process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = oldToken
    rmSync(dir, { recursive: true, force: true })
  })
  const control = async (route: string, body: unknown = {}, method = 'POST', authorized = true) => service.control(new Request(`http://localhost/api/public-access/${route}`, {
    method, headers: authorized ? { Authorization: 'Bearer fixture-process-credential' } : {}, ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
  }))
  const remote = (route: string, body?: unknown, cookie?: string, requestOrigin = origin) => fetch(`${base}${route}`, {
    method: body === undefined ? 'GET' : 'POST', headers: { Origin: requestOrigin, ...(cookie ? { Cookie: cookie } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), redirect: 'manual',
  })
  const pair = async () => {
    const code = await (await control('pairing')).json() as { secret: string }
    const pending = await (await remote('/api/public-access/pair', { secret: code.secret, name: 'Fixture phone' })).json() as { id: string, claimSecret: string }
    await control('approve', { id: pending.id })
    const response = await remote('/api/public-access/claim', pending)
    return { cookie: response.headers.get('set-cookie')!.split(';')[0]!, response, pending, code }
  }
  const pairNative = async () => {
    const code = await (await control('pairing')).json() as { secret: string }
    const pending = await (await remote('/api/public-access/pair', { secret: code.secret, name: 'Fixture native phone', clientType: 'native' })).json() as { id: string, claimSecret: string }
    await control('approve', { id: pending.id })
    const response = await remote('/api/public-access/claim', pending)
    const claim = await response.json() as { status: string, token: string, tokenType: string, deviceId: string, expiresAt: number }
    return { claim, response, pending, code }
  }
  const native = (route: string, token: string, init: RequestInit = {}) => fetch(`${base}${route}`, {
    ...init, headers: { Origin: origin, Authorization: `Bearer ${token}`, ...init.headers }, redirect: 'manual',
  })
  return { service, storePath, base, control, remote, pair, pairNative, native, messages, advance: (ms: number) => { clock += ms } }
}

describe('pairing outlives the listener', () => {
  test('a stopped listener makes a device inactive but still paired; revoking or expiry ends the pairing', async () => {
    const remote = fixture()
    const { claim } = await remote.pairNative()
    // Paired up front: a new listener after enable() has a port the fixture does not know.
    const second = await remote.pairNative()
    expect([remote.service.isDeviceActive(claim.deviceId), remote.service.isDevicePaired(claim.deviceId)]).toEqual([true, true])
    // cloudflared restarts: the desktop stops the listener until the tunnel is back.
    remote.service.disable()
    expect([remote.service.isDeviceActive(claim.deviceId), remote.service.isDevicePaired(claim.deviceId)]).toEqual([false, true])
    remote.service.enable('https://fixture.trycloudflare.com')
    expect(remote.service.isDeviceActive(claim.deviceId)).toBe(true)
    await remote.control('revoke', { id: claim.deviceId })
    expect(remote.service.isDevicePaired(claim.deviceId)).toBe(false)
    expect(remote.service.isDevicePaired(second.claim.deviceId)).toBe(true)
    remote.advance(31 * 24 * 60 * 60_000)
    expect(remote.service.isDevicePaired(second.claim.deviceId)).toBe(false)
  })

  test('before the listener ever starts, pairing is read from disk without creating the store', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'remote-access-paired-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const storePath = path.join(dir, 'devices.json')
    const service = (now = 1000) => new PublicAccessServer({ storePath, now: () => now, serverPort: () => 3456, handleApiRequest: async () => new Response(), handleStatic: async () => null, websocket: { message() {} } })
    expect(service().isDevicePaired('phone')).toBe(false)
    expect(existsSync(storePath)).toBe(false)
    writeFileSync(storePath, JSON.stringify({ version: 1, devices: [{ id: 'phone', name: 'Phone', createdAt: 1, expiresAt: 5000, tokenHash: 'a'.repeat(64) }] }))
    expect(service().isDevicePaired('phone')).toBe(true)
    expect(service(6000).isDevicePaired('phone')).toBe(false)
    // A store from a newer version is not evidence that the pairing is gone.
    writeFileSync(storePath, JSON.stringify({ version: 9, devices: [] }))
    expect(service().isDevicePaired('phone')).toBe(true)
  })
})

describe('public transport boundary', () => {
  test('Cloudflare origin retains application pairing, revocation and origin checks behind loopback proxy', async () => {
    const origin = 'https://workstation.trycloudflare.com'
    const f = fixture(undefined, origin)
    // Cloudflare forwarding headers are not application device credentials.
    const headers = { Origin: origin, 'CF-Connecting-IP': '192.0.2.25', 'CF-Access-Authenticated-User-Email': 'fixture@example.test' }
    expect((await fetch(`${f.base}/api/sessions`, { headers })).status).toBe(401)
    const { claim } = await f.pairNative()
    expect((await f.native('/api/sessions', claim.token)).status).toBe(200)
    expect((await f.native('/api/sessions', claim.token, { headers: { Origin: 'https://other.trycloudflare.com' } })).status).toBe(403)
    await f.control('revoke', { id: claim.deviceId })
    expect((await f.native('/api/sessions', claim.token)).status).toBe(401)
  })

  test('public readiness identifies this gateway and rotates on a new listener', async () => {
    const f = fixture()
    const before = f.service.status().gatewayId
    expect(before).toBeString()
    expect(await (await f.remote('/health')).json()).toEqual({ status: 'ok', gatewayId: before })
    f.service.disable()
    expect(f.service.status().gatewayId).toBeNull()
    f.service.enable('https://fixture.trycloudflare.com')
    expect(f.service.status().gatewayId).not.toBe(before)
  })

  test('proxy credentials and public verification remain authenticated desktop-only controls', async () => {
    const calls: unknown[] = []
    const f = fixture(undefined, 'https://fixture.trycloudflare.com', {
      resolveProxy: async () => ({ proxyUrl: 'http://fixture:fake-private-password@127.0.0.1:8888' }),
      verifyGateway: async (origin, gatewayId) => { calls.push([origin, gatewayId]); return true },
    })
    expect((await f.control('network', {}, 'GET', false)).status).toBe(403)
    expect((await f.control('verify', {}, 'POST', false)).status).toBe(403)
    expect(await (await f.control('network', {}, 'GET')).json()).toEqual({ proxyUrl: 'http://fixture:fake-private-password@127.0.0.1:8888' })
    expect(await (await f.control('verify')).json()).toEqual({ ok: true })
    expect(calls).toEqual([['https://fixture.trycloudflare.com', f.service.status().gatewayId]])
    const { claim } = await f.pairNative()
    for (const route of ['/api/public-access/network', '/api/public-access/verify']) {
      const response = await f.native(route, claim.token)
      expect(response.status).toBe(404)
      expect(await response.text()).not.toContain('fake-private-password')
    }
  })

  test('classifies unavailable system proxy routing without exposing its diagnostic', async () => {
    const f = fixture(undefined, 'https://fixture.trycloudflare.com', {
      resolveProxy: async () => { throw new Error('fake-user:fake-secret@broken-system-proxy') },
    })
    const response = await f.control('network', {}, 'GET')
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'Network proxy unavailable', code: 'proxy' })
  })

  test('correlates authenticated connection checks with the host attempt and ignores arbitrary header text', async () => {
    const calls: unknown[] = []
    const f = fixture(undefined, 'https://fixture.trycloudflare.com', {
      resolveProxy: async context => { calls.push(['network', context]); return { proxyUrl: null } },
      verifyGateway: async (_origin, _gateway, context) => { calls.push(['verify', context]); return true },
    })
    const attemptId = '81d5559c-a61e-4871-a185-4e7aaf02c693'
    for (const [route, method, attempt] of [['network', 'GET', attemptId], ['verify', 'POST', attemptId], ['network', 'GET', 'not-a-valid-id;password=private-secret']]) {
      const response = await f.service.control(new Request(`http://localhost/api/public-access/${route}`, { method, headers: { Authorization: 'Bearer fixture-process-credential', 'X-CC-Haha-Connection-Attempt': attempt } }))
      expect(response.ok).toBe(true)
    }
    expect(calls).toEqual([['network', { attemptId }], ['verify', { attemptId }], ['network', {}]])

    // Opt-in quiet flag on /verify is forwarded for low-frequency liveness probes only when explicitly true.
    calls.length = 0
    for (const body of [{ quiet: true }, { quiet: false }, { quiet: 'yes' }]) {
      const response = await f.service.control(new Request('http://localhost/api/public-access/verify', {
        method: 'POST',
        headers: { Authorization: 'Bearer fixture-process-credential', 'Content-Type': 'application/json', 'X-CC-Haha-Connection-Attempt': attemptId },
        body: JSON.stringify(body),
      }))
      expect(response.ok).toBe(true)
    }
    expect(calls).toEqual([['verify', { attemptId, quiet: true }], ['verify', { attemptId }], ['verify', { attemptId }]])
  })
  test('custom tunnels use the requested fixed port across restarts without changing device credentials', async () => {
    const f = fixture()
    const { claim } = await f.pairNative()
    const port = f.service.status().port!
    f.service.disable()
    const enabled = await f.control('enable', { port, publicUrl: 'https://fixture.trycloudflare.com' })
    expect(enabled.status).toBe(200)
    expect(await enabled.json()).toMatchObject({ enabled: true, port, publicUrl: 'https://fixture.trycloudflare.com' })
    expect((await f.native('/api/sessions', claim.token)).status).toBe(200)
    f.service.disable()
    expect((await f.control('enable', { port, publicUrl: 'https://fixture.trycloudflare.com' })).status).toBe(200)
    expect((await f.native('/api/sessions', claim.token)).status).toBe(200)
  })

  test.each([null, '17463', 0, 1023, 65536, 17463.5, true, {}, []].map(port => [port]))('rejects invalid explicit custom port %j without changing the running gateway', async port => {
    const f = fixture()
    const before = f.service.status()
    const response = await f.control('enable', { port, publicUrl: 'https://other.example' })
    expect(response.status).toBe(400)
    expect(f.service.status()).toEqual(before)
  })

  test('a running gateway refuses a different port before changing its origin', async () => {
    const f = fixture()
    const before = f.service.status()
    const port = before.port === 17463 ? 17464 : 17463
    expect((await f.control('enable', { port, publicUrl: 'https://other.example' })).status).toBe(400)
    expect(f.service.status()).toEqual(before)
  })

  test('an occupied fixed port fails closed instead of silently picking another port', async () => {
    const f = fixture()
    f.service.disable()
    const occupied = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('other service') })
    cleanups.push(() => { occupied.stop(true) })
    const response = await f.control('enable', { port: occupied.port, publicUrl: 'https://fixture.trycloudflare.com' })
    expect(response.status).toBe(400)
    expect(f.service.status()).toMatchObject({ enabled: false, port: null })
    expect(await (await fetch(`http://127.0.0.1:${occupied.port}`)).text()).toBe('other service')
  })

  test('custom tunnel setup never accepts a non-HTTPS origin or a path prefix', async () => {
    const f = fixture()
    f.service.disable()
    for (const publicUrl of ['http://example.test', 'https://example.test/desktop/a', 'https://example.test?token=secret', 42, null]) {
      expect((await f.control('enable', { publicUrl })).status).toBe(400)
      expect(f.service.status().enabled).toBe(false)
    }
  })

  test('loopback Host and local bearer cannot bypass cookie authentication on remote listener', async () => {
    const f = fixture()
    const response = await f.service.fetch(new Request('http://localhost/api/sessions', { headers: { Host: 'localhost', Authorization: 'Bearer fixture-process-credential' } }), {} as never)
    expect(response?.status).toBe(401)
    expect((await f.control('status', {}, 'GET', false)).status).toBe(403)
    expect((await f.remote('/api/public-access/enable', {})).status).toBe(404)
  })

  test('pairing is single use, requires approval, stores hash, and issues protected host-only cookie', async () => {
    const f = fixture()
    const code = await (await f.control('pairing')).json()
    const pending = await (await f.remote('/api/public-access/pair', { secret: code.secret, name: 'Phone' })).json()
    expect((await f.remote('/api/public-access/pair', { secret: code.secret })).status).toBe(401)
    expect(await (await f.remote('/api/public-access/claim', pending)).json()).toEqual({ status: 'pending' })
    await f.control('approve', { id: pending.id })
    const claimed = await f.remote('/api/public-access/claim', pending)
    const cookie = claimed.headers.get('set-cookie')!
    expect(cookie).toContain('Secure; HttpOnly; SameSite=Strict')
    expect(cookie).not.toContain('Domain=')
    expect(cookie).toContain('Max-Age=2592000')
    expect(readFileSync(f.storePath, 'utf8')).not.toContain(cookie.split(';')[0]!.split('=')[1]!)
    expect(JSON.stringify(f.service.status())).not.toContain('tokenHash')
    expect((await f.remote('/api/public-access/claim', pending)).status).toBe(401)
    expect((await f.remote('/api/sessions', undefined, cookie)).status).toBe(200)
    expect((await f.remote('/api/settings/user', undefined, cookie)).status).toBe(200)
    expect(await (await f.remote('/api/settings/user', undefined, cookie)).json()).toEqual({ language: 'en' })
    expect(await (await f.remote('/api/providers/auth-status', undefined, cookie)).json()).toEqual({ hasAuth: false, source: 'none' })
  })

  test('a provider-scoped auth-status passes the policy with its query and returns only status fields', async () => {
    const requested: string[] = []
    const f = fixture(async (_request, url) => {
      requested.push(`${url.pathname}${url.search}`)
      return Response.json({
        hasAuth: true, source: 'cc-haha-provider', activeProvider: 'Fixture provider',
        apiKey: 'fake-provider-secret', env: { ANTHROPIC_API_KEY: 'fake-provider-secret' },
      })
    })
    const { cookie } = await f.pair()
    const response = await f.remote('/api/providers/auth-status?providerId=fixture-provider', undefined, cookie)
    expect(response.status).toBe(200)
    const text = await response.text()
    expect(JSON.parse(text)).toEqual({ hasAuth: true, source: 'cc-haha-provider', activeProvider: 'Fixture provider' })
    expect(text).not.toContain('fake-provider-secret')
    expect(requested).toEqual(['/api/providers/auth-status?providerId=fixture-provider'])
  })

  test('expired and rejected pairings cannot become a device', async () => {
    const f = fixture()
    const code = await (await f.control('pairing')).json()
    f.advance(300_001)
    expect((await f.remote('/api/public-access/pair', { secret: code.secret })).status).toBe(401)
    const next = await (await f.control('pairing')).json()
    const pending = await (await f.remote('/api/public-access/pair', { secret: next.secret })).json()
    await f.control('reject', { id: pending.id })
    expect(await (await f.remote('/api/public-access/claim', pending)).json()).toEqual({ status: 'rejected' })
    expect(f.service.status().devices).toHaveLength(0)
  })

  test('cross-site requests and privileged routes remain forbidden after pairing', async () => {
    const f = fixture()
    const { cookie } = await f.pair()
    expect((await f.remote('/api/sessions', {}, cookie, 'https://attacker.example')).status).toBe(403)
    expect((await f.remote('/api/sessions', {}, cookie, '')).status).toBe(403)
    for (const route of ['/api/providers/auth-status/extra', '/sdk/session', '/proxy/v1/messages', '/api/providers/settings', '/api/settings', '/api//settings/session-cleanup/', '/api/diagnostics', '/api/h5-access']) {
      expect((await f.remote(route, undefined, cookie)).status).toBe(403)
    }
    expect((await f.remote('/')).headers.get('location')).toBe('/remote')
  })

  test('revocation rejects subsequent requests and closes an existing WebSocket', async () => {
    const f = fixture()
    const { cookie, pending } = await f.pair()
    const ws = new WebSocket(f.base.replace('http:', 'ws:') + '/ws/fixture', { headers: { Origin: 'https://fixture.trycloudflare.com', Cookie: cookie } })
    await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = reject })
    ws.send('fixture-message')
    await Bun.sleep(10)
    expect(f.messages).toEqual(['fixture-message'])
    const closed = new Promise<void>(resolve => { ws.onclose = () => resolve() })
    await f.control('revoke', { id: pending.id })
    await closed
    expect((await f.remote('/api/sessions', undefined, cookie)).status).toBe(401)
  })

  test('every WebSocket message rechecks expiry without waiting for the cleanup timer', async () => {
    const f = fixture()
    const { cookie } = await f.pair()
    const ws = new WebSocket(f.base.replace('http:', 'ws:') + '/ws/fixture', { headers: { Origin: 'https://fixture.trycloudflare.com', Cookie: cookie } })
    await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = reject })
    f.advance(30 * 24 * 60 * 60_000 + 1)
    const closed = new Promise<void>(resolve => { ws.onclose = () => resolve() })
    ws.send('must-not-reach-agent')
    await closed
    expect(f.messages).toEqual([])
  })

  test('session expiry, disable, and restart preserve only valid device hashes', async () => {
    const f = fixture()
    const { cookie } = await f.pair()
    const firstPort = f.service.status().port
    expect(f.service.enable().port).toBe(firstPort)
    f.service.disable()
    expect(f.service.status().enabled).toBe(false)
    f.service.enable('https://fixture.trycloudflare.com')
    const restored = await fetch(`http://127.0.0.1:${f.service.status().port}/api/public-access/session`, { headers: { Cookie: cookie } })
    expect(await restored.json()).toEqual({ authenticated: true, expiresAt: 1000 + 30 * 24 * 60 * 60_000 })
    f.advance(30 * 24 * 60 * 60_000 + 1)
    expect(f.service.status().devices).toHaveLength(0)
  })

  test('pairing attempts are bounded', async () => {
    const f = fixture()
    let status = 0
    for (let i = 0; i < 21; i++) status = (await f.remote('/api/public-access/pair', { secret: 'invalid' })).status
    expect(status).toBe(429)
  })

  test('native pairing requires approval and issues a one-time bearer claim without a browser cookie', async () => {
    const f = fixture()
    const code = await (await f.control('pairing')).json()
    const pending = await (await f.remote('/api/public-access/pair', { secret: code.secret, name: 'Native phone', clientType: 'native' })).json()
    expect((await f.remote('/api/public-access/pair', { secret: code.secret, clientType: 'native' })).status).toBe(401)
    expect(await (await f.remote('/api/public-access/claim', pending)).json()).toEqual({ status: 'pending' })
    expect((await f.remote('/api/public-access/claim', { ...pending, claimSecret: 'incorrect' })).status).toBe(401)
    await f.control('approve', { id: pending.id })
    const response = await f.remote('/api/public-access/claim', pending)
    const claim = await response.json()
    expect(response.status).toBe(200)
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(claim).toEqual({ status: 'approved', token: expect.stringMatching(/^native_[A-Za-z0-9_-]{43}$/), tokenType: 'Bearer', deviceId: pending.id, expiresAt: 1000 + 30 * 24 * 60 * 60_000 })
    expect(readFileSync(f.storePath, 'utf8')).not.toContain(claim.token)
    expect(JSON.stringify(f.service.status())).not.toContain(claim.token)
    expect((await f.remote('/api/public-access/claim', pending)).status).toBe(401)
    expect(await (await f.native('/api/public-access/session', claim.token)).json()).toEqual({ authenticated: true, expiresAt: 1000 + 30 * 24 * 60 * 60_000 })
    expect((await f.native('/api/sessions', claim.token)).status).toBe(200)
    expect((await f.native('/api/sessions', claim.token, { method: 'POST', body: '{}' })).status).toBe(200)
    expect(await (await f.native('/api/settings/user', claim.token)).json()).toEqual({ language: 'en' })
  })

  test('pairing fixes the credential kind and rejects unsupported kinds without consuming the pairing secret', async () => {
    const f = fixture()
    const code = await (await f.control('pairing')).json()
    expect((await f.remote('/api/public-access/pair', { secret: code.secret, clientType: 'unknown' })).status).toBe(400)
    const pending = await (await f.remote('/api/public-access/pair', { secret: code.secret })).json()
    await f.control('approve', { id: pending.id })
    const response = await f.remote('/api/public-access/claim', { ...pending, clientType: 'native' })
    expect(response.headers.get('set-cookie')).toContain('Secure; HttpOnly; SameSite=Strict')
    expect(await response.json()).toEqual({ status: 'approved' })
  })

  test('native and cookie credentials do not substitute for each other or for local credentials', async () => {
    const f = fixture()
    const { claim } = await f.pairNative()
    const { cookie } = await f.pair()
    const cookieToken = cookie.slice(cookie.indexOf('=') + 1)
    for (const token of [cookieToken, 'fixture-process-credential', 'fake-lan-token', 'native_wrong', claim.token + 'extra']) {
      expect((await f.native('/api/sessions', token)).status).toBe(401)
      const socketResponse = await f.service.fetch(new Request(`${f.base}/ws/fixture`, { headers: { Origin: 'https://fixture.trycloudflare.com', Authorization: `Bearer ${token}` } }), { upgrade: () => { throw new Error('Must not upgrade') } } as never)
      expect(socketResponse?.status).toBe(401)
    }
    expect((await f.remote('/api/sessions', undefined, `__Host-haha-remote=${claim.token}`)).status).toBe(401)
    expect((await f.remote(`/api/sessions?token=${encodeURIComponent(claim.token)}`)).status).toBe(401)
    expect((await f.native('/api/sessions', 'invalid', { headers: { Cookie: cookie } })).status).toBe(401)
    expect((await f.remote('/api/sessions', undefined, cookie)).status).toBe(200)
  })

  test('native bearer preserves origin checks and the remote business allowlist', async () => {
    const f = fixture()
    const { claim } = await f.pairNative()
    expect((await f.native('/api/sessions', claim.token, { headers: { Origin: 'https://attacker.example' } })).status).toBe(403)
    expect((await f.native('/api/sessions', claim.token, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status).toBe(403)
    expect((await f.native('/api/sessions', claim.token, { headers: { 'Sec-Fetch-Site': 'same-site' } })).status).toBe(403)
    expect((await f.native('/api/sessions', claim.token, { method: 'POST', headers: { Origin: '' }, body: '{}' })).status).toBe(403)
    for (const route of ['/sdk/session', '/proxy/v1/messages', '/api/providers/settings', '/api/settings', '/api/diagnostics', '/api/h5-access', '/local-file/private', '/preview-fs/private']) {
      expect((await f.native(route, claim.token)).status).toBe(403)
    }
    expect((await f.native('/api/permissions/mode', claim.token, { method: 'PUT', body: '{}' })).status).toBe(403)
    expect((await f.native('/api/public-access/approve', claim.token, { method: 'POST', body: '{}' })).status).toBe(404)
    // A valid token must not reach the upgrade function without a valid origin.
    for (const origin of ['', 'https://attacker.example']) {
      const response = await f.service.fetch(new Request(`${f.base}/ws/fixture`, { headers: { Origin: origin, Authorization: `Bearer ${claim.token}` } }), { upgrade: () => { throw new Error('Must not upgrade') } } as never)
      expect(response?.status).toBe(403)
    }
  })

  test('native sockets opt into tool image references and never receive livePreview opt-in through public access', async () => {
    const f = fixture()
    const { claim } = await f.pairNative()
    const upgrades: Array<{ mediaRefs?: boolean; livePreview?: boolean }> = []
    const server = { upgrade: (_request: Request, options: { data: { mediaRefs?: boolean; livePreview?: boolean } }) => { upgrades.push(options.data); return true } }
    const headers = { Origin: 'https://fixture.trycloudflare.com', Authorization: `Bearer ${claim.token}` }
    await f.service.fetch(new Request(`${f.base}/ws/fixture?media=ref&livePreview=1`, { headers }), server as never)
    await f.service.fetch(new Request(`${f.base}/ws/fixture?livePreview=1`, { headers }), server as never)
    expect(upgrades.map(data => data.mediaRefs)).toEqual([true, false])
    expect(upgrades.every(data => !data.livePreview)).toBe(true)
    expect(isPublicBusinessPathAllowed(new URL('https://x/api/sessions/s/tool-images/toolu_1/0?variant=full'), 'GET')).toBe(true)
  })

  test('rejected or expired native pairings never issue a bearer token', async () => {
    const f = fixture()
    const code = await (await f.control('pairing')).json()
    const pending = await (await f.remote('/api/public-access/pair', { secret: code.secret, clientType: 'native' })).json()
    await f.control('reject', { id: pending.id })
    expect(await (await f.remote('/api/public-access/claim', pending)).json()).toEqual({ status: 'rejected' })
    const nextCode = await (await f.control('pairing')).json()
    const next = await (await f.remote('/api/public-access/pair', { secret: nextCode.secret, clientType: 'native' })).json()
    await f.control('approve', { id: next.id })
    f.advance(300_001)
    expect((await f.remote('/api/public-access/claim', next)).status).toBe(401)
    expect(f.service.status().devices).toHaveLength(0)
  })

  test.each(['revoke', 'expire', 'disable'] as const)('native WebSocket authentication and %s stop access', async (action) => {
    const f = fixture()
    const { claim, pending } = await f.pairNative()
    const ws = new WebSocket(f.base.replace('http:', 'ws:') + '/ws/fixture', { headers: { Origin: 'https://fixture.trycloudflare.com', Authorization: `Bearer ${claim.token}` } })
    cleanups.push(() => ws.close())
    await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = reject })
    ws.send('native-message')
    await Bun.sleep(10)
    expect(f.messages).toEqual(['native-message'])
    const closed = new Promise<number>(resolve => { ws.onclose = event => resolve(event.code) })
    if (action === 'revoke') await f.control('revoke', { id: pending.id })
    if (action === 'expire') {
      f.advance(30 * 24 * 60 * 60_000 + 1)
      ws.send('must-not-reach-agent')
    }
    if (action === 'disable') f.service.disable()
    expect(await closed).toBe(action === 'disable' ? 1012 : 1008)
    expect(f.messages).toEqual(['native-message'])
    const response = await f.service.fetch(new Request(`${f.base}/api/sessions`, { headers: { Origin: 'https://fixture.trycloudflare.com', Authorization: `Bearer ${claim.token}` } }), {} as never)
    expect(response?.status).toBe(action === 'disable' ? 503 : 401)
  })

  test('native credentials reload from the existing hash-only device store and expire normally', async () => {
    const f = fixture()
    const { claim } = await f.pairNative()
    f.service.disable()
    let clock = 1000
    const restored = new PublicAccessServer({
      storePath: f.storePath, now: () => clock, serverPort: () => 3456,
      handleApiRequest: async () => Response.json({ ok: true }), handleStatic: async () => null, websocket: { message() {} },
    })
    cleanups.push(() => restored.disable())
    restored.enable('https://fixture.trycloudflare.com')
    const request = () => restored.fetch(new Request('https://fixture.trycloudflare.com/api/sessions', { headers: { Origin: 'https://fixture.trycloudflare.com', Authorization: `Bearer ${claim.token}` } }), {} as never)
    expect((await request())?.status).toBe(200)
    clock = claim.expiresAt
    expect((await request())?.status).toBe(401)
    const stored = JSON.parse(readFileSync(f.storePath, 'utf8'))
    expect(stored.version).toBe(1)
    expect(Object.keys(stored.devices[0]).sort()).toEqual(['createdAt', 'expiresAt', 'id', 'name', 'tokenHash'])
  })

  test('old store migration preserves unknown fields and never upgrades LAN token to remote access', () => {
    expect(migratePublicAccessStore({ version: 0, legacyToken: 'fake-lan-token', futureField: 42 })).toEqual({ version: 1, devices: [], legacyToken: 'fake-lan-token', futureField: 42 })
    expect(() => migratePublicAccessStore({ version: 2 })).toThrow('Unsupported')
    const f = fixture()
    f.service.disable()
    writeFileSync(f.storePath, JSON.stringify({ version: 0, futureField: { kept: true } }))
    const next = new PublicAccessServer({ storePath: f.storePath, handleApiRequest: async () => new Response(), handleStatic: async () => null, websocket: { message() {} }, serverPort: () => 3456 })
    try {
      next.enable()
      expect(JSON.parse(readFileSync(f.storePath, 'utf8'))).toEqual({ version: 1, devices: [], futureField: { kept: true } })
    } finally { next.disable() }
  })

  test('business allowlist normalizes routes like the router', () => {
    expect(isPublicBusinessPathAllowed(new URL('https://example.test/api//settings/user/'), 'GET')).toBe(true)
    expect(isPublicBusinessPathAllowed(new URL('https://example.test/api//settings/user/'), 'PUT')).toBe(true)
    expect(isPublicBusinessPathAllowed(new URL('https://example.test/api/permissions/mode'), 'PUT')).toBe(false)
    expect(isPublicBusinessPathAllowed(new URL('https://example.test/api/models/current'), 'PUT')).toBe(true)
    expect(isPublicBusinessPathAllowed(new URL('https://example.test/api/effort'), 'PUT')).toBe(true)
  })
})


test('remote scheduled task routes stay restricted to the scheduler contract', () => {
  const allowed = (path: string, method: string) => isPublicBusinessPathAllowed(new URL(path, 'https://fixture.test'), method)
  for (const [path, method] of [['/api/scheduled-tasks', 'GET'], ['/api/scheduled-tasks', 'POST'], ['/api/scheduled-tasks/id', 'PUT'], ['/api/scheduled-tasks/id', 'DELETE'], ['/api/scheduled-tasks/id/run', 'POST'], ['/api/scheduled-tasks/id/runs', 'GET'], ['/api/scheduled-tasks/runs', 'GET'], ['/api/scheduled-tasks/runs/run-id', 'GET']]) expect(allowed(path!, method!)).toBe(true)
  for (const [path, method] of [['/api/scheduled-tasks', 'DELETE'], ['/api/scheduled-tasks/runs', 'POST'], ['/api/scheduled-tasks/id/run', 'PUT'], ['/api/scheduled-tasks/id/runs/extra', 'GET'], ['/api/scheduled-tasks/id/unknown', 'POST']]) expect(allowed(path!, method!)).toBe(false)
})

test('remote notification readiness is an exact read-only scheduler resource', () => {
  const endpoint = '/api/scheduled-tasks/notification-capabilities'
  const allowed = (path: string, method = 'GET') => isPublicBusinessPathAllowed(new URL(path, 'https://fixture.test'), method)
  expect(allowed(endpoint)).toBe(true)
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) expect(allowed(endpoint, method)).toBe(false)
  for (const path of [endpoint + '/extra', endpoint + '/', endpoint + '?include=secrets', '/api/adapters']) expect(allowed(path)).toBe(false)
})

test('draft prompt-optimize and read-only session-collaboration candidate lookup stay tightly scoped', async () => {
  const calls: string[] = []
  const f = fixture(async (request, url) => {
    calls.push(`${request.method} ${url.pathname}${url.search}`)
    return Response.json({ ok: true })
  })
  const { claim } = await f.pairNative()

  for (const [route, method, body] of [
    ['/api/prompt-optimize', 'POST', { requestId: '00000000-0000-4000-8000-000000000001', prompt: 'hello' }],
    ['/api/prompt-optimize/00000000-0000-4000-8000-000000000001', 'DELETE'],
    ['/api/session-collaboration', 'GET'],
    ['/api/session-collaboration?query=deploy&limit=20&offset=0', 'GET'],
  ] as const) {
    const res = await f.native(route, claim.token, {
      method,
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    })
    expect([method, route, res.status]).toEqual([method, route, 200])
  }

  for (const [route, method] of [
    ['/api/prompt-optimize', 'GET'],
    ['/api/prompt-optimize', 'PUT'],
    ['/api/prompt-optimize', 'DELETE'],
    ['/api/prompt-optimize/req-1', 'GET'],
    ['/api/prompt-optimize/req-1', 'POST'],
    ['/api/prompt-optimize/req-1/extra', 'DELETE'],
    ['/api/session-collaboration', 'POST'],
    ['/api/session-collaboration', 'PUT'],
    ['/api/session-collaboration', 'DELETE'],
    ['/api/session-collaboration/read', 'GET'],
    ['/api/session-collaboration/s1/delegation', 'GET'],
    ['/api/session-collaboration/s1/stop', 'POST'],
    ['/api/session-collaboration?extra=1', 'GET'],
    ['/api/session-collaboration?query=ok&secret=1', 'GET'],
  ] as const) {
    const res = await f.native(route, claim.token, {
      method,
      ...(method === 'POST' || method === 'PUT' ? { body: '{}' } : {}),
    })
    expect([method, route, res.status]).toEqual([method, route, 403])
  }

  expect(calls).toEqual([
    'POST /api/prompt-optimize',
    'DELETE /api/prompt-optimize/00000000-0000-4000-8000-000000000001',
    'GET /api/session-collaboration',
    'GET /api/session-collaboration?query=deploy&limit=20&offset=0',
  ])
})

test('session status exposes only the authenticated device expiry', async () => {
  const f = fixture()
  const { claim } = await f.pairNative()
  expect(await (await f.remote('/api/public-access/session')).json()).toEqual({ authenticated: false })
  expect(await (await f.native('/api/public-access/session', claim.token)).json()).toEqual({ authenticated: true, expiresAt: claim.expiresAt })
  f.advance(30 * 24 * 60 * 60_000 + 1)
  expect(await (await f.native('/api/public-access/session', claim.token)).json()).toEqual({ authenticated: false })
})

test('remote settings retain normalized auto-question settings through the second projection', async () => {
  const f = fixture(async () => Response.json({ autoQuestion: { enabled: true, timeoutMinutes: 5, secret: 'never' }, env: { SECRET: 'never' } }))
  const { claim } = await f.pairNative()
  expect(await (await f.native('/api/settings/user', claim.token)).json()).toEqual({ autoQuestion: { enabled: true, timeoutMinutes: 5 } })
})

test('profile projection is authenticated and the only desktop preference route available remotely', async () => {
  const calls: string[] = []
  const f = fixture(async (request, url) => {
    calls.push(`${request.method} ${url.pathname}`)
    return Response.json({ profile: { displayName: 'Fixture', subtitle: '', avatarDataUrl: null } })
  })
  const route = '/api/desktop-ui/preferences/profile'
  expect((await f.remote(route)).status).toBe(401)
  const { claim } = await f.pairNative()
  expect((await f.native(route, claim.token)).status).toBe(200)
  for (const method of ['PUT', 'POST', 'DELETE', 'PATCH']) {
    expect((await f.native(route, claim.token, { method })).status).toBe(403)
  }
  for (const blocked of [
    '/api/desktop-ui/preferences',
    '/api/desktop-ui/preferences/sidebar',
    '/api/desktop-ui/preferences/profile/avatar',
    '/api/desktop-ui/preferences/profile/extra',
    '/api/desktop-ui/preferences/profile?include=sidebar',
    '/api//desktop-ui/preferences/profile',
    '/api/desktop-ui/preferences/profile/',
  ]) expect((await f.native(blocked, claim.token)).status).toBe(403)
  expect(calls).toEqual([`GET ${route}`])
})

test('remote paired clients can sync and mutate session pins via /api/sessions without exposing desktop preferences', async () => {
  const calls: string[] = []
  const f = fixture(async (request, url) => {
    calls.push(`${request.method} ${url.pathname}${url.search}`)
    if (url.pathname === '/api/sessions') {
      return Response.json({ sessions: [], pinnedSessionIds: ['s-1'], total: 0 })
    }
    return Response.json({ success: true, pinned: true, pinnedSessionIds: ['s-1'] })
  })
  const { claim } = await f.pairNative()
  expect((await f.native('/api/sessions?view=sidebar&perProjectLimit=6', claim.token)).status).toBe(200)
  expect((await f.native('/api/sessions/s-1/pin', claim.token, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pinned: true }),
  })).status).toBe(200)
  expect((await f.native('/api/sessions/s-1/pin', claim.token, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pinned: false }),
  })).status).toBe(200)
  expect((await f.native('/api/desktop-ui/preferences/sidebar', claim.token, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pinnedSessions: ['s-1'] }),
  })).status).toBe(403)
  expect(calls).toEqual([
    'GET /api/sessions?view=sidebar&perProjectLimit=6',
    'PATCH /api/sessions/s-1/pin',
    'PUT /api/sessions/s-1/pin',
  ])
})

test('push route allowlist refuses extra segments and unsupported methods', () => {
  const allowed = (path: string, method: string) => isPublicBusinessPathAllowed(new URL(path, 'https://fixture.test'), method)
  expect(allowed('/api/sessions/mobile-push', 'GET')).toBe(true)
  expect(allowed('/api/sessions/mobile-push', 'PUT')).toBe(true)
  expect(allowed('/api/sessions/mobile-push/id', 'DELETE')).toBe(true)
  expect(allowed('/api/sessions/mobile-push/id', 'GET')).toBe(false)
  expect(allowed('/api/sessions/mobile-push/id/extra', 'DELETE')).toBe(false)
  expect(allowed('/api/sessions/mobile-push', 'POST')).toBe(false)
  expect(allowed('/api/sessions/mobile-push/test', 'POST')).toBe(true)
  expect(allowed('/api/sessions/mobile-push/test', 'GET')).toBe(false)
  expect(allowed('/api/sessions/mobile-push/test', 'PUT')).toBe(false)
  // The Android foreground service's long poll for alerts held by this computer.
  expect(allowed('/api/sessions/mobile-push/pull', 'POST')).toBe(true)
  expect(allowed('/api/sessions/mobile-push/pull', 'GET')).toBe(false)
  expect(allowed('/api/sessions/mobile-push/pull/extra', 'POST')).toBe(false)
  expect(allowed('/api/sessions/mobile-push/id', 'POST')).toBe(false)
  expect(allowed('/api/sessions/mobile-push/test/extra', 'POST')).toBe(false)
})

test('mobile-update allowlist permits only read-only Android update routes with validated params', () => {
  const allowed = (path: string, method: string) => isPublicBusinessPathAllowed(new URL(path, 'https://fixture.test'), method)
  const sha = 'a'.repeat(64)
  expect(allowed('/api/mobile-update/android/latest', 'GET')).toBe(true)
  expect(allowed('/api/mobile-update/android/latest?refresh=1', 'GET')).toBe(true)
  expect(allowed('/api/mobile-update/android/latest?refresh=2', 'GET')).toBe(false)
  expect(allowed('/api/mobile-update/android/latest?refresh=1&refresh=1', 'GET')).toBe(false)
  expect(allowed('/api/mobile-update/android/latest?url=https://evil.test', 'GET')).toBe(false)
  expect(allowed('/api/mobile-update/android/latest', 'POST')).toBe(false)
  expect(allowed('/api/mobile-update/android/latest/', 'GET')).toBe(false)
  expect(allowed('/api//mobile-update/android/latest', 'GET')).toBe(false)
  expect(allowed('/api/mobile-update/android/apk', 'GET')).toBe(true)
  expect(allowed(`/api/mobile-update/android/apk?sha256=${sha}`, 'GET')).toBe(true)
  expect(allowed('/api/mobile-update/android/apk?sha256=not-hex', 'GET')).toBe(false)
  expect(allowed(`/api/mobile-update/android/apk?sha256=${sha}&sha256=${sha}`, 'GET')).toBe(false)
  expect(allowed('/api/mobile-update/android/apk?url=https://evil.test', 'GET')).toBe(false)
  expect(allowed('/api/mobile-update/android/apk', 'DELETE')).toBe(false)
  expect(allowed('/api/mobile-update/android/prepare', 'POST')).toBe(true)
  expect(allowed('/api/mobile-update/android/prepare', 'GET')).toBe(true)
  expect(allowed(`/api/mobile-update/android/prepare?sha256=${sha}`, 'POST')).toBe(true)
  expect(allowed(`/api/mobile-update/android/prepare?sha256=${sha}`, 'GET')).toBe(true)
  expect(allowed('/api/mobile-update/android/prepare?sha256=bad', 'POST')).toBe(false)
  expect(allowed('/api/mobile-update/android/prepare', 'DELETE')).toBe(false)
  expect(allowed('/api/mobile-update/ios/latest', 'GET')).toBe(false)
  expect(allowed('/api/mobile-update/android/apk/extra', 'GET')).toBe(false)
})

test('paired phones can browse directories without gaining file/search/write routes', async () => {
  const calls: string[] = []
  const f = fixture(async (_request, url) => {
    calls.push(url.pathname + url.search)
    return Response.json({ currentPath: '/fixture/project', parentPath: '/fixture', entries: [] })
  })
  const route = '/api/filesystem/browse?path=%2Ffixture%2F%E9%A1%B9%E7%9B%AE%20%26%20app'
  expect((await f.remote(route)).status).toBe(401)
  const { claim } = await f.pairNative()
  expect((await f.native(route, claim.token)).status).toBe(200)
  expect(calls).toEqual([route])
  for (const route of [
    '/api/filesystem/file?path=/fixture/secret',
    '/api/filesystem/browse/extra',
    '/api//filesystem/browse',
    '/api/filesystem/browse?includeFiles=true',
    '/api/filesystem/browse?includeFiles=false&includeFiles=true',
    '/api/filesystem/browse?search=secret',
  ]) expect((await f.native(route, claim.token)).status).toBe(403)
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    expect((await f.native('/api/filesystem/browse', claim.token, { method })).status).toBe(403)
  }
  expect(calls).toHaveLength(1)
})

test('paired phones can configure global computer-use consent and read composer mentions only', async () => {
  const calls: { path: string, method: string, body?: unknown }[] = []
  const f = fixture(async (request, url) => {
    calls.push({ path: url.pathname + url.search, method: request.method,
      ...(request.method === 'PUT' ? { body: await request.json() } : {}) })
    return Response.json({ ok: true })
  })
  const allowed = [
    ['/api/skills/mentions?cwd=%2Ffixture&providerId=fixture&agentProfile=lean', 'GET'],
    ['/api/skills/commands?cwd=%2Ffixture&agentProfile=lean', 'GET'],
    ['/api/computer-use/status', 'GET'],
    ['/api/computer-use/authorized-apps', 'GET'],
    ['/api/computer-use/authorized-apps', 'PUT'],
    ['/api/computer-use/open-permission-card', 'POST'],
  ] as const
  const consent = { enabled: true, grantFlags: { clipboardRead: true, clipboardWrite: true, systemKeyCombos: true } }
  for (const [route] of allowed) expect((await f.remote(route)).status).toBe(401)
  const { claim } = await f.pairNative()
  for (const [route, method] of allowed) {
    expect((await f.native(route, claim.token, { method,
      ...(method === 'PUT' ? { body: JSON.stringify(consent), headers: { 'Content-Type': 'application/json' } } : {}),
    })).status).toBe(200)
  }
  expect(calls.find(call => call.method === 'PUT')?.body).toEqual(consent)
  for (const body of [{ pythonPath: '/fixture/python' }, { enabled: true, authorizedApps: [] }, { grantFlags: { unknown: true } }]) {
    expect((await f.native('/api/computer-use/authorized-apps', claim.token, {
      method: 'PUT', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
    })).status).toBe(403)
  }
  for (const [route, method] of [
    ['/api/skills', 'GET'], ['/api/skills/detail', 'GET'], ['/api/skills/mentions', 'POST'],
    ['/api/skills/mentions/extra', 'GET'], ['/api/computer-use/status', 'POST'],
    ['/api/skills/commands', 'POST'], ['/api/skills/commands/extra', 'GET'],
    ['/api/computer-use/authorized-apps', 'DELETE'], ['/api/computer-use/authorized-apps/extra', 'PUT'],
    ['/api/computer-use/setup', 'POST'], ['/api/computer-use/apps', 'GET'],
    ['/api/computer-use/open-settings', 'POST'], ['/api/computer-use/open-permission-card', 'GET'],
    ['/api/computer-use/execute', 'POST'],
  ]) expect((await f.native(route!, claim.token, { method })).status).toBe(403)
  expect(calls).toHaveLength(allowed.length)
})

const fixtureConnector = {
  id: 'feishu', displayName: 'Feishu', description: 'Docs and calendar', category: 'office', transport: 'cli',
  collection: 'services', pluginId: 'office-feishu@haha-connectors', supported: true, installed: true, enabled: true,
  connection: 'needs-auth', status: 'needs-auth', accountLabel: 'fixture-user',
  packageName: '@larksuite/cli', version: '1.0.95', homepage: 'https://example.test/feishu', credentialMode: 'shared', platforms: ['darwin-arm64'],
  setupFields: [{ key: 'appSecret', label: 'Secret', secret: true }], runtime: 'ready',
  error: 'spawn /Users/fixture/.claude/connectors/feishu/bin failed: EACCES', failedPhase: 'authenticate',
  operation: { id: 'op-1', kind: 'authenticate', phase: 'waiting-for-browser', startedAt: '2026-01-01T00:00:00Z', authUrl: 'https://accounts.example.test/oauth?state=fixture-secret' },
}

test('remote phones read connector list and read-only workflow catalog/runs only', () => {
  const allowed = (path: string, method: string) => isPublicBusinessPathAllowed(new URL(path, 'https://fixture.test'), method)
  expect(allowed('/api/connectors', 'GET')).toBe(true)
  expect(allowed('/api//connectors/', 'GET')).toBe(true)
  expect(allowed('/api/workflows?cwd=%2Ffixture', 'GET')).toBe(true)
  expect(allowed('/api/workflows/runs', 'GET')).toBe(true)
  expect(allowed('/api/workflows/runs?sessionId=s1&limit=20', 'GET')).toBe(true)
  expect(allowed('/api/workflows/runs/s1/wf_run123', 'GET')).toBe(true)
  expect(allowed('/api/workflows/session-runs/s1', 'GET')).toBe(true)
  expect(allowed('/api/agents', 'GET')).toBe(true)
  expect(allowed('/api/agents/reviewer', 'GET')).toBe(true)
  for (const [path, method] of [
    ['/api/connectors/feishu', 'GET'], ['/api/connectors', 'POST'], ['/api/connectors', 'DELETE'],
    ['/api/connectors/feishu/authenticate', 'POST'], ['/api/connectors/feishu/prepare', 'POST'], ['/api/connectors/feishu/remove', 'POST'],
    ['/api/workflows', 'PUT'], ['/api/workflows', 'POST'], ['/api/workflows/save', 'POST'], ['/api/workflows/validate', 'POST'],
    ['/api/workflows/runs', 'POST'], ['/api/workflows/runs', 'DELETE'],
    ['/api/workflows/runs/s1', 'GET'], ['/api/workflows/runs/s1/wf_run123', 'POST'], ['/api/workflows/runs/s1/wf_run123/extra', 'GET'],
    ['/api/workflows/session-runs', 'GET'], ['/api/workflows/session-runs/s1', 'POST'], ['/api/workflows/session-runs/s1/extra', 'GET'],
    ['/api/workflows/my-flow', 'GET'], ['/api/workflows/my-flow', 'DELETE'],
    ['/api/mcp', 'GET'], ['/api/mcp/servers', 'POST'], ['/api/plugins', 'GET'],
    // 路由器会忽略单项 Agent 名字后面多出来的段，放行它们等于绕过对手机的裁剪。
    ['/api/agents/reviewer/override', 'GET'], ['/api/agents/reviewer/zzz', 'GET'], ['/api/agents/reviewer', 'DELETE'],
  ]) expect(allowed(path!, method!)).toBe(false)
})

test('remote phones can review a submitted team plan but not drive its members', () => {
  const allowed = (path: string, method: string) => isPublicBusinessPathAllowed(new URL(path, 'https://fixture.test'), method)
  expect(allowed('/api/teams/session/s1/plan', 'GET')).toBe(true)
  expect(allowed('/api/teams/taskboard/plan', 'PATCH')).toBe(true)
  expect(allowed('/api/teams/%E4%BB%BB%E5%8A%A1/plan', 'PATCH')).toBe(true)
  for (const action of ['approve', 'return', 'cancel', 'retry', 'end'])
    expect(allowed(`/api/teams/taskboard/plan/${action}`, 'POST')).toBe(true)
  for (const [path, method] of [
    ['/api/teams/taskboard/plan', 'POST'], ['/api/teams/taskboard/plan', 'PUT'], ['/api/teams/taskboard/plan', 'DELETE'],
    ['/api/teams/taskboard/plan/approve', 'PATCH'], ['/api/teams/taskboard/plan/launch', 'POST'],
    // 路由器只看第 5 段动作名，多出来的段会被当成同一个动作，不能借此绕过。
    ['/api/teams/taskboard/plan/approve/extra', 'POST'],
    ['/api/teams/taskboard', 'DELETE'], ['/api/teams/taskboard/members/m1/messages', 'POST'],
  ]) expect(allowed(path!, method!)).toBe(false)
})

test('paired phones get connector, workflow and agent lists without credentials, errors or local paths', async () => {
  const f = fixture(async (_request, url) => {
    if (url.pathname === '/api/connectors') return Response.json({ items: [fixtureConnector] })
    if (url.pathname === '/api/workflows') return Response.json({ workflows: [
      { name: 'ship', description: 'Ship it', whenToUse: 'release', source: 'user', phases: [{ title: 'Build' }], filePath: '/Users/fixture/.claude/workflows/ship.js' },
    ] })
    const agent = { agentType: 'reviewer', description: 'Reviews code', model: 'sonnet', modelDisplay: 'Sonnet', tools: ['Bash'], systemPrompt: 'fixture-secret-prompt', color: 'blue', source: 'userSettings', baseDir: '/Users/fixture/.claude', target: '/Users/fixture/.claude/agents/reviewer.md', isActive: true, editable: true }
    if (url.pathname === '/api/agents/reviewer') return Response.json({ agent })
    return Response.json({ availableTools: ['Bash'], activeAgents: [agent], allAgents: [{ ...agent, overriddenBy: 'projectSettings' }] })
  })
  const { claim } = await f.pairNative()
  const read = async (route: string) => (await f.native(route, claim.token)).json()
  expect(await read('/api/connectors')).toEqual({ items: [{
    id: 'feishu', displayName: 'Feishu', description: 'Docs and calendar', category: 'office', transport: 'cli',
    collection: 'services', pluginId: 'office-feishu@haha-connectors', supported: true, installed: true, enabled: true,
    connection: 'needs-auth', status: 'needs-auth', accountLabel: 'fixture-user',
    operation: { kind: 'authenticate', phase: 'waiting-for-browser' },
  }] })
  expect(await read('/api/workflows')).toEqual({ workflows: [{ name: 'ship', description: 'Ship it', whenToUse: 'release', source: 'user' }] })
  const agents = await read('/api/agents?cwd=%2Ffixture')
  expect(agents).toEqual({
    activeAgents: [{ agentType: 'reviewer', description: 'Reviews code', modelDisplay: 'Sonnet', color: 'blue', source: 'userSettings', isActive: true }],
    allAgents: [{ agentType: 'reviewer', description: 'Reviews code', modelDisplay: 'Sonnet', color: 'blue', source: 'userSettings', isActive: true, overriddenBy: 'projectSettings' }],
  })
  expect(await read('/api/agents/reviewer')).toEqual({ agent: { agentType: 'reviewer', description: 'Reviews code', modelDisplay: 'Sonnet', color: 'blue', source: 'userSettings', isActive: true } })
  const text = JSON.stringify([await read('/api/connectors'), await read('/api/workflows'), agents])
  for (const secret of ['authUrl', 'fixture-secret', 'EACCES', '/Users/fixture', 'setupFields', 'homepage', 'packageName', 'systemPrompt', 'filePath', 'availableTools']) expect(text).not.toContain(secret)
})

test('paired phones get workflow run history and detail without desktop script paths or source', async () => {
  const f = fixture(async (_request, url) => {
    if (url.pathname === '/api/workflows/session-runs/s1') {
      return Response.json({
        runs: [{
          runId: 'wf_abc123',
          taskId: 'task-1',
          workflowName: 'ship',
          status: 'completed',
          startedAt: 1000,
          updatedAt: 2000,
          endedAt: 2000,
          agents: [{ agentId: 'a1', label: '调研', phaseIndex: 1, phaseTitle: '调研', agentIndex: 1, state: 'done' }],
        }],
      })
    }
    if (url.pathname === '/api/workflows/runs') {
      return Response.json({
        runs: [{
          runId: 'wf_abc123',
          sessionId: 's1',
          workflowName: 'ship',
          scriptPath: '/Users/fixture/.claude/projects/p/s1/workflows/ship.wf_abc123.js',
          startedAt: 1000,
          completedAgents: 1,
          status: 'completed',
        }],
      })
    }
    if (url.pathname === '/api/workflows/runs/s1/wf_abc123') {
      return Response.json({
        runId: 'wf_abc123',
        sessionId: 's1',
        workflowName: 'ship',
        scriptPath: '/Users/fixture/.claude/projects/p/s1/workflows/ship.wf_abc123.js',
        script: 'const secretScript = true',
        logs: ['/Users/fixture/private.log'],
        desktopOnlyExtra: 'must-not-leak',
        description: 'Ship release',
        phases: [{ title: '调研', detail: 'read', internalPath: '/Users/fixture/x' }, { title: '实现' }],
        startedAt: 1000,
        completedAgents: 1,
        status: 'completed',
        agents: [{ key: 'k1', agentId: 'a1', result: 'ok', internalNote: 'drop-me' }],
      })
    }
    return Response.json({ ok: true })
  })
  const { claim } = await f.pairNative()
  const read = async (route: string) => (await f.native(route, claim.token)).json()
  expect(await read('/api/workflows/session-runs/s1')).toMatchObject({
    runs: [{ runId: 'wf_abc123', workflowName: 'ship', status: 'completed' }],
  })
  expect(await read('/api/workflows/runs')).toEqual({
    runs: [{ runId: 'wf_abc123', sessionId: 's1', workflowName: 'ship', startedAt: 1000, completedAgents: 1, status: 'completed' }],
  })
  const detail = await read('/api/workflows/runs/s1/wf_abc123')
  expect(detail).toEqual({
    runId: 'wf_abc123',
    sessionId: 's1',
    workflowName: 'ship',
    description: 'Ship release',
    phases: [{ title: '调研', detail: 'read' }, { title: '实现' }],
    startedAt: 1000,
    completedAgents: 1,
    status: 'completed',
    agents: [{ key: 'k1', agentId: 'a1', result: 'ok' }],
  })
  const serialized = JSON.stringify([await read('/api/workflows/runs'), detail])
  for (const forbidden of ['/Users/fixture', 'scriptPath', 'secretScript', 'private.log', 'must-not-leak', 'drop-me']) {
    expect(serialized).not.toContain(forbidden)
  }
})

test('connector actions and details never reach the desktop handler from a phone', async () => {
  const calls: string[] = []
  const f = fixture(async (request, url) => { calls.push(`${request.method} ${url.pathname}`); return Response.json({ items: [] }) })
  const { claim } = await f.pairNative()
  for (const [route, method] of [
    ['/api/connectors/feishu', 'GET'], ['/api/connectors/feishu/authenticate', 'POST'],
    ['/api/workflows/my-flow', 'GET'], ['/api/workflows/save', 'POST'], ['/api/workflows/validate', 'POST'], ['/api/workflows', 'PUT'],
    ['/api/workflows/runs/s1/wf_1', 'POST'], ['/api/workflows/session-runs/s1', 'DELETE'],
    ['/api/mcp', 'GET'], ['/api/agents/reviewer/zzz', 'GET'],
  ]) expect((await f.native(route!, claim.token, { method })).status).toBe(403)
  expect((await f.remote('/api/connectors')).status).toBe(401)
  expect(calls).toEqual([])
})

test('paired browsers keep the full agent view while connectors stay projected', async () => {
  const full = { agentType: 'reviewer', systemPrompt: 'visible-to-browser', isActive: true }
  const f = fixture(async (_request, url) => url.pathname === '/api/connectors'
    ? Response.json({ items: [fixtureConnector] })
    : Response.json({ activeAgents: [full], allAgents: [full] }))
  const { cookie } = await f.pair()
  expect(await (await f.remote('/api/agents', undefined, cookie)).json()).toEqual({ activeAgents: [full], allAgents: [full] })
  expect(JSON.stringify(await (await f.remote('/api/connectors', undefined, cookie)).json())).not.toContain('authUrl')
})

describe('paired phone voice input', () => {
  const DESKTOP_ONLY_VOICE_ROUTES: Array<[string, string]> = [
    ['/api/voice/correct', 'POST'],
    ['/api/voice/correct', 'GET'],
    ['/api/voice/vocabulary', 'GET'],
    ['/api/voice/vocabulary/terms', 'POST'],
    ['/api/voice/vocabulary/terms', 'PUT'],
    ['/api/voice/vocabulary/terms?term=Codex', 'DELETE'],
    ['/api/voice/vocabulary/suggestions/dismiss', 'POST'],
    ['/api/voice/vocabulary/history/sources', 'GET'],
    ['/api/voice/vocabulary/history/suggest', 'POST'],
  ]

  function voiceFixture(provider: SpeechProvider) {
    const preferences = memoryPreferencesStore({ language: 'zh' })
    const service = new VoiceService({
      registry: new VoiceProviderRegistry().register(provider),
      preferences,
      // The catalog resolves correction targets; keep it off the real provider index.
      correctionTargets: fakeTargets({ defaultProvider: fakeProviderRecord('fixture-provider') }),
      completeText: async () => ({ ok: true, text: 'never reached from a phone' }),
    })
    const calls: string[] = []
    const f = fixture(async (request, url) => {
      calls.push(`${request.method} ${url.pathname}`)
      return handleVoiceApi(request, url, url.pathname.split('/').filter(Boolean), service)
    })
    return { ...f, preferences, calls }
  }

  test('exposes only exact voice catalog, provider status and transcription routes', () => {
    const allowed = (route: string, method: string) =>
      isPublicBusinessPathAllowed(new URL(route, 'https://fixture.example'), method)
    for (const [route, method] of [
      ['/api/voice/catalog', 'GET'],
      ['/api/voice/providers/sensevoice-local/status', 'GET'],
      ['/api/voice/transcribe', 'POST'],
      ['/api/voice/transcribe?provider=sensevoice-local&language=zh', 'POST'],
    ]) expect(allowed(route!, method!)).toBe(true)
    for (const [route, method] of [
      ['/api/voice/catalog', 'POST'],
      ['/api/voice/catalog/extra', 'GET'],
      ['/api/voice/catalog?extra=true', 'GET'],
      ['/api//voice/catalog', 'GET'],
      ['/api/voice/providers/sensevoice-local/status', 'PUT'],
      ['/api/voice/providers/sensevoice-local/status/extra', 'GET'],
      ['/api/voice/providers/sensevoice-local/status?extra=true', 'GET'],
      ['/api/voice/providers/sensevoice-local/prepare', 'POST'],
      ['/api/voice/providers/sensevoice-local/cancel', 'POST'],
      ['/api/voice/providers/sensevoice-local/assets', 'DELETE'],
      ['/api/voice/preferences', 'GET'],
      ['/api/voice/preferences', 'PUT'],
      ['/api/voice/transcribe', 'GET'],
      ['/api/voice/transcribe/extra', 'POST'],
      ['/api/voice/transcribe?downloadSource=mirror', 'POST'],
      ['/api/voice/transcribe?provider=one&provider=two', 'POST'],
      ['/api/voice/transcribe?language=zh&language=en', 'POST'],
      // AI correction, the vocabulary and history scanning are desktop-only.
      ...DESKTOP_ONLY_VOICE_ROUTES,
    ]) expect(allowed(route!, method!)).toBe(false)
  })

  test('a native bearer reaches the real voice service with unchanged WAV bytes and loses access after revocation', async () => {
    const provider = new FakeProvider({ id: 'sensevoice-local', text: '手机语音结果' })
    const transcribe = spyOn(provider, 'transcribe')
    cleanups.push(() => transcribe.mockRestore())
    const f = voiceFixture(provider)
    const wav = makeWav(0.25)
    wav.set([0, 255, 128, 65], 44)
    const upload = { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav as BodyInit }
    const route = '/api/voice/transcribe?provider=sensevoice-local&language=en'

    expect((await fetch(`${f.base}/api/voice/catalog`)).status).toBe(401)
    expect((await f.native(route, 'native_invalid', upload)).status).toBe(401)
    const { claim } = await f.pairNative()
    expect((await f.native(route, claim.token, {
      ...upload, headers: { ...upload.headers, Origin: 'https://other.example' },
    })).status).toBe(403)
    expect(f.calls).toEqual([])

    const catalog = await f.native('/api/voice/catalog', claim.token)
    expect(catalog.status).toBe(200)
    expect(await catalog.json()).toMatchObject({
      supported: true,
      preferences: { providerId: 'sensevoice-local', language: 'zh' },
      limits: VOICE_LIMITS,
    })
    const status = '/api/voice/providers/sensevoice-local/status'
    expect(await (await f.native(status, claim.token)).json()).toMatchObject({ preparation: { phase: 'unprepared' } })
    provider.installed = true
    expect(await (await f.native(status, claim.token)).json()).toMatchObject({ preparation: { phase: 'ready' } })
    const response = await f.native(route, claim.token, upload)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ text: '手机语音结果', audioSeconds: 0.25, inferenceSeconds: 0.25 })
    expect(transcribe.mock.calls[0]?.[0]).toEqual(wav)
    expect(provider.transcribeCalls).toEqual([{ bytes: wav.byteLength, language: 'en' }])
    expect(f.preferences.current.language).toBe('zh')

    const beforeBlocked = f.calls.length
    for (const [route, method] of [
      ['/api/voice/preferences', 'PUT'],
      ['/api/voice/providers/sensevoice-local/prepare', 'POST'],
      ['/api/voice/providers/sensevoice-local/cancel', 'POST'],
      ['/api/voice/providers/sensevoice-local/assets', 'DELETE'],
      ...DESKTOP_ONLY_VOICE_ROUTES,
    ]) expect((await f.native(route!, claim.token, { method })).status).toBe(403)
    expect(f.calls).toHaveLength(beforeBlocked)
    expect(provider.prepareCalls).toBe(0)
    expect(provider.removeCalls).toBe(0)
    await f.control('revoke', { id: claim.deviceId })
    expect((await f.native('/api/voice/catalog', claim.token)).status).toBe(401)
    expect((await f.native(route, claim.token, upload)).status).toBe(401)
    expect(f.calls).toHaveLength(beforeBlocked)
  })

  test('preserves voice readiness, format, size, language and provider error responses', async () => {
    const provider = new FakeProvider({ id: 'sensevoice-local' })
    const f = voiceFixture(provider)
    const { claim } = await f.pairNative()
    // Early size rejections leave upload bytes unread; isolate each socket so
    // it cannot affect the next error-response assertion.
    const upload = (body: Uint8Array, query = '') => f.native(`/api/voice/transcribe${query}`, claim.token, {
      method: 'POST', headers: { 'Content-Type': 'audio/wav', Connection: 'close' }, body: body as BodyInit,
    })
    const notReady = await upload(makeWav(0.25))
    expect(notReady.status).toBe(409)
    expect(await notReady.json()).toMatchObject({ error: 'voice/not-ready' })
    provider.installed = true
    for (const bytes of [new TextEncoder().encode('compressed audio is not WAV'), new Uint8Array(VOICE_LIMITS.maxAudioBytes + 1)]) {
      const invalid = await upload(bytes)
      expect(invalid.status).toBe(400)
      expect(await invalid.json()).toMatchObject({ error: 'voice/invalid-audio' })
    }
    expect((await upload(makeWav(0.25), '?language=fr')).status).toBe(400)
    const unknown = await upload(makeWav(0.25), '?provider=missing')
    expect(unknown.status).toBe(404)
    expect(await unknown.json()).toMatchObject({ error: 'voice/unknown-provider' })
    expect(provider.transcribeCalls).toEqual([])
    provider.transcribeError = new Error('fixture recognizer failed')
    const failed = await upload(makeWav(0.25))
    expect(failed.status).toBe(500)
    expect(await failed.json()).toMatchObject({ error: 'voice/failed' })
  })

  test('passes cancellation from the authenticated gateway Request to the transcription provider', async () => {
    const entered = Promise.withResolvers<void>()
    const cancelled = Promise.withResolvers<void>()
    let providerSignal: AbortSignal | undefined
    const provider: SpeechProvider = {
      info: { id: 'sensevoice-local', name: 'Fixture', location: 'local', languages: ['auto', 'zh'] },
      transcribe: async (_wav, _options, signal) => {
        providerSignal = signal
        entered.resolve()
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            cancelled.resolve()
            reject(signal.reason)
          }, { once: true })
        })
      },
    }
    const f = voiceFixture(provider)
    const { claim } = await f.pairNative()
    const controller = new AbortController()
    const request = new Request(`${f.base}/api/voice/transcribe`, {
      method: 'POST',
      headers: {
        Origin: 'https://fixture.trycloudflare.com',
        Authorization: `Bearer ${claim.token}`,
        'Content-Type': 'audio/wav',
      },
      body: makeWav(0.25) as BodyInit,
      signal: controller.signal,
    })
    // Pin Request.signal forwarding separately from the binary HTTP round-trip.
    const response = f.service.fetch(request, {} as never)
    try {
      await entered.promise
      controller.abort(new VoiceServiceError('voice/failed', 'Fixture transcription cancelled'))
      await cancelled.promise
      expect(providerSignal).toBe(request.signal)
      expect(providerSignal?.aborted).toBe(true)
      expect((await response)?.status).toBe(500)
    } finally {
      controller.abort()
    }
  }, 5000)
})

describe('resumable session streams through the gateway', () => {
  const STREAM = 'GGGGGGGGGGGGGGGGGGGGGG'
  function streamFixture() {
    const opened: unknown[] = []
    const closed: number[] = []
    const inner = {
      open(ws: { send(text: string): unknown }) { opened.push(ws); ws.send('{"type":"connected"}') },
      message() {},
      close(_ws: unknown, code: number) { closed.push(code) },
    }
    const handler = createResumableSocketHandler(inner as never, { epoch: 'gateway-epoch' })
    const f = fixture(undefined, undefined, undefined, {
      websocket: handler as never,
      terminateDeviceStreams: id => handler.terminateIdentity(id),
    })
    return { f, opened, closed, handler }
  }
  async function connect(base: string, token: string, query: string) {
    const ws = new WebSocket(base.replace('http:', 'ws:') + `/ws/fixture?${query}`, { headers: { Origin: 'https://fixture.trycloudflare.com', Authorization: `Bearer ${token}` } })
    cleanups.push(() => ws.close())
    const frames: Record<string, unknown>[] = []
    ws.onmessage = event => frames.push(JSON.parse(String(event.data)))
    await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = reject })
    await Bun.sleep(10)
    return { ws, frames }
  }
  const closedCode = (ws: WebSocket) => new Promise<number>(resolve => {
    if (ws.readyState === WebSocket.CLOSED) resolve(-1)
    ws.onclose = event => resolve(event.code)
  })

  test('revoking a device ends its streams, including one whose socket is already gone', async () => {
    const { f, closed, handler } = streamFixture()
    const { claim, pending } = await f.pairNative()
    const { ws, frames } = await connect(f.base, claim.token, `stream=${STREAM}`)
    expect(frames[0]).toMatchObject({ type: 'stream_attached', resumed: false })
    const gone = closedCode(ws)
    ws.close()
    await gone
    await Bun.sleep(10)
    expect(closed).toEqual([])
    expect(handler.streamCount).toBe(1)
    await f.control('revoke', { id: pending.id })
    expect(closed).toEqual([1008])
    expect(handler.streamCount).toBe(0)
  })

  test('a resume the server cannot honor is refused on that socket, without opening a session', async () => {
    const { f, opened, handler } = streamFixture()
    const { claim } = await f.pairNative()
    const ws = new WebSocket(f.base.replace('http:', 'ws:') + `/ws/fixture?stream=${STREAM}&ack=3&epoch=gateway-epoch`, { headers: { Origin: 'https://fixture.trycloudflare.com', Authorization: `Bearer ${claim.token}` } })
    cleanups.push(() => ws.close())
    const frames: Record<string, unknown>[] = []
    ws.onmessage = event => frames.push(JSON.parse(String(event.data)))
    const closed = await new Promise<{ code: number; reason: string }>(resolve => { ws.onclose = event => resolve({ code: event.code, reason: event.reason }) })
    expect(closed).toEqual({ code: 4001, reason: 'Stream not resumable' })
    expect(frames).toEqual([{ type: 'stream_attached', v: 1, stream: STREAM, epoch: 'gateway-epoch', resumed: false, reason: 'expired', cack: 0, next: 1, last: 0 }])
    expect(opened).toHaveLength(0)
    expect(handler.streamCount).toBe(0)
  })

  test('a tunnel restart keeps the stream resumable; a user disable ends it', async () => {
    const { f, opened, closed, handler } = streamFixture()
    const { claim } = await f.pairNative()
    const first = await connect(f.base, claim.token, `stream=${STREAM}`)
    const port = f.service.status().port!
    const restarted = closedCode(first.ws)
    await f.control('disable', { reason: 'restart' })
    expect(await restarted).toBe(1012)
    await Bun.sleep(10)
    expect(closed).toEqual([])
    f.service.enable('https://fixture.trycloudflare.com', port)
    const second = await connect(f.base, claim.token, `stream=${STREAM}&ack=1&epoch=gateway-epoch`)
    expect(second.frames[0]).toMatchObject({ type: 'stream_attached', resumed: true, next: 2 })
    expect(opened).toHaveLength(1)
    const ended = closedCode(second.ws)
    await f.control('disable')
    expect(await ended).toBe(1012)
    await Bun.sleep(10)
    expect(closed).toEqual([1012])
    expect(handler.streamCount).toBe(0)
  })
})

describe('a changed public address reaches paired phones', () => {
  const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')
  const macFor = (token: string, message: string) => createHmac('sha256', sha256(token)).update(message).digest('base64url')
  function lanFixture(connectivity: Parameters<typeof fixture>[2] = {}, rejectLanBind = false) {
    const serve = Bun.serve
    const requested: Array<{ hostname: unknown, port: unknown }> = []
    let lanPort: number | null = null
    const bind = spyOn(Bun, 'serve').mockImplementation(((options: Parameters<typeof Bun.serve>[0]) => {
      if (options.hostname !== '0.0.0.0') return serve(options)
      requested.push({ hostname: options.hostname, port: options.port })
      if (rejectLanBind) throw Object.assign(new Error('Fixture LAN bind unavailable'), { code: 'EADDRINUSE' })
      // Hold an atomically allocated real listener, not the unreserved next port.
      const listener = serve({ ...options, port: 0 })
      lanPort = listener.port ?? null
      return listener
    }) as typeof Bun.serve)
    try {
      const remote = fixture(undefined, undefined, connectivity)
      expect(requested).toEqual([{ hostname: '0.0.0.0', port: remote.service.status().port! + 1 }])
      if (rejectLanBind) expect(lanPort).toBeNull()
      else expect(lanPort).toBeNumber()
      return { ...remote, lanPort }
    } finally {
      bind.mockRestore()
    }
  }
  /** A non-loopback address of this machine: requests to it arrive like a phone's on the LAN. */
  const lanAddress = Object.values(os.networkInterfaces()).flat().find(entry => entry?.family === 'IPv4' && !entry.internal)?.address
  const bareServer = (
    storePath: string,
    onOriginChanged: ConstructorParameters<typeof PublicAccessServer>[0]['onOriginChanged'],
    verifyGateway: ConstructorParameters<typeof PublicAccessServer>[0]['verifyGateway'] = async () => true,
  ) => new PublicAccessServer({
    storePath, serverPort: () => 3456, onOriginChanged, verifyGateway,
    handleApiRequest: async () => Response.json({}), handleStatic: async () => null,
    websocket: { message: () => {} },
  })

  test('a paired phone learns where to find the gateway on its local network', async () => {
    const remote = lanFixture({
      networkInterfaces: () => ({
        lo0: [{ address: '127.0.0.1', family: 'IPv4', internal: true } as os.NetworkInterfaceInfo],
        en0: [
          { address: '192.168.1.5', family: 'IPv4', internal: false } as os.NetworkInterfaceInfo,
          { address: 'fe80::1', family: 'IPv6', internal: false } as os.NetworkInterfaceInfo,
        ],
        utun4: [{ address: '100.101.1.2', family: 'IPv4', internal: false } as os.NetworkInterfaceInfo],
        en1: [{ address: '203.0.113.9', family: 'IPv4', internal: false } as os.NetworkInterfaceInfo],
      }),
    })
    const { claim } = await remote.pairNative()
    const response = await remote.native('/api/public-access/locator', claim.token)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ port: remote.lanPort, addresses: ['192.168.1.5', '100.101.1.2'] })
    expect((await remote.remote('/api/public-access/locator')).status).toBe(401)
  })

  test('an unavailable LAN locator leaves the authenticated loopback gateway usable', async () => {
    const remote = lanFixture({}, true)
    expect(remote.service.status()).toMatchObject({ enabled: true, port: expect.any(Number) })
    expect((await remote.remote('/health')).status).toBe(200)
    const { claim } = await remote.pairNative()
    const locator = await remote.native('/api/public-access/locator', claim.token)
    expect(locator.status).toBe(200)
    expect(await locator.json()).toEqual({ port: null, addresses: [] })
    expect((await remote.remote('/api/public-access/locator')).status).toBe(401)
    expect((await remote.native('/api/public-access/session', claim.token)).status).toBe(200)
    remote.service.disable()
    await expect(fetch(`${remote.base}/health`)).rejects.toThrow()
  })

  test.skipIf(!lanAddress)('from the LAN only the signed address lookup answers, never the gateway', async () => {
    const remote = lanFixture({ verifyGateway: async () => true })
    const { claim } = await remote.pairNative()
    const locator = await remote.native('/api/public-access/locator', claim.token)
    expect(locator.status).toBe(200)
    const endpoint = await locator.json() as { port: number | null }
    expect(endpoint.port).toBe(remote.lanPort)
    const lan = `http://${lanAddress}:${endpoint.port}`
    const nonce = 'n'.repeat(22)
    const id = sha256(sha256(claim.token))
    // Before `/verify` succeeds, the LAN locator must not hand out an unverified address.
    expect((await fetch(`${lan}/api/public-access/locate?id=${id}&nonce=${nonce}`)).status).toBe(404)
    expect(await (await remote.control('verify')).json()).toEqual({ ok: true })
    const located = await fetch(`${lan}/api/public-access/locate?id=${id}&nonce=${nonce}`)
    expect(located.status).toBe(200)
    const body = await located.json() as { url: string, mac: string }
    expect(body).toEqual({ url: 'https://fixture.trycloudflare.com', mac: macFor(claim.token, `cc-haha-locate\n${nonce}\nhttps://fixture.trycloudflare.com`) })
    expect((await fetch(`${lan}/api/public-access/locate?id=${'0'.repeat(64)}&nonce=${nonce}`)).status).toBe(404)
    expect((await fetch(`${lan}/api/public-access/locate?id=${id}&nonce=short`)).status).toBe(400)
    // The credential opens nothing else from the LAN.
    for (const route of ['/health', '/api/public-access/session', '/api/public-access/locator', '/api/sessions']) {
      const response = await fetch(`${lan}${route}`, { headers: { Origin: 'https://fixture.trycloudflare.com', Authorization: `Bearer ${claim.token}` } })
      expect([route, response.status]).toEqual([route, 404])
    }
    // The gateway itself is never reachable from the LAN; loopback (Cloudflare's connector) still is.
    await expect(fetch(`http://${lanAddress}:${remote.service.status().port}/health`)).rejects.toThrow()
    expect((await remote.native('/api/public-access/session', claim.token)).status).toBe(200)
    remote.service.disable()
    await expect(fetch(`${lan}/api/public-access/locate?id=${id}&nonce=${nonce}`)).rejects.toThrow()
  })

  test('a new address is announced only after verification succeeds, signed per pairing, and remembered across restarts', async () => {
    const changes: Array<{ url: string, previous: string, sign: (deviceId: string) => string | undefined, isCurrent: () => boolean }> = []
    let reachable = true
    const remote = fixture(undefined, 'https://first-name.trycloudflare.com', {
      verifyGateway: async () => reachable,
      onOriginChanged: change => { changes.push(change) },
    })
    const { claim } = await remote.pairNative()
    // Initial verification records the first address without announcing it.
    expect(await (await remote.control('verify')).json()).toEqual({ ok: true })
    expect(changes).toEqual([])

    // Failed verification must never overwrite lastPublicUrl or announce a dead Quick Tunnel URL.
    reachable = false
    await remote.control('origin', { publicUrl: 'https://unverified-dead.trycloudflare.com' }, 'PUT')
    expect(await (await remote.control('verify')).json()).toEqual({ ok: false })
    expect(changes).toEqual([])
    expect((JSON.parse(readFileSync(remote.storePath, 'utf8')) as { lastPublicUrl: string }).lastPublicUrl).toBe('https://first-name.trycloudflare.com')

    // Once a new address actually passes verification, announce it once and remember it.
    reachable = true
    await remote.control('origin', { publicUrl: 'https://second-name.trycloudflare.com' }, 'PUT')
    expect(changes).toEqual([])
    expect(await (await remote.control('verify')).json()).toEqual({ ok: true })
    expect(await (await remote.control('verify')).json()).toEqual({ ok: true })
    expect(changes.map(({ url, previous }) => ({ url, previous }))).toEqual([{ url: 'https://second-name.trycloudflare.com', previous: 'https://first-name.trycloudflare.com' }])
    expect(changes[0]!.isCurrent()).toBe(true)
    expect(changes[0]!.sign(claim.deviceId)).toBe(macFor(claim.token, 'cc-haha-host-url\nhttps://second-name.trycloudflare.com'))
    expect(changes[0]!.sign('not-a-device')).toBeUndefined()

    const restarted = bareServer(remote.storePath, change => { changes.push(change) })
    restarted.enable('https://second-name.trycloudflare.com')
    const verifyRes = await restarted.control(new Request('http://localhost/api/public-access/verify', {
      method: 'POST', headers: { Authorization: 'Bearer fixture-process-credential' }, body: '{}',
    }))
    expect(await verifyRes.json()).toEqual({ ok: true })
    restarted.disable()
    expect(changes).toHaveLength(1)
  })

  test('disabling the gateway while verify is in flight prevents a late verification from announcing', async () => {
    const changes: unknown[] = []
    let releaseVerify!: (ok: boolean) => void
    let markVerifyStarted!: () => void
    const verifyStarted = new Promise<void>(resolve => { markVerifyStarted = resolve })
    const oldToken = process.env.CC_HAHA_LOCAL_ACCESS_TOKEN
    process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = 'fixture-process-credential'
    const dir = mkdtempSync(path.join(os.tmpdir(), 'remote-access-inflight-'))
    cleanups.push(() => {
      if (oldToken === undefined) delete process.env.CC_HAHA_LOCAL_ACCESS_TOKEN
      else process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = oldToken
      rmSync(dir, { recursive: true, force: true })
    })
    const storePath = path.join(dir, 'devices.json')
    writeFileSync(storePath, JSON.stringify({ version: 1, devices: [], lastPublicUrl: 'https://first-name.trycloudflare.com' }))
    const server = bareServer(
      storePath,
      change => { changes.push(change) },
      () => new Promise<boolean>(resolve => { releaseVerify = resolve; markVerifyStarted() }),
    )
    server.enable('https://race-dead.trycloudflare.com')
    const verifyPromise = server.control(new Request('http://localhost/api/public-access/verify', {
      method: 'POST', headers: { Authorization: 'Bearer fixture-process-credential' }, body: '{}',
    }))
    await verifyStarted
    server.disable()
    releaseVerify(true)
    await verifyPromise
    expect(changes).toEqual([])
    expect((JSON.parse(readFileSync(storePath, 'utf8')) as { lastPublicUrl: string }).lastPublicUrl).toBe('https://first-name.trycloudflare.com')
  })

  test('a store written before addresses were remembered announces nothing on its first verified address', async () => {
    const changes: unknown[] = []
    const oldToken = process.env.CC_HAHA_LOCAL_ACCESS_TOKEN
    process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = 'fixture-process-credential'
    const dir = mkdtempSync(path.join(os.tmpdir(), 'remote-access-legacy-'))
    cleanups.push(() => {
      if (oldToken === undefined) delete process.env.CC_HAHA_LOCAL_ACCESS_TOKEN
      else process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = oldToken
      rmSync(dir, { recursive: true, force: true })
    })
    const storePath = path.join(dir, 'devices.json')
    writeFileSync(storePath, JSON.stringify({ version: 1, devices: [{ id: 'old', name: 'Old phone', createdAt: 1, expiresAt: Date.now() + 60_000, tokenHash: 'a'.repeat(64) }] }))
    const service = bareServer(storePath, change => { changes.push(change) })
    service.enable('https://first-name.trycloudflare.com')
    // Unverified enable must not persist lastPublicUrl yet.
    expect((JSON.parse(readFileSync(storePath, 'utf8')) as { lastPublicUrl?: string }).lastPublicUrl).toBeUndefined()
    const verifyRes = await service.control(new Request('http://localhost/api/public-access/verify', {
      method: 'POST', headers: { Authorization: 'Bearer fixture-process-credential' }, body: '{}',
    }))
    expect(await verifyRes.json()).toEqual({ ok: true })
    service.disable()
    expect(changes).toEqual([])
    const stored = JSON.parse(readFileSync(storePath, 'utf8')) as { devices: Array<{ id: string }>, lastPublicUrl: string }
    expect(stored.devices.map(device => device.id)).toEqual(['old'])
    expect(stored.lastPublicUrl).toBe('https://first-name.trycloudflare.com')
  })
})
