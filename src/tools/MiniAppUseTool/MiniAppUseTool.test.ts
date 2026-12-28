import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { MockCdpTransport } from '../../services/browserUse/__tests__/mockCdpTransport.js'
import {
  getDefaultMiniAppRegistryPath,
  invalidateMiniAppUseConfigCache,
  saveMiniAppUseConfig,
} from '../../services/miniapp/config.js'
import {
  MiniAppUseService,
  resetMiniAppUseServiceForTests,
  setMiniAppUseServiceForTests,
  setMiniAppTransportFactoryForTests,
} from '../../services/miniapp/service.js'
import { getAgentProfile, setAgentProfile } from '../../utils/agentProfile.js'
import {
  MiniAppActTool,
  MiniAppInspectTool,
  MiniAppSnapshotTool,
  MiniAppTabsTool,
  isMiniAppUseToolName,
  miniAppUseTools,
} from './index.js'
import type { MiniAppTransportOptions } from '../../services/miniapp/types.js'

const PNG_1PX =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const APP_ID = 'wx1234567890abcdef'
const ENV_KEYS = ['CLAUDE_CONFIG_DIR'] as const
const savedEnv = new Map<string, string | undefined>()
const savedProfile = getAgentProfile()
let tempDir: string
let service: MiniAppUseService | null = null

function writeRegistry(miniapps: Array<Record<string, unknown>>): void {
  const path = getDefaultMiniAppRegistryPath()
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(
    path,
    JSON.stringify({ version: 1, pid: process.pid, updatedAt: Date.now(), miniapps }),
  )
}

function makeTransportFactory(): {
  factory: (options: MiniAppTransportOptions) => Promise<MockCdpTransport>
  transport: MockCdpTransport
} {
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
        nodeId: '1',
        role: { value: 'button' },
        name: { value: 'Order now' },
        backendDOMNodeId: 1,
      },
    ],
  }))
  transport.onCommand('Runtime.evaluate', params => {
    const expression = String(params?.expression ?? '')
    if (expression === 'document.title || ""') {
      return { result: { value: 'Coffee Shop' } }
    }
    if (expression.includes('document.body?.innerText')) {
      return { result: { value: 'Hello from the mini program' } }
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
    factory: async () => transport,
  }
}

function context(): never {
  return { abortController: new AbortController() } as never
}

beforeEach(() => {
  for (const key of ENV_KEYS) {
    savedEnv.set(key, process.env[key])
  }
  tempDir = mkdtempSync(join(tmpdir(), 'cc-haha-miniapp-tool-'))
  process.env.CLAUDE_CONFIG_DIR = tempDir
  invalidateMiniAppUseConfigCache()
  setAgentProfile('standard')
})

afterEach(async () => {
  await resetMiniAppUseServiceForTests()
  service = null
  setMiniAppTransportFactoryForTests(null)
  invalidateMiniAppUseConfigCache()
  setAgentProfile(savedProfile)
  for (const key of ENV_KEYS) {
    const value = savedEnv.get(key)
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  savedEnv.clear()
  rmSync(tempDir, { recursive: true, force: true })
})

function enableAndInjectService(factory: (options: MiniAppTransportOptions) => Promise<MockCdpTransport>): MiniAppUseService {
  saveMiniAppUseConfig({
    enabled: true,
    autoStart: false,
    cdpPort: 62000,
    connectTimeoutMs: 1_000,
  })
  service = new MiniAppUseService({ transportFactory: factory })
  setMiniAppUseServiceForTests(service)
  return service
}

describe('MiniAppUseTool', () => {
  test('registers four mini program tools and only matches their names', () => {
    expect(miniAppUseTools).toHaveLength(4)
    expect(miniAppUseTools.map(tool => tool.name)).toEqual([
      'MiniAppTabs',
      'MiniAppSnapshot',
      'MiniAppAct',
      'MiniAppInspect',
    ])
    expect(isMiniAppUseToolName('MiniAppTabs')).toBe(true)
    expect(isMiniAppUseToolName('BrowserTabs')).toBe(false)
  })

  test('lists connected mini programs with registry status', async () => {
    writeRegistry([
      {
        key: APP_ID,
        id: '1',
        appId: APP_ID,
        title: 'Coffee Shop',
        url: 'https://servicewechat.com/wx1234567890abcdef/1/page-frame.html',
      },
    ])
    const { factory } = makeTransportFactory()
    enableAndInjectService(factory)

    const result = (await MiniAppTabsTool.call(
      { action: 'list' },
      context(),
    )) as { data: Record<string, unknown> }
    expect(result.data.enabled).toBe(true)
    expect(result.data.cdpPort).toBe(62000)
    expect(result.data.miniapps).toMatchObject([
      {
        key: APP_ID,
        appId: APP_ID,
        title: 'Coffee Shop',
        connected: false,
        source: 'registry',
      },
    ])
    expect(result.data.setupHint).toBeUndefined()
  })

  test('explains setup when no mini program is connected', async () => {
    const { factory } = makeTransportFactory()
    enableAndInjectService(factory)

    const result = (await MiniAppTabsTool.call(
      { action: 'list' },
      context(),
    )) as { data: Record<string, unknown> }
    expect(result.data.miniapps).toEqual([])
    expect(String(result.data.setupHint)).toContain('WMPFDebugger')
    expect(String(result.data.setupHint)).toContain('cc-haha-bridge')
  })

  test('keeps a read-only listing usable when autoStart has no command', async () => {
    const { factory } = makeTransportFactory()
    enableAndInjectService(factory)
    saveMiniAppUseConfig({ autoStart: true })

    const result = (await MiniAppTabsTool.call(
      { action: 'list' },
      context(),
    )) as { data: Record<string, unknown> }
    expect(result.data.miniapps).toEqual([])
    expect(result.data.launcher).toMatchObject({ running: false })
    expect(String(result.data.setupHint)).toContain('WMPFDebugger')
  })

  test('formats snapshot screenshots as an image content block', async () => {
    writeRegistry([{ key: APP_ID, appId: APP_ID, title: 'Coffee Shop', url: '' }])
    const { factory } = makeTransportFactory()
    enableAndInjectService(factory)

    const result = (await MiniAppSnapshotTool.call(
      { screenshot: true, screenshotFormat: 'png' },
      context(),
    )) as { data: Record<string, unknown> }
    expect(result.data.appId).toBe(APP_ID)
    expect(result.data.surface).toBe('wechat-miniapp')

    const content = MiniAppSnapshotTool.mapToolResultToToolResultBlockParam(
      result.data,
      'tool-use-1',
    ) as { content: Array<{ type: string; source?: { media_type: string } }> }
    expect(Array.isArray(content.content)).toBe(true)
    expect(content.content[1]).toMatchObject({
      type: 'image',
      source: { media_type: 'image/png' },
    })
    expect(content.content[0]).toMatchObject({ type: 'text' })
  })

  test('blocks sensitive act steps and reports the confirmation requirement', async () => {
    writeRegistry([{ key: APP_ID, appId: APP_ID, title: 'Coffee Shop', url: '' }])
    const { factory } = makeTransportFactory()
    enableAndInjectService(factory)

    const result = (await MiniAppActTool.call(
      {
        steps: [{ action: 'fill', ref: '@e1', text: 'secret', sensitive: true }],
      },
      context(),
    )) as { data: Record<string, unknown> }
    expect(result.data.blocked).toBe(true)
    expect(result.data.code).toBe('sensitive_action_requires_confirmation')
    expect(result.data.surface).toBe('wechat-miniapp')
    expect(String(result.data.message)).toContain('confirmSensitive=true')
  })

  test('inspects content and marks eval as non-read-only', async () => {
    writeRegistry([{ key: APP_ID, appId: APP_ID, title: 'Coffee Shop', url: '' }])
    const { factory } = makeTransportFactory()
    enableAndInjectService(factory)

    const result = (await MiniAppInspectTool.call(
      { kind: 'text' },
      context(),
    )) as { data: Record<string, unknown> }
    expect(result.data.surface).toBe('wechat-miniapp')
    expect(JSON.stringify(result.data.wrappedContent)).toContain(
      'Hello from the mini program',
    )
    expect(MiniAppInspectTool.isReadOnly({ kind: 'text' })).toBe(true)
    expect(MiniAppInspectTool.isReadOnly({ kind: 'eval' })).toBe(false)
  })

  test('is disabled for the lean agent profile', () => {
    saveMiniAppUseConfig({ enabled: true })
    invalidateMiniAppUseConfigCache()
    setAgentProfile('lean')
    expect(MiniAppTabsTool.isEnabled?.()).toBe(false)
    setAgentProfile('standard')
    expect(MiniAppTabsTool.isEnabled?.()).toBe(true)
  })
})