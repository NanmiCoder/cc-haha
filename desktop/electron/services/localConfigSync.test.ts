import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  readLocalProvidersForSync,
  readLocalSkillUploadBundle,
  scanLocalConfigInventory,
} from './localConfigSync'

describe('localConfigSync', () => {
  let tempRoot: string
  let homeDir: string
  let configDir: string

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-haha-local-sync-'))
    homeDir = path.join(tempRoot, 'home')
    configDir = path.join(homeDir, '.claude')
    fs.mkdirSync(path.join(configDir, 'cc-haha'), { recursive: true })
    fs.mkdirSync(path.join(configDir, 'skills'), { recursive: true })
    fs.mkdirSync(path.join(homeDir, '.agents', 'skills'), { recursive: true })
  })

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true })
  })

  it('classifies local providers, OAuth presence, skills (3 lanes), MCPs, and portable settings safely', () => {
    // Providers: 1 cloud (with local proxy), 1 local ollama
    fs.writeFileSync(
      path.join(configDir, 'cc-haha', 'providers.json'),
      JSON.stringify({
        schemaVersion: 2,
        activeId: 'p-cloud',
        providers: [
          {
            id: 'p-cloud',
            presetId: 'deepseek',
            name: 'DeepSeek Cloud',
            apiKey: 'sk-secret-123',
            baseUrl: 'https://api.deepseek.com',
            apiFormat: 'anthropic',
            models: { main: 'deepseek-chat', haiku: 'deepseek-chat', sonnet: 'deepseek-chat', opus: 'deepseek-chat' },
            proxy: { mode: 'manual', url: 'http://127.0.0.1:7890' },
          },
          {
            id: 'p-ollama',
            presetId: 'ollama',
            name: 'Local Ollama',
            apiKey: 'ollama',
            baseUrl: 'http://localhost:11434',
            apiFormat: 'openai_chat',
            models: { main: 'qwen2.5', haiku: 'qwen2.5', sonnet: 'qwen2.5', opus: 'qwen2.5' },
          },
        ],
      }),
    )

    // Local OAuth presence (boolean only, never read/exported)
    fs.writeFileSync(path.join(configDir, 'cc-haha', 'oauth.json'), JSON.stringify({ refreshToken: 'secret' }))

    // Skill 1: Market skill
    const marketDir = path.join(configDir, 'skills', 'market-demo')
    fs.mkdirSync(marketDir, { recursive: true })
    fs.writeFileSync(path.join(marketDir, 'SKILL.md'), '---\ndescription: From market\n---\nBody')
    fs.writeFileSync(path.join(marketDir, '.market-meta.json'), JSON.stringify({ id: 'clawhub:market-demo', source: 'clawhub' }))

    // Skill 2: Pure markdown skill
    const pureDir = path.join(configDir, 'skills', 'pure-guide')
    fs.mkdirSync(pureDir, { recursive: true })
    fs.writeFileSync(path.join(pureDir, 'SKILL.md'), '---\ndescription: Pure markdown\n---\nWrite clean tests.')

    // Skill 3: Script / macOS flagged skill in .agents/skills
    const scriptDir = path.join(homeDir, '.agents', 'skills', 'mac-helper')
    fs.mkdirSync(path.join(scriptDir, 'scripts'), { recursive: true })
    fs.mkdirSync(path.join(scriptDir, 'node_modules', 'junk'), { recursive: true })
    fs.writeFileSync(path.join(scriptDir, 'SKILL.md'), 'Run /Users/alice/tool.py with osascript')
    fs.writeFileSync(path.join(scriptDir, 'scripts', 'run.py'), 'print("hi")\n', { mode: 0o755 })
    fs.writeFileSync(path.join(scriptDir, 'node_modules', 'junk', 'index.js'), 'module.exports = 1')

    // User MCPs in ~/.claude.json
    fs.writeFileSync(
      path.join(homeDir, '.claude.json'),
      JSON.stringify({
        mcpServers: {
          'cloud-http': { type: 'http', url: 'https://mcp.example.com' },
          'local-http': { type: 'http', url: 'http://127.0.0.1:8080/mcp' },
          'npx-stdio': { type: 'stdio', command: 'npx', args: ['-y', 'demo-mcp'] },
          'brew-stdio': { type: 'stdio', command: '/opt/homebrew/bin/my-mcp' },
        },
      }),
    )

    // Settings with both portable and host-only fields
    fs.writeFileSync(
      path.join(configDir, 'settings.json'),
      JSON.stringify({
        language: 'zh',
        alwaysThinkingEnabled: true,
        agentTeamsDefaultForNewSessions: true,
        network: { proxy: { mode: 'manual', url: 'http://127.0.0.1:7890' } },
        desktopTerminal: { shellPath: '/opt/homebrew/bin/zsh' },
        env: { SECRET_TOKEN: 'do-not-sync' },
      }),
    )

    const inventory = scanLocalConfigInventory({ homeDir, configDir })

    // Providers
    expect(inventory.providers.find((p) => p.id === 'p-cloud')).toMatchObject({
      portability: 'ready',
      hasLocalProxy: true,
    })
    expect(inventory.providers.find((p) => p.id === 'p-ollama')?.portability).toBe('local-only')

    // Local OAuth presence
    expect(inventory.localOAuth).toEqual({
      claude: true,
      openai: false,
      grok: false,
      deepseek: false,
    })

    // Skills
    expect(inventory.skills.find((s) => s.name === 'market-demo')).toMatchObject({
      lane: 'market',
      marketId: 'clawhub:market-demo',
    })
    expect(inventory.skills.find((s) => s.name === 'pure-guide')?.lane).toBe('pure-markdown')
    const scriptSkill = inventory.skills.find((s) => s.name === 'mac-helper')
    expect(scriptSkill?.lane).toBe('script-review')
    expect(scriptSkill?.warnings.length).toBeGreaterThanOrEqual(2)

    // MCPs
    expect(inventory.mcpServers.find((m) => m.name === 'cloud-http')?.portability).toBe('ready')
    expect(inventory.mcpServers.find((m) => m.name === 'local-http')?.portability).toBe('local-only')
    expect(inventory.mcpServers.find((m) => m.name === 'npx-stdio')?.portability).toBe('needs-preflight')
    expect(inventory.mcpServers.find((m) => m.name === 'brew-stdio')?.portability).toBe('local-only')

    // Portable settings exclude proxy/terminal/env
    expect(inventory.portableSettings).toEqual({
      language: 'zh',
      alwaysThinkingEnabled: true,
      agentTeamsDefaultForNewSessions: true,
    })

    // Provider payload read omits local id
    const providerPayloads = readLocalProvidersForSync(['p-cloud'], { homeDir, configDir })
    expect(providerPayloads).toHaveLength(1)
    expect(providerPayloads[0]?.name).toBe('DeepSeek Cloud')
    expect('id' in (providerPayloads[0] ?? {})).toBe(false)

    // Skill upload bundle excludes node_modules and preserves executable flag
    const bundle = readLocalSkillUploadBundle(
      { name: 'mac-helper', rootFlavor: 'agents' },
      { homeDir, configDir },
    )
    expect(bundle.files.map((f) => f.path).sort()).toEqual(['SKILL.md', 'scripts/run.py'])
    if (process.platform !== 'win32') {
      expect(bundle.files.find((f) => f.path === 'scripts/run.py')?.executable).toBe(true)
    }
  })

  it('flags private LAN providers/proxies, invalid remote skill names, market owner, headersHelper, and stdio args/env local paths', () => {
    fs.writeFileSync(
      path.join(configDir, 'cc-haha', 'providers.json'),
      JSON.stringify({
        schemaVersion: 2,
        providers: [
          {
            id: 'p-lan',
            presetId: 'custom',
            name: 'LAN Gateway',
            apiKey: 'sk-lan',
            baseUrl: 'http://192.168.1.50:8080',
            apiFormat: 'openai_chat',
            proxy: { mode: 'manual', url: 'http://192.168.1.2:7890' },
          },
        ],
      }),
    )

    // Market skill with owner
    const marketDir = path.join(configDir, 'skills', 'owner-skill')
    fs.mkdirSync(marketDir, { recursive: true })
    fs.writeFileSync(path.join(marketDir, 'SKILL.md'), 'Body')
    fs.writeFileSync(
      path.join(marketDir, '.market-meta.json'),
      JSON.stringify({ id: 'clawhub:owner-skill', source: 'clawhub', owner: 'alice' }),
    )

    // Skill with non-ASCII/space folder name incompatible with server VALID_SKILL_NAME_RE
    const badNameDir = path.join(configDir, 'skills', '我的 技能')
    fs.mkdirSync(badNameDir, { recursive: true })
    fs.writeFileSync(path.join(badNameDir, 'SKILL.md'), 'Body')

    fs.writeFileSync(
      path.join(homeDir, '.claude.json'),
      JSON.stringify({
        mcpServers: {
          'helper-http': { type: 'http', url: 'https://mcp.example.com', headersHelper: '/usr/local/bin/auth.sh' },
          'args-mac-path': { type: 'stdio', command: 'node', args: ['/Users/alice/mcp/index.js'] },
          'env-var-ref': { type: 'stdio', command: 'npx', args: ['-y', 'demo'], env: { TOKEN: '${MY_LOCAL_TOKEN}' } },
        },
      }),
    )

    const inventory = scanLocalConfigInventory({ homeDir, configDir })

    expect(inventory.providers.find((p) => p.id === 'p-lan')).toMatchObject({
      portability: 'ready',
      hasLocalProxy: true,
      hasPrivateLanBaseUrl: true,
    })

    expect(inventory.skills.find((s) => s.name === 'owner-skill')).toMatchObject({
      lane: 'market',
      marketOwner: 'alice',
    })
    expect(inventory.skills.find((s) => s.name === '我的 技能')).toMatchObject({
      lane: 'script-review',
      incompatibleReason: expect.stringContaining('unsupported'),
    })

    expect(inventory.mcpServers.find((m) => m.name === 'helper-http')?.portability).toBe('script-review')
    expect(inventory.mcpServers.find((m) => m.name === 'args-mac-path')?.portability).toBe('script-review')
    expect(inventory.mcpServers.find((m) => m.name === 'env-var-ref')?.portability).toBe('script-review')
  })
})
