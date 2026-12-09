import { useEffect, useState } from 'react'
import { fetchServerImageBlobUrl } from '@/lib/authedImage'
import { getServerBaseUrl } from '@/lib/desktopRuntime'
import { isRootedLocalPath, localFileUrl, previewFsUrl } from '@/lib/handlePreviewLink'

/**
 * Cap for buffering remote cross-origin HTTPS media into a `blob:` URL when
 * Electron's `media-src` CSP blocks direct `<video src="https://...">` /
 * `<audio src="https://...">` playback. Loopback and same-origin H5 always
 * stream via HTTP byte-range routes with zero JS memory buffering.
 */
export const MAX_REMOTE_HTTPS_BLOB_BYTES = 50 * 1024 * 1024

export function formatMediaDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  const pad = (value: number) => String(value).padStart(2, '0')
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(secs)}` : `${pad(minutes)}:${pad(secs)}`
}

export function formatMediaFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

export function formatMediaExtension(filePath: string): string {
  const name = filePath.split(/[\\/]/).pop() ?? filePath
  const dot = name.lastIndexOf('.')
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toUpperCase() : ''
}

export function buildWorkspaceMediaSrc(
  sessionId: string,
  streamPath: string,
  options?: { version?: string; mediaToken?: string; retryAttempt?: number },
): string {
  const base = getServerBaseUrl()
  const rawUrl = isRootedLocalPath(streamPath)
    ? localFileUrl(base, streamPath)
    : previewFsUrl(base, sessionId, streamPath)
  const params = new URLSearchParams()
  if (options?.version) params.set('v', options.version)
  if (options?.mediaToken) params.set('mt', options.mediaToken)
  if (options?.retryAttempt && options.retryAttempt > 0) params.set('r', String(options.retryAttempt))
  const query = params.toString()
  return query ? `${rawUrl}?${query}` : rawUrl
}

export function isCrossOriginHttpsMediaUrl(src: string): boolean {
  try {
    const base = typeof window !== 'undefined' ? window.location.href : 'http://127.0.0.1'
    const target = new URL(src, base)
    if (target.protocol !== 'https:') return false
    if (typeof window === 'undefined') return false
    return target.origin !== window.location.origin
  } catch {
    return false
  }
}

export function useWorkspaceMediaSrc(
  streamSrc: string,
  size: number | undefined,
  retryAttempt: number,
): { src: string | undefined; failed: boolean } {
  const needsRemoteBlob = isCrossOriginHttpsMediaUrl(streamSrc)
  const tooLargeForBlob = needsRemoteBlob && typeof size === 'number' && size > MAX_REMOTE_HTTPS_BLOB_BYTES
  const fetchKey = `${streamSrc}\u0000${retryAttempt}`
  const [blobState, setBlobState] = useState<{
    key: string
    url?: string
    failed: boolean
  } | null>(null)

  useEffect(() => {
    if (!needsRemoteBlob || tooLargeForBlob) return
    let cancelled = false
    let objectUrl: string | null = null
    void fetchServerImageBlobUrl(streamSrc, retryAttempt > 0)
      .then((url) => {
        if (cancelled) {
          URL.revokeObjectURL?.(url)
          return
        }
        objectUrl = url
        setBlobState({ key: fetchKey, url, failed: false })
      })
      .catch(() => {
        if (!cancelled) {
          setBlobState({ key: fetchKey, failed: true })
        }
      })
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL?.(objectUrl)
    }
  }, [fetchKey, needsRemoteBlob, retryAttempt, streamSrc, tooLargeForBlob])

  if (!needsRemoteBlob) {
    return { src: streamSrc, failed: false }
  }
  if (tooLargeForBlob) {
    return { src: undefined, failed: true }
  }
  if (blobState?.key === fetchKey) {
    return { src: blobState.url, failed: blobState.failed }
  }
  return { src: undefined, failed: false }
}
