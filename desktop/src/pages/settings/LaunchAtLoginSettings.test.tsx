import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { browserHost } from '@/lib/desktopHost/browserHost'
import type { DesktopLaunchAtLoginOptions, DesktopLaunchAtLoginStatus } from '@/lib/desktopHost/types'
import { DEFAULT_IDLE_POWER_SETTINGS } from '@/lib/idlePower'
import { useOpenTargetStore } from '@/stores/openTargetStore'
import { usePowerSettingsStore } from '@/stores/powerSettingsStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { GeneralSettings } from './GeneralSettings'

vi.mock('@/lib/desktopNotifications', () => ({
  getDesktopNotificationPermission: async () => 'unsupported',
  getDesktopNotificationPlatform: () => 'other',
  notifyDesktop: vi.fn(),
  openDesktopNotificationSettings: vi.fn(),
  requestDesktopNotificationPermission: async () => 'unsupported',
}))

describe('General settings launch at login', () => {
  const getStatus = vi.fn<() => Promise<DesktopLaunchAtLoginStatus>>()
  const setLaunchAtLogin = vi.fn<(options: DesktopLaunchAtLoginOptions) => Promise<DesktopLaunchAtLoginStatus>>()

  beforeEach(() => {
    localStorage.clear()
    getStatus.mockReset().mockResolvedValue({
      supported: true,
      openAtLogin: false,
      openAsHidden: false,
      openAsHiddenSupported: false,
      requiresApproval: false,
    })
    setLaunchAtLogin.mockReset().mockImplementation(async (options) => ({
      supported: true,
      openAtLogin: options.openAtLogin,
      openAsHidden: Boolean(options.openAtLogin && options.openAsHidden),
      openAsHiddenSupported: false,
      requiresApproval: false,
    }))
    window.desktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
      app: {
        ...browserHost.app,
        getLaunchAtLoginStatus: getStatus,
        setLaunchAtLogin,
      },
      power: {
        ...browserHost.power,
        setPreventSleepWhileRunning: vi.fn(async () => {}),
        getIdleActionState: async () => ({
          settings: { ...DEFAULT_IDLE_POWER_SETTINGS },
          capabilities: { lock: false, sleep: false, hibernate: false, shutdown: false },
          countdown: null,
          lastAction: null,
          notice: null,
        }),
      },
    }
    usePowerSettingsStore.setState({ preventSleepWhileRunning: false, saving: false, error: false })
    useSettingsStore.setState({ locale: 'zh', fetchOutputStyles: async () => {}, fetchAppMode: async () => {} })
    useOpenTargetStore.setState({ ensureTargets: async () => {} })
  })

  afterEach(() => {
    cleanup()
    Reflect.deleteProperty(window, 'desktopHost')
    useSettingsStore.setState(useSettingsStore.getInitialState(), true)
    useOpenTargetStore.setState(useOpenTargetStore.getInitialState(), true)
  })

  it('renders on GeneralSettings and toggles launch at login on and off', async () => {
    render(<GeneralSettings />)
    fireEvent.click(screen.getByRole('tab', { name: '桌面与提醒' }))
    const toggle = await screen.findByRole('switch', { name: '登录系统时自动启动' })
    await waitFor(() => expect(toggle).not.toBeDisabled())
    expect(toggle).not.toBeChecked()

    fireEvent.click(toggle)
    await waitFor(() => expect(toggle).toBeChecked())
    expect(setLaunchAtLogin).toHaveBeenLastCalledWith({ openAtLogin: true, openAsHidden: false })

    fireEvent.click(toggle)
    await waitFor(() => expect(toggle).not.toBeChecked())
    expect(setLaunchAtLogin).toHaveBeenLastCalledWith({ openAtLogin: false, openAsHidden: false })
  })

  it('shows the hidden-launch toggle when supported and enabled', async () => {
    getStatus.mockResolvedValueOnce({
      supported: true,
      openAtLogin: true,
      openAsHidden: false,
      openAsHiddenSupported: true,
      requiresApproval: false,
    })
    setLaunchAtLogin.mockResolvedValueOnce({
      supported: true,
      openAtLogin: true,
      openAsHidden: true,
      openAsHiddenSupported: true,
      requiresApproval: false,
    })

    render(<GeneralSettings />)
    fireEvent.click(screen.getByRole('tab', { name: '桌面与提醒' }))
    const hiddenToggle = await screen.findByRole('switch', { name: '启动时隐藏主窗口' })
    expect(hiddenToggle).not.toBeChecked()

    fireEvent.click(hiddenToggle)
    await waitFor(() => expect(hiddenToggle).toBeChecked())
    expect(setLaunchAtLogin).toHaveBeenCalledWith({ openAtLogin: true, openAsHidden: true })
  })

  it('shows unpackaged and approval hints and reports save failures without corrupting state', async () => {
    getStatus.mockResolvedValueOnce({
      supported: false,
      openAtLogin: false,
      openAsHidden: false,
      openAsHiddenSupported: false,
      requiresApproval: false,
      reason: 'unpackaged',
    })
    render(<GeneralSettings />)
    fireEvent.click(screen.getByRole('tab', { name: '桌面与提醒' }))
    expect(await screen.findByText('仅正式安装的桌面客户端支持开机自启。')).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: '登录系统时自动启动' })).toBeDisabled()
    cleanup()

    getStatus.mockResolvedValueOnce({
      supported: true,
      openAtLogin: false,
      openAsHidden: false,
      openAsHiddenSupported: false,
      requiresApproval: true,
    })
    setLaunchAtLogin.mockRejectedValueOnce(new Error('fixture OS error'))
    render(<GeneralSettings />)
    fireEvent.click(screen.getByRole('tab', { name: '桌面与提醒' }))
    expect(await screen.findByText('请在 macOS「系统设置 → 通用 → 登录项」中允许 cc-haha，以完成开启。')).toBeInTheDocument()

    const toggle = screen.getByRole('switch', { name: '登录系统时自动启动' })
    fireEvent.click(toggle)
    expect(await screen.findByRole('alert')).toHaveTextContent('保存开机自启设置失败，请重试。')
    expect(toggle).not.toBeChecked()
  })

  it('refreshes approval state on window focus and offers retry when initial status load fails', async () => {
    getStatus.mockRejectedValueOnce(new Error('fixture load failure')).mockResolvedValueOnce({
      supported: true,
      openAtLogin: false,
      openAsHidden: false,
      openAsHiddenSupported: false,
      requiresApproval: true,
    }).mockResolvedValueOnce({
      supported: true,
      openAtLogin: true,
      openAsHidden: false,
      openAsHiddenSupported: false,
      requiresApproval: false,
    })

    render(<GeneralSettings />)
    fireEvent.click(screen.getByRole('tab', { name: '桌面与提醒' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('读取开机自启状态失败，请重试。')
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByText('请在 macOS「系统设置 → 通用 → 登录项」中允许 cc-haha，以完成开启。')).toBeInTheDocument()

    fireEvent(window, new Event('focus'))
    await waitFor(() => {
      expect(screen.getByRole('switch', { name: '登录系统时自动启动' })).toBeChecked()
    })
    expect(screen.queryByText('请在 macOS「系统设置 → 通用 → 登录项」中允许 cc-haha，以完成开启。')).not.toBeInTheDocument()
  })

  it('hides the native setting on unsupported platforms and in browser/H5 runtimes', async () => {
    getStatus.mockResolvedValueOnce({
      supported: false,
      openAtLogin: false,
      openAsHidden: false,
      openAsHiddenSupported: false,
      requiresApproval: false,
      reason: 'unsupported-platform',
    })
    render(<GeneralSettings />)
    fireEvent.click(screen.getByRole('tab', { name: '桌面与提醒' }))
    await waitFor(() => {
      expect(screen.queryByRole('switch', { name: '登录系统时自动启动' })).not.toBeInTheDocument()
    })
    cleanup()

    Reflect.deleteProperty(window, 'desktopHost')
    await act(async () => { render(<GeneralSettings />) })
    fireEvent.click(screen.getByRole('tab', { name: '桌面与提醒' }))
    expect(screen.queryByRole('switch', { name: '登录系统时自动启动' })).not.toBeInTheDocument()
  })
})
