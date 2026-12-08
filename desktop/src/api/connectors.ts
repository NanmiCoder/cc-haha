import { api } from '@/api/client'
import type {
  ConnectorAction,
  ConnectorActionOptions,
  ConnectorDto,
  ConnectorId,
  ConnectorImportFormat,
  ConnectorImportPreviewResult,
  CustomConnectorInput,
} from '@/types/connector'

export type ConnectorImportCommitPayload =
  | {
      items: CustomConnectorInput[]
      autoApproveTrust?: boolean
      secretsByIndex?: Record<number, Record<string, string>>
    }
  | {
      content: string
      format?: ConnectorImportFormat
      selectedIndices?: number[]
      autoApproveTrust?: boolean
      secretsByIndex?: Record<number, Record<string, string>>
    }

export type ConnectorImportCommitResponse = {
  items: ConnectorDto[]
  warnings?: string[]
  errors?: string[]
}

export const connectorsApi = {
  list: (signal?: AbortSignal) =>
    api.get<{ items: ConnectorDto[] }>('/api/connectors', { signal }),
  detail: (id: ConnectorId, signal?: AbortSignal) =>
    api.get<{ connector: ConnectorDto }>(`/api/connectors/${encodeURIComponent(id)}`, { signal }),
  action: (id: ConnectorId, action: ConnectorAction, options: ConnectorActionOptions = {}) =>
    api.post<{ connector: ConnectorDto }>(`/api/connectors/${encodeURIComponent(id)}/${action}`, options),
  create: (input: CustomConnectorInput) =>
    api.post<{ connector: ConnectorDto }>('/api/connectors', input),
  update: (id: ConnectorId, input: CustomConnectorInput) =>
    api.put<{ connector: ConnectorDto }>(`/api/connectors/${encodeURIComponent(id)}`, input),
  delete: (id: ConnectorId) =>
    api.delete<{ ok: true }>(`/api/connectors/${encodeURIComponent(id)}`),
  approveTrust: (id: ConnectorId, configHash?: string) =>
    api.post<{ connector: ConnectorDto }>(
      `/api/connectors/${encodeURIComponent(id)}/trust`,
      configHash ? { configHash } : {},
    ),
  updateTools: (id: ConnectorId, disabledTools: string[]) =>
    api.put<{ connector: ConnectorDto }>(
      `/api/connectors/${encodeURIComponent(id)}/tools`,
      { disabledTools },
    ),
  previewImport: (content: string, format: ConnectorImportFormat = 'auto') =>
    api.post<ConnectorImportPreviewResult>('/api/connectors/import/preview', { content, format }),
  commitImport: (payload: ConnectorImportCommitPayload) =>
    api.post<ConnectorImportCommitResponse>('/api/connectors/import', payload),
}
