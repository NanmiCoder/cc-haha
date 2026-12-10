import { memo, useMemo, type ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import { Text } from '../Text'
import type { ChatItem } from '../../core/types'
import { DiffView, HaloDot, Icon, Mono, Spinner, useColors } from '../kit'
import {
  activityLabel,
  describeBrowserActSteps,
  describeStep,
  groupTail,
  editDiff,
  formatInput,
  groupIsOpen,
  liveCascadeSteps,
  outputTail,
  stepImages,
  stepInput,
  type ChatRow,
  type LiveCascadeSnapshot,
  type NamedToolImage,
  type StepState,
} from './steps'
import {
  basenameOfPath,
  parseInline,
  parseMarkdown,
  parseMarkdownStreaming,
  windowMarkdown,
  type MarkdownBlock,
  type MarkdownLimit,
} from './markdown'
import { ToolImageStrip } from './ToolImages'

export type StepContext = {
  sessionId?: string
  workDir?: string | null
  /** 正在等审批的工具调用。 */
  waiting: ReadonlySet<string>
  /** 仍在后台运行的子 Agent / 命令对应的工具调用。 */
  background: ReadonlySet<string>
  activeThinkingId?: string
  turnActive: boolean
}

export type StepUi = {
  expanded: ReadonlySet<string>
  open: ReadonlySet<string>
  /** 手动收起的运行中步骤组，不随下一步的流式更新重新展开。 */
  closed: ReadonlySet<string>
  /** 不再使用（摘要行取代了“前面还有 N 步”）；保留字段让聊天页的 state 形状不变。 */
  revealed: ReadonlySet<string>
}


function stepState(item: ChatItem, live: boolean, context: StepContext): StepState {
  if (item.type === 'thinking')
    return live && context.turnActive && context.activeThinkingId === item.id ? 'running' : 'done'
  if (item.toolUseId && context.waiting.has(item.toolUseId)) return 'waiting'
  if (item.isError) return 'error'
  if (item.toolUseId && context.background.has(item.toolUseId)) return 'background'
  // 中途打开的会话里，历史记录中的进行中工具没有 pending 标记，只是还没有结果。
  const unfinished = item.pending || item.result === undefined
  if (unfinished && live && context.turnActive) return 'running'
  return unfinished ? 'missing' : 'done'
}

function Marker({ state }: { state: StepState }) {
  const colors = useColors()
  if (state === 'running')
    return (
      <View
        style={{
          position: 'absolute',
          left: -21,
          top: 10,
          width: 12,
          height: 12,
          backgroundColor: colors.bg,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Spinner size={12} thickness={2.5} />
      </View>
    )
  if (state === 'waiting')
    return (
      <View style={{ position: 'absolute', left: -19, top: 12 }}>
        <HaloDot size={8} />
      </View>
    )
  return (
    <View
      style={{
        position: 'absolute',
        left: -19,
        top: 12,
        width: 8,
        height: 8,
        borderRadius: 4,
        backgroundColor: colors.bg,
        boxShadow: `inset 0 0 0 1.5px ${state === 'error' ? colors.err : colors.faint}`,
      }}
    />
  )
}

function Trailing({ item, state, label }: { item: ChatItem; state: StepState; label: ReturnType<typeof describeStep> }) {
  const colors = useColors()
  if (state === 'waiting')
    return <Text style={{ fontSize: 12.5, color: colors.attn, flexShrink: 0 }}>等你批准</Text>
  if (state === 'error')
    return <Text style={{ fontSize: 12.5, color: colors.err, flexShrink: 0 }}>失败</Text>
  if (state === 'background')
    return <Text style={{ fontSize: 12.5, color: colors.run, flexShrink: 0 }}>后台进行中</Text>
  if (item.type === 'tool' && (label.added || label.removed))
    return (
      <View style={{ flexDirection: 'row', gap: 8, flexShrink: 0 }}>
        {label.added ? <Mono style={{ fontSize: 12.5, color: colors.add }}>+{label.added}</Mono> : null}
        {label.removed ? <Mono style={{ fontSize: 12.5, color: colors.del }}>−{label.removed}</Mono> : null}
      </View>
    )
  return null
}

function StepText({ label }: { label: ReturnType<typeof describeStep> }) {
  const colors = useColors()
  return (
    <>
      <Text style={{ fontSize: 14, color: colors.ink2, flexShrink: 0 }}>{label.verb}</Text>
      {label.object ? (
        label.mono ? (
          <Mono numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 13, color: colors.ink }}>
            {label.object}
          </Mono>
        ) : (
          <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 14, color: colors.ink }}>
            {label.object}
          </Text>
        )
      ) : (
        <View style={{ flex: 1 }} />
      )}
    </>
  )
}

function thinkingLiveSnippet(text: string): string | undefined {
  const lines = text.split('\n')
  for (let index = lines.length - 1; index >= 0; index--) {
    const clean = lines[index]!.trim().replace(/^[#>*\-+\d.)\s]+/, '').replace(/\*\*/g, '').trim()
    if (clean) return clean
  }
  return undefined
}

function StepRow({
  item,
  live,
  context,
  onToggle,
}: {
  item: ChatItem
  live: boolean
  context: StepContext
  onToggle(id: string): void
}) {
  const label = describeStep(item, context.workDir)
  const state = stepState(item, live, context)
  const displayLabel =
    item.type === 'thinking' && state === 'running' && item.text
      ? { ...label, object: thinkingLiveSnippet(item.text) }
      : label
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[label.verb, label.object].filter(Boolean).join(' ')}
      accessibilityHint="展开这一步的详情"
      onPress={() => onToggle(item.id)}
      style={({ pressed }) => ({
        height: 32,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        opacity: pressed ? 0.6 : 1,
      })}
    >
      <Marker state={state} />
      <StepText label={displayLabel} />
      <Trailing item={item} state={state} label={label} />
    </Pressable>
  )
}

function CodeText({ children }: { children: ReactNode }) {
  const colors = useColors()
  return (
    <View
      style={{
        backgroundColor: colors.code,
        marginHorizontal: 8,
        marginBottom: 8,
        borderRadius: 10,
        paddingVertical: 10,
        paddingHorizontal: 12,
      }}
    >
      <Mono selectable style={{ fontSize: 12.5, lineHeight: 19, color: colors.ink2 }}>
        {children}
      </Mono>
    </View>
  )
}

function Omitted({ count, after }: { count: number; after?: boolean }) {
  const colors = useColors()
  if (!count) return null
  return (
    <Mono style={{ color: colors.ink3 }}>
      {after ? `\n… 还有 ${count} 行` : `… 前面省略 ${count} 行\n`}
    </Mono>
  )
}

function ThinkingInline({ text, bold }: { text: string; bold?: boolean }) {
  const colors = useColors()
  return (
    <Text
      selectable
      style={{ fontSize: 13.5, lineHeight: 20, color: colors.ink2, ...(bold ? { fontWeight: '600', color: colors.ink } : {}) }}
    >
      {parseInline(text).map((segment, index) => {
        if (segment.type === 'code') {
          return (
            <Mono key={index} style={{ fontSize: 12.5, color: colors.ink }}>
              {segment.text}
            </Mono>
          )
        }
        if (segment.type === 'bold') {
          return (
            <Text key={index} style={{ fontWeight: '600', color: colors.ink }}>
              {segment.text}
            </Text>
          )
        }
        if (segment.type === 'italic') {
          return (
            <Text key={index} style={{ fontStyle: 'italic' }}>
              {segment.text}
            </Text>
          )
        }
        if (segment.type === 'link') return segment.text
        if (segment.type === 'image') return segment.alt ? `[${segment.alt}]` : ''
        return segment.text
      })}
    </Text>
  )
}

const THINKING_MARKDOWN_LIMIT: MarkdownLimit = { head: 240, tail: 80 }

function ThinkingMarkdown({ text, streaming }: { text: string; streaming: boolean }) {
  const colors = useColors()
  const blocks = useMemo(
    () => (streaming ? parseMarkdownStreaming(text).blocks : parseMarkdown(text)),
    [text, streaming]
  )
  const shown = useMemo(
    () => windowMarkdown(blocks, THINKING_MARKDOWN_LIMIT),
    [blocks]
  )
  const renderBlock = (block: MarkdownBlock, key: string) => {
    switch (block.type) {
      case 'code':
        return (
          <View
            key={key}
            style={{
              backgroundColor: colors.code,
              borderRadius: 8,
              paddingHorizontal: 10,
              paddingVertical: 8,
            }}
          >
            <Mono selectable style={{ fontSize: 12, lineHeight: 18, color: colors.ink2 }}>
              {block.text || ' '}
            </Mono>
          </View>
        )
      case 'heading':
        return <ThinkingInline key={key} text={block.text} bold />
      case 'list':
        return (
          <View key={key} style={{ gap: 3, paddingLeft: 2 }}>
            {block.items.map((entry, itemIndex) => (
              <View
                key={itemIndex}
                style={{ flexDirection: 'row', gap: 6, paddingLeft: (entry.indent ?? 0) * 12 }}
              >
                <Text style={{ fontSize: 13.5, lineHeight: 20, color: colors.ink3 }}>{entry.marker}</Text>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <ThinkingInline text={entry.text} />
                </View>
              </View>
            ))}
          </View>
        )
      case 'quote':
      case 'callout':
        return (
          <View key={key} style={{ borderLeftWidth: 2, borderLeftColor: colors.hair, paddingLeft: 8 }}>
            <ThinkingInline text={block.text} />
          </View>
        )
      case 'table':
        return (
          <View
            key={key}
            style={{
              backgroundColor: colors.code,
              borderRadius: 8,
              paddingHorizontal: 10,
              paddingVertical: 8,
              gap: 4,
            }}
          >
            <Text selectable style={{ fontSize: 12.5, lineHeight: 18, fontWeight: '600', color: colors.ink }}>
              {block.header.join('  |  ')}
            </Text>
            {block.rows.map((row, rowIndex) => (
              <Text key={rowIndex} selectable style={{ fontSize: 12.5, lineHeight: 18, color: colors.ink2 }}>
                {row.join('  |  ')}
              </Text>
            ))}
          </View>
        )
      case 'image': {
        const label = block.alt.trim() || basenameOfPath(block.src) || '图片'
        return (
          <Text key={key} selectable style={{ fontSize: 13, lineHeight: 19, color: colors.ink3 }}>
            {`[图片: ${label}]`}
          </Text>
        )
      }
      case 'rule':
        return <View key={key} style={{ height: 1, backgroundColor: colors.hair }} />
      default:
        return <ThinkingInline key={key} text={block.text} />
    }
  }
  const tailStart = blocks.length - shown.tail.length
  return (
    <View style={{ paddingHorizontal: 12, paddingBottom: 12, gap: 6 }}>
      {shown.head.map((block, index) => renderBlock(block, `h${index}`))}
      {shown.hidden ? (
        <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.ink3 }}>
          {`… 中间省略 ${shown.hidden} 段`}
        </Text>
      ) : null}
      {shown.tail.map((block, index) => renderBlock(block, `t${tailStart + index}`))}
    </View>
  )
}

function StepDetail({ item, state }: { item: ChatItem; state: StepState }) {
  const colors = useColors()
  if (item.type === 'thinking')
    return <ThinkingMarkdown text={item.text} streaming={state === 'running'} />
  const input = stepInput(item)
  const name = item.toolName ?? ''
  const output = outputTail(item.text ?? '')
  const empty =
    state === 'running' ? '正在运行…' : state === 'missing' ? '没有拿到结果' : '（没有输出）'
  if (name === 'Bash' || name === 'PowerShell' || name === 'run_command') {
    const command =
      typeof input?.command === 'string'
        ? input.command
        : typeof input?.CommandLine === 'string'
          ? input.CommandLine
          : ''
    return (
      <CodeText>
        {command ? <Mono style={{ color: colors.ink }}>{`$ ${command}`}</Mono> : null}
        {command && output.text ? '\n' : null}
        <Omitted count={output.omitted} />
        {output.text || empty}
      </CodeText>
    )
  }
  if (name === 'BrowserAct') {
    const steps = describeBrowserActSteps(input)
    if (steps.length) {
      return (
        <View style={{ paddingHorizontal: 12, paddingBottom: 10, gap: 4 }}>
          {steps.map((line, index) => (
            <Text key={index} selectable style={{ fontSize: 13.5, lineHeight: 19, color: colors.ink }}>
              {`${index + 1}. ${line}`}
            </Text>
          ))}
          {output.text ? (
            <View style={{ marginTop: 4 }}>
              <CodeText>
                <Omitted count={output.omitted} />
                {output.text}
              </CodeText>
            </View>
          ) : null}
        </View>
      )
    }
  }
  if (
    name === 'Edit' ||
    name === 'MultiEdit' ||
    name === 'edit_file' ||
    name === 'replace_file_content' ||
    name === 'multi_replace_file_content'
  ) {
    const lines = editDiff(input)
    if (lines.length) {
      const shown = lines.slice(0, 80)
      return (
        <View
          style={{
            marginHorizontal: 8,
            marginBottom: 8,
            borderRadius: 10,
            overflow: 'hidden',
            backgroundColor: colors.code,
          }}
        >
          <DiffView
            numbers="single"
            lines={
              lines.length > shown.length
                ? [...shown, { kind: 'meta', text: `… 还有 ${lines.length - shown.length} 行` }]
                : shown
            }
          />
          {item.isError && output.text ? (
            <Mono selectable style={{ fontSize: 12.5, lineHeight: 19, color: colors.err, padding: 12 }}>
              {output.text}
            </Mono>
          ) : null}
        </View>
      )
    }
  }
  const isWriteTool = name === 'Write' || name === 'write_file' || name === 'write_to_file'
  const writeContent =
    isWriteTool && typeof input?.content === 'string'
      ? input.content
      : isWriteTool && typeof input?.Content === 'string'
        ? input.Content
        : isWriteTool && typeof input?.CodeContent === 'string'
          ? input.CodeContent
          : undefined
  if (writeContent !== undefined) {
    const all = writeContent.replace(/\n$/, '').split('\n')
    return (
      <CodeText>
        {all.slice(0, 12).join('\n')}
        <Omitted count={Math.max(0, all.length - 12)} after />
      </CodeText>
    )
  }
  const formatted = formatInput(input)
  return (
    <CodeText>
      {formatted ? <Mono style={{ color: colors.ink }}>{formatted}</Mono> : null}
      {formatted && output.text ? '\n\n' : null}
      <Omitted count={output.omitted} />
      {output.text}
      {!output.text ? `${formatted ? '\n\n' : ''}${empty}` : null}
    </CodeText>
  )
}

function StepCard({
  item,
  live,
  context,
  onToggle,
}: {
  item: ChatItem
  live: boolean
  context: StepContext
  onToggle(id: string): void
}) {
  const colors = useColors()
  const label = describeStep(item, context.workDir)
  const state = stepState(item, live, context)
  return (
    <View style={{ backgroundColor: colors.card, borderRadius: 14, overflow: 'hidden' }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[label.verb, label.object].filter(Boolean).join(' ')}
        accessibilityHint="收起详情"
        accessibilityState={{ expanded: true }}
        onPress={() => onToggle(item.id)}
        style={({ pressed }) => ({
          minHeight: 40,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          paddingHorizontal: 12,
          opacity: pressed ? 0.6 : 1,
        })}
      >
        {state === 'running' ? (
          <Spinner size={14} thickness={2.4} />
        ) : state === 'waiting' ? (
          <View style={{ width: 15, alignItems: 'center' }}>
            <HaloDot size={8} />
          </View>
        ) : state === 'error' ? (
          <Icon name="circle-alert" size={15} color={colors.err} strokeWidth={2.2} />
        ) : item.type === 'thinking' ? (
          <Icon name="lightbulb" size={15} color={colors.ink3} strokeWidth={2} />
        ) : state === 'missing' ? (
          <View style={{ width: 15, alignItems: 'center' }}>
            <View style={{ width: 8, height: 8, borderRadius: 4, boxShadow: `inset 0 0 0 1.5px ${colors.faint}` }} />
          </View>
        ) : (
          <Icon name="check" size={15} color={colors.ok} strokeWidth={2.4} />
        )}
        <StepText label={label} />
        <Trailing item={item} state={state} label={label} />
        <Icon name="chevron-up" size={14} color={colors.ink3} strokeWidth={2.2} />
      </Pressable>
      <StepDetail item={item} state={state} />
    </View>
  )
}

/** 一轮结束后的“用时 3 分 12 秒 ›”：点开看这一轮的摘要行。 */
export const TurnFold = memo(function TurnFold({
  label,
  open,
  onToggle,
  images,
}: {
  label: string
  open: boolean
  onToggle(): void
  /** 收起时仍要看得到的图片（让电脑截图发过来，就是为了看这张图）。 */
  images?: NamedToolImage[]
}) {
  const colors = useColors()
  const fold = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={open ? '收起处理过程' : `展开处理过程，${label}`}
      accessibilityState={{ expanded: open }}
      onPress={onToggle}
      hitSlop={6}
      style={({ pressed }) => ({
        alignSelf: 'flex-start',
        height: 32,
        marginTop: 4,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        opacity: pressed ? 0.6 : 1,
      })}
    >
      <Text style={{ fontSize: 14, color: colors.ink3 }}>{label}</Text>
      <Icon name={open ? 'chevron-down' : 'chevron-right'} size={15} color={colors.ink3} strokeWidth={2.2} />
    </Pressable>
  )
  if (open || !images?.length) return fold
  return (
    <View>
      {fold}
      <ToolImageStrip images={images} />
    </View>
  )
})

/** 收起运行中的步骤组下方显示的 1–2 行紧凑实时进展条（上一步淡显 + 当前运行步高亮）。 */
function LiveCascadeFeed({
  snapshot,
  workDir,
  onExpand,
}: {
  snapshot: LiveCascadeSnapshot
  workDir?: string | null
  onExpand(): void
}) {
  const colors = useColors()
  const prevLabel = snapshot.prev ? describeStep(snapshot.prev, workDir) : null
  const rawCurrLabel = describeStep(snapshot.curr, workDir)
  const currLabel =
    snapshot.curr.type === 'thinking' && snapshot.currState === 'running' && snapshot.curr.text
      ? { ...rawCurrLabel, object: thinkingLiveSnippet(snapshot.curr.text) }
      : rawCurrLabel
  return (
    <Pressable
      testID="step-group-live-cascade"
      accessibilityRole="button"
      accessibilityLabel={[currLabel.verb, currLabel.object].filter(Boolean).join(' ')}
      accessibilityHint="展开全部步骤"
      onPress={onExpand}
      style={({ pressed }) => ({
        borderLeftWidth: 2,
        borderLeftColor: colors.run,
        marginLeft: 7,
        marginTop: 4,
        marginBottom: 2,
        paddingLeft: 12,
        paddingVertical: 2,
        gap: 3,
        opacity: pressed ? 0.65 : 1,
      })}
    >
      {snapshot.prev && prevLabel ? (
        <View
          testID="step-group-live-cascade-prev"
          style={{ minHeight: 20, flexDirection: 'row', alignItems: 'center', gap: 6, opacity: 0.72 }}
        >
          {snapshot.prev.isError ? (
            <Icon name="circle-alert" size={12} color={colors.err} strokeWidth={2.2} />
          ) : (
            <Icon name="check" size={12} color={colors.ok} strokeWidth={2.4} />
          )}
          <Text style={{ fontSize: 12.5, color: colors.ink3, flexShrink: 0 }}>{prevLabel.verb}</Text>
          {prevLabel.object ? (
            prevLabel.mono ? (
              <Mono numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 12, color: colors.ink3 }}>
                {prevLabel.object}
              </Mono>
            ) : (
              <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 12.5, color: colors.ink3 }}>
                {prevLabel.object}
              </Text>
            )
          ) : null}
        </View>
      ) : null}
      <View
        testID="step-group-live-cascade-curr"
        style={{ minHeight: 22, flexDirection: 'row', alignItems: 'center', gap: 6 }}
      >
        {snapshot.currState === 'running' ? (
          <Spinner size={12} thickness={2.2} />
        ) : snapshot.currState === 'waiting' ? (
          <HaloDot size={7} />
        ) : snapshot.currState === 'error' ? (
          <Icon name="circle-alert" size={12} color={colors.err} strokeWidth={2.2} />
        ) : (
          <Icon name="check" size={12} color={colors.ok} strokeWidth={2.4} />
        )}
        <Text style={{ fontSize: 13, fontWeight: '500', color: colors.ink2, flexShrink: 0 }}>{currLabel.verb}</Text>
        {currLabel.object ? (
          currLabel.mono ? (
            <Mono numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 12.5, color: colors.ink }}>
              {currLabel.object}
            </Mono>
          ) : (
            <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 13, color: colors.ink }}>
              {currLabel.object}
            </Text>
          )
        ) : null}
      </View>
    </Pressable>
  )
}

/**
 * 运行中在消息流里展开完整步骤时间线，包含正在执行的一步；读者仍可手动收起。
 * 结束后的历史组默认折成“已读 3 个文件 · 运行 2 条命令 ›”，点一下在原地展开。
 */
export const StepGroup = memo(function StepGroup({
  row,
  context,
  ui,
  onToggleStep,
  onToggleOpen,
}: {
  row: Extract<ChatRow, { kind: 'steps' }>
  context: StepContext
  ui: StepUi
  onToggleStep(id: string): void
  onToggleOpen(key: string, live?: boolean): void
  /** @deprecated 不再需要“前面还有 N 步”；保留是为了聊天页接线不变。 */
  onReveal?(key: string): void
}) {
  const colors = useColors()
  const open = groupIsOpen(ui, row.key, row.live)
  const states = new Map(row.steps.map((item) => [item, stepState(item, row.live, context)] as const))
  const shown = row.steps
  const segments = row.segments
  const collapsedLive = !open && row.live && context.turnActive
  const tail = groupTail(
    shown.map((item) => states.get(item) ?? 'done'),
    { collapsedLive }
  )
  const cascade = collapsedLive
    ? liveCascadeSteps(shown, (item) => states.get(item) ?? 'done')
    : null
  const label = activityLabel(segments)
  const divider = row.turnEnd ? (
    <View aria-hidden style={{ height: 1, backgroundColor: colors.hair, marginTop: 6, marginBottom: 4 }} />
  ) : null
  if (!shown.length) return divider
  const tailColor = tail?.tone === 'err' ? colors.err : tail?.tone === 'run' ? colors.run : colors.attn
  // 和桌面一致：展开时图挂在对应步骤下，收起后集中放在摘要行下方。
  const folded = open ? [] : shown.flatMap((step) => stepImages(step, context.sessionId))
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[label, tail?.text].filter(Boolean).join('，')}
        accessibilityHint={open ? '收起步骤' : '展开步骤'}
        accessibilityState={{ expanded: open }}
        onPress={() => onToggleOpen(row.key, row.live)}
        hitSlop={4}
        style={({ pressed }) => ({
          minHeight: 32,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          opacity: pressed ? 0.6 : 1,
        })}
      >
        <Icon name={segments.at(-1)?.icon ?? 'terminal'} size={16} color={colors.ink3} strokeWidth={1.9} />
        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 14, color: colors.ink3 }}>
          {label}
        </Text>
        <Icon
          name={open ? 'chevron-down' : 'chevron-right'}
          size={15}
          color={colors.ink3}
          strokeWidth={2.2}
        />
        {tail ? (
          <Text style={{ fontSize: 12.5, color: tailColor, flexShrink: 0 }}>{tail.text}</Text>
        ) : null}
      </Pressable>
      {cascade ? (
        <LiveCascadeFeed
          snapshot={cascade}
          workDir={context.workDir}
          onExpand={() => onToggleOpen(row.key, row.live)}
        />
      ) : null}
      {folded.length ? <ToolImageStrip images={folded} /> : null}
      {open ? (
        <View
          style={{
            borderLeftWidth: 1.5,
            borderLeftColor: colors.hair,
            marginLeft: 6,
            marginTop: 2,
            paddingLeft: 14,
          }}
        >
          {shown.map((item) => {
            const images = stepImages(item, context.sessionId)
            return (
              <View key={item.id}>
                {ui.expanded.has(item.id) ? (
                  <View style={{ marginVertical: 4 }}>
                    <StepCard item={item} live={row.live} context={context} onToggle={onToggleStep} />
                  </View>
                ) : (
                  <StepRow item={item} live={row.live} context={context} onToggle={onToggleStep} />
                )}
                {images.length ? <ToolImageStrip images={images} /> : null}
              </View>
            )
          })}
        </View>
      ) : null}
      {divider}
    </View>
  )
})
