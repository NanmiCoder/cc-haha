import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { desktopUiPreferencesApi } from '@/api/desktopUiPreferences'
import { useLivePreviewPipStore } from '@/stores/livePreviewPipStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUIStore } from '@/stores/uiStore'
import { LivePreviewPipSettings } from './LivePreviewPipSettings'

describe('LivePreviewPipSettings', () => {
  beforeEach(() => {
    useSettingsStore.setState({ locale: 'zh' })
    useLivePreviewPipStore.getState().reset()
    useLivePreviewPipStore.setState({ preferencesLoaded: true, enabled: false })
    useUIStore.setState({ toasts: [] })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    document.documentElement.removeAttribute('data-touch-h5')
    useSettingsStore.setState(useSettingsStore.getInitialState(), true)
    useLivePreviewPipStore.getState().reset()
    useUIStore.setState(useUIStore.getInitialState(), true)
  })

  it('renders off by default and persists toggle changes', async () => {
    const updateSpy = vi
      .spyOn(desktopUiPreferencesApi, 'updateLivePreviewPipPreferences')
      .mockResolvedValue({
        ok: true,
        preferences: {} as never,
        livePreviewPip: { enabled: true },
      })

    render(<LivePreviewPipSettings />)

    const toggle = screen.getByRole('switch', { name: '开启实时操控小窗' })
    expect(toggle).not.toBeChecked()

    fireEvent.click(toggle)

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith({ enabled: true })
    })
    expect(toggle).toBeChecked()
  })

  it('shows an error toast and rolls back when saving fails', async () => {
    vi.spyOn(desktopUiPreferencesApi, 'updateLivePreviewPipPreferences')
      .mockRejectedValueOnce(new Error('save failed'))

    render(<LivePreviewPipSettings />)

    const toggle = screen.getByRole('switch', { name: '开启实时操控小窗' })
    fireEvent.click(toggle)

    await waitFor(() => {
      expect(useUIStore.getState().toasts.some((toast) => toast.type === 'error')).toBe(true)
    })
    expect(toggle).not.toBeChecked()
  })

  it('stays hidden in touch H5 mode', () => {
    document.documentElement.setAttribute('data-touch-h5', 'true')
    const { container } = render(<LivePreviewPipSettings />)
    expect(container.firstChild).toBeNull()
  })
})
