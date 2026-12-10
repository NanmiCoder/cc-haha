import { access, chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'
import { getSettingsForSource, updateSettingsForSource } from '../../utils/settings/settings.js'
import { clearAllCaches } from '../../utils/plugins/cacheUtils.js'
import { cacheAndRegisterPlugin } from '../../utils/plugins/pluginInstallationHelpers.js'
import { loadAllPluginsCacheOnly } from '../../utils/plugins/pluginLoader.js'
import { addMarketplaceSource, clearMarketplacesCache, loadKnownMarketplacesConfig } from '../../utils/plugins/marketplaceManager.js'
import { isPluginBlockedByPolicy } from '../../utils/plugins/pluginPolicy.js'
import { uninstallPluginOp } from '../plugins/pluginOperations.js'
import { buildCustomConnectorPlugin } from './customAdapter.js'
import { CUSTOM_CONNECTOR_MARKETPLACE, getCustomConnector, validateCustomConnectorId } from './customRegistry.js'
import { getRemoteRecipe } from './remoteCatalog.js'
import { buildRemotePlugin } from './remoteConnector.js'
import { getSkillRecipe } from './skillCatalog.js'
import { readSkillBundleFiles } from './skillAdapter.js'
import type {
  ConnectorDefinition,
  ConnectorInstallation,
  CustomConnectorRecord,
  RemoteConnectorAuthMode,
} from './types.js'

import { nativeConnectorRecipes as recipes, renderNativeConnectorSkill } from './nativeConnectorSkill.js'

export const BUILTIN_CONNECTOR_MARKETPLACE = 'haha-connectors'
export { CUSTOM_CONNECTOR_MARKETPLACE } from './customRegistry.js'

export type ConnectorPluginExtraFile = {
  relativePath: string
  content: string | Uint8Array
  mode?: number
}

export type InstallConnectorPluginOptions = {
  customRecord?: CustomConnectorRecord
  extraFiles?: ConnectorPluginExtraFile[]
  authMode?: RemoteConnectorAuthMode
}

type PluginIdentity = {
  marketplace: typeof BUILTIN_CONNECTOR_MARKETPLACE | typeof CUSTOM_CONNECTOR_MARKETPLACE
  name: string
  root: string
  isCustom: boolean
}

// Connectors share local marketplaces and user settings entries.
// Serialize bridge writes so simultaneous preparation does not lose an entry.
let writes: Promise<unknown> = Promise.resolve()
function serialize<T>(work: () => Promise<T>): Promise<T> {
  const next = writes.then(work, work)
  writes = next.catch(() => {})
  return next
}

function builtinRootDirectory() {
  return join(getClaudeConfigHomeDir(), 'connectors', 'marketplace')
}

function customRootDirectory() {
  return join(getClaudeConfigHomeDir(), 'connectors', 'custom-marketplace')
}

export function getCustomConnectorPluginRoot(id: string): string {
  const validId = validateCustomConnectorId(id)
  return join(customRootDirectory(), 'plugins', validId)
}

function resolvePluginIdentity(definition: ConnectorDefinition): PluginIdentity {
  const expectedBuiltin = `office-${definition.id}`
  if (definition.pluginId === `${expectedBuiltin}@${BUILTIN_CONNECTOR_MARKETPLACE}`) {
    return {
      marketplace: BUILTIN_CONNECTOR_MARKETPLACE,
      name: expectedBuiltin,
      root: builtinRootDirectory(),
      isCustom: false,
    }
  }
  if (definition.pluginId === `${definition.id}@${CUSTOM_CONNECTOR_MARKETPLACE}`) {
    const validId = validateCustomConnectorId(definition.id)
    return {
      marketplace: CUSTOM_CONNECTOR_MARKETPLACE,
      name: validId,
      root: customRootDirectory(),
      isCustom: true,
    }
  }
  throw new Error('Invalid managed connector plugin identity')
}

function renderCustomConnectorSkill(
  definition: ConnectorDefinition,
  name: string,
  customRecord?: CustomConnectorRecord,
): string {
  const customBody = customRecord?.skillMarkdown?.trim()
  if (customBody) {
    if (/^---\r?\n[\s\S]*?\r?\n---/.test(customBody) && /\bname\s*:/.test(customBody.split(/^---/m)[1] ?? '')) {
      return customBody.endsWith('\n') ? customBody : `${customBody}\n`
    }
    return `---
name: ${name}
description: Use ${definition.displayName ?? name} when the user requests its connected services.
---

${customBody}
`
  }

  return `---
name: ${name}
description: Use ${definition.displayName ?? name} when the user requests its connected services.
---

# ${definition.displayName ?? name}

${definition.description ?? ''}

Use the tools exposed by plugin:${name}:service. Inspect their schemas and use only available tools. Do not invent CLI commands, install other software, or read credential files.
${definition.requirements ?? ''}

Use read-only discovery first. Business writes require authorization from the user's task. Connection or tools/list success does not prove every permission or a business operation succeeded. Report missing scopes, limits, and service errors accurately. If authentication fails, direct the user to this connector's settings. Never print tokens.
`
}

export function renderConnectorSkill(
  definition: ConnectorDefinition,
  installation: ConnectorInstallation,
  customRecord?: CustomConnectorRecord,
): string {
  const identity = resolvePluginIdentity(definition)
  if (identity.isCustom) {
    return renderCustomConnectorSkill(definition, identity.name, customRecord)
  }

  const bundle = getSkillRecipe(definition.id, definition.version)
  if (bundle) return `---
name: ${identity.name}
description: Use ${definition.displayName ?? definition.id} for the user's requested creative or development task.
---

# ${definition.displayName ?? definition.id}

${definition.description ?? ''}

This plugin contains the upstream skills listed below. Read the corresponding SKILL.md and its referenced files before using the workflow. Paths are relative to this plugin's skills directory:
${[...new Set(bundle.files.filter(file => /^skills\/[^/]+\/SKILL.md$/.test(file.target)).map(file => file.target.slice('skills/'.length)))].map(path => `- ../${path}`).join('\n')}

${definition.requirements ?? ''}

Installing this plugin installs instructions and supporting files only, not Node, browsers, renderers, or service accounts. Check the documented dependencies before running a task. Do not claim that installation verifies a render or business operation. Online services and writes require authorization from the user's task.

Source: https://github.com/${bundle.repository}/tree/${bundle.commit}
License: ${bundle.license}
`
  const remote = getRemoteRecipe(definition.id)
  if (remote) return `---
name: ${identity.name}
description: Use ${definition.displayName ?? definition.id} when the user requests its connected services.
---

# ${definition.displayName ?? definition.id}

${definition.description ?? ''}

Use the tools exposed by plugin:${identity.name}:service. Inspect their schemas and use only available tools. Do not invent CLI commands, install other software, or read credential files.
${definition.requirements ?? ''}

Use read-only discovery first. Business writes (messages, documents, transactions) require authorization from the user's task. Connection or tools/list success does not prove every permission or a business operation succeeded. Report missing scopes, limits, and service errors accurately. If authentication fails, direct the user to this connector's settings. Never print tokens.

Official documentation: ${definition.homepage}
`
  return renderNativeConnectorSkill(definition, installation)
}

async function writeAtomic(file: string, content: string | Uint8Array, mode = 0o600) {
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, content, { mode })
    if (process.platform !== 'win32') await chmod(temporary, mode)
    await rename(temporary, file)
  } finally {
    await rm(temporary, { force: true })
  }
}

function resolveContainedExtraPath(pluginRoot: string, relPath: string): string {
  if (!relPath || isAbsolute(relPath) || relPath.includes('\0')) {
    throw new Error(`Invalid extra plugin file path "${relPath}"`)
  }
  const absRoot = resolve(pluginRoot)
  const target = resolve(absRoot, relPath)
  const rel = relative(absRoot, target)
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || !target.startsWith(absRoot + sep)) {
    throw new Error(`Extra plugin file path "${relPath}" escapes plugin root`)
  }
  return target
}

async function assertMarketplaceOwnership(marketplace: string, root: string) {
  const existing = (await loadKnownMarketplacesConfig())[marketplace]
  if (existing && (existing.source.source !== 'directory' || resolve(existing.source.path) !== resolve(root))) {
    throw new Error(`The ${marketplace} marketplace name is already used by another source`)
  }
}

function writeEnabled(definition: ConnectorDefinition, enabled: boolean) {
  if (enabled && isPluginBlockedByPolicy(definition.pluginId)) {
    throw new Error('This connector plugin is disabled by organization policy')
  }
  const settings = getSettingsForSource('userSettings')
  const { error } = updateSettingsForSource('userSettings', {
    enabledPlugins: { ...settings?.enabledPlugins, [definition.pluginId]: enabled },
  })
  if (error) throw error
  clearAllCaches()
}

export function installConnectorPlugin(
  definition: ConnectorDefinition,
  installation: ConnectorInstallation,
  options?: InstallConnectorPluginOptions,
): Promise<void> {
  return serialize(async () => {
    const identity = resolvePluginIdentity(definition)
    const { marketplace, name, root, isCustom } = identity
    await assertMarketplaceOwnership(marketplace, root)
    if (isPluginBlockedByPolicy(definition.pluginId)) throw new Error('This connector plugin is disabled by organization policy')
    const pluginRoot = join(root, 'plugins', name)
    await mkdir(join(root, '.claude-plugin'), { recursive: true })
    await mkdir(join(pluginRoot, '.claude-plugin'), { recursive: true })

    let version: string
    let manifest: Record<string, unknown>
    let mcpConfigJson: string | undefined
    let skillText: string

    if (isCustom) {
      const customRecord = options?.customRecord ?? getCustomConnector(definition.id)
      if (!customRecord) {
        throw new Error(`Custom connector "${definition.id}" not found in registry`)
      }
      const built = buildCustomConnectorPlugin(customRecord)
      version = `${customRecord.version}-custom.1`
      manifest = {
        ...built.manifest,
        name,
        version,
        description: customRecord.description?.trim() || `${definition.displayName ?? name} custom connector`,
        skills: './skills',
        mcpServers: './.mcp.json',
      }
      mcpConfigJson = JSON.stringify(built.mcpConfig, null, 2)
      skillText = renderConnectorSkill(definition, installation, customRecord)

      await rm(join(pluginRoot, 'skills'), { recursive: true, force: true })
      await mkdir(join(pluginRoot, 'skills', name), { recursive: true })

      // Copy materialized http-api bridge files from installation.directory if
      // present and not explicitly overridden via options.extraFiles.
      const providedRelPaths = new Set((options?.extraFiles ?? []).map(f => f.relativePath))
      if (customRecord.kind === 'http-api' && installation.directory) {
        for (const [filename, mode] of [['bridge.mjs', 0o700], ['http-api.spec.json', 0o600]] as const) {
          if (providedRelPaths.has(filename)) continue
          const src = join(installation.directory, filename)
          try {
            await access(src)
            const bytes = await readFile(src)
            await writeAtomic(join(pluginRoot, filename), bytes, mode)
          } catch {
            // Optional when bridgeScriptPath points elsewhere or not materialized yet
          }
        }
      }
    } else {
      const bundle = getSkillRecipe(definition.id, definition.version)
      const bundleFiles = bundle ? await readSkillBundleFiles(bundle, installation.directory) : []
      if (bundle) await rm(join(pluginRoot, 'skills'), { recursive: true, force: true })
      await mkdir(join(pluginRoot, 'skills', name), { recursive: true })
      for (const file of bundleFiles) {
        const path = join(pluginRoot, file.target)
        await mkdir(dirname(path), { recursive: true })
        await writeAtomic(path, Buffer.from(file.bytes))
      }
      version = `${definition.version}-connector.1`
      const remoteRecipe = getRemoteRecipe(definition.id)
      const remote = remoteRecipe ? buildRemotePlugin(remoteRecipe, options?.authMode) : undefined
      manifest = {
        ...remote?.manifest,
        name,
        version,
        description: `${definition.displayName ?? recipes[definition.id]?.name ?? name} desktop connector`,
        skills: './skills',
        ...(remote ? { mcpServers: './.mcp.json' } : {}),
      }
      if (remote) mcpConfigJson = JSON.stringify(remote.mcpConfig, null, 2)
      skillText = renderConnectorSkill(definition, installation)
    }

    if (options?.extraFiles) {
      for (const extra of options.extraFiles) {
        const dest = resolveContainedExtraPath(pluginRoot, extra.relativePath)
        await mkdir(dirname(dest), { recursive: true })
        await writeAtomic(dest, extra.content, extra.mode ?? 0o600)
      }
    }

    if (mcpConfigJson !== undefined) {
      await writeAtomic(join(pluginRoot, '.mcp.json'), mcpConfigJson)
    }
    await writeAtomic(join(pluginRoot, '.claude-plugin', 'plugin.json'), JSON.stringify(manifest, null, 2))
    await writeAtomic(join(pluginRoot, 'skills', name, 'SKILL.md'), skillText)

    const marketFile = join(root, '.claude-plugin', 'marketplace.json')
    let entries: Array<{ name: string; source: string; version: string }> = []
    try {
      const previous = JSON.parse(await readFile(marketFile, 'utf8'))
      if (previous.name !== marketplace || !Array.isArray(previous.plugins)) throw new Error('Invalid managed connector marketplace')
      entries = previous.plugins
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const entry = { name, source: `./plugins/${name}`, version, strict: true }
    await writeAtomic(marketFile, JSON.stringify({
      name: marketplace,
      owner: { name: 'Claude Code Haha' },
      plugins: [...entries.filter(item => item.name !== name), entry],
    }, null, 2))
    clearMarketplacesCache()
    await addMarketplaceSource({ source: 'directory', path: root })
    // Do not briefly expose an unauthenticated skill via installPluginOp's
    // default auto-enable. Reuse its cache/registration core, initially off.
    writeEnabled(definition, false)
    await cacheAndRegisterPlugin(definition.pluginId, entry, 'user', undefined, pluginRoot)
    clearAllCaches()
  })
}

export function setConnectorPluginEnabled(definition: ConnectorDefinition, enabled: boolean): Promise<void> {
  return serialize(async () => {
    const identity = resolvePluginIdentity(definition)
    await assertMarketplaceOwnership(identity.marketplace, identity.root)
    writeEnabled(definition, enabled)
  })
}

export async function isConnectorPluginReady(definition: ConnectorDefinition): Promise<boolean> {
  const identity = resolvePluginIdentity(definition)
  const { enabled, errors } = await loadAllPluginsCacheOnly()
  const plugin = enabled.find(item => item.source === definition.pluginId)
  if (!plugin || errors.some(error => error.source === definition.pluginId)) return false
  const skill = join(plugin.path, 'skills', identity.name, 'SKILL.md')
  try {
    if (!identity.isCustom) {
      const bundle = getSkillRecipe(definition.id, definition.version)
      if (bundle) await readSkillBundleFiles(bundle, plugin.path)
    }
    const content = await readFile(skill, 'utf8')
    return identity.isCustom
      ? /^---\r?\n[\s\S]*?\bname\s*:/.test(content)
      : content.startsWith('---\nname:')
  } catch {
    return false
  }
}

export function removeConnectorPlugin(definition: ConnectorDefinition): Promise<void> {
  return serialize(async () => {
    const identity = resolvePluginIdentity(definition)
    await assertMarketplaceOwnership(identity.marketplace, identity.root)
    writeEnabled(definition, false)
    const result = await uninstallPluginOp(definition.pluginId, 'user', false)
    if (!result.success && !result.message.includes('not installed')) throw new Error(result.message)
    const marketFile = join(identity.root, '.claude-plugin', 'marketplace.json')
    try {
      const market = JSON.parse(await readFile(marketFile, 'utf8'))
      if (market.name !== identity.marketplace || !Array.isArray(market.plugins)) throw new Error('Invalid managed connector marketplace')
      await writeAtomic(marketFile, JSON.stringify({ ...market, plugins: market.plugins.filter((entry: { name: string }) => entry.name !== identity.name) }, null, 2))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    await rm(join(identity.root, 'plugins', identity.name), { recursive: true, force: true })
    clearMarketplacesCache()
    clearAllCaches()
  })
}

export async function reloadConnectorSessions(sessionId?: string, requiredConnector?: ConnectorDefinition): Promise<void> {
  const identity = requiredConnector ? resolvePluginIdentity(requiredConnector) : undefined
  const name = identity?.name
  const requiredPlugin = requiredConnector && name ? { pluginId: requiredConnector.pluginId, skillName: `${name}:${name}` } : undefined
  const requiredMcpServer = requiredConnector?.transport === 'mcp' && name ? `plugin:${name}:service` : undefined
  const { conversationService } = await import('../../server/services/conversationService.js')
  const { reloadSessionComponents } = await import('../../server/services/sessionComponentReloadService.js')
  const sessions = new Set(conversationService.getActiveSessions())
  if (sessionId && conversationService.hasSession(sessionId)) sessions.add(sessionId)
  const results = await Promise.all([...sessions].map(id => reloadSessionComponents(id, requiredMcpServer, requiredPlugin)))
  // error_count covers ALL plugins in the session, including unrelated ones
  // with stale settings entries. The connector itself is verified by
  // requiredPlugin/requiredMcpServer inside reloadSessionComponents and by
  // isConnectorPluginReady after this call; a foreign plugin's load error
  // must not veto this connector's install.
  if (results.some(result => result.reason === 'failed')) {
    throw new Error('Connector changed on disk, but an active task could not refresh its tools and skills. Retry the connection check before use.')
  }
}
