import { memo, useContext, useMemo, useRef, useState, type ComponentRef } from 'react'
import { Image, Keyboard, Platform, Pressable, ScrollView, View, type TextStyle } from 'react-native'
import { Text } from './Text'
import type { ChatItem, ToolImage } from '../core/types'
import type { BrowserPreferredTarget } from '../core/browserUse'
import { stripComposerRequestEnvelopes } from '../core/chatComposer'
import { userMessageDisplay, type UserMessageCapability } from '../core/userMessageDisplay'
import { Callout, CodeBlock, Icon, InlineCode, useColors } from './kit'
import { radius } from './palette'
import {
  classifyMarkdownLink,
  collectEmbeddedImagePaths,
  extractLocalImageRefs,
  fitColumnWidths,
  MARKDOWN_EXPAND_LIMIT,
  MARKDOWN_LIMIT,
  naturalColumnWidths,
  parseInline,
  parseMarkdown,
  parseMarkdownStreaming,
  sessionMediaImageUrl,
  windowMarkdown,
  type CalloutTone,
  type MarkdownBlock,
  type MarkdownLimit,
} from './chat/markdown'
import { ImagePreview } from './chat/ImagePreview'
import { attachmentImageSelection, attachmentImageUri, type ImagePreviewSelection } from './chat/attachmentPreview'
import { ChatMediaContext } from './chat/toolImageContext'
import { MarkdownInlineImage, ToolImagePreview, ToolImageStrip } from './chat/ToolImages'
import type { NamedToolImage } from './chat/steps'
import { Glyph } from './compose/glyphs'

function Inline({
  text,
  selectable,
  style,
  streaming = false,
  cacheVersion,
}: {
  text: string
  selectable: boolean
  style: TextStyle
  streaming?: boolean
  cacheVersion?: string
}) {
  const colors = useColors()
  const media = useContext(ChatMediaContext)
  const [imagePreview, setImagePreview] = useState<NamedToolImage | null>(null)
  const previewImages = useMemo<NamedToolImage[]>(
    () => (imagePreview ? [imagePreview] : []),
    [imagePreview]
  )
  const segments = useMemo(() => parseInline(text), [text])
  const inlineImages = useMemo(
    () => segments.filter((segment): segment is { type: 'image'; alt: string; src: string } => segment.type === 'image'),
    [segments]
  )
  const textNode = (
    <Text selectable={selectable} style={style}>
      {segments.map((segment, index) => {
        switch (segment.type) {
          case 'code':
            return <InlineCode key={index}>{segment.text}</InlineCode>
          case 'bold':
            return (
              <Text key={index} style={{ fontWeight: '600' }}>
                {segment.text}
              </Text>
            )
          case 'italic':
            return (
              <Text key={index} style={{ fontStyle: 'italic' }}>
                {segment.text}
              </Text>
            )
          case 'strike':
            return (
              <Text key={index} style={{ textDecorationLine: 'line-through', color: colors.ink3 }}>
                {segment.text}
              </Text>
            )
          case 'link': {
            const target = classifyMarkdownLink(segment.href)
            const weight = segment.bold ? { fontWeight: '600' as const } : undefined
            if (target.kind === 'web') {
              return (
                <Text
                  key={index}
                  accessibilityRole="link"
                  onPress={() => media.onOpenUrl?.(target.url)}
                  style={{ color: colors.brand, textDecorationLine: 'underline', ...weight }}
                >
                  {segment.text}
                </Text>
              )
            }
            if (target.kind === 'local-image') {
              const url = sessionMediaImageUrl(media.sessionId, target.path)
              if (url && !streaming) {
                const image: ToolImage = { mimeType: 'image/png', url, ...(cacheVersion ? { version: cacheVersion } : {}) }
                return (
                  <Text
                    key={index}
                    accessibilityRole="button"
                    onPress={() => {
                      Keyboard.dismiss()
                      setImagePreview({ image, name: segment.text || target.name })
                    }}
                    style={{ color: colors.brand, ...weight }}
                  >
                    {segment.text || target.name}
                  </Text>
                )
              }
              return <InlineCode key={index}>{segment.text || target.name}</InlineCode>
            }
            if (target.kind === 'local-file') {
              const canOpen = Boolean(media.onOpenFile)
              return canOpen ? (
                <Text
                  key={index}
                  accessibilityRole="button"
                  onPress={() => media.onOpenFile?.(target.path)}
                  style={{ color: colors.brand, ...weight }}
                >
                  {segment.text || target.name}
                </Text>
              ) : (
                <InlineCode key={index}>{segment.text || target.name}</InlineCode>
              )
            }
            return segment.text
          }
          case 'image':
            // 下方 <MarkdownInlineImage> 会渲染图片本身与图注，文字行不重复输出 [alt]。
            return ''
          default:
            return segment.text
        }
      })}
    </Text>
  )
  const hasVisibleText = segments.some((segment) => segment.type !== 'image' && segment.text.trim().length > 0)
  return (
    <>
      {inlineImages.length ? (
        <View style={{ gap: 8 }}>
          {hasVisibleText ? textNode : null}
          {inlineImages.map((img, index) => (
            <MarkdownInlineImage
              key={`${img.src}:${index}`}
              src={img.src}
              alt={img.alt}
              version={cacheVersion}
              streaming={streaming}
            />
          ))}
        </View>
      ) : (
        textNode
      )}
      {previewImages.length ? (
        <ToolImagePreview images={previewImages} initialIndex={0} onClose={() => setImagePreview(null)} />
      ) : null}
    </>
  )
}

const CALLOUT_LABELS: Record<CalloutTone, string> = {
  note: '说明',
  tip: '提示',
  important: '重要',
  warning: '注意',
  caution: '警告',
}

function MarkdownCallout({
  tone,
  text,
  selectable,
  body,
  streaming,
  cacheVersion,
}: {
  tone: CalloutTone
  text: string
  selectable: boolean
  body: TextStyle
  streaming: boolean
  cacheVersion?: string
}) {
  const colors = useColors()
  const accent =
    tone === 'caution'
      ? colors.err
      : tone === 'warning'
        ? colors.attn
        : tone === 'tip'
          ? colors.ok
          : colors.brand
  return (
    <View
      style={{
        borderLeftWidth: 3,
        borderLeftColor: accent,
        backgroundColor: colors.fill,
        borderRadius: radius.md,
        paddingHorizontal: 12,
        paddingVertical: 10,
        gap: 4,
      }}
    >
      <Text style={{ fontSize: 12.5, lineHeight: 17, fontWeight: '600', color: accent }}>
        {CALLOUT_LABELS[tone]}
      </Text>
      {text ? (
        <Inline
          text={text}
          selectable={selectable}
          style={{ ...body, color: colors.ink }}
          streaming={streaming}
          cacheVersion={cacheVersion}
        />
      ) : null}
    </View>
  )
}

/**
 * 表格：按容器的可用宽度分配列宽，整张表铺满一屏；列太多、压到可读下限还放不下时，
 * 才退回横向滑动。之前列宽只按内容估算，窄屏上表头底色和最后一列会在右侧留一截空白，
 * 看起来像被截断。
 */
function MarkdownTable({
  header,
  rows,
  selectable,
  streaming = false,
  cacheVersion,
}: {
  header: string[]
  rows: string[][]
  selectable: boolean
  streaming?: boolean
  cacheVersion?: string
}) {
  const colors = useColors()
  const [available, setAvailable] = useState(0)
  const natural = useMemo(() => naturalColumnWidths(header, rows), [header, rows])
  // ScrollView 的 1px 边框算在布局宽度里，内容只分到去掉边框后的宽度。
  const measured = available > 2
  const fitted = measured ? fitColumnWidths(natural, available - 2) : null
  const widths = fitted ?? natural
  // 宽度还没量到（0）时先按自然列宽渲染；量到 1–2px 这种退化宽度时仍允许横滑，
  // 否则内容会超宽又动不了。
  const scroll = measured ? fitted === null : available > 0
  const cell = (text: string, column: number, head: boolean, last: boolean) => (
    <View
      key={column}
      style={{
        width: widths[column],
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRightWidth: last ? 0 : 1,
        borderRightColor: colors.hair,
      }}
    >
      <Inline
        text={text}
        selectable={selectable}
        streaming={streaming}
        cacheVersion={cacheVersion}
        style={{ fontSize: 14, lineHeight: 20, color: colors.ink, ...(head ? { fontWeight: '600' } : {}) }}
      />
    </View>
  )
  return (
    <View
      style={{ width: '100%' }}
      onLayout={(event) => {
        const next = Math.round(event.nativeEvent.layout.width)
        setAvailable((previous) => (previous === next ? previous : next))
      }}
    >
      <ScrollView
        horizontal
        scrollEnabled={scroll}
        showsHorizontalScrollIndicator={scroll}
        style={{ borderRadius: 12, borderWidth: 1, borderColor: colors.hair, backgroundColor: colors.card }}
      >
        <View>
          <View style={{ flexDirection: 'row', backgroundColor: colors.fill }}>
            {header.map((title, column) => cell(title, column, true, column === header.length - 1))}
          </View>
          {rows.map((row, rowIndex) => (
            <View key={rowIndex} style={{ flexDirection: 'row', borderTopWidth: 1, borderTopColor: colors.hair }}>
              {row.map((text, column) => cell(text, column, false, column === row.length - 1))}
            </View>
          ))}
        </View>
      </ScrollView>
    </View>
  )
}

/**
 * 助手正文与计划内容共用的 Markdown 渲染（16/25，代码块用 CodeBlock）。
 * 超长内容只挂开头和结尾（见 windowMarkdown），中间点按后分批展开，最多展开到
 * MARKDOWN_EXPAND_LIMIT；expandable 为假时只提示省略。
 */
export function Markdown({
  text,
  selectable = true,
  limit = MARKDOWN_LIMIT,
  expandable = true,
  streaming = false,
  compact = false,
  cacheVersion,
}: {
  text: string
  selectable?: boolean
  limit?: MarkdownLimit
  expandable?: boolean
  streaming?: boolean
  compact?: boolean
  cacheVersion?: string
}) {
  const colors = useColors()
  const [extra, setExtra] = useState(0)
  const blocks = useMemo(
    () => (streaming ? parseMarkdownStreaming(text).blocks : parseMarkdown(text)),
    [text, streaming]
  )
  const ceiling = Math.max(limit.head, MARKDOWN_EXPAND_LIMIT)
  const head = Math.min(limit.head + extra, ceiling)
  const shown = useMemo(
    () => windowMarkdown(blocks, { head, tail: limit.tail }),
    [blocks, head, limit.tail]
  )
  const body: TextStyle = compact
    ? { fontSize: 14, lineHeight: 21, color: colors.ink2 }
    : { fontSize: 16, lineHeight: 25, color: colors.ink }
  const render = (block: MarkdownBlock, key: string) => {
    switch (block.type) {
      case 'code':
        return <CodeBlock key={key}>{block.text || ' '}</CodeBlock>
      case 'image':
        return (
          <MarkdownInlineImage
            key={key}
            src={block.src}
            alt={block.alt}
            href={block.href}
            version={cacheVersion}
            streaming={streaming}
          />
        )
      case 'heading':
        return (
          <Inline
            key={key}
            text={block.text}
            selectable={selectable}
            streaming={streaming}
            cacheVersion={cacheVersion}
            style={{
              ...body,
              fontWeight: '600',
              ...(!compact && block.level <= 2 ? { fontSize: 18, lineHeight: 26 } : {}),
            }}
          />
        )
      case 'list':
        return (
          <View key={key} style={{ gap: 4, paddingLeft: 4 }}>
            {block.items.map((item, itemIndex) => (
              <View
                key={itemIndex}
                style={{ flexDirection: 'row', gap: 10, paddingLeft: (item.indent ?? 0) * 16 }}
              >
                <Text style={[body, { color: colors.ink3 }]}>{item.marker}</Text>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Inline
                    text={item.text}
                    selectable={selectable}
                    style={body}
                    streaming={streaming}
                    cacheVersion={cacheVersion}
                  />
                </View>
              </View>
            ))}
          </View>
        )
      case 'callout':
        return (
          <MarkdownCallout
            key={key}
            tone={block.tone}
            text={block.text}
            selectable={selectable}
            body={body}
            streaming={streaming}
            cacheVersion={cacheVersion}
          />
        )
      case 'quote':
        return (
          <View
            key={key}
            style={{ borderLeftWidth: 3, borderLeftColor: colors.hair, paddingLeft: 12 }}
          >
            <Inline
              text={block.text}
              selectable={selectable}
              style={{ ...body, color: colors.ink2 }}
              streaming={streaming}
              cacheVersion={cacheVersion}
            />
          </View>
        )
      case 'table':
        return (
          <MarkdownTable
            key={key}
            header={block.header}
            rows={block.rows}
            selectable={selectable}
            streaming={streaming}
            cacheVersion={cacheVersion}
          />
        )
      case 'rule':
        return <View key={key} style={{ height: 1, backgroundColor: colors.hair }} />
      default:
        return (
          <Inline
            key={key}
            text={block.text}
            selectable={selectable}
            style={body}
            streaming={streaming}
            cacheVersion={cacheVersion}
          />
        )
    }
  }
  const omitted = `${shown.tail.length ? '中间' : '后面'}还有 ${shown.hidden} 段`
  // 结尾窗口始终以最后一块收尾；按块在原文里的位置给 key，流式追加时窗口平移只换两头，不让整段重挂。
  const tailStart = blocks.length - shown.tail.length
  return (
    <View style={{ gap: compact ? 8 : 10 }}>
      {shown.head.map((block, index) => render(block, `h${index}`))}
      {!shown.hidden ? null : expandable && head < ceiling ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${omitted}，点按展开`}
          onPress={() => setExtra((value) => value + limit.head)}
          style={{ alignSelf: 'flex-start', paddingVertical: 4 }}
        >
          <Text style={{ fontSize: 14, lineHeight: 20, color: colors.run }}>{`… ${omitted}，点按展开`}</Text>
        </Pressable>
      ) : (
        <Text style={{ fontSize: 14, lineHeight: 20, color: colors.ink3 }}>
          {expandable ? `… ${omitted}，太长了，完整内容请在电脑上查看` : `… ${omitted}`}
        </Text>
      )}
      {shown.tail.map((block, index) => render(block, `t${tailStart + index}`))}
    </View>
  )
}

/**
 * 正文里通过 `[name](file:///...png)` 或纯路径提及、但未用 `![alt](...)` 原位嵌入的本地图片，
 * 在回复末尾补一条去重后的缩略图条（对齐桌面 InlineImageGallery）。
 */
function MessageMediaImages({
  text,
  streaming,
  cacheVersion,
}: {
  text: string
  streaming: boolean
  cacheVersion?: string
}) {
  const { sessionId } = useContext(ChatMediaContext)
  const images = useMemo<NamedToolImage[]>(() => {
    if (streaming || !sessionId || !text) return []
    const embedded = collectEmbeddedImagePaths(parseMarkdown(text))
    return extractLocalImageRefs(text, sessionId, embedded).map((ref) => ({
      image: { mimeType: 'image/png', url: ref.url, ...(cacheVersion ? { version: cacheVersion } : {}) },
      name: ref.name,
      optional: true,
    }))
  }, [cacheVersion, sessionId, streaming, text])
  if (!images.length) return null
  return <ToolImageStrip images={images} />
}

export type BubbleLayout = { x: number; y: number; width: number; height: number }

/**
 * 原生端 Text 的 selectable 会抢走长按（系统复制菜单和本应用的消息菜单同时出现），
 * 所以原生端靠长按菜单里的“选择文字”选取；web 端直接可选中。
 */
const inlineSelectable = Platform.OS === 'web'

function Attachments({ item }: { item: ChatItem }) {
  const colors = useColors()
  const [preview, setPreview] = useState<ImagePreviewSelection | null>(null)
  if (!item.attachments?.length) return null
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {item.attachments.map((attachment, index) => {
        const uri = attachmentImageUri(attachment)
        return uri ? (
          <Pressable
            key={index}
            accessibilityRole="button"
            accessibilityLabel={`预览 ${attachment.name || '图片'}`}
            onPress={() => {
              Keyboard.dismiss()
              setPreview(attachmentImageSelection(item.attachments!, index))
            }}
          >
            <Image
              source={{ uri }}
              resizeMode="cover"
              style={{ width: 120, height: 120, borderRadius: 12, backgroundColor: colors.fill }}
            />
          </Pressable>
        ) : (
          <View
            key={index}
            style={{
              maxWidth: '100%',
              minHeight: 40,
              borderRadius: 12,
              backgroundColor: item.type === 'user' ? colors.card : colors.fill,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 8,
              paddingHorizontal: 12,
              paddingVertical: 8,
            }}
          >
            <Icon name={attachment.type === 'image' ? 'image' : 'file'} size={18} color={colors.ink2} />
            <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 13, fontWeight: '500', color: colors.ink }}>
              {attachment.name || (attachment.type === 'image' ? '图片' : '附件')}
            </Text>
          </View>
        )
      })}
      {preview ? <ImagePreview {...preview} onClose={() => setPreview(null)} /> : null}
    </View>
  )
}

/** 用户气泡与助手正文；长按时把气泡位置交给消息菜单，让它在原处浮起。 */
export const Message = memo(function Message({
  item,
  streaming = false,
  onLongPress,
}: {
  item: ChatItem
  /** 仅当前正在接收 content_delta 的那条助手回复为真（`item.id === state.activeTextId`）。 */
  streaming?: boolean
  onLongPress?(item: ChatItem, layout: BubbleLayout): void
}) {
  const colors = useColors()
  const bubble = useRef<ComponentRef<typeof View>>(null)
  if (item.type === 'error')
    return <Callout tone="error">{item.text}</Callout>
  if (item.type === 'system')
    return (
      <Text selectable style={{ fontSize: 13, lineHeight: 19, color: colors.ink3 }}>
        {item.text}
      </Text>
    )
  const envelopes = stripComposerRequestEnvelopes(item.text)
  const text = envelopes.content
  const team = envelopes.team
  const browser = envelopes.browserTarget
  const sessionReferences = item.sessionReferences?.length
    ? item.sessionReferences
    : envelopes.sessionReferences
  const longPress = () => {
    const node = bubble.current
    if (!node || !onLongPress) return
    node.measureInWindow((x, y, width, height) =>
      onLongPress(item, { x, y, width, height })
    )
  }
  if (item.type === 'user')
    return (
      <View style={{ alignItems: 'flex-end', gap: 6 }}>
        <Pressable
          accessibilityHint="你的消息。长按可复制、选择文字、编辑后重新发送或分叉"
          onLongPress={longPress}
          delayLongPress={400}
          style={{ maxWidth: 300 }}
        >
          <View ref={bubble} collapsable={false}>
            <UserBubble
              item={item}
              text={text}
              team={team}
              browser={browser}
              sessionReferences={sessionReferences}
              selectable={inlineSelectable}
            />
          </View>
        </Pressable>
        {item.pending ? (
          <Text style={{ fontSize: 12.5, lineHeight: 17, color: colors.ink3 }}>
            已发出，等待电脑处理
          </Text>
        ) : null}
        {item.delivery === 'uncertain' ? (
          <Text style={{ fontSize: 12.5, lineHeight: 17, color: colors.attn, textAlign: 'right' }}>
            未确认送达，请核对会话后再决定是否重发。
          </Text>
        ) : null}
      </View>
    )
  return (
    <Pressable
      accessibilityHint="长按可复制、选择文字或从这里分叉"
      onLongPress={longPress}
      delayLongPress={400}
    >
      <View ref={bubble} collapsable={false} style={{ gap: 10 }}>
        {text ? <Markdown text={text} selectable={inlineSelectable} streaming={streaming} cacheVersion={item.id} /> : null}
        {text ? <MessageMediaImages text={text} streaming={streaming} cacheVersion={item.id} /> : null}
        <Attachments item={item} />
      </View>
    </Pressable>
  )
})

/** 用户气泡本体：消息流和长按浮起的副本共用。 */
export function UserBubble({
  item,
  text,
  team,
  browser,
  sessionReferences,
  selectable = false,
}: {
  item: ChatItem
  text: string
  team: boolean
  browser?: BrowserPreferredTarget
  sessionReferences?: ChatItem['sessionReferences']
  selectable?: boolean
}) {
  const colors = useColors()
  const display = userMessageDisplay(text, team, browser, sessionReferences ?? item.sessionReferences)
  return (
    <View
      style={{
        backgroundColor: colors.bubble,
        borderTopLeftRadius: 20,
        borderTopRightRadius: 20,
        borderBottomRightRadius: 6,
        borderBottomLeftRadius: 20,
        paddingHorizontal: 14,
        paddingVertical: 10,
        gap: 8,
      }}
    >
      {display.capabilities.length ? (
        <View
          testID="user-message-capabilities"
          style={{ alignSelf: 'flex-start', flexDirection: 'row', flexWrap: 'wrap', gap: 6, maxWidth: '100%' }}
        >
          {display.capabilities.map((capability) => (
            <MessageCapability key={`${capability.kind}:${capability.id}`} capability={capability} />
          ))}
        </View>
      ) : null}
      {display.text ? (
        <Text
          selectable={selectable}
          style={{ fontSize: 16, lineHeight: 23, color: colors.ink }}
        >
          {display.text}
        </Text>
      ) : null}
      <Attachments item={item} />
    </View>
  )
}

function MessageCapability({ capability }: { capability: UserMessageCapability }) {
  const colors = useColors()
  return (
    <View
      testID="user-message-capability"
      accessible
      accessibilityLabel={capability.label}
      style={{ maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 10, backgroundColor: colors.runTint }}
    >
      {capability.kind === 'computer' || capability.kind === 'plugin' ? (
        <Glyph name={capability.kind === 'computer' ? 'monitor' : 'plug'} size={13} color={colors.run} />
      ) : (
        <Icon
          name={
            capability.kind === 'team'
              ? 'users'
              : capability.kind === 'browser'
                ? 'globe'
                : capability.kind === 'session'
                  ? 'clock'
                  : capability.kind === 'command'
                    ? 'terminal'
                    : 'layers'
          }
          size={13}
          color={colors.run}
        />
      )}
      <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12.5, lineHeight: 17, fontWeight: '600', color: colors.run }}>
        {capability.label}
      </Text>
    </View>
  )
}
