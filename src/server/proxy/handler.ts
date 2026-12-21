/**
 * Proxy Handler — protocol-translating reverse proxy for OpenAI-compatible APIs.
 *
 * Receives Anthropic Messages API requests from the CLI, transforms them to
 * OpenAI Chat Completions or Responses API format, forwards to the upstream
 * provider, and transforms the response back to Anthropic format.
 *
 * Derived from cc-switch (https://github.com/farion1231/cc-switch)
 * Original work by Jason Young, MIT License
 */

import { getOpenAIPolicyError } from '../../services/openaiAuth/policyError.js'
import { INVALID_PROVIDER_KEY_HEADER, isInvalidSavedProviderKey } from '../../shared/providerCredentialError.js'
import { inspectProviderUsageError } from '../../shared/providerUsageLimit.js'
import { buildOpenaiEndpoint } from './openaiEndpoint.js'
import { buildBedrockConverseEndpoint } from './bedrockEndpoint.js'
import {
  buildBedrockRequestHeaders,
  buildOpenaiAuthHeaders,
  buildVertexServiceTierHeaders,
  resolveVertexAuthHeaders,
} from './cloudAuth.js'
import {
  buildGeminiEndpoint,
  buildVertexAnthropicEndpoint,
  isVertexAnthropicTarget,
  isVertexEndpointUrl,
} from './geminiEndpoint.js'
import { normalizeAnthropicBaseUrl } from '../../services/api/anthropicBaseUrl.js'
import { buildProviderMediaFetch } from '../../services/api/providerMedia/fetch.js'
import { brotliDecompressSync, createGunzip, createInflate, gunzipSync, inflateSync } from 'node:zlib'

import { ProviderService } from '../services/providerService.js'
import { diagnosticsService } from '../services/diagnosticsService.js'
import type { ProviderAuthStrategy } from '../types/provider.js'
import { resolvePromptCacheKey } from './promptCacheKey.js'
import {
  getOpenAIChatImageContentMode,
  isOpenAIChatImageRejection,
  rememberOpenAIChatTextOnlyModel,
} from './openaiChatImageSupport.js'
import {
  findOpenAIChatReasoningFieldRejection,
  getOpenAIChatUnsupportedReasoningFields,
  rememberOpenAIChatUnsupportedReasoningField,
  type OpenAIChatReasoningField,
} from './openaiChatReasoningFieldSupport.js'
import { anthropicToOpenaiChat, type OpenAIChatImageContentMode } from './transform/anthropicToOpenaiChat.js'
import { anthropicToOpenaiResponses } from './transform/anthropicToOpenaiResponses.js'
import { RequestCompatibilityError, resolveRequestCompatibility, type RequestCompatibilityOptions } from './transform/requestCompatibility.js'
import { ProtocolTraceObserver, observeProtocolStream, type ProtocolTraceTransport } from './protocolTrace.js'
import { OUTPUT_BUDGET_SOURCE_HEADER } from '../../services/api/outputBudget.js'
import { hoistToolResultMediaForCompatibility, shouldHoistNestedToolResultMedia } from './transform/anthropicMediaHoist.js'
import { openaiChatToAnthropic } from './transform/openaiChatToAnthropic.js'
import { openaiResponsesToAnthropic } from './transform/openaiResponsesToAnthropic.js'
import { openaiChatStreamToAnthropic } from './streaming/openaiChatStreamToAnthropic.js'
import { openaiResponsesStreamToAnthropic } from './streaming/openaiResponsesStreamToAnthropic.js'
import { anthropicToGemini, type GeminiRequest } from './transform/anthropicToGemini.js'
import { GeminiUpstreamError, geminiErrorMessage, geminiResponseToAnthropic, geminiStreamToAnthropic } from './streaming/geminiStreamToAnthropic.js'
import { anthropicToBedrockConverse } from './transform/anthropicToBedrockConverse.js'
import { BedrockUpstreamError, bedrockConverseResponseToAnthropic, bedrockConverseStreamToAnthropic } from './streaming/bedrockConverseToAnthropic.js'
import type { AnthropicRequest } from './transform/types.js'
import { getProxyFetchOptions } from '../../utils/proxy.js'
import {
  getNetworkProxyFetchOptions,
  loadNetworkSettings,
  type NetworkSettings,
  resolveProviderNetworkSettings,
} from '../services/networkSettings.js'
import { normalizeModelStringForAPI } from '../../utils/model/model.js'
import {
  createTraceCallId,
  createTraceBodySnapshot,
  TRACE_STREAM_CAPTURE_BYTES,
  traceCaptureService,
  type TraceBodySnapshot,
  type TraceProviderInfo,
} from '../services/traceCaptureService.js'
import { resolveModelReasoningProfile } from '../../shared/modelReasoning.js'
import { resolveModelApiBaseUrl, resolveModelApiRule } from '../../shared/modelApiFormats.js'
import { applyUpstreamHeaders, resolveUpstreamHeaders } from './upstreamHeaders.js'

const providerService = new ProviderService()
const MAX_CREDENTIAL_ERROR_BYTES = 64_000

function formatUpstreamErrorMessage(status: number, text: string): string {
  let detail = text.slice(0, 500)
  if (status === 401 || status === 403 || status === 429) {
    try {
      const payload = JSON.parse(text)
      const classification = inspectProviderUsageError(payload)
      // A quota or credential code can occur after the message. Preserve the
      // envelope so the CLI sees both it and the provider's own words.
      if (text.length <= 64_000 || classification.usageLimit || classification.invalidCredential || isInvalidSavedProviderKey(status, payload)) detail = text
    } catch {
      // Unstructured upstream failures retain the bounded diagnostic text.
    }
  }
  return `Upstream returned HTTP ${status}: ${detail}`
}

type ProxyFetchOptions = ReturnType<typeof getProxyFetchOptions>
// `decompress` is a Bun fetch option absent from the DOM RequestInit type.
type UpstreamRequestInit = RequestInit & ProxyFetchOptions & { decompress?: boolean }
type ProxyTraceContext = {
  sessionId: string
  querySource?: string
  agentId?: string
  provider: TraceProviderInfo
  anthropicRequest: AnthropicRequest
  protocolTrace?: ProtocolTraceObserver
}

const TRACE_RECORDED_ERROR_MARKER = Symbol('cc-haha-trace-recorded-error')

// Per-context dedup for failures that rethrow a value that cannot carry a
// marker (stream errors may be any value, e.g. a string from
// `controller.error('...')`). The marker above still covers Error objects for
// paths that only see object throws.
const recordedTraceErrorContexts = new WeakSet<ProxyTraceContext>()

function markTraceErrorRecorded(error: unknown): void {
  if (error && typeof error === 'object') {
    try {
      Object.defineProperty(error, TRACE_RECORDED_ERROR_MARKER, {
        value: true,
        enumerable: false,
      })
    } catch {
      // Best effort only; proxy error handling must not depend on trace metadata.
    }
  }
}

function wasTraceErrorRecorded(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as Record<symbol, unknown>)[TRACE_RECORDED_ERROR_MARKER])
}

const CLIENT_CLOSED_REQUEST_STATUS = 499

function isAbortLikeError(error: unknown): boolean {
  return (
    (error instanceof Error || (typeof DOMException !== 'undefined' && error instanceof DOMException)) &&
    (error.name === 'AbortError' || error.name === 'TimeoutError')
  )
}

function toAbortError(reason?: unknown, fallbackMessage = 'The operation was aborted.'): Error {
  if (reason instanceof Error) {
    if (reason.name === 'Error') {
      const wrapped = new Error(reason.message)
      wrapped.name = 'AbortError'
      return wrapped
    }
    return reason
  }
  const message = reason !== undefined ? String(reason) : fallbackMessage
  return new DOMException(message, 'AbortError')
}

type UpstreamFetchLease = {
  response: Response
  abortUpstream: (reason?: unknown) => void
  dispose: () => void
}

async function fetchUpstreamWithTimeout(
  url: string,
  init: Omit<UpstreamRequestInit, 'signal'>,
  timeoutMs: number,
  isStream: boolean,
  onRequest?: (body: string, headers: Headers) => void,
  downstreamSignal?: AbortSignal,
): Promise<UpstreamFetchLease> {
  // Convert media only after the protocol transform and final authentication.
  // Observe inference sends (including recovery), never multipart uploads, so
  // completion traces describe the actual upstream request.
  const mediaFetch = buildProviderMediaFetch((async (input, requestInit) => {
    const requestUrl = input instanceof Request ? input.url : String(input)
    if (requestUrl === url && typeof requestInit?.body === 'string') {
      onRequest?.(requestInit.body, new Headers(requestInit.headers))
    }
    return fetch(input, requestInit)
  }) as typeof fetch)
  if (!isStream) {
    const timeoutSignal = AbortSignal.timeout(timeoutMs)
    const signal = downstreamSignal
      ? AbortSignal.any([timeoutSignal, downstreamSignal])
      : timeoutSignal
    const response = await mediaFetch(url, {
      ...init,
      signal,
    })
    return {
      response,
      abortUpstream: () => {},
      dispose: () => {},
    }
  }

  // For streaming requests, the timeout only covers the connection and response
  // headers so long generations are not killed mid-body — while the downstream
  // client's abort signal stays linked until the stream finishes or cancels so
  // Bun closes the upstream socket immediately on user Stop (#1917).
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    timer = null
    controller.abort(new DOMException('The operation timed out.', 'TimeoutError'))
  }, timeoutMs)

  const clearConnectTimeout = () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }

  const onDownstreamAbort = () => {
    clearConnectTimeout()
    if (!controller.signal.aborted) {
      controller.abort(toAbortError(downstreamSignal?.reason))
    }
  }

  if (downstreamSignal?.aborted) {
    onDownstreamAbort()
  } else if (downstreamSignal) {
    downstreamSignal.addEventListener('abort', onDownstreamAbort, { once: true })
  }

  const dispose = () => {
    clearConnectTimeout()
    if (downstreamSignal) {
      downstreamSignal.removeEventListener('abort', onDownstreamAbort)
    }
  }

  const abortUpstream = (reason?: unknown) => {
    dispose()
    if (!controller.signal.aborted) {
      controller.abort(toAbortError(reason))
    }
  }

  try {
    const response = await mediaFetch(url, {
      ...init,
      signal: controller.signal,
    })
    clearConnectTimeout()
    return {
      response,
      abortUpstream,
      dispose,
    }
  } catch (err) {
    dispose()
    throw err
  }
}

export type StreamIdleTimeoutOptions = {
  downstreamSignal?: AbortSignal
  onAbortUpstream?: (reason?: unknown) => void
  onCleanup?: () => void
}

export function withStreamIdleTimeout(
  upstream: ReadableStream<Uint8Array>,
  timeoutMs: number,
  options?: StreamIdleTimeoutOptions,
): ReadableStream<Uint8Array> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let cleanedUp = false

  const clearIdleTimer = () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }

  const cleanup = () => {
    if (cleanedUp) return
    cleanedUp = true
    clearIdleTimer()
    if (options?.downstreamSignal && onDownstreamAbort) {
      options.downstreamSignal.removeEventListener('abort', onDownstreamAbort)
    }
    options?.onCleanup?.()
  }

  let onDownstreamAbort: (() => void) | null = null
  let streamCancelled = false

  return new ReadableStream({
    async start(controller) {
      reader = upstream.getReader()
      let timedOut = false
      let abortedDownstream = false

      if (options?.downstreamSignal) {
        onDownstreamAbort = () => {
          if (abortedDownstream || timedOut || streamCancelled) return
          abortedDownstream = true
          clearIdleTimer()
          const abortErr = toAbortError(options.downstreamSignal?.reason)
          options.onAbortUpstream?.(abortErr)
          cleanup()
          void reader?.cancel(abortErr).catch(() => undefined)
          // Defer controller.error by one microtask: when served by Bun.serve,
          // Bun dispatches req.signal 'abort' and then synchronously cancels
          // Response.body in the same turn; erroring the stream before that
          // synchronous cancel surfaces an uncaught exception from Bun's HTTP sink.
          queueMicrotask(() => {
            if (streamCancelled) return
            try {
              controller.error(abortErr)
            } catch {
              // Stream may already be closed or cancelled.
            }
          })
        }
        if (options.downstreamSignal.aborted) {
          onDownstreamAbort()
          reader?.releaseLock()
          reader = null
          return
        }
        options.downstreamSignal.addEventListener('abort', onDownstreamAbort, { once: true })
      }

      const armIdleTimer = () => {
        clearIdleTimer()
        timer = setTimeout(() => {
          timedOut = true
          const timeoutError = new Error(`Upstream stream idle timeout after ${timeoutMs}ms`)
          options?.onAbortUpstream?.(timeoutError)
          cleanup()
          void reader?.cancel('stream idle timeout').catch(() => undefined)
          controller.error(timeoutError)
        }, timeoutMs)
      }

      try {
        armIdleTimer()
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if (timedOut || abortedDownstream) break

          controller.enqueue(value)
          armIdleTimer()
        }
        cleanup()
        if (!timedOut && !abortedDownstream) controller.close()
      } catch (err) {
        cleanup()
        if (!timedOut && !abortedDownstream) controller.error(err)
      } finally {
        reader?.releaseLock()
        reader = null
      }
    },
    cancel(reason) {
      streamCancelled = true
      options?.onAbortUpstream?.(reason)
      cleanup()
      return reader?.cancel(reason)
    },
  })
}

export async function handleProxyRequest(req: Request, url: URL): Promise<Response> {
  const providerMatch = url.pathname.match(/^\/proxy\/providers\/([^/]+)\/v1\/messages$/)
  const providerId = providerMatch ? decodeURIComponent(providerMatch[1]!) : undefined
  const isActiveProxyPath = url.pathname === '/proxy/v1/messages'

  // Only handle POST /proxy/v1/messages or POST /proxy/providers/:providerId/v1/messages
  if (req.method !== 'POST' || (!isActiveProxyPath && !providerMatch)) {
    return Response.json(
      {
        error: 'Not Found',
        message: 'Proxy only handles POST /proxy/v1/messages and POST /proxy/providers/:providerId/v1/messages',
      },
      { status: 404 },
    )
  }

  // Read active/default provider config or an explicitly-scoped provider config.
  const config = await providerService.getProviderForProxy(providerId)
  if (!config) {
    return Response.json(
      {
        type: 'error',
        error: {
          type: 'invalid_request_error',
          message: providerId
            ? `Provider "${providerId}" is not configured for proxy`
            : 'No active provider configured for proxy',
        },
      },
      { status: 400 },
    )
  }

  // Parse request body (needed by both the anthropic-compatible path and the
  // OpenAI-transforming paths).
  let body: AnthropicRequest
  try {
    body = (await req.json()) as AnthropicRequest
  } catch {
    if (req.signal.aborted) {
      return new Response(null, { status: CLIENT_CLOSED_REQUEST_STATUS })
    }
    return Response.json(
      { type: 'error', error: { type: 'invalid_request_error', message: 'Invalid JSON in request body' } },
      { status: 400 },
    )
  }

  body = {
    ...body,
    model: normalizeModelStringForAPI(body.model),
  }

  const isStream = body.stream === true
  const baseUrl = config.baseUrl.replace(/\/+$/, '')
  const networkSettings = resolveProviderNetworkSettings(await loadNetworkSettings(), config.proxy)
  const traceContext = buildProxyTraceContext(req, config, body)
  const inboundSessionId = req.headers.get('x-claude-code-session-id')
  const promptCacheKey = resolvePromptCacheKey(body, inboundSessionId)
  const requestOptions: RequestCompatibilityOptions = {
    requestCompatibility: config.requestCompatibility,
    budgetSource: req.headers.get(OUTPUT_BUDGET_SOURCE_HEADER) === 'default' ? 'default' : 'explicit',
  }

  // Gateways that bind the wire format to the URL path announce their exceptions
  // on the preset; a model matching no rule keeps the provider's own format.
  // Resolved per request because one provider record can serve several formats.
  const modelApiRule = resolveModelApiRule(config.modelApiFormats, body.model)
  const modelApiFormat = modelApiRule?.apiFormat
  const apiFormat = modelApiFormat ?? config.apiFormat
  const upstreamBaseUrl = resolveModelApiBaseUrl(baseUrl, modelApiRule)
  const upstreamHeaders = resolveUpstreamHeaders(config.upstreamHeaders, { sessionId: inboundSessionId })

  try {
    if (apiFormat === 'anthropic') {
      // Anthropic-format providers normally connect directly to the upstream
      // endpoint (see providerRuntimeEnv). Only providers that explicitly opt out
      // of nested tool-result media (supportsNestedToolResultMedia=false) route
      // through the proxy so images/documents can be lifted out of tool_result
      // before the request reaches an endpoint that would drop them.
      //
      // That reasoning is about the provider's *own* format, so the guard only
      // applies without a per-model override: an OpenAI-format provider whose
      // model routes to anthropic still reaches the proxy, and its upstream is a
      // native Messages endpoint that accepts nested media unchanged.
      if (modelApiFormat === undefined && config.supportsNestedToolResultMedia) {
        return Response.json(
          {
            type: 'error',
            error: {
              type: 'invalid_request_error',
              message: providerId
                ? `Provider "${providerId}" uses anthropic format — proxy not needed`
                : 'Active provider uses anthropic format — proxy not needed',
            },
          },
          { status: 400 },
        )
      }
      const hoistNestedMedia = shouldHoistNestedToolResultMedia({
        providerApiFormat: config.apiFormat,
        resolvedApiFormat: apiFormat,
        supportsNestedToolResultMedia: config.supportsNestedToolResultMedia,
      })
      return await handleAnthropicCompatible(body, upstreamBaseUrl, config.apiKey, config.authStrategy, req.headers, isStream, networkSettings, traceContext, upstreamHeaders, hoistNestedMedia, req.signal)
    }
    if (apiFormat === 'google_vertex') {
      if (isVertexAnthropicTarget(upstreamBaseUrl, body.model)) {
        return await handleVertexAnthropic(
          body,
          upstreamBaseUrl,
          config.apiKey,
          config.authStrategy,
          req.headers,
          isStream,
          networkSettings,
          traceContext,
          requestOptions,
          upstreamHeaders,
          config.supportsNestedToolResultMedia,
          req.signal,
        )
      }
      return await handleGemini(
        body,
        upstreamBaseUrl,
        config.apiKey,
        config.authStrategy === 'api_key',
        isStream,
        networkSettings,
        traceContext,
        requestOptions,
        upstreamHeaders,
        config.supportsNestedToolResultMedia,
        req.signal,
        { isVertex: true, authStrategy: config.authStrategy },
      )
    }
    if (apiFormat === 'gemini') {
      return await handleGemini(
        body,
        upstreamBaseUrl,
        config.apiKey,
        config.authStrategy === 'api_key',
        isStream,
        networkSettings,
        traceContext,
        requestOptions,
        upstreamHeaders,
        config.supportsNestedToolResultMedia,
        req.signal,
        { isVertex: false, authStrategy: config.authStrategy },
      )
    }
    if (apiFormat === 'bedrock_converse') {
      return await handleBedrockConverse(
        body,
        upstreamBaseUrl,
        config.apiKey,
        config.authStrategy === 'api_key',
        isStream,
        networkSettings,
        traceContext,
        requestOptions,
        upstreamHeaders,
        config.supportsNestedToolResultMedia,
        req.signal,
      )
    }
    if (apiFormat === 'openai_chat' || apiFormat === 'azure_openai') {
      return await handleOpenaiChat(
        body,
        upstreamBaseUrl,
        config.apiKey,
        config.authStrategy === 'api_key',
        isStream,
        networkSettings,
        traceContext,
        requestOptions,
        upstreamHeaders,
        undefined,
        new Set(),
        req.signal,
        { forceAzure: apiFormat === 'azure_openai', authStrategy: config.authStrategy },
      )
    }
    return await handleOpenaiResponses(
      body,
      upstreamBaseUrl,
      config.apiKey,
      config.authStrategy === 'api_key',
      isStream,
      networkSettings,
      traceContext,
      promptCacheKey,
      requestOptions,
      upstreamHeaders,
      req.signal,
      config.authStrategy,
    )
  } catch (err) {
    if (traceContext && !wasTraceErrorRecorded(err) && !recordedTraceErrorContexts.has(traceContext)) {
      void recordProxyTrace({
        context: traceContext,
        model: body.model,
        upstreamUrl: upstreamBaseUrl,
        upstreamRequest: null,
        startedAt: new Date().toISOString(),
        startedAtMs: Date.now(),
        error: err,
      }).catch(() => {})
    }
    if (req.signal.aborted) {
      return new Response(null, { status: CLIENT_CLOSED_REQUEST_STATUS })
    }
    console.error('[Proxy] Upstream request failed:', err)
    const policyError = getOpenAIPolicyError(err)
    return Response.json(
      {
        type: 'error',
        error: policyError ? { type: 'permission_error', ...policyError } : {
          type: err instanceof RequestCompatibilityError ? 'invalid_request_error' : 'api_error',
          message: err instanceof Error ? err.message : String(err),
        },
      },
      { status: policyError ? 403 : err instanceof RequestCompatibilityError ? 400 : 502 },
    )
  }
}

/**
 * Build the upstream auth headers for an anthropic-format provider, matching
 * the strategy semantics that providerRuntimeEnv normally encodes into the
 * CLI environment (see buildProviderAuthEnv). An empty key omits the auth
 * header entirely, same as the direct path where the SDK sends no
 * credential rather than an empty one.
 */
function buildAnthropicAuthHeaders(
  apiKey: string,
  authStrategy: ProviderAuthStrategy,
): Record<string, string> {
  switch (authStrategy) {
    case 'auth_token':
    case 'auth_token_empty_api_key':
      return apiKey ? { Authorization: `Bearer ${apiKey}` } : {}
    case 'dual_same_token':
      return apiKey ? { 'x-api-key': apiKey, Authorization: `Bearer ${apiKey}` } : {}
    case 'dual_dummy':
      return { 'x-api-key': 'dummy', Authorization: 'Bearer dummy' }
    case 'api_key':
    default:
      return apiKey ? { 'x-api-key': apiKey } : {}
  }
}

// Connection-management headers that must not be forwarded between hops (they
// describe the client↔proxy hop, not the proxy↔upstream hop). Per RFC 9110 the
// `Connection` header may also name additional connection-specific headers,
// which are added to the deny set dynamically.
const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'proxy-connection',
])

const INTERNAL_CLIENT_HEADERS = new Set([
  OUTPUT_BUDGET_SOURCE_HEADER,
  'x-claude-code-session-id',
  'x-cc-haha-trace-session-id',
  'x-cc-haha-trace-agent-id',
  'x-cc-haha-trace-query-source',
  'x-claude-remote-container-id',
  'x-claude-remote-session-id',
  'x-client-app',
])

function isInternalClientHeader(name: string, value: string): boolean {
  if (INTERNAL_CLIENT_HEADERS.has(name)) return true
  if (name === 'x-app') return value === 'cli'
  return name === 'user-agent' && /^claude-cli\/[^\s]+\s+\(/i.test(value)
}

function hopByHopDenySet(headers: Headers): Set<string> {
  const deny = new Set<string>(HOP_BY_HOP_HEADERS)
  const connection = headers.get('connection')
  if (connection) {
    for (const token of connection.split(',')) {
      const trimmed = token.trim().toLowerCase()
      if (trimmed) deny.add(trimmed)
    }
  }
  return deny
}

/**
 * Copy a response's entity headers minus hop-by-hop headers. The upstream's
 * `Connection`-scoped headers describe the proxy↔upstream hop and must not
 * leak into the proxy↔client hop.
 */
/**
 * Parse a `Content-Encoding` header into the codecs to unwind, in decoding
 * order. `Content-Encoding` lists encodings in application order, so decoding
 * unwinds them in reverse; `identity` is a no-op.
 */
function parseContentEncodings(contentEncoding: string | undefined): string[] {
  return (contentEncoding ?? '')
    .split(',')
    .map(encoding => encoding.trim().toLowerCase())
    .filter(encoding => encoding !== '' && encoding !== 'identity')
    .reverse()
}

/** Codecs the trace decoder can unwind. Anything else (br, zstd, stacked
 * combinations) is marked unavailable instead of decoding raw bytes as UTF-8. */
const SUPPORTED_TRACE_CODECS = new Set(['gzip', 'x-gzip', 'deflate'])

/**
 * Decode captured upstream bytes for trace storage. The passthrough keeps the
 * raw bytes (`decompress: false`) so Content-Encoding/Length stay valid for
 * the client, but the trace should store readable text — decompress a copy
 * when the upstream compressed the body.
 *
 * Unknown encodings (for example `br`) and failed decompression of a known
 * codec are both marked unavailable — trace capture must never fail the
 * request, but it must not store bytes decoded as UTF-8 either.
 */
function decodeTraceBytes(bytes: Uint8Array, contentEncoding: string | undefined): string {
  const encodings = parseContentEncodings(contentEncoding)
  // An unknown codec (br, zstd, …) or a stacked combination cannot be
  // unwound — mark the trace unavailable instead of storing compressed bytes
  // decoded as UTF-8, matching the streaming branch.
  if (encodings.some(codec => !SUPPORTED_TRACE_CODECS.has(codec))) {
    return '[trace body unavailable: unsupported content encoding]'
  }
  // Copy into an ArrayBuffer-backed view: Bun's sync decompressors require
  // Uint8Array<ArrayBuffer> (a view over a non-shared buffer).
  let data: Uint8Array<ArrayBuffer> = new Uint8Array(bytes)
  for (const encoding of encodings) {
    try {
      if (encoding === 'gzip' || encoding === 'x-gzip') {
        data = Bun.gunzipSync(data)
      } else if (encoding === 'deflate') {
        data = Bun.inflateSync(data)
      } else {
        return '[trace body unavailable: unsupported content encoding]'
      }
    } catch {
      // The header names a codec the decoder supports, but the body is not
      // valid for it (corrupt member, truncated stream). Decoding whatever
      // was unwound so far as UTF-8 would store binary garbage — mark the
      // trace unavailable instead.
      return '[trace body unavailable: decompression failed]'
    }
  }
  return new TextDecoder().decode(data)
}

function decodeTraceResponseBody(bytes: ArrayBuffer, headers: Headers | undefined): string {
  return decodeTraceBytes(new Uint8Array(bytes), headers?.get('content-encoding') ?? undefined)
}

function stripHopByHopHeaders(headers: Headers): Headers {
  const deny = hopByHopDenySet(headers)
  const stripped = new Headers()
  for (const [name, value] of headers.entries()) {
    // This assertion is reserved for the local proxy, not the upstream.
    if (!deny.has(name.toLowerCase()) && name.toLowerCase() !== INVALID_PROVIDER_KEY_HEADER) stripped.set(name, value)
  }
  return stripped
}

function decodeCredentialError(bytes: ArrayBuffer, headers: Headers): unknown {
  if (bytes.byteLength > MAX_CREDENTIAL_ERROR_BYTES) return null
  const input = Buffer.from(bytes)
  const encoding = (headers.get('content-encoding') ?? '').trim().toLowerCase()
  const options = { maxOutputLength: MAX_CREDENTIAL_ERROR_BYTES }
  const decoded = encoding === 'gzip' || encoding === 'x-gzip' ? gunzipSync(input, options)
    : encoding === 'deflate' ? inflateSync(input, options)
      : encoding === 'br' ? brotliDecompressSync(input, options)
        : encoding === '' || encoding === 'identity' ? input : null
  if (!decoded || decoded.byteLength > MAX_CREDENTIAL_ERROR_BYTES) return null
  return JSON.parse(decoded.toString('utf8'))
}

/**
 * Forward an Anthropic Messages request to an anthropic-format upstream after
 * lifting media out of nested tool results (provider opted out of nested media).
 * The wire format stays Anthropic; only the media placement changes. Protocol
 * headers and error responses are passed through so SDK classification and
 * retry behavior are preserved.
 */
async function handleAnthropicCompatible(
  body: AnthropicRequest,
  baseUrl: string,
  apiKey: string,
  authStrategy: ProviderAuthStrategy,
  incomingHeaders: Headers,
  isStream: boolean,
  networkSettings: NetworkSettings,
  traceContext: ProxyTraceContext | null,
  upstreamHeaders: Record<string, string> = {},
  hoistNestedMedia = true,
  downstreamSignal?: AbortSignal,
): Promise<Response> {
  // The media hoist is a compatibility rewrite for endpoints that drop media
  // nested in tool_result. A native Messages endpoint accepts it unchanged, so it
  // only runs when the provider actually asked for it.
  let transformed = hoistNestedMedia ? hoistToolResultMediaForCompatibility(body) : body
  const url = `${normalizeAnthropicBaseUrl(baseUrl)}/v1/messages`
  const proxyOptions = getNetworkProxyFetchOptions(networkSettings, url)

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...buildAnthropicAuthHeaders(apiKey, authStrategy),
  }
  // Preserve protocol and custom headers from the incoming request
  // (anthropic-version is required; anthropic-beta and custom headers such as
  // those injected via ANTHROPIC_CUSTOM_HEADERS carry real semantics for the
  // upstream endpoint). Hop-by-hop and auth headers are not forwarded.
  const deny = hopByHopDenySet(incomingHeaders)
  for (const [name, value] of incomingHeaders.entries()) {
    const lower = name.toLowerCase()
    if (deny.has(lower) || isInternalClientHeader(lower, value)) continue
    // The local proxy's authority must not replace the upstream host.
    if (lower === 'host' || lower === 'content-type' || lower === 'content-length') continue
    if (lower === 'x-api-key' || lower === 'authorization') continue
    if (value) headers[name] = value
  }
  // Preset-declared headers go last so they win over the pass-through above —
  // notably the session id, which is internal-client-filtered on the way in and
  // would otherwise never reach a gateway that requires it. The resolver drops
  // anything that would shadow the request framing or its credential.
  applyUpstreamHeaders(headers, upstreamHeaders)

  const traceHeaders = Object.fromEntries(
    Object.entries(headers).map(([name, value]) => {
      const lower = name.toLowerCase()
      return [
        name,
        lower === 'content-type' || lower === 'anthropic-version' || lower === 'anthropic-beta'
          ? value
          : '[redacted]',
      ]
    }),
  )

  const startedAtMs = Date.now()
  const startedAt = new Date(startedAtMs).toISOString()
  const traceCallId = traceContext
    ? startProxyTraceCall({
        context: traceContext,
        model: body.model,
        upstreamUrl: url,
        upstreamRequest: transformed,
        requestHeaders: traceHeaders,
        startedAt,
      })
    : undefined

  // Close the pending trace started above when the upstream call fails, so the
  // caller's unified error handling does not record a second trace for the
  // same request.
  const recordTraceError = (err: unknown): void => {
    if (!traceContext) return
    recordProxyTraceInBackground({
      callId: traceCallId,
      context: traceContext,
      model: body.model,
      upstreamUrl: url,
      upstreamRequest: transformed,
      requestHeaders: traceHeaders,
      startedAt,
      startedAtMs,
      error: err,
    })
    markTraceErrorRecorded(err)
    recordedTraceErrorContexts.add(traceContext)
  }

  let upstreamLease: UpstreamFetchLease
  try {
    const initialRequest = transformed
    const serialized = JSON.stringify(initialRequest)
    upstreamLease = await fetchUpstreamWithTimeout(url, {
      method: 'POST',
      headers,
      body: serialized,
      // Keep the raw bytes: Bun decompresses by default, which would leave a
      // decompressed body behind the upstream Content-Encoding/Length headers
      // when forwarding the response unchanged.
      decompress: false,
      ...proxyOptions,
    }, networkSettings.aiRequestTimeoutMs, isStream, (sentBody, sentHeaders) => {
      // Recovery can restore inline media after a file reference fails.
      transformed = sentBody === serialized ? initialRequest : JSON.parse(sentBody)
      const beta = sentHeaders.get('anthropic-beta')
      if (beta) traceHeaders['anthropic-beta'] = beta
      else delete traceHeaders['anthropic-beta']
    }, downstreamSignal)
  } catch (err) {
    recordTraceError(err)
    if (downstreamSignal?.aborted) {
      return new Response(null, { status: CLIENT_CLOSED_REQUEST_STATUS })
    }
    console.error('[Proxy] Upstream anthropic request failed:', err)
    return Response.json(
      {
        type: 'error',
        error: {
          type: 'api_error',
          message: err instanceof Error ? err.message : String(err),
        },
      },
      { status: 502 },
    )
  }
  const upstream = upstreamLease.response

  try {
    if (!upstream.ok) {
      // Pass the upstream error body and protocol headers through so the SDK
      // keeps error classification (authentication_error, rate_limit_error, …),
      // request_id, and retry-after semantics. A body read failure here closes
      // the pending trace and surfaces to the caller's unified error handling
      // (structured 502) like any other upstream failure.
      const errBody = await upstream.arrayBuffer()
      upstreamLease.dispose()
      const responseHeaders = stripHopByHopHeaders(upstream.headers)
      if (upstream.status === 401 && authStrategy === 'api_key') {
        try {
          const payload = decodeCredentialError(errBody, upstream.headers)
          if (isInvalidSavedProviderKey(upstream.status, payload)) {
            responseHeaders.set(INVALID_PROVIDER_KEY_HEADER, 'true')
            responseHeaders.set('x-should-retry', 'false')
          }
        } catch {
          // Unstructured or undecodable failures keep upstream retry semantics.
        }
      }
      if (traceContext) {
        recordProxyTraceInBackground({
          callId: traceCallId,
          context: traceContext,
          model: body.model,
          upstreamUrl: url,
          upstreamRequest: transformed,
          requestHeaders: traceHeaders,
          startedAt,
          startedAtMs,
          responseStatus: upstream.status,
          upstreamResponseBody: decodeTraceResponseBody(errBody, upstream.headers),
          responseHeaders: upstream.headers,
        })
      }
      return new Response(errBody, {
        status: upstream.status,
        headers: responseHeaders,
      })
    }

    if (isStream) {
      if (!upstream.body) {
        upstreamLease.dispose()
        if (traceContext) {
          recordProxyTraceInBackground({
            callId: traceCallId,
            context: traceContext,
            model: body.model,
            upstreamUrl: url,
            upstreamRequest: transformed,
            requestHeaders: traceHeaders,
            startedAt,
            startedAtMs,
            error: new Error('Upstream returned no body for stream'),
          })
        }
        return Response.json(
          { type: 'error', error: { type: 'api_error', message: 'Upstream returned no body for stream' } },
          { status: 502 },
        )
      }
      // Keep SSE framing headers while passing through request/rate-limit
      // metadata from the upstream (request_id, ratelimit-*, custom headers).
      const responseHeaders = stripHopByHopHeaders(upstream.headers)
      responseHeaders.set('Content-Type', 'text/event-stream')
      responseHeaders.set('Cache-Control', 'no-cache')
      responseHeaders.set('Connection', 'keep-alive')
      const anthropicStream = withStreamIdleTimeout(upstream.body, networkSettings.aiRequestTimeoutMs, {
        downstreamSignal,
        onAbortUpstream: upstreamLease.abortUpstream,
        onCleanup: upstreamLease.dispose,
      })
      const tracedStream = traceContext
        ? captureTraceStream(anthropicStream, async (bodySnapshot, error, protocolTraceEnd) => {
            await recordProxyTrace({
              callId: traceCallId,
              context: traceContext,
              model: body.model,
              upstreamUrl: url,
              upstreamRequest: transformed,
              requestHeaders: traceHeaders,
              startedAt,
              startedAtMs,
              responseStatus: 200,
              responseBodySnapshot: bodySnapshot,
              protocolTraceEnd,
              responseHeaders: upstream.headers,
              ...(error ? { error } : {}),
            })
          }, upstream.headers.get('content-encoding') ?? undefined, downstreamSignal)
        : anthropicStream
      return new Response(tracedStream, {
        status: 200,
        headers: responseHeaders,
      })
    }

    // Byte-for-byte passthrough: re-serializing the body would invalidate
    // Content-Length/ETag entity headers from the upstream.
    const responseBody = await upstream.arrayBuffer()
    upstreamLease.dispose()
    if (traceContext) {
      recordProxyTraceInBackground({
        callId: traceCallId,
        context: traceContext,
        model: body.model,
        upstreamUrl: url,
        upstreamRequest: transformed,
        requestHeaders: traceHeaders,
        startedAt,
        startedAtMs,
        responseStatus: upstream.status,
        upstreamResponseBody: decodeTraceResponseBody(responseBody, upstream.headers),
        responseHeaders: upstream.headers,
      })
    }
    return new Response(responseBody, {
      status: upstream.status,
      headers: stripHopByHopHeaders(upstream.headers),
    })
  } catch (err) {
    upstreamLease.dispose()
    // A body read failure closes the pending trace with the original call id
    // (so no trace stays pending and no second trace is created), then
    // rethrows so the caller returns the same structured 502 as any other
    // upstream failure.
    recordTraceError(err)
    throw err
  }
}

async function handleOpenaiChat(
  body: AnthropicRequest,
  baseUrl: string,
  apiKey: string,
  isSavedApiKey: boolean,
  isStream: boolean,
  networkSettings: NetworkSettings,
  traceContext: ProxyTraceContext | null,
  requestOptions: RequestCompatibilityOptions = {},
  upstreamHeaders: Record<string, string> = {},
  imageContentModeOverride?: OpenAIChatImageContentMode,
  rejectedReasoningFields: ReadonlySet<OpenAIChatReasoningField> = new Set(),
  downstreamSignal?: AbortSignal,
  options?: { forceAzure?: boolean; authStrategy?: ProviderAuthStrategy },
): Promise<Response> {
  const forceAzure = options?.forceAzure === true
  const protocol = forceAzure ? 'azure_openai' : 'openai_chat'
  const knownDeepSeekHost = shouldUseDeepSeekReasoningCompat(baseUrl)
  const reasoningProfile = resolveModelReasoningProfile(body.model, protocol)
  const url = buildOpenaiEndpoint(baseUrl, 'chat/completions', {
    modelId: body.model,
    forceAzure,
  })
  const imageContentMode = imageContentModeOverride ?? getOpenAIChatImageContentMode(url, body.model)
  const unsupportedReasoningFields = new Set([
    ...getOpenAIChatUnsupportedReasoningFields(url, body.model),
    ...rejectedReasoningFields,
  ])
  let transformed = anthropicToOpenaiChat(body, {
    ...requestOptions,
    protocol,
    roundTripReasoningContent: knownDeepSeekHost || reasoningProfile?.family === 'deepseek-v4',
    passThinkingToggle: knownDeepSeekHost && !unsupportedReasoningFields.has('thinking'),
    passReasoningEffort: !unsupportedReasoningFields.has('reasoning_effort'),
    imageContentMode,
  })
  if (traceContext) {
    traceContext.protocolTrace = new ProtocolTraceObserver(protocol, transformed,
      resolveRequestCompatibility(body, { ...requestOptions, protocol }).outputBudget)
  }
  // Preset-declared headers first: credentials are applied last so a preset can
  // never shadow the credential, and the resolver already drops framing headers.
  const upstreamRequestHeaders: Record<string, string> = {}
  applyUpstreamHeaders(upstreamRequestHeaders, upstreamHeaders)
  upstreamRequestHeaders['Content-Type'] = 'application/json'
  Object.assign(upstreamRequestHeaders, buildOpenaiAuthHeaders({
    url,
    apiKey,
    authStrategy: options?.authStrategy,
    forceAzure,
  }))
  const proxyOptions = getNetworkProxyFetchOptions(networkSettings, url)
  const startedAtMs = Date.now()
  const startedAt = new Date(startedAtMs).toISOString()
  const traceCallId = traceContext
    ? startProxyTraceCall({
        context: traceContext,
        model: body.model,
        upstreamUrl: url,
        upstreamRequest: transformed,
        requestHeaders: upstreamRequestHeaders,
        startedAt,
      })
    : undefined

  let upstreamLease: UpstreamFetchLease
  try {
    const initialRequest = transformed
    const serialized = JSON.stringify(initialRequest)
    upstreamLease = await fetchUpstreamWithTimeout(url, {
      method: 'POST',
      headers: upstreamRequestHeaders,
      body: serialized,
      ...proxyOptions,
    }, networkSettings.aiRequestTimeoutMs, isStream, sentBody => {
      transformed = sentBody === serialized ? initialRequest : JSON.parse(sentBody)
    }, downstreamSignal)
  } catch (err) {
    if (traceContext) {
      recordProxyTraceInBackground({
        callId: traceCallId,
        context: traceContext,
        model: body.model,
        upstreamUrl: url,
        upstreamRequest: transformed,
        requestHeaders: upstreamRequestHeaders,
        startedAt,
        startedAtMs,
        error: err,
      })
      markTraceErrorRecorded(err)
    }
    throw err
  }
  const upstream = upstreamLease.response

  if (!upstream.ok) {
    const errText = await upstream.text().catch(() => '')
    upstreamLease.dispose()
    if (!downstreamSignal?.aborted && imageContentMode === 'vision' && isOpenAIChatImageRejection(upstream.status, errText, transformed)) {
      // The upstream refused the request before generating anything, so the
      // client has seen no output and resending is safe. The model is only
      // remembered once the same request succeeds without images, so an
      // unrelated failure of the resend cannot disable images for good.
      if (traceContext) {
        recordProxyTraceInBackground({
          context: traceContext,
          callId: traceCallId,
          model: body.model,
          upstreamUrl: url,
          upstreamRequest: transformed,
          requestHeaders: upstreamRequestHeaders,
          startedAt,
          startedAtMs,
          responseStatus: upstream.status,
          upstreamResponseBody: errText,
          responseHeaders: upstream.headers,
        })
      }
      const resent = await handleOpenaiChat(
        body, baseUrl, apiKey, isSavedApiKey, isStream, networkSettings, traceContext, requestOptions, upstreamHeaders, 'text_only',
        unsupportedReasoningFields, downstreamSignal, options,
      )
      if (resent.ok) {
        rememberOpenAIChatTextOnlyModel(url, body.model)
        void diagnosticsService.recordEvent({
          type: 'openai_chat_image_input_disabled',
          severity: 'info',
          summary: `Upstream rejected image input for ${body.model}; images are omitted for this model for 30 minutes`,
          details: { model: body.model, upstreamUrl: url, httpStatus: upstream.status, upstreamError: errText.slice(0, 500) },
        })
      }
      return resent
    }
    const rejectedField = findOpenAIChatReasoningFieldRejection(upstream.status, errText, transformed)
    if (!downstreamSignal?.aborted && rejectedField && !unsupportedReasoningFields.has(rejectedField)) {
      // Same contract as the image fallback: the upstream refused the request
      // before generating anything, and the field is only remembered once the
      // resend without it succeeds.
      if (traceContext) {
        recordProxyTraceInBackground({
          context: traceContext,
          callId: traceCallId,
          model: body.model,
          upstreamUrl: url,
          upstreamRequest: transformed,
          requestHeaders: upstreamRequestHeaders,
          startedAt,
          startedAtMs,
          responseStatus: upstream.status,
          upstreamResponseBody: errText,
          responseHeaders: upstream.headers,
        })
      }
      const resent = await handleOpenaiChat(
        body, baseUrl, apiKey, isSavedApiKey, isStream, networkSettings, traceContext, requestOptions, upstreamHeaders,
        imageContentMode, new Set([...unsupportedReasoningFields, rejectedField]), downstreamSignal, options,
      )
      if (resent.ok) {
        rememberOpenAIChatUnsupportedReasoningField(url, body.model, rejectedField)
        void diagnosticsService.recordEvent({
          type: 'openai_chat_reasoning_field_disabled',
          severity: 'info',
          summary: `Upstream rejected ${rejectedField} for ${body.model}; it is omitted for this model for 30 minutes`,
          details: { model: body.model, field: rejectedField, upstreamUrl: url, httpStatus: upstream.status, upstreamError: errText.slice(0, 500) },
        })
      }
      return resent
    }
    let policyError = null
    let invalidProviderKey = false
    try {
      const payload = JSON.parse(errText)
      policyError = getOpenAIPolicyError(payload)
      invalidProviderKey = isSavedApiKey && !policyError && isInvalidSavedProviderKey(upstream.status, payload)
    } catch {
      // Unstructured upstream failures keep their existing error classification.
    }
    const errorBody = {
      type: 'error',
      error: policyError ? { type: 'permission_error', ...policyError } : {
        type: 'api_error',
        message: formatUpstreamErrorMessage(upstream.status, errText),
      },
    }
    if (traceContext) {
      recordProxyTraceInBackground({
        context: traceContext,
        callId: traceCallId,
        model: body.model,
        upstreamUrl: url,
        upstreamRequest: transformed,
        requestHeaders: upstreamRequestHeaders,
        startedAt,
        startedAtMs,
        responseStatus: upstream.status,
        upstreamResponseBody: errText,
        anthropicResponseBody: errorBody,
        responseHeaders: upstream.headers,
      })
    }
    return Response.json(
      errorBody,
      {
        status: policyError ? 403 : upstream.status,
        ...(invalidProviderKey && { headers: { [INVALID_PROVIDER_KEY_HEADER]: 'true', 'x-should-retry': 'false' } }),
      },
    )
  }

  if (isStream) {
    if (!upstream.body) {
      upstreamLease.dispose()
      if (traceContext) {
        recordProxyTraceInBackground({
          callId: traceCallId,
          context: traceContext,
          model: body.model,
          upstreamUrl: url,
          upstreamRequest: transformed,
          requestHeaders: upstreamRequestHeaders,
          startedAt,
          startedAtMs,
          error: new Error('Upstream returned no body for stream'),
        })
      }
      return Response.json(
        { type: 'error', error: { type: 'api_error', message: 'Upstream returned no body for stream' } },
        { status: 502 },
      )
    }
    const upstreamBody = withStreamIdleTimeout(upstream.body, networkSettings.aiRequestTimeoutMs, {
      downstreamSignal,
      onAbortUpstream: upstreamLease.abortUpstream,
      onCleanup: upstreamLease.dispose,
    })
    const observedBody = traceContext?.protocolTrace
      ? observeProtocolStream(upstreamBody, traceContext.protocolTrace, downstreamSignal) : upstreamBody
    const anthropicStream = openaiChatStreamToAnthropic(observedBody, body.model)
    const tracedStream = traceContext
      ? captureTraceStream(anthropicStream, async (bodySnapshot, error, protocolTraceEnd) => {
          await recordProxyTrace({
            callId: traceCallId,
            context: traceContext,
            model: body.model,
            upstreamUrl: url,
            upstreamRequest: transformed,
            requestHeaders: upstreamRequestHeaders,
            startedAt,
            startedAtMs,
            responseStatus: 200,
            responseBodySnapshot: bodySnapshot,
            protocolTraceEnd,
            responseHeaders: upstream.headers,
            ...(error ? { error } : {}),
          })
        }, undefined, downstreamSignal)
      : anthropicStream
    return new Response(tracedStream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      },
    })
  }

  // Non-streaming
  let responseBody: any
  try {
    responseBody = await upstream.json()
  } catch (err) {
    if (traceContext) {
      recordProxyTraceInBackground({
        callId: traceCallId,
        context: traceContext,
        model: body.model,
        upstreamUrl: url,
        upstreamRequest: transformed,
        requestHeaders: upstreamRequestHeaders,
        startedAt,
        startedAtMs,
        error: err,
      })
      markTraceErrorRecorded(err)
    }
    throw err
  } finally {
    upstreamLease.dispose()
  }
  const policyError = getOpenAIPolicyError(responseBody)
  const anthropicResponse = policyError
    ? { type: 'error', error: { type: 'permission_error', ...policyError } }
    : openaiChatToAnthropic(responseBody, body.model)
  if (traceContext) {
    recordProxyTraceInBackground({
      callId: traceCallId,
      context: traceContext,
      model: body.model,
      upstreamUrl: url,
      upstreamRequest: transformed,
      requestHeaders: upstreamRequestHeaders,
      startedAt,
      startedAtMs,
      responseStatus: 200,
      upstreamResponseBody: responseBody,
      anthropicResponseBody: anthropicResponse,
      responseHeaders: upstream.headers,
    })
  }
  return Response.json(anthropicResponse, { status: policyError ? 403 : 200 })
}

function shouldUseDeepSeekReasoningCompat(baseUrl: string): boolean {
  return (
    /(^|[./-])deepseek([./-]|$)/i.test(baseUrl) ||
    /(^|[./-])opencode\.ai([:/]|$)/i.test(baseUrl)
  )
}

async function handleOpenaiResponses(
  body: AnthropicRequest,
  baseUrl: string,
  apiKey: string,
  isSavedApiKey: boolean,
  isStream: boolean,
  networkSettings: NetworkSettings,
  traceContext: ProxyTraceContext | null,
  promptCacheKey?: string,
  requestOptions: RequestCompatibilityOptions = {},
  upstreamHeaders: Record<string, string> = {},
  downstreamSignal?: AbortSignal,
  authStrategy?: ProviderAuthStrategy,
): Promise<Response> {
  let transformed = anthropicToOpenaiResponses(body, { ...requestOptions, cacheKey: promptCacheKey })
  if (traceContext) {
    traceContext.protocolTrace = new ProtocolTraceObserver('openai_responses', transformed,
      resolveRequestCompatibility(body, { ...requestOptions, protocol: 'openai_responses' }).outputBudget)
  }
  const url = buildOpenaiEndpoint(baseUrl, 'responses', { modelId: body.model })
  // Preset-declared headers first: credentials are applied last so a preset can
  // never shadow the credential, and the resolver already drops framing headers.
  const upstreamRequestHeaders: Record<string, string> = {}
  applyUpstreamHeaders(upstreamRequestHeaders, upstreamHeaders)
  upstreamRequestHeaders['Content-Type'] = 'application/json'
  Object.assign(upstreamRequestHeaders, buildOpenaiAuthHeaders({
    url,
    apiKey,
    authStrategy,
  }))
  const proxyOptions = getNetworkProxyFetchOptions(networkSettings, url)
  const startedAtMs = Date.now()
  const startedAt = new Date(startedAtMs).toISOString()
  const traceCallId = traceContext
    ? startProxyTraceCall({
        context: traceContext,
        model: body.model,
        upstreamUrl: url,
        upstreamRequest: transformed,
        requestHeaders: upstreamRequestHeaders,
        startedAt,
      })
    : undefined

  let upstreamLease: UpstreamFetchLease
  try {
    const initialRequest = transformed
    const serialized = JSON.stringify(initialRequest)
    upstreamLease = await fetchUpstreamWithTimeout(url, {
      method: 'POST',
      headers: upstreamRequestHeaders,
      body: serialized,
      ...proxyOptions,
    }, networkSettings.aiRequestTimeoutMs, isStream, sentBody => {
      transformed = sentBody === serialized ? initialRequest : JSON.parse(sentBody)
    }, downstreamSignal)
  } catch (err) {
    if (traceContext) {
      recordProxyTraceInBackground({
        callId: traceCallId,
        context: traceContext,
        model: body.model,
        upstreamUrl: url,
        upstreamRequest: transformed,
        requestHeaders: upstreamRequestHeaders,
        startedAt,
        startedAtMs,
        error: err,
      })
      markTraceErrorRecorded(err)
    }
    throw err
  }
  const upstream = upstreamLease.response

  if (!upstream.ok) {
    const errText = await upstream.text().catch(() => '')
    upstreamLease.dispose()
    let policyError = null
    let invalidProviderKey = false
    try {
      const payload = JSON.parse(errText)
      policyError = getOpenAIPolicyError(payload)
      invalidProviderKey = isSavedApiKey && !policyError && isInvalidSavedProviderKey(upstream.status, payload)
    } catch {
      // Unstructured upstream failures keep their existing error classification.
    }
    const errorBody = {
      type: 'error',
      error: policyError ? { type: 'permission_error', ...policyError } : {
        type: 'api_error',
        message: formatUpstreamErrorMessage(upstream.status, errText),
      },
    }
    if (traceContext) {
      recordProxyTraceInBackground({
        context: traceContext,
        callId: traceCallId,
        model: body.model,
        upstreamUrl: url,
        upstreamRequest: transformed,
        requestHeaders: upstreamRequestHeaders,
        startedAt,
        startedAtMs,
        responseStatus: upstream.status,
        upstreamResponseBody: errText,
        anthropicResponseBody: errorBody,
        responseHeaders: upstream.headers,
      })
    }
    return Response.json(
      errorBody,
      {
        status: policyError ? 403 : upstream.status,
        ...(invalidProviderKey && { headers: { [INVALID_PROVIDER_KEY_HEADER]: 'true', 'x-should-retry': 'false' } }),
      },
    )
  }

  if (isStream) {
    if (!upstream.body) {
      upstreamLease.dispose()
      if (traceContext) {
        recordProxyTraceInBackground({
          callId: traceCallId,
          context: traceContext,
          model: body.model,
          upstreamUrl: url,
          upstreamRequest: transformed,
          requestHeaders: upstreamRequestHeaders,
          startedAt,
          startedAtMs,
          error: new Error('Upstream returned no body for stream'),
        })
      }
      return Response.json(
        { type: 'error', error: { type: 'api_error', message: 'Upstream returned no body for stream' } },
        { status: 502 },
      )
    }
    const upstreamBody = withStreamIdleTimeout(upstream.body, networkSettings.aiRequestTimeoutMs, {
      downstreamSignal,
      onAbortUpstream: upstreamLease.abortUpstream,
      onCleanup: upstreamLease.dispose,
    })
    const observedBody = traceContext?.protocolTrace
      ? observeProtocolStream(upstreamBody, traceContext.protocolTrace, downstreamSignal) : upstreamBody
    const anthropicStream = openaiResponsesStreamToAnthropic(observedBody, body.model)
    const tracedStream = traceContext
      ? captureTraceStream(anthropicStream, async (bodySnapshot, error, protocolTraceEnd) => {
          await recordProxyTrace({
            callId: traceCallId,
            context: traceContext,
            model: body.model,
            upstreamUrl: url,
            upstreamRequest: transformed,
            requestHeaders: upstreamRequestHeaders,
            startedAt,
            startedAtMs,
            responseStatus: 200,
            responseBodySnapshot: bodySnapshot,
            protocolTraceEnd,
            responseHeaders: upstream.headers,
            ...(error ? { error } : {}),
          })
        }, undefined, downstreamSignal)
      : anthropicStream
    return new Response(tracedStream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      },
    })
  }

  // Non-streaming
  let responseBody: any
  try {
    responseBody = await upstream.json()
  } catch (err) {
    if (traceContext) {
      recordProxyTraceInBackground({
        callId: traceCallId,
        context: traceContext,
        model: body.model,
        upstreamUrl: url,
        upstreamRequest: transformed,
        requestHeaders: upstreamRequestHeaders,
        startedAt,
        startedAtMs,
        error: err,
      })
      markTraceErrorRecorded(err)
    }
    throw err
  } finally {
    upstreamLease.dispose()
  }
  const policyError = getOpenAIPolicyError(responseBody)
  const anthropicResponse = policyError
    ? { type: 'error', error: { type: 'permission_error', ...policyError } }
    : openaiResponsesToAnthropic(responseBody, body.model)
  if (traceContext) {
    recordProxyTraceInBackground({
      callId: traceCallId,
      context: traceContext,
      model: body.model,
      upstreamUrl: url,
      upstreamRequest: transformed,
      requestHeaders: upstreamRequestHeaders,
      startedAt,
      startedAtMs,
      responseStatus: 200,
      upstreamResponseBody: responseBody,
      anthropicResponseBody: anthropicResponse,
      responseHeaders: upstream.headers,
    })
  }
  return Response.json(anthropicResponse, { status: policyError ? 403 : 200 })
}

/**
 * Google `generateContent` proxy handler (standalone Gemini providers and
 * multi-protocol gateways). A response Gemini splits across requests is
 * followed here by resending the same body with the continuation token, so the
 * client still receives one message.
 */
async function handleGemini(
  body: AnthropicRequest,
  baseUrl: string,
  apiKey: string,
  isSavedApiKey: boolean,
  isStream: boolean,
  networkSettings: NetworkSettings,
  traceContext: ProxyTraceContext | null,
  requestOptions: RequestCompatibilityOptions = {},
  upstreamHeaders: Record<string, string> = {},
  supportsNestedToolResultMedia = true,
  downstreamSignal?: AbortSignal,
  options?: { isVertex?: boolean; authStrategy?: ProviderAuthStrategy },
): Promise<Response> {
  const isVertex = options?.isVertex === true || isVertexEndpointUrl(baseUrl)
  const protocol = options?.isVertex ? 'google_vertex' : 'gemini'
  const transformed = anthropicToGemini(body, {
    ...requestOptions,
    supportsNestedToolResultMedia,
    isVertex,
  })
  if (traceContext) {
    traceContext.protocolTrace = new ProtocolTraceObserver(
      protocol,
      transformed,
      resolveRequestCompatibility(body, { ...requestOptions, protocol }).outputBudget,
    )
  }
  const url = buildGeminiEndpoint(baseUrl, body.model, isStream, { isVertex })
  // Preset-declared headers first, so credentials and service-tier headers win.
  const upstreamRequestHeaders: Record<string, string> = {}
  applyUpstreamHeaders(upstreamRequestHeaders, upstreamHeaders)
  applyUpstreamHeaders(upstreamRequestHeaders, { 'Content-Type': 'application/json' })
  if (isVertex) {
    applyUpstreamHeaders(
      upstreamRequestHeaders,
      buildVertexServiceTierHeaders(requestOptions.requestCompatibility?.serviceTier),
    )
    const authHeaders = await resolveVertexAuthHeaders(apiKey, options?.authStrategy, baseUrl)
    applyUpstreamHeaders(upstreamRequestHeaders, authHeaders)
  } else if (apiKey) {
    applyUpstreamHeaders(upstreamRequestHeaders, { 'x-goog-api-key': apiKey })
  }
  const proxyOptions = getNetworkProxyFetchOptions(networkSettings, url)
  const send = (request: GeminiRequest) => fetchUpstreamWithTimeout(url, {
    method: 'POST',
    headers: upstreamRequestHeaders,
    body: JSON.stringify(request),
    ...proxyOptions,
  }, networkSettings.aiRequestTimeoutMs, isStream, undefined, downstreamSignal)
  const startedAtMs = Date.now()
  const startedAt = new Date(startedAtMs).toISOString()
  const traceCallId = traceContext
    ? startProxyTraceCall({
        context: traceContext,
        model: body.model,
        upstreamUrl: url,
        upstreamRequest: transformed,
        requestHeaders: upstreamRequestHeaders,
        startedAt,
      })
    : undefined
  const trace = (fields: Partial<RecordProxyTraceInput>) => {
    if (!traceContext) return
    recordProxyTraceInBackground({
      callId: traceCallId,
      context: traceContext,
      model: body.model,
      upstreamUrl: url,
      upstreamRequest: transformed,
      requestHeaders: upstreamRequestHeaders,
      startedAt,
      startedAtMs,
      ...fields,
    })
  }

  let upstreamLease: UpstreamFetchLease
  try {
    upstreamLease = await send(transformed)
  } catch (err) {
    trace({ error: err })
    if (traceContext) markTraceErrorRecorded(err)
    throw err
  }
  const upstream = upstreamLease.response

  if (!upstream.ok) {
    const errText = await upstream.text().catch(() => '')
    upstreamLease.dispose()
    let invalidProviderKey = false
    if (isSavedApiKey && upstream.status === 401 && errText.length <= MAX_CREDENTIAL_ERROR_BYTES) {
      try {
        invalidProviderKey = isInvalidSavedProviderKey(upstream.status, JSON.parse(errText))
      } catch {
        // Unstructured upstream failures keep their existing retry behavior.
      }
    }
    const errorBody = {
      type: 'error',
      error: { type: 'api_error', message: formatUpstreamErrorMessage(upstream.status, errText) },
    }
    trace({
      responseStatus: upstream.status,
      upstreamResponseBody: errText,
      anthropicResponseBody: errorBody,
      responseHeaders: upstream.headers,
    })
    return Response.json(errorBody, {
      status: upstream.status,
      ...(invalidProviderKey && { headers: { [INVALID_PROVIDER_KEY_HEADER]: 'true', 'x-should-retry': 'false' } }),
    })
  }

  // Only the first request is traced; continuations carry the same body plus a token.
  const resend = async (continuationToken: string): Promise<UpstreamFetchLease> => {
    const lease = await send({ ...transformed, continuationToken })
    if (lease.response.ok) return lease
    const errText = await lease.response.text().catch(() => '')
    lease.dispose()
    let message: string | undefined
    try {
      message = geminiErrorMessage(JSON.parse(errText))
    } catch {
      // An unstructured failure keeps its raw text below.
    }
    throw new GeminiUpstreamError(
      `Gemini continuation returned HTTP ${lease.response.status}: ${(message ?? errText).slice(0, 500)}`,
      lease.response.status,
    )
  }

  if (isStream) {
    if (!upstream.body) {
      upstreamLease.dispose()
      trace({ error: new Error('Upstream returned no body for stream') })
      return Response.json(
        { type: 'error', error: { type: 'api_error', message: 'Upstream returned no body for stream' } },
        { status: 502 },
      )
    }
    const idle = (lease: UpstreamFetchLease) =>
      withStreamIdleTimeout(lease.response.body!, networkSettings.aiRequestTimeoutMs, {
        downstreamSignal,
        onAbortUpstream: lease.abortUpstream,
        onCleanup: lease.dispose,
      })
    const initialBody = idle(upstreamLease)
    const observedBody = traceContext?.protocolTrace
      ? observeProtocolStream(initialBody, traceContext.protocolTrace, downstreamSignal)
      : initialBody
    const anthropicStream = geminiStreamToAnthropic(observedBody, body.model, async (token) => {
      const lease = await resend(token)
      if (!lease.response.body) {
        lease.dispose()
        throw new GeminiUpstreamError('Gemini continuation returned no body for stream')
      }
      return idle(lease)
    })
    const tracedStream = traceContext
      ? captureTraceStream(anthropicStream, async (bodySnapshot, error, protocolTraceEnd) => {
          await recordProxyTrace({
            callId: traceCallId,
            context: traceContext,
            model: body.model,
            upstreamUrl: url,
            upstreamRequest: transformed,
            requestHeaders: upstreamRequestHeaders,
            startedAt,
            startedAtMs,
            responseStatus: 200,
            responseBodySnapshot: bodySnapshot,
            protocolTraceEnd,
            responseHeaders: upstream.headers,
            ...(error ? { error } : {}),
          })
        }, undefined, downstreamSignal)
      : anthropicStream
    return new Response(tracedStream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      },
    })
  }

  // Non-streaming
  let responseBody: any
  try {
    responseBody = await upstream.json()
  } catch (err) {
    trace({ error: err })
    if (traceContext) markTraceErrorRecorded(err)
    throw err
  } finally {
    upstreamLease.dispose()
  }
  let anthropicResponse: unknown
  let status = 200
  try {
    anthropicResponse = await geminiResponseToAnthropic(
      responseBody,
      body.model,
      async token => {
        const lease = await resend(token)
        try {
          return await lease.response.json()
        } finally {
          lease.dispose()
        }
      },
    )
  } catch (err) {
    if (!(err instanceof GeminiUpstreamError)) throw err
    status = err.status ?? 502
    anthropicResponse = { type: 'error', error: { type: 'api_error', message: err.message } }
  }
  trace({
    responseStatus: status,
    upstreamResponseBody: responseBody,
    anthropicResponseBody: anthropicResponse,
    responseHeaders: upstream.headers,
  })
  return Response.json(anthropicResponse, { status })
}

/**
 * Google Vertex AI Anthropic (`rawPredict` / `streamRawPredict`) proxy handler.
 *
 * Follows `@ai-sdk/google-vertex/anthropic`: strips `model` from the Messages
 * payload, injects `anthropic_version: 'vertex-2023-10-16'`, authenticates via
 * GCP Vertex OAuth2 / Service Account JSON / ADC, and forwards Anthropic SSE /
 * JSON responses natively.
 */
async function handleVertexAnthropic(
  body: AnthropicRequest,
  baseUrl: string,
  apiKey: string,
  authStrategy: ProviderAuthStrategy,
  incomingHeaders: Headers,
  isStream: boolean,
  networkSettings: NetworkSettings,
  traceContext: ProxyTraceContext | null,
  requestOptions: RequestCompatibilityOptions = {},
  upstreamHeaders: Record<string, string> = {},
  supportsNestedToolResultMedia = true,
  downstreamSignal?: AbortSignal,
): Promise<Response> {
  const prepared = supportsNestedToolResultMedia === false
    ? hoistToolResultMediaForCompatibility(body)
    : body
  const { model: _model, ...rest } = prepared
  const transformed: Record<string, unknown> = {
    ...rest,
    anthropic_version: 'vertex-2023-10-16',
  }
  const url = buildVertexAnthropicEndpoint(baseUrl, body.model, isStream)
  const proxyOptions = getNetworkProxyFetchOptions(networkSettings, url)

  const headers: Record<string, string> = {}
  const deny = hopByHopDenySet(incomingHeaders)
  for (const [name, value] of incomingHeaders.entries()) {
    const lower = name.toLowerCase()
    if (deny.has(lower) || isInternalClientHeader(lower, value)) continue
    if (lower === 'host' || lower === 'content-type' || lower === 'content-length') continue
    if (
      lower === 'x-api-key' ||
      lower === 'authorization' ||
      lower === 'anthropic-version' ||
      lower === 'x-goog-api-key' ||
      lower === 'x-vertex-ai-llm-request-type' ||
      lower === 'x-vertex-ai-llm-shared-request-type'
    ) continue
    if (value) headers[name] = value
  }
  applyUpstreamHeaders(headers, upstreamHeaders)
  applyUpstreamHeaders(headers, { 'Content-Type': 'application/json' })
  applyUpstreamHeaders(
    headers,
    buildVertexServiceTierHeaders(requestOptions.requestCompatibility?.serviceTier),
  )
  applyUpstreamHeaders(headers, await resolveVertexAuthHeaders(apiKey, authStrategy, baseUrl))

  const traceHeaders = Object.fromEntries(
    Object.entries(headers).map(([name, value]) => {
      const lower = name.toLowerCase()
      return [
        name,
        lower === 'content-type' ||
        lower === 'anthropic-version' ||
        lower === 'anthropic-beta' ||
        lower === 'x-vertex-ai-llm-request-type' ||
        lower === 'x-vertex-ai-llm-shared-request-type'
          ? value
          : '[redacted]',
      ]
    }),
  )

  const startedAtMs = Date.now()
  const startedAt = new Date(startedAtMs).toISOString()
  const traceCallId = traceContext
    ? startProxyTraceCall({
        context: traceContext,
        model: body.model,
        upstreamUrl: url,
        upstreamRequest: transformed,
        requestHeaders: traceHeaders,
        startedAt,
      })
    : undefined

  const recordTraceError = (err: unknown): void => {
    if (!traceContext) return
    recordProxyTraceInBackground({
      callId: traceCallId,
      context: traceContext,
      model: body.model,
      upstreamUrl: url,
      upstreamRequest: transformed,
      requestHeaders: traceHeaders,
      startedAt,
      startedAtMs,
      error: err,
    })
    markTraceErrorRecorded(err)
    recordedTraceErrorContexts.add(traceContext)
  }

  let upstreamLease: UpstreamFetchLease
  try {
    upstreamLease = await fetchUpstreamWithTimeout(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(transformed),
      decompress: false,
      ...proxyOptions,
    }, networkSettings.aiRequestTimeoutMs, isStream, undefined, downstreamSignal)
  } catch (err) {
    recordTraceError(err)
    throw err
  }
  const upstream = upstreamLease.response

  try {
    if (!upstream.ok) {
      const errBody = await upstream.arrayBuffer()
      upstreamLease.dispose()
      const responseHeaders = stripHopByHopHeaders(upstream.headers)
      if (traceContext) {
        recordProxyTraceInBackground({
          callId: traceCallId,
          context: traceContext,
          model: body.model,
          upstreamUrl: url,
          upstreamRequest: transformed,
          requestHeaders: traceHeaders,
          startedAt,
          startedAtMs,
          responseStatus: upstream.status,
          upstreamResponseBody: decodeTraceResponseBody(errBody, upstream.headers),
          responseHeaders: upstream.headers,
        })
      }
      return new Response(errBody, {
        status: upstream.status,
        headers: responseHeaders,
      })
    }

    if (isStream) {
      if (!upstream.body) {
        upstreamLease.dispose()
        if (traceContext) {
          recordProxyTraceInBackground({
            callId: traceCallId,
            context: traceContext,
            model: body.model,
            upstreamUrl: url,
            upstreamRequest: transformed,
            requestHeaders: traceHeaders,
            startedAt,
            startedAtMs,
            error: new Error('Upstream returned no body for stream'),
          })
        }
        return Response.json(
          { type: 'error', error: { type: 'api_error', message: 'Upstream returned no body for stream' } },
          { status: 502 },
        )
      }
      const responseHeaders = stripHopByHopHeaders(upstream.headers)
      responseHeaders.set('Content-Type', 'text/event-stream')
      responseHeaders.set('Cache-Control', 'no-cache')
      responseHeaders.set('Connection', 'keep-alive')
      const anthropicStream = withStreamIdleTimeout(upstream.body, networkSettings.aiRequestTimeoutMs, {
        downstreamSignal,
        onAbortUpstream: upstreamLease.abortUpstream,
        onCleanup: upstreamLease.dispose,
      })
      const tracedStream = traceContext
        ? captureTraceStream(anthropicStream, async (bodySnapshot, error, protocolTraceEnd) => {
            await recordProxyTrace({
              callId: traceCallId,
              context: traceContext,
              model: body.model,
              upstreamUrl: url,
              upstreamRequest: transformed,
              requestHeaders: traceHeaders,
              startedAt,
              startedAtMs,
              responseStatus: 200,
              responseBodySnapshot: bodySnapshot,
              protocolTraceEnd,
              responseHeaders: upstream.headers,
              ...(error ? { error } : {}),
            })
          }, upstream.headers.get('content-encoding') ?? undefined, downstreamSignal)
        : anthropicStream
      return new Response(tracedStream, {
        status: 200,
        headers: responseHeaders,
      })
    }

    const responseBody = await upstream.arrayBuffer()
    upstreamLease.dispose()
    if (traceContext) {
      recordProxyTraceInBackground({
        callId: traceCallId,
        context: traceContext,
        model: body.model,
        upstreamUrl: url,
        upstreamRequest: transformed,
        requestHeaders: traceHeaders,
        startedAt,
        startedAtMs,
        responseStatus: upstream.status,
        upstreamResponseBody: decodeTraceResponseBody(responseBody, upstream.headers),
        responseHeaders: upstream.headers,
      })
    }
    return new Response(responseBody, {
      status: upstream.status,
      headers: stripHopByHopHeaders(upstream.headers),
    })
  } catch (err) {
    upstreamLease.dispose()
    recordTraceError(err)
    throw err
  }
}

/**
 * AWS Bedrock Runtime Converse / ConverseStream proxy handler.
 *
 * Authenticates with AWS Bedrock API Key (Bearer token) or AWS SigV4 signing
 * (`@smithy/signature-v4`), transforms Anthropic Messages to Bedrock Converse
 * JSON, and decodes AWS binary EventStream (`application/vnd.amazon.eventstream`)
 * or JSON responses back to Anthropic Messages.
 */
async function handleBedrockConverse(
  body: AnthropicRequest,
  baseUrl: string,
  apiKey: string,
  isSavedApiKey: boolean,
  isStream: boolean,
  networkSettings: NetworkSettings,
  traceContext: ProxyTraceContext | null,
  requestOptions: RequestCompatibilityOptions = {},
  upstreamHeaders: Record<string, string> = {},
  supportsNestedToolResultMedia = true,
  downstreamSignal?: AbortSignal,
): Promise<Response> {
  const transformed = anthropicToBedrockConverse(body, {
    ...requestOptions,
    supportsNestedToolResultMedia,
  })
  if (traceContext) {
    traceContext.protocolTrace = new ProtocolTraceObserver(
      'bedrock_converse',
      transformed,
      resolveRequestCompatibility(body, { ...requestOptions, protocol: 'bedrock_converse' }).outputBudget,
    )
  }
  const url = buildBedrockConverseEndpoint(baseUrl, body.model, isStream)
  const serialized = JSON.stringify(transformed)
  const baseHeaders: Record<string, string> = {}
  applyUpstreamHeaders(baseHeaders, upstreamHeaders)
  baseHeaders['Content-Type'] = 'application/json'
  if (isStream) baseHeaders.Accept = 'application/vnd.amazon.eventstream'
  const upstreamRequestHeaders = await buildBedrockRequestHeaders({
    url,
    method: 'POST',
    body: serialized,
    rawCredential: apiKey,
    baseHeaders,
  })
  const proxyOptions = getNetworkProxyFetchOptions(networkSettings, url)
  const startedAtMs = Date.now()
  const startedAt = new Date(startedAtMs).toISOString()
  const traceCallId = traceContext
    ? startProxyTraceCall({
        context: traceContext,
        model: body.model,
        upstreamUrl: url,
        upstreamRequest: transformed,
        requestHeaders: upstreamRequestHeaders,
        startedAt,
      })
    : undefined
  const trace = (fields: Partial<RecordProxyTraceInput>) => {
    if (!traceContext) return
    recordProxyTraceInBackground({
      callId: traceCallId,
      context: traceContext,
      model: body.model,
      upstreamUrl: url,
      upstreamRequest: transformed,
      requestHeaders: upstreamRequestHeaders,
      startedAt,
      startedAtMs,
      ...fields,
    })
  }

  let upstreamLease: UpstreamFetchLease
  try {
    upstreamLease = await fetchUpstreamWithTimeout(url, {
      method: 'POST',
      headers: upstreamRequestHeaders,
      body: serialized,
      ...proxyOptions,
    }, networkSettings.aiRequestTimeoutMs, isStream, undefined, downstreamSignal)
  } catch (err) {
    trace({ error: err })
    if (traceContext) markTraceErrorRecorded(err)
    throw err
  }
  const upstream = upstreamLease.response

  if (!upstream.ok) {
    const errText = await upstream.text().catch(() => '')
    upstreamLease.dispose()
    let invalidProviderKey = false
    if (isSavedApiKey && (upstream.status === 401 || upstream.status === 403) && errText.length <= MAX_CREDENTIAL_ERROR_BYTES) {
      try {
        invalidProviderKey = isInvalidSavedProviderKey(upstream.status, JSON.parse(errText))
      } catch {
        // Keep upstream error text as-is.
      }
    }
    const errorBody = {
      type: 'error',
      error: { type: 'api_error', message: formatUpstreamErrorMessage(upstream.status, errText) },
    }
    trace({
      responseStatus: upstream.status,
      upstreamResponseBody: errText,
      anthropicResponseBody: errorBody,
      responseHeaders: upstream.headers,
    })
    return Response.json(errorBody, {
      status: upstream.status,
      ...(invalidProviderKey && { headers: { [INVALID_PROVIDER_KEY_HEADER]: 'true', 'x-should-retry': 'false' } }),
    })
  }

  const requestId = upstream.headers.get('x-amzn-requestid') ?? undefined

  if (isStream) {
    if (!upstream.body) {
      upstreamLease.dispose()
      trace({ error: new Error('Upstream returned no body for stream') })
      return Response.json(
        { type: 'error', error: { type: 'api_error', message: 'Upstream returned no body for stream' } },
        { status: 502 },
      )
    }
    const upstreamBody = withStreamIdleTimeout(upstream.body, networkSettings.aiRequestTimeoutMs, {
      downstreamSignal,
      onAbortUpstream: upstreamLease.abortUpstream,
      onCleanup: upstreamLease.dispose,
    })
    const observer = traceContext?.protocolTrace
    const observedBinary = observer
      ? upstreamBody.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            observer.observeEvent('', {}, chunk.byteLength)
            controller.enqueue(chunk)
          },
        }))
      : upstreamBody
    const anthropicStream = bedrockConverseStreamToAnthropic(observedBinary, body.model, {
      requestId,
      ...(observer
        ? {
            onEvent: (eventType, payload) => {
              observer.observeEvent(eventType, payload)
            },
          }
        : {}),
    })
    const tracedStream = traceContext
      ? captureTraceStream(anthropicStream, async (bodySnapshot, error, protocolTraceEnd) => {
          await recordProxyTrace({
            callId: traceCallId,
            context: traceContext,
            model: body.model,
            upstreamUrl: url,
            upstreamRequest: transformed,
            requestHeaders: upstreamRequestHeaders,
            startedAt,
            startedAtMs,
            responseStatus: 200,
            responseBodySnapshot: bodySnapshot,
            protocolTraceEnd,
            responseHeaders: upstream.headers,
            ...(error ? { error } : {}),
          })
        }, undefined, downstreamSignal)
      : anthropicStream
    return new Response(tracedStream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      },
    })
  }

  let responseBody: unknown
  try {
    responseBody = await upstream.json()
  } catch (err) {
    trace({ error: err })
    if (traceContext) markTraceErrorRecorded(err)
    throw err
  } finally {
    upstreamLease.dispose()
  }
  let anthropicResponse: unknown
  let status = 200
  try {
    anthropicResponse = bedrockConverseResponseToAnthropic(responseBody, body.model, requestId)
  } catch (err) {
    if (!(err instanceof BedrockUpstreamError)) throw err
    status = 502
    anthropicResponse = { type: 'error', error: { type: 'api_error', message: err.message } }
  }
  trace({
    responseStatus: status,
    upstreamResponseBody: responseBody,
    anthropicResponseBody: anthropicResponse,
    responseHeaders: upstream.headers,
  })
  return Response.json(anthropicResponse, { status })
}

function buildProxyTraceContext(
  req: Request,
  config: { id: string; name: string; apiFormat: string },
  anthropicRequest: AnthropicRequest,
): ProxyTraceContext | null {
  const sessionId =
    req.headers.get('x-cc-haha-trace-session-id')?.trim() ||
    req.headers.get('x-claude-code-session-id')?.trim()
  if (!sessionId) return null
  const agentId = req.headers.get('x-cc-haha-trace-agent-id')?.trim().slice(0, 128) || undefined
  const querySource = req.headers.get('x-cc-haha-trace-query-source')?.trim().slice(0, 128) || undefined
  return {
    sessionId,
    ...(querySource ? { querySource } : {}),
    ...(agentId ? { agentId } : {}),
    provider: {
      id: config.id,
      name: config.name,
      format: config.apiFormat,
    },
    anthropicRequest,
  }
}

function createProxyTraceRequestBody(context: ProxyTraceContext, upstreamRequest: unknown): Record<string, unknown> {
  return upstreamRequest
    ? {
        anthropic: context.anthropicRequest,
        upstream: upstreamRequest,
      }
    : {
        anthropic: context.anthropicRequest,
      }
}

function startProxyTraceCall({
  context,
  model,
  upstreamUrl,
  upstreamRequest,
  requestHeaders,
  startedAt,
}: {
  context: ProxyTraceContext
  model: string
  upstreamUrl: string
  upstreamRequest: unknown
  requestHeaders: Record<string, string>
  startedAt: string
}): string {
  const callId = createTraceCallId()
  void traceCaptureService.recordCall({
    id: callId,
    sessionId: context.sessionId,
    source: 'proxy',
    ...(context.querySource ? { querySource: context.querySource } : {}),
    ...(context.agentId ? { agentId: context.agentId } : {}),
    provider: context.provider,
    model,
    status: 'pending',
    startedAt,
    request: {
      method: 'POST',
      url: upstreamUrl,
      headers: requestHeaders,
      bodySnapshot: createTraceBodySnapshot({
        pending: true,
        note: 'proxy request body captured on call completion',
      }),
    },
    metadata: {
      phase: 'upstream_fetch_started',
      ...(context.protocolTrace ? { protocolTrace: context.protocolTrace.snapshot() } : {}),
    },
  })
  void traceCaptureService.recordEvent({
    sessionId: context.sessionId,
    callId,
    source: 'proxy',
    provider: context.provider,
    model,
    timestamp: startedAt,
    phase: 'upstream_fetch_started',
    severity: 'info',
    title: 'Upstream fetch started',
    metadata: {
      url: upstreamUrl,
    },
  })
  return callId
}

type RecordProxyTraceInput = {
  callId?: string
  context: ProxyTraceContext
  model: string
  upstreamUrl: string
  upstreamRequest: unknown
  requestHeaders?: Record<string, string>
  startedAt: string
  startedAtMs: number
  responseStatus?: number
  upstreamResponseBody?: unknown
  anthropicResponseBody?: unknown
  responseBodySnapshot?: TraceBodySnapshot
  responseHeaders?: Headers
  error?: unknown
  protocolTraceEnd?: Exclude<ProtocolTraceTransport, 'open'>
}

function recordProxyTraceInBackground(input: RecordProxyTraceInput): void {
  void recordProxyTrace(input).catch(() => {})
}

async function recordProxyTrace({
  callId,
  context,
  model,
  upstreamUrl,
  upstreamRequest,
  requestHeaders,
  startedAt,
  startedAtMs,
  responseStatus,
  upstreamResponseBody,
  anthropicResponseBody,
  responseBodySnapshot,
  responseHeaders,
  error,
  protocolTraceEnd,
}: RecordProxyTraceInput): Promise<void> {
  const completedAt = new Date().toISOString()
  const requestBody = createProxyTraceRequestBody(context, upstreamRequest)
  const responseBody = anthropicResponseBody === undefined && upstreamResponseBody === undefined
    ? undefined
    : {
        ...(upstreamResponseBody !== undefined ? { upstream: upstreamResponseBody } : {}),
        ...(anthropicResponseBody !== undefined ? { anthropic: anthropicResponseBody } : {}),
      }

  const observer = context.protocolTrace
  if (observer) {
    if (upstreamResponseBody !== undefined) {
      if (typeof upstreamResponseBody !== 'string') observer.observeJson(upstreamResponseBody)
      else if (upstreamResponseBody.length <= 64 * 1024) {
        try { observer.observeJson(JSON.parse(upstreamResponseBody)) } catch { /* Unstructured HTTP error. */ }
      }
      observer.finish(error || (responseStatus ?? 200) >= 400 ? 'error' : 'non_stream')
    } else if (protocolTraceEnd) {
      observer.finish(protocolTraceEnd)
    } else if (error) {
      observer.finish('error')
    }
  }

  const aborted = protocolTraceEnd === 'cancelled' || isAbortLikeError(error)

  await traceCaptureService.recordCall({
    ...(callId ? { id: callId } : {}),
    sessionId: context.sessionId,
    source: 'proxy',
    ...(context.querySource ? { querySource: context.querySource } : {}),
    ...(context.agentId ? { agentId: context.agentId } : {}),
    provider: context.provider,
    model,
    startedAt,
    completedAt,
    durationMs: Date.now() - startedAtMs,
    request: {
      method: 'POST',
      url: upstreamUrl,
      headers: requestHeaders,
      body: requestBody,
    },
    ...(responseStatus !== undefined
      ? {
          response: {
            status: responseStatus,
            headers: responseHeaders,
            ...(responseBodySnapshot ? { bodySnapshot: responseBodySnapshot } : { body: responseBody }),
          },
        }
      : {}),
    ...(error ? { error } : {}),
    metadata: {
      phase: error ? 'upstream_fetch_failed' : 'upstream_fetch_completed',
      ...(aborted ? { aborted: true } : {}),
      ...(observer ? {
        protocolTrace: {
          ...observer.snapshot(),
          ...(protocolTraceEnd ? { delivery: protocolTraceEnd } : {}),
        },
      } : {}),
    },
  })
  await traceCaptureService.recordEvent({
    sessionId: context.sessionId,
    ...(callId ? { callId } : {}),
    source: 'proxy',
    provider: context.provider,
    model,
    timestamp: completedAt,
    phase: error ? 'upstream_fetch_failed' : 'upstream_fetch_completed',
    severity: error ? 'error' : responseStatus !== undefined && responseStatus >= 400 ? 'warning' : 'info',
    title: error ? 'Upstream fetch failed' : 'Upstream fetch completed',
    message: error instanceof Error ? error.message : error ? String(error) : undefined,
    metadata: {
      status: responseStatus,
      url: upstreamUrl,
      ...(aborted ? { aborted: true } : {}),
    },
  })
}

function captureTraceStream(
  stream: ReadableStream<Uint8Array>,
  onComplete: (snapshot: TraceBodySnapshot, error?: unknown, end?: Exclude<ProtocolTraceTransport, 'open'>) => Promise<void>,
  contentEncoding?: string,
  downstreamSignal?: AbortSignal,
): ReadableStream<Uint8Array> {
  // The Anthropic passthrough forwards raw upstream bytes (`decompress:
  // false`), so a compressed SSE body would otherwise be stored as binary
  // garbage. Decompress the *trace copy* while it streams — the capture cap
  // applies to decoded output, so truncation, client cancellation, or an
  // upstream error leave a readable plain-text prefix instead of an
  // unterminated gzip member, and a highly compressible body cannot blow past
  // the memory cap before it is counted.
  const chunks: Uint8Array[] = []
  let bytes = 0
  let truncated = false
  let finalized = false
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null

  const captureDecoded = (chunk: Uint8Array) => {
    bytes += chunk.byteLength
    if (bytes <= TRACE_STREAM_CAPTURE_BYTES) {
      chunks.push(chunk)
    } else {
      truncated = true
    }
  }

  const finalize = async (error?: unknown, end: Exclude<ProtocolTraceTransport, 'open'> = 'eof') => {
    if (finalized) return
    finalized = true
    const joined = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0))
    let offset = 0
    for (const chunk of chunks) {
      joined.set(chunk, offset)
      offset += chunk.byteLength
    }
    const snapshot = createTraceBodySnapshot(
      unsupportedEncoding
        ? '[trace body unavailable: unsupported content encoding]'
        : unexpectedDecompressionFailure
          ? '[trace body unavailable: decompression failed]'
          : new TextDecoder().decode(joined),
      { alreadyTruncated: truncated },
    )
    await onComplete(snapshot, error, end).catch(() => {})
  }

  // The streaming branch decodes a *single* known codec (gzip/x-gzip or
  // deflate). Stacked or unknown encodings cannot be unwound here — mark the
  // trace unavailable instead of storing compressed bytes decoded as UTF-8.
  // The buffered path still unwinds every codec via decodeTraceBytes.
  const encodings = parseContentEncodings(contentEncoding)
  const singleKnownCodec = encodings.length === 1 && SUPPORTED_TRACE_CODECS.has(encodings[0]!)
  const unsupportedEncoding = encodings.length > 0 && !singleKnownCodec
  const decompressor = singleKnownCodec
    ? encodings[0] === 'deflate'
      ? createInflate()
      : createGunzip()
    : null
  // node:zlib streams honor the Writable backpressure contract: write()
  // returns false when the writable buffer is full and the caller must wait
  // for 'drain' before writing more. The trace copy is a side channel, but it
  // still must not buffer an unbounded amount of compressed input.
  let decompressorFailed = false
  let decompressorEnded = false
  // Explicitly ended by design (client cancel, capture cap, upstream read
  // error): an end() on an unterminated gzip member then errors as expected
  // and the decoded plain-text prefix is kept. Only a body that fails to
  // decompress while ending normally marks the trace unavailable — an error
  // from zlib is delivered asynchronously, so "ended before the error" is not
  // a reliable signal, but the ending path itself is.
  let activelyEnded = false
  let unexpectedDecompressionFailure = false
  let decompressEnded: Promise<void> = Promise.resolve()
  if (decompressor) {
    decompressor.on('data', captureDecoded)
    // Partial data is already captured; an error mid-stream must not surface
    // beyond the trace copy.
    decompressor.on('error', () => {
      if (!activelyEnded) {
        unexpectedDecompressionFailure = true
      }
      decompressorFailed = true
    })
    decompressEnded = new Promise(resolve => {
      decompressor.on('end', resolve)
      decompressor.on('error', resolve)
    })
  }

  // Resolve when the decompressor is ready for more input. An errored stream
  // never drains and rejects further writes, so failure also resolves — the
  // loop must stop feeding it afterwards. An end() from the cancel/cap path
  // may finish through 'finish'/'close' without ever emitting 'drain', so the
  // waiter settles on any of the terminal events or the read loop would hang
  // with the upstream reader lock never released.
  const waitForDecompressorDrain = (): Promise<void> => {
    if (!decompressor || decompressorFailed || decompressorEnded) return Promise.resolve()
    return new Promise<void>(resolve => {
      const settle = () => {
        decompressor.off('drain', settle)
        decompressor.off('error', settle)
        decompressor.off('finish', settle)
        decompressor.off('close', settle)
        resolve()
      }
      decompressor.once('drain', settle)
      decompressor.once('error', settle)
      decompressor.once('finish', settle)
      decompressor.once('close', settle)
    })
  }

  // End the decompressor gracefully instead of destroying it: destroy()
  // would drop data already written but not yet flushed as 'data', so a
  // cancelled or errored stream would lose the decoded prefix. end() flushes
  // what was received; an unterminated gzip member then errors, which
  // resolves decompressEnded through the error branch.
  const finishDecompressor = async () => {
    if (!decompressor) return
    if (!decompressorEnded) {
      decompressorEnded = true
      try {
        decompressor.end()
      } catch {
        decompressor.destroy()
        return
      }
    }
    await decompressEnded
  }

  let streamCancelled = false
  let abortPromise: Promise<void> | null = null

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      reader = stream.getReader()
      const abortFromDownstream = (): Promise<void> => {
        if (!abortPromise) {
          abortPromise = (async () => {
            activelyEnded = true
            const abortError = toAbortError(downstreamSignal?.reason, 'Stream cancelled')
            // Defer controller.error by one microtask so Bun.serve's synchronous
            // post-abort Response.body.cancel() can mark streamCancelled first
            // without triggering an uncaught HTTP sink error, while direct
            // Response.body readers without reader.cancel() still reject on the
            // next microtask.
            queueMicrotask(() => {
              if (streamCancelled) return
              try {
                controller.error(abortError)
              } catch {
                // Stream may already be closed, cancelled, or errored.
              }
            })
            const cancelPromise = reader?.cancel(abortError).catch(() => undefined)
            await finishDecompressor()
            void finalize(abortError, 'cancelled')
            await cancelPromise
          })()
        }
        return abortPromise
      }
      const onDownstreamAbort = () => {
        if (streamCancelled || finalized) return
        void abortFromDownstream()
      }
      if (downstreamSignal?.aborted) {
        await abortFromDownstream()
        try {
          reader?.releaseLock()
        } catch {
          // Reader lock may already be released.
        }
        reader = null
        return
      }
      downstreamSignal?.addEventListener('abort', onDownstreamAbort, { once: true })
      try {
        while (!streamCancelled) {
          if (downstreamSignal?.aborted) {
            await abortFromDownstream()
            return
          }
          const { done, value } = await reader.read()
          if (downstreamSignal?.aborted) {
            await abortFromDownstream()
            return
          }
          if (streamCancelled || done) break
          controller.enqueue(value)
          if (decompressor) {
            if (!decompressorFailed && !decompressorEnded) {
              if (truncated) {
                // The decoded trace already exceeded the capture cap: stop
                // feeding the decompressor so the trace side work cannot
                // grow without bound or delay upstream cancellation. end()
                // flushes the bytes already accepted, preserving the
                // captured plain-text prefix.
                decompressorEnded = true
                activelyEnded = true
                decompressor.end()
              } else if (!decompressor.write(value)) {
                await waitForDecompressorDrain()
              }
            }
          } else if (!unsupportedEncoding) {
            captureDecoded(value)
          }
        }
        if (downstreamSignal?.aborted) {
          await abortFromDownstream()
          return
        }
        if (streamCancelled) return
        controller.close()
        await finishDecompressor()
        void finalize()
      } catch (err) {
        if (downstreamSignal?.aborted) {
          await abortFromDownstream()
          return
        }
        if (streamCancelled) return
        try {
          controller.error(err)
        } catch {
          // Stream may already be closed or errored.
        }
        activelyEnded = true
        await finishDecompressor()
        void finalize(err, 'error')
      } finally {
        if (downstreamSignal) {
          downstreamSignal.removeEventListener('abort', onDownstreamAbort)
        }
        try {
          reader?.releaseLock()
        } catch {
          // Reader lock may already be released.
        }
        reader = null
      }
    },
    async cancel(reason) {
      streamCancelled = true
      if (abortPromise) {
        await abortPromise
        return
      }
      const error = reason instanceof Error
        ? toAbortError(reason)
        : new DOMException(reason ? `Stream cancelled: ${String(reason)}` : 'Stream cancelled', 'AbortError')
      activelyEnded = true
      await finishDecompressor()
      void finalize(error, 'cancelled')
      await reader?.cancel(reason).catch(() => undefined)
    },
  })
}
