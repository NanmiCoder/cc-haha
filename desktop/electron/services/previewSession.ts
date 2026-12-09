import { randomUUID } from 'node:crypto'
import type { Session } from 'electron'

const PREVIEW_SESSION_PARTITION_PREFIX = 'cc-haha-preview-'

export function createPreviewSessionPartition(): string {
  return `${PREVIEW_SESSION_PARTITION_PREFIX}${randomUUID()}`
}

export type PreviewLocalAccess = {
  serverUrl: string
  token: string
}

export type LocalServerRequestDetails = {
  method?: string
  resourceType?: string
  url: string
  webContentsId?: number
}

export type LocalServerRequestAuthorizer = (
  details: LocalServerRequestDetails,
) => boolean

/**
 * Resolves the access a request should carry. It receives the request details
 * so a session shared by several windows can hand each one its own connection
 * instead of one process-wide connection.
 */
export type LocalServerAccessResolver = (
  details: LocalServerRequestDetails,
) => PreviewLocalAccess | null

const MAIN_RENDERER_MEDIA_PATHS = [
  '/api/desktop-ui/preferences/profile/avatar',
  '/api/filesystem/file',
]

const MAIN_RENDERER_MEDIA_PREFIXES = [
  '/api/open-targets/icons/',
  '/preview-fs/',
  '/local-file/',
]

function sameOrigin(left: string, right: string): boolean {
  try {
    return new URL(left).origin === new URL(right).origin
  } catch {
    return false
  }
}

/**
 * The packaged renderer is loaded from `file://`, so its intentional local
 * images and videos look like cross-site browser subresources to the sidecar.
 * Keep this allowlist limited to read-only media routes: arbitrary API fetches,
 * scripts, styles, frames and preview-window traffic must remain unauthenticated.
 */
export function isAllowlistedMainRendererMediaRequest(
  details: LocalServerRequestDetails,
  mainRendererWebContentsId: number,
): boolean {
  if (details.webContentsId !== mainRendererWebContentsId) return false

  const method = details.method?.toUpperCase()
  if (method !== 'GET' && method !== 'HEAD') return false
  if (details.resourceType !== 'image' && details.resourceType !== 'media') {
    return false
  }

  let pathname: string
  try {
    pathname = new URL(details.url).pathname
  } catch {
    return false
  }

  return MAIN_RENDERER_MEDIA_PATHS.includes(pathname) ||
    MAIN_RENDERER_MEDIA_PREFIXES.some((prefix) => pathname.startsWith(prefix))
}

export function configureLocalServerRequestAuth(
  webRequest: Pick<Session['webRequest'], 'onBeforeSendHeaders'>,
  resolveLocalAccess: LocalServerAccessResolver,
  shouldAuthorize: LocalServerRequestAuthorizer = () => true,
): void {
  webRequest.onBeforeSendHeaders((details, callback) => {
    const localAccess = resolveLocalAccess(details)
    if (
      !localAccess ||
      !sameOrigin(details.url, localAccess.serverUrl) ||
      !shouldAuthorize(details)
    ) {
      callback({ requestHeaders: details.requestHeaders })
      return
    }

    callback({
      requestHeaders: {
        ...details.requestHeaders,
        Authorization: `Bearer ${localAccess.token}`,
      },
    })
  })
}

export function configurePreviewSessionPermissions(
  session: Pick<Session, 'setPermissionCheckHandler' | 'setPermissionRequestHandler'>,
): void {
  session.setPermissionCheckHandler(() => false)
  session.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false)
  })
}
