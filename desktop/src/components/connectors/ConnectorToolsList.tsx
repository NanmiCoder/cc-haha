import { useMemo, useState } from 'react'
import { RefreshCw, Wrench } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { SearchField } from '@/components/ui/SearchField'
import { Switch } from '@/components/ui/Switch'
import { useTranslation } from '@/i18n'
import type { ConnectorToolInfo } from '@/types/connector'

export type ConnectorToolsListProps = {
  tools: ConnectorToolInfo[]
  disabled?: boolean
  saving?: boolean
  onToggle: (toolName: string, enabled: boolean) => void
  onRefresh?: () => void
  refreshing?: boolean
}

export function ConnectorToolsList({
  tools,
  disabled = false,
  saving = false,
  onToggle,
  onRefresh,
  refreshing = false,
}: ConnectorToolsListProps) {
  const t = useTranslation()
  const [query, setQuery] = useState('')

  const enabledCount = useMemo(() => tools.filter((tool) => tool.enabled).length, [tools])
  const filteredTools = useMemo(() => {
    const trimmed = query.trim().toLowerCase()
    if (!trimmed) return tools
    return tools.filter((tool) =>
      `${tool.name} ${tool.description ?? ''}`.toLowerCase().includes(trimmed),
    )
  }, [tools, query])

  if (tools.length === 0) {
    return (
      <EmptyState
        variant="plain"
        size="sm"
        icon={<Wrench size={18} strokeWidth={1.75} aria-hidden="true" />}
        title={t('connectors.tools.empty')}
        description={t('connectors.tools.emptyHint')}
        action={onRefresh ? {
          label: t('connectors.tools.refresh'),
          variant: 'secondary',
          onClick: onRefresh,
        } : undefined}
      />
    )
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-[var(--color-text-secondary)]">
          {t('connectors.tools.summary', { enabled: enabledCount, total: tools.length })}
        </p>
        {onRefresh && (
          <Button
            size="xs"
            variant="ghost"
            loading={refreshing}
            icon={<RefreshCw size={12} strokeWidth={1.75} aria-hidden="true" />}
            onClick={onRefresh}
          >
            {t('connectors.tools.refresh')}
          </Button>
        )}
      </div>

      {tools.length > 6 && (
        <SearchField
          size="sm"
          value={query}
          onChange={setQuery}
          label={t('connectors.tools.search')}
          placeholder={t('connectors.tools.search')}
          clearLabel={t('connectors.clear')}
        />
      )}

      <div className="divide-y divide-[var(--color-border)] overflow-hidden rounded-[var(--radius-card-inner)] border border-[var(--color-border)] bg-[var(--color-surface)]">
        {filteredTools.map((tool) => (
          <div key={tool.name} className="flex items-start justify-between gap-3 px-3 py-2.5">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="break-all font-mono text-xs text-[var(--color-text-primary)]">
                  {tool.name}
                </span>
                {tool.readOnly && (
                  <Badge tone="info" size="xs" pill={false}>
                    {t('connectors.tools.readOnly')}
                  </Badge>
                )}
                {tool.destructive && (
                  <Badge tone="danger" size="xs" pill={false}>
                    {t('connectors.tools.destructive')}
                  </Badge>
                )}
                {tool.openWorld && (
                  <Badge tone="warning" size="xs" pill={false}>
                    {t('connectors.tools.openWorld')}
                  </Badge>
                )}
              </div>
              {tool.description && (
                <p className="mt-1 break-words text-xs leading-5 text-[var(--color-text-secondary)]">
                  {tool.description}
                </p>
              )}
            </div>
            <div className="shrink-0 pt-0.5">
              <Switch
                size="sm"
                label={tool.name}
                labelHidden
                checked={tool.enabled}
                disabled={disabled || saving}
                onChange={(checked) => onToggle(tool.name, checked)}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
