import type {
  ConnectorAction,
  ConnectorDto,
  ConnectorUserConfigField,
  RemoteConnectorAuthMode,
} from '@/types/connector'

export function needsTrustApproval(connector: ConnectorDto): boolean {
  return connector.trustState === 'approval-required' || connector.trustState === 'stale'
}

export function isCustomConnector(connector: ConnectorDto): boolean {
  return connector.source === 'custom'
}

export function isPluginConnector(connector: ConnectorDto): boolean {
  return connector.source === 'plugin'
}

export function isCliConnector(connector: ConnectorDto): boolean {
  return !isCustomConnector(connector)
    && !isPluginConnector(connector)
    && connector.collection !== 'tools'
    && connector.transport !== 'mcp'
    && connector.transport !== 'skills'
    && (connector.transport ?? 'cli') === 'cli'
}

export function getEffectiveAuthMode(
  connector: ConnectorDto,
  selectedAuthMode?: RemoteConnectorAuthMode,
): ConnectorDto['authType'] {
  if (
    selectedAuthMode
    && connector.availableAuthModes?.includes(selectedAuthMode)
  ) {
    return selectedAuthMode
  }
  return connector.selectedAuthMode ?? connector.authType ?? connector.auth?.type
}

export function getEffectiveEndpoint(
  connector: ConnectorDto,
  selectedAuthMode?: RemoteConnectorAuthMode,
): string | undefined {
  const mode = getEffectiveAuthMode(connector, selectedAuthMode)
  if (mode && (mode === 'none' || mode === 'oauth' || mode === 'api-key')) {
    const modeEndpoint = connector.authEndpoints?.[mode]
    if (modeEndpoint) return modeEndpoint
  }
  return connector.endpoint || connector.httpApi?.baseUrl
}

export function getEffectiveConfigFields(
  connector: ConnectorDto,
  selectedAuthMode?: RemoteConnectorAuthMode,
): ConnectorUserConfigField[] {
  const mode = getEffectiveAuthMode(connector, selectedAuthMode)
  if (
    connector.availableAuthModes
    && connector.availableAuthModes.length > 1
    && mode
    && (mode === 'none' || mode === 'oauth' || mode === 'api-key')
  ) {
    const modeFields = connector.alternateConfigFields?.[mode]
    if (modeFields?.length) return modeFields
    if (mode !== connector.authType) return []
  }
  if (connector.userConfigFields?.length) return connector.userConfigFields
  if (!connector.setupFields?.length) return []
  return connector.setupFields.map(field => ({
    key: field.key,
    type: 'string',
    title: field.label,
    placeholder: field.placeholder,
    ...(field.description ? { description: field.description } : {}),
    sensitive: field.secret,
  }))
}

export function primaryAction(connector: ConnectorDto): Exclude<ConnectorAction, 'cancel' | 'remove' | 'deactivate'> | null {
  if (!connector.supported || connector.operation) return null
  if (isPluginConnector(connector)) return null
  if (needsTrustApproval(connector)) return null
  if (!connector.installed || connector.updateAvailable) return 'prepare'
  if (connector.status === 'disabled') return 'check'
  if (connector.status === 'error') {
    if (['prepare', 'downloading', 'extracting', 'verifying'].includes(connector.failedPhase || '')) return 'prepare'
    if (connector.transport === 'skills' || connector.collection === 'tools') return 'check'
    if (['authenticate', 'authorizing', 'awaiting-authorization', 'configuring-account'].includes(connector.failedPhase || '')) return 'authenticate'
    if (isCliConnector(connector) && (!connector.accountLabel || connector.connection === 'needs-auth')) return 'authenticate'
    return 'check'
  }
  if (connector.transport === 'skills' || connector.collection === 'tools') return connector.enabled && (connector.status === 'ready' || connector.status === 'configured') ? null : 'check'
  if (connector.status === 'needs-auth' || connector.connection === 'needs-auth') return 'authenticate'
  if (connector.status === 'ready' || connector.status === 'configured') return null
  return 'check'
}

// A connector that already holds a credential for the active auth mode can be
// connected or re-checked with an untouched setup form: blank fields keep the
// stored secret. When switching from a connected OAuth/anonymous mode to API
// Key without a saved API key secret, blank fields must NOT be treated as saved.
export function hasStoredCredentials(
  connector: ConnectorDto,
  selectedAuthMode?: RemoteConnectorAuthMode,
): boolean {
  const effectiveMode = getEffectiveAuthMode(connector, selectedAuthMode)
  const fields = getEffectiveConfigFields(connector, selectedAuthMode)
  const sensitiveKeys = fields.filter((field) => field.sensitive).map((field) => field.key)
  if (sensitiveKeys.length > 0) {
    const saved = new Set(connector.configuredSecretKeys ?? [])
    if (sensitiveKeys.every((key) => saved.has(key))) return true
  } else if ((connector.configuredSecretKeys?.length ?? 0) > 0) {
    return true
  }
  const persistedMode = connector.selectedAuthMode ?? connector.authType ?? connector.auth?.type
  if (effectiveMode && persistedMode && effectiveMode !== persistedMode) {
    return false
  }
  if (Array.isArray(connector.configuredSecretKeys) && sensitiveKeys.length > 0) {
    return false
  }
  const requiredNonSensitive = fields.filter(
    (field) => !field.sensitive && field.required !== false && field.type !== 'boolean',
  )
  if (sensitiveKeys.length === 0 && requiredNonSensitive.length > 0 && connector.configuredFields) {
    const allSatisfied = requiredNonSensitive.every((field) => {
      const savedVal = connector.configuredFields?.[field.key]
      const hasSaved = typeof savedVal === 'string'
        ? Boolean(savedVal.trim())
        : typeof savedVal === 'number'
          ? Number.isFinite(savedVal)
          : typeof savedVal === 'boolean'
      if (hasSaved) return true
      const def = field.default
      return typeof def === 'string'
        ? Boolean(def.trim())
        : typeof def === 'number'
          ? Number.isFinite(def)
          : typeof def === 'boolean'
    })
    if (allSatisfied) return true
  }
  return connector.connection === 'connected' || connector.status === 'ready' || connector.status === 'configured'
}

export function safeConnectorUrl(value: string): string | null {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password) return null
    return url.href
  } catch { return null }
}
