import { create } from 'zustand'
import {
  connectorsApi,
  type ConnectorImportCommitPayload,
  type ConnectorImportCommitResponse,
} from '@/api/connectors'
import type {
  ConnectorAction,
  ConnectorActionOptions,
  ConnectorDto,
  ConnectorId,
  CustomConnectorInput,
} from '@/types/connector'

let revision = 0
let request = 0

function upsertConnector(items: ConnectorDto[], connector: ConnectorDto): ConnectorDto[] {
  const index = items.findIndex(item => item.id === connector.id)
  if (index === -1) return [connector, ...items]
  return items.map((item, i) => (i === index ? connector : item))
}

export const useConnectorStore = create<{
  items: ConnectorDto[]
  loading: boolean
  error: string | null
  pending: Partial<Record<ConnectorId, boolean>>
  refresh: (signal?: AbortSignal) => Promise<void>
  act: (id: ConnectorId, action: ConnectorAction, options?: ConnectorActionOptions) => Promise<void>
  createCustom: (input: CustomConnectorInput) => Promise<ConnectorDto>
  updateCustom: (id: ConnectorId, input: CustomConnectorInput) => Promise<ConnectorDto>
  deleteCustom: (id: ConnectorId) => Promise<void>
  approveTrust: (id: ConnectorId, configHash?: string) => Promise<ConnectorDto>
  updateTools: (id: ConnectorId, disabledTools: string[]) => Promise<ConnectorDto>
  commitImport: (payload: ConnectorImportCommitPayload) => Promise<ConnectorImportCommitResponse>
}>((set, get) => ({
  items: [],
  loading: false,
  error: null,
  pending: {},
  refresh: async (signal) => {
    const currentRevision = revision
    const currentRequest = ++request
    set({ loading: get().items.length === 0 })
    try {
      const { items } = await connectorsApi.list(signal)
      if (!signal?.aborted && revision === currentRevision && request === currentRequest) set({ items, error: null })
    } catch (error) {
      if (!signal?.aborted && revision === currentRevision && request === currentRequest) set({ error: String(error) })
    } finally {
      if (request === currentRequest) set({ loading: false })
    }
  },
  act: async (id, action, options) => {
    if (get().pending[id]) return
    revision++
    set((state) => ({ pending: { ...state.pending, [id]: true }, error: null }))
    try {
      const { connector } = await connectorsApi.action(id, action, options)
      revision++
      set((state) => ({ items: state.items.map(item => item.id === id ? connector : item) }))
    } catch (error) {
      set({ error: String(error) })
    } finally {
      set((state) => ({ pending: { ...state.pending, [id]: false } }))
    }
  },
  createCustom: async (input) => {
    revision++
    set({ error: null })
    const { connector } = await connectorsApi.create(input)
    revision++
    set((state) => ({ items: upsertConnector(state.items, connector) }))
    return connector
  },
  updateCustom: async (id, input) => {
    revision++
    set((state) => ({ pending: { ...state.pending, [id]: true }, error: null }))
    try {
      const { connector } = await connectorsApi.update(id, input)
      revision++
      set((state) => ({ items: upsertConnector(state.items, connector) }))
      return connector
    } finally {
      set((state) => ({ pending: { ...state.pending, [id]: false } }))
    }
  },
  deleteCustom: async (id) => {
    if (get().pending[id]) return
    revision++
    set((state) => ({ pending: { ...state.pending, [id]: true }, error: null }))
    try {
      await connectorsApi.delete(id)
      revision++
      set((state) => ({ items: state.items.filter(item => item.id !== id) }))
    } catch (error) {
      set({ error: String(error) })
      throw error
    } finally {
      set((state) => ({ pending: { ...state.pending, [id]: false } }))
    }
  },
  approveTrust: async (id, configHash) => {
    if (get().pending[id]) {
      const current = get().items.find(item => item.id === id)
      if (current) return current
    }
    revision++
    set((state) => ({ pending: { ...state.pending, [id]: true }, error: null }))
    try {
      const { connector } = await connectorsApi.approveTrust(id, configHash)
      revision++
      set((state) => ({ items: upsertConnector(state.items, connector) }))
      return connector
    } catch (error) {
      set({ error: String(error) })
      throw error
    } finally {
      set((state) => ({ pending: { ...state.pending, [id]: false } }))
    }
  },
  updateTools: async (id, disabledTools) => {
    revision++
    set((state) => ({ pending: { ...state.pending, [id]: true }, error: null }))
    try {
      const { connector } = await connectorsApi.updateTools(id, disabledTools)
      revision++
      set((state) => ({ items: upsertConnector(state.items, connector) }))
      return connector
    } catch (error) {
      set({ error: String(error) })
      throw error
    } finally {
      set((state) => ({ pending: { ...state.pending, [id]: false } }))
    }
  },
  commitImport: async (payload) => {
    revision++
    set({ error: null })
    const result = await connectorsApi.commitImport(payload)
    revision++
    set((state) => {
      let next = state.items
      for (const connector of result.items) {
        next = upsertConnector(next, connector)
      }
      return { items: next }
    })
    return result
  },
}))
