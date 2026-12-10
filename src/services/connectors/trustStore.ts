import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'
import { getErrnoCode } from '../../utils/errors.js'
import type {
  ConnectorTrustState,
  CustomConnectorInput,
  HttpApiEndpointSpec,
} from './types.js'

export const TRUST_STORE_SCHEMA_VERSION = 1

export type ConnectorTrustEntry = {
  id: string
  configHash: string
  approvedAt: string
  [key: string]: unknown
}

export type ConnectorTrustStoreFile = {
  schemaVersion: 1
  entries: Record<string, ConnectorTrustEntry>
  [key: string]: unknown
}

export type TrustHashableConnector = Pick<
  CustomConnectorInput,
  | 'kind'
  | 'mcpTransport'
  | 'endpoint'
  | 'command'
  | 'args'
  | 'cwd'
  | 'env'
  | 'headersHelper'
  | 'httpApi'
  | 'bridgeScriptPath'
>

export function getTrustFilePath(rootDir?: string): string {
  const base = rootDir ?? join(getClaudeConfigHomeDir(), 'connectors')
  return join(base, 'trust.json')
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value
  }
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue)
  }
  const sorted: Record<string, unknown> = {}
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const val = (value as Record<string, unknown>)[key]
    if (val !== undefined) {
      sorted[key] = canonicalizeValue(val)
    }
  }
  return sorted
}

function canonicalizeEndpoints(
  endpoints: readonly HttpApiEndpointSpec[] | undefined,
): unknown[] {
  if (!endpoints || endpoints.length === 0) return []
  return [...endpoints]
    .map(ep => ({
      name: ep.name,
      method: ep.method.toUpperCase(),
      path: ep.path,
      ...(ep.queryParams
        ? {
            queryParams: [...ep.queryParams]
              .map(qp => ({
                name: qp.name,
                required: Boolean(qp.required),
              }))
              .sort((a, b) => a.name.localeCompare(b.name)),
          }
        : {}),
      ...(ep.bodySchema ? { bodySchema: canonicalizeValue(ep.bodySchema) } : {}),
    }))
    .sort((a, b) =>
      `${a.name}:${a.method}:${a.path}`.localeCompare(
        `${b.name}:${b.method}:${b.path}`,
      ),
    )
}

function extractUrlSecurityTuple(rawUrl: string | undefined): {
  origin: string
  protocol: string
} {
  const trimmed = (rawUrl ?? '').trim()
  try {
    const parsed = new URL(trimmed)
    return {
      origin: parsed.origin,
      protocol: parsed.protocol,
    }
  } catch {
    return {
      origin: trimmed,
      protocol: '',
    }
  }
}

/**
 * Compute a deterministic SHA-256 hex digest over security-critical connector
 * configuration fields:
 * - `mcp-stdio`: command, args, cwd (+ headersHelper if present)
 * - `http-api`: httpApi.baseUrl, canonicalized endpoints (+ bridgeScriptPath / headersHelper if present)
 * - `mcp-remote` (`http` / `sse`): endpoint URL origin + protocol + mcpTransport (+ headersHelper if present)
 */
export function computeConnectorTrustHash(
  record: TrustHashableConnector,
): string {
  const payload: Record<string, unknown> = {
    kind: record.kind,
  }

  if (record.kind === 'mcp-stdio') {
    payload.mcpTransport = 'stdio'
    payload.command = record.command ?? ''
    payload.args = Array.isArray(record.args) ? record.args : []
    payload.cwd = record.cwd ?? ''
    if (record.env && Object.keys(record.env).length > 0) {
      payload.env = record.env
    }
  } else if (record.kind === 'http-api') {
    payload.mcpTransport = 'stdio'
    payload.httpApi = {
      baseUrl: (record.httpApi?.baseUrl ?? '').trim(),
      endpoints: canonicalizeEndpoints(record.httpApi?.endpoints),
    }
    if (record.bridgeScriptPath) {
      payload.bridgeScriptPath = record.bridgeScriptPath
    }
    if (record.command && record.command.trim()) {
      payload.command = record.command.trim()
    }
    if (Array.isArray(record.args) && record.args.length > 0) {
      payload.args = record.args
    }
    if (record.env && Object.keys(record.env).length > 0) {
      payload.env = record.env
    }
  } else {
    const { origin, protocol } = extractUrlSecurityTuple(record.endpoint)
    payload.mcpTransport = record.mcpTransport === 'sse' ? 'sse' : 'http'
    payload.origin = origin
    payload.protocol = protocol
  }

  if (record.headersHelper && record.headersHelper.trim()) {
    payload.headersHelper = record.headersHelper.trim()
  }

  const canonical = JSON.stringify(canonicalizeValue(payload))
  return createHash('sha256').update(canonical).digest('hex')
}

function setPosixMode(filePath: string, mode: number): void {
  if (process.platform === 'win32') return
  chmodSync(filePath, mode)
}

const RESERVED_TRUST_IDS = new Set(['__proto__', 'constructor', 'prototype'])

function assertSafeTrustId(id: string): void {
  if (RESERVED_TRUST_IDS.has(id)) {
    throw new Error(`Invalid connector id "${id}"`)
  }
}

function createEmptyEntriesMap(): Record<string, ConnectorTrustEntry> {
  return Object.create(null) as Record<string, ConnectorTrustEntry>
}

function readTrustStoreFile(filePath: string): ConnectorTrustStoreFile {
  let raw: string
  try {
    raw = readFileSync(filePath, 'utf8')
  } catch (error) {
    if (getErrnoCode(error) === 'ENOENT') {
      return { schemaVersion: TRUST_STORE_SCHEMA_VERSION, entries: createEmptyEntriesMap() }
    }
    throw error
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { schemaVersion: TRUST_STORE_SCHEMA_VERSION, entries: createEmptyEntriesMap() }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { schemaVersion: TRUST_STORE_SCHEMA_VERSION, entries: createEmptyEntriesMap() }
  }

  const obj = parsed as Record<string, unknown>
  const rawEntries =
    obj.entries && typeof obj.entries === 'object' && !Array.isArray(obj.entries)
      ? (obj.entries as Record<string, unknown>)
      : {}

  const entries = createEmptyEntriesMap()
  for (const [id, entry] of Object.entries(rawEntries)) {
    if (RESERVED_TRUST_IDS.has(id)) continue
    if (
      entry &&
      typeof entry === 'object' &&
      !Array.isArray(entry) &&
      typeof (entry as Record<string, unknown>).configHash === 'string'
    ) {
      const record = entry as Record<string, unknown>
      entries[id] = {
        ...record,
        id: typeof record.id === 'string' ? record.id : id,
        configHash: record.configHash as string,
        approvedAt:
          typeof record.approvedAt === 'string'
            ? record.approvedAt
            : new Date(0).toISOString(),
      }
    }
  }

  return {
    ...obj,
    schemaVersion: TRUST_STORE_SCHEMA_VERSION,
    entries,
  }
}

function writeTrustStoreFile(
  filePath: string,
  data: ConnectorTrustStoreFile,
): void {
  const dir = dirname(filePath)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  try {
    writeFileSync(tmpPath, JSON.stringify(data, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    })
    setPosixMode(tmpPath, 0o600)
    renameSync(tmpPath, filePath)
  } catch (error) {
    try {
      unlinkSync(tmpPath)
    } catch {
      // Best-effort cleanup
    }
    throw error
  }
}

export function getTrustEntry(
  id: string,
  rootDir?: string,
): ConnectorTrustEntry | undefined {
  if (RESERVED_TRUST_IDS.has(id)) return undefined
  const store = readTrustStoreFile(getTrustFilePath(rootDir))
  return Object.hasOwn(store.entries, id) ? store.entries[id] : undefined
}

export function listTrustEntries(
  rootDir?: string,
): Record<string, ConnectorTrustEntry> {
  const store = readTrustStoreFile(getTrustFilePath(rootDir))
  return { ...store.entries }
}

/**
 * Determine the trust state of a connector given its current `configHash`:
 * - `'approval-required'` when never approved
 * - `'trusted'` when approved hash matches current `configHash`
 * - `'stale'` when a previously approved hash differs from current `configHash`
 */
export function getTrustState(
  id: string,
  configHash: string,
  rootDir?: string,
): ConnectorTrustState {
  const entry = getTrustEntry(id, rootDir)
  if (!entry) return 'approval-required'
  return entry.configHash === configHash ? 'trusted' : 'stale'
}

export function approveTrust(
  id: string,
  configHash: string,
  rootDir?: string,
): ConnectorTrustEntry {
  if (!id.trim()) throw new Error('Connector id is required to approve trust')
  assertSafeTrustId(id)
  if (!/^[0-9a-f]{64}$/i.test(configHash)) {
    throw new Error('Invalid SHA-256 configHash for trust approval')
  }
  const filePath = getTrustFilePath(rootDir)
  const store = readTrustStoreFile(filePath)
  const entry: ConnectorTrustEntry = {
    id,
    configHash: configHash.toLowerCase(),
    approvedAt: new Date().toISOString(),
  }
  store.entries[id] = entry
  writeTrustStoreFile(filePath, store)
  return entry
}

export function revokeTrust(id: string, rootDir?: string): void {
  if (RESERVED_TRUST_IDS.has(id)) return
  const filePath = getTrustFilePath(rootDir)
  const store = readTrustStoreFile(filePath)
  if (!Object.hasOwn(store.entries, id)) return
  delete store.entries[id]
  writeTrustStoreFile(filePath, store)
}
