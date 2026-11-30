import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowRight, Check, Hand, LoaderCircle, Monitor, WifiOff } from 'lucide-react'
import { browserUseApi } from '@/api/browserUse'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { useTranslation } from '@/i18n'
import { useBrowserUseStore } from '@/stores/browserUseStore'

type LiveFrameMessage = {
  type: 'frame'
  tabId: string
  data: string
  format: 'jpeg'
  width: number
  height: number
  url: string
  title: string
  controlState: string
}

type LiveStatusMessage = {
  type: 'status'
  tabId: string
  url: string
  title: string
  controlState: string
  connected: boolean
  error?: string
}

type Props = {
  open: boolean
  onClose: () => void
  tabId?: string
  sessionId?: string
  takeoverId?: string
}

export function RemoteBrowserLiveViewModal({
  open,
  onClose,
  tabId,
  sessionId,
  takeoverId,
}: Props) {
  const t = useTranslation()
  const wsRef = useRef<WebSocket | null>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const composingRef = useRef(false)
  const urlFocusedRef = useRef(false)
  const lastServerUrlRef = useRef('')

  const [connected, setConnected] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [frameSrc, setFrameSrc] = useState<string | null>(null)
  const [frameSize, setFrameSize] = useState<{ width: number; height: number }>({ width: 1280, height: 800 })
  const [urlInput, setUrlInput] = useState('')
  const [pageTitle, setPageTitle] = useState('')
  const [controlState, setControlState] = useState<string>('idle')
  const [resuming, setResuming] = useState(false)

  const sendMessage = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current
    if (!ws || ws.readyState !== WebSocket.OPEN) return
    ws.send(JSON.stringify(payload))
  }, [])

  useEffect(() => {
    if (!open) return
    setConnected(false)
    setError(null)
    setFrameSrc(null)
    lastServerUrlRef.current = ''

    const wsUrl = browserUseApi.buildLiveViewWsUrl(tabId)
    const ws = new WebSocket(wsUrl)
    wsRef.current = ws

    ws.onopen = () => {
      setConnected(true)
      setError(null)
    }

    const syncUrlFromServer = (nextUrl: string | undefined) => {
      if (!nextUrl || nextUrl === lastServerUrlRef.current) return
      lastServerUrlRef.current = nextUrl
      if (!urlFocusedRef.current) {
        setUrlInput(nextUrl)
      }
    }

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as LiveFrameMessage | LiveStatusMessage
        if (msg.type === 'frame') {
          setFrameSrc(`data:image/jpeg;base64,${msg.data}`)
          if (msg.width > 0 && msg.height > 0) {
            setFrameSize({ width: msg.width, height: msg.height })
          }
          syncUrlFromServer(msg.url)
          if (msg.title) setPageTitle(msg.title)
          setControlState(msg.controlState)
          setConnected(true)
          setError(null)
        } else if (msg.type === 'status') {
          setConnected(msg.connected)
          syncUrlFromServer(msg.url)
          if (msg.title) setPageTitle(msg.title)
          setControlState(msg.controlState)
          if (msg.error) setError(msg.error)
        }
      } catch {
        // ignore malformed frame
      }
    }

    ws.onerror = () => {
      setConnected(false)
      setError(t('browserUse.liveView.connectionError'))
    }

    ws.onclose = () => {
      setConnected(false)
    }

    return () => {
      wsRef.current = null
      try {
        ws.close()
      } catch {
        // ignore
      }
    }
  }, [open, tabId, t])

  const mapPointerCoords = (event: React.MouseEvent<HTMLImageElement>) => {
    const el = imgRef.current
    if (!el) return null
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    // Account for `object-contain` letterboxing so clicks map accurately to the
    // painted viewport even when the container aspect ratio differs from the frame.
    const naturalW = el.naturalWidth > 0 ? el.naturalWidth : frameSize.width
    const naturalH = el.naturalHeight > 0 ? el.naturalHeight : frameSize.height
    const boxAspect = rect.width / rect.height
    const imgAspect = naturalW > 0 && naturalH > 0 ? naturalW / naturalH : boxAspect
    let drawW = rect.width
    let drawH = rect.height
    let offsetX = 0
    let offsetY = 0
    if (boxAspect > imgAspect) {
      drawW = rect.height * imgAspect
      offsetX = (rect.width - drawW) / 2
    } else if (boxAspect < imgAspect) {
      drawH = rect.width / imgAspect
      offsetY = (rect.height - drawH) / 2
    }
    const relX = (event.clientX - rect.left - offsetX) / drawW
    const relY = (event.clientY - rect.top - offsetY) / drawH
    return {
      x: Math.max(0, Math.min(frameSize.width, relX * frameSize.width)),
      y: Math.max(0, Math.min(frameSize.height, relY * frameSize.height)),
    }
  }

  const buttonName = (button: number): 'left' | 'middle' | 'right' => {
    if (button === 2) return 'right'
    if (button === 1) return 'middle'
    return 'left'
  }

  const computeModifiers = (event: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) =>
    (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0)

  const handleMouse = (eventType: 'mousePressed' | 'mouseReleased' | 'mouseMoved', event: React.MouseEvent<HTMLImageElement>) => {
    const coords = mapPointerCoords(event)
    if (!coords) return
    if (eventType === 'mousePressed') {
      event.currentTarget.focus()
    }
    sendMessage({
      type: 'mouse',
      eventType,
      x: coords.x,
      y: coords.y,
      button: buttonName(event.button),
      clickCount: eventType === 'mouseMoved' ? 0 : 1,
      modifiers: computeModifiers(event),
    })
  }

  const handleWheel = (event: React.WheelEvent<HTMLImageElement>) => {
    const coords = mapPointerCoords(event)
    if (!coords) return
    sendMessage({
      type: 'wheel',
      x: coords.x,
      y: coords.y,
      deltaX: event.deltaX,
      deltaY: event.deltaY,
    })
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (composingRef.current) return
    if (event.target instanceof HTMLInputElement) return
    if (event.key === 'Escape') return
    // Let native Cmd/Ctrl+V fire `onPaste` so we can forward the local clipboard
    // text into remote Chrome via `Input.insertText` instead of pasting an empty
    // remote clipboard.
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'v') return
    event.preventDefault()
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      sendMessage({ type: 'text', text: event.key })
      return
    }
    sendMessage({
      type: 'key',
      eventType: 'keyDown',
      key: event.key,
      code: event.code,
      ...(event.key === 'Enter' ? { text: '\r' } : {}),
      windowsVirtualKeyCode: event.keyCode,
      modifiers: computeModifiers(event),
    })
  }

  const handlePaste = (event: React.ClipboardEvent<HTMLDivElement>) => {
    if (event.target instanceof HTMLInputElement) return
    const text = event.clipboardData.getData('text')
    if (!text) return
    event.preventDefault()
    sendMessage({ type: 'text', text })
  }

  const handleKeyUp = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (composingRef.current || event.target instanceof HTMLInputElement) return
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) return
    sendMessage({
      type: 'key',
      eventType: 'keyUp',
      key: event.key,
      code: event.code,
      windowsVirtualKeyCode: event.keyCode,
      modifiers: computeModifiers(event),
    })
  }

  const handleNavigate = (event: React.FormEvent) => {
    event.preventDefault()
    const raw = urlInput.trim()
    if (!raw) return
    const normalized = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
    sendMessage({ type: 'navigate', url: normalized })
  }

  const handleTakeover = () => {
    sendMessage({ type: 'takeover', sessionId, reason: 'user_requested' })
  }

  const handleResume = async () => {
    if (!sessionId) return
    setResuming(true)
    try {
      await useBrowserUseStore.getState().resumeTakeover(sessionId, takeoverId)
      onClose()
    } finally {
      setResuming(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={pageTitle ? `${t('browserUse.liveView.title')} · ${pageTitle}` : t('browserUse.liveView.title')}
      width={920}
      footer={(
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-[var(--color-text-tertiary)]">
            {t('browserUse.liveView.interactiveHint')}
          </span>
          <div className="flex items-center gap-2">
            {sessionId && controlState !== 'takeover' && (
              <Button
                variant="secondary"
                size="sm"
                icon={<Hand size={13} strokeWidth={1.75} aria-hidden="true" />}
                onClick={handleTakeover}
              >
                {t('browserUse.overlay.takeover')}
              </Button>
            )}
            {sessionId && controlState === 'takeover' && (
              <Button
                variant="primary"
                size="sm"
                loading={resuming}
                icon={<Check size={13} strokeWidth={1.75} aria-hidden="true" />}
                onClick={() => { void handleResume() }}
              >
                {t('browserUse.overlay.resume')}
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={onClose}>
              {t('common.close')}
            </Button>
          </div>
        </div>
      )}
    >
      <div
        className="flex flex-col gap-3"
        onKeyDown={handleKeyDown}
        onKeyUp={handleKeyUp}
        onPaste={handlePaste}
        onCompositionStart={() => { composingRef.current = true }}
        onCompositionEnd={(event) => {
          composingRef.current = false
          if (event.data) sendMessage({ type: 'text', text: event.data })
        }}
      >
        <form onSubmit={handleNavigate} className="flex items-center gap-2">
          <Badge tone={connected ? 'success' : 'warning'} size="xs" pill={false}>
            {connected ? t('browserUse.liveView.connected') : t('browserUse.liveView.connecting')}
          </Badge>
          <Input
            value={urlInput}
            onFocus={() => { urlFocusedRef.current = true }}
            onBlur={() => { urlFocusedRef.current = false }}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder={t('browserUse.liveView.urlPlaceholder')}
            aria-label={t('browserUse.liveView.urlLabel')}
            className="flex-1 font-mono text-xs"
          />
          <Button
            type="submit"
            variant="secondary"
            size="sm"
            disabled={!connected}
            icon={<ArrowRight size={13} strokeWidth={1.75} aria-hidden="true" />}
          >
            {t('browserUse.liveView.goBtn')}
          </Button>
        </form>

        <div className="relative flex min-h-[420px] items-center justify-center overflow-hidden rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-container)]">
          {frameSrc ? (
            <img
              ref={imgRef}
              src={frameSrc}
              alt={t('browserUse.liveView.title')}
              tabIndex={0}
              draggable={false}
              onMouseDown={(e) => handleMouse('mousePressed', e)}
              onMouseUp={(e) => handleMouse('mouseReleased', e)}
              onWheel={handleWheel}
              onContextMenu={(e) => e.preventDefault()}
              className="max-h-[62vh] w-full cursor-pointer select-none object-contain focus:outline-none"
            />
          ) : error ? (
            <div className="flex flex-col items-center gap-2 p-6 text-center text-xs text-[var(--color-text-secondary)]">
              <WifiOff size={20} strokeWidth={1.75} className="text-[var(--color-error)]" aria-hidden="true" />
              <span>{error}</span>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-2 p-6 text-xs text-[var(--color-text-tertiary)]">
              <LoaderCircle size={18} strokeWidth={1.75} className="animate-spin" aria-hidden="true" />
              <span className="inline-flex items-center gap-1.5">
                <Monitor size={13} strokeWidth={1.75} aria-hidden="true" />
                {t('browserUse.liveView.waitingFrame')}
              </span>
            </div>
          )}
        </div>
      </div>
    </Modal>
  )
}
