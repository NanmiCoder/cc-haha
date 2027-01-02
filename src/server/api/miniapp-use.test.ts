import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { handleMiniAppUseApi } from './miniapp-use.js'
import {
  getDefaultMiniAppRegistryPath,
  invalidateMiniAppUseConfigCache,
  saveMiniAppUseConfig,
} from '../../services/miniapp/config.js'
import { MiniAppUseService } from '../../services/miniapp/service.js'

const tempDirs: string[] = []

function makeEnv(): NodeJS.ProcessEnv {
  const dir = mkdtempSync(join(tmpdir(), 'cc-haha-miniapp-api-'))
  tempDirs.push(dir)
  return { CLAUDE_CONFIG_DIR: dir }
}

function request(
  path: string,
  init?: RequestInit,
): Promise<Response> {
  return handleMiniAppUseApi(
    new Request(`http://localhost${path}`, init),
    new URL(`http://localhost${path}`),
    path.split('/').filter(Boolean),
    service,
  )
}

let service: MiniAppUseService

afterEach(async () => {
  await service?.dispose()
  invalidateMiniAppUseConfigCache()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('handleMiniAppUseApi', () => {
  test('returns the default config and status', async () => {
    const env = makeEnv()
    service = new MiniAppUseService({ env })

    const config = await request('/api/miniapp-use/config')
    expect(config.status).toBe(200)
    expect(await config.json()).toMatchObject({
      enabled: false,
      cdpPort: 62000,
      autoStart: false,
    })

    const status = await request('/api/miniapp-use/status')
    expect(status.status).toBe(200)
    const body = (await status.json()) as Record<string, unknown>
    expect(body.enabled).toBe(false)
    expect(body.miniapps).toEqual([])
    expect(body.registry).toMatchObject({ available: false })
    expect(String(body.setupHint)).toContain('WMPFDebugger')
  })

  test('updates config and lists registry entries', async () => {
    const env = makeEnv()
    service = new MiniAppUseService({ env })
    const registryPath = getDefaultMiniAppRegistryPath(env)
    mkdirSync(join(registryPath, '..'), { recursive: true })
    writeFileSync(
      registryPath,
      JSON.stringify({
        version: 1,
        pid: process.pid,
        updatedAt: Date.now(),
        miniapps: [
          {
            key: 'wx1234567890abcdef',
            appId: 'wx1234567890abcdef',
            title: 'Coffee Shop',
            url: '',
          },
        ],
      }),
    )

    const saved = await request('/api/miniapp-use/config', {
      method: 'PUT',
      body: JSON.stringify({ enabled: true, cdpPort: 62001 }),
      headers: { 'content-type': 'application/json' },
    })
    expect(saved.status).toBe(200)
    expect(await saved.json()).toMatchObject({ enabled: true, cdpPort: 62001 })

    const status = await request('/api/miniapp-use/status')
    const body = (await status.json()) as Record<string, unknown>
    expect(body.miniapps).toMatchObject([
      { key: 'wx1234567890abcdef', title: 'Coffee Shop', source: 'registry' },
    ])
    expect(body.config).toMatchObject({ cdpPort: 62001 })
  })

  test('rejects unknown and invalid config patches', async () => {
    const env = makeEnv()
    service = new MiniAppUseService({ env })

    const unknown = await request('/api/miniapp-use/config', {
      method: 'PUT',
      body: JSON.stringify({ enabled: true, arbitrary: 1 }),
      headers: { 'content-type': 'application/json' },
    })
    expect(unknown.status).toBe(400)

    const invalid = await request('/api/miniapp-use/config', {
      method: 'PUT',
      body: JSON.stringify({ cdpPort: 70_000 }),
      headers: { 'content-type': 'application/json' },
    })
    expect(invalid.status).toBe(400)
    expect(String((await invalid.json() as { error: string }).error)).toContain(
      'cdpPort',
    )

    const malformed = await request('/api/miniapp-use/config', {
      method: 'PUT',
      body: '{',
      headers: { 'content-type': 'application/json' },
    })
    expect(malformed.status).toBe(400)
  })

  test('disconnects all connections and returns 404 for unknown routes', async () => {
    const env = makeEnv()
    saveMiniAppUseConfig({ enabled: true }, { env })
    service = new MiniAppUseService({ env })

    const disconnected = await request('/api/miniapp-use/disconnect', {
      method: 'POST',
    })
    expect(disconnected.status).toBe(200)
    expect(await disconnected.json()).toEqual({ ok: true })
    expect((await service.getStatus()).connections).toEqual([])

    const missing = await request('/api/miniapp-use/nope')
    expect(missing.status).toBe(404)
  })
})