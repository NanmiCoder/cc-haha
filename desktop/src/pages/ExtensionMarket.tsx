import { useEffect, useState } from 'react'
import { ArrowLeft, PackageCheck, Plus, Store } from 'lucide-react'
import { useTranslation } from '@/i18n'
import { useUIStore } from '@/stores/uiStore'
import { useSkillStore } from '@/stores/skillStore'
import { useSessionStore } from '@/stores/sessionStore'
import { marketOwnerOf, useMarketStore } from '@/stores/marketStore'
import { cx } from '@/lib/cx'
import { Button } from '@/components/ui/Button'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { EXTENSION_PAGE_COLUMN } from '@/components/market/pageLayout'
import { HubSkillsSection } from '@/components/market/HubSkillsSection'
import { CustomConnectorModal } from '@/components/connectors/CustomConnectorModal'
import { MarketplaceManagerModal } from '@/components/connectors/MarketplaceManagerModal'
import { Connectors } from '@/pages/Connectors'
import { Market } from '@/pages/Market'
import { InstalledSkills } from '@/pages/InstalledSkills'
import type { SkillMeta } from '@/types/skill'
import type { NormalizedSkill } from '@/types/market'

type ExtensionSection = 'all' | 'connectors' | 'plugins' | 'skills'

export function ExtensionMarket() {
  const t = useTranslation()
  const [section, setSection] = useState<ExtensionSection>('all')
  const [managing, setManaging] = useState(false)
  const [focusConnectorId, setFocusConnectorId] = useState<string>()
  const [focusSkill, setFocusSkill] = useState<{ source: string; name: string }>()
  const [allQuery, setAllQuery] = useState('')
  const [customModalOpen, setCustomModalOpen] = useState(false)
  const [marketplacesModalOpen, setMarketplacesModalOpen] = useState(false)
  const pendingTarget = useUIStore((state) => state.pendingMarketTarget)
  const selectedSkill = useSkillStore((state) => state.selectedSkill)
  const selectedSkillContext = useSkillStore((state) => state.selectedSkillContext)
  const isSkillDetailLoading = useSkillStore((state) => state.isDetailLoading)
  const currentWorkDir = useSessionStore((state) =>
    state.sessions.find((session) => session.id === state.activeSessionId)?.workDir || '',
  )
  const showingSkillDetail = selectedSkillContext === currentWorkDir && Boolean(selectedSkill || isSkillDetailLoading)

  // The composer's + menu and Settings links open the hub at a section, or
  // straight at one connector's detail. Consumed once, so reopening starts fresh.
  useEffect(() => {
    if (!pendingTarget) return
    setSection(pendingTarget.section)
    setManaging(false)
    setAllQuery('')
    setFocusConnectorId(pendingTarget.connectorId)
    useUIStore.getState().setPendingMarketTarget(null)
  }, [pendingTarget])

  useEffect(() => {
    if (section !== 'all') setAllQuery('')
  }, [section])

  const handleOpenInstalledSkillFromAll = (skill: SkillMeta) => {
    setFocusSkill({ source: skill.source, name: skill.name })
    setSection('skills')
    setManaging(true)
  }

  const handleOpenMarketSkillFromAll = (skill: NormalizedSkill) => {
    setSection('skills')
    setManaging(false)
    void useMarketStore.getState().openDetail(skill.id, marketOwnerOf(skill))
  }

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
                onClick={() => {
                  setManaging((value) => !value)
                  setAllQuery('')
                }}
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
              onChange={(next) => {
                setSection(next)
                if (next !== 'all') setAllQuery('')
              }}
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
        {managing ? (
          section === 'skills' ? (
            <InstalledSkills
              focusSkill={focusSkill}
              onFocusSkillHandled={() => setFocusSkill(undefined)}
            />
          ) : section === 'all' ? (
            <div
              className={
                showingSkillDetail
                  ? 'flex min-h-0 flex-1 flex-col bg-[var(--color-surface)]'
                  : 'scrollbar-autohide min-h-0 flex-1 overflow-y-auto bg-[var(--color-surface)]'
              }
            >
              {!showingSkillDetail && (
                <Connectors
                  key="installed-all"
                  management
                  scopeFilter="all"
                  scrollContainer={false}
                  onQueryChange={setAllQuery}
                  focusConnectorId={focusConnectorId}
                  onFocusHandled={() => setFocusConnectorId(undefined)}
                  onOpenMarketplaces={() => setMarketplacesModalOpen(true)}
                />
              )}
              <div
                className={
                  showingSkillDetail
                    ? 'flex min-h-0 flex-1 flex-col'
                    : cx(EXTENSION_PAGE_COLUMN, 'border-t border-[var(--color-border)] pb-10 pt-6')
                }
              >
                {!showingSkillDetail && (
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-[15px] font-semibold text-[var(--color-text-primary)]">
                      {t('extensions.allInstalledSkills')}
                    </h2>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setSection('skills')
                        setManaging(false)
                        setAllQuery('')
                      }}
                    >
                      {t('extensions.browseAllSkills')}
                    </Button>
                  </div>
                )}
                <InstalledSkills
                  embedded={!showingSkillDetail}
                  externalQuery={allQuery}
                  focusSkill={focusSkill}
                  onFocusSkillHandled={() => setFocusSkill(undefined)}
                />
              </div>
            </div>
          ) : (
            <Connectors
              key={`installed-${section}`}
              management
              scopeFilter={section}
              focusConnectorId={focusConnectorId}
              onFocusHandled={() => setFocusConnectorId(undefined)}
              onOpenMarketplaces={() => setMarketplacesModalOpen(true)}
            />
          )
        ) : section === 'skills' ? (
          <Market onOpenInstalled={() => setManaging(true)} />
        ) : section === 'all' ? (
          <div className="scrollbar-autohide min-h-0 flex-1 overflow-y-auto bg-[var(--color-surface)]">
            <Connectors
              key="catalog-all"
              mode="plugins"
              scopeFilter="all"
              scrollContainer={false}
              onQueryChange={setAllQuery}
              focusConnectorId={focusConnectorId}
              onFocusHandled={() => setFocusConnectorId(undefined)}
              onOpenMarketplaces={() => setMarketplacesModalOpen(true)}
            />
            <HubSkillsSection
              query={allQuery}
              onBrowseSkills={() => {
                setSection('skills')
                setManaging(false)
              }}
              onManageSkills={() => {
                setSection('skills')
                setManaging(true)
              }}
              onOpenInstalledSkill={handleOpenInstalledSkillFromAll}
              onOpenMarketSkill={handleOpenMarketSkillFromAll}
            />
          </div>
        ) : (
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
          if (section === 'skills' || section === 'plugins') setSection('all')
          setFocusConnectorId(saved.id)
        }}
        onImported={(imported) => {
          setCustomModalOpen(false)
          if (section === 'skills' || section === 'plugins') setSection('all')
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
