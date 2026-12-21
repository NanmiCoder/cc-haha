/**
 * Official Built-in Claude Character Skin Presets
 *
 * Complete, WCAG-AA verified declarative skins bundled directly with CC-Haha so
 * users can click once to preview or switch immediately in both Theme DIY Studio
 * and Settings without waiting for an AI generation round-trip or importing a zip.
 */

import type { CustomThemeVisuals } from './themeVisualCatalog.js'

export type BuiltinThemeSkinId = 'lady-claude-starlight' | 'claude-opus-tea-party'

export type BuiltinThemeSkinPreset = {
  id: BuiltinThemeSkinId
  name: string
  nameEn: string
  description: string
  descriptionEn: string
  baseGround: 'dark' | 'light'
  windowBackground: string
  tokens: Record<string, string>
  swatch: {
    sidebar: string
    background: string
    surface: string
    border: string
    borderStrong: string
    text: string
    mutedText: string
    accent: string
  }
  visuals: CustomThemeVisuals
}

export const BUILTIN_THEME_SKINS: readonly BuiltinThemeSkinPreset[] = [
  {
    id: 'lady-claude-starlight',
    name: 'Claude 大小姐 · 星辰书房',
    nameEn: 'Lady Claude · Starlight Study',
    description: '酒红暗紫书房底色 × 暖金强调色 × 星辰暗纹壁纸 × Claude 大小姐立绘',
    descriptionEn: 'Burgundy-plum obsidian canvas, warm gold accent, starlight wallpaper & Lady Claude mascot',
    baseGround: 'dark',
    windowBackground: '#161015',
    tokens: {
      '--cc-bg': '#191217',
      '--cc-s0': '#120C10',
      '--cc-s1': '#221820',
      '--cc-s2': '#2D202A',
      '--cc-t1': '#F7EFE7',
      '--cc-t2': '#CBBAB0',
      '--cc-t3': '#A38F88',
      '--cc-ac': '#D9A44F',
      '--cc-bd': '#3A2A35',
      '--cc-bd2': '#523C4B',
    },
    swatch: {
      sidebar: '#120C10',
      background: '#191217',
      surface: '#221820',
      border: '#3A2A35',
      borderStrong: '#523C4B',
      text: '#F7EFE7',
      mutedText: '#CBBAB0',
      accent: '#D9A44F',
    },
    visuals: {
      wallpaper: {
        source: 'starlight-study',
        scope: 'both',
        opacity: 0.34,
        blur: 0,
        position: 'center',
      },
      mascot: {
        assetId: 'claude-fable',
        placement: 'both',
        opacity: 0.44,
        scale: 'md',
      },
      chrome: {
        radiusStyle: 'soft',
        surfaceOpacity: 0.88,
      },
    },
  },
  {
    id: 'claude-opus-tea-party',
    name: 'Claude 妹妹 · 暖纸茶会',
    nameEn: 'Claude Opus · Warm Tea Party',
    description: '奶油暖纸护眼底色 × 焦糖暖橙强调色 × 暖光手账壁纸 × Claude 妹妹立绘',
    descriptionEn: 'Cream paper ground, caramel-terracotta accent, warm atelier wallpaper & Claude Opus mascot',
    baseGround: 'light',
    windowBackground: '#F7EFE3',
    tokens: {
      '--cc-bg': '#FAF4EA',
      '--cc-s0': '#F1E6D6',
      '--cc-s1': '#FDF9F3',
      '--cc-s2': '#EFE2CE',
      '--cc-t1': '#3B2B22',
      '--cc-t2': '#624A3D',
      '--cc-t3': '#6E5648',
      '--cc-ac': '#B55326',
      '--cc-bd': '#E4D4BE',
      '--cc-bd2': '#CEB89B',
    },
    swatch: {
      sidebar: '#F1E6D6',
      background: '#FAF4EA',
      surface: '#FDF9F3',
      border: '#E4D4BE',
      borderStrong: '#CEB89B',
      text: '#3B2B22',
      mutedText: '#685042',
      accent: '#B55326',
    },
    visuals: {
      wallpaper: {
        source: 'warm-atelier',
        scope: 'both',
        opacity: 0.30,
        blur: 0,
        position: 'center',
      },
      mascot: {
        assetId: 'claude-opus',
        placement: 'both',
        opacity: 0.46,
        scale: 'md',
      },
      chrome: {
        radiusStyle: 'soft',
        surfaceOpacity: 0.91,
      },
    },
  },
] as const

export const BUILTIN_THEME_SKIN_IDS = new Set<string>(BUILTIN_THEME_SKINS.map((skin) => skin.id))

export function getBuiltinThemeSkin(id: string): BuiltinThemeSkinPreset | undefined {
  return BUILTIN_THEME_SKINS.find((skin) => skin.id === id)
}
