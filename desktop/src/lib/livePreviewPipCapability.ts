import { getAuthToken, getBaseUrl } from '../api/client'
import { getDesktopHost } from './desktopHost'
import { isPublicAccessRuntime } from './publicAccessRuntime'
import { isTouchH5Document } from './touchH5'

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.trim().replace(/^\[/, '').replace(/\]$/, '').toLowerCase()
  if (normalized === 'localhost' || normalized === '::1') return true
  const parts = normalized.split('.')
  if (parts.length !== 4 || parts[0] !== '127') return false
  return parts.every((part) => /^\d+$/.test(part) && Number(part) >= 0 && Number(part) <= 255)
}

function isLoopbackUrl(rawUrl: string): boolean {
  try {
    return isLoopbackHost(new URL(rawUrl).hostname)
  } catch {
    return false
  }
}

/**
 * True only when this runtime can display and authenticate Live Automation PiP
 * (`/ws/browser-use-live` requires local-trusted or remote-desktop auth).
 *
 * - False in Touch-H5 (mobile/tablet browsers never show corner PiP).
 * - True in the Electron desktop runtime (local or remote-desktop).
 * - False in public `/remote` H5, non-loopback LAN/WAN browser H5, or
 *   token-authenticated browser H5 (where `/ws/browser-use-live` returns 403).
 * - True in unauthenticated loopback browser dev/test runtimes.
 */
export function canUseLivePreviewPip(): boolean {
  if (isTouchH5Document()) return false
  if (getDesktopHost().isDesktop) return true
  if (isPublicAccessRuntime()) return false
  if (getAuthToken()) return false
  return isLoopbackUrl(getBaseUrl())
}
