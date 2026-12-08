import { useState } from 'react'
import { ActionDialog } from '@/components/ui/ActionDialog'
import { Checkbox } from '@/components/ui/Checkbox'
import { useTranslation } from '@/i18n'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'

/**
 * Asks where a remote environment should appear when it has no window yet.
 *
 * Only the two ways of showing it are offered. Opening a new window never stops
 * the local service, so that path must not present a stop option: releasing the
 * machine's resources is what the explicit stop entry is for.
 */
export function RemoteWindowModeDialog() {
  const t = useTranslation()
  const pending = useServerConnectionStore((s) => s.pendingWindowModeChoice)
  const switching = useServerConnectionStore((s) => s.switching)
  const answerWindowModeChoice = useServerConnectionStore((s) => s.answerWindowModeChoice)
  const cancelPendingWindowModeChoice = useServerConnectionStore((s) => s.cancelPendingWindowModeChoice)

  const [rememberChoice, setRememberChoice] = useState(false)

  // The checkbox is a per-question answer, never a sticky one: a remembered
  // choice would silently apply the mode the next dialog never showed.
  const close = () => {
    setRememberChoice(false)
    cancelPendingWindowModeChoice()
  }

  const answer = (mode: 'newWindow' | 'currentWindow') => {
    setRememberChoice(false)
    void answerWindowModeChoice(mode, rememberChoice)
  }

  return (
    <ActionDialog
      open={pending !== null}
      onClose={close}
      title={t('serverConnection.windowModeDialogTitle')}
      body={
        pending ? (
          <div className="space-y-3">
            <p className="text-sm leading-6 text-[var(--color-text-secondary)]">
              {t('serverConnection.windowModeDialogBody', { name: pending.targetName })}
            </p>
            <p className="text-xs leading-5 text-[var(--color-text-tertiary)]">
              {t('serverConnection.windowModeNewWindowHint')}
            </p>
            <Checkbox
              label={t('serverConnection.windowModeRememberChoice')}
              description={t('serverConnection.windowModeRememberChoiceHint')}
              checked={rememberChoice}
              onChange={(event) => setRememberChoice(event.target.checked)}
            />
          </div>
        ) : ''
      }
      loading={switching}
      width={500}
      actions={
        pending
          ? [
              {
                label: t('common.cancel'),
                variant: 'ghost',
                onClick: close,
              },
              {
                label: t('serverConnection.windowModeCurrentWindow'),
                variant: 'secondary',
                onClick: () => answer('currentWindow'),
              },
              {
                label: t('serverConnection.windowModeNewWindow'),
                variant: 'primary',
                onClick: () => answer('newWindow'),
              },
            ]
          : []
      }
    />
  )
}
