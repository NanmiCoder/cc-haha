import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computerUseApi } from '@/api/computerUse'
import { getAuthToken, getBaseUrl, setAuthToken, setBaseUrl } from '@/api/client'
import * as browserGuests from '@/lib/workspace/browserGuests'
import { releaseWorkspaceSession } from '@/lib/workspace/releaseSession'
import { useChatStore } from '@/stores/chatStore'
import { useLivePreviewPipStore } from '@/stores/livePreviewPipStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useTabStore } from '@/stores/tabStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import {
  computeAdaptivePipWidth,
  computeContainedCursorStyle,
  LiveAutomationPip,
  useIsLiveAutomationPipVisible,
} from './LiveAutomationPip'

class FakeWebSocket {
  static instances: FakeWebSocket[] = []
  readyState = 1
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  closed = false

  constructor(public readonly url: string) {
    FakeWebSocket.instances.push(this)
  }

  close() {
    this.closed = true
  }
}

describe('LiveAutomationPip', () => {
  const originalWebSocket = globalThis.WebSocket

  beforeEach(() => {
    FakeWebSocket.instances = []
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket
    useSettingsStore.setState({ locale: 'zh' })
    useLivePreviewPipStore.getState().reset()
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
    useTabStore.setState({ activeTabId: 'sess-1', tabs: [] })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    globalThis.WebSocket = originalWebSocket
    useSettingsStore.setState(useSettingsStore.getInitialState(), true)
    useLivePreviewPipStore.getState().reset()
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  })

  it('stays hidden when the General setting is off (default)', () => {
    const { container } = render(<LiveAutomationPip sessionId="sess-1" visible />)
    expect(container.firstChild).toBeNull()
  })

  it('renders live Computer Use frames, focuses controlled app, and supports post-turn replay scrubbing', async () => {
    const focusSpy = vi.spyOn(computerUseApi, 'focusApp').mockResolvedValue({ ok: true })
    useLivePreviewPipStore.setState({ enabled: true })

    useLivePreviewPipStore.getState().ingestComputerUseEvent({
      sessionId: 'sess-1',
      status: 'active',
      platform: 'darwin',
      appName: 'Notes',
      bundleId: 'com.apple.Notes',
      actionLabel: 'Click in Notes',
      frameDataUrl: 'data:image/jpeg;base64,FRAME1',
      cursor: { x: 0.5, y: 0.25 },
      timestamp: 1_000,
    })

    render(<LiveAutomationPip sessionId="sess-1" visible />)

    const pip = screen.getByTestId('live-automation-pip')
    expect(pip).toHaveAttribute('data-pip-source', 'computer')
    expect(pip).toHaveAttribute('data-pip-state', 'active')
    expect(screen.getByText('Notes')).toBeInTheDocument()
    expect(screen.getByText('Click in Notes')).toBeInTheDocument()
    expect(screen.getByTestId('live-pip-cursor')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '切换到被控应用' }))
    await waitFor(() => {
      expect(focusSpy).toHaveBeenCalledWith('com.apple.Notes')
    })

    // Add second keyframe and finish the turn -> enters Replay mode with scrubber.
    act(() => {
      useLivePreviewPipStore.getState().ingestComputerUseEvent({
        sessionId: 'sess-1',
        status: 'active',
        platform: 'darwin',
        appName: 'Notes',
        bundleId: 'com.apple.Notes',
        actionLabel: 'Type in Notes',
        frameDataUrl: 'data:image/jpeg;base64,FRAME2',
        timestamp: 2_000,
      })
      useLivePreviewPipStore.getState().markSessionTurnEnded('sess-1')
    })

    expect(screen.getByTestId('live-automation-pip')).toHaveAttribute('data-pip-state', 'ended')
    const scrubber = screen.getByRole('slider', { name: '回放进度条' })
    expect(scrubber).toHaveValue('1')
    expect(screen.getByText('2/2')).toBeInTheDocument()

    fireEvent.change(scrubber, { target: { value: '0' } })
    expect(screen.getByText('1/2')).toBeInTheDocument()
    expect(screen.getByText('Click in Notes')).toBeInTheDocument()

    // Collapse to pill and restore.
    fireEvent.click(screen.getByRole('button', { name: '收起小窗' }))
    expect(screen.getByTestId('live-automation-pip')).toHaveAttribute('data-pip-collapsed', 'true')
    fireEvent.click(screen.getByRole('button', { name: '展开小窗' }))
    expect(screen.getByTestId('live-automation-pip')).toHaveAttribute('data-pip-collapsed', 'false')

    // Enlarge into modal on stage click.
    fireEvent.click(screen.getByTestId('live-pip-stage-button'))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('expands Browser Use into right workspace on click and auto-hides while that browser tab is visible', async () => {
    useLivePreviewPipStore.setState({ enabled: true })

    // Create a silent background workspace browser tab (layout remains hidden).
    const tabId = useWorkspaceStore.getState().openTarget(
      'sess-1',
      { kind: 'browser', url: 'https://example.com' },
      { reveal: false },
    )!
    const tab = useWorkspaceStore.getState().getTab('sess-1', tabId)
    expect(tab?.kind).toBe('browser')
    expect(useWorkspaceStore.getState().getSession('sess-1').layout).toBe('hidden')
    const browserTabId = tab?.kind === 'browser' ? tab.browserTabId : ''

    useLivePreviewPipStore.getState().ingestBrowserActivity('sess-1', {
      id: 'act-b1',
      sessionId: 'sess-1',
      tabId: browserTabId,
      target: 'workspace',
      kind: 'navigate',
      action: 'navigate',
      humanLabel: 'Navigate to example.com',
      url: 'https://example.com',
      title: 'Example Domain',
      status: 'running',
      screenshotDataUrl: 'data:image/jpeg;base64,BROWSER_SHOT',
      timestamp: 1_000,
    })

    render(<LiveAutomationPip sessionId="sess-1" visible />)

    // PiP connects to workspace live stream and renders the browser preview.
    expect(screen.getByTestId('live-automation-pip')).toHaveAttribute('data-pip-source', 'browser')
    expect(screen.getByText('Example Domain')).toBeInTheDocument()
    await waitFor(() => {
      expect(FakeWebSocket.instances.some((ws) => ws.url.includes('target=workspace') && ws.url.includes('mode=pip'))).toBe(true)
    })

    // Clicking the stage expands the right workspace panel to split layout on that browser tab,
    // which immediately hides the duplicate Browser PiP!
    fireEvent.click(screen.getByTestId('live-pip-stage-button'))
    expect(useWorkspaceStore.getState().getSession('sess-1').layout).toBe('split')
    expect(screen.queryByTestId('live-automation-pip')).not.toBeInTheDocument()

    // Switching the right workspace to a file tab brings the Browser PiP back (shifted left alongside the right panel).
    act(() => {
      useWorkspaceStore.getState().openTarget('sess-1', { kind: 'file', path: '/repo/README.md' })
    })
    expect(screen.getByTestId('live-automation-pip')).toHaveAttribute('data-pip-source', 'browser')
  })

  it('shows a takeover warning banner on Browser Use takeover and expands workspace on click', () => {
    useLivePreviewPipStore.setState({ enabled: true })
    const tabId = useWorkspaceStore.getState().openTarget(
      'sess-1',
      { kind: 'browser', url: 'https://accounts.example.com' },
      { reveal: false },
    )!
    const tab = useWorkspaceStore.getState().getTab('sess-1', tabId)
    const browserTabId = tab?.kind === 'browser' ? tab.browserTabId : ''

    useLivePreviewPipStore.getState().ingestBrowserTakeover('sess-1', {
      takeoverId: 'to-login',
      sessionId: 'sess-1',
      tabId: browserTabId,
      target: 'workspace',
      reason: 'login',
      message: '请手动完成登录',
      url: 'https://accounts.example.com',
      status: 'pending',
      createdAt: 2_000,
    })

    render(<LiveAutomationPip sessionId="sess-1" visible />)

    const banner = screen.getByTestId('live-pip-takeover-banner')
    expect(banner).toHaveTextContent('请手动完成登录')
    fireEvent.click(banner)
    expect(useWorkspaceStore.getState().getSession('sess-1').layout).toBe('split')
  })

  it('positions the virtual cursor inside the letterboxed frame area for non-16:10 windows', () => {
    // Portrait 400x800 frame (0.5 aspect) inside 16:10 (1.6 aspect) occupies [34.38%..65.63%] horizontally.
    expect(computeContainedCursorStyle({ x: 0, y: 0 }, 400, 800)).toEqual({
      left: '34.38%',
      top: '0.00%',
    })
    expect(computeContainedCursorStyle({ x: 1, y: 1 }, 400, 800)).toEqual({
      left: '65.63%',
      top: '100.00%',
    })

    useLivePreviewPipStore.setState({ enabled: true })
    useLivePreviewPipStore.getState().ingestComputerUseEvent({
      sessionId: 'sess-1',
      status: 'active',
      platform: 'darwin',
      appName: 'Calculator',
      frameDataUrl: 'data:image/jpeg;base64,CALC',
      width: 400,
      height: 800,
      cursor: { x: 0, y: 0.5 },
      timestamp: 1_000,
    })

    render(<LiveAutomationPip sessionId="sess-1" visible />)
    const cursor = screen.getByTestId('live-pip-cursor')
    expect(cursor).toHaveStyle({ left: '34.38%', top: '50.00%' })
  })

  it('clears PiP replay frames on releaseWorkspaceSession and ends Browser PiP on chatStore message_complete', () => {
    useLivePreviewPipStore.setState({ enabled: true })
    useLivePreviewPipStore.getState().ingestBrowserActivity('sess-1', {
      id: 'act-end',
      sessionId: 'sess-1',
      tabId: 'wb-end',
      target: 'workspace',
      kind: 'navigate',
      action: 'navigate',
      humanLabel: 'Open page',
      url: 'https://example.com',
      title: 'Example',
      status: 'running',
      screenshotDataUrl: 'data:image/jpeg;base64,END1',
      timestamp: 1_000,
    })
    expect(useLivePreviewPipStore.getState().bySession['sess-1']?.tracks.browser?.status).toBe('active')

    // Simulating Antigravity ACP foreground turn completion (message_complete without status: 'idle').
    useChatStore.setState({
      sessions: {
        'sess-1': {
          ...useChatStore.getState().getSession('sess-1'),
          chatState: 'thinking',
        },
      },
    })
    useChatStore.getState().handleServerMessage('sess-1', {
      type: 'message_complete',
      usage: { input_tokens: 10, output_tokens: 20 },
    })
    expect(useLivePreviewPipStore.getState().bySession['sess-1']?.tracks.browser?.status).toBe('ended')

    // Fatal turn error also converges an active Browser PiP to 'ended'.
    useLivePreviewPipStore.getState().ingestBrowserActivity('sess-1', {
      id: 'act-err',
      sessionId: 'sess-1',
      tabId: 'wb-end',
      target: 'workspace',
      kind: 'act',
      action: 'click',
      humanLabel: 'Click',
      url: 'https://example.com',
      title: 'Example',
      status: 'running',
      timestamp: 2_000,
    })
    expect(useLivePreviewPipStore.getState().bySession['sess-1']?.tracks.browser?.status).toBe('active')
    useChatStore.getState().handleServerMessage('sess-1', {
      type: 'error',
      code: 'TURN_ERROR',
      message: 'Turn failed',
    })
    expect(useLivePreviewPipStore.getState().bySession['sess-1']?.tracks.browser?.status).toBe('ended')

    // Releasing the session frees its in-memory recorded frames.
    releaseWorkspaceSession('sess-1')
    expect(useLivePreviewPipStore.getState().bySession['sess-1']).toBeUndefined()
  })

  it('stays hidden, does not open /ws/browser-use-live, and skips chatStore ingestion in LAN H5 and Touch-H5', () => {
    const prevBaseUrl = getBaseUrl()
    const prevToken = getAuthToken()
    try {
      useLivePreviewPipStore.setState({ enabled: true })

      // LAN Desktop H5 browser (non-loopback + H5 token, without data-touch-h5)
      setBaseUrl('http://192.168.1.25:3456')
      setAuthToken('h5-lan-token')

      // chatStore must not ingest preview/browser PiP events into livePreviewPipStore
      useChatStore.getState().handleServerMessage('sess-lan', {
        type: 'computer_use_preview',
        preview: {
          sessionId: 'sess-lan',
          status: 'active',
          platform: 'darwin',
          appName: 'Notes',
          frameDataUrl: 'data:image/jpeg;base64,LEAK',
          timestamp: 1_000,
        },
      })
      useChatStore.getState().handleServerMessage('sess-lan', {
        type: 'browser_use_activity',
        activity: {
          id: 'act-lan',
          sessionId: 'sess-lan',
          tabId: 'wb-lan',
          target: 'workspace',
          kind: 'navigate',
          action: 'navigate',
          humanLabel: 'Open page',
          url: 'https://example.com',
          status: 'running',
          timestamp: 1_100,
        },
      })
      expect(useLivePreviewPipStore.getState().bySession['sess-lan']).toBeUndefined()

      // Even if store already had a browser track, LiveAutomationPip must not render or open WS.
      useLivePreviewPipStore.getState().ingestBrowserActivity('sess-lan', {
        id: 'act-lan-seed',
        sessionId: 'sess-lan',
        tabId: 'wb-lan',
        target: 'workspace',
        kind: 'navigate',
        action: 'navigate',
        humanLabel: 'Open page',
        url: 'https://example.com',
        status: 'running',
        timestamp: 1_200,
      })
      const { container, unmount } = render(<LiveAutomationPip sessionId="sess-lan" visible />)
      expect(container.firstChild).toBeNull()
      expect(FakeWebSocket.instances).toHaveLength(0)
      unmount()

      // Touch-H5 on loopback also skips ingestion and rendering.
      setBaseUrl('http://127.0.0.1:3456')
      setAuthToken(null)
      document.documentElement.setAttribute('data-touch-h5', 'true')
      useChatStore.getState().handleServerMessage('sess-touch', {
        type: 'computer_use_preview',
        preview: {
          sessionId: 'sess-touch',
          status: 'active',
          platform: 'darwin',
          appName: 'Finder',
          frameDataUrl: 'data:image/jpeg;base64,TOUCH_LEAK',
          timestamp: 1_300,
        },
      })
      expect(useLivePreviewPipStore.getState().bySession['sess-touch']).toBeUndefined()

      const touchRender = render(<LiveAutomationPip sessionId="sess-lan" visible />)
      expect(touchRender.container.firstChild).toBeNull()
      expect(FakeWebSocket.instances).toHaveLength(0)
    } finally {
      document.documentElement.removeAttribute('data-touch-h5')
      setBaseUrl(prevBaseUrl)
      setAuthToken(prevToken)
    }
  })

  it('adapts PiP width to the host chat container width and stays compact on narrow panes', () => {
    expect(computeAdaptivePipWidth(1200, false)).toBe(248)
    expect(computeAdaptivePipWidth(1000, false)).toBe(210)
    expect(computeAdaptivePipWidth(800, false)).toBe(184)
    expect(computeAdaptivePipWidth(600, true)).toBe(172)
    expect(computeAdaptivePipWidth(180, true)).toBe(156)

    useLivePreviewPipStore.setState({ enabled: true })
    useLivePreviewPipStore.getState().ingestComputerUseEvent({
      sessionId: 'sess-1',
      status: 'active',
      platform: 'darwin',
      appName: 'Notes',
      frameDataUrl: 'data:image/jpeg;base64,W1',
      timestamp: 1_000,
    })

    const stubRect = (width: number) => (node: HTMLDivElement | null) => {
      if (!node) return
      node.getBoundingClientRect = () => ({
        width,
        height: 700,
        top: 0,
        left: 0,
        right: width,
        bottom: 700,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      })
    }

    const { rerender } = render(
      <div ref={stubRect(960)}>
        <LiveAutomationPip sessionId="sess-1" visible />
      </div>,
    )
    expect(screen.getByTestId('live-automation-pip')).toHaveStyle({ width: '202px' })

    rerender(
      <div ref={stubRect(520)}>
        <LiveAutomationPip sessionId="sess-1" visible compact />
      </div>,
    )
    expect(screen.getByTestId('live-automation-pip')).toHaveStyle({ width: '172px' })
  })

  it('supports Browser Use keyframe replay scrubbing and enlarged replay modal after turn end', async () => {
    useLivePreviewPipStore.setState({ enabled: true })

    useLivePreviewPipStore.getState().ingestBrowserActivity('sess-1', {
      id: 'act-rep-1',
      sessionId: 'sess-1',
      tabId: 'wb-rep',
      target: 'workspace',
      kind: 'navigate',
      action: 'navigate',
      humanLabel: '打开额度页',
      url: 'https://modeldial.com/quota',
      title: 'ModelDial Quota',
      status: 'running',
      timestamp: 1_000,
    })

    render(<LiveAutomationPip sessionId="sess-1" visible />)

    await waitFor(() => {
      expect(FakeWebSocket.instances).toHaveLength(1)
    })
    const ws = FakeWebSocket.instances[0]!

    // Deliver multiple live frames over the PiP WebSocket, then end the turn.
    act(() => {
      ws.onmessage?.({
        data: JSON.stringify({
          type: 'frame',
          tabId: 'wb-rep',
          data: 'FRAME_A',
          format: 'jpeg',
          width: 1280,
          height: 800,
          title: 'ModelDial Quota',
        }),
      })
    })
    act(() => {
      useLivePreviewPipStore.getState().ingestBrowserLiveFrame('sess-1', {
        tabId: 'wb-rep',
        target: 'workspace',
        dataUrl: 'data:image/jpeg;base64,FRAME_B',
        width: 1280,
        height: 800,
        title: 'ModelDial Quota',
        timestamp: Date.now() + 500,
      })
      useLivePreviewPipStore.getState().markSessionTurnEnded('sess-1')
    })

    // Replay controls are visible and interactive for Browser Use too.
    expect(screen.getByTestId('live-automation-pip')).toHaveAttribute('data-pip-state', 'ended')
    const scrubber = screen.getByRole('slider', { name: '回放进度条' })
    expect(scrubber).not.toBeDisabled()
    expect(screen.getByText('2/2')).toBeInTheDocument()
    expect(ws.closed).toBe(true)

    // Clicking the stage in Replay mode opens the enlarged keyframe replay modal
    // (instead of expanding workspace and hiding replay).
    fireEvent.click(screen.getByTestId('live-pip-stage-button'))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getByTestId('live-pip-modal-replay-controls')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '上一关键帧' }))
    expect(screen.getAllByText('1/2').length).toBeGreaterThanOrEqual(1)
  })

  it('shows empty replay copy instead of waiting spinner when a turn ends with zero frames', () => {
    useLivePreviewPipStore.setState({ enabled: true })
    useLivePreviewPipStore.getState().ingestBrowserActivity('sess-1', {
      id: 'act-empty',
      sessionId: 'sess-1',
      tabId: 'wb-empty',
      target: 'workspace',
      kind: 'navigate',
      action: 'navigate',
      humanLabel: 'Opening page',
      url: 'https://example.com',
      title: 'Example',
      status: 'running',
      timestamp: 1_000,
    })
    useLivePreviewPipStore.getState().markSessionTurnEnded('sess-1')

    render(<LiveAutomationPip sessionId="sess-1" visible />)
    expect(screen.getByText('暂无可回放画面')).toBeInTheDocument()
    expect(screen.queryByText('正在同步实时画面…')).not.toBeInTheDocument()
  })

  it('rebinds hidden workspace tab compositing on WS status without reconnecting, and releases stream on dismiss', async () => {
    const pipActiveSpy = vi.spyOn(browserGuests, 'setWorkspaceBrowserPipActive')
    useLivePreviewPipStore.setState({ enabled: true })

    useLivePreviewPipStore.getState().ingestBrowserActivity('sess-1', {
      id: 'act-tab-1',
      sessionId: 'sess-1',
      tabId: 'wb-1',
      target: 'workspace',
      kind: 'navigate',
      action: 'goto',
      humanLabel: '打开标签 A',
      url: 'https://a.example.com',
      title: 'Tab A',
      status: 'running',
      timestamp: 1_000,
    })

    render(<LiveAutomationPip sessionId="sess-1" visible />)
    await waitFor(() => {
      expect(FakeWebSocket.instances).toHaveLength(1)
    })
    const ws = FakeWebSocket.instances[0]!
    expect(pipActiveSpy).toHaveBeenCalledWith('wb-1', true)

    // Server rebinds follow viewer to a new hidden tab wb-2 (e.g. BrowserTabs open/focus).
    act(() => {
      ws.onmessage?.({
        data: JSON.stringify({
          type: 'status',
          tabId: 'wb-2',
          url: 'https://b.example.com',
          title: 'Tab B',
          connected: true,
        }),
      })
    })

    expect(pipActiveSpy).toHaveBeenCalledWith('wb-1', false)
    expect(pipActiveSpy).toHaveBeenCalledWith('wb-2', true)
    expect(useLivePreviewPipStore.getState().bySession['sess-1']?.tracks.browser?.browserTabId).toBe('wb-2')
    expect(screen.getByText('Tab B')).toBeInTheDocument()
    // Same WebSocket remains open without redundant teardown/reconnect.
    expect(FakeWebSocket.instances).toHaveLength(1)
    expect(ws.closed).toBe(false)

    // Dismissing PiP immediately closes WS and releases hidden-webview background compositing.
    fireEvent.click(screen.getByRole('button', { name: '关闭小窗' }))
    expect(ws.closed).toBe(true)
    expect(pipActiveSpy).toHaveBeenCalledWith('wb-2', false)
  })

  it('renders dual-source switcher outside the header with accessible narrow-width dot, re-attaches ResizeObserver after dismiss restore, and resets modalOpen when hidden', () => {
    const observedTargets: Element[] = []
    let resizeCallback: ((entries: Array<{ contentRect: { width: number } }>) => void) | null = null
    class MockResizeObserver {
      constructor(cb: (entries: Array<{ contentRect: { width: number } }>) => void) {
        resizeCallback = cb
      }
      observe(target: Element) {
        observedTargets.push(target)
      }
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver)

    try {
      useLivePreviewPipStore.setState({ enabled: true })
      useLivePreviewPipStore.getState().ingestComputerUseEvent({
        sessionId: 'sess-1',
        status: 'active',
        platform: 'darwin',
        appName: 'Notes',
        bundleId: 'com.apple.Notes',
        frameDataUrl: 'data:image/jpeg;base64,CU1',
        timestamp: 1_000,
      })
      useLivePreviewPipStore.getState().ingestBrowserActivity('sess-1', {
        id: 'act-dual',
        sessionId: 'sess-1',
        tabId: 'wb-dual',
        target: 'workspace',
        kind: 'navigate',
        action: 'goto',
        humanLabel: '打开页面',
        url: 'https://example.com',
        title: 'Example',
        status: 'running',
        screenshotDataUrl: 'data:image/jpeg;base64,BR1',
        timestamp: 1_200,
      })

      const stubRect = (width: number) => (node: HTMLDivElement | null) => {
        if (!node) return
        node.getBoundingClientRect = () => ({
          width,
          height: 700,
          top: 0,
          left: 0,
          right: width,
          bottom: 700,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        })
      }

      const { rerender } = render(
        <div ref={stubRect(520)}>
          <LiveAutomationPip sessionId="sess-1" visible compact />
        </div>,
      )

      // Dual-source switcher sits in dedicated strip; narrow width hides badge and passes label to StatusDot.
      expect(screen.getByTestId('live-pip-source-switcher')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: '关闭小窗' })).toBeInTheDocument()
      expect(screen.getByRole('status', { name: '实时' })).toBeInTheDocument()

      // Open enlarged modal, then dismiss PiP -> modal resets and does not auto-reopen on restore.
      fireEvent.click(screen.getByRole('button', { name: '放大预览' }))
      expect(screen.getByRole('dialog')).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: '关闭小窗' }))
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

      // Toggle visible off and back on while dismissed, then restore via new run.
      rerender(
        <div ref={stubRect(520)}>
          <LiveAutomationPip sessionId="sess-1" visible={false} compact />
        </div>,
      )
      rerender(
        <div ref={stubRect(520)}>
          <LiveAutomationPip sessionId="sess-1" visible compact />
        </div>,
      )
      const countBeforeRestore = observedTargets.length

      act(() => {
        useLivePreviewPipStore.getState().markSessionTurnEnded('sess-1')
        useLivePreviewPipStore.getState().ingestComputerUseEvent({
          sessionId: 'sess-1',
          status: 'active',
          platform: 'darwin',
          appName: 'Calculator',
          frameDataUrl: 'data:image/jpeg;base64,CU2',
          timestamp: Date.now() + 5_000,
        })
      })

      // Modal stayed closed and ResizeObserver re-attached on the restored PiP section.
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(observedTargets.length).toBeGreaterThan(countBeforeRestore)

      act(() => {
        resizeCallback?.([{ contentRect: { width: 1000 } }])
      })
      expect(screen.getByTestId('live-automation-pip')).toHaveStyle({ width: '216px' })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('reflects live target metadata updates immediately while active and preserves per-frame labels in replay', () => {
    useLivePreviewPipStore.setState({ enabled: true })

    useLivePreviewPipStore.getState().ingestComputerUseEvent({
      sessionId: 'sess-1',
      status: 'active',
      platform: 'darwin',
      appName: 'com.netease.163music',
      bundleId: 'com.netease.163music',
      actionLabel: 'Inspect com.netease.163music',
      frameDataUrl: 'data:image/jpeg;base64,FRAME1',
      timestamp: 1_000,
    })

    render(<LiveAutomationPip sessionId="sess-1" visible />)
    expect(screen.getByText('com.netease.163music')).toBeInTheDocument()

    // Frameless metadata update arrives mid-turn while live -> header & footer update immediately.
    act(() => {
      useLivePreviewPipStore.getState().ingestComputerUseEvent({
        sessionId: 'sess-1',
        status: 'active',
        platform: 'darwin',
        appName: '网易云音乐',
        bundleId: 'com.netease.163music',
        actionLabel: 'Type text',
        timestamp: 1_200,
      })
    })
    expect(screen.getByText('网易云音乐')).toBeInTheDocument()
    expect(screen.getByText('Type text')).toBeInTheDocument()

    // Once ended, replay scrubber displays the historical frame's own title/label.
    act(() => {
      useLivePreviewPipStore.getState().markSessionTurnEnded('sess-1')
    })
    expect(screen.getByText('com.netease.163music')).toBeInTheDocument()
    expect(screen.getByText('Inspect com.netease.163music')).toBeInTheDocument()
  })

  it('enables the focus-window button for Windows Computer Use sessions carrying windowId without bundleId', () => {
    const focusSpy = vi.spyOn(computerUseApi, 'focusApp').mockResolvedValue({ ok: true })
    useLivePreviewPipStore.setState({ enabled: true })

    useLivePreviewPipStore.getState().ingestComputerUseEvent({
      sessionId: 'sess-win',
      status: 'active',
      platform: 'win32',
      appName: 'Notepad',
      windowId: 'w-0x1234',
      actionLabel: 'click · Notepad',
      frameDataUrl: 'data:image/jpeg;base64,WIN_FRAME',
      width: 640,
      height: 360,
      timestamp: 1_000,
    })

    render(<LiveAutomationPip sessionId="sess-win" visible />)
    const focusBtn = screen.getByRole('button', { name: '切换到被控应用' })
    fireEvent.click(focusBtn)
    expect(focusSpy).toHaveBeenCalledWith({ windowId: 'w-0x1234' })
    focusSpy.mockRestore()
  })

  it('opens the enlarged preview as a centered floating dialog with header close button instead of filling the whole app window', () => {
    useLivePreviewPipStore.setState({ enabled: true })
    useLivePreviewPipStore.getState().ingestComputerUseEvent({
      sessionId: 'sess-modal',
      status: 'active',
      platform: 'darwin',
      appName: '网易云音乐',
      bundleId: 'com.netease.163music',
      actionLabel: 'Click in 网易云音乐',
      frameDataUrl: 'data:image/jpeg;base64,HD_FRAME',
      width: 1280,
      height: 911,
      timestamp: 1_000,
    })

    render(<LiveAutomationPip sessionId="sess-modal" visible />)

    fireEvent.click(screen.getByRole('button', { name: '放大预览' }))
    const dialog = screen.getByRole('dialog', { name: '操控过程预览 · 网易云音乐' })

    // Regression: variant="media" previously ignored width/title and stretched to
    // calc(100vw-24px) x calc(100dvh-24px) under the macOS traffic lights with no
    // dialog close button. It must render as a bounded floating dialog card.
    expect(dialog).toHaveClass('dialog-panel', 'max-h-[85vh]')
    expect(dialog).not.toHaveClass('h-[calc(100dvh-24px)]', 'w-[calc(100vw-24px)]', 'bg-[var(--color-media-bg)]')
    expect(dialog).toHaveStyle({ width: '820px' })
    expect(dialog.previousElementSibling).toHaveClass('dialog-backdrop')
    expect(screen.getByRole('heading', { name: '操控过程预览 · 网易云音乐' })).toBeInTheDocument()
    expect(screen.getByTestId('live-pip-modal-stage')).toBeInTheDocument()

    // Clicking the dialog's own top-right close button dismisses only the preview modal.
    fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByTestId('live-automation-pip')).toBeInTheDocument()

    // Re-open and verify backdrop click also dismisses the enlarged preview modal.
    fireEvent.click(screen.getByRole('button', { name: '放大预览' }))
    const reopened = screen.getByRole('dialog', { name: '操控过程预览 · 网易云音乐' })
    fireEvent.click(reopened.previousElementSibling!)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('does not re-render useIsLiveAutomationPipVisible consumers on every incoming live preview frame', () => {
    useLivePreviewPipStore.setState({ enabled: true })
    let renderCount = 0
    function VisibilityProbe({ sessionId }: { sessionId: string }) {
      renderCount += 1
      const visible = useIsLiveAutomationPipVisible(sessionId)
      return <div data-testid="pip-vis-probe">{String(visible)}</div>
    }

    render(<VisibilityProbe sessionId="sess-storm" />)
    expect(screen.getByTestId('pip-vis-probe')).toHaveTextContent('false')
    expect(renderCount).toBe(1)

    // First frame makes PiP visible -> exactly one re-render.
    act(() => {
      useLivePreviewPipStore.getState().ingestComputerUseEvent({
        sessionId: 'sess-storm',
        status: 'active',
        platform: 'darwin',
        appName: 'NetEaseMusic',
        frameDataUrl: 'data:image/jpeg;base64,F0',
        timestamp: 1_000,
      })
    })
    expect(screen.getByTestId('pip-vis-probe')).toHaveTextContent('true')
    expect(renderCount).toBe(2)

    // Streaming 15 subsequent frames must NOT trigger MessageList re-renders.
    for (let i = 1; i <= 15; i += 1) {
      act(() => {
        useLivePreviewPipStore.getState().ingestComputerUseEvent({
          sessionId: 'sess-storm',
          status: 'active',
          platform: 'darwin',
          appName: 'NetEaseMusic',
          actionLabel: `Frame ${i}`,
          frameDataUrl: `data:image/jpeg;base64,F${i}`,
          cursor: { x: i / 20, y: 0.5 },
          timestamp: 1_000 + i * 150,
        })
      })
    }
    expect(screen.getByTestId('pip-vis-probe')).toHaveTextContent('true')
    expect(renderCount).toBe(2)

    // Dismissing hides PiP -> one transition re-render.
    act(() => {
      useLivePreviewPipStore.getState().dismissSession('sess-storm')
    })
    expect(screen.getByTestId('pip-vis-probe')).toHaveTextContent('false')
    expect(renderCount).toBe(3)

    // Browser Use live frames must also avoid re-rendering MessageList, while
    // opening the matching browser tab in the right workspace hides PiP once.
    act(() => {
      useLivePreviewPipStore.getState().clearSession('sess-storm')
      useLivePreviewPipStore.getState().ingestBrowserActivity('sess-storm', {
        id: 'act-storm-1',
        sessionId: 'sess-storm',
        tabId: 'wb-1',
        target: 'workspace',
        kind: 'navigate',
        action: 'navigate',
        humanLabel: 'Navigate',
        status: 'running',
        url: 'https://example.com',
        title: 'Example',
        timestamp: 2_000,
      })
    })
    expect(screen.getByTestId('pip-vis-probe')).toHaveTextContent('true')
    const countAfterBrowserStart = renderCount

    for (let i = 1; i <= 10; i += 1) {
      act(() => {
        useLivePreviewPipStore.getState().ingestBrowserLiveFrame('sess-storm', {
          tabId: 'wb-1',
          target: 'workspace',
          dataUrl: `data:image/jpeg;base64,BF${i}`,
          url: 'https://example.com',
          title: 'Example',
          timestamp: 2_000 + i * 160,
        })
      })
    }
    expect(renderCount).toBe(countAfterBrowserStart)

    act(() => {
      useWorkspaceStore.getState().openTarget(
        'sess-storm',
        { kind: 'browser', url: 'https://example.com' },
      )
      const tab = useWorkspaceStore.getState().getSession('sess-storm').tabs.find((t) => t.kind === 'browser')
      if (tab && tab.kind === 'browser') {
        useLivePreviewPipStore.getState().syncBrowserStreamTab('sess-storm', {
          tabId: tab.browserTabId,
          target: 'workspace',
          url: 'https://example.com',
          title: 'Example',
        })
      }
    })
    expect(screen.getByTestId('pip-vis-probe')).toHaveTextContent('false')
  })

  it('holds the previous decoded preview frame until the incoming frame finishes async decode', async () => {
    const pendingDecodes: Array<{ src: string; resolve: () => void }> = []
    class DeferredDecodeImage {
      src = ''
      decode() {
        return new Promise<void>((resolve) => {
          pendingDecodes.push({ src: this.src, resolve })
        })
      }
    }
    vi.stubGlobal('Image', DeferredDecodeImage)

    try {
      useLivePreviewPipStore.setState({ enabled: true })
      useLivePreviewPipStore.getState().ingestComputerUseEvent({
        sessionId: 'sess-decode',
        status: 'active',
        platform: 'darwin',
        appName: 'NetEaseMusic',
        frameDataUrl: 'data:image/jpeg;base64,FRAME_1',
        timestamp: 1_000,
      })

      render(<LiveAutomationPip sessionId="sess-decode" visible />)
      const getImg = () => screen.getByTestId('live-pip-stage-button').querySelector('img') as HTMLImageElement
      expect(getImg().getAttribute('src')).toBe('data:image/jpeg;base64,FRAME_1')
      expect(getImg().getAttribute('decoding')).toBe('sync')

      // Resolve frame 1 decode, then push frame 2 and frame 3 before frame 2 resolves.
      await act(async () => {
        pendingDecodes.shift()?.resolve()
      })

      act(() => {
        useLivePreviewPipStore.getState().ingestComputerUseEvent({
          sessionId: 'sess-decode',
          status: 'active',
          platform: 'darwin',
          appName: 'NetEaseMusic',
          frameDataUrl: 'data:image/jpeg;base64,FRAME_2',
          timestamp: 1_150,
        })
      })
      // While FRAME_2 is decoding, FRAME_1 stays painted (no blank frame).
      expect(getImg().getAttribute('src')).toBe('data:image/jpeg;base64,FRAME_1')

      act(() => {
        useLivePreviewPipStore.getState().ingestComputerUseEvent({
          sessionId: 'sess-decode',
          status: 'active',
          platform: 'darwin',
          appName: 'NetEaseMusic',
          frameDataUrl: 'data:image/jpeg;base64,FRAME_3',
          timestamp: 1_300,
        })
      })

      // Resolving stale FRAME_2 out of order must NOT overwrite once superseded by FRAME_3.
      const frame2Decode = pendingDecodes.find((entry) => entry.src === 'data:image/jpeg;base64,FRAME_2')
      const frame3Decode = pendingDecodes.find((entry) => entry.src === 'data:image/jpeg;base64,FRAME_3')
      await act(async () => {
        frame3Decode?.resolve()
      })
      expect(getImg().getAttribute('src')).toBe('data:image/jpeg;base64,FRAME_3')

      await act(async () => {
        frame2Decode?.resolve()
      })
      expect(getImg().getAttribute('src')).toBe('data:image/jpeg;base64,FRAME_3')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
