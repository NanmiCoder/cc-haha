import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ServerHostModeSection } from './ServerHostModeSection'
import { remoteSyncApi } from '@/api/remoteSync'
import { browserHost } from '@/lib/desktopHost/browserHost'
import type { DesktopHost } from '@/lib/desktopHost/types'
import { useSettingsStore } from '@/stores/settingsStore'

describe('ServerHostModeSection', () => {
  const originalDesktopHost = window.desktopHost

  beforeEach(() => {
    useSettingsStore.setState({ locale: 'en' })
    window.desktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
    }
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

  it('passes custom public URL to createPairingCode, matches selected addresses by URL without rendering a QR code', async () => {
    let pairingActive = false
    vi.spyOn(remoteSyncApi, 'getAuthTokens').mockImplementation(async () => ({
      ok: true,
      envTokenConfigured: false,
      hostModeActive: true,
      tokens: [],
      pairing: pairingActive
        ? { active: true, expiresAt: '2026-01-01T00:05:00.000Z', remainingSeconds: 300 }
        : { active: false },
      port: 3456,
      hostname: 'mac-mini',
      serverMode: 'local',
      addresses: [
        { address: '192.168.1.50', kind: 'lan', url: 'http://192.168.1.50:3456' },
        { address: '100.80.1.2', kind: 'tailscale', url: 'http://100.80.1.2:3456' },
      ],
    }))
    const createPairSpy = vi.spyOn(remoteSyncApi, 'createPairingCode').mockImplementation(async () => {
      pairingActive = true
      return {
        ok: true,
        code: 'ABCD-1234-EFGH-5678',
        expiresAt: '2026-01-01T00:05:00.000Z',
        ttlSeconds: 300,
        port: 3456,
        hostname: 'mac-mini',
        serverMode: 'local',
        addresses: [
          { address: '192.168.1.50', kind: 'lan', url: 'http://192.168.1.50:3456' },
          { address: '100.80.1.2', kind: 'tailscale', url: 'http://100.80.1.2:3456' },
        ],
        connectUri: 'cchaha://connect?url=https%3A%2F%2Fmac.example.com#pair=ABCD-1234-EFGH-5678',
        connectUrls: [
          {
            address: '100.80.1.2',
            kind: 'tailscale',
            url: 'http://100.80.1.2:3456',
            connectUri: 'cchaha://connect?url=http%3A%2F%2F100.80.1.2%3A3456#pair=ABCD-1234-EFGH-5678',
          },
          {
            address: '192.168.1.50',
            kind: 'lan',
            url: 'http://192.168.1.50:3456',
            connectUri: 'cchaha://connect?url=http%3A%2F%2F192.168.1.50%3A3456#pair=ABCD-1234-EFGH-5678',
          },
        ],
      }
    })

    render(<ServerHostModeSection />)

    // Host tunnel slot stays hidden when desktopHost.hostTunnel is unavailable
    expect(screen.queryByTestId('host-mode-tunnel-section')).not.toBeInTheDocument()

    // Rejects invalid custom URL
    const customInput = screen.getByTestId('host-mode-custom-url-input')
    fireEvent.change(customInput, { target: { value: 'not-a-url' } })
    fireEvent.click(screen.getByTestId('host-mode-generate-pair-btn'))
    expect(createPairSpy).not.toHaveBeenCalled()
    expect(await screen.findByRole('alert')).toBeInTheDocument()

    // Valid custom URL is forwarded cleanly
    fireEvent.change(customInput, { target: { value: 'https://mac.example.com/' } })
    fireEvent.click(screen.getByTestId('host-mode-generate-pair-btn'))

    await waitFor(() => {
      expect(createPairSpy).toHaveBeenCalledWith({ baseUrl: 'https://mac.example.com' })
    })

    // Shows connect URI without misleading desktop QR code
    expect(await screen.findByTestId('host-mode-connect-uri')).toHaveTextContent(
      'cchaha://connect?url=https%3A%2F%2Fmac.example.com#pair=ABCD-1234-EFGH-5678',
    )
    expect(screen.queryByRole('img')).not.toBeInTheDocument()

    // Clicking Tailscale pill selects the exact matching URL regardless of index ordering
    fireEvent.click(screen.getByRole('button', { name: /http:\/\/100\.80\.1\.2:3456/i }))
    expect(screen.getByTestId('host-mode-connect-uri')).toHaveTextContent(
      'cchaha://connect?url=http%3A%2F%2F100.80.1.2%3A3456#pair=ABCD-1234-EFGH-5678',
    )
  })

  it('renders optional hostTunnel controls when desktopHost.hostTunnel is present and generates pairing with tunnel URL', async () => {
    vi.spyOn(remoteSyncApi, 'getAuthTokens').mockResolvedValue({
      ok: true,
      envTokenConfigured: false,
      hostModeActive: false,
      tokens: [],
      pairing: { active: false },
      port: 3456,
      hostname: 'mac-mini',
      serverMode: 'local',
      addresses: [],
    })
    const createPairSpy = vi.spyOn(remoteSyncApi, 'createPairingCode').mockResolvedValue({
      ok: true,
      code: 'TUNN-1111-2222-3333',
      expiresAt: '2026-01-01T00:05:00.000Z',
      ttlSeconds: 300,
      port: 3456,
      hostname: 'mac-mini',
      serverMode: 'local',
      addresses: [],
      connectUri: 'cchaha://connect?url=https%3A%2F%2Fdemo.trycloudflare.com#pair=TUNN-1111-2222-3333',
      connectUrls: [],
    })

    const getStatus = vi.fn().mockResolvedValue({
      running: false,
      mode: 'quick' as const,
      publicUrl: null,
      keepAwake: false,
    })
    const start = vi.fn().mockResolvedValue({
      running: true,
      mode: 'quick' as const,
      publicUrl: 'https://demo.trycloudflare.com',
      keepAwake: true,
    })
    const stop = vi.fn().mockResolvedValue({
      running: false,
      mode: 'quick' as const,
      publicUrl: null,
      keepAwake: false,
    })
    const setKeepAwake = vi.fn().mockResolvedValue({
      running: true,
      mode: 'quick' as const,
      publicUrl: 'https://demo.trycloudflare.com',
      keepAwake: false,
    })

    window.desktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
      hostTunnel: {
        getStatus,
        start,
        stop,
        setKeepAwake,
      },
    } as DesktopHost & { hostTunnel: unknown }

    render(<ServerHostModeSection />)

    expect(await screen.findByTestId('host-mode-tunnel-section')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('host-mode-tunnel-start-btn'))

    await waitFor(() => expect(start).toHaveBeenCalledWith({ mode: 'quick', keepAwake: false }))
    expect(await screen.findByTestId('host-mode-tunnel-url')).toHaveTextContent('https://demo.trycloudflare.com')

    fireEvent.click(screen.getByTestId('host-mode-tunnel-use-url-btn'))
    await waitFor(() => {
      expect(createPairSpy).toHaveBeenCalledWith({ baseUrl: 'https://demo.trycloudflare.com' })
    })

    const keepAwakeToggle = screen.getByRole('switch')
    fireEvent.click(keepAwakeToggle)
    await waitFor(() => expect(setKeepAwake).toHaveBeenCalledWith(false))

    fireEvent.click(screen.getByTestId('host-mode-tunnel-stop-btn'))
    await waitFor(() => expect(stop).toHaveBeenCalledTimes(1))
  })
})
