import { getDesktopHost } from './desktopHost'

export type RemoteLoopbackOAuthStart = (options: {
  manual: true
  redirectPort?: number
}) => Promise<{
  authorizeUrl: string
  state: string
  redirectUri?: string
  callbackPath?: string
  callbackPort?: number
}>

export type RemoteLoopbackOAuthComplete = (payload: {
  code?: string
  state?: string
  callbackUrl?: string
  callbackInput?: string
}) => Promise<unknown>

/**
 * Orchestrate an OAuth flow against a remote server using Electron's temporary
 * local loopback relay when available (zero copy-paste), falling back smoothly
 * to manual callback-URL paste when the preferred port is unavailable or when
 * running outside Electron.
 */
export async function startRemoteLoopbackOAuthFlow(options: {
  callbackPath: string
  preferredPort?: number
  startRemote: RemoteLoopbackOAuthStart
  completeRemote: RemoteLoopbackOAuthComplete
  onAuthorized: () => Promise<void> | void
  onError: (message: string) => void
  onRequireManualPaste: (authorizeUrl: string) => void
}): Promise<{ relayId: string | null; authorizeUrl: string; usedLocalRelay: boolean }> {
  const host = getDesktopHost()
  const localSync = host.localSync

  let relayId: string | null = null
  let relayPort: number | undefined

  if (localSync) {
    try {
      const started = await localSync.startOAuthRelay({
        callbackPath: options.callbackPath,
        preferredPort: options.preferredPort,
      })
      relayId = started.relayId
      relayPort = started.port
    } catch {
      // Preferred port busy (e.g., 1455 held locally) -> fall back to manual URL paste
      relayId = null
      relayPort = undefined
    }
  }

  let session: Awaited<ReturnType<RemoteLoopbackOAuthStart>>
  try {
    session = await options.startRemote({
      manual: true,
      ...(relayPort ? { redirectPort: relayPort } : {}),
    })
  } catch (error) {
    if (relayId && localSync) {
      void localSync.cancelOAuthRelay(relayId).catch(() => {})
    }
    throw error
  }

  if (relayId && localSync) {
    const activeRelayId = relayId
    // Register the relay wait BEFORE opening the browser so an instant
    // auto-approved OAuth redirect can never race ahead of the IPC waiter.
    void localSync.waitOAuthRelay({ relayId: activeRelayId, timeoutMs: 300_000 })
      .then(async (result) => {
        if (!result.ok) {
          if (result.error !== 'Cancelled') {
            options.onError(result.error)
          }
          return
        }
        try {
          await options.completeRemote({ code: result.code, state: result.state })
          await options.onAuthorized()
        } catch (err) {
          options.onError(err instanceof Error ? err.message : String(err))
        }
      })
      .catch((err) => {
        options.onError(err instanceof Error ? err.message : String(err))
      })

    try {
      await host.shell.open(session.authorizeUrl)
    } catch {
      // Keep relay & authorizeUrl available so user can copy/open manually.
    }

    return { relayId: activeRelayId, authorizeUrl: session.authorizeUrl, usedLocalRelay: true }
  }

  try {
    await host.shell.open(session.authorizeUrl)
  } catch {
    // Keep authorizeUrl available so user can copy/open manually.
  }

  options.onRequireManualPaste(session.authorizeUrl)
  return { relayId: null, authorizeUrl: session.authorizeUrl, usedLocalRelay: false }
}
