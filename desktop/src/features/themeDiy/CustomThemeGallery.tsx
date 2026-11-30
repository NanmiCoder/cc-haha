import { useRef, useState } from 'react'
import { Download, Palette, Trash2, Upload } from 'lucide-react'
import type { CustomThemeItem } from '@/api/themes'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { useTranslation } from '@/i18n'
import { cx } from '@/lib/cx'
import { useCustomThemeStore } from '@/stores/customThemeStore'
import { useUIStore } from '@/stores/uiStore'
import { getBuiltinMascotUrl } from './themeVisualAssets'

type CustomThemeGalleryProps = {
  groundFilter?: 'light' | 'dark'
  selectedThemeId: string | null
  onSelect: (themeId: string) => void
}

export function CustomThemeGallery({
  groundFilter,
  selectedThemeId,
  onSelect,
}: CustomThemeGalleryProps) {
  const t = useTranslation()
  const themes = useCustomThemeStore((s) => s.themes)
  const openStudio = useCustomThemeStore((s) => s.openStudio)
  const deleteCustomTheme = useCustomThemeStore((s) => s.deleteCustomTheme)
  const importThemeJson = useCustomThemeStore((s) => s.importThemeJson)
  const addToast = useUIStore((s) => s.addToast)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)

  const filtered = groundFilter
    ? themes.filter((item) => item.baseGround === groundFilter)
    : themes

  const handleExport = (theme: CustomThemeItem) => {
    const payload = {
      schemaVersion: theme.schemaVersion,
      id: theme.id,
      name: theme.name,
      ...(theme.description ? { description: theme.description } : {}),
      baseGround: theme.baseGround,
      tokens: theme.tokens,
      ...(theme.terminalTokens ? { terminalTokens: theme.terminalTokens } : {}),
      windowBackground: theme.windowBackground,
      ...(theme.visuals ? { visuals: theme.visuals } : {}),
    }
    const blob = new Blob([`${JSON.stringify(payload, null, 2)}\n`], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${theme.id}.theme.json`
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const handleDelete = async (theme: CustomThemeItem) => {
    setDeletingId(theme.id)
    try {
      await deleteCustomTheme(theme.id)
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
      const text = await file.text()
      const imported = await importThemeJson(text)
      addToast({ type: 'success', message: t('themeDiy.importedToast', { name: imported.name }) })
    } catch (error) {
      addToast({ type: 'error', message: error instanceof Error ? error.message : t('themeDiy.importFailed') })
    }
  }

  return (
    <div className="mt-4 border-t border-[var(--color-border)] pt-3.5">
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-[var(--color-text-secondary)]">
          {t('themeDiy.savedThemesTitle')}
        </span>
        <div className="flex items-center gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              void handleImportFile(file)
            }}
          />
          <Button
            size="xs"
            variant="ghost"
            icon={<Upload className="h-3.5 w-3.5" strokeWidth={1.75} />}
            onClick={() => fileInputRef.current?.click()}
          >
            {t('themeDiy.importJson')}
          </Button>
        </div>
      </div>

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
                      onClick={() => void openStudio({ editThemeId: item.id })}
                    />
                    <IconButton
                      size="2xs"
                      tone="muted"
                      icon={<Download className="h-3 w-3" strokeWidth={1.75} />}
                      label={t('themeDiy.exportJson')}
                      onClick={() => handleExport(item)}
                    />
                    <IconButton
                      size="2xs"
                      tone="muted"
                      hoverTone="danger"
                      icon={<Trash2 className="h-3 w-3" strokeWidth={1.75} />}
                      label={t('themeDiy.deleteTheme')}
                      disabled={deletingId === item.id}
                      onClick={() => void handleDelete(item)}
                    />
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
