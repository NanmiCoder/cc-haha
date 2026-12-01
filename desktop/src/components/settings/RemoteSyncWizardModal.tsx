import { useEffect, useState } from 'react'
import {
  CheckCircle2,
  CloudUpload,
  Cpu,
  Puzzle,
  Server,
  Settings2,
  ShieldAlert,
  Wrench,
} from 'lucide-react'
import { getBaseUrl } from '@/api/client'
import { remoteSyncApi } from '@/api/remoteSync'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Checkbox } from '@/components/ui/Checkbox'
import { LoadingState } from '@/components/ui/LoadingState'
import { Modal } from '@/components/ui/Modal'
import { useTranslation } from '@/i18n'
import { getDesktopHost } from '@/lib/desktopHost'
import type { LocalConfigSyncInventory } from '@/lib/desktopHost/types'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'

type Props = {
  open: boolean
  onClose: () => void
  onOpenProvidersSettings?: () => void
  onCompleted?: () => void
}

type SyncResultSummary = {
  providersImported: number
  providersSkipped: number
  skillsInstalled: number
  skillsSkipped: number
  mcpsAdded: number
  mcpsSkipped: number
  settingsSynced: boolean
  errors: string[]
}

function isPrivateOrLocalTargetServer(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.replace(/^\[|\]$/g, '').toLowerCase()
    if (
      host === 'localhost' ||
      host === '::1' ||
      host === '127.0.0.1' ||
      host.startsWith('127.') ||
      host.endsWith('.local') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe80:')
    ) {
      return true
    }
    const parts = host.split('.')
    if (parts.length === 4) {
      const first = Number(parts[0])
      const second = Number(parts[1])
      if ((first === 172 && second >= 16 && second <= 31) || (first === 100 && second >= 64 && second <= 127)) {
        return true
      }
    }
    return false
  } catch {
    return false
  }
}

export function RemoteSyncWizardModal({
  open,
  onClose,
  onOpenProvidersSettings,
  onCompleted,
}: Props) {
  const t = useTranslation()
  const hostInfo = useServerConnectionStore((s) => s.hostInfo)
  const insecurePublicHttp = useServerConnectionStore((s) => s.insecurePublicHttp)
  const targetIsPublicServer = !isPrivateOrLocalTargetServer(getBaseUrl())

  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [inventory, setInventory] = useState<LocalConfigSyncInventory | null>(null)
  const [mcpPreflightMap, setMcpPreflightMap] = useState<Record<string, { ok: boolean; statusDetail?: string }>>({})

  const [selectedProviders, setSelectedProviders] = useState<Set<string>>(new Set())
  const [selectedSkills, setSelectedSkills] = useState<Set<string>>(new Set())
  const [selectedMcps, setSelectedMcps] = useState<Set<string>>(new Set())
  const [syncSettings, setSyncSettings] = useState(true)

  const [syncing, setSyncing] = useState(false)
  const [result, setResult] = useState<SyncResultSummary | null>(null)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoading(true)
    setLoadError(null)
    setResult(null)
    setMcpPreflightMap({})

    const runScan = async () => {
      try {
        const localSync = getDesktopHost().localSync
        if (!localSync) {
          throw new Error(t('serverConnection.syncDesktopOnly'))
        }
        const scanned = await localSync.scan()
        if (cancelled) return
        setInventory(scanned)

        setSelectedProviders(
          new Set(
            scanned.providers
              .filter((p) => p.portability === 'ready' && !(targetIsPublicServer && p.hasPrivateLanBaseUrl))
              .map((p) => p.id),
          ),
        )
        setSelectedSkills(
          new Set(
            scanned.skills
              .filter((s) => !s.incompatibleReason && (s.lane === 'market' || s.lane === 'pure-markdown'))
              .map((s) => s.name),
          ),
        )
        const initialMcps = new Set(
          scanned.mcpServers.filter((m) => m.portability === 'ready').map((m) => m.name),
        )
        setSelectedMcps(initialMcps)
        setSyncSettings(Object.keys(scanned.portableSettings).length > 0)

        const preflightCandidates = scanned.mcpServers.filter((m) => m.portability === 'needs-preflight')
        if (preflightCandidates.length > 0) {
          try {
            const pf = await remoteSyncApi.preflightMcp(
              preflightCandidates.map((m) => ({ name: m.name, config: m.config })),
            )
            if (cancelled) return
            const map: Record<string, { ok: boolean; statusDetail?: string }> = {}
            const nextMcps = new Set(initialMcps)
            for (const item of pf.results) {
              map[item.name] = { ok: item.ok, statusDetail: item.statusDetail }
              if (item.ok) nextMcps.add(item.name)
            }
            setMcpPreflightMap(map)
            setSelectedMcps(nextMcps)
          } catch {
            // Best-effort live preflight; keep manual checkboxes available
          }
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : String(err))
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void runScan()
    return () => {
      cancelled = true
    }
  }, [open, t, targetIsPublicServer])

  const toggleSet = (setter: React.Dispatch<React.SetStateAction<Set<string>>>, key: string) => {
    setter((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const handleSync = async () => {
    if (!inventory) return
    const localSync = getDesktopHost().localSync
    if (!localSync) return

    setSyncing(true)
    const summary: SyncResultSummary = {
      providersImported: 0,
      providersSkipped: 0,
      skillsInstalled: 0,
      skillsSkipped: 0,
      mcpsAdded: 0,
      mcpsSkipped: 0,
      settingsSynced: false,
      errors: [],
    }

    try {
      // 1. Push selected cloud API-key providers
      if (selectedProviders.size > 0) {
        try {
          const providerPayloads = await localSync.readProviders([...selectedProviders])
          if (providerPayloads.length > 0) {
            const res = await remoteSyncApi.importProviders({
              providers: providerPayloads,
              activateFirst: true,
              stripLocalProxy: true,
            })
            summary.providersImported = res.imported.length
            summary.providersSkipped = res.skipped.length
            if (Array.isArray(res.failed) && res.failed.length > 0) {
              for (const item of res.failed) {
                summary.errors.push(`Provider ${item.name}: ${item.reason}`)
              }
            }
          }
        } catch (err) {
          summary.errors.push(`Providers: ${err instanceof Error ? err.message : String(err)}`)
        }
      }

      // 2. Push selected skills (market re-install with upload fallback, or direct bundle upload)
      for (const skill of inventory.skills) {
        if (!selectedSkills.has(skill.name)) continue
        try {
          let done = false
          if (skill.lane === 'market' && skill.marketId) {
            try {
              if (skill.marketOwner) {
                await remoteSyncApi.installMarketSkill(skill.marketId, skill.marketOwner)
              } else {
                await remoteSyncApi.installMarketSkill(skill.marketId)
              }
              summary.skillsInstalled += 1
              done = true
            } catch {
              // Offline / air-gapped server fallback -> upload local skill bundle
            }
          }
          if (!done) {
            const bundle = await localSync.readSkillBundle({
              name: skill.name,
              rootFlavor: skill.rootFlavor,
            })
            const res = await remoteSyncApi.uploadSkill({
              name: bundle.name,
              files: bundle.files,
              conflictStrategy: 'skip',
            })
            if (res.status === 'skipped') summary.skillsSkipped += 1
            else summary.skillsInstalled += 1
          }
        } catch (err) {
          summary.errors.push(`Skill ${skill.name}: ${err instanceof Error ? err.message : String(err)}`)
        }
      }

      // 3. Push selected user MCP servers
      for (const mcp of inventory.mcpServers) {
        if (!selectedMcps.has(mcp.name)) continue
        try {
          await remoteSyncApi.createMcpServer(mcp.name, mcp.config)
          summary.mcpsAdded += 1
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          if (msg.toLowerCase().includes('already exists') || msg.includes('409')) {
            summary.mcpsSkipped += 1
          } else {
            summary.errors.push(`MCP ${mcp.name}: ${msg}`)
          }
        }
      }

      // 4. Push safe portable user settings
      if (syncSettings && Object.keys(inventory.portableSettings).length > 0) {
        try {
          await remoteSyncApi.updatePortableSettings(inventory.portableSettings)
          summary.settingsSynced = true
        } catch (err) {
          summary.errors.push(`Settings: ${err instanceof Error ? err.message : String(err)}`)
        }
      }

      setResult(summary)
      onCompleted?.()
    } finally {
      setSyncing(false)
    }
  }

  const hasLocalOAuth = inventory
    ? Object.values(inventory.localOAuth).some(Boolean)
    : false
  const localOAuthNames = inventory
    ? [
        inventory.localOAuth.claude ? 'Claude' : null,
        inventory.localOAuth.openai ? 'ChatGPT' : null,
        inventory.localOAuth.grok ? 'Grok' : null,
        inventory.localOAuth.deepseek ? 'DeepSeek' : null,
      ].filter((item): item is string => Boolean(item))
    : []

  const totalSelected =
    selectedProviders.size +
    selectedSkills.size +
    selectedMcps.size +
    (syncSettings && inventory && Object.keys(inventory.portableSettings).length > 0 ? 1 : 0)

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('serverConnection.syncModalTitle')}
      width={640}
      footer={(
        <div className="flex items-center justify-end gap-2">
          <Button variant="secondary" size="sm" onClick={onClose} disabled={syncing}>
            {result ? t('common.close') : t('common.cancel')}
          </Button>
          <Button
            size="sm"
            loading={syncing}
            disabled={loading || !inventory || totalSelected === 0}
            icon={<CloudUpload size={14} strokeWidth={1.75} aria-hidden="true" />}
            onClick={() => { void handleSync() }}
          >
            {syncing ? t('serverConnection.syncing') : t('serverConnection.syncStartBtn')}
          </Button>
        </div>
      )}
    >
      <div className="flex max-h-[68vh] flex-col gap-4 overflow-y-auto">
        <p className="text-xs leading-5 text-[var(--color-text-secondary)]">
          {hostInfo
            ? t('serverConnection.syncModalDescHost', { host: `${hostInfo.hostname} (${hostInfo.platform}/${hostInfo.arch})` })
            : t('serverConnection.syncModalDesc')}
        </p>
        {insecurePublicHttp && (
          <div className="flex items-start gap-2 rounded-[var(--radius-md)] bg-[var(--color-warning-container)] px-3 py-2 text-xs text-[var(--color-on-warning-container)]">
            <ShieldAlert size={14} strokeWidth={1.75} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>{t('serverConnection.syncInsecureHttpWarn')}</span>
          </div>
        )}

        {loading && <LoadingState size="sm" label={t('serverConnection.syncScanning')} />}

        {loadError && (
          <div role="alert" className="rounded-[var(--radius-md)] bg-[var(--color-error-container)] px-3 py-2 text-xs text-[var(--color-on-error-container)]">
            {loadError}
          </div>
        )}

        {result && (
          <div className="flex flex-col gap-2 rounded-[var(--radius-md)] bg-[var(--color-success-container)] px-3.5 py-3 text-xs text-[var(--color-on-success-container)]">
            <div className="flex items-center gap-1.5 font-medium">
              <CheckCircle2 size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>{t('serverConnection.syncDoneTitle')}</span>
            </div>
            <div className="flex flex-wrap gap-3">
              <span>{t('serverConnection.syncSummaryProviders', { count: String(result.providersImported), skipped: String(result.providersSkipped) })}</span>
              <span>{t('serverConnection.syncSummarySkills', { count: String(result.skillsInstalled), skipped: String(result.skillsSkipped) })}</span>
              <span>{t('serverConnection.syncSummaryMcps', { count: String(result.mcpsAdded), skipped: String(result.mcpsSkipped) })}</span>
            </div>
            {result.errors.length > 0 && (
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[var(--color-on-warning-container)]">
                {result.errors.map((err, idx) => (
                  <li key={idx}>{err}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        {!loading && inventory && (
          <>
            {/* 1. Providers */}
            <div className="rounded-[var(--radius-md)] border border-[var(--color-border)] p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--color-text-primary)]">
                  <Cpu size={14} strokeWidth={1.75} aria-hidden="true" />
                  <span>{t('serverConnection.syncSectionProviders')}</span>
                </div>
                <Badge tone="neutral" size="xs" pill={false}>
                  {selectedProviders.size}/{inventory.providers.length}
                </Badge>
              </div>
              {inventory.providers.length === 0 ? (
                <div className="text-xs text-[var(--color-text-tertiary)]">
                  {t('serverConnection.syncEmptyProviders')}
                </div>
              ) : (
                <div className="space-y-1.5">
                  {inventory.providers.map((provider) => {
                    const disabled = provider.portability === 'local-only'
                    const privateLanWarn = !disabled && targetIsPublicServer && Boolean(provider.hasPrivateLanBaseUrl)
                    const desc = disabled
                      ? provider.reason
                      : privateLanWarn
                        ? `${provider.baseUrl} · ${provider.reason || 'Private LAN address may be unreachable from public servers'}`
                        : provider.hasLocalProxy
                          ? `${provider.baseUrl} · ${t('serverConnection.syncLocalProxyStripped')}`
                          : provider.baseUrl
                    return (
                      <div
                        key={provider.id}
                        className="flex items-start justify-between gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 hover:bg-[var(--color-surface-hover)]"
                      >
                        <Checkbox
                          checked={selectedProviders.has(provider.id)}
                          disabled={disabled || syncing}
                          onChange={() => toggleSet(setSelectedProviders, provider.id)}
                          label={provider.name}
                          description={desc}
                        />
                        <Badge tone={disabled ? 'neutral' : privateLanWarn ? 'warning' : 'success'} size="xs" pill={false}>
                          {disabled
                            ? t('serverConnection.syncBadgeLocalOnly')
                            : privateLanWarn
                              ? t('serverConnection.syncBadgeReview')
                              : t('serverConnection.syncBadgeReady')}
                        </Badge>
                      </div>
                    )
                  })}
                </div>
              )}

              {hasLocalOAuth && (
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] bg-[var(--color-info-container)] px-2.5 py-2 text-xs text-[var(--color-on-info-container)]">
                  <span>
                    {t('serverConnection.syncOAuthNotice', { accounts: localOAuthNames.join('、') })}
                  </span>
                  {onOpenProvidersSettings && (
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => {
                        onClose()
                        onOpenProvidersSettings()
                      }}
                    >
                      {t('serverConnection.syncGoToOAuthLogin')}
                    </Button>
                  )}
                </div>
              )}
            </div>

            {/* 2. Skills */}
            <div className="rounded-[var(--radius-md)] border border-[var(--color-border)] p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--color-text-primary)]">
                  <Wrench size={14} strokeWidth={1.75} aria-hidden="true" />
                  <span>{t('serverConnection.syncSectionSkills')}</span>
                </div>
                <Badge tone="neutral" size="xs" pill={false}>
                  {selectedSkills.size}/{inventory.skills.length}
                </Badge>
              </div>
              {inventory.skills.length === 0 ? (
                <div className="text-xs text-[var(--color-text-tertiary)]">
                  {t('serverConnection.syncEmptySkills')}
                </div>
              ) : (
                <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
                  {inventory.skills.map((skill) => {
                    const isIncompatible = Boolean(skill.incompatibleReason)
                    const tone = isIncompatible
                      ? 'neutral'
                      : skill.lane === 'market'
                        ? 'info'
                        : skill.lane === 'pure-markdown'
                          ? 'success'
                          : 'warning'
                    const badgeLabel = isIncompatible
                      ? t('serverConnection.syncBadgeLocalOnly')
                      : skill.lane === 'market'
                        ? t('serverConnection.syncBadgeMarket')
                        : skill.lane === 'pure-markdown'
                          ? t('serverConnection.syncBadgePure')
                          : t('serverConnection.syncBadgeReview')
                    return (
                      <div
                        key={skill.name}
                        className="flex items-start justify-between gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 hover:bg-[var(--color-surface-hover)]"
                      >
                        <Checkbox
                          checked={selectedSkills.has(skill.name)}
                          disabled={isIncompatible || syncing}
                          onChange={() => toggleSet(setSelectedSkills, skill.name)}
                          label={skill.name}
                          description={
                            skill.warnings.length > 0
                              ? skill.warnings.join(' · ')
                              : skill.description || undefined
                          }
                        />
                        <Badge tone={tone} size="xs" pill={false}>
                          {badgeLabel}
                        </Badge>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            {/* 3. User MCP Servers */}
            {inventory.mcpServers.length > 0 && (
              <div className="rounded-[var(--radius-md)] border border-[var(--color-border)] p-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--color-text-primary)]">
                    <Puzzle size={14} strokeWidth={1.75} aria-hidden="true" />
                    <span>{t('serverConnection.syncSectionMcp')}</span>
                  </div>
                  <Badge tone="neutral" size="xs" pill={false}>
                    {selectedMcps.size}/{inventory.mcpServers.length}
                  </Badge>
                </div>
                <div className="space-y-1.5">
                  {inventory.mcpServers.map((mcp) => {
                    const pf = mcpPreflightMap[mcp.name]
                    const isLocalOnly = mcp.portability === 'local-only'
                    const isScriptReview = mcp.portability === 'script-review'
                    const preflightMissingOrFailed =
                      mcp.portability === 'needs-preflight' && (!pf || !pf.ok)
                    const needsReview = isScriptReview || preflightMissingOrFailed
                    const tone = isLocalOnly || needsReview ? 'warning' : 'success'
                    const desc = pf?.statusDetail || mcp.reason || `${mcp.transport}${mcp.command ? ` (${mcp.command})` : ''}`
                    return (
                      <div
                        key={mcp.name}
                        className="flex items-start justify-between gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 hover:bg-[var(--color-surface-hover)]"
                      >
                        <Checkbox
                          checked={selectedMcps.has(mcp.name)}
                          disabled={isLocalOnly || syncing}
                          onChange={() => toggleSet(setSelectedMcps, mcp.name)}
                          label={mcp.name}
                          description={desc}
                        />
                        <Badge tone={tone} size="xs" pill={false}>
                          {isLocalOnly
                            ? t('serverConnection.syncBadgeLocalOnly')
                            : needsReview
                              ? t('serverConnection.syncBadgeReview')
                              : t('serverConnection.syncBadgeReady')}
                        </Badge>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}

            {/* 4. Safe Preferences */}
            {Object.keys(inventory.portableSettings).length > 0 && (
              <div className="rounded-[var(--radius-md)] border border-[var(--color-border)] p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Settings2 size={14} strokeWidth={1.75} className="text-[var(--color-text-secondary)]" aria-hidden="true" />
                      <Checkbox
                        checked={syncSettings}
                        disabled={syncing}
                        onChange={(e) => setSyncSettings(e.target.checked)}
                        label={t('serverConnection.syncSectionPreferences')}
                        description={t('serverConnection.syncPreferencesDesc')}
                      />
                  </div>
                  <Server size={14} strokeWidth={1.75} className="shrink-0 text-[var(--color-text-tertiary)]" aria-hidden="true" />
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
