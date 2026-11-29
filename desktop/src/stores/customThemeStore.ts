import { create } from 'zustand'
import {
  themesApi,
  type CustomThemeActiveState,
  type CustomThemeDraft,
  type CustomThemeItem,
  type ThemeStateSnapshot,
} from '@/api/themes'
import {
  paintCustomThemeOverlay,
  type CustomThemeOverlay,
} from '@/theme/customThemeRuntime'
import { THEME_BACKGROUNDS } from '@/theme/systemAppearance'
import { applyTheme, useUIStore } from '@/stores/uiStore'
import { useChatStore } from '@/stores/chatStore'
import { useSideChatStore } from '@/stores/sideChatStore'
import { useSessionRuntimeStore } from '@/stores/sessionRuntimeStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useProviderStore } from '@/stores/providerStore'
import { registerSideChatSession, unregisterSideChatSession } from '@/lib/sideChatSessions'
import { resolveDefaultRuntimeSelection, resolveProviderRuntimeModelId } from '@/lib/runtimeSelection'
import { ANTIGRAVITY_ACP_PROVIDER_ID } from '@/constants/antigravityAcp'
import { isDarkTheme, type ThemeMode } from '@/types/settings'

const THEME_DIY_PARENT_SENTINEL = '__theme_diy__'

const DEFAULT_ACTIVE_STATE: CustomThemeActiveState = {
  schemaVersion: 1,
  activeCustomThemeId: null,
  lightCustomThemeId: null,
  darkCustomThemeId: null,
}

type CustomThemeStore = {
  themes: CustomThemeItem[]
  state: CustomThemeActiveState
  preview: CustomThemeDraft | null
  canUndoPreview: boolean
  revision: number
  loaded: boolean
  loading: boolean
  previewEnabled: boolean
  studioOpen: boolean
  diySessionId: string | null
  diySessionLoading: boolean
  diySessionError: string | null
  overlayRevision: number

  loadThemes: () => Promise<void>
  applySnapshot: (snapshot: ThemeStateSnapshot) => void
  syncAppliedOverlay: () => void
  setPreviewEnabled: (enabled: boolean) => void
  openStudio: (options?: { editThemeId?: string; initialPrompt?: string }) => Promise<void>
  closeStudio: () => void
  disposeDiySession: () => Promise<void>
  resetDiySession: () => Promise<void>
  undoPreview: () => Promise<void>
  commitPreview: (name: string, description?: string) => Promise<CustomThemeItem | null>
  clearPreview: () => Promise<void>
  selectCustomTheme: (themeId: string, scope?: 'active' | 'light' | 'dark') => Promise<void>
  selectBuiltinTheme: (mode: ThemeMode) => Promise<void>
  deleteCustomTheme: (themeId: string) => Promise<void>
  importThemeJson: (rawJson: string) => Promise<CustomThemeItem>
}

function resolveGroundBackgrounds(
  themes: CustomThemeItem[],
  state: CustomThemeActiveState,
): { lightBackground: string; darkBackground: string } {
  const ui = useUIStore.getState()
  const lightThemeItem = state.lightCustomThemeId ? themes.find((item) => item.id === state.lightCustomThemeId) : null
  const darkThemeItem = state.darkCustomThemeId ? themes.find((item) => item.id === state.darkCustomThemeId) : null
  return {
    lightBackground: lightThemeItem?.windowBackground ?? THEME_BACKGROUNDS[ui.lightTheme],
    darkBackground: darkThemeItem?.windowBackground ?? THEME_BACKGROUNDS[ui.darkTheme],
  }
}

function resolveEffectiveOverlay(store: {
  themes: CustomThemeItem[]
  state: CustomThemeActiveState
  preview: CustomThemeDraft | null
  previewEnabled: boolean
}): CustomThemeOverlay | null {
  const grounds = resolveGroundBackgrounds(store.themes, store.state)

  if (store.preview && store.previewEnabled) {
    return {
      id: store.preview.id ? `preview:${store.preview.id}` : 'preview:draft',
      baseGround: store.preview.baseGround,
      compiledTokens: store.preview.compiledTokens,
      windowBackground: store.preview.windowBackground,
      lightBackground: store.preview.baseGround === 'light' ? store.preview.windowBackground : grounds.lightBackground,
      darkBackground: store.preview.baseGround === 'dark' ? store.preview.windowBackground : grounds.darkBackground,
    }
  }

  const ui = useUIStore.getState()
  const targetId = ui.followSystemTheme
    ? (isDarkTheme(ui.theme) ? store.state.darkCustomThemeId : store.state.lightCustomThemeId)
    : store.state.activeCustomThemeId

  if (!targetId) return null
  const found = store.themes.find((item) => item.id === targetId)
  if (!found) return null
  return {
    id: found.id,
    baseGround: found.baseGround,
    compiledTokens: found.compiledTokens,
    windowBackground: found.windowBackground,
    lightBackground: found.baseGround === 'light' ? found.windowBackground : grounds.lightBackground,
    darkBackground: found.baseGround === 'dark' ? found.windowBackground : grounds.darkBackground,
  }
}

function paintEffectiveTheme(store: {
  themes: CustomThemeItem[]
  state: CustomThemeActiveState
  preview: CustomThemeDraft | null
  previewEnabled: boolean
}): void {
  const overlay = resolveEffectiveOverlay(store)
  if (overlay) {
    const expectedUiMode: ThemeMode = overlay.baseGround === 'dark' ? 'dark' : 'white'
    if (useUIStore.getState().theme !== expectedUiMode) {
      // Keep React consumers reading `useUIStore.theme` (Mermaid, DiffViewer, Docx, Browser)
      // synchronized with the painted custom theme's light/dark polarity.
      useUIStore.setState({ theme: expectedUiMode })
    }
    paintCustomThemeOverlay(overlay)
  } else {
    paintCustomThemeOverlay(null)
    const ui = useUIStore.getState()
    applyTheme(ui.theme, ui.followSystemTheme, ui.lightTheme, ui.darkTheme)
  }
}

let creatingSessionPromise: Promise<string> | null = null

function resolveThemeDiyRuntimeSelection() {
  const settings = useSettingsStore.getState()
  const providers = useProviderStore.getState()
  const selection = resolveDefaultRuntimeSelection(
    providers.activeId,
    settings.activeProviderName,
    providers.providers,
    settings.currentModel?.id,
  )
  // ThemeDiyTool runs over the desktop CLI session bridge; Antigravity ACP does not expose it.
  if (selection.providerId === ANTIGRAVITY_ACP_PROVIDER_ID) {
    const fallbackProvider = providers.providers.find((provider) => provider.id !== ANTIGRAVITY_ACP_PROVIDER_ID)
    if (fallbackProvider) {
      const preferredModel = fallbackProvider.models?.main || settings.currentModel?.id || 'claude-sonnet-4-6'
      return {
        providerId: fallbackProvider.id,
        modelId: resolveProviderRuntimeModelId(fallbackProvider, preferredModel),
      }
    }
    return {
      providerId: null,
      modelId: settings.currentModel?.id || 'claude-sonnet-4-6',
    }
  }
  return selection
}

async function ensureDiySessionInternal(
  get: () => CustomThemeStore,
  set: (partial: Partial<CustomThemeStore>) => void,
): Promise<string> {
  const existing = get().diySessionId
  if (existing && useSideChatStore.getState().entries[existing]) {
    return existing
  }
  if (creatingSessionPromise) return creatingSessionPromise

  set({ diySessionLoading: true, diySessionError: null })
  creatingSessionPromise = (async () => {
    const selection = resolveThemeDiyRuntimeSelection()
    const created = await themesApi.createDiySession({
      runtimeProviderId: selection.providerId,
      runtimeModelId: selection.modelId,
      ...(selection.effortLevel ? { effortLevel: selection.effortLevel } : {}),
    })

    registerSideChatSession(created.sessionId, THEME_DIY_PARENT_SENTINEL)
    useSessionRuntimeStore.getState().setSelection(created.sessionId, { ...selection })
    useSideChatStore.setState((state) => ({
      entries: {
        ...state.entries,
        [created.sessionId]: {
          sessionId: created.sessionId,
          parentSessionId: THEME_DIY_PARENT_SENTINEL,
          workDir: created.workDir,
          title: created.title,
          ephemeral: true,
          permissionMode: created.permissionMode ?? 'default',
          runtimeProviderId: created.runtimeProviderId !== undefined ? created.runtimeProviderId : selection.providerId,
          runtimeModelId: created.runtimeModelId ?? selection.modelId,
          effortLevel: created.effortLevel ?? selection.effortLevel,
        },
      },
    }))
    useChatStore.getState().connectToSession(created.sessionId, { prewarm: false, applyRuntimeSelection: false })
    set({ diySessionId: created.sessionId, diySessionLoading: false, diySessionError: null })
    return created.sessionId
  })()
    .catch((err) => {
      const message = err instanceof Error ? err.message : String(err)
      set({ diySessionLoading: false, diySessionError: message })
      throw err
    })
    .finally(() => {
      creatingSessionPromise = null
    })

  return creatingSessionPromise
}

export const useCustomThemeStore = create<CustomThemeStore>((set, get) => ({
  themes: [],
  state: DEFAULT_ACTIVE_STATE,
  preview: null,
  canUndoPreview: false,
  revision: 0,
  loaded: false,
  loading: false,
  previewEnabled: true,
  studioOpen: false,
  diySessionId: null,
  diySessionLoading: false,
  diySessionError: null,
  overlayRevision: 0,

  loadThemes: async () => {
    if (get().loading) return
    set({ loading: true })
    try {
      const snapshot = await themesApi.getAll()
      get().applySnapshot(snapshot)
      set({ loaded: true, loading: false })
    } catch {
      set({ loading: false })
    }
  },

  applySnapshot: (snapshot) => {
    const prev = get()
    // Ignore stale out-of-order responses and deduplicate multi-socket WS fan-out.
    if (prev.loaded && prev.revision > 0 && snapshot.revision <= prev.revision) {
      return
    }
    const isNewPreview = Boolean(
      snapshot.preview &&
      (!prev.preview || snapshot.preview.updatedAt !== prev.preview.updatedAt),
    )
    const nextPreviewEnabled = isNewPreview ? true : prev.previewEnabled
    set({
      themes: snapshot.themes,
      state: snapshot.state,
      preview: snapshot.preview,
      canUndoPreview: snapshot.canUndoPreview,
      revision: snapshot.revision,
      previewEnabled: nextPreviewEnabled,
      loaded: true,
      overlayRevision: prev.overlayRevision + 1,
    })
    paintEffectiveTheme({
      themes: snapshot.themes,
      state: snapshot.state,
      preview: snapshot.preview,
      previewEnabled: nextPreviewEnabled,
    })
  },

  syncAppliedOverlay: () => {
    const current = get()
    if (!current.loaded && !current.preview) return
    paintEffectiveTheme(current)
    set((s) => ({ overlayRevision: s.overlayRevision + 1 }))
  },

  setPreviewEnabled: (enabled) => {
    set({ previewEnabled: enabled })
    const current = get()
    paintEffectiveTheme({ ...current, previewEnabled: enabled })
    set((s) => ({ overlayRevision: s.overlayRevision + 1 }))
  },

  openStudio: async (options) => {
    set({ studioOpen: true })
    if (!get().loaded) {
      void get().loadThemes()
    }
    try {
      const sessionId = await ensureDiySessionInternal(get, set)
      if (options?.editThemeId) {
        const theme = get().themes.find((item) => item.id === options.editThemeId)
        if (theme) {
          const { snapshot } = await themesApi.preview({
            id: theme.id,
            name: theme.name,
            description: theme.description,
            baseGround: theme.baseGround,
            tokens: theme.tokens,
            terminalTokens: theme.terminalTokens,
            windowBackground: theme.windowBackground,
          })
          get().applySnapshot(snapshot)
        }
      }
      if (options?.initialPrompt?.trim()) {
        useChatStore.getState().queueComposerPrefill(sessionId, {
          text: options.initialPrompt.trim(),
          mode: 'replace',
        })
      }
    } catch {
      // Error surfaced via diySessionError
    }
  },

  disposeDiySession: async () => {
    const oldId = get().diySessionId
    if (!oldId) return
    set({ diySessionId: null })
    await themesApi.closeDiySession(oldId).catch(() => undefined)
    useChatStore.getState().disconnectSession(oldId)
    useSessionRuntimeStore.getState().clearSelection(oldId)
    unregisterSideChatSession(oldId)
    useSideChatStore.setState((state) => {
      const { [oldId]: _removed, ...entries } = state.entries
      return { entries }
    })
  },

  closeStudio: () => {
    set({ studioOpen: false })
    const sessionId = get().diySessionId
    if (!sessionId) return
    const session = useChatStore.getState().sessions[sessionId]
    // Release idle CLI subprocess + WebSocket immediately; if a turn is active,
    // `hiddenSessionRelease` will reclaim it once the turn completes.
    if (!session || session.chatState === 'idle') {
      void get().disposeDiySession()
    }
  },

  resetDiySession: async () => {
    await get().disposeDiySession()
    await ensureDiySessionInternal(get, set)
  },

  undoPreview: async () => {
    const { snapshot } = await themesApi.undoPreview()
    get().applySnapshot(snapshot)
  },

  commitPreview: async (name, description) => {
    const { theme, snapshot } = await themesApi.commitPreview({ name, description, activate: true })
    const ui = useUIStore.getState()
    const savedMode: ThemeMode = theme.baseGround === 'dark' ? 'dark' : 'white'
    // If following OS polarity and user explicitly saved a theme of the opposite ground,
    // switch off follow-system so the newly saved theme stays visible on screen.
    if (ui.followSystemTheme && ui.theme !== savedMode) {
      ui.setFollowSystemTheme(false)
      ui.setTheme(savedMode)
    }
    get().applySnapshot(snapshot)
    return theme
  },

  clearPreview: async () => {
    const { snapshot } = await themesApi.clearPreview()
    get().applySnapshot(snapshot)
  },

  selectCustomTheme: async (themeId, scope) => {
    const theme = get().themes.find((item) => item.id === themeId)
    if (!theme) return
    const baseMode: ThemeMode = theme.baseGround === 'dark' ? 'dark' : 'white'
    const ui = useUIStore.getState()
    const effectiveScope = scope ?? (ui.followSystemTheme ? (theme.baseGround === 'dark' ? 'dark' : 'light') : 'active')
    if (effectiveScope === 'active') {
      if (ui.followSystemTheme) ui.setFollowSystemTheme(false)
      if (ui.theme !== baseMode) ui.setTheme(baseMode)
    }
    const { snapshot } = await themesApi.setActive({
      customThemeId: theme.id,
      scope: effectiveScope,
      clearPreview: true,
    })
    get().applySnapshot(snapshot)
  },

  selectBuiltinTheme: async (mode) => {
    const ui = useUIStore.getState()
    const scope = ui.followSystemTheme ? (isDarkTheme(mode) ? 'dark' : 'light') : 'active'
    // Synchronously clear any active custom stylesheet before repainting built-in theme
    // so there is zero hybrid-polarity flash while the server call completes.
    paintCustomThemeOverlay(null)
    try {
      const { snapshot } = await themesApi.setActive({
        customThemeId: null,
        scope,
        clearPreview: true,
      })
      get().applySnapshot(snapshot)
    } catch {
      applyTheme(mode, ui.followSystemTheme, ui.lightTheme, ui.darkTheme)
    }
  },

  deleteCustomTheme: async (themeId) => {
    const { snapshot } = await themesApi.deleteTheme(themeId)
    get().applySnapshot(snapshot)
  },

  importThemeJson: async (rawJson) => {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Invalid theme JSON format')
    }
    if (typeof parsed.name !== 'string' || !parsed.name.trim()) {
      throw new Error('Theme JSON must include a non-empty "name" field')
    }
    if (parsed.baseGround !== 'light' && parsed.baseGround !== 'dark') {
      throw new Error('Theme JSON must include "baseGround": "light" or "dark"')
    }
    if (!parsed.tokens || typeof parsed.tokens !== 'object' || Array.isArray(parsed.tokens)) {
      throw new Error('Theme JSON must include a "tokens" object')
    }
    const rawTokens = parsed.tokens as Record<string, unknown>
    const tokenKeys = Object.keys(rawTokens)
    if (tokenKeys.length === 0 || !tokenKeys.some((key) => key.startsWith('--'))) {
      throw new Error('Theme JSON "tokens" must define at least one CSS custom property')
    }
    const tokens: Record<string, string> = {}
    for (const [key, value] of Object.entries(rawTokens)) {
      if (typeof value !== 'string') {
        throw new Error(`Invalid token value for ${key}`)
      }
      tokens[key] = value
    }
    const terminalTokens = (parsed.terminalTokens && typeof parsed.terminalTokens === 'object' && !Array.isArray(parsed.terminalTokens))
      ? parsed.terminalTokens as Record<string, string>
      : undefined
    const { theme, snapshot } = await themesApi.createTheme({
      id: typeof parsed.id === 'string' ? parsed.id : undefined,
      name: parsed.name.trim(),
      description: typeof parsed.description === 'string' ? parsed.description : undefined,
      baseGround: parsed.baseGround,
      tokens,
      terminalTokens,
      windowBackground: typeof parsed.windowBackground === 'string' ? parsed.windowBackground : undefined,
      activate: true,
    })
    get().applySnapshot(snapshot)
    return theme
  },
}))
