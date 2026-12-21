import { randomBytes } from 'node:crypto'

export type WorkspaceMediaGrantRoute = 'preview-fs' | 'local-file'

export type WorkspaceMediaGrant = {
  route: WorkspaceMediaGrantRoute
  canonicalPath: string
  sessionId?: string
  expiresAt: number
}

const DEFAULT_GRANT_TTL_MS = 15 * 60 * 1000
const MAX_ACTIVE_GRANTS = 512

const activeGrants = new Map<string, WorkspaceMediaGrant>()

function pruneExpiredGrants(now: number): void {
  for (const [token, grant] of activeGrants) {
    if (grant.expiresAt <= now) {
      activeGrants.delete(token)
    }
  }
}

/**
 * Issue a short-lived, single-file read-only grant for streaming a video or
 * audio file from `/preview-fs` or `/local-file`.
 *
 * Native `<video>` / `<audio>` elements in non-Electron browsers (local Web UI,
 * LAN/mobile H5, `--mode remote`) cannot attach `Authorization: Bearer` headers,
 * and large media (up to 2 GiB) must stream via HTTP byte-range requests rather
 * than buffering whole files into JS `Blob` memory. Each grant authorizes only
 * one exact canonical file path on `GET`/`HEAD`, expires automatically, and
 * never exposes the master local or H5 credential.
 */
export function issueWorkspaceMediaGrant(
  grant: Omit<WorkspaceMediaGrant, 'expiresAt'>,
  ttlMs = DEFAULT_GRANT_TTL_MS,
): string {
  const now = Date.now()
  pruneExpiredGrants(now)
  while (activeGrants.size >= MAX_ACTIVE_GRANTS) {
    const oldestKey = activeGrants.keys().next().value
    if (!oldestKey) break
    activeGrants.delete(oldestKey)
  }
  const token = randomBytes(24).toString('base64url')
  activeGrants.set(token, {
    ...grant,
    expiresAt: now + ttlMs,
  })
  return token
}

/**
 * Look up a non-expired media grant matching the requested route (and session
 * for `/preview-fs`). Callers MUST additionally verify that the resolved
 * canonical file path equals `grant.canonicalPath` before serving bytes.
 */
export function lookupWorkspaceMediaGrant(
  token: string | null | undefined,
  route: WorkspaceMediaGrantRoute,
  sessionId?: string,
): WorkspaceMediaGrant | null {
  if (!token) return null
  const grant = activeGrants.get(token)
  if (!grant) return null
  if (grant.expiresAt <= Date.now()) {
    activeGrants.delete(token)
    return null
  }
  if (grant.route !== route) return null
  if (route === 'preview-fs' && grant.sessionId !== sessionId) return null
  return grant
}

export function clearWorkspaceMediaGrantsForTests(): void {
  activeGrants.clear()
}
