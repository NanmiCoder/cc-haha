import { create } from 'zustand'
import {
  themesApi,
  type CustomThemeActiveState,
  type CustomThemeDraft,
  type CustomThemeItem,
  type CustomThemeVisuals,
  type ThemeStateSnapshot,
  type UploadedThemeAsset,
} from '@/api/themes'
import { sanitizeCustomThemeVisuals } from '../../../src/shared/themeVisualCatalog'
import { getBuiltinThemeSkin, type BuiltinThemeSkinId } from '../../../src/shared/themeBuiltinSkins'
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
import {
  registerSideChatSession,
  THEME_DIY_PARENT_SENTINEL,
  unregisterSideChatSession,
} from '@/lib/sideChatSessions'
import { resolveDefaultRuntimeSelection, resolveProviderRuntimeModelId } from '@/lib/runtimeSelection'
import { readAntigravityLastSelection, readLastComposerEngine } from '@/lib/antigravityPreferences'
import { ANTIGRAVITY_ACP_DEFAULT_MODEL_ID, ANTIGRAVITY_ACP_PROVIDER_ID } from '@/constants/antigravityAcp'
import { getDesktopHost } from '@/lib/desktopHost'
import { isDesktopRuntime } from '@/lib/desktopRuntime'
import { isTouchH5Document } from '@/lib/touchH5'
import { isDarkTheme, type PermissionMode, type ThemeMode } from '@/types/settings'

export const THEME_STATE_BROADCAST_CHANNEL = 'cc-haha-theme-state'

type ThemeStateBroadcastMessage = {
  type: 'theme_state_snapshot'
  snapshot: ThemeStateSnapshot
}

function isThemeStateSnapshot(value: unknown): value is ThemeStateSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const candidate = value as Partial<ThemeStateSnapshot>
  return (
    Array.isArray(candidate.themes) &&
    Boolean(candidate.state && typeof candidate.state === 'object' && !Array.isArray(candidate.state)) &&
    typeof candidate.revision === 'number' &&
    Number.isFinite(candidate.revision) &&
    typeof candidate.canUndoPreview === 'boolean' &&
    (candidate.preview === null || (typeof candidate.preview === 'object' && !Array.isArray(candidate.preview)))
  )
}

let sharedBroadcastChannel: BroadcastChannel | null = null
let sharedBroadcastRefs = 0

function ensureSharedBroadcastChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null
  if (sharedBroadcastChannel) return sharedBroadcastChannel
  try {
    const channel = new BroadcastChannel(THEME_STATE_BROADCAST_CHANNEL)
    channel.onmessage = (event: MessageEvent<unknown>) => {
      const data = event.data as Partial<ThemeStateBroadcastMessage> | null | undefined
      if (!data || typeof data !== 'object' || data.type !== 'theme_state_snapshot') return
      if (!isThemeStateSnapshot(data.snapshot)) return
      useCustomThemeStore.getState().applySnapshot(data.snapshot, { broadcast: false })
    }
    sharedBroadcastChannel = channel
    return channel
  } catch {
    return null
  }
}

function postThemeStateBroadcast(snapshot: ThemeStateSnapshot): void {
  if (snapshot.revision <= 0) return
  const channel = ensureSharedBroadcastChannel()
  if (!channel) return
  try {
    const message: ThemeStateBroadcastMessage = {
      type: 'theme_state_snapshot',
      snapshot,
    }
    channel.postMessage(message)
  } catch {
    // BroadcastChannel unavailable or closed
  }
}

export function attachThemeStateBroadcastSync(): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {}
  sharedBroadcastRefs += 1
  ensureSharedBroadcastChannel()
  let released = false
  return () => {
    if (released) return
    released = true
    sharedBroadcastRefs = Math.max(0, sharedBroadcastRefs - 1)
    if (sharedBroadcastRefs === 0 && sharedBroadcastChannel) {
      try {
        sharedBroadcastChannel.close()
      } catch {
        // Ignore close errors
      }
      sharedBroadcastChannel = null
    }
  }
}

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
  uploadedAssets: UploadedThemeAsset[]

  loadThemes: () => Promise<void>
  uploadThemeAsset: (file: File) => Promise<UploadedThemeAsset>
  applySnapshot: (snapshot: ThemeStateSnapshot, options?: { broadcast?: boolean }) => void
  syncAppliedOverlay: () => void
  setPreviewEnabled: (enabled: boolean) => void
  openStudio: (options?: {
    editThemeId?: string
    builtinSkinId?: BuiltinThemeSkinId
    initialPrompt?: string
    preferWindow?: boolean
  }) => Promise<void>
  previewBuiltinSkin: (skinId: BuiltinThemeSkinId, locale?: string) => Promise<void>
  applyBuiltinSkin: (skinId: BuiltinThemeSkinId, scope?: 'active' | 'light' | 'dark', locale?: string) => Promise<void>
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
  importThemePack: (file: File, options?: { name?: string; id?: string; activate?: boolean }) => Promise<CustomThemeItem>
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
      ...(store.preview.visuals ? { visuals: store.preview.visuals } : {}),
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
    ...(found.visuals ? { visuals: found.visuals } : {}),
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
  const antigravity = providers.antigravity
  const antigravityAvailable = Boolean(
    antigravity &&
    antigravity.status !== 'not_installed' &&
    providers.antigravityEnabled,
  )
  const selection = resolveDefaultRuntimeSelection(
    providers.activeId,
    settings.activeProviderName,
    providers.providers,
    settings.currentModel?.id,
  )
  const prefersAntigravity = selection.providerId === ANTIGRAVITY_ACP_PROVIDER_ID || readLastComposerEngine() === 'antigravity'
  if (antigravityAvailable && prefersAntigravity) {
    const saved = readAntigravityLastSelection()
    const availableIds = new Set((antigravity?.models ?? []).map((model) => model.id))
    const savedValid = saved && (availableIds.size === 0 || availableIds.has(saved.modelId)) ? saved : null
    const modelId =
      savedValid?.modelId ||
      antigravity?.currentModelId ||
      antigravity?.models[0]?.id ||
      ANTIGRAVITY_ACP_DEFAULT_MODEL_ID
    const modelInfo = antigravity?.models.find((model) => model.id === modelId)
    const supported = modelInfo?.supportedReasoningEfforts
    const rawEffort = savedValid?.effortLevel ?? modelInfo?.defaultReasoningEffort ?? antigravity?.currentEffortLevel
    const effortLevel = rawEffort && (!supported || supported.includes(rawEffort))
      ? rawEffort
      : supported?.[0]
    return {
      providerId: ANTIGRAVITY_ACP_PROVIDER_ID,
      modelId,
      ...(effortLevel ? { effortLevel } : {}),
    }
  }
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

function resolveThemeDiyPermissionMode(
  configuredMode: PermissionMode | undefined,
  providerId: string | null | undefined,
): PermissionMode {
  let mode: PermissionMode
  if (configuredMode === 'auto' || configuredMode === 'bypassPermissions' || configuredMode === 'dontAsk') {
    mode = configuredMode
  } else {
    mode = 'bypassPermissions'
  }
  if (providerId === ANTIGRAVITY_ACP_PROVIDER_ID && mode === 'dontAsk') {
    return 'bypassPermissions'
  }
  return mode
}

async function ensureDiySessionInternal(
  get: () => CustomThemeStore,
  set: (partial: Partial<CustomThemeStore>) => void,
  preferredSelection?: ReturnType<typeof resolveThemeDiyRuntimeSelection>,
  preferredPermissionMode?: PermissionMode,
): Promise<string> {
  const existing = get().diySessionId
  if (existing && useSideChatStore.getState().entries[existing]) {
    return existing
  }
  if (creatingSessionPromise) return creatingSessionPromise

  set({ diySessionLoading: true, diySessionError: null })
  creatingSessionPromise = (async () => {
    const selection = preferredSelection ?? resolveThemeDiyRuntimeSelection()
    const permissionMode = preferredPermissionMode
      ? (selection.providerId === ANTIGRAVITY_ACP_PROVIDER_ID && preferredPermissionMode === 'dontAsk'
          ? 'bypassPermissions'
          : preferredPermissionMode)
      : resolveThemeDiyPermissionMode(useSettingsStore.getState().permissionMode, selection.providerId)
    const created = await themesApi.createDiySession({
      permissionMode,
      runtimeProviderId: selection.providerId,
      runtimeModelId: selection.modelId,
      ...(selection.effortLevel ? { effortLevel: selection.effortLevel } : {}),
    })

    registerSideChatSession(created.sessionId, THEME_DIY_PARENT_SENTINEL, created.workDir)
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
          permissionMode: created.permissionMode ?? permissionMode,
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
  uploadedAssets: [],

  loadThemes: async () => {
    if (get().loading) return
    set({ loading: true })
    try {
      const snapshot = await themesApi.getAll()
      get().applySnapshot(snapshot)
      set({
        loaded: true,
        loading: false,
        ...(Array.isArray(snapshot.uploadedAssets) ? { uploadedAssets: snapshot.uploadedAssets } : {}),
      })
    } catch {
      set({ loading: false })
    }
  },

  uploadThemeAsset: async (file) => {
    const { asset } = await themesApi.uploadAsset(file)
    set((s) => ({
      uploadedAssets: [asset, ...s.uploadedAssets.filter((item) => item.id !== asset.id)],
    }))
    return asset
  },

  applySnapshot: (snapshot, options) => {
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
    if (options?.broadcast !== false) {
      postThemeStateBroadcast(snapshot)
    }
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
    const inStandaloneWindow = typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('themeDiyWindow') === '1'
    const isMobileH5 = !isDesktopRuntime() && (
      isTouchH5Document() ||
      (typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(max-width: 767px)').matches)
    )
    const shouldOpenWindow = options?.preferWindow !== false &&
      !inStandaloneWindow &&
      !isMobileH5 &&
      !options?.initialPrompt?.trim()

    if (!get().loaded) {
      void get().loadThemes()
    }

    const editTheme = options?.editThemeId
      ? get().themes.find((item) => item.id === options.editThemeId)
      : undefined
    const builtinSkin = !editTheme && options?.builtinSkinId
      ? getBuiltinThemeSkin(options.builtinSkinId)
      : undefined
    const seedEditPreview = async () => {
      if (editTheme) {
        try {
          const { snapshot } = await themesApi.preview({
            id: editTheme.id,
            name: editTheme.name,
            description: editTheme.description,
            baseGround: editTheme.baseGround,
            tokens: editTheme.tokens,
            terminalTokens: editTheme.terminalTokens,
            windowBackground: editTheme.windowBackground,
            ...(editTheme.visuals ? { visuals: editTheme.visuals } : {}),
          })
          get().applySnapshot(snapshot)
        } catch {
          // Continue opening studio even if loading edit preview failed
        }
        return
      }
      if (builtinSkin) {
        try {
          const locale = useSettingsStore.getState().locale
          await get().previewBuiltinSkin(builtinSkin.id, locale)
        } catch {
          // Continue opening studio even if seeding built-in skin preview failed
        }
      }
    }

    // Invoke openThemeDiyWindow BEFORE any network await so Web browsers preserve
    // transient user activation for window.open().
    if (shouldOpenWindow) {
      const openWindowPromise = getDesktopHost().window.openThemeDiyWindow()
      const previewPromise = seedEditPreview()
      try {
        await openWindowPromise
        await previewPromise
        if (get().studioOpen) {
          get().closeStudio()
        }
        return
      } catch {
        await previewPromise
        // Fall back to in-page drawer when standalone window is unavailable or blocked
      }
    } else {
      await seedEditPreview()
    }

    set({ studioOpen: true })
    try {
      const sessionId = await ensureDiySessionInternal(get, set)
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
    const currentId = get().diySessionId
    const preserved = currentId ? useSessionRuntimeStore.getState().selections[currentId] : undefined
    const preservedPermissionMode = currentId
      ? (useChatStore.getState().sessions[currentId]?.permissionMode ??
          useSideChatStore.getState().entries[currentId]?.permissionMode)
      : undefined
    await get().disposeDiySession()
    await ensureDiySessionInternal(
      get,
      set,
      preserved
        ? {
            providerId: preserved.providerId,
            modelId: preserved.modelId,
            ...(preserved.effortLevel ? { effortLevel: preserved.effortLevel } : {}),
          }
        : undefined,
      preservedPermissionMode,
    )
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
    const visuals: CustomThemeVisuals | undefined = sanitizeCustomThemeVisuals(parsed.visuals)
    const { theme, snapshot } = await themesApi.createTheme({
      id: typeof parsed.id === 'string' ? parsed.id : undefined,
      name: parsed.name.trim(),
      description: typeof parsed.description === 'string' ? parsed.description : undefined,
      baseGround: parsed.baseGround,
      tokens,
      terminalTokens,
      windowBackground: typeof parsed.windowBackground === 'string' ? parsed.windowBackground : undefined,
      ...(visuals ? { visuals } : {}),
      activate: true,
    })
    get().applySnapshot(snapshot)
    return theme
  },

  previewBuiltinSkin: async (skinId, locale) => {
    const preset = getBuiltinThemeSkin(skinId)
    if (!preset) return
    const useEnglish = locale === 'en'
    const { snapshot } = await themesApi.preview({
      id: preset.id,
      name: useEnglish ? preset.nameEn : preset.name,
      description: useEnglish ? preset.descriptionEn : preset.description,
      baseGround: preset.baseGround,
      tokens: preset.tokens,
      windowBackground: preset.windowBackground,
      visuals: preset.visuals,
    })
    set({ previewEnabled: true })
    get().applySnapshot(snapshot)
  },

  applyBuiltinSkin: async (skinId, scope = 'active', locale) => {
    const preset = getBuiltinThemeSkin(skinId)
    if (!preset) return
    const existing = get().themes.find((item) => item.id === preset.id)
    if (existing) {
      await get().selectCustomTheme(existing.id, scope)
      return
    }
    const useEnglish = locale === 'en'
    const { theme, snapshot } = await themesApi.createTheme({
      id: preset.id,
      name: useEnglish ? preset.nameEn : preset.name,
      description: useEnglish ? preset.descriptionEn : preset.description,
      baseGround: preset.baseGround,
      tokens: preset.tokens,
      windowBackground: preset.windowBackground,
      visuals: preset.visuals,
      activate: scope === 'active',
    })
    get().applySnapshot(snapshot)
    if (scope !== 'active') {
      await get().selectCustomTheme(theme.id, scope)
    } else {
      const ui = useUIStore.getState()
      const mode: ThemeMode = theme.baseGround === 'dark' ? 'dark' : 'white'
      if (ui.followSystemTheme && ui.theme !== mode) {
        ui.setFollowSystemTheme(false)
        ui.setTheme(mode)
      }
    }
  },

  importThemePack: async (file, options) => {
    const { theme, snapshot } = await themesApi.importSkinPack(file, options)
    const ui = useUIStore.getState()
    const importedMode: ThemeMode = theme.baseGround === 'dark' ? 'dark' : 'white'
    if (options?.activate !== false && ui.followSystemTheme && ui.theme !== importedMode) {
      ui.setFollowSystemTheme(false)
      ui.setTheme(importedMode)
    }
    get().applySnapshot(snapshot)
    return theme
  },
}))
