import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ServerConnectionSettings } from './ServerConnectionSettings'
import { api } from '@/api/client'
import { remoteSyncApi } from '@/api/remoteSync'
import { browserHost } from '@/lib/desktopHost/browserHost'
import type { DesktopHost } from '@/lib/desktopHost/types'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { useSettingsStore } from '@/stores/settingsStore'

describe('ServerConnectionSettings', () => {
  const originalDesktopHost = window.desktopHost
  const saveProfileSpy = vi.fn()
  const deleteProfileSpy = vi.fn()
  const testConnectionSpy = vi.fn()
  const claimPairingSpy = vi.fn()
  const requestSwitchSpy = vi.fn()
  const requestOpenSpy = vi.fn()
  const stopLocalSpy = vi.fn()

  beforeEach(() => {
    window.localStorage.setItem('cc-haha-locale', 'en')
    useSettingsStore.setState({ locale: 'en' })
    saveProfileSpy.mockReset()
    deleteProfileSpy.mockReset()
    testConnectionSpy.mockReset()
    claimPairingSpy.mockReset()
    requestSwitchSpy.mockReset().mockResolvedValue(true)
    requestOpenSpy.mockReset().mockResolvedValue(true)
    stopLocalSpy.mockReset().mockResolvedValue(undefined)

    useServerConnectionStore.setState({
      initialized: true,
      activeProfileId: 'srv-ubuntu',
      activeMode: 'remote',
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
          tokenPreview: 'cch_srv_...9876',
          lastConnectedAt: null,
          lastKnownHost: 'ubuntu-prod',
          lastKnownOs: 'linux/x64',
          lastKnownVersion: '0.9.2',
        },
      ],
      connectionStatus: 'online',
      lastError: null,
      latencyMs: 24,
      serverVersion: '0.9.2',
      protocolVersion: 1,
      protocolCompatible: true,
      hostInfo: {
        hostname: 'ubuntu-prod',
        platform: 'linux',
        arch: 'x64',
      },
      workspaceRoots: ['/workspace', '/home/ubuntu'],
      insecurePublicHttp: false,
      switching: false,
      hydrateFromHost: vi.fn().mockResolvedValue(null),
      refreshServerStatus: vi.fn().mockResolvedValue(undefined),
      saveProfile: saveProfileSpy,
      deleteProfile: deleteProfileSpy,
      testConnection: testConnectionSpy,
      claimPairing: claimPairingSpy,
      requestSwitchProfile: requestSwitchSpy,
      requestOpenProfile: requestOpenSpy,
      stopLocalSidecar: stopLocalSpy,
    })
  })

  afterEach(() => {
    cleanup()
    if (typeof originalDesktopHost === 'undefined') {
      Reflect.deleteProperty(window, 'desktopHost')
    } else {
      window.desktopHost = originalDesktopHost
    }
    vi.restoreAllMocks()
  })

  it('offers no profile add, edit or delete entries from a remote window', async () => {
    // Saved profiles are host-level state on this machine, so a remote window
    // shows the environment it is connected to without managing the list.
    render(<ServerConnectionSettings />)

    expect(screen.getByTestId('server-connection-settings')).toBeInTheDocument()
    expect(screen.queryByTestId('server-profile-add-button')).not.toBeInTheDocument()
    expect(screen.queryByTestId('server-setup-guide-button')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /编辑|Edit/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /移除|Remove server/i })).not.toBeInTheDocument()
  })

  it('shows profile add, edit and delete entries in the local window', async () => {
    useServerConnectionStore.setState({ activeMode: 'local', activeProfileId: 'local' })
    render(<ServerConnectionSettings />)

    expect(screen.getByTestId('server-profile-add-button')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /编辑|Edit/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /移除|Remove server/i })).toBeInTheDocument()
  })

  it('displays active remote runtime metadata, workspace roots, and allows stopping local sidecar or switching back to local', async () => {
    render(<ServerConnectionSettings />)

    expect(screen.getByTestId('server-connection-settings')).toBeInTheDocument()
    expect(screen.getByText('/workspace')).toBeInTheDocument()
    expect(screen.getByText('/home/ubuntu')).toBeInTheDocument()

    const stopLocalBtn = screen.getByRole('button', { name: /停止本地服务|Stop Local Runtime/i })
    fireEvent.click(stopLocalBtn)
    await waitFor(() => expect(stopLocalSpy).toHaveBeenCalledTimes(1))

    const switchLocalBtn = screen.getByRole('button', { name: /切换回本地运行|Switch Back to Local/i })
    fireEvent.click(switchLocalBtn)
    await waitFor(() => expect(requestOpenSpy).toHaveBeenCalledWith('local'))
    // Switching back to local is the window adopting its own environment, not a
    // process-wide switch, so the settings page never calls the process-level action.
    expect(requestSwitchSpy).not.toHaveBeenCalled()
  })

  it('opens a remote environment through the window-level entry instead of switching the process', async () => {
    useServerConnectionStore.setState({ activeMode: 'local', activeProfileId: 'local' })
    render(<ServerConnectionSettings />)

    const connectBtn = screen.getByRole('button', { name: 'Connect' })
    fireEvent.click(connectBtn)

    await waitFor(() => expect(requestOpenSpy).toHaveBeenCalledWith('srv-ubuntu'))
    expect(requestSwitchSpy).not.toHaveBeenCalled()
  })

  it('opens the Add Remote Server modal with manual config collapsed by default, validates, warns on public HTTP, saves, and immediately switches', async () => {
    // Adding a profile is host-level state on this machine, so this window has
    // to be the local one for the entry to exist.
    useServerConnectionStore.setState({ activeMode: 'local', activeProfileId: 'local' })
    testConnectionSpy.mockResolvedValue({
      ok: true,
      latencyMs: 31,
      serverUrl: 'http://203.0.113.99:3456',
      serverVersion: '0.9.2',
      protocolVersion: 1,
      protocolCompatible: true,
      hostInfo: { hostname: 'box-2', platform: 'linux', arch: 'arm64' },
    })
    saveProfileSpy.mockResolvedValue({
      id: 'srv-2',
      name: 'Box 2',
      mode: 'remote',
      baseUrl: 'http://203.0.113.99:3456',
      defaultWorkDir: '/workspace',
      tokenSet: true,
      tokenPreview: 'cch_srv_...0000',
      lastConnectedAt: null,
      lastKnownHost: null,
      lastKnownOs: null,
      lastKnownVersion: null,
    })

    render(<ServerConnectionSettings />)

    fireEvent.click(screen.getByTestId('server-profile-add-button'))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()

    // Manual configuration starts collapsed for new profiles
    expect(screen.queryByTestId('server-manual-config-fields')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('server-manual-config-toggle'))
    expect(screen.getByTestId('server-manual-config-fields')).toBeInTheDocument()

    // Clear semantic validation error when saving empty manual form
    fireEvent.click(screen.getByRole('button', { name: /^保存$|^Save$/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/Please enter a profile name|请填写节点名称/i)

    const nameInput = screen.getByLabelText(/节点名称|Profile Name/i)
    const urlInput = screen.getByLabelText(/服务端地址|Server URL/i)
    const tokenInput = screen.getByLabelText(/管理员令牌|Administrator token/i)

    fireEvent.change(nameInput, { target: { value: 'Box 2' } })
    fireEvent.change(urlInput, { target: { value: 'http://203.0.113.99:3456' } })
    fireEvent.change(tokenInput, { target: { value: 'cch_srv_secret_token_0000' } })

    // Public cleartext HTTP warning appears with button jumping straight to Secure Public Access tab
    expect(await screen.findByTestId('server-draft-insecure-http-guide-btn')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('server-draft-insecure-http-guide-btn'))
    expect(await screen.findByTestId('server-guide-panel-secure-network')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('server-guide-ready-to-add-btn'))

    const modalTestButtons = screen.getAllByRole('button', { name: /测试连通性|Test Connection/i })
    fireEvent.click(modalTestButtons[modalTestButtons.length - 1]!)
    await waitFor(() => {
      expect(testConnectionSpy).toHaveBeenCalledWith({
        profileId: undefined,
        baseUrl: 'http://203.0.113.99:3456',
        token: 'cch_srv_secret_token_0000',
      })
    })
    expect(await screen.findByRole('status')).toBeInTheDocument()

    const saveBtn = screen.getByRole('button', { name: /^保存$|^Save$/i })
    fireEvent.click(saveBtn)

    await waitFor(() => {
      expect(saveProfileSpy).toHaveBeenCalledWith({
        name: 'Box 2',
        baseUrl: 'http://203.0.113.99:3456',
        token: 'cch_srv_secret_token_0000',
        defaultWorkDir: null,
      })
    })
    await waitFor(() => {
      expect(requestOpenSpy).toHaveBeenCalledWith('srv-2')
    })
  })

  it('supports one-click Quick Paste pairing via cchaha://connect?...#pair=... and switches immediately when checked', async () => {
    // Pairing saves a profile on this machine, so the entry only exists in the
    // local window.
    useServerConnectionStore.setState({ activeMode: 'local', activeProfileId: 'local' })
    claimPairingSpy.mockResolvedValue({
      ok: true,
      serverUrl: 'http://192.168.1.50:3456',
      token: 'cch_srv_paired_token_1234',
      hostInfo: { hostname: 'mac-mini-host', platform: 'darwin', arch: 'arm64' },
    })
    saveProfileSpy.mockResolvedValue({
      id: 'srv-paired',
      name: 'Mac Mini',
      mode: 'remote',
      baseUrl: 'http://192.168.1.50:3456',
      defaultWorkDir: '/workspace',
      tokenSet: true,
      tokenPreview: 'cch_srv_...1234',
      lastConnectedAt: null,
      lastKnownHost: 'mac-mini-host',
      lastKnownOs: 'darwin/arm64',
      lastKnownVersion: '0.9.2',
    })

    render(<ServerConnectionSettings />)
    fireEvent.click(screen.getByTestId('server-profile-add-button'))

    const quickInput = await screen.findByTestId('server-quick-paste-input')
    fireEvent.change(quickInput, {
      target: { value: 'cchaha://connect?url=http%3A%2F%2F192.168.1.50%3A3456&name=Mac+Mini&workdir=%2Fworkspace#pair=ABCD-EFGH' },
    })
    fireEvent.click(screen.getByTestId('server-quick-paste-apply-btn'))

    await waitFor(() => {
      expect(claimPairingSpy).toHaveBeenCalledWith({
        baseUrl: 'http://192.168.1.50:3456',
        code: 'ABCD-EFGH',
      })
    })
    await waitFor(() => {
      expect(saveProfileSpy).toHaveBeenCalledWith({
        name: 'Mac Mini',
        baseUrl: 'http://192.168.1.50:3456',
        token: 'cch_srv_paired_token_1234',
        defaultWorkDir: '/workspace',
      })
    })
    await waitFor(() => {
      expect(requestOpenSpy).toHaveBeenCalledWith('srv-paired')
    })
  })

  it('shows empty-state onboarding guide when no remote servers exist and transitions from guide modal to Add modal', async () => {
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

    render(<ServerConnectionSettings />)

    expect(screen.getByTestId('server-profiles-empty-guide')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('server-empty-guide-button'))
    expect(await screen.findByTestId('server-setup-guide-modal')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('server-guide-ready-to-add-btn'))
    expect(await screen.findByTestId('server-quick-paste-input')).toBeInTheDocument()
  })

  it('auto-opens RemoteSyncWizardModal when a newly paired remote server has no configured providers', async () => {
    const scanSpy = vi.fn().mockResolvedValue({
      providers: [],
      skills: [],
      mcpServers: [],
      portableSettings: {},
      localOAuth: { claude: false, openai: false, grok: false, deepseek: false },
    })
    window.desktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
      localSync: {
        scan: scanSpy,
        readProviders: vi.fn().mockResolvedValue([]),
        readSkillBundle: vi.fn(),
        startOAuthRelay: vi.fn(),
        waitOAuthRelay: vi.fn(),
        cancelOAuthRelay: vi.fn(),
      },
    } as DesktopHost

    vi.spyOn(api, 'get').mockResolvedValue({ providers: [] })
    claimPairingSpy.mockResolvedValue({
      ok: true,
      serverUrl: 'https://new-box.example.com',
      token: 'cch_srv_paired_token_9999',
      hostInfo: { hostname: 'new-box', platform: 'linux', arch: 'x64' },
    })
    saveProfileSpy.mockResolvedValue({
      id: 'srv-new',
      name: 'New Box',
      mode: 'remote',
      baseUrl: 'https://new-box.example.com',
      defaultWorkDir: '/workspace',
      tokenSet: true,
      tokenPreview: 'cch_srv_...9999',
      lastConnectedAt: null,
      lastKnownHost: 'new-box',
      lastKnownOs: 'linux/x64',
      lastKnownVersion: '0.9.2',
    })
    requestOpenSpy.mockImplementation(async (profileId: string) => {
      useServerConnectionStore.setState({
        activeProfileId: profileId,
        activeMode: 'remote',
        connectionStatus: 'online',
      })
      return true
    })

    useServerConnectionStore.setState({
      activeProfileId: 'local',
      activeMode: 'local',
      connectionStatus: 'online',
    })

    render(<ServerConnectionSettings />)
    fireEvent.click(screen.getByTestId('server-profile-add-button'))

    const quickInput = await screen.findByTestId('server-quick-paste-input')
    fireEvent.change(quickInput, {
      target: { value: 'cchaha://connect?url=https%3A%2F%2Fnew-box.example.com#pair=ABCD-EFGH' },
    })
    fireEvent.click(screen.getByTestId('server-quick-paste-apply-btn'))

    await waitFor(() => expect(scanSpy).toHaveBeenCalledTimes(1))
    expect(await screen.findByText(/Sync Local Configuration to Remote Server|同步本机配置到远程服务器/i)).toBeInTheDocument()
  })

  it('renders Host Mode pairing card in local desktop mode and allows generating and revoking device tokens', async () => {
    const mockHost: DesktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
    }
    window.desktopHost = mockHost

    useServerConnectionStore.setState({
      activeProfileId: 'local',
      activeMode: 'local',
    })

    const getAuthTokensSpy = vi.spyOn(remoteSyncApi, 'getAuthTokens').mockResolvedValue({
      ok: true,
      envTokenConfigured: false,
      hostModeActive: true,
      tokens: [
        {
          id: 'tok-laptop-1',
          name: 'MacBook Air',
          tokenPreview: 'cch_srv_...abcd',
          createdAt: '2026-01-01T00:00:00.000Z',
          lastUsedAt: null,
        },
      ],
      pairing: { active: false },
      port: 3456,
      hostname: 'mac-mini-host',
      serverMode: 'local',
      addresses: [
        { address: '192.168.1.50', kind: 'lan', url: 'http://192.168.1.50:3456' },
      ],
    })
    const createPairSpy = vi.spyOn(remoteSyncApi, 'createPairingCode').mockResolvedValue({
      ok: true,
      code: 'ZXCV-1234-QWER-5678',
      expiresAt: '2026-01-01T00:05:00.000Z',
      ttlSeconds: 300,
      port: 3456,
      hostname: 'mac-mini-host',
      serverMode: 'local',
      addresses: [{ address: '192.168.1.50', kind: 'lan', url: 'http://192.168.1.50:3456' }],
      connectUri: 'cchaha://connect?url=http%3A%2F%2F192.168.1.50%3A3456#pair=ZXCV-1234-QWER-5678',
      connectUrls: [
        {
          address: '192.168.1.50',
          kind: 'lan',
          url: 'http://192.168.1.50:3456',
          connectUri: 'cchaha://connect?url=http%3A%2F%2F192.168.1.50%3A3456#pair=ZXCV-1234-QWER-5678',
        },
      ],
    })
    const revokeSpy = vi.spyOn(remoteSyncApi, 'revokeAuthToken').mockResolvedValue({ ok: true })

    render(<ServerConnectionSettings />)

    expect(await screen.findByText('MacBook Air')).toBeInTheDocument()
    expect(getAuthTokensSpy).toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('host-mode-generate-pair-btn'))
    await waitFor(() => expect(createPairSpy).toHaveBeenCalledTimes(1))

    fireEvent.click(screen.getByLabelText(/Revoke device token/i))
    await waitFor(() => expect(revokeSpy).toHaveBeenCalledWith('tok-laptop-1'))
  })
})
