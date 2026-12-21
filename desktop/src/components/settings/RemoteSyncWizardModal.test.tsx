import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { remoteSyncApi } from '@/api/remoteSync'
import { browserHost } from '@/lib/desktopHost/browserHost'
import type { DesktopHost, LocalConfigSyncInventory } from '@/lib/desktopHost/types'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { RemoteSyncWizardModal } from './RemoteSyncWizardModal'

describe('RemoteSyncWizardModal', () => {
  const originalDesktopHost = window.desktopHost

  const mockInventory: LocalConfigSyncInventory = {
    providers: [
      {
        id: 'prov-1',
        name: 'DeepSeek API',
        presetId: 'deepseek',
        baseUrl: 'https://api.deepseek.com',
        apiFormat: 'anthropic',
        hasLocalProxy: true,
        portability: 'ready',
      },
    ],
    localOAuth: {
      claude: true,
      openai: false,
      grok: false,
      deepseek: false,
    },
    skills: [
      {
        name: 'code-review',
        description: 'Pure markdown skill',
        rootFlavor: 'claude',
        lane: 'pure-markdown',
        fileCount: 1,
        warnings: [],
      },
      {
        name: 'market-skill',
        description: 'Installed from marketplace',
        rootFlavor: 'claude',
        lane: 'market',
        marketId: 'market-skill-id',
        fileCount: 2,
        warnings: [],
      },
      {
        name: 'local-mac-tool',
        description: 'Calls osascript',
        rootFlavor: 'agents',
        lane: 'script-review',
        fileCount: 1,
        warnings: ['References macOS-only command osascript'],
      },
    ],
    mcpServers: [
      {
        name: 'github-mcp',
        transport: 'http',
        portability: 'ready',
        config: { type: 'http', url: 'https://mcp.example.com' },
      },
    ],
    portableSettings: {
      language: 'zh',
      effortLevel: 'high',
    },
  }

  beforeEach(() => {
    window.localStorage.setItem('cc-haha-locale', 'en')
    const scanMock = vi.fn().mockResolvedValue(mockInventory)
    const readProvidersMock = vi.fn().mockResolvedValue([
      {
        id: 'prov-1',
        name: 'DeepSeek API',
        presetId: 'deepseek',
        apiKey: 'sk-test-1234',
        baseUrl: 'https://api.deepseek.com',
      },
    ])
    const readSkillBundleMock = vi.fn().mockResolvedValue({
      name: 'code-review',
      files: [{ path: 'SKILL.md', contentBase64: btoa('# Review') }],
      totalBytes: 8,
    })
    const mockHost: DesktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
      localSync: {
        scan: scanMock,
        readProviders: readProvidersMock,
        readSkillBundle: readSkillBundleMock,
        startOAuthRelay: vi.fn(),
        waitOAuthRelay: vi.fn(),
        cancelOAuthRelay: vi.fn(),
      },
    }
    window.desktopHost = mockHost
    useServerConnectionStore.setState({
      activeMode: 'remote',
      hostInfo: { hostname: 'ubuntu-prod', platform: 'linux', arch: 'x64' },
      insecurePublicHttp: false,
    })

    vi.spyOn(remoteSyncApi, 'preflightMcp').mockResolvedValue({
      results: [{ name: 'github-mcp', ok: true, statusDetail: 'HTTP endpoint ready' }],
    })
    vi.spyOn(remoteSyncApi, 'importProviders').mockResolvedValue({
      imported: [{ id: 'p-remote-1', name: 'DeepSeek API' }],
      skipped: [],
      activeProviderId: 'p-remote-1',
    })
    vi.spyOn(remoteSyncApi, 'installMarketSkill').mockResolvedValue({ ok: true })
    vi.spyOn(remoteSyncApi, 'uploadSkill').mockResolvedValue({
      ok: true,
      status: 'uploaded',
      name: 'code-review',
    })
    vi.spyOn(remoteSyncApi, 'createMcpServer').mockResolvedValue({ server: {} })
    vi.spyOn(remoteSyncApi, 'updatePortableSettings').mockResolvedValue({})
  })

  afterEach(() => {
    cleanup()
    if (typeof originalDesktopHost === 'undefined') {
      Reflect.deleteProperty(window, 'desktopHost')
    } else {
      window.desktopHost = originalDesktopHost
    }
    vi.restoreAllMocks()
  })

  it('scans local inventory, preflights MCP, warns about local OAuth accounts, and syncs selected items', async () => {
    const onCompleted = vi.fn()
    const onOpenProviders = vi.fn()

    render(
      <RemoteSyncWizardModal
        open
        onClose={() => {}}
        onOpenProvidersSettings={onOpenProviders}
        onCompleted={onCompleted}
      />,
    )

    expect(await screen.findByText('DeepSeek API')).toBeInTheDocument()
    expect(screen.getByText(/Local OAuth accounts \(Claude\)/i)).toBeInTheDocument()
    expect(screen.getByText('code-review')).toBeInTheDocument()
    expect(screen.getByText('market-skill')).toBeInTheDocument()
    expect(screen.getByText('github-mcp')).toBeInTheDocument()

    const syncButton = screen.getByRole('button', { name: /Sync Now/i })
    fireEvent.click(syncButton)

    await waitFor(() => {
      expect(remoteSyncApi.importProviders).toHaveBeenCalledWith(
        expect.objectContaining({
          activateFirst: true,
          stripLocalProxy: true,
        }),
      )
    })
    expect(remoteSyncApi.installMarketSkill).toHaveBeenCalledWith('market-skill-id')
    expect(remoteSyncApi.uploadSkill).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'code-review' }),
    )
    expect(remoteSyncApi.createMcpServer).toHaveBeenCalledWith(
      'github-mcp',
      { type: 'http', url: 'https://mcp.example.com' },
    )
    expect(remoteSyncApi.updatePortableSettings).toHaveBeenCalledWith({
      language: 'zh',
      effortLevel: 'high',
    })

    expect(await screen.findByText(/Sync completed/i)).toBeInTheDocument()
    expect(onCompleted).toHaveBeenCalledTimes(1)
  })

  it('passes marketOwner, disables invalid skill names, reports per-provider failures, and never marks unverified/script-review MCP as Ready', async () => {
    const customInventory: LocalConfigSyncInventory = {
      ...mockInventory,
      skills: [
        {
          name: 'claw-skill',
          description: 'ClawHub skill',
          rootFlavor: 'claude',
          lane: 'market',
          marketId: 'clawhub:claw-skill',
          marketOwner: 'alice',
          fileCount: 1,
          warnings: [],
        },
        {
          name: 'bad skill name',
          description: 'Invalid name',
          rootFlavor: 'claude',
          lane: 'script-review',
          incompatibleReason: 'Skill folder name uses unsupported characters',
          fileCount: 1,
          warnings: ['Skill folder name uses unsupported characters'],
        },
      ],
      mcpServers: [
        {
          name: 'helper-mcp',
          transport: 'http',
          portability: 'script-review',
          reason: 'Uses local headersHelper shell command',
          config: { type: 'http', url: 'https://mcp.example.com', headersHelper: 'get-token' },
        },
        {
          name: 'unverified-npx',
          transport: 'stdio',
          command: 'npx',
          portability: 'needs-preflight',
          config: { type: 'stdio', command: 'npx', args: ['-y', 'demo'] },
        },
      ],
    }

    vi.spyOn(window.desktopHost!.localSync!, 'scan').mockResolvedValueOnce(customInventory)
    vi.spyOn(remoteSyncApi, 'preflightMcp').mockRejectedValueOnce(new Error('network error'))
    vi.spyOn(remoteSyncApi, 'importProviders').mockResolvedValueOnce({
      imported: [{ id: 'p-1', name: 'DeepSeek API' }],
      skipped: [],
      failed: [{ name: 'Broken Provider', reason: 'baseUrl: Invalid url' }],
      activeProviderId: 'p-1',
    })

    render(<RemoteSyncWizardModal open onClose={() => {}} />)

    expect(await screen.findByText('claw-skill')).toBeInTheDocument()
    // Invalid skill checkbox is disabled
    expect(screen.getByLabelText('bad skill name')).toBeDisabled()
    // Neither script-review nor failed-preflight MCP should be auto-checked
    expect(screen.getByLabelText('helper-mcp')).not.toBeChecked()
    expect(screen.getByLabelText('unverified-npx')).not.toBeChecked()

    fireEvent.click(screen.getByRole('button', { name: /Sync Now/i }))

    await waitFor(() => {
      expect(remoteSyncApi.installMarketSkill).toHaveBeenCalledWith('clawhub:claw-skill', 'alice')
    })
    expect(await screen.findByText(/Provider Broken Provider: baseUrl: Invalid url/i)).toBeInTheDocument()
  })
})
