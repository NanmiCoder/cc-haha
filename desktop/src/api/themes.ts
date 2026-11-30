import { api, getAuthToken, getBaseUrl } from '@/api/client'
import type { PermissionMode, ReasoningEffortLevel } from '@/types/settings'
import type {
  BuiltinThemeMascotMeta,
  BuiltinThemeWallpaperMeta,
  CustomThemeVisuals,
} from '../../../src/shared/themeVisualCatalog'

export type { BuiltinThemeMascotMeta, BuiltinThemeWallpaperMeta, CustomThemeVisuals }

export type UploadedThemeAsset = {
  id: string
  ref: string
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp'
  sizeBytes: number
  createdAt: string
}

export type ThemeBaseGround = 'light' | 'dark'

export type CustomThemeSwatch = {
  sidebar: string
  background: string
  surface: string
  border: string
  borderStrong: string
  text: string
  mutedText: string
  accent: string
}

export type ContrastIssue = {
  pair: string
  fgToken: string
  fg: string
  bgToken: string
  bg: string
  ratio: number
  required: number
  severity: 'error' | 'warning'
  suggestion: string
}

export type ContrastAuditReport = {
  passed: boolean
  checkedPairs: number
  issues: ContrastIssue[]
}

export type CustomThemeItem = {
  schemaVersion: 1
  id: string
  name: string
  description?: string
  baseGround: ThemeBaseGround
  tokens: Record<string, string>
  terminalTokens?: Record<string, string>
  windowBackground: string
  visuals?: CustomThemeVisuals
  swatch: CustomThemeSwatch
  createdAt: string
  updatedAt: string
  compiledTokens: Record<string, string>
  contrast: ContrastAuditReport
}

export type CustomThemeDraft = {
  id?: string
  name: string
  description?: string
  baseGround: ThemeBaseGround
  tokens: Record<string, string>
  terminalTokens?: Record<string, string>
  windowBackground: string
  visuals?: CustomThemeVisuals
  swatch: CustomThemeSwatch
  compiledTokens: Record<string, string>
  contrast: ContrastAuditReport
  updatedAt: string
}

export type CustomThemeActiveState = {
  schemaVersion: 1
  activeCustomThemeId: string | null
  lightCustomThemeId: string | null
  darkCustomThemeId: string | null
}

export type ThemeStateSnapshot = {
  themes: CustomThemeItem[]
  state: CustomThemeActiveState
  preview: CustomThemeDraft | null
  canUndoPreview: boolean
  revision: number
}

export type ThemeDiySession = {
  sessionId: string
  workDir: string
  title: string
  ephemeral: true
  permissionMode?: PermissionMode
  runtimeProviderId?: string | null
  runtimeModelId?: string
  effortLevel?: ReasoningEffortLevel
}

export type SaveThemePayload = {
  id?: string
  name: string
  description?: string
  baseGround: ThemeBaseGround
  tokens: Record<string, string>
  terminalTokens?: Record<string, string>
  windowBackground?: string
  visuals?: CustomThemeVisuals
  activate?: boolean
}

export const themesApi = {
  getAll(): Promise<ThemeStateSnapshot & {
    builtinTokens?: { light: Record<string, string>; dark: Record<string, string> }
    builtinAssets?: { mascots: BuiltinThemeMascotMeta[]; wallpapers: BuiltinThemeWallpaperMeta[] }
    uploadedAssets?: UploadedThemeAsset[]
  }> {
    return api.get('/api/themes')
  },
  preview(payload: {
    id?: string
    name?: string
    description?: string
    baseGround?: ThemeBaseGround
    tokens?: Record<string, string>
    terminalTokens?: Record<string, string>
    windowBackground?: string
    visuals?: CustomThemeVisuals
    patch?: boolean
  }): Promise<{ draft: CustomThemeDraft; snapshot: ThemeStateSnapshot }> {
    return api.post('/api/themes/preview', payload)
  },
  listAssets(): Promise<{
    builtinMascots: BuiltinThemeMascotMeta[]
    builtinWallpapers: BuiltinThemeWallpaperMeta[]
    uploadedAssets: UploadedThemeAsset[]
  }> {
    return api.get('/api/themes/assets')
  },
  async uploadAsset(file: File): Promise<{ asset: UploadedThemeAsset }> {
    const formData = new FormData()
    formData.append('file', file)
    formData.append('name', file.name)
    const token = getAuthToken()
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {}
    const res = await fetch(`${getBaseUrl()}/api/themes/assets`, {
      method: 'POST',
      headers,
      body: formData,
    })
    if (!res.ok) {
      const payload = await res.json().catch(() => null) as { message?: string } | null
      throw new Error(payload?.message || `Asset upload failed (${res.status})`)
    }
    return res.json() as Promise<{ asset: UploadedThemeAsset }>
  },
  deleteAsset(id: string): Promise<{ deleted: boolean; id: string }> {
    return api.delete(`/api/themes/assets/${encodeURIComponent(id)}`)
  },
  undoPreview(): Promise<{ draft: CustomThemeDraft | null; snapshot: ThemeStateSnapshot }> {
    return api.post('/api/themes/preview/undo', {})
  },
  commitPreview(payload?: { id?: string; name?: string; description?: string; activate?: boolean }): Promise<{ theme: CustomThemeItem; snapshot: ThemeStateSnapshot }> {
    return api.post('/api/themes/preview/commit', payload ?? {})
  },
  clearPreview(): Promise<{ snapshot: ThemeStateSnapshot }> {
    return api.post('/api/themes/preview/clear', {})
  },
  saveTheme(id: string, payload: SaveThemePayload): Promise<{ theme: CustomThemeItem; snapshot: ThemeStateSnapshot }> {
    return api.put(`/api/themes/${encodeURIComponent(id)}`, payload)
  },
  createTheme(payload: SaveThemePayload): Promise<{ theme: CustomThemeItem; snapshot: ThemeStateSnapshot }> {
    return api.post('/api/themes', payload)
  },
  setActive(payload: { customThemeId: string | null; scope?: 'active' | 'light' | 'dark'; clearPreview?: boolean }): Promise<{ snapshot: ThemeStateSnapshot }> {
    return api.post('/api/themes/active', payload)
  },
  deleteTheme(id: string): Promise<{ deleted: boolean; id: string; snapshot: ThemeStateSnapshot }> {
    return api.delete(`/api/themes/${encodeURIComponent(id)}`)
  },
  createDiySession(payload?: {
    sessionId?: string
    workDir?: string
    runtimeProviderId?: string | null
    runtimeModelId?: string
    effortLevel?: ReasoningEffortLevel
  }): Promise<ThemeDiySession> {
    return api.post('/api/themes/diy-session', payload ?? {})
  },
  closeDiySession(sessionId: string): Promise<{ sessionId: string; closed: boolean }> {
    return api.delete(`/api/themes/diy-session/${encodeURIComponent(sessionId)}`)
  },
}
