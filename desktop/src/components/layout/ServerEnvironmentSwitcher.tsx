import { useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Check,
  ChevronDown,
  Cloud,
  Monitor,
  Plus,
  Power,
  RefreshCw,
  SlidersHorizontal,
} from 'lucide-react'
import { ActionDialog } from '@/components/ui/ActionDialog'
import { StatusDot, type Tone } from '@/components/ui/Badge'
import { Checkbox } from '@/components/ui/Checkbox'
import { IconButton } from '@/components/ui/IconButton'
import { Tooltip } from '@/components/ui/Tooltip'
import { SidebarMenuItem } from '@/components/layout/SidebarMenuItem'
import { RemoteWindowModeDialog } from '@/components/layout/RemoteWindowModeDialog'
import { useAnchoredPosition } from '@/hooks/useAnchoredPosition'
import { useDismissable } from '@/hooks/useDismissable'
import { LOCAL_SERVER_PROFILE_ID } from '@/lib/desktopHost/serverProfileConfiguration'
import { useTranslation } from '@/i18n'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { SETTINGS_TAB_ID, useTabStore } from '@/stores/tabStore'
import { useUIStore } from '@/stores/uiStore'

const ICON_STROKE = 1.75

type ServerEnvironmentSwitcherProps = {
  expanded: boolean
  activeLayer?: boolean
}

export function ServerEnvironmentSwitcher({ expanded, activeLayer = true }: ServerEnvironmentSwitcherProps) {
  const t = useTranslation()
  const activeProfileId = useServerConnectionStore((s) => s.activeProfileId)
  const activeMode = useServerConnectionStore((s) => s.activeMode)
  const profiles = useServerConnectionStore((s) => s.profiles)
  const localSidecarRunning = useServerConnectionStore((s) => s.localSidecarRunning)
  const connectionStatus = useServerConnectionStore((s) => s.connectionStatus)
  const latencyMs = useServerConnectionStore((s) => s.latencyMs)
  const pendingBusySwitch = useServerConnectionStore((s) => s.pendingBusySwitch)
  const pendingLocalStop = useServerConnectionStore((s) => s.pendingLocalStop)
  const switching = useServerConnectionStore((s) => s.switching)
  const requestSwitchProfile = useServerConnectionStore((s) => s.requestSwitchProfile)
  const requestOpenProfile = useServerConnectionStore((s) => s.requestOpenProfile)
  const rememberBusyPolicy = useServerConnectionStore((s) => s.rememberBusyPolicy)
  const cancelPendingBusySwitch = useServerConnectionStore((s) => s.cancelPendingBusySwitch)
  const requestStopLocalService = useServerConnectionStore((s) => s.requestStopLocalService)
  const confirmStopLocalService = useServerConnectionStore((s) => s.confirmStopLocalService)
  const cancelPendingLocalStop = useServerConnectionStore((s) => s.cancelPendingLocalStop)
  const restartLocalService = useServerConnectionStore((s) => s.restartLocalService)
  const refreshServerStatus = useServerConnectionStore((s) => s.refreshServerStatus)

  const [open, setOpen] = useState(false)
  const [rememberChoice, setRememberChoice] = useState(false)
  const sidebarPosition = useUIStore((s) => s.sidebarPosition)
  const menuPlacement = sidebarPosition === 'right' ? 'bottom-end' : 'bottom-start'
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)

  // The checkbox is a per-question answer, never a sticky one: a remembered
  // choice would silently apply the policy the next dialog never showed.
  const closeBusyDialog = () => {
    setRememberChoice(false)
    cancelPendingBusySwitch()
  }

  const answerBusyDialog = (policy: 'keep' | 'stop') => {
    if (rememberChoice) rememberBusyPolicy(policy)
    setRememberChoice(false)
    void requestSwitchProfile(pendingBusySwitch?.targetProfileId ?? '', policy)
  }

  useDismissable({
    open,
    refs: [menuRef],
    triggerRef,
    onDismiss: () => setOpen(false),
    closeOnViewportChange: true,
  })

  const menuPosition = useAnchoredPosition({
    open,
    anchorRef: triggerRef,
    floatingRef: menuRef,
    placement: menuPlacement,
    offset: 6,
    clampHeight: true,
  })

  const effectiveProfiles = useMemo(() => {
    if (profiles.length > 0) return profiles
    return [
      {
        id: LOCAL_SERVER_PROFILE_ID,
        name: t('serverConnection.localProfileName'),
        mode: 'local' as const,
        baseUrl: 'http://127.0.0.1:3456',
        defaultWorkDir: null,
        tokenSet: true,
        tokenPreview: null,
        lastConnectedAt: null,
        lastKnownHost: null,
        lastKnownOs: null,
        lastKnownVersion: null,
      },
    ]
  }, [profiles, t])

  const activeProfile = useMemo(
    () => effectiveProfiles.find((entry) => entry.id === activeProfileId) ?? effectiveProfiles[0],
    [activeProfileId, effectiveProfiles],
  )
  const hasRemoteProfiles = useMemo(
    () => effectiveProfiles.some((entry) => entry.mode === 'remote'),
    [effectiveProfiles],
  )

  const statusTone: Tone =
    activeMode === 'local'
      ? connectionStatus === 'error'
        ? 'danger'
        : 'success'
      : connectionStatus === 'online'
        ? 'success'
        : connectionStatus === 'connecting'
          ? 'info'
          : connectionStatus === 'error'
            ? 'danger'
            : 'neutral'

  const summaryLabel =
    activeMode === 'remote'
      ? t('serverConnection.sidebarRemotePrefix', { name: activeProfile?.name ?? '' })
      : t('serverConnection.sidebarLocal')

  const openManageSettings = () => {
    setOpen(false)
    useUIStore.getState().setPendingSettingsTab('serverConnection')
    useUIStore.getState().setActiveSettingsTab('serverConnection')
    useTabStore.getState().openTab(SETTINGS_TAB_ID, t('sidebar.settings'), 'settings')
  }

  const handleSelectProfile = (profileId: string) => {
    setOpen(false)
    if (profileId === activeProfileId) return
    // A remote target may already have a window, so this routes through the
    // window-mode flow rather than switching this window's connection blindly.
    void requestOpenProfile(profileId)
  }

  return (
    <>
      {expanded ? (
        <div className="flex flex-none px-2 pb-1.5">
          <button
            ref={triggerRef}
            type="button"
            data-testid={activeLayer ? 'sidebar-server-switcher-trigger' : undefined}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-label={summaryLabel}
            onClick={() => setOpen((current) => !current)}
            className={`flex h-7 w-full min-w-0 items-center gap-2 rounded-[var(--radius-control)] border px-2.5 text-left text-xs transition-[background-color,color,border-color,box-shadow] duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] ${
              activeMode === 'remote'
                ? 'v6c-raised border-[var(--color-primary-fixed-dim)] text-[var(--color-text-primary)]'
                : 'border-transparent text-[var(--color-text-secondary)] hover:bg-[var(--color-sidebar-item-hover)] hover:text-[var(--color-text-primary)]'
            }`}
          >
            <StatusDot
              tone={statusTone}
              size="sm"
              pulse={connectionStatus === 'connecting' || switching}
            />
            {activeMode === 'remote' ? (
              <Cloud size={14} strokeWidth={ICON_STROKE} aria-hidden="true" className="shrink-0 text-[var(--color-brand)]" />
            ) : (
              <Monitor size={14} strokeWidth={ICON_STROKE} aria-hidden="true" className="shrink-0 text-[var(--color-text-tertiary)]" />
            )}
            <span className="min-w-0 flex-1 truncate font-medium">
              {summaryLabel}
            </span>
            {activeMode === 'remote' && connectionStatus === 'online' && latencyMs !== null ? (
              <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--color-text-tertiary)]">
                {t('serverConnection.latency', { ms: latencyMs })}
              </span>
            ) : null}
            <ChevronDown size={13} strokeWidth={ICON_STROKE} aria-hidden="true" className="shrink-0 text-[var(--color-text-tertiary)]" />
          </button>
        </div>
      ) : (
        <Tooltip placement={menuPlacement} appearance="surface" content={summaryLabel}>
          <IconButton
            ref={triggerRef}
            data-testid={activeLayer ? 'sidebar-server-switcher-trigger' : undefined}
            aria-haspopup="menu"
            aria-expanded={open}
            icon={
              activeMode === 'remote' ? (
                <Cloud size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
              ) : (
                <Monitor size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
              )
            }
            label={summaryLabel}
            showTooltip={false}
            size="md"
            tone={activeMode === 'remote' ? 'brand' : 'muted'}
            pressed={activeMode === 'remote'}
            surface="sidebar"
            onClick={() => setOpen((current) => !current)}
          />
        </Tooltip>
      )}

      {activeLayer && open &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            data-testid="sidebar-server-switcher-menu"
            aria-label={t('settings.tab.serverConnection')}
            style={{ ...menuPosition.style, zIndex: 'var(--z-dropdown)' }}
            className="dropdown-glass popover-motion min-w-[240px] max-w-[288px] overflow-y-auto rounded-[var(--radius-xl)] p-[5px] [-webkit-app-region:no-drag]"
          >
            {effectiveProfiles.map((profile) => {
              const selected = profile.id === activeProfileId
              const displayName =
                profile.mode === 'local' ? t('serverConnection.localProfileName') : profile.name
              return (
                <button
                  key={profile.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  disabled={switching}
                  onClick={() => handleSelectProfile(profile.id)}
                  className={`flex min-h-8 w-full items-center gap-2.5 rounded-[var(--radius-control)] px-2.5 py-1.5 text-left text-[13px] text-[var(--color-text-primary)] transition-colors hover:bg-[var(--color-surface-hover)] focus-visible:bg-[var(--color-surface-hover)] focus-visible:outline-none disabled:opacity-50 ${
                    selected ? 'v6c-row-highlight font-medium' : ''
                  }`}
                >
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center text-[var(--color-text-tertiary)]">
                    {profile.mode === 'remote' ? (
                      <Cloud size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    ) : (
                      <Monitor size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{displayName}</span>
                    {profile.mode === 'remote' && profile.baseUrl ? (
                      <span className="block truncate font-mono text-[11px] text-[var(--color-text-tertiary)]">
                        {profile.baseUrl}
                      </span>
                    ) : null}
                  </span>
                  {selected ? (
                    <Check size={14} strokeWidth={ICON_STROKE} aria-hidden="true" className="shrink-0 text-[var(--color-brand)]" />
                  ) : null}
                </button>
              )
            })}

            <div className="mx-1 my-1 border-t border-[var(--color-border)]" role="separator" />

            {activeMode === 'remote' && localSidecarRunning ? (
              <>
                <p className="px-2.5 py-1 text-[11px] leading-4 text-[var(--color-text-tertiary)]">
                  {t('serverConnection.localBackgroundRunning')}
                </p>
                <SidebarMenuItem
                  icon={<Monitor size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                  onClick={() => handleSelectProfile(LOCAL_SERVER_PROFILE_ID)}
                >
                  {t('serverConnection.openLocalWindow')}
                </SidebarMenuItem>
                <SidebarMenuItem
                  icon={<Power size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                  onClick={() => {
                    setOpen(false)
                    void requestStopLocalService()
                  }}
                >
                  {t('serverConnection.stopLocalService')}
                </SidebarMenuItem>
                <div className="mx-1 my-1 border-t border-[var(--color-border)]" role="separator" />
              </>
            ) : null}

            {/* A local window whose service stopped has to say so and offer the way back. */}
            {activeMode === 'local' && !localSidecarRunning ? (
              <>
                <p className="px-2.5 py-1 text-[11px] leading-4 text-[var(--color-text-tertiary)]">
                  {t('serverConnection.localServiceStoppedNotice')}
                </p>
                <SidebarMenuItem
                  icon={<Power size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                  onClick={() => {
                    setOpen(false)
                    void restartLocalService()
                  }}
                >
                  {t('serverConnection.restartLocalService')}
                </SidebarMenuItem>
                <div className="mx-1 my-1 border-t border-[var(--color-border)]" role="separator" />
              </>
            ) : null}

            {!hasRemoteProfiles ? (
              <SidebarMenuItem
                icon={<Plus size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                onClick={openManageSettings}
              >
                {t('serverConnection.sidebarConnectRemote')}
              </SidebarMenuItem>
            ) : null}
            <SidebarMenuItem
              icon={<RefreshCw size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />}
              onClick={() => {
                setOpen(false)
                void refreshServerStatus()
              }}
            >
              {t('serverConnection.sidebarRefreshStatus')}
            </SidebarMenuItem>
            <SidebarMenuItem
              icon={<SlidersHorizontal size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />}
              onClick={openManageSettings}
            >
              {t('serverConnection.sidebarManage')}
            </SidebarMenuItem>
          </div>,
          document.body,
        )}

      {activeLayer && (
        <ActionDialog
          open={pendingBusySwitch !== null}
          onClose={closeBusyDialog}
          title={t('serverConnection.busyDialogTitle')}
          body={
            pendingBusySwitch ? (
              <div className="space-y-3">
                <p className="text-sm leading-6 text-[var(--color-text-secondary)]">
                  {t('serverConnection.busyDialogBody', {
                    tasks: pendingBusySwitch.busy.activeTasks,
                  })}
                </p>
                <Checkbox
                  label={t('serverConnection.busyRememberChoice')}
                  description={t('serverConnection.busyRememberChoiceHint')}
                  checked={rememberChoice}
                  onChange={(event) => setRememberChoice(event.target.checked)}
                />
                <p
                  data-testid="busy-keep-local-hint"
                  className="text-xs leading-5 text-[var(--color-text-tertiary)]"
                >
                  {t('serverConnection.busyKeepLocalHint')}
                </p>
              </div>
            ) : ''
          }
          loading={switching}
          width={500}
          actions={
            pendingBusySwitch
              ? [
                  {
                    label: t('common.cancel'),
                    variant: 'ghost',
                    onClick: closeBusyDialog,
                  },
                  {
                    label: t('serverConnection.busyKeepLocal'),
                    variant: 'secondary',
                    onClick: () => answerBusyDialog('keep'),
                  },
                  {
                    label: t('serverConnection.busyStopLocal'),
                    variant: 'primary',
                    onClick: () => answerBusyDialog('stop'),
                  },
                ]
              : []
          }
        />
      )}

      {activeLayer && (
        <ActionDialog
          open={pendingLocalStop !== null}
          onClose={cancelPendingLocalStop}
          title={t('serverConnection.stopLocalConfirmTitle')}
          body={
            pendingLocalStop ? (
              <p className="text-sm leading-6 text-[var(--color-text-secondary)]">
                {t('serverConnection.stopLocalConfirmBody', {
                  tasks: pendingLocalStop.busy.activeTasks,
                })}
              </p>
            ) : ''
          }
          width={500}
          actions={
            pendingLocalStop
              ? [
                  {
                    label: t('common.cancel'),
                    variant: 'ghost',
                    onClick: cancelPendingLocalStop,
                  },
                  {
                    label: t('serverConnection.stopLocalService'),
                    variant: 'danger',
                    onClick: () => void confirmStopLocalService(),
                  },
                ]
              : []
          }
        />
      )}

      {activeLayer && <RemoteWindowModeDialog />}
    </>
  )
}
