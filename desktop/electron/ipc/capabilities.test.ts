import { describe, expect, it } from 'vitest'
import { PUBLIC_ACCESS_CONSENT_VERSION } from '../../src/lib/desktopHost/types'
import { ELECTRON_IPC_CHANNELS } from './channels'
import {
  ELECTRON_IPC_VALIDATORS,
  isElectronIpcChannel,
  isElectronIpcChannelAllowedForPetWindow,
  isElectronIpcChannelAllowedForUsageWidgetWindow,
  validateElectronIpcPayload,
} from './capabilities'

describe('Electron IPC capabilities', () => {
  it('allows only an optional WeChat target for adapter restart', () => {
    const channel = ELECTRON_IPC_CHANNELS.adaptersRestartSidecar
    expect(validateElectronIpcPayload(channel, undefined)).toBe(true)
    expect(validateElectronIpcPayload(channel, { target: 'wechat' })).toBe(true)
    for (const payload of [null, {}, { target: 'feishu' }, { target: 'wechat', command: 'anything' }]) {
      expect(validateElectronIpcPayload(channel, payload)).toBe(false)
    }
  })
  it('accepts only boolean power preferences and denies the pet renderer access', () => {
    const channel = ELECTRON_IPC_CHANNELS.powerSetPreventSleepWhileRunning
    expect(validateElectronIpcPayload(channel, true)).toBe(true)
    expect(validateElectronIpcPayload(channel, false)).toBe(true)
    for (const payload of [undefined, null, 'true', 1, {}, { enabled: true }]) {
      expect(validateElectronIpcPayload(channel, payload)).toBe(false)
    }
    expect(isElectronIpcChannelAllowedForPetWindow(channel)).toBe(false)
  })
  it('validates migration paths and identities and keeps migration IPC unavailable to pet windows', () => {
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.migrationPrepare, { targetDir: 'D:\\cc-haha-data' })).toBe(true)
    for (const payload of [undefined, {}, { targetDir: '' }, { targetDir: '   ' }, { targetDir: 2 }, { targetDir: 'bad\u0000path' }, { targetDir: 'D:\\data', sourceDir: 'C:\\data' }]) {
      expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.migrationPrepare, payload)).toBe(false)
    }
    for (const channel of [ELECTRON_IPC_CHANNELS.migrationStart, ELECTRON_IPC_CHANNELS.migrationCancel]) {
      expect(validateElectronIpcPayload(channel, { id: 'migration-1' })).toBe(true)
      for (const payload of [undefined, {}, { id: '' }, { id: '../other' }, { id: 'x'.repeat(201) }, { id: 'migration-1', targetDir: 'D:\\data' }]) {
        expect(validateElectronIpcPayload(channel, payload)).toBe(false)
      }
    }
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.migrationStatus, undefined)).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.migrationStatus, {})).toBe(false)
    for (const channel of [ELECTRON_IPC_CHANNELS.migrationPrepare, ELECTRON_IPC_CHANNELS.migrationStart, ELECTRON_IPC_CHANNELS.migrationStatus, ELECTRON_IPC_CHANNELS.migrationCancel]) {
      expect(isElectronIpcChannelAllowedForPetWindow(channel)).toBe(false)
    }
  })

  it('restricts public tunnel consent to validated desktop IPC and retires credential channels', () => {
    for (const channel of ['desktop:public-access:save-credential', 'desktop:public-access:delete-credential']) {
      expect(isElectronIpcChannel(channel)).toBe(false)
    }
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.publicAccessStart, PUBLIC_ACCESS_CONSENT_VERSION)).toBe(true)
    for (const value of [0, PUBLIC_ACCESS_CONSENT_VERSION - 1, PUBLIC_ACCESS_CONSENT_VERSION + 1, '3', null]) {
      expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.publicAccessStart, value)).toBe(false)
    }
    for (const channel of Object.values(ELECTRON_IPC_CHANNELS).filter(value => value.startsWith('desktop:public-access:'))) {
      expect(isElectronIpcChannelAllowedForPetWindow(channel)).toBe(false)
    }
  })

  it('accepts only typed Cloudflare configuration and a fixed local port', () => {
    const channel = ELECTRON_IPC_CHANNELS.publicAccessConfigure
    const configuration = { mode: 'named', customUrl: 'https://phone.example.test', localPort: 17463 }
    expect(validateElectronIpcPayload(channel, configuration)).toBe(true)
    expect(validateElectronIpcPayload(channel, { mode: 'quick', customUrl: '', localPort: 17463 })).toBe(true)
    for (const value of [undefined, {}, { ...configuration, customUrl: 'http://phone.example.test' }, { ...configuration, customUrl: 'https://phone.example.test/remote' }, { ...configuration, customUrl: 'https://user:password@phone.example.test' }, { ...configuration, localPort: 80 }, { ...configuration, localPort: '17463' }, { ...configuration, mode: 'ngrok' }, { ...configuration, mode: 'tailscale' }, { ...configuration, localHost: '0.0.0.0' }, { ...configuration, command: 'cloudflared tunnel run' }]) {
      expect(validateElectronIpcPayload(channel, value)).toBe(false)
    }
    expect(isElectronIpcChannelAllowedForPetWindow(channel)).toBe(false)
  })

  it('accepts only the typed browser-menu fields and keeps the channel unavailable to pets', () => {
    const channel = ELECTRON_IPC_CHANNELS.workspaceBrowserShowMenu
    const labels = Object.fromEntries(['find', 'print', 'zoom', 'zoomIn', 'zoomOut', 'zoomReset', 'capture', 'pickElement', 'downloads', 'history', 'openExternal'].map(key => [key, key]))
    const payload = { tabId: 'wb-1', x: 20, y: 44, labels, zoomFactor: 1, hasPage: true, canOpenExternal: true }
    expect(validateElectronIpcPayload(channel, payload)).toBe(true)
    expect(isElectronIpcChannelAllowedForPetWindow(channel)).toBe(false)
    for (const patch of [
      { tabId: '' }, { tabId: '../bad' }, { x: NaN }, { y: Infinity }, { x: '20' },
      { zoomFactor: 0 }, { zoomFactor: NaN }, { canOpenExternal: 'true' }, { hasPage: undefined }, { hasPage: 'true' },
      { action: 'quit' }, { labels: { ...labels, role: 'quit' } },
      { labels: { ...labels, find: undefined } }, { labels: { ...labels, find: '' } },
      { labels: { ...labels, find: 'x'.repeat(201) } }, { labels: { ...labels, find: 'bad\nlabel' } },
    ]) expect(validateElectronIpcPayload(channel, { ...payload, ...patch })).toBe(false)
  })

  it('requires the renderer guest id on create and accepts no geometry', () => {
    const channel = ELECTRON_IPC_CHANNELS.workspaceBrowserCreate
    const identity = { tabId: 'wb-1', storageId: 'store-1', webContentsId: 7 }
    expect(validateElectronIpcPayload(channel, identity)).toBe(true)
    expect(validateElectronIpcPayload(channel, { ...identity, sessionId: 'session-1' })).toBe(true)
    expect(validateElectronIpcPayload(channel, { ...identity, url: 'https://example.com/' })).toBe(true)
    expect(validateElectronIpcPayload(channel, { ...identity, sessionId: '../escape' })).toBe(false)
    for (const webContentsId of [undefined, 0, -1, 1.5, '7', Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(validateElectronIpcPayload(channel, { ...identity, webContentsId })).toBe(false)
    }
    // Pages are drawn by the renderer now; the old native-view options are gone.
    expect(validateElectronIpcPayload(channel, { ...identity, visible: false })).toBe(false)
    expect(validateElectronIpcPayload(channel, { ...identity, bounds: { x: 0, y: 0, width: 1, height: 1 } })).toBe(false)
  })

  it('accepts only a well-formed window locator and never the reserved local profile id', () => {
    const channel = ELECTRON_IPC_CHANNELS.serverWindowsOpen
    expect(validateElectronIpcPayload(channel, { locator: { mode: 'local' } })).toBe(true)
    expect(validateElectronIpcPayload(channel, { locator: { mode: 'remote', profileId: 'srv-1' } })).toBe(true)
    for (const payload of [
      undefined,
      null,
      {},
      { locator: { mode: 'local' }, busyPolicy: 'stop' },
      { locator: { mode: 'local', profileId: 'srv-1' } },
      { locator: { mode: 'remote' } },
      { locator: { mode: 'remote', profileId: '' } },
      { locator: { mode: 'remote', profileId: '../escape' } },
      // The local profile is not addressable as a remote window.
      { locator: { mode: 'remote', profileId: 'local' } },
      { locator: { mode: 'hybrid', profileId: 'srv-1' } },
      { locator: { mode: 'remote', profileId: 'srv-1', extra: true } },
      { mode: 'local' },
    ]) {
      expect(validateElectronIpcPayload(channel, payload)).toBe(false)
    }
  })

  it('accepts a remote target and an optional busy policy for an in-window switch', () => {
    const channel = ELECTRON_IPC_CHANNELS.serverWindowsSwitchOwnConnection
    expect(validateElectronIpcPayload(channel, { profileId: 'srv-1' })).toBe(true)
    for (const policy of ['ask', 'keep', 'stop'] as const) {
      expect(validateElectronIpcPayload(channel, { profileId: 'srv-1', busyPolicy: policy })).toBe(true)
    }
    for (const payload of [
      undefined,
      {},
      { profileId: '' },
      { profileId: '../escape' },
      // Pointing this window back at local goes through open(), not this channel.
      { profileId: 'local' },
      { profileId: 'srv-1', busyPolicy: 'auto' },
      { profileId: 'srv-1', busyPolicy: 1 },
      { profileId: 'srv-1', extra: true },
    ]) {
      expect(validateElectronIpcPayload(channel, payload)).toBe(false)
    }
  })

  it('accepts the same shape for a rebind, and never the reserved local profile id', () => {
    const channel = ELECTRON_IPC_CHANNELS.serverWindowsRebindOwnWindow
    expect(validateElectronIpcPayload(channel, { profileId: 'srv-1' })).toBe(true)
    for (const policy of ['ask', 'keep', 'stop'] as const) {
      expect(validateElectronIpcPayload(channel, { profileId: 'srv-1', busyPolicy: policy })).toBe(true)
    }
    for (const payload of [
      undefined,
      {},
      { profileId: '' },
      { profileId: '../escape' },
      // A rebind moves this window to a remote environment; local goes through open().
      { profileId: 'local' },
      { profileId: 'srv-1', busyPolicy: 'auto' },
      { profileId: 'srv-1', busyPolicy: 1 },
      { profileId: 'srv-1', extra: true },
    ]) {
      expect(validateElectronIpcPayload(channel, payload)).toBe(false)
    }
  })

  it('takes no payload for the read-only window channels', () => {
    for (const channel of [
      ELECTRON_IPC_CHANNELS.serverWindowsGetOwnConnection,
      ELECTRON_IPC_CHANNELS.serverWindowsList,
    ]) {
      expect(validateElectronIpcPayload(channel, undefined)).toBe(true)
      for (const payload of [null, {}, { profileId: 'srv-1' }]) {
        expect(validateElectronIpcPayload(channel, payload)).toBe(false)
      }
    }
  })

  it('keeps window-level connection channels away from auxiliary windows', () => {
    for (const channel of [
      ELECTRON_IPC_CHANNELS.serverWindowsOpen,
      ELECTRON_IPC_CHANNELS.serverWindowsGetOwnConnection,
      ELECTRON_IPC_CHANNELS.serverWindowsSwitchOwnConnection,
      ELECTRON_IPC_CHANNELS.serverWindowsRebindOwnWindow,
      ELECTRON_IPC_CHANNELS.serverWindowsList,
    ]) {
      expect(isElectronIpcChannelAllowedForPetWindow(channel)).toBe(false)
      expect(isElectronIpcChannelAllowedForUsageWidgetWindow(channel)).toBe(false)
    }
  })

  it('has a validator for every exposed invoke channel', () => {
    expect(Object.keys(ELECTRON_IPC_VALIDATORS).sort()).toEqual(
      Object.values(ELECTRON_IPC_CHANNELS).sort(),
    )
  })

  it('rejects channels outside the desktop host contract', () => {
    expect(isElectronIpcChannel(ELECTRON_IPC_CHANNELS.appGetVersion)).toBe(true)
    expect(isElectronIpcChannel(ELECTRON_IPC_CHANNELS.appGetLocalePreference)).toBe(true)
    expect(isElectronIpcChannel(ELECTRON_IPC_CHANNELS.appSetLocalePreference)).toBe(true)
    expect(isElectronIpcChannel(ELECTRON_IPC_CHANNELS.appGetPreferredSystemLanguages)).toBe(true)
    expect(isElectronIpcChannel('ipcRenderer:send-anything')).toBe(false)
  })

  it('validates structured payloads before they reach ipcRenderer.invoke', () => {
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.shellOpen, 'https://example.com')).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.shellOpen, { url: 'https://example.com' })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.shellShowItemInFolder, '/tmp/report.pdf')).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.shellShowItemInFolder, { path: '/tmp/report.pdf' })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.clipboardReadText, undefined)).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.clipboardWriteText, 'paste me')).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.clipboardWriteText, { text: 'paste me' })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsFocusSession, '4673a448-9e2c-475e-898d-9aa0ee2d1ab7')).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsFocusSession, '../escape')).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.windowClose, undefined)).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.windowClose, {})).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.windowStartDragging, undefined)).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.windowStartDragging, { deltaX: 4, deltaY: -2 })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.terminalWrite, { sessionId: 1, data: 'pwd\n' })).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.terminalWrite, { sessionId: '1', data: 'pwd\n' })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.terminalSpawn, { cols: 80, rows: 24, cwd: '/tmp' })).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.terminalSpawn, { cols: 80, rows: 24, requestId: 'start' })).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.terminalSpawn, { requestId: '' })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.terminalSpawn, { requestId: 'x'.repeat(129) })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.terminalSpawn, { cols: '80', rows: 24 })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.terminalSpawn, { cols: 80, rows: 24, shell: '/bin/sh' })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.terminalSpawn, { cols: Number.NaN, rows: 24 })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.terminalSpawn, { cols: 80.5, rows: 24 })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.terminalSpawn, { cols: 1_001, rows: 24 })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.terminalSpawn, { cols: 80, rows: Number.POSITIVE_INFINITY })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.terminalSpawn, { cols: 80, rows: 24, cwd: 'x'.repeat(4_097) })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.terminalWrite, { sessionId: 0, data: 'pwd\n' })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.terminalWrite, { sessionId: 1.5, data: 'pwd\n' })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.terminalWrite, {
      sessionId: Number.MAX_SAFE_INTEGER + 1,
      data: 'pwd\n',
    })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.terminalWrite, {
      sessionId: 1,
      data: 'x'.repeat(1_048_577),
    })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.terminalWrite, {
      sessionId: 1,
      data: 'pwd\n',
      extra: true,
    })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.terminalResize, {
      sessionId: 1,
      cols: 80,
      rows: 24,
    })).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.terminalResize, {
      sessionId: 1,
      cols: Number.NaN,
      rows: 24,
    })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.terminalKill, { sessionId: -1 })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.terminalKill, {
      sessionId: 1,
      extra: true,
    })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.updateCheck, { proxy: 'http://127.0.0.1:7890' })).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.updateCheck, { proxy: '' })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.updateCheck, { proxy: 'http://127.0.0.1:7890', extra: true })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.appSetLocalePreference, 'zh-TW')).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.appSetLocalePreference, 'fr')).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsList, undefined)).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsList, {})).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsCreateFromImage, {
      slug: 'moon-cat',
      displayName: 'Moon Cat',
      description: 'A quiet companion.',
      dialogTitle: '选择透明背景的宠物图片',
      dialogFilterName: '宠物图片',
    })).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsCreateFromImage, {
      slug: 'moon-cat',
      displayName: 'Moon Cat',
      description: 'A quiet companion.',
      dialogTitle: 'Bad\nTitle',
    })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsCreateFromAtlas, {
      slug: 'moon-cat',
      displayName: 'Moon Cat',
      description: 'A quiet companion.',
    })).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsCreateFromAtlas, {
      slug: '../escape',
      displayName: 'Moon Cat',
      description: 'A quiet companion.',
    })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsCreateFromAtlas, {
      slug: 'moon-cat',
      displayName: 'Moon Cat',
      description: 'A quiet companion.',
      atlasPath: '/tmp/private.png',
    })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsOpenFolder, undefined)).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsShow, undefined)).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsHide, undefined)).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsShowContextMenu, {
      closeLabel: '关闭宠物',
    })).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsShowContextMenu, {
      closeLabel: '   ',
    })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsShowContextMenu, {
      closeLabel: 'x'.repeat(81),
    })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsShowContextMenu, {
      closeLabel: 'Close\nPet',
    })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsShowContextMenu, {
      closeLabel: 'Close pet',
      extra: true,
    })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsDragWindow, {
      phase: 'move',
      x: -1_240.5,
      y: 480,
    })).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsDragWindow, {
      phase: 'move',
      x: Number.NaN,
      y: 480,
    })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsDragWindow, {
      phase: 'teleport',
      x: 120,
      y: 480,
    })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsDragWindow, {
      phase: 'end',
      x: 120,
      y: 480,
      windowId: 2,
    })).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsSetInteractiveRegions, [
      { x: 100, y: 220, width: 144, height: 160 },
    ])).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsSetInteractiveRegions, [
      { x: -1, y: 0, width: 20, height: 20 },
    ])).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsFocusMainWindow, undefined)).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsFocusMainWindow, {})).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsFocusSession, 'session-123')).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.petsFocusSession, '../escape')).toBe(false)
  })

  it('pins the reported appearance colors to literal 6-digit hex', () => {
    // Both values reach BrowserWindow.setBackgroundColor, which also accepts
    // #AARRGGBB — an 8-digit value would let a compromised renderer make the
    // window translucent (click-through, overlay spoofing). So the boundary
    // takes exactly #RRGGBB and nothing else.
    const valid = {
      isDark: true,
      background: '#0E0E0E',
      lightBackground: '#FFFFFF',
      followSystem: false,
    }
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.appearanceSetApplied, valid)).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.appearanceSetApplied, { ...valid, darkBackground: '#202020' })).toBe(true)

    for (const invalid of [
      undefined,
      'dark',
      { isDark: true, background: '#0E0E0E', lightBackground: '#FFFFFF' },
      { isDark: true, background: '#0E0E0E', followSystem: false },
      { isDark: 'true', background: '#0E0E0E', lightBackground: '#FFFFFF', followSystem: false },
      { ...valid, background: '#0E0' },
      { ...valid, background: 'black' },
      { ...valid, background: 'rgb(0 0 0)' },
      { ...valid, background: '#800E0E0E' },
      { ...valid, lightBackground: '#80FFFFFF' },
      { ...valid, lightBackground: 'white' },
      { ...valid, darkBackground: '#80202020' },
      { ...valid, darkBackground: '#222' },
      { ...valid, darkBackground: 'black' },
      { ...valid, darkBackground: null },
      { ...valid, extra: 1 },
    ]) {
      expect(
        validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.appearanceSetApplied, invalid),
        JSON.stringify(invalid),
      ).toBe(false)
    }
  })

  it('keeps the appearance channel away from the pet window', () => {
    // The pet window is transparent and must not repaint the main window.
    expect(isElectronIpcChannelAllowedForPetWindow(
      ELECTRON_IPC_CHANNELS.appearanceSetApplied,
    )).toBe(false)
  })

  it('validates browser-use IPC payloads and denies the pet window access', () => {
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.browserUseTabReady, {
      requestId: 'ensure-1',
      tabId: 'wb-1',
      ok: true,
    })).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.browserUseTabReady, {
      requestId: 'ensure-1',
      tabId: '',
      ok: false,
      error: 'failed to mount tab',
    })).toBe(true)
    for (const bad of [
      undefined,
      { requestId: 'ensure-1', tabId: '', ok: true },
      { requestId: '../bad', tabId: 'wb-1', ok: true },
      { requestId: 'ensure-1', tabId: 'wb-1', ok: 'yes' },
      { requestId: 'ensure-1', tabId: 'wb-1', ok: true, extra: 1 },
    ]) {
      expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.browserUseTabReady, bad)).toBe(false)
    }

    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.browserUseCursorArrived, {
      moveId: 'move-1',
      tabId: 'wb-1',
      skipped: false,
    })).toBe(true)
    for (const bad of [
      undefined,
      { moveId: '', tabId: 'wb-1' },
      { moveId: 'move-1', tabId: '../escape' },
      { moveId: 'move-1', tabId: 'wb-1', skipped: 'no' },
    ]) {
      expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.browserUseCursorArrived, bad)).toBe(false)
    }

    for (const action of ['takeover', 'resume', 'stop', 'cancel'] as const) {
      expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.browserUseUserAction, {
        tabId: 'wb-1',
        action,
      })).toBe(true)
    }
    for (const bad of [
      undefined,
      { tabId: 'wb-1', action: 'destroy' },
      { tabId: 'wb-1', action: 'takeover', reason: 'x'.repeat(501) },
      { tabId: 'wb-1', action: 'takeover', extra: true },
    ]) {
      expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.browserUseUserAction, bad)).toBe(false)
    }

    for (const channel of [
      ELECTRON_IPC_CHANNELS.browserUseTabReady,
      ELECTRON_IPC_CHANNELS.browserUseCursorArrived,
      ELECTRON_IPC_CHANNELS.browserUseUserAction,
    ]) {
      expect(isElectronIpcChannelAllowedForPetWindow(channel)).toBe(false)
    }
  })

  it('gives the pet renderer only runtime bootstrap and companion controls', () => {
    expect(isElectronIpcChannelAllowedForPetWindow(
      ELECTRON_IPC_CHANNELS.appGetLocalePreference,
    )).toBe(true)
    expect(isElectronIpcChannelAllowedForPetWindow(
      ELECTRON_IPC_CHANNELS.appSetLocalePreference,
    )).toBe(false)
    expect(isElectronIpcChannelAllowedForPetWindow(
      ELECTRON_IPC_CHANNELS.appGetPreferredSystemLanguages,
    )).toBe(true)
    expect(isElectronIpcChannelAllowedForPetWindow(
      ELECTRON_IPC_CHANNELS.runtimeGetServerUrl,
    )).toBe(true)
    expect(isElectronIpcChannelAllowedForPetWindow(
      ELECTRON_IPC_CHANNELS.runtimeGetPetAccessToken,
    )).toBe(true)
    expect(isElectronIpcChannelAllowedForPetWindow(
      ELECTRON_IPC_CHANNELS.runtimeGetLocalAccessToken,
    )).toBe(false)
    expect(isElectronIpcChannelAllowedForPetWindow(ELECTRON_IPC_CHANNELS.petsList)).toBe(true)
    expect(isElectronIpcChannelAllowedForPetWindow(ELECTRON_IPC_CHANNELS.petsHide)).toBe(true)
    expect(isElectronIpcChannelAllowedForPetWindow(
      ELECTRON_IPC_CHANNELS.petsShowContextMenu,
    )).toBe(true)
    expect(isElectronIpcChannelAllowedForPetWindow(
      ELECTRON_IPC_CHANNELS.petsDragWindow,
    )).toBe(true)
    expect(isElectronIpcChannelAllowedForPetWindow(ELECTRON_IPC_CHANNELS.petsFocusSession)).toBe(true)
    expect(isElectronIpcChannelAllowedForPetWindow(
      ELECTRON_IPC_CHANNELS.petsFocusMainWindow,
    )).toBe(true)

    for (const forbidden of [
      ELECTRON_IPC_CHANNELS.commandInvoke,
      ELECTRON_IPC_CHANNELS.runtimeGetLocalAccessToken,
      ELECTRON_IPC_CHANNELS.shellOpen,
      ELECTRON_IPC_CHANNELS.shellOpenPath,
      ELECTRON_IPC_CHANNELS.shellShowItemInFolder,
      ELECTRON_IPC_CHANNELS.dialogOpen,
      ELECTRON_IPC_CHANNELS.petsCreateFromImage,
      ELECTRON_IPC_CHANNELS.petsCreateFromAtlas,
      ELECTRON_IPC_CHANNELS.updateRelaunch,
      ELECTRON_IPC_CHANNELS.terminalSpawn,
      ELECTRON_IPC_CHANNELS.previewOpen,
      ELECTRON_IPC_CHANNELS.appModeSet,
      ELECTRON_IPC_CHANNELS.adaptersRestartSidecar,
    ]) {
      expect(isElectronIpcChannelAllowedForPetWindow(forbidden)).toBe(false)
    }
  })

  it('gives the usage widget renderer only scoped access and widget controls', () => {
    expect(isElectronIpcChannelAllowedForUsageWidgetWindow(
      ELECTRON_IPC_CHANNELS.runtimeGetUsageWidgetAccessToken,
    )).toBe(true)
    expect(isElectronIpcChannelAllowedForUsageWidgetWindow(
      ELECTRON_IPC_CHANNELS.usageWidgetNotifyPreferencesChanged,
    )).toBe(true)
    expect(isElectronIpcChannelAllowedForUsageWidgetWindow(
      ELECTRON_IPC_CHANNELS.usageWidgetGetTheme,
    )).toBe(true)
    expect(isElectronIpcChannelAllowedForPetWindow(
      ELECTRON_IPC_CHANNELS.usageWidgetGetTheme,
    )).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.usageWidgetGetTheme, undefined)).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.usageWidgetGetTheme, 'dark')).toBe(false)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.usageWidgetOpenSettings, undefined)).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.usageWidgetOpenSettings, 'providers')).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.usageWidgetOpenSettings, 'general')).toBe(true)
    expect(validateElectronIpcPayload(ELECTRON_IPC_CHANNELS.usageWidgetOpenSettings, 'shell')).toBe(false)

    for (const forbidden of [
      ELECTRON_IPC_CHANNELS.runtimeGetLocalAccessToken,
      ELECTRON_IPC_CHANNELS.runtimeGetPetAccessToken,
      ELECTRON_IPC_CHANNELS.appearanceSetApplied,
      ELECTRON_IPC_CHANNELS.zoomSet,
      ELECTRON_IPC_CHANNELS.shellOpen,
      ELECTRON_IPC_CHANNELS.shellShowItemInFolder,
      ELECTRON_IPC_CHANNELS.terminalSpawn,
      ELECTRON_IPC_CHANNELS.commandInvoke,
    ]) {
      expect(isElectronIpcChannelAllowedForUsageWidgetWindow(forbidden)).toBe(false)
    }
  })
})
