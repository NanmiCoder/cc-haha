import { useRef, useState } from 'react'
import { Copy, Download, Palette, Trash2, Upload } from 'lucide-react'
import { themesApi, type CustomThemeItem, type SkinPackInspectResult } from '@/api/themes'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { IconButton } from '@/components/ui/IconButton'
import { useTranslation } from '@/i18n'
import { cx } from '@/lib/cx'
import { useCustomThemeStore } from '@/stores/customThemeStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUIStore } from '@/stores/uiStore'
import { buildExternalSkinAuthoringPrompt } from '../../../../src/shared/themeSkinPackSpec'
import {
  BUILTIN_THEME_SKIN_IDS,
  BUILTIN_THEME_SKINS,
  type BuiltinThemeSkinId,
} from '../../../../src/shared/themeBuiltinSkins'
import { ThemePackImportDialog } from './ThemePackImportDialog'
import { getBuiltinMascotUrl } from './themeVisualAssets'

type CustomThemeGalleryProps = {
  groundFilter?: 'light' | 'dark'
  selectedThemeId: string | null
  onSelect: (themeId: string) => void
  preferWindow?: boolean
}

export function CustomThemeGallery({
  groundFilter,
  selectedThemeId,
  onSelect,
  preferWindow,
}: CustomThemeGalleryProps) {
  const t = useTranslation()
  const locale = useSettingsStore((s) => s.locale)
  const themes = useCustomThemeStore((s) => s.themes)
  const openStudio = useCustomThemeStore((s) => s.openStudio)
  const applyBuiltinSkin = useCustomThemeStore((s) => s.applyBuiltinSkin)
  const deleteCustomTheme = useCustomThemeStore((s) => s.deleteCustomTheme)
  const importThemePack = useCustomThemeStore((s) => s.importThemePack)
  const addToast = useUIStore((s) => s.addToast)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [pendingDeleteTheme, setPendingDeleteTheme] = useState<CustomThemeItem | null>(null)
  const [applyingBuiltinId, setApplyingBuiltinId] = useState<string | null>(null)
  const [pendingImportFile, setPendingImportFile] = useState<File | null>(null)
  const [pendingImportPreview, setPendingImportPreview] = useState<SkinPackInspectResult | null>(null)
  const [importingPack, setImportingPack] = useState(false)

  const filteredBuiltinSkins = groundFilter
    ? BUILTIN_THEME_SKINS.filter((item) => item.baseGround === groundFilter)
    : BUILTIN_THEME_SKINS

  const filtered = (groundFilter
    ? themes.filter((item) => item.baseGround === groundFilter)
    : themes
  ).filter((item) => !BUILTIN_THEME_SKIN_IDS.has(item.id))

  const handleApplyBuiltinSkin = async (skinId: BuiltinThemeSkinId) => {
    setApplyingBuiltinId(skinId)
    try {
      await applyBuiltinSkin(skinId, groundFilter ?? 'active', locale)
    } catch (error) {
      addToast({ type: 'error', message: error instanceof Error ? error.message : t('themeDiy.actionFailed') })
    } finally {
      setApplyingBuiltinId(null)
    }
  }

  const handleCopyAgentSpec = async () => {
    try {
      const prompt = buildExternalSkinAuthoringPrompt(locale === 'en' ? 'en' : 'zh')
      await navigator.clipboard.writeText(prompt)
      addToast({ type: 'success', message: t('themeDiy.copiedAgentSpecToast') })
    } catch {
      addToast({ type: 'error', message: t('themeDiy.copyFailed') })
    }
  }

  const handleExport = async (theme: CustomThemeItem) => {
    try {
      const { blob, filename } = await themesApi.exportSkinPack(theme.id)
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (error) {
      addToast({ type: 'error', message: error instanceof Error ? error.message : t('themeDiy.actionFailed') })
    }
  }

  const handleConfirmDelete = async () => {
    if (!pendingDeleteTheme) return
    const theme = pendingDeleteTheme
    setDeletingId(theme.id)
    try {
      await deleteCustomTheme(theme.id)
      setPendingDeleteTheme(null)
      addToast({ type: 'info', message: t('themeDiy.deletedToast', { name: theme.name }) })
    } catch (error) {
      addToast({ type: 'error', message: error instanceof Error ? error.message : t('themeDiy.actionFailed') })
    } finally {
      setDeletingId(null)
    }
  }

  const handleImportFile = async (file: File | undefined) => {
    if (!file) return
    try {
      const { preview } = await themesApi.inspectSkinPack(file)
      setPendingImportFile(file)
      setPendingImportPreview(preview)
    } catch (error) {
      addToast({ type: 'error', message: error instanceof Error ? error.message : t('themeDiy.importFailed') })
    }
  }

  const handleConfirmImport = async (customName: string) => {
    if (!pendingImportFile) return
    setImportingPack(true)
    try {
      const imported = await importThemePack(pendingImportFile, { name: customName, activate: true })
      setPendingImportFile(null)
      setPendingImportPreview(null)
      addToast({ type: 'success', message: t('themeDiy.importedToast', { name: imported.name }) })
    } catch (error) {
      addToast({ type: 'error', message: error instanceof Error ? error.message : t('themeDiy.importFailed') })
    } finally {
      setImportingPack(false)
    }
  }

  return (
    <div className="mt-4 space-y-4 border-t border-[var(--color-border)] pt-3.5">
      {/* Official Built-in Claude Character Skins (1-click apply or DIY tweak) */}
      {filteredBuiltinSkins.length > 0 && (
        <div>
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[var(--color-text-secondary)]">
              {t('themeDiy.builtinSkinsSectionTitle')}
            </span>
            <span className="text-[11px] text-[var(--color-text-tertiary)]">
              {t('themeDiy.builtinSkinsSectionHint')}
            </span>
          </div>
          <div data-testid="builtin-claude-skins-grid" className="grid max-w-[600px] grid-cols-2 gap-3.5">
            {filteredBuiltinSkins.map((skin) => {
              const selected = selectedThemeId === skin.id
              const displayName = locale === 'en' ? skin.nameEn : skin.name
              const displayDesc = locale === 'en' ? skin.descriptionEn : skin.description
              const mascotUrl = getBuiltinMascotUrl(skin.visuals.mascot?.assetId)
              const savedVersion = themes.find((item) => item.id === skin.id)
              return (
                <div
                  key={skin.id}
                  data-testid={`builtin-theme-card-${skin.id}`}
                  className="group flex min-w-0 flex-col gap-1.5"
                >
                  <button
                    type="button"
                    aria-label={displayName}
                    aria-pressed={selected}
                    disabled={applyingBuiltinId === skin.id}
                    onClick={() => void handleApplyBuiltinSkin(skin.id)}
                    className="grid min-w-0 justify-items-center gap-2 rounded-[var(--radius-md)] text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-surface-container)]"
                  >
                    <span
                      aria-hidden="true"
                      className={cx(
                        'grid aspect-[16/10] w-full grid-cols-[28%_1fr] overflow-hidden rounded-[var(--radius-md)] transition-shadow duration-150',
                        selected
                          ? 'shadow-[0_0_0_2px_var(--color-brand)]'
                          : 'shadow-[inset_0_0_0_1px_var(--color-outline)] group-hover:shadow-[inset_0_0_0_1px_var(--color-border-strong)]',
                      )}
                    >
                      <span
                        className="flex flex-col gap-1 px-[16%] pt-[26%]"
                        style={{ backgroundColor: skin.swatch.sidebar }}
                      >
                        <span className="h-[3px] rounded-full" style={{ backgroundColor: skin.swatch.borderStrong }} />
                        <span className="h-[3px] w-2/3 rounded-full" style={{ backgroundColor: skin.swatch.border }} />
                        <span className="h-[3px] w-3/4 rounded-full" style={{ backgroundColor: skin.swatch.border }} />
                      </span>
                      <span
                        className="relative flex flex-col gap-1.5 overflow-hidden px-[14%] pb-[12%] pt-[20%]"
                        style={{ backgroundColor: skin.swatch.background }}
                      >
                        <span className="h-[3px] w-3/5 rounded-full" style={{ backgroundColor: skin.swatch.mutedText }} />
                        <span className="h-[3px] rounded-full" style={{ backgroundColor: skin.swatch.borderStrong }} />
                        <span className="h-[3px] w-4/5 rounded-full" style={{ backgroundColor: skin.swatch.borderStrong }} />
                        {mascotUrl && (
                          <img
                            src={mascotUrl}
                            alt=""
                            draggable={false}
                            className="pointer-events-none absolute right-1 bottom-0.5 h-11 w-auto object-contain opacity-90"
                          />
                        )}
                      </span>
                    </span>
                  </button>
                  <div className="flex items-center justify-between gap-1 px-0.5">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={cx(
                          'truncate text-xs',
                          selected ? 'font-medium text-[var(--color-text-primary)]' : 'text-[var(--color-text-secondary)]',
                        )}
                        title={displayDesc}
                      >
                        {displayName}
                      </span>
                      <Badge tone="neutral" size="xs">
                        {skin.baseGround === 'dark' ? t('settings.general.appearance.dark') : t('settings.general.appearance.white')}
                      </Badge>
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <IconButton
                        size="2xs"
                        tone="muted"
                        icon={<Palette className="h-3 w-3" strokeWidth={1.75} />}
                        label={t('themeDiy.editTheme')}
                        onClick={() => void openStudio({
                          ...(savedVersion ? { editThemeId: savedVersion.id } : { builtinSkinId: skin.id }),
                          ...(preferWindow !== undefined ? { preferWindow } : {}),
                        })}
                      />
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* User DIY & External Skin Packs */}
      <div>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-[var(--color-text-secondary)]">
            {t('themeDiy.savedThemesTitle')}
          </span>
          <div className="flex items-center gap-1.5">
            <input
              ref={fileInputRef}
              type="file"
              accept=".zip,.json,application/zip,application/json"
              className="hidden"
              data-testid="theme-pack-file-input"
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                void handleImportFile(file)
              }}
            />
            <Button
              size="xs"
              variant="ghost"
              icon={<Copy className="h-3.5 w-3.5" strokeWidth={1.75} />}
              onClick={() => void handleCopyAgentSpec()}
            >
              {t('themeDiy.copyAgentSpec')}
            </Button>
            <Button
              size="xs"
              variant="ghost"
              icon={<Upload className="h-3.5 w-3.5" strokeWidth={1.75} />}
              onClick={() => fileInputRef.current?.click()}
            >
              {t('themeDiy.importPack')}
            </Button>
          </div>
        </div>
        <p className="mb-2.5 rounded-[var(--radius-sm)] bg-[var(--color-surface-container-low)] px-2.5 py-1.5 text-[11px] leading-relaxed text-[var(--color-text-tertiary)]">
          {t('themeDiy.externalSkinGuide')}
        </p>

      {filtered.length === 0 ? (
        <p className="text-xs text-[var(--color-text-tertiary)]">
          {t('themeDiy.noSavedThemes')}
        </p>
      ) : (
        <div className="grid max-w-[600px] grid-cols-2 gap-3.5">
          {filtered.map((item) => {
            const selected = selectedThemeId === item.id
            return (
              <div
                key={item.id}
                data-testid={`custom-theme-card-${item.id}`}
                className="group flex min-w-0 flex-col gap-1.5"
              >
                <button
                  type="button"
                  aria-label={item.name}
                  aria-pressed={selected}
                  onClick={() => onSelect(item.id)}
                  className="grid min-w-0 justify-items-center gap-2 rounded-[var(--radius-md)] text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-surface-container)]"
                >
                  <span
                    aria-hidden="true"
                    className={cx(
                      'grid aspect-[16/10] w-full grid-cols-[28%_1fr] overflow-hidden rounded-[var(--radius-md)] transition-shadow duration-150',
                      selected
                        ? 'shadow-[0_0_0_2px_var(--color-brand)]'
                        : 'shadow-[inset_0_0_0_1px_var(--color-outline)] group-hover:shadow-[inset_0_0_0_1px_var(--color-border-strong)]',
                    )}
                  >
                    <span
                      className="flex flex-col gap-1 px-[16%] pt-[26%]"
                      style={{ backgroundColor: item.swatch.sidebar }}
                    >
                      <span className="h-[3px] rounded-full" style={{ backgroundColor: item.swatch.borderStrong }} />
                      <span className="h-[3px] w-2/3 rounded-full" style={{ backgroundColor: item.swatch.border }} />
                      <span className="h-[3px] w-3/4 rounded-full" style={{ backgroundColor: item.swatch.border }} />
                    </span>
                    <span
                      className="relative flex flex-col gap-1.5 overflow-hidden px-[14%] pb-[12%] pt-[20%]"
                      style={{ backgroundColor: item.swatch.background }}
                    >
                      <span className="h-[3px] w-3/5 rounded-full" style={{ backgroundColor: item.swatch.mutedText }} />
                      <span className="h-[3px] rounded-full" style={{ backgroundColor: item.swatch.borderStrong }} />
                      <span className="h-[3px] w-4/5 rounded-full" style={{ backgroundColor: item.swatch.borderStrong }} />
                      {getBuiltinMascotUrl(item.visuals?.mascot?.assetId) ? (
                        <img
                          src={getBuiltinMascotUrl(item.visuals?.mascot?.assetId)!}
                          alt=""
                          draggable={false}
                          className="pointer-events-none absolute right-1 bottom-0.5 h-10 w-auto object-contain opacity-85"
                        />
                      ) : (
                        <span className="mt-auto h-2 w-2 self-end rounded-full" style={{ backgroundColor: item.swatch.accent }} />
                      )}
                    </span>
                  </span>
                </button>
                <div className="flex items-center justify-between gap-1 px-0.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      className={cx(
                        'truncate text-xs',
                        selected ? 'font-medium text-[var(--color-text-primary)]' : 'text-[var(--color-text-secondary)]',
                      )}
                      title={item.description || item.name}
                    >
                      {item.name}
                    </span>
                    <Badge tone="neutral" size="xs">
                      {item.baseGround === 'dark' ? t('settings.general.appearance.dark') : t('settings.general.appearance.white')}
                    </Badge>
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <IconButton
                      size="2xs"
                      tone="muted"
                      icon={<Palette className="h-3 w-3" strokeWidth={1.75} />}
                      label={t('themeDiy.editTheme')}
                      onClick={() => void openStudio({
                        editThemeId: item.id,
                        ...(preferWindow !== undefined ? { preferWindow } : {}),
                      })}
                    />
                    <IconButton
                      size="2xs"
                      tone="muted"
                      icon={<Download className="h-3 w-3" strokeWidth={1.75} />}
                      label={t('themeDiy.exportPack')}
                      onClick={() => void handleExport(item)}
                    />
                    <IconButton
                      size="2xs"
                      tone="muted"
                      hoverTone="danger"
                      icon={<Trash2 className="h-3 w-3" strokeWidth={1.75} />}
                      label={t('themeDiy.deleteTheme')}
                      disabled={deletingId === item.id}
                      onClick={() => setPendingDeleteTheme(item)}
                    />
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}
      </div>

      <ThemePackImportDialog
        open={Boolean(pendingImportPreview)}
        preview={pendingImportPreview}
        importing={importingPack}
        onClose={() => {
          setPendingImportFile(null)
          setPendingImportPreview(null)
        }}
        onConfirm={handleConfirmImport}
      />

      <ConfirmDialog
        open={Boolean(pendingDeleteTheme)}
        onClose={() => {
          if (!deletingId) setPendingDeleteTheme(null)
        }}
        onConfirm={() => void handleConfirmDelete()}
        title={t('themeDiy.deleteConfirmTitle')}
        body={pendingDeleteTheme ? t('themeDiy.deleteConfirmBody', { name: pendingDeleteTheme.name }) : ''}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        confirmVariant="danger"
        loading={Boolean(deletingId)}
      />
    </div>
  )
}
