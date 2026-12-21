import { useEffect, useState } from 'react'
import {
  Check,
  Cloud,
  Copy,
  ExternalLink,
  Laptop,
  Lock,
  ShieldAlert,
  Terminal,
} from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { CopyButton } from '@/components/ui/CopyButton'
import { Modal } from '@/components/ui/Modal'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { useTranslation } from '@/i18n'
import { openServerDocs, type ServerDocsKey } from '@/lib/docsLinks'
import { useSettingsStore } from '@/stores/settingsStore'

const ICON_STROKE = 1.75

export type ServerSetupGuideTab = 'mac-mini' | 'cloud-vps' | 'secure-network'
type CloudVpsMethod = 'docker' | 'script'

const DOCKER_START_CMD =
  'git clone --depth 1 https://github.com/NanmiCoder/cc-haha.git && cd cc-haha && docker compose -f deploy/server/docker-compose.yml up -d'
const DOCKER_TUNNEL_START_CMD =
  'docker compose -f deploy/server/docker-compose.yml --profile tunnel up -d'
const DOCKER_PAIR_CMD =
  'docker compose -f deploy/server/docker-compose.yml exec cc-haha-server claude-haha server pair'
const SCRIPT_GLOBAL_CMD =
  'curl -fsSL https://raw.githubusercontent.com/NanmiCoder/cc-haha/main/deploy/server/install.sh | bash'
const SCRIPT_CN_CMD =
  'curl -fsSL https://raw.githubusercontent.com/NanmiCoder/cc-haha/main/deploy/server/install.sh | bash -s -- --cn'
const SCRIPT_PAIR_CMD = 'claude-haha server pair'

export type ServerSetupGuideModalProps = {
  open: boolean
  onClose: () => void
  initialTab?: ServerSetupGuideTab
  onReadyToAdd?: () => void
}

function CommandSnippet({
  label,
  command,
  copyLabel,
  copiedLabel,
  testId,
}: {
  label?: string
  command: string
  copyLabel: string
  copiedLabel: string
  testId?: string
}) {
  return (
    <div className="space-y-1">
      {label ? (
        <div className="text-[11px] font-medium text-[var(--color-text-tertiary)]">
          {label}
        </div>
      ) : null}
      <div className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-container)] px-2.5 py-2">
        <code
          data-testid={testId}
          className="min-w-0 flex-1 break-all font-mono text-[11px] leading-5 text-[var(--color-text-primary)]"
        >
          {command}
        </code>
        <CopyButton
          text={command}
          label={copyLabel}
          copiedLabel={copiedLabel}
          displayLabel={(
            <span className="inline-flex items-center gap-1">
              <Copy size={11} strokeWidth={ICON_STROKE} aria-hidden="true" />
              {copyLabel}
            </span>
          )}
          displayCopiedLabel={(
            <span className="inline-flex items-center gap-1 text-[var(--color-success)]">
              <Check size={11} strokeWidth={ICON_STROKE} aria-hidden="true" />
              {copiedLabel}
            </span>
          )}
          className="v6c-raised v6c-pressable inline-flex h-6 shrink-0 items-center rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-[11px] font-medium text-[var(--color-text-primary)] transition-colors hover:border-[var(--color-outline)]"
        />
      </div>
    </div>
  )
}

function StepCard({
  step,
  title,
  description,
  children,
}: {
  step: number
  title: string
  description: string
  children?: React.ReactNode
}) {
  return (
    <div className="rounded-[var(--radius-card-inner)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3.5">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--color-brand-soft)] text-[11px] font-semibold tabular-nums text-[var(--color-brand)]">
          {step}
        </span>
        <div className="min-w-0 flex-1 space-y-2">
          <div>
            <div className="text-[13px] font-semibold text-[var(--color-text-primary)]">
              {title}
            </div>
            <p className="mt-0.5 text-xs leading-[1.55] text-[var(--color-text-secondary)]">
              {description}
            </p>
          </div>
          {children}
        </div>
      </div>
    </div>
  )
}

function DocsAnchorButton({
  docsKey,
  label,
  locale,
  testId,
}: {
  docsKey: ServerDocsKey
  label: string
  locale: string
  testId?: string
}) {
  return (
    <Button
      variant="link"
      size="xs"
      data-testid={testId}
      onClick={() => void openServerDocs(docsKey, locale)}
      icon={<ExternalLink size={12} strokeWidth={ICON_STROKE} aria-hidden="true" />}
    >
      {label}
    </Button>
  )
}

export function ServerSetupGuideModal({
  open,
  onClose,
  initialTab = 'mac-mini',
  onReadyToAdd,
}: ServerSetupGuideModalProps) {
  const t = useTranslation()
  const locale = useSettingsStore((s) => s.locale)
  const [activeTab, setActiveTab] = useState<ServerSetupGuideTab>(initialTab)
  const [vpsMethod, setVpsMethod] = useState<CloudVpsMethod>('docker')

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab)
    }
  }, [open, initialTab])

  const handleReadyToAdd = () => {
    onClose()
    onReadyToAdd?.()
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('serverConnection.guideModalTitle')}
      width={680}
      footer={(
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <Button
            variant="link"
            size="sm"
            data-testid="server-guide-open-full-docs"
            icon={<ExternalLink size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            onClick={() => void openServerDocs('overview', locale)}
          >
            {t('serverConnection.openDocsBtn')}
          </Button>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="base" onClick={onClose}>
              {t('common.close')}
            </Button>
            {onReadyToAdd ? (
              <Button
                variant="primary"
                size="base"
                data-testid="server-guide-ready-to-add-btn"
                onClick={handleReadyToAdd}
              >
                {t('serverConnection.guideReadyToAddBtn')}
              </Button>
            ) : null}
          </div>
        </div>
      )}
    >
      <div className="flex flex-col gap-4" data-testid="server-setup-guide-modal">
        <SegmentedControl<ServerSetupGuideTab>
          as="tablist"
          layout="fill"
          size="sm"
          label={t('serverConnection.guideTabsLabel')}
          value={activeTab}
          onChange={setActiveTab}
          items={[
            {
              value: 'mac-mini',
              label: t('serverConnection.guideTabMacMini'),
              icon: <Laptop size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />,
            },
            {
              value: 'cloud-vps',
              label: t('serverConnection.guideTabCloudVps'),
              icon: <Cloud size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />,
            },
            {
              value: 'secure-network',
              label: t('serverConnection.guideTabSecure'),
              icon: <Lock size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />,
            },
          ]}
        />

        {activeTab === 'mac-mini' ? (
          <div className="space-y-3" data-testid="server-guide-panel-mac-mini">
            <div className="flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] bg-[var(--color-surface-container-low)] px-3 py-2 text-xs text-[var(--color-text-secondary)]">
              <Badge tone="success" size="xs">
                {t('serverConnection.guideMacBadge')}
              </Badge>
              <span>{t('serverConnection.guideMacIntro')}</span>
            </div>

            <StepCard
              step={1}
              title={t('serverConnection.guideMacStep1Title')}
              description={t('serverConnection.guideMacStep1Desc')}
            />
            <StepCard
              step={2}
              title={t('serverConnection.guideMacStep2Title')}
              description={t('serverConnection.guideMacStep2Desc')}
            />
            <StepCard
              step={3}
              title={t('serverConnection.guideMacStep3Title')}
              description={t('serverConnection.guideMacStep3Desc')}
            />

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1">
              <DocsAnchorButton
                docsKey="macMini"
                label={t('serverConnection.guideMacDocsLink')}
                locale={locale}
                testId="server-guide-link-mac-mini"
              />
              <DocsAnchorButton
                docsKey="macMiniUnattended"
                label={t('serverConnection.guideMacUnattendedLink')}
                locale={locale}
                testId="server-guide-link-mac-unattended"
              />
            </div>
          </div>
        ) : null}

        {activeTab === 'cloud-vps' ? (
          <div className="space-y-3" data-testid="server-guide-panel-cloud-vps">
            <div className="flex items-center justify-between gap-2">
              <SegmentedControl<CloudVpsMethod>
                as="tablist"
                size="sm"
                label={t('serverConnection.guideVpsMethodLabel')}
                value={vpsMethod}
                onChange={setVpsMethod}
                items={[
                  {
                    value: 'docker',
                    label: t('serverConnection.guideVpsDockerTab'),
                    icon: <Cloud size={12} strokeWidth={ICON_STROKE} aria-hidden="true" />,
                  },
                  {
                    value: 'script',
                    label: t('serverConnection.guideVpsScriptTab'),
                    icon: <Terminal size={12} strokeWidth={ICON_STROKE} aria-hidden="true" />,
                  },
                ]}
              />
            </div>

            {vpsMethod === 'docker' ? (
              <StepCard
                step={1}
                title={t('serverConnection.guideVpsDockerStep1Title')}
                description={t('serverConnection.guideVpsDockerStep1Desc')}
              >
                <CommandSnippet
                  label={t('serverConnection.guideVpsDockerNormalLabel')}
                  command={DOCKER_START_CMD}
                  copyLabel={t('serverConnection.copyCommandBtn')}
                  copiedLabel={t('serverConnection.copiedCommandBtn')}
                  testId="server-guide-cmd-docker"
                />
                <CommandSnippet
                  label={t('serverConnection.guideVpsDockerTunnelLabel')}
                  command={DOCKER_TUNNEL_START_CMD}
                  copyLabel={t('serverConnection.copyCommandBtn')}
                  copiedLabel={t('serverConnection.copiedCommandBtn')}
                  testId="server-guide-cmd-docker-tunnel"
                />
              </StepCard>
            ) : (
              <StepCard
                step={1}
                title={t('serverConnection.guideVpsScriptStep1Title')}
                description={t('serverConnection.guideVpsScriptStep1Desc')}
              >
                <CommandSnippet
                  label={t('serverConnection.guideVpsScriptCnLabel')}
                  command={SCRIPT_CN_CMD}
                  copyLabel={t('serverConnection.copyCommandBtn')}
                  copiedLabel={t('serverConnection.copiedCommandBtn')}
                  testId="server-guide-cmd-script-cn"
                />
                <CommandSnippet
                  label={t('serverConnection.guideVpsScriptGlobalLabel')}
                  command={SCRIPT_GLOBAL_CMD}
                  copyLabel={t('serverConnection.copyCommandBtn')}
                  copiedLabel={t('serverConnection.copiedCommandBtn')}
                  testId="server-guide-cmd-script-global"
                />
              </StepCard>
            )}

            <div className="flex items-start gap-2.5 rounded-[var(--radius-md)] bg-[var(--color-warning-container)] px-3.5 py-2.5 text-xs leading-[1.55] text-[var(--color-on-warning-container)]">
              <ShieldAlert size={15} strokeWidth={ICON_STROKE} aria-hidden="true" className="mt-0.5 shrink-0" />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="font-semibold">{t('serverConnection.guideVpsStep2Title')}</div>
                <p>{t('serverConnection.guideVpsStep2Desc')}</p>
              </div>
            </div>

            <StepCard
              step={3}
              title={t('serverConnection.guideVpsStep3Title')}
              description={t('serverConnection.guideVpsStep3Desc')}
            >
              <CommandSnippet
                command={vpsMethod === 'docker' ? DOCKER_PAIR_CMD : SCRIPT_PAIR_CMD}
                copyLabel={t('serverConnection.copyCommandBtn')}
                copiedLabel={t('serverConnection.copiedCommandBtn')}
                testId="server-guide-cmd-pair"
              />
            </StepCard>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1">
              <DocsAnchorButton
                docsKey="cloudVpsFirewall"
                label={t('serverConnection.guideVpsFirewallDocsLink')}
                locale={locale}
                testId="server-guide-link-firewall"
              />
              <DocsAnchorButton
                docsKey={vpsMethod === 'docker' ? 'cloudVpsDocker' : 'cloudVpsInstallScript'}
                label={
                  vpsMethod === 'docker'
                    ? t('serverConnection.guideVpsDockerDocsLink')
                    : t('serverConnection.guideVpsScriptDocsLink')
                }
                locale={locale}
                testId="server-guide-link-method-docs"
              />
              <DocsAnchorButton
                docsKey="troubleshooting"
                label={t('serverConnection.guideVpsTroubleshootDocsLink')}
                locale={locale}
                testId="server-guide-link-troubleshooting"
              />
            </div>
          </div>
        ) : null}

        {activeTab === 'secure-network' ? (
          <div className="space-y-3" data-testid="server-guide-panel-secure-network">
            <div className="flex items-start gap-2 rounded-[var(--radius-md)] bg-[var(--color-warning-container)] px-3 py-2.5 text-xs leading-[1.55] text-[var(--color-on-warning-container)]">
              <ShieldAlert size={14} strokeWidth={ICON_STROKE} aria-hidden="true" className="mt-0.5 shrink-0" />
              <span>{t('serverConnection.guideSecureWarn')}</span>
            </div>

            <div className="grid gap-2.5">
              <div className="rounded-[var(--radius-card-inner)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] font-semibold text-[var(--color-text-primary)]">
                      {t('serverConnection.guideSecureCfTitle')}
                    </span>
                    <Badge tone="info" size="xs">
                      {t('serverConnection.guideSecureCfBadge')}
                    </Badge>
                  </div>
                  <DocsAnchorButton
                    docsKey="networkCloudflareTunnel"
                    label={t('serverConnection.guideSecureCfLink')}
                    locale={locale}
                    testId="server-guide-link-cf"
                  />
                </div>
                <p className="mt-1.5 text-xs leading-[1.55] text-[var(--color-text-secondary)]">
                  {t('serverConnection.guideSecureCfDesc')}
                </p>
              </div>

              <div className="rounded-[var(--radius-card-inner)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] font-semibold text-[var(--color-text-primary)]">
                      {t('serverConnection.guideSecureTsTitle')}
                    </span>
                    <Badge tone="success" size="xs">
                      {t('serverConnection.guideSecureTsBadge')}
                    </Badge>
                  </div>
                  <DocsAnchorButton
                    docsKey="networkTailscale"
                    label={t('serverConnection.guideSecureTsLink')}
                    locale={locale}
                    testId="server-guide-link-tailscale"
                  />
                </div>
                <p className="mt-1.5 text-xs leading-[1.55] text-[var(--color-text-secondary)]">
                  {t('serverConnection.guideSecureTsDesc')}
                </p>
              </div>

              <div className="rounded-[var(--radius-card-inner)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] font-semibold text-[var(--color-text-primary)]">
                      {t('serverConnection.guideSecureProxyTitle')}
                    </span>
                    <Badge tone="neutral" size="xs">
                      {t('serverConnection.guideSecureProxyBadge')}
                    </Badge>
                  </div>
                  <DocsAnchorButton
                    docsKey="networkHttpsProxy"
                    label={t('serverConnection.guideSecureProxyLink')}
                    locale={locale}
                    testId="server-guide-link-https-proxy"
                  />
                </div>
                <p className="mt-1.5 text-xs leading-[1.55] text-[var(--color-text-secondary)]">
                  {t('serverConnection.guideSecureProxyDesc')}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1">
              <DocsAnchorButton
                docsKey="troubleshootingWebsocket"
                label={t('serverConnection.guideSecureWsTroubleshootLink')}
                locale={locale}
                testId="server-guide-link-ws-troubleshoot"
              />
            </div>
          </div>
        ) : null}
      </div>
    </Modal>
  )
}
