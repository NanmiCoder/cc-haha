import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Terminal, Users, Zap, type LucideIcon } from 'lucide-react'
import { StatusDot } from '@/components/ui/Badge'
import { useAnchoredPosition } from '@/hooks/useAnchoredPosition'
import { useDismissable } from '@/hooks/useDismissable'
import { useMobileViewport } from '@/hooks/useMobileViewport'
import { useTranslation } from '@/i18n'
import {
  listRunningNonSubagentBackgroundTasks,
  listRunningSubagentTasks,
} from '@/lib/backgroundTasks'
import { resolveBackgroundTaskTitle } from '@/lib/backgroundTaskOutput'
import { workspaceOpen } from '@/lib/workspace/openTarget'
import { useActivityPanelStore } from '@/stores/activityPanelStore'
import { useTabStore } from '@/stores/tabStore'
import type { BackgroundAgentTask, UIMessage } from '@/types/chat'

const HOVER_CLOSE_DELAY_MS = 160

export type BackgroundTaskAgentOpenPayload = {
  sessionId: string
  taskId?: string
  toolUseId: string
  title: string
}

export type BackgroundTasksIndicatorProps = {
  sessionId: string
  backgroundTasks?: Record<string, BackgroundAgentTask>
  messages: readonly UIMessage[]
}

export type RunningSubagentsIndicatorProps = {
  sessionId: string
  backgroundTasks?: Record<string, BackgroundAgentTask>
  messages: readonly UIMessage[]
  onOpenAgentRun?: (payload: BackgroundTaskAgentOpenPayload) => void
}

type RunningTaskPopoverItem = {
  task: BackgroundAgentTask
  title: string
  icon: LucideIcon
}

type RunningItemsPopoverIndicatorProps = {
  items: readonly RunningTaskPopoverItem[]
  label: string
  heading: string
  leadingAdornment?: ReactNode
  rowTestId: string
  triggerTestId: string
  popoverTestId: string
  itemTestIdPrefix: string
  onSelectItem: (task: BackgroundAgentTask, title: string) => void
}

function getBackgroundTaskRowIcon(task: BackgroundAgentTask): LucideIcon {
  if (task.taskType === 'local_workflow') return Zap
  return Terminal
}

function RunningItemsPopoverIndicator({
  items,
  label,
  heading,
  leadingAdornment,
  rowTestId,
  triggerTestId,
  popoverTestId,
  itemTestIdPrefix,
  onSelectItem,
}: RunningItemsPopoverIndicatorProps) {
  const menuId = useId()
  const isMobile = useMobileViewport()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const closeTimerRef = useRef<number | null>(null)
  const pointerFocusRef = useRef(false)
  const [open, setOpen] = useState(false)

  const cancelScheduledClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [])

  const scheduleClose = useCallback(() => {
    cancelScheduledClose()
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null
      setOpen(false)
    }, HOVER_CLOSE_DELAY_MS)
  }, [cancelScheduledClose])

  const openNow = useCallback(() => {
    cancelScheduledClose()
    setOpen(true)
  }, [cancelScheduledClose])

  const closeNow = useCallback(() => {
    cancelScheduledClose()
    setOpen(false)
  }, [cancelScheduledClose])

  useEffect(() => () => cancelScheduledClose(), [cancelScheduledClose])

  useEffect(() => {
    if (items.length === 0) setOpen(false)
  }, [items.length])

  useDismissable({
    open,
    refs: [triggerRef, popoverRef],
    onDismiss: closeNow,
  })

  const position = useAnchoredPosition({
    open,
    anchorRef: triggerRef,
    floatingRef: popoverRef,
    placement: 'top-start',
    offset: 8,
    clampHeight: true,
  })

  const handleSelect = useCallback((task: BackgroundAgentTask, title: string) => {
    closeNow()
    onSelectItem(task, title)
  }, [closeNow, onSelectItem])

  if (items.length === 0) return null

  const popover = open ? (
    <div
      ref={popoverRef}
      id={menuId}
      role="menu"
      aria-label={heading}
      data-testid={popoverTestId}
      onMouseEnter={openNow}
      onMouseLeave={scheduleClose}
      style={position.style}
      className="dropdown-glass popover-motion z-[var(--z-dropdown)] w-[320px] max-w-[min(360px,calc(100vw-32px))] rounded-[var(--radius-xl)] p-[5px]"
    >
      <div className="px-2 pb-0.5 pt-1.5 text-[11px] font-semibold text-[var(--color-text-tertiary)]">
        {heading}
      </div>
      <div className="max-h-[240px] space-y-0.5 overflow-y-auto">
        {items.map(({ task, title, icon: Icon }) => (
          <button
            key={task.taskId}
            type="button"
            role="menuitem"
            data-testid={`${itemTestIdPrefix}-${task.taskId}`}
            title={title}
            onClick={() => handleSelect(task, title)}
            className="flex w-full items-center gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-[13px] font-normal text-[var(--color-text-primary)] transition-colors hover:bg-[var(--color-surface-hover)] focus-visible:bg-[var(--color-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)]"
          >
            <Icon size={15} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-[var(--color-text-tertiary)]" />
            <span className="min-w-0 flex-1 truncate">{title}</span>
          </button>
        ))}
      </div>
    </div>
  ) : null

  return (
    <div className="inline-flex items-center" data-testid={rowTestId}>
      <button
        ref={triggerRef}
        type="button"
        data-testid={triggerTestId}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onMouseEnter={openNow}
        onMouseLeave={scheduleClose}
        onPointerDown={() => {
          pointerFocusRef.current = true
        }}
        onMouseDown={() => {
          pointerFocusRef.current = true
        }}
        onFocus={() => {
          if (pointerFocusRef.current) {
            pointerFocusRef.current = false
            return
          }
          openNow()
        }}
        onBlur={() => {
          pointerFocusRef.current = false
        }}
        onClick={() => {
          pointerFocusRef.current = false
          cancelScheduledClose()
          setOpen((current) => !current)
        }}
        className={`inline-flex items-center gap-1.5 rounded-[var(--radius-control)] ${
          isMobile ? 'min-h-9 px-1.5' : 'py-0.5'
        } text-[13px] font-normal leading-5 text-[var(--color-text-tertiary)] transition-colors hover:text-[var(--color-text-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]`}
      >
        {leadingAdornment}
        <span>{label}</span>
      </button>
      {popover && typeof document !== 'undefined' ? createPortal(popover, document.body) : popover}
    </div>
  )
}

export function BackgroundTasksIndicator({
  sessionId,
  backgroundTasks,
  messages,
}: BackgroundTasksIndicatorProps) {
  const t = useTranslation()
  const isMobile = useMobileViewport()

  const items = useMemo<RunningTaskPopoverItem[]>(
    () => listRunningNonSubagentBackgroundTasks(backgroundTasks)
      .sort((a, b) => a.startedAt - b.startedAt)
      .map((task) => ({
        task,
        title: resolveBackgroundTaskTitle(messages, task),
        icon: getBackgroundTaskRowIcon(task),
      })),
    [backgroundTasks, messages],
  )

  const handleOpenTask = useCallback((task: BackgroundAgentTask, title: string) => {
    if (task.taskType === 'local_workflow' || isMobile) {
      useActivityPanelStore.getState().open(sessionId)
      return
    }

    workspaceOpen.backgroundTask(sessionId, task.taskId, {
      title,
      toolUseId: task.toolUseId,
    })
  }, [isMobile, sessionId])

  if (items.length === 0) return null

  const label = items.length === 1
    ? t('chat.backgroundTasks.runningOne')
    : t('chat.backgroundTasks.runningMany', { count: items.length })

  return (
    <RunningItemsPopoverIndicator
      items={items}
      label={label}
      heading={t('session.activity.section.backgroundTasks')}
      rowTestId="background-tasks-indicator-row"
      triggerTestId="background-tasks-indicator"
      popoverTestId="background-tasks-popover"
      itemTestIdPrefix="background-tasks-popover-item"
      onSelectItem={handleOpenTask}
    />
  )
}

export function RunningSubagentsIndicator({
  sessionId,
  backgroundTasks,
  messages,
  onOpenAgentRun,
}: RunningSubagentsIndicatorProps) {
  const t = useTranslation()

  const items = useMemo<RunningTaskPopoverItem[]>(
    () => listRunningSubagentTasks(backgroundTasks)
      .sort((a, b) => a.startedAt - b.startedAt)
      .map((task) => ({
        task,
        title: resolveBackgroundTaskTitle(messages, task),
        icon: Users,
      })),
    [backgroundTasks, messages],
  )

  const handleOpenSubagent = useCallback((task: BackgroundAgentTask, title: string) => {
    if (task.toolUseId) {
      if (onOpenAgentRun) {
        onOpenAgentRun({
          sessionId,
          taskId: task.taskId,
          toolUseId: task.toolUseId,
          title,
        })
      } else {
        const targetSessionId = useTabStore.getState().openSubagentTab(
          sessionId,
          task.toolUseId,
          title,
          task.taskId,
        )
        useActivityPanelStore.getState().open(targetSessionId)
      }
      return
    }
    useActivityPanelStore.getState().open(sessionId)
  }, [onOpenAgentRun, sessionId])

  if (items.length === 0) return null

  const label = items.length === 1
    ? t('chat.subagents.runningOne')
    : t('chat.subagents.runningMany', { count: items.length })

  return (
    <RunningItemsPopoverIndicator
      items={items}
      label={label}
      heading={t('session.activity.section.subagents')}
      leadingAdornment={<StatusDot tone="info" size="sm" pulse />}
      rowTestId="running-subagents-indicator-row"
      triggerTestId="running-subagents-indicator"
      popoverTestId="running-subagents-popover"
      itemTestIdPrefix="running-subagents-popover-item"
      onSelectItem={handleOpenSubagent}
    />
  )
}
