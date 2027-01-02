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

import {
  DEFAULT_MINIAPP_USE_CONFIG,
  assertMiniAppUseConfigPatch,
  getDefaultMiniAppBridgePluginPath,
  getDefaultMiniAppRegistryPath,
  getMiniAppUseConfigPath,
  invalidateMiniAppUseConfigCache,
  isMiniAppUseEnabled,
  loadMiniAppUseConfig,
  parseMiniAppUseConfig,
  resolveMiniAppUsePaths,
  saveMiniAppUseConfig,
} from '../config.js'

const tempDirs: string[] = []

function makeEnv(): NodeJS.ProcessEnv {
  const dir = mkdtempSync(join(tmpdir(), 'cc-haha-miniapp-config-'))
  tempDirs.push(dir)
  return { CLAUDE_CONFIG_DIR: dir }
}

function writeConfig(env: NodeJS.ProcessEnv, value: unknown): void {
  const path = getMiniAppUseConfigPath(env)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value))
  invalidateMiniAppUseConfigCache()
}

afterEach(() => {
  invalidateMiniAppUseConfigCache()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('mini program use config', () => {
  test('is disabled and fail-closed when no config file exists', () => {
    const env = makeEnv()
    const config = loadMiniAppUseConfig({ env, bypassCache: true })
    expect(config).toEqual(DEFAULT_MINIAPP_USE_CONFIG)
    expect(isMiniAppUseEnabled({ env, bypassCache: true })).toBe(false)
  })

  test('malformed JSON keeps the feature disabled', () => {
    const env = makeEnv()
    writeConfig(env, '{not json')
    const config = loadMiniAppUseConfig({ env, bypassCache: true })
    expect(config.enabled).toBe(false)
    expect(config.cdpPort).toBe(DEFAULT_MINIAPP_USE_CONFIG.cdpPort)
  })

  test('normalizes invalid hand-edited values', () => {
    const env = makeEnv()
    const bridgePath = join(env.CLAUDE_CONFIG_DIR!, 'custom-bridge.mjs')
    writeConfig(env, {
      enabled: true,
      cdpPort: 0,
      connectTimeoutMs: 10,
      startupTimeoutMs: 999_999,
      autoStart: 'yes',
      registryPath: 'relative/path.json',
      bridgePluginPath: bridgePath,
      wmpfCommand: ['  wmpfdebugger  ', ''],
      defaultAppId: 'not-an-appid',
    })
    const config = loadMiniAppUseConfig({ env, bypassCache: true })
    expect(config.enabled).toBe(true)
    expect(config.cdpPort).toBe(62000)
    expect(config.connectTimeoutMs).toBe(15_000)
    expect(config.startupTimeoutMs).toBe(30_000)
    expect(config.autoStart).toBe(false)
    expect(config.registryPath).toBeUndefined()
    expect(config.bridgePluginPath).toBe(bridgePath)
    expect(config.wmpfCommand).toEqual(['wmpfdebugger'])
    expect(config.defaultAppId).toBeUndefined()
  })

  test('resolves default registry and bridge paths under CLAUDE_CONFIG_DIR', () => {
    const env = makeEnv()
    expect(getDefaultMiniAppRegistryPath(env)).toBe(
      join(env.CLAUDE_CONFIG_DIR!, 'cc-haha', 'wmpf-miniapps.json'),
    )
    expect(getDefaultMiniAppBridgePluginPath(env)).toBe(
      join(env.CLAUDE_CONFIG_DIR!, 'cc-haha', 'wmpf-bridge', 'cc-haha-bridge.mjs'),
    )
    expect(resolveMiniAppUsePaths({}, env).registryPath).toBe(
      getDefaultMiniAppRegistryPath(env),
    )
  })

  test('saves atomically, preserves unknown keys, and round-trips', () => {
    const env = makeEnv()
    const configPath = getMiniAppUseConfigPath(env)
    const oldRegistryPath = join(env.CLAUDE_CONFIG_DIR!, 'old-registry.json')
    mkdirSync(join(configPath, '..'), { recursive: true })
    writeFileSync(
      configPath,
      JSON.stringify({
        enabled: false,
        customFutureKey: { keep: true },
        registryPath: oldRegistryPath,
      }),
    )
    invalidateMiniAppUseConfigCache()

    const saved = saveMiniAppUseConfig(
      {
        enabled: true,
        cdpPort: 62001,
        autoStart: true,
        wmpfCommand: ['wmpfdebugger'],
        defaultAppId: 'wx1234567890abcdef',
      },
      { env },
    )
    expect(saved.enabled).toBe(true)
    expect(saved.cdpPort).toBe(62001)
    expect(saved.updatedAt).toBeTruthy()

    const onDisk = JSON.parse(readFileSync(configPath, 'utf8'))
    expect(onDisk.customFutureKey).toEqual({ keep: true })
    expect(onDisk.registryPath).toBe(oldRegistryPath)
    expect(onDisk.enabled).toBe(true)
    expect(onDisk.defaultAppId).toBe('wx1234567890abcdef')

    const reloaded = loadMiniAppUseConfig({ env, bypassCache: true })
    expect(reloaded).toEqual(saved)
  })

  test('clears optional values with undefined patches', () => {
    const env = makeEnv()
    saveMiniAppUseConfig(
      {
        enabled: true,
        registryPath: join(env.CLAUDE_CONFIG_DIR!, 'registry.json'),
        defaultAppId: 'wx1234567890abcdef',
      },
      { env },
    )
    const cleared = saveMiniAppUseConfig(
      {
        registryPath: undefined,
        defaultAppId: undefined,
        wmpfCommand: undefined,
      },
      { env },
    )
    expect(cleared.registryPath).toBeUndefined()
    expect(cleared.defaultAppId).toBeUndefined()
    expect(cleared.wmpfCommand).toBeUndefined()
    const raw = JSON.parse(readFileSync(getMiniAppUseConfigPath(env), 'utf8'))
    expect('registryPath' in raw).toBe(false)
    expect('defaultAppId' in raw).toBe(false)
    expect(existsSync(getMiniAppUseConfigPath(env))).toBe(true)
  })

  test('rejects invalid patches before writing', () => {
    expect(() => assertMiniAppUseConfigPatch({ cdpPort: 70000 })).toThrow()
    expect(() => assertMiniAppUseConfigPatch({ enabled: 'yes' as never })).toThrow()
    expect(() =>
      assertMiniAppUseConfigPatch({ wmpfCommand: [] }),
    ).toThrow()
    expect(() =>
      assertMiniAppUseConfigPatch({ registryPath: 'relative.json' }),
    ).toThrow()
    expect(() =>
      assertMiniAppUseConfigPatch({ defaultAppId: 'invalid' }),
    ).toThrow()
  })

  test('parses command arrays through the public parser', () => {
    const parsed = parseMiniAppUseConfig({
      wmpfCommand: Array.from({ length: 40 }, (_, index) => `part-${index}`),
    })
    expect(parsed.wmpfCommand?.length).toBe(32)
  })
})