import { api, type ApiRequestOptions } from '@/api/client'
import type {
  SessionDelegationBatch,
  SessionDelegationUpdateSelection,
  SessionDelegationWorkspaceContext,
  SessionModelChange,
  SessionModelChangeInput,
  SessionModelChoice,
  SessionRuntimeSelection,
} from '../../../src/shared/sessionDelegation'

export type SessionCandidate = {
  sessionId: string
  title: string
  cwd: string
  status: string
  updatedAt: string
}

export type SessionDelegationSnapshot = {
  batches: SessionDelegationBatch[]
  models: SessionModelChoice[]
  sessions?: Array<{ sessionId: string; runtime?: SessionRuntimeSelection; state: string; paused: boolean; workDir?: string; error?: string }>
  changes: SessionModelChange[]
  /** Backup filename identifying a confirmed reset of the shared delegation state. */
  stateResetBackup?: string
  workspace?: SessionDelegationWorkspaceContext
}
const base = (sessionId: string) => `/api/session-collaboration/${encodeURIComponent(sessionId)}`
export const sessionCollaborationApi = {
  list(query = '', options?: ApiRequestOptions) { return api.get<{ sessions: SessionCandidate[] }>(`/api/session-collaboration?query=${encodeURIComponent(query)}`, options) },
  get(sessionId: string) {
    return api.get<SessionDelegationSnapshot>(`${base(sessionId)}/delegation`)
  },
  update(sessionId: string, batch: SessionDelegationBatch, selections: SessionDelegationUpdateSelection[]) {
    return api.post<SessionDelegationBatch>(`${base(sessionId)}/batches/${encodeURIComponent(batch.id)}/update`, { expectedRevision: batch.revision, selections })
  },
  act(sessionId: string, batch: SessionDelegationBatch, action: 'confirm' | 'cancel') {
    return api.post<SessionDelegationBatch>(`${base(sessionId)}/batches/${encodeURIComponent(batch.id)}/${action}`, { expectedRevision: batch.revision })
  },
  change(sessionId: string, input: SessionModelChangeInput) {
    return api.post<SessionModelChange>(`${base(sessionId)}/model-changes`, input)
  },
  cancelChange(sessionId: string, changeId: string, expectedRevision: number) {
    return api.post(`${base(sessionId)}/model-changes/${encodeURIComponent(changeId)}/cancel`, { expectedRevision })
  },
}
