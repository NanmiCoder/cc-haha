import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ServerConnectionSettings } from './ServerConnectionSettings'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'

describe('ServerConnectionSettings', () => {
  const saveProfileSpy = vi.fn()
  const deleteProfileSpy = vi.fn()
  const testConnectionSpy = vi.fn()
  const requestSwitchSpy = vi.fn()
  const stopLocalSpy = vi.fn()

  beforeEach(() => {
    saveProfileSpy.mockReset()
    deleteProfileSpy.mockReset()
    testConnectionSpy.mockReset()
    requestSwitchSpy.mockReset().mockResolvedValue(true)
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
      requestSwitchProfile: requestSwitchSpy,
      stopLocalSidecar: stopLocalSpy,
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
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
    await waitFor(() => expect(requestSwitchSpy).toHaveBeenCalledWith('local'))
  })

  it('opens the Add Remote Server modal, tests connection, warns on public cleartext HTTP, and saves profile', async () => {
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

    const nameInput = screen.getByLabelText(/节点名称|Profile Name/i)
    const urlInput = screen.getByLabelText(/服务端地址|Server URL/i)
    const tokenInput = screen.getByLabelText(/管理员令牌|Administrator token/i)

    fireEvent.change(nameInput, { target: { value: 'Box 2' } })
    fireEvent.change(urlInput, { target: { value: 'http://203.0.113.99:3456' } })
    fireEvent.change(tokenInput, { target: { value: 'cch_srv_secret_token_0000' } })

    // Public cleartext HTTP warning appears as role="alert"
    expect(await screen.findByRole('alert')).toBeInTheDocument()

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
  })
})
