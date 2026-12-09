import { useEffect, useMemo, useRef } from 'react'
import { Box, ChevronRight } from 'lucide-react'
import { useTranslation } from '@/i18n'
import { cx } from '@/lib/cx'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { Skeleton } from '@/components/ui/Skeleton'
import { EXTENSION_CARD_GRID, EXTENSION_PAGE_COLUMN } from '@/components/market/pageLayout'
import { useSkillStore } from '@/stores/skillStore'
import { useMarketStore } from '@/stores/marketStore'
import { useSessionStore } from '@/stores/sessionStore'
import type { SkillMeta } from '@/types/skill'
import type { NormalizedSkill } from '@/types/market'

const MAX_PREVIEW_CARDS = 6

export type HubSkillsSectionProps = {
  query: string
  onBrowseSkills: () => void
  onManageSkills: () => void
  onOpenInstalledSkill: (skill: SkillMeta) => void
  onOpenMarketSkill: (skill: NormalizedSkill) => void
}

export function HubSkillsSection({
  query,
  onBrowseSkills,
  onManageSkills,
  onOpenInstalledSkill,
  onOpenMarketSkill,
}: HubSkillsSectionProps) {
  const t = useTranslation()
  const skills = useSkillStore((s) => s.skills)
  const skillsContext = useSkillStore((s) => s.skillsContext)
  const skillsLoading = useSkillStore((s) => s.isLoading)
  const skillsError = useSkillStore((s) => s.error)
  const fetchSkills = useSkillStore((s) => s.fetchSkills)

  const marketItems = useMarketStore((s) => s.items)
  const marketLoading = useMarketStore((s) => s.isLoading)
  const marketError = useMarketStore((s) => s.error)
  const fetchList = useMarketStore((s) => s.fetchList)

  const currentWorkDir = useSessionStore((s) =>
    s.sessions.find((session) => session.id === s.activeSessionId)?.workDir || undefined,
  )

  const lastRequestedContextRef = useRef<string | null>(null)

  useEffect(() => {
    const expectedContext = currentWorkDir ?? ''
    if (skillsContext === expectedContext) {
      lastRequestedContextRef.current = expectedContext
      return
    }
    if (skillsLoading || lastRequestedContextRef.current === expectedContext) return
    lastRequestedContextRef.current = expectedContext
    void fetchSkills(currentWorkDir)
  }, [currentWorkDir, skillsContext, skillsLoading, fetchSkills])

  useEffect(() => {
    if (marketItems.length === 0 && !marketLoading && !marketError) {
      void fetchList({ reset: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const normalizedQuery = query.trim().toLocaleLowerCase()

  const allMatchingInstalled = useMemo(() => (
    normalizedQuery
      ? skills.filter((skill) =>
        [skill.name, skill.displayName, skill.description, skill.source, skill.pluginName]
          .some((field) => field?.toLocaleLowerCase().includes(normalizedQuery)),
      )
      : skills
  ), [skills, normalizedQuery])

  const allMatchingMarket = useMemo(() => {
    const installedNames = new Set(skills.map((skill) => skill.name.toLocaleLowerCase()))
    return marketItems.filter((item) => {
      if (installedNames.has(item.slug.toLocaleLowerCase()) || installedNames.has(item.name.toLocaleLowerCase())) {
        return false
      }
      if (!normalizedQuery) return true
      return [item.name, item.slug, item.summary, item.author.handle, ...(item.tags ?? [])]
        .some((field) => field?.toLocaleLowerCase().includes(normalizedQuery))
    })
  }, [marketItems, skills, normalizedQuery])

  const matchingInstalled = useMemo(
    () => allMatchingInstalled.slice(0, MAX_PREVIEW_CARDS),
    [allMatchingInstalled],
  )
  const matchingMarket = useMemo(
    () => allMatchingMarket.slice(0, Math.max(0, MAX_PREVIEW_CARDS - matchingInstalled.length)),
    [allMatchingMarket, matchingInstalled.length],
  )

  const hasCards = matchingInstalled.length > 0 || matchingMarket.length > 0
  const isLoading = (skillsLoading || marketLoading) && !hasCards
  const loadError = !hasCards && !isLoading ? (skillsError || marketError) : null
  const badgeCount = normalizedQuery
    ? allMatchingInstalled.length + allMatchingMarket.length
    : skills.length

  const handleRetry = () => {
    lastRequestedContextRef.current = currentWorkDir ?? ''
    void fetchSkills(currentWorkDir)
    void fetchList({ reset: true })
  }

  return (
    <section
      aria-labelledby="hub-all-skills-heading"
      data-testid="hub-all-skills-section"
      className={cx(EXTENSION_PAGE_COLUMN, 'border-t border-[var(--color-border)] pb-10 pt-6')}
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2
              id="hub-all-skills-heading"
              className="text-[15px] font-semibold text-[var(--color-text-primary)]"
            >
              {t('extensions.allSkillsSection')}
            </h2>
            {badgeCount > 0 && (
              <Badge size="xs" pill={false} mono>
                {badgeCount}
              </Badge>
            )}
          </div>
          <p className="mt-0.5 text-xs text-[var(--color-text-tertiary)]">
            {t('extensions.allSkillsSectionHint')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={onManageSkills}>
            {t('extensions.manageSkills')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<ChevronRight size={14} strokeWidth={1.75} aria-hidden="true" />}
            iconPosition="end"
            onClick={onBrowseSkills}
          >
            {t('extensions.browseAllSkills')}
          </Button>
        </div>
      </div>

      {isLoading ? (
        <div role="status" aria-label={t('market.loading')} className={EXTENSION_CARD_GRID}>
          {Array.from({ length: 3 }, (_, index) => (
            <div key={index} className="v6c-glass-card flex min-h-[104px] items-start gap-3 rounded-[var(--radius-lg)] border border-[var(--color-border)] p-4">
              <Skeleton shape="block" width="40px" height="40px" />
              <div className="flex-1 space-y-2 pt-1">
                <Skeleton width="45%" />
                <Skeleton />
                <Skeleton width="70%" />
              </div>
            </div>
          ))}
        </div>
      ) : loadError ? (
        <ErrorState
          size="sm"
          title={t('market.error.list')}
          detail={loadError}
          onRetry={handleRetry}
          retryLabel={t('market.retry')}
        />
      ) : hasCards ? (
        <div className={EXTENSION_CARD_GRID}>
          {matchingInstalled.map((skill) => (
            <article
              key={`installed:${skill.source}:${skill.name}`}
              className="v6c-glass-card flex min-h-[104px] items-start gap-3 rounded-[var(--radius-lg)] border border-[var(--color-border)] p-4 transition-colors duration-150 hover:border-[var(--color-outline)]"
            >
              <button
                type="button"
                onClick={() => onOpenInstalledSkill(skill)}
                className="flex min-w-0 flex-1 items-start gap-3 rounded-[var(--radius-control)] text-left outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
              >
                <span
                  aria-hidden="true"
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-surface-container)] text-[var(--color-text-secondary)]"
                >
                  <Box size={18} strokeWidth={1.75} aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-semibold text-[var(--color-text-primary)]">
                      {skill.displayName || skill.name}
                    </span>
                    <Badge variant="outline" size="xs" pill={false}>
                      {t(`settings.skills.source.${skill.source}`)}
                    </Badge>
                  </span>
                  <span className="mt-1 block line-clamp-2 text-xs leading-[18px] text-[var(--color-text-secondary)]">
                    {skill.description}
                  </span>
                  <Badge tone="success" size="xs" pill={false} className="mt-2">
                    {t('market.install.state.installed')}
                  </Badge>
                </span>
              </button>
            </article>
          ))}

          {matchingMarket.map((skill) => (
            <article
              key={`market:${skill.id}`}
              className="v6c-glass-card flex min-h-[104px] items-start gap-3 rounded-[var(--radius-lg)] border border-[var(--color-border)] p-4 transition-colors duration-150 hover:border-[var(--color-outline)]"
            >
              <button
                type="button"
                onClick={() => onOpenMarketSkill(skill)}
                className="flex min-w-0 flex-1 items-start gap-3 rounded-[var(--radius-control)] text-left outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
              >
                <span
                  aria-hidden="true"
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-surface-container)] text-[var(--color-text-secondary)]"
                >
                  <Box size={18} strokeWidth={1.75} aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-semibold text-[var(--color-text-primary)]">
                      {skill.name}
                    </span>
                    <Badge variant="outline" size="xs" pill={false}>
                      {t('extensions.skills')}
                    </Badge>
                  </span>
                  <span className="mt-1 block line-clamp-2 text-xs leading-[18px] text-[var(--color-text-secondary)]">
                    {skill.summary}
                  </span>
                </span>
              </button>
            </article>
          ))}
        </div>
      ) : (
        <EmptyState
          variant="plain"
          size="sm"
          icon={<Box size={18} strokeWidth={1.75} aria-hidden="true" />}
          title={normalizedQuery ? t('settings.skills.noSearchResults') : t('extensions.allSkillsSection')}
          description={normalizedQuery ? t('settings.skills.noSearchResultsHint') : t('extensions.installedSkillsEmpty')}
          action={{ label: t('extensions.browseAllSkills'), variant: 'secondary', onClick: onBrowseSkills }}
        />
      )}
    </section>
  )
}
