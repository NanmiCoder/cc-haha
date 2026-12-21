import { useId, type ReactNode } from 'react'
import { Button } from '@/components/ui/Button'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import {
  SettingsBlock,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
} from '@/components/settings/SettingsSection'
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer'
import { useTranslation } from '@/i18n'
import { getChatAppearanceStyle, type ChatAppearance } from '@/lib/chatAppearance'
import {
  type ActivityDisplayMode,
  useActivityDisplayModeStore,
} from '@/stores/activityDisplayModeStore'
import { useChatAppearanceStore } from '@/stores/chatAppearanceStore'
import {
  type SelectionMenuPlacement,
  useSelectionMenuPlacementStore,
} from '@/stores/selectionMenuPlacementStore'

export function ChatAppearanceSettings({ titleBadge }: { titleBadge?: ReactNode } = {}) {
  const t = useTranslation()
  const { appearance, setAppearance, resetAppearance } = useChatAppearanceStore()
  const { placement, setPlacement } = useSelectionMenuPlacementStore()
  const { mode: activityDisplayMode, setMode: setActivityDisplayMode } = useActivityDisplayModeStore()
  const sizeId = useId()
  const previewId = useId()

  return (
    <SettingsSection
      title={titleBadge ? <span className="inline-flex flex-wrap items-center gap-1.5"><span>{t('settings.chatAppearance.title')}</span>{titleBadge}</span> : t('settings.chatAppearance.title')}
      description={t('settings.chatAppearance.description')}
      action={(
        <Button size="sm" variant="ghost" onClick={resetAppearance}>
          {t('settings.chatAppearance.reset')}
        </Button>
      )}
    >
      <SettingsGroup>
        <SettingsRow title={t('settings.chatAppearance.font')}>
          <SegmentedControl<ChatAppearance['font']>
            label={t('settings.chatAppearance.font')}
            size="sm"
            value={appearance.font}
            onChange={(font) => setAppearance({ font })}
            items={[
              { value: 'system', label: t('settings.chatAppearance.fontSystem') },
              { value: 'sans', label: t('settings.chatAppearance.fontSans') },
              { value: 'serif', label: t('settings.chatAppearance.fontSerif') },
              { value: 'mono', label: t('settings.chatAppearance.fontMono') },
            ]}
          />
        </SettingsRow>
        <SettingsRow title={t('settings.chatAppearance.fontSize')} htmlFor={sizeId} description={t('settings.chatAppearance.hint')}>
          <div className="flex items-center gap-2.5">
            <input
              id={sizeId}
              type="range"
              min={12}
              max={24}
              step={1}
              value={appearance.fontSize}
              aria-valuetext={`${appearance.fontSize}px`}
              onChange={(event) => setAppearance({ fontSize: Number(event.currentTarget.value) })}
              className="w-[150px] cursor-pointer rounded-[var(--radius-sm)] accent-[var(--color-brand)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--color-border-focus)]"
            />
            <output htmlFor={sizeId} className="w-[38px] font-mono text-xs tabular-nums text-[var(--color-text-secondary)]">
              {appearance.fontSize}px
            </output>
          </div>
        </SettingsRow>
        <SettingsRow title={t('settings.chatAppearance.width')}>
          <SegmentedControl<ChatAppearance['width']>
            label={t('settings.chatAppearance.width')}
            size="sm"
            value={appearance.width}
            onChange={(width) => setAppearance({ width })}
            items={[
              { value: 'standard', label: t('settings.chatAppearance.widthStandard') },
              { value: 'wide', label: t('settings.chatAppearance.widthWide') },
              { value: 'full', label: t('settings.chatAppearance.widthFull') },
            ]}
          />
        </SettingsRow>
        <SettingsRow
          title={t('settings.chatAppearance.selectionMenuPlacement')}
          description={t('settings.chatAppearance.selectionMenuPlacementHint')}
        >
          <SegmentedControl<SelectionMenuPlacement>
            label={t('settings.chatAppearance.selectionMenuPlacement')}
            size="sm"
            value={placement}
            onChange={setPlacement}
            items={[
              { value: 'auto', label: t('settings.chatAppearance.selectionMenuPlacementAuto') },
              { value: 'above', label: t('settings.chatAppearance.selectionMenuPlacementAbove') },
            ]}
          />
        </SettingsRow>
        <SettingsRow
          title={t('settings.chatAppearance.activityDisplayMode')}
          description={t('settings.chatAppearance.activityDisplayModeHint')}
        >
          <SegmentedControl<ActivityDisplayMode>
            label={t('settings.chatAppearance.activityDisplayMode')}
            size="sm"
            value={activityDisplayMode}
            onChange={setActivityDisplayMode}
            items={[
              { value: 'compact', label: t('settings.chatAppearance.activityDisplayModeCompact') },
              { value: 'detailed', label: t('settings.chatAppearance.activityDisplayModeDetailed') },
            ]}
          />
        </SettingsRow>
        <SettingsBlock>
          <p id={previewId} className="mb-2 text-xs font-medium text-[var(--color-text-tertiary)]">{t('settings.chatAppearance.preview')}</p>
          <div
            role="region"
            aria-labelledby={previewId}
            className="min-w-0 overflow-hidden rounded-[var(--radius-md)] bg-[var(--color-surface-container)] px-4 py-3"
            style={getChatAppearanceStyle(appearance)}
          >
            <MarkdownRenderer className="chat-reading-markdown" content={t('settings.chatAppearance.previewMarkdown')} />
          </div>
        </SettingsBlock>
      </SettingsGroup>
    </SettingsSection>
  )
}
