import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { themesApi, type CustomThemeDraft, type CustomThemeItem, type ThemeStateSnapshot } from '@/api/themes'
import { paintCustomThemeOverlay } from '@/theme/customThemeRuntime'
import { readStoredTheme } from '@/theme/systemAppearance'
import { useChatStore } from './chatStore'
import { useCustomThemeStore } from './customThemeStore'
import { useServerConnectionStore } from './serverConnectionStore'
import { useUIStore } from './uiStore'

const draft: CustomThemeDraft = {
  name: 'Night',
  baseGround: 'dark',
  tokens: { '--cc-bg': '#111111' },
  compiledTokens: { '--cc-bg': '#111111' },
  windowBackground: '#111111',
  swatch: {
    sidebar: '#111111', background: '#111111', surface: '#222222', border: '#333333',
    borderStrong: '#444444', text: '#ffffff', mutedText: '#cccccc', accent: '#ffffff',
  },
  contrast: { passed: true, checkedPairs: 1, issues: [] },
  updatedAt: '2026-12-01T00:00:00Z',
}

function snapshot(revision: number, preview: CustomThemeDraft | null = null): ThemeStateSnapshot {
  return {
    revision, preview, canUndoPreview: !!preview, themes: [],
    state: { schemaVersion: 1, activeCustomThemeId: null, lightCustomThemeId: null, darkCustomThemeId: null },
  }
}

const themeStore = useCustomThemeStore.getState

beforeEach(() => {
  useUIStore.getState().setFollowSystemTheme(false)
  useUIStore.getState().setTheme('white')
})

afterEach(() => {
  vi.restoreAllMocks()
  useServerConnectionStore.setState(useServerConnectionStore.getInitialState())
  useCustomThemeStore.setState(useCustomThemeStore.getInitialState())
  useUIStore.setState(useUIStore.getInitialState())
  paintCustomThemeOverlay(null)
  localStorage.clear()
})

describe('custom themes across server switches', () => {
  it('drops a queued WebSocket snapshot when the server changes before the module loads', async () => {
    useChatStore.getState().handleServerMessage('old-session', { type: 'theme_state_updated', snapshot: snapshot(99, draft) })
    useServerConnectionStore.setState({ switchGeneration: 1 })
    themeStore().applySnapshot(snapshot(1))
    await vi.dynamicImportSettled()
    expect(themeStore().revision).toBe(1)
    expect(themeStore().preview).toBeNull()
  })

  it('accepts a lower revision from the new server and ignores late loads and mutations', async () => {
    themeStore().applySnapshot(snapshot(6, draft))
    useCustomThemeStore.setState({ diySessionId: 'side-theme-old', studioOpen: true })
    const disconnect = vi.spyOn(useChatStore.getState(), 'disconnectSession').mockImplementation(() => {})
    const close = vi.spyOn(themesApi, 'closeDiySession')
    let finishOldLoad!: (result: ThemeStateSnapshot) => void
    let finishOldWrite!: (result: { snapshot: ThemeStateSnapshot }) => void
    vi.spyOn(themesApi, 'getAll')
      .mockImplementationOnce(() => new Promise(resolve => { finishOldLoad = resolve }))
      .mockResolvedValueOnce(snapshot(1))
    vi.spyOn(themesApi, 'clearPreview').mockImplementationOnce(() => new Promise(resolve => { finishOldWrite = resolve }))
    const oldLoad = themeStore().loadThemes()
    const oldWrite = themeStore().clearPreview()
    useServerConnectionStore.setState({ activeProfileId: 'remote', switchGeneration: 1 })
    expect(themeStore().preview).toBeNull()
    expect(themeStore().loading).toBe(false)
    expect(themeStore().diySessionId).toBeNull()
    expect(disconnect).toHaveBeenCalledWith('side-theme-old')
    expect(close).not.toHaveBeenCalled()
    expect(useUIStore.getState().theme).toBe('white')
    await themeStore().loadThemes()
    expect(themeStore().revision).toBe(1)
    finishOldLoad(snapshot(7, draft))
    finishOldWrite({ snapshot: snapshot(8) })
    await Promise.all([oldLoad, oldWrite])
    expect(themeStore().revision).toBe(1)
    expect(themeStore().preview).toBeNull()
    expect(document.documentElement.dataset.theme).toBe('white')
  })

  it('does not apply pending edits or assets after reconnecting to the same profile', async () => {
    const theme: CustomThemeItem = { ...draft, schemaVersion: 1, id: 'old', createdAt: draft.updatedAt }
    themeStore().applySnapshot({ ...snapshot(2, draft), themes: [theme] })
    const old = { theme, snapshot: snapshot(9, draft) }
    vi.spyOn(themesApi, 'commitPreview').mockResolvedValue(old)
    vi.spyOn(themesApi, 'undoPreview').mockResolvedValue({ ...old, draft })
    vi.spyOn(themesApi, 'setActive').mockResolvedValue(old)
    vi.spyOn(themesApi, 'deleteTheme').mockResolvedValue({ ...old, deleted: true, id: theme.id })
    vi.spyOn(themesApi, 'uploadAsset').mockResolvedValue({
      asset: { id: 'old', ref: 'old', mimeType: 'image/png', sizeBytes: 1, createdAt: draft.updatedAt },
    })
    const pending = [
      themeStore().undoPreview(),
      themeStore().selectCustomTheme(theme.id),
      themeStore().selectBuiltinTheme('white'),
      themeStore().deleteCustomTheme(theme.id),
    ]
    const commit = themeStore().commitPreview('old')
    const upload = themeStore().uploadThemeAsset(new File(['x'], 'old.png'))
    useServerConnectionStore.setState({ switchGeneration: 1 })
    themeStore().applySnapshot(snapshot(1))
    await expect(upload).rejects.toMatchObject({ name: 'AbortError' })
    await expect(commit).resolves.toBeNull()
    await Promise.all(pending)
    expect(themeStore()).toMatchObject({ revision: 1, themes: [], preview: null, uploadedAssets: [] })
    expect(useUIStore.getState().theme).toBe('white')
  })

  it('rejects a lower revision from the same server', () => {
    themeStore().applySnapshot(snapshot(6))
    themeStore().applySnapshot(snapshot(5, draft))
    expect(themeStore().revision).toBe(6)
    expect(themeStore().preview).toBeNull()
  })

  it('ignores BroadcastChannel theme snapshots from another server profile or without a profile', async () => {
    const channels: FakeBroadcastChannel[] = []
    const posted: unknown[] = []
    class FakeBroadcastChannel {
      onmessage: ((event: MessageEvent<unknown>) => void) | null = null
      constructor(public name: string) { channels.push(this) }
      postMessage(data: unknown) {
        posted.push(data)
        for (const ch of channels) {
          if (ch !== this && ch.name === this.name) ch.onmessage?.({ data } as MessageEvent<unknown>)
        }
      }
      close() {}
    }
    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel)
    vi.resetModules()
    const freshServer = await import('./serverConnectionStore')
    const freshTheme = await import('./customThemeStore')
    const detach = freshTheme.attachThemeStateBroadcastSync()
    const peer = new FakeBroadcastChannel(freshTheme.THEME_STATE_BROADCAST_CHANNEL)
    try {
      freshServer.useServerConnectionStore.setState({ activeProfileId: 'remote', switchGeneration: 1 })
      peer.postMessage({ type: 'theme_state_snapshot', serverProfileId: 'local', snapshot: snapshot(9, draft) })
      peer.postMessage({ type: 'theme_state_snapshot', snapshot: snapshot(10, draft) })
      expect(freshTheme.useCustomThemeStore.getState().revision).toBe(0)
      expect(freshTheme.useCustomThemeStore.getState().preview).toBeNull()

      peer.postMessage({ type: 'theme_state_snapshot', serverProfileId: 'remote', snapshot: snapshot(2, draft) })
      expect(freshTheme.useCustomThemeStore.getState().revision).toBe(2)
      expect(freshTheme.useCustomThemeStore.getState().preview?.name).toBe('Night')
      // Receiving a matching broadcast must not echo it back.
      expect(posted).toHaveLength(3)
    } finally {
      peer.close()
      detach()
      vi.unstubAllGlobals()
      vi.resetModules()
    }
  })
})

describe('custom theme preview', () => {
  it('restores the manual palette on toggle and clear, including after successive previews', async () => {
    themeStore().applySnapshot(snapshot(1, draft))
    expect(useUIStore.getState().theme).toBe('dark')
    themeStore().applySnapshot(snapshot(2, { ...draft, updatedAt: '2026-12-02T00:00:00Z' }))
    themeStore().setPreviewEnabled(false)
    expect(useUIStore.getState().theme).toBe('white')
    expect(document.documentElement.dataset.theme).toBe('white')
    themeStore().setPreviewEnabled(true)
    expect(useUIStore.getState().theme).toBe('dark')
    vi.spyOn(themesApi, 'clearPreview').mockResolvedValueOnce({ snapshot: snapshot(3) })
    await themeStore().clearPreview()
    expect(useUIStore.getState().theme).toBe('white')
    expect(readStoredTheme()).toBe('white')
    expect(document.documentElement.dataset.theme).toBe('white')
    expect(document.documentElement.dataset.customTheme).toBeUndefined()
  })

  it('restores a manual dark theme after a light draft is undone', () => {
    useUIStore.getState().setTheme('dark')
    themeStore().applySnapshot(snapshot(1, { ...draft, baseGround: 'light' }))
    expect(useUIStore.getState().theme).toBe('white')
    themeStore().applySnapshot(snapshot(2))
    expect(useUIStore.getState().theme).toBe('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
  })
})
