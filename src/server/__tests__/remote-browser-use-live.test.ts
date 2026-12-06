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

  screenshotData = 'aW5pdGlhbC1mcmFtZQ=='
  targets: Array<{ targetId: string; type: string; title: string; url: string; attached?: boolean }> = [
    { targetId: 'target-1', type: 'page', title: 'Login Page', url: 'https://example.com/login', attached: false },
  ]
  navHistory = {
    currentIndex: 1,
    entries: [
      { id: 10, url: 'https://example.com/home', title: 'Home' },
      { id: 11, url: 'https://example.com/login', title: 'Login Page' },
    ],
  }
  private nextTargetSeq = 2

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
      return { targetInfos: this.targets } as T
    }
    if (method === 'Target.createTarget') {
      let targetId = `target-${this.nextTargetSeq++}`
      while (this.targets.some((t) => t.targetId === targetId)) {
        targetId = `target-${this.nextTargetSeq++}`
      }
      this.targets.push({
        targetId,
        type: 'page',
        title: '',
        url: typeof params?.url === 'string' ? params.url : 'about:blank',
        attached: false,
      })
      return { targetId } as T
    }
    if (method === 'Target.closeTarget') {
      const targetId = String(params?.targetId ?? '')
      this.targets = this.targets.filter((t) => t.targetId !== targetId)
      return { success: true } as T
    }
    if (method === 'Target.attachToTarget') {
      const targetId = String(params?.targetId ?? 'target-1')
      return { sessionId: targetId === 'target-1' ? 'cdp-sess-1' : `cdp-sess-${targetId}` } as T
    }
    if (method === 'Page.captureScreenshot') {
      return { data: this.screenshotData } as T
    }
    if (method === 'Page.getLayoutMetrics') {
      return { cssLayoutViewport: { clientWidth: 800, clientHeight: 600 } } as T
    }
    if (method === 'Page.getNavigationHistory') {
      return this.navHistory as T
    }
    if (method === 'Page.getFrameTree') {
      return {
        frameTree: {
          frame: { id: 'frame-1', loaderId: 'loader-1', url: 'https://example.com/app' },
        },
      } as T
    }
    if (method === 'Runtime.evaluate') {
      return { result: { value: 'Updated Title' } } as T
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
    expect(startScreencastCmd?.params?.everyNthFrame).toBe(1)
    expect(mockTransport.sent.some((c) => c.method === 'Target.activateTarget' && c.params?.targetId === 'target-1')).toBe(true)
    expect(mockTransport.sent.some((c) => c.method === 'Page.bringToFront' && c.sessionId === 'cdp-sess-1')).toBe(true)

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

    // Forward mouse, text (IME), navigate, back, reload, and refresh events
    await service.dispatchLiveInput('target-1', { type: 'mouse', eventType: 'mousePressed', x: 100.4, y: 200.6 })
    await service.dispatchLiveInput('target-1', { type: 'text', text: '你好' })
    await service.dispatchLiveInput('target-1', { type: 'navigate', url: 'https://example.com/dashboard' })
    await service.dispatchLiveInput('target-1', { type: 'back' })
    await service.dispatchLiveInput('target-1', { type: 'reload' })
    await service.dispatchLiveInput('target-1', { type: 'refresh' })

    expect(mockTransport.sent.some((c) => c.method === 'Input.dispatchMouseEvent' && c.params?.x === 100 && c.params?.y === 201)).toBe(true)
    expect(mockTransport.sent.some((c) => c.method === 'Input.insertText' && c.params?.text === '你好')).toBe(true)
    expect(mockTransport.sent.some((c) => c.method === 'Page.navigate' && c.params?.url === 'https://example.com/dashboard')).toBe(true)
    expect(mockTransport.sent.some((c) => c.method === 'Page.navigateToHistoryEntry' && c.params?.entryId === 10)).toBe(true)
    expect(mockTransport.sent.some((c) => c.method === 'Page.reload' && c.sessionId === 'cdp-sess-1')).toBe(true)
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

    // Even if a stale prompt/client explicitly requests workspace on a remote-observed session,
    // route to streamable Chrome instead of an invisible host Electron webview.
    const forcedResult = await service.executeTabs({
      action: 'list',
      target: 'workspace',
      sessionId: 'sess-from-laptop',
    })
    expect(forcedResult.target).toBe('chrome')
    await service.dispose()
  })

  test('delivers trailing settled frame under rate-limit, polls fallback when screencast is silent, and auto-follows active tabs', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-haha-bu-live-robust-'))
    tempDirs.push(tmp)
    const configDir = path.join(tmp, '.claude')
    saveBrowserUseConfig({ enabled: true, preferredTarget: 'chrome' }, { env: { CLAUDE_CONFIG_DIR: configDir } })

    const mockTransport = new MockCdpTransport()
    mockTransport.targets = [
      { targetId: 'target-1', type: 'page', title: 'about:blank', url: 'about:blank', attached: false },
    ]
    const manager = new ChromeConnectionManager({
      platform: 'darwin',
      env: { CLAUDE_CONFIG_DIR: configDir },
      fs: { existsSync: () => false, readFileSync: () => '', unlinkSync: () => {}, mkdirSync: () => undefined },
      transportFactory: async () => mockTransport,
    })
    await manager.connectRemoteCdp('http://127.0.0.1:9222', {
      fetchFn: (async () =>
        new Response(
          JSON.stringify({ webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/mac-mini' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as unknown as typeof fetch,
    })

    const service = new BrowserUseService({
      env: { CLAUDE_CONFIG_DIR: configDir },
      bridgeClient: null,
      chromeManager: manager,
      broadcastToSession: () => true,
    })

    const events: RemoteBrowserLiveEvent[] = []
    const tabChanges: string[] = []
    const { tabId, detach } = await service.attachLiveView('active', (ev) => events.push(ev), {
      sessionId: 'sess-live',
      minFrameIntervalMs: 40,
      keepaliveIntervalMs: 0,
      fallbackPollIntervalMs: 30,
      onTabChanged: (nextId) => tabChanges.push(nextId),
    })
    expect(tabId).toBe('target-1')

    // 1. Trailing-edge coalescing: emit two rapid frames within minFrameIntervalMs (40ms);
    // the second (final settled) frame MUST still be flushed instead of dropped forever.
    mockTransport.emit(
      'Page.screencastFrame',
      { data: 'YnVyc3QtZnJhbWUtMQ==', sessionId: 101, metadata: { deviceWidth: 1280, deviceHeight: 800 } },
      'cdp-sess-1',
    )
    mockTransport.emit(
      'Page.screencastFrame',
      { data: 'YnVyc3QtZnJhbWUtMg==', sessionId: 102, metadata: { deviceWidth: 1280, deviceHeight: 800 } },
      'cdp-sess-1',
    )
    expect(events.some((e) => e.type === 'frame' && e.data === 'YnVyc3QtZnJhbWUtMQ==')).toBe(true)
    expect(events.some((e) => e.type === 'frame' && e.data === 'YnVyc3QtZnJhbWUtMg==')).toBe(false)
    await new Promise((r) => setTimeout(r, 70))
    expect(events.some((e) => e.type === 'frame' && e.data === 'YnVyc3QtZnJhbWUtMg==')).toBe(true)

    // 2. Active-tab auto-follow: agent opens a new Chrome tab -> 'active' viewer
    // automatically migrates off about:blank onto the newly opened tab.
    const opened = await service.executeTabs({
      action: 'open',
      url: 'https://example.com/app',
      target: 'chrome',
      sessionId: 'sess-live',
    })
    const openedTabId = (opened.tab as { tabId: string }).tabId
    await new Promise((r) => setTimeout(r, 40))
    expect(tabChanges).toContain(openedTabId)
    expect(events.some((e) => e.type === 'status' && e.tabId === openedTabId)).toBe(true)

    // 3. Silent-screencast fallback capture: on occluded/headless macOS windows where
    // Page.screencastFrame never fires for the new tab, changing the page screenshot
    // is picked up by the fallback poll and deduplicated once delivered.
    mockTransport.screenshotData = 'ZmFsbGJhY2stZnJhbWUtY2hhbmdlZA=='
    await new Promise((r) => setTimeout(r, 90))
    const fallbackFrames = events.filter((e) => e.type === 'frame' && e.data === 'ZmFsbGJhY2stZnJhbWUtY2hhbmdlZA==')
    expect(fallbackFrames.length).toBe(1)

    detach()
    await service.dispose()
  })

  test('reports real controlState from engine on attach, fallback frames, and getLiveTabControlState', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-haha-bu-ctrl-state-'))
    tempDirs.push(tmp)
    const configDir = path.join(tmp, '.claude')
    saveBrowserUseConfig({ enabled: true, preferredTarget: 'chrome' }, { env: { CLAUDE_CONFIG_DIR: configDir } })

    const mockTransport = new MockCdpTransport()
    const manager = new ChromeConnectionManager({
      platform: 'darwin',
      env: { CLAUDE_CONFIG_DIR: configDir },
      fs: { existsSync: () => false, readFileSync: () => '', unlinkSync: () => {}, mkdirSync: () => undefined },
      transportFactory: async () => mockTransport,
    })
    await manager.connectRemoteCdp('http://127.0.0.1:9222', {
      fetchFn: (async () =>
        new Response(
          JSON.stringify({ webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/ctrl-1' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as unknown as typeof fetch,
    })

    const service = new BrowserUseService({
      env: { CLAUDE_CONFIG_DIR: configDir },
      bridgeClient: null,
      chromeManager: manager,
      broadcastToSession: () => true,
      stopSession: () => {},
    })

    await service.executeTabs({ action: 'list', sessionId: 'sess-ctrl', target: 'chrome' })
    const takeoverRes = await service.requestTakeoverFromUi({
      tabId: 'target-1',
      sessionId: 'sess-ctrl',
      reason: 'Complete login',
    })
    expect(takeoverRes.takeover.status).toBe('pending')
    expect(service.getLiveTabControlState('target-1')).toBe('takeover')

    const events: RemoteBrowserLiveEvent[] = []
    const { detach } = await service.attachLiveView('target-1', (ev) => events.push(ev), {
      sessionId: 'sess-ctrl',
      minFrameIntervalMs: 0,
      keepaliveIntervalMs: 0,
      fallbackPollIntervalMs: 25,
    })

    await new Promise((r) => setTimeout(r, 40))
    const initialStatus = events.find((e) => e.type === 'status')
    expect(initialStatus?.controlState).toBe('takeover')
    const initialFrame = events.find((e) => e.type === 'frame')
    expect(initialFrame?.controlState).toBe('takeover')

    // Subsequent fallback capture while still in takeover also carries controlState: 'takeover'
    mockTransport.screenshotData = 'dGFrZW92ZXItZmFsbGJhY2s='
    await new Promise((r) => setTimeout(r, 60))
    const nextFrame = events.find((e) => e.type === 'frame' && e.data === 'dGFrZW92ZXItZmFsbGJhY2s=')
    expect(nextFrame?.controlState).toBe('takeover')

    // Resuming takeover flips engine controlState back to idle until the next agent action
    await service.resumeTakeover({
      sessionId: 'sess-ctrl',
      takeoverId: takeoverRes.takeover.takeoverId,
    })
    expect(service.getLiveTabControlState('target-1')).toBe('idle')

    detach()
    await service.dispose()
  })

  test('preserves active viewer on background tab close, enforces strict input routing, auto-follows session concrete tabs, and cleans up closed tabs', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-haha-bu-multitab-'))
    tempDirs.push(tmp)
    const configDir = path.join(tmp, '.claude')
    saveBrowserUseConfig({ enabled: true, preferredTarget: 'chrome' }, { env: { CLAUDE_CONFIG_DIR: configDir } })

    const mockTransport = new MockCdpTransport()
    mockTransport.targets = [
      { targetId: 'target-1', type: 'page', title: 'Tab One', url: 'https://example.com/1', attached: false },
      { targetId: 'target-2', type: 'page', title: 'Tab Two', url: 'https://example.com/2', attached: false },
      { targetId: 'target-3', type: 'page', title: 'Tab Three', url: 'https://example.com/3', attached: false },
    ]
    const manager = new ChromeConnectionManager({
      platform: 'darwin',
      env: { CLAUDE_CONFIG_DIR: configDir },
      fs: { existsSync: () => false, readFileSync: () => '', unlinkSync: () => {}, mkdirSync: () => undefined },
      transportFactory: async () => mockTransport,
    })
    await manager.connectRemoteCdp('http://127.0.0.1:9222', {
      fetchFn: (async () =>
        new Response(
          JSON.stringify({ webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/multi-1' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as unknown as typeof fetch,
    })

    const service = new BrowserUseService({
      env: { CLAUDE_CONFIG_DIR: configDir },
      bridgeClient: null,
      chromeManager: manager,
      broadcastToSession: () => true,
    })

    const events: RemoteBrowserLiveEvent[] = []
    const tabChanges: string[] = []
    const { tabId, detach } = await service.attachLiveView('target-2', (ev) => events.push(ev), {
      sessionId: 'sess-multi',
      minFrameIntervalMs: 0,
      keepaliveIntervalMs: 0,
      fallbackPollIntervalMs: 0,
      onTabChanged: (nextId) => tabChanges.push(nextId),
    })
    expect(tabId).toBe('target-2')

    // 1. Closing a background tab (target-3 while viewing target-2) must NOT jump to target-1
    // and must immediately refresh the surviving viewer's tab strip.
    const eventsBeforeBgClose = events.length
    const closeBg = await service.closeLiveTab('target-3', 'target-2')
    expect(closeBg).toEqual({ closed: true, nextTabId: 'target-2', closedActive: false })
    expect(tabChanges).toEqual([])
    await new Promise((r) => setTimeout(r, 20))
    const bgCloseStatus = events
      .slice(eventsBeforeBgClose)
      .reverse()
      .find((e): e is Extract<RemoteBrowserLiveEvent, { type: 'status' }> => e.type === 'status' && Array.isArray(e.tabs))
    expect(bgCloseStatus?.tabId).toBe('target-2')
    expect(bgCloseStatus?.tabs?.map((t) => t.tabId)).toEqual(['target-1', 'target-2'])

    // 2. Dispatching input to the closed concrete tab must fail (404) instead of routing to target-1.
    const mouseSentBefore = mockTransport.sent.filter((c) => c.method === 'Input.dispatchMouseEvent').length
    await expect(
      service.dispatchLiveInput('target-3', { type: 'mouse', eventType: 'mousePressed', x: 10, y: 20 }),
    ).rejects.toThrow(/target-3|not found/i)
    expect(mockTransport.sent.filter((c) => c.method === 'Input.dispatchMouseEvent').length).toBe(mouseSentBefore)

    // 3. Session-scoped concrete tab still auto-follows when the agent opens a new tab in the same session.
    const opened = await service.executeTabs({
      action: 'open',
      url: 'https://example.com/4',
      target: 'chrome',
      sessionId: 'sess-multi',
    })
    const openedTabId = (opened.tab as { tabId: string }).tabId
    await new Promise((r) => setTimeout(r, 30))
    expect(tabChanges).toContain(openedTabId)

    // 4. Agent closing the active watched tab migrates the viewer to a surviving tab.
    await service.executeTabs({
      action: 'close',
      tabId: openedTabId,
      target: 'chrome',
      sessionId: 'sess-multi',
    })
    await new Promise((r) => setTimeout(r, 30))
    const migratedTabId = tabChanges[tabChanges.length - 1]
    expect(migratedTabId).toBeDefined()
    expect(migratedTabId).not.toBe(openedTabId)
    expect(['target-1', 'target-2']).toContain(migratedTabId!)

    // 5. External Chrome destruction of the last remaining tab reports disconnected status + empty tabs.
    mockTransport.targets = []
    mockTransport.emit('Target.targetDestroyed', { targetId: migratedTabId })
    await new Promise((r) => setTimeout(r, 30))
    const disconnectedStatus = [...events]
      .reverse()
      .find((e): e is Extract<RemoteBrowserLiveEvent, { type: 'status' }> => e.type === 'status' && e.connected === false)
    expect(disconnectedStatus).toBeDefined()
    expect(disconnectedStatus?.tabs).toEqual([])

    detach()
    await service.dispose()
  })
})
