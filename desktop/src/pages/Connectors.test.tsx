import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ALL_CONNECTORS } from '../../../src/services/connectors/catalog'
import { Connectors } from './Connectors'
import { pluginsApi } from '@/api/plugins'
import { useConnectorStore } from '@/stores/connectorStore'
import { usePluginStore } from '@/stores/pluginStore'
import { en } from '@/i18n/locales/en'
import { zh } from '@/i18n/locales/zh'
import { jp } from '@/i18n/locales/jp'
import { kr } from '@/i18n/locales/kr'
import type { ConnectorDto } from '@/types/connector'
const mocks = vi.hoisted(() => ({ create: vi.fn(), draft: vi.fn(), open: vi.fn(), active: vi.fn(), external: vi.fn(), translations: null as Record<string, string> | null }))
vi.mock('@/i18n', () => ({ useTranslation: () => (key: string) => mocks.translations?.[key] ?? key }))
vi.mock('@/stores/sessionStore', () => ({ useSessionStore: { getState: () => ({ createSession: mocks.create, setActiveSession: mocks.active }) } }))
vi.mock('@/stores/chatStore', () => ({ useChatStore: { getState: () => ({ setComposerDraft: mocks.draft }) } }))
vi.mock('@/stores/tabStore', () => ({ SETTINGS_TAB_ID: '__settings__', useTabStore: { getState: () => ({ openTab: mocks.open }) } }))
vi.mock('@/lib/desktopHost', () => ({ getDesktopHost: () => ({ shell: { open: mocks.external } }) }))
const item: ConnectorDto = { id: 'feishu', pluginId: 'feishu', packageName: 'feishu-cli', version: '1', homepage: 'https://example.test', credentialMode: 'shared', platforms: ['darwin-arm64'], supported: true, installed: true, enabled: true, connection: 'needs-auth', runtime: 'missing', status: 'needs-auth' }
const refresh = vi.fn(async () => {})
const perform = vi.fn(async () => {})
beforeEach(() => { vi.clearAllMocks(); mocks.translations = null; useConnectorStore.setState({ items: [item], loading: false, error: null, pending: {}, refresh, act: perform }) })
afterEach(() => { cleanup(); vi.useRealTimers() })
describe('Connectors', () => {
  it('opens the detail of the connector the composer menu pointed at', () => {
    const handled = vi.fn()
    render(<Connectors focusConnectorId="feishu" onFocusHandled={handled} />)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'connectors.action.authenticate' })).toBeInTheDocument()
    expect(handled).toHaveBeenCalledTimes(1)
  })
  it('explains shared credentials and requires confirmation before account connection', () => {
    render(<Connectors />)
    fireEvent.click(screen.getByRole('button', { name: 'connectors.details' }))
    fireEvent.click(screen.getByRole('button', { name: 'connectors.action.authenticate' }))
    expect(perform).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toHaveTextContent('connectors.shared')
    fireEvent.click(screen.getByRole('button', { name: 'connectors.continue' }))
    expect(perform).toHaveBeenCalledWith('feishu', 'authenticate', { acknowledgeSharedCredentials: true })
  })
  it('polls while operations run and stops on unmount', async () => {
    vi.useFakeTimers()
    useConnectorStore.setState({ items: [{ ...item, operation: { id: 'op', kind: 'authenticate', phase: 'waiting', startedAt: '' } }] })
    const view = render(<Connectors />)
    expect(refresh).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(refresh).toHaveBeenCalledTimes(3)
    view.unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(refresh).toHaveBeenCalledTimes(3)
  })
  it('creates an ordinary task with an unsent draft', async () => {
    useConnectorStore.setState({ items: [{ ...item, status: 'ready', connection: 'connected' }] })
    mocks.create.mockResolvedValue('new-task')
    render(<Connectors />)
    fireEvent.click(screen.getByRole('button', { name: 'connectors.details' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'connectors.start' })) })
    expect(mocks.draft).toHaveBeenCalledWith('new-task', { input: 'connectors.feishu.example', attachments: [] })
    expect(mocks.open).toHaveBeenCalledWith('new-task', 'sidebar.newSession')
  })
})

it('keeps local configuration distinct from service readiness and still allows a draft', () => {
  useConnectorStore.setState({ items: [{ ...item, status: 'configured', verification: 'local' }] })
  render(<Connectors />)
  expect(screen.getByText('connectors.status.configured')).toBeInTheDocument()
  expect(screen.queryByText('connectors.status.ready')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'connectors.details' }))
  expect(screen.getByText('connectors.localVerification')).toBeInTheDocument()
})
it('cancels pending authorization without claiming success or opening unsafe URLs', () => {
  useConnectorStore.setState({ items: [{ ...item, status: 'authorizing', operation: { id: 'op', kind: 'authenticate', startedAt: '', phase: 'waiting', authUrl: 'javascript:alert(1)' } }] })
  render(<Connectors />)
  fireEvent.click(screen.getByRole('button', { name: 'connectors.details' }))
  fireEvent.click(screen.getByRole('button', { name: 'connectors.authorize' }))
  expect(mocks.external).not.toHaveBeenCalled()
  expect(screen.getByRole('alert')).toHaveTextContent('connectors.invalidUrl')
  fireEvent.click(screen.getAllByRole('button', { name: 'common.cancel' }).at(-1)!)
  expect(perform).toHaveBeenCalledWith('feishu', 'cancel')
})
it('filters by added state and keeps a local fallback when a logo cannot load', () => {
  useConnectorStore.setState({ items: [{ ...item, installed: false }] })
  const view = render(<Connectors />)
  fireEvent.error(view.container.querySelector('img')!)
  expect(view.container.querySelector('img')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'connectors.added' }))
  expect(screen.queryByText('connectors.feishu.name')).not.toBeInTheDocument()
  expect(screen.getByText('extensions.empty')).toBeInTheDocument()
})

it('shows installed and available versions and labels a connected account without a display name', () => {
  useConnectorStore.setState({ items: [{ ...item, status: 'ready', connection: 'connected', installedVersion: '0.9', version: '1.2', updateAvailable: true }] })
  render(<Connectors />)
  fireEvent.click(screen.getByRole('button', { name: 'connectors.details' }))
  expect(screen.getByRole('button', { name: 'connectors.update' })).toBeInTheDocument()
  expect(screen.getByText('0.9')).toBeInTheDocument()
  expect(screen.getByText('connectors.updateAvailable: 1.2')).toBeInTheDocument()
  expect(screen.getByText('connectors.currentAccount')).toBeInTheDocument()
  expect(screen.queryByText('connectors.noAccount')).not.toBeInTheDocument()
})
it('retains the catalog version for older DTOs without installedVersion', () => {
  render(<Connectors />)
  fireEvent.click(screen.getByRole('button', { name: 'connectors.details' }))
  expect(screen.getByText('1')).toBeInTheDocument()
  expect(screen.getByText('connectors.noAccount')).toBeInTheDocument()
})

it.each(['installing-plugin', 'checking', 'enabling-plugin', 'refreshing-sessions', 'verifying-runtime', 'persistence', 'cancelling'])('shows the concrete %s stage in progress and failures', (phase) => {
  useConnectorStore.setState({ items: [{ ...item, error: 'failed', failedPhase: phase, operation: { id: 'op', kind: 'check', startedAt: '', phase } }] })
  render(<Connectors />)
  fireEvent.click(screen.getByRole('button', { name: 'connectors.details' }))
  expect(screen.getByRole('status')).toHaveTextContent(`connectors.phase.${phase}`)
  expect(screen.getByRole('alert')).toHaveTextContent(`connectors.phase.${phase}`)
})
it.each(['feishu', 'dingtalk', 'wecom'] as const)('shows service-specific account requirements for %s', (id) => {
  useConnectorStore.setState({ items: [{ ...item, id }] })
  render(<Connectors />)
  fireEvent.click(screen.getByRole('button', { name: 'connectors.details' }))
  expect(screen.getByText(`connectors.${id}.requirements`)).toBeInTheDocument()
})

const remote: ConnectorDto = { ...item, id: 'remote-search', displayName: 'Remote Search', description: 'Search project documentation', category: 'search', capabilities: ['Search documents'], transport: 'mcp', credentialMode: 'isolated', setupFields: [{ key: 'apiKey', label: 'API key', secret: true }, { key: 'workspace', label: 'Workspace' }] }
function pickDropdownFilter(triggerName: RegExp, listboxName: string, optionName: string) {
  fireEvent.click(screen.getByRole('button', { name: triggerName }))
  fireEvent.click(within(screen.getByRole('listbox', { name: listboxName })).getByRole('option', { name: optionName }))
}
it('filters remote catalog metadata by category and search', () => {
  useConnectorStore.setState({ items: [item, remote] })
  render(<Connectors />)
  pickDropdownFilter(/extensions\.categories/, 'extensions.categories', 'connectors.category.search')
  expect(screen.getByRole('button', { name: 'Remote Search' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'connectors.feishu.name' })).not.toBeInTheDocument()
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'absent' } })
  expect(screen.getByText('extensions.empty')).toBeInTheDocument()
})
it('validates partially entered remote configuration and sends it only on the explicit connect action', () => {
  useConnectorStore.setState({ items: [remote] })
  render(<Connectors />)
  fireEvent.click(screen.getByRole('button', { name: 'Remote Search' }))
  fireEvent.click(screen.getByRole('tab', { name: 'connectors.tabs.connection' }))
  expect(screen.getByLabelText('API key')).toHaveAttribute('type', 'password')
  fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'fake-key' } })
  fireEvent.click(screen.getByRole('button', { name: 'connectors.saveAndVerify' }))
  expect(perform).not.toHaveBeenCalled()
  expect(screen.getByLabelText('Workspace')).toHaveAttribute('aria-invalid', 'true')
  expect(screen.getAllByText('connectors.fieldRequired')).toHaveLength(1)
  // A rejected submission reports the missing field, never the entered secret.
  expect(screen.getByRole('dialog')).not.toHaveTextContent('fake-key')
  fireEvent.change(screen.getByLabelText('Workspace'), { target: { value: 'test-space' } })
  fireEvent.click(screen.getByRole('button', { name: 'connectors.saveAndVerify' }))
  expect(perform).toHaveBeenCalledWith('remote-search', 'authenticate', { configuration: { apiKey: 'fake-key', workspace: 'test-space' } })
  expect(screen.getByLabelText('API key')).toHaveValue('')
})
it('requires every setup field before connecting a connector that has no stored credential', () => {
  useConnectorStore.setState({ items: [remote] })
  render(<Connectors />)
  fireEvent.click(screen.getByRole('button', { name: 'Remote Search' }))
  fireEvent.click(screen.getByRole('button', { name: 'connectors.connectService' }))
  expect(perform).not.toHaveBeenCalled()
  expect(screen.getByLabelText('API key')).toHaveAttribute('aria-invalid', 'true')
  expect(screen.getByLabelText('Workspace')).toHaveAttribute('aria-invalid', 'true')
  expect(screen.getAllByText('connectors.fieldRequired')).toHaveLength(2)
})
it('does not erase stored credentials when a verified connector is connected with an untouched form', () => {
  useConnectorStore.setState({ items: [{ ...remote, status: 'error', failedPhase: 'authorizing', connection: 'connected', verification: 'remote' }] })
  render(<Connectors />)
  fireEvent.click(screen.getByRole('button', { name: 'Remote Search' }))
  fireEvent.click(screen.getByRole('button', { name: 'connectors.connectService' }))
  expect(perform).toHaveBeenCalledWith('remote-search', 'authenticate', {})
})
it('still requires every setup field when a stored credential is being replaced', () => {
  useConnectorStore.setState({ items: [{ ...remote, status: 'error', failedPhase: 'authorizing', connection: 'connected', verification: 'remote' }] })
  render(<Connectors />)
  fireEvent.click(screen.getByRole('button', { name: 'Remote Search' }))
  fireEvent.click(screen.getByRole('tab', { name: 'connectors.tabs.connection' }))
  fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'rotated-key' } })
  fireEvent.click(screen.getByRole('button', { name: 'connectors.saveAndVerify' }))
  expect(perform).not.toHaveBeenCalled()
  expect(screen.getByLabelText('Workspace')).toHaveAttribute('aria-invalid', 'true')
})
it('opens configuration details from the row action without automatically sending credentials', () => {
  useConnectorStore.setState({ items: [{ ...remote, installed: false, status: 'not-installed' }] })
  render(<Connectors />)
  fireEvent.click(screen.getByRole('button', { name: 'connectors.details' }))
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  expect(perform).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'connectors.action.prepare' }))
  expect(perform).toHaveBeenCalledWith('remote-search', 'prepare', {})
})
it('opens details from the row action without installing a connector that needs no configuration', () => {
  const plain: ConnectorDto = { ...remote, id: 'plain-service', displayName: 'Plain Service', setupFields: undefined }
  useConnectorStore.setState({ items: [{ ...plain, installed: false, status: 'not-installed' }] })
  render(<Connectors />)
  fireEvent.click(screen.getByRole('button', { name: 'connectors.details' }))
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  expect(perform).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'connectors.action.prepare' }))
  expect(perform).toHaveBeenCalledWith('plain-service', 'prepare', {})
})
it('renders a stable skeleton instead of empty catalog while loading', () => {
  useConnectorStore.setState({ items: [], loading: true })
  render(<Connectors />)
  expect(screen.getByRole('status', { name: 'connectors.loading' })).toBeInTheDocument()
  expect(screen.queryByText('extensions.empty')).not.toBeInTheDocument()
})

it('switches remote catalog copy and draft examples with the UI language without leaking Chinese metadata', async () => {
  const localized = { ...remote, id: 'amap', displayName: zh['connectors.amap.name'], description: zh['connectors.amap.description'], requirements: zh['connectors.amap.requirements'], example: zh['connectors.amap.example'], capabilities: [zh['connectors.amap.description']], status: 'ready' as const, connection: 'connected' as const }
  useConnectorStore.setState({ items: [localized] })
  mocks.translations = en
  const view = render(<Connectors />)
  expect(screen.getByText(en['connectors.amap.description'])).toBeInTheDocument()
  expect(screen.queryByText(zh['connectors.amap.description'])).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: en['connectors.amap.name'] }))
  expect(screen.getByText(en['connectors.amap.requirements'])).toBeInTheDocument()
  expect(screen.getByText(en['connectors.officialMcp'])).toBeInTheDocument()
  expect(screen.queryByText(en['connectors.capabilities'])).not.toBeInTheDocument()
  mocks.translations = jp
  view.rerender(<Connectors />)
  expect(screen.getByText(jp['connectors.amap.requirements'])).toBeInTheDocument()
  expect(screen.queryByText(en['connectors.amap.requirements'])).not.toBeInTheDocument()
  mocks.translations = kr
  view.rerender(<Connectors />)
  expect(screen.getByText(kr['connectors.amap.requirements'])).toBeInTheDocument()
  mocks.create.mockResolvedValue('translated-draft')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: kr['connectors.start'] })) })
  expect(mocks.draft).toHaveBeenCalledWith('translated-draft', { input: kr['connectors.amap.example'], attachments: [] })
})

it.each(['ready', 'disabled', 'error'] as const)('rotates configured credentials from %s by authenticating rather than checking stale settings', (status) => {
  useConnectorStore.setState({ items: [{ ...remote, status, connection: 'connected', failedPhase: status === 'error' ? 'checking' : undefined }] })
  render(<Connectors />)
  fireEvent.click(screen.getByRole('button', { name: 'Remote Search' }))
  fireEvent.click(screen.getByRole('tab', { name: 'connectors.tabs.connection' }))
  expect(screen.getByRole('button', { name: 'connectors.saveAndVerify' })).toBeDisabled()
  fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'rotated-key' } })
  fireEvent.change(screen.getByLabelText('Workspace'), { target: { value: 'workspace' } })
  fireEvent.click(screen.getByRole('button', { name: 'connectors.saveAndVerify' }))
  expect(perform).toHaveBeenCalledWith('remote-search', 'authenticate', { configuration: { apiKey: 'rotated-key', workspace: 'workspace' } })
})
it('labels remote authorization as a service connection while retaining account wording for native connectors', () => {
  useConnectorStore.setState({ items: [remote, item] })
  render(<Connectors />)
  expect(screen.getByText('connectors.needsService')).toBeInTheDocument()
  expect(screen.getByText('connectors.status.needs-auth')).toBeInTheDocument()
})

it('separates tools from services and filters domestic and global services without hiding native legacy DTOs', () => {
  const tool = { ...item, id: 'test-skill', displayName: 'Test skill', collection: 'tools' as const, transport: 'skills' as const, region: 'global' as const }
  useConnectorStore.setState({ items: [item, { ...remote, region: 'global' }, tool] })
  const view = render(<Connectors />)
  expect(screen.queryByRole('button', { name: 'Test skill' })).not.toBeInTheDocument()
  pickDropdownFilter(/connectors\.region/, 'connectors.region', 'connectors.region.china')
  expect(screen.getByRole('button', { name: 'connectors.feishu.name' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Remote Search' })).not.toBeInTheDocument()
  pickDropdownFilter(/connectors\.region/, 'connectors.region', 'connectors.region.global')
  expect(screen.queryByRole('button', { name: 'connectors.feishu.name' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Remote Search' })).toBeInTheDocument()
  view.rerender(<Connectors mode="skills" />)
  expect(screen.getByRole('button', { name: 'Test skill' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /connectors\.region/ })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Remote Search' })).not.toBeInTheDocument()
})
it('describes installed skill bundles without account or runtime readiness claims and checks without credential consent', () => {
  useConnectorStore.setState({ items: [{ ...item, id: 'test-skill', displayName: 'Test skill', collection: 'tools', transport: 'skills', setupFields: [{ key: 'bad', label: 'Should not appear' }] }] })
  render(<Connectors mode="skills" />)
  fireEvent.click(screen.getByRole('button', { name: 'Test skill' }))
  expect(screen.getByRole('dialog')).toHaveTextContent('connectors.skillsPending')
  expect(screen.getByText('connectors.skillsRuntimeInfo')).toBeInTheDocument()
  expect(screen.queryByText('connectors.account')).not.toBeInTheDocument()
  expect(screen.queryByText('connectors.shared')).not.toBeInTheDocument()
  expect(screen.queryByLabelText('Should not appear')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'connectors.action.authenticate' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'connectors.verifySkills' }))
  expect(perform).toHaveBeenCalledWith('test-skill', 'check', {})
})
it('shows loaded skills and prepares an unsent ordinary task for tool plugins', async () => {
  useConnectorStore.setState({ items: [{ ...item, id: 'test-skill', displayName: 'Test skill', example: 'Use this skill', collection: 'tools', transport: 'skills', status: 'configured', enabled: true }] })
  mocks.create.mockResolvedValue('skill-task')
  render(<Connectors mode="skills" />)
  expect(screen.getByText('connectors.skillsLoaded')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Test skill' }))
  expect(screen.queryByText('connectors.localVerification')).not.toBeInTheDocument()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'connectors.start' })) })
  expect(mocks.draft).toHaveBeenCalledWith('skill-task', { input: 'Use this skill', attachments: [] })
})

it('renders Remotion in the plugin catalog without duplicating it among pure skills', () => {
  useConnectorStore.setState({ items: ALL_CONNECTORS.map(definition => ({ ...definition, supported: true, installed: false, enabled: false, connection: 'disconnected', runtime: 'missing', status: 'not-installed' })) })
  const view = render(<Connectors />)
  const rows = () => view.container.querySelectorAll('img').length
  expect(rows()).toBe(50)
  expect(screen.getByRole('button', { name: 'Remotion' })).toBeInTheDocument()
  pickDropdownFilter(/connectors\.region/, 'connectors.region', 'connectors.region.china')
  expect(rows()).toBe(22)
  pickDropdownFilter(/connectors\.region/, 'connectors.region', 'connectors.region.global')
  expect(rows()).toBe(24)
  view.rerender(<Connectors mode="skills" />)
  expect(rows()).toBe(5)
  expect(screen.queryByRole('button', { name: 'Remotion' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: /extensions\.categories/ }))
  const categoryList = screen.getByRole('listbox', { name: 'extensions.categories' })
  for (const category of ['development', 'design']) expect(within(categoryList).getByRole('option', { name: `connectors.category.${category}` })).toBeInTheDocument()
  for (const category of ['office', 'search', 'maps', 'data', 'finance', 'legal', 'productivity']) expect(within(categoryList).queryByRole('option', { name: `connectors.category.${category}` })).not.toBeInTheDocument()
})

it('uses unified search copy on the All tab with custom dropdown filter chips and omits redundant badges', () => {
  render(<Connectors />)
  expect(screen.getByRole('searchbox', { name: 'extensions.searchAll' })).toHaveAttribute('placeholder', 'extensions.searchAll')
  expect(screen.queryByText('extensions.pluginsSubtitle')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: /connectors\.region/ })).toHaveAttribute('aria-haspopup', 'listbox')
  expect(screen.getByRole('button', { name: /extensions\.categories/ })).toHaveAttribute('aria-haspopup', 'listbox')
  expect(screen.getByRole('button', { name: 'connectors.added' })).toHaveAttribute('aria-pressed', 'false')
  expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument()
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
  expect(screen.queryByText('connectors.kind')).not.toBeInTheDocument()
  expect(screen.queryByText('connectors.subtitle')).not.toBeInTheDocument()
})

it('uses the shared skill query and installed filter without presenting a second search or filter bar', () => {
  const skill = { ...item, id: 'test-skill', displayName: 'Selected skill', description: 'Create diagrams', collection: 'tools' as const, transport: 'skills' as const }
  useConnectorStore.setState({ items: [skill, { ...skill, id: 'another-skill', displayName: 'Another skill', description: 'Write code', installed: false }] })
  const view = render(<Connectors mode="skills" embedded externalQuery="diagrams" />)
  expect(screen.getByRole('button', { name: 'Selected skill' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Another skill' })).not.toBeInTheDocument()
  expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()
  expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument()
  expect(screen.queryByText('connectors.toolKind')).not.toBeInTheDocument()
  view.rerender(<Connectors mode="skills" embedded externalQuery="" installedFilter="installable" />)
  expect(screen.queryByRole('button', { name: 'Selected skill' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Another skill' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Another skill' }))
  expect(screen.getByRole('dialog')).toHaveTextContent('extensions.skills')
  expect(screen.getByRole('dialog')).not.toHaveTextContent('connectors.toolKind')
})

it('combines added state, region, category and search with custom dropdown chips, restores focus on Escape, and resets only filters', () => {
  useConnectorStore.setState({ items: [item, { ...remote, region: 'global', installed: true }, { ...remote, id: 'uninstalled-search', displayName: 'Uninstalled Search', region: 'global', installed: false }] })
  render(<Connectors />)
  const addedChip = screen.getByRole('button', { name: 'connectors.added' })
  const categoryChip = screen.getByRole('button', { name: /extensions\.categories/ })
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Search' } })
  fireEvent.click(addedChip)
  expect(addedChip).toHaveAttribute('aria-pressed', 'true')
  pickDropdownFilter(/connectors\.region/, 'connectors.region', 'connectors.region.global')
  pickDropdownFilter(/extensions\.categories/, 'extensions.categories', 'connectors.category.search')
  expect(screen.getByRole('button', { name: 'Remote Search' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Uninstalled Search' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'connectors.feishu.name' })).not.toBeInTheDocument()
  // Escape closes an open filter dropdown and restores focus to its chip trigger.
  fireEvent.click(categoryChip)
  expect(screen.getByRole('listbox', { name: 'extensions.categories' })).toBeInTheDocument()
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  expect(categoryChip).toHaveFocus()
  expect(categoryChip).toHaveAttribute('aria-expanded', 'false')
  fireEvent.click(screen.getByRole('button', { name: 'connectors.resetFilters' }))
  expect(addedChip).toHaveAttribute('aria-pressed', 'false')
  expect(screen.getByRole('button', { name: /connectors\.region/ })).toHaveTextContent('connectors.region.all')
  expect(categoryChip).toHaveTextContent('connectors.all')
  expect(screen.getByRole('searchbox')).toHaveValue('Search')
  expect(screen.getByRole('button', { name: 'Uninstalled Search' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'connectors.resetFilters' })).not.toBeInTheDocument()
})

it('manages all installed packages including pure skills without market filters or uninstalled entries', () => {
  const skill = { ...item, id: 'test-skill', displayName: 'Managed skill', collection: 'tools' as const, transport: 'skills' as const }
  useConnectorStore.setState({ items: [item, skill, { ...remote, installed: false }] })
  render(<Connectors management />)
  expect(screen.getByRole('button', { name: 'connectors.feishu.name' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Managed skill' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Remote Search' })).not.toBeInTheDocument()
  expect(screen.getAllByRole('button', { name: 'market.uninstall.action' })).toHaveLength(2)
  expect(screen.queryByRole('button', { name: /connectors\.region/ })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /extensions\.categories/ })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'connectors.added' })).not.toBeInTheDocument()
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Managed skill' } })
  expect(screen.queryByRole('button', { name: 'connectors.feishu.name' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Managed skill' })).toBeInTheDocument()
})

it('confirms management removal, allows cancellation and keeps unsupported installed packages removable', () => {
  useConnectorStore.setState({ items: [{ ...item, supported: false }] })
  render(<Connectors management />)
  fireEvent.click(screen.getByRole('button', { name: 'market.uninstall.action' }))
  expect(screen.getByRole('dialog')).toHaveTextContent('connectors.removeInfo')
  expect(perform).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }))
  expect(perform).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'market.uninstall.action' }))
  fireEvent.click(screen.getByRole('button', { name: 'connectors.continue' }))
  expect(perform).toHaveBeenCalledWith('feishu', 'remove', { acknowledgeSharedCredentials: true })
})

it('keeps active installs visible for cancellation and protects pending removals from duplicate clicks', () => {
  useConnectorStore.setState({ items: [{ ...remote, installed: false, operation: { id: 'op', kind: 'prepare', phase: 'downloading', startedAt: '' } }, item], pending: { feishu: true } })
  render(<Connectors management />)
  expect(screen.getByRole('button', { name: 'Remote Search' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'market.uninstall.action' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Remote Search' }))
  fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }))
  expect(perform).toHaveBeenCalledWith('remote-search', 'cancel')
})

it('keeps an empty management list scoped to installed packages without a market reset', () => {
  useConnectorStore.setState({ items: [{ ...item, installed: false }] })
  render(<Connectors management />)
  expect(screen.getByText('connectors.emptyAdded')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'connectors.resetFilters' })).not.toBeInTheDocument()
})

it('distinguishes a management search miss from having no installed packages', () => {
  render(<Connectors management />)
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'missing-service' } })
  expect(screen.getByText('connectors.emptySearch')).toBeInTheDocument()
  expect(screen.queryByText('connectors.emptyAdded')).not.toBeInTheDocument()
})

it('colors each card status with the shared status vocabulary, never the brand', () => {
  // Usable = success, needs the user = warning, broken = danger, working = info.
  const cases: Array<[Partial<ConnectorDto>, string]> = [
    [{ status: 'ready', connection: 'connected' }, 'success'],
    [{ status: 'needs-auth' }, 'warning'],
    [{ status: 'error' }, 'error'],
    [{ status: 'authorizing', operation: { id: 'op', kind: 'authenticate', phase: 'waiting', startedAt: '' } }, 'info'],
  ]
  for (const [patch, tone] of cases) {
    useConnectorStore.setState({ items: [{ ...item, ...patch } as ConnectorDto] })
    const view = render(<Connectors />)
    const status = screen.getByText(`connectors.status.${patch.status}`)
    expect(status.className).toContain(`bg-[var(--color-${tone}-container)]`)
    expect(status.className).not.toContain('brand')
    view.unmount()
  }
})

it('renders custom and third-party plugin badges, filters by scopeFilter, and approves custom connector trust', async () => {
  const approveTrust = vi.fn(async () => ({ ...item, id: 'custom-wiki', source: 'custom' as const, trustState: 'trusted' as const }))
  const customItem: ConnectorDto = {
    ...remote,
    id: 'custom-wiki',
    displayName: 'Custom Wiki',
    pluginId: 'custom-wiki@haha-custom',
    source: 'custom',
    customKind: 'mcp-remote',
    mcpTransport: 'http',
    endpoint: 'http://wiki.internal/mcp',
    trustState: 'approval-required',
    configHash: 'sha256-test123',
    editable: true,
    removable: true,
    setupFields: undefined,
  }
  const pluginItem: ConnectorDto = {
    ...remote,
    id: 'plugin-sentry',
    displayName: 'Sentry Plugin',
    pluginId: 'sentry@team',
    source: 'plugin',
    setupFields: undefined,
  }
  useConnectorStore.setState({ items: [customItem, pluginItem], approveTrust })

  const view = render(<Connectors scopeFilter="connectors" />)
  expect(screen.getByRole('button', { name: 'Custom Wiki' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Sentry Plugin' })).not.toBeInTheDocument()
  expect(screen.getByText('connectors.source.custom')).toBeInTheDocument()
  expect(screen.getByText('connectors.trust.approvalRequired')).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'Custom Wiki' }))
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'connectors.trust.approve' }))
  })
  expect(approveTrust).toHaveBeenCalledWith('custom-wiki', 'sha256-test123')

  view.rerender(<Connectors scopeFilter="plugins" />)
  expect(screen.getByRole('button', { name: 'Sentry Plugin' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Custom Wiki' })).not.toBeInTheDocument()
  expect(screen.getByText('connectors.source.plugin')).toBeInTheDocument()
})

it('renders no duplicate h1 and manages third-party plugins directly with enable/disable, uninstall, and localized settings fallback', async () => {
  const enableSpy = vi.spyOn(pluginsApi, 'enable').mockResolvedValue({ ok: true, message: 'enabled' })
  const disableSpy = vi.spyOn(pluginsApi, 'disable').mockResolvedValue({ ok: true, message: 'disabled' })
  const uninstallSpy = vi.spyOn(pluginsApi, 'uninstall').mockResolvedValue({ ok: true, message: 'uninstalled' })
  const reloadSpy = vi.spyOn(pluginsApi, 'reload').mockResolvedValue({
    ok: true,
    summary: { enabled: 1, skills: 1, errors: 0 },
  } as never)
  const fetchPluginsSpy = vi.spyOn(usePluginStore.getState(), 'fetchPlugins').mockResolvedValue(undefined)
  const fetchPluginDetailSpy = vi.spyOn(usePluginStore.getState(), 'fetchPluginDetail').mockResolvedValue(undefined)

  const pluginItem: ConnectorDto = {
    ...remote,
    id: 'plugin:sentry@team',
    displayName: 'Sentry Plugin',
    pluginId: 'sentry@team',
    pluginScope: 'user',
    pluginMarketplace: 'team-market',
    source: 'plugin',
    enabled: true,
    installed: true,
    status: 'configured',
    connection: 'connected',
    setupFields: undefined,
  }
  useConnectorStore.setState({ items: [pluginItem] })

  try {
    render(<Connectors management scopeFilter="plugins" />)
    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument()

    // Direct Disable in management card.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'settings.plugins.disable' }))
    })
    expect(disableSpy).toHaveBeenCalledWith({ id: 'sentry@team', scope: 'user', cwd: undefined })
    expect(refresh).toHaveBeenCalled()
    expect(fetchPluginsSpy).toHaveBeenCalled()

    // Direct Enable when plugin is disabled.
    act(() => {
      useConnectorStore.setState({ items: [{ ...pluginItem, enabled: false, status: 'disabled', connection: 'disconnected' }] })
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'settings.plugins.enable' }))
    })
    expect(enableSpy).toHaveBeenCalledWith({ id: 'sentry@team', scope: 'user', cwd: undefined })

    // Open detail modal and verify localized sidebar.settings tab title on secondary manage link.
    fireEvent.click(screen.getByRole('button', { name: 'Sentry Plugin' }))
    fireEvent.click(screen.getByRole('button', { name: 'connectors.detail.managePlugin' }))
    expect(mocks.open).toHaveBeenCalledWith('__settings__', 'sidebar.settings', 'settings')
    expect(fetchPluginDetailSpy).toHaveBeenCalledWith('sentry@team', undefined)

    // Direct Uninstall with ConfirmDialog from management card.
    fireEvent.click(screen.getByRole('button', { name: 'settings.plugins.uninstall' }))
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('settings.plugins.confirmUninstall')
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'settings.plugins.uninstall' }))
    })
    expect(uninstallSpy).toHaveBeenCalledWith({
      id: 'sentry@team',
      scope: 'user',
      keepData: false,
      cwd: undefined,
    })
    expect(reloadSpy).toHaveBeenCalled()
  } finally {
    enableSpy.mockRestore()
    disableSpy.mockRestore()
    uninstallSpy.mockRestore()
    reloadSpy.mockRestore()
    fetchPluginsSpy.mockRestore()
    fetchPluginDetailSpy.mockRestore()
  }
})

it('routes project-scoped plugin actions with pluginProjectPath, preserves non-sensitive config on save, and matches sr-only heading to scopeFilter', async () => {
  const disableSpy = vi.spyOn(pluginsApi, 'disable').mockResolvedValue({ ok: true, message: 'disabled' })
  const uninstallSpy = vi.spyOn(pluginsApi, 'uninstall').mockResolvedValue({ ok: true, message: 'uninstalled' })
  const saveOptionsSpy = vi.spyOn(pluginsApi, 'savePluginOptions').mockResolvedValue({
    pluginId: 'lint-helper@corp',
    fields: [],
    values: {},
    configuredSecretKeys: ['apiToken'],
  })
  const reloadSpy = vi.spyOn(pluginsApi, 'reload').mockResolvedValue({
    ok: true,
    summary: { enabled: 1, skills: 1, errors: 0 },
  } as never)
  const fetchPluginsSpy = vi.spyOn(usePluginStore.getState(), 'fetchPlugins').mockResolvedValue(undefined)
  const fetchPluginDetailSpy = vi.spyOn(usePluginStore.getState(), 'fetchPluginDetail').mockResolvedValue(undefined)

  const projectPlugin: ConnectorDto = {
    ...remote,
    id: 'plugin:lint-helper@corp',
    displayName: 'Lint Helper',
    pluginId: 'lint-helper@corp',
    pluginScope: 'project',
    pluginProjectPath: '/workspace/proj-alpha',
    pluginMarketplace: 'corp-market',
    source: 'plugin',
    collection: 'tools',
    transport: 'skills',
    enabled: true,
    installed: true,
    status: 'needs-auth',
    connection: 'needs-auth',
    setupFields: undefined,
    userConfigFields: [
      { key: 'apiToken', title: 'API Token', type: 'string', sensitive: true, required: true },
      { key: 'envName', title: 'Environment', type: 'string', required: false },
    ],
    configuredFields: { envName: 'staging' },
  }
  const unscopedPlugin: ConnectorDto = {
    ...projectPlugin,
    id: 'plugin:unscoped@corp',
    displayName: 'Unscoped Plugin',
    pluginId: 'unscoped@corp',
    pluginScope: undefined,
    pluginProjectPath: undefined,
  }
  useConnectorStore.setState({ items: [projectPlugin, unscopedPlugin] })

  try {
    const view = render(<Connectors scopeFilter="connectors" />)
    expect(screen.getByRole('heading', { level: 2, name: 'extensions.connectors' })).toBeInTheDocument()

    view.rerender(<Connectors management scopeFilter="plugins" />)
    expect(screen.getByRole('heading', { level: 2, name: 'extensions.plugins' })).toBeInTheDocument()
    // Non-MCP plugin in needs-auth reports real needs-auth status, not skillsPending.
    expect(screen.getAllByText('connectors.status.needs-auth')).toHaveLength(2)
    expect(screen.queryByText('connectors.skillsPending')).not.toBeInTheDocument()

    // Disable passes project scope & pluginProjectPath.
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'settings.plugins.disable' })[0]!)
    })
    expect(disableSpy).toHaveBeenCalledWith({
      id: 'lint-helper@corp',
      scope: 'project',
      cwd: '/workspace/proj-alpha',
    })

    // Save plugin options passes cwd and clears only sensitive field while keeping non-sensitive input.
    fireEvent.click(screen.getByRole('button', { name: 'Lint Helper' }))
    fireEvent.click(screen.getByRole('tab', { name: 'connectors.tabs.connection' }))
    fireEvent.change(screen.getByLabelText(/API Token/), { target: { value: 'secret-token-123' } })
    fireEvent.change(screen.getByLabelText(/Environment/), { target: { value: 'prod' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'settings.plugins.optionsSave' }))
    })
    expect(saveOptionsSpy).toHaveBeenCalledWith({
      id: 'lint-helper@corp',
      values: { apiToken: 'secret-token-123', envName: 'prod' },
      cwd: '/workspace/proj-alpha',
    })
    expect(screen.getByLabelText(/API Token/)).toHaveValue('')
    expect(screen.getByLabelText(/Environment/)).toHaveValue('prod')

    // Secondary manage link forwards pluginProjectPath cwd.
    fireEvent.click(screen.getByRole('button', { name: 'connectors.detail.managePlugin' }))
    expect(fetchPluginDetailSpy).toHaveBeenCalledWith('lint-helper@corp', '/workspace/proj-alpha')

    // Unscoped plugin uninstall defaults scope to 'user' (never undefined).
    fireEvent.click(screen.getAllByRole('button', { name: 'settings.plugins.uninstall' })[1]!)
    const dialog = screen.getByRole('dialog')
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'settings.plugins.uninstall' }))
    })
    expect(uninstallSpy).toHaveBeenCalledWith({
      id: 'unscoped@corp',
      scope: 'user',
      keepData: false,
      cwd: undefined,
    })
  } finally {
    disableSpy.mockRestore()
    uninstallSpy.mockRestore()
    saveOptionsSpy.mockRestore()
    reloadSpy.mockRestore()
    fetchPluginsSpy.mockRestore()
    fetchPluginDetailSpy.mockRestore()
  }
})
