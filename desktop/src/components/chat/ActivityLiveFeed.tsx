import { memo, useEffect, useRef, useState } from 'react'
import { Check } from 'lucide-react'
import { useChatStore } from '@/stores/chatStore'
import { formatTokenCount } from '@/lib/formatTokenCount'
import { useTranslation } from '@/i18n'
import { formatDuration } from './ToolCallBlock'
import type { LiveActivityFeedSnapshot } from './activityGroupModel'

type PulseParity = 'a' | 'b'

const RAIL_PULSE_THROTTLE_MS = 560
const MIN_LIVE_TOKEN_CHARS = 40

/**
 * Fires an alternating `'a' | 'b'` CSS keyframe trigger whenever `signature`
 * changes, throttled to at most once per `RAIL_PULSE_THROTTLE_MS` so rapid
 * token bursts glide calmly down the 1.5px rail without strobe flicker.
 */
function useThrottledRailPulse(signature: string, active: boolean): PulseParity | undefined {
  const [parity, setParity] = useState<PulseParity | undefined>(undefined)
  const lastSignatureRef = useRef<string | null>(null)
  const lastFiredAtRef = useRef(0)

  useEffect(() => {
    if (!active) return
    const prevSignature = lastSignatureRef.current
    lastSignatureRef.current = signature
    if (prevSignature === signature) return

    const now = Date.now()
    if (prevSignature !== null && now - lastFiredAtRef.current < RAIL_PULSE_THROTTLE_MS) {
      return
    }
    lastFiredAtRef.current = now
    setParity((current) => (current === 'a' ? 'b' : 'a'))
  }, [active, signature])

  return parity
}

/**
 * Alternates `'a' | 'b'` cascade animation parity only when a genuinely new
 * step replaces the active row (never on character deltas inside one step).
 */
function useStepCascadeParity(stepKey: string): PulseParity | undefined {
  const [parity, setParity] = useState<PulseParity | undefined>(undefined)
  const prevKeyRef = useRef<string | null>(null)

  useEffect(() => {
    const prev = prevKeyRef.current
    prevKeyRef.current = stepKey
    if (prev === null || prev === stepKey) return
    setParity((current) => (current === 'a' ? 'b' : 'a'))
  }, [stepKey])

  return parity
}

/**
 * Isolated token counter subscription so streaming char deltas never force
 * `ActivityGroup` or any `ActivityToolRow` to re-render (#1480). Only updates
 * when the formatted compact token string (e.g. `1.8k` -> `1.9k`) changes.
 */
const LiveTokenBadge = memo(function LiveTokenBadge({ sessionId }: { sessionId?: string | null }) {
  const formatted = useChatStore((state) => {
    if (!sessionId) return ''
    const chars = state.sessions[sessionId]?.streamingResponseChars ?? 0
    if (chars < MIN_LIVE_TOKEN_CHARS) return ''
    const tokens = Math.round(chars / 4)
    return tokens > 0 ? formatTokenCount(tokens) : ''
  })

  if (!formatted) return null
  return (
    <span
      data-activity-live-tokens=""
      className="ml-auto shrink-0 pl-2 font-mono text-[11px] tabular-nums text-[var(--color-text-tertiary)]"
    >
      ↓ {formatted}
    </span>
  )
})

type ActivityLiveFeedProps = {
  snapshot: LiveActivityFeedSnapshot
  /** Total step count, used to keep rail pulses tied to real backend progress. */
  stepCount: number
  sessionId?: string | null
  /** Phone sheet layout keeps a single compact row to conserve vertical height. */
  singleRow?: boolean
  onExpand: () => void
}

/**
 * V1-A collapsed live activity cascade: borderless 2-row upward feed
 * (dimmed just-finished step + live active step) anchored to a 1.5px vertical
 * rail with an event-driven blue drop pulse — zero rectangular canvas glare.
 */
export const ActivityLiveFeed = memo(function ActivityLiveFeed({
  snapshot,
  stepCount,
  sessionId,
  singleRow = false,
  onExpand,
}: ActivityLiveFeedProps) {
  const t = useTranslation()
  const { prev, curr, isWaitingGap } = snapshot
  const showPrev = !singleRow && prev !== null
  const CurrIcon = curr.icon

  // Quantize thinking detail length so continuous streaming still sends
  // calm periodic droplets down the 1.5px rail without pulsing on every char.
  const detailBucket = Math.floor(curr.detail.length / 24)
  const pulseSignature = `${stepCount}:${curr.stepKey}:${prev?.stepKey ?? ''}:${detailBucket}`
  const railPulse = useThrottledRailPulse(pulseSignature, !isWaitingGap)
  const cascadeParity = useStepCascadeParity(curr.stepKey)
  const prevDurationLabel = prev && typeof prev.durationMs === 'number'
    ? formatDuration(prev.durationMs)
    : ''

  return (
    <button
      type="button"
      data-testid="activity-live-feed"
      title={t('toolGroup.expandLiveActivity')}
      onClick={onExpand}
      className={`activity-live-feed group/live-feed relative mt-1 w-full max-w-[38rem] cursor-pointer rounded-[var(--radius-sm)] py-0.5 pl-4 pr-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] ${
        singleRow ? 'flex min-h-9 items-center' : 'block'
      }`}
    >
      <span aria-hidden="true" className="activity-live-rail">
        <span
          data-activity-rail-drop=""
          data-pulse={railPulse}
          className="activity-live-rail-drop"
        />
      </span>

      <span
        className={`flex w-full min-w-0 flex-col justify-end gap-0.5 overflow-hidden ${
          showPrev ? 'activity-live-lines--dual h-[42px]' : 'h-5'
        }`}
      >
        {showPrev && prev ? (
          <span
            data-activity-live-prev="true"
            data-cascade={cascadeParity}
            className="activity-live-row-prev flex h-5 min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap text-[12px] leading-5 text-[var(--color-text-tertiary)] opacity-75"
          >
            <span
              aria-hidden="true"
              className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center text-[var(--color-success)]"
            >
              <Check size={12} strokeWidth={1.75} />
            </span>
            <span className="shrink-0 font-medium">{prev.action}</span>
            {prev.detail ? (
              <span
                className={`min-w-0 truncate ${
                  prev.detailMono ? 'font-mono text-[11px]' : ''
                }`}
              >
                {prev.detail}
              </span>
            ) : null}
            {prevDurationLabel ? (
              <span className="ml-auto shrink-0 pl-2 font-mono text-[11px] tabular-nums text-[var(--color-text-tertiary)]">
                {prevDurationLabel}
              </span>
            ) : null}
          </span>
        ) : null}

        <span
          data-activity-live-label="true"
          data-activity-live-kind={curr.kind}
          data-cascade={cascadeParity}
          className="activity-live-row-curr flex h-5 min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap text-[12px] leading-5 text-[var(--color-text-primary)]"
        >
          <span
            aria-hidden="true"
            className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center ${
              isWaitingGap
                ? 'text-[var(--color-text-tertiary)]'
                : 'text-[var(--color-brand)]'
            }`}
          >
            <CurrIcon size={13} strokeWidth={1.75} />
          </span>
          <span className="codex-shimmer-text shrink-0 font-medium">{curr.action}</span>
          {curr.detail ? (
            <span
              className={`min-w-0 truncate text-[var(--color-text-secondary)] ${
                curr.detailMono ? 'font-mono text-[11px]' : ''
              }`}
            >
              {curr.detail}
              {curr.isStreamingThinking ? (
                <span aria-hidden="true" className="activity-live-cursor" />
              ) : null}
            </span>
          ) : curr.isStreamingThinking ? (
            <span aria-hidden="true" className="activity-live-cursor" />
          ) : null}
          <LiveTokenBadge sessionId={sessionId} />
        </span>
      </span>
    </button>
  )
})

type ThinkingLiveFeedProps = {
  lines: string[]
  sessionId?: string | null
  /** Phone/touch layout keeps a single compact row with a taller touch hit area. */
  singleRow?: boolean
  onExpand: () => void
}

/**
 * V1-A live rail preview for a standalone collapsed `ThinkingBlock` while
 * reasoning streams before the first tool call creates an `ActivityGroup`.
 */
export const ThinkingLiveFeed = memo(function ThinkingLiveFeed({
  lines,
  sessionId,
  singleRow = false,
  onExpand,
}: ThinkingLiveFeedProps) {
  const t = useTranslation()
  const currLine = lines[lines.length - 1] ?? ''
  const prevLine = lines.length >= 2 ? lines[lines.length - 2] ?? '' : ''
  const showPrev = !singleRow && prevLine.length > 0
  const pulseSignature = `${lines.length}:${Math.floor(currLine.length / 24)}`
  const railPulse = useThrottledRailPulse(pulseSignature, currLine.length > 0)
  const cascadeParity = useStepCascadeParity(`${lines.length}:${prevLine}`)

  if (!currLine) return null

  return (
    <button
      type="button"
      data-testid="thinking-live-feed"
      title={t('toolGroup.expandLiveActivity')}
      onClick={onExpand}
      className={`activity-live-feed relative mt-1 w-full max-w-[38rem] cursor-pointer rounded-[var(--radius-sm)] py-0.5 pl-4 pr-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] ${
        singleRow ? 'flex min-h-9 items-center' : 'block'
      }`}
    >
      <span aria-hidden="true" className="activity-live-rail">
        <span
          data-activity-rail-drop=""
          data-pulse={railPulse}
          className="activity-live-rail-drop"
        />
      </span>

      <span
        className={`flex w-full min-w-0 flex-col justify-end gap-0.5 overflow-hidden ${
          showPrev ? 'activity-live-lines--dual h-[42px]' : 'h-5'
        }`}
      >
        {showPrev ? (
          <span
            data-thinking-live-prev="true"
            data-cascade={cascadeParity}
            className="activity-live-row-prev flex h-5 min-w-0 items-center overflow-hidden whitespace-nowrap text-[12px] leading-5 text-[var(--color-text-tertiary)] opacity-75"
          >
            <span className="min-w-0 truncate">{prevLine}</span>
          </span>
        ) : null}

        <span
          data-thinking-live-curr="true"
          data-cascade={cascadeParity}
          className="activity-live-row-curr flex h-5 min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap text-[12px] leading-5 text-[var(--color-text-secondary)]"
        >
          <span className="min-w-0 truncate">
            {currLine}
            <span aria-hidden="true" className="activity-live-cursor" />
          </span>
          <LiveTokenBadge sessionId={sessionId} />
        </span>
      </span>
    </button>
  )
})
