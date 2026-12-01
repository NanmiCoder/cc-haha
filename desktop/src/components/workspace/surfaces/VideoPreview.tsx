import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ExternalLink, Film, RotateCw, VideoOff } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { Spinner } from '@/components/ui/Spinner'
import { useTranslation } from '@/i18n'
import { openLocalFileWithSystem, reportOpenFailure } from '@/lib/systemFileOpen'
import {
  buildWorkspaceMediaSrc,
  formatMediaDuration,
  formatMediaExtension,
  formatMediaFileSize,
  useWorkspaceMediaSrc,
} from './mediaPreviewHelpers'
import { OpenInSystemButton } from './OpenInSystemButton'
import { PanelMessage } from './PanelMessage'

export type VideoPreviewProps = {
  sessionId: string
  path: string
  /** Server-validated canonical relative (or outside-workdir absolute) path. */
  watchPath?: string
  absolutePath?: string
  size?: number
  version?: string
  /** Short-lived single-file grant minted by `readFile` for HTTP byte-range streaming. */
  mediaToken?: string
  /** Refresh file metadata (and mint a fresh media grant) when the user retries. */
  onRetry?: () => void
}

type VideoMetadata = {
  duration: number | null
  width: number
  height: number
}

/**
 * The workspace's video preview surface: streams a workspace or registered-root
 * video via HTTP byte-range routes (`/preview-fs` / `/local-file`), shows
 * playback metadata, detects unsupported visual codecs (0×0 frame), and keeps
 * "Open in system app" one click away.
 */
export function VideoPreview({
  sessionId,
  path,
  watchPath,
  absolutePath,
  size,
  version,
  mediaToken,
  onRetry,
}: VideoPreviewProps) {
  const t = useTranslation()
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamPath = watchPath || path
  const resetKey = `${sessionId}\u0000${streamPath}\u0000${version ?? ''}\u0000${mediaToken ?? ''}`

  const [state, setState] = useState<{
    key: string
    status: 'loading' | 'ready' | 'error'
    attempt: number
    metadata: VideoMetadata | null
  }>({
    key: resetKey,
    status: 'loading',
    attempt: 0,
    metadata: null,
  })

  if (state.key !== resetKey) {
    setState({ key: resetKey, status: 'loading', attempt: 0, metadata: null })
  }

  const streamSrc = useMemo(
    () => buildWorkspaceMediaSrc(sessionId, streamPath, { version, mediaToken, retryAttempt: state.attempt }),
    [sessionId, streamPath, version, mediaToken, state.attempt],
  )
  const resolvedMedia = useWorkspaceMediaSrc(streamSrc, size, state.attempt)
  const src = resolvedMedia.src

  useEffect(() => {
    const el = videoRef.current
    return () => {
      if (!el) return
      if (!el.paused) el.pause?.()
      el.removeAttribute('src')
      if (el.readyState > 0 || el.networkState === 2) el.load?.()
    }
  }, [src])

  const extension = formatMediaExtension(path)
  const formattedSize = typeof size === 'number' && size > 0 ? formatMediaFileSize(size) : ''
  const missingVisualTrack =
    state.status === 'ready'
    && state.metadata !== null
    && state.metadata.width === 0
    && state.metadata.height === 0

  if (state.status === 'error' || resolvedMedia.failed) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center bg-[var(--color-surface-container-low)]">
        <PanelMessage
          icon={VideoOff}
          message={t('workspace.videoPreviewUnavailable')}
          action={(
            <>
              <Button
                variant="secondary"
                size="sm"
                icon={<RotateCw size={14} strokeWidth={1.75} aria-hidden="true" />}
                onClick={() => {
                  onRetry?.()
                  setState((prev) => ({
                    key: resetKey,
                    status: 'loading',
                    attempt: prev.attempt + 1,
                    metadata: null,
                  }))
                }}
              >
                {t('common.retry')}
              </Button>
              {absolutePath ? <OpenInSystemButton absolutePath={absolutePath} /> : null}
            </>
          )}
        />
      </div>
    )
  }

  const metaParts: string[] = []
  if (extension) metaParts.push(extension)
  if (state.metadata && state.metadata.width > 0 && state.metadata.height > 0) {
    metaParts.push(`${state.metadata.width}×${state.metadata.height}`)
  }
  if (state.metadata?.duration != null && Number.isFinite(state.metadata.duration) && state.metadata.duration > 0) {
    metaParts.push(formatMediaDuration(state.metadata.duration))
  }
  if (formattedSize) metaParts.push(formattedSize)

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--color-surface-container-low)]">
      {missingVisualTrack ? (
        <div
          role="status"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border)] bg-[var(--color-warning-container)] px-3 py-2 text-[12px] text-[var(--color-on-warning-container)]"
        >
          <span className="flex min-w-0 items-center gap-2">
            <AlertTriangle size={14} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
            <span className="min-w-0 leading-[1.4]">{t('workspace.videoCodecUnsupported')}</span>
          </span>
          {absolutePath ? <OpenInSystemButton absolutePath={absolutePath} /> : null}
        </div>
      ) : null}

      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4">
        <video
          ref={videoRef}
          key={`${src}|${state.attempt}`}
          src={src}
          aria-label={path}
          controls
          preload="metadata"
          playsInline
          className="max-h-full max-w-full rounded-[var(--radius-md)] bg-black shadow-[var(--shadow-card)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
          onLoadedMetadata={(event) => {
            const video = event.currentTarget
            setState((prev) => ({
              ...prev,
              status: 'ready',
              metadata: {
                duration: Number.isFinite(video.duration) ? video.duration : null,
                width: video.videoWidth,
                height: video.videoHeight,
              },
            }))
          }}
          onLoadedData={(event) => {
            const video = event.currentTarget
            setState((prev) => ({
              ...prev,
              status: 'ready',
              metadata: {
                duration: Number.isFinite(video.duration) ? video.duration : prev.metadata?.duration ?? null,
                width: video.videoWidth || prev.metadata?.width || 0,
                height: video.videoHeight || prev.metadata?.height || 0,
              },
            }))
          }}
          onError={() => {
            setState((prev) => ({ ...prev, status: 'error', metadata: null }))
          }}
        />
        {state.status === 'loading' ? (
          <div
            role="status"
            className="pointer-events-none absolute inset-x-0 bottom-6 flex justify-center"
          >
            <span className="flex items-center gap-1.5 rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-surface-container-lowest)] px-2.5 py-1 text-[12px] text-[var(--color-text-secondary)] shadow-[var(--shadow-dropdown)]">
              <Spinner size={12} />
              <span>{t('workspace.videoLoading')}</span>
            </span>
          </div>
        ) : null}
      </div>

      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-t border-[var(--color-border)] bg-[var(--color-surface-container-lowest)] px-3 text-[11px] text-[var(--color-text-tertiary)]">
        <span className="flex min-w-0 items-center gap-1.5 tabular-nums">
          <Film size={12} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
          <span className="truncate">{metaParts.join(' · ') || path}</span>
        </span>
        {absolutePath ? (
          <IconButton
            icon={<ExternalLink size={14} strokeWidth={1.75} />}
            label={t('workspace.openInSystemApp')}
            size="sm"
            tone="muted"
            onClick={() => {
              void openLocalFileWithSystem(absolutePath).catch(() => reportOpenFailure(absolutePath))
            }}
          />
        ) : null}
      </div>
    </div>
  )
}
