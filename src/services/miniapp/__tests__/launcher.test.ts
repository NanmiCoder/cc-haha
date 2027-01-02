import { afterEach, describe, expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'

import {
  DEFAULT_MINIAPP_USE_CONFIG,
} from '../config.js'
import {
  buildWmpfDebuggerArgs,
  MiniAppDebuggerLauncher,
} from '../launcher.js'
import { MiniAppUseError } from '../errors.js'
import type { MiniAppUseConfig } from '../types.js'

const tempDirs: string[] = []

function makeEnv(): NodeJS.ProcessEnv {
  const dir = mkdtempSync(join(tmpdir(), 'cc-haha-miniapp-launcher-'))
  tempDirs.push(dir)
  return { CLAUDE_CONFIG_DIR: dir }
}

function makeConfig(overrides: Partial<MiniAppUseConfig> = {}): MiniAppUseConfig {
  return {
    ...DEFAULT_MINIAPP_USE_CONFIG,
    enabled: true,
    autoStart: true,
    wmpfCommand: ['fake-wmpfdebugger'],
    startupTimeoutMs: 1_000,
    ...overrides,
  }
}

interface FakeChild extends EventEmitter {
  pid: number
  stderr: PassThrough
  exitCode: number | null
  signalCode: NodeJS.Signals | null
  kill: (signal?: NodeJS.Signals) => boolean
  spawnfile?: string
  spawnargs?: string[]
}

function makeFakeChild(pid = 424242): FakeChild {
  const child = new EventEmitter() as FakeChild
  child.pid = pid
  child.stderr = new PassThrough()
  child.exitCode = null
  child.signalCode = null
  child.kill = signal => {
    child.signalCode = signal ?? 'SIGTERM'
    child.emit('exit', null, child.signalCode)
    return true
  }
  return child
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('WMPFDebugger launcher', () => {
  test('builds args with the bridge plugin and registry', () => {
    const args = buildWmpfDebuggerArgs({
      config: makeConfig({ autoDetect: true }),
      pluginPath: 'C:\\bridge\\cc-haha-bridge.mjs',
      registryPath: 'C:\\registry.json',
    })
    expect(args).toEqual([
      '--cdp-port',
      '62000',
      '--plugin',
      'C:\\bridge\\cc-haha-bridge.mjs',
      '--cc-haha-bridge-registry',
      'C:\\registry.json',
      '--auto-detect',
    ])
  })

  test('starts, waits for readiness, parses miniapp logs, and stops', async () => {
    const env = makeEnv()
    const child = makeFakeChild()
    const spawns: Array<{ command: string; args: string[] }> = []
    let probes = 0
    const launcher = new MiniAppDebuggerLauncher({
      env,
      spawnProcess: ((command: string, args: string[]) => {
        spawns.push({ command, args })
        return child
      }) as never,
      probePort: async () => {
        probes += 1
        return probes >= 2
      },
    })

    await launcher.start(makeConfig())
    expect(spawns).toHaveLength(1)
    expect(spawns[0]!.command).toBe('fake-wmpfdebugger')
    expect(spawns[0]!.args).toContain('--cc-haha-bridge-registry')
    expect(launcher.isRunning()).toBe(true)
    expect(launcher.getState()).toMatchObject({
      running: true,
      status: 'running',
      pid: child.pid,
    })

    child.stderr.write('[miniapp] #1 wxAAAAAAAAAAAAAAAA connected\r\n')
    child.stderr.write('[server] proxy server running on ws://localhost:62000\n')
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(launcher.getState().discovered).toEqual([
      { id: '1', appId: 'wxAAAAAAAAAAAAAAAA' },
    ])
    expect(launcher.getState().recentLog.length).toBeGreaterThanOrEqual(2)

    child.stderr.write('[miniapp] #1 wxAAAAAAAAAAAAAAAA disconnected\n')
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(launcher.getState().discovered).toEqual([])

    await launcher.stop()
    expect(child.signalCode).toBe('SIGTERM')
    expect(launcher.getState()).toMatchObject({
      running: false,
      status: 'stopped',
      discovered: [],
    })
    const registryPath = join(env.CLAUDE_CONFIG_DIR!, 'cc-haha', 'wmpf-miniapps.json')
    expect(existsSync(join(env.CLAUDE_CONFIG_DIR!, 'cc-haha', 'wmpf-bridge', 'cc-haha-bridge.mjs'))).toBe(true)
    expect(existsSync(registryPath)).toBe(false)
  })

  test('merges the injected config env with the process environment', async () => {
    const env = makeEnv()
    const child = makeFakeChild()
    let spawnedEnv: NodeJS.ProcessEnv | undefined
    const launcher = new MiniAppDebuggerLauncher({
      env,
      spawnProcess: ((
        _command: string,
        _args: string[],
        options: { env?: NodeJS.ProcessEnv },
      ) => {
        spawnedEnv = options.env
        return child
      }) as never,
      probePort: async () => true,
    })

    await launcher.start(makeConfig())
    expect(spawnedEnv?.CLAUDE_CONFIG_DIR).toBe(env.CLAUDE_CONFIG_DIR)
    expect(spawnedEnv?.PATH).toBe(process.env.PATH)
    await launcher.stop()
  })

  test('reports a spawn error quickly', async () => {
    const env = makeEnv()
    const child = makeFakeChild()
    const launcher = new MiniAppDebuggerLauncher({
      env,
      spawnProcess: (() => {
        setTimeout(() => child.emit('error', new Error('spawn ENOENT')), 0)
        return child
      }) as never,
      probePort: async () => false,
    })

    const failure = await launcher.start(makeConfig()).catch(error => error)
    expect(failure).toBeInstanceOf(MiniAppUseError)
    expect((failure as MiniAppUseError).message).toContain('spawn ENOENT')
    expect(launcher.isRunning()).toBe(false)
  })

  test('times out when the CDP port never opens and kills the child', async () => {
    const env = makeEnv()
    const child = makeFakeChild()
    const launcher = new MiniAppDebuggerLauncher({
      env,
      spawnProcess: (() => child) as never,
      probePort: async () => false,
    })

    const failure = await launcher.start(makeConfig()).catch(error => error)
    expect(failure).toBeInstanceOf(MiniAppUseError)
    expect((failure as MiniAppUseError).message).toContain('Timed out')
    expect(child.signalCode).toBe('SIGTERM')
    expect(launcher.isRunning()).toBe(false)
  }, 10_000)

  test('requires a configured command', async () => {
    const launcher = new MiniAppDebuggerLauncher({ env: makeEnv() })
    const failure = await launcher.start(
      makeConfig({ wmpfCommand: undefined }),
    ).catch(error => error)
    expect(failure).toBeInstanceOf(MiniAppUseError)
    expect((failure as MiniAppUseError).code).toBe('miniapp_launch_failed')
  })
})