import { useEffect, useState } from 'react'
import { ArrowLeft, PackageCheck, Plus, Store } from 'lucide-react'
import { useTranslation } from '@/i18n'
import { useUIStore } from '@/stores/uiStore'
import { cx } from '@/lib/cx'
import { Button } from '@/components/ui/Button'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { EXTENSION_PAGE_COLUMN } from '@/components/market/pageLayout'
import { CustomConnectorModal } from '@/components/connectors/CustomConnectorModal'
import { MarketplaceManagerModal } from '@/components/connectors/MarketplaceManagerModal'
import { Connectors } from '@/pages/Connectors'
import { Market } from '@/pages/Market'
import { InstalledSkills } from '@/pages/InstalledSkills'

type ExtensionSection = 'all' | 'connectors' | 'plugins' | 'skills'

export function ExtensionMarket() {
  const t = useTranslation()
  const [section, setSection] = useState<ExtensionSection>('all')
  const [managing, setManaging] = useState(false)
  const [focusConnectorId, setFocusConnectorId] = useState<string>()
  const [customModalOpen, setCustomModalOpen] = useState(false)
  const [marketplacesModalOpen, setMarketplacesModalOpen] = useState(false)
  const pendingTarget = useUIStore((state) => state.pendingMarketTarget)

  // The composer's + menu opens the market at a section, or straight at one
  // connector's detail. Consumed once, so reopening the tab later starts fresh.
  useEffect(() => {
    if (!pendingTarget) return
    setSection(pendingTarget.section === 'skills' ? 'skills' : 'all')
    setManaging(false)
    setFocusConnectorId(pendingTarget.connectorId)
    useUIStore.getState().setPendingMarketTarget(null)
  }, [pendingTarget])

  const myLabel = t(section === 'skills' ? 'extensions.mySkills' : 'extensions.myInstalled')
  const description = section === 'skills'
    ? t(managing ? 'settings.skills.description' : 'market.subtitle')
    : section === 'connectors'
      ? t('extensions.connectorsSubtitle')
      : section === 'plugins'
        ? t('extensions.pluginsSubtitle')
        : t('extensions.allSubtitle')

  return (
    <section className="flex h-full min-h-0 flex-col bg-[var(--color-surface)]">
      {/* The only page head on this surface: the market and the installed lists
          below render straight into the column, without a title of their own. */}
      <header className="shrink-0 border-b border-[var(--color-border)]">
        <div className={cx(EXTENSION_PAGE_COLUMN, 'pb-4 pt-6')}>
          <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
            <div className="min-w-0 flex-1">
              <h1 className="text-[22px] font-semibold leading-[30px] text-[var(--color-text-primary)]">
                {managing ? myLabel : t('sidebar.extensions')}
              </h1>
              <p className="mt-1 text-[13px] leading-5 text-[var(--color-text-tertiary)]">{description}</p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <Button
                size="base"
                variant="secondary"
                icon={managing
                  ? <ArrowLeft size={14} strokeWidth={1.75} aria-hidden="true" />
                  : <PackageCheck size={14} strokeWidth={1.75} aria-hidden="true" />}
                onClick={() => setManaging((value) => !value)}
              >
                {managing ? t('extensions.browse') : myLabel}
              </Button>
              <Button
                size="base"
                variant="secondary"
                icon={<Store size={14} strokeWidth={1.75} aria-hidden="true" />}
                onClick={() => setMarketplacesModalOpen(true)}
              >
                {t('extensions.marketplaces')}
              </Button>
              <Button
                size="base"
                variant="primary"
                icon={<Plus size={14} strokeWidth={1.75} aria-hidden="true" />}
                onClick={() => setCustomModalOpen(true)}
              >
                {t('extensions.addCustom')}
              </Button>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
            <SegmentedControl<ExtensionSection>
              label={t('extensions.sections')}
              value={section}
              onChange={setSection}
              items={[
                { value: 'all', label: t('extensions.all') },
                { value: 'connectors', label: t('extensions.connectors') },
                { value: 'plugins', label: t('extensions.plugins') },
                { value: 'skills', label: t('extensions.skills') },
              ]}
            />
          </div>
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col">
        {/* Curated skill packages are not offered for now. Their catalog, lock
            file and installer stay in src/services/connectors, so restoring the
            previous featured row is a change to the skills branch below. */}
        {managing
          ? section === 'skills'
            ? <InstalledSkills />
            : <Connectors key={`installed-${section}`} management scopeFilter={section} onOpenMarketplaces={() => setMarketplacesModalOpen(true)} />
          : section === 'skills'
            ? <Market />
            : (
              <Connectors
                key={`catalog-${section}`}
                mode="plugins"
                scopeFilter={section}
                focusConnectorId={focusConnectorId}
                onFocusHandled={() => setFocusConnectorId(undefined)}
                onOpenMarketplaces={() => setMarketplacesModalOpen(true)}
              />
            )}
      </div>

      <CustomConnectorModal
        open={customModalOpen}
        onClose={() => setCustomModalOpen(false)}
        onSaved={(saved) => {
          setCustomModalOpen(false)
          if (section === 'skills') setSection('all')
          setFocusConnectorId(saved.id)
        }}
        onImported={(imported) => {
          setCustomModalOpen(false)
          if (section === 'skills') setSection('all')
          if (imported.length === 1 && imported[0]) setFocusConnectorId(imported[0].id)
        }}
      />

      <MarketplaceManagerModal
        open={marketplacesModalOpen}
        onClose={() => setMarketplacesModalOpen(false)}
      />
    </section>
  )
}
