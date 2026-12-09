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
      pendingLocalStop: null,
      switching: false,
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('opens the profile menu in expanded mode, switches profiles, and navigates to Server Connection settings', async () => {
    const openSpy = vi.fn().mockResolvedValue(true)
    useServerConnectionStore.setState({ requestOpenProfile: openSpy })

    render(<ServerEnvironmentSwitcher expanded />)

    const trigger = screen.getByTestId('sidebar-server-switcher-trigger')
    expect(trigger).toHaveAttribute('type', 'button')
    fireEvent.click(trigger)

    const menu = await screen.findByTestId('sidebar-server-switcher-menu')
    expect(menu).toBeInTheDocument()

    const remoteOption = screen.getByRole('menuitemradio', { name: /Ubuntu Cloud/i })
    fireEvent.click(remoteOption)
    // Selecting a remote environment routes through the window-mode flow, so a
    // target that already has a window is shown rather than switched to blindly.
    expect(openSpy).toHaveBeenCalledWith('srv-ubuntu')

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

  it('remembers the busy answer only when the checkbox is ticked, and never on cancel', async () => {
    const switchSpy = vi.fn().mockResolvedValue(true)
    const rememberSpy = vi.fn()
    const cancelSpy = vi.fn()
    useServerConnectionStore.setState({
      requestSwitchProfile: switchSpy,
      rememberBusyPolicy: rememberSpy,
      cancelPendingBusySwitch: cancelSpy,
      pendingBusySwitch: {
        targetProfileId: 'srv-ubuntu',
        busy: { localRunning: true, activeTasks: 2, publicAccessActive: false },
      },
    })

    const { unmount } = render(<ServerEnvironmentSwitcher expanded />)
    expect(await screen.findByRole('dialog')).toBeInTheDocument()

    // Answering without ticking the box leaves the preference alone.
    fireEvent.click(screen.getByRole('button', { name: /Keep local running/i }))
    await waitFor(() => expect(switchSpy).toHaveBeenCalledWith('srv-ubuntu', 'keep'))
    expect(rememberSpy).not.toHaveBeenCalled()
    unmount()

    // Ticking the box then answering records the choice.
    switchSpy.mockClear()
    useServerConnectionStore.setState({
      pendingBusySwitch: {
        targetProfileId: 'srv-ubuntu',
        busy: { localRunning: true, activeTasks: 2, publicAccessActive: false },
      },
    })
    render(<ServerEnvironmentSwitcher expanded />)
    const checkbox = await screen.findByRole('checkbox', { name: /Remember my choice/i })
    fireEvent.click(checkbox)
    fireEvent.click(screen.getByRole('button', { name: /Stop local runtime & switch/i }))
    await waitFor(() => expect(switchSpy).toHaveBeenCalledWith('srv-ubuntu', 'stop'))
    expect(rememberSpy).toHaveBeenCalledWith('stop')
  })

  it('explains that keeping the local service only lasts for this app run', async () => {
    useServerConnectionStore.setState({
      pendingBusySwitch: {
        targetProfileId: 'srv-ubuntu',
        busy: { localRunning: true, activeTasks: 1, publicAccessActive: false },
      },
    })

    render(<ServerEnvironmentSwitcher expanded />)

    expect(await screen.findByTestId('busy-keep-local-hint')).toHaveTextContent(
      /only applies to this run of the app/i,
    )
  })

  it('names the stop option as ending running tasks and the mobile connection', async () => {
    useServerConnectionStore.setState({
      pendingBusySwitch: {
        targetProfileId: 'srv-ubuntu',
        busy: { localRunning: true, activeTasks: 1, publicAccessActive: true },
      },
    })

    render(<ServerEnvironmentSwitcher expanded />)

    const stopButton = await screen.findByRole('button', { name: /Stop local runtime & switch/i })
    expect(stopButton.textContent).toMatch(/ends running tasks and the mobile connection/i)
  })

  it('offers the local window and a stop entry only while a remote window still has the local service running', async () => {
    const openSpy = vi.fn().mockResolvedValue(true)
    const stopSpy = vi.fn().mockResolvedValue(undefined)
    useServerConnectionStore.setState({
      activeProfileId: 'srv-ubuntu',
      activeMode: 'remote',
      localSidecarRunning: true,
      requestOpenProfile: openSpy,
      requestStopLocalService: stopSpy,
    })

    render(<ServerEnvironmentSwitcher expanded />)
    fireEvent.click(screen.getByTestId('sidebar-server-switcher-trigger'))

    expect(await screen.findByText(/still running in the background/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: /Open local window/i }))
    expect(openSpy).toHaveBeenCalledWith('local')
  })

  it('tells a local window its service stopped and offers the restart entry', async () => {
    const restartSpy = vi.fn().mockResolvedValue(undefined)
    useServerConnectionStore.setState({
      activeProfileId: 'local',
      activeMode: 'local',
      localSidecarRunning: false,
      restartLocalService: restartSpy,
    })

    render(<ServerEnvironmentSwitcher expanded />)
    fireEvent.click(screen.getByTestId('sidebar-server-switcher-trigger'))

    expect(await screen.findByText(/The local service is stopped/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: /Restart local service/i }))
    expect(restartSpy).toHaveBeenCalledTimes(1)
  })

  it('hides the background entries once the local service has stopped', async () => {
    useServerConnectionStore.setState({
      activeProfileId: 'srv-ubuntu',
      activeMode: 'remote',
      localSidecarRunning: false,
    })

    render(<ServerEnvironmentSwitcher expanded />)
    fireEvent.click(screen.getByTestId('sidebar-server-switcher-trigger'))

    await screen.findByTestId('sidebar-server-switcher-menu')
    expect(screen.queryByRole('menuitem', { name: /Stop local service/i })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: /Open local window/i })).toBeNull()
  })

  it('confirms a local stop once while tasks are running, then stops', async () => {
    const confirmSpy = vi.fn().mockResolvedValue(undefined)
    useServerConnectionStore.setState({
      requestStopLocalService: vi.fn(),
      confirmStopLocalService: confirmSpy,
      cancelPendingLocalStop: vi.fn(),
      pendingLocalStop: {
        busy: { localRunning: true, activeTasks: 3, publicAccessActive: true },
      },
    })

    render(<ServerEnvironmentSwitcher expanded />)

    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toMatch(/3 running task/i)

    fireEvent.click(screen.getByRole('button', { name: /^Stop local service$/i }))
    await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(1))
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
