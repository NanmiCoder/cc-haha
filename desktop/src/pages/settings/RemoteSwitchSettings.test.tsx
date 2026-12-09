import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { browserHost } from '@/lib/desktopHost/browserHost'
import {
  REMOTE_SWITCH_PREFERENCE_STORAGE_KEY,
  readRemoteSwitchPreference,
} from '@/lib/remoteSwitchPreference'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { RemoteSwitchSettings } from './RemoteSwitchSettings'

function setDesktopHost(isDesktop: boolean) {
  window.desktopHost = { ...browserHost, kind: isDesktop ? 'electron' : 'browser', isDesktop }
}

describe('RemoteSwitchSettings', () => {
  beforeEach(() => {
    localStorage.clear()
    setDesktopHost(true)
    useServerConnectionStore.setState({ activeMode: 'local' })
    useSettingsStore.setState({ locale: 'en' })
  })

  afterEach(() => {
    cleanup()
    Reflect.deleteProperty(window, 'desktopHost')
    useServerConnectionStore.setState(useServerConnectionStore.getInitialState(), true)
    useSettingsStore.setState(useSettingsStore.getInitialState(), true)
  })

  it('defaults both choices to ask', () => {
    render(<RemoteSwitchSettings />)

    expect(screen.getByRole('radio', { name: 'Ask every time' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Ask each time' })).toBeChecked()
    expect(readRemoteSwitchPreference()).toEqual({ busyPolicy: 'ask', windowMode: 'ask' })
  })

  it('persists a stopped busy policy and shows the warning', () => {
    render(<RemoteSwitchSettings />)

    fireEvent.click(screen.getByRole('radio', { name: 'Stop local service' }))

    expect(screen.getByRole('radio', { name: 'Stop local service' })).toBeChecked()
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Stopping the local service ends running tasks and disconnects phone/remote access to this computer.',
    )
    // The warning is the description of the busy-policy group, so a screen
    // reader announces it when the group is focused.
    const busyGroup = screen.getByRole('radiogroup', { name: 'When local tasks are running' })
    expect(busyGroup).toHaveAttribute('aria-describedby', screen.getByRole('alert').id)
    expect(readRemoteSwitchPreference()).toEqual({ busyPolicy: 'stop', windowMode: 'ask' })
  })

  it('explains that keeping the local service only lasts for this run', () => {
    render(<RemoteSwitchSettings />)

    fireEvent.click(screen.getByRole('radio', { name: 'Keep running in background' }))

    expect(screen.getByText(/only lasts until you quit the app/i)).toBeInTheDocument()
  })

  it('persists the window mode and restores it to the default', () => {
    render(<RemoteSwitchSettings />)

    fireEvent.click(screen.getByRole('radio', { name: 'Current window' }))
    expect(readRemoteSwitchPreference().windowMode).toBe('currentWindow')

    fireEvent.click(screen.getByRole('button', { name: 'Restore default window mode' }))

    expect(screen.getByRole('radio', { name: 'Ask each time' })).toBeChecked()
    expect(readRemoteSwitchPreference().windowMode).toBe('ask')
  })

  it('picks up changes written by another window through the storage event', () => {
    render(<RemoteSwitchSettings />)
    expect(screen.getByRole('radio', { name: 'Stop local service' })).not.toBeChecked()

    localStorage.setItem(
      REMOTE_SWITCH_PREFERENCE_STORAGE_KEY,
      JSON.stringify({ version: 1, busyPolicy: 'stop', windowMode: 'newWindow' }),
    )
    fireEvent(window, new StorageEvent('storage', { key: REMOTE_SWITCH_PREFERENCE_STORAGE_KEY }))

    expect(screen.getByRole('radio', { name: 'Stop local service' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'New window' })).toBeChecked()
  })

  it('is hidden in remote windows and non-desktop runtimes', () => {
    useServerConnectionStore.setState({ activeMode: 'remote' })
    render(<RemoteSwitchSettings />)
    expect(screen.queryByText('Remote switching')).not.toBeInTheDocument()

    cleanup()
    useServerConnectionStore.setState({ activeMode: 'local' })
    setDesktopHost(false)
    render(<RemoteSwitchSettings />)
    expect(screen.queryByText('Remote switching')).not.toBeInTheDocument()
  })
})
