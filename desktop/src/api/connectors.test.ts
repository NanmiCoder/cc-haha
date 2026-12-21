import { expect, it, vi } from 'vitest'
import { api } from '@/api/client'
import { connectorsApi } from './connectors'

vi.mock('@/api/client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() } }))

it('passes explicit shared-credential acknowledgment only in the requested action', () => {
  connectorsApi.action('feishu', 'authenticate', { acknowledgeSharedCredentials: true })
  expect(api.post).toHaveBeenCalledWith('/api/connectors/feishu/authenticate', { acknowledgeSharedCredentials: true })
  connectorsApi.list()
  expect(api.get).toHaveBeenCalledWith('/api/connectors', { signal: undefined })
})

it('calls custom connector CRUD, trust approval, tools, and import endpoints', () => {
  connectorsApi.create({ displayName: 'Wiki', kind: 'mcp-remote', endpoint: 'http://wiki.internal/mcp' })
  expect(api.post).toHaveBeenCalledWith('/api/connectors', { displayName: 'Wiki', kind: 'mcp-remote', endpoint: 'http://wiki.internal/mcp' })

  connectorsApi.update('wiki', { displayName: 'Wiki v2', kind: 'mcp-remote', endpoint: 'http://wiki.internal/mcp' })
  expect(api.put).toHaveBeenCalledWith('/api/connectors/wiki', { displayName: 'Wiki v2', kind: 'mcp-remote', endpoint: 'http://wiki.internal/mcp' })

  connectorsApi.delete('wiki')
  expect(api.delete).toHaveBeenCalledWith('/api/connectors/wiki')

  connectorsApi.approveTrust('wiki', 'sha256-123')
  expect(api.post).toHaveBeenCalledWith('/api/connectors/wiki/trust', { configHash: 'sha256-123' })

  connectorsApi.updateTools('wiki', ['delete_page'])
  expect(api.put).toHaveBeenCalledWith('/api/connectors/wiki/tools', { disabledTools: ['delete_page'] })

  connectorsApi.previewImport('{"mcpServers":{}}', 'mcp-json')
  expect(api.post).toHaveBeenCalledWith('/api/connectors/import/preview', { content: '{"mcpServers":{}}', format: 'mcp-json' })

  connectorsApi.commitImport({ content: '{"mcpServers":{}}', format: 'mcp-json', selectedIndices: [0], autoApproveTrust: true })
  expect(api.post).toHaveBeenCalledWith('/api/connectors/import', {
    content: '{"mcpServers":{}}',
    format: 'mcp-json',
    selectedIndices: [0],
    autoApproveTrust: true,
  })
})
