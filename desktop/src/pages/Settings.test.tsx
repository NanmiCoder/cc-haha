import { cleanup, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { DesktopSettings as Settings } from './Settings'
import { useServerConnectionStore } from '../stores/serverConnectionStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useUIStore } from '../stores/uiStore'

/**
 * A remote window drives a remote server, so the settings entries that
 * configure this machine (public access / phone connection, and the local-only
 * pet window) must not be offered or rendered there.
 */
describe('Settings remote-window gating', () => {
  beforeEach(() => {
    useSettingsStore.setState({ locale: 'en' })
    useUIStore.setState({ activeSettingsTab: 'providers', pendingSettingsTab: null })
    useServerConnectionStore.setState({ activeMode: 'local' })
  })

  afterEach(() => {
    cleanup()
    useUIStore.setState({ activeSettingsTab: 'providers', pendingSettingsTab: null })
    useServerConnectionStore.setState({ activeMode: 'local' })
  })

  it('hides host-level entries from a remote window', () => {
    useServerConnectionStore.setState({ activeMode: 'remote' })

    render(<Settings />)

    expect(screen.queryByRole('button', { name: 'Phone connection' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Pets' })).not.toBeInTheDocument()
  })

  it('falls back to providers when a persisted host-level tab is selected in a remote window', async () => {
    useServerConnectionStore.setState({ activeMode: 'remote' })
    useUIStore.setState({ activeSettingsTab: 'h5Access', pendingSettingsTab: null })

    render(<Settings />)

    await waitFor(() => expect(useUIStore.getState().activeSettingsTab).toBe('providers'))
    expect(screen.queryByRole('heading', { name: 'Get cc-haha on your phone' })).not.toBeInTheDocument()
  })

  it('does not render the local pet pane in a remote window', async () => {
    useServerConnectionStore.setState({ activeMode: 'remote' })
    useUIStore.setState({ activeSettingsTab: 'pets', pendingSettingsTab: null })

    render(<Settings />)

    await waitFor(() => expect(useUIStore.getState().activeSettingsTab).toBe('providers'))
    expect(screen.queryByRole('heading', { name: 'Desktop Pet' })).not.toBeInTheDocument()
  })

  it('keeps host-level entries available in a local window', () => {
    render(<Settings />)

    expect(screen.getByRole('button', { name: 'Phone connection' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Pets' })).toBeInTheDocument()
  })
})
