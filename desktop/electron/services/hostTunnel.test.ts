// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CloudflareTunnelError,
  type CloudflareTunnel,
  type CloudflareTunnelExit,
  type CloudflareTunnelOptions,
  type CloudflareTunnelRoute,
} from './cloudflareTunnel'
import {
  HostTunnelManager,
  extractCloudflareTunnelToken,
  type HostTunnelStatus,
} from './hostTunnel'

function makeValidCloudflareToken(tunnelId = '11111111-2222-3333-4444-555555555555'): string {
  return Buffer.from(
    JSON.stringify({
      a: 'acct-tag-demo',
      t: tunnelId,
      s: Buffer.from('super-secret-tunnel-key').toString('base64'),
    }),
    'utf8',
  ).toString('base64')
}

function createFakePowerSaveBlocker() {
  let nextId = 1
  const active = new Set<number>()
  return {
    active,
    start: vi.fn((_type: 'prevent-app-suspension' | 'prevent-display-sleep') => {
      const id = nextId++
      active.add(id)
      return id
    }),
    stop: vi.fn((id: number) => active.delete(id)),
  }
}

function createFakeTunnel(options: {
  url?: string | null
  routes?: CloudflareTunnelRoute[] | null
  deferRoutes?: boolean
} = {}) {
  const exitHandlers = new Set<(exit: CloudflareTunnelExit) => void>()
  let routes = options.routes ?? null
  let routeResolver: ((value: CloudflareTunnelRoute[] | null) => void) | null = null
  const stop = vi.fn(async () => undefined)
  const tunnel: CloudflareTunnel = {
    url: options.url ?? null,
    publishedRoutes: vi.fn(async (seen, wait) => {
      if (options.deferRoutes && routes === seen) {
        return await new Promise<CloudflareTunnelRoute[] | null>((resolve) => {
          routeResolver = resolve
          const onAbort = () => resolve(seen)
          wait?.signal?.addEventListener('abort', onAbort, { once: true })
          if (wait?.timeoutMs !== undefined) {
            setTimeout(() => resolve(seen), wait.timeoutMs)
          }
        })
      }
      return routes
    }),
    stop,
    onExit: (cb) => {
      exitHandlers.add(cb)
      return () => {
        exitHandlers.delete(cb)
      }
    },
  }
  return {
    tunnel,
    stop,
    emitExit: (code: number | null = 1, signal: NodeJS.Signals | null = null) => {
      for (const cb of [...exitHandlers]) cb({ code, signal })
    },
    pushRoutes: (next: CloudflareTunnelRoute[]) => {
      routes = next
      routeResolver?.(next)
      routeResolver = null
    },
  }
}

const managers: HostTunnelManager[] = []

afterEach(async () => {
  await Promise.allSettled(managers.splice(0).map((manager) => manager.dispose()))
})

describe('extractCloudflareTunnelToken', () => {
  it('extracts a raw base64 Cloudflare tunnel token directly', () => {
    const token = makeValidCloudflareToken('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')
    expect(extractCloudflareTunnelToken(`  ${token}  `)).toEqual({
      token,
      tunnelId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    })
  })

  it('extracts a token pasted inside a cloudflared install or run command', () => {
    const token = makeValidCloudflareToken('12345678-1234-1234-1234-1234567890ab')
    const installCmd = `sudo cloudflared service install ${token}`
    const runCmd = `cloudflared tunnel run --token ${token}`
    expect(extractCloudflareTunnelToken(installCmd)).toEqual({
      token,
      tunnelId: '12345678-1234-1234-1234-1234567890ab',
    })
    expect(extractCloudflareTunnelToken(runCmd)).toEqual({
      token,
      tunnelId: '12345678-1234-1234-1234-1234567890ab',
    })
  })

  it('rejects empty, malformed, or ambiguous token input', () => {
    const tokenA = makeValidCloudflareToken('11111111-1111-1111-1111-111111111111')
    const tokenB = makeValidCloudflareToken('22222222-2222-2222-2222-222222222222')
    expect(extractCloudflareTunnelToken('')).toBeNull()
    expect(extractCloudflareTunnelToken('not-a-valid-token')).toBeNull()
    expect(extractCloudflareTunnelToken(`${tokenA} ${tokenB}`)).toBeNull()
  })
})

describe('HostTunnelManager', () => {
  it('starts a Quick Tunnel targeting the main server sidecar port and enables keepAwake by default', async () => {
    const fake = createFakeTunnel({ url: 'https://bright-fox.trycloudflare.com' })
    const blocker = createFakePowerSaveBlocker()
    const seenOptions: CloudflareTunnelOptions[] = []
    const states: HostTunnelStatus[] = []

    const manager = new HostTunnelManager({
      powerSaveBlocker: blocker,
      onState: (state) => states.push(state),
      startTunnel: async (opts) => {
        seenOptions.push(opts)
        return fake.tunnel
      },
    })
    managers.push(manager)

    const status = await manager.start({ mode: 'quick', targetPort: 3456 })
    expect(seenOptions).toHaveLength(1)
    expect(seenOptions[0]).toMatchObject({ mode: 'quick', localPort: 3456 })
    expect(seenOptions[0]?.token).toBeUndefined()
    expect(status).toEqual({
      running: true,
      starting: false,
      mode: 'quick',
      publicUrl: 'https://bright-fox.trycloudflare.com',
      targetPort: 3456,
      keepAwake: true,
      error: null,
      errorCode: null,
    })
    expect(blocker.start).toHaveBeenCalledWith('prevent-app-suspension')
    expect(blocker.active.size).toBe(1)
    expect(states.some((item) => item.starting && !item.running)).toBe(true)

    const stopped = await manager.stop()
    expect(fake.stop).toHaveBeenCalledTimes(1)
    expect(stopped).toEqual({
      running: false,
      starting: false,
      mode: 'quick',
      publicUrl: null,
      targetPort: null,
      keepAwake: false,
      error: null,
      errorCode: null,
    })
    expect(blocker.stop).toHaveBeenCalledTimes(1)
    expect(blocker.active.size).toBe(0)
  })

  it('starts a Named Tunnel from a pasted install command and resolves the published route for targetPort', async () => {
    const token = makeValidCloudflareToken()
    const fake = createFakeTunnel({
      url: null,
      routes: [
        { hostname: 'other.example.com', service: 'http://127.0.0.1:8080' },
        { hostname: 'mac-mini.example.com', service: 'http://127.0.0.1:49200' },
      ],
    })
    const blocker = createFakePowerSaveBlocker()
    let capturedToken: string | undefined

    const manager = new HostTunnelManager({
      powerSaveBlocker: blocker,
      startTunnel: async (opts) => {
        capturedToken = opts.token
        return fake.tunnel
      },
    })
    managers.push(manager)

    const status = await manager.start({
      mode: 'named',
      targetPort: 49200,
      tunnelToken: `cloudflared service install ${token}`,
      keepAwake: false,
    })

    expect(capturedToken).toBe(token)
    expect(status).toMatchObject({
      running: true,
      mode: 'named',
      publicUrl: 'https://mac-mini.example.com',
      targetPort: 49200,
      keepAwake: false,
      error: null,
    })
    expect(blocker.start).not.toHaveBeenCalled()
  })

  it('fails cleanly and stops the connector when a Named Tunnel publishes no route for targetPort', async () => {
    const token = makeValidCloudflareToken()
    const fake = createFakeTunnel({
      url: null,
      routes: [{ hostname: 'wrong.example.com', service: 'http://127.0.0.1:17463' }],
    })
    const blocker = createFakePowerSaveBlocker()

    const manager = new HostTunnelManager({
      powerSaveBlocker: blocker,
      routeWaitTimeoutMs: 25,
      startTunnel: async () => fake.tunnel,
    })
    managers.push(manager)

    await expect(
      manager.start({
        mode: 'named',
        targetPort: 3456,
        tunnelToken: token,
      }),
    ).rejects.toMatchObject({ code: 'route' })

    expect(fake.stop).toHaveBeenCalledTimes(1)
    expect(manager.getStatus()).toMatchObject({
      running: false,
      starting: false,
      publicUrl: null,
      keepAwake: false,
      errorCode: 'route',
    })
    expect(blocker.active.size).toBe(0)
  })

  it('supports standalone keepAwake toggle independent of tunnel lifecycle and releases on dispose', async () => {
    const fake = createFakeTunnel({ url: 'https://steady-owl.trycloudflare.com' })
    const blocker = createFakePowerSaveBlocker()

    const manager = new HostTunnelManager({
      powerSaveBlocker: blocker,
      startTunnel: async () => fake.tunnel,
    })
    managers.push(manager)

    // Enable keepAwake without starting a tunnel (e.g. LAN/Tailscale Mac mini Host Mode)
    expect(manager.setKeepAwake(true).keepAwake).toBe(true)
    expect(blocker.start).toHaveBeenCalledTimes(1)
    expect(blocker.active.size).toBe(1)

    // Start & stop tunnel should preserve the user's explicit keepAwake setting
    await manager.start({ mode: 'quick', targetPort: 3456 })
    expect(blocker.start).toHaveBeenCalledTimes(1)
    await manager.stop()
    expect(manager.getStatus().keepAwake).toBe(true)
    expect(blocker.active.size).toBe(1)

    // Explicit disable releases immediately
    expect(manager.setKeepAwake(false).keepAwake).toBe(false)
    expect(blocker.active.size).toBe(0)

    // Dispose always releases even if keepAwake was re-enabled
    manager.setKeepAwake(true)
    expect(blocker.active.size).toBe(1)
    await manager.dispose()
    expect(blocker.active.size).toBe(0)
    expect(manager.getStatus().keepAwake).toBe(false)
  })

  it('keeps the running tunnel on same-port reattach and rebuilds on port change', async () => {
    const first = createFakeTunnel({ url: 'https://first-cat.trycloudflare.com' })
    const second = createFakeTunnel({ url: 'https://second-dog.trycloudflare.com' })
    const calls: number[] = []
    let count = 0

    const manager = new HostTunnelManager({
      startTunnel: async (opts) => {
        calls.push(opts.localPort)
        count += 1
        return count === 1 ? first.tunnel : second.tunnel
      },
    })
    managers.push(manager)

    await manager.start({ mode: 'quick', targetPort: 3456 })
    const samePort = await manager.reattach(3456)
    expect(calls).toEqual([3456])
    expect(samePort.publicUrl).toBe('https://first-cat.trycloudflare.com')
    expect(first.stop).not.toHaveBeenCalled()

    const changedPort = await manager.reattach(4567)
    expect(first.stop).toHaveBeenCalledTimes(1)
    expect(calls).toEqual([3456, 4567])
    expect(changedPort).toMatchObject({
      running: true,
      targetPort: 4567,
      publicUrl: 'https://second-dog.trycloudflare.com',
    })
  })

  it('updates state and releases auto keepAwake if cloudflared exits unexpectedly', async () => {
    const fake = createFakeTunnel({ url: 'https://drop-test.trycloudflare.com' })
    const blocker = createFakePowerSaveBlocker()
    const manager = new HostTunnelManager({
      powerSaveBlocker: blocker,
      startTunnel: async () => fake.tunnel,
    })
    managers.push(manager)

    await manager.start({ mode: 'quick', targetPort: 3456 })
    expect(blocker.active.size).toBe(1)

    fake.emitExit(1, null)

    expect(manager.getStatus()).toMatchObject({
      running: false,
      starting: false,
      publicUrl: null,
      keepAwake: false,
      errorCode: 'network',
    })
    expect(blocker.active.size).toBe(0)
  })

  it('aborts and stops a late-resolving tunnel if stop() is called while starting', async () => {
    const fake = createFakeTunnel({ url: 'https://late-bird.trycloudflare.com' })
    let resolveStart!: (value: CloudflareTunnel) => void
    let receivedSignal: AbortSignal | undefined

    const manager = new HostTunnelManager({
      startTunnel: async (opts) => {
        receivedSignal = opts.signal
        return await new Promise<CloudflareTunnel>((resolve) => {
          resolveStart = resolve
        })
      },
    })
    managers.push(manager)

    const pending = manager.start({ mode: 'quick', targetPort: 3456 })
    await Promise.resolve()
    const stopped = await manager.stop()
    expect(receivedSignal?.aborted).toBe(true)
    expect(stopped.running).toBe(false)

    resolveStart(fake.tunnel)
    await pending
    expect(fake.stop).toHaveBeenCalledTimes(1)
    expect(manager.getStatus().running).toBe(false)
  })

  it('rejects invalid port and missing named token with typed CloudflareTunnelError', async () => {
    const manager = new HostTunnelManager({
      startTunnel: async () => {
        throw new Error('should not be called')
      },
    })
    managers.push(manager)

    await expect(manager.start({ mode: 'quick', targetPort: 80 })).rejects.toBeInstanceOf(CloudflareTunnelError)
    await expect(manager.start({ mode: 'named', targetPort: 3456, tunnelToken: 'bad' })).rejects.toMatchObject({
      code: 'token',
    })
  })
})
