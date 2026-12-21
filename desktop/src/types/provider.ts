// desktop/src/types/provider.ts

import type { ANTIGRAVITY_ACP_PROVIDER_ID } from '../constants/antigravityAcp'
import type { ReasoningEffortLevel } from './settings'

export type AntigravityStatusState = 'not_installed' | 'unchecked' | 'ready' | 'login_required' | 'error'

export type AntigravityModelInfo = {
  id: string
  name: string
  supportedReasoningEfforts?: ReasoningEffortLevel[]
  defaultReasoningEffort?: ReasoningEffortLevel
}

export type AntigravityTierInfo = {
  id?: string
  name?: string
}

export type AntigravityAccountInfo = {
  email?: string
  name?: string
  authMethod?: string
  fingerprint?: string
}

/** Discovered through the local server (`agy acp`), never a saved API provider. */
export type AntigravityStatus = {
  id: typeof ANTIGRAVITY_ACP_PROVIDER_ID
  kind: 'acp'
  status: AntigravityStatusState
  models: AntigravityModelInfo[]
  currentModelId?: string
  currentEffortLevel?: ReasoningEffortLevel
  version?: string
  tier?: AntigravityTierInfo
  account?: AntigravityAccountInfo
}

export type AntigravityUpdateCheckResult = {
  status: 'up_to_date' | 'update_available' | 'not_installed' | 'error'
  currentVersion?: string
  latestVersion?: string
  checkedAt: string
  changelogUrl: string
  error?: string
}

export type AntigravityUpdateResult = {
  ok: boolean
  previousVersion?: string
  currentVersion?: string
  antigravity: AntigravityStatus
  error?: string
}

export type AntigravityLoginStartResult = {
  flowId: string
  authorizationUrl: string
  expiresAt: string
}

export type ApiFormat =
  | 'anthropic'
  | 'openai_chat'
  | 'openai_responses'
  | 'gemini'
  | 'google_vertex'
  | 'bedrock_converse'
  | 'azure_openai'

/** Protocols a preset can route one model family to. */
export type ModelApiFormat = ApiFormat

export type ProviderAuthStrategy =
  | 'api_key'
  | 'auth_token'
  | 'auth_token_empty_api_key'
  | 'dual_same_token'
  | 'dual_dummy'

export type ProviderRuntimeKind = 'anthropic_compatible' | 'openai_oauth' | 'grok_oauth' | 'deepseek_oauth'

export type ModelMapping = {
  main: string
  fable?: string
  haiku: string
  sonnet: string
  opus: string
}

export type Model1mSupport = {
  main: boolean
  fable: boolean
  haiku: boolean
  sonnet: boolean
  opus: boolean
}

export type ModelContextWindows = Record<string, number>

export type ImageGenerationProtocol = 'openai_images' | 'gemini_native' | 'xai_images'

/** Per-provider network proxy override. Absent means follow the global setting. */
export type ProviderProxyMode = 'follow_global' | 'direct' | 'manual'

export type ProviderProxyConfig = {
  mode: ProviderProxyMode
  url?: string
}

export type ImageGenerationConfig = {
  model: string
  protocol?: ImageGenerationProtocol
  baseUrl?: string
  apiKey?: string
}

export type ServiceTier = 'auto' | 'default' | 'flex' | 'priority'

export type RequestCompatibility = {
  maxOutputTokens?: number
  outputTokenLimit?: number
  outputTokenField?: 'auto' | 'max_tokens' | 'max_completion_tokens' | 'omit'
  serviceTier?: ServiceTier
  sampling?: 'auto' | 'supported' | 'unsupported'
  reasoning?: 'auto' | 'supported' | 'unsupported'
  parallelTools?: 'auto' | 'supported' | 'unsupported'
  structuredOutput?: 'auto' | 'supported' | 'unsupported'
  [key: string]: unknown
}

export type SavedProvider = {
  id: string
  presetId: string
  name: string
  apiKey: string  // masked from server
  authStrategy?: ProviderAuthStrategy
  baseUrl: string
  apiFormat: ApiFormat
  runtimeKind?: ProviderRuntimeKind
  models: ModelMapping
  model1mSupport?: Model1mSupport
  autoCompactWindow?: number
  autoCompactPercent?: number
  modelContextWindows?: ModelContextWindows
  modelMaxOutputTokens?: Record<string, number>
  toolSearchEnabled?: boolean
  disableExperimentalBetas?: boolean
  supportsNestedToolResultMedia?: boolean
  requestCompatibility?: RequestCompatibility
  imageGeneration?: ImageGenerationConfig
  proxy?: ProviderProxyConfig
  notes?: string
}

export type CreateProviderInput = {
  presetId: string
  name: string
  apiKey: string
  authStrategy?: ProviderAuthStrategy
  baseUrl: string
  apiFormat?: ApiFormat
  runtimeKind?: ProviderRuntimeKind
  models: ModelMapping
  model1mSupport?: Model1mSupport
  autoCompactWindow?: number
  autoCompactPercent?: number
  modelContextWindows?: ModelContextWindows
  modelMaxOutputTokens?: Record<string, number>
  toolSearchEnabled?: boolean
  disableExperimentalBetas?: boolean
  supportsNestedToolResultMedia?: boolean
  requestCompatibility?: RequestCompatibility
  imageGeneration?: ImageGenerationConfig
  proxy?: ProviderProxyConfig
  notes?: string
}

export type UpdateProviderInput = {
  name?: string
  apiKey?: string
  authStrategy?: ProviderAuthStrategy
  baseUrl?: string
  apiFormat?: ApiFormat
  runtimeKind?: ProviderRuntimeKind
  models?: ModelMapping
  model1mSupport?: Model1mSupport | null
  autoCompactWindow?: number | null
  autoCompactPercent?: number | null
  modelContextWindows?: ModelContextWindows | null
  modelMaxOutputTokens?: Record<string, number> | null
  toolSearchEnabled?: boolean
  disableExperimentalBetas?: boolean
  supportsNestedToolResultMedia?: boolean
  requestCompatibility?: RequestCompatibility | null
  imageGeneration?: ImageGenerationConfig | null
  proxy?: ProviderProxyConfig | null
  notes?: string
}

export type TestProviderConfigInput = {
  baseUrl: string
  apiKey: string
  modelId: string
  authStrategy?: ProviderAuthStrategy
  apiFormat?: ApiFormat
  supportsNestedToolResultMedia?: boolean
  requestCompatibility?: RequestCompatibility
  /**
   * Per-provider proxy override typed on the test payload so an unsaved form
   * probes with the same routing the saved provider would use.
   */
  proxy?: ProviderProxyConfig | null
  /**
   * Preset the form is based on, so the server can resolve per-model protocol
   * rules and upstream headers for an unsaved config. Only the id is sent.
   */
  presetId?: string
}

export type ProviderTestStepResult = {
  success: boolean
  latencyMs: number
  error?: string
  modelUsed?: string
  httpStatus?: number
}

export type ProviderTestResult = {
  /** Step 1: Basic connectivity */
  connectivity: ProviderTestStepResult
  /** Step 2: Proxy pipeline when the provider requires local request handling */
  proxy?: ProviderTestStepResult
}

/** Which cc-switch app section a candidate was read from. */
export type CcSwitchAppType = 'claude' | 'claude-desktop'

export type CcSwitchSkipReason =
  | 'no-base-url'
  | 'no-api-key'
  | 'no-model'
  | 'unsupported-format'
  | 'full-url-endpoint'

export type CcSwitchUnavailableReason =
  | 'not-found'
  | 'unreadable'
  | 'sqlite-unavailable'
  | 'schema-unsupported'
  | 'version-too-old'

export type CcSwitchCandidate = {
  /** Opaque and unique — used as the React key and the selection id. */
  sourceId: string
  appType: CcSwitchAppType
  name: string
  baseUrl: string
  /** Already masked by the server; display as-is. */
  apiKeyPreview: string
  hasApiKey: boolean
  models: ModelMapping
  model1mSupport: Model1mSupport
  apiFormat: ApiFormat
  authStrategy: ProviderAuthStrategy
  presetId: string
  /** Was the active provider in cc-switch. */
  isCurrent: boolean
  importable: boolean
  skipReason?: CcSwitchSkipReason
  /** An existing provider of ours this one likely duplicates. */
  duplicate?: { id: string; name: string }
  notes?: string
}

export type CcSwitchScanResult = {
  available: boolean
  reason?: CcSwitchUnavailableReason
  source?: 'sqlite' | 'json'
  configDir?: string
  candidates: CcSwitchCandidate[]
}

export type CcSwitchImportResult = {
  imported: SavedProvider[]
  skipped: { sourceId: string; reason: string }[]
}

export type ProviderModelInfo = {
  id: string
  ownedBy?: string
}

export type ProviderModelsInput = {
  baseUrl: string
  apiKey: string
  apiFormat?: ApiFormat
  isFullUrl?: boolean
  modelsUrl?: string
  /** The form's proxy override, so the probe takes the route chat will take. */
  proxy?: ProviderProxyConfig
}

export type ProviderModelsErrorCode =
  | 'missing-config'
  | 'auth-failed'
  | 'endpoint-not-found'
  | 'timeout'
  | 'not-supported'
  | 'network'
  | 'unknown'

/**
 * Upstream failures come back as HTTP 200 with `ok: false` — only a failure of
 * our own server throws. Switch on `errorCode`, never on `message`.
 */
export type ProviderModelsResult =
  | { ok: true; models: ProviderModelInfo[]; endpoint: string }
  | {
    ok: false
    errorCode: ProviderModelsErrorCode
    message: string
    httpStatus?: number
    endpointsTried: string[]
  }

/** The local Magpie gateway as the server found it (GET /api/providers/magpie). */
export type MagpieStatus = {
  installed: boolean
  running: boolean
  baseUrl: string
  version?: string
}

export type MagpieModel = {
  id: string
  /** The id a session runs: a 1M Claude model carries `[1m]`. */
  runtimeId: string
  displayName: string
  provider: string
  providerName?: string
  isGroup: boolean
  contextWindow?: number
  maxOutputTokens?: number
  reasoningEfforts: string[]
  images?: boolean
}

export type MagpieState = {
  status: MagpieStatus
  /** Null while Magpie is not running or did not answer. */
  models: MagpieModel[] | null
}

export type OpenMagpieResult = { ok: boolean; unsupported?: boolean }
