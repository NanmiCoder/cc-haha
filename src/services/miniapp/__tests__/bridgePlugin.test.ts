import { afterEach, describe, expect, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import {
  bridgePluginExists,
  ensureBridgePluginFile,
} from '../bridgePlugin.js'
import {
  BRIDGE_PLUGIN_SOURCE,
  BRIDGE_PLUGIN_VERSION_MARKER,
} from '../bridgePluginSource.js'
import { MiniAppUseError } from '../errors.js'

const tempDirs: string[] = []

function makeEnv(): NodeJS.ProcessEnv {
  const dir = mkdtempSync(join(tmpdir(), 'cc-haha-miniapp-bridge-'))
  tempDirs.push(dir)
  return { CLAUDE_CONFIG_DIR: dir }
}

function makeMiniApp(appId: string, id: string) {
  const closeListeners: Array<() => void> = []
  return {
    id,
    appId,
    target: {
      targetId: `target-${id}`,
      type: 'page',
      title: `Demo ${id}`,
      url: `https://servicewechat.com/${appId}/1/page-frame.html`,
    },
    closed: false,
    async connect() {
      throw new Error('not used in tests')
    },
    onClose(listener: () => void) {
      closeListeners.push(listener)
      return { dispose() {} }
    },
    close() {
      this.closed = true
      for (const listener of closeListeners.splice(0)) listener()
    },
  }
}

function makeContext(registryPath: string, miniapps: unknown[]) {
  return {
    version: '0.0.0-test',
    options: { 'cc-haha-bridge-registry': registryPath },
    logger: { info() {}, error() {}, debug() {} },
    wmpf: { pid: process.pid, version: 1 },
    miniapps,
  }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('WMPFDebugger bridge plugin file', () => {
  test('writes a versioned plugin source to the managed path', () => {
    const env = makeEnv()
    const first = ensureBridgePluginFile({ env })
    expect(first.exists).toBe(true)
    expect(first.managed).toBe(true)
    expect(first.updated).toBe(true)
    expect(first.path.endsWith('cc-haha-bridge.mjs')).toBe(true)
    expect(readFileSync(first.path, 'utf8')).toBe(BRIDGE_PLUGIN_SOURCE)
    expect(BRIDGE_PLUGIN_SOURCE.startsWith(BRIDGE_PLUGIN_VERSION_MARKER)).toBe(true)

    const second = ensureBridgePluginFile({ env })
    expect(second.updated).toBe(false)
    expect(bridgePluginExists({ env })).toBe(true)
  })

  test('refreshes a stale managed copy', () => {
    const env = makeEnv()
    const first = ensureBridgePluginFile({ env })
    writeFileSync(first.path, '// old bridge\n')
    const second = ensureBridgePluginFile({ env })
    expect(second.updated).toBe(true)
    expect(readFileSync(second.path, 'utf8')).toBe(BRIDGE_PLUGIN_SOURCE)
  })

  test('never overwrites an explicitly configured plugin path', () => {
    const env = makeEnv()
    const custom = join(env.CLAUDE_CONFIG_DIR!, 'my-bridge.mjs')
    mkdirSync(env.CLAUDE_CONFIG_DIR!, { recursive: true })
    writeFileSync(custom, '// custom plugin\n')
    const result = ensureBridgePluginFile({ pluginPath: custom, env })
    expect(result.managed).toBe(false)
    expect(result.updated).toBe(false)
    expect(readFileSync(custom, 'utf8')).toBe('// custom plugin\n')
  })

  test('fails when an explicitly configured plugin path is missing', () => {
    const env = makeEnv()
    expect(() =>
      ensureBridgePluginFile({
        pluginPath: join(env.CLAUDE_CONFIG_DIR!, 'missing.mjs'),
        env,
      }),
    ).toThrow(MiniAppUseError)
    expect(existsSync(join(env.CLAUDE_CONFIG_DIR!, 'missing.mjs'))).toBe(false)
  })
})

describe('WMPFDebugger bridge plugin runtime', () => {
  test('publishes connected mini programs and removes them on close', async () => {
    const env = makeEnv()
    const registryPath = join(env.CLAUDE_CONFIG_DIR!, 'wmpf-miniapps.json')
    const pluginFile = ensureBridgePluginFile({ env })
    const module = (await import(pathToFileURL(pluginFile.path).href)) as {
      default: {
        name: string
        apiVersion: number
        setup(context: unknown): void
        onMiniAppConnected(miniapp: unknown): void
        teardown(): void
      }
    }
    const plugin = module.default
    expect(plugin.name).toBe('cc-haha-bridge')
    expect(plugin.apiVersion).toBe(1)

    const first = makeMiniApp('wxAAAAAAAAAAAAAAAA', '1')
    plugin.setup(makeContext(registryPath, [first]))

    let registry = JSON.parse(readFileSync(registryPath, 'utf8'))
    expect(registry.version).toBe(1)
    expect(registry.pid).toBe(process.pid)
    expect(registry.miniapps).toHaveLength(1)
    expect(registry.miniapps[0]).toMatchObject({
      key: 'wxAAAAAAAAAAAAAAAA',
      appId: 'wxAAAAAAAAAAAAAAAA',
      id: '1',
      title: 'Demo 1',
    })

    const second = makeMiniApp('wxBBBBBBBBBBBBBBBB', '2')
    plugin.onMiniAppConnected(second)
    registry = JSON.parse(readFileSync(registryPath, 'utf8'))
    expect(registry.miniapps).toHaveLength(2)

    first.close()
    registry = JSON.parse(readFileSync(registryPath, 'utf8'))
    expect(registry.miniapps.map((entry: { key: string }) => entry.key)).toEqual([
      'wxBBBBBBBBBBBBBBBB',
    ])

    plugin.teardown()
    registry = JSON.parse(readFileSync(registryPath, 'utf8'))
    expect(registry.miniapps).toEqual([])
  })
})