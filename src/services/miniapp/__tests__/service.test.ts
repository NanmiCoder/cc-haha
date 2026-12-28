import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { MockCdpTransport } from '../../browserUse/__tests__/mockCdpTransport.js'
import {
  getDefaultMiniAppRegistryPath,
  invalidateMiniAppUseConfigCache,
  saveMiniAppUseConfig,
} from '../config.js'
import { MiniAppUseError } from '../errors.js'
import type { MiniAppDebuggerLauncher } from '../launcher.js'
import { MiniAppUseService } from '../service.js'
import type { MiniAppTransportOptions } from '../types.js'

const PNG_1PX =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const tempDirs: string[] = []

function makeEnv(): NodeJS.ProcessEnv {
  const dir = mkdtempSync(join(tmpdir(), 'cc-haha-miniapp-service-'))
  tempDirs.push(dir)
  return { CLAUDE_CONFIG_DIR: dir }
}

function enableConfig(env: NodeJS.ProcessEnv, overrides: Record<string, unknown> = {}) {
  return saveMiniAppUseConfig(
    {
      enabled: true,
      autoStart: false,
      cdpPort: 62000,
      connectTimeoutMs: 1_000,
      ...overrides,
    },
    { env },
  )
}

function writeRegistry(
  env: NodeJS.ProcessEnv,
  miniapps: Array<Record<string, unknown>>,
  pid: number = process.pid,
): void {
  const path = getDefaultMiniAppRegistryPath(env)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(
    path,
    JSON.stringify({ version: 1, pid, updatedAt: Date.now(), miniapps }),
  )
}

function makeTransport(): {
  transport: MockCdpTransport
  urls: string[]
  factory: (options: MiniAppTransportOptions) => Promise<MockCdpTransport>
} {
  const urls: string[] = []
  const transport = new MockCdpTransport()
  transport.onCommand('Page.getFrameTree', () => ({
    frameTree: {
      frame: {
        id: 'frame-1',
        loaderId: 'loader-1',
        url: 'https://servicewechat.com/wx1234567890abcdef/1/page-frame.html',
      },
    },
  }))
  transport.onCommand('Accessibility.getFullAXTree', () => ({ nodes: [] }))
  transport.onCommand('Runtime.evaluate', params => {
    const expression = String(params?.expression ?? '')
    if (expression === 'document.title || ""') {
      return { result: { value: 'Coffee Shop' } }
    }
    if (expression.includes('document.body?.innerText')) {
      return { result: { value: 'Hello from the mini program' } }
    }
    if (expression.includes('document.querySelector')) {
      return { result: { value: 'Selected text' } }
    }
    return {
      result: {
        value: {
          candidates: [],
          excludedBackendNodeIds: [],
          passwordBackendNodeIds: [],
          hints: {},
        },
      },
    }
  })
  transport.onCommand('Page.captureScreenshot', () => ({ data: PNG_1PX }))

  return {
    transport,
    urls,
    factory: async (options: MiniAppTransportOptions) => {
      urls.push(options.wsUrl)
      return transport
    },
  }
}

const services: MiniAppUseService[] = []

function makeService(env: NodeJS.ProcessEnv, factory: (options: MiniAppTransportOptions) => Promise<MockCdpTransport>): MiniAppUseService {
  const service = new MiniAppUseService({ env, transportFactory: factory })
  services.push(service)
  return service
}

afterEach(async () => {
  for (const service of services.splice(0)) {
    await service.dispose()
  }
  invalidateMiniAppUseConfigCache()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const APP_ID = 'wx1234567890abcdef'

describe('MiniAppUseService', () => {
  test('resolves the only connected mini program and snapshots it over CDP', async () => {
    const env = makeEnv()
    enableConfig(env)
    writeRegistry(env, [
      {
        key: APP_ID,
        id: '1',
        appId: APP_ID,
        title: 'Coffee Shop',
        url: 'https://servicewechat.com/wx1234567890abcdef/1/page-frame.html',
      },
    ])
    const { factory, urls } = makeTransport()
    const service = makeService(env, factory)

    const outcome = await service.snapshot({ screenshot: true, screenshotFormat: 'png' })
    expect(outcome.key).toBe(APP_ID)
    expect(outcome.appId).toBe(APP_ID)
    expect(outcome.title).toBe('Coffee Shop')
    expect(outcome.snapshot.refCount).toBe(0)
    expect(outcome.snapshot.screenshotDataUrl).toStartWith('data:image/png;base64,')
    expect(urls).toEqual([`ws://127.0.0.1:62000/${APP_ID}`])

    const second = await service.snapshot()
    expect(second.key).toBe(APP_ID)
    expect(urls).toHaveLength(1)

    const status = await service.getStatus()
    expect(status.connections).toHaveLength(1)
    expect(status.miniapps[0]).toMatchObject({
      key: APP_ID,
      connected: true,
      source: 'live',
    })
  })

  test('blocks password fields from the latest snapshot even without step.sensitive', async () => {
    const env = makeEnv()
    enableConfig(env)
    writeRegistry(env, [
      {
        key: APP_ID,
        appId: APP_ID,
        title: 'Login',
        url: 'https://servicewechat.com/wx1234567890abcdef/1/page-frame.html',
      },
    ])
    const transport = new MockCdpTransport()
    transport.onCommand('Page.getFrameTree', () => ({
      frameTree: {
        frame: {
          id: 'frame-1',
          loaderId: 'loader-1',
          url: 'https://servicewechat.com/wx1234567890abcdef/1/page-frame.html',
        },
      },
    }))
    transport.onCommand('Accessibility.getFullAXTree', () => ({
      nodes: [
        {
          nodeId: 'root',
          role: { value: 'RootWebArea' },
          name: { value: 'Login' },
          childIds: ['passwordField'],
        },
        {
          nodeId: 'passwordField',
          parentId: 'root',
          backendDOMNodeId: 201,
          role: { value: 'textbox' },
          name: { value: 'Password' },
        },
      ],
    }))
    transport.onCommand('Runtime.evaluate', params => {
      const expression = String(params?.expression ?? '')
      if (expression === 'document.title || ""') {
        return { result: { value: 'Login' } }
      }
      return {
        result: {
          value: {
            candidates: [],
            excludedBackendNodeIds: [],
            passwordBackendNodeIds: [201],
            hints: {},
          },
        },
      }
    })
    const service = makeService(env, async () => transport)

    const snapshot = await service.snapshot()
    const password = snapshot.snapshot.refs.find(entry => entry.isPassword)
    expect(password?.refId).toBe('@e1')

    const outcome = await service.act({
      steps: [{ action: 'fill', ref: password!.refId, text: 'secret' }],
    })
    expect('blocked' in outcome).toBe(true)
    if (!('blocked' in outcome)) return
    expect(outcome.code).toBe('sensitive_action_requires_confirmation')
    expect(outcome.stepAction).toBe('fill')
    expect(transport.commands.some(command => command.method === 'Input.insertText')).toBe(false)
  })

  test('executes non-sensitive steps and returns the appId', async () => {
    const env = makeEnv()
    enableConfig(env)
    writeRegistry(env, [
      {
        key: APP_ID,
        appId: APP_ID,
        title: 'Coffee Shop',
        url: 'https://servicewechat.com/wx1234567890abcdef/1/page-frame.html',
      },
    ])
    const { factory } = makeTransport()
    const service = makeService(env, factory)

    const outcome = await service.act({ steps: [{ action: 'wait', ms: 1 }] })
    expect('blocked' in outcome).toBe(false)
    if ('blocked' in outcome) return
    expect(outcome.key).toBe(APP_ID)
    expect(outcome.appId).toBe(APP_ID)
    expect(outcome.completedSteps).toBe(1)
    expect(outcome.results[0]?.status).toBe('ok')
  })

  test('blocks sensitive steps until the user confirms them', async () => {
    const env = makeEnv()
    enableConfig(env)
    writeRegistry(env, [
      {
        key: APP_ID,
        appId: APP_ID,
        title: 'Coffee Shop',
        url: 'https://servicewechat.com/wx1234567890abcdef/1/page-frame.html',
      },
    ])
    const { factory, transport } = makeTransport()
    const service = makeService(env, factory)

    const outcome = await service.act({
      steps: [{ action: 'fill', ref: '@e1', text: 'secret', sensitive: true }],
    })
    expect('blocked' in outcome).toBe(true)
    if (!('blocked' in outcome)) return
    expect(outcome.code).toBe('sensitive_action_requires_confirmation')
    expect(outcome.key).toBe(APP_ID)
    expect(outcome.stepIndex).toBe(0)
    expect(outcome.message).toContain('confirmSensitive=true')
    expect(
      transport.commands.some(command => command.method === 'Input.dispatchMouseEvent'),
    ).toBe(false)
  })

  test('inspects visible text', async () => {
    const env = makeEnv()
    enableConfig(env)
    writeRegistry(env, [{ key: APP_ID, appId: APP_ID, title: 'Coffee Shop', url: '' }])
    const { factory } = makeTransport()
    const service = makeService(env, factory)

    const outcome = await service.inspect({ kind: 'text' })
    expect(outcome.key).toBe(APP_ID)
    expect(outcome.inspection.wrappedContent.wrapped).toContain(
      'Hello from the mini program',
    )
  })

  test('requires an explicit appId when several mini programs are connected', async () => {
    const env = makeEnv()
    enableConfig(env)
    writeRegistry(env, [
      { key: APP_ID, appId: APP_ID, title: 'A', url: '' },
      {
        key: 'wxAAAAAAAAAAAAAAAA',
        appId: 'wxAAAAAAAAAAAAAAAA',
        title: 'B',
        url: '',
      },
    ])
    const { factory } = makeTransport()
    const service = makeService(env, factory)

    const failure = await service.snapshot().catch(error => error)
    expect(failure).toBeInstanceOf(MiniAppUseError)
    expect((failure as MiniAppUseError).message).toContain('pass appId')

    const outcome = await service.snapshot({ appId: APP_ID })
    expect(outcome.key).toBe(APP_ID)
  })

  test('honors defaultAppId when several mini programs are connected', async () => {
    const env = makeEnv()
    enableConfig(env, { defaultAppId: APP_ID })
    writeRegistry(env, [
      { key: APP_ID, appId: APP_ID, title: 'A', url: '' },
      {
        key: 'wxAAAAAAAAAAAAAAAA',
        appId: 'wxAAAAAAAAAAAAAAAA',
        title: 'B',
        url: '',
      },
    ])
    const { factory, urls } = makeTransport()
    const service = makeService(env, factory)

    const outcome = await service.snapshot()
    expect(outcome.key).toBe(APP_ID)
    expect(urls[0]).toContain(APP_ID)
  })

  test('fails closed when mini program use is disabled', async () => {
    const env = makeEnv()
    enableConfig(env, { enabled: false })
    const { factory } = makeTransport()
    const service = makeService(env, factory)

    const failure = await service.snapshot().catch(error => error)
    expect(failure).toBeInstanceOf(MiniAppUseError)
    expect((failure as MiniAppUseError).code).toBe('miniapp_disabled')
  })

  test('autoStart without a configured command fails with the setup hint', async () => {
    const env = makeEnv()
    enableConfig(env, { autoStart: true })
    const { factory } = makeTransport()
    const service = makeService(env, factory)

    const failure = await service.snapshot().catch(error => error)
    expect(failure).toBeInstanceOf(MiniAppUseError)
    expect((failure as MiniAppUseError).code).toBe('miniapp_launch_failed')
    expect((failure as MiniAppUseError).message).toContain('wmpfCommand')
    expect((failure as MiniAppUseError).message).toContain('WMPFDebugger')
  })

  test('autoStart launches the debugger and then resolves the opened mini program', async () => {
    const env = makeEnv()
    enableConfig(env, {
      autoStart: true,
      wmpfCommand: ['wmpfdebugger'],
    })
    let running = false
    let launches = 0
    const launcher = {
      isRunning: () => running,
      getState: () => ({
        configured: true,
        running,
        status: running ? 'running' : 'stopped',
        recentLog: [],
        discovered: [],
      }),
      start: async () => {
        running = true
        launches += 1
        writeRegistry(env, [
          {
            key: APP_ID,
            appId: APP_ID,
            title: 'Coffee Shop',
            url: 'https://servicewechat.com/wx1234567890abcdef/1/page-frame.html',
          },
        ])
      },
      stop: async () => {
        running = false
      },
    } as unknown as MiniAppDebuggerLauncher
    const { factory, urls } = makeTransport()
    const service = new MiniAppUseService({
      env,
      launcher,
      transportFactory: factory,
    })
    services.push(service)

    const outcome = await service.snapshot()
    expect(launches).toBe(1)
    expect(outcome.key).toBe(APP_ID)
    expect(urls).toHaveLength(1)
  })

  test('ignores a stale registry and explains the setup', async () => {
    const env = makeEnv()
    enableConfig(env)
    writeRegistry(env, [
      { key: APP_ID, appId: APP_ID, title: 'A', url: '' },
    ], 2_000_000_000)
    const { factory } = makeTransport()
    const service = makeService(env, factory)

    const status = await service.getStatus()
    expect(status.registry.stale).toBe(true)
    expect(status.miniapps).toEqual([])

    const failure = await service.snapshot().catch(error => error)
    expect(failure).toBeInstanceOf(MiniAppUseError)
    expect((failure as MiniAppUseError).message).toContain('WMPFDebugger')
    expect((failure as MiniAppUseError).message).toContain('cc-haha-bridge')
  })

  test('drops a connection when the transport disconnects', async () => {
    const env = makeEnv()
    enableConfig(env)
    writeRegistry(env, [{ key: APP_ID, appId: APP_ID, title: 'A', url: '' }])
    const { factory, transport } = makeTransport()
    const service = makeService(env, factory)

    await service.snapshot()
    expect((await service.getStatus()).connections).toHaveLength(1)
    transport.simulateDisconnect('mini program closed')
    expect((await service.getStatus()).connections).toHaveLength(0)
  })

  test('updateConfig disconnects and stops following a port change', async () => {
    const env = makeEnv()
    enableConfig(env)
    writeRegistry(env, [{ key: APP_ID, appId: APP_ID, title: 'A', url: '' }])
    const { factory } = makeTransport()
    const service = makeService(env, factory)

    await service.snapshot()
    const updated = service.updateConfig({ cdpPort: 62001 })
    expect(updated.cdpPort).toBe(62001)
    const status = await service.getStatus()
    expect(status.connections).toHaveLength(0)
    expect(status.paths.bridgePluginExists).toBe(true)
  })
})