import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act, render, screen, fireEvent, within } from '@testing-library/react'
import { ThemeDiyStudio } from './ThemeDiyStudio'
import { ThemeDiyApp } from './ThemeDiyApp'
import { CustomThemeGallery } from './CustomThemeGallery'
import { ThemeHeroMascot, ThemeVisualBackdrop } from './ThemeVisualBackdrop'
import { ModelSelector } from '@/components/controls/ModelSelector'
import { PermissionModeSelector } from '@/components/controls/PermissionModeSelector'
import { paintCustomThemeOverlay } from '@/theme/customThemeRuntime'
import { themesApi } from '@/api/themes'
import { getDesktopHost } from '@/lib/desktopHost'
import { writeLastComposerEngine } from '@/lib/antigravityPreferences'
import { ANTIGRAVITY_ACP_PROVIDER_ID } from '@/constants/antigravityAcp'
import { useCustomThemeStore } from '@/stores/customThemeStore'
import { useChatStore } from '@/stores/chatStore'
import { useProviderStore } from '@/stores/providerStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useSessionRuntimeStore } from '@/stores/sessionRuntimeStore'
import { settingsApi } from '@/api/settings'
import * as desktopRuntime from '@/lib/desktopRuntime'

vi.mock('@/components/chat/MessageList', () => ({
  MessageList: ({ sessionId }: { sessionId?: string }) => (
    <div data-testid="mock-message-list" data-session-id={sessionId} />
  ),
}))

vi.mock('@/components/chat/ChatInput', () => ({
  ChatInput: ({ sessionId, compact }: { sessionId?: string; compact?: boolean }) => (
    <div data-testid="mock-chat-input" data-session-id={sessionId} data-compact={String(Boolean(compact))} />
  ),
}))

describe('ThemeDiyStudio', () => {
  beforeEach(() => {
    useCustomThemeStore.setState({
      diySessionId: 'side-theme-test-1',
      diySessionLoading: false,
      diySessionError: null,
      previewEnabled: true,
      canUndoPreview: true,
      preview: {
        name: 'Warm Paper',
        baseGround: 'light',
        tokens: { '--cc-bg': '#F6EFE2' },
        windowBackground: '#F6EFE2',
        swatch: {
          sidebar: '#EDE3D2',
          background: '#F6EFE2',
          surface: '#E3D5BF',
          border: '#D9CBB5',
          borderStrong: '#C4B297',
          text: '#2A2118',
          mutedText: '#6E5D4C',
          accent: '#9E4B23',
        },
        compiledTokens: { '--cc-bg': '#F6EFE2' },
        contrast: { passed: true, checkedPairs: 16, issues: [] },
        updatedAt: new Date().toISOString(),
      },
    })
    useChatStore.setState({ sessions: {} })
  })

  it('reuses MessageList and ChatInput with the isolated DIY session id and shows preview controls', () => {
    render(<ThemeDiyStudio visible />)

    expect(screen.getByTestId('mock-message-list').getAttribute('data-session-id')).toBe('side-theme-test-1')
    expect(screen.getByTestId('mock-chat-input').getAttribute('data-session-id')).toBe('side-theme-test-1')
    expect(screen.getByTestId('mock-chat-input').getAttribute('data-compact')).toBe('true')
    const previewBar = screen.getByTestId('theme-diy-preview-bar')
    expect(previewBar).toBeTruthy()
    expect(previewBar.textContent).toContain('Warm Paper')
  })

  it('toggles previewEnabled when clicking the preview toggle button and re-enables on a new AI draft', () => {
    render(<ThemeDiyStudio visible />)

    const toggleButton = screen.getByRole('button', { name: /Preview On|预览已开/i })
    fireEvent.click(toggleButton)
    expect(useCustomThemeStore.getState().previewEnabled).toBe(false)

    // A newer preview revision re-enables live preview automatically
    act(() => {
      useCustomThemeStore.setState({ revision: 2, loaded: true })
      useCustomThemeStore.getState().applySnapshot({
        themes: [],
        state: { schemaVersion: 1, activeCustomThemeId: null, lightCustomThemeId: null, darkCustomThemeId: null },
        canUndoPreview: true,
        revision: 3,
        preview: {
          name: 'Warm Paper v2',
          baseGround: 'light',
          tokens: { '--cc-bg': '#F9F3E8' },
          windowBackground: '#F9F3E8',
          swatch: {
            sidebar: '#EDE3D2',
            background: '#F9F3E8',
            surface: '#E3D5BF',
            border: '#D9CBB5',
            borderStrong: '#C4B297',
            text: '#2A2118',
            mutedText: '#6E5D4C',
            accent: '#3E6B4F',
          },
          compiledTokens: { '--cc-bg': '#F9F3E8' },
          contrast: { passed: true, checkedPairs: 16, issues: [] },
          updatedAt: '2026-11-29T15:00:00.000Z',
        },
      })
    })
    expect(useCustomThemeStore.getState().previewEnabled).toBe(true)

    // Stale lower revision is ignored
    act(() => {
      useCustomThemeStore.getState().applySnapshot({
        themes: [],
        state: { schemaVersion: 1, activeCustomThemeId: null, lightCustomThemeId: null, darkCustomThemeId: null },
        canUndoPreview: false,
        revision: 2,
        preview: null,
      })
    })
    expect(useCustomThemeStore.getState().revision).toBe(3)
    expect(useCustomThemeStore.getState().preview?.name).toBe('Warm Paper v2')
  })

  it('gives CustomThemeGallery cards an accessible name and rejects non-theme JSON on import', async () => {
    useCustomThemeStore.setState({
      themes: [{
        schemaVersion: 1,
        id: 'forest-paper',
        name: 'Forest Paper',
        baseGround: 'light',
        tokens: { '--cc-bg': '#FAF6EF' },
        windowBackground: '#FAF6EF',
        swatch: {
          sidebar: '#F2ECE1',
          background: '#FAF6EF',
          surface: '#EDE5D8',
          border: '#E2D8C8',
          borderStrong: '#D3C5B0',
          text: '#4A3B2E',
          mutedText: '#7D6753',
          accent: '#3E6B4F',
        },
        createdAt: '2026-11-29T00:00:00.000Z',
        updatedAt: '2026-11-29T00:00:00.000Z',
        compiledTokens: { '--cc-bg': '#FAF6EF' },
        contrast: { passed: true, checkedPairs: 16, issues: [] },
      }],
    })
    render(<CustomThemeGallery selectedThemeId={null} onSelect={() => {}} />)
    expect(screen.getByRole('button', { name: 'Forest Paper' })).toBeTruthy()

    await expect(useCustomThemeStore.getState().importThemeJson('{}')).rejects.toThrow()
    await expect(useCustomThemeStore.getState().importThemeJson(JSON.stringify({ name: 'pkg', version: '1.0.0' }))).rejects.toThrow()
  })

  it('uses spacious non-compact ChatInput in standalone window mode', () => {
    render(<ThemeDiyStudio standalone visible />)
    expect(screen.getByTestId('mock-chat-input').getAttribute('data-compact')).toBe('false')
  })

  it('opens the standalone Theme DIY window directly on openStudio and falls back to drawer if blocked', async () => {
    useCustomThemeStore.setState({ studioOpen: false, diySessionId: null, loaded: true })
    const openWindowSpy = vi.spyOn(getDesktopHost().window, 'openThemeDiyWindow').mockResolvedValueOnce(undefined)

    await useCustomThemeStore.getState().openStudio()
    expect(openWindowSpy).toHaveBeenCalledTimes(1)
    expect(useCustomThemeStore.getState().studioOpen).toBe(false)

    // Falls back to drawer when popup/window open fails
    openWindowSpy.mockRejectedValueOnce(new Error('Popup blocked'))
    const createSpy = vi.spyOn(themesApi, 'createDiySession').mockResolvedValueOnce({
      sessionId: 'side-theme-fallback-1',
      workDir: '/tmp',
      title: 'Theme DIY Studio',
      ephemeral: true,
      runtimeProviderId: null,
      runtimeModelId: 'claude-sonnet-4-6',
    })
    const connectSpy = vi.spyOn(useChatStore.getState(), 'connectToSession').mockImplementation(() => {})

    await useCustomThemeStore.getState().openStudio()
    expect(useCustomThemeStore.getState().studioOpen).toBe(true)
    expect(createSpy).toHaveBeenCalledTimes(1)

    openWindowSpy.mockRestore()
    createSpy.mockRestore()
    connectSpy.mockRestore()
  })

  it('preserves Antigravity ACP runtime selection for Theme DIY sessions when Antigravity is available and preferred', async () => {
    useCustomThemeStore.setState({ studioOpen: false, diySessionId: null, loaded: true })
    writeLastComposerEngine('antigravity')
    useProviderStore.setState({
      providers: [],
      activeId: null,
      antigravityEnabled: true,
      antigravity: {
        id: ANTIGRAVITY_ACP_PROVIDER_ID,
        kind: 'acp',
        status: 'ready',
        currentModelId: 'gemini-4-neon',
        currentEffortLevel: 'high',
        models: [
          {
            id: 'gemini-4-neon',
            name: 'Gemini 4 Neon',
            supportedReasoningEfforts: ['low', 'medium', 'high'],
            defaultReasoningEffort: 'high',
          },
        ],
      },
    })
    const createSpy = vi.spyOn(themesApi, 'createDiySession').mockResolvedValueOnce({
      sessionId: 'side-theme-agy-1',
      workDir: '/tmp',
      title: 'Theme DIY Studio',
      ephemeral: true,
      runtimeProviderId: ANTIGRAVITY_ACP_PROVIDER_ID,
      runtimeModelId: 'gemini-4-neon',
      effortLevel: 'high',
    })
    const connectSpy = vi.spyOn(useChatStore.getState(), 'connectToSession').mockImplementation(() => {})

    await useCustomThemeStore.getState().openStudio({ preferWindow: false })
    expect(createSpy).toHaveBeenCalledWith({
      permissionMode: 'bypassPermissions',
      runtimeProviderId: ANTIGRAVITY_ACP_PROVIDER_ID,
      runtimeModelId: 'gemini-4-neon',
      effortLevel: 'high',
    })
    expect(useSessionRuntimeStore.getState().selections['side-theme-agy-1']).toEqual({
      providerId: ANTIGRAVITY_ACP_PROVIDER_ID,
      modelId: 'gemini-4-neon',
      effortLevel: 'high',
    })

    writeLastComposerEngine('cc-haha')
    createSpy.mockRestore()
    connectSpy.mockRestore()
  })

  it('renders Claude Fable & Opus showcase in empty state and mounts wallpaper/mascot layers when active', () => {
    render(<ThemeDiyStudio visible />)
    const showcase = screen.getByTestId('theme-diy-mascot-showcase')
    expect(within(showcase).getByText(/Claude 大小姐|Lady Claude/)).toBeTruthy()
    expect(within(showcase).getByText(/Claude 妹妹|Claude Opus/)).toBeTruthy()

    act(() => {
      paintCustomThemeOverlay({
        id: 'lady-claude',
        baseGround: 'dark',
        windowBackground: '#1B1316',
        compiledTokens: { '--cc-bg': '#1B1316' },
        visuals: {
          wallpaper: { source: 'starlight-study', scope: 'both', opacity: 0.26 },
          mascot: { assetId: 'claude-fable', placement: 'both', opacity: 0.38, scale: 'md' },
        },
      }, { persistCache: false, notifyHost: false })
    })

    const { unmount } = render(
      <>
        <ThemeVisualBackdrop surface="canvas" />
        <ThemeHeroMascot />
      </>,
    )
    expect(screen.getByTestId('theme-wallpaper-ambient-canvas')).toBeTruthy()
    expect(screen.getByTestId('theme-mascot-corner')).toBeTruthy()
    expect(screen.getByTestId('theme-mascot-hero')).toBeTruthy()

    unmount()
    act(() => {
      paintCustomThemeOverlay(null, { persistCache: false, notifyHost: false })
    })
  })

  it('copies external agent authoring prompt and opens rename dialog when importing a skin pack', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })

    const inspectSpy = vi.spyOn(themesApi, 'inspectSkinPack').mockResolvedValueOnce({
      preview: {
        format: 'zip',
        name: 'External Agent Pack',
        description: 'Built by Codex CLI',
        baseGround: 'dark',
        windowBackground: '#18121B',
        swatch: {
          sidebar: '#120D15',
          background: '#18121B',
          surface: '#241C28',
          border: '#362A3C',
          borderStrong: '#52405B',
          text: '#F5ECF9',
          mutedText: '#B7A7C0',
          accent: '#D4A24C',
        },
        contrast: { passed: true, checkedPairs: 16, issues: [] },
        bundledAssets: [
          { slot: 'wallpaper', path: 'assets/bg.webp', mimeType: 'image/webp', sizeBytes: 42000 },
        ],
      },
    })
    const importSpy = vi.spyOn(themesApi, 'importSkinPack').mockResolvedValueOnce({
      format: 'zip',
      importedAssets: [{ slot: 'wallpaper', ref: 'asset:bg-1234', mimeType: 'image/webp', sizeBytes: 42000 }],
      theme: {
        schemaVersion: 1,
        id: 'my-custom-name',
        name: 'My Custom Name',
        baseGround: 'dark',
        tokens: { '--cc-bg': '#18121B' },
        windowBackground: '#18121B',
        swatch: {
          sidebar: '#120D15',
          background: '#18121B',
          surface: '#241C28',
          border: '#362A3C',
          borderStrong: '#52405B',
          text: '#F5ECF9',
          mutedText: '#B7A7C0',
          accent: '#D4A24C',
        },
        createdAt: '2026-11-30T00:00:00.000Z',
        updatedAt: '2026-11-30T00:00:00.000Z',
        compiledTokens: { '--cc-bg': '#18121B' },
        contrast: { passed: true, checkedPairs: 16, issues: [] },
      },
      snapshot: {
        themes: [],
        state: { schemaVersion: 1, activeCustomThemeId: null, lightCustomThemeId: null, darkCustomThemeId: null },
        preview: null,
        canUndoPreview: false,
        revision: 99,
      },
    })

    render(<CustomThemeGallery selectedThemeId={null} onSelect={() => {}} />)

    // Copy external agent prompt
    fireEvent.click(screen.getByRole('button', { name: /Copy AI Authoring Prompt|复制 AI 制作提示词/i }))
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText.mock.calls[0]?.[0]).toContain('.cchaha-skin.zip')

    // Select skin pack file -> opens preview & rename dialog -> confirms with custom name
    const fileInput = screen.getByTestId('theme-pack-file-input') as HTMLInputElement
    const fakeZip = new File(['PK\x03\x04'], 'external.cchaha-skin.zip', { type: 'application/zip' })
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [fakeZip] } })
    })

    const nameInput = screen.getByTestId('theme-pack-import-name-input') as HTMLInputElement
    expect(nameInput.value).toBe('External Agent Pack')
    fireEvent.change(nameInput, { target: { value: 'My Custom Name' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Import & Apply|确认导入并启用/i }))
    })

    expect(inspectSpy).toHaveBeenCalledTimes(1)
    expect(importSpy).toHaveBeenCalledWith(fakeZip, { name: 'My Custom Name', activate: true })

    inspectSpy.mockRestore()
    importSpy.mockRestore()
  })

  it('opens standalone window before awaiting edit preview and respects preferWindow=false in CustomThemeGallery', async () => {
    const sampleTheme = {
      schemaVersion: 1 as const,
      id: 'sample-edit-skin',
      name: 'Sample Edit Skin',
      baseGround: 'dark' as const,
      tokens: { '--cc-bg': '#18121B' },
      windowBackground: '#18121B',
      swatch: {
        sidebar: '#120D15',
        background: '#18121B',
        surface: '#241C28',
        border: '#362A3C',
        borderStrong: '#52405B',
        text: '#F5ECF9',
        mutedText: '#B7A7C0',
        accent: '#D4A24C',
      },
      createdAt: '2026-11-30T00:00:00.000Z',
      updatedAt: '2026-11-30T00:00:00.000Z',
      compiledTokens: { '--cc-bg': '#18121B' },
      contrast: { passed: true, checkedPairs: 16, issues: [] },
    }
    useCustomThemeStore.setState({ loaded: true, themes: [sampleTheme], studioOpen: false })

    type PreviewResponse = Awaited<ReturnType<typeof themesApi.preview>>
    let resolvePreview: ((value: PreviewResponse) => void) | null = null
    const callOrder: string[] = []
    const openWindowSpy = vi.spyOn(getDesktopHost().window, 'openThemeDiyWindow').mockImplementation(async () => {
      callOrder.push('openWindow')
    })
    const previewSpy = vi.spyOn(themesApi, 'preview').mockImplementation(
      () => new Promise<PreviewResponse>((resolve) => {
        callOrder.push('preview')
        resolvePreview = resolve
      }),
    )

    // 1. Editing with default desktop preferWindow calls openThemeDiyWindow BEFORE awaiting preview
    const openPromise = useCustomThemeStore.getState().openStudio({ editThemeId: sampleTheme.id })
    expect(callOrder[0]).toBe('openWindow')
    expect(openWindowSpy).toHaveBeenCalledTimes(1)
    if (resolvePreview) {
      ;(resolvePreview as (value: PreviewResponse) => void)({
        draft: sampleTheme,
        snapshot: {
          themes: [sampleTheme],
          state: { schemaVersion: 1, activeCustomThemeId: null, lightCustomThemeId: null, darkCustomThemeId: null },
          preview: null,
          canUndoPreview: false,
          revision: 1,
        },
      })
    }
    await openPromise

    // 2. CustomThemeGallery with preferWindow=false (H5 mode) opens in-page drawer instead of popup window
    openWindowSpy.mockClear()
    const createSessionSpy = vi.spyOn(themesApi, 'createDiySession').mockResolvedValue({
      sessionId: 'side-h5-edit',
      title: 'DIY',
      workDir: '/tmp',
      permissionMode: 'default',
      ephemeral: true,
    })
    previewSpy.mockResolvedValueOnce({
      draft: {
        name: sampleTheme.name,
        baseGround: sampleTheme.baseGround,
        tokens: sampleTheme.tokens,
        windowBackground: sampleTheme.windowBackground,
        swatch: sampleTheme.swatch,
        compiledTokens: sampleTheme.compiledTokens,
        contrast: sampleTheme.contrast,
        updatedAt: sampleTheme.updatedAt,
      },
      snapshot: {
        themes: [sampleTheme],
        state: { schemaVersion: 1, activeCustomThemeId: null, lightCustomThemeId: null, darkCustomThemeId: null },
        preview: null,
        canUndoPreview: false,
        revision: 2,
      },
    })

    render(<CustomThemeGallery preferWindow={false} selectedThemeId={null} onSelect={() => {}} />)
    await act(async () => {
      const sampleCard = screen.getByTestId('custom-theme-card-sample-edit-skin')
      fireEvent.click(within(sampleCard).getByRole('button', { name: /Edit in DIY Studio|继续 DIY 编辑/i }))
    })
    expect(openWindowSpy).not.toHaveBeenCalled()
    expect(useCustomThemeStore.getState().studioOpen).toBe(true)

    openWindowSpy.mockRestore()
    previewSpy.mockRestore()
    createSessionSpy.mockRestore()
  })

  it('shows Antigravity loading and login_required status in ModelSelector when includeAntigravity is true', () => {
    useProviderStore.setState({
      antigravityEnabled: true,
      antigravityDiscovering: true,
      antigravity: {
        id: ANTIGRAVITY_ACP_PROVIDER_ID,
        kind: 'acp',
        status: 'unchecked',
        models: [],
      },
    })
    const { rerender } = render(<ModelSelector includeAntigravity />)
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByTestId('antigravity-models-loading')).toBeTruthy()

    act(() => {
      useProviderStore.setState({
        antigravityEnabled: true,
        antigravityDiscovering: false,
        antigravity: {
          id: ANTIGRAVITY_ACP_PROVIDER_ID,
          kind: 'acp',
          status: 'login_required',
          models: [],
        },
      })
    })
    rerender(<ModelSelector includeAntigravity />)
    expect(screen.getByText(/agy acp --login/i)).toBeTruthy()
  })

  it('renders ThemeHeroMascot fallback when an uploaded mascot asset cannot be loaded', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(null, { status: 404 }),
    )
    paintCustomThemeOverlay({
      id: 'missing-hero-theme',
      baseGround: 'dark',
      windowBackground: '#18121B',
      compiledTokens: { '--color-bg': '#18121B' },
      visuals: {
        mascot: { assetId: 'asset:missing-hero-1234', placement: 'hero' },
      },
    })

    render(<ThemeHeroMascot fallback={<div data-testid="hero-brand-fallback">BrandSeal</div>} />)
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.getByTestId('hero-brand-fallback')).toBeTruthy()
    expect(screen.queryByTestId('theme-mascot-hero')).toBeNull()

    act(() => {
      paintCustomThemeOverlay(null)
    })
    fetchSpy.mockRestore()
  })

  it('clamps PermissionModeSelector maxWidth inside a narrow 320px clipping drawer', () => {
    const { container } = render(
      <div data-testid="narrow-drawer" style={{ overflowX: 'hidden', width: 320 }}>
        <PermissionModeSelector value="default" onChange={() => {}} />
      </div>,
    )
    const drawer = screen.getByTestId('narrow-drawer')
    vi.spyOn(drawer, 'getBoundingClientRect').mockReturnValue({
      x: 600,
      y: 0,
      top: 0,
      left: 600,
      right: 920,
      bottom: 800,
      width: 320,
      height: 800,
      toJSON: () => ({}),
    })

    const origGetComputedStyle = window.getComputedStyle
    const styleSpy = vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => {
      if (el === drawer) {
        return { overflowX: 'hidden' } as CSSStyleDeclaration
      }
      return origGetComputedStyle(el)
    })

    const trigger = container.querySelector('button')!
    fireEvent.click(trigger)
    const menu = screen.getByRole('menu')
    vi.spyOn(menu, 'getBoundingClientRect').mockReturnValue({
      x: 580,
      y: 600,
      top: 600,
      left: 580,
      right: 920,
      bottom: 780,
      width: 340,
      height: 180,
      toJSON: () => ({}),
    })
    fireEvent(window, new Event('resize'))

    expect(menu.style.maxWidth).toBe('304px')
    styleSpy.mockRestore()
  })

  it('lets users click built-in Claude skins to instantly live-preview in DIY Studio and 1-click apply in Settings', async () => {
    useCustomThemeStore.setState({ loaded: true, themes: [], preview: null, studioOpen: true })
    const previewSpy = vi.spyOn(themesApi, 'preview').mockImplementation(async (input) => ({
      draft: {
        id: input.id,
        name: input.name ?? 'Draft',
        baseGround: input.baseGround ?? 'dark',
        tokens: input.tokens ?? {},
        windowBackground: input.windowBackground ?? '#161015',
        visuals: input.visuals,
        swatch: {
          sidebar: '#120C10',
          background: '#191217',
          surface: '#221820',
          border: '#3A2A35',
          borderStrong: '#523C4B',
          text: '#F7EFE7',
          mutedText: '#CBBAB0',
          accent: '#D9A44F',
        },
        compiledTokens: { '--color-bg': '#191217' },
        contrast: { passed: true, checkedPairs: 16, issues: [] },
        updatedAt: '2026-11-30T00:00:00.000Z',
      },
      snapshot: {
        themes: [],
        state: { schemaVersion: 1, activeCustomThemeId: null, lightCustomThemeId: null, darkCustomThemeId: null },
        preview: {
          id: input.id,
          name: input.name ?? 'Draft',
          baseGround: input.baseGround ?? 'dark',
          tokens: input.tokens ?? {},
          windowBackground: input.windowBackground ?? '#161015',
          visuals: input.visuals,
          swatch: {
            sidebar: '#120C10',
            background: '#191217',
            surface: '#221820',
            border: '#3A2A35',
            borderStrong: '#523C4B',
            text: '#F7EFE7',
            mutedText: '#CBBAB0',
            accent: '#D9A44F',
          },
          compiledTokens: { '--color-bg': '#191217' },
          contrast: { passed: true, checkedPairs: 16, issues: [] },
          updatedAt: '2026-11-30T00:00:00.000Z',
        },
        canUndoPreview: false,
        revision: 11,
      },
    }))

    const { unmount } = render(<ThemeDiyStudio visible standalone />)
    await act(async () => {
      fireEvent.click(screen.getByTestId('diy-builtin-skin-lady-claude-starlight'))
    })
    expect(previewSpy).toHaveBeenCalledTimes(1)
    expect(previewSpy.mock.calls[0]?.[0]).toMatchObject({
      id: 'lady-claude-starlight',
      baseGround: 'dark',
      visuals: {
        wallpaper: { source: 'starlight-study' },
        mascot: { assetId: 'claude-fable' },
      },
    })
    await act(async () => {
      fireEvent.click(screen.getByTestId('diy-builtin-skin-claude-opus-tea-party'))
    })
    expect(previewSpy).toHaveBeenCalledTimes(2)
    expect(previewSpy.mock.calls[1]?.[0]).toMatchObject({
      id: 'claude-opus-tea-party',
      baseGround: 'light',
      visuals: {
        wallpaper: { source: 'warm-atelier' },
        mascot: { assetId: 'claude-opus' },
      },
    })
    unmount()

    // In Settings CustomThemeGallery, built-in Claude skins are immediately 1-click selectable
    const createSpy = vi.spyOn(themesApi, 'createTheme').mockResolvedValueOnce({
      theme: {
        schemaVersion: 1,
        id: 'lady-claude-starlight',
        name: 'Lady Claude · Starlight Study',
        baseGround: 'dark',
        tokens: { '--cc-bg': '#191217' },
        windowBackground: '#161015',
        swatch: {
          sidebar: '#120C10',
          background: '#191217',
          surface: '#221820',
          border: '#3A2A35',
          borderStrong: '#523C4B',
          text: '#F7EFE7',
          mutedText: '#CBBAB0',
          accent: '#D9A44F',
        },
        createdAt: '2026-11-30T00:00:00.000Z',
        updatedAt: '2026-11-30T00:00:00.000Z',
        compiledTokens: { '--color-bg': '#191217' },
        contrast: { passed: true, checkedPairs: 16, issues: [] },
      },
      snapshot: {
        themes: [],
        state: { schemaVersion: 1, activeCustomThemeId: 'lady-claude-starlight', lightCustomThemeId: null, darkCustomThemeId: 'lady-claude-starlight' },
        preview: null,
        canUndoPreview: false,
        revision: 12,
      },
    })

    render(<CustomThemeGallery selectedThemeId={null} onSelect={() => {}} />)
    expect(screen.getByTestId('builtin-claude-skins-grid')).toBeTruthy()
    expect(screen.getByText(/\.cchaha-skin\.zip/i)).toBeTruthy()
    const ladyCard = within(screen.getByTestId('builtin-theme-card-lady-claude-starlight')).getByRole('button', {
      name: /Lady Claude|Claude 大小姐/i,
    })
    await act(async () => {
      fireEvent.click(ladyCard)
    })
    expect(createSpy).toHaveBeenCalledTimes(1)
    expect(createSpy.mock.calls[0]?.[0]).toMatchObject({
      id: 'lady-claude-starlight',
      activate: true,
    })

    previewSpy.mockRestore()
    createSpy.mockRestore()
  })

  it('allows switching from Antigravity back to CC-Haha models with allowCrossEngineSwitch and keeps chosen model on Clear Chat', async () => {
    const switchSessionId = 'side-theme-switch-1'
    useProviderStore.setState({
      providers: [
        {
          id: 'provider-cchaha-test',
          presetId: 'custom',
          name: 'CC-Haha Provider',
          apiKey: 'sk-test',
          baseUrl: 'https://example.invalid',
          apiFormat: 'anthropic',
          models: { main: 'claude-sonnet-4-6', haiku: '', sonnet: '', opus: '' },
        },
      ],
      activeId: 'provider-cchaha-test',
      hasLoadedProviders: true,
    })
    useSessionRuntimeStore.getState().setSelection(switchSessionId, {
      providerId: ANTIGRAVITY_ACP_PROVIDER_ID,
      modelId: 'gemini-4-neon',
    })
    const setRuntimeSpy = vi.spyOn(useChatStore.getState(), 'setSessionRuntime').mockImplementation(() => {})

    // Even when current runtime is Antigravity and includeAntigravity is false, allowCrossEngineSwitch unlocks CC-Haha models
    const { unmount } = render(
      <ModelSelector runtimeKey={switchSessionId} allowCrossEngineSwitch />,
    )
    fireEvent.click(screen.getByRole('button', { name: /gemini-4-neon/i }))
    const cchahaOption = screen.getAllByRole('option').find((btn) => /claude-sonnet-4-6/i.test(btn.textContent ?? ''))
    expect(cchahaOption).toBeTruthy()
    fireEvent.click(cchahaOption!)
    expect(setRuntimeSpy).toHaveBeenCalledWith(
      switchSessionId,
      expect.objectContaining({ providerId: 'provider-cchaha-test', modelId: 'claude-sonnet-4-6' }),
    )
    unmount()
    setRuntimeSpy.mockRestore()

    // Clicking Clear Chat preserves the user's selected CC-Haha model even when main composer was on Antigravity
    writeLastComposerEngine('antigravity')
    useSessionRuntimeStore.getState().setSelection('side-theme-test-1', {
      providerId: null,
      modelId: 'claude-sonnet-4-6',
    })
    useCustomThemeStore.setState({ diySessionId: 'side-theme-test-1', diySessionLoading: false })
    const closeSpy = vi.spyOn(themesApi, 'closeDiySession').mockResolvedValue({ sessionId: 'side-theme-test-1', closed: true })
    const createSpy = vi.spyOn(themesApi, 'createDiySession').mockResolvedValue({
      sessionId: 'side-theme-cleared-2',
      title: 'Theme DIY Studio',
      workDir: '/tmp',
      permissionMode: 'default',
      ephemeral: true,
      runtimeProviderId: null,
      runtimeModelId: 'claude-sonnet-4-6',
    })
    const connectSpy = vi.spyOn(useChatStore.getState(), 'connectToSession').mockImplementation(() => {})

    render(<ThemeDiyStudio visible standalone />)
    await act(async () => {
      fireEvent.click(screen.getByTestId('theme-diy-clear-chat'))
    })
    expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({
      runtimeProviderId: null,
      runtimeModelId: 'claude-sonnet-4-6',
    }))

    closeSpy.mockRestore()
    createSpy.mockRestore()
    connectSpy.mockRestore()
  })

  it('reuses General auto permissionMode or defaults to bypassPermissions and renders ThemeDiyApp without blocking on slow ACP discovery', async () => {
    // 1. Default General setting ('default') upgrades Theme DIY to 'bypassPermissions'
    useSettingsStore.setState({ permissionMode: 'default' })
    useCustomThemeStore.setState({ studioOpen: false, diySessionId: null, loaded: true })
    const createSpy = vi.spyOn(themesApi, 'createDiySession').mockResolvedValue({
      sessionId: 'side-theme-perm-1',
      title: 'Theme DIY Studio',
      workDir: '/tmp',
      permissionMode: 'bypassPermissions',
      ephemeral: true,
    })
    const connectSpy = vi.spyOn(useChatStore.getState(), 'connectToSession').mockImplementation(() => {})
    await useCustomThemeStore.getState().openStudio({ preferWindow: false })
    expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({
      permissionMode: 'bypassPermissions',
    }))

    // 2. General setting 'auto' is reused directly for Theme DIY
    useSettingsStore.setState({ permissionMode: 'auto' })
    useCustomThemeStore.setState({ diySessionId: null })
    createSpy.mockClear()
    await useCustomThemeStore.getState().openStudio({ preferWindow: false })
    expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({
      permissionMode: 'auto',
    }))

    // 3. Standalone ThemeDiyApp mounts UI immediately even if discoverAntigravity / fetchAll never resolve
    const neverSettling = new Promise<never>(() => {})
    const initServerSpy = vi.spyOn(desktopRuntime, 'initializeDesktopServerUrl').mockResolvedValue('http://127.0.0.1:3456')
    const discoverSpy = vi.spyOn(useProviderStore.getState(), 'discoverAntigravity').mockReturnValue(neverSettling)
    const fetchAllSpy = vi.spyOn(useSettingsStore.getState(), 'fetchAll').mockReturnValue(neverSettling)
    const fetchProvidersSpy = vi.spyOn(useProviderStore.getState(), 'fetchProviders').mockResolvedValue()
    const loadThemesSpy = vi.spyOn(useCustomThemeStore.getState(), 'loadThemes').mockResolvedValue()
    const getModeSpy = vi.spyOn(settingsApi, 'getPermissionMode').mockResolvedValue({ mode: 'auto' })
    const openStudioSpy = vi.spyOn(useCustomThemeStore.getState(), 'openStudio').mockResolvedValue()

    render(<ThemeDiyApp />)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(screen.getByTestId('theme-diy-studio')).toBeTruthy()
    expect(screen.getByTestId('theme-diy-builtin-switcher')).toBeTruthy()

    initServerSpy.mockRestore()
    createSpy.mockRestore()
    connectSpy.mockRestore()
    discoverSpy.mockRestore()
    fetchAllSpy.mockRestore()
    fetchProvidersSpy.mockRestore()
    loadThemesSpy.mockRestore()
    getModeSpy.mockRestore()
    openStudioSpy.mockRestore()
  })

  it('requires confirmation before deleting a custom skin in CustomThemeGallery', async () => {
    useSettingsStore.setState({ locale: 'en' })
    useCustomThemeStore.setState({
      themes: [
        {
          schemaVersion: 1,
          id: 'matcha-mist',
          name: 'Matcha Mist',
          description: 'Soft green',
          baseGround: 'light',
          tokens: { '--cc-bg': '#F3F7F2' },
          windowBackground: '#F3F7F2',
          swatch: {
            background: '#F3F7F2',
            surface: '#FFFFFF',
            sidebar: '#E8F0E6',
            accent: '#3E7B52',
            text: '#1C2A1F',
            mutedText: '#5F7163',
            border: '#D6E2D5',
            borderStrong: '#B5C8B4',
          },
          createdAt: '2026-04-17T00:00:00.000Z',
          updatedAt: '2026-04-17T00:00:00.000Z',
          compiledTokens: { '--cc-bg': '#F3F7F2' },
          contrast: { passed: true, checkedPairs: 16, issues: [] },
        },
      ],
    })
    const deleteSpy = vi.spyOn(useCustomThemeStore.getState(), 'deleteCustomTheme').mockResolvedValue()

    render(<CustomThemeGallery selectedThemeId={null} onSelect={() => {}} />)

    const card = screen.getByTestId('custom-theme-card-matcha-mist')
    fireEvent.click(within(card).getByRole('button', { name: 'Delete custom theme' }))

    // Clicking trash opens confirmation dialog without deleting immediately
    expect(deleteSpy).not.toHaveBeenCalled()
    const dialog = screen.getByRole('dialog', { name: 'Delete custom theme?' })
    expect(within(dialog).getByText(/Matcha Mist/)).toBeTruthy()

    // Canceling closes the dialog without deleting
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(deleteSpy).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: 'Delete custom theme?' })).toBeNull()

    // Re-opening and confirming performs the deletion
    fireEvent.click(within(card).getByRole('button', { name: 'Delete custom theme' }))
    const reopened = screen.getByRole('dialog', { name: 'Delete custom theme?' })
    await act(async () => {
      fireEvent.click(within(reopened).getByRole('button', { name: 'Delete' }))
    })
    expect(deleteSpy).toHaveBeenCalledTimes(1)
    expect(deleteSpy).toHaveBeenCalledWith('matcha-mist')
    expect(screen.queryByRole('dialog', { name: 'Delete custom theme?' })).toBeNull()

    deleteSpy.mockRestore()
  })

  it('layers the corner mascot above the main content wrapper without intercepting pointer events', () => {
    act(() => {
      paintCustomThemeOverlay({
        id: 'layer-check-skin',
        baseGround: 'dark',
        windowBackground: '#1B1316',
        compiledTokens: { '--cc-bg': '#1B1316' },
        visuals: {
          wallpaper: { source: 'starlight-study', scope: 'canvas', opacity: 0.24 },
          mascot: { assetId: 'claude-fable', placement: 'corner', opacity: 0.36, scale: 'md' },
        },
      }, { persistCache: false, notifyHost: false })
    })

    const { rerender, unmount } = render(<ThemeVisualBackdrop surface="canvas" />)
    const wallpaper = screen.getByTestId('theme-wallpaper-ambient-canvas')
    const mascot = screen.getByTestId('theme-mascot-corner')
    expect(wallpaper.className).toContain('z-0')
    expect(wallpaper.className).toContain('pointer-events-none')
    expect(mascot.className).toContain('z-[4]')
    expect(mascot.className).not.toContain('z-[2]')
    expect(mascot.className).toContain('pointer-events-none')
    expect(mascot.className).toContain('hidden')
    expect(mascot.className).toContain('sm:block')

    // Intentional hideCornerMascot gating stays intact while wallpaper remains visible at z-0.
    rerender(<ThemeVisualBackdrop surface="canvas" hideCornerMascot />)
    expect(screen.getByTestId('theme-wallpaper-ambient-canvas').className).toContain('z-0')
    expect(screen.queryByTestId('theme-mascot-corner')).toBeNull()

    unmount()
    act(() => {
      paintCustomThemeOverlay(null, { persistCache: false, notifyHost: false })
    })
  })

  it('syncs theme snapshots across isolated store instances via BroadcastChannel with monotonic revisions and no echo loop', async () => {
    const channelsByName = new Map<string, Set<FakeBroadcastChannel>>()
    const postedMessages: Array<{ channel: string; data: unknown }> = []
    let closedCount = 0

    class FakeBroadcastChannel {
      name: string
      onmessage: ((event: MessageEvent<unknown>) => void) | null = null
      closed = false

      constructor(name: string) {
        this.name = name
        let peers = channelsByName.get(name)
        if (!peers) {
          peers = new Set()
          channelsByName.set(name, peers)
        }
        peers.add(this)
      }

      postMessage(data: unknown) {
        if (this.closed) return
        postedMessages.push({ channel: this.name, data })
        const peers = channelsByName.get(this.name)
        if (!peers) return
        for (const peer of peers) {
          if (peer === this || peer.closed) continue
          peer.onmessage?.({ data } as MessageEvent<unknown>)
        }
      }

      close() {
        if (this.closed) return
        this.closed = true
        closedCount += 1
        channelsByName.get(this.name)?.delete(this)
      }
    }

    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel)
    try {
      vi.resetModules()
      const modA = await import('@/stores/customThemeStore')
      vi.resetModules()
      const modB = await import('@/stores/customThemeStore')

      expect(modA.THEME_STATE_BROADCAST_CHANNEL).toBe('cc-haha-theme-state')
      expect(typeof modA.attachThemeStateBroadcastSync).toBe('function')
      expect(typeof modB.attachThemeStateBroadcastSync).toBe('function')

      const detachA = modA.attachThemeStateBroadcastSync()
      const detachB = modB.attachThemeStateBroadcastSync()

      const makeSnapshot = (revision: number, previewName: string) => ({
        themes: [],
        state: { schemaVersion: 1 as const, activeCustomThemeId: null, lightCustomThemeId: null, darkCustomThemeId: null },
        canUndoPreview: false,
        revision,
        preview: {
          name: previewName,
          baseGround: 'dark' as const,
          tokens: { '--cc-bg': '#1B1316' },
          windowBackground: '#1B1316',
          visuals: {
            wallpaper: { source: 'starlight-study', scope: 'canvas' as const, opacity: 0.24 },
            mascot: { assetId: 'claude-fable', placement: 'corner' as const, opacity: 0.36, scale: 'md' as const },
          },
          swatch: {
            sidebar: '#140F12',
            background: '#1B1316',
            surface: '#241B1F',
            border: '#3A2D33',
            borderStrong: '#524149',
            text: '#F5ECEF',
            mutedText: '#BBAAB2',
            accent: '#D9A44F',
          },
          compiledTokens: { '--cc-bg': '#1B1316' },
          contrast: { passed: true, checkedPairs: 16, issues: [] },
          updatedAt: `2026-12-19T00:00:0${revision}.000Z`,
        },
      })

      modA.useCustomThemeStore.getState().applySnapshot(makeSnapshot(5, 'Starlight v5'))
      expect(modB.useCustomThemeStore.getState().revision).toBe(5)
      expect(modB.useCustomThemeStore.getState().preview?.name).toBe('Starlight v5')
      // Only window A should have posted; window B must not echo the received snapshot back.
      expect(postedMessages).toHaveLength(1)
      expect(postedMessages[0]?.channel).toBe('cc-haha-theme-state')

      // Stale / equal revision snapshots delivered on the channel must not downgrade or echo.
      const serverProfileId = (postedMessages[0]?.data as { serverProfileId?: string } | undefined)?.serverProfileId
      expect(serverProfileId).toBeTruthy()
      const observer = new FakeBroadcastChannel('cc-haha-theme-state')
      observer.postMessage({
        type: 'theme_state_snapshot',
        serverProfileId,
        snapshot: makeSnapshot(4, 'Stale v4'),
      })
      observer.postMessage({
        type: 'theme_state_snapshot',
        serverProfileId,
        snapshot: makeSnapshot(5, 'Duplicate v5'),
      })
      expect(modA.useCustomThemeStore.getState().revision).toBe(5)
      expect(modA.useCustomThemeStore.getState().preview?.name).toBe('Starlight v5')
      expect(modB.useCustomThemeStore.getState().revision).toBe(5)
      expect(modB.useCustomThemeStore.getState().preview?.name).toBe('Starlight v5')
      expect(postedMessages).toHaveLength(3)

      observer.close()
      detachA()
      detachB()
      expect(closedCount).toBe(3)
    } finally {
      vi.unstubAllGlobals()
      vi.resetModules()
      paintCustomThemeOverlay(null, { persistCache: false, notifyHost: false })
    }
  })
})
