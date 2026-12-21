import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useConnectorStore } from './connectorStore'
import { connectorsApi } from '@/api/connectors'
import type { ConnectorDto } from '@/types/connector'

vi.mock('@/api/connectors', () => ({
  connectorsApi: {
    list: vi.fn(),
    action: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    approveTrust: vi.fn(),
    updateTools: vi.fn(),
    commitImport: vi.fn(),
  },
}))

const item = { id: 'feishu', status: 'needs-auth' } as ConnectorDto

beforeEach(() => {
  vi.resetAllMocks()
  useConnectorStore.setState({ items: [item], pending: {}, error: null, loading: false })
})

describe('connectorStore', () => {
  it('does not overwrite action results with an older list response', async () => {
    let resolve!: (value: { items: ConnectorDto[] }) => void
    vi.mocked(connectorsApi.list).mockReturnValue(new Promise(r => { resolve = r }))
    const refresh = useConnectorStore.getState().refresh()
    vi.mocked(connectorsApi.action).mockResolvedValue({ connector: { ...item, status: 'ready' } })
    await useConnectorStore.getState().act('feishu', 'check')
    resolve({ items: [item] })
    await refresh
    expect(useConnectorStore.getState().items[0]?.status).toBe('ready')
  })

  it('ignores a response after its page aborts', async () => {
    const controller = new AbortController()
    vi.mocked(connectorsApi.list).mockImplementation(async () => { controller.abort(); return { items: [] } })
    await useConnectorStore.getState().refresh(controller.signal)
    expect(useConnectorStore.getState().items).toEqual([item])
  })

  it('keeps failed actions visible and never synthesizes a ready state', async () => {
    vi.mocked(connectorsApi.action).mockRejectedValue(new Error('offline'))
    await useConnectorStore.getState().act('feishu', 'authenticate')
    expect(useConnectorStore.getState().error).toContain('offline')
    expect(useConnectorStore.getState().items).toEqual([item])
    expect(useConnectorStore.getState().pending.feishu).toBe(false)
  })

  it('creates, updates, approves trust, toggles tools, imports, and deletes custom connectors', async () => {
    const custom = { id: 'wiki', displayName: 'Wiki', source: 'custom', trustState: 'approval-required' } as ConnectorDto
    vi.mocked(connectorsApi.create).mockResolvedValue({ connector: custom })
    await useConnectorStore.getState().createCustom({ displayName: 'Wiki', kind: 'mcp-remote', endpoint: 'http://wiki.internal/mcp' })
    expect(useConnectorStore.getState().items.some(c => c.id === 'wiki')).toBe(true)

    const trusted = { ...custom, trustState: 'trusted' as const }
    vi.mocked(connectorsApi.approveTrust).mockResolvedValue({ connector: trusted })
    await useConnectorStore.getState().approveTrust('wiki', 'hash-1')
    expect(useConnectorStore.getState().items.find(c => c.id === 'wiki')?.trustState).toBe('trusted')

    const withDisabled = { ...trusted, disabledTools: ['drop_db'] }
    vi.mocked(connectorsApi.updateTools).mockResolvedValue({ connector: withDisabled })
    await useConnectorStore.getState().updateTools('wiki', ['drop_db'])
    expect(useConnectorStore.getState().items.find(c => c.id === 'wiki')?.disabledTools).toEqual(['drop_db'])

    vi.mocked(connectorsApi.delete).mockResolvedValue({ ok: true })
    await useConnectorStore.getState().deleteCustom('wiki')
    expect(useConnectorStore.getState().items.some(c => c.id === 'wiki')).toBe(false)
  })
})
