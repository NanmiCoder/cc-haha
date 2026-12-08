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
})
