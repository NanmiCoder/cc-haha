import { Globe, Monitor, X } from 'lucide-react'
import { useTranslation } from '@/i18n'
import { ActionDialog } from '@/components/ui/ActionDialog'
import type { BrowserPreferredTarget } from '@/api/browserUse'

type Props = {
  open: boolean
  loading?: boolean
  onClose: () => void
  onConfirm: () => void | Promise<void>
}

export function BrowserUseEnableDialog({
  open,
  loading = false,
  onClose,
  onConfirm,
}: Props) {
  const t = useTranslation()

  return (
    <ActionDialog
      open={open}
      onClose={onClose}
      title={t('settings.browserUse.enableDialogTitle')}
      width={480}
      loading={loading}
      body={(
        <div className="space-y-4 text-[13px] leading-[1.6] text-[var(--color-text-secondary)]">
          <div className="flex items-start gap-2.5 rounded-[var(--radius-card-inner)] bg-[var(--color-info-container)] px-3 py-2.5 text-[var(--color-on-info-container)]">
            <Globe size={16} strokeWidth={1.75} aria-hidden="true" className="mt-0.5 shrink-0" />
            <p className="font-medium">{t('settings.browserUse.enableDialogSummary')}</p>
          </div>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>{t('settings.browserUse.enableDialogWorkspace')}</li>
            <li>{t('settings.browserUse.enableDialogChrome')}</li>
            <li>{t('settings.browserUse.enableDialogTakeover')}</li>
          </ul>
          <p className="rounded-[var(--radius-card-inner)] bg-[var(--color-surface-container)] px-3 py-2 text-xs leading-[1.5] text-[var(--color-text-tertiary)]">
            {t('settings.browserUse.enableDialogNoOsPerms')}
          </p>
        </div>
      )}
      actions={[
        {
          label: t('common.cancel'),
          onClick: onClose,
          variant: 'secondary',
        },
        {
          label: t('settings.browserUse.enableDialogConfirm'),
          onClick: onConfirm,
          variant: 'primary',
          loading,
        },
      ]}
    />
  )
}

const TARGET_CYCLE: readonly BrowserPreferredTarget[] = ['auto', 'workspace', 'chrome']

/**
 * Compact target selector chip shown in the composer toolbar and message editor
 * while Browser Use is armed for the next message. Clicking the target label
 * cycles Auto -> Workspace -> Chrome; the trailing close button disarms it for
 * this message. Without `onChange` and `onRemove` it is the read-only record
 * on a sent message.
 */
export function BrowserUseTargetPill({
  target,
  remoteHostName,
  onOpenLiveView,
  onChange,
  onRemove,
  touch = false,
}: {
  target: BrowserPreferredTarget
  remoteHostName?: string
  onOpenLiveView?: () => void
  onChange?: (next: BrowserPreferredTarget) => void
  onRemove?: () => void
  touch?: boolean
}) {
  const t = useTranslation()
  const isRemoteLocked = Boolean(remoteHostName)
  const labelKey = target === 'workspace'
    ? 'settings.browserUse.targetWorkspace'
    : target === 'chrome'
      ? 'settings.browserUse.targetChrome'
      : 'settings.browserUse.targetAuto'
  const nextTarget = TARGET_CYCLE[(TARGET_CYCLE.indexOf(target) + 1) % TARGET_CYCLE.length] ?? 'auto'
  const remoteTargetLabel = remoteHostName
    ? t('chat.capabilities.browserUseRemoteTarget', { host: remoteHostName })
    : t(labelKey)
  const labelContent = (
    <>
      {isRemoteLocked ? (
        <Monitor size={12} strokeWidth={1.75} aria-hidden="true" />
      ) : (
        <Globe size={12} strokeWidth={1.75} aria-hidden="true" />
      )}
      <span>{t('chat.capabilities.browserUseShort')}</span>
      <span className="opacity-75">· {remoteTargetLabel}</span>
    </>
  )
  const hasActionButton = isRemoteLocked ? Boolean(onOpenLiveView) : Boolean(onChange)

  return (
    <span
      data-testid="browser-use-target-pill"
      className={`control-bevel inline-flex shrink-0 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--color-primary-fixed-dim)] bg-[var(--color-brand-soft)] ${hasActionButton || onRemove ? 'pl-1' : 'px-2'} text-xs font-medium text-[var(--color-on-brand-soft)] ${touch ? 'h-9' : 'h-6'}`}
    >
      {isRemoteLocked && onOpenLiveView ? (
        <button
          type="button"
          onClick={onOpenLiveView}
          aria-label={t('chat.capabilities.browserUseOpenRemoteLiveView', { host: remoteHostName! })}
          title={t('chat.capabilities.browserUseOpenRemoteLiveView', { host: remoteHostName! })}
          className="inline-flex h-full cursor-pointer items-center gap-1 rounded-[var(--radius-xs)] px-1 text-left hover:bg-[var(--color-brand-soft-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
        >
          {labelContent}
        </button>
      ) : !isRemoteLocked && onChange ? (
        <button
          type="button"
          onClick={() => onChange(nextTarget)}
          aria-label={t('chat.capabilities.browserUseTargetCycle', { target: t(labelKey) })}
          title={t('chat.capabilities.browserUseTargetCycle', { target: t(labelKey) })}
          className="inline-flex h-full cursor-pointer items-center gap-1 rounded-[var(--radius-xs)] px-1 text-left hover:bg-[var(--color-brand-soft-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
        >
          {labelContent}
        </button>
      ) : (
        <span className={`inline-flex items-center gap-1 ${onRemove ? 'px-1' : ''}`}>
          {labelContent}
        </span>
      )}
      {onRemove ? (
        <button
          type="button"
          onClick={onRemove}
          aria-label={t('chat.capabilities.browserUseRemove')}
          title={t('chat.capabilities.browserUseRemove')}
          className={`inline-flex h-full cursor-pointer items-center justify-center rounded-[var(--radius-xs)] hover:bg-[var(--color-brand-soft-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] ${touch ? 'w-9' : 'w-6'}`}
        >
          <X size={12} strokeWidth={1.75} aria-hidden="true" />
        </button>
      ) : null}
    </span>
  )
}
