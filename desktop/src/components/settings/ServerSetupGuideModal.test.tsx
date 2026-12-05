import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ServerSetupGuideModal } from './ServerSetupGuideModal'
import { browserHost } from '@/lib/desktopHost/browserHost'
import type { DesktopHost } from '@/lib/desktopHost/types'
import { useSettingsStore } from '@/stores/settingsStore'

describe('ServerSetupGuideModal', () => {
  const originalDesktopHost = window.desktopHost
  const shellOpenSpy = vi.fn()

  beforeEach(() => {
    useSettingsStore.setState({ locale: 'zh' })
    shellOpenSpy.mockReset().mockResolvedValue(undefined)
    const mockHost: DesktopHost = {
      ...browserHost,
      shell: {
        ...browserHost.shell,
        open: shellOpenSpy,
      },
    }
    window.desktopHost = mockHost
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

  it('switches between the 3 scenario tabs, toggles Docker vs install script, and opens localized docs anchors', () => {
    const onClose = vi.fn()
    const onReadyToAdd = vi.fn()

    render(
      <ServerSetupGuideModal
        open
        onClose={onClose}
        onReadyToAdd={onReadyToAdd}
      />,
    )

    // Default tab: Mac mini / another computer
    expect(screen.getByTestId('server-guide-panel-mac-mini')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('server-guide-link-mac-mini'))
    expect(shellOpenSpy).toHaveBeenCalledWith('https://cchaha.ai/server/mac-mini')

    // Switch to Cloud VPS tab -> Docker commands + firewall link
    fireEvent.click(screen.getByRole('tab', { name: /腾讯云|Cloud VPS/i }))
    expect(screen.getByTestId('server-guide-panel-cloud-vps')).toBeInTheDocument()
    expect(screen.getByTestId('server-guide-cmd-docker')).toHaveTextContent('docker compose -f deploy/server/docker-compose.yml up -d')
    expect(screen.getByTestId('server-guide-cmd-docker-tunnel')).toHaveTextContent('--profile tunnel')

    // Toggle to One-Line Script -> shows --cn mirror command
    fireEvent.click(screen.getByRole('tab', { name: /一键安装脚本|One-Line Script/i }))
    expect(screen.getByTestId('server-guide-cmd-script-cn')).toHaveTextContent('--cn')
    expect(screen.getByTestId('server-guide-cmd-pair')).toHaveTextContent('claude-haha server pair')

    fireEvent.click(screen.getByTestId('server-guide-link-firewall'))
    expect(shellOpenSpy).toHaveBeenCalledWith('https://cchaha.ai/server/cloud-vps#firewall')

    // Switch to Secure Public Access tab and verify all 3 encrypted options link to anchors
    fireEvent.click(screen.getByRole('tab', { name: /公网安全访问|Secure Public Access/i }))
    expect(screen.getByTestId('server-guide-panel-secure-network')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('server-guide-link-cf'))
    expect(shellOpenSpy).toHaveBeenCalledWith('https://cchaha.ai/server/network-https#cloudflare-tunnel')
    fireEvent.click(screen.getByTestId('server-guide-link-tailscale'))
    expect(shellOpenSpy).toHaveBeenCalledWith('https://cchaha.ai/server/network-https#tailscale')
    fireEvent.click(screen.getByTestId('server-guide-link-https-proxy'))
    expect(shellOpenSpy).toHaveBeenCalledWith('https://cchaha.ai/server/network-https#https-proxy')

    // Footer full docs + primary action
    fireEvent.click(screen.getByTestId('server-guide-open-full-docs'))
    expect(shellOpenSpy).toHaveBeenCalledWith('https://cchaha.ai/server')

    fireEvent.click(screen.getByTestId('server-guide-ready-to-add-btn'))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onReadyToAdd).toHaveBeenCalledTimes(1)
  })

  it('respects initialTab and routes English docs under /en', () => {
    useSettingsStore.setState({ locale: 'en' })
    render(
      <ServerSetupGuideModal
        open
        initialTab="secure-network"
        onClose={vi.fn()}
      />,
    )

    expect(screen.getByTestId('server-guide-panel-secure-network')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('server-guide-open-full-docs'))
    expect(shellOpenSpy).toHaveBeenCalledWith('https://cchaha.ai/en/server')
  })
})
