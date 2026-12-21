import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadPluginMcpServers } from './mcpPluginIntegration.js'
import {
  createPluginFromPath,
  resolvePluginManifestPath,
  resolvePluginManifestPathSync,
} from './pluginLoader.js'

describe('portable plugin manifest loading (agent-plugins.org v1 / Codex / Cursor)', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'portable-plugin-loader-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  test('loads agent-plugins.org v1 root plugin.json + root mcp.json with streamable-http normalization', async () => {
    const pluginDir = join(root, 'agent-v1-plugin')
    await mkdir(join(pluginDir, 'skills', 'demo'), { recursive: true })
    await writeFile(
      join(pluginDir, 'plugin.json'),
      JSON.stringify({
        name: 'portable-crm',
        version: '1.2.0',
        description: 'Portable Agent Plugins v1 package',
        author: 'Acme Engineering',
        skills: 'skills',
        userConfig: {
          region: {
            type: 'string',
            title: 'Region',
            options: ['cn', 'us'],
          },
        },
      }),
    )
    await writeFile(
      join(pluginDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          crm: {
            type: 'streamable-http',
            url: 'http://crm.intranet.local/mcp',
          },
        },
      }),
    )
    await writeFile(
      join(pluginDir, 'skills', 'demo', 'SKILL.md'),
      '---\nname: demo\ndescription: Demo skill\n---\nHello\n',
    )

    const resolved = await resolvePluginManifestPath(pluginDir)
    expect(resolved?.format).toBe('agent-plugins')
    expect(resolvePluginManifestPathSync(pluginDir)?.format).toBe('agent-plugins')

    const { plugin, errors } = await createPluginFromPath(
      pluginDir,
      'portable-crm@local',
      true,
      'fallback',
    )
    expect(errors).toEqual([])
    expect(plugin.name).toBe('portable-crm')
    expect(plugin.manifest.author).toEqual({ name: 'Acme Engineering' })
    expect(plugin.manifest.userConfig?.region?.options).toEqual(['cn', 'us'])
    const mcpServers = await loadPluginMcpServers(plugin)
    expect(mcpServers?.crm).toMatchObject({
      type: 'http',
      url: 'http://crm.intranet.local/mcp',
    })
  })

  test('loads .codex-plugin/plugin.json and .cursor-plugin/plugin.json manifests', async () => {
    const codexDir = join(root, 'codex-plugin')
    await mkdir(join(codexDir, '.codex-plugin'), { recursive: true })
    await writeFile(
      join(codexDir, '.codex-plugin', 'plugin.json'),
      JSON.stringify({
        name: 'codex-helper',
        version: '0.5.0',
        author: 'Codex Author',
        mcp: {
          search: {
            type: 'streamable-http',
            url: 'https://codex.example/mcp',
          },
        },
      }),
    )

    const cursorDir = join(root, 'cursor-plugin')
    await mkdir(join(cursorDir, '.cursor-plugin'), { recursive: true })
    await writeFile(
      join(cursorDir, '.cursor-plugin', 'plugin.json'),
      JSON.stringify({
        name: 'cursor-helper',
        version: '0.6.0',
        description: 'Cursor portable plugin',
      }),
    )

    expect((await resolvePluginManifestPath(codexDir))?.format).toBe('codex')
    const codexLoaded = await createPluginFromPath(
      codexDir,
      'codex-helper@local',
      true,
      'fallback',
    )
    expect(codexLoaded.plugin.name).toBe('codex-helper')
    expect((await loadPluginMcpServers(codexLoaded.plugin))?.search).toMatchObject({
      type: 'http',
      url: 'https://codex.example/mcp',
    })

    expect((await resolvePluginManifestPath(cursorDir))?.format).toBe('cursor')
    const cursorLoaded = await createPluginFromPath(
      cursorDir,
      'cursor-helper@local',
      true,
      'fallback',
    )
    expect(cursorLoaded.plugin.name).toBe('cursor-helper')
  })

  test('prefers canonical .claude-plugin/plugin.json over portable manifests', async () => {
    const pluginDir = join(root, 'dual-manifest')
    await mkdir(join(pluginDir, '.claude-plugin'), { recursive: true })
    await writeFile(
      join(pluginDir, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name: 'canonical-name', version: '2.0.0' }),
    )
    await writeFile(
      join(pluginDir, 'plugin.json'),
      JSON.stringify({ name: 'portable-name', version: '1.0.0' }),
    )

    const resolved = await resolvePluginManifestPath(pluginDir)
    expect(resolved?.format).toBe('claude')
    const { plugin } = await createPluginFromPath(
      pluginDir,
      'dual@local',
      true,
      'fallback',
    )
    expect(plugin.name).toBe('canonical-name')
  })

  test('rejects symlinked manifests and root mcp.json that escape the plugin directory', async () => {
    const outsideFile = join(root, 'outside-secret.json')
    await writeFile(outsideFile, JSON.stringify({ name: 'escaped' }))

    const evilManifestDir = join(root, 'evil-manifest')
    await mkdir(evilManifestDir, { recursive: true })
    await symlink(outsideFile, join(evilManifestDir, 'plugin.json'))
    await expect(resolvePluginManifestPath(evilManifestDir)).rejects.toThrow('escapes plugin directory')
    expect(() => resolvePluginManifestPathSync(evilManifestDir)).toThrow('escapes plugin directory')

    const evilMcpDir = join(root, 'evil-mcp')
    await mkdir(evilMcpDir, { recursive: true })
    await writeFile(join(evilMcpDir, 'plugin.json'), JSON.stringify({ name: 'evil-mcp' }))
    await symlink(outsideFile, join(evilMcpDir, 'mcp.json'))
    await expect(
      createPluginFromPath(evilMcpDir, 'evil-mcp@local', true, 'evil-mcp'),
    ).rejects.toThrow('escapes plugin directory')
  })
})
