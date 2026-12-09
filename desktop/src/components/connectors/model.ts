import type { ConnectorAction, ConnectorDto, ConnectorUserConfigField } from '@/types/connector'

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

export function getEffectiveConfigFields(connector: ConnectorDto): ConnectorUserConfigField[] {
  if (connector.userConfigFields?.length) return connector.userConfigFields
  if (!connector.setupFields?.length) return []
  return connector.setupFields.map(field => ({
    key: field.key,
    type: 'string',
    title: field.label,
    placeholder: field.placeholder,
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

// A connector that already holds a credential can be connected or re-checked
// with an untouched setup form: blank fields keep the stored secret. Until a
// successful connection proves a credential exists, blank fields are
// missing input instead of an implicit "use what is stored".
export function hasStoredCredentials(connector: ConnectorDto): boolean {
  if ((connector.configuredSecretKeys?.length ?? 0) > 0) return true
  return connector.connection === 'connected' || connector.status === 'ready' || connector.status === 'configured'
}

export function safeConnectorUrl(value: string): string | null {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null
  } catch { return null }
}
