import type { ChatItem, ToolImage } from '../../core/types'
import type { DiffLine } from '../../core/operations'
import type { IconName } from '../icons'
import { extractLocalImageRefs } from './markdown'

/** 摘要里的一段：“已读 3 个文件”。 */
export type ActivitySegment = {
  key: string
  icon: IconName
  text: string
  count: number
}

/** 一个已经结束的回合的时间窗口：开始取用户消息，结束取这一轮最后一条消息。 */
export type TurnClock = { startedAt?: number; endedAt?: number }

/** 消息流里的一行：普通消息、连续工具调用/思考合成的一组步骤，或一轮处理过程的折叠条。 */
export type ChatRow =
  | { kind: 'message'; key: string; item: ChatItem; turn?: string }
  | {
      kind: 'steps'
      key: string
      steps: ChatItem[]
      /** 属于正在进行的这一轮，步骤时间线默认展开。 */
      live: boolean
      segments: ActivitySegment[]
      /** 属于哪一轮的折叠条（折叠条的 key）；没有就始终显示。 */
      turn?: string
      /** 这一轮处理过程的最后一组：展开时在它后面画一条分隔线，下面是最终回复。 */
      turnEnd?: boolean
    }
  | {
      kind: 'turn'
      key: string
      label: string
      /** 折叠起来的行数（消息 + 步骤组）。 */
      hidden: number
      /** 折起来的步骤里读到的图片：回合收起时仍显示在折叠条下面。 */
      images?: NamedToolImage[]
    }

export type NamedToolImage = {
  image: ToolImage
  name: string
  /** 启发式从文本猜测的图片路径：服务端返回 400/403/404 时静默隐藏，不展示破损重试卡片。 */
  optional?: boolean
}

/** 工具结果里的图片：优先用工具返回的 image block，再补充文本输出里提到的本地截图路径。 */
export function stepImages(item: ChatItem, sessionId?: string): NamedToolImage[] {
  const out: NamedToolImage[] = []
  if (item.images?.length) {
    const input = record(item.input)
    const path = str(input?.file_path) ?? str(input?.Path) ?? str(input?.path) ?? ''
    const base = path.split(/[\\/]/).filter(Boolean).pop()
    for (let index = 0; index < item.images.length; index++) {
      out.push({
        image: item.images[index]!,
        name: base ? (item.images.length > 1 ? `${base} (${index + 1})` : base) : `图片 ${index + 1}`,
      })
    }
  }
  if (sessionId && item.type === 'tool' && item.text && !item.isError) {
    const seenUrls = new Set(out.map((entry) => entry.image.url).filter(Boolean))
    for (const ref of extractLocalImageRefs(item.text, sessionId, undefined, { stripCode: false })) {
      if (seenUrls.has(ref.url)) continue
      seenUrls.add(ref.url)
      out.push({
        image: { mimeType: 'image/png', url: ref.url, version: item.id },
        name: ref.name,
        optional: true,
      })
    }
  }
  return out
}

const isStep = (item: ChatItem) => item.type === 'tool' || item.type === 'thinking'

const TASK_TOOLS = new Set(['TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'TaskOutput', 'TaskStop'])
const BROWSER_TOOLS = new Set([
  'BrowserTabs',
  'BrowserNavigate',
  'BrowserSnapshot',
  'BrowserAct',
  'BrowserInspect',
  'BrowserTakeover',
])
const COMPUTER_USE_TOOLS = new Set([
  'mcp__cc-haha-computer-use__js',
  'mcp__cc-haha-computer-use__js_reset',
  'mcp__cc-haha-computer-use__desktop',
])
const SESSION_REF_TOOLS = new Set([
  'ReadSession',
  'ListSessions',
  'mcp__cc-haha-session-reference__ReadSession',
  'mcp__cc-haha-session-reference__ListSessions',
])
const AGENT_COORD_TOOLS = new Set([
  'Task',
  'Agent',
  'invoke_subagent',
  'define_subagent',
  'manage_subagents',
  'send_message',
  'swarm',
])

const pathOf = (step: ChatItem) => {
  const input = stepInput(step)
  return (
    str(input?.file_path) ??
    str(input?.notebook_path) ??
    str(input?.path) ??
    str(input?.Path) ??
    str(input?.TargetFile) ??
    str(input?.AbsolutePath)
  )
}

/** 一类工具的摘要：返回 [归类 key, 文案, 图标]。同一类里按文件去重计数。 */
function classify(step: ChatItem): { key: string; icon: IconName; dedupe?: string } {
  if (step.type === 'thinking') return { key: 'thinking', icon: 'lightbulb' }
  const name = step.toolName ?? ''
  if (BROWSER_TOOLS.has(name)) return { key: 'browser', icon: 'globe' }
  if (COMPUTER_USE_TOOLS.has(name)) return { key: 'computer', icon: 'laptop' }
  if (SESSION_REF_TOOLS.has(name)) return { key: 'session-ref', icon: 'clock' }
  if (AGENT_COORD_TOOLS.has(name)) return { key: 'agent', icon: 'users' }
  switch (name) {
    case 'Read':
    case 'NotebookRead':
    case 'read_file':
    case 'view_file':
      return { key: 'read', icon: 'file', dedupe: pathOf(step) }
    case 'Write':
    case 'write_file':
    case 'write_to_file':
      return { key: 'write', icon: 'pencil', dedupe: pathOf(step) }
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
    case 'edit_file':
    case 'replace_file_content':
    case 'multi_replace_file_content':
      return { key: 'edit', icon: 'pencil', dedupe: pathOf(step) }
    case 'Bash':
    case 'PowerShell':
    case 'run_command':
      return { key: 'run', icon: 'terminal' }
    case 'Grep':
    case 'grep_search':
    case 'ToolSearch':
      return { key: 'search', icon: 'search' }
    case 'Glob':
    case 'LS':
    case 'list_dir':
    case 'find_by_name':
      return { key: 'find', icon: 'search' }
    case 'WebSearch':
    case 'search_web':
      return { key: 'websearch', icon: 'globe' }
    case 'WebFetch':
      return { key: 'webfetch', icon: 'globe' }
    case 'TodoWrite':
    case 'update_steps':
      return { key: 'todo', icon: 'list-checks' }
    case 'ExitPlanMode':
      return { key: 'plan', icon: 'list-checks' }
    case 'AskUserQuestion':
    case 'ask_question':
      return { key: 'ask', icon: 'info' }
    case 'Skill':
      return { key: 'skill', icon: 'layers' }
    case 'run_workflow':
      return { key: 'workflow', icon: 'play' }
    case 'manage_task':
      return { key: 'task', icon: 'activity' }
    case 'schedule':
      return { key: 'schedule', icon: 'clock' }
    default:
      if (TASK_TOOLS.has(name)) return { key: 'todo', icon: 'list-checks' }
      if (name === 'Antigravity' || name.startsWith('Antigravity: '))
        return { key: 'antigravity', icon: 'cpu' }
      // 同一个 MCP 服务的工具合成一类，不露出内部工具名。
      return { key: `tool:${/^mcp__(.+?)__/.exec(name)?.[1] ?? (name || '工具')}`, icon: 'cpu' }
  }
}

function segmentText(key: string, count: number): string {
  switch (key) {
    case 'thinking':
      return count === 1 ? '思考' : `思考 ${count} 次`
    case 'read':
      return `已读 ${count} 个文件`
    case 'write':
      return `新建 ${count} 个文件`
    case 'edit':
      return `编辑 ${count} 个文件`
    case 'run':
      return `运行 ${count} 条命令`
    case 'search':
      return `搜索 ${count} 次`
    case 'find':
      return count === 1 ? '查找文件' : `查找文件 ${count} 次`
    case 'websearch':
      return count === 1 ? '搜索网页' : `搜索网页 ${count} 次`
    case 'webfetch':
      return `打开 ${count} 个网页`
    case 'browser':
      return count === 1 ? '操作浏览器' : `操作浏览器 ${count} 次`
    case 'computer':
      return count === 1 ? '操作电脑' : `操作电脑 ${count} 次`
    case 'session-ref':
      return count === 1 ? '读取历史会话' : `读取 ${count} 次历史会话`
    case 'agent':
      return `派出 ${count} 个子 Agent`
    case 'todo':
      return '更新待办'
    case 'plan':
      return '提交计划'
    case 'ask':
      return '提问'
    case 'skill':
      return count === 1 ? '使用技能' : `使用技能 ${count} 次`
    case 'workflow':
      return count === 1 ? '运行工作流' : `运行 ${count} 个工作流`
    case 'task':
      return count === 1 ? '管理后台任务' : `管理后台任务 ${count} 次`
    case 'schedule':
      return '设置定时任务'
    case 'antigravity':
      return count === 1 ? '执行 1 步操作' : `执行 ${count} 步操作`
    default: {
      const label = key.slice('tool:'.length)
      return count === 1 ? `调用 ${label}` : `调用 ${label} ${count} 次`
    }
  }
}

/**
 * 一组步骤的摘要，按首次出现的顺序归类计数（规则参考桌面 activityGroupModel）：
 * 读/写/改按文件去重，命令、搜索按次数；没有路径的调用照数。
 */
export function summarizeActivity(steps: readonly ChatItem[]): ActivitySegment[] {
  const order: string[] = []
  const counts = new Map<string, number>()
  const icons = new Map<string, IconName>()
  const seen = new Map<string, Set<string>>()
  for (const step of steps) {
    const { key, icon, dedupe } = classify(step)
    if (!counts.has(key)) {
      order.push(key)
      icons.set(key, icon)
    }
    if (dedupe) {
      const files = seen.get(key) ?? new Set<string>()
      seen.set(key, files)
      if (files.has(dedupe)) continue
      files.add(dedupe)
    }
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return order.map((key) => ({
    key,
    icon: icons.get(key) ?? 'cpu',
    count: counts.get(key) ?? 0,
    text: segmentText(key, counts.get(key) ?? 0),
  }))
}

/** “已读 3 个文件 · 运行 2 条命令”。 */
export function activityLabel(segments: readonly ActivitySegment[]) {
  return segments.map((segment) => segment.text).join(' · ')
}

type GroupDisclosure = { open: ReadonlySet<string>; closed: ReadonlySet<string> }

/** 运行中默认展开，读者手动选择的开合状态在后续流式更新中优先。 */
export function groupIsOpen(ui: GroupDisclosure, key: string, live = false): boolean {
  return ui.open.has(key) || (live && !ui.closed.has(key))
}

export function toggleGroupOpen<T extends GroupDisclosure>(ui: T, key: string, live = false): T {
  const open = new Set(ui.open)
  const closed = new Set(ui.closed)
  if (groupIsOpen(ui, key, live)) {
    open.delete(key)
    closed.add(key)
  } else {
    open.add(key)
    closed.delete(key)
  }
  return { ...ui, open, closed }
}

/** done = 有结果；missing = 这一轮已经结束却没拿到结果（例如被停止）。 */
export type StepState = 'running' | 'waiting' | 'background' | 'error' | 'done' | 'missing'

/** 摘要行尾的状态：等批准 > 失败 > 后台进行中 > 进行中（收起运行中时），颜色之外有文字。 */
export function groupTail(
  states: readonly StepState[],
  options?: { collapsedLive?: boolean }
): { text: string; tone: 'attn' | 'err' | 'run' } | null {
  if (states.includes('waiting')) return { text: '等你批准', tone: 'attn' }
  const failed = states.filter((state) => state === 'error').length
  if (failed) return { text: failed === 1 ? '失败' : `${failed} 项失败`, tone: 'err' }
  if (states.includes('background')) return { text: '后台进行中', tone: 'run' }
  if (options?.collapsedLive && states.includes('running')) return { text: '进行中', tone: 'run' }
  return null
}

export type LiveCascadeSnapshot = {
  prev: ChatItem | null
  curr: ChatItem
  currState: StepState
}

/** 收起中的运行步骤组：取出最近已完成的一步（淡显）与当前正在跑的一步（高亮）。 */
export function liveCascadeSteps(
  steps: readonly ChatItem[],
  stateOf: (step: ChatItem) => StepState
): LiveCascadeSnapshot | null {
  if (!steps.length) return null
  let currIndex = -1
  for (let index = steps.length - 1; index >= 0; index--) {
    const state = stateOf(steps[index]!)
    if (state === 'running' || state === 'waiting') {
      currIndex = index
      break
    }
  }
  if (currIndex < 0) currIndex = steps.length - 1
  const curr = steps[currIndex]!
  let prev: ChatItem | null = null
  for (let index = currIndex - 1; index >= 0; index--) {
    const state = stateOf(steps[index]!)
    if (state === 'done' || state === 'error') {
      prev = steps[index]!
      break
    }
  }
  return { prev, curr, currState: stateOf(curr) }
}

/** 时长文案：45 秒 / 3 分 12 秒 / 1 小时 2 分；不到 1 秒返回空。 */
export function formatTurnDuration(ms: number) {
  const total = Math.floor(ms / 1000)
  if (!Number.isFinite(total) || total < 1) return ''
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  if (hours) return minutes ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`
  if (minutes) return seconds ? `${minutes} 分 ${seconds} 秒` : `${minutes} 分`
  return `${seconds} 秒`
}

const stamp = (value?: string) => {
  const parsed = value ? Date.parse(value) : NaN
  return Number.isFinite(parsed) ? parsed : undefined
}

/**
 * 折叠条上的文案“用时 3 分 12 秒”。历史消息用消息时间；这一页亲眼看着结束的最新一轮
 * （消息没有时间戳）用本地起止时间。算不出时长就只写“处理过程”，不编数字。
 */
export function turnFoldLabel(
  user: ChatItem | undefined,
  turnItems: readonly ChatItem[],
  clock?: TurnClock
) {
  const lastStamp = [...turnItems].reverse().map((item) => stamp(item.timestamp)).find((value) => value !== undefined)
  const start = stamp(user?.timestamp) ?? clock?.startedAt
  const end = lastStamp ?? clock?.endedAt
  const duration = start !== undefined && end !== undefined ? formatTurnDuration(end - start) : ''
  // 失败的工具调用折进去之后不能无声无息：折叠条上写明有几步失败，展开才看得到是哪一步。
  const failed = turnItems.filter((item) => item.type === 'tool' && !item.parentToolUseId && item.isError === true).length
  const base = duration ? `用时 ${duration}` : '处理过程'
  return failed ? `${base} · ${failed} 步失败` : base
}

type BaseRow = Exclude<ChatRow, { kind: 'turn' }>

/**
 * 过程中的短说明（「接下来跑一遍测试」）可以折进「用时 ›」；较长的回复、表格、代码块或包含图片的内容是实质结果，
 * 即使后面还跟着收尾工具调用（例如 TodoWrite / update_steps）也不能被藏起来。
 */
export function isSubstantialReply(item: ChatItem): boolean {
  const text = item.text ?? ''
  return (
    text.trim().length > 160 ||
    /^\s*\|.+\|\s*$/m.test(text) ||
    text.includes('```') ||
    /!\[[^\]]*\]\([^)\n]+\)/.test(text) ||
    /\[[^\]]+\]\((?:file:\/\/|\/|~\/|[A-Za-z]:[\\/])[^)\n]+\.(?:png|jpe?g|gif|webp|avif|bmp)(?:[?#][^)\n]*)?\)/i.test(text)
  )
}

/**
 * 连续的工具调用和思考块合成一组；每一轮（用户消息之后）结束后，处理过程
 * （最后一组工具调用之前的全部助手文字和步骤组）折成一行“用时 …”，最终回复留在外面。
 * 正在进行的这一轮不折。折叠条的开合状态放在页面里，用 {@link visibleChatRows} 过滤。
 */
export function buildChatRows(
  items: readonly ChatItem[],
  turnActive: boolean,
  options: { clock?: TurnClock; sessionId?: string } = {}
): ChatRow[] {
  let lastUser = -1
  items.forEach((item, index) => {
    if (item.type === 'user') lastUser = index
  })
  const base: { row: BaseRow; index: number }[] = []
  let group: { start: number; steps: ChatItem[] } | null = null
  const flush = () => {
    if (!group) return
    const live = turnActive && group.start > lastUser
    base.push({
      index: group.start,
      row: {
        kind: 'steps',
        key: `steps:${group.steps[0].id}`,
        steps: group.steps,
        live,
        segments: summarizeActivity(group.steps),
      },
    })
    group = null
  }
  items.forEach((item, index) => {
    if (isStep(item)) {
      if (!group) group = { start: index, steps: [] }
      group.steps.push(item)
      return
    }
    flush()
    base.push({ index, row: { kind: 'message', key: item.id, item } })
  })
  flush()

  // 按用户消息切成回合；回合 = 用户消息之后到下一条用户消息之前。
  const isUser = (entry: { row: BaseRow }) => entry.row.kind === 'message' && entry.row.item.type === 'user'
  const rows: ChatRow[] = []
  let cursor = 0
  while (cursor < base.length) {
    const user = isUser(base[cursor]) ? (base[cursor].row as { item: ChatItem }).item : undefined
    if (user) rows.push(base[cursor].row)
    const first = cursor + (user ? 1 : 0)
    let end = first
    while (end < base.length && !isUser(base[end])) end++
    const turn = base.slice(first, end)
    const live = turnActive && end === base.length
    const lastSteps = turn.findLastIndex((entry) => entry.row.kind === 'steps')
    if (live || lastSteps < 0) {
      rows.push(...turn.map((entry) => entry.row))
    } else {
      // 一轮里最后一条有文字的助手回复就是答案，哪怕它后面还跟着收尾的工具调用（TodoWrite、取后台输出）。
      const lastReply = turn.findLast(
        (entry) => entry.row.kind === 'message' && entry.row.item.type === 'assistant' && !!entry.row.item.text?.trim()
      )
      const folded = new Set(
        turn
          .slice(0, lastSteps + 1)
          .filter(
            (entry) =>
              entry.row.kind === 'steps' ||
              (entry.row.kind === 'message' &&
                entry.row.item.type === 'assistant' &&
                entry !== lastReply &&
                !isSubstantialReply(entry.row.item))
          )
          .map((entry) => entry.row)
      )
      const key = `turn:${turn.find((entry) => folded.has(entry.row))?.row.key}`
      const turnItems = items.slice(turn[0].index, end < base.length ? base[end].index : items.length)
      const images = turn.flatMap((entry) =>
        entry.row.kind === 'steps' && folded.has(entry.row)
          ? entry.row.steps.flatMap((step) => stepImages(step, options.sessionId))
          : []
      )
      rows.push({
        kind: 'turn',
        key,
        label: turnFoldLabel(user, turnItems, end === base.length ? options.clock : undefined),
        hidden: folded.size,
        ...(images.length ? { images } : {}),
      })
      turn.forEach((entry, position) => {
        if (!folded.has(entry.row)) rows.push(entry.row)
        else if (entry.row.kind === 'steps')
          rows.push({ ...entry.row, turn: key, ...(position === lastSteps ? { turnEnd: true } : {}) })
        else rows.push({ ...entry.row, turn: key })
      })
    }
    cursor = end
  }
  return rows
}

/** 折叠条没展开的回合，里面的行不进列表。 */
export function visibleChatRows(rows: readonly ChatRow[], open: ReadonlySet<string>): ChatRow[] {
  return rows.filter((row) => row.kind === 'turn' || !row.turn || open.has(row.turn))
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}
const str = (value: unknown) => (typeof value === 'string' ? value : undefined)

/** 流式阶段只有部分 JSON；能解析就用，不能就当作还没有输入。 */
export function stepInput(item: ChatItem): Record<string, unknown> | null {
  const input = record(item.input)
  if (input) return input
  if (!item.partialInput) return null
  try {
    return record(JSON.parse(item.partialInput))
  } catch {
    return null
  }
}

/** 工作目录下的路径显示为相对路径，其余原样（兼容 Windows 盘符大小写差异）。 */
export function relativePath(path: string, workDir?: string | null) {
  if (!workDir) return path
  const normalize = (value: string) => value.replace(/\\/g, '/').replace(/\/+$/, '')
  const base = normalize(workDir)
  const target = normalize(path)
  if (!base) return path
  if (/^[A-Za-z]:\//.test(base) && /^[A-Za-z]:\//.test(target)) {
    if (target.toLowerCase().startsWith(`${base.toLowerCase()}/`)) return target.slice(base.length + 1)
    return path
  }
  if (target.startsWith(`${base}/`)) return target.slice(base.length + 1)
  return path
}

/**
 * 从会话工作目录推断本机用户主目录前缀（`/Users/<name>`、`/home/<name>` 或 Windows `C:/Users/<name>`），
 * 把 `~/...` 展开后再做工作区相对路径判定，避免工作区内的 `~/...` 路径被误判为「在工作区外」。
 */
export function resolveWorkspaceFilePath(targetPath: string, workDir?: string | null): string | null {
  const trimmed = targetPath.trim()
  if (!trimmed) return null
  const isAbsolute = /^(?:~\/|\/|[A-Za-z]:[\\/])/.test(trimmed)
  if (!isAbsolute) return trimmed.replace(/^\.\//, '')
  if (!workDir) return null
  let candidate = trimmed
  if (trimmed.startsWith('~/')) {
    const normalizedWorkDir = workDir.replace(/\\/g, '/')
    const homeMatch = /^(?:\/(?:Users|home)\/[^/]+|[A-Za-z]:\/Users\/[^/]+)/i.exec(normalizedWorkDir)
    if (!homeMatch) return null
    candidate = `${homeMatch[0]}/${trimmed.slice(2)}`
  }
  const rel = relativePath(candidate, workDir)
  if (rel !== candidate && !rel.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(rel)) {
    return rel
  }
  return null
}

const firstLine = (value: string) => value.trim().split('\n')[0] ?? ''

export type StepLabel = {
  verb: string
  object?: string
  /** 路径、命令、模式等用等宽；自然语言（子 Agent 说明、搜索词）用正文字体。 */
  mono: boolean
  added?: number
  removed?: number
}

const SENSITIVE_FIELD_RE = /pass(?:word|code)?|secret|token|pin|otp|cvv|cvc|credit.?card|密码|口令|验证码|密钥/i
const RAW_REF_RE = /^@?e\d+$/i

function cleanBrowserTarget(label: unknown): string {
  if (typeof label !== 'string') return ''
  const trimmed = label.trim()
  return trimmed && !RAW_REF_RE.test(trimmed) ? trimmed : ''
}

function maskBrowserValue(value: string, sensitive?: boolean, label?: string): string {
  if (sensitive || (label && SENSITIVE_FIELD_RE.test(label))) return '••••••'
  return value
}

/** 把 BrowserAct 的步骤数组转成人类可读动作，隐藏 `@eN` 并打码敏感输入。 */
export function describeBrowserActSteps(input: Record<string, unknown> | null): string[] {
  const steps = Array.isArray(input?.steps) ? input.steps : []
  if (!steps.length) return []
  return steps.map((raw) => {
    const step = record(raw) ?? {}
    const action = str(step.action) ?? 'click'
    const target = cleanBrowserTarget(step.label)
    const rawValue = str(step.text) ?? str(step.value) ?? ''
    const safeValue = rawValue ? maskBrowserValue(rawValue, step.sensitive === true, target) : ''
    switch (action) {
      case 'click':
        return target ? `点击「${target}」` : '点击页面元素'
      case 'dblclick':
        return target ? `双击「${target}」` : '双击页面元素'
      case 'fill':
      case 'type':
        return target
          ? `在「${target}」输入 ${safeValue || '内容'}`
          : `输入 ${safeValue || '内容'}`
      case 'press':
        return `按键 ${str(step.key) ?? ''}`.trim()
      case 'select':
        return target ? `选择「${target}」为 ${safeValue}` : `选择 ${safeValue}`.trim()
      case 'hover':
        return target ? `悬停在「${target}」` : '悬停页面元素'
      case 'scroll':
        return '滚动页面'
      case 'wait':
        return '等待页面'
      case 'dialog':
        return step.accept === false ? '取消页面弹窗' : '确认页面弹窗'
      default:
        return target ? `${action}「${target}」` : '页面交互'
    }
  })
}

export function describeStep(item: ChatItem, workDir?: string | null): StepLabel {
  if (item.type === 'thinking') return { verb: '思考过程', mono: false }
  const input = stepInput(item)
  const name = item.toolName ?? ''
  const path =
    str(input?.file_path) ??
    str(input?.notebook_path) ??
    str(input?.path) ??
    str(input?.Path) ??
    str(input?.TargetFile) ??
    str(input?.AbsolutePath)
  const file = path ? relativePath(path, workDir) : undefined
  switch (name) {
    case 'Read':
    case 'read_file':
    case 'view_file':
      return { verb: '读取', object: file, mono: true }
    case 'Edit':
    case 'MultiEdit':
    case 'edit_file':
    case 'replace_file_content':
    case 'multi_replace_file_content': {
      const counts = editCounts(input)
      return { verb: '编辑', object: file, mono: true, ...counts }
    }
    case 'Write':
    case 'NotebookEdit':
    case 'write_file':
    case 'write_to_file':
      return { verb: '写入', object: file, mono: true }
    case 'Bash':
    case 'PowerShell':
    case 'run_command': {
      const command = str(input?.command) ?? str(input?.CommandLine)
      return { verb: '运行', object: command ? firstLine(command) : undefined, mono: true }
    }
    case 'Grep':
    case 'grep_search':
      return { verb: '搜索', object: str(input?.pattern) ?? str(input?.Query), mono: true }
    case 'Glob':
    case 'list_dir':
    case 'find_by_name':
      return { verb: '查找', object: str(input?.pattern) ?? str(input?.Pattern) ?? file, mono: true }
    case 'ToolSearch':
      return { verb: '查找工具', object: str(input?.query), mono: false }
    case 'WebFetch':
      return { verb: '打开', object: str(input?.url), mono: true }
    case 'WebSearch':
    case 'search_web':
      return { verb: '搜网页', object: str(input?.query) ?? str(input?.Query), mono: false }
    case 'BrowserNavigate': {
      const action = str(input?.action) ?? 'goto'
      if (action === 'back') return { verb: '浏览器后退', mono: false }
      if (action === 'forward') return { verb: '浏览器前进', mono: false }
      if (action === 'reload') return { verb: '刷新页面', mono: false }
      const url = str(input?.url)
      return { verb: '打开网页', object: url ? firstLine(url) : undefined, mono: true }
    }
    case 'BrowserSnapshot':
      return {
        verb: input?.screenshot ? '网页截图' : '读取页面',
        object: input?.screenshot ? '结构与截图' : '页面结构',
        mono: false,
      }
    case 'BrowserAct': {
      const actions = describeBrowserActSteps(input)
      return {
        verb: '操作网页',
        object: actions.length > 1 ? `${actions[0]} 等 ${actions.length} 步` : actions[0],
        mono: false,
      }
    }
    case 'BrowserInspect': {
      const kind = str(input?.kind) ?? 'text'
      const label =
        kind === 'console'
          ? '控制台日志'
          : kind === 'network'
            ? '网络请求'
            : kind === 'eval'
              ? '页面状态'
              : '页面正文'
      return { verb: '检查网页', object: label, mono: false }
    }
    case 'BrowserTabs': {
      const action = str(input?.action) ?? 'list'
      const url = str(input?.url)
      if (action === 'open' || action === 'new')
        return { verb: '新建标签', object: url ? firstLine(url) : undefined, mono: Boolean(url) }
      if (action === 'close') return { verb: '关闭标签', mono: false }
      if (action === 'switch' || action === 'focus') return { verb: '切换标签', mono: false }
      return { verb: '查看标签页', mono: false }
    }
    case 'BrowserTakeover':
      return { verb: '等待接管浏览器', object: str(input?.message) ?? str(input?.reason), mono: false }
    case 'mcp__cc-haha-computer-use__js':
    case 'mcp__cc-haha-computer-use__desktop': {
      const code = str(input?.code)
      const appMatch = code?.match(/getApp\(["']([^"']+)["']\)/)
      return { verb: '操作电脑', object: appMatch?.[1] ?? str(input?.action), mono: false }
    }
    case 'mcp__cc-haha-computer-use__js_reset':
      return { verb: '重置桌面会话', mono: false }
    case 'ReadSession':
    case 'mcp__cc-haha-session-reference__ReadSession':
      return { verb: '读取历史会话', object: str(input?.sessionId), mono: true }
    case 'ListSessions':
    case 'mcp__cc-haha-session-reference__ListSessions':
      return { verb: '列出历史会话', mono: false }
    case 'Task':
    case 'Agent':
    case 'invoke_subagent':
      return {
        verb: '子 Agent',
        object:
          str(input?.description) ??
          str(input?.Role) ??
          str(input?.subagent_type) ??
          str(input?.TypeName),
        mono: false,
      }
    case 'define_subagent':
      return { verb: '定义子 Agent', object: str(input?.Name), mono: true }
    case 'manage_subagents':
      return { verb: '管理子 Agent', object: str(input?.Action), mono: false }
    case 'send_message':
      return { verb: '发送消息', object: str(input?.Recipient), mono: true }
    case 'swarm':
      return { verb: '协作蜂群', object: str(input?.action) ?? str(input?.title), mono: false }
    case 'run_workflow':
      return { verb: '工作流', object: str(input?.Description), mono: false }
    case 'manage_task':
      return { verb: '后台任务', object: str(input?.Action), mono: false }
    case 'schedule':
      return { verb: '定时任务', object: str(input?.CronExpression) ?? str(input?.Prompt), mono: false }
    case 'Skill':
      return { verb: '使用技能', object: str(input?.skill) ?? str(input?.name), mono: true }
    case 'TodoWrite':
    case 'update_steps': {
      const list = Array.isArray(input?.todos)
        ? input.todos.length
        : Array.isArray(input?.steps)
          ? input.steps.length
          : undefined
      return { verb: '更新待办', object: list ? `${list} 项` : undefined, mono: false }
    }
    case 'ExitPlanMode':
      return { verb: '提交计划', mono: false }
    case 'AskUserQuestion':
    case 'ask_question': {
      const first = Array.isArray(input?.questions) ? input.questions[0] : undefined
      const question =
        first && typeof first === 'object' ? str((first as Record<string, unknown>).question) : undefined
      return { verb: '提问', object: question, mono: false }
    }
    default: {
      // MCP 工具名形如 mcp__server__tool，拆成“server · tool”，不直接露出内部名字。
      const mcp = /^mcp__(.+?)__(.+)$/.exec(name)
      if (mcp) return { verb: '调用', object: `${mcp[1]} · ${mcp[2]}`, mono: true }
      const agyTitle = name.startsWith('Antigravity: ') ? name.slice('Antigravity: '.length).trim() : ''
      const object =
        file ??
        str(input?.command) ??
        str(input?.CommandLine) ??
        str(input?.pattern) ??
        str(input?.url) ??
        str(input?.description) ??
        str(input?.Description) ??
        str(input?.toolSummary) ??
        str(input?.query)
      if (agyTitle) {
        return {
          verb: '执行',
          object: object ? `${agyTitle} · ${firstLine(object)}` : agyTitle,
          mono: Boolean(file || str(input?.command) || str(input?.CommandLine) || str(input?.url)),
        }
      }
      return {
        verb: name || '工具',
        object: object ? firstLine(object) : undefined,
        mono: !!(file || str(input?.command) || str(input?.pattern) || str(input?.url)),
      }
    }
  }
}

function editEntries(input: Record<string, unknown> | null): Record<string, unknown>[] {
  if (!input) return []
  const list = Array.isArray(input.edits)
    ? input.edits
    : Array.isArray(input.Edits)
      ? input.Edits
      : Array.isArray(input.ReplacementChunks)
        ? input.ReplacementChunks
        : null
  if (list) return list.map(record).filter((edit) => edit !== null)
  return [input]
}

/** Edit / MultiEdit 的输入里能可靠算出的增删行数。 */
export function editCounts(input: Record<string, unknown> | null) {
  const edits = editEntries(input)
  let added = 0
  let removed = 0
  let counted = false
  for (const edit of edits) {
    const before = str(edit.old_string) ?? str(edit.Target) ?? str(edit.TargetContent)
    const after = str(edit.new_string) ?? str(edit.Replacement) ?? str(edit.ReplacementContent)
    if (before === undefined || after === undefined) continue
    counted = true
    for (const line of lineDiff(before, after)) {
      if (line.kind === 'add') added++
      else if (line.kind === 'remove') removed++
    }
  }
  return counted ? { added, removed } : {}
}

const splitLines = (value: string) =>
  value === '' ? [] : value.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n')

/**
 * 两段文本的逐行差异。先去掉相同的首尾行；中间部分不大时用最长公共子序列，
 * 太大时整体算作删除+新增，避免在手机上做平方级计算。
 */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = splitLines(before)
  const b = splitLines(after)
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  )
    tail++
  const context = (text: string): DiffLine => ({ text, kind: 'context' })
  const middleA = a.slice(head, a.length - tail)
  const middleB = b.slice(head, b.length - tail)
  const middle: DiffLine[] = []
  if (middleA.length * middleB.length > 40000) {
    for (const text of middleA) middle.push({ text, kind: 'remove' })
    for (const text of middleB) middle.push({ text, kind: 'add' })
  } else {
    const n = middleA.length
    const m = middleB.length
    const table: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        table[i][j] =
          middleA[i] === middleB[j]
            ? table[i + 1][j + 1] + 1
            : Math.max(table[i + 1][j], table[i][j + 1])
    let i = 0
    let j = 0
    while (i < n || j < m) {
      if (i < n && j < m && middleA[i] === middleB[j]) {
        middle.push(context(middleA[i]))
        i++
        j++
      } else if (i < n && (j === m || table[i + 1][j] >= table[i][j + 1])) {
        middle.push({ text: middleA[i], kind: 'remove' })
        i++
      } else {
        middle.push({ text: middleB[j], kind: 'add' })
        j++
      }
    }
  }
  return [...a.slice(0, head).map(context), ...middle, ...a.slice(a.length - tail).map(context)]
}

/** Edit / MultiEdit 展开后的差异：多处修改之间用分隔行标出。 */
export function editDiff(input: Record<string, unknown> | null): DiffLine[] {
  const edits = editEntries(input)
  const lines: DiffLine[] = []
  edits.forEach((edit, index) => {
    const before = str(edit.old_string) ?? str(edit.Target) ?? str(edit.TargetContent)
    const after = str(edit.new_string) ?? str(edit.Replacement) ?? str(edit.ReplacementContent)
    if (before === undefined || after === undefined) return
    if (edits.length > 1) lines.push({ text: `第 ${index + 1} 处`, kind: 'hunk' })
    lines.push(...lineDiff(before, after))
  })
  return lines
}

/** 长输出只留最后几行，并说明省略了多少。 */
export function outputTail(text: string, maxLines = 12) {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n')
  if (lines.length <= maxLines) return { text: lines.join('\n'), omitted: 0 }
  return { text: lines.slice(-maxLines).join('\n'), omitted: lines.length - maxLines }
}

/** 其他工具的输入：字符串原样，其他值紧凑 JSON；每项一行。 */
export function formatInput(input: Record<string, unknown> | null) {
  if (!input) return ''
  return Object.entries(input)
    .map(([key, value]) => {
      const text = typeof value === 'string' ? value : JSON.stringify(value)
      return `${key}: ${text && text.length > 600 ? `${text.slice(0, 600)}…` : text}`
    })
    .join('\n')
}
