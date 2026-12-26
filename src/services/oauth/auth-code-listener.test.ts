import { afterEach, describe, expect, test } from 'bun:test'
import { createServer, get as httpGet, type Server } from 'http'
import type { AddressInfo } from 'net'
import { AuthCodeListener } from './auth-code-listener.js'

const activeListeners: AuthCodeListener[] = []
const activeServers: Server[] = []

afterEach(async () => {
  while (activeListeners.length > 0) {
    activeListeners.pop()?.close()
  }
  while (activeServers.length > 0) {
    const srv = activeServers.pop()
    if (srv?.listening) {
      await new Promise<void>(resolve => srv.close(() => resolve()))
    }
  }
})

function sendCallbackRequest(
  host: string,
  port: number,
  requestPath: string,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpGet(
      {
        host,
        port,
        path: requestPath,
        headers: { Connection: 'close' },
      },
      res => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', chunk => {
          body += chunk
        })
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, body })
        })
      },
    )
    req.on('error', reject)
  })
}

async function isIpv6LoopbackAvailable(): Promise<boolean> {
  const srv = createServer()
  return await new Promise<boolean>(resolve => {
    srv.once('error', () => resolve(false))
    srv.listen(0, '::1', () => {
      srv.close(() => resolve(true))
    })
  })
}

describe('AuthCodeListener', () => {
  test('default localhost start accepts callbacks on IPv4 loopback (127.0.0.1)', async () => {
    const listener = new AuthCodeListener('/auth/callback')
    activeListeners.push(listener)

    const port = await listener.start()
    expect(port).toBeGreaterThan(0)
    expect(listener.getPort()).toBe(port)

    const codePromise = listener.waitForAuthorization('state-ipv4', async () => {})
    const responsePromise = sendCallbackRequest(
      '127.0.0.1',
      port,
      '/auth/callback?code=code-ipv4&state=state-ipv4',
    )

    const code = await codePromise
    expect(code).toBe('code-ipv4')
    expect(listener.hasPendingResponse()).toBe(true)

    listener.handleSuccessRedirect([], res => {
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.end('ok')
    })
    const res = await responsePromise
    expect(res.status).toBe(200)
    expect(res.body).toBe('ok')
  })

  test('default localhost start also accepts callbacks on IPv6 loopback (::1) when available', async () => {
    if (!(await isIpv6LoopbackAvailable())) return

    const listener = new AuthCodeListener('/auth/callback')
    activeListeners.push(listener)

    const port = await listener.start()
    const codePromise = listener.waitForAuthorization('state-ipv6', async () => {})
    const responsePromise = sendCallbackRequest(
      '::1',
      port,
      '/auth/callback?code=code-ipv6&state=state-ipv6',
    )

    const code = await codePromise
    expect(code).toBe('code-ipv6')

    listener.handleSuccessRedirect([], res => {
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.end('ok-v6')
    })
    const res = await responsePromise
    expect(res.status).toBe(200)
    expect(res.body).toBe('ok-v6')
  })

  test('default localhost start still succeeds on 127.0.0.1 when ::1 cannot bind the port', async () => {
    if (!(await isIpv6LoopbackAvailable())) return

    // Pre-occupy only ::1 on an ephemeral port to simulate IPv6 loopback being unavailable/blocked.
    const ipv6Blocker = createServer()
    activeServers.push(ipv6Blocker)
    const blockedPort = await new Promise<number>((resolve, reject) => {
      ipv6Blocker.once('error', reject)
      ipv6Blocker.listen(0, '::1', () => {
        resolve((ipv6Blocker.address() as AddressInfo).port)
      })
    })

    const listener = new AuthCodeListener('/auth/callback')
    activeListeners.push(listener)

    const port = await listener.start(blockedPort)
    expect(port).toBe(blockedPort)

    const codePromise = listener.waitForAuthorization('state-fallback', async () => {})
    const responsePromise = sendCallbackRequest(
      '127.0.0.1',
      port,
      '/auth/callback?code=code-v4-only&state=state-fallback',
    )

    expect(await codePromise).toBe('code-v4-only')
    listener.handleSuccessRedirect([], res => {
      res.writeHead(200)
      res.end('ok')
    })
    expect((await responsePromise).status).toBe(200)
  })

  test('explicit host start honors caller host and rejects when port is already occupied', async () => {
    const blocker = createServer()
    activeServers.push(blocker)
    const occupiedPort = await new Promise<number>((resolve, reject) => {
      blocker.once('error', reject)
      blocker.listen(0, '127.0.0.1', () => {
        resolve((blocker.address() as AddressInfo).port)
      })
    })

    const listener = new AuthCodeListener('/auth/callback')
    activeListeners.push(listener)

    await expect(listener.start(occupiedPort)).rejects.toThrow(
      'Failed to start OAuth callback server:',
    )

    const explicit = new AuthCodeListener('/callback')
    activeListeners.push(explicit)
    const port = await explicit.start(0, '127.0.0.1')
    expect(port).toBeGreaterThan(0)
    explicit.close()
    // Calling close() twice must remain a safe no-op.
    explicit.close()
  })

  test('returns 404 for non-callback paths and rejects invalid state over 127.0.0.1', async () => {
    const listener = new AuthCodeListener('/auth/callback')
    activeListeners.push(listener)

    const port = await listener.start()
    const codeErrorPromise = listener
      .waitForAuthorization('expected-state', async () => {})
      .catch(err => err as Error)

    const notFound = await sendCallbackRequest('127.0.0.1', port, '/other')
    expect(notFound.status).toBe(404)

    const badState = await sendCallbackRequest(
      '127.0.0.1',
      port,
      '/auth/callback?code=abc&state=wrong-state',
    )
    expect(badState.status).toBe(400)
    const err = await codeErrorPromise
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toBe('Invalid state parameter')
  })
})
