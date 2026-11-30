import { useEffect, useState, useSyncExternalStore } from 'react'
import { getAuthToken, getBaseUrl } from '@/api/client'
import type { CustomThemeVisuals } from '@/api/themes'
import {
  getAppliedCustomThemeVisuals,
  subscribeAppliedCustomThemeVisuals,
} from '@/theme/customThemeRuntime'
import { parseUploadedAssetRef } from '../../../../src/shared/themeVisualCatalog'
import claudeFableUrl from '@/assets/theme-skins/claude-fable.webp'
import claudeOpusUrl from '@/assets/theme-skins/claude-opus.webp'

export const BUILTIN_MASCOT_URLS: Readonly<Record<string, string>> = {
  'claude-fable': claudeFableUrl,
  'claude-opus': claudeOpusUrl,
}

const MAX_UPLOADED_BLOB_CACHE = 32
const uploadedBlobUrlCache = new Map<string, string>()
const uploadedBlobInFlight = new Map<string, Promise<string | null>>()

export function revokeUploadedThemeAssetUrl(assetId: string): void {
  const cached = uploadedBlobUrlCache.get(assetId)
  if (!cached) return
  uploadedBlobUrlCache.delete(assetId)
  if (typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(cached)
  }
}

function rememberUploadedBlobUrl(assetId: string, objectUrl: string): void {
  if (uploadedBlobUrlCache.has(assetId)) {
    uploadedBlobUrlCache.delete(assetId)
  }
  uploadedBlobUrlCache.set(assetId, objectUrl)
  while (uploadedBlobUrlCache.size > MAX_UPLOADED_BLOB_CACHE) {
    const oldestKey = uploadedBlobUrlCache.keys().next().value
    if (!oldestKey) break
    revokeUploadedThemeAssetUrl(oldestKey)
  }
}

export function getBuiltinMascotUrl(assetId: string | null | undefined): string | null {
  if (!assetId) return null
  return BUILTIN_MASCOT_URLS[assetId] ?? null
}

async function fetchUploadedThemeAssetBlobUrl(assetId: string): Promise<string | null> {
  const cached = uploadedBlobUrlCache.get(assetId)
  if (cached) {
    rememberUploadedBlobUrl(assetId, cached)
    return cached
  }
  const existing = uploadedBlobInFlight.get(assetId)
  if (existing) return existing

  const promise = (async () => {
    try {
      const token = getAuthToken()
      const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {}
      const res = await fetch(`${getBaseUrl()}/api/themes/assets/${encodeURIComponent(assetId)}`, {
        headers,
      })
      if (!res.ok) return null
      const blob = await res.blob()
      const objectUrl = URL.createObjectURL(blob)
      rememberUploadedBlobUrl(assetId, objectUrl)
      return objectUrl
    } catch {
      return null
    } finally {
      uploadedBlobInFlight.delete(assetId)
    }
  })()

  uploadedBlobInFlight.set(assetId, promise)
  return promise
}

export function useAppliedCustomThemeVisuals(): CustomThemeVisuals | null {
  return useSyncExternalStore(
    subscribeAppliedCustomThemeVisuals,
    getAppliedCustomThemeVisuals,
    () => null,
  )
}

export function useResolvedThemeAssetUrl(ref: string | null | undefined): string | null {
  const builtin = getBuiltinMascotUrl(ref)
  const uploadedId = ref && !builtin ? parseUploadedAssetRef(ref) : null
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(() => {
    if (builtin) return builtin
    if (uploadedId) return uploadedBlobUrlCache.get(uploadedId) ?? null
    return null
  })

  useEffect(() => {
    if (builtin) {
      setResolvedUrl(builtin)
      return
    }
    if (!uploadedId) {
      setResolvedUrl(null)
      return
    }
    const cached = uploadedBlobUrlCache.get(uploadedId)
    if (cached) {
      setResolvedUrl(cached)
      return
    }
    let cancelled = false
    void fetchUploadedThemeAssetBlobUrl(uploadedId).then((url) => {
      if (!cancelled) setResolvedUrl(url)
    })
    return () => {
      cancelled = true
    }
  }, [builtin, uploadedId])

  return builtin ?? resolvedUrl
}
