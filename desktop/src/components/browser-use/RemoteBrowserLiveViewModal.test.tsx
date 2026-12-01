import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { browserUseApi } from '@/api/browserUse'
import { useBrowserUseStore } from '@/stores/browserUseStore'
import { RemoteBrowserLiveViewModal } from './RemoteBrowserLiveViewModal'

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

describe('RemoteBrowserLiveViewModal', () => {
  const originalWebSocket = globalThis.WebSocket

  beforeEach(() => {
    window.localStorage.setItem('cc-haha-locale', 'en')
    MockWebSocket.instances = []
    vi.stubGlobal('WebSocket', MockWebSocket)
    vi.spyOn(browserUseApi, 'resolveLiveViewWsUrl').mockResolvedValue('ws://127.0.0.1:3456/ws/browser-use-live/tab-1?ticket=wst_demo')
    vi.spyOn(browserUseApi, 'buildLiveViewWsUrl').mockReturnValue('ws://127.0.0.1:3456/ws/browser-use-live/tab-1?token=test')
    vi.spyOn(browserUseApi, 'resumeTakeover').mockResolvedValue({ ok: true, controlState: 'active' } as never)
    useBrowserUseStore.getState().reset()
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    globalThis.WebSocket = originalWebSocket
    vi.restoreAllMocks()
  })

  it('connects to the live-view WebSocket, renders streamed frames, navigates, and forwards clicks', async () => {
    render(
      <RemoteBrowserLiveViewModal
        open
        onClose={() => {}}
        tabId="tab-1"
        sessionId="sess-1"
        takeoverId="tk-1"
      />,
    )

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1)
    })
    const ws = MockWebSocket.instances[0]!
    expect(ws.url).toContain('?ticket=wst_demo')

    act(() => {
      ws.onopen?.()
      ws.onmessage?.({
        data: JSON.stringify({
          type: 'frame',
          tabId: 'tab-1',
          data: 'ZmFrZS1qcGVn',
          format: 'jpeg',
          width: 1280,
          height: 800,
          url: 'https://example.com/login',
          title: 'Sign in',
          controlState: 'takeover',
        }),
      })
    })

    const img = await screen.findByAltText('Remote Browser Live View')
    expect(img).toHaveAttribute('src', 'data:image/jpeg;base64,ZmFrZS1qcGVn')

    const urlInput = screen.getByLabelText(/Remote browser URL/i)
    // Focused URL bar must not be overwritten by subsequent 30fps frames
    fireEvent.focus(urlInput)
    fireEvent.change(urlInput, { target: { value: 'https://example.com/dashboard' } })
    act(() => {
      ws.onmessage?.({
        data: JSON.stringify({
          type: 'frame',
          tabId: 'tab-1',
          data: 'ZmFrZS1qcGVn',
          format: 'jpeg',
          width: 1280,
          height: 800,
          url: 'https://example.com/login',
          title: 'Sign in',
          controlState: 'takeover',
        }),
      })
    })
    expect(urlInput).toHaveValue('https://example.com/dashboard')
    fireEvent.submit(urlInput.closest('form')!)
    fireEvent.blur(urlInput)

    expect(ws.sent.some((payload) => {
      const parsed = JSON.parse(payload) as { type: string; url?: string }
      return parsed.type === 'navigate' && parsed.url === 'https://example.com/dashboard'
    })).toBe(true)

    // Enter includes text:'\r' for form submission, and paste forwards clipboard text
    const container = img.closest('div')!.parentElement!
    fireEvent.keyDown(container, { key: 'Enter', code: 'Enter', keyCode: 13 })
    expect(ws.sent.some((payload) => {
      const parsed = JSON.parse(payload) as { type: string; key?: string; text?: string }
      return parsed.type === 'key' && parsed.key === 'Enter' && parsed.text === '\r'
    })).toBe(true)

    fireEvent.paste(container, {
      clipboardData: { getData: () => 'OTP-998877' },
    })
    expect(ws.sent.some((payload) => {
      const parsed = JSON.parse(payload) as { type: string; text?: string }
      return parsed.type === 'text' && parsed.text === 'OTP-998877'
    })).toBe(true)

    // object-contain letterbox click mapping: 1000x400 box displaying 1280x800 (1.6 aspect)
    // draws 640x400 centered with 180px left/right bars -> click at clientX=500 (center) maps to x=640
    vi.spyOn(img, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 1000,
      height: 400,
      right: 1000,
      bottom: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })
    fireEvent.mouseDown(img, { clientX: 180, clientY: 200, button: 0 })
    expect(ws.sent.some((payload) => {
      const parsed = JSON.parse(payload) as { type: string; eventType?: string; x?: number; y?: number }
      return parsed.type === 'mouse' && parsed.eventType === 'mousePressed' && Math.round(parsed.x ?? -1) === 0 && Math.round(parsed.y ?? -1) === 400
    })).toBe(true)

    // Dragging emits mouseMoved (slider CAPTCHA support) and mouseUp ends drag
    fireEvent.mouseMove(img, { clientX: 500, clientY: 200, button: 0 })
    expect(ws.sent.some((payload) => {
      const parsed = JSON.parse(payload) as { type: string; eventType?: string; x?: number; y?: number }
      return parsed.type === 'mouse' && parsed.eventType === 'mouseMoved' && Math.round(parsed.x ?? -1) === 640 && Math.round(parsed.y ?? -1) === 400
    })).toBe(true)
    fireEvent.mouseUp(img, { clientX: 500, clientY: 200, button: 0 })
    expect(ws.sent.some((payload) => {
      const parsed = JSON.parse(payload) as { type: string; eventType?: string }
      return parsed.type === 'mouse' && parsed.eventType === 'mouseReleased'
    })).toBe(true)

    // Chinese IME composition inside URL input must NOT leak Input.insertText into remote page
    const sentBeforeIme = ws.sent.length
    fireEvent.compositionStart(urlInput)
    fireEvent.compositionEnd(urlInput, { data: '中文地址' })
    expect(ws.sent.slice(sentBeforeIme)).toEqual([])

    // Closing the WebSocket displays disconnect overlay with 1-click Retry that opens a fresh socket
    act(() => {
      ws.onclose?.()
    })
    const overlay = screen.getByTestId('live-view-disconnected-overlay')
    expect(overlay).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Retry/i }))
    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(2)
    })

    const resumeBtn = screen.getByRole('button', { name: /Done, continue/i })
    fireEvent.click(resumeBtn)
    await waitFor(() => {
      expect(browserUseApi.resumeTakeover).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 'sess-1',
          takeoverId: 'tk-1',
        }),
      )
    })
  })

  it('falls back to buildLiveViewWsUrl when resolveLiveViewWsUrl fails', async () => {
    vi.spyOn(browserUseApi, 'resolveLiveViewWsUrl').mockRejectedValueOnce(new Error('ticket endpoint unavailable'))

    render(
      <RemoteBrowserLiveViewModal
        open
        onClose={() => {}}
        tabId="tab-fallback"
      />,
    )

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1)
    })
    expect(browserUseApi.buildLiveViewWsUrl).toHaveBeenCalledWith('tab-fallback')
    expect(MockWebSocket.instances[0]!.url).toBe('ws://127.0.0.1:3456/ws/browser-use-live/tab-1?token=test')
  })
})
