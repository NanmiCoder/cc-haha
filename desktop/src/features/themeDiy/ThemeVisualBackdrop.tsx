import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { useAppliedCustomThemeVisuals, useResolvedThemeAssetUrl } from './themeVisualAssets'
import type { ThemeMascotScale, ThemeWallpaperPosition } from '../../../../src/shared/themeVisualCatalog'

const OBJECT_POSITION_MAP: Record<ThemeWallpaperPosition, string> = {
  center: 'center center',
  top: 'center top',
  bottom: 'center bottom',
  left: 'left center',
  right: 'right center',
}

const CORNER_MASCOT_WIDTH: Record<ThemeMascotScale, string> = {
  sm: 'clamp(112px, 14vw, 152px)',
  md: 'clamp(148px, 18vw, 212px)',
  lg: 'clamp(184px, 22vw, 268px)',
}

const HERO_MASCOT_HEIGHT: Record<ThemeMascotScale, number> = {
  sm: 112,
  md: 140,
  lg: 168,
}

function getAmbientWallpaperStyle(source: string, opacity: number): CSSProperties | null {
  switch (source) {
    case 'starlight-study':
      return {
        opacity,
        backgroundImage: [
          'radial-gradient(62% 52% at 88% 12%, rgba(var(--cc-ac-rgb), 0.42) 0%, transparent 66%)',
          'radial-gradient(48% 46% at 14% 88%, rgba(var(--cc-ac-rgb), 0.24) 0%, transparent 70%)',
          'radial-gradient(circle at 20% 24%, rgba(var(--cc-t1-rgb), 0.34) 1px, transparent 1.5px)',
          'radial-gradient(circle at 76% 62%, rgba(var(--cc-ac-rgb), 0.45) 1.2px, transparent 1.8px)',
        ].join(', '),
        backgroundSize: '100% 100%, 100% 100%, 96px 96px, 144px 144px',
      }
    case 'warm-atelier':
      return {
        opacity,
        backgroundImage: [
          'radial-gradient(64% 50% at 82% 10%, rgba(var(--cc-ac-rgb), 0.26) 0%, transparent 68%)',
          'radial-gradient(50% 44% at 12% 92%, rgba(var(--cc-ac-rgb), 0.16) 0%, transparent 72%)',
          'radial-gradient(rgba(var(--cc-t2-rgb), 0.16) 1px, transparent 1px)',
        ].join(', '),
        backgroundSize: '100% 100%, 100% 100%, 24px 24px',
      }
    case 'soft-blossom':
      return {
        opacity,
        backgroundImage: [
          'radial-gradient(52% 48% at 18% 16%, rgba(var(--cc-ac-rgb), 0.32) 0%, transparent 68%)',
          'radial-gradient(56% 52% at 86% 84%, rgba(var(--cc-ac-rgb), 0.26) 0%, transparent 70%)',
          'radial-gradient(36% 36% at 54% 48%, rgba(var(--cc-t1-rgb), 0.08) 0%, transparent 64%)',
        ].join(', '),
      }
    case 'grid-blueprint':
      return {
        opacity,
        backgroundImage: [
          'radial-gradient(58% 44% at 50% 0%, rgba(var(--cc-ac-rgb), 0.30) 0%, transparent 68%)',
          'linear-gradient(to right, rgba(var(--cc-t1-rgb), 0.10) 1px, transparent 1px)',
          'linear-gradient(to bottom, rgba(var(--cc-t1-rgb), 0.10) 1px, transparent 1px)',
        ].join(', '),
        backgroundSize: '100% 100%, 32px 32px, 32px 32px',
      }
    default:
      return null
  }
}

export function ThemeVisualBackdrop({
  surface,
  hideCornerMascot = false,
}: {
  surface: 'canvas' | 'sidebar'
  hideCornerMascot?: boolean
}) {
  const visuals = useAppliedCustomThemeVisuals()
  const wallpaper = visuals?.wallpaper ?? null
  const mascot = visuals?.mascot ?? null

  const showWallpaper = Boolean(
    wallpaper && (
      wallpaper.scope === 'both' ||
      (surface === 'canvas' && (wallpaper.scope === undefined || wallpaper.scope === 'canvas')) ||
      (surface === 'sidebar' && wallpaper.scope === 'sidebar')
    ),
  )
  const uploadedWallpaperUrl = useResolvedThemeAssetUrl(
    showWallpaper && wallpaper?.source.startsWith('asset:') ? wallpaper.source : null,
  )
  const ambientStyle = showWallpaper && wallpaper && !wallpaper.source.startsWith('asset:')
    ? getAmbientWallpaperStyle(wallpaper.source, wallpaper.opacity ?? 0.24)
    : null

  const showCornerMascot = Boolean(
    surface === 'canvas' &&
    !hideCornerMascot &&
    mascot &&
    (mascot.placement === undefined || mascot.placement === 'corner' || mascot.placement === 'both'),
  )
  const cornerMascotUrl = useResolvedThemeAssetUrl(showCornerMascot ? mascot?.assetId : null)

  if (!ambientStyle && !uploadedWallpaperUrl && !cornerMascotUrl) return null

  return (
    <>
      {ambientStyle && (
        <div
          aria-hidden="true"
          data-testid={`theme-wallpaper-ambient-${surface}`}
          className="pointer-events-none absolute inset-0 z-0 select-none overflow-hidden transition-opacity duration-300"
          style={ambientStyle}
        />
      )}
      {uploadedWallpaperUrl && wallpaper && (
        <div
          aria-hidden="true"
          data-testid={`theme-wallpaper-image-${surface}`}
          className="pointer-events-none absolute inset-0 z-0 select-none overflow-hidden transition-opacity duration-300"
          style={{ opacity: wallpaper.opacity ?? 0.22 }}
        >
          <img
            src={uploadedWallpaperUrl}
            alt=""
            draggable={false}
            className="h-full w-full object-cover"
            style={{
              objectPosition: OBJECT_POSITION_MAP[wallpaper.position ?? 'center'],
              filter: wallpaper.blur ? `blur(${wallpaper.blur}px)` : undefined,
              transform: wallpaper.blur ? 'scale(1.04)' : undefined,
            }}
          />
        </div>
      )}
      {cornerMascotUrl && mascot && (
        <div
          aria-hidden="true"
          data-testid="theme-mascot-corner"
          className="pointer-events-none absolute right-5 bottom-4 z-[2] hidden select-none transition-opacity duration-300 sm:block"
          style={{
            width: CORNER_MASCOT_WIDTH[mascot.scale ?? 'md'],
            opacity: mascot.opacity ?? 0.36,
          }}
        >
          <img
            src={cornerMascotUrl}
            alt=""
            draggable={false}
            className="h-auto w-full object-contain drop-shadow-[0_10px_24px_rgba(var(--cc-scrim-rgb),0.18)]"
          />
        </div>
      )}
    </>
  )
}

export function ThemeHeroMascot({
  compact = false,
  fallback = null,
}: {
  compact?: boolean
  fallback?: ReactNode
}) {
  const visuals = useAppliedCustomThemeVisuals()
  const mascot = visuals?.mascot ?? null
  const showHero = Boolean(
    mascot &&
    (mascot.placement === undefined || mascot.placement === 'hero' || mascot.placement === 'both'),
  )
  const heroUrl = useResolvedThemeAssetUrl(showHero ? mascot?.assetId : null)
  const [imgFailed, setImgFailed] = useState(false)

  useEffect(() => {
    setImgFailed(false)
  }, [heroUrl])

  if (!showHero || !heroUrl || !mascot || imgFailed) {
    return fallback ? <>{fallback}</> : null
  }

  const height = compact
    ? Math.round(HERO_MASCOT_HEIGHT[mascot.scale ?? 'md'] * 0.72)
    : HERO_MASCOT_HEIGHT[mascot.scale ?? 'md']

  return (
    <div
      data-testid="theme-mascot-hero"
      className="relative flex items-center justify-center select-none"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -m-3 rounded-full blur-2xl"
        style={{
          background: 'radial-gradient(circle, rgba(var(--cc-ac-rgb), 0.24) 0%, transparent 70%)',
        }}
      />
      <img
        src={heroUrl}
        alt=""
        draggable={false}
        onError={() => setImgFailed(true)}
        style={{ height }}
        className="relative w-auto object-contain drop-shadow-[0_12px_24px_rgba(var(--cc-scrim-rgb),0.22)]"
      />
    </div>
  )
}
