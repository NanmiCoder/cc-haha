import { EventEmitter } from 'node:events'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SidecarChild, SidecarPlan } from './sidecarManager'
import { ADAPTER_FLAGS, SYSTEM_PROXY_ERROR_ENV } from './sidecarManager'
import { ElectronServerRuntime } from './serverRuntime'
import type { SystemProxyBridgeLike } from './systemProxyBridge'

const sidecarMocks = {
  nextPort: 49321,
  spawnError: null as Error | null,
  serverChildren: [] as FakeSidecarChild[],
  adapterChildren: [] as FakeSidecarChild[],
  serverPlans: [] as SidecarPlan[],
  appendHostDiagnostic: vi.fn(),
  waitForServerImpl: () => Promise.resolve(),
  onAdapterSpawn: null as (() => void) | null,
  spawnSidecar: vi.fn((plan: SidecarPlan) => {
    if (plan.args[0] === 'server' && sidecarMocks.spawnError) throw sidecarMocks.spawnError
    const child = new FakeSidecarChild()
    if (plan.args[0] === 'server') {
      sidecarMocks.serverChildren.push(child)
      sidecarMocks.serverPlans.push(plan)
    } else {
      sidecarMocks.adapterChildren.push(child)
      sidecarMocks.onAdapterSpawn?.()
    }
    return child as unknown as SidecarChild
  }),
}

/** One sidecar per IM adapter, so the counts below track the flag list
 *  rather than a number that has to be edited whenever a platform is added. */
const ADAPTER_COUNT = ADAPTER_FLAGS.length

let isolatedConfigDir = ''

/**
 * Write adapters.json into the isolated config dir.
 *
 * Adapters only spawn when credentials are present, so tests that assert on
 * adapter lifecycle have to declare which platforms are configured.
 */
function writeAdapterConfig(platforms: {
  telegram?: boolean
  feishu?: boolean
  wechat?: boolean
  dingtalk?: boolean
  whatsapp?: boolean
  wecom?: boolean
  qq?: boolean
  slack?: boolean
}): void {
  const whatsappAuthDir = path.join(isolatedConfigDir, 'whatsapp-auth')
  // Rewrite, not merge: WhatsApp is credentialed by a file on disk, so leaving
  // a previous call's creds.json behind would keep it "configured" no matter
  // what this call declares.
  rmSync(whatsappAuthDir, { recursive: true, force: true })
  if (platforms.whatsapp) {
    mkdirSync(whatsappAuthDir, { recursive: true })
    writeFileSync(path.join(whatsappAuthDir, 'creds.json'), '{}')
  }
  writeFileSync(
    path.join(isolatedConfigDir, 'adapters.json'),
    JSON.stringify({
      ...(platforms.telegram ? { telegram: { botToken: 'test-bot-token' } } : {}),
      ...(platforms.feishu ? { feishu: { appId: 'test-app-id', appSecret: 'test-app-secret' } } : {}),
      ...(platforms.wechat ? { wechat: { accountId: 'test-account', botToken: 'test-token' } } : {}),
      ...(platforms.dingtalk
        ? { dingtalk: { clientId: 'test-client-id', clientSecret: 'test-client-secret' } }
        : {}),
      ...(platforms.wecom ? { wecom: { botId: 'test-bot-id', secret: 'test-bot-secret' } } : {}),
      ...(platforms.qq ? { qq: { appId: 'test-qq-app-id', appSecret: 'test-qq-app-secret' } } : {}),
      ...(platforms.slack ? { slack: { botToken: 'xoxb-test-token', appToken: 'xapp-test-token' } } : {}),
      whatsapp: { authDir: whatsappAuthDir },
    }),
  )
}

const ALL_ADAPTERS_CONFIGURED = {
  telegram: true,
  feishu: true,
  wechat: true,
  dingtalk: true,
  whatsapp: true,
  wecom: true,
  qq: true,
  slack: true,
} as const

class FakeSidecarChild extends EventEmitter {
  exitCode: number | null = null
  signalCode: string | null = null
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly kill = vi.fn()
}

function createRuntime(options: {
  appRoot?: string
  diagnosticsFile?: string
  env?: NodeJS.ProcessEnv
  now?: () => number
  resolveSystemProxy?: (url: string) => Promise<string>
  resolveBrowserBridgeUrl?: () => Promise<string | null>
  sleep?: (delayMs: number) => Promise<void>
  proxyBridge?: SystemProxyBridgeLike
  fetch?: typeof fetch
} = {}) {
  return new ElectronServerRuntime({
    desktopRoot: '/isolated/desktop',
    appRoot: options.appRoot,
    diagnosticsFile: options.diagnosticsFile,
    env: { CLAUDE_CONFIG_DIR: isolatedConfigDir, ...options.env },
    resolveSystemProxy: options.resolveSystemProxy,
    resolveBrowserBridgeUrl: options.resolveBrowserBridgeUrl,
    deps: {
      ...(options.fetch ? { fetch: options.fetch } : {}),
      appendHostDiagnostic: sidecarMocks.appendHostDiagnostic,
      ...(options.now ? { now: options.now } : {}),
      preferredServerPorts: () => [],
      reserveServerPort: async () => sidecarMocks.nextPort++,
      ...(options.sleep ? { sleep: options.sleep } : {}),
      spawnSidecar: sidecarMocks.spawnSidecar,
      waitForServer: async () => await sidecarMocks.waitForServerImpl(),
      writeLastServerPort: () => undefined,
      ...(options.proxyBridge
        ? { createSystemProxyBridge: () => options.proxyBridge! }
        : {}),
    },
  })
}

async function waitForServerChildren(count: number): Promise<void> {
  for (let attempt = 0; attempt < 20 && sidecarMocks.serverChildren.length !== count; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 0))
  }
  expect(sidecarMocks.serverChildren).toHaveLength(count)
}

async function waitForMockCalls(mock: ReturnType<typeof vi.fn>, count: number): Promise<void> {
  for (let attempt = 0; attempt < 20 && mock.mock.calls.length !== count; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 0))
  }
  expect(mock).toHaveBeenCalledTimes(count)
}

async function waitForCondition(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 20 && !predicate(); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 0))
  }
  expect(predicate()).toBe(true)
}

describe('ElectronServerRuntime', () => {
  it('restarts only WeChat after invalidating health and waiting for the old worker to exit', async () => {
    const fetch = vi.fn(async () => Response.json({ ok: true }))
    const runtime = createRuntime({ fetch: fetch as unknown as typeof globalThis.fetch })
    await runtime.startServer()
    const original = [...sidecarMocks.adapterChildren]
    const wechat = original[2]!
    const restart = runtime.restartAdaptersSidecars('wechat')
    expect(runtime.restartAdaptersSidecars('wechat')).toBe(restart)
    await waitForMockCalls(wechat.kill, 1)
    expect(sidecarMocks.adapterChildren).toHaveLength(ADAPTER_COUNT)
    wechat.exitCode = 0
    wechat.emit('exit', 0, null)
    await restart
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/wechat/runtime/invalidate'), expect.objectContaining({ method: 'POST' }))
    expect(wechat.kill).toHaveBeenCalledTimes(1)
    for (const other of original.filter(child => child !== wechat)) expect(other.kill).not.toHaveBeenCalled()
    expect(sidecarMocks.adapterChildren).toHaveLength(ADAPTER_COUNT + 1)
    expect(sidecarMocks.spawnSidecar.mock.calls.at(-1)![0].args).toContain('--wechat')
    runtime.stopAll()
  })

  it('does not stop any adapter when resetting WeChat health fails', async () => {
    const runtime = createRuntime({ fetch: (async () => new Response('', { status: 503 })) as typeof fetch })
    await runtime.startServer()
    await expect(runtime.restartAdaptersSidecars('wechat')).rejects.toThrow('Unable to reset')
    for (const child of sidecarMocks.adapterChildren) expect(child.kill).not.toHaveBeenCalled()
    runtime.stopAll()
  })

  it('drains the authenticated server and every adapter before stopping the server', async () => {
    const order: string[] = []
    const runtime = createRuntime({ fetch: (async (_url, options) => {
      expect(options?.headers).toEqual({ Authorization: `Bearer ${runtime.getLocalAccessToken()}` })
      order.push('server-drained')
      return Response.json({ quiesced: true })
    }) as typeof fetch })
    await runtime.startServer()
    const server = sidecarMocks.serverChildren[0]!
    server.kill.mockImplementation(() => {
      expect(order.filter(entry => entry === 'adapter-drained')).toHaveLength(ADAPTER_COUNT)
      order.push('server-stopped')
      server.exitCode = 0
      server.emit('exit', 0, null)
    })
    for (const child of sidecarMocks.adapterChildren) {
      child.stdin.on('data', value => {
        const request = JSON.parse(value.toString())
        expect(request.token).toBe(runtime.getLocalAccessToken())
        order.push('adapter-drained')
        child.stdout.write(JSON.stringify({ type: 'migration_quiesced', requestId: request.requestId }) + '\n')
        child.exitCode = 0
        child.emit('exit', 0, null)
      })
    }
    await runtime.quiesceForMigration()
    expect(order[0]).toBe('server-drained')
    expect(order.at(-1)).toBe('server-stopped')
    await expect(runtime.getServerUrl()).rejects.toThrow('Data migration')
    await expect(runtime.restartAdaptersSidecars()).rejects.toThrow('Data migration')
    expect(sidecarMocks.serverChildren).toHaveLength(1)
  })

  it('does not kill the server or acknowledge migration after an adapter drain failure', async () => {
    const runtime = createRuntime({ fetch: (async () => Response.json({ quiesced: true })) as typeof fetch })
    await runtime.startServer()
    for (const child of sidecarMocks.adapterChildren) {
      child.stdin.on('data', value => {
        const request = JSON.parse(value.toString())
        child.stdout.write(JSON.stringify({ type: 'migration_quiesce_failed', requestId: request.requestId }) + '\n')
        child.exitCode = 1
        child.emit('exit', 1, null)
      })
    }
    await expect(runtime.quiesceForMigration()).rejects.toThrow('Adapter did not confirm')
    expect(sidecarMocks.serverChildren[0]!.kill).not.toHaveBeenCalled()
    expect(sidecarMocks.serverChildren).toHaveLength(1)
    runtime.stopAll()
  })

  it.each(['before-control', 'during-control'] as const)('accepts credential-gated sidecars that become inactive %s and positively exit', async timing => {
    const runtime = createRuntime({ fetch: (async () => Response.json({ quiesced: true })) as typeof fetch })
    await runtime.startServer()
    for (const child of sidecarMocks.adapterChildren) {
      const complete = () => {
        child.stdout.write('{"type":"migration_adapter_inactive"}\n')
        queueMicrotask(() => { child.exitCode = 0; child.emit('exit', 0, null) })
      }
      if (timing === 'before-control') complete()
      else child.stdin.on('data', complete)
    }
    const server = sidecarMocks.serverChildren[0]!
    server.kill.mockImplementation(() => { server.exitCode = 0; server.emit('exit', 0, null) })
    await runtime.quiesceForMigration()
    expect(sidecarMocks.adapterChildren.every(child => child.exitCode === 0)).toBe(true)
    expect(await runtime.getMigrationPreview()).toEqual({ activeTasks: 0, externalProcesses: 0 })
  })

  it('rechecks outside live PID registrations after the source server has exited', async () => {
    const request = vi.fn(async () => Response.json({ quiesced: true }))
    const runtime = createRuntime({ fetch: request as typeof fetch })
    await runtime.startServer()
    for (const child of sidecarMocks.adapterChildren) {
      child.stdin.on('data', value => {
        const message = JSON.parse(value.toString())
        child.stdout.write(JSON.stringify({ type: 'migration_quiesced', requestId: message.requestId }) + '\n')
        child.exitCode = 0
        child.emit('exit', 0, null)
      })
    }
    const server = sidecarMocks.serverChildren[0]!
    server.kill.mockImplementation(() => { server.exitCode = 0; server.emit('exit', 0, null) })
    await runtime.quiesceForMigration()
    expect(await runtime.getMigrationPreview()).toEqual({ activeTasks: 0, externalProcesses: 0 })
    const external = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    try {
      mkdirSync(path.join(isolatedConfigDir, 'sessions'))
      writeFileSync(path.join(isolatedConfigDir, 'sessions', `${external.pid}.json`), JSON.stringify({ pid: external.pid }))
      expect(await runtime.getMigrationPreview()).toEqual({ activeTasks: 0, externalProcesses: 1 })
      expect(request).toHaveBeenCalledTimes(1)
    } finally {
      external.kill('SIGKILL')
      await new Promise<void>(resolve => external.once('exit', () => resolve()))
    }
  })

  it('drains owned writers before restarting the source after an outside-writer rejection', async () => {
    const order: string[] = []
    const runtime = createRuntime({ fetch: (async input => {
      const route = String(input).split('/').at(-1)!
      order.push(route)
      return route === 'quiesce'
        ? Response.json({ error: 'Close external CLI sessions' }, { status: 409 })
        : Response.json({ quiesced: true })
    }) as typeof fetch })
    await runtime.startServer()
    const server = sidecarMocks.serverChildren[0]!
    server.kill.mockImplementation(() => {
      order.push('server-stopped')
      server.exitCode = 0
      server.emit('exit', 0, null)
    })
    for (const child of sidecarMocks.adapterChildren) {
      child.stdin.on('data', value => {
        const message = JSON.parse(value.toString())
        order.push('adapter-drained')
        child.stdout.write(JSON.stringify({ type: 'migration_quiesced', requestId: message.requestId }) + '\n')
        child.exitCode = 0
        child.emit('exit', 0, null)
      })
    }
    await expect(runtime.quiesceForMigration()).rejects.toThrow('Close external CLI')
    expect(server.kill).not.toHaveBeenCalled()
    await runtime.resumeAfterMigration()
    expect(order.slice(0, 2)).toEqual(['quiesce', 'recover'])
    expect(order.at(-1)).toBe('server-stopped')
    expect(order.filter(value => value === 'adapter-drained')).toHaveLength(ADAPTER_COUNT)
    expect(sidecarMocks.serverChildren).toHaveLength(2)
    runtime.stopAll()
  })

  it('keeps adapters stopped until migrated startup is validated and explicitly activated', async () => {
    const paths: string[] = []
    const runtime = createRuntime({ env: { CC_HAHA_MIGRATION_VALIDATION: '1' }, fetch: (async input => {
      paths.push(String(input))
      return Response.json(String(input).endsWith('/validate') ? { valid: true } : { activated: true })
    }) as typeof fetch })
    await runtime.startServer()
    expect(sidecarMocks.adapterChildren).toHaveLength(0)
    await runtime.validateMigrationStartup()
    expect(sidecarMocks.adapterChildren).toHaveLength(0)
    await runtime.activateAfterMigrationValidation()
    expect(paths.map(value => value.split('/').at(-1))).toEqual(['validate', 'activate'])
    expect(sidecarMocks.adapterChildren).toHaveLength(ADAPTER_COUNT)
    runtime.stopAll()
  })

  beforeEach(() => {
    isolatedConfigDir = mkdtempSync(path.join(tmpdir(), 'cc-haha-electron-runtime-'))
    writeAdapterConfig(ALL_ADAPTERS_CONFIGURED)
    sidecarMocks.nextPort = 49321
    sidecarMocks.spawnError = null
    sidecarMocks.serverChildren.length = 0
    sidecarMocks.adapterChildren.length = 0
    sidecarMocks.serverPlans.length = 0
    sidecarMocks.appendHostDiagnostic.mockClear()
    sidecarMocks.waitForServerImpl = () => Promise.resolve()
    sidecarMocks.onAdapterSpawn = null
    sidecarMocks.spawnSidecar.mockClear()
  })

  afterEach(() => {
    rmSync(isolatedConfigDir, { recursive: true, force: true })
  })

  it('only spawns adapters that have credentials', async () => {
    writeAdapterConfig({ telegram: true })

    const runtime = createRuntime({ appRoot: '/isolated/app' })
    await runtime.getServerUrl()

    expect(sidecarMocks.adapterChildren).toHaveLength(1)
    // createAdapterPlan builds ['adapters', '--app-root', <root>, <flag>],
    // so the platform flag is the trailing arg.
    const adapterFlags = sidecarMocks.spawnSidecar.mock.calls
      .map(([plan]) => plan.args)
      .filter(args => args[0] === 'adapters')
      .map(args => args.at(-1))
    expect(adapterFlags).toEqual(['--telegram'])
  })

  it('only spawns configured adapters including WeCom, QQ, and Slack', async () => {
    writeAdapterConfig({ wecom: true, qq: true, slack: true })

    const runtime = createRuntime({ appRoot: '/isolated/app' })
    await runtime.getServerUrl()

    const adapterFlags = sidecarMocks.spawnSidecar.mock.calls
      .map(([plan]) => plan.args)
      .filter(args => args[0] === 'adapters')
      .map(args => args.at(-1))
    expect(adapterFlags).toEqual(['--wecom', '--qq', '--slack'])
  })

  it('re-reads adapter credentials on restartAdaptersSidecars so newly configured adapters start', async () => {
    writeAdapterConfig({ telegram: true })

    const runtime = createRuntime({ appRoot: '/isolated/app' })
    await runtime.getServerUrl()
    const firstAdapter = sidecarMocks.adapterChildren[0]!
    firstAdapter.kill.mockImplementation(() => {
      firstAdapter.exitCode = 0
      firstAdapter.emit('exit', 0, null)
    })

    writeAdapterConfig({ telegram: true, slack: true })
    await runtime.restartAdaptersSidecars()

    const adapterFlags = sidecarMocks.spawnSidecar.mock.calls
      .map(([plan]) => plan.args)
      .filter(args => args[0] === 'adapters')
      .map(args => args.at(-1))
    expect(adapterFlags).toEqual(['--telegram', '--telegram', '--slack'])
  })

  it('spawns no adapters when adapters.json declares no credentials', async () => {
    writeAdapterConfig({})

    const runtime = createRuntime({ appRoot: '/isolated/app' })
    await runtime.getServerUrl()

    expect(sidecarMocks.adapterChildren).toHaveLength(0)
  })

  it('falls back to spawning every adapter when the config cannot be read', async () => {
    writeFileSync(path.join(isolatedConfigDir, 'adapters.json'), 'not json at all')

    const runtime = createRuntime({ appRoot: '/isolated/app' })
    await runtime.getServerUrl()

    // An unreadable config must not silently disable working integrations;
    // the sidecar still refuses uncredentialed adapters on its own.
    expect(sidecarMocks.adapterChildren).toHaveLength(ADAPTER_COUNT)
  })

  it('restarts after the active healthy server exits and ignores its late exit', async () => {
    const runtime = createRuntime({
      appRoot: '/isolated/app',
    })

    const firstUrl = await runtime.getServerUrl()
    const firstChild = sidecarMocks.serverChildren[0]!
    const firstAdapters = [...sidecarMocks.adapterChildren]
    expect(firstAdapters).toHaveLength(ADAPTER_COUNT)
    firstChild.emit('exit', 7, null)

    const [secondUrl, coalescedUrl] = await Promise.all([
      runtime.getServerUrl(),
      runtime.getServerUrl(),
    ])
    const secondChild = sidecarMocks.serverChildren[1]!
    firstChild.emit('exit', 9, 'SIGTERM')

    expect(firstUrl).toBe('http://127.0.0.1:49321')
    expect(secondUrl).toBe('http://127.0.0.1:49322')
    expect(coalescedUrl).toBe(secondUrl)
    expect(sidecarMocks.serverChildren).toHaveLength(2)
    expect(sidecarMocks.adapterChildren).toHaveLength(ADAPTER_COUNT * 2)
    for (const adapter of firstAdapters) expect(adapter.kill).toHaveBeenCalledTimes(1)
    for (const adapter of sidecarMocks.adapterChildren.slice(ADAPTER_COUNT)) {
      expect(adapter.kill).not.toHaveBeenCalled()
    }
    expect(await runtime.getServerUrl()).toBe(secondUrl)
    expect(secondChild).toBeDefined()
  })

  it('passes the isolated Electron host diagnostics file to the server sidecar', async () => {
    const runtime = createRuntime({
      diagnosticsFile: '/isolated/user-data/diagnostics/electron-host.log',
    })

    await runtime.startServer()

    expect(sidecarMocks.serverPlans[0]!.env.CC_HAHA_ELECTRON_DIAGNOSTICS_FILE)
      .toBe('/isolated/user-data/diagnostics/electron-host.log')
    expect(sidecarMocks.serverPlans[0]!.env.CLAUDE_CONFIG_DIR).toBe(isolatedConfigDir)
    expect(sidecarMocks.serverPlans[0]!.env.CLAUDE_CONFIG_DIR)
      .not.toBe(path.join(homedir(), '.claude'))
  })

  it('keeps the pet capability independent and exposes it only to the server sidecar', async () => {
    const runtime = createRuntime()

    await runtime.startServer()

    const localToken = runtime.getLocalAccessToken()
    const petToken = runtime.getPetAccessToken()
    expect(localToken.length).toBeGreaterThanOrEqual(32)
    expect(petToken.length).toBeGreaterThanOrEqual(32)
    expect(petToken).not.toBe(localToken)
    expect(sidecarMocks.serverPlans[0]!.env.CC_HAHA_LOCAL_ACCESS_TOKEN).toBe(localToken)
    expect(sidecarMocks.serverPlans[0]!.env.CC_HAHA_PET_ACCESS_TOKEN).toBe(petToken)
    for (const adapter of sidecarMocks.spawnSidecar.mock.calls
      .map(([plan]) => plan)
      .filter(plan => plan.args[0] === 'adapters')) {
      expect(adapter.env.CC_HAHA_LOCAL_ACCESS_TOKEN).toBe(localToken)
      expect(adapter.env.CC_HAHA_PET_ACCESS_TOKEN).toBeUndefined()
    }
  })

  it('gives only the server a separate per-launch token for the direct-connection endpoint', async () => {
    const runtime = createRuntime()

    await runtime.startServer()

    const endpointToken = runtime.getP2PEndpointToken()
    expect(endpointToken.length).toBeGreaterThanOrEqual(32)
    expect(endpointToken).not.toBe(runtime.getLocalAccessToken())
    expect(endpointToken).not.toBe(runtime.getPetAccessToken())
    expect(sidecarMocks.serverPlans[0]!.env.CC_HAHA_P2P_ENDPOINT_TOKEN).toBe(endpointToken)
    const adapters = sidecarMocks.spawnSidecar.mock.calls.map(([plan]) => plan).filter(plan => plan.args[0] === 'adapters')
    for (const adapter of adapters) expect(adapter.env.CC_HAHA_P2P_ENDPOINT_TOKEN).toBeUndefined()
    expect(createRuntime().getP2PEndpointToken()).not.toBe(endpointToken)
  })

  it('gives the server only the dynamic bridge URL while adapters explicitly inherit it', async () => {
    const bridge = {
      start: vi.fn(async () => 'http://127.0.0.1:49123'),
      stop: vi.fn(async () => undefined),
    }
    const runtime = createRuntime({
      env: {
        HTTP_PROXY: 'http://stale.example:8080',
        HTTPS_PROXY: 'http://stale.example:8080',
        ALL_PROXY: 'socks5://stale.example:1080',
        all_proxy: 'socks5://stale.example:1080',
      },
      resolveSystemProxy: async () => 'DIRECT',
      proxyBridge: bridge,
    })

    await runtime.startServer()

    const serverEnv = sidecarMocks.serverPlans[0]!.env
    expect(serverEnv.CC_HAHA_SYSTEM_PROXY_URL).toBe('http://127.0.0.1:49123')
    expect(serverEnv.HTTP_PROXY).toBeUndefined()
    expect(serverEnv.HTTPS_PROXY).toBeUndefined()
    expect(serverEnv.ALL_PROXY).toBeUndefined()
    expect(serverEnv.all_proxy).toBeUndefined()
    const adapterPlans = sidecarMocks.spawnSidecar.mock.calls
      .map(([plan]) => plan)
      .filter(plan => plan.args[0] === 'adapters')
    expect(adapterPlans).toHaveLength(ADAPTER_COUNT)
    for (const plan of adapterPlans) {
      expect(plan.env.HTTP_PROXY).toBe('http://127.0.0.1:49123')
      expect(plan.env.HTTPS_PROXY).toBe('http://127.0.0.1:49123')
      expect(plan.env.ALL_PROXY).toBe('http://127.0.0.1:49123')
      expect(plan.env.all_proxy).toBe('http://127.0.0.1:49123')
    }

    runtime.stopAll()
    expect(bridge.stop).toHaveBeenCalledTimes(1)
  })

  it('does not spawn a server when stopAll races with proxy bridge startup', async () => {
    let releaseBridge!: (url: string) => void
    const bridge = {
      start: vi.fn(() => new Promise<string>(resolve => { releaseBridge = resolve })),
      stop: vi.fn(async () => undefined),
    }
    const runtime = createRuntime({
      resolveSystemProxy: async () => 'DIRECT',
      proxyBridge: bridge,
    })

    const starting = runtime.startServer()
    for (let attempt = 0; attempt < 10 && bridge.start.mock.calls.length === 0; attempt++) {
      await Promise.resolve()
    }
    expect(bridge.start).toHaveBeenCalledTimes(1)
    runtime.stopAll()
    releaseBridge('http://127.0.0.1:49123')

    await expect(starting).rejects.toThrow('server startup stopped')
    expect(sidecarMocks.spawnSidecar).not.toHaveBeenCalled()
    expect(bridge.stop).toHaveBeenCalledTimes(1)
  })

  it('waits for real server shutdown cleanup before the first restart attempt', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'cc-haha-electron-restart-'))
    const activeTurn = path.join(root, 'active-turn')
    const children: ChildProcess[] = []
    const readyFiles: string[] = []
    let serverStarts = 0
    const fixture = String.raw`
      const fs = require('node:fs')
      const activeTurn = process.argv[1]
      const readyFile = process.argv[2]
      let owned = false
      process.stdin.on('data', () => {
        setTimeout(() => {
          if (owned) fs.rmSync(activeTurn, { force: true })
          process.exit(0)
        }, 150)
      })
      try {
        const fd = fs.openSync(activeTurn, 'wx')
        fs.closeSync(fd)
        owned = true
        fs.writeFileSync(readyFile, 'ready')
      } catch {
        process.exit(17)
      }
      setInterval(() => {}, 1_000)
    `

    const runtime = new ElectronServerRuntime({
      desktopRoot: '/isolated/desktop',
      env: { CLAUDE_CONFIG_DIR: root },
      deps: {
        appendHostDiagnostic: () => undefined,
        // Use an inherited pipe: Windows does not deliver POSIX SIGTERM.
        killSidecar: child => {
          if (children.includes(child)) child.stdin!.write('stop\n')
          else child.kill()
        },
        preferredServerPorts: () => [],
        reserveServerPort: async () => 49321 + serverStarts,
        spawnSidecar: plan => {
          if (plan.args[0] !== 'server') {
            const child = new FakeSidecarChild()
            child.kill.mockImplementation(() => { child.exitCode = 0; child.emit('exit', 0, null) })
            return child as unknown as SidecarChild
          }
          const readyFile = path.join(root, `ready-${++serverStarts}`)
          readyFiles.push(readyFile)
          const child = spawn(process.execPath, ['-e', fixture, activeTurn, readyFile], {
            stdio: ['pipe', 'pipe', 'pipe'],
          })
          children.push(child)
          return child as SidecarChild
        },
        waitForServer: async () => {
          const readyFile = readyFiles.at(-1)!
          for (let attempt = 0; attempt < 100 && !existsSync(readyFile); attempt++) {
            await new Promise(resolve => setTimeout(resolve, 10))
          }
          if (!existsSync(readyFile)) throw new Error('fixture server did not become ready')
        },
        writeLastServerPort: () => undefined,
      },
    })

    try {
      await runtime.startServer()
      expect(existsSync(activeTurn)).toBe(true)

      await runtime.stopAllAndWait(2_000)

      expect(existsSync(activeTurn)).toBe(false)
      await runtime.startServer()
      expect(serverStarts).toBe(2)
      expect(children[1]!.exitCode).toBeNull()
    } finally {
      await runtime.stopAllAndWait(2_000).catch(() => undefined)
      for (const child of children) {
        if (child.exitCode === null) child.kill('SIGKILL')
      }
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('passes a sanitized bridge startup failure to the server without silently using direct mode', async () => {
    const bridge = {
      start: vi.fn(async () => {
        throw new Error('failed via https://user:password@proxy.example/path with sk-secret12345678')
      }),
      stop: vi.fn(async () => undefined),
    }
    const runtime = createRuntime({
      env: {
        HTTP_PROXY: 'http://stale.example:8080',
        HTTPS_PROXY: 'http://stale.example:8080',
        ALL_PROXY: 'socks5://stale.example:1080',
      },
      resolveSystemProxy: async () => 'DIRECT',
      proxyBridge: bridge,
    })

    await runtime.startServer()

    const serverEnv = sidecarMocks.serverPlans[0]!.env
    expect(serverEnv.HTTP_PROXY).toBeUndefined()
    expect(serverEnv.HTTPS_PROXY).toBeUndefined()
    expect(serverEnv.ALL_PROXY).toBeUndefined()
    expect(serverEnv.CC_HAHA_SYSTEM_PROXY_URL).toBeUndefined()
    expect(serverEnv[SYSTEM_PROXY_ERROR_ENV]).toContain('System proxy bridge unavailable: failed via')
    expect(serverEnv[SYSTEM_PROXY_ERROR_ENV]).not.toContain('password')
    expect(serverEnv[SYSTEM_PROXY_ERROR_ENV]).not.toContain('sk-secret')
    expect(sidecarMocks.serverChildren).toHaveLength(1)
  })

  it('persists a server startup failure through the sanitized host-log boundary', async () => {
    sidecarMocks.spawnError = new Error('spawn failed')
    const runtime = createRuntime({
      diagnosticsFile: '/isolated/user-data/diagnostics/electron-host.log',
    })

    await expect(runtime.startServer()).rejects.toThrow('spawn failed')

    expect(sidecarMocks.appendHostDiagnostic).toHaveBeenCalledWith(
      '/isolated/user-data/diagnostics/electron-host.log',
      expect.stringContaining('[startup-error] spawn failed'),
    )
  })

  it('rejects an in-flight start when the child exits before health publication', async () => {
    sidecarMocks.waitForServerImpl = () => new Promise(() => undefined)
    const runtime = createRuntime()

    const starting = runtime.startServer()
    await waitForServerChildren(1)
    sidecarMocks.serverChildren[0]!.emit('exit', 17, null)

    await expect(starting).rejects.toThrow('code=17, signal=null')
    sidecarMocks.waitForServerImpl = () => Promise.resolve()
    await expect(runtime.getServerUrl()).resolves.toBe('http://127.0.0.1:49322')
    expect(sidecarMocks.serverChildren).toHaveLength(2)
  })

  it('keeps the attempted server child alive when the health wait rejects', async () => {
    sidecarMocks.waitForServerImpl = () => Promise.reject(new Error('health wait timed out'))
    const runtime = createRuntime()

    await expect(runtime.startServer()).rejects.toThrow('health wait timed out')

    // A slow sidecar is usually a local index rebuild that keeps making
    // progress. Killing it restarts that work from zero on the next attempt, so
    // the timeout must leave the process owned and probeable (#1746).
    expect(sidecarMocks.serverChildren).toHaveLength(1)
    expect(sidecarMocks.serverChildren[0]!.kill).not.toHaveBeenCalled()
    expect(sidecarMocks.adapterChildren).toHaveLength(0)
  })

  it('retries the retained child instead of spawning a second one', async () => {
    sidecarMocks.waitForServerImpl = () => Promise.reject(new Error('health wait timed out'))
    const runtime = createRuntime()
    await expect(runtime.startServer()).rejects.toThrow('health wait timed out')

    sidecarMocks.waitForServerImpl = () => Promise.resolve()
    await expect(runtime.getServerUrl()).resolves.toBe('http://127.0.0.1:49321')

    expect(sidecarMocks.serverChildren).toHaveLength(1)
    expect(sidecarMocks.serverChildren[0]!.kill).not.toHaveBeenCalled()
  })

  it('replaces a retained child that exits on its own at the next retry', async () => {
    sidecarMocks.waitForServerImpl = () => Promise.reject(new Error('health wait timed out'))
    const runtime = createRuntime()
    await expect(runtime.startServer()).rejects.toThrow('health wait timed out')
    const retained = sidecarMocks.serverChildren[0]!

    // The retained process dies between attempts; probing it again would only
    // replay its exit, so the next retry must start a fresh sidecar.
    retained.exitCode = 9
    retained.emit('exit', 9, null)
    sidecarMocks.waitForServerImpl = () => Promise.resolve()

    await expect(runtime.getServerUrl()).resolves.toBe('http://127.0.0.1:49322')
    expect(sidecarMocks.serverChildren).toHaveLength(2)
    expect(retained.kill).not.toHaveBeenCalled()
  })

  it('does not kill a retained child that already exited when the app stops', async () => {
    sidecarMocks.waitForServerImpl = () => Promise.reject(new Error('health wait timed out'))
    const runtime = createRuntime()
    await expect(runtime.startServer()).rejects.toThrow('health wait timed out')
    const retained = sidecarMocks.serverChildren[0]!

    // Nobody is probing when it exits. On Windows a later kill is
    // `taskkill /F /T /PID`, which could hit a process that reused the PID.
    retained.exitCode = 9
    retained.emit('exit', 9, null)
    runtime.stopAll(true)

    expect(retained.kill).not.toHaveBeenCalled()
  })

  it('kills a retained startup child on stopAll', async () => {
    sidecarMocks.waitForServerImpl = () => Promise.reject(new Error('health wait timed out'))
    const runtime = createRuntime()
    await expect(runtime.startServer()).rejects.toThrow('health wait timed out')

    runtime.stopAll(true)

    expect(sidecarMocks.serverChildren).toHaveLength(1)
    expect(sidecarMocks.serverChildren[0]!.kill).toHaveBeenCalledTimes(1)
    await expect(runtime.getServerUrl()).rejects.toThrow('health wait timed out')
  })

  it('kills an unpublished server exactly once when stopAll runs during health wait', async () => {
    let releaseHealth!: () => void
    sidecarMocks.waitForServerImpl = () => new Promise<void>(resolve => {
      releaseHealth = resolve
    })
    const runtime = createRuntime()

    const starting = runtime.startServer()
    await waitForServerChildren(1)
    runtime.stopAll(true)

    expect(sidecarMocks.serverChildren[0]!.kill).toHaveBeenCalledTimes(1)
    await expect(starting).rejects.toThrow('stopped')
    releaseHealth()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(sidecarMocks.serverChildren).toHaveLength(1)
    expect(sidecarMocks.adapterChildren).toHaveLength(0)
    expect(sidecarMocks.serverChildren[0]!.kill).toHaveBeenCalledTimes(1)
  })

  it('stops active adapters and waits for the replacement server to become healthy', async () => {
    const runtime = createRuntime()
    await runtime.startServer()
    const activeAdapters = [...sidecarMocks.adapterChildren]
    let releaseReplacementHealth!: () => void
    sidecarMocks.waitForServerImpl = () => new Promise<void>(resolve => {
      releaseReplacementHealth = resolve
    })

    sidecarMocks.serverChildren[0]!.emit('exit', 19, null)
    await waitForServerChildren(2)

    for (const adapter of activeAdapters) {
      expect(adapter.kill).toHaveBeenCalledTimes(1)
    }
    let recoveredUrl: string | null = null
    const recovery = runtime.getServerUrl().then((url) => {
      recoveredUrl = url
    })
    await Promise.resolve()
    expect(recoveredUrl).toBeNull()

    releaseReplacementHealth()
    await recovery
    expect(recoveredUrl).toBe('http://127.0.0.1:49322')
    expect(sidecarMocks.adapterChildren).toHaveLength(ADAPTER_COUNT * 2)
  })

  it('keeps demand recovery available after an immediate restart fails transiently', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const runtime = createRuntime()
    await runtime.startServer()
    let replacementAttempts = 0
    sidecarMocks.waitForServerImpl = () => {
      replacementAttempts += 1
      return replacementAttempts === 1
        ? Promise.reject(new Error('port release race'))
        : Promise.resolve()
    }

    sidecarMocks.serverChildren[0]!.emit('exit', 24, null)
    await waitForServerChildren(2)
    await waitForCondition(() => replacementAttempts >= 1)
    // Let the rejected immediate restart settle before asking for the URL.
    await new Promise(resolve => setTimeout(resolve, 0))

    // The transient failure no longer discards the replacement process, so the
    // recovery request re-probes it instead of spawning a third child (#1746).
    await expect(runtime.getServerUrl()).resolves.toBe('http://127.0.0.1:49322')
    expect(sidecarMocks.serverChildren).toHaveLength(2)
    expect(sidecarMocks.serverChildren[1]!.kill).not.toHaveBeenCalled()
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining('failed to restart server sidecar after exit'),
    )
  })

  it('opens a circuit after three consecutive automatic restarts', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    let now = 0
    const restartDelays: number[] = []
    const runtime = createRuntime({
      now: () => now,
      sleep: async (delayMs) => {
        restartDelays.push(delayMs)
        now += delayMs
      },
    })
    await runtime.startServer()

    for (let crash = 0; crash < 3; crash++) {
      sidecarMocks.serverChildren[crash]!.emit('exit', 30 + crash, null)
      await waitForServerChildren(crash + 2)
    }
    sidecarMocks.serverChildren[3]!.emit('exit', 33, null)
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(sidecarMocks.serverChildren).toHaveLength(4)
    await expect(runtime.getServerUrl()).rejects.toThrow('automatic restart paused')
    expect(restartDelays).toEqual([250, 1_000])
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining('automatic restart paused after 3 consecutive crashes'),
    )

    now += 60_000
    await expect(runtime.getServerUrl()).resolves.toBe('http://127.0.0.1:49325')
    expect(sidecarMocks.serverChildren).toHaveLength(5)
  })

  it('resets the automatic restart budget after a stable server window', async () => {
    let now = 0
    const restartDelays: number[] = []
    const runtime = createRuntime({
      now: () => now,
      sleep: async (delayMs) => {
        restartDelays.push(delayMs)
      },
    })
    await runtime.startServer()

    sidecarMocks.serverChildren[0]!.emit('exit', 40, null)
    await waitForServerChildren(2)
    now = 60_000
    sidecarMocks.serverChildren[1]!.emit('exit', 41, null)
    await waitForServerChildren(3)

    expect(restartDelays).toEqual([])
  })

  it('cancels a delayed automatic restart when the runtime stops', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let releaseBackoff!: () => void
    const sleep = vi.fn(() => new Promise<void>(resolve => {
      releaseBackoff = resolve
    }))
    const runtime = createRuntime({ now: () => 0, sleep })
    await runtime.startServer()

    sidecarMocks.serverChildren[0]!.emit('exit', 42, null)
    await waitForServerChildren(2)
    sidecarMocks.serverChildren[1]!.emit('exit', 43, null)
    await waitForMockCalls(sleep, 1)
    runtime.stopAll()
    releaseBackoff()
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(sidecarMocks.serverChildren).toHaveLength(2)
  })

  it('stops active adapters immediately when the server emits a process error', async () => {
    const runtime = createRuntime()
    await runtime.startServer()
    const activeAdapters = [...sidecarMocks.adapterChildren]

    sidecarMocks.serverChildren[0]!.emit('error', new Error('active server failed'))
    await waitForServerChildren(2)

    for (const adapter of activeAdapters) {
      expect(adapter.kill).toHaveBeenCalledTimes(1)
    }
  })

  it('does not let a stale server exit stop replacement adapters', async () => {
    const runtime = createRuntime()
    await runtime.startServer()
    const firstServer = sidecarMocks.serverChildren[0]!
    firstServer.emit('exit', 20, null)
    await runtime.getServerUrl()
    const replacementAdapters = sidecarMocks.adapterChildren.slice(ADAPTER_COUNT)

    firstServer.emit('exit', 21, 'SIGTERM')

    expect(replacementAdapters).toHaveLength(ADAPTER_COUNT)
    for (const adapter of replacementAdapters) {
      expect(adapter.kill).not.toHaveBeenCalled()
    }
  })

  it('stops the current adapter generation after an explicit adapter restart', async () => {
    const runtime = createRuntime()
    await runtime.startServer()
    const firstAdapters = [...sidecarMocks.adapterChildren]
    for (const child of firstAdapters) child.kill.mockImplementation(() => { child.exitCode = 0; child.emit('exit', 0, null) })

    await runtime.restartAdaptersSidecars()
    const restartedAdapters = sidecarMocks.adapterChildren.slice(ADAPTER_COUNT)
    sidecarMocks.serverChildren[0]!.emit('exit', 22, null)
    await waitForServerChildren(2)

    for (const adapter of firstAdapters) {
      expect(adapter.kill).toHaveBeenCalledTimes(1)
    }
    for (const adapter of restartedAdapters) {
      expect(adapter.kill).toHaveBeenCalledTimes(1)
    }
  })

  it('coalesces overlapping manual adapter restarts into one live generation', async () => {
    const runtime = createRuntime()
    await runtime.startServer()
    const originalAdapters = [...sidecarMocks.adapterChildren]

    const firstRestart = runtime.restartAdaptersSidecars()
    const secondRestart = runtime.restartAdaptersSidecars()

    expect(secondRestart).toBe(firstRestart)
    await waitForMockCalls(originalAdapters[0]!.kill, 1)
    expect(sidecarMocks.adapterChildren).toHaveLength(ADAPTER_COUNT)
    for (const child of originalAdapters.slice(0, -1)) { child.exitCode = 0; child.emit('exit', 0, null) }
    await Promise.resolve()
    expect(sidecarMocks.adapterChildren).toHaveLength(ADAPTER_COUNT)
    originalAdapters.at(-1)!.exitCode = 0
    originalAdapters.at(-1)!.emit('exit', 0, null)
    await Promise.all([firstRestart, secondRestart])
    expect(sidecarMocks.adapterChildren).toHaveLength(ADAPTER_COUNT * 2)
    for (const adapter of originalAdapters) {
      expect(adapter.kill).toHaveBeenCalledTimes(1)
    }
    for (const adapter of sidecarMocks.adapterChildren.slice(ADAPTER_COUNT)) {
      expect(adapter.kill).not.toHaveBeenCalled()
    }
  })

  it('cancels a manual adapter restart when its server exits after the first spawn', async () => {
    const runtime = createRuntime()
    await runtime.startServer()
    const firstServer = sidecarMocks.serverChildren[0]!
    const originalAdapters = [...sidecarMocks.adapterChildren]
    for (const child of originalAdapters) child.kill.mockImplementation(() => { child.exitCode = 0; child.emit('exit', 0, null) })
    sidecarMocks.onAdapterSpawn = () => {
      sidecarMocks.onAdapterSpawn = null
      firstServer.emit('exit', 23, null)
    }

    await runtime.restartAdaptersSidecars()

    expect(sidecarMocks.adapterChildren).toHaveLength(ADAPTER_COUNT + 1)
    for (const adapter of originalAdapters) {
      expect(adapter.kill).toHaveBeenCalledTimes(1)
    }
    expect(sidecarMocks.adapterChildren[ADAPTER_COUNT]!.kill).toHaveBeenCalledTimes(1)

    await expect(runtime.getServerUrl()).resolves.toBe('http://127.0.0.1:49322')
    expect(sidecarMocks.serverChildren).toHaveLength(2)
    expect(sidecarMocks.adapterChildren).toHaveLength(ADAPTER_COUNT * 2 + 1)
    for (const adapter of sidecarMocks.adapterChildren.slice(ADAPTER_COUNT + 1)) {
      expect(adapter.kill).not.toHaveBeenCalled()
    }
  })

  it('rejects when the published child exits during adapter startup', async () => {
    const runtime = createRuntime()
    sidecarMocks.onAdapterSpawn = () => {
      sidecarMocks.onAdapterSpawn = null
      sidecarMocks.serverChildren[0]!.emit('exit', 18, 'SIGTERM')
    }

    await expect(runtime.startServer()).rejects.toThrow('code=18, signal=SIGTERM')

    expect(sidecarMocks.adapterChildren).toHaveLength(1)
    expect(sidecarMocks.adapterChildren[0]!.kill).toHaveBeenCalledTimes(1)

    await expect(runtime.getServerUrl()).resolves.toBe('http://127.0.0.1:49322')
    expect(sidecarMocks.serverChildren).toHaveLength(2)
    expect(sidecarMocks.adapterChildren).toHaveLength(ADAPTER_COUNT + 1)
    for (const adapter of sidecarMocks.adapterChildren.slice(1)) {
      expect(adapter.kill).not.toHaveBeenCalled()
    }
  })

  it('handles an asynchronous child process error without crashing Electron', async () => {
    sidecarMocks.waitForServerImpl = () => new Promise(() => undefined)
    const runtime = createRuntime({
      diagnosticsFile: '/isolated/user-data/diagnostics/electron-host.log',
    })

    const starting = runtime.startServer()
    await waitForServerChildren(1)
    expect(() => sidecarMocks.serverChildren[0]!.emit(
      'error',
      new Error('spawn error OPENAI_API_KEY=unsafe-value'),
    )).not.toThrow()

    const rejection = await starting.then(
      () => null,
      error => error as Error,
    )
    expect(rejection?.message).toContain('spawn error')
    expect(rejection?.message).not.toContain('unsafe-value')
    expect(sidecarMocks.appendHostDiagnostic).toHaveBeenCalledWith(
      '/isolated/user-data/diagnostics/electron-host.log',
      expect.stringContaining('[process-error] sidecar process error: spawn error'),
    )
  })

  it('persists the system proxy resolver failure behind a Cloudflare CONNECT 502', async () => {
    const runtime = createRuntime({ diagnosticsFile: '/isolated/diagnostics/electron-host.log',
      resolveSystemProxy: async () => { throw Object.assign(new Error('PAC resolver failed token=fixture-private-pac'), { code: 'EAI_AGAIN' }) },
    })
    try {
      await runtime.startServer()
      const bridge = new URL(sidecarMocks.serverPlans.at(-1)!.env.CC_HAHA_SYSTEM_PROXY_URL!)
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const request = http.request({ hostname: bridge.hostname, port: Number(bridge.port), method: 'CONNECT', path: 'region1.v2.argotunnel.com:7844' })
        request.once('connect', (response, socket) => { socket.destroy(); resolve(response.statusCode) })
        request.once('error', reject)
        request.end()
      })
      expect(status).toBe(502)
      const logs = sidecarMocks.appendHostDiagnostic.mock.calls.map(call => String(call[1])).join('\n')
      expect(logs).toContain('system_proxy_resolution')
      expect(logs).toContain('PAC resolver failed')
      expect(logs).toContain('EAI_AGAIN')
      expect(logs).not.toContain('fixture-private-pac')
    } finally { runtime.stopAll() }
  })

  it('passes CC_HAHA_BROWSER_BRIDGE_URL and CC_HAHA_BROWSER_BRIDGE_TOKEN only to the server sidecar and never to adapters', async () => {
    const runtime = createRuntime({
      env: {
        CC_HAHA_BROWSER_BRIDGE_URL: 'http://127.0.0.1:9999',
        CC_HAHA_BROWSER_BRIDGE_TOKEN: 'leaked-parent-env-token',
      },
      resolveBrowserBridgeUrl: async () => 'http://127.0.0.1:54321',
    })
    try {
      await runtime.startServer()
      const bridgeToken = runtime.getBrowserBridgeToken()
      expect(bridgeToken.length).toBeGreaterThanOrEqual(40)
      expect(bridgeToken).not.toBe(runtime.getLocalAccessToken())
      expect(bridgeToken).not.toBe(runtime.getPetAccessToken())
      expect(bridgeToken).not.toBe(runtime.getP2PEndpointToken())

      const serverPlan = sidecarMocks.serverPlans.at(-1)!
      expect(serverPlan.env.CC_HAHA_BROWSER_BRIDGE_URL).toBe('http://127.0.0.1:54321')
      expect(serverPlan.env.CC_HAHA_BROWSER_BRIDGE_TOKEN).toBe(bridgeToken)

      const adapterPlans = sidecarMocks.spawnSidecar.mock.calls
        .map(call => call[0] as SidecarPlan)
        .filter(plan => plan.args[0] !== 'server')
      expect(adapterPlans).toHaveLength(ADAPTER_COUNT)
      for (const adapterPlan of adapterPlans) {
        expect(adapterPlan.env.CC_HAHA_BROWSER_BRIDGE_URL).toBeUndefined()
        expect(adapterPlan.env.CC_HAHA_BROWSER_BRIDGE_TOKEN).toBeUndefined()
      }
    } finally {
      runtime.stopAll()
    }
  })
})
