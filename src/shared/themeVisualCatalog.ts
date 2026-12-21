/**
 * Shared Built-in Theme Visual Asset Catalog & Declarative Visuals Sanitizer
 *
 * Used by both server (`src/server/services/themeSpec.ts`, `themeService.ts`,
 * `api/themes.ts`) and desktop (`desktop/src/theme/customThemeRuntime.ts`,
 * `features/themeDiy/*`) so built-in IP mascots, ambient wallpaper presets,
 * uploaded local asset refs (`asset:<id>`), and chrome corner radius presets
 * stay strictly allowlisted and identical across processes.
 */

export type ThemeWallpaperScope = 'canvas' | 'sidebar' | 'both'
export type ThemeWallpaperPosition = 'center' | 'top' | 'bottom' | 'left' | 'right'
export type ThemeMascotPlacement = 'hero' | 'corner' | 'both'
export type ThemeMascotScale = 'sm' | 'md' | 'lg'
export type ThemeRadiusStyle = 'sharp' | 'balanced' | 'soft'

export type ThemeWallpaperConfig = {
  /** Built-in ambient wallpaper preset id or local uploaded asset ref (`asset:<id>`). */
  source: string
  /** Where the wallpaper renders: main canvas, sidebar, or both (default 'canvas'). */
  scope?: ThemeWallpaperScope
  /** Layer opacity (0.04..0.55, default 0.22). */
  opacity?: number
  /** Image blur in px (0..24, default 0). */
  blur?: number
  /** Image focal position for uploaded wallpapers (default 'center'). */
  position?: ThemeWallpaperPosition
}

export type ThemeMascotConfig = {
  /** Built-in mascot id (`claude-fable` | `claude-opus`) or local uploaded asset ref (`asset:<id>`). */
  assetId: string
  /** Where the mascot appears: empty-session hero, canvas bottom-right corner, or both (default 'both'). */
  placement?: ThemeMascotPlacement
  /** Corner companion opacity (0.08..0.95, default 0.36; hero always renders crisp). */
  opacity?: number
  /** Size preset: 'sm' | 'md' | 'lg' (default 'md'). */
  scale?: ThemeMascotScale
}

export type ThemeChromeConfig = {
  /** Global corner-radius feel: 'sharp' (机能直角) | 'balanced' (默认) | 'soft' (柔和萌系). */
  radiusStyle?: ThemeRadiusStyle
  /** Glass surface opacity when a wallpaper is active (0.78..0.98). */
  surfaceOpacity?: number
}

export type CustomThemeVisuals = {
  wallpaper?: ThemeWallpaperConfig | null
  mascot?: ThemeMascotConfig | null
  chrome?: ThemeChromeConfig | null
}

export type BuiltinThemeMascotMeta = {
  id: 'claude-fable' | 'claude-opus'
  name: string
  nameEn: string
  recommendedGround: 'light' | 'dark'
  accentHint: string
  description: string
}

export type BuiltinThemeWallpaperMeta = {
  id: 'starlight-study' | 'warm-atelier' | 'soft-blossom' | 'grid-blueprint'
  name: string
  nameEn: string
  recommendedGround: 'light' | 'dark'
  description: string
}

export const BUILTIN_THEME_MASCOTS: readonly BuiltinThemeMascotMeta[] = [
  {
    id: 'claude-fable',
    name: 'Claude 大小姐（Fable）',
    nameEn: 'Lady Claude (Fable)',
    recommendedGround: 'dark',
    accentHint: '#D4A24C',
    description: '橙红长发、金星皇冠、单片金链眼镜与酒红金边礼服的 Q 版立绘，适合酒红暗夜金星书房或暖金典雅皮肤。',
  },
  {
    id: 'claude-opus',
    name: 'Claude 妹妹（Opus）',
    nameEn: 'Claude Tea Party (Opus)',
    recommendedGround: 'light',
    accentHint: '#C4622D',
    description: '橙波浪长发、雏菊蝴蝶结发卡、半滑金丝眼镜与奶油茶会裙的 Q 版立绘，适合暖纸午后茶会或柔和卡哇伊皮肤。',
  },
] as const

export const BUILTIN_THEME_WALLPAPERS: readonly BuiltinThemeWallpaperMeta[] = [
  {
    id: 'starlight-study',
    name: '星辰书房暗纹',
    nameEn: 'Starlight Study',
    recommendedGround: 'dark',
    description: '暖金与酒红/深蓝星芒柔光晕染叠加细腻星点，绝配暗色书房与 Claude 大小姐主题。',
  },
  {
    id: 'warm-atelier',
    name: '暖纸茶会画室',
    nameEn: 'Warm Atelier',
    recommendedGround: 'light',
    description: '奶油暖光角落晕染叠加细腻手账微点，绝配浅色暖纸护眼与 Claude 妹妹茶会主题。',
  },
  {
    id: 'soft-blossom',
    name: '柔雾樱瓣光晕',
    nameEn: 'Soft Blossom Glow',
    recommendedGround: 'light',
    description: '多层低饱和暖粉/柔杏径向光晕与淡雅几何花纹，绝配卡哇伊软萌浅色皮肤。',
  },
  {
    id: 'grid-blueprint',
    name: '机能网格图纸',
    nameEn: 'Blueprint Grid',
    recommendedGround: 'dark',
    description: '极细科技点阵网格叠加微弱强调色顶光，绝配机能直角与赛博朋克主题。',
  },
] as const

export const BUILTIN_MASCOT_IDS = new Set<string>(BUILTIN_THEME_MASCOTS.map((m) => m.id))
export const BUILTIN_WALLPAPER_IDS = new Set<string>(BUILTIN_THEME_WALLPAPERS.map((w) => w.id))

export const THEME_UPLOADED_ASSET_REF_RE = /^asset:([a-z0-9][a-z0-9_-]{1,63})$/
export const THEME_ASSET_ID_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/

export const RADIUS_STYLE_TOKENS: Readonly<Record<ThemeRadiusStyle, Readonly<Record<string, string>>>> = {
  sharp: {
    '--radius-sm': '2px',
    '--radius-md': '4px',
    '--radius-lg': '6px',
    '--radius-xl': '8px',
    '--radius-card': '6px',
    '--radius-control': '4px',
  },
  balanced: {
    '--radius-sm': '6px',
    '--radius-md': '8px',
    '--radius-lg': '12px',
    '--radius-xl': '14px',
    '--radius-card': '12px',
    '--radius-control': '8px',
  },
  soft: {
    '--radius-sm': '8px',
    '--radius-md': '12px',
    '--radius-lg': '16px',
    '--radius-xl': '20px',
    '--radius-card': '16px',
    '--radius-control': '12px',
  },
}

const VALID_SCOPES = new Set<ThemeWallpaperScope>(['canvas', 'sidebar', 'both'])
const VALID_POSITIONS = new Set<ThemeWallpaperPosition>(['center', 'top', 'bottom', 'left', 'right'])
const VALID_PLACEMENTS = new Set<ThemeMascotPlacement>(['hero', 'corner', 'both'])
const VALID_SCALES = new Set<ThemeMascotScale>(['sm', 'md', 'lg'])
const VALID_RADIUS_STYLES = new Set<ThemeRadiusStyle>(['sharp', 'balanced', 'soft'])

function clampNumber(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return Math.round(Math.min(max, Math.max(min, value)) * 100) / 100
}

export function isValidWallpaperSource(source: unknown): source is string {
  if (typeof source !== 'string') return false
  const trimmed = source.trim()
  return BUILTIN_WALLPAPER_IDS.has(trimmed) || THEME_UPLOADED_ASSET_REF_RE.test(trimmed)
}

export function isValidMascotAssetId(assetId: unknown): assetId is string {
  if (typeof assetId !== 'string') return false
  const trimmed = assetId.trim()
  return BUILTIN_MASCOT_IDS.has(trimmed) || THEME_UPLOADED_ASSET_REF_RE.test(trimmed)
}

export function parseUploadedAssetRef(ref: string): string | null {
  const match = THEME_UPLOADED_ASSET_REF_RE.exec(ref.trim())
  return match?.[1] ?? null
}

export function sanitizeCustomThemeVisuals(raw: unknown): CustomThemeVisuals | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const obj = raw as Record<string, unknown>
  const out: CustomThemeVisuals = {}

  if (obj.wallpaper && typeof obj.wallpaper === 'object' && !Array.isArray(obj.wallpaper)) {
    const wp = obj.wallpaper as Record<string, unknown>
    if (isValidWallpaperSource(wp.source)) {
      const scope = VALID_SCOPES.has(wp.scope as ThemeWallpaperScope)
        ? (wp.scope as ThemeWallpaperScope)
        : undefined
      const opacity = clampNumber(wp.opacity, 0.04, 0.55)
      const blur = clampNumber(wp.blur, 0, 24)
      const position = VALID_POSITIONS.has(wp.position as ThemeWallpaperPosition)
        ? (wp.position as ThemeWallpaperPosition)
        : undefined
      out.wallpaper = {
        source: wp.source.trim(),
        ...(scope ? { scope } : {}),
        ...(opacity !== undefined ? { opacity } : {}),
        ...(blur !== undefined ? { blur } : {}),
        ...(position ? { position } : {}),
      }
    }
  }

  if (obj.mascot && typeof obj.mascot === 'object' && !Array.isArray(obj.mascot)) {
    const m = obj.mascot as Record<string, unknown>
    if (isValidMascotAssetId(m.assetId)) {
      const placement = VALID_PLACEMENTS.has(m.placement as ThemeMascotPlacement)
        ? (m.placement as ThemeMascotPlacement)
        : undefined
      const opacity = clampNumber(m.opacity, 0.08, 0.95)
      const scale = VALID_SCALES.has(m.scale as ThemeMascotScale)
        ? (m.scale as ThemeMascotScale)
        : undefined
      out.mascot = {
        assetId: m.assetId.trim(),
        ...(placement ? { placement } : {}),
        ...(opacity !== undefined ? { opacity } : {}),
        ...(scale ? { scale } : {}),
      }
    }
  }

  if (obj.chrome && typeof obj.chrome === 'object' && !Array.isArray(obj.chrome)) {
    const c = obj.chrome as Record<string, unknown>
    const radiusStyle = VALID_RADIUS_STYLES.has(c.radiusStyle as ThemeRadiusStyle)
      ? (c.radiusStyle as ThemeRadiusStyle)
      : undefined
    const surfaceOpacity = clampNumber(c.surfaceOpacity, 0.78, 0.98)
    if (radiusStyle || surfaceOpacity !== undefined) {
      out.chrome = {
        ...(radiusStyle ? { radiusStyle } : {}),
        ...(surfaceOpacity !== undefined ? { surfaceOpacity } : {}),
      }
    }
  }

  if (!out.wallpaper && !out.mascot && !out.chrome) return undefined
  return out
}

/**
 * Merge a patch `visuals` object onto a base `visuals` object.
 * Passing `{ wallpaper: null }` or `{ mascot: null }` explicitly clears that slot.
 */
export function mergeCustomThemeVisuals(
  base: CustomThemeVisuals | undefined,
  patch: CustomThemeVisuals | undefined,
): CustomThemeVisuals | undefined {
  if (!patch) return sanitizeCustomThemeVisuals(base)
  const merged: Record<string, unknown> = {
    ...(base?.wallpaper ? { wallpaper: base.wallpaper } : {}),
    ...(base?.mascot ? { mascot: base.mascot } : {}),
    ...(base?.chrome ? { chrome: base.chrome } : {}),
  }
  if ('wallpaper' in patch) {
    if (patch.wallpaper === null) delete merged.wallpaper
    else if (patch.wallpaper) merged.wallpaper = { ...(base?.wallpaper ?? {}), ...patch.wallpaper }
  }
  if ('mascot' in patch) {
    if (patch.mascot === null) delete merged.mascot
    else if (patch.mascot) merged.mascot = { ...(base?.mascot ?? {}), ...patch.mascot }
  }
  if ('chrome' in patch) {
    if (patch.chrome === null) delete merged.chrome
    else if (patch.chrome) merged.chrome = { ...(base?.chrome ?? {}), ...patch.chrome }
  }
  return sanitizeCustomThemeVisuals(merged)
}
