import { describe, expect, it } from 'bun:test'
import {
  BUILTIN_DARK_SOURCE_TOKENS,
  BUILTIN_LIGHT_SOURCE_TOKENS,
  auditCustomThemeContrast,
  compileCustomTheme,
  isValidThemeTokenValue,
  normalizeThemeId,
  validateThemeInput,
} from './themeSpec.js'

describe('themeSpec', () => {
  it('passes WCAG contrast audit for both built-in light and dark source palettes', () => {
    const light = compileCustomTheme({ baseGround: 'light', tokens: { ...BUILTIN_LIGHT_SOURCE_TOKENS } })
    const dark = compileCustomTheme({ baseGround: 'dark', tokens: { ...BUILTIN_DARK_SOURCE_TOKENS } })
    expect(light.contrast.passed).toBe(true)
    expect(light.contrast.issues).toEqual([])
    expect(dark.contrast.passed).toBe(true)
    expect(dark.contrast.issues).toEqual([])
  })

  it('auto-derives rgb triplets, accent soft/ink tones, glass fills, and v6c chrome from a compact palette', () => {
    const compiled = compileCustomTheme({
      baseGround: 'light',
      tokens: {
        '--cc-bg': '#F6EFE2',
        '--cc-s0': '#EDE3D2',
        '--cc-s1': '#E3D5BF',
        '--cc-s2': '#FAF5EB',
        '--cc-bd': '#D9CBB5',
        '--cc-bd2': '#C4B297',
        '--cc-bd-strong': '#7B6950',
        '--cc-t1': '#2A2118',
        '--cc-t2': '#524436',
        '--cc-t3': '#6E5D4C',
        '--cc-ac': '#9E4B23',
      },
    })

    expect(compiled.windowBackground).toBe('#F6EFE2')
    expect(compiled.compiledTokens['--cc-paper']).toBe('#F6EFE2')
    expect(compiled.compiledTokens['--cc-bg-rgb']).toBe('246, 239, 226')
    expect(compiled.compiledTokens['--cc-ac-rgb']).toBe('158, 75, 35')
    expect(compiled.compiledTokens['--color-surface-glass']).toBe('rgba(246, 239, 226, 0.98)')
    expect(compiled.compiledTokens['--color-sidebar-glass']).toBe('rgba(237, 227, 210, 0.94)')
    expect(compiled.compiledTokens['--v6c-wall']).toBe('#F6EFE2')
    expect(compiled.compiledTokens['--v6c-send-fill']).toBe('#2A2118')
    expect(compiled.compiledTokens['--v6c-send-fg']).toBe('#FFFFFF')
    expect(compiled.contrast.passed).toBe(true)
  })

  it('rejects disallowed token names and CSS injection payloads', () => {
    expect(isValidThemeTokenValue('--cc-bg', '#123456; background: url(https://evil.test)')).toBe(false)
    expect(isValidThemeTokenValue('--cc-bg', 'url(javascript:alert(1))')).toBe(false)
    expect(isValidThemeTokenValue('--cc-bg', '#123456 } body { display:none')).toBe(false)
    expect(isValidThemeTokenValue('--not-allowlisted', '#FFFFFF')).toBe(false)
    expect(isValidThemeTokenValue('--cc-bg-rgb', '255, 255, 999')).toBe(false)
    expect(isValidThemeTokenValue('--cc-bg-rgb', '18, 32, 48')).toBe(true)

    const validation = validateThemeInput({
      name: 'Unsafe',
      baseGround: 'dark',
      tokens: {
        '--cc-bg': '#101010',
        '--evil-token': 'red',
        '--cc-ac': 'expression(alert(1))',
      },
    })
    expect(validation.valid).toBe(false)
    expect(validation.errors.some((e) => e.includes('--evil-token'))).toBe(true)
    expect(validation.errors.some((e) => e.includes('--cc-ac'))).toBe(true)
  })

  it('reports actionable contrast failures when text is unreadable on canvas', () => {
    const compiled = compileCustomTheme({
      baseGround: 'dark',
      tokens: {
        '--cc-bg': '#121826',
        '--cc-t1': '#22283A',
      },
    })
    const report = auditCustomThemeContrast(compiled.compiledTokens)
    expect(report.passed).toBe(false)
    const primaryIssue = report.issues.find((i) => i.fgToken === '--cc-t1' && i.bgToken === '--cc-bg')
    expect(primaryIssue).toBeDefined()
    expect(primaryIssue!.severity).toBe('error')
    expect(primaryIssue!.suggestion).toContain('lighter')
  })

  it('emits valid CSS box-shadow values for --v6c-field-ring and --v6c-ring-* and rejects bare hex on them', () => {
    const compiled = compileCustomTheme({
      baseGround: 'light',
      tokens: {
        '--cc-bg': '#FAF6EF',
        '--cc-bd2': '#D3C5B0',
        '--cc-ac': '#AC5730',
      },
    })
    expect(compiled.compiledTokens['--v6c-field-ring']).toMatch(/^inset 0 0 0 0\.5px rgba\(/)
    expect(compiled.compiledTokens['--v6c-ring-running']).toMatch(/^inset 0 0 0 1\.5px rgba\(/)
    expect(isValidThemeTokenValue('--v6c-field-ring', 'inset 0 0 0 0.5px rgba(0, 0, 0, 0.10)')).toBe(true)
    expect(isValidThemeTokenValue('--v6c-field-ring', '#D3C5B0')).toBe(false)
    expect(isValidThemeTokenValue('--v6c-ring-running', 'inset 0 0 0 1.5px rgba(1, 105, 204, 0.34)')).toBe(true)
    expect(isValidThemeTokenValue('--v6c-ring-running', '#0169CC')).toBe(false)
  })

  it('reserves state and route keywords in normalizeThemeId so themes cannot clobber state.json', () => {
    for (const reserved of ['state', 'State', 'preview', 'active', 'diy-session', 'white', 'dark']) {
      expect(normalizeThemeId(reserved)).not.toBe(reserved.toLowerCase())
      expect(normalizeThemeId(reserved)).toMatch(/^custom-/)
    }
  })
})
