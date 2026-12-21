import { existsSync } from 'node:fs'
import path from 'node:path'
import type { App, Tray } from 'electron'
import type { Locale } from '../../src/i18n/locale'

type ElectronTrayRuntime = Pick<typeof import('electron'), 'Menu' | 'Tray' | 'nativeImage'>

export type TrayController = {
  tray: Tray
  setUsageSummary(summary: { title?: string; tooltip?: string }): void
  setLocale(locale: Locale): void
  dispose(): void
}

type TrayMenuLabels = {
  show: string
  toggleUsageWidget: string
  quit: string
}

const TRAY_MENU_LABELS: Record<Locale, TrayMenuLabels> = {
  en: { show: 'Show cc-haha', toggleUsageWidget: 'Toggle Usage Widget', quit: 'Quit cc-haha' },
  zh: { show: '显示 cc-haha', toggleUsageWidget: '切换用量小组件', quit: '退出 cc-haha' },
  'zh-TW': { show: '顯示 cc-haha', toggleUsageWidget: '切換用量小工具', quit: '結束 cc-haha' },
  jp: { show: 'cc-haha を表示', toggleUsageWidget: '利用状況ウィジェットを切り替え', quit: 'cc-haha を終了' },
  kr: { show: 'cc-haha 표시', toggleUsageWidget: '사용량 위젯 전환', quit: 'cc-haha 종료' },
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

export async function installTray({
  desktopRoot,
  show,
  quit,
  toggleUsageWidget,
  locale = 'en',
  electronRuntime,
}: {
  app?: App
  desktopRoot: string
  show: () => void
  quit: () => void
  toggleUsageWidget?: () => void
  locale?: Locale
  electronRuntime?: ElectronTrayRuntime
}): Promise<TrayController> {
  const { Menu, Tray, nativeImage } = electronRuntime ?? await import('electron')
  const icon = nativeImage.createFromPath(resolveTrayIconPath(desktopRoot))
  const tray = new Tray(icon)
  const defaultTooltip = TRAY_BRAND_NAME
  tray.setToolTip(defaultTooltip)
  let currentLocale = locale
  const applyContextMenu = () => {
    const labels = TRAY_MENU_LABELS[currentLocale]
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: labels.show, click: show },
      ...(toggleUsageWidget ? [{ label: labels.toggleUsageWidget, click: toggleUsageWidget }] : []),
      { type: 'separator' },
      { label: labels.quit, click: quit },
    ]))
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
    setLocale(locale) {
      currentLocale = locale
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
  locale = 'en',
  electronRuntime,
}: {
  app?: App
  desktopRoot: string
  toggleUsageWidget: () => void
  showMain: () => void
  quit: () => void
  locale?: Locale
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
  let currentLocale = locale
  tray.on('click', toggleUsageWidget)
  tray.on('right-click', () => {
    const labels = TRAY_MENU_LABELS[currentLocale]
    tray.popUpContextMenu(Menu.buildFromTemplate([
      { label: labels.toggleUsageWidget, click: toggleUsageWidget },
      { label: labels.show, click: showMain },
      { type: 'separator' },
      { label: labels.quit, click: quit },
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
    setLocale(locale) {
      currentLocale = locale
    },
    dispose() {
      tray.destroy()
    },
  }
}
