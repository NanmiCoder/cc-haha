import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settingsApi } from '@/api/settings'
import { useOpenTargetStore } from '@/stores/openTargetStore'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { GeneralSettings } from './GeneralSettings'

/**
 * Theme DIY is an auxiliary window fixed to the local connection. A remote
 * window hides its entry and the custom-theme gallery, because every card in
 * that gallery talks to the local host.
 */
describe('General settings remote theme gating', () => {
  beforeEach(() => {
    useSettingsStore.setState({
      locale: 'en',
      fetchOutputStyles: async () => {},
      fetchAppMode: async () => {},
    })
    useOpenTargetStore.setState({ ensureTargets: async () => {} })
    useServerConnectionStore.setState({ activeMode: 'local' })
    vi.spyOn(settingsApi, 'updateUser').mockResolvedValue({ ok: true })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    useSettingsStore.setState(useSettingsStore.getInitialState(), true)
    useOpenTargetStore.setState(useOpenTargetStore.getInitialState(), true)
    useServerConnectionStore.setState({ activeMode: 'local' })
  })

  it('hides the theme DIY entry and gallery in a remote window and explains why', () => {
    useServerConnectionStore.setState({ activeMode: 'remote' })

    render(<GeneralSettings />)

    expect(screen.queryByTestId('open-theme-diy-button')).not.toBeInTheDocument()
    expect(screen.queryByTestId('builtin-claude-skins-grid')).not.toBeInTheDocument()
    expect(screen.getByTestId('theme-diy-remote-notice')).toHaveTextContent(
      /custom theme gallery is unavailable in a remote window/i,
    )
  })

  it('keeps the theme DIY entry and gallery in a local window', () => {
    render(<GeneralSettings />)

    expect(screen.getByTestId('open-theme-diy-button')).toBeInTheDocument()
    expect(screen.queryByTestId('theme-diy-remote-notice')).not.toBeInTheDocument()
    expect(screen.getAllByTestId('builtin-claude-skins-grid').length).toBeGreaterThan(0)
  })
})
