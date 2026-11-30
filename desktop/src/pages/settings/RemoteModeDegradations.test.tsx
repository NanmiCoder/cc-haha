import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { adaptersApi } from '../../api/adapters'
import { computerUseApi } from '../../api/computerUse'
import { filesystemApi } from '../../api/filesystem'
import { sessionsApi } from '../../api/sessions'
import { terminalApi } from '../../api/terminal'
import { RecentProjectsPanel } from '../../components/composite/DirectoryPicker'
import { StartupErrorView } from '../../components/layout/StartupErrorView'
import { WorkspaceFileOpenWith } from '../../components/workspace/WorkspaceFileOpenWith'
import * as clipboardModule from '../../lib/clipboard'
import {
  selectNativeFileAttachments,
  selectNativeImageAttachments,
} from '../../lib/composerAttachments'
import { browserHost } from '../../lib/desktopHost/browserHost'
import type { DesktopHost } from '../../lib/desktopHost/types'
import { setActiveServerMode, setActiveTabProfileScope } from '../../lib/serverModeState'
import { ComputerUseSettings } from '../ComputerUseSettings'
import { TerminalSettings } from '../TerminalSettings'
import { H5AccessSettings } from './H5AccessSettings'
import { WechatConnectionStatus } from './WechatConnectionStatus'
import { useAdapterStore } from '../../stores/adapterStore'
import { useServerConnectionStore } from '../../stores/serverConnectionStore'
import { SERVER_PROFILE_TABS_STORAGE_KEY, useTabStore } from '../../stores/tabStore'

describe('remote server mode graceful degradations', () => {
  const originalDesktopHost = window.desktopHost

  beforeEach(() => {
    window.localStorage.clear()
    window.localStorage.setItem('cc-haha-locale', 'en')
    const mockHost: DesktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
      capabilities: {
        ...browserHost.capabilities,
        dialogs: true,
        terminal: true,
      },
      dialogs: {
        open: vi.fn().mockResolvedValue('/local/should-not-open'),
        save: vi.fn().mockResolvedValue(null),
      },
    }
    window.desktopHost = mockHost
    setActiveServerMode('remote')
    setActiveTabProfileScope('srv-ubuntu')
    useServerConnectionStore.setState({
      initialized: true,
      activeProfileId: 'srv-ubuntu',
      activeMode: 'remote',
      localSidecarRunning: false,
      workspaceRoots: ['/workspace', '/tmp'],
      hostInfo: {
        hostname: 'ubuntu-prod',
        platform: 'linux',
        arch: 'x64',
      },
      switching: false,
    })
  })

  afterEach(() => {
    cleanup()
    setActiveServerMode('local')
    setActiveTabProfileScope('local')
    useTabStore.setState({ tabs: [], activeTabId: null, closedSessionTabs: [] })
    useServerConnectionStore.setState({
      activeProfileId: 'local',
      activeMode: 'local',
      localSidecarRunning: true,
      workspaceRoots: [],
      hostInfo: null,
    })
    if (typeof originalDesktopHost === 'undefined') {
      Reflect.deleteProperty(window, 'desktopHost')
    } else {
      window.desktopHost = originalDesktopHost
    }
    vi.restoreAllMocks()
  })

  it('browses remote directories, jumps to paths, and creates remote folders instead of opening native OS dialogs', async () => {
    vi.spyOn(sessionsApi, 'getRecentProjects').mockResolvedValue({ projects: [] })
    const browseSpy = vi.spyOn(filesystemApi, 'browse')
      .mockResolvedValueOnce({
        currentPath: '/workspace',
        parentPath: '/workspace',
        roots: ['/workspace', '/tmp'],
        entries: [{ name: 'apps', path: '/workspace/apps', isDirectory: true }],
      })
      .mockResolvedValueOnce({
        currentPath: '/workspace/apps',
        parentPath: '/workspace',
        roots: ['/workspace', '/tmp'],
        entries: [],
      })
      .mockResolvedValueOnce({
        currentPath: '/workspace/apps/new-api',
        parentPath: '/workspace/apps',
        roots: ['/workspace', '/tmp'],
        entries: [],
      })
    const mkdirSpy = vi.spyOn(filesystemApi, 'mkdir').mockResolvedValue({
      path: '/workspace/apps/new-api',
      created: true,
    })
    const onSelect = vi.fn()

    render(<RecentProjectsPanel value="" onSelect={onSelect} />)
    await waitFor(() => expect(sessionsApi.getRecentProjects).toHaveBeenCalled())

    fireEvent.click(screen.getByRole('button', { name: /choose a different folder/i }))
    await waitFor(() => expect(browseSpy).toHaveBeenCalledWith('/workspace'))

    const jumpInput = await screen.findByLabelText(/enter remote path/i)
    fireEvent.change(jumpInput, { target: { value: '/workspace/apps' } })
    fireEvent.click(screen.getByRole('button', { name: /^go$/i }))
    await waitFor(() => expect(browseSpy).toHaveBeenCalledWith('/workspace/apps'))

    const createInput = screen.getByLabelText(/new folder name/i)
    fireEvent.change(createInput, { target: { value: 'new-api' } })
    fireEvent.click(screen.getByRole('button', { name: /^create$/i }))

    await waitFor(() => expect(mkdirSpy).toHaveBeenCalledWith('/workspace/apps/new-api'))
    await waitFor(() => expect(browseSpy).toHaveBeenCalledWith('/workspace/apps/new-api'))

    fireEvent.click(screen.getByRole('button', { name: /use this folder/i }))
    expect(onSelect).toHaveBeenCalledWith('/workspace/apps/new-api')
    expect(window.desktopHost?.dialogs.open).not.toHaveBeenCalled()
  })

  it('disables native local dialogs/terminal and renders remote notices across settings, open-with, and startup recovery', async () => {
    expect(terminalApi.isAvailable()).toBe(false)
    expect(await selectNativeFileAttachments()).toBeNull()
    expect(await selectNativeImageAttachments()).toBeNull()

    const copySpy = vi.spyOn(clipboardModule, 'copyTextToClipboard').mockResolvedValue(true)
    const switchSpy = vi.spyOn(useServerConnectionStore.getState(), 'requestSwitchProfile').mockResolvedValue(true)

    const { unmount: unmountStartup } = render(<StartupErrorView error="Remote server unreachable" />)
    fireEvent.click(screen.getByRole('button', { name: /switch back to local/i }))
    expect(switchSpy).toHaveBeenCalledWith('local')
    unmountStartup()

    const { unmount: unmountCu } = render(<ComputerUseSettings />)
    expect(screen.getByText(/native desktop gui computer use runs only on a local computer/i)).toBeInTheDocument()
    unmountCu()

    const { unmount: unmountTerm } = render(<TerminalSettings />)
    expect(screen.getByText(/connected to remote server/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /copy ssh command/i }))
    await waitFor(() => expect(copySpy).toHaveBeenCalledWith('ssh ubuntu-prod'))
    unmountTerm()

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ enabled: false, tokens: [], port: 3456, addresses: ['10.0.0.5'] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    const { unmount: unmountH5 } = render(<H5AccessSettings />)
    expect(await screen.findByText(/local cloudflare tunnel is paused/i)).toBeInTheDocument()
    unmountH5()

    const { unmount: unmountOpenWith } = render(
      <WorkspaceFileOpenWith
        absolutePath="/workspace/apps/index.ts"
        workspacePath="/workspace/apps"
        sessionId="sess-1"
      />,
    )
    expect(screen.getByRole('menuitem', { name: /copy path/i })).toBeInTheDocument()
    unmountOpenWith()
  })

  it('routes IM adapter restarts through /api/adapters/runtime/restart and scopes restored tabs per remote profile', async () => {
    const restartRuntimeSpy = vi.spyOn(adaptersApi, 'restartRuntime').mockResolvedValue({
      ok: true,
      managed: true,
    })
    vi.spyOn(adaptersApi, 'updateConfig').mockResolvedValue({ telegram: { defaultWorkDir: '/workspace' } })
    vi.spyOn(adaptersApi, 'getWechatRuntime').mockResolvedValue({
      state: 'online',
      serverReachable: true,
    })
    vi.spyOn(sessionsApi, 'list').mockResolvedValue({ sessions: [], total: 0 })

    await useAdapterStore.getState().updateConfig({ telegram: { defaultWorkDir: '/workspace' } })
    expect(restartRuntimeSpy).toHaveBeenCalledWith()

    const { unmount } = render(<WechatConnectionStatus paired />)
    const reconnectBtn = await screen.findByRole('button', { name: /reconnect/i })
    fireEvent.click(reconnectBtn)
    await waitFor(() => expect(restartRuntimeSpy).toHaveBeenCalledWith('wechat'))
    unmount()

    window.localStorage.setItem(SERVER_PROFILE_TABS_STORAGE_KEY, JSON.stringify({
      'srv-ubuntu': {
        openTabs: [{ sessionId: '__scheduled__', title: 'Scheduled', type: 'scheduled' }],
        activeTabId: '__scheduled__',
      },
    }))
    await useTabStore.getState().restoreTabs()
    expect(useTabStore.getState().tabs.map((tab) => tab.sessionId)).toEqual(['__scheduled__'])
    useTabStore.getState().resetInMemoryTabsForProfileSwitch()
    expect(useTabStore.getState().tabs).toEqual([])
  })

  it('unlocks Computer Use Settings with a remote host banner when connected to a GUI Mac mini Host', async () => {
    useServerConnectionStore.setState({
      activeMode: 'remote',
      hostInfo: {
        hostname: 'mac-mini-studio',
        platform: 'darwin',
        arch: 'arm64',
      },
      capabilities: {
        remoteAdmin: true,
        filesystemBrowse: true,
        filesystemMkdir: true,
        inlineAttachments: true,
        managedAdapters: true,
        remoteTerminal: false,
        headlessOAuth: true,
        localOpenWith: false,
        computerUse: true,
        workspaceBrowserBridge: false,
      },
    })

    vi.spyOn(computerUseApi, 'getStatus').mockResolvedValue({
      supported: true,
      platform: 'darwin',
      engine: 'macos-native',
      systemVersion: '15.2',
      cuHelper: { available: true, minimumMacosVersion: '14.0' },
      permissions: { accessibility: true, screenRecording: true },
    } as never)
    vi.spyOn(computerUseApi, 'getAuthorizedApps').mockResolvedValue({
      enabled: false,
      apps: [],
    } as never)

    render(<ComputerUseSettings />)

    expect(await screen.findByTestId('computer-use-remote-host-banner')).toHaveTextContent('mac-mini-studio')
    expect(screen.getByText(/macOS Screen Sharing \(VNC\)/i)).toBeInTheDocument()

    // Enabling opens consent dialog explicitly naming the remote host
    const toggle = screen.getByRole('switch')
    fireEvent.click(toggle)
    expect(await screen.findByRole('dialog')).toHaveTextContent('mac-mini-studio')
  })
})
