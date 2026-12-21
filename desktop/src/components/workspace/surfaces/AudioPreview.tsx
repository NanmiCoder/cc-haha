import { useEffect, useMemo, useRef, useState } from 'react'
import { ExternalLink, FileAudio, RotateCw, VolumeX } from 'lucide-react'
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

export type AudioPreviewProps = {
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

/**
 * The workspace's audio preview surface: streams a workspace or registered-root
 * audio file via HTTP byte-range routes (`/preview-fs` / `/local-file`) using
 * a short-lived single-file media grant so large files (up to 2 GiB) never
 * buffer into JS memory across Electron, local Web UI, H5, or remote servers.
 */
export function AudioPreview({
  sessionId,
  path,
  watchPath,
  absolutePath,
  size,
  version,
  mediaToken,
  onRetry,
}: AudioPreviewProps) {
  const t = useTranslation()
  const audioRef = useRef<HTMLAudioElement>(null)
  const streamPath = watchPath || path
  const resetKey = `${sessionId}\u0000${streamPath}\u0000${version ?? ''}\u0000${mediaToken ?? ''}`

  const [state, setState] = useState<{
    key: string
    status: 'loading' | 'ready' | 'error'
    attempt: number
    duration: number | null
  }>({
    key: resetKey,
    status: 'loading',
    attempt: 0,
    duration: null,
  })

  if (state.key !== resetKey) {
    setState({ key: resetKey, status: 'loading', attempt: 0, duration: null })
  }

  const streamSrc = useMemo(
    () => buildWorkspaceMediaSrc(sessionId, streamPath, { version, mediaToken, retryAttempt: state.attempt }),
    [sessionId, streamPath, version, mediaToken, state.attempt],
  )
  const resolvedMedia = useWorkspaceMediaSrc(streamSrc, size, state.attempt)
  const src = resolvedMedia.src

  useEffect(() => {
    const el = audioRef.current
    return () => {
      if (!el) return
      if (!el.paused) el.pause?.()
      el.removeAttribute('src')
      if (el.readyState > 0 || el.networkState === 2) el.load?.()
    }
  }, [src])

  const fileName = path.split(/[\\/]/).pop() ?? path
  const extension = formatMediaExtension(path)
  const formattedSize = typeof size === 'number' && size > 0 ? formatMediaFileSize(size) : ''

  if (state.status === 'error' || resolvedMedia.failed) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center bg-[var(--color-surface-container-low)]">
        <PanelMessage
          icon={VolumeX}
          message={t('workspace.audioPreviewUnavailable')}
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
                    duration: null,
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
  if (state.duration != null && Number.isFinite(state.duration) && state.duration > 0) {
    metaParts.push(formatMediaDuration(state.duration))
  }
  if (formattedSize) metaParts.push(formattedSize)

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--color-surface-container-low)]">
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <div className="v6c-glass-card flex w-full max-w-[460px] flex-col gap-4 rounded-[var(--radius-xl)] border border-[var(--color-border)] p-5">
          <div className="flex items-center gap-3">
            <span
              aria-hidden="true"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-surface-container)] text-[var(--color-text-secondary)]"
            >
              <FileAudio size={18} strokeWidth={1.75} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[14px] font-medium text-[var(--color-text-primary)]" title={fileName}>
                {fileName}
              </div>
              {metaParts.length > 0 ? (
                <div className="mt-0.5 truncate text-[12px] tabular-nums text-[var(--color-text-tertiary)]">
                  {metaParts.join(' · ')}
                </div>
              ) : null}
            </div>
          </div>

          <audio
            ref={audioRef}
            key={`${src}|${state.attempt}`}
            src={src}
            aria-label={path}
            controls
            preload="metadata"
            className="w-full"
            onLoadedMetadata={(event) => {
              const audio = event.currentTarget
              setState((prev) => ({
                ...prev,
                status: 'ready',
                duration: Number.isFinite(audio.duration) ? audio.duration : null,
              }))
            }}
            onCanPlay={() => {
              setState((prev) => (prev.status === 'ready' ? prev : { ...prev, status: 'ready' }))
            }}
            onError={() => {
              setState((prev) => ({ ...prev, status: 'error', duration: null }))
            }}
          />

          {state.status === 'loading' ? (
            <div role="status" className="flex items-center gap-1.5 text-[12px] text-[var(--color-text-tertiary)]">
              <Spinner size={12} />
              <span>{t('workspace.audioLoading')}</span>
            </div>
          ) : null}
        </div>
      </div>

      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-t border-[var(--color-border)] bg-[var(--color-surface-container-lowest)] px-3 text-[11px] text-[var(--color-text-tertiary)]">
        <span className="flex min-w-0 items-center gap-1.5 tabular-nums">
          <FileAudio size={12} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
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
