import type { CustomThemeVisuals, ThemeBaseGround } from '@/api/themes'
import { THEME_BACKGROUNDS, readStoredDarkTheme, readStoredFollowSystemTheme, readStoredLightTheme } from '@/theme/systemAppearance'
import { sanitizeCustomThemeVisuals } from '../../../src/shared/themeVisualCatalog'

export const CUSTOM_THEME_STYLE_ELEMENT_ID = 'cc-haha-custom-theme'
export const CUSTOM_THEME_OVERLAY_STORAGE_KEY = 'cc-haha-custom-theme-overlay'

export type CustomThemeOverlay = {
  id: string
  baseGround: ThemeBaseGround
  compiledTokens: Record<string, string>
  windowBackground: string
  lightBackground?: string
  darkBackground?: string
  visuals?: CustomThemeVisuals
}

const SAFE_TOKEN_NAME_RE = /^--(?:cc|v6c|color|app|radius)-[a-z0-9-]+$/
const FORBIDDEN_VALUE_RE = /[;{}<>\\]|\/\*|\*\/|url\s*\(|@import|expression\s*\(|javascript:|[\r\n]/i
const HEX6_RE = /^#[0-9a-fA-F]{6}$/

let appliedCustomThemeVisuals: CustomThemeVisuals | null = null
const visualsListeners = new Set<() => void>()

function setAppliedCustomThemeVisuals(next: CustomThemeVisuals | null): void {
  const prevJson = appliedCustomThemeVisuals ? JSON.stringify(appliedCustomThemeVisuals) : ''
  const nextJson = next ? JSON.stringify(next) : ''
  if (prevJson === nextJson) return
  appliedCustomThemeVisuals = next
  for (const listener of visualsListeners) {
    try {
      listener()
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function getAppliedCustomThemeVisuals(): CustomThemeVisuals | null {
  return appliedCustomThemeVisuals
}

export function subscribeAppliedCustomThemeVisuals(listener: () => void): () => void {
  visualsListeners.add(listener)
  return () => {
    visualsListeners.delete(listener)
  }
}

export function buildCustomThemeCss(overlay: CustomThemeOverlay): string {
  const declarations: string[] = []
  for (const [key, value] of Object.entries(overlay.compiledTokens)) {
    if (!SAFE_TOKEN_NAME_RE.test(key)) continue
    if (typeof value !== 'string') continue
    const trimmed = value.trim()
    if (!trimmed || trimmed.length > 320 || FORBIDDEN_VALUE_RE.test(trimmed)) continue
    declarations.push(`  ${key}: ${trimmed};`)
  }
  if (declarations.length === 0) return ''
  // Scope strictly to `html[data-theme][data-custom-theme]` (specificity 0,2,1)
  // so our tokens outrank `[data-theme="dark"]` (0,1,0) when active, yet never
  // leak onto the opposite `data-theme` if `data-theme` flips before teardown.
  const themeAttr = overlay.baseGround === 'dark' ? 'dark' : 'white'
  return `html[data-theme="${themeAttr}"][data-custom-theme] {\n${declarations.join('\n')}\n}\n`
}

export function parseCustomThemeOverlay(raw: string): CustomThemeOverlay | null {
  try {
    const parsed = JSON.parse(raw) as Partial<CustomThemeOverlay>
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      typeof parsed.id !== 'string' ||
      !parsed.id.trim() ||
      (parsed.baseGround !== 'light' && parsed.baseGround !== 'dark') ||
      !parsed.compiledTokens ||
      typeof parsed.compiledTokens !== 'object' ||
      Array.isArray(parsed.compiledTokens) ||
      typeof parsed.windowBackground !== 'string' ||
      !HEX6_RE.test(parsed.windowBackground)
    ) {
      return null
    }
    const sanitizedTokens: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed.compiledTokens)) {
      if (typeof value !== 'string' || !SAFE_TOKEN_NAME_RE.test(key) || FORBIDDEN_VALUE_RE.test(value)) continue
      sanitizedTokens[key] = value.trim()
    }
    if (Object.keys(sanitizedTokens).length === 0) return null
    const sanitizedVisuals = sanitizeCustomThemeVisuals(parsed.visuals)
    return {
      id: parsed.id,
      baseGround: parsed.baseGround,
      compiledTokens: sanitizedTokens,
      windowBackground: parsed.windowBackground,
      ...(typeof parsed.lightBackground === 'string' && HEX6_RE.test(parsed.lightBackground)
        ? { lightBackground: parsed.lightBackground }
        : {}),
      ...(typeof parsed.darkBackground === 'string' && HEX6_RE.test(parsed.darkBackground)
        ? { darkBackground: parsed.darkBackground }
        : {}),
      ...(sanitizedVisuals ? { visuals: sanitizedVisuals } : {}),
    }
  } catch {
    return null
  }
}

export function readCachedCustomThemeOverlay(): CustomThemeOverlay | null {
  try {
    const raw = localStorage.getItem(CUSTOM_THEME_OVERLAY_STORAGE_KEY)
    if (!raw) return null
    return parseCustomThemeOverlay(raw)
  } catch {
    return null
  }
}

export function writeCachedCustomThemeOverlay(overlay: CustomThemeOverlay | null): void {
  try {
    if (!overlay) {
      localStorage.removeItem(CUSTOM_THEME_OVERLAY_STORAGE_KEY)
    } else {
      localStorage.setItem(CUSTOM_THEME_OVERLAY_STORAGE_KEY, JSON.stringify(overlay))
    }
  } catch {
    // localStorage unavailable
  }
}

export function paintCustomThemeOverlay(
  overlay: CustomThemeOverlay | null,
  options?: { persistCache?: boolean; notifyHost?: boolean },
): void {
  if (typeof document === 'undefined') return
  const existing = document.getElementById(CUSTOM_THEME_STYLE_ELEMENT_ID)

  if (!overlay) {
    existing?.remove()
    document.documentElement.removeAttribute('data-custom-theme')
    document.documentElement.removeAttribute('data-custom-wallpaper')
    document.documentElement.style.removeProperty('background')
    setAppliedCustomThemeVisuals(null)
    if (options?.persistCache !== false) {
      writeCachedCustomThemeOverlay(null)
    }
    return
  }

  const css = buildCustomThemeCss(overlay)
  if (!css) {
    existing?.remove()
    document.documentElement.removeAttribute('data-custom-theme')
    document.documentElement.removeAttribute('data-custom-wallpaper')
    setAppliedCustomThemeVisuals(null)
    return
  }

  const styleEl = existing ?? document.createElement('style')
  styleEl.id = CUSTOM_THEME_STYLE_ELEMENT_ID
  styleEl.textContent = css
  if (!existing) {
    document.head.appendChild(styleEl)
  }

  const themeAttr = overlay.baseGround === 'dark' ? 'dark' : 'white'
  document.documentElement.setAttribute('data-theme', themeAttr)
  document.documentElement.setAttribute('data-custom-theme', overlay.id)
  const sanitizedVisuals = sanitizeCustomThemeVisuals(overlay.visuals) ?? null
  if (sanitizedVisuals?.wallpaper) {
    document.documentElement.setAttribute('data-custom-wallpaper', 'true')
  } else {
    document.documentElement.removeAttribute('data-custom-wallpaper')
  }
  setAppliedCustomThemeVisuals(sanitizedVisuals)
  document.documentElement.style.colorScheme = overlay.baseGround
  document.documentElement.style.removeProperty('background')

  if (HEX6_RE.test(overlay.windowBackground)) {
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', overlay.windowBackground)
  }

  if (options?.persistCache !== false) {
    writeCachedCustomThemeOverlay(overlay)
  }

  if (options?.notifyHost !== false && HEX6_RE.test(overlay.windowBackground)) {
    const followSystem = readStoredFollowSystemTheme()
    const lightBackground = overlay.lightBackground && HEX6_RE.test(overlay.lightBackground)
      ? overlay.lightBackground
      : overlay.baseGround === 'light'
        ? overlay.windowBackground
        : THEME_BACKGROUNDS[readStoredLightTheme()]
    const darkBackground = overlay.darkBackground && HEX6_RE.test(overlay.darkBackground)
      ? overlay.darkBackground
      : overlay.baseGround === 'dark'
        ? overlay.windowBackground
        : THEME_BACKGROUNDS[readStoredDarkTheme()]
    void import('@/lib/desktopHost')
      .then(({ desktopHost }) => desktopHost.appearance.setApplied({
        isDark: overlay.baseGround === 'dark',
        background: overlay.windowBackground,
        lightBackground,
        darkBackground,
        followSystem,
      }))
      .catch(() => { /* host channel unavailable */ })
  }
}

export function hydrateCachedCustomThemeOverlay(options?: {
  followSystem?: boolean
  expectedGround?: ThemeBaseGround
}): boolean {
  const cached = readCachedCustomThemeOverlay()
  if (!cached) return false
  if (options?.followSystem && options.expectedGround && cached.baseGround !== options.expectedGround) {
    // OS appearance flipped while the app was closed; do not paint the opposite half's cached overlay.
    paintCustomThemeOverlay(null, { persistCache: false, notifyHost: false })
    return false
  }
  paintCustomThemeOverlay(cached, { persistCache: false, notifyHost: false })
  return true
}

export function subscribeCustomThemeOverlayStorage(onChange: (overlay: CustomThemeOverlay | null) => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const handler = (event: StorageEvent) => {
    if (event.key !== null && event.key !== CUSTOM_THEME_OVERLAY_STORAGE_KEY) return
    onChange(readCachedCustomThemeOverlay())
  }
  window.addEventListener('storage', handler)
  return () => window.removeEventListener('storage', handler)
}
