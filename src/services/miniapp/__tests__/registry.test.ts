import { afterEach, describe, expect, test } from 'bun:test'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  invalidateMiniAppRegistryCache,
  isMiniAppDebuggerProcessAlive,
  readMiniAppRegistry,
} from '../registry.js'

const tempDirs: string[] = []

function makeRegistryPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cc-haha-miniapp-registry-'))
  tempDirs.push(dir)
  return join(dir, 'wmpf-miniapps.json')
}

function writeRegistry(path: string, value: unknown): void {
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value))
  invalidateMiniAppRegistryCache(path)
}

function deadPid(): number {
  const result = spawnSync(process.execPath, ['-e', ''], { stdio: 'ignore' })
  return result.pid ?? 999_999
}

afterEach(() => {
  invalidateMiniAppRegistryCache()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('mini program registry', () => {
  test('reports a missing registry as unavailable', () => {
    const state = readMiniAppRegistry(makeRegistryPath())
    expect(state.available).toBe(false)
    expect(state.stale).toBe(false)
    expect(state.miniapps).toEqual([])
  })

  test('parses, sanitizes, deduplicates, and derives appIds from URLs', () => {
    const path = makeRegistryPath()
    writeRegistry(path, {
      version: 1,
      pid: process.pid,
      updatedAt: 1_700_000_000_000,
      miniapps: [
        {
          key: 'wx1234567890abcdef',
          id: '1',
          appId: 'wx1234567890abcdef',
          title: '  Coffee\u0000 Shop  ',
          url: 'https://servicewechat.com/wx1234567890abcdef/1/page-frame.html',
          targetId: 'target-1',
          connectedAt: 1_700_000_000_000,
        },
        {
          id: '2',
          url: 'https://servicewechat.com/wxZZZZZZZZZZZZZZZZ/2/page-frame.html',
          title: 'Second',
        },
        {
          key: 'wx1234567890abcdef',
          id: 'duplicate',
          title: 'Duplicate',
        },
        { appId: 'not-an-appid' },
        'garbage',
      ],
    })
    const state = readMiniAppRegistry(path)
    expect(state.available).toBe(true)
    expect(state.stale).toBe(false)
    expect(state.pid).toBe(process.pid)
    expect(state.updatedAt).toBe(1_700_000_000_000)
    expect(state.miniapps).toHaveLength(2)
    expect(state.miniapps[0]).toMatchObject({
      key: 'wx1234567890abcdef',
      id: '1',
      appId: 'wx1234567890abcdef',
      title: 'Coffee  Shop',
      targetId: 'target-1',
    })
    expect(state.miniapps[1]).toMatchObject({
      key: 'wxZZZZZZZZZZZZZZZZ',
      id: '2',
      appId: 'wxZZZZZZZZZZZZZZZZ',
    })
  })

  test('marks a registry from an exited WMPFDebugger as stale', () => {
    const path = makeRegistryPath()
    writeRegistry(path, {
      version: 1,
      pid: deadPid(),
      updatedAt: Date.now(),
      miniapps: [
        {
          key: 'wx1234567890abcdef',
          appId: 'wx1234567890abcdef',
          title: 'Stale',
          url: '',
        },
      ],
    })
    const state = readMiniAppRegistry(path)
    expect(state.available).toBe(true)
    expect(state.stale).toBe(true)
  })

  test('detects process liveness conservatively', () => {
    expect(isMiniAppDebuggerProcessAlive(process.pid)).toBe(true)
    expect(isMiniAppDebuggerProcessAlive(0)).toBe(false)
    expect(isMiniAppDebuggerProcessAlive(-1)).toBe(false)
  })

  test('rejects malformed JSON, unsupported versions, directories, and oversized files', () => {
    const path = makeRegistryPath()
    writeRegistry(path, '{')
    expect(readMiniAppRegistry(path)).toMatchObject({
      available: false,
      error: expect.any(String),
    })

    writeRegistry(path, { version: 2, pid: process.pid, miniapps: [] })
    expect(readMiniAppRegistry(path).available).toBe(false)

    rmSync(path, { force: true })
    mkdirSync(path)
    expect(readMiniAppRegistry(path).available).toBe(false)
    rmSync(path, { recursive: true, force: true })

    writeRegistry(path, { version: 1, pid: process.pid, miniapps: [], pad: 'x'.repeat(600_000) })
    expect(readMiniAppRegistry(path).available).toBe(false)
  })

  test('recomputes process liveness on cache hits', async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore',
    })
    const path = makeRegistryPath()
    try {
      writeRegistry(path, {
        version: 1,
        pid: child.pid,
        miniapps: [
          {
            key: 'wxAAAAAAAAAAAAAAAA',
            appId: 'wxAAAAAAAAAAAAAAAA',
            title: 'A',
            url: '',
          },
        ],
      })
      expect(readMiniAppRegistry(path).stale).toBe(false)

      const exited = new Promise<void>(resolve => child.once('exit', () => resolve()))
      expect(child.kill()).toBe(true)
      await exited

      expect(readMiniAppRegistry(path).stale).toBe(true)
    } finally {
      child.kill()
    }
  })

  test('cache follows file updates', () => {
    const path = makeRegistryPath()
    writeRegistry(path, {
      version: 1,
      pid: process.pid,
      miniapps: [{ key: 'wxAAAAAAAAAAAAAAAA', appId: 'wxAAAAAAAAAAAAAAAA', title: 'A', url: '' }],
    })
    expect(readMiniAppRegistry(path).miniapps[0]?.title).toBe('A')

    writeRegistry(path, {
      version: 1,
      pid: process.pid,
      miniapps: [{ key: 'wxBBBBBBBBBBBBBBBB', appId: 'wxBBBBBBBBBBBBBBBB', title: 'B', url: '' }],
    })
    expect(readMiniAppRegistry(path).miniapps[0]?.title).toBe('B')
  })
})