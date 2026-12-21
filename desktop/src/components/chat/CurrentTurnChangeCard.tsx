import { useCallback, useId, useMemo, useState } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'
import { getDisclosure, setDisclosure } from '@/lib/disclosureMemory'
import { ChevronDown, ChevronRight, ChevronUp, Ellipsis, FileDiff, TriangleAlert, Undo2 } from 'lucide-react'
import type { SessionTurnCheckpoint } from '../../api/sessions'
import { useTranslation, type TranslationKey } from '../../i18n'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { OpenWithMenu } from '@/components/composite/OpenWithMenu'
import { FileTypeIcon } from '@/components/ui/FileTypeIcon'
import { describeFileType, isPreviewableChangedFile, type OpenWithItem } from '../../lib/openWithItems'
import { buildOpenWithMenuItems } from '../../lib/openWithMenuItems'
import { openWithContextForWorkspaceFile } from '../../lib/openWithContextForHref'
import { isAbsoluteLocalPath, localFileUrl } from '../../lib/handlePreviewLink'
import { shouldOfferStaticHtmlPreview } from '../../lib/htmlPreviewPolicy'
import { getServerBaseUrl } from '../../lib/desktopRuntime'
import { useOpenTargetStore } from '../../stores/openTargetStore'
import { workspaceOpen } from '../../lib/workspace/openTarget'
import {
  fileExtension,
  isDelimitedTextFile,
  isWorkspaceAudioFile,
  isWorkspaceDocumentFile,
  isWorkspaceImageFile,
  isWorkspacePreviewableFile,
  isWorkspaceVideoFile,
} from '../../lib/fileCapabilities'
import { openLocalFileWithSystem, reportOpenFailure } from '../../lib/systemFileOpen'
import { useMobileViewport } from '../../hooks/useMobileViewport'
import { useScrollEdgeFade } from '@/hooks/useScrollEdgeFade'
import { isDesktopRuntime } from '../../lib/desktopRuntime'
import { MobileTurnDiffSheet } from './MobileTurnDiffSheet'

type CurrentTurnChangeCardProps = {
  sessionId: string
  checkpoint: SessionTurnCheckpoint
  workDir: string | null
  error: string | null
  isUndoing: boolean
  undoDisabled?: boolean
  showUndo?: boolean
  isLatest: boolean
  expanded: boolean
  onExpandedChange: (expanded: boolean) => void
  onUndo: () => void
}

type ChangedFileEntry = {
  apiPath: string
  displayPath: string
}

const COLLAPSED_COUNT = 5

export function CurrentTurnChangeCard({
  sessionId,
  checkpoint,
  workDir,
  error,
  isUndoing,
  undoDisabled,
  showUndo = true,
  isLatest,
  onUndo,
  expanded,
  onExpandedChange,
}: CurrentTurnChangeCardProps) {
  const t = useTranslation()
  const filesId = useId()
  const [openWith, setOpenWith] = useState<{ items: OpenWithItem[]; anchor: DOMRect; triggerEl: HTMLElement } | null>(null)
  const filesDisclosureKey = JSON.stringify(['turn-change-files', sessionId, checkpoint.target.targetUserMessageId])
  const [showAllFiles, setShowAllFiles] = useState(() => getDisclosure(filesDisclosureKey) ?? false)
  // A phone has no workspace beside the chat to open a file in; the turn's
  // change to it opens full height in a sheet instead.
  const isMobile = useMobileViewport() && !isDesktopRuntime()
  const [diffPath, setDiffPath] = useState<string | null>(null)
  const filesScrollFade = useScrollEdgeFade<HTMLDivElement>()

  const files = useMemo<ChangedFileEntry[]>(
    () => checkpoint.code.filesChanged
      .map((filePath) => ({
        apiPath: filePath,
        displayPath: relativizeWorkspacePath(filePath, workDir),
      }))
      .sort((a, b) => Number(isPreviewableChangedFile(b.displayPath)) - Number(isPreviewableChangedFile(a.displayPath))),
    [checkpoint.code.filesChanged, workDir],
  )

  const canCollapse = files.length > COLLAPSED_COUNT
  const visibleFiles = canCollapse && !showAllFiles
    ? files.slice(0, COLLAPSED_COUNT)
    : files
  const restoreAvailable = checkpoint.restoreAvailable !== false
  // Undo restores every file listed above, but a turn that also ran a writing
  // shell command may have touched files no checkpoint captured. Say so instead
  // of withholding the undo — the listed files are still exactly reversible.
  const unverifiedChangeSources = checkpoint.unverifiedChangeSources ?? []
  const hasUnverifiedChanges = showUndo && restoreAvailable && unverifiedChangeSources.length > 0

  const openChangedFile = useCallback((event: ReactMouseEvent<HTMLButtonElement>, fileEntry: ChangedFileEntry) => {
    if (isMobile) {
      setDiffPath(fileEntry.displayPath)
      return
    }
    const renderItem = event.currentTarget.closest<HTMLElement>('[data-chat-render-item-key]')
    const origin = {
      sourceTurnKey: renderItem?.dataset.chatRenderItemKey ?? checkpoint.target.targetUserMessageId,
      sourceElementId: event.currentTarget.id,
    }
    if (!isWorkspacePreviewableFile(fileEntry.displayPath)) {
      void openLocalFileWithSystem(fileEntry.apiPath).catch(() => reportOpenFailure(fileEntry.apiPath))
      return
    }
    // A changed file outside the workdir (absolute displayPath — e.g. another
    // drive) has no checkpoint baseline, so a diff is meaningless. Render html in
    // the in-app browser and everything else as a file preview (served by its
    // absolute path). In-workdir files keep the diff view.
    if (isAbsoluteLocalPath(fileEntry.displayPath)) {
      if (shouldOfferStaticHtmlPreview(fileEntry.displayPath, { siblingFiles: files.map((entry) => entry.displayPath) })) {
        workspaceOpen.browser(sessionId, localFileUrl(getServerBaseUrl(), fileEntry.apiPath), { origin })
        return
      }
      workspaceOpen.file(sessionId, fileEntry.displayPath, { origin })
      return
    }
    // Binary documents, raster images, videos, and audio have no line diff: the
    // turn's recorded diff for them is empty, so open the file preview directly.
    // Delimited text (.csv/.tsv) and .svg stay text-diffable in the review view.
    const isBinaryRasterImage = isWorkspaceImageFile(fileEntry.displayPath) && fileExtension(fileEntry.displayPath) !== 'svg'
    if (
      (isWorkspaceDocumentFile(fileEntry.displayPath) && !isDelimitedTextFile(fileEntry.displayPath))
      || isBinaryRasterImage
      || isWorkspaceVideoFile(fileEntry.displayPath)
      || isWorkspaceAudioFile(fileEntry.displayPath)
    ) {
      workspaceOpen.file(sessionId, fileEntry.displayPath, { origin })
      return
    }
    // Jump to the right-side workspace and show this turn's own recorded change
    // for that file. The `turn` source deliberately does not become a current-Git
    // comparison: the card is about what this turn did, not about what the
    // working tree happens to hold now.
    workspaceOpen.review(sessionId, {
      source: { kind: 'turn', turnKey: checkpoint.target.targetUserMessageId ?? '', userMessageIndex: checkpoint.target.userMessageIndex },
      path: fileEntry.displayPath,
      origin,
    })
  }, [checkpoint.target.targetUserMessageId, checkpoint.target.userMessageIndex, sessionId, files, isMobile])

  const handleOpenWith = useCallback((event: ReactMouseEvent<HTMLButtonElement>, fileEntry: ChangedFileEntry) => {
    event.stopPropagation()
    // Toggle: if the menu is already open, a second click on the trigger closes it
    // (the OpenWithMenu's outside-mousedown handler excludes the trigger, so its
    //  own click is the only thing that can close it on re-click).
    if (openWith) {
      setOpenWith(null)
      return
    }
    const triggerEl = event.currentTarget
    const rect = triggerEl.getBoundingClientRect()
    void (async () => {
      const targets = await useOpenTargetStore.getState().getTargetsForPath(fileEntry.apiPath)
      const ctx = openWithContextForWorkspaceFile(fileEntry.displayPath, fileEntry.apiPath, {
        sessionId,
        serverBaseUrl: getServerBaseUrl(),
        siblingFiles: files.map((entry) => entry.displayPath),
      })
      // The shared dependency factory, not a fourth hand-copied set: this call
      // site was the one that never adopted it, which is why the changed-file
      // menu was missing the copy entries every other surface has.
      const items = buildOpenWithMenuItems(ctx, targets, {
        sessionId,
        t: (k, v) => t(k as TranslationKey, v),
      })
      setOpenWith({ items, anchor: rect, triggerEl })
    })()
  }, [openWith, sessionId, t, files])

  if (files.length === 0) return null

  const cardLabel = isLatest
    ? t('chat.turnChangesLatestCardLabel')
    : t('chat.turnChangesHistoricalCardLabel')
  const subtitle = !restoreAvailable
    ? t('chat.turnChangesConversationOnlySubtitle')
    : hasUnverifiedChanges
      ? t('chat.turnChangesPartialCoverageSubtitle', {
          sources: unverifiedChangeSources.join(', '),
        })
      : isLatest
        ? t('chat.turnChangesLatestSubtitle')
        : t('chat.turnChangesCurrentWorkspaceDiff')
  const undoLabel = isLatest
    ? t('chat.turnChangesLatestUndo')
    : t('chat.turnChangesHistoricalUndo')
  const undoAria = isLatest
    ? t('chat.turnChangesLatestUndoAria')
    : t('chat.turnChangesHistoricalUndoAria')

  return (
    <section
      // Follows the message it belongs to inside the same rail box, so it takes a
      // top margin and no width of its own — `max-w-[900px]` here would have
      // overflowed the column once the rail indented it.
      className="mt-2.5 w-full overflow-x-clip rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-container-lowest)]"
      aria-label={cardLabel}
    >
      {/* One sticky 36px line. The disclosure's hit area is stretched over the
          whole row (its ::after), so the trailing chevron toggles too; the undo
          button is lifted above that layer to keep its own click. */}
      <div className={`sticky top-0 z-[var(--z-sticky)] flex h-9 items-center gap-2 bg-[var(--color-surface-container-lowest)] pl-3 pr-2 ${expanded || hasUnverifiedChanges || Boolean(error) ? 'rounded-t-[var(--radius-lg)]' : 'rounded-[var(--radius-lg)]'}`}>
        <button
          type="button"
          data-chat-disclosure="true"
          data-turn-change-disclosure="true"
          aria-expanded={expanded}
          aria-controls={filesId}
          aria-label={t(expanded ? 'chat.turnChangesCollapse' : 'chat.turnChangesExpand', { count: files.length })}
          onClick={() => {
            setOpenWith(null)
            onExpandedChange(!expanded)
          }}
          className="flex min-w-0 flex-1 items-center gap-2 text-left text-[13px] focus-visible:outline-none after:absolute after:inset-0 after:rounded-[var(--radius-lg)] focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-[var(--color-border-focus)]"
        >
          <FileDiff size={15} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-[var(--color-text-tertiary)]" />
          <span className="truncate font-medium tabular-nums text-[var(--color-text-primary)]">
            {t('chat.turnChangesTitle', { count: files.length })}
          </span>
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--color-surface-container-low)] px-1.5 py-0.5 font-mono text-xs tabular-nums">
            <span className="text-[var(--color-diff-added-text)]">+{checkpoint.code.insertions}</span>
            <span className="text-[var(--color-diff-removed-text)]">-{checkpoint.code.deletions}</span>
          </span>
        </button>

        {/* 无法恢复文件时，仍可选择只回退对话；不支持回滚的运行时仅展示只读文件变更卡片。 */}
        {showUndo && (
          <Button
            variant="secondary"
            size="xs"
            loading={isUndoing}
            disabled={undoDisabled}
            onClick={onUndo}
            aria-label={undoAria}
            title={subtitle}
            className="relative shrink-0"
            icon={<Undo2 size={13} strokeWidth={1.75} aria-hidden="true" />}
          >
            {isUndoing ? t('chat.turnChangesUndoing') : undoLabel}
          </Button>
        )}
        <ChevronRight
          size={14}
          strokeWidth={1.75}
          aria-hidden="true"
          className={`pointer-events-none shrink-0 text-[var(--color-text-tertiary)] transition-transform duration-150 motion-reduce:transition-none ${expanded ? 'rotate-90' : ''}`}
        />
      </div>

      {/* A partial checkpoint changes what undo will do, so that one stays in
          view; the routine "what this card compares" notes live in the hint. */}
      {hasUnverifiedChanges && (
        <div className="flex items-start gap-2 border-t border-[var(--color-border)] px-3 py-2 text-xs text-[var(--color-text-secondary)]">
          <TriangleAlert size={13} strokeWidth={1.75} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--color-warning)]" />
          <span className="min-w-0">{subtitle}</span>
        </div>
      )}

      <div id={filesId} hidden={!expanded}>
        {expanded && <div ref={filesScrollFade.ref} {...filesScrollFade.fadeProps} className="scrollbar-autohide scroll-edge-fade max-h-[320px] overflow-y-auto border-t border-[var(--color-border)] py-1">
          {visibleFiles.map((fileEntry) => {
            const fileName = fileEntry.displayPath.split('/').pop() || fileEntry.displayPath
            const directory = fileEntry.displayPath.slice(0, fileEntry.displayPath.length - fileName.length)
            const typeInfo = describeFileType(fileEntry.displayPath)
            const workspacePreviewable = isWorkspacePreviewableFile(fileEntry.displayPath)
            return (
              <div key={fileEntry.apiPath} className={`flex ${isMobile ? 'h-11' : 'h-8'} items-center gap-0.5 px-1.5`}>
                <button
                  type="button"
                  id={`turn-change-opener-${checkpoint.target.targetUserMessageId}-${encodeURIComponent(fileEntry.apiPath)}`}
                  data-source-turn-key={checkpoint.target.targetUserMessageId}
                  onClick={(event) => openChangedFile(event, fileEntry)}
                  aria-label={t(
                    workspacePreviewable
                      ? 'chat.turnChangesOpenInWorkspaceAria'
                      : 'chat.turnChangesOpenFileAria',
                    { path: fileEntry.displayPath },
                  )}
                  title={fileEntry.displayPath}
                  className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-[var(--radius-card-inner)] px-1.5 text-left transition-colors hover:bg-[var(--color-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)]"
                >
                  <FileTypeIcon path={fileEntry.displayPath} size={14} />
                  <span className="min-w-0 flex-1 truncate font-mono text-xs text-[var(--color-text-tertiary)]">
                    {directory}
                    <span className="font-medium text-[var(--color-text-primary)]">{fileName}</span>
                  </span>
                  <span className="shrink-0 text-[11px] text-[var(--color-text-tertiary)]">
                    {typeInfo.ext || t(typeInfo.categoryKey as Parameters<typeof t>[0])}
                  </span>
                  <ChevronRight size={14} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-[var(--color-text-tertiary)]" />
                </button>
                <IconButton
                  icon={<Ellipsis size={14} strokeWidth={1.75} aria-hidden="true" />}
                  label={t('openWith.title')}
                  size="xs"
                  tone="muted"
                  onClick={(event) => handleOpenWith(event, fileEntry)}
                />
              </div>
            )
          })}
        </div>}

        {expanded && canCollapse && (
          <button
            type="button"
            data-chat-disclosure="true"
            aria-expanded={showAllFiles}
            onClick={() => {
              setDisclosure(filesDisclosureKey, !showAllFiles)
              setShowAllFiles(!showAllFiles)
            }}
            className="flex h-8 w-full items-center justify-center gap-1 border-t border-[var(--color-border)] px-4 text-xs text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)]"
          >
            {showAllFiles ? (
              <>
                {t('chat.turnChangesShowLess')}
                <ChevronUp size={14} strokeWidth={1.75} />
              </>
            ) : (
              <>
                {t('chat.turnChangesShowMore', { count: String(files.length - COLLAPSED_COUNT) })}
                <ChevronDown size={14} strokeWidth={1.75} />
              </>
            )}
          </button>
        )}

      </div>

      {error && (
        <div role="alert" className="rounded-b-[var(--radius-lg)] border-t border-[var(--color-border)] bg-[var(--color-error-container)] px-3 py-2 text-xs text-[var(--color-on-error-container)]">
          {error}
        </div>
      )}

      {openWith && <OpenWithMenu items={openWith.items} anchor={openWith.anchor} triggerEl={openWith.triggerEl} onClose={() => setOpenWith(null)} />}
      {isMobile && checkpoint.target.targetUserMessageId ? (
        <MobileTurnDiffSheet
          sessionId={sessionId}
          targetUserMessageId={checkpoint.target.targetUserMessageId}
          userMessageIndex={checkpoint.target.userMessageIndex}
          paths={files.map((entry) => entry.displayPath)}
          openPath={diffPath}
          onOpenPathChange={setDiffPath}
        />
      ) : null}
    </section>
  )
}

export function relativizeWorkspacePath(filePath: string, workDir: string | null): string {
  const normalizedPath = filePath.replace(/\\/g, '/')
  const isAbsolute = normalizedPath.startsWith('/') || /^[a-zA-Z]:\//.test(normalizedPath)
  if (!workDir || !isAbsolute) return normalizedPath

  const normalizedWorkDir = workDir.replace(/\\/g, '/').replace(/\/+$/, '')
  const comparablePath = normalizedPath.toLowerCase()
  const comparableWorkDir = normalizedWorkDir.toLowerCase()
  if (comparablePath === comparableWorkDir) return ''
  if (comparablePath.startsWith(`${comparableWorkDir}/`)) {
    return normalizedPath.slice(normalizedWorkDir.length + 1)
  }
  return normalizedPath
}
