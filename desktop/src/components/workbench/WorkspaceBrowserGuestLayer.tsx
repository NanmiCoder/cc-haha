import { useCallback } from 'react'
import { setWorkspaceBrowserGuestLayer } from '@/lib/workspace/browserGuests'

/**
 * Where every workspace browser page lives, for the life of the window.
 *
 * It must be mounted once and never re-parented: a `<webview>` reloads when
 * moved and dies when removed. It sits after the session content in the same
 * stacking context without establishing its own `z-0` stacking context:
 * - Visible slots (`z-index: auto`, `isolation: isolate`) paint over the
 *   workspace placeholder and under every dropdown, dialog, PiP, and toast.
 * - Hidden background-composited slots (`z-index: -1`, `opacity: 0`) escape
 *   genuinely behind `<ActiveSession>`'s opaque canvas instead of sitting on
 *   top of the chat viewport, and the whole layer fades with the session panel
 *   when another page takes the window.
 */
export function WorkspaceBrowserGuestLayer() {
  const register = useCallback((element: HTMLDivElement | null) => {
    setWorkspaceBrowserGuestLayer(element)
  }, [])
  return (
    <div
      ref={register}
      data-testid="workspace-browser-guest-layer"
      className="pointer-events-none absolute inset-0 overflow-hidden"
    />
  )
}
