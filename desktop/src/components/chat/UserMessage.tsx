import { OpenWithMenu } from '@/components/composite/OpenWithMenu'
import { Button } from '@/components/ui/Button'
import { buildOpenWithMenuItemsForHref } from '@/lib/openWithMenuItems'
import type { OpenWithItem } from '@/lib/openWithItems'
import { openSessionSource, sessionSourceTitle } from '@/lib/sessionNavigation'
import { memo, useCallback, useMemo, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { Box, Puzzle, SquareSlash, UsersRound } from 'lucide-react'
import type { UIAttachment } from '../../types/chat'
import { useTranslation, type TranslationKey } from '../../i18n'
import { isAntigravitySwarmRequest, stripAgentTeamRequest } from '../../lib/agentTeamRequest'
import { stripBrowserUseRequest } from '../../lib/browserUseRequest'
import { openPreviewLink } from '../../lib/openPreviewLink'
import { splitTextByUrls } from '../../lib/urlBoundary'
import { hasCapabilitySentence, parseUserMessageSegments } from '../../lib/userMessageCapabilities'
import { capabilityKey, useCapabilityCatalogStore } from '../../stores/capabilityCatalogStore'
import { extractRestoredUserDisplay } from '../../stores/chatStore'
import { BrowserUseTargetPill } from '@/components/browser-use/BrowserUseEnableDialog'
import { AgentTeamChip } from './AgentTeamChip'
import { AttachmentGallery } from './AttachmentGallery'
import { MessageActionBar, type MessageBranchAction, type MessageEditAction } from './MessageActionBar'
import { UserMessageEditor } from './UserMessageEditor'
import { useMessageActionMenu } from './useMessageActionMenu'
import type { UserMessageEditDraft } from './userMessageEdit'
import { MarkdownRenderer } from '../markdown/MarkdownRenderer'
import type { PreviewLinkTarget } from '@/lib/previewLinkRouter'

/**
 * Edit-and-resend for one prompt. The draft lives with the caller, not in this
 * component, so it survives the row being virtualized away and remounted.
 */
export type UserMessageEditAction = {
  label: string
  editing: boolean
  submitting: boolean
  disabled: boolean
  /** Why the action is disabled, when the user can do something about it. */
  disabledReason?: string
  getDraft: () => UserMessageEditDraft
  onStart: () => void
  onCancel: () => void
  onDraftChange: (draft: UserMessageEditDraft) => void
  onSubmit: (draft: UserMessageEditDraft) => void
}

type Props = {
  content: string
  /** What reached the model; the composer's team switch and pills live only here. */
  modelContent?: string
  sessionReferences?: Array<{ sessionId: string }>
  /** Set when this message was delivered from another collaborating session. */
  collaboration?: { sourceSessionId: string; messageId?: string }
  attachments?: UIAttachment[]
  branchAction?: MessageBranchAction
  editAction?: UserMessageEditAction
  timestamp?: number
  sessionId?: string
  /** Set when this turn came from another agent rather than from the user. */
  teammateFrom?: string
  teammateAvatarSrc?: string
  teammateAvatarKey?: string
  teammateAccent?: string
  /** Adjacent user messages tighten their facing right-hand corners into a cohesive stack. */
  consecutiveBefore?: boolean
  consecutiveAfter?: boolean
  /** Render agent-dispatched task prompts (e.g. SubAgent run views) as Markdown. */
  renderMarkdown?: boolean
}

export const UserMessage = memo(function UserMessage({
  content,
  modelContent,
  sessionReferences,
  collaboration,
  attachments,
  branchAction,
  editAction,
  timestamp,
  sessionId,
  teammateFrom,
  teammateAvatarSrc,
  teammateAvatarKey,
  teammateAccent,
  consecutiveBefore = false,
  consecutiveAfter = false,
  renderMarkdown = false,
}: Props) {
  const t = useTranslation()
  const [openWith, setOpenWith] = useState<{ items: OpenWithItem[]; anchor: DOMRect } | null>(null)
  const hasText = content.trim().length > 0
  const actionBarEditAction = useMemo<MessageEditAction | undefined>(
    () => editAction
      ? {
          label: editAction.label,
          disabled: editAction.disabled,
          disabledReason: editAction.disabledReason,
          onEdit: editAction.onStart,
        }
      : undefined,
    [editAction],
  )
  // A teammate's message offers copy only; the user's own adds branch and edit.
  const actionMenu = useMessageActionMenu(teammateFrom
    ? { copyText: hasText ? content : undefined, timestamp }
    : { copyText: hasText ? content : undefined, branchAction, editAction: actionBarEditAction, timestamp })

  // The operator's prompt is literal text, NOT markdown — `**`, `#` and file
  // paths have to stay exactly as typed. Teammate traffic is rendered separately
  // below because agent-to-agent messages intentionally use Markdown.
  const display = useMemo(() => {
    const agentTeam = modelContent
      ? (stripAgentTeamRequest(modelContent).requested || (isAntigravitySwarmRequest(modelContent) && !isAntigravitySwarmRequest(content)))
      : false
    const browserRequest = modelContent ? stripBrowserUseRequest(modelContent) : null
    const browserUse = browserRequest?.requested ? (browserRequest.target ?? 'auto') : null
    // A live bubble shows the composer's `@Label` projection; the model text
    // carries the capability itself, so read pills from it when it has them.
    const restored = modelContent ? extractRestoredUserDisplay(modelContent).content.trim() : ''
    const text = restored && hasCapabilitySentence(restored) ? restored : content
    return { agentTeam, browserUse, segments: parseUserMessageSegments(text) }
  }, [content, modelContent])
  const catalog = useCapabilityCatalogStore((state) => state.entries)

  const handleLinkClick = useCallback(
    (href: PreviewLinkTarget, event: ReactMouseEvent<HTMLElement>): boolean => {
      if (!sessionId) return false
      const handled = openPreviewLink(href, sessionId)
      if (handled) event.preventDefault()
      return handled
    },
    [sessionId],
  )

  const handleLinkContextMenu = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (!sessionId) return
    const link = (event.target as HTMLElement).closest<HTMLAnchorElement>('a[href]')
    if (!link) return
    const href = link.getAttribute('href')
    if (!href || !/^https?:\/\//i.test(href)) return

    event.preventDefault()
    const anchor = link.getBoundingClientRect()
    void buildOpenWithMenuItemsForHref(href, {
      sessionId,
      t: (key, vars) => t(key as TranslationKey, vars),
    }).then((items) => {
      if (items.length > 0) setOpenWith({ items, anchor })
    })
  }, [sessionId, t])

  const renderText = (text: string, key: number): ReactNode[] =>
    splitTextByUrls(text).map((segment, index) =>
      segment.type === 'url' ? (
        <a
          key={`${key}-${index}`}
          href={segment.value}
          target="_blank"
          rel="noreferrer noopener"
          className="text-[var(--color-text-accent)] underline decoration-[1px] underline-offset-[3px] decoration-[var(--color-text-accent)] [overflow-wrap:anywhere] hover:decoration-[2px]"
          onClick={(event) => handleLinkClick(segment.value, event)}
        >
          {segment.value}
        </a>
      ) : (
        segment.value
      ),
    )

  const body: ReactNode = display.segments.map((segment, index) => {
    if (segment.type === 'text') return renderText(segment.text, index)
    if (segment.type === 'command') {
      return (
        <span key={index} data-user-message-pill="command" className="composer-mention composer-mention--command composer-mention--static">
          <SquareSlash size={14} strokeWidth={1.75} aria-hidden="true" className="composer-mention-icon" />
          {segment.name}
        </span>
      )
    }
    // Show the pill the user picked: its display name and brand icon when the
    // composer listed it, else the name the identity carries.
    const known = catalog[capabilityKey(segment.type, segment.id)]
    const Icon = segment.type === 'skill' ? Box : Puzzle
    return (
      <span
        key={index}
        data-user-message-pill={segment.type}
        title={segment.id}
        className={`composer-mention composer-mention--${segment.type} composer-mention--static`}
      >
        {known?.icon
          ? <img className="composer-mention-brand-icon" src={`${import.meta.env.BASE_URL}${known.icon.slice(1)}`} alt="" draggable={false} />
          : <Icon size={14} strokeWidth={1.75} aria-hidden="true" className="composer-mention-icon" />}
        @{known?.label ?? segment.label}
      </span>
    )
  })

  // A teammate's instruction is not the user speaking, so it does not take the
  // user's right-aligned bubble. Attributing and left-aligning it is what gives
  // a member transcript the same read-at-a-glance structure the main session
  // has: prompt right, everything the agents said left.
  if (teammateFrom) {
    return (
      <div className="flex justify-start">
        <div
          data-message-shell="teammate"
          data-teammate-from={teammateFrom}
          {...actionMenu.pressProps}
          className={`group relative flex min-w-0 max-w-[82%] flex-col items-start lg:max-w-[680px] ${actionMenu.pressClassName}`}
        >
          <div className="mb-1.5 flex min-w-0 items-center gap-2 px-0.5 text-xs text-[var(--color-text-tertiary)]">
            {teammateAvatarSrc ? (
              <span
                data-testid="teammate-message-avatar"
                data-avatar-key={teammateAvatarKey}
                aria-hidden="true"
                className="relative h-8 w-7 shrink-0"
              >
                <img
                  src={teammateAvatarSrc}
                  alt=""
                  draggable={false}
                  className="h-full w-full select-none object-contain drop-shadow-[0_2px_2px_rgba(0,0,0,0.14)]"
                />
                <span
                  className="absolute bottom-0 left-1/2 h-1 w-4 -translate-x-1/2 rounded-full border border-[var(--color-surface)]"
                  style={{ background: teammateAccent }}
                />
              </span>
            ) : (
              <UsersRound size={12} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-[var(--color-text-tertiary)]" />
            )}
            <span className="min-w-0 truncate font-mono font-medium text-[var(--color-text-secondary)]">
              {teammateFrom}
            </span>
            <span className="shrink-0">{t('chat.teammateMessage')}</span>
          </div>

          <div className="flex max-w-full flex-col items-start gap-2">
            {attachments && attachments.length > 0 && (
              <AttachmentGallery attachments={attachments} variant="message" />
            )}
            {hasText && (
              <div
                data-message-body="teammate"
                className="min-w-0 max-w-full rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-container)] px-3.5 py-2.5 chat-reading-text text-[var(--color-text-primary)]"
                style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}
              >
                <MarkdownRenderer
                  content={content}
                  onLinkClick={sessionId ? handleLinkClick : undefined}
                  className="chat-reading-markdown [&>:first-child]:mt-0 [&>:last-child]:mb-0"
                />
              </div>
            )}
          </div>

          {hasText && !actionMenu.enabled && (
            <MessageActionBar
              copyText={content}
              copyLabel={t('chat.copyPrompt')}
              align="start"
              placement="overlay"
              timestamp={timestamp}
            />
          )}
          {actionMenu.sheet}
        </div>
      </div>
    )
  }

  if (editAction?.editing) {
    return (
      <div className="flex justify-end">
        <div
          data-message-shell="user"
          data-editing="true"
          className="flex w-full min-w-0 max-w-[82%] flex-col items-stretch lg:max-w-[640px]"
        >
          <UserMessageEditor
            initialDraft={editAction.getDraft()}
            sessionId={sessionId}
            submitting={editAction.submitting}
            disabled={editAction.disabled}
            onDraftChange={editAction.onDraftChange}
            onCancel={editAction.onCancel}
            onSubmit={editAction.onSubmit}
          />
        </div>
      </div>
    )
  }

  return (
    <div className="flex justify-end">
      <div
        data-message-shell="user"
        {...actionMenu.pressProps}
        className={`group relative flex min-w-0 max-w-[80%] flex-col items-end lg:max-w-[640px] ${actionMenu.pressClassName}`}
      >
        <div className="flex max-w-full flex-col items-end gap-2">
          {collaboration ? <div className="px-0.5 text-[11px] text-[var(--color-text-tertiary)]">
            <Button size="sm" variant="ghost" onClick={() => openSessionSource(collaboration.sourceSessionId)}>{t('chat.collaborationMessageFrom', { id: sessionSourceTitle(collaboration.sourceSessionId) })}</Button>
          </div> : null}
          {sessionReferences?.length ? <div className="flex max-w-full flex-wrap gap-1" aria-label={t('chat.referenceSessions')}>
            {sessionReferences.map(reference => <Button key={reference.sessionId} size="sm" variant="ghost" onClick={() => openSessionSource(reference.sessionId)}>{t('chat.openReferencedSession', { id: sessionSourceTitle(reference.sessionId) })}</Button>)}
          </div> : null}
          {(display.agentTeam || display.browserUse) ? (
            <div className="flex max-w-full flex-wrap justify-end gap-1.5">
              {display.agentTeam ? <AgentTeamChip /> : null}
              {display.browserUse ? <BrowserUseTargetPill target={display.browserUse} /> : null}
            </div>
          ) : null}
          {attachments && attachments.length > 0 && (
            <AttachmentGallery attachments={attachments} variant="message" />
          )}

          {hasText && (() => {
            const shouldRenderMarkdown =
              renderMarkdown &&
              !display.agentTeam &&
              !display.browserUse &&
              display.segments.every((segment) => segment.type === 'text')
            return (
              <div
                data-message-body="user"
                onContextMenu={!actionMenu.enabled ? handleLinkContextMenu : undefined}
                className={[
                  'min-w-0 max-w-full rounded-[var(--radius-xl)] rounded-br-[var(--radius-xs)] bg-[var(--color-surface-user-msg)] px-4 py-2.5 chat-reading-text text-[var(--color-text-primary)]',
                  shouldRenderMarkdown ? 'break-words' : 'whitespace-pre-wrap break-words',
                  consecutiveBefore ? 'rounded-tr-[var(--radius-sm)]' : '',
                  consecutiveAfter ? 'rounded-br-[var(--radius-xs)]' : '',
                ].filter(Boolean).join(' ')}
                style={{
                  overflowWrap: 'anywhere',
                  wordBreak: 'break-word',
                }}
              >
                {shouldRenderMarkdown ? (
                  <MarkdownRenderer
                    content={content}
                    onLinkClick={sessionId ? handleLinkClick : undefined}
                    className="chat-reading-markdown [&>:first-child]:mt-0 [&>:last-child]:mb-0"
                  />
                ) : (
                  body
                )}
              </div>
            )
          })()}
        </div>

        {(hasText || actionBarEditAction) && !actionMenu.enabled && (
          <MessageActionBar
            copyText={content}
            copyLabel={t('chat.copyPrompt')}
            branchAction={branchAction}
            editAction={actionBarEditAction}
            align="end"
            placement="overlay"
            timestamp={timestamp}
          />
        )}
        {openWith && (
          <OpenWithMenu items={openWith.items} anchor={openWith.anchor} onClose={() => setOpenWith(null)} />
        )}
        {actionMenu.sheet}
      </div>
    </div>
  )
})
