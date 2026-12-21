import type { RequestCompatibility, SavedProvider } from './types/provider.js'
import type { H5RequestKind } from './h5AccessPolicy.js'
import { AUTO_QUESTION_TIMEOUT_OPTIONS, normalizeAutoQuestionSettings } from '../shared/autoQuestionSettings.js'
import { ANTIGRAVITY_PROVIDER_ID } from './services/antigravityAcp.js'

export type ApiRequestContext = {
  remoteBrowser?: boolean
  requestKind?: H5RequestKind
  remoteDeviceId?: string
  remoteDeviceExpiresAt?: number
  serverPort?: number
}
// `nextPromptSuggestionsEnabled` is readable so a remote desktop-class browser,
// which asks for suggestions on its session socket, also renders them; turning
// on the extra per-turn request stays a desktop-only decision.
const READ_SETTINGS = ['agentTeamsEnabled', 'agentTeamsDefaultForNewSessions', 'alwaysThinkingEnabled', 'workflowKeywordTriggerEnabled', 'nextPromptSuggestionsEnabled', 'autoDreamEnabled', 'skipAutoPermissionPrompt', 'chatSendBehavior', 'outputStyle', 'skipWebFetchPreflight', 'language', 'maxOutputTokensEscalationMode']
const WRITE_SETTINGS = new Set(['language', 'chatSendBehavior', 'alwaysThinkingEnabled', 'workflowKeywordTriggerEnabled', 'outputStyle', 'autoQuestion'])
const REMOTE_BROWSER_USE_WRITE_KEYS = new Set(['enabled', 'preferredTarget', 'consentAcceptedAt'])
const REMOTE_BROWSER_USE_TARGETS = new Set(['auto', 'workspace', 'chrome'])
const REMOTE_BROWSER_USE_PUBLIC_KEYS = ['enabled', 'preferredTarget', 'consentAcceptedAt', 'updatedAt'] as const
const RESERVED_PROVIDER_PATHS = new Set(['settings', 'cc-switch', 'test', 'models', 'presets', 'auth-status', 'official', 'reorder', 'import'])
const REMOTE_COMPATIBILITY_KEYS = new Set(['maxOutputTokens', 'outputTokenLimit', 'outputTokenField', 'serviceTier', 'sampling', 'reasoning', 'parallelTools', 'structuredOutput'])

/** The browser replaces the fields it can edit, while hidden extensions stay on the desktop. */
export function replaceRemoteCompatibility(current: RequestCompatibility | undefined, input: Record<string, unknown> | null) {
  const hidden = Object.fromEntries(Object.entries(current ?? {}).filter(([key]) => !REMOTE_COMPATIBILITY_KEYS.has(key)))
  const editable = Object.fromEntries(Object.entries(input ?? {}).filter(([key]) => REMOTE_COMPATIBILITY_KEYS.has(key)))
  const result = { ...hidden, ...editable }
  return Object.keys(result).length ? result : null
}

export function remoteProviderRouteAllowed(parts: string[], method: string): boolean {
  const id = parts[2]
  if (!id) return method === 'GET' || method === 'POST'
  if (id === ANTIGRAVITY_PROVIDER_ID) {
    if (parts.length !== 4) return false
    if (parts[3] === 'discover') return method === 'POST'
    if (parts[3] === 'update-check') return method === 'GET'
    return false
  }
  if (parts.length === 3) {
    if (['presets', 'auth-status'].includes(id)) return method === 'GET'
    if (id === 'official') return method === 'POST'
    if (id === 'reorder') return method === 'PUT'
    return !RESERVED_PROVIDER_PATHS.has(id) && ['GET', 'PUT', 'DELETE'].includes(method)
  }
  return parts.length === 4 && !RESERVED_PROVIDER_PATHS.has(id) && parts[3] === 'activate' && method === 'POST'
}

export function remoteSettingsRouteAllowed(parts: string[], method: string): boolean {
  return parts.length === 3 && parts[2] === 'user' && ['GET', 'PUT'].includes(method)
}

export function remoteBrowserUseRouteAllowed(parts: string[], method: string): boolean {
  return parts.length === 3 && parts[2] === 'config' && (method === 'GET' || method === 'PUT')
}

export function hasOnlyRemoteBrowserUsePatchKeys(input: Record<string, unknown>): boolean {
  return Object.keys(input).every((key) => REMOTE_BROWSER_USE_WRITE_KEYS.has(key))
}

export function validateRemoteBrowserUseConfigPatch(input: Record<string, unknown>): boolean {
  return Object.entries(input).every(([key, value]) => {
    if (!REMOTE_BROWSER_USE_WRITE_KEYS.has(key)) return false
    if (key === 'enabled') return typeof value === 'boolean'
    if (key === 'preferredTarget') return typeof value === 'string' && REMOTE_BROWSER_USE_TARGETS.has(value)
    if (key === 'consentAcceptedAt') return typeof value === 'string' && value.length <= 80
    return false
  })
}

export function projectRemoteBrowserUseConfig(config: Record<string, unknown>) {
  return pickScalars(config, REMOTE_BROWSER_USE_PUBLIC_KEYS)
}

export function projectRemoteSettings(settings: Record<string, unknown>) {
  return {
    ...Object.fromEntries(READ_SETTINGS.filter(key => ['string', 'boolean', 'number'].includes(typeof settings[key])).map(key => [key, settings[key]])),
    ...(settings.autoQuestion !== undefined
      ? { autoQuestion: normalizeAutoQuestionSettings(settings.autoQuestion) }
      : {}),
  }
}

export function validateRemoteSettingsPatch(input: Record<string, unknown>): boolean {
  return Object.entries(input).every(([key, value]) => {
    if (!WRITE_SETTINGS.has(key)) return false
    if (key === 'language') return typeof value === 'string' && value.length <= 80
    if (key === 'outputStyle') return typeof value === 'string' && ['default', 'Explanatory', 'Learning'].includes(value)
    if (key === 'chatSendBehavior') return value === 'enter' || value === 'modifierEnter'
    if (key === 'autoQuestion') return value !== null && typeof value === 'object' &&
      !Array.isArray(value) && Object.keys(value).length === 2 &&
      Object.keys(value).every((field) => field === 'enabled' || field === 'timeoutMinutes') &&
      typeof (value as Record<string, unknown>).enabled === 'boolean' &&
      AUTO_QUESTION_TIMEOUT_OPTIONS.some((minutes) => minutes === (value as Record<string, unknown>).timeoutMinutes)
    return typeof value === 'boolean'
  })
}

export function projectRemoteProvider(provider: SavedProvider) {
  const publicKeys = [
    'id', 'presetId', 'name', 'authStrategy', 'baseUrl', 'apiFormat', 'runtimeKind', 'models',
    'model1mSupport', 'autoCompactWindow', 'autoCompactPercent', 'modelContextWindows', 'toolSearchEnabled',
    'disableExperimentalBetas', 'supportsNestedToolResultMedia', 'notes',
  ] as const
  return {
    ...Object.fromEntries(publicKeys.filter(key => provider[key] !== undefined).map(key => [key, provider[key]])),
    apiKey: '',
    hasApiKey: !!provider.apiKey,
    // Proxy URLs can include authentication and private endpoints. The phone
    // needs only the mode; an omitted edit retains the desktop's full value.
    ...(provider.proxy ? { proxy: { mode: provider.proxy.mode } } : {}),
    ...(provider.requestCompatibility ? {
      requestCompatibility: Object.fromEntries([...REMOTE_COMPATIBILITY_KEYS].filter(key => provider.requestCompatibility![key] !== undefined).map(key => [key, provider.requestCompatibility![key]])),
    } : {}),
    ...(provider.imageGeneration ? {
      imageGeneration: {
        protocol: provider.imageGeneration.protocol ?? 'openai_images',
        model: provider.imageGeneration.model,
        ...(provider.imageGeneration.baseUrl !== undefined ? { baseUrl: provider.imageGeneration.baseUrl } : {}),
        apiKey: '', hasApiKey: !!provider.imageGeneration.apiKey,
      },
    } : {}),
  }
}

const asRecords = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && !Array.isArray(item)) : []

/** Copies the listed keys whose value is a string, boolean or number; nothing nested survives. */
function pickScalars(source: Record<string, unknown>, keys: readonly string[]) {
  return Object.fromEntries(keys.filter(key => ['string', 'boolean', 'number'].includes(typeof source[key])).map(key => [key, source[key]]))
}

const CONNECTOR_PUBLIC_KEYS = [
  'id', 'displayName', 'description', 'category', 'transport', 'status', 'connection',
  'supported', 'installed', 'enabled', 'accountLabel', 'collection', 'pluginId',
  'source', 'trustState',
] as const

function projectSingleRemoteConnector(connector: Record<string, unknown>) {
  const operation = connector.operation && typeof connector.operation === 'object' && !Array.isArray(connector.operation)
    ? pickScalars(connector.operation as Record<string, unknown>, ['kind', 'phase'])
    : undefined
  return { ...pickScalars(connector, CONNECTOR_PUBLIC_KEYS), ...(operation ? { operation } : {}) }
}

/**
 * `GET /api/connectors` for a paired phone. The phone only shows which services
 * are connected or need attention, so OAuth links (`operation.authUrl`), error
 * text (can carry paths or command output), setup fields, custom connector
 * secrets/env/headers/headersHelper/commands/endpoints/httpApi/skillMarkdown
 * and package metadata stay on the desktop. `operation` shrinks to its kind
 * and phase, which is enough to tell that a setup is in progress.
 */
export function projectRemoteConnectors(body: Record<string, unknown>) {
  if (body.connector && typeof body.connector === 'object' && !Array.isArray(body.connector)) {
    return { connector: projectSingleRemoteConnector(body.connector as Record<string, unknown>) }
  }
  return {
    items: asRecords(body.items).map(projectSingleRemoteConnector),
  }
}

/** `GET /api/workflows`: names and descriptions to run by `/name`; script paths stay on the desktop. */
export function projectRemoteWorkflows(body: Record<string, unknown>) {
  return {
    workflows: asRecords(body.workflows).map(workflow => pickScalars(workflow, ['name', 'description', 'whenToUse', 'source'])),
  }
}

const WORKFLOW_RUN_PUBLIC_KEYS = [
  'runId', 'sessionId', 'workflowName', 'startedAt', 'completedAgents', 'status',
] as const

/** `GET /api/workflows/runs`: omit local desktop `scriptPath`. */
export function projectRemoteWorkflowRuns(body: Record<string, unknown>) {
  return {
    runs: asRecords(body.runs).map(run => pickScalars(run, WORKFLOW_RUN_PUBLIC_KEYS)),
  }
}

const WORKFLOW_RUN_DETAIL_SCALARS = [
  'runId', 'sessionId', 'workflowName', 'startedAt', 'completedAgents', 'status',
  'description', 'error', 'totalTokens', 'totalToolCalls',
] as const

const WORKFLOW_PHASE_META_KEYS = ['title', 'detail', 'model'] as const

/** `GET /api/workflows/runs/:sessionId/:runId`: explicit read-only projection; local paths, scripts and raw logs stay on the desktop. */
export function projectRemoteWorkflowRunDetail(body: Record<string, unknown>) {
  const phases = Array.isArray(body.phases)
    ? asRecords(body.phases).map(phase => pickScalars(phase, WORKFLOW_PHASE_META_KEYS))
    : undefined
  const agents = Array.isArray(body.agents)
    ? asRecords(body.agents).map(agent => ({
        ...pickScalars(agent, ['key', 'agentId']),
        ...('result' in agent ? { result: agent.result } : {}),
      }))
    : undefined
  return {
    ...pickScalars(body, WORKFLOW_RUN_DETAIL_SCALARS),
    ...(phases ? { phases } : {}),
    ...(agents ? { agents } : {}),
    ...(body.result !== undefined ? { result: body.result } : {}),
  }
}

const AGENT_PUBLIC_KEYS = ['agentType', 'description', 'modelDisplay', 'color', 'source', 'isActive'] as const
const projectRemoteAgent = (agent: Record<string, unknown>) => pickScalars(agent, AGENT_PUBLIC_KEYS)

/**
 * `GET /api/agents` and `/api/agents/:name` for a paired native app: the
 * picker needs the type, description and colour. System prompts, definition
 * file paths and tool lists stay on the desktop.
 */
export function projectRemoteAgents(body: Record<string, unknown>) {
  if (body.agent && typeof body.agent === 'object' && !Array.isArray(body.agent)) {
    return { agent: projectRemoteAgent(body.agent as Record<string, unknown>) }
  }
  return {
    activeAgents: asRecords(body.activeAgents).map(projectRemoteAgent),
    allAgents: asRecords(body.allAgents).map(agent => ({
      ...projectRemoteAgent(agent),
      ...pickScalars(agent, ['overriddenBy']),
    })),
  }
}
