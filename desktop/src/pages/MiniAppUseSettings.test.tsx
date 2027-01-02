import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom'
import type { MiniAppUseStatus } from '@/api/miniappUse'
import { useSettingsStore } from '@/stores/settingsStore'
import { MiniAppUseSettings } from './MiniAppUseSettings'

const apiMock = vi.hoisted(() => ({
  getStatus: vi.fn(),
  getConfig: vi.fn(),
  updateConfig: vi.fn(),
  disconnect: vi.fn(),
}))

vi.mock('@/api/miniappUse', () => ({
  miniAppUseApi: apiMock,
}))

vi.mock('@/lib/docsLinks', () => ({
  getDocsUrl: () => 'https://cchaha.ai/desktop/miniapp-use',
  openExternalHttpUrl: vi.fn(),
}))

const baseStatus: MiniAppUseStatus = {
  enabled: false,
  config: {
    enabled: false,
    cdpPort: 62000,
    autoStart: false,
    autoDetect: false,
    connectTimeoutMs: 15_000,
    startupTimeoutMs: 30_000,
  },
  paths: {
    configPath: '/tmp/.claude/cc-haha/miniapp-use-config.json',
    registryPath: '/tmp/.claude/cc-haha/wmpf-miniapps.json',
    bridgePluginPath: '/tmp/.claude/cc-haha/wmpf-bridge/cc-haha-bridge.mjs',
    bridgePluginExists: true,
  },
  registry: {
    path: '/tmp/.claude/cc-haha/wmpf-miniapps.json',
    available: true,
    stale: false,
    miniapps: [],
  },
  launcher: {
    configured: false,
    running: false,
    status: 'stopped',
    recentLog: [],
    discovered: [],
  },
  connections: [],
  miniapps: [],
  setupHint: 'setup',
}

describe('MiniAppUseSettings', () => {
  beforeEach(() => {
    useSettingsStore.setState({ locale: 'en' })
    vi.clearAllMocks()
    apiMock.getStatus.mockResolvedValue(baseStatus)
    apiMock.updateConfig.mockImplementation(async (patch: Partial<MiniAppUseStatus['config']>) => ({
      ...baseStatus.config,
      ...patch,
    }))
    apiMock.disconnect.mockResolvedValue({ ok: true })
  })

  it('enables mini program use and refreshes status', async () => {
    apiMock.getStatus
      .mockResolvedValueOnce(baseStatus)
      .mockResolvedValueOnce({
        ...baseStatus,
        enabled: true,
        config: { ...baseStatus.config, enabled: true },
      })

    render(<MiniAppUseSettings />)

    const toggle = await screen.findByLabelText('Enable WeChat mini program use')
    expect(toggle).not.toBeChecked()
    fireEvent.click(toggle)

    await waitFor(() => {
      expect(apiMock.updateConfig).toHaveBeenCalledWith({ enabled: true })
    })
    await waitFor(() => {
      expect(toggle).toBeChecked()
    })
    expect(apiMock.getStatus).toHaveBeenCalledTimes(2)
  })

  it('shows the command and bridge state before a mini program connects', async () => {
    apiMock.getStatus.mockResolvedValue({
      ...baseStatus,
      enabled: true,
      config: { ...baseStatus.config, enabled: true },
    })
    render(<MiniAppUseSettings />)

    expect(await screen.findByText('No mini program is connected')).toBeInTheDocument()
    expect(screen.getByText('Ready')).toBeInTheDocument()
    expect(
      screen.getByText(
        'wmpfdebugger --cdp-port 62000 --plugin "/tmp/.claude/cc-haha/wmpf-bridge/cc-haha-bridge.mjs" --cc-haha-bridge-registry "/tmp/.claude/cc-haha/wmpf-miniapps.json"',
      ),
    ).toBeInTheDocument()
  })

  it('lists connected mini programs, warns about stale registries, and disconnects', async () => {
    const connectedStatus: MiniAppUseStatus = {
      ...baseStatus,
      enabled: true,
      config: { ...baseStatus.config, enabled: true },
      registry: { ...baseStatus.registry, stale: true },
      connections: [
        {
          key: 'wx1234567890abcdef',
          appId: 'wx1234567890abcdef',
          title: 'Coffee Shop',
          url: 'https://servicewechat.com/wx1234567890abcdef/1/page-frame.html',
          connectedAt: Date.now(),
        },
      ],
      miniapps: [
        {
          key: 'wx1234567890abcdef',
          appId: 'wx1234567890abcdef',
          title: 'Coffee Shop',
          url: 'https://servicewechat.com/wx1234567890abcdef/1/page-frame.html',
          connected: true,
          source: 'live',
        },
      ],
    }
    apiMock.getStatus
      .mockResolvedValueOnce(connectedStatus)
      .mockResolvedValueOnce(baseStatus)

    render(<MiniAppUseSettings />)

    expect(await screen.findByText('Coffee Shop')).toBeInTheDocument()
    expect(screen.getByText('Connected')).toBeInTheDocument()
    expect(screen.getByText(/registry is stale/i)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Disconnect all' }))
    await waitFor(() => {
      expect(apiMock.disconnect).toHaveBeenCalledTimes(1)
    })
  })
})