import { useEffect, useState } from 'react'

export type SidebarTransitionPhase = 'open' | 'closing' | 'closed' | 'opening'

export type SidebarTransitionState = {
  phase: SidebarTransitionPhase
  /** Expanded workspace panel should remain in the DOM (open, entering, or exiting). */
  renderExpanded: boolean
  /** Collapsed icon rail should remain in the DOM (closed, entering, or exiting). */
  renderRail: boolean
  /** Expanded panel is playing its exit animation while collapsing. */
  expandedExiting: boolean
  /** Expanded panel is playing its staggered entrance while expanding. */
  expandedEntering: boolean
  /** Collapsed rail is playing its exit animation while expanding. */
  railExiting: boolean
  /** Collapsed rail is playing its overlapping entrance while collapsing. */
  railEntering: boolean
  /** Monotonic counter incremented on every state flip to guard timer races. */
  transitionKey: number
}

// Keep timings aligned with the sidebar keyframes in `src/theme/globals.css`:
// - Collapse: expanded layer fades out in 140ms (unmounted at 160ms) while the
//   rail enters at 65..270ms (settled at 285ms).
// - Expand: rail fades out in 100ms (unmounted at 120ms) while expanded bands
//   stagger in at 25..325ms (settled at 340ms).
export const SIDEBAR_CLOSE_EXIT_MS = 160
export const SIDEBAR_CLOSE_SETTLE_MS = 285
export const SIDEBAR_OPEN_EXIT_MS = 120
export const SIDEBAR_OPEN_SETTLE_MS = 340

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

type InternalTransitionState = {
  lastExpanded: boolean
  phase: SidebarTransitionPhase
  exitingMounted: boolean
  transitionKey: number
}

/**
 * Coordinates the asymmetric dual-layer handoff between the expanded sidebar
 * panel and the collapsed icon rail.
 *
 * Keeping the outgoing layer mounted (at its fixed width, inert and hidden
 * from assistive technology) while the shell glides prevents the instant DOM
 * pop-out and empty gap caused by swapping `{expanded ? ... : ...}` on frame 0.
 */
export function useSidebarTransition(expanded: boolean): SidebarTransitionState {
  const [state, setState] = useState<InternalTransitionState>(() => ({
    lastExpanded: expanded,
    phase: expanded ? 'open' : 'closed',
    exitingMounted: false,
    transitionKey: 0,
  }))

  let effective = state
  if (state.lastExpanded !== expanded) {
    const reduced = prefersReducedMotion()
    effective = reduced
      ? {
          lastExpanded: expanded,
          phase: expanded ? 'open' : 'closed',
          exitingMounted: false,
          transitionKey: state.transitionKey + 1,
        }
      : {
          lastExpanded: expanded,
          phase: expanded ? 'opening' : 'closing',
          exitingMounted: true,
          transitionKey: state.transitionKey + 1,
        }
    setState(effective)
  }

  const { phase, exitingMounted, transitionKey } = effective

  useEffect(() => {
    if (phase !== 'closing' && phase !== 'opening') return

    const exitMs = phase === 'closing' ? SIDEBAR_CLOSE_EXIT_MS : SIDEBAR_OPEN_EXIT_MS
    const settleMs = phase === 'closing' ? SIDEBAR_CLOSE_SETTLE_MS : SIDEBAR_OPEN_SETTLE_MS
    const settledPhase: SidebarTransitionPhase = phase === 'closing' ? 'closed' : 'open'

    const exitTimer = window.setTimeout(() => {
      setState((current) => (
        current.transitionKey === transitionKey
          ? { ...current, exitingMounted: false }
          : current
      ))
    }, exitMs)

    const settleTimer = window.setTimeout(() => {
      setState((current) => (
        current.transitionKey === transitionKey
          ? { ...current, phase: settledPhase, exitingMounted: false }
          : current
      ))
    }, settleMs)

    return () => {
      window.clearTimeout(exitTimer)
      window.clearTimeout(settleTimer)
    }
  }, [phase, transitionKey])

  const expandedExiting = phase === 'closing' && exitingMounted
  const railExiting = phase === 'opening' && exitingMounted

  return {
    phase,
    renderExpanded: expanded || expandedExiting,
    renderRail: !expanded || railExiting,
    expandedExiting,
    expandedEntering: phase === 'opening',
    railExiting,
    railEntering: phase === 'closing',
    transitionKey,
  }
}
