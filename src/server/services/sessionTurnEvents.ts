import { EventEmitter } from 'node:events'
import { migrationMaintenance } from '../migrationMaintenance.js'

export type SessionTurnEvent =
  | { type: 'user-input' | 'input-committed' | 'stopped' | 'deleted'; sessionId: string }
  | { type: 'output'; sessionId: string; message: Record<string, any> }

// The transport owns turn admission. Collaboration observes it without making
// the WebSocket handler depend on its persistence or HTTP implementation.
const events = new EventEmitter()

export function emitSessionTurnEvent(event: SessionTurnEvent): void {
  events.emit('event', event)
}

export function observeSessionTurns(listener: (event: SessionTurnEvent) => void): () => void {
  events.on('event', listener)
  return () => { events.off('event', listener) }
}

export type SessionTurnAdmissionLease = { release(): Promise<void> }
type AdmissionGuard = (sessionId: string, canAdmit: () => boolean) => Promise<SessionTurnAdmissionLease>
let admissionGuard: AdmissionGuard | undefined

export function registerSessionTurnAdmissionGuard(guard: AdmissionGuard): () => void {
  admissionGuard = guard
  return () => { if (admissionGuard === guard) admissionGuard = undefined }
}

export async function admitSessionUserTurn(sessionId: string, canAdmit: () => boolean): Promise<SessionTurnAdmissionLease> {
  migrationMaintenance.assertAvailable()
  if (admissionGuard) return admissionGuard(sessionId, canAdmit)
  return { release: async () => {} }
}

// Track session IDs explicitly @-referenced by the human user on live turns so
// ReadSession / ListSessions can authorize them synchronously before the CLI or
// ACP process flushes the turn's transcript entry to disk.
const authorizedSessionReferences = new Map<string, Set<string>>()

export function recordAuthorizedSessionReferences(sessionId: string, referencedSessionIds: readonly string[]): void {
  const caller = sessionId.trim()
  if (!caller || referencedSessionIds.length === 0) return
  let set = authorizedSessionReferences.get(caller)
  for (const rawId of referencedSessionIds) {
    const target = rawId.trim()
    if (!target || target === caller) continue
    if (!set) {
      set = new Set<string>()
      authorizedSessionReferences.set(caller, set)
    }
    set.add(target)
  }
}

export function getAuthorizedSessionReferences(sessionId: string): ReadonlySet<string> {
  return authorizedSessionReferences.get(sessionId.trim()) ?? EMPTY_AUTHORIZED_REFERENCES
}

export function clearAuthorizedSessionReferences(sessionId: string): void {
  authorizedSessionReferences.delete(sessionId.trim())
}

export function resetAuthorizedSessionReferencesForTests(): void {
  authorizedSessionReferences.clear()
}

const EMPTY_AUTHORIZED_REFERENCES: ReadonlySet<string> = new Set()
