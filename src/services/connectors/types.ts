export type NativeConnectorId = 'feishu' | 'dingtalk' | 'wecom'
export type ConnectorId = string
export type ConnectorCategory = 'office' | 'development' | 'search' | 'maps' | 'data' | 'design' | 'productivity' | 'finance' | 'legal'
export type ConnectorAction = 'prepare' | 'authenticate' | 'check' | 'cancel' | 'deactivate' | 'remove'
export type ConnectorStatus = 'not-installed' | 'preparing' | 'needs-auth' | 'authorizing' | 'configured' | 'ready' | 'disabled' | 'error'
export type ConnectorSource = 'builtin' | 'custom' | 'plugin'
export type ConnectorTrustState = 'trusted' | 'approval-required' | 'stale'
export type McpTransportKind = 'http' | 'sse' | 'stdio'
export type CustomConnectorKind = 'mcp-remote' | 'mcp-stdio' | 'http-api'

export type RemoteConnectorApiKeyAuth = {
  type: 'api-key'
  in: 'header' | 'query'
  name: string
  prefix?: string
  fieldKey?: string
}

export type RemoteConnectorOAuthAuth = {
  type: 'oauth'
  clientId?: string
  authServerMetadataUrl?: string
  endpoint?: string
}

export type RemoteConnectorAuth =
  | { type: 'none' }
  | RemoteConnectorOAuthAuth
  | RemoteConnectorApiKeyAuth

export type RemoteConnectorAuthMode = RemoteConnectorAuth['type']

export type ConnectorPluginMcpServer = {
  name: string
  runtimeName: string
  transport: McpTransportKind
  url?: string
  requiresEnvVars?: string[]
  missingEnvVars?: string[]
  hasStaticAuthHeader?: boolean
  hasAuthHeader?: boolean
}

export type ConnectorConfigurationValue = string | number | boolean
export type ConnectorConfiguration = Record<string, ConnectorConfigurationValue>

export type ConnectorUserConfigField = {
  key: string
  type: 'string' | 'number' | 'boolean' | 'directory' | 'file'
  title: string
  description?: string
  required?: boolean
  sensitive?: boolean
  default?: string | number | boolean
  placeholder?: string
  options?: string[]
}

export type ConnectorToolInfo = {
  name: string
  description?: string
  enabled: boolean
  readOnly?: boolean
  destructive?: boolean
  openWorld?: boolean
}

export type ConnectorSkillInfo = {
  name: string
  description?: string
}

export type ConnectorPluginComponents = {
  skills: number
  commands: number
  agents: number
  hooks: number
  mcpServers: number
  lspServers: number
}

export type CustomConnectorAuth =
  | { type: 'none' }
  | { type: 'api-key', in: 'header' | 'query', name: string, prefix?: string, fieldKey?: string }
  | { type: 'headers', headers: Record<string, string> }
  | { type: 'oauth', clientId?: string, authServerMetadataUrl?: string, scopes?: string[] }

export type HttpApiEndpointSpec = {
  name: string
  description: string
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  queryParams?: Array<{ name: string, description?: string, required?: boolean }>
  bodySchema?: Record<string, unknown>
}

export type HttpApiConnectorSpec = {
  baseUrl: string
  endpoints: HttpApiEndpointSpec[]
  timeoutMs?: number
}

export type CustomConnectorInput = {
  id?: string
  displayName: string
  description?: string
  category?: ConnectorCategory
  kind: CustomConnectorKind
  mcpTransport?: McpTransportKind
  endpoint?: string
  headers?: Record<string, string>
  headersHelper?: string
  command?: string
  args?: string[]
  cwd?: string
  env?: Record<string, string>
  httpApi?: HttpApiConnectorSpec
  bridgeScriptPath?: string
  auth?: CustomConnectorAuth
  userConfig?: ConnectorUserConfigField[]
  skillMarkdown?: string
  homepage?: string
  example?: string
  requirements?: string
  capabilities?: string[]
  disabledTools?: string[]
  toolCallTimeoutMs?: number
  importedFrom?: 'mcp-json' | 'manual'
  autoApproveTrust?: boolean
}

export type CustomConnectorRecord = Omit<CustomConnectorInput, 'id' | 'autoApproveTrust'> & {
  id: string
  pluginId: string
  version: string
  createdAt: string
  updatedAt: string
  disabledTools?: string[]
}

export type CustomConnectorStoreFile = {
  schemaVersion: 1
  connectors: CustomConnectorRecord[]
  [key: string]: unknown
}

export type ConnectorImportFormat = 'auto' | 'mcp-json'
export type ConnectorImportDetectedFormat = 'mcp-json' | 'unknown'

export type ConnectorImportPreviewItem = {
  input: CustomConnectorInput
  warnings: string[]
  extractedSecrets: Array<{ key: string, value?: string, source?: string }>
}

export type ConnectorImportPreviewResult = {
  detectedFormat: ConnectorImportDetectedFormat
  items: ConnectorImportPreviewItem[]
  warnings: string[]
  errors: string[]
}

export type ConnectorDefinition = {
  id: ConnectorId
  displayName?: string
  description?: string
  category?: ConnectorCategory
  capabilities?: string[]
  setupFields?: Array<{ key: string, label: string, placeholder?: string, description?: string, secret?: boolean }>
  credentialUrl?: string
  credentialHint?: string
  availableAuthModes?: RemoteConnectorAuthMode[]
  collection?: 'services' | 'tools'
  region?: 'china' | 'global'
  transport?: 'cli' | 'mcp' | 'skills'
  example?: string
  requirements?: string
  pluginId: string
  packageName: string
  version: string
  homepage: string
  credentialMode: 'isolated' | 'shared'
  platforms: string[]
}

export type ConnectorOperation = {
  id: string
  kind: ConnectorAction
  phase: string
  startedAt: string
  authUrl?: string
}

export type ConnectorDto = ConnectorDefinition & {
  supported: boolean
  installed: boolean
  installedVersion?: string
  updateAvailable?: boolean
  enabled: boolean
  connection: 'disconnected' | 'connected' | 'needs-auth'
  runtime: 'missing' | 'ready' | 'error'
  status: ConnectorStatus
  operation?: ConnectorOperation
  error?: string
  failedPhase?: string
  lastCheckedAt?: string
  accountLabel?: string
  verification?: 'local' | 'remote'
  source?: ConnectorSource
  trustState?: ConnectorTrustState
  configHash?: string
  mcpTransport?: McpTransportKind
  customKind?: CustomConnectorKind
  editable?: boolean
  removable?: boolean
  userConfigFields?: ConnectorUserConfigField[]
  configuredFields?: ConnectorConfiguration
  configuredSecretKeys?: string[]
  tools?: ConnectorToolInfo[]
  disabledTools?: string[]
  skills?: ConnectorSkillInfo[]
  endpoint?: string
  command?: string
  args?: string[]
  cwd?: string
  env?: Record<string, string>
  headers?: Record<string, string>
  headersHelper?: string
  authType?: CustomConnectorAuth['type']
  auth?: CustomConnectorAuth
  selectedAuthMode?: RemoteConnectorAuthMode
  authEndpoints?: Partial<Record<RemoteConnectorAuthMode, string>>
  alternateConfigFields?: Partial<Record<RemoteConnectorAuthMode, ConnectorUserConfigField[]>>
  skillMarkdown?: string
  httpApi?: HttpApiConnectorSpec
  pluginScope?: 'user' | 'project' | 'local'
  pluginProjectPath?: string
  pluginMarketplace?: string
  pluginComponents?: ConnectorPluginComponents
  pluginMcpServers?: ConnectorPluginMcpServer[]
}

export type ConnectorActionOptions = {
  configuration?: ConnectorConfiguration
  acknowledgeSharedCredentials?: boolean
  sessionId?: string
  authMode?: RemoteConnectorAuthMode
  autoAuthenticate?: boolean
}

export type ConnectorInstallation = {
  directory: string
  command: string
  args: string[]
  env: Record<string, string>
}

export type ConnectorCheck = {
  authenticated: boolean
  accountLabel?: string
  verification?: 'local' | 'remote'
  toolCount?: number
  tools?: ConnectorToolInfo[]
}

export type ConnectorProgress = (phase: string, authUrl?: string) => void

export interface ConnectorAdapter {
  configure?(configuration: ConnectorConfiguration): Promise<void>
  prepare(signal: AbortSignal, progress: ConnectorProgress): Promise<ConnectorInstallation>
  authenticate(installation: ConnectorInstallation, signal: AbortSignal, progress: ConnectorProgress): Promise<void>
  check(installation: ConnectorInstallation, signal: AbortSignal): Promise<ConnectorCheck>
  deactivate(): Promise<void>
  remove(installation: ConnectorInstallation): Promise<void>
}

export type RemoteConnectorRecipe = {
  id: string
  pluginId: string
  version: string
  endpoint: string
  transport: 'http' | 'sse'
  auth: RemoteConnectorAuth
  alternateAuth?: RemoteConnectorAuth
  userConfig?: ConnectorUserConfigField[]
}

export type SkillBundleRecipe = {
  id: string
  version: string
  repository: string
  commit: string
  license: string
  files: Array<{ source: string, target: string, integrity: string }>
}
