import { useCallback } from 'react'
import {
  RemoteBrowserLiveView,
  type RemoteBrowserLiveViewMeta,
} from '@/components/browser-use/RemoteBrowserLiveView'
import { useBrowserUseStore } from '@/stores/browserUseStore'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import type { WorkspaceRemoteBrowserTab as WorkspaceRemoteBrowserTabModel } from '@/lib/workspace/types'

export type WorkspaceRemoteBrowserTabProps = {
  sessionId: string
  tab: WorkspaceRemoteBrowserTabModel
  active: boolean
}

/**
 * Interactive right-side Workspace tab that streams live frames from the remote
 * host's Chrome browser (e.g. a LAN Mac mini or cloud server) alongside chat,
 * mirroring the side-by-side experience of local Workspace Browser.
 */
export function WorkspaceRemoteBrowserTab({
  sessionId,
  tab,
  active,
}: WorkspaceRemoteBrowserTabProps) {
  const hostInfo = useServerConnectionStore((state) => state.hostInfo)
  const activeTakeover = useBrowserUseStore((state) => state.takeoverBySession[sessionId] ?? null)
  const hostLabel = tab.hostLabel ?? hostInfo?.hostname ?? null

  const handleMetaChange = useCallback((meta: RemoteBrowserLiveViewMeta) => {
    const normalizedControl =
      meta.controlState === 'takeover' || meta.controlState === 'active' || meta.controlState === 'idle'
        ? meta.controlState
        : undefined
    useWorkspaceStore.getState().updateRemoteBrowserTab(sessionId, tab.id, {
      ...(meta.tabId ? { remoteTabId: meta.tabId } : {}),
      ...(meta.url ? { url: meta.url } : {}),
      ...(meta.title ? { title: meta.title } : {}),
      connected: meta.connected,
      ...(normalizedControl ? { controlState: normalizedControl } : {}),
    })
  }, [sessionId, tab.id])

  return (
    <div
      data-testid={`workspace-remote-browser-${tab.id}`}
      className="flex min-h-0 flex-1 flex-col"
    >
      <RemoteBrowserLiveView
        active={active}
        variant="workspace"
        tabId={tab.remoteTabId ?? 'active'}
        sessionId={sessionId}
        takeoverId={activeTakeover?.takeoverId}
        hostLabel={hostLabel}
        onMetaChange={handleMetaChange}
      />
    </div>
  )
}
