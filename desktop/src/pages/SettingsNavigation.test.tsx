import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DesktopSettings as Settings } from './Settings'
import { useServerConnectionStore } from '../stores/serverConnectionStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useUIStore } from '../stores/uiStore'

/**
 * The rail is a scroll container taller than its viewport, and Settings
 * remounts every time the tab is re-entered — notably when another surface
 * sends the user to a specific section. These cover the two halves of landing
 * correctly: the right section is shown, and its rail entry is in view.
 */
describe('Settings section navigation', () => {
  const scrollIntoView = vi.fn()

  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value: scrollIntoView,
    })
    useSettingsStore.setState({ locale: 'en' })
    useUIStore.setState({ activeSettingsTab: 'providers', pendingSettingsTab: null })
  })

  afterEach(() => {
    cleanup()
    scrollIntoView.mockClear()
    useUIStore.setState({ activeSettingsTab: 'providers', pendingSettingsTab: null })
    useServerConnectionStore.setState(useServerConnectionStore.getInitialState(), true)
  })

  it('opens the section a pending request asked for and clears the request', async () => {
    useUIStore.setState({ pendingSettingsTab: 'diagnostics' })

    render(<Settings />)

    await waitFor(() => {
      expect(useUIStore.getState().activeSettingsTab).toBe('diagnostics')
    })
    expect(useUIStore.getState().pendingSettingsTab).toBeNull()
    expect(screen.getByRole('button', { name: 'Diagnostics', current: 'page' })).toBeInTheDocument()
  })

  it('brings the selected rail entry into view on mount', async () => {
    useUIStore.setState({ activeSettingsTab: 'diagnostics' })

    render(<Settings />)

    await waitFor(() => {
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
    })
    const railEntry = screen.getByRole('button', { name: 'Diagnostics', current: 'page' })
    expect(railEntry).toBeInTheDocument()
  })

  it('shows the installation entry at the top when phone connection is requested from an already scrolled settings page', async () => {
    render(<Settings />)
    const scroller = screen.getByTestId('settings-page-frame').parentElement!
    scroller.scrollTop = 900
    act(() => useUIStore.getState().setPendingSettingsTab('h5Access'))
    await screen.findByRole('heading', { name: 'Get cc-haha on your phone' })
    expect(scroller.scrollTop).toBe(0)
    // Re-entering the current section must bring its installation card back too.
    scroller.scrollTop = 600
    act(() => useUIStore.getState().setPendingSettingsTab('h5Access'))
    expect(scroller.scrollTop).toBe(0)
    expect(useUIStore.getState().pendingSettingsTab).toBeNull()
  })

  it('no longer offers a Trace section; per-session traces live in the chat', () => {
    render(<Settings />)

    expect(screen.queryByRole('button', { name: 'Trace' })).not.toBeInTheDocument()
  })

  it('follows the selection when another section is picked', () => {
    render(<Settings />)
    scrollIntoView.mockClear()

    fireEvent.click(screen.getByRole('button', { name: 'Diagnostics' }))

    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
    expect(useUIStore.getState().activeSettingsTab).toBe('diagnostics')
  })

  it('keeps the rail on paper so the Settings tab meets its own content', () => {
    render(<Settings />)

    const rail = screen.getByRole('button', { name: 'Model Settings' })
      .closest('[data-testid="settings-navigation"]')

    // This rail is what sits directly under the Settings tab, and the tab is
    // filled with paper precisely so its bottom edge runs unbroken into the
    // view it opens onto. The rail used to be
    // `--color-surface-container-low`, which resolves to the same value as the
    // strip's trough — making Settings the one tab in the app whose paper met
    // a different colour at its own bottom edge, a white card stranded on a
    // grey panel. Paper plus the rule, the way the workbench and the diff
    // split already do it.
    expect(rail?.className).toContain('bg-[var(--color-surface)]')
    expect(rail?.className).not.toContain('bg-[var(--color-surface-container-low)]')
    // The rule is what separates the rail from the section beside it now, so
    // it is load-bearing rather than trim.
    expect(rail?.className).toContain('border-r')
    // Page chrome stays left-pinned. Chasing the settings tab's strip offset used
    // to shove this rail mid-panel whenever the tab was not leading.
    expect((rail as HTMLElement).style.marginLeft).toBe('')
  })

  it('gives every pane the same wide, fluid page frame', () => {
    render(<Settings />)

    const frameFor = () => screen.getByTestId('settings-page-frame')
    // The old 700px cap left explorer-style panes (memory, skills) squeezed
    // into the middle of an empty page. The frame now fills the column up to
    // 1120px and is the only place a pane's width is set.
    expect(frameFor()).toHaveClass('w-full', 'max-w-[1120px]')
    expect(frameFor().className).not.toContain('max-w-[700px]')

    // Switching panes must not move the header, so the frame is shared.
    const providersClass = frameFor().className
    fireEvent.click(screen.getByRole('button', { name: 'Diagnostics' }))
    expect(frameFor().className).toBe(providersClass)
  })

  it('filters settings categories live by title and domain keyword, and shows an empty state', () => {
    render(<Settings />)

    const search = screen.getByTestId('settings-nav-search')
    fireEvent.change(search, { target: { value: 'theme' } })

    expect(screen.getByRole('button', { name: 'General' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Diagnostics' })).not.toBeInTheDocument()

    fireEvent.change(search, { target: { value: 'Diagnostics' } })
    expect(screen.getByRole('button', { name: 'Diagnostics' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'General' })).not.toBeInTheDocument()

    fireEvent.change(search, { target: { value: 'zzz-no-setting' } })
    expect(screen.getByTestId('settings-nav-empty')).toHaveTextContent('No matches found')
  })

  it('focuses the category filter on / and clears it on Escape without leaking the event', () => {
    const parentKeyDown = vi.fn()
    render(
      <div onKeyDown={parentKeyDown}>
        <Settings />
      </div>,
    )

    const search = screen.getByTestId('settings-nav-search')
    fireEvent.keyDown(window, { key: '/' })
    expect(search).toHaveFocus()

    fireEvent.change(search, { target: { value: 'token' } })
    expect(screen.getByRole('button', { name: 'Token usage' })).toBeInTheDocument()

    parentKeyDown.mockClear()
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(search).toHaveValue('')
    expect(parentKeyDown).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Model Settings' })).toBeInTheDocument()
  })

  it('supports keyboard navigation and Enter selection from the sidebar filter', () => {
    render(<Settings />)

    const search = screen.getByTestId('settings-nav-search')
    fireEvent.change(search, { target: { value: 'update' } })
    expect(screen.getByRole('button', { name: 'About' })).toBeInTheDocument()

    fireEvent.keyDown(search, { key: 'Enter' })
    expect(useUIStore.getState().activeSettingsTab).toBe('about')

    fireEvent.change(search, { target: { value: '' } })
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(useUIStore.getState().activeSettingsTab).toBe('providers')
  })

  it('renders inline Settings on opaque paper surfaces for both the root container and navigation rail', () => {
    render(<Settings />)
    const root = screen.getByTestId('desktop-settings-root')
    const rail = screen.getByTestId('settings-navigation')
    expect(root).toHaveClass('bg-[var(--color-surface)]')
    expect(root).not.toHaveClass('bg-transparent')
    expect(rail).toHaveClass('bg-[var(--color-surface)]', 'border-r')
    expect(rail).not.toHaveClass('bg-transparent')
  })

  it('marks only the active navigation item with the V6C active bar and raised glass highlight', () => {
    render(<Settings />)

    const activeItem = screen.getByRole('button', { name: 'Model Settings', current: 'page' })
    const inactiveItem = screen.getByRole('button', { name: 'General' })
    expect(activeItem).toHaveClass('v6c-active-bar', 'v6c-raised', 'rounded-[var(--radius-control)]')
    expect(inactiveItem).not.toHaveClass('v6c-active-bar')
    expect(inactiveItem).not.toHaveClass('v6c-raised')
  })

  it('ignores the / search shortcut while a nested modal dialog is open on top of inline Settings', () => {
    render(<Settings />)

    const search = screen.getByTestId('settings-nav-search')
    // Without an open modal dialog, `/` focuses the inline Settings category filter.
    fireEvent.keyDown(window, { key: '/' })
    expect(search).toHaveFocus()

    // When a modal dialog opens on top of Settings, `/` must not steal focus back to Settings.
    const nestedDialog = document.createElement('div')
    nestedDialog.setAttribute('role', 'dialog')
    nestedDialog.setAttribute('aria-modal', 'true')
    const nestedBtn = document.createElement('button')
    nestedBtn.type = 'button'
    nestedBtn.textContent = 'Confirm'
    nestedDialog.appendChild(nestedBtn)
    document.body.appendChild(nestedDialog)

    try {
      nestedBtn.focus()
      fireEvent.keyDown(window, { key: '/' })
      expect(nestedBtn).toHaveFocus()
      expect(search).not.toHaveFocus()
    } finally {
      nestedDialog.remove()
    }
  })

  it('shows 操作电脑 in Chinese settings navigation and keeps it searchable by Chinese and English terms', () => {
    useSettingsStore.setState({ locale: 'zh' })
    render(<Settings />)

    expect(screen.getByRole('button', { name: '操作电脑' })).toBeInTheDocument()

    const search = screen.getByTestId('settings-nav-search')
    fireEvent.change(search, { target: { value: '操作电脑' } })
    expect(screen.getByRole('button', { name: '操作电脑' })).toBeInTheDocument()

    fireEvent.change(search, { target: { value: 'computer use' } })
    expect(screen.getByRole('button', { name: '操作电脑' })).toBeInTheDocument()
  })

  it('exposes the Server & Cloud entry in settings navigation, supports keyword search, and renders its panel when selected', async () => {
    // The server-connection UI is enabled, so the desktop window offers the
    // entry that switches environments and returns here to manage them.
    useServerConnectionStore.setState({
      hydrateFromHost: vi.fn().mockResolvedValue(null),
      refreshServerStatus: vi.fn().mockResolvedValue(undefined),
    })
    useUIStore.setState({ activeSettingsTab: 'providers', pendingSettingsTab: null })
    render(<Settings />)

    expect(screen.getByRole('button', { name: 'Server & Cloud' })).toBeInTheDocument()

    // It stays reachable through its domain keywords, not just its title.
    const search = screen.getByTestId('settings-nav-search')
    fireEvent.change(search, { target: { value: 'ubuntu' } })
    expect(screen.getByRole('button', { name: 'Server & Cloud' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Server & Cloud' }))
    await waitFor(() => {
      expect(useUIStore.getState().activeSettingsTab).toBe('serverConnection')
    })
    expect(screen.getByTestId('server-connection-settings')).toBeInTheDocument()

    // A pending navigation from another surface (the environment switcher)
    // also lands on the server pane rather than falling back.
    useUIStore.setState({ activeSettingsTab: 'providers', pendingSettingsTab: null })
    act(() => useUIStore.getState().setPendingSettingsTab('serverConnection'))
    await waitFor(() => {
      expect(useUIStore.getState().pendingSettingsTab).toBeNull()
    })
    expect(useUIStore.getState().activeSettingsTab).toBe('serverConnection')
    expect(screen.getByTestId('server-connection-settings')).toBeInTheDocument()
  })
})
