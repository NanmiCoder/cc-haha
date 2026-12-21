import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { H5Settings, H5SettingsShellContext, type H5SettingsSubpage } from './H5Settings'
import { Settings } from '../Settings'
import { ProviderSettings } from './ProviderSettings'
import { useUIStore } from '@/stores/uiStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useProviderStore } from '@/stores/providerStore'
import { providersApi } from '@/api/providers'
import { settingsApi } from '@/api/settings'
import { modelsApi } from '@/api/models'
import type { SavedProvider } from '@/types/provider'

vi.mock('../ActivitySettings', () => ({
  ActivitySettings: ({ browserMode }: { browserMode?: boolean }) => <div>{browserMode ? 'Connected personal homepage' : 'Editable personal homepage'}</div>,
}))

const saved: SavedProvider = {
  id: 'fixture-provider', name: 'Fixture provider', presetId: 'custom', baseUrl: 'https://fixture.example', apiKey: '', apiFormat: 'anthropic',
  models: { main: 'fixture-model', haiku: 'fixture-model', sonnet: 'fixture-model', opus: 'fixture-model' },
}
beforeEach(() => {
  useSettingsStore.setState({ locale: 'en', outputStyle: 'default', responseLanguage: '', effortLevel: 'high', currentModel: { id: 'fixture-model', name: 'Fixture model', context: '', description: '', supportedReasoningEfforts: ['low', 'high'] } })
  useUIStore.setState({ activeSettingsTab: 'providers', pendingSettingsTab: null, sidebarPosition: 'left' })
  useProviderStore.setState({ providers: [saved], activeId: null, hasLoadedProviders: true })
  vi.spyOn(providersApi, 'list').mockResolvedValue({ providers: [saved], activeId: null })
  vi.spyOn(useSettingsStore.getState(), 'fetchAll').mockResolvedValue()
  vi.spyOn(providersApi, 'getSettings').mockResolvedValue({})
  vi.spyOn(providersApi, 'updateSettings').mockResolvedValue({ ok: true })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })
it('shows one grouped list: connection, provider, phone-editable preferences, and computer-only settings read-only', async () => {
  useUIStore.setState({ activeSettingsTab: 'terminal' })
  render(<H5Settings />)
  // No tab strip of two pills any more, and nothing desktop-only opens.
  expect(screen.queryByRole('navigation', { name: 'Settings' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Terminal' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Disconnect' })).toBeInTheDocument()
  expect(screen.getByText('Appearance and interface language apply only to this browser.')).toBeInTheDocument()
  const update = vi.spyOn(settingsApi, 'updateUser').mockResolvedValue({ ok: true })
  fireEvent.change(screen.getByLabelText('Output Style'), { target: { value: 'Learning' } })
  await waitFor(() => expect(update).toHaveBeenCalledWith({ outputStyle: 'Learning' }))
  await waitFor(() => expect(screen.getByLabelText('Reasoning effort')).not.toBeDisabled())
  const effort = vi.spyOn(modelsApi, 'setEffort').mockResolvedValue({ ok: true, level: 'low' })
  fireEvent.change(screen.getByLabelText('Reasoning effort'), { target: { value: 'low' } })
  await waitFor(() => expect(effort).toHaveBeenCalledWith('low'))
  expect(screen.queryByLabelText(/ngrok Authtoken/)).not.toBeInTheDocument()
  // The computer-only settings are listed so the phone knows they exist, and
  // offer nothing to press.
  const desktopOnly = screen.getByTestId('h5-settings-desktop-only')
  expect(desktopOnly).toHaveTextContent('MCP')
  expect(desktopOnly).toHaveTextContent('Browser Use')
  expect(within(desktopOnly).queryAllByRole('button')).toHaveLength(0)
})
it('explains thinking mode and Ultracode on the browser settings list too', () => {
  render(<H5Settings />)
  const thinking = screen.getByRole('button', { name: 'What is thinking mode?' })
  expect(thinking.previousElementSibling).toHaveTextContent('Enable thinking mode')
  expect(screen.getByRole('button', { name: 'What is Ultracode?' })).toBeInTheDocument()
  fireEvent.click(thinking)
  expect(screen.getByRole('dialog', { name: 'What is thinking mode?' })).toHaveTextContent('non-thinking mode')
})

it('opens the model provider page from the list and comes back', async () => {
  useUIStore.setState({ activeSettingsTab: 'general' })
  render(<H5Settings />)
  fireEvent.click(screen.getByTestId('h5-settings-providers'))
  expect(await screen.findByTestId('provider-fixture-provider')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'All settings' }))
  expect(screen.getByTestId('h5-settings-providers')).toBeInTheDocument()
})
it('opens on the list even when the providers page was the last one seen', () => {
  useUIStore.setState({ activeSettingsTab: 'providers' })
  render(<H5Settings />)
  expect(screen.getByTestId('h5-settings-providers')).toBeInTheDocument()
})
it('opens the token usage page from the list in browser mode and returns to settings', () => {
  render(<H5Settings />)
  fireEvent.click(screen.getByRole('button', { name: /Token usage/ }))
  expect(screen.getByText('Connected personal homepage')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'All settings' }))
  expect(screen.getByRole('button', { name: /Token usage/ })).toBeInTheDocument()
})
it('honours a link to the token usage page without changing the remembered desktop settings section', () => {
  useUIStore.setState({ activeSettingsTab: 'general', pendingSettingsTab: 'activity' })
  render(<H5Settings />)
  expect(screen.getByText('Connected personal homepage')).toBeInTheDocument()
  expect(useUIStore.getState().pendingSettingsTab).toBeNull()
  expect(useUIStore.getState().activeSettingsTab).toBe('general')
})
it('honours a link that asks for the providers page', async () => {
  useUIStore.setState({ pendingSettingsTab: 'providers' })
  render(<H5Settings />)
  expect(await screen.findByTestId('provider-fixture-provider')).toBeInTheDocument()
})
it('edits saved providers without reading or overwriting stored keys or global settings', async () => {
  const update = vi.spyOn(providersApi, 'update').mockResolvedValue({ provider: saved })
  render(<ProviderSettings browserMode />)
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.queryByRole('textbox', { name: 'Settings JSON' })).not.toBeInTheDocument()
  expect(dialog.queryByRole('button', { name: 'Test Connection' })).not.toBeInTheDocument()
  expect(dialog.queryByRole('button', { name: /Fetch Models/ })).not.toBeInTheDocument()
  expect(dialog.getByLabelText('API Key')).toHaveValue('')
  expect(providersApi.getSettings).not.toHaveBeenCalled()
  fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(update).toHaveBeenCalled())
  expect(update.mock.calls[0]![0]).toBe('fixture-provider')
  expect(update.mock.calls[0]![1]).not.toHaveProperty('apiKey')
  expect(providersApi.updateSettings).not.toHaveBeenCalled()
})
it('creates a provider using the existing form and reports save errors without leaking details', async () => {
  const create = vi.spyOn(providersApi, 'create').mockRejectedValue(new Error('secret upstream credential'))
  render(<ProviderSettings browserMode />)
  fireEvent.click(screen.getByRole('button', { name: /Add Model/ }))
  const dialog = within(screen.getByRole('dialog'))
  fireEvent.change(dialog.getByPlaceholderText('sk-...'), { target: { value: 'fake-test-key' } })
  fireEvent.click(dialog.getByRole('button', { name: 'Add' }))
  await waitFor(() => expect(create).toHaveBeenCalled())
  expect(await dialog.findByRole('alert')).toHaveTextContent('The action failed. Please retry.')
  expect(screen.queryByText('secret upstream credential')).not.toBeInTheDocument()
})
it('activates and deletes providers through the existing API without connection probes', async () => {
  const activate = vi.spyOn(providersApi, 'activate').mockResolvedValue({ ok: true })
  const remove = vi.spyOn(providersApi, 'delete').mockResolvedValue({ ok: true })
  const probe = vi.spyOn(providersApi, 'test')
  render(<ProviderSettings browserMode />)
  const row = within(await screen.findByTestId('provider-fixture-provider'))
  fireEvent.click(row.getByRole('button', { name: 'Set default' }))
  await waitFor(() => expect(activate).toHaveBeenCalledWith('fixture-provider'))
  fireEvent.click(row.getByRole('button', { name: 'Delete' }))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }))
  await waitFor(() => expect(remove).toHaveBeenCalledWith('fixture-provider'))
  expect(probe).not.toHaveBeenCalled()
})
it.each(['dark', 'white'] as const)('changes browser appearance to %s without writing connected computer settings', async (theme) => {
  useUIStore.setState({ activeSettingsTab: 'general', followSystemTheme: true })
  const update = vi.spyOn(settingsApi, 'updateUser')
  render(<H5Settings />)
  expect(screen.getByRole('option', { name: theme === 'dark' ? 'Dark' : 'Light' })).toHaveValue(theme)
  fireEvent.change(screen.getByLabelText('Appearance'), { target: { value: theme } })
  expect(useUIStore.getState().theme).toBe(theme)
  expect(useUIStore.getState().followSystemTheme).toBe(false)
  expect(window.localStorage.getItem('cc-haha-theme')).toBe(theme)
  expect(document.documentElement.style.colorScheme).toBe(theme === 'dark' ? 'dark' : 'light')
  expect(update).not.toHaveBeenCalled()
})

it('routes the actual Settings page to the browser-safe panels', async () => {
  useUIStore.setState({ activeSettingsTab: 'general' })
  render(<Settings />)
  expect(screen.queryByTestId('settings-navigation')).not.toBeInTheDocument()
  fireEvent.click(screen.getByTestId('h5-settings-providers'))
  expect(await screen.findByTestId('provider-fixture-provider')).toBeInTheDocument()
})

it.each([true, false])('shows beta details on focus without overflowing narrow forms (browserMode=%s)', async (browserMode) => {
  render(<ProviderSettings browserMode={browserMode} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
  expect(screen.queryByText(/CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1/)).not.toBeInTheDocument()
  fireEvent.focus(within(screen.getByRole('dialog')).getByRole('button', { name: 'Disable experimental beta headers' }))
  const description = await screen.findByRole('tooltip')
  expect(description).toHaveTextContent('CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1')
  expect(description.classList.contains('[overflow-wrap:anywhere]')).toBe(true)
})

it('renders a clean desktop page header and autohide scroller without modal-close padding workarounds', () => {
  render(<H5Settings />)
  const header = screen.getByTestId('h5-settings-desktop-header')
  expect(header).toHaveTextContent('Settings')
  expect(header.className).toContain('md:flex')
  expect(header.className).not.toContain('pr-10')
  expect(screen.getByTestId('h5-settings-scroll').className).toContain('scrollbar-autohide')
})

it('keeps H5Settings and its subpages on opaque paper surfaces', async () => {
  render(<H5Settings />)
  expect(screen.getByTestId('h5-settings-scroll')).toHaveClass('bg-[var(--color-surface)]')
  expect(screen.getByTestId('h5-settings-scroll')).not.toHaveClass('bg-transparent')
  fireEvent.click(screen.getByTestId('h5-settings-providers'))
  expect(await screen.findByTestId('h5-settings-subpage')).toHaveClass('bg-[var(--color-surface)]')
  expect(screen.getByTestId('h5-settings-subpage')).not.toHaveClass('bg-transparent')
})

it('supports Follow the system appearance in H5GeneralSettings without writing connected computer settings', () => {
  useUIStore.setState({ theme: 'dark', followSystemTheme: false })
  const update = vi.spyOn(settingsApi, 'updateUser')
  render(<H5Settings />)
  const select = screen.getByLabelText('Appearance')
  expect(screen.getByRole('option', { name: 'Follow the system' })).toHaveValue('system')
  expect(select).toHaveValue('dark')
  fireEvent.change(select, { target: { value: 'system' } })
  expect(useUIStore.getState().followSystemTheme).toBe(true)
  expect(select).toHaveValue('system')
  expect(update).not.toHaveBeenCalled()
})

it('applies V6C pressable and hover feedback to interactive navigation rows', () => {
  render(<H5Settings />)
  const activityRow = screen.getByRole('button', { name: /Token usage/ })
  const providersRow = screen.getByTestId('h5-settings-providers')
  for (const row of [activityRow, providersRow]) {
    expect(row).toHaveClass('v6c-pressable', 'hover:bg-[var(--color-surface-hover)]')
  }
})

it('suppresses the duplicate inline subpage back bar when MobileShell owns back navigation', async () => {
  let current: H5SettingsSubpage = null
  const setSubpage = vi.fn((next: H5SettingsSubpage) => {
    current = next
  })
  const { rerender } = render(
    <H5SettingsShellContext.Provider value={{ subpage: current, setSubpage }}>
      <H5Settings />
    </H5SettingsShellContext.Provider>,
  )
  fireEvent.click(screen.getByTestId('h5-settings-providers'))
  expect(setSubpage).toHaveBeenCalledWith('providers')

  rerender(
    <H5SettingsShellContext.Provider value={{ subpage: 'providers', setSubpage }}>
      <H5Settings />
    </H5SettingsShellContext.Provider>,
  )
  expect(await screen.findByTestId('provider-fixture-provider')).toBeInTheDocument()
  expect(screen.queryByTestId('h5-settings-subpage-backbar')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'All settings' })).not.toBeInTheDocument()
})

it('lets desktop browser users switch primary sidebar position and hides it on touch H5', () => {
  render(<H5Settings />)

  const positionSelect = screen.getByLabelText('Primary sidebar position')
  expect(positionSelect).toHaveValue('left')
  fireEvent.change(positionSelect, { target: { value: 'right' } })
  expect(useUIStore.getState().sidebarPosition).toBe('right')

  cleanup()
  document.documentElement.setAttribute('data-touch-h5', 'true')
  try {
    render(<H5Settings />)
    expect(screen.queryByLabelText('Primary sidebar position')).not.toBeInTheDocument()
  } finally {
    document.documentElement.removeAttribute('data-touch-h5')
  }
})

it('exposes autoQuestion toggle and timeout selector in H5 General Settings', async () => {
  useSettingsStore.setState({ autoQuestion: { enabled: false, timeoutMinutes: 5 } })
  const update = vi.spyOn(settingsApi, 'updateUser').mockResolvedValue({ ok: true })

  const { rerender } = render(<H5Settings />)

  const toggle = screen.getByRole('switch', { name: 'Answer questions automatically after a timeout' })
  expect(toggle).not.toBeChecked()
  expect(screen.queryByLabelText('Wait before answering')).not.toBeInTheDocument()

  fireEvent.click(toggle)
  await waitFor(() => {
    expect(update).toHaveBeenCalledWith({
      autoQuestion: { enabled: true, timeoutMinutes: 5 },
    })
  })

  useSettingsStore.setState({ autoQuestion: { enabled: true, timeoutMinutes: 5 } })
  rerender(<H5Settings />)

  const timeoutSelect = screen.getByLabelText('Wait before answering')
  fireEvent.change(timeoutSelect, { target: { value: '10' } })
  await waitFor(() => {
    expect(update).toHaveBeenCalledWith({
      autoQuestion: { enabled: true, timeoutMinutes: 10 },
    })
  })
})
