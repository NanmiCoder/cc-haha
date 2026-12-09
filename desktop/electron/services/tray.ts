import { existsSync } from 'node:fs'
import path from 'node:path'
import type { App, MenuItemConstructorOptions, Tray } from 'electron'
import type { Locale } from '../../src/i18n/locale'
import type { LocalRuntimeBusyState } from '../../src/lib/desktopHost/types'

type ElectronTrayRuntime = Pick<typeof import('electron'), 'Menu' | 'Tray' | 'nativeImage'>

export type TrayMessageBoxOptions = {
  type: 'warning'
  buttons: string[]
  defaultId: number
  cancelId: number
  title: string
  message: string
  detail: string
  noLink: boolean
}

/**
 * Asks before the tray stops a busy local service. Stopping it ends running
 * tasks and any active mobile connection, so the tray must not do that without
 * the same confirmation the environment switcher requires.
 *
 * Returns true when the caller may stop the service: either it is idle, or the
 * user chose to proceed.
 */
export async function confirmTrayStopLocalService({
  busy,
  labels,
  showMessageBox,
}: {
  busy: LocalRuntimeBusyState
  labels: TrayLabels
  showMessageBox: (options: TrayMessageBoxOptions) => Promise<{ response: number }>
}): Promise<boolean> {
  if (busy.activeTasks <= 0 && !busy.publicAccessActive) return true
  const { response } = await showMessageBox({
    type: 'warning',
    buttons: [labels.stopLocalConfirmCancel, labels.stopLocalConfirmProceed],
    defaultId: 0,
    cancelId: 0,
    title: labels.stopLocalConfirmTitle,
    message: labels.stopLocalConfirmTitle,
    detail: labels.stopLocalConfirmBody.replace('{tasks}', String(busy.activeTasks)),
    noLink: true,
  })
  return response === 1
}

export type TrayController = {
  tray: Tray
  setUsageSummary(summary: { title?: string; tooltip?: string }): void
  /** Rebuilds the context menu from the windows and local service as they are now. */
  refresh(): void
  dispose(): void
}

/** A remote workspace window the tray can raise, already resolved to a label. */
export type TrayRemoteWindow = {
  profileId: string
  label: string
}

export type TrayMenuState = {
  /** Remote windows the registry currently holds, hidden ones included. */
  remoteWindows: TrayRemoteWindow[]
  localServiceRunning: boolean
}

export type TrayLabels = {
  show: string
  openLocalWindow: string
  remoteWindows: string
  stopLocalService: string
  stopLocalServiceBusy: string
  stopLocalConfirmTitle: string
  stopLocalConfirmBody: string
  stopLocalConfirmCancel: string
  stopLocalConfirmProceed: string
  toggleUsageWidget: string
  quit: string
}

export const TRAY_LABELS: Record<Locale, TrayLabels> = {
  en: {
    show: 'Show cc-haha',
    openLocalWindow: 'Open Local Window',
    remoteWindows: 'Remote Windows',
    stopLocalService: 'Stop Local Service',
    stopLocalServiceBusy: 'Stop Local Service (busy)',
    stopLocalConfirmTitle: 'Stop the local service?',
    stopLocalConfirmBody: 'This computer still has {tasks} running task(s) or an active mobile connection. Stopping the local service ends them.',
    stopLocalConfirmCancel: 'Cancel',
    stopLocalConfirmProceed: 'Stop local service',
    toggleUsageWidget: 'Toggle Usage Widget',
    quit: 'Quit cc-haha',
  },
  zh: {
    show: '显示 cc-haha',
    openLocalWindow: '打开本地窗口',
    remoteWindows: '远程窗口',
    stopLocalService: '停止本机服务',
    stopLocalServiceBusy: '停止本机服务（有任务）',
    stopLocalConfirmTitle: '确认停止本机服务？',
    stopLocalConfirmBody: '本机当前有 {tasks} 个正在运行的任务或已开启手机外出连接，停止本机服务会一并终止它们。',
    stopLocalConfirmCancel: '取消',
    stopLocalConfirmProceed: '停止本机服务',
    toggleUsageWidget: '切换用量悬浮窗',
    quit: '退出 cc-haha',
  },
  'zh-TW': {
    show: '顯示 cc-haha',
    openLocalWindow: '開啟本機視窗',
    remoteWindows: '遠端視窗',
    stopLocalService: '停止本機服務',
    stopLocalServiceBusy: '停止本機服務（有任務）',
    stopLocalConfirmTitle: '確認停止本機服務？',
    stopLocalConfirmBody: '本機目前有 {tasks} 個正在執行的任務或已開啟手機外出連線，停止本機服務會一併終止它們。',
    stopLocalConfirmCancel: '取消',
    stopLocalConfirmProceed: '停止本機服務',
    toggleUsageWidget: '切換用量懸浮窗',
    quit: '結束 cc-haha',
  },
  jp: {
    show: 'cc-haha を表示',
    openLocalWindow: 'ローカルウィンドウを開く',
    remoteWindows: 'リモートウィンドウ',
    stopLocalService: 'ローカルサービスを停止',
    stopLocalServiceBusy: 'ローカルサービスを停止（実行中）',
    stopLocalConfirmTitle: 'ローカルサービスを停止しますか？',
    stopLocalConfirmBody: 'この PC には {tasks} 件の実行中タスクまたは有効なスマートフォン接続があります。停止すると、それらも終了します。',
    stopLocalConfirmCancel: 'キャンセル',
    stopLocalConfirmProceed: 'ローカルサービスを停止',
    toggleUsageWidget: '使用量ウィジェットを切り替え',
    quit: 'cc-haha を終了',
  },
  kr: {
    show: 'cc-haha 표시',
    openLocalWindow: '로컬 창 열기',
    remoteWindows: '원격 창',
    stopLocalService: '로컬 서비스 중지',
    stopLocalServiceBusy: '로컬 서비스 중지(작업 중)',
    stopLocalConfirmTitle: '로컬 서비스를 중지할까요?',
    stopLocalConfirmBody: '이 컴퓨터에 실행 중인 작업 {tasks}개 또는 활성 모바일 연결이 있습니다. 중지하면 함께 종료됩니다.',
    stopLocalConfirmCancel: '취소',
    stopLocalConfirmProceed: '로컬 서비스 중지',
    toggleUsageWidget: '사용량 위젯 전환',
    quit: 'cc-haha 종료',
  },
}

export function resolveTrayIconPath(desktopRoot: string): string {
  const candidates = [
    path.join(desktopRoot, 'src-tauri', 'icons', 'icon.png'),
    path.join(desktopRoot, 'public', 'app-icon.png'),
    path.join(desktopRoot, 'dist', 'app-icon.png'),
  ]
  const resolved = candidates.find(candidate => existsSync(candidate))
  if (!resolved) {
    throw new Error(`Electron tray icon not found under ${desktopRoot}`)
  }
  return resolved
}

export function shouldInstallTray(platform = process.platform): boolean {
  return platform !== 'darwin'
}

const TRAY_BRAND_NAME = 'cc-haha'

/**
 * The tray menu, rebuilt whenever the windows or the local service change.
 *
 * The template is derived rather than fixed so the entries always describe the
 * windows that exist right now: a remote environment with a window is listed
 * and can be raised, and stopping the local service is only offered while it
 * is actually running.
 */
export function buildTrayMenuTemplate({
  labels,
  state,
  show,
  openLocalWindow,
  showRemoteWindow,
  stopLocalService,
  toggleUsageWidget,
  quit,
}: {
  labels: TrayLabels
  state: TrayMenuState
  show: () => void
  openLocalWindow: () => void
  showRemoteWindow: (profileId: string) => void
  stopLocalService: () => void
  toggleUsageWidget?: () => void
  quit: () => void
}): MenuItemConstructorOptions[] {
  const remoteItems: MenuItemConstructorOptions[] = state.remoteWindows.map(window => ({
    label: window.label,
    click: () => showRemoteWindow(window.profileId),
  }))

  return [
    { label: labels.show, click: show },
    { label: labels.openLocalWindow, click: openLocalWindow },
    // An empty submenu renders as an unclickable row, so the group only appears
    // once there is a remote window to raise.
    ...(remoteItems.length > 0
      ? [{ label: labels.remoteWindows, submenu: remoteItems }]
      : []),
    // The usage widget is an auxiliary window fixed to the local connection, so
    // the tray — a host-level surface — may still drive it.
    ...(toggleUsageWidget ? [{ label: labels.toggleUsageWidget, click: toggleUsageWidget }] : []),
    { type: 'separator' },
    ...(state.localServiceRunning
      ? [{ label: labels.stopLocalService, click: stopLocalService }]
      : []),
    { label: labels.quit, click: quit },
  ]
}

export async function installTray({
  desktopRoot,
  show,
  quit,
  toggleUsageWidget,
  labels,
  readState,
  openLocalWindow,
  showRemoteWindow,
  stopLocalService,
  electronRuntime,
}: {
  app?: App
  desktopRoot: string
  show: () => void
  quit: () => void
  toggleUsageWidget?: () => void
  labels: TrayLabels
  readState: () => TrayMenuState
  openLocalWindow: () => void
  showRemoteWindow: (profileId: string) => void
  stopLocalService: () => void
  electronRuntime?: ElectronTrayRuntime
}): Promise<TrayController> {
  const { Menu, Tray, nativeImage } = electronRuntime ?? await import('electron')
  const icon = nativeImage.createFromPath(resolveTrayIconPath(desktopRoot))
  const tray = new Tray(icon)
  const defaultTooltip = TRAY_BRAND_NAME
  tray.setToolTip(defaultTooltip)

  const applyContextMenu = () => {
    tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenuTemplate({
      labels,
      state: readState(),
      show,
      openLocalWindow,
      showRemoteWindow,
      stopLocalService,
      toggleUsageWidget,
      quit,
    })))
  }
  applyContextMenu()
  tray.on('click', show)

  return {
    tray,
    setUsageSummary(summary) {
      if (typeof summary.tooltip === 'string' && summary.tooltip.trim()) {
        tray.setToolTip(summary.tooltip.trim())
      } else {
        tray.setToolTip(defaultTooltip)
      }
      if (typeof summary.title === 'string' && typeof tray.setTitle === 'function') {
        tray.setTitle(summary.title)
      }
    },
    refresh() {
      applyContextMenu()
    },
    dispose() {
      tray.destroy()
    },
  }
}

export async function installUsageMenuBarTray({
  desktopRoot,
  toggleUsageWidget,
  showMain,
  quit,
  electronRuntime,
}: {
  app?: App
  desktopRoot: string
  toggleUsageWidget: () => void
  showMain: () => void
  quit: () => void
  electronRuntime?: ElectronTrayRuntime
}): Promise<TrayController> {
  const { Menu, Tray, nativeImage } = electronRuntime ?? await import('electron')
  let icon = nativeImage.createFromPath(resolveTrayIconPath(desktopRoot))
  if (typeof icon.resize === 'function') {
    icon = icon.resize({ width: 16, height: 16 })
  }
  const tray = new Tray(icon)
  const defaultTooltip = `${TRAY_BRAND_NAME} — Usage`
  tray.setToolTip(defaultTooltip)
  tray.on('click', toggleUsageWidget)
  tray.on('right-click', () => {
    tray.popUpContextMenu(Menu.buildFromTemplate([
      { label: 'Toggle Usage Widget', click: toggleUsageWidget },
      { label: `Show ${TRAY_BRAND_NAME}`, click: showMain },
      { type: 'separator' },
      { label: `Quit ${TRAY_BRAND_NAME}`, click: quit },
    ]))
  })

  return {
    tray,
    setUsageSummary(summary) {
      if (typeof summary.tooltip === 'string' && summary.tooltip.trim()) {
        tray.setToolTip(summary.tooltip.trim())
      } else {
        tray.setToolTip(defaultTooltip)
      }
      if (typeof summary.title === 'string' && typeof tray.setTitle === 'function') {
        tray.setTitle(summary.title)
      }
    },
    // This tray rebuilds its menu on every right-click, so there is no cached
    // template to refresh.
    refresh() {},
    dispose() {
      tray.destroy()
    },
  }
}
