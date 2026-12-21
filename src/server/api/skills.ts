import { isLeanCompatibleSkill } from '../../utils/agentProfile.js'
/**
 * Skills REST API
 *
 * GET /api/skills              — List all installed skills (metadata only)
 * GET /api/skills/detail       — Full skill data (tree + files)
 *       ?source=user&name=xxx
 * GET /api/skills/commands     — Draft slash commands (?cwd=&agentProfile=lean)
 * GET /api/skills/mentions     — Composer @ candidates (?cwd=&providerId=)
 */

import * as os from 'os'
import * as path from 'path'
import * as fs from 'fs/promises'
import { parseFrontmatter } from '../../utils/frontmatterParser.js'
import { getCwd } from '../../utils/cwd.js'
import {
  getProjectSkillRoots,
  getUserSkillRoots,
  outranksClaimedSkill,
  type SkillRoot,
  type SkillRootFlavor,
} from '../../skills/skillRoots.js'
import { walkProjectDirsUpToHome } from '../../utils/markdownConfigLoader.js'
import { clearInstalledPluginsCache } from '../../utils/plugins/installedPluginsManager.js'
import {
  isWithinPluginRoot,
  loadPluginCommandsFromEnabledPlugins,
} from '../../utils/plugins/loadPluginCommands.js'
import { loadActivePluginsForProject } from '../../utils/plugins/pluginLoader.js'
import { clearSkillCaches, getSkillDirCommands } from '../../skills/loadSkillsDir.js'
import { resetSettingsCache } from '../../utils/settings/settingsCache.js'
import type { LoadedPlugin } from '../../types/plugin.js'
import { ApiError, errorResponse } from '../middleware/errorHandler.js'
import {
  ANTIGRAVITY_PROVIDER_ID,
  getAntigravityDiscoveredCommands,
} from '../services/antigravityAcp.js'
import { readMarketMeta } from '../services/market/marketService.js'

// ─── Types ───────────────────────────────────────────────────────────────────

type SkillMeta = {
  name: string
  displayName?: string
  description: string
  source: 'user' | 'project' | 'plugin'
  /**
   * Which directory convention the skill was found in — `.claude/skills` or the
   * cross-client `.agents/skills`. Absent for plugin skills.
   */
  rootFlavor?: SkillRootFlavor
  context?: string
  userInvocable: boolean
  /** Whether a lean session can run it (`isLeanCompatibleSkill`): a skill that forks a subagent cannot. */
  leanCompatible?: boolean
  version?: string
  contentLength: number
  hasDirectory: boolean
  pluginName?: string
}

type SkillSource = SkillMeta['source']

type FileTreeNode = {
  name: string
  path: string
  type: 'file' | 'directory'
  children?: FileTreeNode[]
}

type SkillFile = {
  path: string
  content: string
  language: string
  frontmatter?: Record<string, unknown>
  body?: string
  isEntry?: boolean
}

// ─── Constants ───────────────────────────────────────────────────────────────

const MAX_FILES = 50
const MAX_FILE_SIZE = 100 * 1024 // 100 KB
const SKIP_ENTRIES = new Set(['node_modules', '.git', '__pycache__', '.DS_Store'])

const LANG_MAP: Record<string, string> = {
  md: 'markdown', ts: 'typescript', tsx: 'typescript',
  js: 'javascript', jsx: 'javascript', json: 'json',
  yaml: 'yaml', yml: 'yaml', sh: 'bash', bash: 'bash',
  py: 'python', toml: 'toml', css: 'css', html: 'html',
  txt: 'text', xml: 'xml', sql: 'sql', rs: 'rust', go: 'go',
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function detectLanguage(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase() || ''
  return LANG_MAP[ext] || 'text'
}

function normalizeFrontmatter(content: string, sourcePath?: string): {
  frontmatter: Record<string, unknown>
  body: string
} {
  const parsed = parseFrontmatter(content, sourcePath)
  return {
    frontmatter: parsed.frontmatter as Record<string, unknown>,
    body: parsed.content,
  }
}

function getRequestedCwd(url: URL): string {
  return url.searchParams.get('cwd') || getCwd()
}

async function loadSkillMeta(
  skillDir: string,
  skillName: string,
  source: SkillSource,
  pluginName?: string,
  rootFlavor?: SkillRootFlavor,
): Promise<SkillMeta | null> {
  const skillFile = path.join(skillDir, 'SKILL.md')
  try {
    const raw = await fs.readFile(skillFile, 'utf-8')
    const { frontmatter, body } = normalizeFrontmatter(raw, skillFile)

    const description =
      (frontmatter.description as string) ||
      body
        .split('\n')
        .find((l) => l.trim().length > 0)
        ?.trim() ||
      'No description'

    const context = typeof frontmatter.context === 'string' ? frontmatter.context : undefined
    return {
      name: skillName,
      displayName: (frontmatter.name as string) || undefined,
      description,
      source,
      rootFlavor,
      context,
      userInvocable: frontmatter['user-invocable'] !== false,
      leanCompatible: isLeanCompatibleSkill({ type: 'prompt', context, source }),
      version: frontmatter.version != null ? String(frontmatter.version) : undefined,
      contentLength: raw.length,
      hasDirectory: true,
      pluginName,
    }
  } catch {
    return null
  }
}

async function buildFileTree(
  dirPath: string,
): Promise<{ tree: FileTreeNode[]; files: SkillFile[] }> {
  const tree: FileTreeNode[] = []
  const files: SkillFile[] = []
  let fileCount = 0

  async function walk(currentPath: string, nodes: FileTreeNode[]) {
    if (fileCount >= MAX_FILES) return

    let entries: import('fs').Dirent[]
    try {
      entries = await fs.readdir(currentPath, { withFileTypes: true })
    } catch {
      return
    }

    // directories first, then alphabetical
    entries.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
      return a.name.localeCompare(b.name)
    })

    for (const entry of entries) {
      if (fileCount >= MAX_FILES) break
      if (SKIP_ENTRIES.has(entry.name) || entry.name.startsWith('.')) continue

      const fullPath = path.join(currentPath, entry.name)
      const relPath = path.relative(dirPath, fullPath)

      if (entry.isDirectory()) {
        const node: FileTreeNode = {
          name: entry.name,
          path: relPath,
          type: 'directory',
          children: [],
        }
        nodes.push(node)
        await walk(fullPath, node.children!)
        if (node.children!.length === 0) delete node.children
      } else if (entry.isFile()) {
        nodes.push({ name: entry.name, path: relPath, type: 'file' })

        try {
          const stat = await fs.stat(fullPath)
          if (stat.size <= MAX_FILE_SIZE) {
            const content = await fs.readFile(fullPath, 'utf-8')
            const language = detectLanguage(entry.name)
            const isEntry = relPath === 'SKILL.md'

            if (isEntry && language === 'markdown') {
              const { frontmatter, body } = normalizeFrontmatter(content, fullPath)
              files.push({
                path: relPath,
                content: body,
                body,
                frontmatter,
                language,
                isEntry: true,
              })
            } else {
              files.push({
                path: relPath,
                content,
                language,
                isEntry: false,
              })
            }
            fileCount++
          }
        } catch {
          // skip unreadable files
        }
      }
    }
  }

  await walk(dirPath, tree)
  return { tree, files }
}

async function collectSkillsFromRoots(
  skillRoots: SkillRoot[],
  source: SkillSource,
): Promise<SkillMeta[]> {
  const skills: SkillMeta[] = []
  const seenNames = new Set<string>()

  for (const root of skillRoots) {
    let entries: import('fs').Dirent[]
    try {
      entries = await fs.readdir(root.path, { withFileTypes: true })
    } catch {
      continue
    }

    for (const entry of entries) {
      if (
        (!entry.isDirectory() && !entry.isSymbolicLink()) ||
        entry.name.startsWith('.') ||
        // First root wins. Roots are ordered `.claude` before `.agents`, so a
        // skill present in both conventions is reported once, as `.claude`.
        seenNames.has(entry.name)
      ) {
        continue
      }

      const meta = await loadSkillMeta(
        path.join(root.path, entry.name),
        entry.name,
        source,
        undefined,
        root.flavor,
      )
      if (!meta) continue

      seenNames.add(entry.name)
      skills.push(meta)
    }
  }

  return skills
}

async function resolveSkillDir(
  source: SkillSource,
  name: string,
  cwd: string,
): Promise<{ skillDir: string; rootFlavor: SkillRootFlavor } | null> {
  const skillRoots =
    source === 'user'
      ? getUserSkillRoots()
      : source === 'project'
        ? getProjectSkillRoots(cwd)
        : []

  for (const root of skillRoots) {
    const skillDir = path.join(root.path, name)
    try {
      const stat = await fs.stat(skillDir)
      if (stat.isDirectory()) {
        // Same first-wins order as the listing, so detail and list agree on
        // which copy of a colliding name they describe.
        return { skillDir, rootFlavor: root.flavor }
      }
    } catch {
      // Try the next candidate root.
    }
  }

  return null
}

type PluginSkillLocation = {
  skillDir: string
  pluginName: string
}

export type SkillSlashCommand = {
  name: string
  description: string
  argumentHint?: string
  kind?: 'command' | 'skill'
  source?: SkillSource
  leanCompatible?: boolean
}

function resetExternalSkillAndPluginCaches(): void {
  resetSettingsCache()
  clearInstalledPluginsCache()
  clearSkillCaches()
}

async function loadEnabledPluginsForCwd(cwd: string): Promise<LoadedPlugin[]> {
  try {
    return (await loadActivePluginsForProject(cwd)).enabled
  } catch {
    return []
  }
}

async function collectLegacySlashCommands(
  cwd: string,
  lean = false,
): Promise<Array<{ command: SkillSlashCommand; leanCompatible: boolean }>> {
  const commands = await getSkillDirCommands(cwd)
  return commands
    .filter((command) =>
      (!lean || isLeanCompatibleSkill(command)) &&
      command.type === 'prompt' &&
      command.loadedFrom === 'commands_DEPRECATED' &&
      command.userInvocable !== false &&
      !command.isHidden)
    .map((command) => {
      const leanCompatible = isLeanCompatibleSkill(command)
      const argumentHint =
        typeof command.argumentHint === 'string' && command.argumentHint.trim()
          ? command.argumentHint.trim()
          : undefined
      return {
        command: {
          name: command.name,
          description: command.description || '',
          ...(argumentHint ? { argumentHint } : {}),
          kind: 'command' as const,
          ...(!lean && !leanCompatible ? { leanCompatible: false } : {}),
        },
        leanCompatible,
      }
    })
}

async function collectPluginSlashCommands(
  enabledPlugins: LoadedPlugin[],
  lean = false,
): Promise<Array<{ command: SkillSlashCommand; leanCompatible: boolean }>> {
  if (enabledPlugins.length === 0) return []
  const commands = await loadPluginCommandsFromEnabledPlugins(enabledPlugins)
  return commands
    .filter(
      (command) =>
        (!lean || isLeanCompatibleSkill(command)) &&
        command.type === 'prompt' &&
        command.userInvocable !== false &&
        !command.isHidden &&
        command.isEnabled?.() !== false,
    )
    .map((command) => {
      const leanCompatible = isLeanCompatibleSkill(command)
      const argumentHint =
        typeof command.argumentHint === 'string' && command.argumentHint.trim()
          ? command.argumentHint.trim()
          : undefined
      return {
        command: {
          name: command.name,
          description: command.description || '',
          ...(argumentHint ? { argumentHint } : {}),
          kind: command.loadedFrom === 'plugin' ? ('skill' as const) : ('command' as const),
          source: 'plugin' as const,
          ...(!lean && !leanCompatible ? { leanCompatible: false } : {}),
        },
        leanCompatible,
      }
    })
}

function buildPluginSkillName(pluginName: string, skillDir: string): string {
  return `${pluginName}:${path.basename(skillDir)}`
}

async function collectPluginSkillDirectories(
  cwd?: string,
  preloadedPlugins?: LoadedPlugin[],
): Promise<Map<string, PluginSkillLocation>> {
  const locations = new Map<string, PluginSkillLocation>()

  let enabledPlugins: LoadedPlugin[]
  if (preloadedPlugins) {
    enabledPlugins = preloadedPlugins
  } else {
    resetExternalSkillAndPluginCaches()
    enabledPlugins = await loadEnabledPluginsForCwd(cwd ?? getCwd())
  }

  for (const plugin of enabledPlugins) {
    const candidateRoots = [plugin.skillsPath, ...(plugin.skillsPaths ?? [])]

    for (const root of candidateRoots) {
      if (!root || !isWithinPluginRoot(plugin.path, root)) continue

      const directSkillFile = path.join(root, 'SKILL.md')
      try {
        const stat = await fs.stat(directSkillFile)
        if (stat.isFile()) {
          const name = buildPluginSkillName(plugin.name, root)
          if (!locations.has(name)) {
            locations.set(name, { skillDir: root, pluginName: plugin.name })
          }
          continue
        }
      } catch {
        // Fall through and inspect as a skills root.
      }

      let entries: import('fs').Dirent[]
      try {
        entries = await fs.readdir(root, { withFileTypes: true })
      } catch {
        continue
      }

      for (const entry of entries) {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue

        const skillDir = path.join(root, entry.name)
        const skillFile = path.join(skillDir, 'SKILL.md')
        try {
          const stat = await fs.stat(skillFile)
          if (!stat.isFile()) continue
        } catch {
          continue
        }

        const name = buildPluginSkillName(plugin.name, skillDir)
        if (!locations.has(name)) {
          locations.set(name, { skillDir, pluginName: plugin.name })
        }
      }
    }
  }

  return locations
}

async function collectPluginSkills(
  cwd?: string,
  preloadedPlugins?: LoadedPlugin[],
): Promise<SkillMeta[]> {
  const locations = await collectPluginSkillDirectories(cwd, preloadedPlugins)
  const skills: SkillMeta[] = []

  for (const [name, location] of locations) {
    const meta = await loadSkillMeta(
      location.skillDir,
      name,
      'plugin',
      location.pluginName,
    )
    if (meta) {
      skills.push(meta)
    }
  }

  return skills
}

async function collectAllSkills(
  cwd?: string,
  options?: { preloadedPlugins?: LoadedPlugin[]; skipCacheReset?: boolean },
): Promise<SkillMeta[]> {
  const resolvedCwd = cwd ?? getCwd()
  if (!options?.skipCacheReset) {
    resetExternalSkillAndPluginCaches()
  }
  const enabledPlugins =
    options?.preloadedPlugins ?? (await loadEnabledPluginsForCwd(resolvedCwd))
  const [userSkills, projectSkills, pluginSkills] = await Promise.all([
    collectSkillsFromRoots(getUserSkillRoots(), 'user'),
    collectSkillsFromRoots(getProjectSkillRoots(resolvedCwd), 'project'),
    collectPluginSkills(resolvedCwd, enabledPlugins),
  ])

  const skills = [...userSkills, ...projectSkills, ...pluginSkills]
  skills.sort((a, b) => a.name.localeCompare(b.name))
  return skills
}

export async function collectUserSkillNames(): Promise<Set<string>> {
  const skills = await collectSkillsFromRoots(getUserSkillRoots(), 'user')
  return new Set(skills.map((skill) => skill.name))
}

/**
 * Built-ins and bundled skills, shaped like the slash-command list.
 *
 * These exist only inside the binary, so no amount of directory scanning finds
 * them. Loaded on first use rather than at module scope: pulling in the command
 * graph costs a few hundred milliseconds, and a server that never serves a
 * slash-command request should not pay it.
 */
async function collectCompiledInSlashCommands(
  lean: boolean,
): Promise<Array<{ command: SkillSlashCommand; leanCompatible: boolean }>> {
  try {
    const [{ getCompiledInCommands }, { supportsHeadlessSlashCommand }] =
      await Promise.all([
        import('../../commands.js'),
        import('../../commands/headless.js'),
      ])
    return getCompiledInCommands()
      .filter(
        command =>
          command.userInvocable !== false &&
          // The session this list stands in for runs the CLI headlessly, so a
          // command it could not execute must not be offered.
          supportsHeadlessSlashCommand(command) &&
          // The desktop runs whatever a lean list offers. This process cannot
          // apply the runtime's local-command table to another session's
          // profile, so lean keeps compatible skills only; the desktop offers
          // the local built-ins lean keeps from its mirror of that table.
          (!lean || isLeanCompatibleSkill(command)),
      )
      .map(command => {
        const leanCompatible = isLeanCompatibleSkill(command)
        const argumentHint =
          typeof command.argumentHint === 'string' && command.argumentHint.trim()
            ? command.argumentHint.trim()
            : undefined
        return {
          command: {
            name: command.name,
            description: command.description || '',
            ...(argumentHint ? { argumentHint } : {}),
            ...(!lean && !leanCompatible ? { leanCompatible: false } : {}),
          },
          leanCompatible,
        }
      })
  } catch (error) {
    // A fallback that throws would blank the whole slash menu, so degrade to
    // disk-only skills — the behaviour this function was added to improve on.
    // It must be loud, though: the failure mode is a menu that is quietly
    // missing entries, which reads as "that command does not exist".
    console.warn(
      `[skills] built-in slash commands unavailable, listing disk skills only: ${
        error instanceof Error ? error.message : String(error)
      }`,
    )
    return []
  }
}

export async function listSkillSlashCommands(
  cwd?: string,
  options: {
    /**
     * Include the commands compiled into the binary. Only correct while no CLI
     * has spoken for the session: this process evaluates each command's
     * availability against its own state, which is close to the CLI's but not
     * identical, so once the real list arrives it must win outright rather than
     * be topped up with guesses.
     */
    includeCompiledIn?: boolean
    agentProfile?: 'lean'
  } = {},
): Promise<SkillSlashCommand[]> {
  const requestedCwd = cwd || getCwd()
  const lean = options.agentProfile === 'lean'
  resetExternalSkillAndPluginCaches()
  const enabledPlugins = await loadEnabledPluginsForCwd(requestedCwd)

  const [skills, pluginCommands, legacyCommands, compiledInCommands] = await Promise.all([
    collectAllSkills(requestedCwd, { preloadedPlugins: enabledPlugins, skipCacheReset: true }),
    collectPluginSlashCommands(enabledPlugins, lean),
    collectLegacySlashCommands(requestedCwd, lean),
    options.includeCompiledIn === false
      ? Promise.resolve([])
      : collectCompiledInSlashCommands(lean),
  ])

  // Same precedence the CLI loader applies, so the composer menu and the
  // command it runs always come from one file. See outranksClaimedSkill.
  const byName = new Map<
    string,
    { command: SkillSlashCommand; flavor: SkillRootFlavor | undefined; leanCompatible?: boolean }
  >()

  for (const skill of skills) {
    if (!skill.userInvocable) continue
    const claimed = byName.get(skill.name)
    if (
      claimed !== undefined &&
      !outranksClaimedSkill(claimed.flavor, skill.rootFlavor)
    ) {
      continue
    }
    const leanCompatible = isLeanCompatibleSkill({
      type: 'prompt',
      context: skill.context,
      source: skill.source,
    })
    byName.set(skill.name, {
      command: {
        name: skill.name,
        description: skill.description || '',
        kind: 'skill',
        source: skill.source,
        ...(!lean && !leanCompatible ? { leanCompatible: false } : {}),
      },
      flavor: skill.rootFlavor,
      leanCompatible,
    })
  }

  for (const entry of legacyCommands) {
    if (!byName.has(entry.command.name)) {
      byName.set(entry.command.name, {
        command: entry.command,
        flavor: undefined,
        leanCompatible: entry.leanCompatible,
      })
    }
  }

  for (const entry of pluginCommands) {
    if (!byName.has(entry.command.name)) {
      byName.set(entry.command.name, {
        command: entry.command,
        flavor: undefined,
        leanCompatible: entry.leanCompatible,
      })
    }
  }

  // Last, and only to fill gaps: a same-named skill on disk is what the CLI
  // would actually run, so it keeps the entry.
  for (const entry of compiledInCommands) {
    if (!byName.has(entry.command.name)) {
      byName.set(entry.command.name, {
        command: entry.command,
        flavor: undefined,
        leanCompatible: entry.leanCompatible,
      })
    }
  }

  return [...byName.values()]
    .filter(claim => !lean || claim.leanCompatible !== false)
    .map(claim => claim.command)
    .sort((a, b) => a.name.localeCompare(b.name))
}

const ANTIGRAVITY_BUILTIN_COMMAND_NAMES = new Set([
  'swarm',
  'plan',
  'boost',
  'teamwork',
  'goal',
  'grill-me',
  'compact',
  'browser',
  'schedule',
  'learn',
  'model',
  'config',
  'settings',
  'clear',
])

const ANTIGRAVITY_PROJECT_SKILL_SUBDIRS = [
  ['.agents', 'skills'],
  ['.agent', 'skills'],
  ['_agents', 'skills'],
  ['_agent', 'skills'],
] as const

async function readAntigravitySkillEntry(
  skillDir: string,
  fallbackName: string,
  source: 'user' | 'project',
): Promise<SkillSlashCommand | null> {
  let raw: string
  let skillFile = path.join(skillDir, 'SKILL.md')
  try {
    raw = await fs.readFile(skillFile, 'utf-8')
  } catch {
    skillFile = path.join(skillDir, 'skill.md')
    try {
      raw = await fs.readFile(skillFile, 'utf-8')
    } catch {
      return null
    }
  }

  const { frontmatter, body } = normalizeFrontmatter(raw, skillFile)
  if (frontmatter['user-invocable'] === false || frontmatter['disable-slash-command'] === true) {
    return null
  }

  const rawName = typeof frontmatter.name === 'string' ? frontmatter.name.trim() : ''
  const name = rawName || fallbackName
  if (!name) return null

  const rawDescription = typeof frontmatter.description === 'string' ? frontmatter.description.trim() : ''
  const description =
    rawDescription ||
    body
      .split('\n')
      .find((line) => line.trim().length > 0)
      ?.trim() ||
    ''

  return {
    name,
    description,
    kind: 'skill',
    source,
  }
}

/**
 * Discover Antigravity skills from AGY's own project and user customization roots
 * (plus any global/builtin skills captured during `discoverAntigravity`), without
 * pulling in Claude-only `.claude/skills`, plugins, or compiled-in Claude commands.
 */
function resolveAntigravityHomeDir(): string {
  const fromEnv =
    process.platform === 'win32' ? process.env.USERPROFILE : process.env.HOME
  const home = fromEnv !== undefined && fromEnv !== '' ? fromEnv : os.homedir()
  return path.resolve(home).normalize('NFC')
}

export async function listAntigravitySkillSlashCommands(
  cwd?: string,
): Promise<SkillSlashCommand[]> {
  const requestedCwd = cwd || getCwd()
  const homeDir = resolveAntigravityHomeDir()

  const roots: Array<{ path: string; source: 'project' | 'user' }> = []
  for (const dir of walkProjectDirsUpToHome(requestedCwd)) {
    for (const parts of ANTIGRAVITY_PROJECT_SKILL_SUBDIRS) {
      roots.push({ path: path.join(dir, ...parts), source: 'project' })
    }
  }
  roots.push(
    { path: path.join(homeDir, '.gemini', 'antigravity-cli', 'skills'), source: 'user' },
    { path: path.join(homeDir, '.gemini', 'config', 'skills'), source: 'user' },
    { path: path.join(homeDir, '.agents', 'skills'), source: 'user' },
  )

  const byLowerName = new Map<string, SkillSlashCommand>()
  for (const root of roots) {
    let entries: import('fs').Dirent[]
    try {
      entries = await fs.readdir(root.path, { withFileTypes: true })
    } catch {
      continue
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if ((!entry.isDirectory() && !entry.isSymbolicLink()) || entry.name.startsWith('.')) {
        continue
      }
      const skill = await readAntigravitySkillEntry(
        path.join(root.path, entry.name),
        entry.name,
        root.source,
      )
      if (!skill) continue
      const key = skill.name.toLowerCase()
      if (ANTIGRAVITY_BUILTIN_COMMAND_NAMES.has(key) || byLowerName.has(key)) continue
      byLowerName.set(key, skill)
    }
  }

  for (const command of getAntigravityDiscoveredCommands()) {
    const key = command.name.toLowerCase()
    if (ANTIGRAVITY_BUILTIN_COMMAND_NAMES.has(key) || byLowerName.has(key)) continue
    byLowerName.set(key, {
      name: command.name,
      description: command.description || '',
      ...(command.argumentHint ? { argumentHint: command.argumentHint } : {}),
      kind: 'skill',
      source: 'user',
    })
  }

  return [...byLowerName.values()].sort((a, b) => a.name.localeCompare(b.name))
}

// ─── Router ──────────────────────────────────────────────────────────────────

export async function handleSkillsApi(
  req: Request,
  url: URL,
  segments: string[],
): Promise<Response> {
  try {
    const sub = segments[2]

    if (req.method === 'POST' && sub === 'upload') {
      return await uploadSkill(req)
    }

    if (req.method === 'DELETE' && sub && segments.length === 3) {
      return await deleteUserSkill(decodeURIComponent(sub))
    }

    if (req.method !== 'GET') {
      throw new ApiError(405, `Method ${req.method} not allowed`, 'METHOD_NOT_ALLOWED')
    }

    switch (sub) {
      case undefined:
        return await listSkills(url)
      case 'commands': {
        const cwd = getRequestedCwd(url)
        if (!path.isAbsolute(cwd) || cwd.includes('\0')) throw ApiError.badRequest('cwd must be an absolute directory path')
        const directory = await fs.stat(cwd).catch(() => null)
        if (!directory?.isDirectory()) throw ApiError.badRequest('cwd must be an existing directory')
        if (url.searchParams.get('providerId') === ANTIGRAVITY_PROVIDER_ID) {
          return Response.json({ commands: await listAntigravitySkillSlashCommands(cwd) })
        }
        const lean = url.searchParams.get('agentProfile') === 'lean'
        return Response.json({ commands: await listSkillSlashCommands(cwd, {
          includeCompiledIn: !lean,
          agentProfile: lean ? 'lean' : undefined,
        }) })
      }
      case 'mentions': {
        const { listCapabilityMentions } = await import('../services/capabilityMentionService.js')
        return Response.json(await listCapabilityMentions(url.searchParams.get('cwd') || getCwd(), {
          providerId: url.searchParams.get('providerId') || undefined,
          agentProfile: url.searchParams.get('agentProfile') === 'lean' ? 'lean' : undefined,
        }))
      }
      case 'detail':
        return await getSkillDetail(url)
      default:
        throw ApiError.notFound(`Unknown skills endpoint: ${sub}`)
    }
  } catch (error) {
    return errorResponse(error)
  }
}

// ─── Handlers ────────────────────────────────────────────────────────────────

async function listSkills(url: URL): Promise<Response> {
  const cwd = getRequestedCwd(url)
  const skills = await collectAllSkills(cwd)
  return Response.json({ skills })
}

async function getSkillDetail(url: URL): Promise<Response> {
  const source = url.searchParams.get('source')
  const name = url.searchParams.get('name')

  if (!source || !name) {
    throw ApiError.badRequest('Missing required query parameters: source, name')
  }

  // Prevent path traversal
  if (name.includes('..') || name.includes('/') || name.includes('\\')) {
    throw ApiError.badRequest('Invalid skill name')
  }

  if (source !== 'user' && source !== 'project' && source !== 'plugin') {
    throw ApiError.badRequest(`Unsupported source: ${source}`)
  }

  const cwd = getRequestedCwd(url)
  const pluginLocations =
    source === 'plugin' ? await collectPluginSkillDirectories(cwd) : null

  const pluginLocation = pluginLocations?.get(name)
  const resolved =
    source === 'plugin'
      ? pluginLocation?.skillDir
        ? { skillDir: pluginLocation.skillDir, rootFlavor: undefined }
        : null
      : await resolveSkillDir(source, name, cwd)

  if (!resolved) {
    throw ApiError.notFound(`Skill not found: ${name}`)
  }

  const { skillDir, rootFlavor } = resolved

  const meta = await loadSkillMeta(
    skillDir,
    name,
    source,
    pluginLocation?.pluginName,
    rootFlavor,
  )
  if (!meta) {
    throw ApiError.notFound(`Skill missing SKILL.md: ${name}`)
  }

  const { tree, files } = await buildFileTree(skillDir)
  const marketMeta = source === 'user'
    ? await readMarketMeta(name) ?? undefined
    : undefined

  return Response.json({
    detail: { meta, tree, files, skillRoot: skillDir, marketMeta },
  })
}

const MAX_UPLOAD_FILES = 200
const MAX_UPLOAD_FILE_BYTES = 5 * 1024 * 1024 // 5 MB
const MAX_UPLOAD_TOTAL_BYTES = 20 * 1024 * 1024 // 20 MB
const VALID_SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

function getClaudeSkillsRoot(): string {
  const configDir = process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), '.claude')
  return path.join(configDir, 'skills')
}

function normalizeUploadRelativePath(rawPath: string): string | null {
  if (!rawPath || typeof rawPath !== 'string' || rawPath.includes('\0')) return null
  const slashNormalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '')
  if (!slashNormalized || slashNormalized.endsWith('/')) return null
  const segments = slashNormalized.split('/')
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || /[\u0000-\u001f\u007f]/.test(seg)) {
      return null
    }
  }
  return segments.join('/')
}

async function uploadSkill(req: Request): Promise<Response> {
  let body: unknown
  try {
    body = await req.json()
  } catch {
    throw ApiError.badRequest('Invalid JSON body')
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw ApiError.badRequest('JSON object body required')
  }
  const payload = body as Record<string, unknown>
  const name = typeof payload.name === 'string' ? payload.name.trim() : ''
  if (!name || !VALID_SKILL_NAME_RE.test(name) || name === '.' || name === '..') {
    throw ApiError.badRequest('Invalid skill name. Use letters, digits, ".", "_" or "-".')
  }
  const conflictStrategy = payload.conflictStrategy === 'overwrite' ? 'overwrite' : 'skip'
  const rawFiles = payload.files
  if (!Array.isArray(rawFiles) || rawFiles.length === 0) {
    throw ApiError.badRequest('files array must contain at least SKILL.md')
  }
  if (rawFiles.length > MAX_UPLOAD_FILES) {
    throw ApiError.badRequest(`Too many files in skill (max ${MAX_UPLOAD_FILES})`)
  }

  const decodedFiles: Array<{ relPath: string; buffer: Buffer; executable: boolean }> = []
  const seenPaths = new Set<string>()
  let totalBytes = 0
  let hasEntrySkillMd = false

  for (const item of rawFiles) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw ApiError.badRequest('Each file entry must be an object')
    }
    const rec = item as Record<string, unknown>
    const relPath = normalizeUploadRelativePath(String(rec.path ?? ''))
    if (!relPath) {
      throw ApiError.badRequest(`Invalid relative file path: ${String(rec.path ?? '')}`)
    }
    if (seenPaths.has(relPath)) {
      throw ApiError.badRequest(`Duplicate file path: ${relPath}`)
    }
    seenPaths.add(relPath)

    if (typeof rec.contentBase64 !== 'string') {
      throw ApiError.badRequest(`Missing contentBase64 for ${relPath}`)
    }
    const buffer = Buffer.from(rec.contentBase64, 'base64')
    if (buffer.byteLength > MAX_UPLOAD_FILE_BYTES) {
      throw ApiError.badRequest(`File ${relPath} exceeds ${MAX_UPLOAD_FILE_BYTES} bytes limit`)
    }
    totalBytes += buffer.byteLength
    if (totalBytes > MAX_UPLOAD_TOTAL_BYTES) {
      throw ApiError.badRequest(`Skill upload exceeds ${MAX_UPLOAD_TOTAL_BYTES} bytes total limit`)
    }
    if (relPath === 'SKILL.md' || relPath === 'skill.md') {
      hasEntrySkillMd = true
    }
    // Normalize lowercase top-level `skill.md` (common on case-insensitive macOS/Windows)
    // to canonical uppercase `SKILL.md` so case-sensitive Linux servers always load it.
    const normalizedRelPath = relPath === 'skill.md' ? 'SKILL.md' : relPath
    if (decodedFiles.some((f) => f.relPath === normalizedRelPath)) {
      continue
    }
    decodedFiles.push({
      relPath: normalizedRelPath,
      buffer,
      executable: rec.executable === true,
    })
  }

  if (!hasEntrySkillMd) {
    throw ApiError.badRequest('Skill upload must include a top-level SKILL.md')
  }

  const skillsRoot = getClaudeSkillsRoot()
  await fs.mkdir(skillsRoot, { recursive: true })
  const resolvedRoot = path.resolve(skillsRoot)
  const targetDir = path.resolve(skillsRoot, name)
  if (path.dirname(targetDir) !== resolvedRoot) {
    throw ApiError.badRequest('Invalid skill target path')
  }

  const existingStat = await fs.lstat(targetDir).catch(() => null)
  if (existingStat && conflictStrategy === 'skip') {
    return Response.json({
      ok: true,
      status: 'skipped',
      name,
      reason: 'already_exists',
    })
  }

  const stagingDir = path.join(skillsRoot, `.upload-staging-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
  try {
    await fs.mkdir(stagingDir, { recursive: true })
    for (const file of decodedFiles) {
      const destPath = path.resolve(stagingDir, file.relPath)
      if (!destPath.startsWith(`${path.resolve(stagingDir)}${path.sep}`)) {
        throw ApiError.badRequest(`Unsafe file path: ${file.relPath}`)
      }
      await fs.mkdir(path.dirname(destPath), { recursive: true })
      await fs.writeFile(destPath, file.buffer, { mode: file.executable ? 0o755 : 0o644 })
      if (file.executable) {
        await fs.chmod(destPath, 0o755).catch(() => undefined)
      }
    }

    if (existingStat) {
      await fs.rm(targetDir, { recursive: true, force: true })
    }
    await fs.rename(stagingDir, targetDir)
    clearSkillCaches()

    return Response.json({
      ok: true,
      status: existingStat ? 'overwritten' : 'uploaded',
      name,
      fileCount: decodedFiles.length,
      totalBytes,
    }, { status: existingStat ? 200 : 201 })
  } catch (error) {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}

async function deleteUserSkill(name: string): Promise<Response> {
  if (!name || !VALID_SKILL_NAME_RE.test(name) || name === '.' || name === '..') {
    throw ApiError.badRequest('Invalid skill name')
  }
  const skillsRoot = getClaudeSkillsRoot()
  const resolvedRoot = path.resolve(skillsRoot)
  const targetDir = path.resolve(skillsRoot, name)
  if (path.dirname(targetDir) !== resolvedRoot) {
    throw ApiError.badRequest('Invalid skill target path')
  }

  const stat = await fs.lstat(targetDir).catch(() => null)
  if (!stat) {
    throw ApiError.notFound(`User skill not found: ${name}`)
  }

  await fs.rm(targetDir, { recursive: true, force: true })
  clearSkillCaches()
  return Response.json({ ok: true, deleted: name })
}
