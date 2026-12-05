import { afterEach, describe, expect, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import {
  ChromeConnectionManager,
  saveBrowserUseConfig,
  type CdpEventListener,
  type CdpTransport,
} from '../../services/browserUse/index.js'
import { BrowserUseService, type RemoteBrowserLiveEvent } from '../services/browserUseService.js'

class MockCdpTransport implements CdpTransport {
  readonly kind = 'chrome' as const
  connected = true
  readonly sent: Array<{ method: string; params?: Record<string, unknown>; sessionId?: string }> = []
  private readonly listeners = new Set<CdpEventListener>()

  async send<T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
    options?: { sessionId?: string },
  ): Promise<T> {
    this.sent.push({ method, params, sessionId: options?.sessionId })
    if (method === 'Browser.getVersion') {
      return { product: 'HeadlessChrome/136.0' } as T
    }
    if (method === 'Target.getTargets') {
      return {
        targetInfos: [
          { targetId: 'target-1', type: 'page', title: 'Login Page', url: 'https://example.com/login', attached: false },
        ],
      } as T
    }
    if (method === 'Target.attachToTarget') {
      return { sessionId: 'cdp-sess-1' } as T
    }
    if (method === 'Page.captureScreenshot') {
      return { data: 'aW5pdGlhbC1mcmFtZQ==' } as T
    }
    if (method === 'Page.getLayoutMetrics') {
      return { cssLayoutViewport: { clientWidth: 800, clientHeight: 600 } } as T
    }
    if (method === 'Page.navigate') {
      return { frameId: 'frame-1' } as T
    }
    return {} as T
  }

  onEvent(listener: CdpEventListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  emit(method: string, params: Record<string, unknown>, sessionId?: string): void {
    for (const listener of this.listeners) {
      listener(method, params, sessionId)
    }
  }

  isConnected(): boolean {
    return this.connected
  }

  async close(): Promise<void> {
    this.connected = false
  }
}

describe('remote Browser Use: auto-headless, sidecar CDP, takeover REST, and CDP Live View', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  test('auto-enables --headless=new and container flags on headless Linux and includes stderr tail on early exit', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-haha-bu-headless-'))
    tempDirs.push(tmp)

    const spawnedCalls: Array<{ cmd: string; args: string[] }> = []
    const manager = new ChromeConnectionManager({
      platform: 'linux',
      env: {
        HOME: tmp,
        CLAUDE_CONFIG_DIR: path.join(tmp, '.claude'),
        CC_HAHA_CHROME_NO_SANDBOX: '1',
      },
      fs: {
        existsSync: (p: string) => p === '/usr/bin/chromium' || p === '/.dockerenv',
        readFileSync: () => '',
        mkdirSync: () => undefined,
        unlinkSync: () => undefined,
      },
      spawnFn: (cmd: string, args: string[]) => {
        spawnedCalls.push({ cmd, args })
        const child = new EventEmitter() as ChildProcess
        const stderr = new EventEmitter()
        ;(child as unknown as { stderr: EventEmitter }).stderr = stderr
        setTimeout(() => {
          stderr.emit('data', Buffer.from('FATAL: missing shared lib xyz'))
          child.emit('exit', 1, null)
        }, 10)
        return child
      },
    })

    const state = await manager.launchManagedChrome()
    expect(spawnedCalls).toHaveLength(1)
    expect(spawnedCalls[0]?.args).toContain('--headless=new')
    expect(spawnedCalls[0]?.args).toContain('--disable-dev-shm-usage')
    expect(spawnedCalls[0]?.args).toContain('--no-sandbox')
    expect(state.mode).toBe('error')
    expect(state.error).toContain('FATAL: missing shared lib xyz')
  })

  test('connects to a sidecar CDP endpoint, streams Page.startScreencast frames, forwards inputs, and stops on last detach', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-haha-bu-live-'))
    tempDirs.push(tmp)

    const mockTransport = new MockCdpTransport()
    let connectedWsUrl = ''
    const manager = new ChromeConnectionManager({
      platform: 'linux',
      env: { HOME: tmp, CLAUDE_CONFIG_DIR: path.join(tmp, '.claude') },
      fs: {
        existsSync: () => false,
        readFileSync: () => '',
        mkdirSync: () => undefined,
        unlinkSync: () => undefined,
      },
      transportFactory: async (wsUrl: string) => {
        connectedWsUrl = wsUrl
        return mockTransport
      },
    })

    const chromeState = await manager.connectRemoteCdp('http://cc-haha-browser:9222', {
      lookupFn: async () => ({ address: '172.18.0.9', family: 4 }),
      fetchFn: (async () =>
        new Response(
          JSON.stringify({ webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/abc-123' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as unknown as typeof fetch,
    })
    expect(chromeState.mode).toBe('managed')
    expect(connectedWsUrl).toBe('ws://172.18.0.9:9222/devtools/browser/abc-123')

    const stoppedSessions: string[] = []
    const service = new BrowserUseService({
      env: { HOME: tmp, CLAUDE_CONFIG_DIR: path.join(tmp, '.claude') },
      bridgeClient: null,
      chromeManager: manager,
      broadcastToSession: () => true,
      stopSession: (sid) => stoppedSessions.push(sid),
    })

    service.updateConfig({ enabled: true, preferredTarget: 'chrome' })
    // Open/discover the mock Chrome tab so chromeEngine tracks target-1 -> cdp-sess-1
    await service.executeTabs({ action: 'list', sessionId: 'sess-remote-1', target: 'chrome' })

    const events: RemoteBrowserLiveEvent[] = []
    let congested = false
    const { tabId, detach } = await service.attachLiveView('target-1', (ev) => events.push(ev), {
      isCongested: () => congested,
      minFrameIntervalMs: 0,
      keepaliveIntervalMs: 30,
    })
    expect(tabId).toBe('target-1')
    const startScreencastCmd = mockTransport.sent.find(
      (c) => c.method === 'Page.startScreencast' && c.sessionId === 'cdp-sess-1',
    )
    expect(startScreencastCmd).toBeDefined()
    expect(startScreencastCmd?.params?.everyNthFrame).toBe(2)

    // Initial screenshot uses real viewport metrics (800x600) from Page.getLayoutMetrics
    await new Promise((r) => setTimeout(r, 10))
    const initialShot = events.find((e) => e.type === 'frame' && e.data === 'aW5pdGlhbC1mcmFtZQ==')
    expect(initialShot).toBeDefined()
    if (initialShot && initialShot.type === 'frame') {
      expect(initialShot.width).toBe(800)
      expect(initialShot.height).toBe(600)
    }

    // Backpressure: congested viewer skips frame while CDP frame is still acked
    congested = true
    mockTransport.emit(
      'Page.screencastFrame',
      { data: 'ZHJvcHBlZC1mcmFtZQ==', sessionId: 41, metadata: { deviceWidth: 800, deviceHeight: 600 } },
      'cdp-sess-1',
    )
    expect(mockTransport.sent.some((c) => c.method === 'Page.screencastFrameAck' && c.params?.sessionId === 41)).toBe(true)
    expect(events.some((e) => e.type === 'frame' && e.data === 'ZHJvcHBlZC1mcmFtZQ==')).toBe(false)
    congested = false

    // Keepalive emits periodic status frames on static pages
    const statusCountBefore = events.filter((e) => e.type === 'status').length
    await new Promise((r) => setTimeout(r, 45))
    expect(events.filter((e) => e.type === 'status').length).toBeGreaterThan(statusCountBefore)

    // Simulate incoming CDP screencast frame
    mockTransport.emit(
      'Page.screencastFrame',
      {
        data: 'bGl2ZS1qcGVnLWZyYW1l',
        sessionId: 42,
        metadata: { deviceWidth: 1280, deviceHeight: 720 },
      },
      'cdp-sess-1',
    )
    expect(
      mockTransport.sent.some(
        (c) => c.method === 'Page.screencastFrameAck' && c.params?.sessionId === 42,
      ),
    ).toBe(true)
    expect(events.some((e) => e.type === 'frame' && e.data === 'bGl2ZS1qcGVnLWZyYW1l')).toBe(true)

    // Forward mouse, text (IME), and navigate events
    await service.dispatchLiveInput('target-1', { type: 'mouse', eventType: 'mousePressed', x: 100.4, y: 200.6 })
    await service.dispatchLiveInput('target-1', { type: 'text', text: '你好' })
    await service.dispatchLiveInput('target-1', { type: 'navigate', url: 'https://example.com/dashboard' })

    expect(mockTransport.sent.some((c) => c.method === 'Input.dispatchMouseEvent' && c.params?.x === 100 && c.params?.y === 201)).toBe(true)
    expect(mockTransport.sent.some((c) => c.method === 'Input.insertText' && c.params?.text === '你好')).toBe(true)
    expect(mockTransport.sent.some((c) => c.method === 'Page.navigate' && c.params?.url === 'https://example.com/dashboard')).toBe(true)
    // Navigate updates live stream status URL immediately so URL bar does not snap back
    expect(events.some((e) => e.type === 'status' && e.url === 'https://example.com/dashboard')).toBe(true)

    // UI REST takeover works on Chrome tabs and pushes takeover status to live viewers on static pages
    const takeoverRes = await service.requestTakeoverFromUi({
      tabId: 'target-1',
      sessionId: 'sess-remote-1',
      reason: 'Need to enter 2FA',
    })
    expect(takeoverRes.takeover.status).toBe('pending')
    expect(stoppedSessions).toEqual(['sess-remote-1'])
    expect(events.some((e) => e.type === 'status' && e.controlState === 'takeover')).toBe(true)

    // Detaching last viewer immediately sends Page.stopScreencast
    detach()
    expect(mockTransport.sent.some((c) => c.method === 'Page.stopScreencast' && c.sessionId === 'cdp-sess-1')).toBe(true)

    await service.dispose()
  })

  test('prefers Chrome over local Workspace Browser for remote-observed sessions on a GUI Host', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-haha-bu-host-'))
    tempDirs.push(tmp)
    const configDir = path.join(tmp, '.claude')
    saveBrowserUseConfig(
      { enabled: true, preferredTarget: 'auto', autoLaunchManagedChrome: true },
      { env: { CLAUDE_CONFIG_DIR: configDir } },
    )
    const mockTransport = new MockCdpTransport()
    const chromeManager = new ChromeConnectionManager({
      platform: 'darwin',
      env: { CLAUDE_CONFIG_DIR: configDir },
      fs: {
        existsSync: () => false,
        readFileSync: () => '',
        unlinkSync: () => {},
        mkdirSync: () => undefined,
      },
      transportFactory: async () => mockTransport,
    })
    await chromeManager.connectRemoteCdp('http://127.0.0.1:9222', {
      fetchFn: (async () =>
        new Response(
          JSON.stringify({ webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/host-1' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as unknown as typeof fetch,
    })

    const fakeBridge = {
      config: { baseUrl: 'http://127.0.0.1:59999', wsUrl: 'ws://127.0.0.1:59999/ws', token: 'tok', port: 59999 },
      isConnected: () => true,
      rpc: async () => { throw new Error('Should not hit local workspace bridge for remote session') },
      onPushEvent: () => () => {},
      onDisconnect: () => () => {},
      close: async () => {},
    }

    const service = new BrowserUseService({
      env: { CLAUDE_CONFIG_DIR: configDir },
      chromeManager,
      bridgeClient: fakeBridge as never,
      isRemoteSession: (sid) => sid === 'sess-from-laptop',
    })

    const result = await service.executeTabs({
      action: 'list',
      target: 'auto',
      sessionId: 'sess-from-laptop',
    })
    expect(result.target).toBe('chrome')
    await service.dispose()
  })
})
