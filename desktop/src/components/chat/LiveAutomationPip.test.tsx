import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computerUseApi } from '@/api/computerUse'
import { getAuthToken, getBaseUrl, setAuthToken, setBaseUrl } from '@/api/client'
import { releaseWorkspaceSession } from '@/lib/workspace/releaseSession'
import { useChatStore } from '@/stores/chatStore'
import { useLivePreviewPipStore } from '@/stores/livePreviewPipStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useTabStore } from '@/stores/tabStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { computeContainedCursorStyle, LiveAutomationPip } from './LiveAutomationPip'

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
})
