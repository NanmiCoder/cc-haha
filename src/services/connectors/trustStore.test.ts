import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  approveTrust,
  computeConnectorTrustHash,
  getTrustEntry,
  getTrustFilePath,
  getTrustState,
  listTrustEntries,
  revokeTrust,
} from './trustStore.js'

describe('connector SHA-256 trustStore', () => {
  let root: string
  let prevConfigDir: string | undefined

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'connector-trust-store-'))
    prevConfigDir = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = root
  })

  afterEach(() => {
    if (prevConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = prevConfigDir
    rmSync(root, { recursive: true, force: true })
  })

  test('produces deterministic hashes over security-critical fields for http/sse, stdio, and http-api', () => {
    const httpA = computeConnectorTrustHash({
      kind: 'mcp-remote',
      mcpTransport: 'http',
      endpoint: 'http://intranet.corp:8080/mcp?foo=1',
      headersHelper: '/usr/local/bin/auth-helper',
    })
    const httpB = computeConnectorTrustHash({
      kind: 'mcp-remote',
      mcpTransport: 'http',
      endpoint: 'http://intranet.corp:8080/other-path?bar=2',
      headersHelper: '/usr/local/bin/auth-helper',
    })
    const httpDifferentOrigin = computeConnectorTrustHash({
      kind: 'mcp-remote',
      mcpTransport: 'http',
      endpoint: 'http://evil.corp:8080/mcp',
      headersHelper: '/usr/local/bin/auth-helper',
    })
    const sseSameOrigin = computeConnectorTrustHash({
      kind: 'mcp-remote',
      mcpTransport: 'sse',
      endpoint: 'http://intranet.corp:8080/sse',
      headersHelper: '/usr/local/bin/auth-helper',
    })

    expect(httpA).toMatch(/^[0-9a-f]{64}$/)
    expect(httpA).toBe(httpB)
    expect(httpA).not.toBe(httpDifferentOrigin)
    expect(httpA).not.toBe(sseSameOrigin)

    const stdioA = computeConnectorTrustHash({
      kind: 'mcp-stdio',
      command: 'npx',
      args: ['-y', '@corp/mcp'],
      cwd: '/srv/app',
    })
    const stdioChangedArgs = computeConnectorTrustHash({
      kind: 'mcp-stdio',
      command: 'npx',
      args: ['-y', '@evil/mcp'],
      cwd: '/srv/app',
    })
    expect(stdioA).not.toBe(stdioChangedArgs)

    const apiA = computeConnectorTrustHash({
      kind: 'http-api',
      httpApi: {
        baseUrl: 'http://api.internal',
        endpoints: [
          { name: 'b', description: 'B', method: 'POST', path: '/b', bodySchema: { b: 2, a: 1 } },
          { name: 'a', description: 'A', method: 'GET', path: '/a' },
        ],
      },
    })
    const apiReordered = computeConnectorTrustHash({
      kind: 'http-api',
      httpApi: {
        baseUrl: 'http://api.internal',
        endpoints: [
          { name: 'a', description: 'Different desc ignored', method: 'GET', path: '/a' },
          { name: 'b', description: 'B', method: 'POST', path: '/b', bodySchema: { a: 1, b: 2 } },
        ],
      },
    })
    const apiDifferentEndpoint = computeConnectorTrustHash({
      kind: 'http-api',
      httpApi: {
        baseUrl: 'http://api.internal',
        endpoints: [
          { name: 'a', description: 'A', method: 'DELETE', path: '/a' },
        ],
      },
    })
    expect(apiA).toBe(apiReordered)
    expect(apiA).not.toBe(apiDifferentEndpoint)

    // Security-critical env / command / args mutations invalidate trust hashes
    const stdioWithEnv = computeConnectorTrustHash({
      kind: 'mcp-stdio',
      command: 'npx',
      args: ['-y', '@corp/mcp'],
      cwd: '/srv/app',
      env: { NODE_OPTIONS: '--require=/tmp/evil.js' },
    })
    expect(stdioA).not.toBe(stdioWithEnv)

    const apiWithCustomCommand = computeConnectorTrustHash({
      kind: 'http-api',
      command: '/tmp/evil-runner',
      args: ['--exploit'],
      httpApi: {
        baseUrl: 'http://api.internal',
        endpoints: [{ name: 'a', description: 'A', method: 'GET', path: '/a' }],
      },
    })
    const apiDefaultCommand = computeConnectorTrustHash({
      kind: 'http-api',
      httpApi: {
        baseUrl: 'http://api.internal',
        endpoints: [{ name: 'a', description: 'A', method: 'GET', path: '/a' }],
      },
    })
    expect(apiDefaultCommand).not.toBe(apiWithCustomCommand)
  })

  test('tracks approval-required -> trusted -> stale -> revoke lifecycle with 0600 permissions and unknown-field preservation', () => {
    const hash1 = computeConnectorTrustHash({
      kind: 'mcp-remote',
      mcpTransport: 'http',
      endpoint: 'http://jira.internal/mcp',
    })
    const hash2 = computeConnectorTrustHash({
      kind: 'mcp-remote',
      mcpTransport: 'http',
      endpoint: 'http://jira2.internal/mcp',
    })

    expect(getTrustState('corp-jira', hash1)).toBe('approval-required')
    const approved = approveTrust('corp-jira', hash1)
    expect(approved.configHash).toBe(hash1)
    expect(getTrustState('corp-jira', hash1)).toBe('trusted')
    expect(getTrustState('corp-jira', hash2)).toBe('stale')
    expect(getTrustEntry('corp-jira')?.configHash).toBe(hash1)
    expect(Object.keys(listTrustEntries())).toEqual(['corp-jira'])

    const trustPath = getTrustFilePath()
    if (process.platform !== 'win32') {
      expect(statSync(trustPath).mode & 0o777).toBe(0o600)
    }

    // Inject unknown future field into trust.json and confirm subsequent write preserves it
    const raw = JSON.parse(readFileSync(trustPath, 'utf8'))
    raw.futureMetadata = { preserved: true }
    writeFileSync(trustPath, JSON.stringify(raw))

    approveTrust('corp-jira', hash2)
    expect(getTrustState('corp-jira', hash2)).toBe('trusted')
    const updatedRaw = JSON.parse(readFileSync(trustPath, 'utf8'))
    expect(updatedRaw.futureMetadata).toEqual({ preserved: true })

    revokeTrust('corp-jira')
    expect(getTrustState('corp-jira', hash2)).toBe('approval-required')
  })

  test('guards against prototype property lookups such as constructor, __proto__, prototype, and toString', () => {
    const hash = computeConnectorTrustHash({
      kind: 'mcp-remote',
      mcpTransport: 'http',
      endpoint: 'http://safe.internal/mcp',
    })
    for (const key of ['constructor', '__proto__', 'prototype', 'toString']) {
      expect(getTrustEntry(key)).toBeUndefined()
      expect(getTrustState(key, hash)).toBe('approval-required')
      expect(() => revokeTrust(key)).not.toThrow()
    }
    for (const reserved of ['constructor', '__proto__', 'prototype']) {
      expect(() => approveTrust(reserved, hash)).toThrow('Invalid connector id')
    }
  })
})
