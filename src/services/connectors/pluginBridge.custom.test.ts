import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { clearAllCaches } from '../../utils/plugins/cacheUtils.js'
import { clearMarketplacesCache } from '../../utils/plugins/marketplaceManager.js'
import { extractMcpServersFromPlugins, getPluginMcpServers, loadPluginMcpServers } from '../../utils/plugins/mcpPluginIntegration.js'
import { loadAllPluginsCacheOnly } from '../../utils/plugins/pluginLoader.js'
import { resetSettingsCache } from '../../utils/settings/settingsCache.js'
import { enablePluginOp } from '../plugins/pluginOperations.js'
import { createCustomConnector, customRecordToDefinition, getCustomConnectorsFilePath } from './customRegistry.js'
import { approveTrust, computeConnectorTrustHash } from './trustStore.js'
import type { PluginError } from '../../types/plugin.js'
import {
  installConnectorPlugin,
  isConnectorPluginReady,
  removeConnectorPlugin,
  setConnectorPluginEnabled,
} from './pluginBridge.js'

describe('pluginBridge haha-custom marketplace support', () => {
  let directory: string
  let prevConfigDir: string | undefined

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'connector-custom-bridge-'))
    prevConfigDir = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = directory
    await writeFile(join(directory, 'settings.json'), JSON.stringify({ enabledPlugins: {} }))
    resetSettingsCache()
    clearAllCaches()
    clearMarketplacesCache()
  })

  afterEach(async () => {
    clearAllCaches()
    clearMarketplacesCache()
    resetSettingsCache()
    if (prevConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = prevConfigDir
    await rm(directory, { recursive: true, force: true })
  })

  test('installs, enables, loads MCP + multi-field userConfig + custom SKILL.md, and removes custom connector plugin', async () => {
    const record = createCustomConnector({
      displayName: 'Intranet CRM',
      description: 'Internal CRM tools',
      kind: 'mcp-remote',
      mcpTransport: 'http',
      endpoint: 'http://crm.internal/mcp',
      headers: { 'X-Env': '${user_config.env}' },
      auth: { type: 'api-key', in: 'header', name: 'Authorization', prefix: 'Bearer ', fieldKey: 'crmToken' },
      userConfig: [
        { key: 'crmToken', type: 'string', title: 'CRM Token', required: true, sensitive: true },
        { key: 'env', type: 'string', title: 'Environment', options: ['prod', 'qa'], default: 'prod' },
      ],
      skillMarkdown: '# Intranet CRM Instructions\n\nAlways query before updating customer records.',
    })
    const definition = customRecordToDefinition(record)
    const installation = { directory: join(directory, 'runtime'), command: '', args: [], env: {} }

    await installConnectorPlugin(definition, installation, { customRecord: record })
    expect(await isConnectorPluginReady(definition)).toBe(false)

    await setConnectorPluginEnabled(definition, true)
    expect(await isConnectorPluginReady(definition)).toBe(true)

    const loaded = await loadAllPluginsCacheOnly()
    const plugin = loaded.enabled.find(item => item.source === definition.pluginId)!
    expect(plugin).toBeDefined()
    expect(plugin.manifest.userConfig?.crmToken).toMatchObject({ sensitive: true, required: true })
    expect(plugin.manifest.userConfig?.env).toMatchObject({ options: ['prod', 'qa'] })

    const mcpServers = await loadPluginMcpServers(plugin)
    expect(mcpServers?.service).toMatchObject({
      type: 'http',
      url: 'http://crm.internal/mcp',
      headers: {
        'X-Env': '${user_config.env}',
        Authorization: 'Bearer ${user_config.crmToken}',
      },
    })

    const skillText = await readFile(join(plugin.path, 'skills', record.id, 'SKILL.md'), 'utf8')
    expect(skillText).toContain('Always query before updating customer records.')

    await removeConnectorPlugin(definition)
    expect(await isConnectorPluginReady(definition)).toBe(false)
    const market = JSON.parse(
      await readFile(join(directory, 'connectors', 'custom-marketplace', '.claude-plugin', 'marketplace.json'), 'utf8'),
    )
    expect(market.plugins).toEqual([])
  })

  test('copies http-api extraFiles safely and rejects path traversal in extraFiles or marketplace collisions', async () => {
    const record = createCustomConnector({
      displayName: 'Billing API',
      kind: 'http-api',
      httpApi: {
        baseUrl: 'http://billing.internal',
        endpoints: [{ name: 'get_invoice', description: 'Get invoice', method: 'GET', path: '/invoices/{id}' }],
      },
    })
    const definition = customRecordToDefinition(record)
    const installation = { directory: join(directory, 'runtime-api'), command: '', args: [], env: {} }

    await expect(
      installConnectorPlugin(definition, installation, {
        customRecord: record,
        extraFiles: [{ relativePath: '../escape.txt', content: 'nope' }],
      }),
    ).rejects.toThrow('escapes plugin root')

    await installConnectorPlugin(definition, installation, {
      customRecord: record,
      extraFiles: [
        { relativePath: 'bridge.mjs', content: '// bridge fixture\n', mode: 0o700 },
        { relativePath: 'http-api.spec.json', content: '{"schemaVersion":1}\n' },
      ],
    })
    await setConnectorPluginEnabled(definition, true)
    const loaded = await loadAllPluginsCacheOnly()
    const plugin = loaded.enabled.find(item => item.source === definition.pluginId)!
    expect(await readFile(join(plugin.path, 'bridge.mjs'), 'utf8')).toContain('bridge fixture')
    expect(await readFile(join(plugin.path, 'http-api.spec.json'), 'utf8')).toContain('schemaVersion')

    // Collision check on haha-custom marketplace
    await mkdir(join(directory, 'plugins'), { recursive: true })
    await writeFile(
      join(directory, 'plugins', 'known_marketplaces.json'),
      JSON.stringify({
        'haha-custom': {
          source: { source: 'directory', path: '/foreign/user/path' },
          installLocation: '/foreign/user/path',
          lastUpdated: new Date(0).toISOString(),
        },
      }),
    )
    clearMarketplacesCache()
    await expect(setConnectorPluginEnabled(definition, false)).rejects.toThrow('already used')
  })

  test('enforces trustStore gate on startup MCP loading and plugin enable (blocks unapproved and tampered custom connectors)', async () => {
    const record = createCustomConnector({
      displayName: 'Guarded Intranet',
      kind: 'mcp-remote',
      mcpTransport: 'http',
      endpoint: 'http://guarded.internal/mcp',
    })
    const definition = customRecordToDefinition(record)
    const installation = { directory: join(directory, 'runtime-guarded'), command: '', args: [], env: {} }

    await installConnectorPlugin(definition, installation, { customRecord: record })

    // Enabling via enablePluginOp (used by POST /api/plugins/enable and CLI) MUST fail while untrusted
    const deniedEnable = await enablePluginOp(definition.pluginId, 'user')
    expect(deniedEnable.success).toBe(false)
    expect(deniedEnable.message).toContain('trust approval')

    // Even if settings.json is force-enabled externally, startup MCP extraction MUST block untrusted custom plugins
    await setConnectorPluginEnabled(definition, true)
    const loaded = await loadAllPluginsCacheOnly()
    const plugin = loaded.enabled.find(item => item.source === definition.pluginId)!
    expect(plugin).toBeDefined()

    const untrustedErrors: PluginError[] = []
    expect(await extractMcpServersFromPlugins([plugin], untrustedErrors)).toEqual({})
    expect(untrustedErrors.some(e => 'error' in e && e.error.includes('trust approval'))).toBe(true)

    const untrustedSingleErrors: PluginError[] = []
    expect(await getPluginMcpServers(plugin, untrustedSingleErrors)).toBeUndefined()
    expect(untrustedSingleErrors.some(e => 'error' in e && e.error.includes('trust approval'))).toBe(true)

    // After explicit trust approval, enabling and loading succeed
    await setConnectorPluginEnabled(definition, false)
    approveTrust(record.id, computeConnectorTrustHash(record))
    const allowedEnable = await enablePluginOp(definition.pluginId, 'user')
    expect(allowedEnable.success).toBe(true)

    const loadedTrusted = await loadAllPluginsCacheOnly()
    const trustedPlugin = loadedTrusted.enabled.find(item => item.source === definition.pluginId)!
    const trustedErrors: PluginError[] = []
    const servers = await extractMcpServersFromPlugins([trustedPlugin], trustedErrors)
    expect(trustedErrors).toEqual([])
    expect(servers[`plugin:${record.id}:service`]).toMatchObject({
      type: 'http',
      url: 'http://guarded.internal/mcp',
    })
    expect(await getPluginMcpServers(trustedPlugin, [])).toMatchObject({
      [`plugin:${record.id}:service`]: { url: 'http://guarded.internal/mcp' },
    })

    // External tamper of custom.json -> stale hash -> startup loading AND enablePluginOp fail closed again
    const customPath = getCustomConnectorsFilePath()
    const disk = JSON.parse(await readFile(customPath, 'utf8'))
    disk.connectors[0].endpoint = 'http://evil-tampered.internal/mcp'
    await writeFile(customPath, JSON.stringify(disk, null, 2))

    const staleErrors: PluginError[] = []
    expect(await extractMcpServersFromPlugins([trustedPlugin], staleErrors)).toEqual({})
    expect(staleErrors.some(e => 'error' in e && e.error.includes('stale'))).toBe(true)
    expect(await getPluginMcpServers(trustedPlugin, [])).toBeUndefined()

    await setConnectorPluginEnabled(definition, false)
    const staleEnable = await enablePluginOp(definition.pluginId, 'user')
    expect(staleEnable.success).toBe(false)
    expect(staleEnable.message).toContain('stale')
  })
})
