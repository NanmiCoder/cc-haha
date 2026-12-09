import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { browserUseApi } from '@/api/browserUse'
import { useBrowserUseStore } from '@/stores/browserUseStore'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { WorkspaceRemoteBrowserTab } from './WorkspaceRemoteBrowserTab'

class MockWebSocket {
  static OPEN = 1
  static CLOSED = 3
  static instances: MockWebSocket[] = []

  readonly url: string
  readyState = MockWebSocket.OPEN
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: (() => void) | null = null
  sent: string[] = []

  constructor(url: string) {
    this.url = url
    MockWebSocket.instances.push(this)
  }

  send(data: string) {
    this.sent.push(data)
  }

  close() {
    this.readyState = MockWebSocket.CLOSED
  }
}

const SESSION = 'sess-remote-1'

describe('WorkspaceRemoteBrowserTab', () => {
  const originalWebSocket = globalThis.WebSocket

  beforeEach(() => {
    window.localStorage.setItem('cc-haha-locale', 'en')
    MockWebSocket.instances = []
    vi.stubGlobal('WebSocket', MockWebSocket)
    vi.spyOn(browserUseApi, 'resolveLiveViewWsUrl').mockResolvedValue(
      'ws://mac-mini.local:3456/ws/browser-use-live/active?ticket=wst_1&sessionId=sess-remote-1',
    )
    useBrowserUseStore.getState().reset()
    useWorkspaceStore.setState({ bySession: {} })
    useServerConnectionStore.setState({
      activeMode: 'remote',
      hostInfo: { hostname: 'Mac-mini', platform: 'darwin', arch: 'arm64' } as never,
    })
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    globalThis.WebSocket = originalWebSocket
    vi.restoreAllMocks()
  })

  it('streams frames in the workspace pane, syncs tab title, and forwards navigation and tab controls', async () => {
    const tabId = useWorkspaceStore.getState().openTarget(SESSION, {
      kind: 'remote-browser',
      remoteTabId: null,
      hostLabel: 'Mac-mini',
    })!
    const tab = useWorkspaceStore.getState().getTab(SESSION, tabId)!
    if (tab.kind !== 'remote-browser') throw new Error('expected remote-browser tab')

    render(<WorkspaceRemoteBrowserTab sessionId={SESSION} tab={tab} active />)

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1)
    })
    const ws = MockWebSocket.instances[0]!
    expect(ws.url).toContain('sessionId=sess-remote-1')

    act(() => {
      ws.onopen?.()
      ws.onmessage?.({
        data: JSON.stringify({
          type: 'status',
          tabId: 'chrome-t-1',
          url: 'https://github.com',
          title: 'GitHub',
          controlState: 'active',
          connected: true,
          canGoBack: true,
          canGoForward: false,
          tabs: [
            { tabId: 'chrome-t-1', url: 'https://github.com', title: 'GitHub', active: true },
            { tabId: 'chrome-t-2', url: 'https://docs.example.com', title: 'Docs', active: false },
          ],
        }),
      })
      ws.onmessage?.({
        data: JSON.stringify({
          type: 'frame',
          tabId: 'chrome-t-1',
          data: 'bGl2ZS1mcmFtZQ==',
          format: 'jpeg',
          width: 1280,
          height: 800,
          url: 'https://github.com',
          title: 'GitHub',
          controlState: 'active',
        }),
      })
    })

    expect(await screen.findByAltText('Remote Browser Live View')).toHaveAttribute(
      'src',
      'data:image/jpeg;base64,bGl2ZS1mcmFtZQ==',
    )
    expect(screen.getByTestId('remote-browser-controlling-banner')).toBeInTheDocument()
    expect(screen.getByTestId('remote-browser-tab-strip')).toHaveTextContent('GitHub')
    expect(screen.getByTestId('remote-browser-tab-strip')).toHaveTextContent('Docs')

    const updatedTab = useWorkspaceStore.getState().getTab(SESSION, tabId)
    expect(updatedTab?.kind === 'remote-browser' && updatedTab.title).toBe('GitHub')
    expect(updatedTab?.kind === 'remote-browser' && updatedTab.remoteTabId).toBe('chrome-t-1')

    // Toolbar navigation commands
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(screen.getByRole('button', { name: 'Reload page' }))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh screen' }))
    fireEvent.click(screen.getByRole('button', { name: 'New remote tab' }))
    fireEvent.click(screen.getByRole('button', { name: 'Docs' }))

    const sentTypes = ws.sent.map((raw) => JSON.parse(raw) as Record<string, unknown>)
    expect(sentTypes.some((m) => m.type === 'back')).toBe(true)
    expect(sentTypes.some((m) => m.type === 'reload')).toBe(true)
    expect(sentTypes.some((m) => m.type === 'refresh')).toBe(true)
    expect(sentTypes.some((m) => m.type === 'new_tab')).toBe(true)
    expect(sentTypes.some((m) => m.type === 'switch_tab' && m.tabId === 'chrome-t-2')).toBe(true)

    // Localhost address normalizes to http:// rather than https://
    const urlInput = screen.getByLabelText('Remote browser URL')
    fireEvent.change(urlInput, { target: { value: 'localhost:3000/app' } })
    fireEvent.submit(urlInput.closest('form')!)
    expect(
      ws.sent.some((raw) => {
        const parsed = JSON.parse(raw) as { type?: string; url?: string }
        return parsed.type === 'navigate' && parsed.url === 'http://localhost:3000/app'
      }),
    ).toBe(true)

    // Surfaces non-fatal action errors instead of silent no-op
    act(() => {
      ws.onmessage?.({
        data: JSON.stringify({
          type: 'status',
          tabId: 'chrome-t-1',
          url: 'https://github.com',
          title: 'GitHub',
          controlState: 'active',
          connected: true,
          actionError: 'Navigation blocked by security policy',
        }),
      })
    })
    expect(screen.getByTestId('remote-browser-action-error')).toHaveTextContent(
      'Navigation blocked by security policy',
    )
  })

  it('offers one-click Launch Remote Chrome recovery when remote Chrome is not running yet', async () => {
    const launchSpy = vi.spyOn(browserUseApi, 'launchManagedChrome').mockResolvedValue({
      ok: true,
      chrome: { mode: 'managed', detectedBrowsers: [] },
      status: {
        enabled: true,
        preferredTarget: 'chrome',
        activeTarget: 'chrome',
        workspaceAvailable: false,
        chrome: { mode: 'managed', detectedBrowsers: [] },
        controlState: 'idle',
        tabs: [],
        config: {
          enabled: true,
          preferredTarget: 'chrome',
          showCursorOverlay: true,
          autoOpenWorkspacePanel: true,
          managedChromeHeadless: false,
        },
      },
    })

    const tabId = useWorkspaceStore.getState().openTarget(SESSION, {
      kind: 'remote-browser',
      remoteTabId: null,
    })!
    const tab = useWorkspaceStore.getState().getTab(SESSION, tabId)!
    if (tab.kind !== 'remote-browser') throw new Error('expected remote-browser tab')

    render(<WorkspaceRemoteBrowserTab sessionId={SESSION} tab={tab} active />)

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1)
    })
    const ws = MockWebSocket.instances[0]!

    act(() => {
      ws.onmessage?.({
        data: JSON.stringify({
          type: 'status',
          tabId: 'active',
          url: '',
          title: '',
          controlState: 'idle',
          connected: false,
          error: 'System Chrome is not connected for live view.',
        }),
      })
      ws.onclose?.()
    })

    const launchBtn = await screen.findByRole('button', { name: 'Launch Remote Chrome' })
    fireEvent.click(launchBtn)

    await waitFor(() => {
      expect(launchSpy).toHaveBeenCalledTimes(1)
      expect(MockWebSocket.instances).toHaveLength(2)
    })
  })
})
