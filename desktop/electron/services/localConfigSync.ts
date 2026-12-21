import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  LocalConfigSyncInventory,
  LocalMcpSyncCandidate,
  LocalProviderSyncCandidate,
  LocalSkillSyncCandidate,
  LocalSkillUploadBundle,
} from '../../src/lib/desktopHost/types'

const MAX_SKILL_FILES = 200
const MAX_SKILL_FILE_BYTES = 5 * 1024 * 1024
const MAX_SKILL_TOTAL_BYTES = 20 * 1024 * 1024
const VALID_REMOTE_SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const SKIP_SKILL_DIRS = new Set(['node_modules', '.git', '__pycache__', '.venv', 'venv', '.DS_Store'])
const PURE_TEXT_EXTENSIONS = new Set(['.md', '.txt', '.json', '.yaml', '.yml', '.toml'])

const LOCAL_ONLY_PRESET_IDS = new Set(['ollama', 'lmstudio', 'magpie'])
const PORTABLE_SETTING_KEYS = [
  'language',
  'effort',
  'effortLevel',
  'alwaysThinkingEnabled',
  'fastMode',
  'outputStyle',
  'defaultMode',
  'autoDreamEnabled',
  'agentTeamsEnabled',
  'agentTeamsDefaultForNewSessions',
  'workflowKeywordTriggerEnabled',
  'nextPromptSuggestionsEnabled',
  'maxConcurrentSubagents',
  'maxOutputTokensEscalationMode',
  'leanModeEnabled',
  'chatSendBehavior',
  'autoQuestion',
  'cleanupPeriodDays',
] as const

const MACOS_WARNING_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\/Users\/[A-Za-z0-9._-]+/, label: 'References hardcoded macOS /Users/ path' },
  { re: /\/opt\/homebrew\//, label: 'References /opt/homebrew/ path' },
  { re: /[A-Za-z]:\\Users\\[A-Za-z0-9._-]+/, label: 'References hardcoded Windows path' },
  { re: /\bosascript\b/, label: 'Invokes macOS osascript' },
  { re: /\b(?:pbcopy|pbpaste)\b/, label: 'Invokes macOS clipboard tool (pbcopy/pbpaste)' },
  { re: /\b(?:mdfind|sips)\b/, label: 'Invokes macOS-only CLI tool' },
]

const HARDCODED_HOST_PATH_RE = /(?:^|[\s"'=])(?:\/Users\/|\/opt\/homebrew\/|\/Applications\/|[A-Za-z]:\\)/
const ENV_VAR_REF_RE = /\$\{[A-Za-z_][A-Za-z0-9_]*\}/

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isLoopbackUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl?.trim()) return false
  try {
    const host = new URL(rawUrl.trim()).hostname.replace(/^\[/, '').replace(/\]$/, '').toLowerCase()
    return host === 'localhost' || host === '::1' || host === '127.0.0.1' || host.startsWith('127.')
  } catch {
    return false
  }
}

function isPrivateLanUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl?.trim()) return false
  try {
    const host = new URL(rawUrl.trim()).hostname.replace(/^\[/, '').replace(/\]$/, '').toLowerCase()
    if (host.endsWith('.local')) return true
    if (host.startsWith('10.') || host.startsWith('192.168.') || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) {
      return true
    }
    const parts = host.split('.')
    if (parts.length === 4) {
      const first = Number(parts[0])
      const second = Number(parts[1])
      if (first === 172 && second >= 16 && second <= 31) return true
    }
    return false
  } catch {
    return false
  }
}

function readJsonFileSafe(filePath: string): unknown {
  try {
    if (!fs.existsSync(filePath)) return null
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

function resolvePaths(options?: { homeDir?: string; configDir?: string }) {
  const homeDir = options?.homeDir ?? os.homedir()
  const configDir = options?.configDir ?? process.env.CLAUDE_CONFIG_DIR?.trim() ?? path.join(homeDir, '.claude')
  return { homeDir, configDir }
}

function scanProviders(configDir: string): LocalProviderSyncCandidate[] {
  const parsed = readJsonFileSafe(path.join(configDir, 'cc-haha', 'providers.json'))
  if (!isRecord(parsed) || !Array.isArray(parsed.providers)) return []

  const results: LocalProviderSyncCandidate[] = []
  for (const item of parsed.providers) {
    if (!isRecord(item)) continue
    const id = typeof item.id === 'string' ? item.id : ''
    const name = typeof item.name === 'string' ? item.name : ''
    const baseUrl = typeof item.baseUrl === 'string' ? item.baseUrl : ''
    const presetId = typeof item.presetId === 'string' ? item.presetId : 'custom'
    const apiFormat = typeof item.apiFormat === 'string' ? item.apiFormat : 'anthropic'
    const apiKey = typeof item.apiKey === 'string' ? item.apiKey : ''
    if (!id || !name || !baseUrl) continue

    const proxy = isRecord(item.proxy) ? item.proxy : null
    const hasLocalProxy =
      proxy?.mode === 'manual' &&
      typeof proxy.url === 'string' &&
      (isLoopbackUrl(proxy.url) || isPrivateLanUrl(proxy.url))
    const hasPrivateLanBaseUrl = isPrivateLanUrl(baseUrl)

    let portability: 'ready' | 'local-only' = 'ready'
    let reason: string | undefined

    if (LOCAL_ONLY_PRESET_IDS.has(presetId.toLowerCase()) || isLoopbackUrl(baseUrl)) {
      portability = 'local-only'
      reason = 'Points to a localhost service on this computer'
    } else if (!apiKey.trim() && (apiFormat === 'google_vertex' || apiFormat === 'bedrock_converse')) {
      portability = 'local-only'
      reason = 'Uses ambient cloud credentials from this computer'
    } else if (!apiKey.trim()) {
      portability = 'local-only'
      reason = 'No API key configured'
    } else if (hasPrivateLanBaseUrl) {
      reason = 'Points to a private LAN address (may be unreachable from public cloud servers)'
    }

    results.push({
      id,
      name,
      presetId,
      baseUrl,
      apiFormat,
      hasLocalProxy,
      ...(hasPrivateLanBaseUrl ? { hasPrivateLanBaseUrl: true } : {}),
      portability,
      ...(reason ? { reason } : {}),
    })
  }
  return results
}

function scanLocalOAuthPresence(configDir: string): LocalConfigSyncInventory['localOAuth'] {
  const dir = path.join(configDir, 'cc-haha')
  const exists = (file: string) => fs.existsSync(path.join(dir, file))
  return {
    claude: exists('oauth.json'),
    openai: exists('openai-oauth.json'),
    grok: exists('grok-oauth.json'),
    deepseek: exists('deepseek-oauth.json'),
  }
}

function extractSkillDescription(skillMd: string): string {
  const fmMatch = skillMd.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (fmMatch) {
    const descMatch = fmMatch[1]!.match(/^description:\s*(.+)$/m)
    if (descMatch?.[1]) {
      return descMatch[1].trim().replace(/^['"]|['"]$/g, '').slice(0, 180)
    }
  }
  const body = fmMatch ? skillMd.slice(fmMatch[0].length) : skillMd
  const firstLine = body.split(/\r?\n/).find((line) => line.trim().length > 0)?.trim()
  return (firstLine ?? '').slice(0, 180)
}

function inspectSkillDir(
  skillDir: string,
  name: string,
  rootFlavor: 'claude' | 'agents',
): LocalSkillSyncCandidate | null {
  const entryPath = fs.existsSync(path.join(skillDir, 'SKILL.md'))
    ? path.join(skillDir, 'SKILL.md')
    : fs.existsSync(path.join(skillDir, 'skill.md'))
      ? path.join(skillDir, 'skill.md')
      : null
  if (!entryPath) return null

  const skillMd = fs.readFileSync(entryPath, 'utf8')
  const description = extractSkillDescription(skillMd)
  const nameValid = VALID_REMOTE_SKILL_NAME_RE.test(name) && name !== '.' && name !== '..'
  const incompatibleReason = nameValid
    ? undefined
    : 'Skill folder name uses characters unsupported by remote upload (allowed: letters, digits, ".", "_", "-")'

  // Check if installed from ClawHub / SkillHub market
  const marketMetaRaw = readJsonFileSafe(path.join(skillDir, '.market-meta.json'))
  if (isRecord(marketMetaRaw) && typeof marketMetaRaw.id === 'string' && marketMetaRaw.id.trim()) {
    const marketOwner =
      typeof marketMetaRaw.owner === 'string' && marketMetaRaw.owner.trim()
        ? marketMetaRaw.owner.trim()
        : undefined
    return {
      name,
      description,
      rootFlavor,
      lane: incompatibleReason ? 'script-review' : 'market',
      marketId: marketMetaRaw.id.trim(),
      marketSource: typeof marketMetaRaw.source === 'string' ? marketMetaRaw.source : undefined,
      ...(marketOwner ? { marketOwner } : {}),
      ...(incompatibleReason ? { incompatibleReason } : {}),
      fileCount: 1,
      warnings: incompatibleReason ? [incompatibleReason] : [],
    }
  }

  const warnings: string[] = []
  const warnSet = new Set<string>()
  const addWarning = (w: string) => {
    if (!warnSet.has(w)) {
      warnSet.add(w)
      warnings.push(w)
    }
  }
  if (incompatibleReason) {
    addWarning(incompatibleReason)
  }

  let fileCount = 0
  let hasScriptsOrBinaries = false

  const scanTextForWarnings = (text: string) => {
    for (const rule of MACOS_WARNING_PATTERNS) {
      if (rule.re.test(text)) addWarning(rule.label)
    }
  }

  scanTextForWarnings(skillMd)

  const walk = (dir: string) => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (SKIP_SKILL_DIRS.has(entry.name)) {
        if (entry.name === 'node_modules' || entry.name === '.venv' || entry.name === 'venv') {
          addWarning(`Skips local ${entry.name}/ directory during upload`)
        }
        continue
      }
      if (entry.name.startsWith('.')) continue
      const fullPath = path.join(dir, entry.name)
      if (entry.isSymbolicLink()) {
        addWarning(`Contains symlink (${entry.name}) which will be skipped`)
        continue
      }
      if (entry.isDirectory()) {
        walk(fullPath)
        continue
      }
      if (!entry.isFile()) continue
      fileCount += 1
      const ext = path.extname(entry.name).toLowerCase()
      if (!PURE_TEXT_EXTENSIONS.has(ext)) {
        hasScriptsOrBinaries = true
        if (ext === '.py') addWarning('Contains Python scripts — requires python3 on remote server')
        else if (ext === '.sh' || ext === '.bash') addWarning('Contains shell scripts — verify remote OS compatibility')
        else if (ext === '.ts' || ext === '.js') addWarning('Contains JS/TS scripts — verify runtime dependencies')
        else addWarning(`Contains non-text asset (${ext || entry.name})`)
      }
      if (ext === '.sh' || ext === '.py' || ext === '.ts' || ext === '.js' || ext === '.md') {
        try {
          const stat = fs.statSync(fullPath)
          if (stat.size <= 128 * 1024) {
            scanTextForWarnings(fs.readFileSync(fullPath, 'utf8'))
          }
        } catch {
          // ignore unreadable files
        }
      }
    }
  }

  walk(skillDir)

  const lane: LocalSkillSyncCandidate['lane'] =
    hasScriptsOrBinaries || warnings.length > 0 ? 'script-review' : 'pure-markdown'

  return {
    name,
    description,
    rootFlavor,
    lane,
    ...(incompatibleReason ? { incompatibleReason } : {}),
    fileCount,
    warnings,
  }
}

function scanSkills(homeDir: string, configDir: string): LocalSkillSyncCandidate[] {
  const roots: Array<{ dir: string; flavor: 'claude' | 'agents' }> = [
    { dir: path.join(configDir, 'skills'), flavor: 'claude' },
    { dir: path.join(homeDir, '.agents', 'skills'), flavor: 'agents' },
  ]
  const claimed = new Set<string>()
  const results: LocalSkillSyncCandidate[] = []

  for (const root of roots) {
    if (!fs.existsSync(root.dir)) continue
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(root.dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      if (claimed.has(entry.name.toLowerCase())) continue
      const fullPath = path.join(root.dir, entry.name)
      let realDir = fullPath
      try {
        const stat = fs.statSync(fullPath)
        if (!stat.isDirectory()) continue
        realDir = fs.realpathSync(fullPath)
      } catch {
        continue
      }
      const candidate = inspectSkillDir(realDir, entry.name, root.flavor)
      if (candidate) {
        claimed.add(entry.name.toLowerCase())
        results.push(candidate)
      }
    }
  }

  return results.sort((a, b) => a.name.localeCompare(b.name))
}

function scanUserMcpServers(homeDir: string, configDir: string): LocalMcpSyncCandidate[] {
  const candidates = [
    path.join(configDir, '.claude.json'),
    path.join(homeDir, '.claude.json'),
  ]
  const seen = new Set<string>()
  const results: LocalMcpSyncCandidate[] = []

  for (const filePath of candidates) {
    const parsed = readJsonFileSafe(filePath)
    if (!isRecord(parsed) || !isRecord(parsed.mcpServers)) continue
    for (const [name, rawConfig] of Object.entries(parsed.mcpServers)) {
      if (seen.has(name) || !isRecord(rawConfig)) continue
      seen.add(name)
      const type = rawConfig.type === 'http' || rawConfig.type === 'sse' ? rawConfig.type : 'stdio'
      if (type === 'http' || type === 'sse') {
        const url = typeof rawConfig.url === 'string' ? rawConfig.url : ''
        if (isLoopbackUrl(url)) {
          results.push({
            name,
            transport: type,
            portability: 'local-only',
            reason: 'Points to a localhost MCP endpoint on this computer',
            config: rawConfig,
          })
        } else if (typeof rawConfig.headersHelper === 'string' && rawConfig.headersHelper.trim()) {
          results.push({
            name,
            transport: type,
            portability: 'script-review',
            reason: 'Uses local headersHelper shell command — verify it exists on the remote server',
            config: rawConfig,
          })
        } else {
          results.push({
            name,
            transport: type,
            portability: 'ready',
            config: rawConfig,
          })
        }
      } else {
        const command = typeof rawConfig.command === 'string' ? rawConfig.command : ''
        const isHardcodedHostCommand =
          command.startsWith('/Users/') ||
          command.startsWith('/opt/homebrew/') ||
          command.startsWith('/Applications/') ||
          /^[A-Za-z]:\\/.test(command)

        const rawArgs = Array.isArray(rawConfig.args)
          ? rawConfig.args.filter((item): item is string => typeof item === 'string')
          : []
        const rawEnv = isRecord(rawConfig.env)
          ? Object.entries(rawConfig.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
          : []

        const hasHardcodedPathInArgsOrEnv =
          rawArgs.some((arg) => HARDCODED_HOST_PATH_RE.test(arg)) ||
          rawEnv.some(([, val]) => HARDCODED_HOST_PATH_RE.test(val))
        const hasEnvVarRef =
          rawArgs.some((arg) => ENV_VAR_REF_RE.test(arg)) ||
          rawEnv.some(([, val]) => ENV_VAR_REF_RE.test(val))

        if (isHardcodedHostCommand) {
          results.push({
            name,
            transport: 'stdio',
            command,
            portability: 'local-only',
            reason: `Uses host-specific binary path: ${command}`,
            config: rawConfig,
          })
        } else if (hasHardcodedPathInArgsOrEnv) {
          results.push({
            name,
            transport: 'stdio',
            command,
            portability: 'script-review',
            reason: 'Arguments or env reference a local host path (/Users/, /opt/homebrew/, or Windows drive) that may not exist on the remote server',
            config: rawConfig,
          })
        } else if (hasEnvVarRef) {
          results.push({
            name,
            transport: 'stdio',
            command,
            portability: 'script-review',
            reason: 'References local environment variables (${...}) — verify they are configured on the remote server',
            config: rawConfig,
          })
        } else {
          results.push({
            name,
            transport: 'stdio',
            command,
            portability: 'needs-preflight',
            config: rawConfig,
          })
        }
      }
    }
  }

  return results.sort((a, b) => a.name.localeCompare(b.name))
}

function scanPortableSettings(configDir: string): Record<string, unknown> {
  const parsed = readJsonFileSafe(path.join(configDir, 'settings.json'))
  if (!isRecord(parsed)) return {}
  const portable: Record<string, unknown> = {}
  for (const key of PORTABLE_SETTING_KEYS) {
    if (parsed[key] !== undefined) {
      portable[key] = parsed[key]
    }
  }
  return portable
}

export function scanLocalConfigInventory(options?: {
  homeDir?: string
  configDir?: string
}): LocalConfigSyncInventory {
  const { homeDir, configDir } = resolvePaths(options)
  return {
    providers: scanProviders(configDir),
    localOAuth: scanLocalOAuthPresence(configDir),
    skills: scanSkills(homeDir, configDir),
    mcpServers: scanUserMcpServers(homeDir, configDir),
    portableSettings: scanPortableSettings(configDir),
  }
}

export function readLocalProvidersForSync(
  providerIds: string[],
  options?: { homeDir?: string; configDir?: string },
): Array<Record<string, unknown>> {
  const { configDir } = resolvePaths(options)
  const wanted = new Set(providerIds)
  const parsed = readJsonFileSafe(path.join(configDir, 'cc-haha', 'providers.json'))
  if (!isRecord(parsed) || !Array.isArray(parsed.providers)) return []

  const selected: Array<Record<string, unknown>> = []
  for (const item of parsed.providers) {
    if (!isRecord(item) || typeof item.id !== 'string' || !wanted.has(item.id)) continue
    const { id: _id, ...rest } = item
    selected.push(rest)
  }
  return selected
}

export function readLocalSkillUploadBundle(
  input: { name: string; rootFlavor: 'claude' | 'agents' },
  options?: { homeDir?: string; configDir?: string },
): LocalSkillUploadBundle {
  const { homeDir, configDir } = resolvePaths(options)
  if (!input.name || input.name.includes('/') || input.name.includes('\\') || input.name.includes('..')) {
    throw new Error(`Invalid skill name: ${input.name}`)
  }

  const rootDir = input.rootFlavor === 'agents'
    ? path.join(homeDir, '.agents', 'skills')
    : path.join(configDir, 'skills')
  const targetDir = path.join(rootDir, input.name)
  if (!fs.existsSync(targetDir)) {
    throw new Error(`Local skill not found: ${input.name}`)
  }
  const realSkillDir = fs.realpathSync(targetDir)

  const files: LocalSkillUploadBundle['files'] = []
  let totalBytes = 0

  const walk = (dir: string, relPrefix: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
    for (const entry of entries) {
      if (SKIP_SKILL_DIRS.has(entry.name) || entry.name === '.market-meta.json' || entry.name.startsWith('.')) {
        continue
      }
      if (entry.isSymbolicLink()) continue
      const fullPath = path.join(dir, entry.name)
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        walk(fullPath, relPath)
        continue
      }
      if (!entry.isFile()) continue
      if (files.length >= MAX_SKILL_FILES) {
        throw new Error(`Skill "${input.name}" exceeds maximum file count (${MAX_SKILL_FILES})`)
      }
      const stat = fs.statSync(fullPath)
      if (stat.size > MAX_SKILL_FILE_BYTES) {
        throw new Error(`File "${relPath}" exceeds 5 MB upload limit`)
      }
      totalBytes += stat.size
      if (totalBytes > MAX_SKILL_TOTAL_BYTES) {
        throw new Error(`Skill "${input.name}" exceeds 20 MB total upload limit`)
      }
      const buffer = fs.readFileSync(fullPath)
      const normalizedRelPath = relPath === 'skill.md' ? 'SKILL.md' : relPath
      if (files.some((item) => item.path === normalizedRelPath)) {
        continue
      }
      files.push({
        path: normalizedRelPath,
        contentBase64: buffer.toString('base64'),
        executable: (stat.mode & 0o111) !== 0,
      })
    }
  }

  walk(realSkillDir, '')
  return {
    name: input.name,
    files,
    totalBytes,
  }
}
