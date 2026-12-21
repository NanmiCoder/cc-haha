import { Badge } from '@/components/ui/Badge'
import { Input } from '@/components/ui/Input'
import { Switch } from '@/components/ui/Switch'
import { DropdownField } from '@/components/connectors/DropdownField'
import { useTranslation } from '@/i18n'
import type {
  ConnectorConfiguration,
  ConnectorConfigurationValue,
  ConnectorUserConfigField,
} from '@/types/connector'

export type UserConfigFormProps = {
  fields: ConnectorUserConfigField[]
  values: ConnectorConfiguration
  configuredSecretKeys?: string[]
  invalidFields?: Record<string, string>
  disabled?: boolean
  onChange: (key: string, value: ConnectorConfigurationValue) => void
}

export function UserConfigForm({
  fields,
  values,
  configuredSecretKeys = [],
  invalidFields = {},
  disabled = false,
  onChange,
}: UserConfigFormProps) {
  const t = useTranslation()
  const savedSecrets = new Set(configuredSecretKeys)

  return (
    <div className="space-y-3">
      {fields.map((field) => {
        const currentValue = values[field.key]
        const error = invalidFields[field.key]
        const isSecretSaved = Boolean(field.sensitive && savedSecrets.has(field.key))

        if (field.type === 'boolean') {
          const checked = typeof currentValue === 'boolean'
            ? currentValue
            : typeof field.default === 'boolean'
              ? field.default
              : false
          return (
            <div key={field.key} className="space-y-1">
              <Switch
                checked={checked}
                disabled={disabled}
                label={field.title}
                description={field.description}
                onChange={(next) => onChange(field.key, next)}
              />
              {error && (
                <p role="alert" className="text-xs text-[var(--color-error)]">
                  {error}
                </p>
              )}
            </div>
          )
        }

        if (field.type === 'string' && field.options && field.options.length > 0) {
          const selected = typeof currentValue === 'string'
            ? currentValue
            : typeof field.default === 'string'
              ? field.default
              : ''
          const selectOptions = [
            ...(field.required ? [] : [{ value: '', label: t('connectors.selectOption') }]),
            ...field.options.map((option) => ({ value: option, label: option })),
          ]
          return (
            <DropdownField
              key={field.key}
              size="md"
              label={field.title}
              required={field.required}
              value={selected}
              options={selectOptions}
              placeholder={t('connectors.selectOption')}
              disabled={disabled}
              hint={field.description}
              error={error}
              onChange={(next) => onChange(field.key, next)}
            />
          )
        }

        if (field.type === 'number') {
          const numericString = typeof currentValue === 'number'
            ? String(currentValue)
            : typeof currentValue === 'string'
              ? currentValue
              : typeof field.default === 'number'
                ? String(field.default)
                : ''
          return (
            <Input
              key={field.key}
              size="md"
              type="number"
              tabularNums
              label={field.title}
              required={field.required}
              disabled={disabled}
              placeholder={field.placeholder}
              value={numericString}
              hint={field.description}
              error={error}
              onChange={(event) => {
                const raw = event.target.value
                if (raw.trim() === '') {
                  onChange(field.key, '')
                  return
                }
                const parsed = Number(raw)
                onChange(field.key, Number.isFinite(parsed) ? parsed : raw)
              }}
            />
          )
        }

        const stringValue = typeof currentValue === 'string'
          ? currentValue
          : typeof currentValue === 'number'
            ? String(currentValue)
            : !field.sensitive && typeof field.default === 'string'
              ? field.default
              : ''

        const hint = isSecretSaved
          ? (
              <span className="flex flex-wrap items-center gap-1.5">
                <Badge tone="success" size="xs" pill={false}>{t('connectors.secretConfigured')}</Badge>
                <span>{field.description ? `${field.description} · ${t('connectors.secretConfiguredHint')}` : t('connectors.secretConfiguredHint')}</span>
              </span>
            )
          : field.description

        return (
          <Input
            key={field.key}
            size="md"
            label={field.title}
            type={field.sensitive ? 'password' : 'text'}
            autoComplete="off"
            spellCheck={false}
            required={field.required && !isSecretSaved}
            disabled={disabled}
            mono={field.type === 'directory' || field.type === 'file'}
            placeholder={field.placeholder}
            value={stringValue}
            hint={hint}
            error={error}
            onChange={(event) => onChange(field.key, event.target.value)}
          />
        )
      })}
    </div>
  )
}
