/**
 * Declarative Custom Theme Specification, Token Compiler & WCAG Contrast Auditor
 *
 * Abstracts CC-Haha's single-layer source token system (`desktop/src/theme/globals.css`)
 * into a safe, allowlisted schema so users and AI agents can author custom themes
 * without touching application CSS or injecting arbitrary rules.
 */

import {
  RADIUS_STYLE_TOKENS,
  sanitizeCustomThemeVisuals,
  type CustomThemeVisuals,
} from '../../shared/themeVisualCatalog.js'

export type { CustomThemeVisuals }

export const CUSTOM_THEME_SCHEMA_VERSION = 1 as const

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

export type CustomThemeDefinition = {
  schemaVersion: typeof CUSTOM_THEME_SCHEMA_VERSION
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

export type CustomThemeInput = {
  id?: string
  name: string
  description?: string
  baseGround: ThemeBaseGround
  tokens: Record<string, string>
  terminalTokens?: Record<string, string>
  windowBackground?: string
  visuals?: CustomThemeVisuals
}

export type CustomThemeActiveState = {
  schemaVersion: typeof CUSTOM_THEME_SCHEMA_VERSION
  /** Active custom theme id when followSystem is off (null = built-in white/dark). */
  activeCustomThemeId: string | null
  /** Optional custom theme id used for light mode when followSystem is on. */
  lightCustomThemeId: string | null
  /** Optional custom theme id used for dark mode when followSystem is on. */
  darkCustomThemeId: string | null
}

export type CompiledCustomTheme = {
  baseGround: ThemeBaseGround
  tokens: Record<string, string>
  terminalTokens: Record<string, string>
  compiledTokens: Record<string, string>
  windowBackground: string
  visuals?: CustomThemeVisuals
  swatch: CustomThemeSwatch
  contrast: ContrastAuditReport
}

export type ThemeStateSnapshot = {
  themes: Array<CustomThemeDefinition & { compiledTokens: Record<string, string>; contrast: ContrastAuditReport }>
  state: CustomThemeActiveState
  preview: CustomThemeDraft | null
  canUndoPreview: boolean
  revision: number
}

// ============================================================================
// Baseline Source Tokens (mirrored from desktop/src/theme/globals.css)
// ============================================================================

export const BUILTIN_LIGHT_SOURCE_TOKENS: Readonly<Record<string, string>> = {
  '--cc-bg': '#FFFFFF',
  '--cc-paper': '#FFFFFF',
  '--cc-s0': '#F6F6F6',
  '--cc-s1': '#EFEFEF',
  '--cc-s2': '#FAFAFA',
  '--cc-user-msg': '#F4F4F4',
  '--cc-bd': '#E8E8E8',
  '--cc-bd2': '#D4D4D4',
  '--cc-bd-strong': '#737373',
  '--cc-tab-edge': '#CFCFCF',
  '--cc-tab-sep': '#DFDFDF',
  '--cc-t1': '#1A1C1F',
  '--cc-t2': '#4E4E4E',
  '--cc-t3': '#666666',
  '--cc-ac': '#0169CC',
  '--cc-ac2': '#0055A6',
  '--cc-ac-soft': '#EBF5FF',
  '--cc-ac-soft-hover': '#D9ECFF',
  '--cc-ac-border': '#B3D7FF',
  '--cc-ac-ink': '#0157AD',
  '--cc-on-ac': '#FFFFFF',
  '--cc-ok': '#008A36',
  '--cc-ok-soft': '#EBF7F0',
  '--cc-ok-ink': '#00692A',
  '--cc-wn': '#B8470B',
  '--cc-wn-soft': '#FDF2EB',
  '--cc-wn-ink': '#923B0F',
  '--cc-er': '#BA2623',
  '--cc-er-soft': '#FDF0F0',
  '--cc-er-soft-hover': '#F9DADA',
  '--cc-er-ink': '#911E1B',
  '--cc-info': '#0169CC',
  '--cc-info-soft': '#EBF5FF',
  '--cc-info-ink': '#0157AD',
  '--cc-teal': '#1F6F68',
  '--cc-teal-soft': '#EEF6F5',
  '--cc-teal-border': '#C2DAD7',
  '--cc-teal-icon': '#E5F1EF',
  '--cc-diff-add': '#ECF8F0',
  '--cc-diff-add-gutter': '#DDF3E4',
  '--cc-diff-add-word': '#C6EAD1',
  '--cc-diff-del': '#FDF0F0',
  '--cc-diff-del-gutter': '#FADEDE',
  '--cc-diff-del-word': '#F6C8C8',
  '--cc-diff-mark': '#FAF4E6',
  '--cc-diff-mark-gutter': '#F3E7CC',
  '--cc-code': '#F3F3F3',
  '--cc-heat-0': '#EDEDED',
  '--cc-heat-1': '#CCE4FA',
  '--cc-heat-2': '#8FC2F2',
  '--cc-heat-3': '#479AE6',
  '--cc-heat-4': '#0169CC',
  '--cc-series-1': '#058D85',
  '--cc-series-2': '#86412C',
  '--cc-series-3': '#5066A3',
  '--cc-series-4': '#99732B',
  '--cc-series-5': '#A6A6A6',
  '--cc-shadow-card': '0 1px 2px rgba(0, 0, 0, 0.04)',
  '--cc-shadow-composer': '0 2px 10px rgba(0, 0, 0, 0.05), 0 0 0 1px rgba(0, 0, 0, 0.06)',
  '--cc-shadow-overlay': '0 10px 30px rgba(0, 0, 0, 0.09), 0 2px 8px rgba(0, 0, 0, 0.04)',
  '--cc-bg-rgb': '255, 255, 255',
  '--cc-paper-rgb': '255, 255, 255',
  '--cc-s1-rgb': '239, 239, 239',
  '--cc-t1-rgb': '26, 28, 31',
  '--cc-t2-rgb': '78, 78, 78',
  '--cc-bd2-rgb': '212, 212, 212',
  '--cc-ac-rgb': '1, 105, 204',
  '--cc-er-rgb': '186, 38, 35',
  '--cc-scrim-rgb': '13, 13, 13',
}

export const BUILTIN_DARK_SOURCE_TOKENS: Readonly<Record<string, string>> = {
  '--cc-bg': '#181818',
  '--cc-paper': '#181818',
  '--cc-s0': '#131313',
  '--cc-s1': '#282828',
  '--cc-s2': '#212121',
  '--cc-user-msg': '#242424',
  '--cc-bd': '#2B2B2B',
  '--cc-bd2': '#3D3D3D',
  '--cc-bd-strong': '#7E7E7E',
  '--cc-tab-edge': '#353535',
  '--cc-tab-sep': '#282828',
  '--cc-t1': '#DFDFDF',
  '--cc-t2': '#B4B4B4',
  '--cc-t3': '#969696',
  '--cc-ac': '#339CFF',
  '--cc-ac2': '#66B5FF',
  '--cc-ac-soft': '#16273A',
  '--cc-ac-soft-hover': '#1E344D',
  '--cc-ac-border': '#2B4E73',
  '--cc-ac-ink': '#83C3FF',
  '--cc-on-ac': '#141414',
  '--cc-ok': '#40C977',
  '--cc-ok-soft': '#16291E',
  '--cc-ok-ink': '#5DD68D',
  '--cc-wn': '#FF8549',
  '--cc-wn-soft': '#2E1F16',
  '--cc-wn-ink': '#FFA06E',
  '--cc-er': '#FA423E',
  '--cc-er-soft': '#2F1919',
  '--cc-er-soft-hover': '#422222',
  '--cc-er-ink': '#FF807D',
  '--cc-info': '#66B5FF',
  '--cc-info-soft': '#16273A',
  '--cc-info-ink': '#83C3FF',
  '--cc-teal': '#6BCAC0',
  '--cc-teal-soft': '#172625',
  '--cc-teal-border': '#2D4D4A',
  '--cc-teal-icon': '#1E3331',
  '--cc-diff-add': '#16271D',
  '--cc-diff-add-gutter': '#1C3325',
  '--cc-diff-add-word': '#23422F',
  '--cc-diff-del': '#2D1919',
  '--cc-diff-del-gutter': '#3B2020',
  '--cc-diff-del-word': '#4C2828',
  '--cc-diff-mark': '#2A2316',
  '--cc-diff-mark-gutter': '#362D1C',
  '--cc-code': '#222222',
  '--cc-heat-0': '#282828',
  '--cc-heat-1': '#1A3452',
  '--cc-heat-2': '#1F538A',
  '--cc-heat-3': '#2675C7',
  '--cc-heat-4': '#339CFF',
  '--cc-series-1': '#35A69D',
  '--cc-series-2': '#AD644E',
  '--cc-series-3': '#6177B6',
  '--cc-series-4': '#99732B',
  '--cc-series-5': '#ADADAD',
  '--cc-shadow-card': '0 1px 0 rgba(255, 255, 255, 0.04), 0 1px 3px rgba(0, 0, 0, 0.28)',
  '--cc-shadow-composer': '0 2px 10px rgba(0, 0, 0, 0.28), 0 0 0 1px rgba(255, 255, 255, 0.06)',
  '--cc-shadow-overlay': '0 14px 36px rgba(0, 0, 0, 0.44), 0 0 0 1px rgba(255, 255, 255, 0.07)',
  '--cc-bg-rgb': '24, 24, 24',
  '--cc-paper-rgb': '24, 24, 24',
  '--cc-s1-rgb': '40, 40, 40',
  '--cc-t1-rgb': '223, 223, 223',
  '--cc-t2-rgb': '180, 180, 180',
  '--cc-bd2-rgb': '61, 61, 61',
  '--cc-ac-rgb': '51, 156, 255',
  '--cc-er-rgb': '250, 66, 62',
  '--cc-scrim-rgb': '0, 0, 0',
}

// ============================================================================
// Token Allowlists & Strict Safety Validation
// ============================================================================

const RGB_TRIPLET_TOKENS = new Set([
  '--cc-bg-rgb',
  '--cc-paper-rgb',
  '--cc-s1-rgb',
  '--cc-t1-rgb',
  '--cc-t2-rgb',
  '--cc-bd2-rgb',
  '--cc-ac-rgb',
  '--cc-er-rgb',
  '--cc-scrim-rgb',
])

const SHADOW_TOKENS = new Set([
  '--cc-shadow-card',
  '--cc-shadow-composer',
  '--cc-shadow-overlay',
  '--v6c-field-ring',
  '--v6c-row-highlight-shadow',
  '--v6c-send-shadow',
  '--v6c-send-shadow-pressed',
  '--v6c-ring-running',
  '--v6c-ring-waiting',
  '--v6c-ring-success',
  '--v6c-ring-error',
])

const GRADIENT_CAPABLE_TOKENS = new Set([
  '--v6c-wall',
  '--v6c-seal-wash',
])

const V6C_CHROME_TOKENS = [
  '--v6c-wall',
  '--v6c-wall-base',
  '--v6c-raised-fill',
  '--v6c-raised-fill-hover',
  '--v6c-field-fill',
  '--v6c-field-ring',
  '--v6c-track-fill',
  '--v6c-row-highlight',
  '--v6c-row-highlight-shadow',
  '--v6c-send-fill',
  '--v6c-send-fill-hover',
  '--v6c-send-fill-pressed',
  '--v6c-send-fg',
  '--v6c-send-shadow',
  '--v6c-send-shadow-pressed',
  '--v6c-seal-wash',
  '--v6c-ring-running',
  '--v6c-ring-waiting',
  '--v6c-ring-success',
  '--v6c-ring-error',
] as const

const GLASS_AND_SURFACE_TOKENS = [
  '--color-surface-glass',
  '--color-surface-dialog-glass',
  '--color-surface-composer-glass',
  '--color-sidebar-glass',
  '--color-surface-glass-border',
  '--color-surface-dialog',
  '--app-scrollbar-thumb',
  '--app-scrollbar-thumb-hover',
] as const

const SYNTAX_TOKENS = [
  '--color-code-comment',
  '--color-code-string',
  '--color-code-keyword',
  '--color-code-function',
  '--color-code-number',
  '--color-code-property',
  '--color-code-type',
  '--color-code-parameter',
  '--color-code-punctuation',
  '--color-diff-syntax-comment',
  '--color-diff-syntax-string',
  '--color-diff-syntax-number',
  '--color-diff-syntax-regexp',
  '--color-diff-syntax-keyword',
  '--color-diff-syntax-variable',
  '--color-diff-syntax-parameter',
  '--color-diff-syntax-property',
  '--color-diff-syntax-function',
  '--color-diff-syntax-type',
  '--color-diff-syntax-punctuation',
] as const

export const ALLOWED_TERMINAL_TOKENS = new Set<string>([
  '--color-terminal-header',
  '--color-terminal-bg',
  '--color-terminal-border',
  '--color-terminal-fg',
  '--color-terminal-cursor',
  '--color-terminal-selection',
  '--color-terminal-muted',
  '--color-terminal-accent',
  '--color-terminal-danger',
  '--color-terminal-warning',
  '--color-terminal-ansi-black',
  '--color-terminal-ansi-red',
  '--color-terminal-ansi-green',
  '--color-terminal-ansi-yellow',
  '--color-terminal-ansi-blue',
  '--color-terminal-ansi-magenta',
  '--color-terminal-ansi-cyan',
  '--color-terminal-ansi-white',
  '--color-terminal-ansi-bright-black',
  '--color-terminal-ansi-bright-red',
  '--color-terminal-ansi-bright-green',
  '--color-terminal-ansi-bright-yellow',
  '--color-terminal-ansi-bright-blue',
  '--color-terminal-ansi-bright-magenta',
  '--color-terminal-ansi-bright-cyan',
  '--color-terminal-ansi-bright-white',
])

const RADIUS_TOKENS = new Set<string>([
  '--radius-sm',
  '--radius-md',
  '--radius-lg',
  '--radius-xl',
  '--radius-card',
  '--radius-control',
])

export const ALLOWED_THEME_TOKENS = new Set<string>([
  ...Object.keys(BUILTIN_LIGHT_SOURCE_TOKENS),
  ...V6C_CHROME_TOKENS,
  ...GLASS_AND_SURFACE_TOKENS,
  ...SYNTAX_TOKENS,
  ...ALLOWED_TERMINAL_TOKENS,
  ...RADIUS_TOKENS,
])

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/
const HEX6_RE = /^#[0-9a-fA-F]{6}$/
const RGB_FUNC_RE = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(0|1|0?\.\d+))?\s*\)$/i
const RGB_TRIPLET_RE = /^\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*$/
const SAFE_RADIUS_RE = /^(?:0|[1-9]\d{0,1}(?:\.\d{1,2})?px)$/i
const FORBIDDEN_CSS_CHARS_RE = /[;{}<>\\]|\/\*|\*\/|url\s*\(|@import|expression\s*\(|javascript:|[\r\n]/i
const SAFE_SHADOW_RE = /^(?:none|(?:(?:inset\s+)?(?:-?\d+(?:\.\d+)?(?:px|rem|em)?\s+){2,4}(?:#[0-9a-fA-F]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)))(?:\s*,\s*(?:(?:inset\s+)?(?:-?\d+(?:\.\d+)?(?:px|rem|em)?\s+){2,4}(?:#[0-9a-fA-F]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\))))*)$/i
const SAFE_GRADIENT_RE = /^(?:linear-gradient|radial-gradient)\([0-9a-zA-Z#(),.%\s-]+\)$/i

function isValidRgbChannel(n: number): boolean {
  return Number.isInteger(n) && n >= 0 && n <= 255
}

export function isValidColorValue(value: string): boolean {
  const trimmed = value.trim()
  if (FORBIDDEN_CSS_CHARS_RE.test(trimmed)) return false
  if (HEX_COLOR_RE.test(trimmed)) return true
  const rgbMatch = trimmed.match(RGB_FUNC_RE)
  if (!rgbMatch) return false
  const r = Number(rgbMatch[1])
  const g = Number(rgbMatch[2])
  const b = Number(rgbMatch[3])
  const a = rgbMatch[4] === undefined ? 1 : Number(rgbMatch[4])
  return isValidRgbChannel(r) && isValidRgbChannel(g) && isValidRgbChannel(b) && Number.isFinite(a) && a >= 0 && a <= 1
}

export function isValidThemeTokenValue(key: string, value: string): boolean {
  if (!ALLOWED_THEME_TOKENS.has(key)) return false
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 320 || FORBIDDEN_CSS_CHARS_RE.test(trimmed)) return false

  if (RGB_TRIPLET_TOKENS.has(key)) {
    const match = trimmed.match(RGB_TRIPLET_RE)
    if (!match) return false
    return isValidRgbChannel(Number(match[1])) && isValidRgbChannel(Number(match[2])) && isValidRgbChannel(Number(match[3]))
  }

  if (SHADOW_TOKENS.has(key)) {
    return SAFE_SHADOW_RE.test(trimmed)
  }

  if (GRADIENT_CAPABLE_TOKENS.has(key)) {
    return isValidColorValue(trimmed) || SAFE_GRADIENT_RE.test(trimmed)
  }

  if (RADIUS_TOKENS.has(key)) {
    return SAFE_RADIUS_RE.test(trimmed)
  }

  return isValidColorValue(trimmed)
}

const RESERVED_THEME_IDS = new Set([
  'white',
  'dark',
  'preview',
  'state',
  'active',
  'assets',
  'import-pack',
  'diy-session',
])

export function normalizeThemeId(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  if (!slug || RESERVED_THEME_IDS.has(slug)) {
    return `custom-${Date.now().toString(36)}`
  }
  return slug
}

// ============================================================================
// Color Math & WCAG 2.1 Contrast (aligned with desktop/src/theme/contrast.test.ts)
// ============================================================================

export type RGBA = { r: number; g: number; b: number; a: number }

export function parseColor(raw: string): RGBA | null {
  const s = raw.trim()
  if (s.startsWith('#')) {
    const hex = s.slice(1)
    if (hex.length === 3 && /^[0-9a-fA-F]{3}$/.test(hex)) {
      return {
        r: parseInt(hex[0]! + hex[0]!, 16),
        g: parseInt(hex[1]! + hex[1]!, 16),
        b: parseInt(hex[2]! + hex[2]!, 16),
        a: 1,
      }
    }
    if (hex.length === 6 && /^[0-9a-fA-F]{6}$/.test(hex)) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
        a: 1,
      }
    }
    if (hex.length === 8 && /^[0-9a-fA-F]{8}$/.test(hex)) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
        a: parseInt(hex.slice(6, 8), 16) / 255,
      }
    }
    return null
  }
  const match = s.match(RGB_FUNC_RE)
  if (!match) return null
  return {
    r: Number(match[1]),
    g: Number(match[2]),
    b: Number(match[3]),
    a: match[4] === undefined ? 1 : Number(match[4]),
  }
}

export function toHex6(color: RGBA): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)))
  const hex = (n: number) => clamp(n).toString(16).padStart(2, '0').toUpperCase()
  return `#${hex(color.r)}${hex(color.g)}${hex(color.b)}`
}

export function toRgbTriplet(color: RGBA): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)))
  return `${clamp(color.r)}, ${clamp(color.g)}, ${clamp(color.b)}`
}

export function mixColor(a: RGBA, b: RGBA, weightB: number): RGBA {
  const w = Math.max(0, Math.min(1, weightB))
  return {
    r: Math.round(a.r * (1 - w) + b.r * w),
    g: Math.round(a.g * (1 - w) + b.g * w),
    b: Math.round(a.b * (1 - w) + b.b * w),
    a: 1,
  }
}

export function flattenColor(fg: RGBA, bg: RGBA): RGBA {
  const a = fg.a
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  }
}

export function relativeLuminance(c: RGBA): number {
  const lin = (channel: number) => {
    const s = channel / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b)
}

export function contrastRatio(fg: RGBA, bg: RGBA): number {
  const l1 = relativeLuminance(fg)
  const l2 = relativeLuminance(bg)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function pickHighContrastOnColor(bg: RGBA): string {
  const white: RGBA = { r: 255, g: 255, b: 255, a: 1 }
  const ink: RGBA = { r: 20, g: 20, b: 20, a: 1 }
  return contrastRatio(white, bg) >= contrastRatio(ink, bg) ? '#FFFFFF' : '#141414'
}

/**
 * Push `color` darker (light ground) or lighter (dark ground) until it reaches
 * `minRatio` against `bg`, while preserving its hue as much as possible.
 */
function ensureContrastColor(color: RGBA, bg: RGBA, baseGround: ThemeBaseGround, minRatio: number): string {
  if (contrastRatio(color, bg) >= minRatio) return toHex6(color)
  const target: RGBA = baseGround === 'dark'
    ? { r: 245, g: 245, b: 245, a: 1 }
    : { r: 16, g: 18, b: 22, a: 1 }
  for (let step = 1; step <= 18; step++) {
    const candidate = mixColor(color, target, step / 18)
    if (contrastRatio(candidate, bg) >= minRatio) return toHex6(candidate)
  }
  return toHex6(target)
}

// ============================================================================
// Validation, Smart Compilation & Contrast Audit
// ============================================================================

export function validateThemeInput(input: CustomThemeInput): {
  valid: boolean
  errors: string[]
  sanitizedTokens: Record<string, string>
  sanitizedTerminalTokens: Record<string, string>
} {
  const errors: string[] = []
  const sanitizedTokens: Record<string, string> = {}
  const sanitizedTerminalTokens: Record<string, string> = {}

  if (!input || typeof input !== 'object') {
    return { valid: false, errors: ['Theme payload must be an object.'], sanitizedTokens, sanitizedTerminalTokens }
  }
  if (typeof input.name !== 'string' || !input.name.trim()) {
    errors.push('Theme name is required.')
  } else if (input.name.trim().length > 64) {
    errors.push('Theme name must be 64 characters or fewer.')
  }
  if (input.description !== undefined && (typeof input.description !== 'string' || input.description.length > 240)) {
    errors.push('Theme description must be a string up to 240 characters.')
  }
  if (input.baseGround !== 'light' && input.baseGround !== 'dark') {
    errors.push('baseGround must be "light" or "dark".')
  }
  if (!input.tokens || typeof input.tokens !== 'object' || Array.isArray(input.tokens)) {
    errors.push('tokens must be a key-value map of CSS custom properties.')
  } else {
    for (const [key, value] of Object.entries(input.tokens)) {
      if (!ALLOWED_THEME_TOKENS.has(key)) {
        errors.push(`Disallowed token key: ${key}`)
        continue
      }
      if (typeof value !== 'string' || !isValidThemeTokenValue(key, value)) {
        errors.push(`Invalid value for token ${key}: ${String(value).slice(0, 60)}`)
        continue
      }
      if (ALLOWED_TERMINAL_TOKENS.has(key)) {
        sanitizedTerminalTokens[key] = value.trim()
      } else {
        sanitizedTokens[key] = value.trim()
      }
    }
  }

  if (input.terminalTokens !== undefined) {
    if (!input.terminalTokens || typeof input.terminalTokens !== 'object' || Array.isArray(input.terminalTokens)) {
      errors.push('terminalTokens must be a key-value map.')
    } else {
      for (const [key, value] of Object.entries(input.terminalTokens)) {
        if (!ALLOWED_TERMINAL_TOKENS.has(key)) {
          errors.push(`Disallowed terminal token key: ${key}`)
          continue
        }
        if (typeof value !== 'string' || !isValidThemeTokenValue(key, value)) {
          errors.push(`Invalid value for terminal token ${key}: ${String(value).slice(0, 60)}`)
          continue
        }
        sanitizedTerminalTokens[key] = value.trim()
      }
    }
  }

  if (input.windowBackground !== undefined) {
    if (typeof input.windowBackground !== 'string' || !HEX6_RE.test(input.windowBackground.trim())) {
      errors.push('windowBackground must be a 6-digit hex color like #181818.')
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    sanitizedTokens,
    sanitizedTerminalTokens,
  }
}

export function compileCustomTheme(input: {
  baseGround: ThemeBaseGround
  tokens: Record<string, string>
  terminalTokens?: Record<string, string>
  windowBackground?: string
  visuals?: CustomThemeVisuals
}): CompiledCustomTheme {
  const base = input.baseGround === 'dark' ? BUILTIN_DARK_SOURCE_TOKENS : BUILTIN_LIGHT_SOURCE_TOKENS
  const explicit = { ...input.tokens }
  const terminalTokens = { ...(input.terminalTokens ?? {}) }
  const visuals = sanitizeCustomThemeVisuals(input.visuals)
  const compiled: Record<string, string> = { ...base, ...explicit }

  // 1. Keep paper synced with bg when only --cc-bg was customized
  if (explicit['--cc-bg'] && !explicit['--cc-paper']) {
    compiled['--cc-paper'] = explicit['--cc-bg']
  }

  const bgRgb = parseColor(compiled['--cc-bg']!) ?? parseColor(base['--cc-bg']!)!
  const paperRgb = parseColor(compiled['--cc-paper']!) ?? bgRgb
  const s0Rgb = parseColor(compiled['--cc-s0']!) ?? bgRgb
  const s1Rgb = parseColor(compiled['--cc-s1']!) ?? s0Rgb
  const s2Rgb = parseColor(compiled['--cc-s2']!) ?? bgRgb
  const t1Rgb = parseColor(compiled['--cc-t1']!) ?? parseColor(base['--cc-t1']!)!
  const t2Rgb = parseColor(compiled['--cc-t2']!) ?? parseColor(base['--cc-t2']!)!
  const bdRgb = parseColor(compiled['--cc-bd']!) ?? parseColor(base['--cc-bd']!)!
  const bd2Rgb = parseColor(compiled['--cc-bd2']!) ?? bdRgb
  const acRgb = parseColor(compiled['--cc-ac']!) ?? parseColor(base['--cc-ac']!)!
  const erRgb = parseColor(compiled['--cc-er']!) ?? parseColor(base['--cc-er']!)!

  // 2. Smart-derive companion surface/border tokens when grounds changed
  if (explicit['--cc-bg'] && !explicit['--cc-user-msg']) {
    compiled['--cc-user-msg'] = toHex6(mixColor(bgRgb, s1Rgb, 0.7))
  }
  if (explicit['--cc-bg'] && !explicit['--cc-code']) {
    compiled['--cc-code'] = toHex6(mixColor(bgRgb, s1Rgb, input.baseGround === 'dark' ? 0.55 : 0.72))
  }
  if (explicit['--cc-bd'] && !explicit['--cc-tab-edge']) {
    compiled['--cc-tab-edge'] = toHex6(mixColor(bdRgb, bd2Rgb, 0.5))
  }
  if (explicit['--cc-bd'] && !explicit['--cc-tab-sep']) {
    compiled['--cc-tab-sep'] = toHex6(mixColor(s0Rgb, bdRgb, 0.75))
  }

  // 3. Smart-derive brand accent scale when --cc-ac was customized
  if (explicit['--cc-ac']) {
    const isDark = input.baseGround === 'dark'
    if (!explicit['--cc-ac2']) {
      compiled['--cc-ac2'] = toHex6(mixColor(acRgb, isDark ? { r: 255, g: 255, b: 255, a: 1 } : { r: 0, g: 0, b: 0, a: 1 }, 0.18))
    }
    if (!explicit['--cc-ac-soft']) {
      compiled['--cc-ac-soft'] = toHex6(mixColor(bgRgb, acRgb, isDark ? 0.18 : 0.10))
    }
    if (!explicit['--cc-ac-soft-hover']) {
      compiled['--cc-ac-soft-hover'] = toHex6(mixColor(bgRgb, acRgb, isDark ? 0.27 : 0.17))
    }
    if (!explicit['--cc-ac-border']) {
      compiled['--cc-ac-border'] = toHex6(mixColor(bgRgb, acRgb, isDark ? 0.40 : 0.32))
    }
    if (!explicit['--cc-on-ac']) {
      compiled['--cc-on-ac'] = pickHighContrastOnColor(acRgb)
    }
    const softRgb = parseColor(compiled['--cc-ac-soft']!) ?? bgRgb
    if (!explicit['--cc-ac-ink']) {
      compiled['--cc-ac-ink'] = ensureContrastColor(acRgb, softRgb, input.baseGround, 5.0)
    }
    if (!explicit['--cc-info']) compiled['--cc-info'] = compiled['--cc-ac']!
    if (!explicit['--cc-info-soft']) compiled['--cc-info-soft'] = compiled['--cc-ac-soft']!
    if (!explicit['--cc-info-ink']) compiled['--cc-info-ink'] = compiled['--cc-ac-ink']!
    // Derive heatmap scale from accent unless explicitly provided
    if (!explicit['--cc-heat-0']) compiled['--cc-heat-0'] = toHex6(mixColor(bgRgb, s1Rgb, 0.9))
    if (!explicit['--cc-heat-1']) compiled['--cc-heat-1'] = toHex6(mixColor(bgRgb, acRgb, isDark ? 0.26 : 0.22))
    if (!explicit['--cc-heat-2']) compiled['--cc-heat-2'] = toHex6(mixColor(bgRgb, acRgb, isDark ? 0.48 : 0.44))
    if (!explicit['--cc-heat-3']) compiled['--cc-heat-3'] = toHex6(mixColor(bgRgb, acRgb, isDark ? 0.74 : 0.72))
    if (!explicit['--cc-heat-4']) compiled['--cc-heat-4'] = compiled['--cc-ac']!
  }

  // 4. Smart-derive status soft/ink pairs if base tone was customized
  const statusTones = [
    ['--cc-ok', '--cc-ok-soft', '--cc-ok-ink'],
    ['--cc-wn', '--cc-wn-soft', '--cc-wn-ink'],
    ['--cc-er', '--cc-er-soft', '--cc-er-ink'],
    ['--cc-info', '--cc-info-soft', '--cc-info-ink'],
  ] as const
  for (const [toneKey, softKey, inkKey] of statusTones) {
    if (explicit[toneKey]) {
      const toneRgb = parseColor(compiled[toneKey]!)
      if (toneRgb) {
        if (!explicit[softKey]) {
          compiled[softKey] = toHex6(mixColor(bgRgb, toneRgb, input.baseGround === 'dark' ? 0.16 : 0.09))
        }
        if (toneKey === '--cc-er' && !explicit['--cc-er-soft-hover']) {
          compiled['--cc-er-soft-hover'] = toHex6(mixColor(bgRgb, toneRgb, input.baseGround === 'dark' ? 0.24 : 0.16))
        }
        if (!explicit[inkKey]) {
          const softRgb = parseColor(compiled[softKey]!) ?? bgRgb
          compiled[inkKey] = ensureContrastColor(toneRgb, softRgb, input.baseGround, 5.0)
        }
      }
    }
  }

  // 5. Always keep RGB triplets synchronized with their hex colors
  const resolvedBg = parseColor(compiled['--cc-bg']!) ?? bgRgb
  const resolvedPaper = parseColor(compiled['--cc-paper']!) ?? paperRgb
  const resolvedS1 = parseColor(compiled['--cc-s1']!) ?? s1Rgb
  const resolvedT1 = parseColor(compiled['--cc-t1']!) ?? t1Rgb
  const resolvedT2 = parseColor(compiled['--cc-t2']!) ?? t2Rgb
  const resolvedBd2 = parseColor(compiled['--cc-bd2']!) ?? bd2Rgb
  const resolvedAc = parseColor(compiled['--cc-ac']!) ?? acRgb
  const resolvedEr = parseColor(compiled['--cc-er']!) ?? erRgb

  if (!explicit['--cc-bg-rgb']) compiled['--cc-bg-rgb'] = toRgbTriplet(resolvedBg)
  if (!explicit['--cc-paper-rgb']) compiled['--cc-paper-rgb'] = toRgbTriplet(resolvedPaper)
  if (!explicit['--cc-s1-rgb']) compiled['--cc-s1-rgb'] = toRgbTriplet(resolvedS1)
  if (!explicit['--cc-t1-rgb']) compiled['--cc-t1-rgb'] = toRgbTriplet(resolvedT1)
  if (!explicit['--cc-t2-rgb']) compiled['--cc-t2-rgb'] = toRgbTriplet(resolvedT2)
  if (!explicit['--cc-bd2-rgb']) compiled['--cc-bd2-rgb'] = toRgbTriplet(resolvedBd2)
  if (!explicit['--cc-ac-rgb']) compiled['--cc-ac-rgb'] = toRgbTriplet(resolvedAc)
  if (!explicit['--cc-er-rgb']) compiled['--cc-er-rgb'] = toRgbTriplet(resolvedEr)
  if (!explicit['--cc-scrim-rgb']) {
    compiled['--cc-scrim-rgb'] = input.baseGround === 'dark' ? '0, 0, 0' : '13, 13, 13'
  }

  // 6. Auto-derive Tier-2 Glass & V6C chrome surfaces from custom grounds/accents
  // so tinted themes never show mismatched pure-white or pure-charcoal chrome.
  const isDark = input.baseGround === 'dark'
  const glassSurfaceBase = isDark ? s2Rgb : resolvedPaper
  const dialogSurfaceBase = isDark ? resolvedS1 : resolvedPaper
  const hasWallpaper = Boolean(visuals?.wallpaper)
  const surfaceAlpha = visuals?.chrome?.surfaceOpacity ?? (hasWallpaper ? 0.90 : 0.98)
  const composerAlpha = visuals?.chrome?.surfaceOpacity !== undefined
    ? Math.max(0.78, Math.min(0.98, visuals.chrome.surfaceOpacity))
    : (hasWallpaper ? 0.88 : 0.96)
  const sidebarAlpha = visuals?.chrome?.surfaceOpacity !== undefined
    ? Math.max(0.78, Math.min(0.96, visuals.chrome.surfaceOpacity - 0.02))
    : (hasWallpaper ? 0.86 : 0.94)
  if (!explicit['--color-surface-glass']) {
    compiled['--color-surface-glass'] = `rgba(${toRgbTriplet(glassSurfaceBase)}, ${surfaceAlpha.toFixed(2)})`
  }
  if (!explicit['--color-surface-dialog-glass']) {
    compiled['--color-surface-dialog-glass'] = `rgba(${toRgbTriplet(dialogSurfaceBase)}, 0.97)`
  }
  if (!explicit['--color-surface-composer-glass']) {
    compiled['--color-surface-composer-glass'] = `rgba(${toRgbTriplet(isDark ? s2Rgb : resolvedPaper)}, ${composerAlpha.toFixed(2)})`
  }
  if (!explicit['--color-sidebar-glass']) {
    compiled['--color-sidebar-glass'] = `rgba(${toRgbTriplet(s0Rgb)}, ${sidebarAlpha.toFixed(2)})`
  }
  if (visuals?.chrome?.radiusStyle && visuals.chrome.radiusStyle !== 'balanced') {
    for (const [k, v] of Object.entries(RADIUS_STYLE_TOKENS[visuals.chrome.radiusStyle])) {
      if (!explicit[k]) compiled[k] = v
    }
  }
  if (!explicit['--color-surface-glass-border']) {
    compiled['--color-surface-glass-border'] = isDark
      ? `rgba(${toRgbTriplet(resolvedBd2)}, 0.72)`
      : `rgba(${toRgbTriplet(bdRgb)}, 0.92)`
  }
  if (!explicit['--color-surface-dialog']) {
    compiled['--color-surface-dialog'] = toHex6(dialogSurfaceBase)
  }

  // V6C chrome tokens
  if (!explicit['--v6c-wall']) compiled['--v6c-wall'] = toHex6(resolvedBg)
  if (!explicit['--v6c-wall-base']) compiled['--v6c-wall-base'] = toHex6(resolvedBg)
  if (!explicit['--v6c-raised-fill']) compiled['--v6c-raised-fill'] = toHex6(isDark ? s2Rgb : resolvedPaper)
  if (!explicit['--v6c-raised-fill-hover']) compiled['--v6c-raised-fill-hover'] = toHex6(isDark ? resolvedS1 : s0Rgb)
  if (!explicit['--v6c-field-fill']) compiled['--v6c-field-fill'] = toHex6(isDark ? s2Rgb : resolvedPaper)
  if (!explicit['--v6c-field-ring']) {
    compiled['--v6c-field-ring'] = `inset 0 0 0 0.5px rgba(${toRgbTriplet(resolvedBd2)}, ${isDark ? '0.68' : '0.85'})`
  }
  if (!explicit['--v6c-ring-running']) {
    compiled['--v6c-ring-running'] = `inset 0 0 0 1.5px rgba(${toRgbTriplet(resolvedAc)}, ${isDark ? '0.42' : '0.34'})`
  }
  const resolvedOk = parseColor(compiled['--cc-ok']!)
  if (resolvedOk && !explicit['--v6c-ring-success']) {
    compiled['--v6c-ring-success'] = `inset 0 0 0 1.5px rgba(${toRgbTriplet(resolvedOk)}, ${isDark ? '0.38' : '0.30'})`
  }
  const resolvedWn = parseColor(compiled['--cc-wn']!)
  if (resolvedWn && !explicit['--v6c-ring-waiting']) {
    compiled['--v6c-ring-waiting'] = `inset 0 0 0 1.5px rgba(${toRgbTriplet(resolvedWn)}, ${isDark ? '0.42' : '0.36'})`
  }
  if (!explicit['--v6c-ring-error']) {
    compiled['--v6c-ring-error'] = `inset 0 0 0 1.5px rgba(${toRgbTriplet(resolvedEr)}, ${isDark ? '0.44' : '0.38'})`
  }
  if (!explicit['--v6c-track-fill']) compiled['--v6c-track-fill'] = compiled['--cc-bd']!
  if (!explicit['--v6c-row-highlight']) {
    const rowHighlight = mixColor(glassSurfaceBase, resolvedS1, isDark ? 0.75 : 0.85)
    compiled['--v6c-row-highlight'] = toHex6(rowHighlight)
  }
  if (!explicit['--v6c-send-fill']) {
    compiled['--v6c-send-fill'] = toHex6(resolvedT1)
  }
  if (!explicit['--v6c-send-fill-hover']) {
    const sendBase = parseColor(compiled['--v6c-send-fill']!) ?? resolvedT1
    compiled['--v6c-send-fill-hover'] = toHex6(mixColor(sendBase, resolvedBg, 0.14))
  }
  if (!explicit['--v6c-send-fill-pressed']) {
    const sendBase = parseColor(compiled['--v6c-send-fill']!) ?? resolvedT1
    compiled['--v6c-send-fill-pressed'] = toHex6(mixColor(sendBase, resolvedBg, 0.24))
  }
  if (!explicit['--v6c-send-fg']) {
    const sendBase = parseColor(compiled['--v6c-send-fill']!) ?? resolvedT1
    compiled['--v6c-send-fg'] = pickHighContrastOnColor(sendBase)
  }
  if (!explicit['--v6c-seal-wash']) {
    compiled['--v6c-seal-wash'] = `rgba(${toRgbTriplet(resolvedAc)}, ${isDark ? '0.16' : '0.10'})`
  }

  // Merge optional terminal token overrides into compiled map
  for (const [k, v] of Object.entries(terminalTokens)) {
    compiled[k] = v
  }

  const windowBackground = input.windowBackground && HEX6_RE.test(input.windowBackground.trim())
    ? input.windowBackground.trim().toUpperCase()
    : toHex6(resolvedBg)

  const swatch: CustomThemeSwatch = {
    sidebar: compiled['--cc-s0']!,
    background: compiled['--cc-bg']!,
    surface: compiled['--cc-s1']!,
    border: compiled['--cc-bd']!,
    borderStrong: compiled['--cc-bd2']!,
    text: compiled['--cc-t1']!,
    mutedText: compiled['--cc-t3']!,
    accent: compiled['--cc-ac']!,
  }

  const contrast = auditCustomThemeContrast(compiled)

  return {
    baseGround: input.baseGround,
    tokens: explicit,
    terminalTokens,
    compiledTokens: compiled,
    windowBackground,
    ...(visuals ? { visuals } : {}),
    swatch,
    contrast,
  }
}

export function auditCustomThemeContrast(compiledTokens: Record<string, string>): ContrastAuditReport {
  const surface = parseColor(compiledTokens['--cc-bg'] ?? '#FFFFFF') ?? { r: 255, g: 255, b: 255, a: 1 }

  const checks: Array<{
    pair: string
    fgToken: string
    bgToken: string
    required: number
    severity: 'error' | 'warning'
  }> = [
    { pair: 'Primary text on main canvas', fgToken: '--cc-t1', bgToken: '--cc-bg', required: 4.5, severity: 'error' },
    { pair: 'Primary text on sidebar', fgToken: '--cc-t1', bgToken: '--cc-s0', required: 4.5, severity: 'error' },
    { pair: 'Primary text on elevated container', fgToken: '--cc-t1', bgToken: '--cc-s1', required: 4.5, severity: 'error' },
    { pair: 'Primary text on user message bubble', fgToken: '--cc-t1', bgToken: '--cc-user-msg', required: 4.5, severity: 'error' },
    { pair: 'Secondary text on main canvas', fgToken: '--cc-t2', bgToken: '--cc-bg', required: 4.5, severity: 'error' },
    { pair: 'Secondary text on sidebar', fgToken: '--cc-t2', bgToken: '--cc-s0', required: 4.5, severity: 'error' },
    { pair: 'Tertiary text on main canvas', fgToken: '--cc-t3', bgToken: '--cc-bg', required: 4.5, severity: 'warning' },
    { pair: 'Tertiary text on sidebar', fgToken: '--cc-t3', bgToken: '--cc-s0', required: 4.5, severity: 'warning' },
    { pair: 'Accent button foreground', fgToken: '--cc-on-ac', bgToken: '--cc-ac', required: 4.5, severity: 'error' },
    { pair: 'Accent link on canvas', fgToken: '--cc-ac', bgToken: '--cc-bg', required: 3.0, severity: 'warning' },
    { pair: 'Accent badge text on soft container', fgToken: '--cc-ac-ink', bgToken: '--cc-ac-soft', required: 4.5, severity: 'error' },
    { pair: 'Success badge text on soft container', fgToken: '--cc-ok-ink', bgToken: '--cc-ok-soft', required: 4.5, severity: 'warning' },
    { pair: 'Warning badge text on soft container', fgToken: '--cc-wn-ink', bgToken: '--cc-wn-soft', required: 4.5, severity: 'warning' },
    { pair: 'Error badge text on soft container', fgToken: '--cc-er-ink', bgToken: '--cc-er-soft', required: 4.5, severity: 'error' },
    { pair: 'Send button icon on send fill', fgToken: '--v6c-send-fg', bgToken: '--v6c-send-fill', required: 4.5, severity: 'error' },
    { pair: 'Strong control border on canvas', fgToken: '--cc-bd-strong', bgToken: '--cc-bg', required: 3.0, severity: 'warning' },
  ]

  const issues: ContrastIssue[] = []
  let checkedPairs = 0

  for (const check of checks) {
    const fgRaw = compiledTokens[check.fgToken]
    const bgRaw = compiledTokens[check.bgToken]
    if (!fgRaw || !bgRaw) continue
    const fgParsed = parseColor(fgRaw)
    const bgParsed = parseColor(bgRaw)
    if (!fgParsed || !bgParsed) continue
    checkedPairs += 1

    const flatBg = bgParsed.a < 1 ? flattenColor(bgParsed, surface) : bgParsed
    const flatFg = fgParsed.a < 1 ? flattenColor(fgParsed, flatBg) : fgParsed
    const ratio = Number(contrastRatio(flatFg, flatBg).toFixed(2))
    if (ratio < check.required) {
      const bgLum = relativeLuminance(flatBg)
      const direction = bgLum > 0.4 ? 'darker' : 'lighter'
      issues.push({
        pair: check.pair,
        fgToken: check.fgToken,
        fg: fgRaw,
        bgToken: check.bgToken,
        bg: bgRaw,
        ratio,
        required: check.required,
        severity: check.severity,
        suggestion: `Make ${check.fgToken} ${direction} (or adjust ${check.bgToken}) so contrast reaches at least ${check.required}:1 (currently ${ratio}:1).`,
      })
    }
  }

  return {
    passed: issues.filter((item) => item.severity === 'error').length === 0,
    checkedPairs,
    issues,
  }
}
