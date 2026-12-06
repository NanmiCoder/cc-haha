import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  Globe,
  Hand,
  LoaderCircle,
  Monitor,
  Plus,
  RefreshCw,
  Rocket,
  RotateCw,
  Settings,
  WifiOff,
  X,
} from 'lucide-react'
import { browserUseApi } from '@/api/browserUse'
import { Badge, StatusDot } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { CopyButton } from '@/components/ui/CopyButton'
import { IconButton } from '@/components/ui/IconButton'
import { Input } from '@/components/ui/Input'
import { useTranslation } from '@/i18n'
import {
  buildRemoteBrowserInstallCommand,
  isNoChromiumBrowserError,
} from '@/lib/remoteBrowserInstallCommand'
import { useBrowserUseStore } from '@/stores/browserUseStore'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { SETTINGS_TAB_ID, useTabStore } from '@/stores/tabStore'
import { useUIStore } from '@/stores/uiStore'

export type RemoteBrowserLiveTabItem = {
  tabId: string
  url: string
  title: string
  active: boolean
}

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
  canGoBack?: boolean
  canGoForward?: boolean
  tabs?: RemoteBrowserLiveTabItem[]
  error?: string
  actionError?: string
}

export type RemoteBrowserLiveViewMeta = {
  tabId: string
  url: string
  title: string
  controlState: string
  connected: boolean
}

export type RemoteBrowserLiveControlHandle = {
  takeover: () => void
  resume: () => Promise<void>
}

export type RemoteBrowserLiveViewProps = {
  active: boolean
  variant?: 'workspace' | 'modal'
  tabId?: string
  sessionId?: string
  takeoverId?: string
  hostLabel?: string | null
  onMetaChange?: (meta: RemoteBrowserLiveViewMeta) => void
  onResumed?: () => void
  controlRef?: MutableRefObject<RemoteBrowserLiveControlHandle | null>
}

const CHROME_NOT_CONNECTED_RE = /not connected|chrome_not_connected|no active chrome tab/i

function normalizeLiveUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (trimmed === 'about:blank') return 'about:blank'
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  if (/^(?:localhost|127\.0\.0\.1|\[::1\]|(?:\d{1,3}\.){3}\d{1,3})(?::\d+)?(?:\/|$)/i.test(trimmed)) {
    return `http://${trimmed}`
  }
  return `https://${trimmed}`
}

function formatTabChipLabel(tab: RemoteBrowserLiveTabItem, blankLabel: string): string {
  const title = tab.title.trim()
  if (title && title !== 'about:blank') return title
  if (tab.url && tab.url !== 'about:blank') {
    try {
      return new URL(tab.url).host || tab.url
    } catch {
      return tab.url
    }
  }
  return blankLabel
}

function isLocalUiControl(target: EventTarget | null, imgEl: HTMLImageElement | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (imgEl && target === imgEl) return false
  return Boolean(
    target.closest('input, textarea, select, button, a, [role="button"], [role="menuitem"], [role="tab"]'),
  )
}

export function RemoteBrowserLiveView({
  active,
  variant = 'workspace',
  tabId,
  sessionId,
  takeoverId,
  hostLabel,
  onMetaChange,
  onResumed,
  controlRef,
}: RemoteBrowserLiveViewProps) {
  const t = useTranslation()
  const wsRef = useRef<WebSocket | null>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const composingRef = useRef(false)
  const urlFocusedRef = useRef(false)
  const lastServerUrlRef = useRef('')
  const lastPageTitleRef = useRef('')
  const isDraggingRef = useRef(false)
  const lastDragMoveAtRef = useRef(0)
  const lastHoverMoveAtRef = useRef(0)
  const activeRemoteTabIdRef = useRef(tabId?.trim() || '')
  const desiredTabIdRef = useRef(tabId)
  const onMetaChangeRef = useRef(onMetaChange)
  onMetaChangeRef.current = onMetaChange

  const [connected, setConnected] = useState(false)
  const [disconnected, setDisconnected] = useState(false)
  const [reconnectAttempt, setReconnectAttempt] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [frameSrc, setFrameSrc] = useState<string | null>(null)
  const [frameSize, setFrameSize] = useState<{ width: number; height: number }>({ width: 1280, height: 800 })
  const [urlInput, setUrlInput] = useState('')
  const [pageTitle, setPageTitle] = useState('')
  const [controlState, setControlState] = useState<string>('idle')
  const [canGoBack, setCanGoBack] = useState(false)
  const [canGoForward, setCanGoForward] = useState(false)
  const [remoteTabs, setRemoteTabs] = useState<RemoteBrowserLiveTabItem[]>([])
  const [activeRemoteTabId, setActiveRemoteTabId] = useState<string>(tabId?.trim() || '')
  const [resuming, setResuming] = useState(false)
  const [aborting, setAborting] = useState(false)
  const [launchingChrome, setLaunchingChrome] = useState(false)
  const [clickRipple, setClickRipple] = useState<{ x: number; y: number; seq: number } | null>(null)

  const sessionTakeover = useBrowserUseStore((state) =>
    sessionId ? state.takeoverBySession[sessionId] ?? null : null,
  )
  const takeoverPending = sessionTakeover?.status === 'pending'
  const effectiveControlState = takeoverPending ? 'takeover' : controlState
  const takeoverPendingRef = useRef(takeoverPending)
  takeoverPendingRef.current = takeoverPending
  const effectiveControlStateRef = useRef(effectiveControlState)
  effectiveControlStateRef.current = effectiveControlState
  const effectiveTakeoverId = takeoverId ?? sessionTakeover?.takeoverId

  const sendMessage = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current
    if (!ws || ws.readyState !== WebSocket.OPEN) return
    ws.send(JSON.stringify(payload))
  }, [])

  // Keep latest desired tabId across async ticket fetch / WS handshake
  desiredTabIdRef.current = tabId

  // Propagate takeover state transitions from useBrowserUseStore into modal/tab parents
  // even when no new WebSocket status packet arrives immediately.
  useEffect(() => {
    if (!active) return
    onMetaChangeRef.current?.({
      tabId: activeRemoteTabIdRef.current,
      url: lastServerUrlRef.current,
      title: lastPageTitleRef.current,
      controlState: effectiveControlState,
      connected,
    })
  }, [active, effectiveControlState, connected])

  // If the caller updates `tabId` while already connected to a different remote
  // tab (e.g., agent opened a new tab), switch in place without tearing down the WS.
  useEffect(() => {
    if (!active || !tabId || tabId === 'active') return
    if (tabId === activeRemoteTabIdRef.current) return
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      sendMessage({ type: 'switch_tab', tabId })
    }
  }, [active, tabId, sendMessage])

  useEffect(() => {
    if (!active) return
    let disposed = false
    setConnected(false)
    setDisconnected(false)
    setError(null)
    setActionError(null)
    if (reconnectAttempt === 0) {
      setFrameSrc(null)
    }
    lastServerUrlRef.current = ''
    lastPageTitleRef.current = ''

    const syncUrlFromServer = (nextUrl: string | undefined) => {
      if (!nextUrl || nextUrl === lastServerUrlRef.current) return
      lastServerUrlRef.current = nextUrl
      if (!urlFocusedRef.current) {
        setUrlInput(nextUrl)
      }
    }

    const connect = async () => {
      const requestedTab = desiredTabIdRef.current
      let wsUrl: string
      try {
        if (typeof browserUseApi.resolveLiveViewWsUrl === 'function') {
          wsUrl = sessionId
            ? await browserUseApi.resolveLiveViewWsUrl(requestedTab, { sessionId })
            : await browserUseApi.resolveLiveViewWsUrl(requestedTab)
        } else {
          wsUrl = sessionId
            ? browserUseApi.buildLiveViewWsUrl(requestedTab, { sessionId })
            : browserUseApi.buildLiveViewWsUrl(requestedTab)
        }
      } catch {
        wsUrl = sessionId
          ? browserUseApi.buildLiveViewWsUrl(requestedTab, { sessionId })
          : browserUseApi.buildLiveViewWsUrl(requestedTab)
      }
      if (disposed) return

      const ws = new WebSocket(wsUrl)
      wsRef.current = ws

      ws.onopen = () => {
        if (disposed) return
        setConnected(true)
        setDisconnected(false)
        setError(null)
        // Reconcile any tabId update that arrived while resolving the WS ticket
        // or while the socket was still in CONNECTING state.
        const latestDesired = desiredTabIdRef.current
        if (
          latestDesired &&
          latestDesired !== 'active' &&
          latestDesired !== requestedTab &&
          latestDesired !== activeRemoteTabIdRef.current
        ) {
          ws.send(JSON.stringify({ type: 'switch_tab', tabId: latestDesired }))
        }
      }

      ws.onmessage = (event) => {
        if (disposed) return
        try {
          const msg = JSON.parse(String(event.data)) as LiveFrameMessage | LiveStatusMessage
          if (msg.type === 'frame') {
            setFrameSrc(`data:image/jpeg;base64,${msg.data}`)
            if (msg.width > 0 && msg.height > 0) {
              setFrameSize({ width: msg.width, height: msg.height })
            }
            if (msg.tabId) {
              activeRemoteTabIdRef.current = msg.tabId
              setActiveRemoteTabId(msg.tabId)
            }
            syncUrlFromServer(msg.url)
            if (msg.title) {
              lastPageTitleRef.current = msg.title
              setPageTitle(msg.title)
            }
            setControlState(msg.controlState)
            const mergedControlState = takeoverPendingRef.current ? 'takeover' : msg.controlState
            setConnected(true)
            setDisconnected(false)
            setError(null)
            onMetaChangeRef.current?.({
              tabId: msg.tabId,
              url: msg.url,
              title: msg.title,
              controlState: mergedControlState,
              connected: true,
            })
          } else if (msg.type === 'status') {
            setConnected(msg.connected)
            if (!msg.connected) setDisconnected(true)
            if (msg.tabId) {
              activeRemoteTabIdRef.current = msg.tabId
              setActiveRemoteTabId(msg.tabId)
            }
            syncUrlFromServer(msg.url)
            if (msg.title) {
              lastPageTitleRef.current = msg.title
              setPageTitle(msg.title)
            }
            if (msg.controlState) setControlState(msg.controlState)
            if (typeof msg.canGoBack === 'boolean') setCanGoBack(msg.canGoBack)
            if (typeof msg.canGoForward === 'boolean') setCanGoForward(msg.canGoForward)
            if (Array.isArray(msg.tabs)) setRemoteTabs(msg.tabs)
            if (msg.error) setError(msg.error)
            if (msg.actionError) setActionError(msg.actionError)
            const nextControl = msg.controlState || effectiveControlStateRef.current
            const mergedControlState = takeoverPendingRef.current ? 'takeover' : nextControl
            onMetaChangeRef.current?.({
              tabId: msg.tabId || activeRemoteTabIdRef.current,
              url: msg.url || lastServerUrlRef.current,
              title: msg.title || lastPageTitleRef.current,
              controlState: mergedControlState,
              connected: msg.connected,
            })
          }
        } catch {
          // ignore malformed frame
        }
      }

      ws.onerror = () => {
        if (disposed) return
        setConnected(false)
        setDisconnected(true)
        setError((prev) => prev || t('browserUse.liveView.connectionError'))
        onMetaChangeRef.current?.({
          tabId: activeRemoteTabIdRef.current,
          url: lastServerUrlRef.current,
          title: lastPageTitleRef.current,
          controlState: effectiveControlStateRef.current,
          connected: false,
        })
      }

      ws.onclose = () => {
        if (disposed) return
        setConnected(false)
        setDisconnected(true)
        onMetaChangeRef.current?.({
          tabId: activeRemoteTabIdRef.current,
          url: lastServerUrlRef.current,
          title: lastPageTitleRef.current,
          controlState: effectiveControlStateRef.current,
          connected: false,
        })
      }
    }

    void connect()

    return () => {
      disposed = true
      isDraggingRef.current = false
      const activeWs = wsRef.current
      wsRef.current = null
      try {
        activeWs?.close()
      } catch {
        // ignore
      }
    }
  }, [active, sessionId, reconnectAttempt, t])

  // Prevent mouse wheel over the live browser stage from scrolling parent panes.
  useEffect(() => {
    const stage = stageRef.current
    if (!stage || !active) return
    const onNativeWheel = (event: WheelEvent) => {
      if (imgRef.current && stage.contains(event.target as Node)) {
        event.preventDefault()
      }
    }
    stage.addEventListener('wheel', onNativeWheel, { passive: false })
    return () => {
      stage.removeEventListener('wheel', onNativeWheel)
    }
  }, [active])

  // Auto-clear local click ripple indicator.
  useEffect(() => {
    if (!clickRipple) return
    const timer = window.setTimeout(() => setClickRipple(null), 320)
    return () => window.clearTimeout(timer)
  }, [clickRipple])

  const mapPointerCoords = (
    event: React.MouseEvent<HTMLImageElement>,
    options?: { allowOutside?: boolean },
  ) => {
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
    if (!options?.allowOutside && (relX < 0 || relX > 1 || relY < 0 || relY > 1)) {
      return null
    }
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

  const handleMouse = (
    eventType: 'mousePressed' | 'mouseReleased' | 'mouseMoved',
    event: React.MouseEvent<HTMLImageElement>,
  ) => {
    const allowOutside = eventType !== 'mousePressed'
    const coords = mapPointerCoords(event, { allowOutside })
    if (!coords) return
    if (eventType === 'mousePressed') {
      isDraggingRef.current = true
      lastDragMoveAtRef.current = 0
      event.currentTarget.focus()
      const stageRect = stageRef.current?.getBoundingClientRect()
      if (stageRect && stageRect.width > 0 && stageRect.height > 0) {
        setClickRipple({
          x: event.clientX - stageRect.left,
          y: event.clientY - stageRect.top,
          seq: Date.now(),
        })
      }
    } else if (eventType === 'mouseMoved') {
      const now = Date.now()
      if (isDraggingRef.current) {
        if (now - lastDragMoveAtRef.current < 24) return
        lastDragMoveAtRef.current = now
      } else {
        if (!connected || now - lastHoverMoveAtRef.current < 80) return
        lastHoverMoveAtRef.current = now
      }
    } else if (eventType === 'mouseReleased') {
      if (!isDraggingRef.current) return
      isDraggingRef.current = false
    }
    const clickCount = eventType === 'mouseMoved'
      ? 0
      : Math.max(1, Math.min(3, event.detail || 1))
    sendMessage({
      type: 'mouse',
      eventType,
      x: coords.x,
      y: coords.y,
      button: buttonName(event.button),
      clickCount,
      modifiers: computeModifiers(event),
    })
  }

  const handleReconnect = () => {
    setError(null)
    setActionError(null)
    setDisconnected(false)
    setReconnectAttempt((prev) => prev + 1)
  }

  const handleLaunchRemoteChrome = async () => {
    setLaunchingChrome(true)
    setError(null)
    setActionError(null)
    try {
      const result = await browserUseApi.launchManagedChrome()
      useBrowserUseStore.getState().applyStatus(result.status)
      if (!result.ok) {
        setError(result.error ?? result.chrome.error ?? t('settings.browserUse.chromeLaunchFailed'))
        return
      }
      handleReconnect()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('settings.browserUse.chromeLaunchFailed'))
    } finally {
      setLaunchingChrome(false)
    }
  }

  const handleOpenSettings = () => {
    useUIStore.getState().setPendingSettingsTab('browserUse')
    useTabStore.getState().openTab(SETTINGS_TAB_ID, 'Settings', 'settings')
  }

  const handleWheel = (event: React.WheelEvent<HTMLImageElement>) => {
    const coords = mapPointerCoords(event, { allowOutside: true })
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
    if (isLocalUiControl(event.target, imgRef.current)) return
    if (event.key === 'Escape' && variant === 'modal') return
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
    if (isLocalUiControl(event.target, imgRef.current)) return
    const text = event.clipboardData.getData('text')
    if (!text) return
    event.preventDefault()
    sendMessage({ type: 'text', text })
  }

  const handleKeyUp = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (composingRef.current || isLocalUiControl(event.target, imgRef.current)) return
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
    const normalized = normalizeLiveUrl(urlInput)
    if (!normalized) return
    setActionError(null)
    sendMessage({ type: 'navigate', url: normalized })
  }

  const handleTakeover = useCallback(() => {
    setActionError(null)
    sendMessage({ type: 'takeover', sessionId, reason: 'user_requested' })
  }, [sendMessage, sessionId])

  const handleResume = useCallback(async () => {
    if (!sessionId) return
    setResuming(true)
    try {
      await useBrowserUseStore.getState().resumeTakeover(sessionId, effectiveTakeoverId)
      onResumed?.()
    } finally {
      setResuming(false)
    }
  }, [sessionId, effectiveTakeoverId, onResumed])

  const handleAbortTakeover = useCallback(async () => {
    if (!sessionId) return
    setAborting(true)
    try {
      await useBrowserUseStore.getState().abortTakeover(sessionId, effectiveTakeoverId, 'user_cancelled')
    } finally {
      setAborting(false)
    }
  }, [sessionId, effectiveTakeoverId])

  useEffect(() => {
    if (!controlRef) return
    controlRef.current = {
      takeover: handleTakeover,
      resume: handleResume,
    }
    return () => {
      controlRef.current = null
    }
  }, [controlRef, handleTakeover, handleResume])

  const hostInfo = useServerConnectionStore((state) => state.hostInfo)
  const resolvedHostLabel = hostLabel ?? hostInfo?.hostname ?? null
  const isMissingBrowserError = isNoChromiumBrowserError(error)
  const isChromeNotRunningError = Boolean(error && CHROME_NOT_CONNECTED_RE.test(error)) && !isMissingBrowserError
  const installBrowserCommand = buildRemoteBrowserInstallCommand(hostInfo)
  const isWorkspace = variant === 'workspace'
  const showTabBar = connected && (isWorkspace ? remoteTabs.length > 0 : remoteTabs.length > 1)

  return (
    <div
      data-testid={isWorkspace ? 'workspace-remote-browser-view' : 'remote-browser-live-view'}
      className={isWorkspace ? 'flex min-h-0 flex-1 flex-col bg-[var(--color-surface)]' : 'flex flex-col gap-3'}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onPaste={handlePaste}
      onCompositionStart={(event) => {
        if (isLocalUiControl(event.target, imgRef.current)) return
        composingRef.current = true
      }}
      onCompositionEnd={(event) => {
        if (isLocalUiControl(event.target, imgRef.current)) return
        composingRef.current = false
        if (event.data) sendMessage({ type: 'text', text: event.data })
      }}
    >
      {/* Top browser navigation toolbar */}
      <form
        onSubmit={handleNavigate}
        className={
          isWorkspace
            ? 'flex h-10 shrink-0 items-center gap-1 border-b border-[var(--color-border)] bg-[var(--color-surface)] px-2'
            : 'flex items-center gap-2'
        }
      >
        <div className="flex shrink-0 items-center gap-0.5">
          <IconButton
            icon={<ArrowLeft size={15} strokeWidth={1.75} />}
            label={t('browserUse.liveView.back')}
            size="sm"
            tone="muted"
            disabled={!connected || !canGoBack}
            onClick={() => sendMessage({ type: 'back' })}
          />
          <IconButton
            icon={<ArrowRight size={15} strokeWidth={1.75} />}
            label={t('browserUse.liveView.forward')}
            size="sm"
            tone="muted"
            disabled={!connected || !canGoForward}
            onClick={() => sendMessage({ type: 'forward' })}
          />
          <IconButton
            icon={<RotateCw size={14} strokeWidth={1.75} />}
            label={t('browserUse.liveView.reload')}
            size="sm"
            tone="muted"
            disabled={!connected}
            onClick={() => sendMessage({ type: 'reload' })}
          />
        </div>

        <Badge tone={connected ? 'success' : disconnected ? 'danger' : 'warning'} size="xs" pill={false}>
          {connected
            ? t('browserUse.liveView.connected')
            : disconnected
              ? t('status.disconnected')
              : t('browserUse.liveView.connecting')}
        </Badge>

        {isWorkspace && hostLabel ? (
          <Badge tone="neutral" size="xs" pill={false}>
            {hostLabel}
          </Badge>
        ) : null}

        <Input
          value={urlInput}
          onFocus={() => { urlFocusedRef.current = true }}
          onBlur={() => { urlFocusedRef.current = false }}
          onChange={(e) => setUrlInput(e.target.value)}
          placeholder={t('browserUse.liveView.urlPlaceholder')}
          aria-label={t('browserUse.liveView.urlLabel')}
          className="min-w-0 flex-1 font-mono text-xs"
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

        <IconButton
          icon={<RefreshCw size={14} strokeWidth={1.75} />}
          label={t('browserUse.liveView.refreshFrame')}
          size="sm"
          tone="muted"
          disabled={!connected}
          onClick={() => sendMessage({ type: 'refresh' })}
        />
      </form>

      {/* Remote Chrome tab switcher strip */}
      {showTabBar ? (
        <div
          data-testid="remote-browser-tab-strip"
          className={
            isWorkspace
              ? 'flex h-8 shrink-0 items-center gap-1 overflow-x-auto border-b border-[var(--color-border)] bg-[var(--color-surface-container-lowest)] px-2'
              : 'flex items-center gap-1 overflow-x-auto rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-container-lowest)] px-1.5 py-1'
          }
        >
          {remoteTabs.map((item) => {
            const isTabActive = item.tabId === activeRemoteTabId || item.active
            const label = formatTabChipLabel(item, t('workspace.newTabTitle'))
            return (
              <div
                key={item.tabId}
                className={`inline-flex max-w-[180px] shrink-0 items-center gap-1 rounded-[var(--radius-sm)] px-2 py-0.5 text-[12px] transition-colors ${
                  isTabActive
                    ? 'bg-[var(--color-surface)] font-medium text-[var(--color-text-primary)] shadow-[var(--shadow-sm)]'
                    : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]'
                }`}
              >
                <button
                  type="button"
                  title={item.url || label}
                  onClick={() => sendMessage({ type: 'switch_tab', tabId: item.tabId })}
                  className="inline-flex min-w-0 flex-1 items-center gap-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
                >
                  <Globe size={12} strokeWidth={1.75} aria-hidden="true" className="shrink-0 opacity-75" />
                  <span className="truncate">{label}</span>
                </button>
                {remoteTabs.length > 1 ? (
                  <IconButton
                    icon={<X size={11} strokeWidth={1.75} />}
                    label={t('browserUse.liveView.closeTab')}
                    size="2xs"
                    tone="muted"
                    showTooltip={false}
                    onClick={() => sendMessage({ type: 'close_tab', tabId: item.tabId })}
                  />
                ) : null}
              </div>
            )
          })}
          <IconButton
            icon={<Plus size={13} strokeWidth={1.75} />}
            label={t('browserUse.liveView.newTab')}
            size="xs"
            tone="muted"
            onClick={() => sendMessage({ type: 'new_tab' })}
          />
        </div>
      ) : null}

      {/* Agent control / Takeover banner in workspace mode */}
      {isWorkspace && effectiveControlState === 'takeover' ? (
        <div
          role="alert"
          data-testid="remote-browser-takeover-banner"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border)] bg-[var(--color-warning-container)] px-3 py-2 text-xs text-[var(--color-on-warning-container)]"
        >
          <div className="flex min-w-0 items-center gap-2">
            <StatusDot tone="warning" size="sm" pulse />
            <span className="truncate font-medium">
              {sessionTakeover?.message || t('browserUse.liveView.takeoverBanner')}
            </span>
          </div>
          {sessionId ? (
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                variant="primary"
                size="xs"
                loading={resuming}
                disabled={aborting}
                icon={<Check size={12} strokeWidth={1.75} aria-hidden="true" />}
                onClick={() => { void handleResume() }}
              >
                {t('browserUse.overlay.resume')}
              </Button>
              <Button
                variant="ghost"
                size="xs"
                loading={aborting}
                disabled={resuming}
                icon={<X size={12} strokeWidth={1.75} aria-hidden="true" />}
                onClick={() => { void handleAbortTakeover() }}
              >
                {t('browserUse.overlay.cancel')}
              </Button>
            </div>
          ) : null}
        </div>
      ) : isWorkspace && effectiveControlState === 'active' ? (
        <div
          data-testid="remote-browser-controlling-banner"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--color-border)] bg-[var(--color-info-container)] px-3 py-1.5 text-xs text-[var(--color-on-info-container)]"
        >
          <div className="flex min-w-0 items-center gap-2">
            <StatusDot tone="info" size="sm" pulse />
            <span className="truncate font-medium">
              {t('browserUse.liveView.agentControllingBanner')}
            </span>
          </div>
          {sessionId ? (
            <Button
              variant="secondary"
              size="xs"
              icon={<Hand size={12} strokeWidth={1.75} aria-hidden="true" />}
              onClick={handleTakeover}
            >
              {t('browserUse.overlay.takeover')}
            </Button>
          ) : null}
        </div>
      ) : null}

      {/* Non-fatal action error bar (e.g. blocked URL or failed navigation) */}
      {actionError ? (
        <div
          role="alert"
          data-testid="remote-browser-action-error"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--color-border)] bg-[var(--color-error-container)] px-3 py-1.5 text-xs text-[var(--color-on-error-container)]"
        >
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <AlertCircle size={13} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
            <span className="truncate">{actionError}</span>
          </span>
          <IconButton
            icon={<X size={12} strokeWidth={1.75} />}
            label={t('common.close')}
            size="2xs"
            tone="muted"
            showTooltip={false}
            onClick={() => setActionError(null)}
          />
        </div>
      ) : null}

      {/* Main interactive viewport stage */}
      <div
        ref={stageRef}
        className={
          isWorkspace
            ? 'relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[var(--color-surface-container)]'
            : 'relative flex min-h-[420px] items-center justify-center overflow-hidden rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-container)]'
        }
      >
        {frameSrc ? (
          <>
            <img
              ref={imgRef}
              src={frameSrc}
              alt={t('browserUse.liveView.title')}
              tabIndex={0}
              draggable={false}
              onMouseDown={(e) => handleMouse('mousePressed', e)}
              onMouseMove={(e) => handleMouse('mouseMoved', e)}
              onMouseUp={(e) => handleMouse('mouseReleased', e)}
              onMouseLeave={(e) => handleMouse('mouseReleased', e)}
              onWheel={handleWheel}
              onContextMenu={(e) => e.preventDefault()}
              className={
                isWorkspace
                  ? 'h-full w-full cursor-pointer select-none object-contain focus:outline-none'
                  : 'max-h-[62vh] w-full cursor-pointer select-none object-contain focus:outline-none'
              }
            />
            {clickRipple ? (
              <span
                key={clickRipple.seq}
                aria-hidden="true"
                style={{ left: `${clickRipple.x}px`, top: `${clickRipple.y}px` }}
                className="pointer-events-none absolute -ml-3 -mt-3 h-6 w-6 animate-ping rounded-[var(--radius-full)] border-2 border-[var(--color-brand)]"
              />
            ) : null}
            {disconnected ? (
              <div
                data-testid="live-view-disconnected-overlay"
                className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-[var(--color-surface)] p-6 text-center"
              >
                <WifiOff size={20} strokeWidth={1.75} className="text-[var(--color-error)]" aria-hidden="true" />
                <span className="max-w-[360px] text-xs font-medium text-[var(--color-text-primary)]">
                  {error || t('browserUse.liveView.connectionError')}
                </span>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {isChromeNotRunningError ? (
                    <Button
                      variant="primary"
                      size="sm"
                      loading={launchingChrome}
                      icon={<Rocket size={13} strokeWidth={1.75} aria-hidden="true" />}
                      onClick={() => { void handleLaunchRemoteChrome() }}
                    >
                      {launchingChrome
                        ? t('browserUse.liveView.launchingChrome')
                        : t('browserUse.liveView.launchChromeBtn')}
                    </Button>
                  ) : null}
                  <Button
                    variant={isChromeNotRunningError ? 'secondary' : 'primary'}
                    size="sm"
                    icon={<RefreshCw size={13} strokeWidth={1.75} aria-hidden="true" />}
                    onClick={handleReconnect}
                  >
                    {t('common.retry')}
                  </Button>
                </div>
              </div>
            ) : null}
          </>
        ) : error || disconnected ? (
          <div className="flex max-w-[420px] flex-col items-center gap-3 p-6 text-center text-xs text-[var(--color-text-secondary)]">
            <WifiOff size={20} strokeWidth={1.75} className="text-[var(--color-error)]" aria-hidden="true" />
            <span className="font-medium text-[var(--color-text-primary)]">
              {isMissingBrowserError
                ? resolvedHostLabel
                  ? t('browserUse.liveView.missingBrowserRemoteNamed', { host: resolvedHostLabel })
                  : t('browserUse.liveView.missingBrowserRemote')
                : isChromeNotRunningError
                  ? t('browserUse.liveView.chromeNotRunningHint')
                  : (error || t('browserUse.liveView.connectionError'))}
            </span>
            {isMissingBrowserError ? (
              <div
                data-testid="remote-browser-install-guidance"
                className="w-full space-y-2 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3 text-left"
              >
                <p className="text-[12px] leading-[1.5] text-[var(--color-text-secondary)]">
                  {t('browserUse.liveView.missingBrowserInstallHint')}
                </p>
                <div className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-code-bg)] px-2.5 py-2">
                  <code className="min-w-0 flex-1 break-all font-mono text-[11px] leading-[1.5] text-[var(--color-text-primary)]">
                    {installBrowserCommand}
                  </code>
                  <CopyButton
                    text={installBrowserCommand}
                    label={t('browserUse.liveView.copyInstallCommand')}
                    copiedLabel={t('browserUse.liveView.copiedInstallCommand')}
                    displayLabel={(
                      <span className="inline-flex items-center gap-1">
                        <Copy size={12} strokeWidth={1.75} aria-hidden="true" />
                        {t('browserUse.liveView.copyInstallCommand')}
                      </span>
                    )}
                    displayCopiedLabel={(
                      <span className="inline-flex items-center gap-1">
                        <Check size={12} strokeWidth={1.75} aria-hidden="true" />
                        {t('browserUse.liveView.copiedInstallCommand')}
                      </span>
                    )}
                    className="v6c-raised v6c-pressable inline-flex h-6 shrink-0 items-center rounded-[var(--radius-sm)] border border-[var(--color-border)] px-2 text-[11px] font-medium text-[var(--color-text-primary)] transition-colors hover:border-[var(--color-outline)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
                  />
                </div>
              </div>
            ) : null}
            <div className="flex flex-wrap items-center justify-center gap-2">
              {isChromeNotRunningError ? (
                <Button
                  variant="primary"
                  size="sm"
                  loading={launchingChrome}
                  icon={<Rocket size={13} strokeWidth={1.75} aria-hidden="true" />}
                  onClick={() => { void handleLaunchRemoteChrome() }}
                >
                  {launchingChrome
                    ? t('browserUse.liveView.launchingChrome')
                    : t('browserUse.liveView.launchChromeBtn')}
                </Button>
              ) : null}
              <Button
                variant="secondary"
                size="sm"
                icon={<RefreshCw size={13} strokeWidth={1.75} aria-hidden="true" />}
                onClick={handleReconnect}
              >
                {t('common.retry')}
              </Button>
              {isWorkspace ? (
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<Settings size={13} strokeWidth={1.75} aria-hidden="true" />}
                  onClick={handleOpenSettings}
                >
                  {t('browserUse.liveView.openSettingsBtn')}
                </Button>
              ) : null}
            </div>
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

      {/* Workspace footer status bar */}
      {isWorkspace ? (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-[11px] text-[var(--color-text-tertiary)]">
          <span className="min-w-0 truncate">
            {pageTitle ? `${pageTitle} · ${t('browserUse.liveView.interactiveHint')}` : t('browserUse.liveView.interactiveHint')}
          </span>
          {sessionId && connected && effectiveControlState === 'idle' ? (
            <Button
              variant="ghost"
              size="xs"
              icon={<Hand size={12} strokeWidth={1.75} aria-hidden="true" />}
              onClick={handleTakeover}
            >
              {t('browserUse.overlay.takeover')}
            </Button>
          ) : null}
        </div>
      ) : null}

    </div>
  )
}
