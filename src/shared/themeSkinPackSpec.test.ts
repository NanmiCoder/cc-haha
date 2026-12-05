import { describe, expect, it } from 'bun:test'
import {
  buildExternalSkinAuthoringPrompt,
  normalizeSkinPackAssetPath,
} from './themeSkinPackSpec.js'
import {
  mergeCustomThemeVisuals,
  sanitizeCustomThemeVisuals,
} from './themeVisualCatalog.js'
import { themeDiyInputSchema } from '../tools/ThemeDiyTool/schema.js'
import { BUILTIN_THEME_SKINS } from './themeBuiltinSkins.js'
import { compileCustomTheme, validateThemeInput } from '../server/services/themeSpec.js'

describe('themeSkinPackSpec & themeVisualCatalog', () => {
  it('normalizes valid relative asset paths (including uppercase, spaces, and root-level images) and rejects unsafe refs', () => {
    expect(normalizeSkinPackAssetPath('./assets/wallpaper.webp')).toBe('assets/wallpaper.webp')
    expect(normalizeSkinPackAssetPath('assets/Wallpaper.PNG')).toBe('assets/Wallpaper.PNG')
    expect(normalizeSkinPackAssetPath('./assets/my bg.JPG')).toBe('assets/my bg.JPG')
    expect(normalizeSkinPackAssetPath('./assets/大小姐立绘.webp')).toBe('assets/大小姐立绘.webp')
    expect(normalizeSkinPackAssetPath('./cover.png')).toBe('cover.png')

    // Unsafe or unsupported paths must return null
    expect(normalizeSkinPackAssetPath('../secret.png')).toBeNull()
    expect(normalizeSkinPackAssetPath('assets/../secret.png')).toBeNull()
    expect(normalizeSkinPackAssetPath('/etc/passwd.png')).toBeNull()
    expect(normalizeSkinPackAssetPath('https://evil.example.com/bg.png')).toBeNull()
    expect(normalizeSkinPackAssetPath('data:image/png;base64,AAAA')).toBeNull()
    expect(normalizeSkinPackAssetPath('asset:bg-1234abcd')).toBeNull()
    expect(normalizeSkinPackAssetPath('./assets/script.svg')).toBeNull()
    expect(normalizeSkinPackAssetPath('./other/bg.png')).toBeNull()
  })

  it('builds bilingual external agent authoring prompts with unique-slug guidance', () => {
    const zh = buildExternalSkinAuthoringPrompt('zh')
    const en = buildExternalSkinAuthoringPrompt('en')
    expect(zh).toContain('.cchaha-skin.zip')
    expect(zh).toContain('claude-fable')
    expect(zh).toContain('replace-with-unique-skin-slug')
    expect(en).toContain('.cchaha-skin.zip')
    expect(en).toContain('WCAG AA')
    expect(en).toContain('replace-with-unique-skin-slug')
  })

  it('sanitizes and merges declarative theme visuals while stripping arbitrary URLs', () => {
    const sanitized = sanitizeCustomThemeVisuals({
      wallpaper: { source: 'https://evil.example.com/x.png', opacity: 0.99 },
      mascot: { assetId: 'claude-fable', placement: 'both', opacity: 1.5, scale: 'lg' },
      chrome: { radiusStyle: 'soft', surfaceOpacity: 0.5 },
    })
    expect(sanitized?.wallpaper).toBeUndefined()
    expect(sanitized?.mascot?.assetId).toBe('claude-fable')
    expect(sanitized?.mascot?.opacity).toBe(0.95)
    expect(sanitized?.chrome?.radiusStyle).toBe('soft')
    expect(sanitized?.chrome?.surfaceOpacity).toBe(0.78)

    const merged = mergeCustomThemeVisuals(sanitized, {
      wallpaper: { source: 'starlight-study', opacity: 0.3 },
      mascot: null,
    })
    expect(merged?.wallpaper?.source).toBe('starlight-study')
    expect(merged?.mascot).toBeUndefined()
    expect(merged?.chrome?.radiusStyle).toBe('soft')
  })

  it('accepts ThemeDiy save action with visuals and optional tokens in schema', () => {
    const parsed = themeDiyInputSchema.safeParse({
      action: 'save',
      name: 'Claude Study',
      visuals: {
        wallpaper: { source: 'starlight-study' },
        mascot: { assetId: 'claude-opus', placement: 'both' },
      },
    })
    expect(parsed.success).toBe(true)
  })

  it('ships built-in Claude skins that pass full schema validation and 16/16 WCAG AA contrast checks', () => {
    expect(BUILTIN_THEME_SKINS.map((s) => s.id)).toEqual([
      'lady-claude-starlight',
      'claude-opus-tea-party',
    ])
    for (const skin of BUILTIN_THEME_SKINS) {
      const validation = validateThemeInput({
        id: skin.id,
        name: skin.name,
        description: skin.description,
        baseGround: skin.baseGround,
        tokens: skin.tokens,
        windowBackground: skin.windowBackground,
        visuals: skin.visuals,
      })
      expect(validation.valid, validation.errors.join('; ')).toBe(true)
      const compiled = compileCustomTheme({
        baseGround: skin.baseGround,
        tokens: validation.sanitizedTokens,
        windowBackground: skin.windowBackground,
        visuals: skin.visuals,
      })
      expect(compiled.contrast.passed).toBe(true)
      expect(compiled.contrast.issues).toHaveLength(0)
    }
  })
})
