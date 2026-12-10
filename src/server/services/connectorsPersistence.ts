import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ConnectorDto, ConnectorInstallation } from '../../services/connectors/types.js'

export const CONNECTORS_PERSISTENCE_SCHEMA_VERSION = 2

export type ConnectorRecord = Partial<ConnectorDto> & {
  installation?: ConnectorInstallation
  sharedCredentialsAcknowledged?: boolean
}

type Store = {
  schemaVersion: number
  connectors: Record<string, ConnectorRecord>
  [key: string]: unknown
}

function recoverRecordOnStartup(record: ConnectorRecord): ConnectorRecord {
  // Interrupted in-flight operations must never report settled readiness.
  if (record.operation) {
    return {
      ...record,
      operation: undefined,
      verification: undefined,
      runtime: 'missing',
      connection: record.installed ? 'needs-auth' : 'disconnected',
      status: record.installed ? (record.enabled ? 'needs-auth' : 'disabled') : 'not-installed',
      error: 'Previous operation was interrupted. Check the connection again.',
    }
  }

  // Clean restart: preserve installed/configured/ready state, tools, and metadata.
  if (!record.installed) {
    return {
      ...record,
      operation: undefined,
      connection: record.connection === 'disconnected' ? 'disconnected' : 'disconnected',
      status: record.status === 'error' || record.status === 'disabled' ? record.status : 'not-installed',
      runtime: record.status === 'error' ? 'error' : 'missing',
    }
  }

  // Installed connector without an active operation: only normalize transient
  // in-progress statuses that cannot exist across a process restart.
  if (record.status === 'preparing' || record.status === 'authorizing') {
    return {
      ...record,
      operation: undefined,
      runtime: 'missing',
      connection: 'needs-auth',
      status: record.enabled ? 'needs-auth' : 'disabled',
    }
  }

  return {
    ...record,
    operation: undefined,
  }
}

export class ConnectorsPersistence {
  private store: Store
  readonly path: string

  constructor(private root: string) {
    this.path = join(root, 'state.json')
    let raw: unknown
    try {
      raw = JSON.parse(readFileSync(this.path, 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new Error('Cannot read connector state; existing state was preserved')
      }
      raw = { schemaVersion: CONNECTORS_PERSISTENCE_SCHEMA_VERSION, connectors: {} }
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('Invalid connector state')
    }
    const value = raw as Store
    if (
      value.schemaVersion !== undefined &&
      value.schemaVersion !== 0 &&
      value.schemaVersion !== 1 &&
      value.schemaVersion !== CONNECTORS_PERSISTENCE_SCHEMA_VERSION
    ) {
      throw new Error('Unsupported connector state version; update the app before modifying connectors')
    }
    if (!value.connectors || typeof value.connectors !== 'object' || Array.isArray(value.connectors)) {
      throw new Error('Invalid connector records')
    }
    // Forward-migrate v0/v1 -> v2 while preserving all unknown top-level and record fields.
    const connectors: Record<string, ConnectorRecord> = Object.create(null)
    for (const [id, record] of Object.entries(value.connectors)) {
      if (id === '__proto__' || id === 'constructor' || id === 'prototype') continue
      if (!record || typeof record !== 'object' || Array.isArray(record)) {
        throw new Error('Invalid connector record')
      }
      connectors[id] = recoverRecordOnStartup(record)
    }
    this.store = { ...value, schemaVersion: CONNECTORS_PERSISTENCE_SCHEMA_VERSION, connectors }
  }

  get(id: string): ConnectorRecord {
    return Object.hasOwn(this.store.connectors, id) ? this.store.connectors[id]! : {}
  }

  set(id: string, record: ConnectorRecord): void {
    const nextConnectors: Record<string, ConnectorRecord> = Object.assign(
      Object.create(null),
      this.store.connectors,
    )
    nextConnectors[id] = { ...this.get(id), ...record }
    const next: Store = {
      ...this.store,
      schemaVersion: CONNECTORS_PERSISTENCE_SCHEMA_VERSION,
      connectors: nextConnectors,
    }
    this.writeStore(next)
  }

  delete(id: string): void {
    if (!Object.hasOwn(this.store.connectors, id)) return
    const nextConnectors: Record<string, ConnectorRecord> = Object.assign(
      Object.create(null),
      this.store.connectors,
    )
    delete nextConnectors[id]
    this.writeStore({
      ...this.store,
      schemaVersion: CONNECTORS_PERSISTENCE_SCHEMA_VERSION,
      connectors: nextConnectors,
    })
  }

  private writeStore(next: Store): void {
    mkdirSync(this.root, { recursive: true, mode: 0o700 })
    const temporary = `${this.path}.tmp`
    writeFileSync(temporary, JSON.stringify(next, null, 2), { mode: 0o600 })
    renameSync(temporary, this.path)
    this.store = next
  }
}
