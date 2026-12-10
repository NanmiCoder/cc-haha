import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, FileUp, KeyRound, Plus, Trash2 } from 'lucide-react'
import { connectorsApi } from '@/api/connectors'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Checkbox } from '@/components/ui/Checkbox'
import { ErrorState } from '@/components/ui/ErrorState'
import { IconButton } from '@/components/ui/IconButton'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { TextArea } from '@/components/ui/TextArea'
import { DropdownField, type DropdownFieldOption } from '@/components/connectors/DropdownField'
import { useTranslation, type TranslationKey } from '@/i18n'
import { useConnectorStore } from '@/stores/connectorStore'
import { useUIStore } from '@/stores/uiStore'
import type {
  ConnectorCategory,
  ConnectorDto,
  ConnectorImportFormat,
  ConnectorImportPreviewResult,
  ConnectorUserConfigField,
  CustomConnectorAuth,
  CustomConnectorInput,
  HttpApiEndpointSpec,
  McpTransportKind,
} from '@/types/connector'

const CATEGORIES: ConnectorCategory[] = [
  'office',
  'development',
  'search',
  'maps',
  'data',
  'design',
  'productivity',
  'finance',
  'legal',
]

const HTTP_METHODS: HttpApiEndpointSpec['method'][] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']
const FIELD_TYPES: ConnectorUserConfigField['type'][] = ['string', 'number', 'boolean', 'directory', 'file']

type ModalTab = 'mcp' | 'http-api' | 'import'
type AuthOption = 'none' | 'api-key' | 'headers' | 'oauth'

type KeyValueRow = { id: string; key: string; value: string }
type StringRow = { id: string; value: string }
type UserConfigRow = {
  id: string
  key: string
  title: string
  type: ConnectorUserConfigField['type']
  options: string
  sensitive: boolean
  required: boolean
  description?: string
  default?: string | number | boolean
  placeholder?: string
}
type QueryParamRow = {
  id: string
  name: string
  description: string
  required: boolean
}
type EndpointRow = {
  id: string
  name: string
  method: HttpApiEndpointSpec['method']
  path: string
  description: string
  queryParams: QueryParamRow[]
  bodySchema?: HttpApiEndpointSpec['bodySchema']
}

let nextRowId = 1
function makeRowId(): string {
  nextRowId += 1
  return `row-${nextRowId}`
}

function makeKvRow(key = '', value = ''): KeyValueRow {
  return { id: makeRowId(), key, value }
}

function makeStringRow(value = ''): StringRow {
  return { id: makeRowId(), value }
}

function makeConfigFieldRow(field?: ConnectorUserConfigField): UserConfigRow {
  return {
    id: makeRowId(),
    key: field?.key ?? '',
    title: field?.title ?? '',
    type: field?.type ?? 'string',
    options: field?.options?.join(', ') ?? '',
    sensitive: Boolean(field?.sensitive),
    required: field?.required ?? true,
    ...(field?.description !== undefined ? { description: field.description } : {}),
    ...(field?.default !== undefined ? { default: field.default } : {}),
    ...(field?.placeholder !== undefined ? { placeholder: field.placeholder } : {}),
  }
}

function makeQueryParamRow(param?: { name: string; description?: string; required?: boolean }): QueryParamRow {
  return {
    id: makeRowId(),
    name: param?.name ?? '',
    description: param?.description ?? '',
    required: Boolean(param?.required),
  }
}

function makeEndpointRow(endpoint?: HttpApiEndpointSpec): EndpointRow {
  return {
    id: makeRowId(),
    name: endpoint?.name ?? '',
    method: endpoint?.method ?? 'GET',
    path: endpoint?.path ?? '',
    description: endpoint?.description ?? '',
    queryParams: (endpoint?.queryParams ?? []).map(makeQueryParamRow),
    ...(endpoint?.bodySchema !== undefined ? { bodySchema: endpoint.bodySchema } : {}),
  }
}

function isPlainHttpUrl(url: string): boolean {
  return /^http:\/\//i.test(url.trim())
}

function recordFromRows(rows: KeyValueRow[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const row of rows) {
    const k = row.key.trim()
    if (k) out[k] = row.value
  }
  return out
}

function fieldsFromRows(rows: UserConfigRow[]): ConnectorUserConfigField[] {
  const fields: ConnectorUserConfigField[] = []
  for (const row of rows) {
    const key = row.key.trim()
    const title = row.title.trim() || key
    if (!key) continue
    const options = row.type === 'string'
      ? row.options.split(',').map((item) => item.trim()).filter(Boolean)
      : []
    fields.push({
      key,
      title,
      type: row.type,
      sensitive: row.sensitive,
      required: row.required,
      ...(options.length > 0 ? { options } : {}),
      ...(row.description !== undefined ? { description: row.description } : {}),
      ...(row.default !== undefined ? { default: row.default } : {}),
      ...(row.placeholder !== undefined ? { placeholder: row.placeholder } : {}),
    })
  }
  return fields
}

export type CustomConnectorModalProps = {
  open: boolean
  editingConnector?: ConnectorDto | null
  initialTab?: ModalTab
  onClose: () => void
  onSaved?: (connector: ConnectorDto) => void
  onImported?: (connectors: ConnectorDto[]) => void
}

export function CustomConnectorModal({
  open,
  editingConnector = null,
  initialTab = 'mcp',
  onClose,
  onSaved,
  onImported,
}: CustomConnectorModalProps) {
  const t = useTranslation()
  const addToast = useUIStore((s) => s.addToast)
  const createCustom = useConnectorStore((s) => s.createCustom)
  const updateCustom = useConnectorStore((s) => s.updateCustom)
  const commitImport = useConnectorStore((s) => s.commitImport)

  const fileInputRef = useRef<HTMLInputElement>(null)

  const isEditing = Boolean(editingConnector)
  const [tab, setTab] = useState<ModalTab>(initialTab)

  // Shared form fields
  const [displayName, setDisplayName] = useState('')
  const [description, setDescription] = useState('')
  const [category, setCategory] = useState<ConnectorCategory>('development')
  const [skillMarkdown, setSkillMarkdown] = useState('')
  const [configFields, setConfigFields] = useState<UserConfigRow[]>([])
  const [trustApproved, setTrustApproved] = useState(false)

  // MCP fields
  const [mcpKind, setMcpKind] = useState<'mcp-remote' | 'mcp-stdio'>('mcp-remote')
  const [mcpTransport, setMcpTransport] = useState<Extract<McpTransportKind, 'http' | 'sse'>>('http')
  const [endpoint, setEndpoint] = useState('')
  const [command, setCommand] = useState('')
  const [args, setArgs] = useState<StringRow[]>([makeStringRow('')])
  const [cwd, setCwd] = useState('')
  const [envRows, setEnvRows] = useState<KeyValueRow[]>([makeKvRow()])

  // Auth fields (shared by remote MCP and HTTP API)
  const [authType, setAuthType] = useState<AuthOption>('none')
  const [apiKeyIn, setApiKeyIn] = useState<'header' | 'query'>('header')
  const [apiKeyName, setApiKeyName] = useState('Authorization')
  const [apiKeyPrefix, setApiKeyPrefix] = useState('Bearer ')
  const [apiKeyFieldKey, setApiKeyFieldKey] = useState('apiKey')
  const [headerRows, setHeaderRows] = useState<KeyValueRow[]>([makeKvRow()])
  const [oauthClientId, setOauthClientId] = useState('')
  const [oauthMetadataUrl, setOauthMetadataUrl] = useState('')
  const [oauthScopes, setOauthScopes] = useState('')

  // HTTP API fields
  const [baseUrl, setBaseUrl] = useState('')
  const [endpoints, setEndpoints] = useState<EndpointRow[]>([makeEndpointRow()])

  // Import tab state
  const [importFormat, setImportFormat] = useState<ConnectorImportFormat>('auto')
  const [importContent, setImportContent] = useState('')
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewResult, setPreviewResult] = useState<ConnectorImportPreviewResult | null>(null)
  const [selectedImportIndices, setSelectedImportIndices] = useState<Set<number>>(new Set())
  const [importTrust, setImportTrust] = useState(false)

  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setFormError(null)
    setPreviewResult(null)
    setSelectedImportIndices(new Set())
    setImportTrust(false)

    if (editingConnector) {
      const editingHttpApi = editingConnector.customKind === 'http-api' || Boolean(editingConnector.httpApi)
      setTab(editingHttpApi ? 'http-api' : 'mcp')
      setDisplayName(editingConnector.displayName || editingConnector.id)
      setDescription(editingConnector.description || '')
      setCategory(editingConnector.category || 'development')
      setSkillMarkdown(editingConnector.skillMarkdown || '')
      setConfigFields((editingConnector.userConfigFields ?? []).map(makeConfigFieldRow))
      // Require explicit re-confirmation when saving edits instead of silently
      // auto-approving security-critical changes on previously trusted connectors.
      setTrustApproved(false)

      const isStdio = editingConnector.customKind === 'mcp-stdio' || editingConnector.mcpTransport === 'stdio'
      setMcpKind(isStdio ? 'mcp-stdio' : 'mcp-remote')
      setMcpTransport(editingConnector.mcpTransport === 'sse' ? 'sse' : 'http')
      setEndpoint(editingConnector.endpoint || '')
      setCommand(editingConnector.command || '')
      setArgs(editingConnector.args?.length ? editingConnector.args.map(makeStringRow) : [makeStringRow('')])
      setCwd(editingConnector.cwd || '')
      const envEntries = Object.entries(editingConnector.env ?? {})
      setEnvRows(envEntries.length ? envEntries.map(([k, v]) => makeKvRow(k, v)) : [makeKvRow()])

      const auth = editingConnector.auth
      const resolvedAuthType: AuthOption = auth?.type ?? editingConnector.authType ?? 'none'
      setAuthType(resolvedAuthType)
      if (auth?.type === 'api-key') {
        setApiKeyIn(auth.in)
        setApiKeyName(auth.name)
        setApiKeyPrefix(auth.prefix ?? '')
        setApiKeyFieldKey(auth.fieldKey ?? 'apiKey')
      } else {
        setApiKeyIn('header')
        setApiKeyName('Authorization')
        setApiKeyPrefix('Bearer ')
        setApiKeyFieldKey('apiKey')
      }
      const hdrs = auth?.type === 'headers' ? auth.headers : editingConnector.headers ?? {}
      const hdrEntries = Object.entries(hdrs)
      setHeaderRows(hdrEntries.length ? hdrEntries.map(([k, v]) => makeKvRow(k, v)) : [makeKvRow()])
      if (auth?.type === 'oauth') {
        setOauthClientId(auth.clientId ?? '')
        setOauthMetadataUrl(auth.authServerMetadataUrl ?? '')
        setOauthScopes(auth.scopes?.join(', ') ?? '')
      } else {
        setOauthClientId('')
        setOauthMetadataUrl('')
        setOauthScopes('')
      }

      setBaseUrl(editingConnector.httpApi?.baseUrl || '')
      setEndpoints(
        editingConnector.httpApi?.endpoints?.length
          ? editingConnector.httpApi.endpoints.map(makeEndpointRow)
          : [makeEndpointRow()],
      )
      return
    }

    setTab(initialTab)
    setDisplayName('')
    setDescription('')
    setCategory('development')
    setSkillMarkdown('')
    setConfigFields([])
    setTrustApproved(false)
    setMcpKind('mcp-remote')
    setMcpTransport('http')
    setEndpoint('')
    setCommand('')
    setArgs([makeStringRow('')])
    setCwd('')
    setEnvRows([makeKvRow()])
    setAuthType('none')
    setApiKeyIn('header')
    setApiKeyName('Authorization')
    setApiKeyPrefix('Bearer ')
    setApiKeyFieldKey('apiKey')
    setHeaderRows([makeKvRow()])
    setOauthClientId('')
    setOauthMetadataUrl('')
    setOauthScopes('')
    setBaseUrl('')
    setEndpoints([makeEndpointRow()])
    setImportFormat('auto')
    setImportContent('')
  }, [open, editingConnector, initialTab])

  const handleAuthTypeChange = (nextType: AuthOption) => {
    if (authType === 'api-key' && nextType !== 'api-key') {
      const staleKey = apiKeyFieldKey.trim() || 'apiKey'
      const placeholder = `\${user_config.${staleKey}}`
      const referencedElsewhere = [
        ...headerRows.map((row) => row.value),
        ...envRows.map((row) => row.value),
        ...args.map((row) => row.value),
        cwd,
      ].some((value) => value.includes(placeholder))
      if (!referencedElsewhere) {
        setConfigFields((prev) =>
          prev.filter((field) => !(field.key.trim() === staleKey && field.sensitive)),
        )
      }
    }
    setAuthType(nextType)
  }

  const buildAuth = (allowOauth: boolean): CustomConnectorAuth => {
    if (authType === 'api-key') {
      return {
        type: 'api-key',
        in: apiKeyIn,
        name: apiKeyName.trim() || 'Authorization',
        ...(apiKeyPrefix ? { prefix: apiKeyPrefix } : {}),
        ...(apiKeyFieldKey.trim() ? { fieldKey: apiKeyFieldKey.trim() } : {}),
      }
    }
    if (authType === 'headers') {
      return {
        type: 'headers',
        headers: recordFromRows(headerRows),
      }
    }
    if (authType === 'oauth' && allowOauth) {
      const scopes = oauthScopes.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean)
      return {
        type: 'oauth',
        ...(oauthClientId.trim() ? { clientId: oauthClientId.trim() } : {}),
        ...(oauthMetadataUrl.trim() ? { authServerMetadataUrl: oauthMetadataUrl.trim() } : {}),
        ...(scopes.length > 0 ? { scopes } : {}),
      }
    }
    return { type: 'none' }
  }

  const resolveSubmittedHeaders = (auth: CustomConnectorAuth): Record<string, string> => {
    if (auth.type === 'headers') return auth.headers
    if (editingConnector && editingConnector.auth?.type !== 'headers' && editingConnector.headers) {
      return editingConnector.headers
    }
    return {}
  }

  const handleSubmitForm = async () => {
    setFormError(null)
    const trimmedName = displayName.trim()
    if (!trimmedName) {
      setFormError(t('connectors.custom.validation.nameRequired'))
      return
    }

    const userConfig = fieldsFromRows(configFields)
    let input: CustomConnectorInput

    if (tab === 'http-api') {
      const trimmedBaseUrl = baseUrl.trim()
      if (!trimmedBaseUrl) {
        setFormError(t('connectors.custom.validation.baseUrlRequired'))
        return
      }
      const parsedEndpoints: HttpApiEndpointSpec[] = endpoints
        .filter((ep) => ep.name.trim() && ep.path.trim())
        .map((ep) => {
          const queryParams = ep.queryParams
            .filter((param) => param.name.trim())
            .map((param) => ({
              name: param.name.trim(),
              ...(param.description.trim() ? { description: param.description.trim() } : {}),
              ...(param.required ? { required: true } : {}),
            }))
          return {
            name: ep.name.trim(),
            method: ep.method,
            path: ep.path.trim(),
            description: ep.description.trim() || `${ep.method} ${ep.path.trim()}`,
            ...(queryParams.length > 0 ? { queryParams } : {}),
            ...(ep.bodySchema !== undefined ? { bodySchema: ep.bodySchema } : {}),
          }
        })
      if (parsedEndpoints.length === 0) {
        setFormError(t('connectors.custom.validation.endpointsRequired'))
        return
      }

      const auth = buildAuth(false)
      const effectiveUserConfig = [...userConfig]
      if (auth.type === 'api-key') {
        const key = auth.fieldKey || 'apiKey'
        if (!effectiveUserConfig.some((field) => field.key === key)) {
          effectiveUserConfig.unshift({
            key,
            title: auth.name || 'API Key',
            type: 'string',
            sensitive: true,
            required: true,
          })
        }
      }

      input = {
        displayName: trimmedName,
        description: description.trim(),
        category,
        kind: 'http-api',
        httpApi: {
          baseUrl: trimmedBaseUrl,
          endpoints: parsedEndpoints,
          ...(editingConnector?.httpApi?.timeoutMs !== undefined
            ? { timeoutMs: editingConnector.httpApi.timeoutMs }
            : {}),
        },
        auth,
        headers: resolveSubmittedHeaders(auth),
        userConfig: effectiveUserConfig,
        skillMarkdown: skillMarkdown.trim(),
        importedFrom: editingConnector?.source === 'custom' ? undefined : 'manual',
        autoApproveTrust: trustApproved,
      }
    } else if (mcpKind === 'mcp-stdio') {
      const trimmedCommand = command.trim()
      if (!trimmedCommand) {
        setFormError(t('connectors.custom.validation.commandRequired'))
        return
      }
      const parsedArgs = args.map((row) => row.value.trim()).filter(Boolean)
      const env = recordFromRows(envRows)
      input = {
        displayName: trimmedName,
        description: description.trim(),
        category,
        kind: 'mcp-stdio',
        mcpTransport: 'stdio',
        command: trimmedCommand,
        args: parsedArgs,
        cwd: cwd.trim(),
        env,
        auth: { type: 'none' },
        headers: {},
        userConfig,
        skillMarkdown: skillMarkdown.trim(),
        importedFrom: editingConnector?.source === 'custom' ? undefined : 'manual',
        autoApproveTrust: trustApproved,
      }
    } else {
      const trimmedEndpoint = endpoint.trim()
      if (!trimmedEndpoint) {
        setFormError(t('connectors.custom.validation.endpointRequired'))
        return
      }
      const auth = buildAuth(true)
      const effectiveUserConfig = [...userConfig]
      if (auth.type === 'api-key') {
        const key = auth.fieldKey || 'apiKey'
        if (!effectiveUserConfig.some((field) => field.key === key)) {
          effectiveUserConfig.unshift({
            key,
            title: auth.name || 'API Key',
            type: 'string',
            sensitive: true,
            required: true,
          })
        }
      }
      input = {
        displayName: trimmedName,
        description: description.trim(),
        category,
        kind: 'mcp-remote',
        mcpTransport,
        endpoint: trimmedEndpoint,
        auth,
        headers: resolveSubmittedHeaders(auth),
        userConfig: effectiveUserConfig,
        skillMarkdown: skillMarkdown.trim(),
        importedFrom: editingConnector?.source === 'custom' ? undefined : 'manual',
        autoApproveTrust: trustApproved,
      }
    }

    setSubmitting(true)
    try {
      const saved = editingConnector
        ? await updateCustom(editingConnector.id, input)
        : await createCustom(input)
      addToast({
        type: 'success',
        message: t(editingConnector ? 'connectors.custom.updatedToast' : 'connectors.custom.createdToast', {
          name: saved.displayName || saved.id,
        }),
      })
      onSaved?.(saved)
      onClose()
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const text = await file.text()
      setImportContent(text)
      setPreviewResult(null)
      setFormError(null)
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    }
  }

  const handlePreviewImport = async () => {
    if (!importContent.trim()) return
    setPreviewLoading(true)
    setFormError(null)
    try {
      const result = await connectorsApi.previewImport(importContent, importFormat)
      setPreviewResult(result)
      setSelectedImportIndices(new Set(result.items.map((_, index) => index)))
      setImportTrust(false)
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      setPreviewLoading(false)
    }
  }

  const handleCommitImport = async () => {
    if (!previewResult) return
    const selectedIndices = previewResult.items
      .map((_, index) => index)
      .filter((index) => selectedImportIndices.has(index))
    if (selectedIndices.length === 0) return

    setSubmitting(true)
    setFormError(null)
    try {
      const response = await commitImport({
        content: importContent,
        format: importFormat,
        selectedIndices,
        autoApproveTrust: importTrust,
      })
      if (response.items.length === 0 && response.errors?.length) {
        setFormError(response.errors.join('; '))
        return
      }
      addToast({
        type: 'success',
        message: t('connectors.custom.importedToast', { count: response.items.length }),
      })
      onImported?.(response.items)
      onClose()
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  const renderUserConfigBuilder = () => (
    <section className="space-y-2.5 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] p-3.5">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">
            {t('connectors.custom.userConfigTitle')}
          </h3>
          <p className="mt-0.5 text-xs text-[var(--color-text-tertiary)]">
            {t('connectors.custom.userConfigHint')}
          </p>
        </div>
        <Button
          size="xs"
          variant="secondary"
          icon={<Plus size={12} strokeWidth={1.75} aria-hidden="true" />}
          onClick={() => setConfigFields((current) => [...current, makeConfigFieldRow()])}
        >
          {t('connectors.custom.addConfigField')}
        </Button>
      </div>

      {configFields.length > 0 && (
        <div className="space-y-3">
          {configFields.map((field) => (
            <div key={field.id} className="space-y-2 rounded-[var(--radius-card-inner)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3">
              <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,128px)_32px]">
                <Input
                  size="sm"
                  label={t('connectors.custom.fieldKey')}
                  mono
                  placeholder={t('connectors.custom.fieldKeyPlaceholder')}
                  value={field.key}
                  onChange={(event) => setConfigFields((rows) => rows.map((row) => (
                    row.id === field.id ? { ...row, key: event.target.value } : row
                  )))}
                />
                <Input
                  size="sm"
                  label={t('connectors.custom.fieldTitle')}
                  placeholder={t('connectors.custom.fieldTitlePlaceholder')}
                  value={field.title}
                  onChange={(event) => setConfigFields((rows) => rows.map((row) => (
                    row.id === field.id ? { ...row, title: event.target.value } : row
                  )))}
                />
                <DropdownField<ConnectorUserConfigField['type']>
                  size="sm"
                  menuWidth={180}
                  label={t('connectors.custom.fieldType')}
                  value={field.type}
                  options={FIELD_TYPES.map((type) => ({
                    value: type,
                    label: t(`connectors.custom.fieldType.${type}` as TranslationKey),
                  }))}
                  onChange={(nextType) => setConfigFields((rows) => rows.map((row) => (
                    row.id === field.id ? { ...row, type: nextType } : row
                  )))}
                />
                <div className="flex items-end pb-0.5">
                  <IconButton
                    size="sm"
                    tone="muted"
                    hoverTone="danger"
                    label={t('connectors.custom.removeRow')}
                    icon={<Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />}
                    onClick={() => setConfigFields((rows) => rows.filter((row) => row.id !== field.id))}
                  />
                </div>
              </div>
              {field.type === 'string' && (
                <Input
                  size="sm"
                  label={t('connectors.custom.fieldOptions')}
                  placeholder={t('connectors.custom.fieldOptionsPlaceholder')}
                  value={field.options}
                  onChange={(event) => setConfigFields((rows) => rows.map((row) => (
                    row.id === field.id ? { ...row, options: event.target.value } : row
                  )))}
                />
              )}
              <div className="flex flex-wrap items-center gap-4 pt-0.5">
                <Checkbox
                  size="sm"
                  label={t('connectors.custom.fieldSensitive')}
                  checked={field.sensitive}
                  onChange={(event) => setConfigFields((rows) => rows.map((row) => (
                    row.id === field.id ? { ...row, sensitive: event.target.checked } : row
                  )))}
                />
                <Checkbox
                  size="sm"
                  label={t('connectors.custom.fieldRequired')}
                  checked={field.required}
                  onChange={(event) => setConfigFields((rows) => rows.map((row) => (
                    row.id === field.id ? { ...row, required: event.target.checked } : row
                  )))}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  )

  const renderAuthFields = (allowOauth: boolean) => {
    const authOptions: DropdownFieldOption<AuthOption>[] = [
      {
        value: 'none',
        label: t('connectors.detail.authType.none'),
        description: t('connectors.detail.authType.none.desc'),
      },
      {
        value: 'api-key',
        label: t('connectors.detail.authType.api-key'),
        description: t('connectors.detail.authType.api-key.desc'),
      },
      {
        value: 'headers',
        label: t('connectors.detail.authType.headers'),
        description: t('connectors.detail.authType.headers.desc'),
      },
      ...(allowOauth ? [{
        value: 'oauth' as const,
        label: t('connectors.detail.authType.oauth'),
        description: t('connectors.detail.authType.oauth.desc'),
      }] : []),
    ]

    return (
      <div className="space-y-3 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] p-3.5">
        <DropdownField<AuthOption>
          size="md"
          label={t('connectors.custom.authType')}
          value={authType}
          onChange={handleAuthTypeChange}
          options={authOptions}
        />

        {authType === 'api-key' && (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <span className="text-sm font-medium text-[var(--color-text-primary)]">
                {t('connectors.custom.apiKeyIn')}
              </span>
              <SegmentedControl<'header' | 'query'>
                size="md"
                layout="fill"
                label={t('connectors.custom.apiKeyIn')}
                value={apiKeyIn}
                onChange={setApiKeyIn}
                items={[
                  { value: 'header', label: t('connectors.custom.apiKeyInHeader') },
                  { value: 'query', label: t('connectors.custom.apiKeyInQuery') },
                ]}
              />
            </div>
            <Input
              size="md"
              label={t('connectors.custom.apiKeyName')}
              mono
              value={apiKeyName}
              onChange={(event) => setApiKeyName(event.target.value)}
            />
            <Input
              size="md"
              label={t('connectors.custom.apiKeyPrefix')}
              mono
              placeholder={t('connectors.custom.apiKeyPrefixPlaceholder')}
              value={apiKeyPrefix}
              onChange={(event) => setApiKeyPrefix(event.target.value)}
            />
            <Input
              size="md"
              label={t('connectors.custom.apiKeyFieldKey')}
              mono
              value={apiKeyFieldKey}
              onChange={(event) => setApiKeyFieldKey(event.target.value)}
            />
          </div>
        )}

        {authType === 'headers' && (
          <div className="space-y-2">
            <p className="text-xs text-[var(--color-text-tertiary)]">{t('connectors.custom.headersHint')}</p>
            {headerRows.map((row) => (
              <div key={row.id} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_32px] gap-2">
                <Input
                  size="sm"
                  aria-label={t('connectors.custom.headerNamePlaceholder')}
                  placeholder={t('connectors.custom.headerNamePlaceholder')}
                  value={row.key}
                  onChange={(event) => setHeaderRows((rows) => rows.map((r) => (
                    r.id === row.id ? { ...r, key: event.target.value } : r
                  )))}
                />
                <Input
                  size="sm"
                  aria-label={t('connectors.custom.headerValuePlaceholder')}
                  placeholder={t('connectors.custom.headerValuePlaceholder')}
                  value={row.value}
                  onChange={(event) => setHeaderRows((rows) => rows.map((r) => (
                    r.id === row.id ? { ...r, value: event.target.value } : r
                  )))}
                />
                <IconButton
                  size="sm"
                  tone="muted"
                  hoverTone="danger"
                  label={t('connectors.custom.removeRow')}
                  icon={<Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />}
                  onClick={() => setHeaderRows((rows) => {
                    const next = rows.filter((r) => r.id !== row.id)
                    return next.length > 0 ? next : [makeKvRow()]
                  })}
                />
              </div>
            ))}
            <Button
              size="xs"
              variant="ghost"
              icon={<Plus size={12} strokeWidth={1.75} aria-hidden="true" />}
              onClick={() => setHeaderRows((rows) => [...rows, makeKvRow()])}
            >
              {t('connectors.custom.addHeader')}
            </Button>
          </div>
        )}

        {authType === 'oauth' && allowOauth && (
          <div className="space-y-2.5">
            <Input
              size="md"
              label={t('connectors.custom.oauthClientId')}
              mono
              value={oauthClientId}
              onChange={(event) => setOauthClientId(event.target.value)}
            />
            <Input
              size="md"
              label={t('connectors.custom.oauthMetadataUrl')}
              mono
              value={oauthMetadataUrl}
              onChange={(event) => setOauthMetadataUrl(event.target.value)}
            />
            <Input
              size="md"
              label={t('connectors.custom.oauthScopes')}
              placeholder={t('connectors.custom.oauthScopesPlaceholder')}
              value={oauthScopes}
              onChange={(event) => setOauthScopes(event.target.value)}
            />
          </div>
        )}
      </div>
    )
  }

  const renderHttpNotice = () => (
    <div className="flex items-start gap-2 rounded-[var(--radius-card-inner)] border border-[var(--color-warning)] bg-[var(--color-warning-container)] px-3 py-2.5 text-xs text-[var(--color-on-warning-container)]">
      <AlertTriangle size={14} strokeWidth={1.75} className="mt-0.5 shrink-0" aria-hidden="true" />
      <div className="min-w-0">
        <p className="font-semibold">{t('connectors.custom.httpNoticeTitle')}</p>
        <p className="mt-0.5 leading-5">{t('connectors.custom.httpNoticeBody')}</p>
      </div>
    </div>
  )

  const selectedImportCount = previewResult
    ? previewResult.items.filter((_, index) => selectedImportIndices.has(index)).length
    : 0

  const footer = tab === 'import' ? (
    <div className="flex w-full items-center justify-end gap-2 border-t border-[var(--color-border)] pt-3.5">
      <Button size="sm" variant="ghost" onClick={onClose} disabled={submitting}>
        {t('common.cancel')}
      </Button>
      <Button
        size="sm"
        variant="primary"
        loading={submitting}
        disabled={!previewResult || selectedImportCount === 0}
        onClick={() => void handleCommitImport()}
      >
        {t('connectors.custom.importAction', { count: selectedImportCount })}
      </Button>
    </div>
  ) : (
    <div className="flex w-full items-center justify-end gap-2 border-t border-[var(--color-border)] pt-3.5">
      <Button size="sm" variant="ghost" onClick={onClose} disabled={submitting}>
        {t('common.cancel')}
      </Button>
      <Button
        size="sm"
        variant="primary"
        loading={submitting}
        onClick={() => void handleSubmitForm()}
      >
        {t(isEditing ? 'connectors.custom.saveAction' : 'connectors.custom.createAction')}
      </Button>
    </div>
  )

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t(isEditing ? 'connectors.custom.editTitle' : 'connectors.custom.createTitle')}
      width={680}
      footer={footer}
    >
      <div className="space-y-4 text-[13px] leading-5">
        {!isEditing && (
          <SegmentedControl<ModalTab>
            as="tablist"
            size="sm"
            label={t('connectors.custom.modeLabel')}
            value={tab}
            onChange={(nextTab) => {
              setTab(nextTab)
              setFormError(null)
              if (nextTab === 'http-api' && authType === 'oauth') setAuthType('none')
            }}
            items={[
              { value: 'mcp', label: t('connectors.custom.tabMcp') },
              { value: 'http-api', label: t('connectors.custom.tabHttpApi') },
              { value: 'import', label: t('connectors.custom.tabImport') },
            ]}
          />
        )}

        {formError && <ErrorState size="sm" title={formError} />}

        {(tab === 'mcp' || tab === 'http-api') && (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
              <Input
                size="md"
                required
                label={t('connectors.custom.displayName')}
                placeholder={t('connectors.custom.displayNamePlaceholder')}
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
              />
              <DropdownField<ConnectorCategory>
                size="md"
                label={t('connectors.custom.category')}
                value={category}
                onChange={setCategory}
                options={CATEGORIES.map((value) => ({
                  value,
                  label: t(`connectors.category.${value}` as TranslationKey),
                }))}
              />
            </div>

            <Input
              size="md"
              label={t('connectors.custom.description')}
              placeholder={t('connectors.custom.descriptionPlaceholder')}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />

            {tab === 'mcp' && (
              <>
                <SegmentedControl<'mcp-remote' | 'mcp-stdio'>
                  size="sm"
                  label={t('connectors.custom.mcpKindLabel')}
                  value={mcpKind}
                  onChange={setMcpKind}
                  items={[
                    { value: 'mcp-remote', label: t('connectors.custom.mcpRemote') },
                    { value: 'mcp-stdio', label: t('connectors.custom.mcpStdio') },
                  ]}
                />

                {mcpKind === 'mcp-remote' ? (
                  <div className="space-y-3">
                    <div className="grid gap-3 sm:grid-cols-[148px_minmax(0,1fr)] sm:items-end">
                      <div className="flex flex-col gap-1">
                        <span className="text-sm font-medium text-[var(--color-text-primary)]">
                          {t('connectors.custom.transport')}
                        </span>
                        <SegmentedControl<'http' | 'sse'>
                          size="md"
                          layout="fill"
                          label={t('connectors.custom.transport')}
                          value={mcpTransport}
                          onChange={setMcpTransport}
                          items={[
                            { value: 'http', label: 'HTTP' },
                            { value: 'sse', label: 'SSE' },
                          ]}
                        />
                      </div>
                      <Input
                        size="md"
                        required
                        mono
                        label={t('connectors.custom.endpointUrl')}
                        placeholder={t('connectors.custom.endpointPlaceholder')}
                        value={endpoint}
                        onChange={(event) => setEndpoint(event.target.value)}
                      />
                    </div>
                    {isPlainHttpUrl(endpoint) && renderHttpNotice()}
                    {renderAuthFields(true)}
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Input
                        size="md"
                        required
                        mono
                        label={t('connectors.custom.command')}
                        placeholder={t('connectors.custom.commandPlaceholder')}
                        value={command}
                        onChange={(event) => setCommand(event.target.value)}
                      />
                      <Input
                        size="md"
                        mono
                        label={t('connectors.custom.cwd')}
                        placeholder={t('connectors.custom.cwdPlaceholder')}
                        value={cwd}
                        onChange={(event) => setCwd(event.target.value)}
                      />
                    </div>

                    <div className="space-y-2 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] p-3.5">
                      <p className="text-xs font-semibold text-[var(--color-text-secondary)]">
                        {t('connectors.custom.args')}
                      </p>
                      {args.map((row) => (
                        <div key={row.id} className="grid grid-cols-[minmax(0,1fr)_32px] gap-2">
                          <Input
                            size="sm"
                            mono
                            aria-label={t('connectors.custom.argPlaceholder')}
                            placeholder={t('connectors.custom.argPlaceholder')}
                            value={row.value}
                            onChange={(event) => setArgs((rows) => rows.map((r) => (
                              r.id === row.id ? { ...r, value: event.target.value } : r
                            )))}
                          />
                          <IconButton
                            size="sm"
                            tone="muted"
                            hoverTone="danger"
                            label={t('connectors.custom.removeRow')}
                            icon={<Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />}
                            onClick={() => setArgs((rows) => {
                              const next = rows.filter((r) => r.id !== row.id)
                              return next.length > 0 ? next : [makeStringRow('')]
                            })}
                          />
                        </div>
                      ))}
                      <Button
                        size="xs"
                        variant="ghost"
                        icon={<Plus size={12} strokeWidth={1.75} aria-hidden="true" />}
                        onClick={() => setArgs((rows) => [...rows, makeStringRow('')])}
                      >
                        {t('connectors.custom.addArg')}
                      </Button>
                    </div>

                    <div className="space-y-2 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] p-3.5">
                      <p className="text-xs font-semibold text-[var(--color-text-secondary)]">
                        {t('connectors.custom.env')}
                      </p>
                      {envRows.map((row) => (
                        <div key={row.id} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_32px] gap-2">
                          <Input
                            size="sm"
                            mono
                            aria-label={t('connectors.custom.envKeyPlaceholder')}
                            placeholder={t('connectors.custom.envKeyPlaceholder')}
                            value={row.key}
                            onChange={(event) => setEnvRows((rows) => rows.map((r) => (
                              r.id === row.id ? { ...r, key: event.target.value } : r
                            )))}
                          />
                          <Input
                            size="sm"
                            mono
                            aria-label={t('connectors.custom.envValuePlaceholder')}
                            placeholder={t('connectors.custom.envValuePlaceholder')}
                            value={row.value}
                            onChange={(event) => setEnvRows((rows) => rows.map((r) => (
                              r.id === row.id ? { ...r, value: event.target.value } : r
                            )))}
                          />
                          <IconButton
                            size="sm"
                            tone="muted"
                            hoverTone="danger"
                            label={t('connectors.custom.removeRow')}
                            icon={<Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />}
                            onClick={() => setEnvRows((rows) => {
                              const next = rows.filter((r) => r.id !== row.id)
                              return next.length > 0 ? next : [makeKvRow()]
                            })}
                          />
                        </div>
                      ))}
                      <Button
                        size="xs"
                        variant="ghost"
                        icon={<Plus size={12} strokeWidth={1.75} aria-hidden="true" />}
                        onClick={() => setEnvRows((rows) => [...rows, makeKvRow()])}
                      >
                        {t('connectors.custom.addEnv')}
                      </Button>
                    </div>
                  </div>
                )}
              </>
            )}

            {tab === 'http-api' && (
              <div className="space-y-3">
                <Input
                  size="md"
                  required
                  mono
                  label={t('connectors.custom.baseUrl')}
                  placeholder={t('connectors.custom.baseUrlPlaceholder')}
                  value={baseUrl}
                  onChange={(event) => setBaseUrl(event.target.value)}
                />
                {isPlainHttpUrl(baseUrl) && renderHttpNotice()}
                {renderAuthFields(false)}

                <section className="space-y-3 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] p-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">
                        {t('connectors.custom.endpointsTitle')}
                      </h3>
                      <p className="mt-0.5 text-xs text-[var(--color-text-tertiary)]">
                        {t('connectors.custom.endpointsHint')}
                      </p>
                    </div>
                    <Button
                      size="xs"
                      variant="secondary"
                      icon={<Plus size={12} strokeWidth={1.75} aria-hidden="true" />}
                      onClick={() => setEndpoints((current) => [...current, makeEndpointRow()])}
                    >
                      {t('connectors.custom.addEndpoint')}
                    </Button>
                  </div>

                  <div className="space-y-3">
                    {endpoints.map((ep) => (
                      <div key={ep.id} className="space-y-2.5 rounded-[var(--radius-card-inner)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3">
                        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,108px)_minmax(0,1.4fr)_32px]">
                          <Input
                            size="sm"
                            mono
                            label={t('connectors.custom.endpointName')}
                            placeholder={t('connectors.custom.endpointNamePlaceholder')}
                            value={ep.name}
                            onChange={(event) => setEndpoints((rows) => rows.map((row) => (
                              row.id === ep.id ? { ...row, name: event.target.value } : row
                            )))}
                          />
                          <DropdownField<HttpApiEndpointSpec['method']>
                            size="sm"
                            mono
                            menuWidth={148}
                            label={t('connectors.custom.endpointMethod')}
                            value={ep.method}
                            onChange={(nextMethod) => setEndpoints((rows) => rows.map((row) => (
                              row.id === ep.id ? { ...row, method: nextMethod } : row
                            )))}
                            options={HTTP_METHODS.map((method) => ({ value: method, label: method }))}
                          />
                          <Input
                            size="sm"
                            mono
                            label={t('connectors.custom.endpointPath')}
                            placeholder={t('connectors.custom.endpointPathPlaceholder')}
                            value={ep.path}
                            onChange={(event) => setEndpoints((rows) => rows.map((row) => (
                              row.id === ep.id ? { ...row, path: event.target.value } : row
                            )))}
                          />
                          <div className="flex items-end pb-0.5">
                            <IconButton
                              size="sm"
                              tone="muted"
                              hoverTone="danger"
                              label={t('connectors.custom.removeRow')}
                              icon={<Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />}
                              onClick={() => setEndpoints((rows) => {
                                const next = rows.filter((row) => row.id !== ep.id)
                                return next.length > 0 ? next : [makeEndpointRow()]
                              })}
                            />
                          </div>
                        </div>
                        <Input
                          size="sm"
                          label={t('connectors.custom.endpointDesc')}
                          placeholder={t('connectors.custom.endpointDescPlaceholder')}
                          value={ep.description}
                          onChange={(event) => setEndpoints((rows) => rows.map((row) => (
                            row.id === ep.id ? { ...row, description: event.target.value } : row
                          )))}
                        />
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs text-[var(--color-text-tertiary)]">
                              {t('connectors.custom.queryParams')}
                            </span>
                            <Button
                              size="xs"
                              variant="ghost"
                              icon={<Plus size={12} strokeWidth={1.75} aria-hidden="true" />}
                              onClick={() => setEndpoints((rows) => rows.map((row) => (
                                row.id === ep.id
                                  ? { ...row, queryParams: [...row.queryParams, makeQueryParamRow()] }
                                  : row
                              )))}
                            >
                              {t('connectors.custom.addQueryParam')}
                            </Button>
                          </div>
                          {ep.queryParams.map((param) => (
                            <div key={param.id} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto_32px] items-center gap-2">
                              <Input
                                size="sm"
                                mono
                                aria-label={t('connectors.custom.paramName')}
                                placeholder={t('connectors.custom.paramName')}
                                value={param.name}
                                onChange={(event) => setEndpoints((rows) => rows.map((row) => (
                                  row.id === ep.id
                                    ? {
                                        ...row,
                                        queryParams: row.queryParams.map((qp) => (
                                          qp.id === param.id ? { ...qp, name: event.target.value } : qp
                                        )),
                                      }
                                    : row
                                )))}
                              />
                              <Input
                                size="sm"
                                aria-label={t('connectors.custom.paramDesc')}
                                placeholder={t('connectors.custom.paramDesc')}
                                value={param.description}
                                onChange={(event) => setEndpoints((rows) => rows.map((row) => (
                                  row.id === ep.id
                                    ? {
                                        ...row,
                                        queryParams: row.queryParams.map((qp) => (
                                          qp.id === param.id ? { ...qp, description: event.target.value } : qp
                                        )),
                                      }
                                    : row
                                )))}
                              />
                              <Checkbox
                                size="sm"
                                label={t('connectors.custom.fieldRequired')}
                                checked={param.required}
                                onChange={(event) => setEndpoints((rows) => rows.map((row) => (
                                  row.id === ep.id
                                    ? {
                                        ...row,
                                        queryParams: row.queryParams.map((qp) => (
                                          qp.id === param.id ? { ...qp, required: event.target.checked } : qp
                                        )),
                                      }
                                    : row
                                )))}
                              />
                              <IconButton
                                size="sm"
                                tone="muted"
                                hoverTone="danger"
                                label={t('connectors.custom.removeRow')}
                                icon={<Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />}
                                onClick={() => setEndpoints((rows) => rows.map((row) => (
                                  row.id === ep.id
                                    ? { ...row, queryParams: row.queryParams.filter((qp) => qp.id !== param.id) }
                                    : row
                                )))}
                              />
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              </div>
            )}

            {renderUserConfigBuilder()}

            <TextArea
              mono
              rows={4}
              label={t('connectors.custom.skillMarkdown')}
              placeholder={t('connectors.custom.skillMarkdownPlaceholder')}
              value={skillMarkdown}
              onChange={(event) => setSkillMarkdown(event.target.value)}
            />

            <Checkbox
              label={t('connectors.custom.trustCheckbox')}
              checked={trustApproved}
              onChange={(event) => setTrustApproved(event.target.checked)}
            />
          </div>
        )}

        {tab === 'import' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="flex flex-col gap-1">
                <span className="text-sm font-medium text-[var(--color-text-primary)]">
                  {t('connectors.custom.importFormat')}
                </span>
                <SegmentedControl<ConnectorImportFormat>
                  size="md"
                  label={t('connectors.custom.importFormat')}
                  value={importFormat}
                  onChange={(next) => {
                    setImportFormat(next)
                    setPreviewResult(null)
                  }}
                  items={[
                    { value: 'auto', label: t('connectors.custom.importFormat.auto') },
                    { value: 'mcp-json', label: t('connectors.custom.importFormat.mcp-json') },
                  ]}
                />
              </div>
              <div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json"
                  className="hidden"
                  onChange={(event) => void handleFileUpload(event)}
                />
                <Button
                  size="base"
                  variant="secondary"
                  icon={<FileUp size={14} strokeWidth={1.75} aria-hidden="true" />}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {t('connectors.custom.uploadFile')}
                </Button>
              </div>
            </div>

            <TextArea
              mono
              rows={8}
              label={t('connectors.custom.importContent')}
              placeholder={t('connectors.custom.importPlaceholder')}
              value={importContent}
              onChange={(event) => {
                setImportContent(event.target.value)
                setPreviewResult(null)
              }}
            />

            <div className="flex justify-end">
              <Button
                size="sm"
                variant="secondary"
                loading={previewLoading}
                disabled={!importContent.trim()}
                onClick={() => void handlePreviewImport()}
              >
                {t('connectors.custom.previewAction')}
              </Button>
            </div>

            {previewResult && (
              <div className="space-y-3 border-t border-[var(--color-border)] pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Badge tone="info" size="xs" pill={false}>
                    {t('connectors.custom.detectedFormat', { format: previewResult.detectedFormat })}
                  </Badge>
                  <span className="text-xs text-[var(--color-text-secondary)]">
                    {t('connectors.custom.previewCount', { count: previewResult.items.length })}
                  </span>
                </div>

                {previewResult.errors.length > 0 && (
                  <ErrorState
                    size="sm"
                    title={t('connectors.custom.importErrors')}
                    detail={
                      <ul className="list-disc pl-4">
                        {previewResult.errors.map((err, idx) => <li key={idx}>{err}</li>)}
                      </ul>
                    }
                  />
                )}

                {previewResult.warnings.length > 0 && (
                  <div className="space-y-1 rounded-[var(--radius-card-inner)] border border-[var(--color-warning)] bg-[var(--color-warning-container)] p-3 text-xs text-[var(--color-on-warning-container)]">
                    <p className="font-semibold">{t('connectors.custom.importWarnings')}</p>
                    <ul className="list-disc space-y-0.5 pl-4">
                      {previewResult.warnings.map((warning, idx) => <li key={idx}>{warning}</li>)}
                    </ul>
                  </div>
                )}

                {previewResult.items.length === 0 ? (
                  <p className="text-xs text-[var(--color-text-tertiary)]">{t('connectors.custom.importEmpty')}</p>
                ) : (
                  <>
                    <div className="space-y-2.5">
                      {previewResult.items.map((item, index) => {
                        const checked = selectedImportIndices.has(index)
                        return (
                          <div
                            key={`${item.input.id ?? item.input.displayName}-${index}`}
                            className="space-y-2 rounded-[var(--radius-card-inner)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <Checkbox
                                checked={checked}
                                label={item.input.displayName}
                                description={item.input.endpoint || item.input.httpApi?.baseUrl || [item.input.command, ...(item.input.args ?? [])].filter(Boolean).join(' ')}
                                onChange={(event) => setSelectedImportIndices((current) => {
                                  const next = new Set(current)
                                  if (event.target.checked) next.add(index)
                                  else next.delete(index)
                                  return next
                                })}
                              />
                              <Badge variant="outline" size="xs" mono pill={false}>
                                {item.input.mcpTransport || item.input.kind}
                              </Badge>
                            </div>

                            {item.extractedSecrets.length > 0 && (
                              <div className="flex flex-wrap items-center gap-1.5 pl-6">
                                <span className="inline-flex items-center gap-1 text-[11px] text-[var(--color-text-tertiary)]">
                                  <KeyRound size={12} strokeWidth={1.75} aria-hidden="true" />
                                  {t('connectors.custom.extractedSecrets')}:
                                </span>
                                {item.extractedSecrets.map((secret) => (
                                  <Badge key={secret.key} tone="success" size="xs" mono pill={false}>
                                    {secret.key}
                                  </Badge>
                                ))}
                              </div>
                            )}

                            {item.warnings.length > 0 && (
                              <ul className="ml-6 list-disc space-y-0.5 rounded-[var(--radius-sm)] bg-[var(--color-warning-container)] py-1.5 pl-6 pr-2.5 text-xs text-[var(--color-on-warning-container)]">
                                {item.warnings.map((warning, wIdx) => <li key={wIdx}>{warning}</li>)}
                              </ul>
                            )}
                          </div>
                        )
                      })}
                    </div>

                    <Checkbox
                      label={t('connectors.custom.importTrustCheckbox')}
                      checked={importTrust}
                      onChange={(event) => setImportTrust(event.target.checked)}
                    />
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  )
}
