import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
      nativeText={(item, field) => (
        field === 'name'
          ? item.displayName || item.id
          : field === 'credentialHint'
            ? item.credentialHint || ''
            : item.description || ''
      )}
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

  it('recovers a built-in CLI connector in error state without dead-end loops, hidden errors, or raw pluginId leaks', () => {
    const onRequestAction = vi.fn()
    const feishuError: ConnectorDto = {
      id: 'feishu',
      displayName: '飞书',
      description: 'Feishu workplace collaboration',
      pluginId: 'office-feishu@haha-connectors',
      packageName: '@larksuite/cli',
      version: '1.0.95',
      installedVersion: '1.0.95',
      homepage: 'https://github.com/larksuite/cli',
      credentialMode: 'shared',
      platforms: ['darwin-arm64'],
      transport: 'cli',
      source: 'builtin',
      supported: true,
      installed: true,
      enabled: false,
      connection: 'needs-auth',
      runtime: 'error',
      status: 'error',
      failedPhase: 'check',
      error: 'Connector setup failed. Retry or check the connection.',
    }

    renderModal({ detail: feishuError, onRequestAction, statusLabel: () => 'connectors.status.error' })

    // Overview: BOTH Connect account and Check connection are exposed, error is localized, raw pluginId is never leaked.
    expect(screen.getByRole('button', { name: 'connectors.action.authenticate' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'connectors.action.check' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('connectors.error.setupFailed')
    expect(screen.getByRole('dialog')).not.toHaveTextContent('office-feishu@haha-connectors')
    expect(screen.getByText('connectors.detail.builtinCompanionSkills')).toBeInTheDocument()

    // Connection & Auth tab: keeps error visible, shows CLI guidance and Connect account, avoids duplicate Test connection.
    fireEvent.click(screen.getByRole('tab', { name: 'connectors.tabs.connection' }))
    expect(screen.getByRole('alert')).toHaveTextContent('connectors.error.setupFailed')
    expect(screen.getByText('connectors.detail.cliConnectionHint')).toBeInTheDocument()
    expect(screen.getByText('connectors.detail.cliNeedsAuthHint')).toBeInTheDocument()
    expect(screen.getByText('@larksuite/cli (1.0.95)')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'connectors.action.authenticate' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'connectors.action.check' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'connectors.detail.testConnection' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'connectors.action.authenticate' }))
    expect(onRequestAction).toHaveBeenCalledWith(feishuError, 'authenticate', true)

    fireEvent.click(screen.getByRole('button', { name: 'connectors.action.check' }))
    expect(onRequestAction).toHaveBeenCalledWith(feishuError, 'check', true)
  })

  it('preserves specific backend error messages verbatim instead of replacing them with the generic fallback', () => {
    const feishuSpecificError: ConnectorDto = {
      ...customConnector,
      id: 'feishu',
      pluginId: 'office-feishu@haha-connectors',
      source: 'builtin',
      transport: 'cli',
      trustState: undefined,
      userConfigFields: undefined,
      status: 'error',
      failedPhase: 'checking',
      error: 'lark-cli: user token expired, please run auth login',
    }
    renderModal({ detail: feishuSpecificError })

    expect(screen.getByRole('alert')).toHaveTextContent('lark-cli: user token expired, please run auth login')
    expect(screen.getByRole('alert')).not.toHaveTextContent('connectors.error.setupFailed')
  })

  it('supports direct enable/disable, uninstall, and component summary display for third-party plugins', async () => {
    const onTogglePlugin = vi.fn().mockResolvedValue(undefined)
    const onUninstallPlugin = vi.fn()
    const onManagePlugin = vi.fn()
    const pluginItem: ConnectorDto = {
      ...customConnector,
      id: 'plugin:code-review@official',
      displayName: 'Code Review',
      pluginId: 'code-review@official',
      source: 'plugin',
      trustState: undefined,
      editable: false,
      removable: false,
      installed: true,
      enabled: true,
      status: 'configured',
      connection: 'connected',
      userConfigFields: undefined,
      tools: undefined,
      endpoint: undefined,
      pluginScope: 'user',
      pluginMarketplace: 'claude-plugins-official',
      pluginComponents: {
        skills: 2,
        commands: 3,
        agents: 1,
        hooks: 1,
        mcpServers: 0,
        lspServers: 1,
      },
    }

    const { rerender } = renderModal({
      detail: pluginItem,
      onTogglePlugin,
      onUninstallPlugin,
      onManagePlugin,
    })

    expect(screen.getAllByText('claude-plugins-official')).toHaveLength(1)
    expect(screen.getByText('settings.plugins.scope.user')).toBeInTheDocument()
    expect(screen.getByText('settings.plugins.capability.skills')).toBeInTheDocument()
    expect(screen.getByText('connectors.detail.pluginComponent.commands')).toBeInTheDocument()
    expect(screen.getByText('settings.plugins.capability.agents')).toBeInTheDocument()
    expect(screen.getByText('connectors.detail.pluginComponent.hooks')).toBeInTheDocument()
    expect(screen.getByText('connectors.detail.pluginComponent.lspServers')).toBeInTheDocument()
    expect(screen.getByRole('dialog')).not.toHaveTextContent('code-review@official')

    fireEvent.click(screen.getByRole('button', { name: 'settings.plugins.disable' }))
    await waitFor(() => expect(onTogglePlugin).toHaveBeenCalledWith(pluginItem, false))

    fireEvent.click(screen.getByRole('button', { name: 'settings.plugins.uninstall' }))
    expect(onUninstallPlugin).toHaveBeenCalledWith(pluginItem)

    // Disabled plugin switches button to Enable.
    rerender(
      <ConnectorDetailModal
        detail={{ ...pluginItem, enabled: false, status: 'disabled', connection: 'disconnected' }}
        open
        mode="plugins"
        error={null}
        localError={null}
        pending={false}
        starting={false}
        configuration={{}}
        invalidFields={{}}
        name={(item) => item.displayName || item.id}
        nativeText={(item, field) => (
        field === 'name'
          ? item.displayName || item.id
          : field === 'credentialHint'
            ? item.credentialHint || ''
            : item.description || ''
      )}
        isTool={() => false}
        statusLabel={() => 'Disabled'}
        statusTone={() => 'neutral'}
        phaseLabel={(p) => p}
        onClose={vi.fn()}
        onConfigChange={vi.fn()}
        onRequestAction={vi.fn()}
        onDirectAction={vi.fn()}
        onStart={vi.fn()}
        onOpenUrl={vi.fn()}
        onApproveTrust={vi.fn().mockResolvedValue(undefined)}
        onToggleTool={vi.fn().mockResolvedValue(undefined)}
        onTogglePlugin={onTogglePlugin}
        onUninstallPlugin={onUninstallPlugin}
        onManagePlugin={onManagePlugin}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'settings.plugins.enable' }))
    await waitFor(() => expect(onTogglePlugin).toHaveBeenCalledWith(expect.objectContaining({ id: pluginItem.id }), true))
  })

  it('exposes userConfig form and Save settings for non-MCP third-party plugins even when collection=tools/transport=skills', async () => {
    const onSavePluginOptions = vi.fn().mockResolvedValue(undefined)
    const nonMcpPlugin: ConnectorDto = {
      ...customConnector,
      id: 'plugin:workflow-pack@team',
      displayName: 'Workflow Pack',
      pluginId: 'workflow-pack@team',
      source: 'plugin',
      collection: 'tools',
      transport: 'skills',
      trustState: undefined,
      endpoint: undefined,
      tools: undefined,
      enabled: true,
      installed: true,
      status: 'needs-auth',
      connection: 'needs-auth',
      userConfigFields: [{ key: 'workspaceId', title: 'Workspace ID', type: 'string', required: true }],
    }

    renderModal({
      detail: nonMcpPlugin,
      isTool: (item) => item.collection === 'tools' || item.transport === 'skills',
      configuration: { workspaceId: 'ws-42' },
      onSavePluginOptions,
    })

    // Overview offers direct jump to configure connection despite collection=tools.
    fireEvent.click(screen.getByRole('button', { name: 'connectors.detail.configureConnection' }))
    expect(screen.getByLabelText(/Workspace ID/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'settings.plugins.optionsSave' }))
    await waitFor(() => expect(onSavePluginOptions).toHaveBeenCalledWith(nonMcpPlugin))
  })

  it('omits OAuth authorize on mcp-stdio and unauthenticated http-api, avoids duplicate auth buttons on OAuth MCP, and guards mid-operation actions', () => {
    const stdioCustom: ConnectorDto = {
      ...customConnector,
      customKind: 'mcp-stdio',
      mcpTransport: 'stdio',
      endpoint: undefined,
      command: 'npx',
      args: ['-y', 'demo-mcp'],
      trustState: 'trusted',
      authType: 'none',
      userConfigFields: undefined,
      status: 'needs-auth',
      connection: 'needs-auth',
    }
    const view = renderModal({ detail: stdioCustom })
    fireEvent.click(screen.getByRole('tab', { name: 'connectors.tabs.connection' }))
    expect(screen.queryByRole('button', { name: 'connectors.detail.oauthAuthorize' })).not.toBeInTheDocument()

    // Unauthenticated http-api with no configFields must never show OAuth authorize.
    const unauthHttpApi: ConnectorDto = {
      ...stdioCustom,
      id: 'intranet-status-api',
      customKind: 'http-api',
      mcpTransport: undefined,
      command: undefined,
      httpApi: { baseUrl: 'http://status.internal', endpoints: [] },
    }
    view.rerender(
      <ConnectorDetailModal
        detail={unauthHttpApi}
        open
        mode="plugins"
        error={null}
        localError={null}
        pending={false}
        starting={false}
        configuration={{}}
        invalidFields={{}}
        name={(item) => item.displayName || item.id}
        nativeText={(item, field) => (
        field === 'name'
          ? item.displayName || item.id
          : field === 'credentialHint'
            ? item.credentialHint || ''
            : item.description || ''
      )}
        isTool={() => false}
        statusLabel={() => 'Configured'}
        statusTone={() => 'success'}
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
    expect(screen.queryByRole('button', { name: 'connectors.detail.oauthAuthorize' })).not.toBeInTheDocument()

    // Installed OAuth MCP on Connection tab shows ONE primary OAuth button (suppresses duplicate footer connectService).
    const oauthMcp: ConnectorDto = {
      ...customConnector,
      id: 'notion',
      source: 'builtin',
      trustState: undefined,
      authType: 'oauth',
      userConfigFields: undefined,
      status: 'needs-auth',
      connection: 'needs-auth',
    }
    view.rerender(
      <ConnectorDetailModal
        detail={oauthMcp}
        open
        mode="plugins"
        error={null}
        localError={null}
        pending={false}
        starting={false}
        configuration={{}}
        invalidFields={{}}
        name={(item) => item.displayName || item.id}
        nativeText={(item, field) => (
        field === 'name'
          ? item.displayName || item.id
          : field === 'credentialHint'
            ? item.credentialHint || ''
            : item.description || ''
      )}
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
    fireEvent.click(screen.getByRole('tab', { name: 'connectors.tabs.connection' }))
    expect(screen.getByRole('button', { name: 'connectors.detail.oauthAuthorize' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'connectors.connectService' })).not.toBeInTheDocument()

    // Active operation hides action buttons (preventing 409 conflicts) while keeping Cancel available.
    const inFlight: ConnectorDto = {
      ...oauthMcp,
      status: 'authorizing',
      operation: { id: 'op-1', kind: 'authenticate', phase: 'authorizing', startedAt: '2026-12-09T00:00:00Z' },
    }
    view.rerender(
      <ConnectorDetailModal
        detail={inFlight}
        open
        mode="plugins"
        error={null}
        localError={null}
        pending={false}
        starting={false}
        configuration={{}}
        invalidFields={{}}
        name={(item) => item.displayName || item.id}
        nativeText={(item, field) => (
        field === 'name'
          ? item.displayName || item.id
          : field === 'credentialHint'
            ? item.credentialHint || ''
            : item.description || ''
      )}
        isTool={() => false}
        statusLabel={() => 'Authorizing'}
        statusTone={() => 'info'}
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
    expect(screen.queryByRole('button', { name: 'connectors.detail.oauthAuthorize' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'connectors.detail.testConnection' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'common.cancel' })).toBeInTheDocument()
  })

  it('keeps #connector-error and detail.error visible across tools and skills tabs so aria-describedby never dangles', () => {
    const trustedWithError: ConnectorDto = {
      ...customConnector,
      trustState: 'trusted',
      status: 'error',
      failedPhase: 'checking',
      error: 'Upstream 503',
    }
    renderModal({ detail: trustedWithError, localError: 'Network error' })

    fireEvent.click(screen.getByRole('tab', { name: /connectors\.tabs\.tools/ }))
    expect(document.getElementById('connector-error')).toBeInTheDocument()
    expect(screen.getByText('Upstream 503')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: 'connectors.tabs.skills' }))
    expect(document.getElementById('connector-error')).toBeInTheDocument()
    expect(screen.getByText('Upstream 503')).toBeInTheDocument()
  })

  it('defensively treats native feishu DTO with omitted transport as CLI on both Overview and Connection tabs', () => {
    const feishuOmittedTransport: ConnectorDto = {
      id: 'feishu',
      displayName: '飞书',
      description: 'Feishu workplace collaboration',
      pluginId: 'office-feishu@haha-connectors',
      packageName: '@larksuite/cli',
      version: '1.0.95',
      installedVersion: '1.0.95',
      homepage: 'https://github.com/larksuite/cli',
      credentialMode: 'shared',
      platforms: ['darwin-arm64'],
      transport: undefined,
      source: 'builtin',
      supported: true,
      installed: true,
      enabled: false,
      connection: 'needs-auth',
      runtime: 'missing',
      status: 'needs-auth',
    }

    renderModal({ detail: feishuOmittedTransport, statusLabel: () => 'connectors.status.needs-auth' })

    // Overview shows BOTH Connect account and Check connection.
    expect(screen.getByRole('button', { name: 'connectors.action.authenticate' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'connectors.action.check' })).toBeInTheDocument()

    // Connection & Auth tab renders CLI account/package rows and CLI guidance.
    fireEvent.click(screen.getByRole('tab', { name: 'connectors.tabs.connection' }))
    expect(screen.getByText('@larksuite/cli (1.0.95)')).toBeInTheDocument()
    expect(screen.getByText('connectors.detail.cliConnectionHint')).toBeInTheDocument()
    expect(screen.getByText('connectors.detail.cliNeedsAuthHint')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'connectors.action.authenticate' })).toBeInTheDocument()
    expect(screen.queryByText('connectors.detail.noConnectionSettings')).not.toBeInTheDocument()
  })

  it('omits duplicate plugin badge and misleading remote-service copy for non-MCP third-party plugins', () => {
    const nonMcpPlugin: ConnectorDto = {
      ...customConnector,
      id: 'plugin:commands-only@local-mkt',
      displayName: 'Commands Only Pack',
      description: 'Adds custom slash commands and hooks',
      pluginId: 'commands-only@local-mkt',
      source: 'plugin',
      collection: 'tools',
      transport: 'skills',
      trustState: undefined,
      endpoint: undefined,
      command: undefined,
      tools: undefined,
      userConfigFields: undefined,
      requirements: undefined,
      installed: true,
      enabled: true,
      status: 'configured',
      connection: 'connected',
      pluginScope: 'user',
      pluginMarketplace: 'local-mkt',
      pluginComponents: {
        skills: 0,
        commands: 1,
        agents: 0,
        hooks: 1,
        mcpServers: 0,
        lspServers: 0,
      },
    }

    renderModal({
      detail: nonMcpPlugin,
      nativeText: (item, field) => {
        if (field === 'name') return item.displayName || item.id
        if (field === 'description') return item.description || ''
        if (field === 'requirements') return ''
        return ''
      },
      statusLabel: () => 'connectors.status.configured',
    })

    // Only one plugin badge in the Overview status row (no duplicate plain text + outline badge).
    const statusRow = screen.getByText('connectors.status.configured').parentElement!
    expect(within(statusRow).getAllByText('connectors.source.plugin')).toHaveLength(1)
    expect(screen.queryByText('connectors.remoteRequirements')).not.toBeInTheDocument()
    expect(screen.queryByText('connectors.isolated')).not.toBeInTheDocument()
    expect(screen.queryByText('connectors.localVerification')).not.toBeInTheDocument()
  })

  it('offers one-click OAuth add for dual-auth built-in connectors and reveals API key guide + direct URL when switched', () => {
    const onOpenUrl = vi.fn()
    const onRequestAction = vi.fn()
    const onAuthModeChange = vi.fn()
    const cloudflare: ConnectorDto = {
      ...customConnector,
      id: 'cloudflare',
      displayName: 'Cloudflare',
      source: 'builtin',
      customKind: undefined,
      trustState: undefined,
      editable: false,
      removable: false,
      installed: false,
      enabled: false,
      status: 'not-installed',
      connection: 'disconnected',
      authType: 'oauth',
      selectedAuthMode: 'oauth',
      availableAuthModes: ['oauth', 'api-key'],
      endpoint: 'https://mcp.cloudflare.com/mcp',
      authEndpoints: {
        oauth: 'https://mcp.cloudflare.com/mcp',
        'api-key': 'https://mcp.cloudflare.com/mcp',
      },
      userConfigFields: undefined,
      alternateConfigFields: {
        'api-key': [
          {
            key: 'apiKey',
            type: 'string',
            title: 'API Key / Token',
            placeholder: 'Cloudflare API Token',
            description: 'Cloudflare console -> API Tokens',
            sensitive: true,
            required: true,
          },
        ],
      },
      credentialUrl: 'https://dash.cloudflare.com/profile/api-tokens',
      credentialHint: 'Cloudflare console -> API Tokens',
    }

    renderModal({
      detail: cloudflare,
      onOpenUrl,
      onRequestAction,
      onAuthModeChange,
      statusLabel: () => 'connectors.status.not-installed',
    })

    // Overview shows one-click OAuth add button (no premature API key prompt).
    expect(screen.getByRole('button', { name: 'connectors.detail.addAndAuthorize' })).toBeInTheDocument()
    expect(screen.queryByText('connectors.configurationHint')).not.toBeInTheDocument()

    // Switch to Connection tab: OAuth mode shows guidance card + Add & Authorize (never "no connection settings").
    fireEvent.click(screen.getByRole('tab', { name: 'connectors.tabs.connection' }))
    expect(screen.getByText('connectors.detail.oauthCardTitle')).toBeInTheDocument()
    expect(screen.queryByText('connectors.detail.noConnectionSettings')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'connectors.detail.addAndAuthorize' }))
    expect(onRequestAction).toHaveBeenCalledWith(cloudflare, 'prepare', true)

    // Switch to API Key mode: reveals direct credential URL button, setup hint (not "keep saved"), and input with placeholder.
    fireEvent.click(screen.getByRole('radio', { name: 'connectors.detail.authType.api-key' }))
    expect(onAuthModeChange).toHaveBeenCalledWith('api-key')
    expect(screen.getByText('connectors.configurationSetupHint')).toBeInTheDocument()
    expect(screen.queryByText('connectors.configurationHint')).not.toBeInTheDocument()
    expect(screen.getByPlaceholderText('Cloudflare API Token')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'connectors.detail.getApiKey' }))
    expect(onOpenUrl).toHaveBeenCalledWith('https://dash.cloudflare.com/profile/api-tokens')
    expect(screen.getByRole('button', { name: 'connectors.detail.addAndVerify' })).toBeInTheDocument()
  })

  it('renders bundled MCP server OAuth authorize, reconnect, and missing env var hints for third-party plugins', () => {
    const onAuthorizePluginMcp = vi.fn()
    const onReconnectPluginMcp = vi.fn()
    const onOpenUrl = vi.fn()
    const mcpPlugin: ConnectorDto = {
      ...customConnector,
      id: 'cloudflare@claude-plugins-official',
      pluginId: 'cloudflare@claude-plugins-official',
      displayName: 'Cloudflare Official',
      source: 'plugin',
      trustState: undefined,
      editable: false,
      removable: false,
      installed: true,
      enabled: true,
      status: 'configured',
      connection: 'connected',
      userConfigFields: undefined,
      pluginMcpServers: [
        {
          name: 'cloudflare',
          runtimeName: 'plugin:cloudflare:cloudflare',
          transport: 'http',
          url: 'https://mcp.cloudflare.com/mcp',
        },
        {
          name: 'github',
          runtimeName: 'plugin:cloudflare:github',
          transport: 'http',
          url: 'https://api.githubcopilot.com/mcp',
          requiresEnvVars: ['GITHUB_PERSONAL_ACCESS_TOKEN'],
        },
      ],
    }

    renderModal({
      detail: mcpPlugin,
      pluginMcpStates: {
        'plugin:cloudflare:cloudflare': {
          status: 'needs-auth',
          authUrl: 'https://mcp.cloudflare.com/authorize?state=abc',
        },
      },
      onAuthorizePluginMcp,
      onReconnectPluginMcp,
      onOpenUrl,
    })

    fireEvent.click(screen.getByRole('tab', { name: 'connectors.tabs.connection' }))
    expect(screen.getByText('connectors.detail.pluginMcpServersTitle')).toBeInTheDocument()
    expect(screen.getByText('https://mcp.cloudflare.com/mcp')).toBeInTheDocument()
    expect(screen.getByText('connectors.detail.pluginMcpEnvVarsHint')).toBeInTheDocument()

    const authButtons = screen.getAllByRole('button', { name: 'connectors.detail.oauthAuthorize' })
    fireEvent.click(authButtons[0]!)
    expect(onAuthorizePluginMcp).toHaveBeenCalledWith(mcpPlugin, mcpPlugin.pluginMcpServers![0])

    const testButtons = screen.getAllByRole('button', { name: 'connectors.detail.testConnection' })
    fireEvent.click(testButtons[0]!)
    expect(onReconnectPluginMcp).toHaveBeenCalledWith(mcpPlugin, mcpPlugin.pluginMcpServers![0])

    fireEvent.click(screen.getByRole('button', { name: 'connectors.detail.openAuthPage' }))
    expect(onOpenUrl).toHaveBeenCalledWith('https://mcp.cloudflare.com/authorize?state=abc')
  })

  it('keeps API Key save disabled when switching from connected OAuth without saved key, preserves active tab on selectedAuthMode refresh, and adapts hints per source', () => {
    const connectedCloudflare: ConnectorDto = {
      ...customConnector,
      id: 'cloudflare',
      displayName: 'Cloudflare',
      source: 'builtin',
      customKind: undefined,
      trustState: undefined,
      installed: true,
      enabled: true,
      status: 'ready',
      connection: 'connected',
      authType: 'oauth',
      selectedAuthMode: 'oauth',
      availableAuthModes: ['oauth', 'api-key'],
      endpoint: 'https://mcp.cloudflare.com/mcp',
      userConfigFields: undefined,
      configuredSecretKeys: [],
      alternateConfigFields: {
        'api-key': [
          {
            key: 'apiKey',
            type: 'string',
            title: 'API Key / Token',
            sensitive: true,
            required: true,
          },
        ],
      },
      credentialUrl: 'https://dash.cloudflare.com/profile/api-tokens',
      credentialHint: 'Cloudflare console hint',
    }

    const view = renderModal({
      detail: connectedCloudflare,
      nativeText: (item, field) => (field === 'credentialHint' ? 'Localized Cloudflare Hint' : item.displayName || item.id),
    })

    // Switch to Connection tab, switch to API Key: must NOT claim saved credentials or enable blank save.
    fireEvent.click(screen.getByRole('tab', { name: 'connectors.tabs.connection' }))
    fireEvent.click(screen.getByRole('radio', { name: 'connectors.detail.authType.api-key' }))
    expect(screen.getByText('connectors.configurationEnterHint')).toBeInTheDocument()
    expect(screen.queryByText('connectors.configurationHint')).not.toBeInTheDocument()
    expect(screen.getByText('Localized Cloudflare Hint')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'connectors.saveAndVerify' })).toBeDisabled()

    // Backend updating selectedAuthMode must NOT kick the user back to Overview tab.
    view.rerender(
      <ConnectorDetailModal
        detail={{ ...connectedCloudflare, selectedAuthMode: 'api-key', authType: 'api-key' }}
        open
        mode="plugins"
        error={null}
        localError={null}
        pending={false}
        starting={false}
        configuration={{}}
        invalidFields={{}}
        name={(item) => item.displayName || item.id}
        nativeText={(item, field) => (field === 'credentialHint' ? 'Localized Cloudflare Hint' : item.displayName || item.id)}
        isTool={() => false}
        statusLabel={() => 'Ready'}
        statusTone={() => 'success'}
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
    expect(screen.getByRole('tab', { name: 'connectors.tabs.connection' })).toHaveAttribute('aria-selected', 'true')

    // Third-party plugin with all env vars satisfied (missingEnvVars: []) and auth header hides warning banner and OAuth button, and uses plugin config hint.
    const pluginWithHeader: ConnectorDto = {
      ...customConnector,
      id: 'github-ext@market',
      pluginId: 'github-ext@market',
      displayName: 'GitHub Ext',
      source: 'plugin',
      trustState: undefined,
      installed: true,
      enabled: true,
      status: 'configured',
      connection: 'connected',
      configuredSecretKeys: [],
      userConfigFields: [{ key: 'org', title: 'Org', type: 'string', required: false }],
      pluginMcpServers: [
        {
          name: 'github',
          runtimeName: 'plugin:github-ext:github',
          transport: 'http',
          url: 'https://api.githubcopilot.com/mcp',
          requiresEnvVars: ['GITHUB_TOKEN'],
          missingEnvVars: [],
          hasAuthHeader: true,
        },
      ],
    }
    view.rerender(
      <ConnectorDetailModal
        detail={pluginWithHeader}
        open
        mode="plugins"
        error={null}
        localError={null}
        pending={false}
        starting={false}
        configuration={{}}
        invalidFields={{}}
        name={(item) => item.displayName || item.id}
        nativeText={(item) => item.displayName || item.id}
        isTool={() => false}
        statusLabel={() => 'Configured'}
        statusTone={() => 'success'}
        phaseLabel={(p) => p}
        onClose={vi.fn()}
        onConfigChange={vi.fn()}
        onRequestAction={vi.fn()}
        onDirectAction={vi.fn()}
        onStart={vi.fn()}
        onOpenUrl={vi.fn()}
        onApproveTrust={vi.fn().mockResolvedValue(undefined)}
        onToggleTool={vi.fn().mockResolvedValue(undefined)}
        onSavePluginOptions={vi.fn().mockResolvedValue(undefined)}
        onAuthorizePluginMcp={vi.fn()}
        onReconnectPluginMcp={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('tab', { name: 'connectors.tabs.connection' }))
    expect(screen.getByText('connectors.configurationPluginHint')).toBeInTheDocument()
    expect(screen.queryByText('connectors.detail.pluginMcpEnvVarsHint')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'connectors.detail.oauthAuthorize' })).not.toBeInTheDocument()

    // Static-header custom mcp-remote connector must NOT be misclassified as OAuth
    const staticHeaderCustom: ConnectorDto = {
      ...customConnector,
      id: 'static-hdr-custom',
      pluginId: 'static-hdr-custom@haha-custom',
      displayName: 'Static Header MCP',
      source: 'custom',
      customKind: 'mcp-remote',
      trustState: 'trusted',
      installed: true,
      enabled: false,
      status: 'needs-auth',
      connection: 'needs-auth',
      authType: 'headers',
      auth: { type: 'headers', headers: { 'X-Team': 'ops' } },
      userConfigFields: undefined,
    }
    view.rerender(
      <ConnectorDetailModal
        detail={staticHeaderCustom}
        open
        mode="plugins"
        error={null}
        localError={null}
        pending={false}
        starting={false}
        configuration={{}}
        invalidFields={{}}
        name={(item) => item.displayName || item.id}
        nativeText={(item) => item.displayName || item.id}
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
    fireEvent.click(screen.getByRole('tab', { name: 'connectors.tabs.connection' }))
    expect(screen.queryByText('connectors.detail.oauthCardTitle')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'connectors.detail.oauthAuthorize' })).not.toBeInTheDocument()

    // Intranet http:// homepage does not render a broken Homepage link button
    view.rerender(
      <ConnectorDetailModal
        detail={{ ...staticHeaderCustom, homepage: 'http://jira.intranet.local:8080/mcp' }}
        open
        mode="plugins"
        error={null}
        localError={null}
        pending={false}
        starting={false}
        configuration={{}}
        invalidFields={{}}
        name={(item) => item.displayName || item.id}
        nativeText={(item) => item.displayName || item.id}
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
    fireEvent.click(screen.getByRole('tab', { name: 'connectors.tabs.overview' }))
    expect(screen.queryByRole('button', { name: 'connectors.homepage' })).not.toBeInTheDocument()
  })
})
