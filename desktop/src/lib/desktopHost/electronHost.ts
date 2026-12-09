import type {
  DesktopHost,
  DesktopHostUnlisten,
  DesktopUpdate,
  DesktopUpdateDownloadEvent,
} from './types'
import {
  ELECTRON_EVENT_CHANNELS,
  ELECTRON_IPC_CHANNELS,
  type ElectronEventChannel,
  type ElectronIpcChannel,
} from '../../../electron/ipc/channels'
import { validateElectronIpcPayload } from '../../../electron/ipc/capabilities'

export type ElectronHostBridge = {
  invoke<T>(channel: ElectronIpcChannel, payload?: unknown): Promise<T>
  getPathForFile?(file: File): string
  subscribe<T>(
    channel: ElectronEventChannel,
    handler: (payload: T) => void,
  ): Promise<DesktopHostUnlisten>
}

type ElectronUpdateMetadata = {
  version: string
  body?: string | null
}

function safeInvoke<T>(
  bridge: ElectronHostBridge,
  channel: ElectronIpcChannel,
  payload?: unknown,
): Promise<T> {
  if (!validateElectronIpcPayload(channel, payload)) {
    return Promise.reject(new Error(`Invalid Electron IPC payload for ${channel}`))
  }
  return bridge.invoke<T>(channel, payload)
}

export function createElectronHost(bridge: ElectronHostBridge): DesktopHost {
  const invoke = <T>(channel: ElectronIpcChannel, payload?: unknown) =>
    safeInvoke<T>(bridge, channel, payload)
  const subscribe = <T>(channel: ElectronEventChannel, handler: (payload: T) => void) =>
    bridge.subscribe(channel, handler)
  const createUpdate = (metadata: ElectronUpdateMetadata): DesktopUpdate => ({
    version: metadata.version,
    body: metadata.body ?? null,
    async download(onEvent) {
      const unlisten = onEvent
        ? await subscribe<DesktopUpdateDownloadEvent>(ELECTRON_EVENT_CHANNELS.updateDownloadEvent, onEvent)
        : null
      try {
        await invoke(ELECTRON_IPC_CHANNELS.updateDownload)
      } finally {
        unlisten?.()
      }
    },
    install: () => invoke(ELECTRON_IPC_CHANNELS.updateInstall),
    close: () => invoke(ELECTRON_IPC_CHANNELS.updateCancelInstall),
  })

  return {
    serverProfiles: {
      getState: () => invoke(ELECTRON_IPC_CHANNELS.serverProfilesGetState),
      save: input => invoke(ELECTRON_IPC_CHANNELS.serverProfilesSave, input),
      delete: id => invoke(ELECTRON_IPC_CHANNELS.serverProfilesDelete, { id }),
      testConnection: input => invoke(ELECTRON_IPC_CHANNELS.serverProfilesTestConnection, input),
      claimPairing: input => invoke(ELECTRON_IPC_CHANNELS.serverProfilesClaimPairing, input),
      switchProfile: options => invoke(ELECTRON_IPC_CHANNELS.serverProfilesSwitch, options),
      stopLocalSidecar: () => invoke(ELECTRON_IPC_CHANNELS.serverProfilesStopLocalSidecar),
      onProfileChanged: handler => subscribe(ELECTRON_EVENT_CHANNELS.serverProfileChanged, handler),
    },
    serverWindows: {
      open: locator => invoke(ELECTRON_IPC_CHANNELS.serverWindowsOpen, { locator }),
      getOwnConnection: () => invoke(ELECTRON_IPC_CHANNELS.serverWindowsGetOwnConnection),
      switchOwnConnection: (profileId, busyPolicy) => invoke(
        ELECTRON_IPC_CHANNELS.serverWindowsSwitchOwnConnection,
        {
          profileId,
          ...(busyPolicy === undefined ? {} : { busyPolicy }),
        },
      ),
      rebindOwnWindow: (profileId, busyPolicy) => invoke(
        ELECTRON_IPC_CHANNELS.serverWindowsRebindOwnWindow,
        {
          profileId,
          ...(busyPolicy === undefined ? {} : { busyPolicy }),
        },
      ),
      list: () => invoke(ELECTRON_IPC_CHANNELS.serverWindowsList),
      onWindowsChanged: handler => subscribe(ELECTRON_EVENT_CHANNELS.serverWindowsChanged, handler),
    },
    hostTunnel: {
      getStatus: () => invoke(ELECTRON_IPC_CHANNELS.hostTunnelGetStatus),
      start: input => invoke(ELECTRON_IPC_CHANNELS.hostTunnelStart, input),
      stop: () => invoke(ELECTRON_IPC_CHANNELS.hostTunnelStop),
      setKeepAwake: enabled => invoke(ELECTRON_IPC_CHANNELS.hostTunnelSetKeepAwake, enabled),
      onStatusChanged: handler => subscribe(ELECTRON_EVENT_CHANNELS.hostTunnelStatusChanged, handler),
    },
    localSync: {
      scan: () => invoke(ELECTRON_IPC_CHANNELS.localSyncScan),
      readProviders: ids => invoke(ELECTRON_IPC_CHANNELS.localSyncReadProviders, { ids }),
      readSkillBundle: input => invoke(ELECTRON_IPC_CHANNELS.localSyncReadSkillBundle, input),
      startOAuthRelay: input => invoke(ELECTRON_IPC_CHANNELS.localSyncStartOAuthRelay, input),
      waitOAuthRelay: input => invoke(ELECTRON_IPC_CHANNELS.localSyncWaitOAuthRelay, input),
      cancelOAuthRelay: relayId => invoke(ELECTRON_IPC_CHANNELS.localSyncCancelOAuthRelay, { relayId }),
    },
    publicAccess: {
      getStatus: () => invoke(ELECTRON_IPC_CHANNELS.publicAccessGetStatus),
      configure: configuration => invoke(ELECTRON_IPC_CHANNELS.publicAccessConfigure, configuration),
      start: consentVersion => invoke(ELECTRON_IPC_CHANNELS.publicAccessStart, consentVersion),
      stop: () => invoke(ELECTRON_IPC_CHANNELS.publicAccessStop),
      setAutoStart: enabled => invoke(ELECTRON_IPC_CHANNELS.publicAccessSetAutoStart, enabled),
      setP2PEnabled: enabled => invoke(ELECTRON_IPC_CHANNELS.publicAccessSetP2PEnabled, enabled),
      setKeepAwake: enabled => invoke(ELECTRON_IPC_CHANNELS.publicAccessSetKeepAwake, enabled),
    },
    kind: 'electron',
    isDesktop: true,
    capabilities: {
      appMode: true,
      clipboard: true,
      dialogs: true,
      notifications: true,
      previewWebview: true,
      serverWindows: true,
      workspaceBrowser: true,
      shell: true,
      terminal: true,
      updates: true,
      windowControls: true,
      zoom: true,
    },
    runtime: {
      getServerUrl: () => invoke(ELECTRON_IPC_CHANNELS.runtimeGetServerUrl),
      getLocalAccessToken: () => invoke(ELECTRON_IPC_CHANNELS.runtimeGetLocalAccessToken),
    },
    app: {
      getVersion: () => invoke(ELECTRON_IPC_CHANNELS.appGetVersion),
      getLocalePreference: () => invoke(ELECTRON_IPC_CHANNELS.appGetLocalePreference),
      setLocalePreference: locale => invoke(ELECTRON_IPC_CHANNELS.appSetLocalePreference, locale),
      getPreferredSystemLanguages: () => invoke(ELECTRON_IPC_CHANNELS.appGetPreferredSystemLanguages),
      onLocaleChanged: handler => subscribe(ELECTRON_EVENT_CHANNELS.appLocaleChanged, handler),
      getLaunchAtLoginStatus: () => invoke(ELECTRON_IPC_CHANNELS.appGetLaunchAtLoginStatus),
      setLaunchAtLogin: options => invoke(ELECTRON_IPC_CHANNELS.appSetLaunchAtLogin, options),
    },
    commands: {
      invoke: (command, args) => invoke(ELECTRON_IPC_CHANNELS.commandInvoke, { command, args }),
    },
    power: {
      getIdleActionState: () => invoke(ELECTRON_IPC_CHANNELS.powerGetIdleActionState),
      configureIdleAction: settings => invoke(ELECTRON_IPC_CHANNELS.powerConfigureIdleAction, settings),
      cancelIdleAction: () => invoke(ELECTRON_IPC_CHANNELS.powerCancelIdleAction),
      onIdleActionState: handler => subscribe(ELECTRON_EVENT_CHANNELS.powerIdleActionState, handler),
      setPreventSleepWhileRunning: enabled => invoke(ELECTRON_IPC_CHANNELS.powerSetPreventSleepWhileRunning, enabled),
    },
    clipboard: {
      readText: () => invoke(ELECTRON_IPC_CHANNELS.clipboardReadText),
      writeText: text => invoke(ELECTRON_IPC_CHANNELS.clipboardWriteText, text),
    },
    files: {
      getPathForFile(file) {
        const nativePath = bridge.getPathForFile?.(file)
        if (nativePath) return nativePath
        const legacyPath = (file as File & { path?: unknown }).path
        return typeof legacyPath === 'string' ? legacyPath : ''
      },
      readImagePreview: filePath => invoke(ELECTRON_IPC_CHANNELS.filesReadImagePreview, filePath),
    },
    events: {
      listen: (_eventName, handler) => subscribe(ELECTRON_EVENT_CHANNELS.event, handler),
    },
    webview: {
      onDragDropEvent: handler => subscribe(ELECTRON_EVENT_CHANNELS.webviewDragDrop, handler),
    },
    shell: {
      open: target => invoke(ELECTRON_IPC_CHANNELS.shellOpen, target),
      openPath: path => invoke(ELECTRON_IPC_CHANNELS.shellOpenPath, path),
      showItemInFolder: path => invoke(ELECTRON_IPC_CHANNELS.shellShowItemInFolder, path),
    },
    pets: {
      list: () => invoke(ELECTRON_IPC_CHANNELS.petsList),
      createFromImage: input => invoke(ELECTRON_IPC_CHANNELS.petsCreateFromImage, input),
      createFromAtlas: input => invoke(ELECTRON_IPC_CHANNELS.petsCreateFromAtlas, input),
      pickSourceSheet: input => invoke(ELECTRON_IPC_CHANNELS.petsPickSourceSheet, input),
      createFromAtlasBytes: input => invoke(ELECTRON_IPC_CHANNELS.petsCreateFromAtlasBytes, input),
      openFolder: () => invoke(ELECTRON_IPC_CHANNELS.petsOpenFolder),
      show: () => invoke(ELECTRON_IPC_CHANNELS.petsShow),
      hide: () => invoke(ELECTRON_IPC_CHANNELS.petsHide),
      showContextMenu: closeLabel => invoke(
        ELECTRON_IPC_CHANNELS.petsShowContextMenu,
        { closeLabel },
      ),
      dragWindow: payload => invoke(ELECTRON_IPC_CHANNELS.petsDragWindow, payload),
      setIgnoreMouseEvents: ignore => invoke(ELECTRON_IPC_CHANNELS.petsSetIgnoreMouseEvents, ignore),
      setInteractiveRegions: regions => invoke(ELECTRON_IPC_CHANNELS.petsSetInteractiveRegions, regions),
      focusMainWindow: () => invoke(ELECTRON_IPC_CHANNELS.petsFocusMainWindow),
      focusSession: sessionId => invoke(ELECTRON_IPC_CHANNELS.petsFocusSession, sessionId),
      onNavigateSession: handler => subscribe(ELECTRON_EVENT_CHANNELS.petNavigateSession, handler),
      onVisibilityChanged: handler => subscribe(ELECTRON_EVENT_CHANNELS.petVisibilityChanged, handler),
      onPanelPlacementChanged: handler =>
        subscribe(ELECTRON_EVENT_CHANNELS.petPanelPlacementChanged, handler),
    },
    usageWidget: {
      show: options => invoke(ELECTRON_IPC_CHANNELS.usageWidgetShow, options),
      hide: () => invoke(ELECTRON_IPC_CHANNELS.usageWidgetHide),
      toggle: options => invoke(ELECTRON_IPC_CHANNELS.usageWidgetToggle, options),
      setCompact: compact => invoke(ELECTRON_IPC_CHANNELS.usageWidgetSetCompact, compact),
      setAlwaysOnTop: alwaysOnTop => invoke(ELECTRON_IPC_CHANNELS.usageWidgetSetAlwaysOnTop, alwaysOnTop),
      snapToTop: () => invoke(ELECTRON_IPC_CHANNELS.usageWidgetSnapToTop),
      dragWindow: payload => invoke(ELECTRON_IPC_CHANNELS.usageWidgetDragWindow, payload),
      syncMenuBar: payload => invoke(ELECTRON_IPC_CHANNELS.usageWidgetSyncMenuBar, payload),
      focusMainWindow: () => invoke(ELECTRON_IPC_CHANNELS.usageWidgetFocusMainWindow),
      openSettings: tab => invoke(ELECTRON_IPC_CHANNELS.usageWidgetOpenSettings, tab),
      notifyPreferencesChanged: () =>
        invoke(ELECTRON_IPC_CHANNELS.usageWidgetNotifyPreferencesChanged),
      getTheme: () => invoke(ELECTRON_IPC_CHANNELS.usageWidgetGetTheme),
      onVisibilityChanged: handler =>
        subscribe(ELECTRON_EVENT_CHANNELS.usageWidgetVisibilityChanged, handler),
      onPreferencesChanged: handler =>
        subscribe(ELECTRON_EVENT_CHANNELS.usageWidgetPreferencesChanged, () => handler()),
      onThemeChanged: handler =>
        subscribe(ELECTRON_EVENT_CHANNELS.usageWidgetThemeChanged, handler),
    },
    dialogs: {
      open: options => invoke(ELECTRON_IPC_CHANNELS.dialogOpen, options),
      save: options => invoke(ELECTRON_IPC_CHANNELS.dialogSave, options),
    },
    updates: {
      check: async (options) => {
        const update = await invoke<ElectronUpdateMetadata | null>(ELECTRON_IPC_CHANNELS.updateCheck, options)
        return update ? createUpdate(update) : null
      },
      prepareInstall: () => invoke(ELECTRON_IPC_CHANNELS.updatePrepareInstall),
      cancelInstall: () => invoke(ELECTRON_IPC_CHANNELS.updateCancelInstall),
      relaunch: () => invoke(ELECTRON_IPC_CHANNELS.updateRelaunch),
    },
    notifications: {
      permissionState: () => invoke(ELECTRON_IPC_CHANNELS.notificationPermissionState),
      requestPermission: () => invoke(ELECTRON_IPC_CHANNELS.notificationRequestPermission),
      send: options => invoke(ELECTRON_IPC_CHANNELS.notificationSend, options),
      onAction: handler => subscribe(ELECTRON_EVENT_CHANNELS.notificationAction, handler),
      ackAction: payload => invoke(ELECTRON_IPC_CHANNELS.notificationActionAck, payload),
    },
    window: {
      minimize: () => invoke(ELECTRON_IPC_CHANNELS.windowMinimize),
      toggleMaximize: () => invoke(ELECTRON_IPC_CHANNELS.windowToggleMaximize),
      close: () => invoke(ELECTRON_IPC_CHANNELS.windowClose),
      startDragging: () => invoke(ELECTRON_IPC_CHANNELS.windowStartDragging),
      requestAttention: () => invoke(ELECTRON_IPC_CHANNELS.windowRequestAttention),
      focus: () => invoke(ELECTRON_IPC_CHANNELS.windowFocus),
      isMaximized: () => invoke(ELECTRON_IPC_CHANNELS.windowIsMaximized),
      openThemeDiyWindow: () => invoke(ELECTRON_IPC_CHANNELS.windowOpenThemeDiy),
      onResized: handler => subscribe(ELECTRON_EVENT_CHANNELS.windowResized, handler),
      onNativeMenuNavigate: handler => subscribe(ELECTRON_EVENT_CHANNELS.nativeMenuNavigate, handler),
    },
    terminal: {
      supportsStartupCorrelation: true,
      spawn: options => invoke(ELECTRON_IPC_CHANNELS.terminalSpawn, options),
      write: (sessionId, data) => invoke(ELECTRON_IPC_CHANNELS.terminalWrite, { sessionId, data }),
      resize: (sessionId, cols, rows) => invoke(ELECTRON_IPC_CHANNELS.terminalResize, { sessionId, cols, rows }),
      kill: sessionId => invoke(ELECTRON_IPC_CHANNELS.terminalKill, { sessionId }),
      onOutput: handler => subscribe(ELECTRON_EVENT_CHANNELS.terminalOutput, handler),
      onExit: handler => subscribe(ELECTRON_EVENT_CHANNELS.terminalExit, handler),
      getBashPath: () => invoke(ELECTRON_IPC_CHANNELS.terminalGetBashPath),
      setBashPath: path => invoke(ELECTRON_IPC_CHANNELS.terminalSetBashPath, path),
    },
    preview: {
      open: (url, bounds) => invoke(ELECTRON_IPC_CHANNELS.previewOpen, { url, bounds }),
      navigate: url => invoke(ELECTRON_IPC_CHANNELS.previewNavigate, url),
      setBounds: bounds => invoke(ELECTRON_IPC_CHANNELS.previewSetBounds, bounds),
      setVisible: visible => invoke(ELECTRON_IPC_CHANNELS.previewSetVisible, visible),
      setZoom: level => invoke(ELECTRON_IPC_CHANNELS.previewSetZoom, level),
      close: () => invoke(ELECTRON_IPC_CHANNELS.previewClose),
      message: payload => invoke(ELECTRON_IPC_CHANNELS.previewMessage, payload),
      onEvent: handler => subscribe(ELECTRON_EVENT_CHANNELS.previewEvent, handler),
    },
    browser: {
      showMenu: (tabId, options) => invoke(ELECTRON_IPC_CHANNELS.workspaceBrowserShowMenu, { ...options, tabId }),
      create: (tabId, options) => invoke(ELECTRON_IPC_CHANNELS.workspaceBrowserCreate, {
        tabId,
        ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
        storageId: options.storageId,
        webContentsId: options.webContentsId,
        ...(options.url === undefined ? {} : { url: options.url }),
      }),
      navigate: (tabId, url) => invoke(ELECTRON_IPC_CHANNELS.workspaceBrowserNavigate, { tabId, url }),
      goBack: tabId => invoke(ELECTRON_IPC_CHANNELS.workspaceBrowserGoBack, { tabId }),
      goForward: tabId => invoke(ELECTRON_IPC_CHANNELS.workspaceBrowserGoForward, { tabId }),
      reload: (tabId, options) => invoke(ELECTRON_IPC_CHANNELS.workspaceBrowserReload, {
        tabId,
        ...(options?.ignoreCache === undefined ? {} : { ignoreCache: options.ignoreCache }),
      }),
      stop: tabId => invoke(ELECTRON_IPC_CHANNELS.workspaceBrowserStop, { tabId }),
      setVisible: (tabId, visible) => invoke(ELECTRON_IPC_CHANNELS.workspaceBrowserSetVisible, { tabId, visible }),
      setZoom: (tabId, factor) => invoke(ELECTRON_IPC_CHANNELS.workspaceBrowserSetZoom, { tabId, factor }),
      find: (tabId, text, options) => invoke(ELECTRON_IPC_CHANNELS.workspaceBrowserFind, {
        tabId,
        text,
        ...(options === undefined ? {} : { options }),
      }),
      stopFind: tabId => invoke(ELECTRON_IPC_CHANNELS.workspaceBrowserStopFind, { tabId }),
      capture: (tabId, kind) => invoke(ELECTRON_IPC_CHANNELS.workspaceBrowserCapture, { tabId, kind }),
      message: (tabId, payload) => invoke(ELECTRON_IPC_CHANNELS.workspaceBrowserMessage, { tabId, payload }),
      printToPdf: tabId => invoke(ELECTRON_IPC_CHANNELS.workspaceBrowserPrintToPdf, { tabId }),
      close: tabId => invoke(ELECTRON_IPC_CHANNELS.workspaceBrowserClose, { tabId }),
      onEvent: handler => subscribe(ELECTRON_EVENT_CHANNELS.workspaceBrowserEvent, handler),
    },
    browserUse: {
      reportTabReady: payload => invoke(ELECTRON_IPC_CHANNELS.browserUseTabReady, payload),
      reportCursorArrived: payload => invoke(ELECTRON_IPC_CHANNELS.browserUseCursorArrived, payload),
      sendUserAction: payload => invoke(ELECTRON_IPC_CHANNELS.browserUseUserAction, payload),
      onEvent: handler => subscribe(ELECTRON_EVENT_CHANNELS.browserUseEvent, handler),
    },
    appMode: {
      get: () => invoke(ELECTRON_IPC_CHANNELS.appModeGet),
      set: config => invoke(ELECTRON_IPC_CHANNELS.appModeSet, config),
      prepareRestart: () => invoke(ELECTRON_IPC_CHANNELS.appModePrepareRestart),
      restart: () => invoke(ELECTRON_IPC_CHANNELS.appModeRestart),
      migration: {
        prepare: targetDir => invoke(ELECTRON_IPC_CHANNELS.migrationPrepare, { targetDir }),
        start: id => invoke(ELECTRON_IPC_CHANNELS.migrationStart, { id }),
        status: () => invoke(ELECTRON_IPC_CHANNELS.migrationStatus),
        cancel: id => invoke(ELECTRON_IPC_CHANNELS.migrationCancel, { id }),
        onProgress: handler => subscribe(ELECTRON_EVENT_CHANNELS.migrationProgress, handler),
      },
    },
    adapters: {
      restartSidecar: (target) => invoke(ELECTRON_IPC_CHANNELS.adaptersRestartSidecar, target ? { target } : undefined),
    },
    zoom: {
      set: level => invoke(ELECTRON_IPC_CHANNELS.zoomSet, level),
    },
    appearance: {
      setApplied: state => invoke(ELECTRON_IPC_CHANNELS.appearanceSetApplied, state),
    },
  }
}
