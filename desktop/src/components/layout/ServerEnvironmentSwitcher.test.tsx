import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ServerEnvironmentSwitcher } from './ServerEnvironmentSwitcher'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { SETTINGS_TAB_ID, useTabStore } from '@/stores/tabStore'
import { useUIStore } from '@/stores/uiStore'

describe('ServerEnvironmentSwitcher', () => {
  beforeEach(() => {
    useTabStore.setState({ tabs: [], activeTabId: null })
    useUIStore.setState({ activeSettingsTab: 'general', pendingSettingsTab: null })
    useServerConnectionStore.setState({
      initialized: true,
      activeProfileId: 'local',
      activeMode: 'local',
      localSidecarRunning: true,
      profiles: [
        {
          id: 'local',
          name: 'Local',
          mode: 'local',
          baseUrl: 'http://127.0.0.1:3456',
          defaultWorkDir: null,
          tokenSet: true,
          tokenPreview: null,
          lastConnectedAt: null,
          lastKnownHost: null,
          lastKnownOs: 'darwin',
          lastKnownVersion: null,
        },
        {
          id: 'srv-ubuntu',
          name: 'Ubuntu Cloud',
          mode: 'remote',
          baseUrl: 'https://code.example.com',
          defaultWorkDir: '/workspace',
          tokenSet: true,
          tokenPreview: 'cch_srv_...1234',
          lastConnectedAt: null,
          lastKnownHost: 'ubuntu-vm',
          lastKnownOs: 'linux/x64',
          lastKnownVersion: '0.9.2',
        },
      ],
      connectionStatus: 'online',
      lastError: null,
      latencyMs: 18,
      pendingBusySwitch: null,
      switching: false,
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('opens the profile menu in expanded mode, switches profiles, and navigates to Server Connection settings', async () => {
    const switchSpy = vi.fn().mockResolvedValue(true)
    useServerConnectionStore.setState({ requestSwitchProfile: switchSpy })

    render(<ServerEnvironmentSwitcher expanded />)

    const trigger = screen.getByTestId('sidebar-server-switcher-trigger')
    expect(trigger).toHaveAttribute('type', 'button')
    fireEvent.click(trigger)

    const menu = await screen.findByTestId('sidebar-server-switcher-menu')
    expect(menu).toBeInTheDocument()

    const remoteOption = screen.getByRole('menuitemradio', { name: /Ubuntu Cloud/i })
    fireEvent.click(remoteOption)
    expect(switchSpy).toHaveBeenCalledWith('srv-ubuntu')

    // Reopen and click Manage server connections
    fireEvent.click(trigger)
    const manageItems = await screen.findAllByRole('menuitem')
    fireEvent.click(manageItems[manageItems.length - 1]!)

    expect(useUIStore.getState().activeSettingsTab).toBe('serverConnection')
    expect(useTabStore.getState().activeTabId).toBe(SETTINGS_TAB_ID)
  })

  it('forwards refs cleanly through Tooltip + IconButton when collapsed', async () => {
    render(<ServerEnvironmentSwitcher expanded={false} />)

    const trigger = screen.getByTestId('sidebar-server-switcher-trigger')
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
    fireEvent.click(trigger)

    expect(await screen.findByTestId('sidebar-server-switcher-menu')).toBeInTheDocument()
  })

  it('warns when task status is unknown and offers to keep the runtime running', async () => {
    const requestSwitchProfile = vi.fn()
    useServerConnectionStore.setState({
      requestSwitchProfile,
      pendingBusySwitch: {
        targetProfileId: 'srv-ubuntu',
        busy: { localRunning: true, activeTasks: null, publicAccessActive: false },
      },
    })
    render(<ServerEnvironmentSwitcher expanded />)
    expect(await screen.findByRole('dialog')).toHaveTextContent(/could not check|无法确认/i)
    fireEvent.click(screen.getByRole('button', { name: /Keep local|保持本机/i }))
    expect(requestSwitchProfile).toHaveBeenCalledWith('srv-ubuntu', 'keep')
  })

  it('renders the busy local runtime ActionDialog and dispatches keep vs stop policies', async () => {
    const switchSpy = vi.fn().mockResolvedValue(true)
    const cancelSpy = vi.fn()
    useServerConnectionStore.setState({
      requestSwitchProfile: switchSpy,
      cancelPendingBusySwitch: cancelSpy,
      pendingBusySwitch: {
        targetProfileId: 'srv-ubuntu',
        busy: {
          localRunning: true,
          activeTasks: 2,
          publicAccessActive: false,
        },
      },
    })

    render(<ServerEnvironmentSwitcher expanded />)

    const dialog = await screen.findByRole('dialog')
    expect(dialog).toBeInTheDocument()

    const buttons = screen.getAllByRole('button')
    // ActionDialog footer renders Cancel, Keep local, Stop local
    const stopBtn = buttons.find((btn) => btn.textContent?.includes('Stop') || btn.textContent?.includes('停止'))
    expect(stopBtn).toBeDefined()
    fireEvent.click(stopBtn!)

    await waitFor(() => {
      expect(switchSpy).toHaveBeenCalledWith('srv-ubuntu', 'stop')
    })
  })

  it('shows a quick "Connect remote / cloud server..." item when no remote profiles exist', async () => {
    useServerConnectionStore.setState({
      activeProfileId: 'local',
      activeMode: 'local',
      profiles: [
        {
          id: 'local',
          name: 'Local',
          mode: 'local',
          baseUrl: 'http://127.0.0.1:3456',
          defaultWorkDir: null,
          tokenSet: true,
          tokenPreview: null,
          lastConnectedAt: null,
          lastKnownHost: null,
          lastKnownOs: 'darwin',
          lastKnownVersion: null,
        },
      ],
    })

    render(<ServerEnvironmentSwitcher expanded />)

    fireEvent.click(screen.getByTestId('sidebar-server-switcher-trigger'))
    const connectRemoteItem = await screen.findByRole('menuitem', { name: /Connect remote|连接远程/i })
    expect(connectRemoteItem).toBeInTheDocument()

    fireEvent.click(connectRemoteItem)
    expect(useUIStore.getState().activeSettingsTab).toBe('serverConnection')
    expect(useTabStore.getState().activeTabId).toBe(SETTINGS_TAB_ID)
  })

  it('opens cleanly in both expanded and collapsed modes when the sidebar is docked right', async () => {
    useUIStore.setState({ sidebarPosition: 'right' })
    try {
      const { rerender } = render(<ServerEnvironmentSwitcher expanded={false} />)
      fireEvent.click(screen.getByTestId('sidebar-server-switcher-trigger'))
      expect(await screen.findByTestId('sidebar-server-switcher-menu')).toBeInTheDocument()

      rerender(<ServerEnvironmentSwitcher expanded />)
      expect(screen.getByTestId('sidebar-server-switcher-trigger')).toBeInTheDocument()
    } finally {
      useUIStore.setState({ sidebarPosition: 'left' })
    }
  })
})
