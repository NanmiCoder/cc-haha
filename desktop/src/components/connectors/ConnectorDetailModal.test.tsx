import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConnectorDetailModal } from './ConnectorDetailModal'
import type { ConnectorDto } from '@/types/connector'

vi.mock('@/i18n', () => ({ useTranslation: () => (key: string) => key }))

afterEach(cleanup)

const customConnector: ConnectorDto = {
  id: 'intranet-crm',
  displayName: 'Intranet CRM',
  description: 'Query internal CRM accounts',
  pluginId: 'intranet-crm@haha-custom',
  packageName: 'intranet-crm',
  version: '1.0.0',
  homepage: '',
  credentialMode: 'isolated',
  platforms: ['darwin-arm64'],
  transport: 'mcp',
  source: 'custom',
  customKind: 'mcp-remote',
  mcpTransport: 'http',
  endpoint: 'http://crm.internal/mcp',
  trustState: 'approval-required',
  configHash: 'sha256-abcdef0123456789',
  editable: true,
  removable: true,
  supported: true,
  installed: true,
  enabled: false,
  connection: 'disconnected',
  runtime: 'missing',
  status: 'needs-auth',
  authType: 'api-key',
  userConfigFields: [
    { key: 'apiKey', title: 'CRM Token', type: 'string', sensitive: true, required: true },
    { key: 'region', title: 'Region', type: 'string', options: ['cn', 'us'], required: true },
  ],
  tools: [
    { name: 'get_customer', description: 'Lookup customer', enabled: true, readOnly: true },
    { name: 'update_customer', description: 'Update customer', enabled: true, destructive: true },
  ],
  skills: [{ name: 'crm-guide', description: 'How to query CRM safely' }],
  skillMarkdown: '# CRM Guide\nAlways check customer ID first.',
}

function renderModal(overrides: Partial<React.ComponentProps<typeof ConnectorDetailModal>> = {}) {
  return render(
    <ConnectorDetailModal
      detail={customConnector}
      open
      mode="plugins"
      error={null}
      localError={null}
      pending={false}
      starting={false}
      configuration={{}}
      invalidFields={{}}
      name={(item) => item.displayName || item.id}
      nativeText={(item, field) => (field === 'name' ? item.displayName || item.id : item.description || '')}
      isTool={() => false}
      statusLabel={() => 'Needs approval'}
      statusTone={() => 'warning'}
      phaseLabel={(p) => p}
      onClose={vi.fn()}
      onConfigChange={vi.fn()}
      onRequestAction={vi.fn()}
      onDirectAction={vi.fn()}
      onStart={vi.fn()}
      onOpenUrl={vi.fn()}
      onApproveTrust={vi.fn().mockResolvedValue(undefined)}
      onToggleTool={vi.fn().mockResolvedValue(undefined)}
      onEditCustom={vi.fn()}
      onDeleteCustom={vi.fn()}
      {...overrides}
    />,
  )
}

describe('ConnectorDetailModal', () => {
  it('displays trust approval banner with SHA-256 fingerprint without duplicating the status badge', async () => {
    const onApproveTrust = vi.fn().mockResolvedValue(undefined)
    renderModal({ onApproveTrust, statusLabel: () => 'connectors.trust.approvalRequired' })

    expect(screen.getAllByText('connectors.trust.approvalRequired')).toHaveLength(1)
    expect(screen.getByText('connectors.trust.bannerTitle')).toBeInTheDocument()
    expect(screen.getByText(/sha256-abcdef0123456789/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'common.copy' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'connectors.trust.approve' }))
    await waitFor(() => expect(onApproveTrust).toHaveBeenCalledWith(customConnector))
  })

  it('switches across Overview, Connection & Auth, Tools, and Skills tabs without duplicating forms or showing Save on non-connection tabs', async () => {
    const onToggleTool = vi.fn().mockResolvedValue(undefined)
    const trusted = { ...customConnector, trustState: 'trusted' as const, status: 'ready' as const, connection: 'connected' as const }
    renderModal({ detail: trusted, onToggleTool })

    // Overview shows quick link to Connection & Auth rather than duplicating the form or Save button.
    expect(screen.queryByLabelText(/CRM Token/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'connectors.saveAndVerify' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'connectors.detail.configureConnection' }))
    expect(screen.getByText('http://crm.internal/mcp')).toBeInTheDocument()
    expect(screen.getByLabelText(/CRM Token/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'connectors.saveAndVerify' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: /connectors\.tabs\.tools/ }))
    expect(screen.queryByRole('button', { name: 'connectors.saveAndVerify' })).not.toBeInTheDocument()
    const toggle = screen.getByRole('switch', { name: 'update_customer' })
    fireEvent.click(toggle)
    await waitFor(() => expect(onToggleTool).toHaveBeenCalledWith(trusted, 'update_customer', false))

    fireEvent.click(screen.getByRole('tab', { name: 'connectors.tabs.skills' }))
    expect(screen.queryByRole('button', { name: 'connectors.saveAndVerify' })).not.toBeInTheDocument()
    expect(screen.getByText('crm-guide')).toBeInTheDocument()
    expect(screen.getByText(/Always check customer ID first/)).toBeInTheDocument()
  })

  it('exposes Edit and Delete actions for editable and removable custom connectors', () => {
    const onEditCustom = vi.fn()
    const onDeleteCustom = vi.fn()
    renderModal({ onEditCustom, onDeleteCustom })

    fireEvent.click(screen.getByRole('button', { name: 'connectors.detail.edit' }))
    expect(onEditCustom).toHaveBeenCalledWith(customConnector)

    fireEvent.click(screen.getByRole('button', { name: 'connectors.detail.delete' }))
    expect(onDeleteCustom).toHaveBeenCalledWith(customConnector)
  })

  it('routes third-party plugin connectors to plugin options/settings instead of connector lifecycle actions', async () => {
    const onSavePluginOptions = vi.fn().mockResolvedValue(undefined)
    const onManagePlugin = vi.fn()
    const pluginConnector: ConnectorDto = {
      ...customConnector,
      id: 'plugin:sentry@team',
      pluginId: 'sentry@team',
      source: 'plugin',
      trustState: undefined,
      editable: false,
      removable: false,
      installed: true,
      enabled: true,
      status: 'ready',
      connection: 'connected',
    }
    renderModal({
      detail: pluginConnector,
      configuration: { region: 'cn' },
      onSavePluginOptions,
      onManagePlugin,
    })

    expect(screen.queryByRole('button', { name: 'connectors.action.deactivate' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'connectors.action.remove' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'connectors.saveAndVerify' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'settings.plugins.optionsSave' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'connectors.detail.managePlugin' }))
    expect(onManagePlugin).toHaveBeenCalledWith(pluginConnector)

    fireEvent.click(screen.getByRole('tab', { name: 'connectors.tabs.connection' }))
    expect(screen.queryByRole('button', { name: 'connectors.detail.oauthAuthorize' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'connectors.detail.testConnection' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'settings.plugins.optionsSave' }))
    await waitFor(() => expect(onSavePluginOptions).toHaveBeenCalledWith(pluginConnector))
  })

  it('hides OAuth Authorize in Connection tab until a connector is installed', () => {
    const uninstalledOauth: ConnectorDto = {
      ...customConnector,
      source: 'builtin',
      trustState: undefined,
      installed: false,
      status: 'not-installed',
      authType: 'oauth',
      userConfigFields: undefined,
    }
    renderModal({ detail: uninstalledOauth })

    fireEvent.click(screen.getByRole('tab', { name: 'connectors.tabs.connection' }))
    expect(screen.queryByRole('button', { name: 'connectors.detail.oauthAuthorize' })).not.toBeInTheDocument()
  })

  it('auto-jumps to Connection & Auth on validation error without locking the user out of other tabs, and omits empty Example heading', () => {
    const trusted = { ...customConnector, trustState: 'trusted' as const }
    const { rerender } = renderModal({
      detail: trusted,
      nativeText: (item, field) => (field === 'example' ? '   ' : item.description || item.id),
      invalidFields: {},
    })

    // Empty/whitespace example must not render an orphaned heading.
    expect(screen.queryByText('connectors.example')).not.toBeInTheDocument()

    // Validation errors auto-switch to Connection & Auth.
    rerender(
      <ConnectorDetailModal
        detail={trusted}
        open
        mode="plugins"
        error={null}
        localError={null}
        pending={false}
        starting={false}
        configuration={{}}
        invalidFields={{ apiKey: 'Required' }}
        name={(item) => item.displayName || item.id}
        nativeText={(item, field) => (field === 'example' ? '   ' : item.description || item.id)}
        isTool={() => false}
        statusLabel={() => 'Needs auth'}
        statusTone={() => 'warning'}
        phaseLabel={(p) => p}
        onClose={vi.fn()}
        onConfigChange={vi.fn()}
        onRequestAction={vi.fn()}
        onDirectAction={vi.fn()}
        onStart={vi.fn()}
        onOpenUrl={vi.fn()}
        onApproveTrust={vi.fn().mockResolvedValue(undefined)}
        onToggleTool={vi.fn().mockResolvedValue(undefined)}
      />,
    )
    expect(screen.getByLabelText(/CRM Token/)).toHaveAttribute('aria-invalid', 'true')

    // User can still switch back to Overview without being snapped back to Connection & Auth.
    fireEvent.click(screen.getByRole('tab', { name: 'connectors.tabs.overview' }))
    expect(screen.getByRole('tab', { name: 'connectors.tabs.overview' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByLabelText(/CRM Token/)).not.toBeInTheDocument()
  })
})
