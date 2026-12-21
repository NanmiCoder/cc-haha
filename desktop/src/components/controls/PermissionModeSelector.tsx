import { useSideChatStore } from '@/stores/sideChatStore'
import { forwardRef, useState, useRef, useEffect, useLayoutEffect, useCallback, useId, useImperativeHandle } from 'react'
import DOMPurify from 'dompurify'
import { Check, ChevronDown, CirclePlay, Clock, DraftingCompass, Folder, Gavel, ShieldCheck, Zap, type LucideIcon } from 'lucide-react'
import { useDismissable } from '@/hooks/useDismissable'
import { useRoomAbove } from '@/hooks/useRoomAbove'
import { useSettingsStore } from '../../stores/settingsStore'
import { useChatStore } from '../../stores/chatStore'
import { useSessionStore } from '../../stores/sessionStore'
import { useTabStore } from '../../stores/tabStore'
import { useUIStore } from '../../stores/uiStore'
import { useTranslation } from '../../i18n'
import type { PermissionMode } from '../../types/settings'
import { useMobileViewport } from '../../hooks/useMobileViewport'
import { isDesktopRuntime } from '../../lib/desktopRuntime'
import { Badge, StatusDot, type Tone } from '@/components/ui/Badge'
import { Spinner } from '@/components/ui/Spinner'
import { MobileBottomSheet } from '@/components/ui/MobileBottomSheet'
import { ActionDialog } from '@/components/ui/ActionDialog'
import { AutoModeOptInDialog } from './AutoModeOptInDialog'
import { usePendingPermissionMode, useResolvedPermissionMode } from './permissionModeState'
import {
  COMPOSER_MENU_ITEM,
  COMPOSER_MENU_ITEM_ACTIVE,
  COMPOSER_MENU_SECTION,
  COMPOSER_POPOVER,
} from '@/components/chat/composerMenuStyles'

/**
 * The trigger states the mode as a risk-coloured dot rather than repeating the
 * menu's glyph: on the composer toolbar the reader needs "how much can it do
 * without me" at a glance, and a colour answers that faster than a symbol. The
 * per-mode glyphs stay in the menu, where there is room to tell them apart.
 */
// Green when every write still asks first, amber once some run unattended,
// red when nothing asks at all. Brand is not a risk level: terracotta is kept
// for the brand, the send key and selection.
const MODE_DOT_TONE: Record<PermissionMode, Tone> = {
  plan: 'success',
  default: 'success',
  acceptEdits: 'warning',
  auto: 'warning',
  bypassPermissions: 'danger',
  dontAsk: 'danger',
}

const MODE_TONE_TEXT: Record<Tone, string> = {
  neutral: 'text-[var(--color-text-tertiary)]',
  brand: 'text-[var(--color-brand)]',
  success: 'text-[var(--color-success)]',
  warning: 'text-[var(--color-warning)]',
  danger: 'text-[var(--color-error)]',
  info: 'text-[var(--color-info)]',
}

const MODE_RISK_RANK: Record<PermissionMode, number> = {
  plan: 0,
  default: 0,
  acceptEdits: 1,
  auto: 1,
  bypassPermissions: 2,
  dontAsk: 2,
}

/** Delay before showing the inline spinner so fast (<150ms) switches stay flicker-free. */
const PENDING_SPINNER_DELAY_MS = 150

const MODE_ICONS: Record<PermissionMode, LucideIcon> = {
  default: ShieldCheck,
  acceptEdits: Zap,
  auto: CirclePlay,
  plan: DraftingCompass,
  bypassPermissions: Gavel,
  dontAsk: Gavel,
}

function ItemIcon({ mode }: { mode: PermissionMode }) {
  const Icon = MODE_ICONS[mode]
  return <Icon aria-hidden="true" size={16} strokeWidth={1.75} />
}

export type PermissionModeSelectorHandle = {
  /** Opens the mode menu, as a tap on the trigger would. */
  open: () => void
}

type Props = {
  lean?: boolean
  sessionId?: string
  workDir?: string
  compact?: boolean
  /**
   * `chip` always shows the trigger. `elevatedOnly` hides it while every write
   * still asks first: the phone composer keeps the mode in its + sheet, and
   * only puts the trigger on the toolbar once some writes run unattended — the
   * one state worth a glance. `quiet` shows only the mode glyph in the default
   * mode (every write asks first) and the full chip (risk dot, label) in any
   * other, plan mode included: the default stays out of the way, and a
   * departure from it is named.
   */
  trigger?: 'chip' | 'elevatedOnly' | 'quiet'
  menuPlacement?: 'top' | 'bottom'
  /**
   * Which trigger edge the desktop menu lines up with. `right` keeps it inside
   * the container when the trigger sits at the end of a row, as in Settings.
   */
  menuAlign?: 'left' | 'right'
  /** Controlled mode: override current value */
  value?: PermissionMode
  /** Controlled mode: called on change instead of updating global store */
  onChange?: (mode: PermissionMode) => void
  /** Restrict selectable modes (e.g. Antigravity supports default/acceptEdits/auto/plan/bypassPermissions). */
  allowedModes?: readonly PermissionMode[]
  /** Use Antigravity ACP mode labels/descriptions and skip Claude-only Auto opt-in dialog. */
  antigravity?: boolean
}

export const PermissionModeSelector = forwardRef<PermissionModeSelectorHandle, Props>(function PermissionModeSelector(
  { lean = false, sessionId, workDir: workDirProp, compact = false, trigger = 'chip', menuPlacement = 'top', menuAlign = 'left', value, onChange, allowedModes, antigravity = false }: Props = {},
  handleRef,
) {
  const t = useTranslation()
  const isMobile = useMobileViewport() && !isDesktopRuntime()
  const {
    autoModeOptInAccepted,
    acceptAutoModeOptIn,
  } = useSettingsStore()
  const setSessionPermissionMode = useChatStore((s) => s.setSessionPermissionMode)
  const selectedTabId = useTabStore((s) => s.activeTabId)
  const activeTabId = sessionId ?? selectedTabId
  const sideChat = useSideChatStore(s => activeTabId ? s.entries[activeTabId] : undefined)
  const sessions = useSessionStore((s) => s.sessions)
  const [open, setOpen] = useState(false)
  const [confirmDialog, setConfirmDialog] = useState(false)
  const [autoDialog, setAutoDialog] = useState(false)
  const [autoConsentPending, setAutoConsentPending] = useState(false)
  const interactionTabIdRef = useRef<string | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [roomRef, menuRoom, roomSide] = useRoomAbove<HTMLDivElement>({ allowBelow: menuPlacement !== 'bottom' })
  const [horizontalShift, setHorizontalShift] = useState(0)
  const [maxMenuWidth, setMaxMenuWidth] = useState<number | null>(null)
  const setDesktopMenuRef = useCallback((node: HTMLDivElement | null) => {
    menuRef.current = node
    roomRef(node)
  }, [roomRef])

  useLayoutEffect(() => {
    if (!open || isMobile) {
      setHorizontalShift(0)
      setMaxMenuWidth(null)
      return
    }
    const updateHorizontalShift = () => {
      const menu = menuRef.current
      if (!menu) return
      const menuRect = menu.getBoundingClientRect()
      if (menuRect.width <= 0) {
        setHorizontalShift(0)
        setMaxMenuWidth(null)
        return
      }
      // Find nearest horizontal clipping ancestor so menus inside drawers/side-panels never clip.
      let minLeft = 8
      let maxRight = (window.innerWidth || document.documentElement.clientWidth || 0) - 8
      let parent = menu.parentElement
      while (parent && parent !== document.body && parent !== document.documentElement) {
        const style = window.getComputedStyle(parent)
        if (/hidden|clip|auto|scroll/.test(style.overflowX)) {
          const rect = parent.getBoundingClientRect()
          if (rect.width > 0) {
            minLeft = Math.max(minLeft, rect.left + 8)
            maxRight = Math.min(maxRight, rect.right - 8)
            break
          }
        }
        parent = parent.parentElement
      }
      if (maxRight <= minLeft) {
        setHorizontalShift(0)
        setMaxMenuWidth(null)
        return
      }
      const availableWidth = Math.max(220, Math.floor(maxRight - minLeft))
      setMaxMenuWidth(availableWidth < 340 ? availableWidth : null)
      const effectiveWidth = Math.min(menuRect.width, availableWidth)
      // Compute unshifted menu horizontal bounds by subtracting any applied shift.
      setHorizontalShift((prevShift) => {
        const baseLeft = menuRect.left - prevShift
        const baseRight = baseLeft + effectiveWidth
        let nextShift = 0
        if (baseLeft < minLeft) {
          nextShift = minLeft - baseLeft
        } else if (baseRight > maxRight) {
          nextShift = maxRight - baseRight
        }
        if (baseLeft + nextShift < minLeft) {
          nextShift = minLeft - baseLeft
        }
        return Math.round(nextShift)
      })
    }
    updateHorizontalShift()
    window.addEventListener('resize', updateHorizontalShift)
    return () => {
      window.removeEventListener('resize', updateHorizontalShift)
    }
  }, [open, isMobile, menuAlign])

  const isControlled = value !== undefined
  const PERMISSION_ITEMS: Array<{
    value: PermissionMode
    label: string
    description: string
    color?: string
    /** Display-only flag on the row; carries no behaviour. */
    badge?: { tone: 'warning' | 'danger'; label: string }
  }> = antigravity
    ? [
        {
          value: 'default',
          label: t('permMode.antigravity.default'),
          description: t('permMode.antigravity.defaultDesc'),
        },
        {
          value: 'acceptEdits',
          label: t('permMode.antigravity.acceptEdits'),
          description: t('permMode.antigravity.acceptEditsDesc'),
        },
        {
          value: 'auto',
          label: t('permMode.antigravity.auto'),
          description: t('permMode.antigravity.autoDesc'),
        },
        {
          value: 'plan',
          label: t('permMode.antigravity.plan'),
          description: t('permMode.antigravity.planDesc'),
        },
        {
          value: 'bypassPermissions',
          label: t('permMode.antigravity.bypass'),
          description: t('permMode.antigravity.bypassDesc'),
          color: 'text-[var(--color-error)]',
          badge: { tone: 'danger', label: t('permMode.badge.risky') },
        },
      ]
    : [
        {
          value: 'default',
          label: t('permMode.askPermissions'),
          description: t('permMode.askPermDesc'),
        },
        {
          value: 'acceptEdits',
          label: t('permMode.autoAccept'),
          description: t('permMode.autoAcceptDesc'),
        },
        {
          value: 'auto',
          label: t('permMode.autoMode'),
          description: t('permMode.autoModeDesc'),
          badge: { tone: 'warning', label: t('permMode.badge.optIn') },
        },
        {
          value: 'plan',
          label: t('permMode.planMode'),
          description: t('permMode.planModeDesc'),
        },
        {
          value: 'bypassPermissions',
          label: t('permMode.bypass'),
          description: t('permMode.bypassDesc'),
          color: 'text-[var(--color-error)]',
          badge: { tone: 'danger', label: t('permMode.badge.risky') },
        },
      ]

  const MODE_LABELS: Record<PermissionMode, string> = {
    default: t('permMode.label.default'),
    acceptEdits: t('permMode.label.acceptEdits'),
    auto: t('permMode.label.auto'),
    plan: t('permMode.label.plan'),
    bypassPermissions: antigravity ? t('permMode.antigravity.label.bypassPermissions') : t('permMode.label.bypassPermissions'),
    dontAsk: t('permMode.label.dontAsk'),
  }

  const activeSession = activeTabId
    ? sessions.find((s) => s.id === activeTabId)
    : null
  const currentMode = useResolvedPermissionMode(sessionId, value)
  const pendingPermissionMode = usePendingPermissionMode(sessionId, isControlled)
  const isTurnActive = useChatStore((s) => (
    !isControlled && activeTabId ? (s.sessions[activeTabId]?.chatState ?? 'idle') !== 'idle' : false
  ))
  const isApplying = pendingPermissionMode?.status === 'applying'
  const isDeferred = pendingPermissionMode?.status === 'deferred'
  // Never display a lower-risk mode as active before server confirmation while
  // a turn is running (e.g. Turbo -> Plan mid-turn): hold the currently active
  // high-risk mode with a syncing indicator until the backend actually confirms.
  const holdCurrentForDowngrade =
    isApplying &&
    Boolean(pendingPermissionMode) &&
    isTurnActive &&
    MODE_RISK_RANK[pendingPermissionMode.target] < MODE_RISK_RANK[currentMode]
  const displayMode =
    isApplying && pendingPermissionMode && !holdCurrentForDowngrade
      ? pendingPermissionMode.target
      : currentMode
  const [showPendingSpinner, setShowPendingSpinner] = useState(false)

  useEffect(() => {
    if (!isApplying || !pendingPermissionMode) {
      setShowPendingSpinner(false)
      return
    }
    const elapsed = Math.max(0, Date.now() - pendingPermissionMode.requestedAt)
    const remaining = PENDING_SPINNER_DELAY_MS - elapsed
    if (remaining <= 0) {
      setShowPendingSpinner(true)
      return
    }
    setShowPendingSpinner(false)
    const timer = window.setTimeout(() => setShowPendingSpinner(true), remaining)
    return () => window.clearTimeout(timer)
  }, [isApplying, pendingPermissionMode])

  const workDir = workDirProp || activeSession?.workDir || sideChat?.workDir || '~'
  // A quiet 28px chip on the composer row (risk dot + label + chevron); the
  // compact desktop form keeps only the mode glyph, and the phone form grows
  // to the 44px touch target.
  // Plan mode shares the default's green dot but is not the default: it stops
  // the agent from editing, so it is named rather than reduced to a glyph.
  const glyphOnly = compact || (trigger === 'quiet' && displayMode === 'default' && !isDeferred)
  const compactButtonClass = glyphOnly
    ? isMobile
      ? 'h-11 w-11 justify-center rounded-[var(--radius-card-inner)] p-0'
      : 'h-7 w-7 justify-center rounded-[var(--radius-control)] p-0'
    : 'v6c-raised v6c-pressable h-7 gap-1.5 rounded-[var(--radius-control)] border border-[var(--color-surface-glass-border)] px-2 text-xs'
  const TriggerIcon = MODE_ICONS[displayMode]
  const triggerTitle = isApplying && pendingPermissionMode
    ? t('permMode.switchingTo', { mode: MODE_LABELS[pendingPermissionMode.target] })
    : isDeferred && pendingPermissionMode
      ? t('permMode.pendingAfterTurn', { mode: MODE_LABELS[pendingPermissionMode.target] })
      : glyphOnly
        ? MODE_LABELS[displayMode]
        : undefined
  const effectivePlacement = menuPlacement === 'bottom' ? 'bottom' : roomSide
  const menuPlacementClass = effectivePlacement === 'bottom'
    ? 'top-full mt-2'
    : 'bottom-full mb-2'
  const menuAlignClass = menuAlign === 'right' ? 'right-0' : 'left-0'
  // Generated, not hard-coded: the previous literal id was rendered by both the
  // sheet branch and the desktop branch, so `aria-controls` pointed at whichever
  // duplicate the browser resolved first.
  const menuId = useId()

  useEffect(() => {
    if (
      (open || confirmDialog || autoDialog) &&
      activeTabId !== interactionTabIdRef.current
    ) {
      setOpen(false)
      setConfirmDialog(false)
      setAutoDialog(false)
      interactionTabIdRef.current = null
    }
  }, [activeTabId, autoDialog, confirmDialog, open])

  const closeMenu = useCallback(() => setOpen(false), [])

  const openMenu = useCallback(() => {
    interactionTabIdRef.current = sessionId ?? useTabStore.getState().activeTabId
    setOpen(true)
  }, [sessionId])

  useImperativeHandle(handleRef, () => ({ open: openMenu }), [openMenu])

  // `ref` wraps the trigger and the desktop popup; `menuRef` covers the sheet,
  // which portals out of it. `stopEscapePropagation` keeps one Escape from
  // closing both this menu and a dialog it was opened inside.
  useDismissable({
    open,
    refs: [ref, menuRef],
    onDismiss: closeMenu,
    stopEscapePropagation: true,
  })

  const permissionItems = (
    <>
      {PERMISSION_ITEMS.filter(item => (
        (!allowedModes || allowedModes.includes(item.value)) &&
        !((lean || activeSession?.agentProfile === 'lean') && item.value === 'plan')
      )).map((item) => (
        <button
          key={item.value}
          type="button"
          role="menuitem"
          onClick={() => {
            const actionTabId = sessionId ?? useTabStore.getState().activeTabId
            if (actionTabId !== interactionTabIdRef.current) {
              setOpen(false)
              setConfirmDialog(false)
              setAutoDialog(false)
              interactionTabIdRef.current = null
              return
            }
            if (!isControlled && isApplying && pendingPermissionMode?.target === item.value) {
              setOpen(false)
              interactionTabIdRef.current = null
              return
            }
            if (!antigravity && item.value === 'auto' && item.value !== currentMode && item.value !== pendingPermissionMode?.target) {
              setOpen(false)
              setAutoDialog(true)
              return
            }
            if (item.value === 'bypassPermissions') {
              setOpen(false)
              setConfirmDialog(true)
              return
            }
            if (isControlled) {
              onChange?.(item.value)
            } else {
              if (actionTabId) setSessionPermissionMode(actionTabId, item.value)
            }
            setOpen(false)
            interactionTabIdRef.current = null
          }}
          className={`${COMPOSER_MENU_ITEM} items-start ${item.value === displayMode ? COMPOSER_MENU_ITEM_ACTIVE : ''}`}
        >
          {/* Fixed 20px box so every title starts on the same column whatever
              the glyph's own width. */}
          <span
            data-mode-icon={item.value}
            className={`mt-px flex w-5 shrink-0 justify-center ${item.color || 'text-[var(--color-text-tertiary)]'}`}
          >
            <ItemIcon mode={item.value} />
          </span>
          <div className="grid min-w-0 flex-1 gap-px">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-medium text-[var(--color-text-primary)]">{item.label}</span>
              {item.badge && (
                // `pill={false}` gives the handoff's 6px corner; the pill shape
                // is reserved for status chips elsewhere.
                <Badge tone={item.badge.tone} size="xs" pill={false}>
                  {item.badge.label}
                </Badge>
              )}
              {isDeferred && pendingPermissionMode?.target === item.value && (
                <Badge tone="info" size="xs" pill={false} data-testid="permission-mode-deferred-badge">
                  {t('permMode.badge.pending')}
                </Badge>
              )}
            </div>
            <div className="text-xs leading-snug text-[var(--color-text-tertiary)]">{item.description}</div>
          </div>
          {isApplying && pendingPermissionMode?.target === item.value ? (
            <span
              data-testid="permission-mode-item-spinner"
              className="mt-0.5 inline-flex shrink-0 items-center"
            >
              <Spinner size={12} tone="brand" />
            </span>
          ) : item.value === currentMode ? (
            <Check aria-hidden="true" size={14} strokeWidth={1.75} className="mt-0.5 shrink-0 text-[var(--color-brand)]" />
          ) : null}
        </button>
      ))}
    </>
  )

  const showTrigger = trigger !== 'elevatedOnly' || MODE_DOT_TONE[displayMode] !== 'success' || pendingPermissionMode !== null

  return (
    <div ref={ref} className="relative">
      {showTrigger ? (
      <button
        type="button"
        onClick={() => {
          const actionTabId = sessionId ?? useTabStore.getState().activeTabId
          if (open) {
            setOpen(false)
            interactionTabIdRef.current = null
            return
          }
          interactionTabIdRef.current = actionTabId
          setOpen(true)
        }}
        aria-label={MODE_LABELS[displayMode]}
        aria-busy={isApplying || undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title={triggerTitle}
        // `shrink-0` / `whitespace-nowrap`: it shares the composer toolbar with
        // the run-location pill, whose branch name can be arbitrarily long.
        // Without these the label wrapped to two lines and grew the whole row.
        className={`flex shrink-0 items-center whitespace-nowrap text-[var(--color-text-secondary)] transition-[background-color,color,border-color,box-shadow,transform] duration-150 ease-out hover:text-[var(--color-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] ${
          glyphOnly
            ? `hover:bg-[var(--color-surface-hover)] ${open ? 'bg-[var(--color-surface-hover)] text-[var(--color-text-primary)]' : ''}`
            : `hover:[background:var(--v6c-raised-fill-hover)] ${open ? '[background:var(--v6c-raised-fill-hover)] text-[var(--color-text-primary)]' : ''}`
        } ${compactButtonClass}`}
      >
        {isApplying && showPendingSpinner ? (
          <span
            data-testid="permission-mode-spinner"
            className={`inline-flex shrink-0 items-center ${MODE_TONE_TEXT[MODE_DOT_TONE[displayMode]]}`}
          >
            <Spinner size={glyphOnly ? (isMobile ? 16 : 14) : 12} />
          </span>
        ) : glyphOnly ? (
          isDeferred ? (
            <span className="relative inline-flex items-center justify-center">
              <TriggerIcon data-mode-icon={displayMode} aria-hidden="true" size={isMobile ? 18 : 14} strokeWidth={1.75} />
              <StatusDot
                tone={MODE_DOT_TONE[displayMode]}
                pulse
                size="sm"
                data-testid="permission-mode-dot"
                className="absolute -right-1 -top-1"
              />
            </span>
          ) : (
            <TriggerIcon data-mode-icon={displayMode} aria-hidden="true" size={isMobile ? 18 : 14} strokeWidth={1.75} />
          )
        ) : (
          <StatusDot
            tone={MODE_DOT_TONE[displayMode]}
            pulse={isApplying || isDeferred}
            data-testid="permission-mode-dot"
          />
        )}
        {!glyphOnly && (
          <>
            <span>{MODE_LABELS[displayMode]}</span>
            {isDeferred && (
              <Clock
                aria-hidden="true"
                size={11}
                strokeWidth={1.75}
                data-testid="permission-mode-deferred-icon"
                className="shrink-0 text-[var(--color-text-tertiary)]"
              />
            )}
            <ChevronDown aria-hidden="true" size={12} strokeWidth={1.75} className="text-[var(--color-text-tertiary)]" />
          </>
        )}
      </button>
      ) : null}

      {open && (
        isMobile ? (
          <MobileBottomSheet
            open={open}
            onClose={() => setOpen(false)}
            title={t('permMode.executionPermissions')}
            closeLabel={t('tabs.close')}
            ariaLabel={t('permMode.executionPermissions')}
            contentClassName="py-2"
          >
            <div id={menuId} ref={menuRef} role="menu">
              {permissionItems}
            </div>
          </MobileBottomSheet>
        ) : (
          <div
            id={menuId}
            ref={setDesktopMenuRef}
            role="menu"
            style={{
              ...(menuPlacement !== 'bottom' && menuRoom ? { maxHeight: menuRoom } : {}),
              ...(maxMenuWidth !== null ? { maxWidth: `${maxMenuWidth}px` } : {}),
              ...(horizontalShift !== 0 ? { transform: `translateX(${horizontalShift}px)` } : {}),
            }}
            className={`absolute ${menuAlignClass} ${menuPlacementClass} z-[var(--z-dropdown)] scrollbar-autohide w-[340px] max-w-[calc(100vw-24px)] overflow-y-auto ${COMPOSER_POPOVER}`}
          >
            <div className={COMPOSER_MENU_SECTION}>
              {t('permMode.executionPermissions')}
            </div>
            {permissionItems}
          </div>
        )
      )}

      <ActionDialog
        open={confirmDialog}
        onClose={() => {
          setConfirmDialog(false)
          interactionTabIdRef.current = null
        }}
        title={t('permMode.enableBypassTitle')}
        width={420}
        body={(
          <div className="space-y-3">
            <p className="text-xs font-medium text-[var(--color-error)]">
              {t('permMode.enableBypassSubtitle')}
            </p>
            <p
              className="text-xs leading-relaxed text-[var(--color-text-secondary)]"
              dangerouslySetInnerHTML={{
                __html: DOMPurify.sanitize(
                  t(antigravity ? 'permMode.antigravity.enableBypassBody' : 'permMode.enableBypassBody'),
                ),
              }}
            />
            <div className="flex items-center gap-2 rounded-[var(--radius-card-inner)] bg-[var(--color-surface-container)] px-3 py-2" title={workDir}>
              <Folder aria-hidden="true" size={14} strokeWidth={1.75} className="shrink-0 text-[var(--color-text-tertiary)]" />
              <code className="truncate font-mono text-xs text-[var(--color-text-primary)]">{workDir}</code>
            </div>
            <ul className="space-y-1.5 text-xs text-[var(--color-text-secondary)]">
              <li className="flex items-start gap-2">
                <Check aria-hidden="true" size={14} strokeWidth={1.75} className="mt-0.5 shrink-0 text-[var(--color-error)]" />
                {t('permMode.permReadWrite')}
              </li>
              <li className="flex items-start gap-2">
                <Check aria-hidden="true" size={14} strokeWidth={1.75} className="mt-0.5 shrink-0 text-[var(--color-error)]" />
                {t('permMode.permShell')}
              </li>
              <li className="flex items-start gap-2">
                <Check aria-hidden="true" size={14} strokeWidth={1.75} className="mt-0.5 shrink-0 text-[var(--color-error)]" />
                {t('permMode.permPackages')}
              </li>
            </ul>
          </div>
        )}
        actions={[
          {
            label: t('common.cancel'),
            onClick: () => {
              setConfirmDialog(false)
              interactionTabIdRef.current = null
            },
            variant: 'secondary',
          },
          {
            label: t('permMode.enableBypassBtn'),
            onClick: () => {
              const actionTabId = sessionId ?? useTabStore.getState().activeTabId
              if (actionTabId !== interactionTabIdRef.current) {
                setConfirmDialog(false)
                interactionTabIdRef.current = null
                return
              }
              if (isControlled) {
                onChange?.('bypassPermissions')
              } else if (actionTabId) {
                setSessionPermissionMode(actionTabId, 'bypassPermissions')
              }
              setConfirmDialog(false)
              interactionTabIdRef.current = null
            },
            variant: 'danger',
          },
        ]}
      />

      <AutoModeOptInDialog
        open={autoDialog}
        loading={autoConsentPending}
        onClose={() => {
          if (autoConsentPending) return
          setAutoDialog(false)
          interactionTabIdRef.current = null
        }}
        onConfirm={async () => {
          const actionTabId = sessionId ?? useTabStore.getState().activeTabId
          if (actionTabId !== interactionTabIdRef.current) {
            setAutoDialog(false)
            interactionTabIdRef.current = null
            return
          }

          setAutoConsentPending(true)
          try {
            if (!autoModeOptInAccepted) {
              await acceptAutoModeOptIn()
            }
            const confirmedTabId = sessionId ?? useTabStore.getState().activeTabId
            if (confirmedTabId !== interactionTabIdRef.current) return
            if (isControlled) {
              onChange?.('auto')
            } else if (confirmedTabId) {
              setSessionPermissionMode(confirmedTabId, 'auto')
            }
            setAutoDialog(false)
            interactionTabIdRef.current = null
          } catch (err) {
            useUIStore.getState().addToast({
              type: 'error',
              message: err instanceof Error ? err.message : t('common.error'),
            })
          } finally {
            setAutoConsentPending(false)
          }
        }}
      />
    </div>
  )
})
