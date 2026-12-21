import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Globe,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Monitor,
  PanelRightOpen,
  Pause,
  Play,
  TriangleAlert,
  X,
} from 'lucide-react'
import { computerUseApi } from '@/api/computerUse'
import { Badge, StatusDot } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { Modal } from '@/components/ui/Modal'
import { useTranslation } from '@/i18n'
import { cx } from '@/lib/cx'
import { canUseLivePreviewPip } from '@/lib/livePreviewPipCapability'
import { workspaceOpen } from '@/lib/workspace/openTarget'
import {
  useLivePreviewPipStore,
  type LivePreviewSource,
  type LivePreviewTrack,
  type RecordedPreviewFrame,
} from '@/stores/livePreviewPipStore'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { useUIStore } from '@/stores/uiStore'
import { EMPTY_WORKSPACE_SESSION, useWorkspaceStore } from '@/stores/workspaceStore'
import { useBrowserPipStream } from './useBrowserPipStream'

const REPLAY_INTERVAL_MS = 320
const PIP_STAGE_ASPECT_RATIO = 16 / 10
const PIP_WIDTH_DEFAULT_MIN = 184
const PIP_WIDTH_DEFAULT_MAX = 248
const PIP_WIDTH_COMPACT_MIN = 172
const PIP_WIDTH_COMPACT_MAX = 216
const PIP_CONTAINER_MARGIN_DEFAULT = 32
const PIP_CONTAINER_MARGIN_COMPACT = 24
const PIP_HIDE_BADGE_BELOW_WIDTH = 212

export function computeAdaptivePipWidth(
  containerWidth: number,
  compact: boolean,
): number {
  const margin = compact ? PIP_CONTAINER_MARGIN_COMPACT : PIP_CONTAINER_MARGIN_DEFAULT
  const maxFit = Math.max(148, Math.floor(containerWidth - margin))
  const minWidth = compact ? PIP_WIDTH_COMPACT_MIN : PIP_WIDTH_DEFAULT_MIN
  const maxWidth = compact ? PIP_WIDTH_COMPACT_MAX : PIP_WIDTH_DEFAULT_MAX
  const ratio = compact ? 0.28 : 0.21
  const preferred = Math.round(Math.min(maxWidth, Math.max(minWidth, containerWidth * ratio)))
  return Math.min(preferred, maxFit)
}

export function computeContainedCursorStyle(
  cursor: { x: number; y: number },
  frameWidth?: number,
  frameHeight?: number,
  stageAspectRatio = PIP_STAGE_ASPECT_RATIO,
): { left: string; top: string } {
  let scaleX = 1
  let scaleY = 1
  let offsetX = 0
  let offsetY = 0

  if (
    typeof frameWidth === 'number'
    && typeof frameHeight === 'number'
    && Number.isFinite(frameWidth)
    && Number.isFinite(frameHeight)
    && frameWidth > 0
    && frameHeight > 0
    && stageAspectRatio > 0
  ) {
    const frameAspect = frameWidth / frameHeight
    if (frameAspect >= stageAspectRatio) {
      scaleY = stageAspectRatio / frameAspect
      offsetY = (1 - scaleY) / 2
    } else {
      scaleX = frameAspect / stageAspectRatio
      offsetX = (1 - scaleX) / 2
    }
  }

  const leftPct = (offsetX + cursor.x * scaleX) * 100
  const topPct = (offsetY + cursor.y * scaleY) * 100
  return {
    left: `${leftPct.toFixed(2)}%`,
    top: `${topPct.toFixed(2)}%`,
  }
}

function isBrowserTabVisibleInSidePanel(
  layout: string,
  activeSideTabId: string | null,
  tabs: ReturnType<typeof useWorkspaceStore.getState>['bySession'][string] extends infer S
    ? S extends { tabs: infer T } ? T : never
    : never,
  browserTrack: LivePreviewTrack | undefined,
): boolean {
  if (!browserTrack || layout === 'hidden') return false
  const activeTab = tabs.find((tab) => tab.id === activeSideTabId)
  if (!activeTab) return false
  if (browserTrack.browserTarget === 'chrome') {
    return activeTab.kind === 'remote-browser'
  }
  if (activeTab.kind !== 'browser') return false
  if (!browserTrack.browserTabId) return true
  return activeTab.browserTabId === browserTrack.browserTabId
}

function useDecodedImageSrc(
  src: string | null | undefined,
  resetKey: string,
): string | null {
  const canPreDecode = typeof Image !== 'undefined' && typeof Image.prototype.decode === 'function'
  const [decoded, setDecoded] = useState<{ key: string; src: string } | null>(() => (
    src ? { key: resetKey, src } : null
  ))

  useEffect(() => {
    if (!src) {
      setDecoded(null)
      return
    }
    if (!canPreDecode) {
      setDecoded({ key: resetKey, src })
      return
    }
    let cancelled = false
    const loader = new Image()
    loader.src = src
    void loader.decode().then(
      () => {
        if (!cancelled) setDecoded({ key: resetKey, src })
      },
      () => {
        if (!cancelled) setDecoded({ key: resetKey, src })
      },
    )
    return () => {
      cancelled = true
    }
  }, [canPreDecode, resetKey, src])

  if (!src) return null
  if (!canPreDecode) return src
  return decoded && decoded.key === resetKey ? decoded.src : src
}

export function useIsLiveAutomationPipVisible(sessionId: string | null | undefined): boolean {
  const pipSupported = canUseLivePreviewPip()
  // Return primitives from every Zustand selector so incoming 6-10fps live
  // preview frames never force MessageList to re-render while visibility stays
  // unchanged.
  const pipMode = useLivePreviewPipStore((s): 'none' | 'computer' | 'browser' => {
    if (!s.enabled || !pipSupported || !sessionId) return 'none'
    const sessionPip = s.bySession[sessionId]
    if (!sessionPip || sessionPip.dismissed) return 'none'
    const computerTrack = sessionPip.tracks.computer
    if (computerTrack && computerTrack.status !== 'idle') return 'computer'
    const browserTrack = sessionPip.tracks.browser
    if (browserTrack && browserTrack.status !== 'idle') return 'browser'
    return 'none'
  })
  const browserTarget = useLivePreviewPipStore((s) => (
    pipMode === 'browser' && sessionId ? s.bySession[sessionId]?.tracks.browser?.browserTarget : undefined
  ))
  const browserTabId = useLivePreviewPipStore((s) => (
    pipMode === 'browser' && sessionId ? s.bySession[sessionId]?.tracks.browser?.browserTabId : undefined
  ))
  const browserVisibleInSidePanel = useWorkspaceStore((s): boolean => {
    if (pipMode !== 'browser' || !sessionId) return false
    const workspaceSession = s.bySession[sessionId]
    if (!workspaceSession || workspaceSession.layout === 'hidden') return false
    const activeTab = workspaceSession.tabs.find((tab) => tab.id === workspaceSession.activeSideTabId)
    if (!activeTab) return false
    if (browserTarget === 'chrome') {
      return activeTab.kind === 'remote-browser'
    }
    if (activeTab.kind !== 'browser') return false
    if (!browserTabId) return true
    return activeTab.browserTabId === browserTabId
  })

  if (pipMode === 'none') return false
  if (pipMode === 'computer') return true
  return !browserVisibleInSidePanel
}

export function LiveAutomationPip({
  sessionId,
  visible,
  compact = false,
}: {
  sessionId: string | null | undefined
  visible: boolean
  compact?: boolean
}) {
  const t = useTranslation()
  const pipSupported = canUseLivePreviewPip()
  const enabled = useLivePreviewPipStore((s) => s.enabled)
  const sessionPip = useLivePreviewPipStore((s) => (sessionId ? s.bySession[sessionId] : undefined))
  const setActiveSource = useLivePreviewPipStore((s) => s.setActiveSource)
  const setCollapsed = useLivePreviewPipStore((s) => s.setCollapsed)
  const dismissSession = useLivePreviewPipStore((s) => s.dismissSession)
  const addToast = useUIStore((s) => s.addToast)

  const workspaceSession = useWorkspaceStore(
    (s) => (sessionId ? s.bySession[sessionId] ?? EMPTY_WORKSPACE_SESSION : EMPTY_WORKSPACE_SESSION),
  )

  const computerTrack = sessionPip?.tracks.computer
  const browserTrack = sessionPip?.tracks.browser

  const browserVisibleInSidePanel = useMemo(
    () =>
      isBrowserTabVisibleInSidePanel(
        workspaceSession.layout,
        workspaceSession.activeSideTabId,
        workspaceSession.tabs,
        browserTrack,
      ),
    [workspaceSession.activeSideTabId, workspaceSession.layout, workspaceSession.tabs, browserTrack],
  )

  const browserStreamActive = Boolean(
    !sessionPip?.dismissed
    && browserTrack
    && (browserTrack.status === 'active' || browserTrack.status === 'takeover'),
  )

  useBrowserPipStream({
    sessionId,
    enabled: enabled && pipSupported,
    active: visible && browserStreamActive,
    tabId: browserTrack?.browserTabId,
    target: browserTrack?.browserTarget,
    suppressedBySidePanel: browserVisibleInSidePanel,
  })

  const availableSources = useMemo(() => {
    const list: LivePreviewSource[] = []
    if (computerTrack && computerTrack.status !== 'idle') {
      list.push('computer')
    }
    if (browserTrack && browserTrack.status !== 'idle' && !browserVisibleInSidePanel) {
      list.push('browser')
    }
    return list
  }, [browserTrack, browserVisibleInSidePanel, computerTrack])

  const effectiveSource: LivePreviewSource | null = useMemo(() => {
    if (availableSources.length === 0) return null
    if (sessionPip?.activeSource && availableSources.includes(sessionPip.activeSource)) {
      return sessionPip.activeSource
    }
    return availableSources[0] ?? null
  }, [availableSources, sessionPip?.activeSource])

  const track = effectiveSource === 'computer'
    ? computerTrack
    : effectiveSource === 'browser'
      ? browserTrack
      : undefined

  const isReplayMode = track?.status === 'ended'
  const recordedFrames = track?.frames ?? []
  const frameCount = recordedFrames.length

  const isRendered = Boolean(
    enabled && visible && pipSupported && sessionId && sessionPip && !sessionPip.dismissed && track,
  )

  const [replayIndex, setReplayIndex] = useState(0)
  const [isPlaying, setIsPlaying] = useState(false)
  const [modalOpen, setModalOpen] = useState(false)
  const [containerWidth, setContainerWidth] = useState<number | null>(null)
  const [pipSectionEl, setPipSectionEl] = useState<HTMLElement | null>(null)

  const measureContainer = useCallback((sectionEl: HTMLElement | null) => {
    const parent = sectionEl?.parentElement
    if (!parent) return
    const width = parent.getBoundingClientRect().width
    if (Number.isFinite(width) && width > 0) {
      setContainerWidth((prev) => (prev === Math.round(width) ? prev : Math.round(width)))
    }
  }, [])

  const attachPipSectionRef = useCallback((node: HTMLElement | null) => {
    setPipSectionEl(node)
    measureContainer(node)
  }, [measureContainer])

  useEffect(() => {
    const parent = pipSectionEl?.parentElement
    if (!parent) return
    measureContainer(pipSectionEl)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      const width = entry?.contentRect?.width ?? parent.getBoundingClientRect().width
      if (Number.isFinite(width) && width > 0) {
        setContainerWidth((prev) => (prev === Math.round(width) ? prev : Math.round(width)))
      }
    })
    observer.observe(parent)
    return () => observer.disconnect()
  }, [compact, measureContainer, pipSectionEl])

  // Close any open enlarged preview modal if the PiP hides or switches session.
  useEffect(() => {
    if (!isRendered) {
      setModalOpen(false)
    }
  }, [isRendered, sessionId])

  // Keep replay state bounded without churning replayIndex on every live frame.
  const trackSource = track?.source
  const trackStatus = track?.status
  const trackEndedAt = track?.endedAt
  useEffect(() => {
    if (!trackSource || !trackStatus) {
      setIsPlaying(false)
      setReplayIndex(0)
      return
    }
    if (trackStatus !== 'ended') {
      setIsPlaying(false)
      return
    }
    setReplayIndex((prev) => {
      if (frameCount === 0) return 0
      return Math.min(prev, frameCount - 1)
    })
  }, [frameCount, trackSource, trackStatus])

  // When a track transitions into ended state, park scrubber on the latest frame.
  useEffect(() => {
    if (trackStatus === 'ended' && frameCount > 0) {
      setReplayIndex(frameCount - 1)
      setIsPlaying(false)
    }
  }, [frameCount, trackEndedAt, trackSource, trackStatus])

  useEffect(() => {
    if (!isPlaying || !isReplayMode || frameCount <= 1) {
      if (isPlaying && (!isReplayMode || frameCount <= 1)) {
        setIsPlaying(false)
      }
      return
    }
    const timer = setInterval(() => {
      setReplayIndex((prev) => {
        if (prev + 1 >= frameCount) {
          setIsPlaying(false)
          return frameCount - 1
        }
        return prev + 1
      })
    }, REPLAY_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [frameCount, isPlaying, isReplayMode])

  const displayedFrame: RecordedPreviewFrame | null = useMemo(() => {
    if (!track) return null
    if (isReplayMode && recordedFrames.length > 0) {
      return recordedFrames[Math.min(replayIndex, recordedFrames.length - 1)] ?? track.latestFrame
    }
    return track.latestFrame
  }, [isReplayMode, recordedFrames, replayIndex, track])

  const renderedFrameSrc = useDecodedImageSrc(
    displayedFrame?.dataUrl,
    `${sessionId ?? ''}:${trackSource ?? ''}`,
  )

  const handleTogglePlay = useCallback(() => {
    if (!isReplayMode || frameCount <= 1) return
    setIsPlaying((playing) => {
      if (!playing && replayIndex >= frameCount - 1) {
        setReplayIndex(0)
      }
      return !playing
    })
  }, [frameCount, isReplayMode, replayIndex])

  const handleStepFrame = useCallback((delta: number) => {
    if (!isReplayMode || frameCount <= 1) return
    setIsPlaying(false)
    setReplayIndex((prev) => Math.min(frameCount - 1, Math.max(0, prev + delta)))
  }, [frameCount, isReplayMode])

  const handleExpandBrowserWorkspace = useCallback(() => {
    if (!sessionId || !browserTrack) return
    const workspaceStore = useWorkspaceStore.getState()
    if (browserTrack.browserTarget === 'chrome') {
      const serverConn = useServerConnectionStore.getState()
      workspaceOpen.remoteBrowser(sessionId, {
        remoteTabId: browserTrack.browserTabId ?? null,
        url: browserTrack.subtitle ?? null,
        title: browserTrack.title || null,
        hostLabel: serverConn.hostInfo?.hostname ?? null,
      })
      return
    }

    if (browserTrack.browserTabId) {
      const owner = workspaceStore.findBrowserTabOwner(browserTrack.browserTabId)
      if (owner && owner.sessionId === sessionId) {
        workspaceStore.activateTab(owner.sessionId, owner.tabId)
        if (workspaceStore.getSession(owner.sessionId).layout === 'hidden') {
          workspaceStore.setLayout(owner.sessionId, 'split')
        }
        return
      }
    }

    const existingBrowserTab = workspaceStore
      .getSession(sessionId)
      .tabs.find((tab) => tab.kind === 'browser')
    if (existingBrowserTab) {
      workspaceStore.activateTab(sessionId, existingBrowserTab.id)
      if (workspaceStore.getSession(sessionId).layout === 'hidden') {
        workspaceStore.setLayout(sessionId, 'split')
      }
      return
    }
    workspaceOpen.browser(sessionId, browserTrack.subtitle ?? undefined)
  }, [browserTrack, sessionId])

  const canFocusControlledApp = Boolean(computerTrack?.appBundleId || computerTrack?.appWindowId)

  const handleFocusControlledApp = useCallback(() => {
    const bundleId = computerTrack?.appBundleId
    const windowId = computerTrack?.appWindowId
    if (!bundleId && !windowId) return
    const target = bundleId && !windowId
      ? bundleId
      : {
          ...(bundleId ? { bundleId } : {}),
          ...(windowId ? { windowId } : {}),
        }
    void computerUseApi.focusApp(target).catch(() => {
      addToast({ type: 'error', message: t('livePip.action.focusAppFailed') })
    })
  }, [addToast, computerTrack?.appBundleId, computerTrack?.appWindowId, t])

  if (!enabled || !visible || !pipSupported || !sessionId || !sessionPip || sessionPip.dismissed || !track) {
    return null
  }

  const isBrowser = track.source === 'browser'
  const isTakeover = track.status === 'takeover'
  const isLive = track.status === 'active'
  const sourceLabel = isBrowser ? t('livePip.source.browser') : t('livePip.source.computer')
  const displayTitle = isReplayMode
    ? (displayedFrame?.title || track.title || sourceLabel)
    : (track.title || displayedFrame?.title || sourceLabel)
  const displayAction = isTakeover
    ? (track.takeoverMessage || t('livePip.takeoverHint'))
    : isReplayMode
      ? (displayedFrame?.label || track.actionLabel || track.subtitle || '')
      : (track.actionLabel || displayedFrame?.label || track.subtitle || '')
  const statusTone = isTakeover ? 'warning' : isLive ? 'info' : 'neutral'
  const statusBadgeLabel = isTakeover
    ? t('livePip.badge.takeover')
    : isLive
      ? t('livePip.badge.live')
      : t('livePip.badge.replay')
  const activeCursor = isLive ? (displayedFrame?.cursor ?? track.cursor ?? null) : null
  const activeCursorStyle = activeCursor
    ? computeContainedCursorStyle(activeCursor, displayedFrame?.width, displayedFrame?.height)
    : null
  const canReplay = isReplayMode && frameCount > 1
  const adaptiveWidth = containerWidth !== null
    ? computeAdaptivePipWidth(containerWidth, compact)
    : null
  const pipWidthStyle = adaptiveWidth !== null
    ? { width: `${adaptiveWidth}px` }
    : {
        width: compact
          ? `clamp(${PIP_WIDTH_COMPACT_MIN}px, 28%, ${PIP_WIDTH_COMPACT_MAX}px)`
          : `clamp(${PIP_WIDTH_DEFAULT_MIN}px, 21%, ${PIP_WIDTH_DEFAULT_MAX}px)`,
      }
  const showHeaderBadge = adaptiveWidth === null || adaptiveWidth >= PIP_HIDE_BADGE_BELOW_WIDTH

  const renderReplayControls = (large = false) => {
    if (!isReplayMode || frameCount === 0) return null
    const clampedIndex = Math.min(replayIndex, Math.max(0, frameCount - 1))
    return (
      <div
        data-testid={large ? 'live-pip-modal-replay-controls' : 'live-pip-replay-controls'}
        className={cx(
          'flex items-center border-t border-[var(--color-border)] bg-[var(--color-surface-container-low)]',
          large ? 'gap-2 px-4 py-2.5' : 'gap-1.5 px-2 py-1.5',
        )}
      >
        <IconButton
          icon={isPlaying
            ? <Pause size={13} strokeWidth={1.75} aria-hidden="true" />
            : <Play size={13} strokeWidth={1.75} aria-hidden="true" />}
          label={isPlaying ? t('livePip.replay.pause') : t('livePip.replay.play')}
          size={large ? 'xs' : '2xs'}
          disabled={!canReplay}
          onClick={handleTogglePlay}
        />
        {large && (
          <>
            <IconButton
              icon={<ChevronLeft size={13} strokeWidth={1.75} aria-hidden="true" />}
              label={t('livePip.replay.prevFrame')}
              size="xs"
              disabled={!canReplay || clampedIndex <= 0}
              onClick={() => handleStepFrame(-1)}
            />
            <IconButton
              icon={<ChevronRight size={13} strokeWidth={1.75} aria-hidden="true" />}
              label={t('livePip.replay.nextFrame')}
              size="xs"
              disabled={!canReplay || clampedIndex >= frameCount - 1}
              onClick={() => handleStepFrame(1)}
            />
          </>
        )}
        <input
          type="range"
          min={0}
          max={Math.max(0, frameCount - 1)}
          value={clampedIndex}
          disabled={!canReplay}
          aria-label={t('livePip.replay.scrubber')}
          onChange={(event) => {
            setIsPlaying(false)
            setReplayIndex(Number(event.target.value))
          }}
          className="h-1.5 min-w-0 flex-1 cursor-pointer accent-[var(--color-brand)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
        />
        <span className="shrink-0 text-[11px] tabular-nums text-[var(--color-text-tertiary)]">
          {t('livePip.replay.frameProgress', {
            current: String(Math.min(clampedIndex + 1, frameCount)),
            total: String(frameCount),
          })}
        </span>
      </div>
    )
  }

  if (sessionPip.collapsed) {
    return (
      <section
        ref={attachPipSectionRef}
        data-testid="live-automation-pip"
        data-pip-source={track.source}
        data-pip-state={track.status}
        data-pip-collapsed="true"
        aria-label={t('livePip.regionLabel')}
        className="pointer-events-auto absolute right-4 bottom-4 z-[var(--z-nav)] flex max-w-[min(232px,calc(100%-2rem))] items-center gap-1.5 rounded-[var(--radius-full)] border border-[var(--color-border-strong)] bg-[var(--color-surface-container-lowest)] py-1 pr-1.5 pl-2.5 [box-shadow:var(--shadow-dropdown)]"
      >
        <button
          type="button"
          onClick={() => setCollapsed(sessionId, false)}
          aria-label={t('livePip.action.restore')}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-[var(--radius-full)] py-0.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
        >
          <StatusDot tone={statusTone} pulse={isLive || isTakeover} />
          {isBrowser
            ? <Globe size={13} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-[var(--color-text-secondary)]" />
            : <Monitor size={13} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-[var(--color-text-secondary)]" />}
          <span className="min-w-0 truncate text-xs font-medium text-[var(--color-text-primary)]">
            {displayTitle}
          </span>
          <Badge size="xs" tone={statusTone}>
            {isReplayMode && frameCount > 0
              ? t('livePip.replay.framesCount', { count: String(frameCount) })
              : statusBadgeLabel}
          </Badge>
        </button>
        <IconButton
          icon={<X size={13} strokeWidth={1.75} aria-hidden="true" />}
          label={t('livePip.action.close')}
          size="2xs"
          onClick={() => dismissSession(sessionId)}
        />
      </section>
    )
  }

  const stageActionLabel = isReplayMode && frameCount > 0
    ? t('livePip.clickToReplay')
    : isBrowser
      ? t('livePip.clickToExpandBrowser')
      : t('livePip.clickToInspectComputer')

  return (
    <>
      <section
        ref={attachPipSectionRef}
        data-testid="live-automation-pip"
        data-pip-source={track.source}
        data-pip-state={track.status}
        data-pip-collapsed="false"
        aria-label={t('livePip.regionLabel')}
        style={pipWidthStyle}
        className={cx(
          'pointer-events-auto absolute right-3 bottom-3 z-[var(--z-nav)] flex max-w-[calc(100%-1.5rem)] flex-col overflow-hidden rounded-[var(--radius-xl)] border bg-[var(--color-surface-container-lowest)] [box-shadow:var(--shadow-dropdown)] transition-[width] duration-200 ease-out motion-reduce:transition-none sm:right-4 sm:bottom-4',
          isTakeover ? 'border-[var(--color-warning)]' : 'border-[var(--color-border-strong)]',
        )}
      >
        {/* Header */}
        <div className="flex items-center gap-1 border-b border-[var(--color-border)] bg-[var(--color-surface-container-low)] px-2 py-1.5">
          <StatusDot
            tone={statusTone}
            pulse={isLive || isTakeover}
            label={showHeaderBadge ? undefined : statusBadgeLabel}
          />
          {isBrowser
            ? <Globe size={12} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-[var(--color-text-secondary)]" />
            : <Monitor size={12} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-[var(--color-text-secondary)]" />}
          <span
            title={displayTitle}
            className="min-w-0 flex-1 truncate text-xs font-medium text-[var(--color-text-primary)]"
          >
            {displayTitle}
          </span>
          {showHeaderBadge && (
            <Badge size="xs" tone={statusTone}>
              {statusBadgeLabel}
            </Badge>
          )}

          <div className="flex shrink-0 items-center gap-0.5">
            {isBrowser ? (
              <>
                <IconButton
                  icon={<PanelRightOpen size={12} strokeWidth={1.75} aria-hidden="true" />}
                  label={t('livePip.action.expandWorkspace')}
                  size="2xs"
                  onClick={handleExpandBrowserWorkspace}
                />
                {(frameCount > 0 || isReplayMode) && (
                  <IconButton
                    icon={<Maximize2 size={12} strokeWidth={1.75} aria-hidden="true" />}
                    label={t('livePip.action.enlarge')}
                    size="2xs"
                    onClick={() => setModalOpen(true)}
                  />
                )}
              </>
            ) : (
              <>
                {canFocusControlledApp && (
                  <IconButton
                    icon={<ExternalLink size={12} strokeWidth={1.75} aria-hidden="true" />}
                    label={t('livePip.action.focusApp')}
                    size="2xs"
                    onClick={handleFocusControlledApp}
                  />
                )}
                <IconButton
                  icon={<Maximize2 size={12} strokeWidth={1.75} aria-hidden="true" />}
                  label={t('livePip.action.enlarge')}
                  size="2xs"
                  onClick={() => setModalOpen(true)}
                />
              </>
            )}
            <IconButton
              icon={<Minimize2 size={12} strokeWidth={1.75} aria-hidden="true" />}
              label={t('livePip.action.collapse')}
              size="2xs"
              onClick={() => setCollapsed(sessionId, true)}
            />
            <IconButton
              icon={<X size={12} strokeWidth={1.75} aria-hidden="true" />}
              label={t('livePip.action.close')}
              size="2xs"
              onClick={() => dismissSession(sessionId)}
            />
          </div>
        </div>

        {/* Dual-source switcher strip (dedicated row keeps narrow headers unclipped) */}
        {availableSources.length > 1 && (
          <div
            role="group"
            data-testid="live-pip-source-switcher"
            aria-label={t('livePip.regionLabel')}
            className="flex items-center gap-1 border-b border-[var(--color-border)] bg-[var(--color-surface-container-low)] px-1.5 py-1"
          >
            {availableSources.map((src) => {
              const selected = src === track.source
              const label = src === 'browser' ? t('livePip.source.browser') : t('livePip.source.computer')
              return (
                <button
                  key={src}
                  type="button"
                  aria-pressed={selected}
                  aria-label={label}
                  onClick={() => setActiveSource(sessionId, src)}
                  className={cx(
                    'flex min-w-0 flex-1 items-center justify-center gap-1 rounded-[var(--radius-sm)] px-1.5 py-0.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]',
                    selected
                      ? 'bg-[var(--color-surface-container-lowest)] text-[var(--color-text-primary)] [box-shadow:var(--shadow-segment)]'
                      : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]',
                  )}
                >
                  {src === 'browser'
                    ? <Globe size={11} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
                    : <Monitor size={11} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />}
                  <span className="truncate">{label}</span>
                </button>
              )
            })}
          </div>
        )}

        {/* Interactive Stage */}
        <button
          type="button"
          data-testid="live-pip-stage-button"
          aria-label={stageActionLabel}
          title={stageActionLabel}
          onClick={() => {
            if (isBrowser && !isReplayMode) {
              handleExpandBrowserWorkspace()
            } else {
              setModalOpen(true)
            }
          }}
          className="group relative flex aspect-[16/10] w-full items-center justify-center overflow-hidden bg-[var(--color-surface-dim)] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)]"
        >
          {renderedFrameSrc ? (
            <img
              src={renderedFrameSrc}
              alt={displayTitle}
              decoding="sync"
              draggable={false}
              className="h-full w-full object-contain select-none transition-transform duration-150 group-hover:scale-[1.01] motion-reduce:transition-none"
            />
          ) : (
            <div className="flex flex-col items-center gap-1.5 px-3 text-center text-[var(--color-text-tertiary)]">
              {!isReplayMode && (
                <LoaderCircle
                  size={16}
                  strokeWidth={1.75}
                  aria-hidden="true"
                  className={isLive ? 'animate-spin' : undefined}
                />
              )}
              <span className="text-[11px]">
                {isReplayMode ? t('livePip.noFrames') : t('livePip.waitingFrame')}
              </span>
            </div>
          )}

          {activeCursorStyle && displayedFrame?.dataUrl && (
            <span
              aria-hidden="true"
              data-testid="live-pip-cursor"
              className="pointer-events-none absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-[var(--radius-full)] border border-[var(--color-surface-container-lowest)] bg-[var(--color-brand)] [box-shadow:var(--shadow-raised)]"
              style={activeCursorStyle}
            />
          )}
        </button>

        {/* Takeover prompt bar */}
        {isTakeover && (
          <button
            type="button"
            data-testid="live-pip-takeover-banner"
            onClick={handleExpandBrowserWorkspace}
            className="flex w-full items-center gap-1.5 border-t border-[var(--color-warning)] bg-[var(--color-warning-container)] px-2.5 py-1.5 text-left text-[11px] font-medium text-[var(--color-on-warning-container)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)]"
          >
            <TriangleAlert size={13} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
            <span className="min-w-0 flex-1 truncate">{displayAction}</span>
          </button>
        )}

        {/* Replay timeline (when turn ended) */}
        {renderReplayControls(false)}

        {/* Action footer */}
        {!isTakeover && (displayAction || (isLive && frameCount > 0)) && (
          <div className="flex items-center justify-between gap-2 border-t border-[var(--color-border)] bg-[var(--color-surface-container-lowest)] px-2.5 py-1.5 text-[11px] text-[var(--color-text-secondary)]">
            <span className="min-w-0 flex-1 truncate" title={displayAction || stageActionLabel}>
              {displayAction || stageActionLabel}
            </span>
            {isLive && frameCount > 0 && (
              <span className="shrink-0 tabular-nums text-[var(--color-text-tertiary)]">
                {t('livePip.replay.framesCount', { count: String(frameCount) })}
              </span>
            )}
          </div>
        )}
      </section>

      {/* Enlarged preview / replay modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={t('livePip.modal.title', { target: displayTitle })}
        width={820}
        typography="interface"
        footer={(
          <div className="flex w-full items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2">
              <Badge size="xs" tone={statusTone}>
                {statusBadgeLabel}
              </Badge>
              <span className="min-w-0 truncate text-xs text-[var(--color-text-secondary)]">
                {displayAction || sourceLabel}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {isBrowser ? (
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<PanelRightOpen size={14} strokeWidth={1.75} aria-hidden="true" />}
                  onClick={() => {
                    setModalOpen(false)
                    handleExpandBrowserWorkspace()
                  }}
                >
                  {t('livePip.action.expandWorkspace')}
                </Button>
              ) : canFocusControlledApp ? (
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<ExternalLink size={14} strokeWidth={1.75} aria-hidden="true" />}
                  onClick={handleFocusControlledApp}
                >
                  {t('livePip.action.focusApp')}
                </Button>
              ) : null}
              <Button size="sm" variant="primary" onClick={() => setModalOpen(false)}>
                {t('common.close')}
              </Button>
            </div>
          </div>
        )}
      >
        <div
          data-testid="live-pip-modal-stage"
          className="flex flex-col overflow-hidden rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-dim)]"
        >
          <div className="flex w-full items-center justify-center bg-[var(--color-surface-dim)]">
            <div className="relative flex aspect-[16/10] w-full max-w-[min(100%,max(240px,calc((85vh-200px)*1.6)))] items-center justify-center overflow-hidden">
              {renderedFrameSrc ? (
                <img
                  src={renderedFrameSrc}
                  alt={displayTitle}
                  decoding="sync"
                  draggable={false}
                  className="h-full w-full object-contain select-none"
                />
              ) : (
                <span className="text-xs text-[var(--color-text-tertiary)]">
                  {isReplayMode ? t('livePip.noFrames') : t('livePip.waitingFrame')}
                </span>
              )}
              {activeCursorStyle && displayedFrame?.dataUrl && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-[var(--radius-full)] border-2 border-[var(--color-surface-container-lowest)] bg-[var(--color-brand)] [box-shadow:var(--shadow-raised)]"
                  style={activeCursorStyle}
                />
              )}
            </div>
          </div>
          {renderReplayControls(true)}
        </div>
      </Modal>
    </>
  )
}
