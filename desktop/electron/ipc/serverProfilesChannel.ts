import { ELECTRON_IPC_CHANNELS, type ElectronIpcChannel } from './channels'

/**
 * How a `desktop:server-profiles:*` channel may be reached.
 *
 * `workspace-read` is the read-only profile list: it carries only token
 * previews, and every workspace window needs it to render its environment
 * switcher and status. `main-window` covers everything that edits or acts on
 * this machine's saved connections and stays with the local window identity.
 */
export type ServerProfilesChannelAccess = 'workspace-read' | 'main-window'

/**
 * The access rule for a profile-management channel, or null for other channels.
 *
 * Only `get-state` is a workspace-wide read. The rest — save, delete,
 * test-connection, claim-pairing, switch, stop-local-sidecar — must keep the
 * `mainWindow` gate so a remote server's UI cannot rewrite or switch the local
 * profile list.
 */
export function serverProfilesChannelAccess(
  channel: ElectronIpcChannel,
): ServerProfilesChannelAccess | null {
  if (channel === ELECTRON_IPC_CHANNELS.serverProfilesGetState) return 'workspace-read'
  if (channel.startsWith('desktop:server-profiles:')) return 'main-window'
  return null
}

/** The facts the profile-channel gate needs about the sender. */
export type ServerProfilesSender = {
  isMainFrame: boolean
  /** The sender belongs to a workspace window the registry still holds. */
  isWorkspaceWindow: boolean
  /** The sender is the local window that owns host-level capabilities. */
  isMainWindow: boolean
}

/**
 * Pure decision so the tests can enumerate every profile-management channel.
 *
 * A subframe never passes either rule. A read is available to any workspace
 * window's main frame; a mutation is available only to the main window.
 */
export function isServerProfilesSenderAllowed(
  access: ServerProfilesChannelAccess,
  sender: ServerProfilesSender,
): boolean {
  if (!sender.isMainFrame) return false
  if (access === 'workspace-read') return sender.isWorkspaceWindow
  return sender.isWorkspaceWindow && sender.isMainWindow
}
