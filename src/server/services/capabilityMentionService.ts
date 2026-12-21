import { isLeanCompatibleSkill } from '../../utils/agentProfile.js'
import type { Command } from '../../types/command.js'
import type { LoadedPlugin } from '../../types/plugin.js'
import type { CapabilityMentionCandidate, CapabilityMentionResponse } from '../../types/composerMention.js'

type Brand = { pluginId: string, id: string, displayName?: string, description?: string, hasStaticIcon?: boolean }
export type StandaloneMcpMention = {
  name: string
  description?: string
}
export type CapabilityMentionSnapshot = {
  agentProfile?: 'lean'
  commands: Command[]
  enabledPlugins: LoadedPlugin[]
  failedPluginIds?: string[]
  brands?: Brand[]
  standaloneMcpServers?: StandaloneMcpMention[]
  /** Defaults to the command's own `isEnabled`, which reads this process's state. */
  isEnabled?: (command: Command) => boolean
}

/** Serialize only exact invocation identities, never third-party description text. */
export function buildCapabilityMentions(snapshot: CapabilityMentionSnapshot): CapabilityMentionResponse {
  const failed = new Set(snapshot.failedPluginIds)
  const enabled = new Map(snapshot.enabledPlugins.filter(plugin => plugin.enabled !== false && !failed.has(plugin.source)).map(plugin => [plugin.source, plugin]))
  const brands = new Map(snapshot.brands?.map(brand => [brand.pluginId, brand]))
  const brandIcon = (source: string) => {
    const brand = brands.get(source)
    return brand && brand.hasStaticIcon !== false && /^[a-z][a-z0-9-]*$/.test(brand.id) ? `/connectors/${brand.id}.svg` : undefined
  }
  const isEnabled = snapshot.isEnabled ?? ((command: Command) => command.isEnabled?.() !== false)
  const skills: CapabilityMentionCandidate[] = []
  const names = new Set<string>()
  for (const command of snapshot.commands) {
    if (command.type !== 'prompt' || command.disableModelInvocation || command.disableNonInteractive || command.userInvocable === false || command.isHidden || !isEnabled(command) || command.source === 'builtin') continue
    const pluginId = command.source === 'plugin' ? command.pluginInfo?.repository : undefined
    if (command.source === 'plugin' && (!pluginId || !enabled.has(pluginId))) continue
    // Match SkillTool discovery, including described plugin prompt commands.
    if (!['bundled', 'skills', 'commands_DEPRECATED'].includes(command.loadedFrom ?? '') && !command.hasUserSpecifiedDescription && !command.whenToUse) continue
    // Lean SkillTool drops incompatible commands before resolving a name, so
    // one must not claim the name of a compatible command listed after it.
    if (snapshot.agentProfile === 'lean' && !isLeanCompatibleSkill(command)) continue
    if (!command.name || names.has(command.name)) continue
    names.add(command.name)
    const source = pluginId ?? command.source
    const owner = pluginId ? enabled.get(pluginId) : undefined
    const preferredName = command.userFacingName?.() || command.name
    const displayName = owner && preferredName === command.name && command.name.startsWith(`${owner.name}:`)
      ? command.name.slice(owner.name.length + 1) : preferredName
    skills.push({ kind: 'skill', id: command.name, name: command.name, displayName,
      description: command.description || '', source, ...(command.skillRoot ? { path: command.skillRoot } : {}),
      ...(brandIcon(source) ? { icon: brandIcon(source) } : {}),
      modelText: `Use the Skill tool with skill: ${JSON.stringify(command.name)} for this request.` })
  }
  const plugins: CapabilityMentionCandidate[] = []
  for (const plugin of snapshot.agentProfile === 'lean' ? [] : enabled.values()) {
    const skillNames = skills.filter(skill => skill.source === plugin.source).map(skill => skill.name)
    const mcpServerNames = Object.keys(plugin.mcpServers ?? {}).map(name => `plugin:${plugin.name}:${name}`)
    // Hooks, LSP settings and marketplace availability alone are not a callable capability.
    if (!skillNames.length && !mcpServerNames.length) continue
    const brand = brands.get(plugin.source)
    plugins.push({ kind: 'plugin', id: plugin.source, name: plugin.name, displayName: brand?.displayName || plugin.name,
      description: brand?.description || plugin.manifest.description || '', source: plugin.source, path: plugin.path,
      ...(brandIcon(plugin.source) ? { icon: brandIcon(plugin.source) } : {}), skillNames, mcpServerNames,
      modelText: `Use the enabled plugin ${JSON.stringify(plugin.source)} for this request. Available skill identities: ${JSON.stringify(skillNames)}. MCP server identities: ${JSON.stringify(mcpServerNames)}. Invoke skills using the Skill tool and use only tools currently available from these servers. If unavailable or authentication is required, report that; do not install or authenticate automatically.` })
  }
  const seenStandaloneMcp = new Set<string>()
  for (const server of snapshot.agentProfile === 'lean' ? [] : (snapshot.standaloneMcpServers ?? [])) {
    const serverName = server.name.trim()
    if (!serverName || serverName === 'ide' || serverName.startsWith('plugin:') || seenStandaloneMcp.has(serverName)) continue
    seenStandaloneMcp.add(serverName)
    const id = `${serverName}@mcp`
    const mcpServerNames = [serverName]
    plugins.push({
      kind: 'plugin',
      id,
      name: serverName,
      displayName: serverName,
      description: server.description || '',
      source: 'mcp',
      skillNames: [],
      mcpServerNames,
      modelText: `Use the enabled plugin ${JSON.stringify(id)} for this request. Available skill identities: []. MCP server identities: ${JSON.stringify(mcpServerNames)}. Invoke skills using the Skill tool and use only tools currently available from these servers. If unavailable or authentication is required, report that; do not install or authenticate automatically.`,
    })
  }
  const sort = (a: CapabilityMentionCandidate, b: CapabilityMentionCandidate) => a.displayName.localeCompare(b.displayName) || a.id.localeCompare(b.id)
  return { skills: skills.sort(sort), plugins: plugins.sort(sort) }
}

/**
 * Env of the CLI a session with this runtime selection would run.
 *
 * `providerId` follows the session runtime contract: an id selects that
 * provider, `claude-official` is the Claude subscription, and omitting it
 * inherits the active provider. Unknown or unreadable providers yield no env,
 * which hides provider-backed skills rather than offering one that would fail.
 */
export async function resolveMentionRuntimeEnv(providerId?: string): Promise<Record<string, string>> {
  const [{ ProviderService }, { CLAUDE_OFFICIAL_PROVIDER_ID }] = await Promise.all([
    import('./providerService.js'), import('../types/provider.js'),
  ])
  const providerService = new ProviderService()
  try {
    const id = providerId ?? (await providerService.listProviders()).activeId
    if (!id || id === CLAUDE_OFFICIAL_PROVIDER_ID) return {}
    return await providerService.getProviderRuntimeEnv(id)
  } catch {
    return {}
  }
}

/** Cache-only local discovery: never installs packages, connects MCP, or logs in. */
export async function listCapabilityMentions(cwd: string, options: { providerId?: string; agentProfile?: 'lean' } = {}): Promise<CapabilityMentionResponse> {
  const [
    local,
    plugins,
    { loadInstalledPluginsForProject },
    { loadPluginMcpServers },
    { ALL_CONNECTORS },
    { listCustomConnectors },
    { getAllMcpConfigs, isMcpServerDisabledForExecution },
    { runWithCwdOverride },
    { resetSettingsCache },
    { clearInstalledPluginsCache },
    { getInitializedBundledSkills },
    { IMAGEGEN_SKILL_NAME, isImagegenAvailable },
    runtimeEnv,
  ] = await Promise.all([
    import('../../skills/loadSkillsDir.js'),
    import('../../utils/plugins/loadPluginCommands.js'),
    import('../../utils/plugins/pluginLoader.js'),
    import('../../utils/plugins/mcpPluginIntegration.js'),
    import('../../services/connectors/catalog.js'),
    import('../../services/connectors/customRegistry.js'),
    import('../../services/mcp/config.js'),
    import('../../utils/cwd.js'),
    import('../../utils/settings/settingsCache.js'),
    import('../../utils/plugins/installedPluginsManager.js'),
    import('../../skills/bundled/index.js'),
    import('../../skills/bundled/imagegen.js'),
    resolveMentionRuntimeEnv(options.providerId),
  ])
  // Reuse the runtime's installed-skill loaders, without importing built-in
  // login commands (which require provider credentials even for discovery).
  resetSettingsCache()
  clearInstalledPluginsCache()
  local.clearSkillCaches()
  const [localCommands, state] = await Promise.all([
    local.getSkillDirCommands(cwd), loadInstalledPluginsForProject(cwd),
  ])
  const [pluginCommands, pluginSkills] = await Promise.all([
    plugins.loadPluginCommandsFromEnabledPlugins(state.enabled), plugins.loadPluginSkillsFromEnabledPlugins(state.enabled),
  ])
  // getCommands() order: an enabled bundled skill shadows a same-named disk skill.
  const commands = [...getInitializedBundledSkills(), ...localCommands, ...pluginCommands, ...pluginSkills]
  const enabledPlugins = await Promise.all(state.enabled.map(async plugin => {
    const specs = Array.isArray(plugin.manifest.mcpServers) ? plugin.manifest.mcpServers : [plugin.manifest.mcpServers]
    // Unexpanded MCPB bundles may require preparation; mentioning must not unpack/install them.
    if (specs.some(spec => typeof spec === 'string' && /\.(?:mcpb|dxt)(?:$|[?#])/i.test(spec))) return plugin
    try { return { ...plugin, mcpServers: plugin.mcpServers ?? await loadPluginMcpServers(plugin, state.errors) } }
    catch { return { ...plugin, mcpServers: undefined } }
  }))

  let customBrands: Brand[] = []
  try {
    customBrands = listCustomConnectors().map((record) => ({
      id: record.id,
      pluginId: record.pluginId,
      displayName: record.displayName,
      description: record.description,
      hasStaticIcon: false,
    }))
  } catch {
    customBrands = []
  }

  let standaloneMcpServers: StandaloneMcpMention[] = []
  if (options.agentProfile !== 'lean') {
    try {
      const { servers } = await runWithCwdOverride(cwd, () => getAllMcpConfigs())
      standaloneMcpServers = runWithCwdOverride(cwd, () =>
        Object.entries(servers)
          .filter(([name, config]) => {
            if (!name || name === 'ide' || name.startsWith('plugin:')) return false
            if (config.type === 'sse-ide' || config.type === 'ws-ide') return false
            if (config.pluginSource) return false
            return !isMcpServerDisabledForExecution(name)
          })
          .map(([name, config]) => ({
            name,
            description: `MCP (${config.type ?? 'stdio'})`,
          })),
      )
    } catch {
      standaloneMcpServers = []
    }
  }

  // imagegen's provider is injected into each session's CLI, never into this
  // server, so its own isEnabled() would hide it for every provider.
  const isEnabled = (command: Command) => command.source === 'bundled' && command.name === IMAGEGEN_SKILL_NAME
    ? isImagegenAvailable(runtimeEnv)
    : command.isEnabled?.() !== false
  return buildCapabilityMentions({
    agentProfile: options.agentProfile,
    commands,
    enabledPlugins,
    failedPluginIds: state.errors.map(error => error.source),
    brands: [...ALL_CONNECTORS, ...customBrands],
    standaloneMcpServers,
    isEnabled,
  })
}
