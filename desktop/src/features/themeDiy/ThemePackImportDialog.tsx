import { useEffect, useState } from 'react'
import { AlertTriangle, Check, Image as ImageIcon } from 'lucide-react'
import type { SkinPackInspectResult } from '@/api/themes'
import { ActionDialog } from '@/components/ui/ActionDialog'
import { Badge } from '@/components/ui/Badge'
import { Input } from '@/components/ui/Input'
import { useTranslation } from '@/i18n'
import { getBuiltinMascotUrl } from './themeVisualAssets'

type ThemePackImportDialogProps = {
  open: boolean
  preview: SkinPackInspectResult | null
  importing: boolean
  onClose: () => void
  onConfirm: (customName: string) => void | Promise<void>
}

export function ThemePackImportDialog({
  open,
  preview,
  importing,
  onClose,
  onConfirm,
}: ThemePackImportDialogProps) {
  const t = useTranslation()
  const [name, setName] = useState('')

  useEffect(() => {
    if (preview?.name) {
      setName(preview.name)
    }
  }, [preview?.name])

  if (!preview) return null

  const contrastErrors = preview.contrast.issues.filter((issue) => issue.severity === 'error').length
  const builtinMascotUrl = getBuiltinMascotUrl(preview.visuals?.mascot?.assetId)
  const assetListText = preview.bundledAssets
    .map((asset) => asset.path.split('/').pop() ?? asset.path)
    .join(', ')

  return (
    <ActionDialog
      open={open}
      onClose={onClose}
      title={t('themeDiy.importDialogTitle')}
      loading={importing}
      width={460}
      body={(
        <div className="space-y-4">
          {/* Mini Skin Swatch Preview */}
          <div className="flex items-start gap-3.5 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] p-3">
            <span
              aria-hidden="true"
              className="grid aspect-[16/10] w-32 shrink-0 grid-cols-[28%_1fr] overflow-hidden rounded-[var(--radius-md)] shadow-[inset_0_0_0_1px_var(--color-outline)]"
            >
              <span
                className="flex flex-col gap-1 px-[16%] pt-[26%]"
                style={{ backgroundColor: preview.swatch.sidebar }}
              >
                <span className="h-[3px] rounded-full" style={{ backgroundColor: preview.swatch.borderStrong }} />
                <span className="h-[3px] w-2/3 rounded-full" style={{ backgroundColor: preview.swatch.border }} />
                <span className="h-[3px] w-3/4 rounded-full" style={{ backgroundColor: preview.swatch.border }} />
              </span>
              <span
                className="relative flex flex-col gap-1.5 overflow-hidden px-[14%] pb-[12%] pt-[20%]"
                style={{ backgroundColor: preview.swatch.background }}
              >
                <span className="h-[3px] w-3/5 rounded-full" style={{ backgroundColor: preview.swatch.mutedText }} />
                <span className="h-[3px] rounded-full" style={{ backgroundColor: preview.swatch.borderStrong }} />
                <span className="h-[3px] w-4/5 rounded-full" style={{ backgroundColor: preview.swatch.borderStrong }} />
                {builtinMascotUrl ? (
                  <img
                    src={builtinMascotUrl}
                    alt=""
                    draggable={false}
                    className="pointer-events-none absolute right-1 bottom-0.5 h-9 w-auto object-contain opacity-90"
                  />
                ) : (
                  <span className="mt-auto h-2 w-2 self-end rounded-full" style={{ backgroundColor: preview.swatch.accent }} />
                )}
              </span>
            </span>

            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge tone="neutral" size="xs">
                  {preview.baseGround === 'dark'
                    ? t('settings.general.appearance.dark')
                    : t('settings.general.appearance.white')}
                </Badge>
                <Badge tone="neutral" size="xs">
                  {preview.format === 'zip'
                    ? t('themeDiy.importDialogFormatZip')
                    : t('themeDiy.importDialogFormatJson')}
                </Badge>
                <Badge tone={preview.contrast.passed ? 'success' : 'warning'} size="xs">
                  {preview.contrast.passed ? (
                    <span className="inline-flex items-center gap-1">
                      <Check className="h-3 w-3" strokeWidth={1.75} />
                      {t('themeDiy.contrastPass')}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1">
                      <AlertTriangle className="h-3 w-3" strokeWidth={1.75} />
                      {t('themeDiy.contrastWarn', { count: contrastErrors })}
                    </span>
                  )}
                </Badge>
              </div>
              {preview.description && (
                <p className="line-clamp-2 text-xs leading-5 text-[var(--color-text-secondary)]">
                  {preview.description}
                </p>
              )}
              <p className="flex items-center gap-1.5 text-[11px] text-[var(--color-text-tertiary)]">
                <ImageIcon className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                <span className="truncate">
                  {preview.bundledAssets.length > 0
                    ? t('themeDiy.importDialogAssets', { count: preview.bundledAssets.length, files: assetListText })
                    : t('themeDiy.importDialogNoAssets')}
                </span>
              </p>
            </div>
          </div>

          {/* Custom Skin Name Input */}
          <div className="space-y-1.5">
            <label
              htmlFor="theme-pack-import-name"
              className="block text-xs font-medium text-[var(--color-text-secondary)]"
            >
              {t('themeDiy.importDialogNameLabel')}
            </label>
            <Input
              id="theme-pack-import-name"
              data-testid="theme-pack-import-name-input"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={t('themeDiy.saveNamePlaceholder')}
              autoFocus
            />
          </div>
        </div>
      )}
      actions={[
        {
          label: t('common.cancel'),
          variant: 'secondary',
          onClick: onClose,
        },
        {
          label: t('themeDiy.importDialogConfirm'),
          variant: 'primary',
          disabled: !name.trim(),
          loading: importing,
          onClick: () => onConfirm(name.trim()),
        },
      ]}
    />
  )
}
