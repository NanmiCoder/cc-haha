import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CustomConnectorModal } from './CustomConnectorModal'
import { connectorsApi } from '@/api/connectors'
import { useConnectorStore } from '@/stores/connectorStore'
import { useUIStore } from '@/stores/uiStore'
import type { ConnectorDto } from '@/types/connector'

vi.mock('@/i18n', () => ({
  useTranslation: () => (key: string, params?: Record<string, string | number>) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
}))

vi.mock('@/api/connectors', () => ({
  connectorsApi: {
    previewImport: vi.fn(),
  },
}))

const mockConnector = {
  id: 'my-mcp',
  displayName: 'My Internal MCP',
  source: 'custom',
} as ConnectorDto

afterEach(cleanup)

describe('CustomConnectorModal', () => {
  const createCustom = vi.fn()
  const updateCustom = vi.fn()
  const commitImport = vi.fn()
  const addToast = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    createCustom.mockResolvedValue(mockConnector)
    updateCustom.mockResolvedValue(mockConnector)
    commitImport.mockResolvedValue({ items: [mockConnector] })
    useConnectorStore.setState({ createCustom, updateCustom, commitImport } as never)
    useUIStore.setState({ addToast } as never)
  })

  it('creates a remote HTTP MCP connector defaulting trust to false and showing intranet http:// notice', async () => {
    const onSaved = vi.fn()
    const onClose = vi.fn()
    render(<CustomConnectorModal open onClose={onClose} onSaved={onSaved} />)

    fireEvent.change(screen.getByLabelText(/connectors\.custom\.displayName/), { target: { value: 'Internal Wiki' } })
    fireEvent.change(screen.getByLabelText(/connectors\.custom\.endpointUrl/), { target: { value: 'http://10.0.0.5:3000/mcp' } })

    expect(screen.getByText('connectors.custom.httpNoticeTitle')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'connectors.custom.trustCheckbox' })).not.toBeChecked()

    // Select transport SSE via SegmentedControl and auth mode API key via custom DropdownField.
    fireEvent.click(screen.getByRole('radio', { name: 'SSE' }))
    fireEvent.click(screen.getByLabelText('connectors.custom.authType'))
    fireEvent.click(
      within(screen.getByRole('listbox', { name: 'connectors.custom.authType' }))
        .getByRole('option', { name: /connectors\.detail\.authType\.api-key/ }),
    )
    fireEvent.click(screen.getByRole('radio', { name: 'connectors.custom.apiKeyInQuery' }))

    fireEvent.click(screen.getByRole('button', { name: 'connectors.custom.createAction' }))

    await waitFor(() => {
      expect(createCustom).toHaveBeenCalledWith(expect.objectContaining({
        displayName: 'Internal Wiki',
        kind: 'mcp-remote',
        mcpTransport: 'sse',
        endpoint: 'http://10.0.0.5:3000/mcp',
        auth: expect.objectContaining({
          type: 'api-key',
          in: 'query',
        }),
        autoApproveTrust: false,
      }))
    })
    expect(onSaved).toHaveBeenCalledWith(mockConnector)
    expect(onClose).toHaveBeenCalled()
  })

  it('sends explicit empty values when clearing optional fields in edit mode', async () => {
    const existing: ConnectorDto = {
      ...mockConnector,
      id: 'wiki-edit',
      displayName: 'Wiki',
      description: 'Old description',
      customKind: 'mcp-stdio',
      mcpTransport: 'stdio',
      command: 'npx',
      args: ['-y', 'wiki-mcp'],
      cwd: '/tmp/old',
      env: { FOO: 'bar' },
      skillMarkdown: '# Old instructions',
      userConfigFields: [{ key: 'TOKEN', title: 'Token', type: 'string', sensitive: true }],
      trustState: 'trusted',
    }

    render(<CustomConnectorModal open editingConnector={existing} onClose={vi.fn()} />)

    fireEvent.change(screen.getByLabelText('connectors.custom.description'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('connectors.custom.cwd'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('connectors.custom.skillMarkdown'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'connectors.custom.saveAction' }))

    await waitFor(() => {
      expect(updateCustom).toHaveBeenCalledWith('wiki-edit', expect.objectContaining({
        kind: 'mcp-stdio',
        command: 'npx',
        description: '',
        cwd: '',
        skillMarkdown: '',
      }))
    })
  })

  it('creates an intranet HTTP API connector with declared endpoints', async () => {
    render(<CustomConnectorModal open onClose={vi.fn()} />)

    fireEvent.click(screen.getByRole('tab', { name: 'connectors.custom.tabHttpApi' }))
    fireEvent.change(screen.getByLabelText(/connectors\.custom\.displayName/), { target: { value: 'ERP API' } })
    fireEvent.change(screen.getByLabelText(/connectors\.custom\.baseUrl/), { target: { value: 'http://erp.internal/v1' } })
    fireEvent.change(screen.getByLabelText('connectors.custom.endpointName'), { target: { value: 'get_invoice' } })
    fireEvent.change(screen.getByLabelText('connectors.custom.endpointPath'), { target: { value: '/invoices/{id}' } })

    fireEvent.click(screen.getByRole('button', { name: 'connectors.custom.createAction' }))

    await waitFor(() => {
      expect(createCustom).toHaveBeenCalledWith(expect.objectContaining({
        displayName: 'ERP API',
        kind: 'http-api',
        httpApi: {
          baseUrl: 'http://erp.internal/v1',
          endpoints: [
            expect.objectContaining({
              name: 'get_invoice',
              method: 'GET',
              path: '/invoices/{id}',
            }),
          ],
        },
      }))
    })
  })

  it('previews MCP JSON imports, displays extracted secrets, and commits raw content with selectedIndices', async () => {
    vi.mocked(connectorsApi.previewImport).mockResolvedValue({
      detectedFormat: 'mcp-json',
      items: [
        {
          input: {
            displayName: 'Internal Jira',
            kind: 'mcp-remote',
            mcpTransport: 'http',
            endpoint: 'http://jira.internal/mcp',
          },
          warnings: ['Plain HTTP endpoint'],
          extractedSecrets: [{ key: 'JIRA_TOKEN', source: 'header:Authorization' }],
        },
      ],
      warnings: ['Skipped unsupported server entry'],
      errors: [],
    })

    const rawJson = '{"mcpServers":{"jira":{"type":"http","url":"http://jira.internal/mcp"}}}'
    const onImported = vi.fn()
    render(<CustomConnectorModal open onClose={vi.fn()} onImported={onImported} />)

    fireEvent.click(screen.getByRole('tab', { name: 'connectors.custom.tabImport' }))
    fireEvent.change(screen.getByLabelText('connectors.custom.importContent'), {
      target: { value: rawJson },
    })
    fireEvent.click(screen.getByRole('button', { name: 'connectors.custom.previewAction' }))

    await waitFor(() => expect(screen.getByText('Internal Jira')).toBeInTheDocument())
    expect(screen.getByText('JIRA_TOKEN')).toBeInTheDocument()
    expect(screen.getByText('Skipped unsupported server entry')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('checkbox', { name: 'connectors.custom.importTrustCheckbox' }))
    fireEvent.click(screen.getByRole('button', { name: /connectors\.custom\.importAction/ }))

    await waitFor(() => {
      expect(commitImport).toHaveBeenCalledWith({
        content: rawJson,
        format: 'auto',
        selectedIndices: [0],
        autoApproveTrust: true,
      })
    })
    expect(onImported).toHaveBeenCalledWith([mockConnector])
  })

  it('requires explicit trust re-confirmation on edit and surfaces import errors instead of closing on 0 imports', async () => {
    const trustedConnector: ConnectorDto = {
      ...mockConnector,
      id: 'trusted-api',
      pluginId: 'trusted-api@haha-custom',
      displayName: 'Trusted API',
      customKind: 'http-api',
      trustState: 'trusted',
      httpApi: {
        baseUrl: 'https://api.internal',
        timeoutMs: 45_000,
        endpoints: [
          {
            name: 'create_item',
            description: 'Create item',
            method: 'POST',
            path: '/items',
            bodySchema: { type: 'object', properties: { title: { type: 'string' } } },
          },
        ],
      },
      userConfigFields: [
        { key: 'env', title: 'Env', type: 'string', required: false, default: 'prod', placeholder: 'prod', description: 'Target env' },
      ],
    }

    const { unmount } = render(<CustomConnectorModal open editingConnector={trustedConnector} onClose={vi.fn()} />)
    const trustBox = screen.getByRole('checkbox', { name: 'connectors.custom.trustCheckbox' })
    expect(trustBox).not.toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: 'connectors.custom.saveAction' }))
    await waitFor(() => {
      expect(updateCustom).toHaveBeenCalledWith(
        'trusted-api',
        expect.objectContaining({
          autoApproveTrust: false,
          httpApi: expect.objectContaining({
            timeoutMs: 45_000,
            endpoints: [
              expect.objectContaining({
                name: 'create_item',
                bodySchema: { type: 'object', properties: { title: { type: 'string' } } },
              }),
            ],
          }),
          userConfig: [
            expect.objectContaining({
              key: 'env',
              default: 'prod',
              placeholder: 'prod',
              description: 'Target env',
            }),
          ],
        }),
      )
    })
    unmount()

    // Import commit with 0 created items and errors stays open and renders error alert
    vi.mocked(connectorsApi.previewImport).mockResolvedValue({
      detectedFormat: 'mcp-json',
      items: [{ input: { displayName: 'Bad', kind: 'mcp-remote', endpoint: 'https://bad.internal/mcp' }, warnings: [], extractedSecrets: [] }],
      warnings: [],
      errors: [],
    })
    commitImport.mockResolvedValueOnce({ items: [], errors: ['Invalid endpoint placeholder'] })
    const onClose = vi.fn()
    render(<CustomConnectorModal open onClose={onClose} />)
    fireEvent.click(screen.getByRole('tab', { name: 'connectors.custom.tabImport' }))
    fireEvent.change(screen.getByLabelText('connectors.custom.importContent'), { target: { value: '{}' } })
    fireEvent.click(screen.getByRole('button', { name: 'connectors.custom.previewAction' }))
    await waitFor(() => expect(screen.getByText('Bad')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /connectors\.custom\.importAction/ }))
    await waitFor(() => expect(screen.getByText('Invalid endpoint placeholder')).toBeInTheDocument())
    expect(onClose).not.toHaveBeenCalled()
  })

  it('preserves fixed non-auth headers on edit, splits space-separated OAuth scopes, and clears stale apiKey when switching to oauth', async () => {
    const oauthWithFixedHeaders: ConnectorDto = {
      ...mockConnector,
      id: 'oauth-fixed-hdr',
      pluginId: 'oauth-fixed-hdr@haha-custom',
      displayName: 'OAuth With Fixed Headers',
      customKind: 'mcp-remote',
      mcpTransport: 'http',
      endpoint: 'https://mcp.example.com/oauth',
      authType: 'oauth',
      auth: { type: 'oauth', clientId: 'cid-1', scopes: ['read'] },
      headers: { 'X-Tenant': 'acme' },
    }
    const view1 = render(<CustomConnectorModal open editingConnector={oauthWithFixedHeaders} onClose={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('connectors.custom.oauthScopes'), {
      target: { value: 'openid profile email' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'connectors.custom.saveAction' }))
    await waitFor(() => {
      expect(updateCustom).toHaveBeenCalledWith(
        'oauth-fixed-hdr',
        expect.objectContaining({
          headers: { 'X-Tenant': 'acme' },
          auth: expect.objectContaining({
            type: 'oauth',
            clientId: 'cid-1',
            scopes: ['openid', 'profile', 'email'],
          }),
        }),
      )
    })
    view1.unmount()

    updateCustom.mockClear()
    const apiKeyConnector: ConnectorDto = {
      ...mockConnector,
      id: 'switch-to-oauth',
      pluginId: 'switch-to-oauth@haha-custom',
      displayName: 'Switch To OAuth',
      customKind: 'mcp-remote',
      mcpTransport: 'http',
      endpoint: 'https://mcp.example.com/mcp',
      authType: 'api-key',
      auth: { type: 'api-key', in: 'header', name: 'Authorization', prefix: 'Bearer ', fieldKey: 'apiKey' },
      userConfigFields: [
        { key: 'apiKey', title: 'Authorization', type: 'string', sensitive: true, required: true },
      ],
    }
    render(<CustomConnectorModal open editingConnector={apiKeyConnector} onClose={vi.fn()} />)
    const authTrigger = screen.getByRole('button', { name: /connectors\.custom\.authType/ })
    fireEvent.click(authTrigger)
    fireEvent.click(screen.getByRole('option', { name: /connectors\.detail\.authType\.oauth/ }))
    fireEvent.click(screen.getByRole('button', { name: 'connectors.custom.saveAction' }))
    await waitFor(() => {
      expect(updateCustom).toHaveBeenCalledWith(
        'switch-to-oauth',
        expect.objectContaining({
          auth: { type: 'oauth' },
          userConfig: [],
        }),
      )
    })
  })
})
