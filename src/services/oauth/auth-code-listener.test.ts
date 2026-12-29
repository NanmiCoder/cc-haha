import { afterEach, describe, expect, test } from 'bun:test'
import { EventEmitter } from 'events'
import { createServer, get as httpGet, type Server } from 'http'
import { createConnection, type AddressInfo, type Socket } from 'net'
import { AuthCodeListener } from './auth-code-listener.js'

const activeListeners: AuthCodeListener[] = []
const activeServers: Server[] = []
const activeSockets: Socket[] = []

afterEach(async () => {
  while (activeSockets.length > 0) {
    activeSockets.pop()?.destroy()
  }
  const listenerClosures: Promise<void>[] = []
  while (activeListeners.length > 0) {
    const listener = activeListeners.pop()
    if (!listener) continue
    listener.close()
    const closingPromise = (
      listener as unknown as { closingPromise?: Promise<void> }
    ).closingPromise
    if (closingPromise) {
      listenerClosures.push(closingPromise.catch(() => undefined))
    }
  }
  if (listenerClosures.length > 0) {
    await Promise.all(listenerClosures)
  }
  while (activeServers.length > 0) {
    const srv = activeServers.pop()
    if (!srv) continue
    srv.unref?.()
    srv.closeAllConnections?.()
    if (srv.listening) {
      await new Promise<void>(resolve => srv.close(() => resolve()))
    } else {
      try {
        srv.close(() => {})
      } catch {
        // Ignore already-closed servers
      }
    }
  }
})

function probeTcpConnect(
  host: string,
  port: number,
): Promise<{ connected: boolean; code?: string }> {
  return new Promise(resolve => {
    const socket = createConnection({ host, port })
    socket.unref()
    let settled = false
    const finish = (result: { connected: boolean; code?: string }) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(result)
    }
    socket.setTimeout(500, () => finish({ connected: false, code: 'ETIMEDOUT' }))
    socket.once('connect', () => finish({ connected: true }))
    socket.once('error', (err: NodeJS.ErrnoException) =>
      finish({ connected: false, code: err.code }),
    )
  })
}

async function expectPortClosed(
  host: string,
  port: number,
  timeoutMs = 1000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let lastResult: { connected: boolean; code?: string } = { connected: true }
  while (Date.now() < deadline) {
    lastResult = await probeTcpConnect(host, port)
    if (!lastResult.connected) {
      expect(lastResult.code).toBe('ECONNREFUSED')
      return
    }
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  expect(lastResult).toEqual({ connected: false, code: 'ECONNREFUSED' })
}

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
        agent: false,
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
  srv.unref?.()
  return await new Promise<boolean>(resolve => {
    let settled = false
    const finish = (available: boolean) => {
      if (settled) return
      settled = true
      resolve(available)
    }
    srv.once('error', () => {
      try {
        srv.close(() => {})
      } catch {
        // Ignore close error on failed bind
      }
      finish(false)
    })
    srv.listen(0, '::1', () => {
      srv.close(() => finish(true))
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

  test('closing while companion ::1 bind is pending does not leak IPv6 listener', async () => {
    if (!(await isIpv6LoopbackAvailable())) return

    const listener = new AuthCodeListener('/auth/callback')
    activeListeners.push(listener)

    type InternalListener = {
      listenOnHost: (server: Server, port: number, host: string) => Promise<number>
      localServers: Server[]
    }
    const internal = listener as unknown as InternalListener
    const originalListenOnHost = internal.listenOnHost.bind(listener)

    let signalIpv6Started!: () => void
    let releaseIpv6Bind!: () => void
    const ipv6Started = new Promise<void>(resolve => {
      signalIpv6Started = resolve
    })
    const ipv6Gate = new Promise<void>(resolve => {
      releaseIpv6Bind = resolve
    })

    let boundPort = 0
    internal.listenOnHost = async (server, port, host) => {
      if (host === '::1') {
        boundPort = port
        signalIpv6Started()
        await ipv6Gate
      }
      return await originalListenOnHost(server, port, host)
    }

    const startPromise = listener.start()
    await ipv6Started

    listener.close()
    releaseIpv6Bind()

    await expect(startPromise).rejects.toThrow(
      'Failed to start OAuth callback server:',
    )
    expect(listener.getPort()).toBe(0)
    expect(internal.localServers).toHaveLength(0)
    await expectPortClosed('127.0.0.1', boundPort)
    await expectPortClosed('::1', boundPort)
  })

  test('closing while initial 127.0.0.1 bind is pending does not leak listener', async () => {
    const listener = new AuthCodeListener('/auth/callback')
    activeListeners.push(listener)

    type InternalListener = {
      listenOnHost: (server: Server, port: number, host: string) => Promise<number>
      localServers: Server[]
    }
    const internal = listener as unknown as InternalListener
    const originalListenOnHost = internal.listenOnHost.bind(listener)

    let signalIpv4Started!: () => void
    let releaseIpv4Bind!: () => void
    const ipv4Started = new Promise<void>(resolve => {
      signalIpv4Started = resolve
    })
    const ipv4Gate = new Promise<void>(resolve => {
      releaseIpv4Bind = resolve
    })

    let boundPort = 0
    let attemptedIpv6 = false
    internal.listenOnHost = async (server, port, host) => {
      if (host === '127.0.0.1') {
        signalIpv4Started()
        await ipv4Gate
        boundPort = await originalListenOnHost(server, port, host)
        return boundPort
      }
      if (host === '::1') {
        attemptedIpv6 = true
      }
      return await originalListenOnHost(server, port, host)
    }

    const startPromise = listener.start()
    await ipv4Started

    listener.close()
    releaseIpv4Bind()

    await expect(startPromise).rejects.toThrow(
      'Failed to start OAuth callback server:',
    )
    expect(attemptedIpv6).toBe(false)
    expect(listener.getPort()).toBe(0)
    expect(internal.localServers).toHaveLength(0)
    await expectPortClosed('127.0.0.1', boundPort)
  })

  test('closing during IPv6-only fallback bind does not leak listener', async () => {
    if (!(await isIpv6LoopbackAvailable())) return

    const listener = new AuthCodeListener('/auth/callback')
    activeListeners.push(listener)

    type InternalListener = {
      listenOnHost: (server: Server, port: number, host: string) => Promise<number>
      localServers: Server[]
    }
    const internal = listener as unknown as InternalListener
    const originalListenOnHost = internal.listenOnHost.bind(listener)

    let signalIpv6Started!: () => void
    let releaseIpv6Bind!: () => void
    const ipv6Started = new Promise<void>(resolve => {
      signalIpv6Started = resolve
    })
    const ipv6Gate = new Promise<void>(resolve => {
      releaseIpv6Bind = resolve
    })

    let boundPort = 0
    internal.listenOnHost = async (server, port, host) => {
      if (host === '127.0.0.1') {
        const err = new Error('IPv4 unavailable') as NodeJS.ErrnoException
        err.code = 'EAFNOSUPPORT'
        throw err
      }
      signalIpv6Started()
      await ipv6Gate
      boundPort = await originalListenOnHost(server, port, host)
      return boundPort
    }

    const startPromise = listener.start()
    await ipv6Started

    listener.close()
    releaseIpv6Bind()

    await expect(startPromise).rejects.toThrow(
      'Failed to start OAuth callback server:',
    )
    expect(listener.getPort()).toBe(0)
    expect(internal.localServers).toHaveLength(0)
    await expectPortClosed('::1', boundPort)
  })

  test('calling start() twice closes previous listeners without leaking sockets', async () => {
    const ipv6Available = await isIpv6LoopbackAvailable()
    const listener = new AuthCodeListener('/auth/callback')
    activeListeners.push(listener)

    const firstPort = await listener.start()
    const secondPort = await listener.start()
    expect(secondPort).toBeGreaterThan(0)
    expect(listener.getPort()).toBe(secondPort)

    // Previous listener must already be closed before close() is called.
    if (firstPort !== secondPort) {
      await expectPortClosed('127.0.0.1', firstPort)
      if (ipv6Available) {
        await expectPortClosed('::1', firstPort)
      }
    }

    // Re-binding the exact same port must also succeed cleanly.
    const samePort = await listener.start(secondPort)
    expect(samePort).toBe(secondPort)

    const codePromise = listener.waitForAuthorization('state-restart', async () => {})
    const responsePromise = sendCallbackRequest(
      '127.0.0.1',
      samePort,
      '/auth/callback?code=code-restarted&state=state-restart',
    )
    expect(await codePromise).toBe('code-restarted')
    listener.handleSuccessRedirect([], res => {
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.end('ok-restarted')
    })
    listener.close()

    const res = await responsePromise
    expect(res.status).toBe(200)
    expect(res.body).toBe('ok-restarted')

    await expectPortClosed('127.0.0.1', samePort)
    if (ipv6Available) {
      await expectPortClosed('::1', samePort)
    }
  })

  test('concurrent start() supersedes the earlier startup without leaking sockets', async () => {
    const ipv6Available = await isIpv6LoopbackAvailable()
    const listener = new AuthCodeListener('/auth/callback')
    activeListeners.push(listener)

    type InternalListener = {
      listenOnHost: (server: Server, port: number, host: string) => Promise<number>
    }
    const internal = listener as unknown as InternalListener
    const originalListenOnHost = internal.listenOnHost.bind(listener)

    let signalFirstStarted!: () => void
    let releaseFirstBind!: () => void
    const firstStarted = new Promise<void>(resolve => {
      signalFirstStarted = resolve
    })
    const firstGate = new Promise<void>(resolve => {
      releaseFirstBind = resolve
    })

    let gated = false
    let firstBoundPort = 0
    internal.listenOnHost = async (server, port, host) => {
      if (!gated && host === '127.0.0.1') {
        gated = true
        signalFirstStarted()
        await firstGate
        firstBoundPort = await originalListenOnHost(server, port, host)
        return firstBoundPort
      }
      return await originalListenOnHost(server, port, host)
    }

    const firstStart = listener.start()
    await firstStarted

    const secondStart = listener.start()
    releaseFirstBind()

    await expect(firstStart).rejects.toThrow(
      'Failed to start OAuth callback server:',
    )
    const secondPort = await secondStart
    expect(secondPort).toBeGreaterThan(0)
    expect(listener.getPort()).toBe(secondPort)

    if (firstBoundPort !== secondPort) {
      await expectPortClosed('127.0.0.1', firstBoundPort)
      if (ipv6Available) {
        await expectPortClosed('::1', firstBoundPort)
      }
    }

    listener.close()
    await expectPortClosed('127.0.0.1', secondPort)
    if (ipv6Available) {
      await expectPortClosed('::1', secondPort)
    }
  })

  test('close() terminates active keep-alive sockets via closeAllConnections', async () => {
    const listener = new AuthCodeListener('/auth/callback')
    activeListeners.push(listener)

    const port = await listener.start()
    void listener.waitForAuthorization('state-ka', async () => {})

    // Open a raw HTTP/1.1 keep-alive connection and leave an active request
    // in flight so plain server.close() alone would not terminate the socket.
    const socket = createConnection({ host: '127.0.0.1', port })
    activeSockets.push(socket)
    let keepAliveSocketClosed = false
    let resolveSocketClosed!: () => void
    const socketClosedPromise = new Promise<void>(resolve => {
      resolveSocketClosed = resolve
    })
    socket.once('close', () => {
      keepAliveSocketClosed = true
      resolveSocketClosed()
    })

    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve)
      socket.once('error', reject)
    })

    // First send a completed keep-alive request (404), then start a second
    // incomplete request on the same persistent socket.
    socket.write(
      `GET /favicon.ico HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: keep-alive\r\n\r\n`,
    )
    const firstResponse = await new Promise<string>((resolve, reject) => {
      socket.once('data', chunk => resolve(chunk.toString('utf8')))
      socket.once('error', reject)
    })
    expect(firstResponse).toContain('404')
    expect(keepAliveSocketClosed).toBe(false)

    socket.write(`GET /slow HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n`)
    await new Promise(resolve => setTimeout(resolve, 25))

    // Spy on closeAllConnections of every bound server.
    type InternalListener = { localServers: Server[] }
    const servers = [...(listener as unknown as InternalListener).localServers]
    expect(servers.length).toBeGreaterThan(0)
    let closeAllCalls = 0
    for (const server of servers) {
      const originalCloseAll = server.closeAllConnections?.bind(server)
      server.closeAllConnections = () => {
        closeAllCalls += 1
        originalCloseAll?.()
      }
    }

    listener.close()

    expect(closeAllCalls).toBe(servers.length)
    let timeoutId: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        socketClosedPromise,
        new Promise<never>((_, reject) => {
          timeoutId = setTimeout(
            () => reject(new Error('Keep-alive socket stayed open after close()')),
            1000,
          )
          timeoutId.unref?.()
        }),
      ])
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId)
    }
    expect(keepAliveSocketClosed).toBe(true)
    await expectPortClosed('127.0.0.1', port)
  })

  test('closing while companion ::1 bind fails does not deadlock or leak IPv4 listener', async () => {
    const listener = new AuthCodeListener('/auth/callback')
    activeListeners.push(listener)

    type InternalListener = {
      listenOnHost: (server: Server, port: number, host: string) => Promise<number>
      localServers: Server[]
    }
    const internal = listener as unknown as InternalListener
    const originalListenOnHost = internal.listenOnHost.bind(listener)

    let signalIpv6Started!: () => void
    let releaseIpv6Failure!: () => void
    const ipv6Started = new Promise<void>(resolve => {
      signalIpv6Started = resolve
    })
    const ipv6Gate = new Promise<void>(resolve => {
      releaseIpv6Failure = resolve
    })

    let boundPort = 0
    internal.listenOnHost = async (server, port, host) => {
      if (host === '::1') {
        boundPort = port
        signalIpv6Started()
        await ipv6Gate
        const err = new Error('IPv6 loopback blocked') as NodeJS.ErrnoException
        err.code = 'EACCES'
        throw err
      }
      return await originalListenOnHost(server, port, host)
    }

    const startPromise = listener.start()
    await ipv6Started

    listener.close()
    releaseIpv6Failure()

    await expect(startPromise).rejects.toThrow(
      'Failed to start OAuth callback server:',
    )
    expect(listener.getPort()).toBe(0)
    expect(internal.localServers).toHaveLength(0)
    await expectPortClosed('127.0.0.1', boundPort)
  })

  test('concurrent start() while companion ::1 bind is pending does not deadlock or leak sockets', async () => {
    if (!(await isIpv6LoopbackAvailable())) return

    const listener = new AuthCodeListener('/auth/callback')
    activeListeners.push(listener)

    type InternalListener = {
      listenOnHost: (server: Server, port: number, host: string) => Promise<number>
    }
    const internal = listener as unknown as InternalListener
    const originalListenOnHost = internal.listenOnHost.bind(listener)

    let signalIpv6Started!: () => void
    let releaseIpv6Bind!: () => void
    const ipv6Started = new Promise<void>(resolve => {
      signalIpv6Started = resolve
    })
    const ipv6Gate = new Promise<void>(resolve => {
      releaseIpv6Bind = resolve
    })

    let gated = false
    let firstBoundPort = 0
    internal.listenOnHost = async (server, port, host) => {
      if (!gated && host === '::1') {
        gated = true
        firstBoundPort = port
        signalIpv6Started()
        await ipv6Gate
      }
      return await originalListenOnHost(server, port, host)
    }

    const firstStart = listener.start()
    await ipv6Started

    const secondStart = listener.start()
    releaseIpv6Bind()

    await expect(firstStart).rejects.toThrow(
      'Failed to start OAuth callback server:',
    )
    const secondPort = await secondStart
    expect(secondPort).toBeGreaterThan(0)
    expect(listener.getPort()).toBe(secondPort)

    if (firstBoundPort !== secondPort) {
      await expectPortClosed('127.0.0.1', firstBoundPort)
      await expectPortClosed('::1', firstBoundPort)
    }

    listener.close()
    await expectPortClosed('127.0.0.1', secondPort)
    await expectPortClosed('::1', secondPort)
  })

  test('duplicate shutdownServer() calls preserve pending close callback and resolve', async () => {
    const listener = new AuthCodeListener('/auth/callback')
    activeListeners.push(listener)

    const fakeServer = Object.assign(new EventEmitter(), {
      listening: true,
      closeCalls: 0,
      closeAllCalls: 0,
      unrefCalls: 0,
      unref() {
        this.unrefCalls += 1
        return this
      },
      closeAllConnections() {
        this.closeAllCalls += 1
      },
      close(cb?: () => void) {
        this.closeCalls += 1
        this.listening = false
        if (cb) this.once('close', cb)
        setTimeout(() => this.emit('close'), 15).unref?.()
        return this
      },
    })

    type InternalShutdown = {
      shutdownServer: (server: Server) => Promise<void>
    }
    const internal = listener as unknown as InternalShutdown

    const firstShutdown = internal.shutdownServer(
      fakeServer as unknown as Server,
    )
    const secondShutdown = internal.shutdownServer(
      fakeServer as unknown as Server,
    )

    expect(secondShutdown).toBe(firstShutdown)
    await Promise.all([firstShutdown, secondShutdown])
    expect(fakeServer.closeCalls).toBe(1)
    expect(fakeServer.closeAllCalls).toBe(1)
    expect(fakeServer.unrefCalls).toBe(1)
  })

  test('closing while explicit host bind is pending does not leak listener', async () => {
    const listener = new AuthCodeListener('/callback')
    activeListeners.push(listener)

    type InternalListener = {
      listenOnHost: (server: Server, port: number, host: string) => Promise<number>
      localServers: Server[]
    }
    const internal = listener as unknown as InternalListener
    const originalListenOnHost = internal.listenOnHost.bind(listener)

    let signalStarted!: () => void
    let releaseBind!: () => void
    const bindStarted = new Promise<void>(resolve => {
      signalStarted = resolve
    })
    const bindGate = new Promise<void>(resolve => {
      releaseBind = resolve
    })

    let boundPort = 0
    internal.listenOnHost = async (server, port, host) => {
      signalStarted()
      await bindGate
      boundPort = await originalListenOnHost(server, port, host)
      return boundPort
    }

    const startPromise = listener.start(0, '127.0.0.1')
    await bindStarted

    listener.close()
    releaseBind()

    await expect(startPromise).rejects.toThrow(
      'Failed to start OAuth callback server:',
    )
    expect(listener.getPort()).toBe(0)
    expect(internal.localServers).toHaveLength(0)
    await expectPortClosed('127.0.0.1', boundPort)
  })
})
