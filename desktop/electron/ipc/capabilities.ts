import { isIdlePowerSettings } from '../../src/lib/idlePower'
import { PUBLIC_ACCESS_CONSENT_VERSION } from '../../src/lib/desktopHost/types'
import { isPublicAccessConfiguration } from '../../src/lib/desktopHost/publicAccessConfiguration'
import {
  LOCAL_SERVER_PROFILE_ID,
  isServerConnectionTestInput,
  isServerPairingClaimInput,
  isServerProfileDeleteInput,
  isServerProfileSaveInput,
  isServerProfileSwitchInput,
  isServerWindowLocator,
  isValidProfileId,
} from '../../src/lib/desktopHost/serverProfileConfiguration'
import { ELECTRON_IPC_CHANNELS, type ElectronIpcChannel } from './channels'

type Validator = (payload: unknown) => boolean

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const noPayload: Validator = value => value === undefined
const optionalRecord: Validator = value => value === undefined || isRecord(value)
const stringPayload: Validator = value => typeof value === 'string'
const booleanPayload: Validator = value => typeof value === 'boolean'
const localImagePathPayload: Validator = value =>
  typeof value === 'string'
  && value.length > 0
  && value.length <= 32_768
  && !/[\u0000-\u001f\u007f]/.test(value)
const hasOnlyKeys = (value: Record<string, unknown>, allowedKeys: string[]) =>
  Object.keys(value).every(key => allowedKeys.includes(key))

const migrationPrepare: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['targetDir'])
  && typeof value.targetDir === 'string'
  && value.targetDir.trim().length > 0
  && value.targetDir.length <= 32_768
  && !/[\u0000-\u001f\u007f]/.test(value.targetDir)

const migrationIdentity: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['id'])
  && typeof value.id === 'string'
  && value.id.length > 0
  && value.id.length <= 200
  && /^[A-Za-z0-9._:-]+$/.test(value.id)

const MAX_TERMINAL_DIMENSION = 1_000
const MAX_TERMINAL_CWD_LENGTH = 4_096
const MAX_TERMINAL_WRITE_LENGTH = 1_048_576

const isTerminalSessionId = (value: unknown) =>
  typeof value === 'number'
  && Number.isSafeInteger(value)
  && value > 0

const isTerminalDimension = (value: unknown) =>
  typeof value === 'number'
  && Number.isInteger(value)
  && value > 0
  && value <= MAX_TERMINAL_DIMENSION

const sessionIdPayload: Validator = value =>
  typeof value === 'string'
  && value.length > 0
  && value.length <= 200
  && /^[A-Za-z0-9._:-]+$/.test(value)

const isSafeUiLabel = (value: unknown) =>
  typeof value === 'string'
  && value.trim().length > 0
  && value.length <= 120
  && !/[\u0000-\u001f\u007f-\u009f]/.test(value)

const hasValidPetIdentity = (value: Record<string, unknown>): boolean => {
  if (
    typeof value.slug !== 'string'
    || value.slug.length === 0
    || value.slug.length > 73
    || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.slug)
  ) return false
  return typeof value.displayName === 'string'
    && value.displayName.trim().length > 0
    && value.displayName.length <= 80
    && typeof value.description === 'string'
    && value.description.trim().length > 0
    && value.description.length <= 500
}

const petCreateFromAtlas: Validator = value => {
  if (!isRecord(value) || !hasOnlyKeys(value, [
    'slug',
    'displayName',
    'description',
    'dialogTitle',
    'dialogFilterName',
  ])) return false
  return hasValidPetIdentity(value)
    && (value.dialogTitle === undefined || isSafeUiLabel(value.dialogTitle))
    && (value.dialogFilterName === undefined || isSafeUiLabel(value.dialogFilterName))
}

const petPickSourceSheet: Validator = value => {
  if (value === undefined) return true
  if (!isRecord(value) || !hasOnlyKeys(value, ['dialogTitle', 'dialogFilterName'])) return false
  return (value.dialogTitle === undefined || isSafeUiLabel(value.dialogTitle))
    && (value.dialogFilterName === undefined || isSafeUiLabel(value.dialogFilterName))
}

/** Matches DEFAULT_CUSTOM_PET_MAX_IMAGE_BYTES so oversized atlases are dropped at the boundary. */
const MAX_PET_ATLAS_PAYLOAD_BYTES = 8 * 1024 * 1024

const petCreateFromAtlasBytes: Validator = value => {
  if (!isRecord(value) || !hasOnlyKeys(value, [
    'slug',
    'displayName',
    'description',
    'atlasData',
    'mimeType',
  ])) return false
  if (
    !(value.atlasData instanceof Uint8Array)
    || value.atlasData.byteLength === 0
    || value.atlasData.byteLength > MAX_PET_ATLAS_PAYLOAD_BYTES
  ) return false
  if (value.mimeType !== 'image/png' && value.mimeType !== 'image/webp') return false
  return hasValidPetIdentity(value)
}

const petContextMenu: Validator = value => {
  if (!isRecord(value) || !hasOnlyKeys(value, ['closeLabel'])) return false
  if (typeof value.closeLabel !== 'string' || value.closeLabel.length > 80) return false
  const closeLabel = value.closeLabel.trim()
  return closeLabel.length > 0
    && closeLabel.length <= 80
    && !/[\u0000-\u001f\u007f-\u009f]/.test(value.closeLabel)
}

const petWindowDrag: Validator = value => {
  if (!isRecord(value) || !hasOnlyKeys(value, ['phase', 'x', 'y'])) return false
  if (value.phase !== 'start' && value.phase !== 'move' && value.phase !== 'end') return false
  return ['x', 'y'].every((key) =>
    typeof value[key] === 'number'
    && Number.isFinite(value[key])
    && Math.abs(value[key]) <= 1_000_000)
}

const commandInvoke: Validator = value =>
  isRecord(value)
  && typeof value.command === 'string'
  && value.command.length > 0
  && (value.args === undefined || isRecord(value.args))

const terminalWrite: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['sessionId', 'data'])
  && isTerminalSessionId(value.sessionId)
  && typeof value.data === 'string'
  && value.data.length <= MAX_TERMINAL_WRITE_LENGTH

const terminalSpawn: Validator = value =>
  value === undefined
  || (
    isRecord(value)
    && hasOnlyKeys(value, ['cols', 'rows', 'cwd', 'requestId'])
    && (value.requestId === undefined || (typeof value.requestId === 'string' && value.requestId.length > 0 && value.requestId.length <= 128))
    && (value.cols === undefined || isTerminalDimension(value.cols))
    && (value.rows === undefined || isTerminalDimension(value.rows))
    && (
      value.cwd === undefined
      || (
        typeof value.cwd === 'string'
        && value.cwd.length <= MAX_TERMINAL_CWD_LENGTH
        && !value.cwd.includes('\0')
      )
    )
  )

const terminalResize: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['sessionId', 'cols', 'rows'])
  && isTerminalSessionId(value.sessionId)
  && isTerminalDimension(value.cols)
  && isTerminalDimension(value.rows)

const terminalSessionId: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['sessionId'])
  && isTerminalSessionId(value.sessionId)

// `Number.isFinite`, not `typeof === 'number'`: `NaN` and `Infinity` are
// numbers, and they reach `normalizePreviewBounds`, which throws — turning a
// malformed message into an unhandled rejection in the renderer.
const boundsPayload: Validator = value =>
  isRecord(value)
  && Number.isFinite(value.x)
  && Number.isFinite(value.y)
  && Number.isFinite(value.width)
  && Number.isFinite(value.height)

const petInteractiveRegions: Validator = value =>
  Array.isArray(value)
  && value.length > 0
  && value.length <= 8
  && value.every((region) =>
    isRecord(region)
    && hasOnlyKeys(region, ['x', 'y', 'width', 'height'])
    && ['x', 'y', 'width', 'height'].every((key) =>
      typeof region[key] === 'number'
      && Number.isInteger(region[key])
      && region[key] >= (key === 'width' || key === 'height' ? 1 : 0)
      && region[key] <= 2_000))

const urlWithOptionalBounds: Validator = value =>
  isRecord(value)
  && typeof value.url === 'string'
  && (value.bounds === undefined || boundsPayload(value.bounds))

const zoomPayload: Validator = value => typeof value === 'number' && Number.isFinite(value)

const MAX_WORKSPACE_BROWSER_FIND_LENGTH = 2_048

const isWorkspaceBrowserId = (value: unknown) =>
  typeof value === 'string'
  && value.length > 0
  && value.length <= 200
  && /^[A-Za-z0-9._:-]+$/.test(value)

const workspaceBrowserTab: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['tabId'])
  && isWorkspaceBrowserId(value.tabId)

// `webContentsId` names the renderer's `<webview>` guest. It is only a claim:
// the main process adopts it solely if it is a browser guest of the main window.
const workspaceBrowserCreate: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['tabId', 'sessionId', 'storageId', 'url', 'webContentsId'])
  && isWorkspaceBrowserId(value.tabId)
  && (value.sessionId === undefined || sessionIdPayload(value.sessionId))
  && isWorkspaceBrowserId(value.storageId)
  && (value.url === undefined || (typeof value.url === 'string' && value.url.length <= 8_192))
  && typeof value.webContentsId === 'number'
  && Number.isSafeInteger(value.webContentsId)
  && value.webContentsId > 0

const workspaceBrowserMenuLabelKeys = ['find', 'print', 'zoom', 'zoomIn', 'zoomOut', 'zoomReset', 'capture', 'pickElement', 'downloads', 'history', 'openExternal']

const workspaceBrowserShowMenu: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['tabId', 'x', 'y', 'labels', 'zoomFactor', 'hasPage', 'canOpenExternal'])
  && isWorkspaceBrowserId(value.tabId)
  && Number.isFinite(value.x)
  && Number.isFinite(value.y)
  && typeof value.zoomFactor === 'number' && Number.isFinite(value.zoomFactor) && value.zoomFactor > 0
  && typeof value.hasPage === 'boolean'
  && typeof value.canOpenExternal === 'boolean'
  && isRecord(value.labels)
  && hasOnlyKeys(value.labels, workspaceBrowserMenuLabelKeys)
  && workspaceBrowserMenuLabelKeys.every((key) => {
    const label = (value.labels as Record<string, unknown>)[key]
    return typeof label === 'string' && label.length > 0 && label.length <= 200 && !/[\r\n\0]/.test(label)
  })

const workspaceBrowserNavigate: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['tabId', 'url'])
  && isWorkspaceBrowserId(value.tabId)
  && typeof value.url === 'string'
  && value.url.length > 0
  && value.url.length <= 8_192

const workspaceBrowserReload: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['tabId', 'ignoreCache'])
  && isWorkspaceBrowserId(value.tabId)
  && (value.ignoreCache === undefined || typeof value.ignoreCache === 'boolean')

const workspaceBrowserSetVisible: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['tabId', 'visible'])
  && isWorkspaceBrowserId(value.tabId)
  && typeof value.visible === 'boolean'

const workspaceBrowserSetZoom: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['tabId', 'factor'])
  && isWorkspaceBrowserId(value.tabId)
  && zoomPayload(value.factor)

const workspaceBrowserFind: Validator = value => {
  if (!isRecord(value) || !hasOnlyKeys(value, ['tabId', 'text', 'options'])) return false
  if (!isWorkspaceBrowserId(value.tabId)) return false
  if (typeof value.text !== 'string' || value.text.length > MAX_WORKSPACE_BROWSER_FIND_LENGTH) return false
  const options = value.options
  if (options === undefined) return true
  if (!isRecord(options) || !hasOnlyKeys(options, ['forward', 'findNext', 'matchCase'])) return false
  return ['forward', 'findNext', 'matchCase'].every(key =>
    options[key] === undefined || typeof options[key] === 'boolean')
}

const workspaceBrowserCapture: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['tabId', 'kind'])
  && isWorkspaceBrowserId(value.tabId)
  && (value.kind === 'full' || value.kind === 'viewport')

// The payload itself is the preview-agent protocol, re-validated in the main
// process before it reaches a page; only the addressing is checked here.
const workspaceBrowserMessage: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['tabId', 'payload'])
  && isWorkspaceBrowserId(value.tabId)

const browserUseTabReady: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['requestId', 'tabId', 'ok', 'error'])
  && isWorkspaceBrowserId(value.requestId)
  && typeof value.ok === 'boolean'
  && (value.ok
    ? isWorkspaceBrowserId(value.tabId)
    : (value.tabId === undefined || value.tabId === '' || isWorkspaceBrowserId(value.tabId)))
  && (value.error === undefined || (typeof value.error === 'string' && value.error.length <= 1_000))

const browserUseCursorArrived: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['moveId', 'tabId', 'skipped'])
  && isWorkspaceBrowserId(value.moveId)
  && isWorkspaceBrowserId(value.tabId)
  && (value.skipped === undefined || typeof value.skipped === 'boolean')

const browserUseUserAction: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['tabId', 'action', 'reason'])
  && isWorkspaceBrowserId(value.tabId)
  && (value.action === 'takeover' || value.action === 'resume' || value.action === 'stop' || value.action === 'cancel')
  && (value.reason === undefined || (typeof value.reason === 'string' && value.reason.length <= 500))

// The colors reach BrowserWindow.setBackgroundColor, so they are pinned to a
// literal 6-digit #RRGGBB. This is load-bearing, not tidiness: that API also
// accepts #AARRGGBB, so an 8-digit value would let a compromised renderer make
// a window translucent or fully transparent — click-through and overlay
// spoofing. Do not relax this into "any CSS color".
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/
const appliedAppearance: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['isDark', 'background', 'lightBackground', 'darkBackground', 'followSystem'])
  && typeof value.isDark === 'boolean'
  && typeof value.followSystem === 'boolean'
  && typeof value.background === 'string'
  && HEX_COLOR.test(value.background)
  && typeof value.lightBackground === 'string'
  && HEX_COLOR.test(value.lightBackground)
  && (value.darkBackground === undefined
    || (typeof value.darkBackground === 'string' && HEX_COLOR.test(value.darkBackground)))

const updateCheckOptions: Validator = value => {
  if (value === undefined) return true
  if (!isRecord(value) || !hasOnlyKeys(value, ['proxy'])) return false
  return value.proxy === undefined || (typeof value.proxy === 'string' && value.proxy.trim().length > 0)
}

const localePreference: Validator = value =>
  value === 'en'
  || value === 'zh'
  || value === 'zh-TW'
  || value === 'jp'
  || value === 'kr'

const launchAtLoginOptions: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['openAtLogin', 'openAsHidden'])
  && typeof value.openAtLogin === 'boolean'
  && (value.openAsHidden === undefined || typeof value.openAsHidden === 'boolean')

export const usageWidgetShowOptions: Validator = value =>
  value === undefined
  || (
    isRecord(value)
    && hasOnlyKeys(value, ['compact', 'alwaysOnTop'])
    && (value.compact === undefined || typeof value.compact === 'boolean')
    && (value.alwaysOnTop === undefined || typeof value.alwaysOnTop === 'boolean')
  )

const usageWidgetMenuBarSync: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['enabled', 'title', 'tooltip'])
  && typeof value.enabled === 'boolean'
  && (value.title === undefined || (typeof value.title === 'string' && value.title.length <= 64))
  && (value.tooltip === undefined || (typeof value.tooltip === 'string' && value.tooltip.length <= 240))

const usageWidgetSettingsTab: Validator = value =>
  value === undefined || value === 'general' || value === 'providers'

const localSyncReadProviders: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['ids'])
  && Array.isArray(value.ids)
  && value.ids.length <= 100
  && value.ids.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 128)

const localSyncReadSkillBundle: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['name', 'rootFlavor'])
  && typeof value.name === 'string'
  && value.name.length > 0
  && value.name.length <= 128
  && !value.name.includes('/')
  && !value.name.includes('\\')
  && !value.name.includes('..')
  && (value.rootFlavor === 'claude' || value.rootFlavor === 'agents')

const localSyncStartOAuthRelay: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['callbackPath', 'preferredPort'])
  && typeof value.callbackPath === 'string'
  && value.callbackPath.startsWith('/')
  && value.callbackPath.length <= 128
  && (value.preferredPort === undefined || (typeof value.preferredPort === 'number' && Number.isInteger(value.preferredPort) && value.preferredPort >= 0 && value.preferredPort <= 65_535))

const localSyncWaitOAuthRelay: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['relayId', 'timeoutMs'])
  && typeof value.relayId === 'string'
  && value.relayId.length > 0
  && value.relayId.length <= 128
  && (value.timeoutMs === undefined || (typeof value.timeoutMs === 'number' && Number.isFinite(value.timeoutMs) && value.timeoutMs > 0))

const localSyncCancelOAuthRelay: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['relayId'])
  && typeof value.relayId === 'string'
  && value.relayId.length > 0
  && value.relayId.length <= 128

const hostTunnelStart: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['mode', 'tunnelToken', 'customUrl', 'keepAwake'])
  && (value.mode === 'quick' || value.mode === 'named')
  && (value.tunnelToken === undefined || (typeof value.tunnelToken === 'string' && value.tunnelToken.length <= 16_384))
  && (value.customUrl === undefined || (typeof value.customUrl === 'string' && value.customUrl.length <= 2_048))
  && (value.keepAwake === undefined || typeof value.keepAwake === 'boolean')

const isServerWindowBusyPolicy = (value: unknown) =>
  value === undefined || value === 'ask' || value === 'keep' || value === 'stop'

// Opening a window never stops the local service, so it carries no busy policy.
const serverWindowOpen: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['locator'])
  && isServerWindowLocator(value.locator)

const serverWindowSwitchOwnConnection: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['profileId', 'busyPolicy'])
  && isValidProfileId(value.profileId)
  && value.profileId !== LOCAL_SERVER_PROFILE_ID
  && isServerWindowBusyPolicy(value.busyPolicy)

/**
 * The same target and policy as `switchOwnConnection`, plus the explicit
 * "repoint this window" intent. It is a separate channel because the two make
 * opposite promises about the calling window: this one always rebinds it.
 */
const serverWindowRebindOwnWindow: Validator = value =>
  isRecord(value)
  && hasOnlyKeys(value, ['profileId', 'busyPolicy'])
  && isValidProfileId(value.profileId)
  && value.profileId !== LOCAL_SERVER_PROFILE_ID
  && isServerWindowBusyPolicy(value.busyPolicy)

export const ELECTRON_IPC_VALIDATORS = {
  [ELECTRON_IPC_CHANNELS.serverProfilesGetState]: noPayload,
  [ELECTRON_IPC_CHANNELS.serverProfilesSave]: isServerProfileSaveInput,
  [ELECTRON_IPC_CHANNELS.serverProfilesDelete]: isServerProfileDeleteInput,
  [ELECTRON_IPC_CHANNELS.serverProfilesTestConnection]: isServerConnectionTestInput,
  [ELECTRON_IPC_CHANNELS.serverProfilesClaimPairing]: isServerPairingClaimInput,
  [ELECTRON_IPC_CHANNELS.serverProfilesSwitch]: isServerProfileSwitchInput,
  [ELECTRON_IPC_CHANNELS.serverProfilesStopLocalSidecar]: noPayload,
  [ELECTRON_IPC_CHANNELS.serverWindowsOpen]: serverWindowOpen,
  [ELECTRON_IPC_CHANNELS.serverWindowsGetOwnConnection]: noPayload,
  [ELECTRON_IPC_CHANNELS.serverWindowsSwitchOwnConnection]: serverWindowSwitchOwnConnection,
  [ELECTRON_IPC_CHANNELS.serverWindowsRebindOwnWindow]: serverWindowRebindOwnWindow,
  [ELECTRON_IPC_CHANNELS.serverWindowsList]: noPayload,
  [ELECTRON_IPC_CHANNELS.localSyncScan]: noPayload,
  [ELECTRON_IPC_CHANNELS.localSyncReadProviders]: localSyncReadProviders,
  [ELECTRON_IPC_CHANNELS.localSyncReadSkillBundle]: localSyncReadSkillBundle,
  [ELECTRON_IPC_CHANNELS.localSyncStartOAuthRelay]: localSyncStartOAuthRelay,
  [ELECTRON_IPC_CHANNELS.localSyncWaitOAuthRelay]: localSyncWaitOAuthRelay,
  [ELECTRON_IPC_CHANNELS.localSyncCancelOAuthRelay]: localSyncCancelOAuthRelay,
  [ELECTRON_IPC_CHANNELS.appGetVersion]: noPayload,
  [ELECTRON_IPC_CHANNELS.filesReadImagePreview]: localImagePathPayload,
  [ELECTRON_IPC_CHANNELS.powerSetPreventSleepWhileRunning]: booleanPayload,
  [ELECTRON_IPC_CHANNELS.powerGetIdleActionState]: noPayload,
  [ELECTRON_IPC_CHANNELS.powerConfigureIdleAction]: isIdlePowerSettings,
  [ELECTRON_IPC_CHANNELS.powerCancelIdleAction]: noPayload,
  [ELECTRON_IPC_CHANNELS.appGetLocalePreference]: noPayload,
  [ELECTRON_IPC_CHANNELS.appSetLocalePreference]: localePreference,
  [ELECTRON_IPC_CHANNELS.appGetPreferredSystemLanguages]: noPayload,
  [ELECTRON_IPC_CHANNELS.appGetLaunchAtLoginStatus]: noPayload,
  [ELECTRON_IPC_CHANNELS.appSetLaunchAtLogin]: launchAtLoginOptions,
  [ELECTRON_IPC_CHANNELS.publicAccessGetStatus]: noPayload,
  [ELECTRON_IPC_CHANNELS.publicAccessConfigure]: isPublicAccessConfiguration,
  // Tracks the shared consent constant so a version bump cannot silently
  // invalidate the payload the renderer actually sends.
  [ELECTRON_IPC_CHANNELS.publicAccessStart]: value => value === PUBLIC_ACCESS_CONSENT_VERSION,
  [ELECTRON_IPC_CHANNELS.publicAccessStop]: noPayload,
  [ELECTRON_IPC_CHANNELS.publicAccessSetAutoStart]: booleanPayload,
  [ELECTRON_IPC_CHANNELS.publicAccessSetP2PEnabled]: booleanPayload,
  [ELECTRON_IPC_CHANNELS.publicAccessSetKeepAwake]: booleanPayload,
  [ELECTRON_IPC_CHANNELS.hostTunnelGetStatus]: noPayload,
  [ELECTRON_IPC_CHANNELS.hostTunnelStart]: hostTunnelStart,
  [ELECTRON_IPC_CHANNELS.hostTunnelStop]: noPayload,
  [ELECTRON_IPC_CHANNELS.hostTunnelSetKeepAwake]: booleanPayload,
  [ELECTRON_IPC_CHANNELS.runtimeGetServerUrl]: noPayload,
  [ELECTRON_IPC_CHANNELS.runtimeGetLocalAccessToken]: noPayload,
  [ELECTRON_IPC_CHANNELS.runtimeGetPetAccessToken]: noPayload,
  [ELECTRON_IPC_CHANNELS.runtimeGetUsageWidgetAccessToken]: noPayload,
  [ELECTRON_IPC_CHANNELS.commandInvoke]: commandInvoke,
  [ELECTRON_IPC_CHANNELS.clipboardReadText]: noPayload,
  [ELECTRON_IPC_CHANNELS.clipboardWriteText]: stringPayload,
  [ELECTRON_IPC_CHANNELS.shellOpen]: stringPayload,
  [ELECTRON_IPC_CHANNELS.shellOpenPath]: stringPayload,
  [ELECTRON_IPC_CHANNELS.shellShowItemInFolder]: stringPayload,
  [ELECTRON_IPC_CHANNELS.petsList]: noPayload,
  [ELECTRON_IPC_CHANNELS.petsCreateFromImage]: petCreateFromAtlas,
  [ELECTRON_IPC_CHANNELS.petsCreateFromAtlas]: petCreateFromAtlas,
  [ELECTRON_IPC_CHANNELS.petsPickSourceSheet]: petPickSourceSheet,
  [ELECTRON_IPC_CHANNELS.petsCreateFromAtlasBytes]: petCreateFromAtlasBytes,
  [ELECTRON_IPC_CHANNELS.petsOpenFolder]: noPayload,
  [ELECTRON_IPC_CHANNELS.petsShow]: noPayload,
  [ELECTRON_IPC_CHANNELS.petsHide]: noPayload,
  [ELECTRON_IPC_CHANNELS.petsShowContextMenu]: petContextMenu,
  [ELECTRON_IPC_CHANNELS.petsDragWindow]: petWindowDrag,
  [ELECTRON_IPC_CHANNELS.petsSetIgnoreMouseEvents]: booleanPayload,
  [ELECTRON_IPC_CHANNELS.petsSetInteractiveRegions]: petInteractiveRegions,
  [ELECTRON_IPC_CHANNELS.petsFocusMainWindow]: noPayload,
  [ELECTRON_IPC_CHANNELS.petsFocusSession]: sessionIdPayload,
  [ELECTRON_IPC_CHANNELS.usageWidgetShow]: usageWidgetShowOptions,
  [ELECTRON_IPC_CHANNELS.usageWidgetHide]: noPayload,
  [ELECTRON_IPC_CHANNELS.usageWidgetToggle]: usageWidgetShowOptions,
  [ELECTRON_IPC_CHANNELS.usageWidgetSetCompact]: booleanPayload,
  [ELECTRON_IPC_CHANNELS.usageWidgetSetAlwaysOnTop]: booleanPayload,
  [ELECTRON_IPC_CHANNELS.usageWidgetSnapToTop]: noPayload,
  [ELECTRON_IPC_CHANNELS.usageWidgetDragWindow]: petWindowDrag,
  [ELECTRON_IPC_CHANNELS.usageWidgetSyncMenuBar]: usageWidgetMenuBarSync,
  [ELECTRON_IPC_CHANNELS.usageWidgetFocusMainWindow]: noPayload,
  [ELECTRON_IPC_CHANNELS.usageWidgetOpenSettings]: usageWidgetSettingsTab,
  [ELECTRON_IPC_CHANNELS.usageWidgetNotifyPreferencesChanged]: noPayload,
  [ELECTRON_IPC_CHANNELS.usageWidgetGetTheme]: noPayload,
  [ELECTRON_IPC_CHANNELS.dialogOpen]: optionalRecord,
  [ELECTRON_IPC_CHANNELS.dialogSave]: optionalRecord,
  [ELECTRON_IPC_CHANNELS.updateCheck]: updateCheckOptions,
  [ELECTRON_IPC_CHANNELS.updateDownload]: noPayload,
  [ELECTRON_IPC_CHANNELS.updateInstall]: noPayload,
  [ELECTRON_IPC_CHANNELS.updatePrepareInstall]: noPayload,
  [ELECTRON_IPC_CHANNELS.updateCancelInstall]: noPayload,
  [ELECTRON_IPC_CHANNELS.updateRelaunch]: noPayload,
  [ELECTRON_IPC_CHANNELS.notificationPermissionState]: noPayload,
  [ELECTRON_IPC_CHANNELS.notificationRequestPermission]: noPayload,
  [ELECTRON_IPC_CHANNELS.notificationSend]: optionalRecord,
  [ELECTRON_IPC_CHANNELS.notificationActionAck]: optionalRecord,
  [ELECTRON_IPC_CHANNELS.windowMinimize]: noPayload,
  [ELECTRON_IPC_CHANNELS.windowToggleMaximize]: noPayload,
  [ELECTRON_IPC_CHANNELS.windowClose]: noPayload,
  [ELECTRON_IPC_CHANNELS.windowStartDragging]: noPayload,
  [ELECTRON_IPC_CHANNELS.windowRequestAttention]: noPayload,
  [ELECTRON_IPC_CHANNELS.windowFocus]: noPayload,
  [ELECTRON_IPC_CHANNELS.windowIsMaximized]: noPayload,
  [ELECTRON_IPC_CHANNELS.windowOpenThemeDiy]: noPayload,
  [ELECTRON_IPC_CHANNELS.terminalSpawn]: terminalSpawn,
  [ELECTRON_IPC_CHANNELS.terminalWrite]: terminalWrite,
  [ELECTRON_IPC_CHANNELS.terminalResize]: terminalResize,
  [ELECTRON_IPC_CHANNELS.terminalKill]: terminalSessionId,
  [ELECTRON_IPC_CHANNELS.terminalGetBashPath]: noPayload,
  [ELECTRON_IPC_CHANNELS.terminalSetBashPath]: value => value === null || stringPayload(value),
  [ELECTRON_IPC_CHANNELS.previewOpen]: urlWithOptionalBounds,
  [ELECTRON_IPC_CHANNELS.previewNavigate]: stringPayload,
  [ELECTRON_IPC_CHANNELS.previewSetBounds]: boundsPayload,
  [ELECTRON_IPC_CHANNELS.previewSetVisible]: booleanPayload,
  [ELECTRON_IPC_CHANNELS.previewSetZoom]: zoomPayload,
  [ELECTRON_IPC_CHANNELS.previewClose]: noPayload,
  [ELECTRON_IPC_CHANNELS.previewMessage]: () => true,
  [ELECTRON_IPC_CHANNELS.workspaceBrowserCreate]: workspaceBrowserCreate,
  [ELECTRON_IPC_CHANNELS.workspaceBrowserShowMenu]: workspaceBrowserShowMenu,
  [ELECTRON_IPC_CHANNELS.workspaceBrowserNavigate]: workspaceBrowserNavigate,
  [ELECTRON_IPC_CHANNELS.workspaceBrowserGoBack]: workspaceBrowserTab,
  [ELECTRON_IPC_CHANNELS.workspaceBrowserGoForward]: workspaceBrowserTab,
  [ELECTRON_IPC_CHANNELS.workspaceBrowserReload]: workspaceBrowserReload,
  [ELECTRON_IPC_CHANNELS.workspaceBrowserStop]: workspaceBrowserTab,
  [ELECTRON_IPC_CHANNELS.workspaceBrowserSetVisible]: workspaceBrowserSetVisible,
  [ELECTRON_IPC_CHANNELS.workspaceBrowserSetZoom]: workspaceBrowserSetZoom,
  [ELECTRON_IPC_CHANNELS.workspaceBrowserFind]: workspaceBrowserFind,
  [ELECTRON_IPC_CHANNELS.workspaceBrowserStopFind]: workspaceBrowserTab,
  [ELECTRON_IPC_CHANNELS.workspaceBrowserCapture]: workspaceBrowserCapture,
  [ELECTRON_IPC_CHANNELS.workspaceBrowserMessage]: workspaceBrowserMessage,
  [ELECTRON_IPC_CHANNELS.workspaceBrowserPrintToPdf]: workspaceBrowserTab,
  [ELECTRON_IPC_CHANNELS.workspaceBrowserClose]: workspaceBrowserTab,
  [ELECTRON_IPC_CHANNELS.browserUseTabReady]: browserUseTabReady,
  [ELECTRON_IPC_CHANNELS.browserUseCursorArrived]: browserUseCursorArrived,
  [ELECTRON_IPC_CHANNELS.browserUseUserAction]: browserUseUserAction,
  [ELECTRON_IPC_CHANNELS.appModeGet]: noPayload,
  [ELECTRON_IPC_CHANNELS.appModeSet]: optionalRecord,
  [ELECTRON_IPC_CHANNELS.appModePrepareRestart]: noPayload,
  [ELECTRON_IPC_CHANNELS.appModeRestart]: noPayload,
  [ELECTRON_IPC_CHANNELS.migrationPrepare]: migrationPrepare,
  [ELECTRON_IPC_CHANNELS.migrationStart]: migrationIdentity,
  [ELECTRON_IPC_CHANNELS.migrationStatus]: noPayload,
  [ELECTRON_IPC_CHANNELS.migrationCancel]: migrationIdentity,
  [ELECTRON_IPC_CHANNELS.adaptersRestartSidecar]: value => value === undefined || (isRecord(value) && hasOnlyKeys(value, ['target']) && value.target === 'wechat'),
  [ELECTRON_IPC_CHANNELS.zoomSet]: zoomPayload,
  [ELECTRON_IPC_CHANNELS.appearanceSetApplied]: appliedAppearance,
} satisfies Record<ElectronIpcChannel, Validator>

const allowedChannels = new Set<ElectronIpcChannel>(
  Object.values(ELECTRON_IPC_CHANNELS),
)

const petWindowChannels = new Set<ElectronIpcChannel>([
  ELECTRON_IPC_CHANNELS.appGetLocalePreference,
  ELECTRON_IPC_CHANNELS.appGetPreferredSystemLanguages,
  ELECTRON_IPC_CHANNELS.runtimeGetServerUrl,
  ELECTRON_IPC_CHANNELS.runtimeGetPetAccessToken,
  ELECTRON_IPC_CHANNELS.petsList,
  ELECTRON_IPC_CHANNELS.petsHide,
  ELECTRON_IPC_CHANNELS.petsShowContextMenu,
  ELECTRON_IPC_CHANNELS.petsDragWindow,
  ELECTRON_IPC_CHANNELS.petsSetIgnoreMouseEvents,
  ELECTRON_IPC_CHANNELS.petsSetInteractiveRegions,
  ELECTRON_IPC_CHANNELS.petsFocusMainWindow,
  ELECTRON_IPC_CHANNELS.petsFocusSession,
])

const usageWidgetWindowChannels = new Set<ElectronIpcChannel>([
  ELECTRON_IPC_CHANNELS.appGetLocalePreference,
  ELECTRON_IPC_CHANNELS.appGetPreferredSystemLanguages,
  ELECTRON_IPC_CHANNELS.runtimeGetServerUrl,
  ELECTRON_IPC_CHANNELS.runtimeGetUsageWidgetAccessToken,
  ELECTRON_IPC_CHANNELS.usageWidgetHide,
  ELECTRON_IPC_CHANNELS.usageWidgetSetCompact,
  ELECTRON_IPC_CHANNELS.usageWidgetSetAlwaysOnTop,
  ELECTRON_IPC_CHANNELS.usageWidgetSnapToTop,
  ELECTRON_IPC_CHANNELS.usageWidgetDragWindow,
  ELECTRON_IPC_CHANNELS.usageWidgetSyncMenuBar,
  ELECTRON_IPC_CHANNELS.usageWidgetFocusMainWindow,
  ELECTRON_IPC_CHANNELS.usageWidgetOpenSettings,
  ELECTRON_IPC_CHANNELS.usageWidgetNotifyPreferencesChanged,
  ELECTRON_IPC_CHANNELS.usageWidgetGetTheme,
])

export function isElectronIpcChannel(channel: string): channel is ElectronIpcChannel {
  return allowedChannels.has(channel as ElectronIpcChannel)
}

export function validateElectronIpcPayload(channel: ElectronIpcChannel, payload: unknown): boolean {
  return ELECTRON_IPC_VALIDATORS[channel](payload)
}

export function isElectronIpcChannelAllowedForPetWindow(channel: ElectronIpcChannel): boolean {
  return petWindowChannels.has(channel)
}

export function isElectronIpcChannelAllowedForUsageWidgetWindow(channel: ElectronIpcChannel): boolean {
  return usageWidgetWindowChannels.has(channel)
}
