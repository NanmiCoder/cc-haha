import { consumeSessionMessage, isPendingSessionMessage, getPendingScheduledTask } from './utils/sessionMessageInbox.js'
import { feature } from 'bun:bundle'
import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { randomUUID } from 'crypto'
import last from 'lodash-es/last.js'
import {
  addToTotalDecodeDuration,
  commitSessionTtft,
  getMainLoopModelOverride,
  getSessionId,
  getMainThreadAgentType,
  isSessionPersistenceDisabled,
  setInFlightTtftDuration,
} from 'src/bootstrap/state.js'
import { isGoalLocalCommandOutputContent } from './goals/goalState.js'
import type {
  PermissionMode,
  SDKCompactBoundaryMessage,
  SDKMessage,
  SDKPermissionDenial,
  SDKStatus,
  SDKUserMessageReplay,
} from 'src/entrypoints/agentSdkTypes.js'
import { accumulateUsage, updateUsage } from 'src/services/api/claude.js'
import type { NonNullableUsage } from 'src/services/api/logging.js'
import { EMPTY_USAGE } from 'src/services/api/logging.js'
import stripAnsi from 'strip-ansi'
import type { Command } from './commands.js'
import { findCommand, getSlashCommandToolSkills } from './commands.js'
import {
  COMMAND_NAME_TAG,
  LOCAL_COMMAND_STDERR_TAG,
  LOCAL_COMMAND_STDOUT_TAG,
} from './constants/xml.js'
import {
  getModelUsage,
  getTotalAPIDuration,
  getTotalCost,
} from './cost-tracker.js'
import type { CanUseToolFn } from './hooks/useCanUseTool.js'
import { loadMemoryPrompt } from './memdir/memdir.js'
import { hasAutoMemPathOverride } from './memdir/paths.js'
import { query } from './query.js'
import { categorizeRetryableAPIError, getRetryableAPIErrorDiagnostics } from './services/api/errors.js'
import type { MCPServerConnection } from './services/mcp/types.js'
import { getComputerUsePrompt } from './skills/bundled/computerUse.js'
import type { AppState } from './state/AppState.js'
import {
  type SDKStatusDetail,
  type Tools,
  type ToolUseContext,
  toolMatchesName,
} from './Tool.js'
import type { AgentDefinition } from './tools/AgentTool/loadAgentsDir.js'
import { ASK_USER_QUESTION_TOOL_NAME } from './tools/AskUserQuestionTool/prompt.js'
import { SYNTHETIC_OUTPUT_TOOL_NAME } from './tools/SyntheticOutputTool/SyntheticOutputTool.js'
import type { Message, MessageOrigin } from './types/message.js'
import type { OrphanedPermission } from './types/textInputTypes.js'
import { createAbortController } from './utils/abortController.js'
import type { AttributionState } from './utils/commitAttribution.js'
import { isComputerUseMCPServer, isComputerUseRuntimeTool } from './utils/computerUse/common.js'
import { getGlobalConfig } from './utils/config.js'
import { createAssistantMessage, createUserMessage, formatCommandInputTags } from './utils/messages.js'
import { parseSlashCommand } from './utils/slashCommandParsing.js'
import { getCwd } from './utils/cwd.js'
import { isBareMode, isEnvTruthy } from './utils/envUtils.js'
import { getFastModeState } from './utils/fastMode.js'
import {
  type FileHistoryState,
  fileHistoryEnabled,
  fileHistoryMakeSnapshot,
  fileHistoryCompleteSnapshot,
  withFileHistoryCompletion,
} from './utils/fileHistory.js'
import {
  cloneFileStateCache,
  type FileStateCache,
} from './utils/fileStateCache.js'
import { headlessProfilerCheckpoint } from './utils/headlessProfiler.js'
import { registerStructuredOutputEnforcement } from './utils/hooks/hookHelpers.js'
import { getInMemoryErrors, logError } from './utils/log.js'
import { countToolCalls, SYNTHETIC_MESSAGES } from './utils/messages.js'
import {
  getMainLoopModel,
  parseUserSpecifiedModel,
} from './utils/model/model.js'
import { loadAllPluginsCacheOnly } from './utils/plugins/pluginLoader.js'
import {
  type ProcessUserInputContext,
  type ProcessUserInputBaseResult,
  processUserInput,
} from './utils/processUserInput/processUserInput.js'
import { fetchSystemPromptParts } from './utils/queryContext.js'
import { setCwd } from './utils/Shell.js'
import { getCurrentWorktreeSession } from './utils/worktree.js'
import {
  flushSessionStorage,
  recordTranscript,
} from './utils/sessionStorage.js'
import { asSystemPrompt } from './utils/systemPromptType.js'
import { resolveThemeSetting } from './utils/systemTheme.js'
import {
  shouldEnableThinkingByDefault,
  type ThinkingConfig,
} from './utils/thinking.js'

// Lazy: MessageSelector.tsx pulls React/ink; only needed for message filtering at query time
/* eslint-disable @typescript-eslint/no-require-imports */
const messageSelector =
  (): typeof import('src/components/MessageSelector.js') =>
    require('src/components/MessageSelector.js')

import {
  localCommandOutputToSDKAssistantMessage,
  toSDKCompactMetadata,
} from './utils/messages/mappers.js'
import {
  buildSystemInitMessage,
  sdkCompatToolName,
} from './utils/messages/systemInit.js'
import {
  getScratchpadDir,
  isScratchpadEnabled,
} from './utils/permissions/filesystem.js'
/* eslint-enable @typescript-eslint/no-require-imports */
import {
  handleOrphanedPermission,
  isResultSuccessful,
  normalizeMessage,
} from './utils/queryHelpers.js'

// Dead code elimination: conditional import for coordinator mode
/* eslint-disable @typescript-eslint/no-require-imports */
const getCoordinatorUserContext: (
  mcpClients: ReadonlyArray<{ name: string }>,
  scratchpadDir?: string,
) => { [k: string]: string } = feature('COORDINATOR_MODE')
  ? require('./coordinator/coordinatorMode.js').getCoordinatorUserContext
  : () => ({})
/* eslint-enable @typescript-eslint/no-require-imports */

// Dead code elimination: conditional import for snip compaction
/* eslint-disable @typescript-eslint/no-require-imports */
const snipModule = feature('HISTORY_SNIP')
  ? (require('./services/compact/snipCompact.js') as typeof import('./services/compact/snipCompact.js'))
  : null
const snipProjection = feature('HISTORY_SNIP')
  ? (require('./services/compact/snipProjection.js') as typeof import('./services/compact/snipProjection.js'))
  : null
/* eslint-enable @typescript-eslint/no-require-imports */

export type QueryEngineConfig = {
  cwd: string
  tools: Tools
  refreshTools?: () => Tools
  commands: Command[]
  mcpClients: MCPServerConnection[]
  agents: AgentDefinition[]
  canUseTool: CanUseToolFn
  getAppState: () => AppState
  setAppState: (f: (prev: AppState) => AppState) => void
  initialMessages?: Message[]
  readFileCache: FileStateCache
  customSystemPrompt?: string
  appendSystemPrompt?: string
  userSpecifiedModel?: string
  fallbackModel?: string
  thinkingConfig?: ThinkingConfig
  maxTurns?: number
  maxBudgetUsd?: number
  taskBudget?: { total: number }
  jsonSchema?: Record<string, unknown>
  verbose?: boolean
  replayUserMessages?: boolean
  /** Handler for URL elicitations triggered by MCP tool -32042 errors. */
  handleElicitation?: ToolUseContext['handleElicitation']
  includePartialMessages?: boolean
  setSDKStatus?: (status: SDKStatus, detail?: SDKStatusDetail) => void
  abortController?: AbortController
  orphanedPermission?: OrphanedPermission
  requiredComputerUse?: { unavailableMessage: string }
  /**
   * Snip-boundary handler: receives each yielded system message plus the
   * current mutableMessages store. Returns undefined if the message is not a
   * snip boundary; otherwise returns the replayed snip result. Injected by
   * ask() when HISTORY_SNIP is enabled so feature-gated strings stay inside
   * the gated module (keeps QueryEngine free of excluded strings and testable
   * despite feature() returning false under bun test). SDK-only: the REPL
   * keeps full history for UI scrollback and projects on demand via
   * projectSnippedView; QueryEngine truncates here to bound memory in long
   * headless sessions (no UI to preserve).
   */
  snipReplay?: (
    yieldedSystemMsg: Message,
    store: Message[],
  ) => { messages: Message[]; executed: boolean } | undefined
}

/**
 * QueryEngine owns the query lifecycle and session state for a conversation.
 * It extracts the core logic from ask() into a standalone class that can be
 * used by both the headless/SDK path and (in a future phase) the REPL.
 *
 * One QueryEngine per conversation. Each submitMessage() call starts a new
 * turn within the same conversation. State (messages, file cache, usage, etc.)
 * persists across turns.
 */
type WorkerPresetState = { runtime?: Awaited<ReturnType<typeof import('./utils/swarm/teamWorkerPreset.js')['prepareTeamWorkerPreset']>>; activated: boolean }
// ask() creates an engine per turn; SDK state accessors live for the worker session.
const workerPresetSessions = new WeakMap<QueryEngineConfig['getAppState'], WorkerPresetState>()

export type ExtraPromptInput = {
  prompt: string | ContentBlockParam[]
  uuid?: string
  isMeta?: boolean
  isSynthetic?: boolean
  origin?: MessageOrigin
}

export class QueryEngine {
  private config: QueryEngineConfig
  private mutableMessages: Message[]
  private abortController: AbortController
  private permissionDenials: SDKPermissionDenial[]
  private totalUsage: NonNullableUsage
  // Generation timing for this turn, summed over every API request it made. `decodeMs`
  // excludes prefill and tool execution, so it is the denominator a tokens/sec reading
  // needs; `ttftMs` is kept for the request-to-first-token wait it deliberately omits.
  private totalDecodeMs = 0
  private totalTtftMs = 0
  private hasHandledOrphanedPermission = false
  private readFileState: FileStateCache
  // Turn-scoped skill discovery tracking (feeds was_discovered on
  // tengu_skill_tool_invocation). Must persist across the two
  // processUserInputContext rebuilds inside submitMessage, but is cleared
  // at the start of each submitMessage to avoid unbounded growth across
  // many turns in SDK mode.
  private discoveredSkillNames = new Set<string>()
  private loadedNestedMemoryPaths = new Set<string>()

  constructor(config: QueryEngineConfig) {
    this.config = config
    this.mutableMessages = config.initialMessages ?? []
    this.abortController = config.abortController ?? createAbortController()
    this.permissionDenials = []
    this.readFileState = config.readFileCache
    this.totalUsage = EMPTY_USAGE
  }

  async *submitMessage(
    prompt: string | ContentBlockParam[],
    options?: {
      uuid?: string
      isMeta?: boolean
      isSynthetic?: boolean
      origin?: MessageOrigin
      extraPrompts?: ExtraPromptInput[]
    },
  ): AsyncGenerator<SDKMessage, void, unknown> {
    const {
      cwd,
      commands: baseCommands,
      tools: baseTools,
      mcpClients: baseMcpClients,
      verbose = false,
      thinkingConfig,
      maxTurns,
      maxBudgetUsd,
      taskBudget,
      canUseTool,
      customSystemPrompt,
      appendSystemPrompt,
      userSpecifiedModel,
      fallbackModel,
      jsonSchema,
      getAppState,
      setAppState,
      replayUserMessages = false,
      includePartialMessages = false,
      agents = [],
      setSDKStatus,
      orphanedPermission,
      requiredComputerUse,
    } = this.config

    setCwd(cwd)
    const selectedWorkerAgent = process.env.CC_HAHA_TEAM_WORKER === '1'
      ? agents.find(agent => agent.agentType === (getMainThreadAgentType() ?? getAppState().agent))
      : undefined
    const workerAgent = selectedWorkerAgent ? { ...selectedWorkerAgent, agentType: process.env.CC_HAHA_TEAM_WORKER_PRESET_TYPE || selectedWorkerAgent.agentType, source: (process.env.CC_HAHA_TEAM_WORKER_PRESET_SOURCE || selectedWorkerAgent.source) as AgentDefinition['source'] } : undefined
    if (process.env.CC_HAHA_TEAM_WORKER === '1' && !workerAgent) throw new Error('Approved team worker preset is unavailable')
    let workerPreset = workerPresetSessions.get(getAppState)
    if (workerAgent && !workerPreset) {
      workerPreset = { activated: false }
      workerPresetSessions.set(getAppState, workerPreset)
    }
    if (workerAgent && workerPreset && !workerPreset.runtime) {
      const { prepareTeamWorkerPreset } = await import('./utils/swarm/teamWorkerPreset.js')
      workerPreset.runtime = await prepareTeamWorkerPreset(workerAgent, baseTools, baseMcpClients)
    }
    const availableTools = workerPreset?.runtime?.tools ?? baseTools
    const availableClients = workerPreset?.runtime?.clients ?? baseMcpClients
    const filterToolsForTurn = (candidateTools: Tools): Tools =>
      requiredComputerUse
        ? candidateTools.filter(tool => isComputerUseRuntimeTool(tool)
          || toolMatchesName(tool, ASK_USER_QUESTION_TOOL_NAME)
          || toolMatchesName(tool, SYNTHETIC_OUTPUT_TOOL_NAME))
        : candidateTools
    const tools = filterToolsForTurn(availableTools)
    const refreshTools =
      !workerPreset?.runtime && this.config.refreshTools
        ? () => filterToolsForTurn(this.config.refreshTools!())
        : undefined
    const mcpClients = requiredComputerUse
      ? availableClients.filter(client => isComputerUseMCPServer(client.name))
      : availableClients
    const commands = requiredComputerUse
      ? baseCommands.filter(command => command.name === 'computer-use' && command.type === 'prompt' && command.source === 'bundled')
      : baseCommands

    this.discoveredSkillNames.clear()
    const persistSession = !isSessionPersistenceDisabled()
    const startTime = Date.now()
    const pendingTranscriptRecords = new Set<Promise<unknown>>()
    const trackTranscriptRecord = (recordPromise: Promise<unknown>): void => {
      const tracked = Promise.resolve(recordPromise)
        .catch(logError)
        .finally(() => {
          pendingTranscriptRecords.delete(tracked)
        })
      pendingTranscriptRecords.add(tracked)
    }
    const flushPendingTranscript = async (): Promise<void> => {
      while (pendingTranscriptRecords.size > 0) {
        await Promise.allSettled([...pendingTranscriptRecords])
      }
      await flushSessionStorage()
    }

    // A reset-only tool is not a usable desktop action. Stop before hooks,
    // skill expansion or model sampling when the requested method is absent.
    if (requiredComputerUse && !tools.some(tool => isComputerUseRuntimeTool(tool) && !tool.name.endsWith('__js_reset'))) {
      const user = createUserMessage({ content: prompt, uuid: options?.uuid, permissionMode: getAppState().toolPermissionContext.mode })
      const assistant = createAssistantMessage({ content: requiredComputerUse.unavailableMessage })
      this.mutableMessages.push(user, assistant)
      if (persistSession) {
        await recordTranscript(this.mutableMessages)
        await flushSessionStorage()
      }
      if (replayUserMessages) {
        yield {
          type: 'user',
          message: user.message,
          uuid: user.uuid,
          timestamp: user.timestamp,
          session_id: getSessionId(),
          parent_tool_use_id: null,
          isReplay: true,
        }
      }
      yield {
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        duration_ms: Date.now() - startTime,
        duration_api_ms: 0,
        num_turns: 0,
        stop_reason: null,
        session_id: getSessionId(),
        total_cost_usd: 0,
        usage: EMPTY_USAGE,
        modelUsage: {},
        permission_denials: [],
        errors: [requiredComputerUse.unavailableMessage],
        uuid: randomUUID(),
      }
      return
    }

    // Wrap canUseTool to track permission denials
    const wrappedCanUseTool: CanUseToolFn = async (
      tool,
      input,
      toolUseContext,
      assistantMessage,
      toolUseID,
      forceDecision,
    ) => {
      const result = await canUseTool(
        tool,
        input,
        toolUseContext,
        assistantMessage,
        toolUseID,
        forceDecision,
      )

      // Track denials for SDK reporting
      if (result.behavior !== 'allow') {
        this.permissionDenials.push({
          tool_name: sdkCompatToolName(tool.name),
          tool_use_id: toolUseID,
          tool_input: input,
        })
      }

      return result
    }

    const initialAppState = getAppState()
    const initialModelOverride = getMainLoopModelOverride()
    const initialMainLoopModel = userSpecifiedModel
      ? parseUserSpecifiedModel(userSpecifiedModel)
      : getMainLoopModel()

    const initialThinkingConfig: ThinkingConfig = thinkingConfig
      ? thinkingConfig
      : shouldEnableThinkingByDefault() !== false
        ? { type: 'adaptive' }
        : { type: 'disabled' }

    headlessProfilerCheckpoint('before_getSystemPrompt')
    // Narrow once so TS tracks the type through the conditionals below.
    const customPrompt =
      typeof customSystemPrompt === 'string' ? customSystemPrompt : undefined
    const {
      defaultSystemPrompt,
      userContext: baseUserContext,
      systemContext,
    } = await fetchSystemPromptParts({
      tools,
      mainLoopModel: initialMainLoopModel,
      additionalWorkingDirectories: Array.from(
        initialAppState.toolPermissionContext.additionalWorkingDirectories.keys(),
      ),
      mcpClients,
      customSystemPrompt: customPrompt,
    })
    headlessProfilerCheckpoint('after_getSystemPrompt')
    const userContext = {
      ...baseUserContext,
      ...getCoordinatorUserContext(
        mcpClients,
        isScratchpadEnabled() ? getScratchpadDir() : undefined,
      ),
    }

    if (workerAgent && process.env.CC_HAHA_TEAM_WORKER_OMIT_CLAUDE_MD === '1') delete userContext.claudeMd

    // When an SDK caller provides a custom system prompt AND has set
    // CLAUDE_COWORK_MEMORY_PATH_OVERRIDE, inject the memory-mechanics prompt.
    // The env var is an explicit opt-in signal — the caller has wired up
    // a memory directory and needs Claude to know how to use it (which
    // Write/Edit tools to call, MEMORY.md filename, loading semantics).
    // The caller can layer their own policy text via appendSystemPrompt.
    const memoryMechanicsPrompt =
      customPrompt !== undefined && hasAutoMemPathOverride()
        ? await loadMemoryPrompt()
        : null

    const systemPrompt = asSystemPrompt([
      ...(customPrompt !== undefined ? [customPrompt] : defaultSystemPrompt),
      ...(memoryMechanicsPrompt ? [memoryMechanicsPrompt] : []),
      ...(appendSystemPrompt ? [appendSystemPrompt] : []),
      ...(requiredComputerUse ? [
        getComputerUsePrompt(process.platform === 'darwin' ? 'darwin' : process.platform === 'win32' ? 'win32' : 'linux'),
        'The user explicitly requested Computer Use for this turn. Use the native desktop tools for desktop actions. If they cannot complete an action, explain the limitation before changing methods.',
      ] : []),
    ])

    // Register function hook for structured output enforcement
    const hasStructuredOutputTool = tools.some(t =>
      toolMatchesName(t, SYNTHETIC_OUTPUT_TOOL_NAME),
    )
    if (jsonSchema && hasStructuredOutputTool) {
      registerStructuredOutputEnforcement(setAppState, getSessionId())
    }

    let processUserInputContext: ProcessUserInputContext = {
      messages: this.mutableMessages,
      // Slash commands that mutate the message array (e.g. /force-snip)
      // call setMessages(fn).  In interactive mode this writes back to
      // AppState; in print mode we write back to mutableMessages so the
      // rest of the query loop (push at :389, snapshot at :392) sees
      // the result.  The second processUserInputContext below (after
      // slash-command processing) keeps the no-op — nothing else calls
      // setMessages past that point.
      setMessages: fn => {
        this.mutableMessages = fn(this.mutableMessages)
      },
      onChangeAPIKey: () => {},
      handleElicitation: this.config.handleElicitation,
      options: {
        commands,
        debug: false, // we use stdout, so don't want to clobber it
        tools,
        ...(refreshTools ? { refreshTools } : {}),
        verbose,
        mainLoopModel: initialMainLoopModel,
        thinkingConfig: initialThinkingConfig,
        mcpClients,
        mcpResources: {},
        ideInstallationStatus: null,
        isNonInteractiveSession: true,
        customSystemPrompt,
        appendSystemPrompt,
        agentDefinitions: { activeAgents: agents, allAgents: [] },
        theme: resolveThemeSetting(getGlobalConfig().theme),
        maxBudgetUsd,
      },
      getAppState,
      setAppState,
      abortController: this.abortController,
      readFileState: this.readFileState,
      nestedMemoryAttachmentTriggers: new Set<string>(),
      loadedNestedMemoryPaths: this.loadedNestedMemoryPaths,
      dynamicSkillDirTriggers: new Set<string>(),
      discoveredSkillNames: this.discoveredSkillNames,
      setInProgressToolUseIDs: () => {},
      setResponseLength: () => {},
      updateFileHistoryState: (
        updater: (prev: FileHistoryState) => FileHistoryState,
      ) => {
        setAppState(prev => {
          const updated = updater(prev.fileHistory)
          if (updated === prev.fileHistory) return prev
          return { ...prev, fileHistory: updated }
        })
      },
      updateAttributionState: (
        updater: (prev: AttributionState) => AttributionState,
      ) => {
        setAppState(prev => {
          const updated = updater(prev.attribution)
          if (updated === prev.attribution) return prev
          return { ...prev, attribution: updated }
        })
      },
      setSDKStatus,
    }

    if (workerAgent && workerPreset && !workerPreset.activated) {
      const { activateTeamWorkerPreset } = await import('./utils/swarm/teamWorkerPreset.js')
      this.mutableMessages.push(...await activateTeamWorkerPreset(workerAgent, processUserInputContext))
      workerPreset.activated = true
    }

    // Handle orphaned permission (only once per engine lifetime)
    if (orphanedPermission && !this.hasHandledOrphanedPermission) {
      this.hasHandledOrphanedPermission = true
      for await (const message of handleOrphanedPermission(
        orphanedPermission,
        tools,
        this.mutableMessages,
        processUserInputContext,
      )) {
        yield message
      }
    }

    // A local command may perform asynchronous work inside processUserInput
    // (notably /compact). Acknowledge dispatch first so a replacement after
    // Stop can forward progress as well as the eventual completion. Peer
    // messages explicitly skip slash interpretation and must never ack this way.
    const lastInputBlock = typeof prompt === 'string' ? null : prompt.at(-1)
    const commandInput = typeof prompt === 'string'
      ? prompt
      : lastInputBlock?.type === 'text' ? lastInputBlock.text : null
    const parsedCommand = commandInput?.startsWith('/') ? parseSlashCommand(commandInput) : null
    const localCommand = parsedCommand && !options?.isSynthetic && !isPendingSessionMessage(options?.uuid)
      ? findCommand(parsedCommand.commandName, commands)
      : undefined
    if (parsedCommand && localCommand?.type === 'local' && !localCommand.isSensitive) {
      yield {
        type: 'system',
        subtype: 'local_command',
        content: formatCommandInputTags(parsedCommand.commandName, parsedCommand.args),
        uuid: options?.uuid ?? randomUUID(),
        session_id: getSessionId(),
      } as SDKMessage
    }

    const segments: ExtraPromptInput[] = [
      {
        prompt,
        uuid: options?.uuid,
        isMeta: options?.isMeta,
        isSynthetic: options?.isSynthetic,
        origin: options?.origin,
      },
      ...(options?.extraPrompts ?? []),
    ]
    const messagesFromUserInput: ProcessUserInputBaseResult['messages'] = []
    let shouldQuery = false
    let allowedTools: string[] | undefined
    let modelFromUserInput: string | undefined
    let resultText: string | undefined
    const consumedSessionMessageUuids: string[] = []

    for (const seg of segments) {
      const segIsSessionMessage = isPendingSessionMessage(seg.uuid)
      const segScheduledTask = getPendingScheduledTask(seg.uuid)
      const skipNonHumanProcessing = Boolean(seg.isSynthetic) || segIsSessionMessage
      const segmentResult: ProcessUserInputBaseResult = await processUserInput({
        input: seg.prompt,
        mode: 'prompt',
        setToolJSX: () => {},
        context: {
          ...processUserInputContext,
          messages: this.mutableMessages,
        },
        messages: this.mutableMessages,
        uuid: seg.uuid,
        isMeta: seg.isMeta,
        skipSlashCommands: skipNonHumanProcessing,
        skipAttachments: skipNonHumanProcessing,
        querySource: 'sdk',
      })

      // A prompt that is not the human's own input (a task notification starting
      // its own turn, a channel message, or a synthetic host notice) keeps its
      // provenance on the messages it produces, as handlePromptSubmit does for
      // the REPL. Without it the turn reads as the user's: a lean session would
      // take a `/skill` the model wrote into a notification for the user's
      // explicit selection, and transcript readers could not distinguish host
      // notices from human prompts.
      const segOrigin: MessageOrigin | undefined = segIsSessionMessage
        ? { kind: 'channel', server: segScheduledTask ? 'scheduled-task' : 'session-collaboration' }
        : seg.origin
      if (seg.isSynthetic || segOrigin) {
        for (const message of segmentResult.messages) {
          if (message.type === 'user') {
            if (seg.isSynthetic) {
              message.isSynthetic = true
            }
            if (segOrigin) {
              message.origin = segOrigin
              if (segScheduledTask) {
                message.scheduledTask = segScheduledTask
                message.isMeta = false
              }
            }
          }
        }
      }

      messagesFromUserInput.push(...segmentResult.messages)
      shouldQuery = shouldQuery || segmentResult.shouldQuery
      if (segmentResult.allowedTools) {
        allowedTools = allowedTools
          ? [...new Set([...allowedTools, ...segmentResult.allowedTools])]
          : segmentResult.allowedTools
      }
      if (segmentResult.model !== undefined) modelFromUserInput = segmentResult.model
      if (segmentResult.resultText !== undefined) resultText = segmentResult.resultText
      if (segIsSessionMessage && seg.uuid) consumedSessionMessageUuids.push(seg.uuid)
    }

    const isSessionMessage = consumedSessionMessageUuids.length > 0

    // Push new messages, including user input and any attachments
    this.mutableMessages.push(...messagesFromUserInput)

    // Update params to reflect updates from processing /slash commands
    const messages = [...this.mutableMessages]

    // Persist the user's message(s) to transcript BEFORE entering the query
    // loop. The for-await below only calls recordTranscript when ask() yields
    // an assistant/user/compact_boundary message — which doesn't happen until
    // the API responds. If the process is killed before that (e.g. user clicks
    // Stop in cowork seconds after send), the transcript is left with only
    // queue-operation entries; getLastSessionLog filters those out, returns
    // null, and --resume fails with "No conversation found". Writing now makes
    // the transcript resumable from the point the user message was accepted,
    // even if no API response ever arrives.
    //
    // --bare / SIMPLE: fire-and-forget. Scripted calls don't --resume after
    // kill-mid-request. The await is ~4ms on SSD, ~30ms under disk contention
    // — the single largest controllable critical-path cost after module eval.
    // Transcript is still written (for post-hoc debugging); just not blocking.
    if (persistSession && messagesFromUserInput.length > 0) {
      const transcriptPromise = recordTranscript(messages)
      if (isBareMode() && !isSessionMessage) {
        trackTranscriptRecord(transcriptPromise)
      } else {
        await transcriptPromise
        if (
          isSessionMessage ||
          isEnvTruthy(process.env.CLAUDE_CODE_EAGER_FLUSH) ||
          isEnvTruthy(process.env.CLAUDE_CODE_IS_COWORK)
        ) {
          await flushPendingTranscript()
        }
      }
    }

    for (const uuid of consumedSessionMessageUuids) {
      consumeSessionMessage(uuid)
    }

    // Filter messages that should be acknowledged after transcript
    const replayableMessages = messagesFromUserInput.filter(
      msg =>
        (msg.type === 'user' &&
          !msg.isMeta && // Skip synthetic caveat messages
          !msg.toolUseResult && // Skip tool results (they'll be acked from query)
          (msg.scheduledTask || messageSelector().selectableUserMessagesFilter(msg))) || // Skip non-user-authored messages (task notifications, etc.)
        (msg.type === 'system' && msg.subtype === 'compact_boundary'), // Always ack compact boundaries
    )
    const messagesToAck = replayUserMessages ? replayableMessages : []

    // Update the ToolPermissionContext based on user input processing (as necessary)
    setAppState(prev => ({
      ...prev,
      toolPermissionContext: {
        ...prev.toolPermissionContext,
        alwaysAllowRules: {
          ...prev.toolPermissionContext.alwaysAllowRules,
          command: allowedTools,
        },
      },
    }))

    const mainLoopModel = modelFromUserInput ?? initialMainLoopModel

    // Recreate after processing the prompt to pick up updated messages and
    // model (from slash commands).
    processUserInputContext = {
      messages,
      setMessages: () => {},
      onChangeAPIKey: () => {},
      handleElicitation: this.config.handleElicitation,
      options: {
        commands,
        debug: false,
        tools,
        ...(refreshTools ? { refreshTools } : {}),
        verbose,
        mainLoopModel,
        refreshMainLoopModel: modelFromUserInput
          ? undefined
          : () =>
              getMainLoopModelOverride() !== initialModelOverride
                ? getMainLoopModel()
                : mainLoopModel,
        thinkingConfig: initialThinkingConfig,
        mcpClients,
        mcpResources: {},
        ideInstallationStatus: null,
        isNonInteractiveSession: true,
        customSystemPrompt,
        appendSystemPrompt,
        theme: resolveThemeSetting(getGlobalConfig().theme),
        agentDefinitions: { activeAgents: agents, allAgents: [] },
        maxBudgetUsd,
      },
      getAppState,
      setAppState,
      abortController: this.abortController,
      readFileState: this.readFileState,
      nestedMemoryAttachmentTriggers: new Set<string>(),
      loadedNestedMemoryPaths: this.loadedNestedMemoryPaths,
      dynamicSkillDirTriggers: new Set<string>(),
      discoveredSkillNames: this.discoveredSkillNames,
      setInProgressToolUseIDs: () => {},
      setResponseLength: () => {},
      updateFileHistoryState: processUserInputContext.updateFileHistoryState,
      updateAttributionState: processUserInputContext.updateAttributionState,
      setSDKStatus,
    }

    headlessProfilerCheckpoint('before_skills_plugins')
    // Cache-only: headless/SDK/CCR startup must not block on network for
    // ref-tracked plugins. CCR populates the cache via CLAUDE_CODE_SYNC_PLUGIN_INSTALL
    // (headlessPluginInstall) or CLAUDE_CODE_PLUGIN_SEED_DIR before this runs;
    // SDK callers that need fresh source can call /reload-plugins.
    const [skills, { enabled: enabledPlugins }] = await Promise.all([
      getSlashCommandToolSkills(getCwd()),
      loadAllPluginsCacheOnly(),
    ])
    headlessProfilerCheckpoint('after_skills_plugins')

    const systemInitInputs = {
      tools,
      mcpClients,
      model: mainLoopModel,
      permissionMode: initialAppState.toolPermissionContext
        .mode as PermissionMode, // TODO: avoid the cast
      commands,
      agents,
      skills,
      plugins: enabledPlugins,
      fastMode: initialAppState.fastMode,
    }
    let reportedWorktree = getCurrentWorktreeSession()
    yield buildSystemInitMessage(systemInitInputs)

    // Record when system message is yielded for headless latency tracking
    headlessProfilerCheckpoint('system_message_yielded')

    if (shouldQuery) {
      for (const goalOutput of localGoalCommandOutputMessages(messagesFromUserInput)) {
        yield goalOutput
      }
    }

    if (!shouldQuery) {
      // Return the results of local slash commands.
      // Use messagesFromUserInput (not replayableMessages) for command output
      // because selectableUserMessagesFilter excludes local-command-stdout tags.
      let latestLocalCommandName: string | null = null
      for (const msg of messagesFromUserInput) {
        if (msg.type === 'system' && msg.subtype === 'local_command') {
          const commandName = readXmlTag(msg.content, COMMAND_NAME_TAG)
          if (commandName) {
            latestLocalCommandName = commandName.replace(/^\//, '')
          }
        }

        if (
          msg.type === 'user' &&
          typeof msg.message.content === 'string' &&
          (msg.message.content.includes(`<${LOCAL_COMMAND_STDOUT_TAG}>`) ||
            msg.message.content.includes(`<${LOCAL_COMMAND_STDERR_TAG}>`) ||
            msg.isCompactSummary)
        ) {
          yield {
            type: 'user',
            message: {
              ...msg.message,
              content: stripAnsi(msg.message.content),
            },
            session_id: getSessionId(),
            parent_tool_use_id: null,
            uuid: msg.uuid,
            timestamp: msg.timestamp,
            isReplay: !msg.isCompactSummary,
            isSynthetic: msg.isSynthetic || msg.isMeta || msg.isVisibleInTranscriptOnly,
          } as SDKUserMessageReplay
        }

        // Local command output — yield as a synthetic assistant message so
        // RC renders it as assistant-style text rather than a user bubble.
        // Emitted as assistant (not the dedicated SDKLocalCommandOutputMessage
        // system subtype) so mobile clients + session-ingress can parse it.
        if (
          msg.type === 'system' &&
          msg.subtype === 'local_command' &&
          typeof msg.content === 'string' &&
          (msg.content.includes(`<${LOCAL_COMMAND_STDOUT_TAG}>`) ||
            msg.content.includes(`<${LOCAL_COMMAND_STDERR_TAG}>`))
        ) {
          if (latestLocalCommandName === 'goal') {
            yield toSDKLocalCommandOutputMessage(msg)
          } else {
            yield localCommandOutputToSDKAssistantMessage(msg.content, msg.uuid)
          }
          latestLocalCommandName = null
        }

        if (msg.type === 'system' && msg.subtype === 'compact_boundary') {
          yield {
            type: 'system',
            subtype: 'compact_boundary' as const,
            session_id: getSessionId(),
            uuid: msg.uuid,
            compact_metadata: toSDKCompactMetadata(msg.compactMetadata),
          } as SDKCompactBoundaryMessage
        }
      }

      if (persistSession) {
        await recordTranscript(messages)
        if (
          isEnvTruthy(process.env.CLAUDE_CODE_EAGER_FLUSH) ||
          isEnvTruthy(process.env.CLAUDE_CODE_IS_COWORK)
        ) {
          await flushPendingTranscript()
        }
      }

      yield {
        type: 'result',
        subtype: 'success',
        is_error: false,
        duration_ms: Date.now() - startTime,
        duration_api_ms: getTotalAPIDuration(),
        // Generation-only timings for this turn. `duration_api_ms` covers the whole request
        // including prefill, so a tokens/sec reading built from it understates fast models on
        // long contexts; decode_ms is the span tokens were actually being emitted over.
        ttft_ms: this.totalTtftMs,
        decode_ms: this.totalDecodeMs,
        num_turns: messages.length - 1,
        result: resultText ?? '',
        stop_reason: null,
        session_id: getSessionId(),
        total_cost_usd: getTotalCost(),
        usage: this.totalUsage,
        modelUsage: getModelUsage(),
        permission_denials: this.permissionDenials,
        fast_mode_state: getFastModeState(
          mainLoopModel,
          getAppState().fastMode,
        ),
        uuid: randomUUID(),
      }
      return
    }

    const checkpointMessages = messagesFromUserInput.filter(messageSelector().selectableUserMessagesFilter)
    if (fileHistoryEnabled() && persistSession) {
      for (const message of checkpointMessages) {
        await fileHistoryMakeSnapshot(updater => setAppState(prev => ({ ...prev, fileHistory: updater(prev.fileHistory) })), message.uuid)
      }
    }

    let checkpointCompleted = false
    const completeCheckpoint = async () => {
      if (checkpointCompleted) return
      checkpointCompleted = true
      const checkpointMessage = checkpointMessages.at(-1)
      if (persistSession && checkpointMessage) {
        await fileHistoryCompleteSnapshot(updater => setAppState(prev => ({ ...prev, fileHistory: updater(prev.fileHistory) })), checkpointMessage.uuid).catch(logError)
        await flushPendingTranscript()
      }
    }

    // Track current message usage (reset on each message_start)
    let currentMessageUsage: NonNullableUsage = EMPTY_USAGE
    // Same scope as currentMessageUsage: an attempt that dies before committing must
    // discard its timings too, otherwise a retried request bills prefill time twice.
    let currentMessageTtftMs: number | undefined = undefined
    let currentMessageTtftCommitted = false
    let currentMessageProducedAssistant = false
    const discardPendingTtft = () => {
      currentMessageTtftMs = undefined
      currentMessageTtftCommitted = false
      currentMessageProducedAssistant = false
      setInFlightTtftDuration(null)
    }
    const settlePendingTtft = () => {
      if (currentMessageTtftMs !== undefined && !currentMessageTtftCommitted) {
        if (currentMessageProducedAssistant) {
          this.totalTtftMs += currentMessageTtftMs
          commitSessionTtft(currentMessageTtftMs)
          currentMessageTtftCommitted = true
        } else {
          setInFlightTtftDuration(null)
        }
      } else {
        setInFlightTtftDuration(null)
      }
    }
    let turnCount = 1
    let hasAcknowledgedInitialMessages = false
    // Track structured output from StructuredOutput tool calls
    let structuredOutputFromTool: unknown
    // Track the last stop_reason from assistant messages
    let lastStopReason: string | null = null
    // Reference-based watermark so error_during_execution's errors[] is
    // turn-scoped. A length-based index breaks when the 100-entry ring buffer
    // shift()s during the turn — the index slides. If this entry is rotated
    // out, lastIndexOf returns -1 and we include everything (safe fallback).
    const errorLogWatermark = getInMemoryErrors().at(-1)
    // Snapshot count before this query for delta-based retry limiting
    const initialStructuredOutputCalls = jsonSchema
      ? countToolCalls(this.mutableMessages, SYNTHETIC_OUTPUT_TOOL_NAME)
      : 0

    try {
      for await (const message of withFileHistoryCompletion(query({
      messages,
      systemPrompt,
      userContext,
      systemContext,
      canUseTool: wrappedCanUseTool,
      toolUseContext: processUserInputContext,
      fallbackModel,
      querySource: 'sdk',
      maxTurns,
      taskBudget,
    }), completeCheckpoint)) {
      const currentWorktree = getCurrentWorktreeSession()
      if (currentWorktree !== reportedWorktree) {
        // Enter/ExitWorktree changes cwd inside this turn. Publish it before
        // the tool result, after its worktree-state record is visible to Git/UI
        // readers, rather than waiting for the next user message's init.
        await flushPendingTranscript()
        reportedWorktree = currentWorktree
        yield buildSystemInitMessage(systemInitInputs)
      }
      // Record assistant, user, and compact boundary messages
      if (
        message.type === 'assistant' ||
        message.type === 'user' ||
        (message.type === 'system' && message.subtype === 'compact_boundary')
      ) {
        // Before writing a compact boundary, flush any in-memory-only
        // messages up through the preservedSegment tail. Attachments and
        // progress are now recorded inline (their switch cases below), but
        // this flush still matters for the preservedSegment tail walk.
        // If the SDK subprocess restarts before then (claude-desktop kills
        // between turns), tailUuid points to a never-written message →
        // applyPreservedSegmentRelinks fails its tail→head walk → returns
        // without pruning → resume loads full pre-compact history.
        if (
          persistSession &&
          message.type === 'system' &&
          message.subtype === 'compact_boundary'
        ) {
          const tailUuid = message.compactMetadata?.preservedSegment?.tailUuid
          if (tailUuid) {
            const tailIdx = this.mutableMessages.findLastIndex(
              m => m.uuid === tailUuid,
            )
            if (tailIdx !== -1) {
              await recordTranscript(this.mutableMessages.slice(0, tailIdx + 1))
            }
          }
        }
        messages.push(message)
        if (persistSession) {
          // Fire-and-forget for assistant messages. claude.ts yields one
          // assistant message per content block, then mutates the last
          // one's message.usage/stop_reason on message_delta — relying on
          // the write queue's 100ms lazy jsonStringify. Awaiting here
          // blocks ask()'s generator, so message_delta can't run until
          // every block is consumed; the drain timer (started at block 1)
          // elapses first. Interactive CC doesn't hit this because
          // useLogMessages.ts fire-and-forgets. enqueueWrite is
          // order-preserving so fire-and-forget here is safe.
          if (message.type === 'assistant') {
            trackTranscriptRecord(recordTranscript(messages))
          } else {
            await recordTranscript(messages)
          }
        }

        // Acknowledge initial user messages after first transcript recording
        if (!hasAcknowledgedInitialMessages && messagesToAck.length > 0) {
          hasAcknowledgedInitialMessages = true
          for (const msgToAck of messagesToAck) {
            if (msgToAck.type === 'user') {
              yield {
                type: 'user',
                message: msgToAck.message,
                session_id: getSessionId(),
                parent_tool_use_id: null,
                uuid: msgToAck.uuid,
                timestamp: msgToAck.timestamp,
                ...(msgToAck.isSynthetic ? { isSynthetic: true } : {}),
                ...(msgToAck.scheduledTask ? { scheduledTask: msgToAck.scheduledTask } : {}),
                isReplay: true,
              } as SDKUserMessageReplay
            }
          }
        }
      }

      if (message.type === 'user') {
        turnCount++
      }

      switch (message.type) {
        case 'tombstone':
          // Tombstone messages are control signals for removing messages, skip them
          break
        case 'assistant':
          if (message.isApiErrorMessage) {
            // Synthetic error messages from failed requests must never commit a failed stream's TTFT.
            discardPendingTtft()
          } else {
            currentMessageProducedAssistant = true
          }
          // Capture stop_reason if already set (synthetic messages). For
          // streamed responses, this is null at content_block_stop time;
          // the real value arrives via message_delta (handled below).
          if (message.message.stop_reason != null) {
            lastStopReason = message.message.stop_reason
          }
          this.mutableMessages.push(message)
          yield* normalizeMessage(message)
          break
        case 'progress':
          this.mutableMessages.push(message)
          // Record inline so the dedup loop in the next ask() call sees it
          // as already-recorded. Without this, deferred progress interleaves
          // with already-recorded tool_results in mutableMessages, and the
          // dedup walk freezes startingParentUuid at the wrong message —
          // forking the chain and orphaning the conversation on resume.
          if (persistSession) {
            messages.push(message)
            trackTranscriptRecord(recordTranscript(messages))
          }
          yield* normalizeMessage(message)
          break
        case 'user':
          this.mutableMessages.push(message)
          yield* normalizeMessage(message)
          break
        case 'stream_event':
          if (message.event.type === 'message_start') {
            // Settle any prior stream that ended without message_stop (#1481) while discarding
            // abandoned retry attempts that produced no assistant message.
            settlePendingTtft()
            // Reset current message usage and in-flight TTFT for new attempt.
            currentMessageUsage = EMPTY_USAGE
            currentMessageUsage = updateUsage(
              currentMessageUsage,
              message.event.message.usage,
            )
            currentMessageTtftMs = undefined
            currentMessageTtftCommitted = false
            currentMessageProducedAssistant = false
            setInFlightTtftDuration(null)
          }
          if (
            typeof message.ttftMs === 'number' &&
            Number.isFinite(message.ttftMs) &&
            currentMessageTtftMs === undefined
          ) {
            currentMessageTtftMs = message.ttftMs
            setInFlightTtftDuration(message.ttftMs)
          }
          if (message.event.type === 'message_delta') {
            currentMessageUsage = updateUsage(
              currentMessageUsage,
              message.event.usage,
            )
            // Capture stop_reason from message_delta. The assistant message
            // is yielded at content_block_stop with stop_reason=null; the
            // real value only arrives here (see claude.ts message_delta
            // handler). Without this, result.stop_reason is always null.
            if (message.event.delta.stop_reason != null) {
              lastStopReason = message.event.delta.stop_reason
            }
          }
          if (message.event.type === 'message_stop') {
            // Accumulate current message usage into total
            this.totalUsage = accumulateUsage(
              this.totalUsage,
              currentMessageUsage,
            )
            this.totalDecodeMs += message.decodeMs ?? 0
            // Session-scoped twin of the turn totals above: survives across turns so the
            // usage snapshot can report generation speed & TTFT for the whole conversation.
            addToTotalDecodeDuration(message.decodeMs ?? 0)
            if (currentMessageTtftMs !== undefined && !currentMessageTtftCommitted) {
              this.totalTtftMs += currentMessageTtftMs
              commitSessionTtft(currentMessageTtftMs)
              currentMessageTtftCommitted = true
            } else {
              setInFlightTtftDuration(null)
            }
          }

          if (includePartialMessages) {
            yield {
              type: 'stream_event' as const,
              event: message.event,
              session_id: getSessionId(),
              parent_tool_use_id: null,
              uuid: randomUUID(),
            }
          }

          break
        case 'attachment':
          if (message.attachment.type === 'queued_command' && isPendingSessionMessage(message.attachment.source_uuid)) {
            // Keep the stable delivery ID in the transcript index even when
            // compaction removes this attachment from resumed context.
            message.uuid = message.attachment.source_uuid!
          }
          this.mutableMessages.push(message)
          // Record inline (same reason as progress above).
          if (persistSession) {
            messages.push(message)
            if (message.attachment.type === 'queued_command' && isPendingSessionMessage(message.attachment.source_uuid)) {
              await recordTranscript(messages)
              await flushPendingTranscript()
            } else {
              trackTranscriptRecord(recordTranscript(messages))
            }
          }
          if (message.attachment.type === 'queued_command' && message.attachment.source_uuid) {
            consumeSessionMessage(message.attachment.source_uuid)
          }

          // Extract structured output from StructuredOutput tool calls
          if (message.attachment.type === 'structured_output') {
            structuredOutputFromTool = message.attachment.data
          }
          // Handle max turns reached signal from query.ts
          else if (message.attachment.type === 'max_turns_reached') {
            if (persistSession) {
              if (
                isEnvTruthy(process.env.CLAUDE_CODE_EAGER_FLUSH) ||
                isEnvTruthy(process.env.CLAUDE_CODE_IS_COWORK)
              ) {
                await flushPendingTranscript()
              }
            }
            await completeCheckpoint()
            settlePendingTtft()
            yield {
              type: 'result',
              subtype: 'error_max_turns',
              duration_ms: Date.now() - startTime,
              duration_api_ms: getTotalAPIDuration(),
              ttft_ms: this.totalTtftMs,
              decode_ms: this.totalDecodeMs,
              is_error: true,
              num_turns: message.attachment.turnCount,
              stop_reason: lastStopReason,
              session_id: getSessionId(),
              total_cost_usd: getTotalCost(),
              usage: this.totalUsage,
              modelUsage: getModelUsage(),
              permission_denials: this.permissionDenials,
              fast_mode_state: getFastModeState(
                mainLoopModel,
                getAppState().fastMode,
              ),
              uuid: randomUUID(),
              errors: [
                `Reached maximum number of turns (${message.attachment.maxTurns})`,
              ],
            }
            return
          }
          // Yield queued_command attachments as SDK user message replays
          else if (
            replayUserMessages &&
            message.attachment.type === 'queued_command'
          ) {
            yield {
              type: 'user',
              message: {
                role: 'user' as const,
                content: message.attachment.prompt,
              },
              session_id: getSessionId(),
              parent_tool_use_id: null,
              uuid: message.attachment.source_uuid || message.uuid,
              timestamp: message.timestamp,
              isReplay: true,
            } as SDKUserMessageReplay
          }
          break
        case 'stream_request_start':
          // Don't yield stream request start messages
          break
        case 'system': {
          // Snip boundary: replay on our store to remove zombie messages and
          // stale markers. The yielded boundary is a signal, not data to push —
          // the replay produces its own equivalent boundary. Without this,
          // markers persist and re-trigger on every turn, and mutableMessages
          // never shrinks (memory leak in long SDK sessions). The subtype
          // check lives inside the injected callback so feature-gated strings
          // stay out of this file (excluded-strings check).
          const snipResult = this.config.snipReplay?.(
            message,
            this.mutableMessages,
          )
          if (snipResult !== undefined) {
            if (snipResult.executed) {
              this.mutableMessages.length = 0
              this.mutableMessages.push(...snipResult.messages)
            }
            break
          }
          this.mutableMessages.push(message)
          if (
            message.subtype === 'local_command' &&
            isGoalLocalCommandOutputContent(message.content)
          ) {
            if (persistSession) {
              messages.push(message)
              await recordTranscript(messages)
            }
            yield toSDKLocalCommandOutputMessage(message)
          }
          // Yield compact boundary messages to SDK
          if (
            message.subtype === 'compact_boundary' &&
            message.compactMetadata
          ) {
            // Release pre-compaction messages for GC. The boundary was just
            // pushed so it's the last element. query.ts already uses
            // getMessagesAfterCompactBoundary() internally, so only
            // post-boundary messages are needed going forward.
            const mutableBoundaryIdx = this.mutableMessages.length - 1
            if (mutableBoundaryIdx > 0) {
              this.mutableMessages.splice(0, mutableBoundaryIdx)
            }
            const localBoundaryIdx = messages.length - 1
            if (localBoundaryIdx > 0) {
              messages.splice(0, localBoundaryIdx)
            }

            yield {
              type: 'system',
              subtype: 'compact_boundary' as const,
              session_id: getSessionId(),
              uuid: message.uuid,
              compact_metadata: toSDKCompactMetadata(message.compactMetadata),
            }
          }
          if (message.subtype === 'api_error') {
            // Stream retry backoff supersedes any uncommitted in-flight TTFT from the failed attempt.
            discardPendingTtft()
            yield {
              type: 'system',
              subtype: 'api_retry' as const,
              attempt: message.retryAttempt,
              max_retries: message.maxRetries,
              retry_delay_ms: message.retryInMs,
              error_status: message.error.status ?? null,
              error: categorizeRetryableAPIError(message.error),
              ...getRetryableAPIErrorDiagnostics(message.error),
              session_id: getSessionId(),
              uuid: message.uuid,
            }
          }
          if (message.subtype === 'streaming_fallback') {
            // Non-streaming fallback replaces the broken stream; never commit the discarded stream's TTFT.
            discardPendingTtft()
            yield {
              type: 'system',
              subtype: 'streaming_fallback' as const,
              cause: message.cause,
              session_id: getSessionId(),
              uuid: message.uuid,
            }
          }
          // Don't yield other system messages in headless mode
          break
        }
        case 'tool_use_summary':
          // Yield tool use summary messages to SDK
          yield {
            type: 'tool_use_summary' as const,
            summary: message.summary,
            preceding_tool_use_ids: message.precedingToolUseIds,
            session_id: getSessionId(),
            uuid: message.uuid,
          }
          break
      }

      // Check if USD budget has been exceeded
      if (maxBudgetUsd !== undefined && getTotalCost() >= maxBudgetUsd) {
        if (persistSession) {
          if (
            isEnvTruthy(process.env.CLAUDE_CODE_EAGER_FLUSH) ||
            isEnvTruthy(process.env.CLAUDE_CODE_IS_COWORK)
          ) {
            await flushPendingTranscript()
          }
        }
        await completeCheckpoint()
        settlePendingTtft()
        yield {
          type: 'result',
          subtype: 'error_max_budget_usd',
          duration_ms: Date.now() - startTime,
          duration_api_ms: getTotalAPIDuration(),
          ttft_ms: this.totalTtftMs,
          decode_ms: this.totalDecodeMs,
          is_error: true,
          num_turns: turnCount,
          stop_reason: lastStopReason,
          session_id: getSessionId(),
          total_cost_usd: getTotalCost(),
          usage: this.totalUsage,
          modelUsage: getModelUsage(),
          permission_denials: this.permissionDenials,
          fast_mode_state: getFastModeState(
            mainLoopModel,
            getAppState().fastMode,
          ),
          uuid: randomUUID(),
          errors: [`Reached maximum budget ($${maxBudgetUsd})`],
        }
        return
      }

      // Check if structured output retry limit exceeded (only on user messages)
      if (message.type === 'user' && jsonSchema) {
        const currentCalls = countToolCalls(
          this.mutableMessages,
          SYNTHETIC_OUTPUT_TOOL_NAME,
        )
        const callsThisQuery = currentCalls - initialStructuredOutputCalls
        const maxRetries = parseInt(
          process.env.MAX_STRUCTURED_OUTPUT_RETRIES || '5',
          10,
        )
        if (callsThisQuery >= maxRetries) {
          if (persistSession) {
            if (
              isEnvTruthy(process.env.CLAUDE_CODE_EAGER_FLUSH) ||
              isEnvTruthy(process.env.CLAUDE_CODE_IS_COWORK)
            ) {
              await flushPendingTranscript()
            }
          }
          await completeCheckpoint()
          settlePendingTtft()
          yield {
            type: 'result',
            subtype: 'error_max_structured_output_retries',
            duration_ms: Date.now() - startTime,
            duration_api_ms: getTotalAPIDuration(),
            ttft_ms: this.totalTtftMs,
            decode_ms: this.totalDecodeMs,
            is_error: true,
            num_turns: turnCount,
            stop_reason: lastStopReason,
            session_id: getSessionId(),
            total_cost_usd: getTotalCost(),
            usage: this.totalUsage,
            modelUsage: getModelUsage(),
            permission_denials: this.permissionDenials,
            fast_mode_state: getFastModeState(
              mainLoopModel,
              getAppState().fastMode,
            ),
            uuid: randomUUID(),
            errors: [
              `Failed to provide valid structured output after ${maxRetries} attempts`,
            ],
          }
          return
        }
      }
      }
    } finally {
      settlePendingTtft()
    }

    // Stop hooks yield progress/attachment messages AFTER the assistant
    // response (via yield* handleStopHooks in query.ts). Since #23537 pushes
    // those to `messages` inline, last(messages) can be a progress/attachment
    // instead of the assistant — which makes textResult extraction below
    // return '' and -p mode emit a blank line. Allowlist to assistant|user:
    // isResultSuccessful handles both (user with all tool_result blocks is a
    // valid successful terminal state).
    const result = messages.findLast(
      m => m.type === 'assistant' || m.type === 'user',
    )
    // Capture for the error_during_execution diagnostic — isResultSuccessful
    // is a type predicate (message is Message), so inside the false branch
    // `result` narrows to never and these accesses don't typecheck.
    const edeResultType = result?.type ?? 'undefined'
    const edeLastContentType =
      result?.type === 'assistant'
        ? (last(result.message.content)?.type ?? 'none')
        : 'n/a'

    // Capture partial edits on stopped/error turns too, before their result.
    await completeCheckpoint()

    // Flush buffered transcript writes before yielding result.
    // The desktop app kills the CLI process immediately after receiving the
    // result message, so any unflushed writes would be lost.
    if (persistSession) {
      if (
        isEnvTruthy(process.env.CLAUDE_CODE_EAGER_FLUSH) ||
        isEnvTruthy(process.env.CLAUDE_CODE_IS_COWORK)
      ) {
        await flushPendingTranscript()
      }
    }

    if (!isResultSuccessful(result, lastStopReason)) {
      await completeCheckpoint()
      yield {
        type: 'result',
        subtype: 'error_during_execution',
        duration_ms: Date.now() - startTime,
        duration_api_ms: getTotalAPIDuration(),
        ttft_ms: this.totalTtftMs,
        decode_ms: this.totalDecodeMs,
        is_error: true,
        num_turns: turnCount,
        stop_reason: lastStopReason,
        session_id: getSessionId(),
        total_cost_usd: getTotalCost(),
        usage: this.totalUsage,
        modelUsage: getModelUsage(),
        permission_denials: this.permissionDenials,
        fast_mode_state: getFastModeState(
          mainLoopModel,
          getAppState().fastMode,
        ),
        uuid: randomUUID(),
        // Diagnostic prefix: these are what isResultSuccessful() checks — if
        // the result type isn't assistant-with-text/thinking or user-with-
        // tool_result, and stop_reason isn't end_turn, that's why this fired.
        // errors[] is turn-scoped via the watermark; previously it dumped the
        // entire process's logError buffer (ripgrep timeouts, ENOENT, etc).
        errors: (() => {
          const all = getInMemoryErrors()
          const start = errorLogWatermark
            ? all.lastIndexOf(errorLogWatermark) + 1
            : 0
          return [
            `[ede_diagnostic] result_type=${edeResultType} last_content_type=${edeLastContentType} stop_reason=${lastStopReason}`,
            ...all.slice(start).map(_ => _.error),
          ]
        })(),
      }
      return
    }

    // Extract the text result based on message type
    let textResult = ''
    let isApiError = false

    if (result.type === 'assistant') {
      const lastContent = last(result.message.content)
      if (
        lastContent?.type === 'text' &&
        !SYNTHETIC_MESSAGES.has(lastContent.text)
      ) {
        textResult = lastContent.text
      }
      isApiError = Boolean(result.isApiErrorMessage)
    }

    await completeCheckpoint()

    yield {
      type: 'result',
      subtype: 'success',
      is_error: isApiError,
      duration_ms: Date.now() - startTime,
      duration_api_ms: getTotalAPIDuration(),
      ttft_ms: this.totalTtftMs,
      decode_ms: this.totalDecodeMs,
      num_turns: turnCount,
      result: textResult,
      stop_reason: lastStopReason,
      session_id: getSessionId(),
      total_cost_usd: getTotalCost(),
      usage: this.totalUsage,
      modelUsage: getModelUsage(),
      permission_denials: this.permissionDenials,
      structured_output: structuredOutputFromTool,
      fast_mode_state: getFastModeState(
        mainLoopModel,
        getAppState().fastMode,
      ),
      uuid: randomUUID(),
    }
  }

  interrupt(): void {
    this.abortController.abort()
  }

  getMessages(): readonly Message[] {
    return this.mutableMessages
  }

  getReadFileState(): FileStateCache {
    return this.readFileState
  }

  getSessionId(): string {
    return getSessionId()
  }

  setModel(model: string): void {
    this.config.userSpecifiedModel = model
  }
}

function* localGoalCommandOutputMessages(
  messages: Message[],
): Generator<SDKMessage, void, unknown> {
  let latestLocalCommandName: string | null = null
  for (const msg of messages) {
    if (msg.type !== 'system' || msg.subtype !== 'local_command') continue

    const commandName = readXmlTag(msg.content, COMMAND_NAME_TAG)
    if (commandName) {
      latestLocalCommandName = commandName.replace(/^\//, '')
      continue
    }

    if (
      latestLocalCommandName === 'goal' &&
      (msg.content.includes(`<${LOCAL_COMMAND_STDOUT_TAG}>`) ||
        msg.content.includes(`<${LOCAL_COMMAND_STDERR_TAG}>`))
    ) {
      yield toSDKLocalCommandOutputMessage(msg)
      latestLocalCommandName = null
    }
  }
}

function toSDKLocalCommandOutputMessage(message: Message): SDKMessage {
  return {
    type: 'system',
    subtype: 'local_command_output',
    content: message.type === 'system' ? stripAnsi(message.content) : '',
    uuid: message.uuid,
    session_id: getSessionId(),
  } as SDKMessage
}

function readXmlTag(text: string, tag: string): string | null {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = text.match(new RegExp(`<${escaped}>([\\s\\S]*?)</${escaped}>`, 'i'))
  return match?.[1]?.trim() ?? null
}

/**
 * Sends a single prompt to the Claude API and returns the response.
 * Assumes that claude is being used non-interactively -- will not
 * ask the user for permissions or further input.
 *
 * Convenience wrapper around QueryEngine for one-shot usage.
 */
export async function* ask({
  commands,
  prompt,
  promptUuid,
  isMeta,
  isSynthetic,
  origin,
  extraPrompts,
  cwd,
  tools,
  refreshTools,
  mcpClients,
  verbose = false,
  thinkingConfig,
  maxTurns,
  maxBudgetUsd,
  taskBudget,
  canUseTool,
  mutableMessages = [],
  getReadFileCache,
  setReadFileCache,
  customSystemPrompt,
  appendSystemPrompt,
  userSpecifiedModel,
  fallbackModel,
  jsonSchema,
  getAppState,
  setAppState,
  abortController,
  replayUserMessages = false,
  includePartialMessages = false,
  handleElicitation,
  agents = [],
  setSDKStatus,
  orphanedPermission,
  requiredComputerUse,
}: {
  commands: Command[]
  prompt: string | Array<ContentBlockParam>
  promptUuid?: string
  isMeta?: boolean
  isSynthetic?: boolean
  origin?: MessageOrigin
  extraPrompts?: ExtraPromptInput[]
  cwd: string
  tools: Tools
  refreshTools?: () => Tools
  verbose?: boolean
  mcpClients: MCPServerConnection[]
  thinkingConfig?: ThinkingConfig
  maxTurns?: number
  maxBudgetUsd?: number
  taskBudget?: { total: number }
  canUseTool: CanUseToolFn
  mutableMessages?: Message[]
  customSystemPrompt?: string
  appendSystemPrompt?: string
  userSpecifiedModel?: string
  fallbackModel?: string
  jsonSchema?: Record<string, unknown>
  getAppState: () => AppState
  setAppState: (f: (prev: AppState) => AppState) => void
  getReadFileCache: () => FileStateCache
  setReadFileCache: (cache: FileStateCache) => void
  abortController?: AbortController
  replayUserMessages?: boolean
  includePartialMessages?: boolean
  handleElicitation?: ToolUseContext['handleElicitation']
  agents?: AgentDefinition[]
  setSDKStatus?: (status: SDKStatus, detail?: SDKStatusDetail) => void
  orphanedPermission?: OrphanedPermission
  requiredComputerUse?: QueryEngineConfig['requiredComputerUse']
}): AsyncGenerator<SDKMessage, void, unknown> {
  const engine = new QueryEngine({
    cwd,
    tools,
    refreshTools,
    commands,
    mcpClients,
    agents,
    canUseTool,
    getAppState,
    setAppState,
    initialMessages: mutableMessages,
    readFileCache: cloneFileStateCache(getReadFileCache()),
    customSystemPrompt,
    appendSystemPrompt,
    userSpecifiedModel,
    fallbackModel,
    thinkingConfig,
    maxTurns,
    maxBudgetUsd,
    taskBudget,
    jsonSchema,
    verbose,
    handleElicitation,
    replayUserMessages,
    includePartialMessages,
    setSDKStatus,
    abortController,
    orphanedPermission,
    requiredComputerUse,
    ...(feature('HISTORY_SNIP')
      ? {
          snipReplay: (yielded: Message, store: Message[]) => {
            if (!snipProjection!.isSnipBoundaryMessage(yielded))
              return undefined
            return snipModule!.snipCompactIfNeeded(store, { force: true })
          },
        }
      : {}),
  })

  try {
    yield* engine.submitMessage(prompt, {
      uuid: promptUuid,
      isMeta,
      isSynthetic,
      origin,
      extraPrompts,
    })
  } finally {
    setReadFileCache(engine.getReadFileState())
  }
}
