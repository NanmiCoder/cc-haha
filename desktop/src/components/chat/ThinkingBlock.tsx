import { useState, useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { getDisclosure, setDisclosure } from '../../lib/disclosureMemory'
import { ChevronRight } from 'lucide-react'
import { useTranslation } from '../../i18n'
import { useMobileViewport } from '@/hooks/useMobileViewport'
import { useScrollEdgeFade } from '@/hooks/useScrollEdgeFade'
import { useActivityDisplayModeStore } from '@/stores/activityDisplayModeStore'
import { MarkdownRenderer } from '../markdown/MarkdownRenderer'
import { ThinkingLiveFeed } from './ActivityLiveFeed'
import { thinkingPreview, thinkingTailLines } from './thinkingPreview'
import {
  EMPTY_STREAMING_MARKDOWN_SEGMENTS,
  splitStreamingMarkdown,
  type StreamingMarkdownSegments,
} from '../../lib/streamingMarkdownSegments'

export { thinkingPreview } from './thinkingPreview'

/**
 * Quiet Codex-style reasoning row: a low-contrast muted label (`Thinking` with
 * subtle horizontal shimmer while streaming → `Thought` when settled) that
 * brightens on hover, with a borderless flush scroll container (`max-h-[8.75rem]`
 * + dynamic 1rem edge-fade when scrollable) on demand.
 */
export function ThinkingBlock({
  content,
  isActive = false,
  durationLabel,
  disclosureKey,
  sessionId,
  showLiveFeed = true,
}: {
  content: string
  isActive?: boolean
  /** Optional formatted elapsed duration shown beside the settled label. */
  durationLabel?: string
  /** Stable key that survives virtualized row unmount/remount. */
  disclosureKey?: string
  /** Optional session id for live token readout while streaming collapsed. */
  sessionId?: string | null
  /** Show the V1-A live tail cascade under standalone active thinking in compact mode. */
  showLiveFeed?: boolean
}) {
  const t = useTranslation()
  const isMobileViewport = useMobileViewport()
  const isDetailed = useActivityDisplayModeStore((state) => state.mode === 'detailed')
  const [pinnedExpanded, setPinnedExpanded] = useState<boolean | null>(null)
  const defaultExpanded = isDetailed && isActive
  const explicitExpanded = disclosureKey ? (getDisclosure(disclosureKey) ?? pinnedExpanded) : pinnedExpanded
  const expanded = explicitExpanded ?? defaultExpanded
  const contentRef = useRef<HTMLDivElement | null>(null)
  const { ref: scrollFadeRef, fadeProps: scrollFadeProps, sync: syncScrollFade } = useScrollEdgeFade<HTMLDivElement>()
  const setContentNode = useCallback((node: HTMLDivElement | null) => {
    contentRef.current = node
    scrollFadeRef(node)
  }, [scrollFadeRef])
  const displayContent = useMemo(() => content.replace(/\r\n?/g, '\n').trimEnd(), [content])
  const hasDisplayContent = displayContent.trim().length > 0
  const preview = useMemo(
    () => (isDetailed && !expanded && hasDisplayContent
      ? thinkingPreview(displayContent, { streaming: isActive })
      : ''),
    [displayContent, expanded, hasDisplayContent, isActive, isDetailed],
  )
  const shouldShowLiveFeed = isActive && !expanded && !isDetailed && hasDisplayContent && showLiveFeed
  const liveFeedLines = useMemo(
    () => (shouldShowLiveFeed ? thinkingTailLines(displayContent, 2) : []),
    [displayContent, shouldShowLiveFeed],
  )
  const toggleExpanded = useCallback(() => {
    if (!hasDisplayContent) return
    const next = !expanded
    setPinnedExpanded(next)
    if (disclosureKey) setDisclosure(disclosureKey, next)
  }, [disclosureKey, expanded, hasDisplayContent])

  useLayoutEffect(() => {
    if (!expanded || !hasDisplayContent) return
    if (isActive && contentRef.current) {
      contentRef.current.scrollTop = contentRef.current.scrollHeight
    }
    syncScrollFade()
  }, [displayContent, expanded, hasDisplayContent, isActive, syncScrollFade])

  const label = isActive
    ? t('thinking.label')
    : durationLabel
      ? `${t('thinking.labelDone')} · ${durationLabel}`
      : t('thinking.labelDone')

  return (
    <div>
      <button
        type="button"
        data-chat-disclosure="true"
        data-thinking-row="true"
        onClick={toggleExpanded}
        aria-expanded={hasDisplayContent ? expanded : undefined}
        className="codex-work-row group/thinking inline-flex min-h-6 max-w-full items-center gap-1.5 rounded-[var(--radius-sm)] py-0.5 text-left text-[13px] text-[var(--color-text-tertiary)] transition-colors hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:shadow-[var(--shadow-focus-ring)]"
      >
        <span className={`shrink-0 ${isActive ? 'codex-shimmer-text font-medium' : 'font-normal'}`}>
          {label}
        </span>
        {preview ? (
          <span
            data-thinking-preview=""
            className="min-w-0 truncate text-[12px] text-[var(--color-text-tertiary)]"
          >
            {preview}
          </span>
        ) : null}
        {hasDisplayContent ? (
          <ChevronRight
            size={14}
            strokeWidth={1.75}
            aria-hidden="true"
            className={`shrink-0 opacity-60 transition-transform duration-150 motion-reduce:transition-none group-hover/thinking:opacity-100 ${expanded ? 'rotate-90' : ''}`}
          />
        ) : null}
      </button>
      {shouldShowLiveFeed && liveFeedLines.length > 0 ? (
        <ThinkingLiveFeed
          lines={liveFeedLines}
          sessionId={sessionId}
          singleRow={isMobileViewport}
          onExpand={toggleExpanded}
        />
      ) : null}
      {expanded && hasDisplayContent && (
        <div
          ref={setContentNode}
          data-thinking-content="expanded"
          {...scrollFadeProps}
          className="scrollbar-autohide codex-edge-fade relative mb-1.5 mt-1 max-h-[8.75rem] overflow-y-auto py-0.5 pl-1 text-[13px] text-[var(--color-text-secondary)]"
        >
          {isActive ? (
            <StreamingThinkingMarkdown content={displayContent} />
          ) : (
            <MarkdownRenderer
              content={displayContent}
              variant="compact"
              className="thinking-markdown chat-reading-markdown text-[var(--color-text-secondary)]"
            />
          )}
        </div>
      )}
    </div>
  )
}

const STREAMING_SEGMENT_CLASS = 'thinking-markdown thinking-markdown-segment chat-reading-markdown text-[var(--color-text-secondary)]'

/**
 * The body while it streams: the settled segments are rendered once and left
 * alone, only the tail is parsed again on each delta. One renderer over the
 * whole text re-parsed all of it on every delta, and a long deliberation left
 * the renderer thread with nothing for the paste or keystroke that arrived
 * during it (#1508). Once the block settles it is rendered whole again, so the
 * finished row is the same as it always was.
 */
function StreamingThinkingMarkdown({ content }: { content: string }) {
  const previous = useRef<StreamingMarkdownSegments>(EMPTY_STREAMING_MARKDOWN_SEGMENTS)
  const segments = useMemo(() => {
    const next = splitStreamingMarkdown(content, previous.current)
    previous.current = next
    return next
  }, [content])

  return (
    <div className="thinking-markdown-live" data-thinking-segments={segments.settled.length}>
      {segments.settled.map((segment, index) => (
        <MarkdownRenderer
          key={index}
          content={segment}
          variant="compact"
          cache={false}
          streaming
          className={STREAMING_SEGMENT_CLASS}
        />
      ))}
      <MarkdownRenderer
        key="live"
        content={segments.live}
        variant="compact"
        cache={false}
        streaming
        className={STREAMING_SEGMENT_CLASS}
      />
    </div>
  )
}
