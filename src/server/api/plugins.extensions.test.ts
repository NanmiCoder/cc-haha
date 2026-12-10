import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _setGlobalConfigCacheForTesting, getProjectPathForConfig } from '../../utils/config.js'
import { getGlobalClaudeFile } from '../../utils/env.js'
import { clearAllCaches } from '../../utils/plugins/cacheUtils.js'
import { clearInstalledPluginsCache } from '../../utils/plugins/installedPluginsManager.js'
import { clearMarketplacesCache } from '../../utils/plugins/marketplaceManager.js'
import { clearPluginCache } from '../../utils/plugins/pluginLoader.js'
import { clearPluginOptionsCache, loadPluginOptions } from '../../utils/plugins/pluginOptionsStorage.js'
import { resetSettingsCache } from '../../utils/settings/settingsCache.js'
import { handlePluginsApi } from './plugins.js'

function req(method: string, path: string, body?: unknown) {
  const url = new URL(`http://localhost:3456${path}`)
  const init: RequestInit = { method }
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  const request = new Request(url.toString(), init)
  return { req: request, url, segments: url.pathname.split('/').filter(Boolean) }
}

describe('Plugins API extensions: marketplaces, install, and options', () => {
  let tmpDir: string
  let origConfigDir: string | undefined
  let origHome: string | undefined

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'plugins-ext-api-'))
    origConfigDir = process.env.CLAUDE_CONFIG_DIR
    origHome = process.env.HOME
    process.env.CLAUDE_CONFIG_DIR = join(tmpDir, '.claude')
    process.env.HOME = tmpDir
    getGlobalClaudeFile.cache?.clear?.()
    getProjectPathForConfig.cache?.clear?.()
    _setGlobalConfigCacheForTesting(null)
    clearAllCaches()
    clearMarketplacesCache()
    clearInstalledPluginsCache()
    clearPluginCache('plugins-ext-setup')
    clearPluginOptionsCache()
    resetSettingsCache()
  })

  afterEach(() => {
    clearAllCaches()
    clearMarketplacesCache()
    clearInstalledPluginsCache()
    clearPluginCache('plugins-ext-teardown')
    clearPluginOptionsCache()
    resetSettingsCache()
    if (origConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = origConfigDir
    if (origHome === undefined) delete process.env.HOME
    else process.env.HOME = origHome
    getGlobalClaudeFile.cache?.clear?.()
    getProjectPathForConfig.cache?.clear?.()
    _setGlobalConfigCacheForTesting(null)
    rmSync(tmpDir, { recursive: true, force: true })
  })

  test('manages local marketplaces, installs a plugin, and saves/reads userConfig options without exposing secrets', async () => {
    // Build a local fixture marketplace with one plugin declaring userConfig (sensitive + non-sensitive)
    const mktDir = join(tmpDir, 'corp-marketplace')
    const pluginDir = join(mktDir, 'plugins', 'corp-crm')
    mkdirSync(join(mktDir, '.claude-plugin'), { recursive: true })
    mkdirSync(join(pluginDir, '.claude-plugin'), { recursive: true })

    writeFileSync(
      join(pluginDir, '.claude-plugin', 'plugin.json'),
      JSON.stringify({
        name: 'corp-crm',
        version: '1.0.0',
        description: 'Internal CRM plugin',
        userConfig: {
          baseUrl: {
            type: 'string',
            title: 'CRM Base URL',
            description: 'Base URL for internal CRM server',
            placeholder: 'http://crm.internal.local',
            required: true,
          },
          region: {
            type: 'string',
            title: 'Region',
            description: 'Deployment region',
            options: ['cn', 'us', 'eu'],
            default: 'cn',
          },
          apiSecret: {
            type: 'string',
            title: 'API Secret',
            description: 'Secret token for CRM API',
            sensitive: true,
            required: true,
          },
        },
      }),
    )

    writeFileSync(
      join(mktDir, '.claude-plugin', 'marketplace.json'),
      JSON.stringify({
        name: 'corp-local',
        owner: { name: 'Corp IT' },
        plugins: [
          {
            name: 'corp-crm',
            source: './plugins/corp-crm',
            version: '1.0.0',
          },
        ],
      }),
    )

    // 1. Add marketplace (rejects unsupported "name" field)
    const badAddReq = req('POST', '/api/plugins/marketplaces', { source: mktDir, name: 'ignored' })
    expect((await handlePluginsApi(badAddReq.req, badAddReq.url, badAddReq.segments)).status).toBe(400)

    const addReq = req('POST', '/api/plugins/marketplaces', { source: mktDir })
    const addRes = await handlePluginsApi(addReq.req, addReq.url, addReq.segments)
    expect(addRes.status).toBe(201)
    const addBody = (await addRes.json()) as { ok: boolean, marketplace?: { name: string } }
    expect(addBody.ok).toBe(true)
    expect(addBody.marketplace?.name).toBe('corp-local')

    // 2. List marketplaces
    const listReq = req('GET', '/api/plugins/marketplaces')
    const listRes = await handlePluginsApi(listReq.req, listReq.url, listReq.segments)
    expect(listRes.status).toBe(200)
    const listBody = (await listRes.json()) as { marketplaces: Array<{ name: string }> }
    expect(listBody.marketplaces.map((m) => m.name)).toContain('corp-local')

    // 3. Update marketplace
    const updReq = req('POST', '/api/plugins/marketplaces/corp-local/update')
    const updRes = await handlePluginsApi(updReq.req, updReq.url, updReq.segments)
    expect(updRes.status).toBe(200)

    // 4. Install plugin from marketplace
    const instReq = req('POST', '/api/plugins/install', { spec: 'corp-crm@corp-local', scope: 'user' })
    const instRes = await handlePluginsApi(instReq.req, instReq.url, instReq.segments)
    expect(instRes.status).toBe(200)
    const instBody = (await instRes.json()) as { ok: boolean, pluginId?: string }
    expect(instBody.ok).toBe(true)
    expect(instBody.pluginId).toBe('corp-crm@corp-local')

    // 5. GET plugin options (empty initially, returns schema fields)
    const getOpt1 = req('GET', '/api/plugins/options?id=corp-crm%40corp-local')
    const getOpt1Res = await handlePluginsApi(getOpt1.req, getOpt1.url, getOpt1.segments)
    expect(getOpt1Res.status).toBe(200)
    const opt1 = (await getOpt1Res.json()) as {
      pluginId: string
      fields: Array<{ key: string, sensitive?: boolean, options?: string[], placeholder?: string }>
      values: Record<string, unknown>
      configuredSecretKeys: string[]
    }
    expect(opt1.pluginId).toBe('corp-crm@corp-local')
    expect(opt1.fields.map((f) => f.key)).toEqual(['baseUrl', 'region', 'apiSecret'])
    expect(opt1.fields.find((f) => f.key === 'baseUrl')?.placeholder).toBe('http://crm.internal.local')
    expect(opt1.fields.find((f) => f.key === 'region')?.options).toEqual(['cn', 'us', 'eu'])
    expect(opt1.configuredSecretKeys).toEqual([])

    // 6. PUT plugin options with sensitive secret + non-sensitive fields
    const secretVal = 'crm-top-secret-key-999'
    const putOpt = req('PUT', '/api/plugins/options', {
      id: 'corp-crm@corp-local',
      values: {
        baseUrl: 'http://crm.internal.local',
        region: 'cn',
        apiSecret: secretVal,
      },
    })
    const putOptRes = await handlePluginsApi(putOpt.req, putOpt.url, putOpt.segments)
    expect(putOptRes.status).toBe(200)
    const putText = await putOptRes.text()
    // NEVER return plaintext secret values in HTTP responses!
    expect(putText).not.toContain(secretVal)
    const putBody = JSON.parse(putText) as {
      ok: boolean
      values: Record<string, unknown>
      configuredSecretKeys: string[]
    }
    expect(putBody.ok).toBe(true)
    expect(putBody.values).toEqual({
      baseUrl: 'http://crm.internal.local',
      region: 'cn',
    })
    expect(putBody.configuredSecretKeys).toEqual(['apiSecret'])

    // Verify invalid enum option is rejected
    const badOpt = req('PUT', '/api/plugins/options', {
      id: 'corp-crm@corp-local',
      values: { region: 'mars' },
    })
    expect((await handlePluginsApi(badOpt.req, badOpt.url, badOpt.segments)).status).toBe(400)

    // Verify unknown keys not in schema are rejected
    const unknownKeyOpt = req('PUT', '/api/plugins/options', {
      id: 'corp-crm@corp-local',
      values: { undeclaredKey: 'inject' },
    })
    expect((await handlePluginsApi(unknownKeyOpt.req, unknownKeyOpt.url, unknownKeyOpt.segments)).status).toBe(400)

    // Verify blank sensitive field does not erase existing secret
    const partialPut = req('PUT', '/api/plugins/options', {
      id: 'corp-crm@corp-local',
      values: { baseUrl: 'http://crm2.internal.local', apiSecret: '' },
    })
    expect((await handlePluginsApi(partialPut.req, partialPut.url, partialPut.segments)).status).toBe(200)
    clearPluginOptionsCache()
    expect(loadPluginOptions('corp-crm@corp-local')).toEqual({
      baseUrl: 'http://crm2.internal.local',
      region: 'cn',
      apiSecret: secretVal,
    })

    // 7. GET plugin options confirms secret stays hidden while key is reported
    const getOpt2 = req('GET', '/api/plugins/options?id=corp-crm%40corp-local')
    const getOpt2Text = await (await handlePluginsApi(getOpt2.req, getOpt2.url, getOpt2.segments)).text()
    expect(getOpt2Text).not.toContain(secretVal)
    expect(JSON.parse(getOpt2Text).configuredSecretKeys).toEqual(['apiSecret'])

    // 8. Delete marketplace (and block managed marketplaces)
    const blockManaged = req('DELETE', '/api/plugins/marketplaces/haha-custom')
    expect((await handlePluginsApi(blockManaged.req, blockManaged.url, blockManaged.segments)).status).toBe(400)

    const delReq = req('DELETE', '/api/plugins/marketplaces/corp-local')
    const delRes = await handlePluginsApi(delReq.req, delReq.url, delReq.segments)
    expect(delRes.status).toBe(200)
  })
})
