import { useState } from 'react'
import { useTranslation } from '@/i18n'
import { Button } from '@/components/ui/Button'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { Modal } from '@/components/ui/Modal'

type Props = {
  paths: ReadonlySet<string>
  onClose: () => void
  onRestore: (path: string) => void
  onRestoreAll: () => void
}

export function HiddenProjectsDialog({ paths, onClose, onRestore, onRestoreAll }: Props) {
  const t = useTranslation()
  const [confirming, setConfirming] = useState(false)
  const title = t('sidebar.restoreHiddenProjects', { count: paths.size })
  return (
    <Modal
      open
      title={title}
      onClose={onClose}
      typography="interface"
      footer={paths.size > 1 && (
        <Button variant="secondary" onClick={() => setConfirming(true)}>
          {t('sidebar.restoreAllProjects')}
        </Button>
      )}
    >
      <ul className="space-y-2">
        {[...paths].map(path => (
          <li key={path} className="flex items-center gap-3">
            <span dir="auto" className="min-w-0 flex-1 break-all text-sm text-[var(--color-text-primary)]">{path}</span>
            <Button
              size="sm"
              className="shrink-0"
              aria-label={`${t('sidebar.restoreProjectToSidebar')} ${path}`}
              onClick={() => onRestore(path)}
            >
              {t('sidebar.restoreProjectToSidebar')}
            </Button>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={onRestoreAll}
        title={t('sidebar.restoreAllProjects')}
        body={t('sidebar.confirmRestoreAllProjects', { count: paths.size })}
        confirmLabel={t('sidebar.restoreAllProjects')}
        cancelLabel={t('common.cancel')}
        confirmVariant="primary"
      />
    </Modal>
  )
}
