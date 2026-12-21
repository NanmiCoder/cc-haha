import { useCallback, useRef, useState } from 'react'
import { Check, Hand } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { useTranslation } from '@/i18n'
import {
  RemoteBrowserLiveView,
  type RemoteBrowserLiveControlHandle,
  type RemoteBrowserLiveViewMeta,
} from './RemoteBrowserLiveView'

type Props = {
  open: boolean
  onClose: () => void
  tabId?: string
  sessionId?: string
  takeoverId?: string
}

export function RemoteBrowserLiveViewModal({
  open,
  onClose,
  tabId,
  sessionId,
  takeoverId,
}: Props) {
  const t = useTranslation()
  const controlRef = useRef<RemoteBrowserLiveControlHandle | null>(null)
  const [pageTitle, setPageTitle] = useState('')
  const [controlState, setControlState] = useState<string>('idle')
  const [resuming, setResuming] = useState(false)

  const handleMetaChange = useCallback((meta: RemoteBrowserLiveViewMeta) => {
    if (meta.title) setPageTitle(meta.title)
    if (meta.controlState) setControlState(meta.controlState)
  }, [])

  const handleResumeClick = async () => {
    setResuming(true)
    try {
      await controlRef.current?.resume()
    } finally {
      setResuming(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={pageTitle ? `${t('browserUse.liveView.title')} · ${pageTitle}` : t('browserUse.liveView.title')}
      width={920}
      footer={(
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-[var(--color-text-tertiary)]">
            {t('browserUse.liveView.interactiveHint')}
          </span>
          <div className="flex items-center gap-2">
            {sessionId && controlState !== 'takeover' ? (
              <Button
                variant="secondary"
                size="sm"
                icon={<Hand size={13} strokeWidth={1.75} aria-hidden="true" />}
                onClick={() => controlRef.current?.takeover()}
              >
                {t('browserUse.overlay.takeover')}
              </Button>
            ) : null}
            {sessionId && controlState === 'takeover' ? (
              <Button
                variant="primary"
                size="sm"
                loading={resuming}
                icon={<Check size={13} strokeWidth={1.75} aria-hidden="true" />}
                onClick={() => { void handleResumeClick() }}
              >
                {t('browserUse.overlay.resume')}
              </Button>
            ) : null}
            <Button variant="ghost" size="sm" onClick={onClose}>
              {t('common.close')}
            </Button>
          </div>
        </div>
      )}
    >
      <RemoteBrowserLiveView
        active={open}
        variant="modal"
        tabId={tabId}
        sessionId={sessionId}
        takeoverId={takeoverId}
        controlRef={controlRef}
        onMetaChange={handleMetaChange}
        onResumed={onClose}
      />
    </Modal>
  )
}
