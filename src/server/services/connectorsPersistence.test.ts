import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CONNECTORS_PERSISTENCE_SCHEMA_VERSION, ConnectorsPersistence } from './connectorsPersistence.js'

describe('connector persistence upgrades', () => {
  test('migrates a v0 fixture, preserves unknown fields and invalidates interrupted readiness', () => {
    const root = mkdtempSync(join(tmpdir(), 'connectors-'))
    try {
      writeFileSync(
        join(root, 'state.json'),
        JSON.stringify({
          custom: 'keep',
          connectors: {
            feishu: {
              custom: 42,
              installed: true,
              enabled: true,
              status: 'ready',
              runtime: 'ready',
              operation: { id: 'old', kind: 'authenticate', phase: 'authorizing', startedAt: '2026-01-01T00:00:00Z' },
            },
          },
        }),
      )
      const store = new ConnectorsPersistence(root)
      expect(store.get('feishu').runtime).toBe('missing')
      expect(store.get('feishu').operation).toBeUndefined()
      expect(store.get('feishu').status).toBe('needs-auth')
      expect(store.get('feishu').error).toContain('interrupted')
      store.set('feishu', { status: 'disabled' })
      const saved = JSON.parse(readFileSync(store.path, 'utf8'))
      expect(saved.schemaVersion).toBe(CONNECTORS_PERSISTENCE_SCHEMA_VERSION)
      expect(saved.custom).toBe('keep')
      expect(saved.connectors.feishu.custom).toBe(42)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('migrates a v1 fixture and preserves settled ready/configured connectors, tools, and timestamps across restart', () => {
    const root = mkdtempSync(join(tmpdir(), 'connectors-'))
    try {
      writeFileSync(
        join(root, 'state.json'),
        JSON.stringify({
          schemaVersion: 1,
          futureMeta: 'preserved',
          connectors: {
            github: {
              installed: true,
              installedVersion: '1.0.0',
              enabled: true,
              connection: 'connected',
              runtime: 'ready',
              status: 'ready',
              verification: 'remote',
              accountLabel: 'octocat',
              lastCheckedAt: '2026-12-01T10:00:00.000Z',
              tools: [{ name: 'list_issues', description: 'List issues', enabled: true, readOnly: true }],
              unknownNested: { a: 1 },
            },
            'skill-pack': {
              installed: true,
              enabled: true,
              connection: 'connected',
              runtime: 'ready',
              status: 'configured',
              verification: 'local',
            },
          },
        }),
      )
      const store = new ConnectorsPersistence(root)
      expect(store.get('github')).toMatchObject({
        installed: true,
        enabled: true,
        connection: 'connected',
        runtime: 'ready',
        status: 'ready',
        verification: 'remote',
        accountLabel: 'octocat',
        lastCheckedAt: '2026-12-01T10:00:00.000Z',
        tools: [{ name: 'list_issues', description: 'List issues', enabled: true, readOnly: true }],
      })
      expect(store.get('skill-pack')).toMatchObject({
        installed: true,
        enabled: true,
        connection: 'connected',
        runtime: 'ready',
        status: 'configured',
        verification: 'local',
      })

      store.set('github', { accountLabel: 'octocat-v2' })
      const saved = JSON.parse(readFileSync(store.path, 'utf8'))
      expect(saved.schemaVersion).toBe(2)
      expect(saved.futureMeta).toBe('preserved')
      expect(saved.connectors.github.unknownNested).toEqual({ a: 1 })
      expect(saved.connectors.github.status).toBe('ready')

      store.delete('skill-pack')
      expect(store.get('skill-pack')).toEqual({})
      const afterDelete = JSON.parse(readFileSync(store.path, 'utf8'))
      expect(afterDelete.connectors['skill-pack']).toBeUndefined()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('refuses future schemas without overwriting them', () => {
    const root = mkdtempSync(join(tmpdir(), 'connectors-'))
    try {
      const fixture = JSON.stringify({ schemaVersion: 999, connectors: {} })
      writeFileSync(join(root, 'state.json'), fixture)
      expect(() => new ConnectorsPersistence(root)).toThrow('Unsupported')
      expect(readFileSync(join(root, 'state.json'), 'utf8')).toBe(fixture)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('guards prototype-key lookups safely', () => {
    const root = mkdtempSync(join(tmpdir(), 'connectors-'))
    try {
      const store = new ConnectorsPersistence(root)
      expect(store.get('constructor')).toEqual({})
      expect(store.get('toString')).toEqual({})
      expect(store.get('__proto__')).toEqual({})
      store.delete('constructor')
      expect(store.get('constructor')).toEqual({})
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
