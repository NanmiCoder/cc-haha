import { describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, posix, resolve } from 'node:path'

const SKIP_SCAN_DIRS = new Set([
  '.git',
  '.claude',
  '.agent-teams',
  '.issue-router',
  'artifacts',
  'build-artifacts',
  'coverage',
  'dist',
  'electron-dist',
  'node_modules',
  'target',
])

const WORKSPACE_PACKAGE_DIRS = ['desktop', 'site', 'mobile', 'adapters'] as const

const CHECKED_FILE_EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|yml|yaml|css|html|sh|rs|swift|py)$/

const GENERATED_OR_RUNTIME_PREFIXES = [
  'artifacts/',
  '.issue-router/',
  'src/generated/',
  'dist/',
]

function loadScripts(packageJsonPath: string): Set<string> {
  if (!existsSync(packageJsonPath)) return new Set()
  const parsed = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as {
    scripts?: Record<string, string>
  }
  return new Set(Object.keys(parsed.scripts ?? {}))
}

function discoverSelfAuthoredAgentDocs(rootDir: string): string[] {
  const found: string[] = []

  function walk(relativeDir: string) {
    const absDir = relativeDir ? resolve(rootDir, relativeDir) : rootDir
    for (const entry of readdirSync(absDir, { withFileTypes: true })) {
      const rel = relativeDir ? `${relativeDir}/${entry.name}` : entry.name
      if (rel === 'native/agent-desktop') continue
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (SKIP_SCAN_DIRS.has(entry.name)) continue
        walk(rel)
        continue
      }
      if (!entry.isFile()) continue
      if (
        entry.name === 'AGENTS.md' ||
        rel === '.github/copilot-instructions.md' ||
        /^\.agents\/workflows\/[^/]+\.md$/.test(rel) ||
        /^\.agents\/skills\/[^/]+\/SKILL\.md$/.test(rel)
      ) {
        found.push(rel)
      }
    }
  }

  walk('')
  return found.sort()
}

function resolutionBasesForDoc(docRelPath: string): string[] {
  const bases = new Set<string>(['.', dirname(docRelPath)])
  const topDir = docRelPath.split('/')[0]
  if (topDir && topDir !== docRelPath) bases.add(topDir)
  if (docRelPath.startsWith('desktop/')) {
    bases.add('desktop')
    bases.add('desktop/src')
    bases.add('desktop/src/components')
  }
  if (docRelPath.startsWith('.github/')) {
    bases.add('.github/workflows')
  }
  return [...bases]
}

function findStaleAgentDocReferences(docRelPath: string, content: string, rootDir: string): string[] {
  const issues: string[] = []
  const docDir = dirname(docRelPath)
  const rootScripts = loadScripts(resolve(rootDir, 'package.json'))
  const workspaceScripts = new Map<string, Set<string>>(
    WORKSPACE_PACKAGE_DIRS.map((dir) => [dir, loadScripts(resolve(rootDir, dir, 'package.json'))]),
  )

  for (const match of content.matchAll(/\[[^\]]+\]\(([^)\s]+)\)/g)) {
    const rawTarget = match[1]
    if (!rawTarget || /^(?:https?:|mailto:|#)/.test(rawTarget)) continue
    const cleanTarget = rawTarget.split(/[?#]/)[0]
    if (!cleanTarget) continue
    const resolved = resolve(rootDir, docDir, cleanTarget)
    if (!existsSync(resolved)) {
      issues.push(`${docRelPath}: broken markdown link (${rawTarget})`)
    }
  }

  const enclosingWorkspace = WORKSPACE_PACKAGE_DIRS.find((dir) => docRelPath.startsWith(`${dir}/`))
  for (const match of content.matchAll(
    /(?:cd\s+([A-Za-z0-9_.-]+)\s*(?:&&|\n)\s*)?(?:(bun|npm)\s+(?:--prefix\s+([A-Za-z0-9_.-]+)\s+)?run\s+(?:--[a-zA-Z0-9=_-]+\s+)*([a-zA-Z0-9:_-]+))/g,
  )) {
    const [, cdDir, tool, prefixDir, scriptName] = match
    if (!scriptName || scriptName.startsWith('-')) continue
    const explicitDir = prefixDir ?? cdDir
    if (explicitDir && workspaceScripts.has(explicitDir)) {
      if (!workspaceScripts.get(explicitDir)!.has(scriptName)) {
        issues.push(`${docRelPath}: unknown script "${tool} run ${scriptName}" in ${explicitDir}/package.json`)
      }
      continue
    }
    const inRoot = rootScripts.has(scriptName)
    const inWorkspace = enclosingWorkspace ? workspaceScripts.get(enclosingWorkspace)!.has(scriptName) : false
    if (!inRoot && !inWorkspace) {
      issues.push(`${docRelPath}: unknown script "${tool} run ${scriptName}"`)
    }
  }

  const bases = resolutionBasesForDoc(docRelPath)
  const seenPaths = new Set<string>()
  for (const match of content.matchAll(/`([^`\n]+)`/g)) {
    const raw = match[1].trim()
    if (!raw || seenPaths.has(raw)) continue
    seenPaths.add(raw)
    if (
      raw.includes(' ') ||
      raw.startsWith('~') ||
      raw.startsWith('/') ||
      raw.startsWith('@/') ||
      raw.startsWith('http') ||
      raw.includes('*') ||
      raw.includes('<') ||
      raw.includes('{') ||
      raw.includes('..') ||
      raw.includes('#')
    ) {
      continue
    }
    if (!raw.includes('/') || !CHECKED_FILE_EXT.test(raw)) continue
    const normalized = posix.normalize(raw)
    if (GENERATED_OR_RUNTIME_PREFIXES.some((prefix) => normalized.startsWith(prefix))) continue
    const exists = bases.some((base) => existsSync(resolve(rootDir, base, normalized)))
    if (!exists) {
      issues.push(`${docRelPath}: missing referenced file (${raw})`)
    }
  }

  return issues
}

describe('feature quality contract', () => {
  test('keeps root agent guidance small, high-signal, and layered', () => {
    const agents = readFileSync('AGENTS.md', 'utf8')

    // Codex has a 32 KiB default budget for the complete instruction chain.
    // Keep the root well below that limit so nested guidance has room to load.
    expect(Buffer.byteLength(agents)).toBeLessThan(16 * 1024)
    expect(agents).toContain('## Start Here')
    expect(agents).toContain('## Repository Map')
    expect(agents).toContain('## Verification')
    expect(agents).toContain('## User-State Safety')
    expect(agents).toContain('## Handoff')
    expect(agents).toContain('read the nested `AGENTS.md` in that directory')
    expect(agents).toContain('Tool access is capability, not authorization.')
    expect(agents).toContain('same-area regression test')
    expect(agents).toContain('`bun run check:impact`')
    expect(agents).toContain('`bun run verify`')
    expect(agents).toContain('Required PR checks must be deterministic')
    expect(agents).toContain('finding credentials on the machine is not authorization')
    expect(agents).toContain('`bun run check:persistence-upgrade`')
    expect(agents).toContain('`~/.claude/settings.json` as user-owned shared state')
    expect(agents).toContain('commands actually run and their observed results')
  })

  test('keeps specialized agent guidance next to the affected code', () => {
    const policy = readFileSync('.github/AGENTS.md', 'utf8')
    const runtime = readFileSync('src/AGENTS.md', 'utf8')
    const desktop = readFileSync('desktop/AGENTS.md', 'utf8')
    const adapters = readFileSync('adapters/AGENTS.md', 'utf8')
    const docs = readFileSync('docs/AGENTS.md', 'utf8')

    expect(policy).toContain('`scripts/pr/change-policy.ts` is the source of truth')
    expect(policy).toContain('`pull_request_target`')
    expect(policy).toContain('`pr-quality-gate`')
    expect(runtime).toContain('`bun run check:server`')
    expect(runtime).toContain('temporary `HOME`/`CLAUDE_CONFIG_DIR`')
    expect(runtime).toContain('`bun run check:provider-contract`')
    expect(desktop).toContain('`bun run check:desktop`')
    expect(desktop).toContain('`bun run check:chat-contract`')
    expect(adapters).toContain('`bun run check:adapters`')
    expect(docs).toContain('`bun run check:docs`')
  })

  test('keeps PR authors accountable for tests, coverage, E2E, and risk', () => {
    const template = readFileSync('.github/pull_request_template.md', 'utf8')

    expect(template).toContain('## Feature Quality Contract')
    expect(template).toContain('Changed surface:')
    expect(template).toContain('Tests added or updated:')
    expect(template).toContain('Coverage evidence:')
    expect(template).toContain('changed-line coverage')
    expect(template).toContain('E2E / live-model evidence:')
    expect(template).toContain('Known risk / rollback:')
    expect(template).toContain('I added or updated same-area tests')
  })

  test('keeps quality policy and cross-process boundaries maintainer-owned', () => {
    const codeowners = readFileSync('.github/CODEOWNERS', 'utf8')

    expect(codeowners).toContain('/.github/workflows/ @NanmiCoder')
    expect(codeowners).toContain('/AGENTS.md @NanmiCoder')
    expect(codeowners).toContain('**/AGENTS.md @NanmiCoder')
    expect(codeowners).toContain('/CONTRIBUTING.md @NanmiCoder')
    expect(codeowners).toContain('/scripts/pr/ @NanmiCoder')
    expect(codeowners).toContain('/scripts/quality-gate/ @NanmiCoder')
    expect(codeowners).toContain('/desktop/src/api/websocket* @NanmiCoder')
    expect(codeowners).toContain('/desktop/src/lib/persistenceMigrations* @NanmiCoder')
    expect(codeowners).toContain('/src/server/services/conversationService* @NanmiCoder')
    expect(codeowners).toContain('/src/server/proxy/ @NanmiCoder')
    expect(codeowners).toContain('/src/server/ws/ @NanmiCoder')
    expect(codeowners).toContain('/src/services/openaiAuth/ @NanmiCoder')
    expect(codeowners).toContain('/src/utils/model/ @NanmiCoder')
  })

  test('keeps the one-command verification entrypoint documented', () => {
    const packageJson = JSON.parse(readFileSync('package.json', 'utf8')) as {
      scripts?: Record<string, string>
    }
    const prePushHook = readFileSync('scripts/git-hooks/pre-push', 'utf8')
    const contributing = readFileSync('docs/internals/contributing.md', 'utf8')
    const englishContributing = readFileSync('docs/en/internals/contributing.md', 'utf8')
    const rootContributing = readFileSync('CONTRIBUTING.md', 'utf8')

    expect(packageJson.scripts?.verify).toBe('bun run quality:pr')
    expect(packageJson.scripts?.['quality:verify']).toBe('bun run quality:pr')
    expect(packageJson.scripts?.['quality:push']).toBe('bun run quality:gate --mode pr --skip coverage')
    expect(packageJson.scripts?.['check:persistence-upgrade']).toBe('bun run scripts/quality-gate/persistence-upgrade.ts')
    expect(packageJson.scripts?.['check:provider-contract']).toBe('bun run scripts/pr/run-provider-contract-tests.ts')
    expect(packageJson.scripts?.['check:chat-contract']).toBe('bun run scripts/pr/run-chat-contract-tests.ts')
    expect(packageJson.scripts?.['check:policy']).toContain('bun test ./scripts/')
    expect(packageJson.scripts?.['check:native']).toContain('electron:package:dir')
    expect(packageJson.scripts?.['check:native']).toContain('test:package-smoke:current')
    expect(packageJson.scripts?.['test:package-smoke:current']).toBe('bun run scripts/quality-gate/package-smoke/current.ts')
    expect(prePushHook).toContain('non-blocking')
    expect(prePushHook).not.toContain('\nbun run quality:push\n')
    expect(prePushHook).not.toContain('quality:gate')
    expect(prePushHook).not.toContain('quality:smoke')
    expect(contributing).toContain('bun run verify')
    expect(contributing).toContain('bun run quality:push')
    expect(contributing).toContain('push 不再自动运行本地质量门禁')
    expect(contributing).toContain('AI Coding Agent 修复循环')
    expect(englishContributing).toContain('bun run verify')
    expect(englishContributing).toContain('bun run quality:push')
    expect(englishContributing).toContain('push no longer runs a local quality gate')
    expect(englishContributing).toContain('AI Coding Agent Fix Loop')
    expect(rootContributing).toContain('bun run verify')
    expect(rootContributing).toContain('bun run quality:push')
    expect(rootContributing).toContain('不再自动运行本地质量门禁')
  })

  test('keeps desktop native CI aligned with Electron packaging', () => {
    const packageJson = JSON.parse(readFileSync('package.json', 'utf8'))
    const prQuality = readFileSync('.github/workflows/pr-quality.yml', 'utf8')
    const buildSidecars = readFileSync('desktop/scripts/build-sidecars.ts', 'utf8')

    expect(prQuality).toContain('run: bun run check:native')
    expect(prQuality).toContain('cargo +stable fetch --locked --manifest-path native/agent-desktop/Cargo.toml')
    expect(packageJson.scripts?.['check:native']).toContain('check:agent-desktop')
    expect(prQuality).not.toContain('cargo tauri')
    expect(prQuality).not.toContain('swatinem/rust-cache')
    expect(prQuality).not.toContain('libwebkit2gtk')
    expect(prQuality).not.toContain('libayatana-appindicator')
    expect(buildSidecars).not.toContain("Bun.spawn(['rustc'")
    expect(buildSidecars).toContain("process.platform")
    expect(buildSidecars).toContain("process.arch")
  })

  test('keeps stateful server tests deterministic', () => {
    const serverRunner = readFileSync('scripts/pr/run-server-tests.ts', 'utf8')
    const providerRunner = readFileSync('scripts/pr/run-provider-contract-tests.ts', 'utf8')
    const chatRunner = readFileSync('scripts/pr/run-chat-contract-tests.ts', 'utf8')
    const testEnvironment = readFileSync('scripts/pr/test-environment.ts', 'utf8')
    const coverageRunner = readFileSync('scripts/quality-gate/coverage.ts', 'utf8')

    expect(serverRunner).toContain("'--max-concurrency=1'")
    expect(serverRunner).toContain("'--timeout=20000'")
    expect(serverRunner).toContain('TEST_PROCESS_CONCURRENCY = 4')
    expect(serverRunner).toContain('TEST_FILE_PATTERN')
    expect(serverRunner).toContain("'--no-env-file'")
    expect(serverRunner).toContain('createSandboxedTestEnvironment')
    expect(serverRunner).toContain('rootBunTestFilter(file)')
    expect(serverRunner).toContain('evidenceComplete')
    expect(serverRunner).toContain('reportedFiles === 1')
    expect(serverRunner).toContain('passedTests + failedTests > 0')
    expect(testEnvironment).toContain('CLAUDE_CONFIG_DIR:')
    expect(testEnvironment).toContain("BUN_OPTIONS: '--no-env-file'")
    expect(coverageRunner).toContain('TEST_FILE_PATTERN')
    expect(coverageRunner).toContain("'--no-env-file'")
    expect(coverageRunner).toContain('createSandboxedTestEnvironment')
    expect(coverageRunner).toContain('serverFiles.map(rootBunTestFilter)')
    expect(coverageRunner).toContain("correctness is enforced by check:server's per-file sandboxed test processes")
    expect(coverageRunner).toContain('rootCoverageAvailable')
    expect(coverageRunner).toContain('rootTestDiscoveryComplete')
    expect(coverageRunner).toContain("id: 'root-runtime'")
    for (const contractRunner of [providerRunner, chatRunner]) {
      expect(contractRunner).toContain("'--no-env-file'")
      expect(contractRunner).toContain('createSandboxedTestEnvironment')
      expect(contractRunner).toContain('rootBunTestFilter')
    }
  })

  test('keeps quality gate lanes that boot the real server out of the developer config', () => {
    // Baseline, desktop smoke, and provider smoke all spawn src/server/index.ts.
    // That server resolves transcripts, session index, diagnostics, and settings
    // from CLAUDE_CONFIG_DIR, so inheriting the parent environment makes a QA run
    // read and write the developer's real ~/.claude. Desktop smoke additionally
    // switched the global permission mode to bypassPermissions.
    const laneSources = {
      'scripts/quality-gate/baseline/execute.ts': readFileSync('scripts/quality-gate/baseline/execute.ts', 'utf8'),
      'scripts/quality-gate/desktop-smoke/execute.ts': readFileSync('scripts/quality-gate/desktop-smoke/execute.ts', 'utf8'),
      'scripts/quality-gate/provider-smoke/execute.ts': readFileSync('scripts/quality-gate/provider-smoke/execute.ts', 'utf8'),
    }

    for (const [path, source] of Object.entries(laneSources)) {
      const serverSpawns = source.split('\n').filter((line) => line.includes("'src/server/index.ts'"))
      expect(serverSpawns.length, `${path} should still spawn the real server`).toBeGreaterThan(0)
      expect(source, `${path} must sandbox the server it spawns`).toContain('createQualityGateSandbox')
      expect(source, `${path} must pass the sandbox environment to the server`).toContain('...sandbox.env')
      expect(source, `${path} must not inherit the developer environment`).not.toContain('...process.env,\n      SERVER_PORT')
      expect(source, `${path} must release the sandbox`).toContain('sandbox.cleanup()')
      expect(
        source.includes('applyUserStateGuard') || source.includes('detectUserStateMutations'),
        `${path} must fail the lane when user state was written`,
      ).toBe(true)
    }

    const sandbox = readFileSync('scripts/quality-gate/sandbox.ts', 'utf8')
    expect(sandbox).toContain('createSandboxedTestEnvironment')
    expect(sandbox).toContain('GUARDED_USER_STATE_PATHS')
    expect(sandbox).toContain("'settings.json'")
    expect(sandbox).toContain("'cc-haha/providers.json'")
  })

  test('keeps general AI coding tools pointed at the same quality bar', () => {
    const instructions = readFileSync('.github/copilot-instructions.md', 'utf8')

    expect(instructions).toContain('Follow the root `AGENTS.md` and the nearest nested `AGENTS.md`')
    expect(instructions).toContain('Add same-area tests with the production change')
    expect(instructions).toContain('Preserve or improve the coverage ratchet')
    expect(instructions).toContain('changed-line coverage threshold')
    expect(instructions).toContain('E2E or desktop UI smoke')
    expect(instructions).toContain('Ad-hoc browser automation')
    expect(instructions).toContain('Provider/auth/runtime-env/model-window/proxy changes require offline `bun run check:provider-contract`')
    expect(instructions).toContain('Live smoke is trusted-maintainer evidence only and requires explicit authorization')
    expect(instructions).toContain('include changed files, tests added, commands actually run with pass/fail counts')
  })

  test('keeps links, scripts, and file paths valid across all self-authored agent instructions', () => {
    const rootDir = process.cwd()
    const docs = discoverSelfAuthoredAgentDocs(rootDir)

    expect(docs).toContain('AGENTS.md')
    expect(docs).toContain('site/AGENTS.md')
    expect(docs).toContain('mobile/AGENTS.md')
    expect(docs).toContain('desktop/src/components/AGENTS.md')
    expect(docs).toContain('.github/copilot-instructions.md')
    expect(docs).toContain('.agents/workflows/issue-router.md')
    expect(docs).toContain('.agents/skills/release-announcement/SKILL.md')
    expect(docs).not.toContain('native/agent-desktop/AGENTS.md')

    const stale = docs.flatMap((doc) =>
      findStaleAgentDocReferences(doc, readFileSync(resolve(rootDir, doc), 'utf8'), rootDir),
    )
    expect(stale).toEqual([])
  })

  test('detects broken links, unknown scripts, and missing file paths in agent instructions', () => {
    const rootDir = process.cwd()
    const brokenSample = [
      'See [missing guide](docs/does-not-exist.md) before editing.',
      'Run `bun run check:nonexistent-lane` or `cd desktop && bun run missing-desktop-script`.',
      'Inspect `scripts/pr/missing-policy-file.ts` for routing.',
      'Keep runtime outputs under `artifacts/tmp/example.json` and valid `scripts/pr/change-policy.ts`.',
    ].join('\n')

    const findings = findStaleAgentDocReferences('AGENTS.md', brokenSample, rootDir)

    expect(findings).toEqual([
      'AGENTS.md: broken markdown link (docs/does-not-exist.md)',
      'AGENTS.md: unknown script "bun run check:nonexistent-lane"',
      'AGENTS.md: unknown script "bun run missing-desktop-script" in desktop/package.json',
      'AGENTS.md: missing referenced file (scripts/pr/missing-policy-file.ts)',
    ])
  })
})
