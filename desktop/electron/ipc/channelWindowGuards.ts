import { ELECTRON_IPC_CHANNELS, type ElectronIpcChannel } from './channels'

/**
 * Who may invoke a channel that acts on this machine rather than on the
 * connection a window happens to hold.
 *
 * `local-workspace` is the local window only. The two companion audiences add
 * the auxiliary window that legitimately drives that capability from its own
 * preload, while still refusing a remote workspace window.
 */
export type LocalCapabilityAudience =
  | 'local-workspace'
  | 'local-workspace-or-pet'
  | 'local-workspace-or-usage'

export type LocalCapabilityGuard = {
  audience: LocalCapabilityAudience
  /** Human-readable surface used in the rejection message. */
  capability: string
}

/**
 * Channels that touch this machine's files, pet packages, or auxiliary windows.
 *
 * A remote workspace window can load a remote server's UI, so it must never be
 * able to open a native file picker, read a local file's bytes, write a pet
 * package, read this machine's clipboard, or raise a companion window that
 * talks to the local service. The companion audiences exist because the pet
 * window calls `petsList`/`petsHide`/`petsShowContextMenu`/`petsFocusSession`
 * itself and the usage widget calls `usageWidgetHide`/`usageWidgetSetCompact`/
 * `usageWidgetSetAlwaysOnTop`/`usageWidgetSnapToTop`/`usageWidgetSyncMenuBar`
 * itself; every other channel here is driven by the workspace renderer only.
 */
export const LOCAL_CAPABILITY_GUARDS: ReadonlyMap<ElectronIpcChannel, LocalCapabilityGuard> = new Map([
  // Reading the clipboard exposes whatever the user last copied, so only the
  // local workspace window may do it. Writing is intentionally left out for
  // now so remote copy keeps working (pending product confirmation).
  [ELECTRON_IPC_CHANNELS.clipboardReadText, { audience: 'local-workspace', capability: 'Reading the clipboard' }],
  // `Open With` launches a local application on a local path.
  [ELECTRON_IPC_CHANNELS.shellOpenPath, { audience: 'local-workspace', capability: 'Open With' }],
  // The pet window reads the local pet catalog to render itself.
  [ELECTRON_IPC_CHANNELS.petsList, { audience: 'local-workspace-or-pet', capability: 'Listing local pets' }],
  // Image pickers open a native dialog and return the chosen file's bytes.
  [ELECTRON_IPC_CHANNELS.petsCreateFromImage, { audience: 'local-workspace', capability: 'The pet image picker' }],
  [ELECTRON_IPC_CHANNELS.petsCreateFromAtlas, { audience: 'local-workspace', capability: 'The pet atlas picker' }],
  [ELECTRON_IPC_CHANNELS.petsPickSourceSheet, { audience: 'local-workspace', capability: 'The pet action-sheet picker' }],
  // These write pet packages into the local config directory.
  [ELECTRON_IPC_CHANNELS.petsCreateFromAtlasBytes, { audience: 'local-workspace', capability: 'Creating a pet package' }],
  [ELECTRON_IPC_CHANNELS.petsOpenFolder, { audience: 'local-workspace', capability: 'Opening the pet folder' }],
  // Raising/hiding a companion window that is pinned to the local service.
  [ELECTRON_IPC_CHANNELS.petsShow, { audience: 'local-workspace', capability: 'Showing the pet window' }],
  [ELECTRON_IPC_CHANNELS.petsHide, { audience: 'local-workspace-or-pet', capability: 'Hiding the pet window' }],
  [ELECTRON_IPC_CHANNELS.petsDragWindow, { audience: 'local-workspace-or-pet', capability: 'Dragging the pet window' }],
  [ELECTRON_IPC_CHANNELS.petsSetIgnoreMouseEvents, { audience: 'local-workspace-or-pet', capability: 'Pet click-through' }],
  [ELECTRON_IPC_CHANNELS.petsSetInteractiveRegions, { audience: 'local-workspace-or-pet', capability: 'Pet interactive regions' }],
  [ELECTRON_IPC_CHANNELS.petsFocusMainWindow, { audience: 'local-workspace-or-pet', capability: 'Focusing the main window from the pet' }],
  [ELECTRON_IPC_CHANNELS.petsShowContextMenu, { audience: 'local-workspace-or-pet', capability: 'The pet context menu' }],
  [ELECTRON_IPC_CHANNELS.petsFocusSession, { audience: 'local-workspace-or-pet', capability: 'Focusing a pet session' }],
  [ELECTRON_IPC_CHANNELS.usageWidgetShow, { audience: 'local-workspace', capability: 'Showing the usage widget' }],
  [ELECTRON_IPC_CHANNELS.usageWidgetHide, { audience: 'local-workspace-or-usage', capability: 'Hiding the usage widget' }],
  [ELECTRON_IPC_CHANNELS.usageWidgetToggle, { audience: 'local-workspace', capability: 'Toggling the usage widget' }],
  // These resize, pin, snap, and sync the menu-bar presence of the usage
  // widget's own frame; the widget drives them from its preload.
  [ELECTRON_IPC_CHANNELS.usageWidgetSyncMenuBar, { audience: 'local-workspace-or-usage', capability: 'The usage menu bar' }],
  [ELECTRON_IPC_CHANNELS.usageWidgetSetCompact, { audience: 'local-workspace-or-usage', capability: 'Resizing the usage widget' }],
  [ELECTRON_IPC_CHANNELS.usageWidgetSetAlwaysOnTop, { audience: 'local-workspace-or-usage', capability: 'Pinning the usage widget' }],
  [ELECTRON_IPC_CHANNELS.usageWidgetSnapToTop, { audience: 'local-workspace-or-usage', capability: 'Snapping the usage widget' }],
  [ELECTRON_IPC_CHANNELS.usageWidgetDragWindow, { audience: 'local-workspace-or-usage', capability: 'Dragging the usage widget' }],
  [ELECTRON_IPC_CHANNELS.usageWidgetFocusMainWindow, { audience: 'local-workspace-or-usage', capability: 'Focusing the main window from the usage widget' }],
  [ELECTRON_IPC_CHANNELS.usageWidgetNotifyPreferencesChanged, { audience: 'local-workspace-or-usage', capability: 'Refreshing usage-widget preferences' }],
  // Opening settings raises the main window and injects a navigation
  // destination, so only the local workspace window may direct it.
  [ELECTRON_IPC_CHANNELS.usageWidgetOpenSettings, { audience: 'local-workspace', capability: 'Opening usage settings' }],
])

/** The facts a guard needs about the window that sent a channel. */
export type LocalCapabilitySender = {
  isMainFrame: boolean
  isPetWindow: boolean
  isUsageWidgetWindow: boolean
  /** This window's own connection, or null when it is not a workspace window. */
  workspaceConnectionMode: 'local' | 'remote' | null
}

/**
 * Pure decision behind the IPC guard, so both the host wiring and the tests use
 * the same rule. A companion audience adds exactly one auxiliary window; every
 * audience still requires either the local workspace window or that companion.
 */
export function isSenderAllowedForLocalCapability(
  guard: LocalCapabilityGuard,
  sender: LocalCapabilitySender,
): boolean {
  if (!sender.isMainFrame) return false
  if (guard.audience === 'local-workspace-or-pet' && sender.isPetWindow) return true
  if (guard.audience === 'local-workspace-or-usage' && sender.isUsageWidgetWindow) return true
  return sender.workspaceConnectionMode === 'local'
}
