import { afterEach, describe, expect, it } from 'vitest'
import {
  CUSTOM_THEME_OVERLAY_STORAGE_KEY,
  CUSTOM_THEME_STYLE_ELEMENT_ID,
  buildCustomThemeCss,
  getAppliedCustomThemeVisuals,
  hydrateCachedCustomThemeOverlay,
  paintCustomThemeOverlay,
  parseCustomThemeOverlay,
} from './customThemeRuntime'

describe('customThemeRuntime', () => {
  afterEach(() => {
    paintCustomThemeOverlay(null)
    localStorage.removeItem(CUSTOM_THEME_OVERLAY_STORAGE_KEY)
    document.documentElement.removeAttribute('data-theme')
    document.documentElement.removeAttribute('data-custom-theme')
  })

  it('builds safe CSS rules and drops disallowed tokens or injection strings', () => {
    const css = buildCustomThemeCss({
      id: 'warm-paper',
      baseGround: 'light',
      windowBackground: '#F6EFE2',
      compiledTokens: {
        '--cc-bg': '#F6EFE2',
        '--cc-ac': '#9E4B23',
        '--evil-var': '#000000',
        '--cc-s0': '#EDE3D2; background: url(https://evil.test)',
      },
    })

    expect(css).toContain('html[data-theme="white"][data-custom-theme]')
    expect(css).not.toContain(':root')
    expect(css).toContain('--cc-bg: #F6EFE2;')
    expect(css).toContain('--cc-ac: #9E4B23;')
    expect(css).not.toContain('--evil-var')
    expect(css).not.toContain('url(')
  })

  it('skips cold-start hydration when followSystem expects the opposite ground and validates overlay JSON', () => {
    paintCustomThemeOverlay({
      id: 'cyber-cyan',
      baseGround: 'dark',
      windowBackground: '#0A1020',
      compiledTokens: { '--cc-bg': '#0A1020' },
    })
    document.getElementById(CUSTOM_THEME_STYLE_ELEMENT_ID)?.remove()
    document.documentElement.removeAttribute('data-custom-theme')

    expect(hydrateCachedCustomThemeOverlay({ followSystem: true, expectedGround: 'light' })).toBe(false)
    expect(document.getElementById(CUSTOM_THEME_STYLE_ELEMENT_ID)).toBeNull()
    expect(hydrateCachedCustomThemeOverlay({ followSystem: true, expectedGround: 'dark' })).toBe(true)
    expect(document.getElementById(CUSTOM_THEME_STYLE_ELEMENT_ID)).not.toBeNull()

    expect(parseCustomThemeOverlay('not-json')).toBeNull()
    expect(parseCustomThemeOverlay(JSON.stringify({ id: 'x', baseGround: 'dark', windowBackground: 'red', compiledTokens: {} }))).toBeNull()
  })

  it('injects style tag, sets data attributes, persists cache, and cleans up cleanly', () => {
    paintCustomThemeOverlay({
      id: 'cyber-cyan',
      baseGround: 'dark',
      windowBackground: '#0A1020',
      compiledTokens: {
        '--cc-bg': '#0A1020',
        '--cc-ac': '#00E5FF',
      },
    })

    const styleEl = document.getElementById(CUSTOM_THEME_STYLE_ELEMENT_ID)
    expect(styleEl).not.toBeNull()
    expect(styleEl?.textContent).toContain('--cc-ac: #00E5FF;')
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    expect(document.documentElement.getAttribute('data-custom-theme')).toBe('cyber-cyan')
    expect(localStorage.getItem(CUSTOM_THEME_OVERLAY_STORAGE_KEY)).toContain('cyber-cyan')

    // Remove DOM element and verify cold-start hydration restores it from cache
    styleEl?.remove()
    document.documentElement.removeAttribute('data-custom-theme')
    expect(hydrateCachedCustomThemeOverlay()).toBe(true)
    expect(document.getElementById(CUSTOM_THEME_STYLE_ELEMENT_ID)?.textContent).toContain('--cc-bg: #0A1020;')

    // Clearing removes style tag, attribute, and cache
    paintCustomThemeOverlay(null)
    expect(document.getElementById(CUSTOM_THEME_STYLE_ELEMENT_ID)).toBeNull()
    expect(document.documentElement.getAttribute('data-custom-theme')).toBeNull()
    expect(localStorage.getItem(CUSTOM_THEME_OVERLAY_STORAGE_KEY)).toBeNull()
  })

  it('allows --radius-* tokens, publishes sanitized visuals, and toggles data-custom-wallpaper cleanly', () => {
    paintCustomThemeOverlay({
      id: 'lady-claude',
      baseGround: 'dark',
      windowBackground: '#1B1316',
      compiledTokens: {
        '--cc-bg': '#1B1316',
        '--radius-lg': '16px',
      },
      visuals: {
        wallpaper: { source: 'starlight-study', scope: 'both', opacity: 0.28 },
        mascot: { assetId: 'claude-fable', placement: 'both', opacity: 0.38 },
        chrome: { radiusStyle: 'soft', surfaceOpacity: 0.88 },
      },
    })

    const styleEl = document.getElementById(CUSTOM_THEME_STYLE_ELEMENT_ID)
    expect(styleEl?.textContent).toContain('--radius-lg: 16px;')
    expect(document.documentElement.getAttribute('data-custom-wallpaper')).toBe('true')
    expect(getAppliedCustomThemeVisuals()?.mascot?.assetId).toBe('claude-fable')

    // Rejects untrusted external URLs inside cached visuals
    const sanitized = parseCustomThemeOverlay(JSON.stringify({
      id: 'bad-visuals',
      baseGround: 'light',
      windowBackground: '#FAF6EE',
      compiledTokens: { '--cc-bg': '#FAF6EE' },
      visuals: {
        wallpaper: { source: 'https://evil.example/bg.png' },
        mascot: { assetId: '../../../etc/passwd' },
      },
    }))
    expect(sanitized?.visuals).toBeUndefined()

    paintCustomThemeOverlay(null)
    expect(document.documentElement.getAttribute('data-custom-wallpaper')).toBeNull()
    expect(getAppliedCustomThemeVisuals()).toBeNull()
  })
})
