import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { browserHost } from '@/lib/desktopHost/browserHost'
import * as desktopNotifications from '@/lib/desktopNotifications'
import { DEFAULT_IDLE_POWER_SETTINGS } from '@/lib/idlePower'
import { useLivePreviewPipStore } from '@/stores/livePreviewPipStore'
import { useOpenTargetStore } from '@/stores/openTargetStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUIStore } from '@/stores/uiStore'
import { DesktopSettings } from '../Settings'
import { GeneralSettings } from './GeneralSettings'

describe('GeneralSettings five-category tabs, collapsible drawers, and search', () => {
  beforeEach(() => {
    useSettingsStore.setState({
      locale: 'zh',
      leanModeEnabled: false,
      maxConcurrentSubagents: null,
      webSearch: { mode: 'auto', tavilyApiKey: '', braveApiKey: '', deepseekApiKey: '' },
      fetchOutputStyles: async () => {},
      fetchAppMode: async () => {},
    })
    useOpenTargetStore.setState({ targets: [], ensureTargets: async () => {} })
    useLivePreviewPipStore.setState({ enabled: false, preferencesLoaded: true, saving: false })
    useUIStore.setState({ pendingGeneralSettingsCategory: null })
    vi.spyOn(desktopNotifications, 'getDesktopNotificationPermission').mockResolvedValue('granted')
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    Reflect.deleteProperty(window, 'desktopHost')
    useSettingsStore.setState(useSettingsStore.getInitialState(), true)
    useOpenTargetStore.setState(useOpenTargetStore.getInitialState(), true)
    useLivePreviewPipStore.setState(useLivePreviewPipStore.getInitialState(), true)
    useUIStore.setState(useUIStore.getInitialState(), true)
  })

  it('renders five category tabs with WAI-ARIA tablist keyboard navigation', () => {
    render(<GeneralSettings />)

    const tablist = screen.getByRole('tablist', { name: '通用设置分类' })
    const tabs = within(tablist).getAllByRole('tab')
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      '外观与阅读',
      '语言与工作流',
      'Agent 行为',
      '桌面与提醒',
      '网络与数据',
    ])
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true')

    fireEvent.keyDown(tabs[0]!, { key: 'ArrowRight' })
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true')
    expect(tabs[1]).toHaveFocus()

    fireEvent.keyDown(tabs[1]!, { key: 'End' })
    expect(tabs[4]).toHaveAttribute('aria-selected', 'true')
    expect(tabs[4]).toHaveFocus()

    fireEvent.keyDown(tabs[4]!, { key: 'ArrowLeft' })
    expect(tabs[3]).toHaveAttribute('aria-selected', 'true')
    expect(tabs[3]).toHaveFocus()

    fireEvent.keyDown(tabs[3]!, { key: 'Home' })
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true')
    expect(tabs[0]).toHaveFocus()
  })

  it('keeps unsaved drafts intact when switching across category tabs', () => {
    render(<GeneralSettings />)

    fireEvent.click(screen.getByRole('tab', { name: '网络与数据' }))
    fireEvent.click(screen.getByRole('radio', { name: '手动代理' }))
    fireEvent.change(screen.getByLabelText('代理地址'), {
      target: { value: 'http://127.0.0.1:7890' },
    })

    fireEvent.click(screen.getByRole('tab', { name: '外观与阅读' }))
    expect(screen.queryByRole('textbox', { name: '代理地址' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: '网络与数据' }))
    expect(screen.getByRole('textbox', { name: '代理地址' })).toHaveValue('http://127.0.0.1:7890')
  })

  it('collapses advanced Agent settings by default with a live summary badge and expands on click', () => {
    useSettingsStore.setState({ leanModeEnabled: true, maxConcurrentSubagents: 4 })
    render(<GeneralSettings />)

    fireEvent.click(screen.getByRole('tab', { name: 'Agent 行为' }))

    const drawer = screen.getByTestId('general-advanced-agent-drawer')
    const trigger = within(drawer).getByRole('button', { name: '高级与实验性调优' })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(within(drawer).getByText('精简模式 开 · SubAgent 上限 4')).toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: '启用精简模式' })).not.toBeInTheDocument()

    fireEvent.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('switch', { name: '启用精简模式' })).toBeChecked()
  })

  it('lets users collapse an auto-expanded drawer during search without polluting its normal state', () => {
    render(<GeneralSettings />)

    const search = screen.getByTestId('general-settings-search')
    fireEvent.change(search, { target: { value: '精简模式' } })

    const trigger = screen.getByRole('button', { name: '高级与实验性调优' })
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('switch', { name: '启用精简模式' })).toBeInTheDocument()

    // Collapse while searching must actually collapse.
    fireEvent.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('switch', { name: '启用精简模式' })).not.toBeInTheDocument()

    // Clearing search leaves the normal collapsed state untouched.
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(search).toHaveValue('')
    fireEvent.click(screen.getByRole('tab', { name: 'Agent 行为' }))
    expect(screen.getByRole('button', { name: '高级与实验性调优' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('shows category badges on sub-panel search hits, avoids duplicate empty banners, and clears via Escape', () => {
    render(<GeneralSettings />)

    fireEvent.click(screen.getByRole('tab', { name: 'Agent 行为' }))
    const search = screen.getByTestId('general-settings-search')

    // Search hits a sub-panel (ChatAppearanceSettings) and shows its category badge.
    fireEvent.change(search, { target: { value: '衬线' } })
    expect(screen.getByTestId('general-search-banner')).toHaveTextContent('跨全部分类找到 1 项匹配设置')
    const chatHeading = screen.getByRole('heading', { level: 3, name: /聊天外观/ })
    expect(chatHeading).toHaveTextContent('外观与阅读')
    // Roving tabIndex stays on the previously active category rather than jumping to tab 0.
    expect(screen.getByRole('tab', { name: 'Agent 行为' })).toHaveAttribute('tabindex', '0')
    expect(screen.getByRole('tab', { name: '外观与阅读' })).toHaveAttribute('tabindex', '-1')

    // Searching visible Multi-Agent prose ("记忆") hits Multi-Agent & Automation.
    fireEvent.change(search, { target: { value: '记忆' } })
    expect(screen.getByRole('heading', { level: 3, name: /多 Agent 与自动化/ })).toHaveTextContent('Agent 行为')

    // Searching the floating PiP setting hits Desktop & Notifications.
    fireEvent.change(search, { target: { value: '实时操控小窗' } })
    expect(screen.getByRole('heading', { level: 3, name: /实时操控小窗/ })).toHaveTextContent('桌面与提醒')

    // Zero matches renders only the EmptyState without a duplicate search banner.
    fireEvent.change(search, { target: { value: '完全不存在的配置项xyz' } })
    expect(screen.queryByTestId('general-search-banner')).not.toBeInTheDocument()
    const empty = screen.getByTestId('general-search-empty')
    expect(empty).toHaveTextContent('未找到包含「完全不存在的配置项xyz」的通用设置。')

    fireEvent.click(within(empty).getByRole('button', { name: '返回当前分类' }))
    expect(search).toHaveValue('')
    expect(screen.queryByTestId('general-search-empty')).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Agent 行为' })).toHaveAttribute('aria-selected', 'true')
  })

  it('aligns search hits with actual rendered settings for Linux launch-at-login and detected editors', async () => {
    window.desktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
      app: {
        ...browserHost.app,
        getLaunchAtLoginStatus: vi.fn().mockResolvedValue({
          supported: false,
          openAtLogin: false,
          openAsHidden: false,
          openAsHiddenSupported: false,
          requiresApproval: false,
          reason: 'unsupported-platform',
        }),
      },
      power: {
        ...browserHost.power,
        getIdleActionState: async () => ({
          settings: { ...DEFAULT_IDLE_POWER_SETTINGS },
          capabilities: { lock: false, sleep: false, hibernate: false, shutdown: false },
          countdown: null,
          lastAction: null,
          notice: null,
        }),
      },
    }
    useOpenTargetStore.setState({
      targets: [{ id: 'zed', label: 'Zed', kind: 'ide', icon: 'zed', platform: 'darwin' }],
      ensureTargets: async () => {},
    })

    render(<GeneralSettings />)

    // Linux hides LaunchAtLoginSettings, so searching for it must show empty state, not a blank "1 match" page.
    const search = screen.getByTestId('general-settings-search')
    fireEvent.change(search, { target: { value: '开机启动' } })
    await waitFor(() => {
      expect(screen.getByTestId('general-search-empty')).toBeInTheDocument()
    })

    // Installed editor "Zed" is searchable.
    fireEvent.change(search, { target: { value: 'Zed' } })
    expect(screen.getByTestId('general-search-banner')).toHaveTextContent('跨全部分类找到 1 项匹配设置')
    expect(screen.getByRole('heading', { level: 3, name: /文件与外部编辑器/ })).toBeInTheDocument()

    // Without any detected editors, searching "默认编辑器" must not produce a ghost hit.
    act(() => {
      useOpenTargetStore.setState({ targets: [] })
    })
    fireEvent.change(search, { target: { value: '默认编辑器' } })
    expect(screen.getByTestId('general-search-empty')).toBeInTheDocument()
  })

  it('auto-opens the storage drawer for terminal migration failure/completion and still allows collapsing', async () => {
    window.desktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
      capabilities: { ...browserHost.capabilities, appMode: true },
      appMode: {
        ...browserHost.appMode,
        migration: {
          ...browserHost.appMode.migration,
          status: vi.fn().mockResolvedValue({
            id: 'mig-1',
            sourceDir: '/old/.claude',
            targetDir: '/new/.claude',
            stage: 'failed',
            files: 2,
            totalFiles: 5,
            bytes: 100,
            totalBytes: 500,
            cancellable: false,
            error: 'No space left on target volume',
          }),
        },
      },
      power: {
        ...browserHost.power,
        getIdleActionState: async () => ({
          settings: { ...DEFAULT_IDLE_POWER_SETTINGS },
          capabilities: { lock: false, sleep: false, hibernate: false, shutdown: false },
          countdown: null,
          lastAction: null,
          notice: null,
        }),
      },
    }

    render(<GeneralSettings />)
    fireEvent.click(screen.getByRole('tab', { name: '网络与数据' }))

    const drawer = screen.getByTestId('general-storage-drawer')
    const trigger = within(drawer).getByRole('button', { name: '数据存储位置' })
    await waitFor(() => {
      expect(trigger).toHaveAttribute('aria-expanded', 'true')
    })
    expect(within(drawer).getByRole('alert')).toHaveTextContent('No space left on target volume')

    // User can still manually collapse the drawer after inspecting the error.
    fireEvent.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('lands directly on pendingGeneralSettingsCategory, clears it, and resets outer scrollTop', () => {
    useUIStore.setState({ activeSettingsTab: 'voice', pendingGeneralSettingsCategory: null })
    render(<DesktopSettings />)

    const scroller = screen.getByTestId('settings-page-frame').parentElement as HTMLElement
    scroller.scrollTop = 640

    act(() => {
      useUIStore.getState().setPendingGeneralSettingsCategory('network')
      useUIStore.getState().setActiveSettingsTab('general')
    })

    return waitFor(() => {
      expect(screen.getByRole('tab', { name: '网络与数据' })).toHaveAttribute('aria-selected', 'true')
      expect(useUIStore.getState().pendingGeneralSettingsCategory).toBeNull()
      expect(scroller.scrollTop).toBe(0)
    })
  })

  it('closes portaled popovers when switching category tabs via keyboard', () => {
    useSettingsStore.setState({
      currentModel: {
        id: 'claude-sonnet-4-6',
        name: 'Sonnet 4.6',
        description: 'Balanced',
        context: '1m',
        defaultReasoningEffort: 'medium',
        supportedReasoningEfforts: ['low', 'medium', 'high'],
      },
      effortLevel: 'medium',
    })

    render(<GeneralSettings />)
    const agentTab = screen.getByRole('tab', { name: 'Agent 行为' })
    fireEvent.click(agentTab)

    // Open reasoning effort popover and a help dialog.
    fireEvent.click(screen.getByRole('button', { name: /默认推理强度/ }))
    expect(screen.getByRole('slider', { name: '默认推理强度' })).toBeInTheDocument()

    // Switch tab via keyboard ArrowRight (no pointerdown, no Escape).
    fireEvent.keyDown(agentTab, { key: 'ArrowRight' })
    expect(screen.queryByRole('slider', { name: '默认推理强度' })).not.toBeInTheDocument()

    // Open help popover on Agent tab, then switch away via keyboard.
    fireEvent.click(agentTab)
    fireEvent.click(screen.getByRole('button', { name: '自动做梦是什么？' }))
    expect(screen.getByRole('dialog', { name: '自动做梦是什么？' })).toBeInTheDocument()

    fireEvent.keyDown(agentTab, { key: 'ArrowLeft' })
    expect(screen.queryByRole('dialog', { name: '自动做梦是什么？' })).not.toBeInTheDocument()
  })

  it('reveals only the relevant WebSearch API key input per mode while preserving drafts', () => {
    render(<GeneralSettings />)

    fireEvent.click(screen.getByRole('tab', { name: '网络与数据' }))

    expect(screen.getByLabelText('Tavily API Key')).toBeInTheDocument()
    expect(screen.getByLabelText('Brave Search API Key')).toBeInTheDocument()
    expect(screen.getByLabelText('DeepSeek API Key')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: 'Tavily' }))
    fireEvent.change(screen.getByLabelText('Tavily API Key'), { target: { value: 'tvly-keep-me' } })
    expect(screen.queryByLabelText('Brave Search API Key')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('DeepSeek API Key')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: '模型原生' }))
    expect(screen.queryByLabelText('Tavily API Key')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: 'Tavily' }))
    expect(screen.getByLabelText('Tavily API Key')).toHaveValue('tvly-keep-me')
  })
})
