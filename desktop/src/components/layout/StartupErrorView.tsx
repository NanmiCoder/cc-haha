import { Copy, Monitor, RefreshCw } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from '../../i18n'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { DoctorPanel } from '../doctor/DoctorPanel'
import { copyTextToClipboard } from '@/lib/clipboard'
import { isDesktopRuntime } from '@/lib/desktopRuntime'
import { LOCAL_SERVER_PROFILE_ID } from '@/lib/desktopHost/serverProfileConfiguration'
import { isRetainedSidecarStartupTimeout } from '@/lib/sidecarStartupError'
import { useServerConnectionStore } from '../../stores/serverConnectionStore'

const LOG_MARKER = '\n\nRecent server logs:\n'

export function splitStartupError(error: string) {
  const markerIndex = error.indexOf(LOG_MARKER)
  if (markerIndex === -1) {
    return {
      message: error,
      logs: '',
      diagnostics: error,
    }
  }

  const message = error.slice(0, markerIndex).trim()
  const logs = error.slice(markerIndex + LOG_MARKER.length).trim()
  return {
    message,
    logs,
    diagnostics: `${message}\n\nRecent server logs:\n${logs}`,
  }
}

/**
 * A Windows child process that dies on an NTSTATUS failure reports it as a
 * large unsigned exit code: 3221225477 is 0xC0000005 (access violation),
 * 3221225725 is 0xC00000FD (stack overflow). A sidecar exiting that way at
 * startup crashed instead of rejecting its configuration, so the hint points at
 * what the user can check: security software and the installed runtime files.
 * Returns the code as "decimal (0xHEX)" for the hint, or null for ordinary
 * exit codes.
 */
export function matchRuntimeCrashExitCode(text: string): string | null {
  for (const match of text.matchAll(/code=(-?\d+)\b/g)) {
    const signed = Number(match[1])
    if (!Number.isSafeInteger(signed)) continue
    const code = signed < 0 ? signed >>> 0 : signed
    if (code >= 0xc0000000 && code <= 0xc0ffffff) {
      return `${code} (0x${code.toString(16).toUpperCase()})`
    }
  }
  return null
}

type StartupErrorViewProps = {
  error: string
  onRetry?: () => void
  onSwitchBackToLocal?: () => Promise<void> | void
}

export function StartupErrorView({
  error,
  onRetry,
  onSwitchBackToLocal,
}: StartupErrorViewProps) {
  const t = useTranslation()
  const { message, logs, diagnostics } = useMemo(() => splitStartupError(error), [error])
  // After a startup timeout the host keeps the sidecar running; Retry resumes
  // waiting on it, so asking for an issue report would be the wrong advice.
  const stillStarting = isRetainedSidecarStartupTimeout(message)
  const crashExitCode = useMemo(() => matchRuntimeCrashExitCode(error), [error])
  const [copied, setCopied] = useState(false)
  const [switchError, setSwitchError] = useState<string | null>(null)
  const activeMode = useServerConnectionStore((s) => s.activeMode)
  const activeProfileId = useServerConnectionStore((s) => s.activeProfileId)
  const profiles = useServerConnectionStore((s) => s.profiles)
  const switching = useServerConnectionStore((s) => s.switching)
  const showSwitchBackToLocal = isDesktopRuntime() && activeMode === 'remote'
  const activeRemoteProfile = useMemo(
    () => (showSwitchBackToLocal ? profiles.find((entry) => entry.id === activeProfileId) ?? null : null),
    [activeProfileId, profiles, showSwitchBackToLocal],
  )

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(diagnostics)
    if (!ok) return

    setCopied(true)
    window.setTimeout(() => setCopied(false), 1600)
  }

  const handleSwitchBackToLocal = async () => {
    setSwitchError(null)
    try {
      if (onSwitchBackToLocal) {
        await onSwitchBackToLocal()
      } else {
        await useServerConnectionStore.getState().requestSwitchProfile(LOCAL_SERVER_PROFILE_ID)
      }
    } catch (err) {
      setSwitchError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div className="animate-screen-pop app-shell-viewport v6c-ambient-shell flex items-center justify-center px-6">
      <Card
        as="section"
        radius="xl"
        surface="glass"
        padding="lg"
        shadow="card"
        className="w-full max-w-3xl"
      >
        <div className="flex flex-col gap-4">
          <div>
            <h1 className="text-[22px] font-semibold tracking-tight text-[var(--color-text-primary)]">
              {showSwitchBackToLocal
                ? activeRemoteProfile?.name
                  ? t('app.remoteServerFailedNamed', { name: activeRemoteProfile.name })
                  : t('app.remoteServerFailed')
                : t(stillStarting ? 'app.serverStillStarting' : 'app.serverFailed')}
            </h1>
            <p className="mt-1.5 text-[13px] leading-6 text-[var(--color-text-tertiary)]">
              {showSwitchBackToLocal
                ? t('app.remoteServerFailedHint')
                : t(stillStarting ? 'app.serverStillStartingHint' : 'app.serverFailedHint')}
            </p>
            {showSwitchBackToLocal && activeRemoteProfile?.baseUrl ? (
              <p className="mt-1 font-mono text-[12px] text-[var(--color-text-tertiary)]">
                {activeRemoteProfile.baseUrl}
              </p>
            ) : null}
          </div>

          <Card radius="md" surface="none" padding="sm" className="bg-[var(--color-code-bg)]">
            <div className="text-[12px] font-semibold text-[var(--color-text-tertiary)]">
              {t('app.startupError')}
            </div>
            <pre className="mt-1.5 max-h-28 overflow-auto whitespace-pre-wrap break-words font-mono text-[12px] leading-[1.65] text-[var(--color-error)]">
              {message}
            </pre>
          </Card>

          {crashExitCode ? (
            <p
              data-testid="startup-crash-hint"
              className="text-[13px] leading-6 text-[var(--color-text-secondary)]"
            >
              {t('app.startupCrashHint', { code: crashExitCode })}
            </p>
          ) : null}

          {logs ? (
            <Card radius="md" surface="none" padding="sm" className="bg-[var(--color-code-bg)]">
              <div className="text-[12px] font-semibold text-[var(--color-text-tertiary)]">
                {t('app.serverLogs')}
              </div>
              <pre className="mt-1.5 max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono text-[12px] leading-[1.65] text-[var(--color-text-secondary)]">
                {logs}
              </pre>
            </Card>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            {showSwitchBackToLocal ? (
              <Button
                type="button"
                variant="primary"
                size="sm"
                loading={switching}
                icon={<Monitor size={14} strokeWidth={1.75} aria-hidden="true" />}
                onClick={() => void handleSwitchBackToLocal()}
              >
                {t('serverConnection.switchBackToLocal')}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={<Copy size={14} strokeWidth={1.75} aria-hidden="true" />}
              onClick={handleCopy}
            >
              {copied ? t('app.copiedDiagnostics') : t('app.copyDiagnostics')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              icon={<RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />}
              onClick={() => (onRetry ? onRetry() : window.location.reload())}
            >
              {t('common.retry')}
            </Button>
          </div>

          {switchError ? (
            <p role="alert" className="text-[12px] text-[var(--color-error)]">
              {switchError}
            </p>
          ) : null}

          {!showSwitchBackToLocal ? <DoctorPanel compact /> : null}
        </div>
      </Card>
    </div>
  )
}
