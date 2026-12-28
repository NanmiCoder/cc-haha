/**
 * A scripted stand-in for a model, used by the mock-LLM agent lane.
 *
 * The lane runs the real server and the real CLI, and points the CLI at a local
 * Anthropic-compatible endpoint (`server.ts`) whose replies come from here. That is
 * the only fake in the chain, so everything a contributor can break between "the
 * user typed" and "the model's tool call landed on disk and its result went back
 * upstream" is exercised on every run, with no credentials and no network.
 *
 * It reacts to the same plain-language prompts the live lane sends to a real model
 * (`agent-flow/liveScenarios.ts`), so one scenario catalog serves both lanes: the
 * mock proves the plumbing deterministically, the live lane proves a real model
 * still lands on the same outcome.
 *
 * Pure module: the decision of what to reply is unit-testable without a socket.
 */

export type MockContentBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }

export type MockReply =
  | {
    kind: 'message'
    content: MockContentBlock[]
    stopReason: 'end_turn' | 'tool_use' | 'refusal'
    /** Delay between streamed text chunks; only the interrupt scenario needs it. */
    chunkDelayMs?: number
  }
  | { kind: 'error'; status: number; errorType: string; message: string }

type RequestBlock = {
  name?: string
  type?: string
  text?: string
  content?: unknown
  is_error?: boolean
  tool_use_id?: string
}

type RequestMessage = { role?: string; content?: string | RequestBlock[] }

export type MockRequest = {
  model?: string
  system?: string | Array<{ type?: string; text?: string }>
  messages?: RequestMessage[]
  tools?: Array<{
    name?: string
    input_schema?: { properties?: Record<string, { enum?: unknown[] }> }
  }>
}

/** Prompt that makes the scripted model fail the request the way a provider would. */
export const UPSTREAM_ERROR_TRIGGER = 'MOCK_UPSTREAM_ERROR'
export const UPSTREAM_ERROR_MESSAGE = 'mock upstream rejected this request'
export const KIMI_USAGE_LIMIT_TRIGGER = 'MOCK_KIMI_USAGE_LIMIT'
export const KIMI_USAGE_LIMIT_MESSAGE = "You've reached your usage limit for this billing cycle. Your quota will be refreshed in the next cycle. To continue now, purchase extra usage or upgrade your plan: https://www.kimi.com/code/#pricing"
export const GOOGLE_ADC_QUOTA_PROJECT_TRIGGER = 'MOCK_GOOGLE_ADC_QUOTA_PROJECT'
export const GOOGLE_ADC_QUOTA_PROJECT_MESSAGE = 'The aiplatform.googleapis.com API requires a quota project, which is not set by default.'
export const UPSTREAM_REFUSAL_TRIGGER = 'MOCK_UPSTREAM_REFUSAL'
/**
 * Prompt whose history the provider rejects as too long, worded the way
 * OpenAI-compatible gateways word it. Once compacted, the summary no longer
 * carries the prompt and the retry goes through.
 */
export const PROMPT_TOO_LONG_TRIGGER = 'MOCK_PROMPT_TOO_LONG'
export const PROMPT_TOO_LONG_MESSAGE = "This model's maximum context length is 120000 tokens. However, you requested 150000 tokens. Please reduce the length of the messages."
/**
 * The same rejection the way a relay forwards a Chinese provider's: Zhipu's
 * 1261 wording, JSON-escaped by a Python relay, no token counts, wrapped in a
 * 500. Retrying would replay it; only compaction lets the turn through.
 */
export const RELAY_OVERFLOW_TRIGGER = 'MOCK_RELAY_OVERFLOW'
export const RELAY_OVERFLOW_MESSAGE = '{"error":{"code":"1261","message":"Prompt \\u8d85\\u957f"}}'

function blocksOf(message: RequestMessage | undefined): RequestBlock[] {
  if (!message) return []
  if (typeof message.content === 'string') return [{ type: 'text', text: message.content }]
  return Array.isArray(message.content) ? message.content : []
}

function textOf(blocks: RequestBlock[]) {
  return blocks
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text!)
    .join('\n')
}

function toolResultText(block: RequestBlock): string {
  if (typeof block.content === 'string') return block.content
  if (Array.isArray(block.content)) return textOf(block.content as RequestBlock[])
  return ''
}

function systemText(request: MockRequest) {
  if (typeof request.system === 'string') return request.system
  return (request.system ?? []).map((block) => block.text ?? '').join('\n')
}

/**
 * The CLI tells the model where it is in the system prompt. A real model uses that
 * to build absolute paths for its file tools, and so does this one.
 */
export function workingDirectoryOf(request: MockRequest): string | null {
  const match = /Primary working directory:\s*(\S+)/.exec(systemText(request))
  return match ? match[1]! : null
}

/**
 * The user text the model is answering: the last text block of the latest user
 * message. Two rules make that the right block:
 * - CLI-injected context (`<system-reminder>` blocks and the like) rides in the same
 *   message, so tagged blocks are stripped first.
 * - When a turn fails before the model answers, the CLI merges the next prompt into
 *   the same user message rather than sending two in a row. Only the newest block
 *   is what the user just asked.
 */
function latestUserPrompt(messages: RequestMessage[]) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!
    if (message.role !== 'user') continue
    const texts = blocksOf(message)
      .filter((block) => block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text!.replace(/<([a-z_-]+)>[\s\S]*?<\/\1>/g, '').trim())
      .filter(Boolean)
    if (texts.length > 0) return texts[texts.length - 1]!
  }
  return ''
}

function hasTool(request: MockRequest, name: string) {
  return (request.tools ?? []).some((tool) => tool.name === name)
}

let toolUseCounter = 0
function nextToolUseId() {
  toolUseCounter += 1
  return `toolu_mock_${String(toolUseCounter).padStart(4, '0')}`
}

function text(textValue: string, chunkDelayMs?: number): MockReply {
  return {
    kind: 'message',
    content: [{ type: 'text', text: textValue }],
    stopReason: 'end_turn',
    ...(chunkDelayMs ? { chunkDelayMs } : {}),
  }
}

function toolUse(name: string, input: Record<string, unknown>): MockReply {
  return {
    kind: 'message',
    content: [{ type: 'tool_use', id: nextToolUseId(), name, input }],
    stopReason: 'tool_use',
  }
}

/**
 * Decides the reply. Requests without the agent's tools are the CLI's side calls
 * (titles, summaries); they get a short neutral answer so they never steer a turn.
 */
export function decideReply(request: MockRequest): MockReply {
  const messages = request.messages ?? []
  const last = messages[messages.length - 1]
  const prompt = latestUserPrompt(messages)

  // Compaction is a real CLI side request. Keep it streaming long enough for
  // progress to cross the server after a canceled question, rather than using
  // the generic neutral title reply that ends before the throttle can fire.
  if (textOf(blocksOf(last)).includes('CRITICAL: Respond with TEXT ONLY')) {
    return text(`<summary>${'The user canceled an A/B question. Nothing was changed. Continue normally.\n'.repeat(24)}</summary>`, 60)
  }

  if (prompt.includes(PROMPT_TOO_LONG_TRIGGER)) {
    return { kind: 'error', status: 400, errorType: 'invalid_request_error', message: PROMPT_TOO_LONG_MESSAGE }
  }

  if (prompt.includes(RELAY_OVERFLOW_TRIGGER)) {
    return { kind: 'error', status: 500, errorType: 'api_error', message: RELAY_OVERFLOW_MESSAGE }
  }

  if (prompt.includes(UPSTREAM_ERROR_TRIGGER)) {
    return { kind: 'error', status: 400, errorType: 'invalid_request_error', message: UPSTREAM_ERROR_MESSAGE }
  }

  if (prompt.includes(KIMI_USAGE_LIMIT_TRIGGER)) {
    return { kind: 'error', status: 403, errorType: 'permission_error', message: KIMI_USAGE_LIMIT_MESSAGE }
  }

  if (prompt.includes(GOOGLE_ADC_QUOTA_PROJECT_TRIGGER)) {
    return { kind: 'error', status: 403, errorType: 'permission_error', message: GOOGLE_ADC_QUOTA_PROJECT_MESSAGE }
  }

  if (prompt.includes(UPSTREAM_REFUSAL_TRIGGER)) {
    return { kind: 'message', content: [], stopReason: 'refusal' }
  }

  const isAgentTurn = hasTool(request, 'Write') || hasTool(request, 'Bash') || hasTool(request, 'PowerShell')
  if (!isAgentTurn) return text('Mock title')

  // A tool just ran: report what came back, the way a model summarises a result.
  const results = blocksOf(last).filter((block) => block.type === 'tool_result')
  if (prompt.startsWith('MOCK_TEAM_OWNER ')) {
    const { tool, input } = JSON.parse(prompt.slice('MOCK_TEAM_OWNER '.length)) as { tool: string; input: Record<string, unknown> }
    const discovered = results.some(block => Array.isArray(block.content) &&
      block.content.some(reference => reference?.type === 'tool_reference' && reference.tool_name === tool))
    if (results.length === 0 || discovered) {
      if (hasTool(request, tool)) return toolUse(tool, input)
      if (hasTool(request, 'ToolSearch')) return toolUse('ToolSearch', { query: `select:${tool}` })
    }
  }
  if (prompt.startsWith('MOCK_READ_PAGINATION ')) {
    const file_path = JSON.parse(prompt.slice('MOCK_READ_PAGINATION '.length)) as string
    const input = { file_path, limit: 80 }
    const result = results.map(toolResultText).join('\n')
    const reads = messages.filter(message => message.role === 'assistant' &&
      blocksOf(message).some(block => block.type === 'tool_use' && block.name === 'Read')).length
    if (reads === 0 || (reads === 1 && result.includes('PAGE_ROW_080_END'))) return toolUse('Read', input)
    if (reads === 2 && result.includes('offset=81')) return toolUse('Read', { ...input, offset: 81 })
    return text('Pagination finished')
  }
  // Several writes in one turn, one per request, so a scenario can act between them.
  if (prompt.startsWith('MOCK_WRITE_SEQUENCE ') && hasTool(request, 'Write')) {
    const writes = JSON.parse(prompt.slice('MOCK_WRITE_SEQUENCE '.length)) as Array<Record<string, unknown>>
    const promptIndex = messages.findLastIndex(message => message.role === 'user' && textOf(blocksOf(message)).includes(prompt))
    const issued = messages.slice(promptIndex + 1)
      .filter(message => message.role === 'assistant' && blocksOf(message).some(block => block.type === 'tool_use')).length
    if (issued < writes.length) return toolUse('Write', writes[issued]!)
  }
  if (prompt === 'MOCK_LATE_MCP' && !results.some(block => toolResultText(block).includes('LATE_MCP_AVAILABLE'))) {
    const toolName = 'mcp__late_start__echo'
    if (hasTool(request, toolName)) return toolUse(toolName, {})
    if (hasTool(request, 'ToolSearch') && !results.some(block => block.is_error)) return toolUse('ToolSearch', { query: `select:${toolName}` })
    return text('Late MCP tool is unavailable')
  }
  if (prompt === 'MOCK_DEEPSEEK_SEARCH' && !results.some(block => toolResultText(block).includes('DEEPSEEK_SUMMARY_REACHED_MODEL') || block.is_error)) {
    if (hasTool(request, 'WebSearch')) return toolUse('WebSearch', { query: 'DeepSeek fixture' })
    if (hasTool(request, 'ToolSearch')) return toolUse('ToolSearch', { query: 'select:WebSearch' })
  }
  const imageTool = prompt.startsWith('MOCK_IMAGE_EDIT ') ? 'ImageEdit' : 'ImageGen'
  if (prompt.startsWith('MOCK_IMAGE_')) {
    // A deferred tool may first be loaded by ToolSearch. The next request must
    // invoke the real image tool, rather than treating search as the final result.
    if (results.length === 0 || results.some(block => toolResultText(block).includes(`"${imageTool}"`) ||
      (Array.isArray(block.content) && block.content.some(reference => reference?.type === 'tool_reference' && reference.tool_name === imageTool)))) {
      if (hasTool(request, imageTool)) {
        const properties = request.tools?.find(tool => tool.name === imageTool)?.input_schema?.properties
        const aspectRatios = properties?.aspect_ratio?.enum ?? []
        const resolutions = properties?.resolution?.enum ?? []
        return toolUse(imageTool, {
          prompt: 'A fixture blue square', count: 1,
          aspect_ratio: aspectRatios.includes('4:5') ? '4:5' : '16:9',
          resolution: resolutions.includes('1k') && !resolutions.includes('2k') ? '1k' : '2k',
          ...(imageTool === 'ImageEdit'
            ? { referenced_image_paths: [JSON.parse(prompt.slice('MOCK_IMAGE_EDIT '.length))] }
            : {}),
        })
      }
      if (hasTool(request, 'ToolSearch')) return toolUse('ToolSearch', { query: `select:${imageTool}` })
    }
  }
  if (last?.role === 'user' && results.length > 0) {
    const result = results[results.length - 1]!
    const body = toolResultText(result).trim()
    if (prompt.startsWith('MOCK_SCHEDULED_TASK_RESULTS ') && !result.is_error && hasTool(request, 'ScheduledTask')) {
      try {
        const parsed = JSON.parse(body)
        if (parsed.kind === 'scheduled_task_runs' && parsed.operation === 'listed' && parsed.runs?.[0]?.id) {
          return toolUse('ScheduledTask', { action: 'run', runId: parsed.runs[0].id })
        }
      } catch { /* The ordinary error/result response below exposes invalid fixture output. */ }
    }
    return text(result.is_error ? `The tool failed: ${body}` : `Tool result: ${body}`)
  }

  if (prompt.includes('MOCK_ASK_BEFORE_COMPACT') && hasTool(request, 'AskUserQuestion')) {
    return toolUse('AskUserQuestion', { questions: [{
      question: 'Choose A or B', header: 'Choice', multiSelect: false,
      options: [{ label: 'A', description: 'First option' }, { label: 'B', description: 'Second option' }],
    }] })
  }

  if (prompt.startsWith('MOCK_SESSION_EXPLICIT ') && hasTool(request, 'CreateSessions')) {
    const runtime = JSON.parse(prompt.slice('MOCK_SESSION_EXPLICIT '.length))
    return toolUse('CreateSessions', { requestId: 'mock-explicit', sessions: [{ title: 'Explicit review', prompt: 'Reply with Ready when you are.', runtime, userInstruction: { quote: prompt } }] })
  }
  if (prompt === 'MOCK_SESSION_DELEGATION' && hasTool(request, 'CreateSessions')) {
    return toolUse('CreateSessions', { requestId: 'mock-delegation', sessions: [{ title: 'Independent review', prompt: 'Reply with Ready when you are.' }] })
  }
  const collaborationCall = /^MOCK_SESSION_COLLABORATION (ListSessions|ReadSession|SendSessionMessage|WaitSessions) ([^\n]+)(?:\n|$)/.exec(prompt)
  if (collaborationCall && hasTool(request, collaborationCall[1]!)) {
    return toolUse(collaborationCall[1]!, JSON.parse(collaborationCall[2]!))
  }
  if (prompt === 'MOCK_SCHEDULED_TASK_CREATE' && hasTool(request, 'ScheduledTask')) {
    return toolUse('ScheduledTask', {
      action: 'create', requestId: 'mock-scheduled-task', name: 'Fixture scheduled review', prompt: 'Inspect the disposable fixture.',
      schedule: { kind: 'once', runAt: '2099-01-01T09:00:00+08:00', timeZone: 'Asia/Shanghai' },
    })
  }
  if (prompt.startsWith('MOCK_SCHEDULED_TASK_RESULTS ') && hasTool(request, 'ScheduledTask')) {
    return toolUse('ScheduledTask', { action: 'runs', taskId: prompt.slice('MOCK_SCHEDULED_TASK_RESULTS '.length), limit: 5 })
  }
  if (prompt.startsWith('MOCK_SCHEDULED_TASK_DELETE ') && hasTool(request, 'ScheduledTask')) {
    return toolUse('ScheduledTask', { action: 'delete', id: prompt.slice('MOCK_SCHEDULED_TASK_DELETE '.length) })
  }

  const cwd = workingDirectoryOf(request)
  const write = /Create a file called (\S+?)\.?\s[\s\S]*?(?:single word|containing the word) (\w+)/i.exec(prompt)
  if (write && cwd && hasTool(request, 'Write')) {
    return toolUse('Write', { file_path: `${cwd.replace(/\/$/, '')}/${write[1]}`, content: `${write[2]}\n` })
  }

  const shell = /Run the shell command `([^`]+)`/i.exec(prompt)
  if (shell) {
    const tool = hasTool(request, 'Bash') ? 'Bash' : 'PowerShell'
    if (hasTool(request, tool)) return toolUse(tool, { command: shell[1], description: 'Run the requested command' })
  }
  if (prompt.startsWith('MOCK_NATIVE_POWERSHELL ')) {
    const command = JSON.parse(prompt.slice('MOCK_NATIVE_POWERSHELL '.length))
    if (hasTool(request, 'PowerShell')) return toolUse('PowerShell', { command, description: 'Run a native PowerShell fixture' })
    return text('PowerShell was unavailable')
  }

  const count = /Count from 1 to (\d+)/i.exec(prompt)
  if (count) {
    const lines = Array.from({ length: Number(count[1]) }, (_, index) => String(index + 1))
    return text(lines.join('\n'), 40)
  }

  return text('Ready when you are.')
}
