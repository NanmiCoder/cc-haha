import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import { computerUseApi } from '@/api/computerUse'
import { providersApi } from '@/api/providers'
import {
  ANTIGRAVITY_ACP_LOGIN_COMMAND,
  ANTIGRAVITY_ACP_PROVIDER_ID,
  ANTIGRAVITY_ACP_UPDATE_COMMAND,
} from '@/constants/antigravityAcp'
import { ANTIGRAVITY_ENABLED_STORAGE_KEY } from '@/lib/antigravityPreferences'
import { getDesktopHost } from '@/lib/desktopHost'
import { useProviderStore } from '@/stores/providerStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUIStore } from '@/stores/uiStore'
import type { AntigravityStatus } from '@/types/provider'
import type { PermissionMode } from '@/types/settings'
import { AntigravityProviderCard } from './AntigravityProviderCard'

function makeStatus(overrides: Partial<AntigravityStatus> = {}): AntigravityStatus {
  return {
    id: ANTIGRAVITY_ACP_PROVIDER_ID,
    kind: 'acp',
    status: 'ready',
    models: [
      { id: 'gemini-3.8-pro', name: 'Gemini 3.8 Pro', supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'], defaultReasoningEffort: 'high' },
      { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', supportedReasoningEfforts: ['low', 'medium', 'high'], defaultReasoningEffort: 'medium' },
    ],
    currentModelId: 'gemini-3.8-pro',
    currentEffortLevel: 'high',
    version: '1.5.17',
    tier: { id: 'pro', name: 'Google AI Pro' },
    ...overrides,
  }
}

describe('AntigravityProviderCard', () => {
  beforeEach(() => {
    window.localStorage.clear()
    useSettingsStore.setState(useSettingsStore.getInitialState(), true)
    useSettingsStore.setState({
      locale: 'en',
      permissionMode: 'default',
      setPermissionMode: vi.fn().mockImplementation(async (permissionMode: PermissionMode) => {
        useSettingsStore.setState({ permissionMode })
      }),
    })
    useProviderStore.setState(useProviderStore.getInitialState(), true)
    useUIStore.setState(useUIStore.getInitialState(), true)
    vi.spyOn(computerUseApi, 'getAuthorizedApps').mockResolvedValue({
      enabled: true,
      consentAcceptedAt: '2026-11-26T00:00:00.000Z',
    } as never)
    vi.spyOn(providersApi, 'checkAntigravityUpdate').mockResolvedValue({
      updateCheck: {
        status: 'up_to_date',
        currentVersion: '1.5.17',
        latestVersion: '1.5.17',
        checkedAt: '2026-11-28T00:00:00.000Z',
        changelogUrl: 'https://antigravity.google/docs/changelog',
      },
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    useSettingsStore.setState(useSettingsStore.getInitialState(), true)
    window.localStorage.clear()
  })

  it('renders nothing when the server does not advertise antigravity status', () => {
    useProviderStore.setState({ antigravity: undefined })
    const { container } = render(<AntigravityProviderCard />)
    expect(container.firstChild).toBeNull()
  })

  it('shows ready status, version, tier, refresh action, enable switch, and Computer Use bridge status', async () => {
    const discover = vi.fn(async () => makeStatus())
    useProviderStore.setState({
      antigravity: makeStatus(),
      antigravityEnabled: true,
      discoverAntigravity: discover,
    })

    render(<AntigravityProviderCard />)

    expect(screen.getByText('Local agent runtimes')).toBeInTheDocument()
    expect(screen.getByText('Antigravity')).toBeInTheDocument()
    expect(screen.getByText('Ready')).toBeInTheDocument()
    const versionBadge = screen.getByText('1.5.17')
    expect(versionBadge).toBeInTheDocument()
    expect(versionBadge).toHaveClass('font-mono', 'tabular-nums', 'rounded-[var(--radius-sm)]')
    expect(screen.getByText('Google AI Pro')).toBeInTheDocument()
    expect(screen.getByText('Connected · 2 models available.')).toBeInTheDocument()

    await waitFor(() => {
      expect(screen.getByText('Enabled')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }))
    await waitFor(() => {
      expect(discover).toHaveBeenCalledTimes(1)
      expect(discover).toHaveBeenCalledWith({ force: true })
    })

    const enableSwitch = screen.getByRole('switch', { name: 'Show Antigravity in new sessions' })
    expect(enableSwitch).toBeChecked()
    fireEvent.click(enableSwitch)
    expect(useProviderStore.getState().antigravityEnabled).toBe(false)
    expect(window.localStorage.getItem(ANTIGRAVITY_ENABLED_STORAGE_KEY)).toBe('0')

    fireEvent.click(screen.getByRole('button', { name: 'Computer Use settings' }))
    expect(useUIStore.getState().activeSettingsTab).toBe('computerUse')
  })

  it('shows agy acp --login instructions when authentication is required', async () => {
    useProviderStore.setState({
      antigravity: makeStatus({ status: 'login_required', models: [] }),
    })

    render(<AntigravityProviderCard />)

    expect(screen.getByText('Sign in required')).toBeInTheDocument()
    expect(screen.getByText(ANTIGRAVITY_ACP_LOGIN_COMMAND)).toBeInTheDocument()
    await waitFor(() => {
      expect(screen.getByText('Enabled')).toBeInTheDocument()
    })
  })

  it('disables the enable switch when agy is not installed', async () => {
    useProviderStore.setState({
      antigravity: makeStatus({ status: 'not_installed', models: [], version: undefined, tier: undefined }),
      antigravityEnabled: true,
    })

    render(<AntigravityProviderCard />)

    expect(screen.getByText('Not installed')).toBeInTheDocument()
    const enableSwitch = screen.getByRole('switch', { name: 'Show Antigravity in new sessions' })
    expect(enableSwitch).toBeDisabled()
    expect(enableSwitch).not.toBeChecked()
    await waitFor(() => {
      expect(screen.getByText('Enabled')).toBeInTheDocument()
    })
  })

  it('displays the universal default permission and syncs Auto and Turbo (bypassPermissions) updates to settingsStore', async () => {
    useProviderStore.setState({
      antigravity: makeStatus(),
      antigravityEnabled: true,
    })
    useSettingsStore.setState({ permissionMode: 'acceptEdits' })

    render(<AntigravityProviderCard />)

    const row = screen.getByTestId('antigravity-default-permission-row')
    expect(within(row).getByText('Default permission for new sessions')).toBeInTheDocument()
    const trigger = within(row).getByRole('button', { name: 'Auto accept' })

    // Selecting Auto skips the Claude-only Auto opt-in dialog and updates the universal default directly.
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /^Auto\b/ }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(useSettingsStore.getState().setPermissionMode).toHaveBeenCalledWith('auto')
    expect(useSettingsStore.getState().permissionMode).toBe('auto')

    // Selecting Turbo (bypassPermissions) requires confirmation and syncs back to settingsStore.
    fireEvent.click(within(row).getByRole('button', { name: 'Auto mode' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Turbo/ }))
    const dialog = screen.getByRole('dialog', { name: 'Enable bypass permissions?' })
    expect(within(dialog).getByText('Each new session workspace')).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Enable bypass' }))
    await waitFor(() => {
      expect(useSettingsStore.getState().setPermissionMode).toHaveBeenCalledWith('bypassPermissions')
      expect(useSettingsStore.getState().permissionMode).toBe('bypassPermissions')
    })
    expect(within(row).getByRole('button', { name: 'Turbo' })).toBeInTheDocument()
  })

  it('clears a transient refresh error once fresh antigravity status arrives in the store', async () => {
    const discover = vi.fn().mockRejectedValueOnce(new Error('Internal server error'))
    useProviderStore.setState({
      antigravity: makeStatus(),
      antigravityEnabled: true,
      discoverAntigravity: discover,
    })

    render(<AntigravityProviderCard />)

    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }))
    await waitFor(() => {
      expect(screen.getByText('Unavailable')).toBeInTheDocument()
    })

    act(() => {
      useProviderStore.setState({ antigravity: makeStatus({ version: '1.5.19' }) })
    })
    await waitFor(() => {
      expect(screen.getByText('Ready')).toBeInTheDocument()
      expect(screen.getByText('1.5.19')).toBeInTheDocument()
    })
  })

  it('probes for CLI updates on mount and runs one-click update in desktop mode', async () => {
    vi.spyOn(providersApi, 'checkAntigravityUpdate').mockResolvedValue({
      updateCheck: {
        status: 'update_available',
        currentVersion: '1.5.19',
        latestVersion: '1.5.20',
        checkedAt: '2026-11-28T00:00:00.000Z',
        changelogUrl: 'https://antigravity.google/docs/changelog',
      },
    })
    const updateSpy = vi.spyOn(providersApi, 'updateAntigravityCli').mockResolvedValue({
      ok: true,
      previousVersion: '1.5.19',
      currentVersion: '1.5.20',
      antigravity: makeStatus({ version: '1.5.20' }),
    })

    useProviderStore.setState({
      antigravity: makeStatus({ version: '1.5.19' }),
      antigravityEnabled: true,
    })

    render(<AntigravityProviderCard />)

    expect(await screen.findByTestId('antigravity-update-badge')).toHaveTextContent('→ 1.5.20')
    expect(screen.getByTestId('antigravity-update-banner')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Update CLI' }))
    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledTimes(1)
    })
    expect(await screen.findByTestId('antigravity-update-success')).toHaveTextContent('1.5.20')
    expect(screen.queryByTestId('antigravity-update-banner')).not.toBeInTheDocument()
  })

  it('shows copyable agy update command and hides desktop-only auth actions in browser mode', async () => {
    vi.spyOn(providersApi, 'checkAntigravityUpdate').mockResolvedValue({
      updateCheck: {
        status: 'update_available',
        currentVersion: '1.5.19',
        latestVersion: '1.5.20',
        checkedAt: '2026-11-28T00:00:00.000Z',
        changelogUrl: 'https://antigravity.google/docs/changelog',
      },
    })
    useProviderStore.setState({
      antigravity: makeStatus({ status: 'login_required', models: [], version: '1.5.19' }),
    })

    const { unmount } = render(<AntigravityProviderCard browserMode={true} />)
    const banner = await screen.findByTestId('antigravity-update-banner')
    expect(within(banner).queryByRole('button', { name: 'Update CLI' })).not.toBeInTheDocument()
    expect(within(banner).getByText(ANTIGRAVITY_ACP_UPDATE_COMMAND)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument()
    expect(screen.getByText(ANTIGRAVITY_ACP_LOGIN_COMMAND)).toBeInTheDocument()
    unmount()

    vi.spyOn(providersApi, 'updateAntigravityCli').mockResolvedValue({
      ok: false,
      previousVersion: '1.5.19',
      currentVersion: '1.5.19',
      antigravity: makeStatus({ version: '1.5.19' }),
      error: 'Download blocked by proxy',
    })
    render(<AntigravityProviderCard />)
    await screen.findByTestId('antigravity-update-banner')
    fireEvent.click(screen.getByRole('button', { name: 'Update CLI' }))
    const errBox = await screen.findByTestId('antigravity-update-error')
    expect(within(errBox).getByText('Download blocked by proxy')).toBeInTheDocument()
    expect(within(errBox).getByText(ANTIGRAVITY_ACP_UPDATE_COMMAND)).toBeInTheDocument()
  })

  it('suppresses stale update banner when installed version already matches latest and clears local failed state on update', async () => {
    const discover = vi.fn().mockRejectedValueOnce(new Error('temporary error'))
    vi.spyOn(providersApi, 'checkAntigravityUpdate').mockResolvedValue({
      updateCheck: {
        status: 'update_available',
        currentVersion: '1.5.19',
        latestVersion: '1.5.20',
        checkedAt: '2026-11-28T00:00:00.000Z',
        changelogUrl: 'https://antigravity.google/docs/changelog',
      },
    })
    vi.spyOn(providersApi, 'updateAntigravityCli').mockResolvedValue({
      ok: true,
      previousVersion: '1.5.19',
      currentVersion: '1.5.20',
      antigravity: makeStatus({ status: 'ready', version: '1.5.20' }),
    })

    useProviderStore.setState({
      antigravity: makeStatus({ version: '1.5.20' }),
      discoverAntigravity: discover,
    })

    const { unmount } = render(<AntigravityProviderCard />)
    await waitFor(() => {
      expect(screen.getByText('Enabled')).toBeInTheDocument()
    })
    // Even if updateCheck reports 1.5.20 available, installed version is already 1.5.20 so no banner renders
    expect(screen.queryByTestId('antigravity-update-banner')).not.toBeInTheDocument()
    unmount()

    useProviderStore.setState({
      antigravity: makeStatus({ version: '1.5.19' }),
      discoverAntigravity: discover,
    })
    render(<AntigravityProviderCard />)
    await screen.findByTestId('antigravity-update-banner')

    // Trigger refresh failure -> status flips to error
    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }))
    expect(await screen.findByText('Unavailable')).toBeInTheDocument()

    // Successful CLI update resets local failed state back to ready
    fireEvent.click(screen.getByRole('button', { name: 'Update CLI' }))
    expect(await screen.findByTestId('antigravity-update-success')).toBeInTheDocument()
    expect(screen.getByText('Ready')).toBeInTheDocument()
    expect(screen.queryByText('Unavailable')).not.toBeInTheDocument()
  })

  it('wires invalid-code error to Input aria-invalid and aria-describedby and lets user retry in place', async () => {
    vi.spyOn(getDesktopHost().shell, 'open').mockResolvedValue(undefined)
    vi.spyOn(providersApi, 'startAntigravityLogin').mockResolvedValue({
      flowId: 'flow-invalid-1',
      authorizationUrl: 'https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=s3',
      expiresAt: '2026-11-28T01:00:00.000Z',
    })
    vi.spyOn(providersApi, 'completeAntigravityLogin').mockRejectedValueOnce(
      new ApiError(400, { error: 'ANTIGRAVITY_LOGIN_INVALID_CODE', message: 'Invalid authorization code.' }),
    )

    useProviderStore.setState({
      antigravity: makeStatus({ status: 'login_required', models: [], version: '1.5.20' }),
    })

    render(<AntigravityProviderCard />)
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))

    const input = await screen.findByLabelText('2. Paste the authorization code or callback URL')
    fireEvent.change(input, { target: { value: 'wrong-code' } })
    fireEvent.click(screen.getByRole('button', { name: 'Complete sign-in' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Invalid authorization code.')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAttribute('aria-describedby', alert.id)
  })

  it('supports in-app Google sign-in modal and sign-out from the card', async () => {
    const shellOpenSpy = vi.spyOn(getDesktopHost().shell, 'open').mockResolvedValue(undefined)
    const startLoginSpy = vi.spyOn(providersApi, 'startAntigravityLogin').mockResolvedValue({
      flowId: 'flow-abc',
      authorizationUrl: 'https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=s1',
      expiresAt: '2026-11-28T01:00:00.000Z',
    })
    const completeLoginSpy = vi.spyOn(providersApi, 'completeAntigravityLogin').mockResolvedValue({
      antigravity: makeStatus({ status: 'ready', version: '1.5.20' }),
    })
    const logoutSpy = vi.spyOn(providersApi, 'logoutAntigravity').mockResolvedValue({
      antigravity: makeStatus({ status: 'login_required', models: [], version: '1.5.20' }),
    })

    useProviderStore.setState({
      antigravity: makeStatus({ status: 'login_required', models: [], version: '1.5.20' }),
    })

    render(<AntigravityProviderCard />)
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))

    await waitFor(() => {
      expect(startLoginSpy).toHaveBeenCalledTimes(1)
      expect(shellOpenSpy).toHaveBeenCalledWith(
        'https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=s1',
      )
    })

    const input = await screen.findByLabelText('2. Paste the authorization code or callback URL')
    fireEvent.change(input, { target: { value: '4/0TestAuthCode' } })
    fireEvent.click(screen.getByRole('button', { name: 'Complete sign-in' }))

    await waitFor(() => {
      expect(completeLoginSpy).toHaveBeenCalledWith('flow-abc', '4/0TestAuthCode')
      expect(useProviderStore.getState().antigravity?.status).toBe('ready')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => {
      expect(logoutSpy).toHaveBeenCalledTimes(1)
      expect(useProviderStore.getState().antigravity?.status).toBe('login_required')
    })
  })

  it('cancels the active login flow when the login modal is dismissed', async () => {
    vi.spyOn(getDesktopHost().shell, 'open').mockResolvedValue(undefined)
    vi.spyOn(providersApi, 'startAntigravityLogin').mockResolvedValue({
      flowId: 'flow-cancel-1',
      authorizationUrl: 'https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=s2',
      expiresAt: '2026-11-28T01:00:00.000Z',
    })
    const cancelSpy = vi.spyOn(providersApi, 'cancelAntigravityLogin').mockResolvedValue({ ok: true })

    useProviderStore.setState({
      antigravity: makeStatus({ status: 'login_required', models: [], version: '1.5.20' }),
    })

    render(<AntigravityProviderCard />)
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    await screen.findByLabelText('2. Paste the authorization code or callback URL')

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => {
      expect(cancelSpy).toHaveBeenCalledWith('flow-cancel-1')
    })
  })

  it('displays the signed-in Antigravity account badge with email, ADC, and fingerprint fallbacks', async () => {
    useProviderStore.setState({
      antigravity: makeStatus({
        account: { email: 'alice@example.com', authMethod: 'consumer', fingerprint: '1234abcd' },
      }),
      antigravityEnabled: true,
    })

    const { rerender } = render(<AntigravityProviderCard />)
    const emailBadge = screen.getByTestId('antigravity-account-badge')
    expect(emailBadge).toHaveTextContent('alice@example.com')
    expect(emailBadge).toHaveAttribute('title', 'Current Antigravity account: alice@example.com')
    await waitFor(() => {
      expect(screen.getByText('Enabled')).toBeInTheDocument()
    })

    act(() => {
      useProviderStore.setState({
        antigravity: makeStatus({
          account: { authMethod: 'adc', fingerprint: 'deadbeef' },
        }),
      })
    })
    rerender(<AntigravityProviderCard />)
    expect(screen.getByTestId('antigravity-account-badge')).toHaveTextContent('ADC')

    act(() => {
      useProviderStore.setState({
        antigravity: makeStatus({
          account: { fingerprint: '9876fedc' },
        }),
      })
    })
    rerender(<AntigravityProviderCard />)
    expect(screen.getByTestId('antigravity-account-badge')).toHaveTextContent('#9876fedc')

    act(() => {
      useProviderStore.setState({
        antigravity: makeStatus({
          status: 'login_required',
          models: [],
          account: { email: 'alice@example.com' },
        }),
      })
    })
    rerender(<AntigravityProviderCard />)
    expect(screen.queryByTestId('antigravity-account-badge')).not.toBeInTheDocument()
  })
})
