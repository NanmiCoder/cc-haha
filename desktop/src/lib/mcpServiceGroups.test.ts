import { describe, expect, it } from 'vitest'
import {
  getProjectServiceCopies,
  groupProjectServices,
  mcpConfigFingerprint,
  sortProjectCopies,
} from './mcpServiceGroups'
import type { McpServerRecord } from '../types/mcp'

function server(
  projectPath: string,
  overrides: Partial<McpServerRecord> = {},
): McpServerRecord {
  return {
    name: 'inventory-demo',
    scope: 'project',
    transport: 'stdio',
    enabled: true,
    status: 'connected',
    statusLabel: 'Connected',
    configLocation: `${projectPath}/.mcp.json`,
    summary: 'npx inventory',
    canEdit: true,
    canRemove: true,
    canReconnect: true,
    canToggle: true,
    projectPath,
    config: { type: 'stdio', command: 'npx', args: ['inventory'], env: {} },
    ...overrides,
  }
}

describe('mcpServiceGroups', () => {
  it('groups the same project-scoped name into one service', () => {
    const group = groupProjectServices([
      server('/workspace/b'),
      server('/workspace/a'),
    ], '/workspace/b')[0]!

    expect(group.name).toBe('inventory-demo')
    expect(group.copies).toHaveLength(2)
    expect(group.primary.projectPath).toBe('/workspace/b')
    expect(group.configConsistent).toBe(true)
    expect(group.connectedCount).toBe(2)
    expect(group.enabledCount).toBe(2)
  })

  it('produces identical fingerprints regardless of nested object key order', () => {
    const left = mcpConfigFingerprint({
      type: 'stdio',
      command: 'npx',
      args: ['inventory'],
      env: { B: '2', A: '1' },
    })
    const right = mcpConfigFingerprint({
      command: 'npx',
      type: 'stdio',
      env: { A: '1', B: '2' },
      args: ['inventory'],
    })

    expect(left).toBe(right)
  })

  it('marks diverging editable configs as a conflict', () => {
    const group = groupProjectServices([
      server('/workspace/a'),
      server('/workspace/b', {
        config: { type: 'stdio', command: 'npx', args: ['other'], env: {} },
      }),
    ])[0]!

    expect(group.configConsistent).toBe(false)
  })

  it('excludes disabled copies from connected and attention counts', () => {
    const group = groupProjectServices([
      server('/workspace/a', { enabled: true, status: 'connected' }),
      server('/workspace/b', { enabled: false, status: 'connected' }),
      server('/workspace/c', { enabled: false, status: 'failed' }),
    ])[0]!

    expect(group.connectedCount).toBe(1)
    expect(group.enabledCount).toBe(1)
    expect(group.hasAttention).toBe(false)
    expect(group.hasFailure).toBe(false)
  })

  it('keeps different names as separate services', () => {
    const groups = groupProjectServices([
      server('/workspace/a'),
      server('/workspace/b', { name: 'other' }),
    ])

    expect(groups.map((group) => group.name)).toEqual(['inventory-demo', 'other'])
  })

  it('does not group user-scoped servers with project copies', () => {
    const groups = groupProjectServices([
      server('/workspace/a'),
      server('/workspace/a', { scope: 'user', projectPath: undefined }),
    ])

    expect(groups).toHaveLength(1)
    expect(groups[0]!.copies).toHaveLength(1)
  })

  it('sorts the active project first, then by path', () => {
    const copies = sortProjectCopies(
      [server('/workspace/c'), server('/workspace/a'), server('/workspace/b')],
      '/workspace/c',
    )

    expect(copies.map((copy) => copy.projectPath)).toEqual([
      '/workspace/c',
      '/workspace/a',
      '/workspace/b',
    ])
  })

  it('dedupes project copies by project path and prefers active context', () => {
    const copies = getProjectServiceCopies('inventory-demo', [
      server('/workspace/a', { configLocation: '/workspace/.mcp.json', activeInCurrentContext: false }),
      server('/workspace/a', { activeInCurrentContext: true }),
    ])

    expect(copies).toHaveLength(1)
    expect(copies[0]!.activeInCurrentContext).toBe(true)
  })
})
