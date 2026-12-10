import { useEffect, useState } from 'react'
import * as ReactNative from 'react-native'
import {
  buildAddressReviewPrompt,
  buildFixCiPrompt,
  buildResolveConflictPrompt,
  formatGitPrBadge,
  sanitizeExternalHttpUrl,
  type GitPrBadgeIcon,
  type GitPrBadgeTone,
  type SessionGitPrStatus,
  type SessionWorktreeInfo,
} from '../../core/gitPr'
import * as Kit from '../kit'
import { radius, type Palette } from '../palette'
import { Text } from '../Text'

type ToneStyle = {
  bg: string
  fg: string
  border: string
  dashed?: boolean
}

function toneColors(colors: Palette, tone: GitPrBadgeTone): ToneStyle {
  switch (tone) {
    case 'err':
      return { bg: colors.errSoft, fg: colors.errInk, border: colors.errSoft }
    case 'attn':
      return { bg: colors.attnSoft, fg: colors.attnInk, border: colors.attnSoft }
    case 'info':
      return { bg: colors.runTint, fg: colors.run, border: colors.runSoft }
    case 'ok':
      return { bg: colors.okSoft, fg: colors.okInk, border: colors.okSoft }
    case 'merged':
      return { bg: colors.fill, fg: colors.ty, border: colors.hair }
    case 'draft':
      return {
        bg: colors.card,
        fg: colors.ink2,
        border: colors.borderStrong,
        dashed: true,
      }
    case 'closed':
      return { bg: colors.fill, fg: colors.ink3, border: colors.hair }
    default:
      return { bg: colors.fill, fg: colors.ink2, border: colors.hair }
  }
}

function BadgeGlyph({
  icon,
  color,
  size,
}: {
  icon: GitPrBadgeIcon
  color: string
  size: number
}) {
  if (icon === 'ciRunning') {
    return <Kit.Spinner size={size} color={color} />
  }
  if (icon === 'ciFailed' || icon === 'conflict') {
    return <Kit.Icon name="circle-alert" size={size} color={color} strokeWidth={2.1} />
  }
  if (icon === 'merge') {
    return <Kit.Icon name="git-fork" size={size} color={color} strokeWidth={2.1} />
  }
  return <Kit.Icon name="git-branch" size={size} color={color} strokeWidth={2.1} />
}

async function copyText(value: string): Promise<boolean> {
  if (ReactNative.Platform.OS === 'web') {
    try {
      await globalThis.navigator?.clipboard?.writeText(value)
      return true
    } catch {
      return false
    }
  }
  try {
    const clipboard = await import('expo-clipboard')
    await clipboard.setStringAsync(value)
    return true
  } catch {
    try {
      await globalThis.navigator?.clipboard?.writeText(value)
      return true
    } catch {
      return false
    }
  }
}

export function GitPrBadge({
  status,
  worktree = null,
  scope,
  onPress,
  compact,
}: {
  status?: SessionGitPrStatus | null
  worktree?: SessionWorktreeInfo | null
  scope?: 'session' | 'project'
  onPress?: () => void
  compact?: boolean
}) {
  const { Pressable, View } = ReactNative
  const colors = Kit.useColors()
  const isWorktree = Boolean(worktree)
  const badge = formatGitPrBadge(status, { isWorktree, scope })
  if (!badge && !worktree) return null

  const palette = badge ? toneColors(colors, badge.tone) : toneColors(colors, 'neutral')
  const Label = badge?.mono ? Kit.Mono : Text
  const fallbackName = !badge && worktree?.name ? worktree.name : null
  const pill = (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: compact ? 4 : 5,
        alignSelf: 'flex-start',
        maxWidth: compact ? 240 : 280,
      }}
    >
      {worktree ? (
        <View
          testID="worktree-badge"
          style={{
            minHeight: compact ? 20 : 26,
            paddingHorizontal: compact ? 6 : 9,
            borderRadius: compact ? radius.sm : radius.full,
            backgroundColor: colors.fill,
            borderWidth: 1,
            borderColor: colors.borderStrong,
            flexDirection: 'row',
            alignItems: 'center',
            gap: compact ? 4 : 5,
            flexShrink: 0,
          }}
        >
          <Kit.Icon name="git-fork" size={compact ? 11 : 12} color={colors.ink2} strokeWidth={2.1} />
          <Text
            numberOfLines={1}
            style={{
              fontSize: compact ? 11 : 12.5,
              lineHeight: compact ? 15 : 17,
              fontWeight: '500',
              color: colors.ink2,
            }}
          >
            worktree
          </Text>
        </View>
      ) : null}
      {badge ? (
        <View
          style={{
            minHeight: compact ? 20 : 26,
            paddingHorizontal: compact ? 6 : 9,
            borderRadius: compact ? radius.sm : radius.full,
            backgroundColor: palette.bg,
            borderWidth: 1,
            borderColor: palette.border,
            borderStyle: palette.dashed ? 'dashed' : 'solid',
            flexDirection: 'row',
            alignItems: 'center',
            gap: compact ? 4 : 5,
            flexShrink: 1,
          }}
        >
          <BadgeGlyph icon={badge.icon} color={palette.fg} size={compact ? 11 : 12} />
          <Label
            numberOfLines={1}
            style={{
              flexShrink: 1,
              fontSize: compact ? 11 : 12.5,
              lineHeight: compact ? 15 : 17,
              fontWeight: badge.tone === 'err' || badge.tone === 'ok' ? '600' : '500',
              color: palette.fg,
              ...(badge.strikeThrough ? { textDecorationLine: 'line-through' } : {}),
            }}
          >
            {badge.label}
          </Label>
        </View>
      ) : fallbackName ? (
        <View
          style={{
            minHeight: compact ? 20 : 26,
            paddingHorizontal: compact ? 6 : 9,
            borderRadius: compact ? radius.sm : radius.full,
            backgroundColor: colors.card,
            borderWidth: 1,
            borderColor: colors.hair,
            flexDirection: 'row',
            alignItems: 'center',
            gap: compact ? 4 : 5,
            flexShrink: 1,
          }}
        >
          <Kit.Icon name="git-branch" size={compact ? 11 : 12} color={colors.ink2} strokeWidth={2.1} />
          <Kit.Mono
            numberOfLines={1}
            style={{
              flexShrink: 1,
              fontSize: compact ? 11 : 12.5,
              lineHeight: compact ? 15 : 17,
              fontWeight: '500',
              color: colors.ink2,
            }}
          >
            {fallbackName}
          </Kit.Mono>
        </View>
      ) : null}
      {badge?.detail ? (
        <Kit.Mono
          numberOfLines={1}
          style={{
            fontSize: compact ? 11 : 12,
            lineHeight: compact ? 15 : 16,
            color: colors.ink3,
            flexShrink: 0,
          }}
        >
          {badge.detail}
        </Kit.Mono>
      ) : null}
    </View>
  )

  if (!onPress) return pill

  return (
    <Pressable
      testID="git-pr-badge"
      accessibilityRole="button"
      accessibilityLabel={[worktree ? 'worktree' : null, badge?.label ?? fallbackName, badge?.detail].filter(Boolean).join('，')}
      hitSlop={8}
      onPress={onPress}
      style={({ pressed }) => ({
        alignSelf: 'flex-start',
        opacity: pressed ? 0.65 : 1,
      })}
    >
      {pill}
    </Pressable>
  )
}

export function GitPrSheet({
  visible,
  onClose,
  status,
  worktree = null,
  onOpenUrl,
  onQuickPrompt,
}: {
  visible: boolean
  onClose: () => void
  status: SessionGitPrStatus | null
  worktree?: SessionWorktreeInfo | null
  onOpenUrl: (url: string) => void
  onQuickPrompt?: (prompt: string) => void
}) {
  const { Pressable, View } = ReactNative
  const { Button, Icon, Mono, Sheet, TextButton } = Kit
  const colors = Kit.useColors()
  const [copied, setCopied] = useState(false)
  const [copiedWorktree, setCopiedWorktree] = useState(false)
  const handleClose = () => {
    setCopied(false)
    setCopiedWorktree(false)
    onClose()
  }

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1800)
    return () => clearTimeout(timer)
  }, [copied])

  useEffect(() => {
    if (!copiedWorktree) return
    const timer = setTimeout(() => setCopiedWorktree(false), 1800)
    return () => clearTimeout(timer)
  }, [copiedWorktree])

  if (!Sheet) return null

  if (!status && !worktree) {
    return <Sheet visible={false} onClose={handleClose} title="分支与 PR 详情" />
  }

  const pr = status?.pr ?? null
  const badge = formatGitPrBadge(status, { isWorktree: Boolean(worktree) })
  const safePrUrl = sanitizeExternalHttpUrl(pr?.url)
  const branchText = status?.branch || (status?.isDetachedHead ? 'detached HEAD' : '未知分支')
  const localNotes = status
    ? [
        status.dirtyFiles > 0 ? `${status.dirtyFiles} 处未提交` : '',
        status.ahead > 0 ? `领先 ${status.ahead} 个提交` : '',
        status.behind > 0 ? `落后 ${status.behind} 个提交` : '',
        status.mergedLocally && status.defaultBranch
          ? `已合入 ${status.defaultBranch}`
          : '',
      ].filter(Boolean)
    : []

  const fixCiPrompt = status && onQuickPrompt ? buildFixCiPrompt(status) : null
  const resolveConflictPrompt = status && onQuickPrompt
    ? buildResolveConflictPrompt(status)
    : null
  const addressReviewPrompt = status && onQuickPrompt
    ? buildAddressReviewPrompt(status)
    : null

  const quickActions: { key: string; label: string; prompt: string }[] = [
    ...(fixCiPrompt
      ? [{ key: 'fix-ci', label: '让 Agent 修复 CI', prompt: fixCiPrompt }]
      : []),
    ...(resolveConflictPrompt
      ? [
          {
            key: 'resolve-conflict',
            label: '让 Agent 解冲突',
            prompt: resolveConflictPrompt,
          },
        ]
      : []),
    ...(addressReviewPrompt
      ? [
          {
            key: 'address-review',
            label: '让 Agent 处理评审意见',
            prompt: addressReviewPrompt,
          },
        ]
      : []),
  ]

  const failedChecks = pr
    ? pr.checksSummary.failedNames.map((name) => {
        const match = pr.checks.find((item) => item.name === name)
        return {
          name,
          url: sanitizeExternalHttpUrl(match?.detailsUrl),
        }
      })
    : []

  const hasCiSummary = Boolean(
    pr && (pr.checksSummary.total > 0 || pr.ciStatus !== 'none'),
  )

  return (
    <Sheet
      visible={visible}
      onClose={handleClose}
      title="分支与 PR 详情"
      right={<TextButton title="完成" onPress={handleClose} />}
    >
      {status ? (
        <View
          style={{
            backgroundColor: colors.card,
            borderRadius: radius.card,
            borderWidth: 1,
            borderColor: colors.hair,
            padding: 14,
            gap: 8,
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Icon name="git-branch" size={16} color={colors.ink2} />
            <Text style={{ fontSize: 13, fontWeight: '600', color: colors.ink2 }}>
              当前分支
            </Text>
            {status.repoFullName ? (
              <Mono
                numberOfLines={1}
                style={{ flex: 1, textAlign: 'right', fontSize: 12, color: colors.ink3 }}
              >
                {status.repoFullName}
              </Mono>
            ) : null}
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Mono
              selectable
              numberOfLines={2}
              style={{ flex: 1, fontSize: 14, lineHeight: 20, color: colors.ink }}
            >
              {branchText}
            </Mono>
            {status.branch ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="复制分支名"
                onPress={() => {
                  void copyText(status.branch!).then((ok) => {
                    if (ok) setCopied(true)
                  })
                }}
                style={({ pressed }) => ({
                  minHeight: 32,
                  paddingHorizontal: 10,
                  borderRadius: radius.md,
                  backgroundColor: colors.fill,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 5,
                  opacity: pressed ? 0.65 : 1,
                })}
              >
                <Icon
                  name={copied ? 'check' : 'copy'}
                  size={13}
                  color={copied ? colors.ok : colors.ink2}
                />
                <Text
                  style={{
                    fontSize: 12.5,
                    fontWeight: '500',
                    color: copied ? colors.okInk : colors.ink2,
                  }}
                >
                  {copied ? '已复制' : '复制'}
                </Text>
              </Pressable>
            ) : null}
          </View>
          {localNotes.length > 0 ? (
            <Text style={{ fontSize: 13, lineHeight: 18, color: colors.ink3 }}>
              {localNotes.join(' · ')}
            </Text>
          ) : null}
        </View>
      ) : null}

      {worktree ? (
        <View
          testID="git-pr-sheet-worktree"
          style={{
            backgroundColor: colors.card,
            borderRadius: radius.card,
            borderWidth: 1,
            borderColor: colors.hair,
            padding: 14,
            gap: 8,
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Icon name="git-fork" size={16} color={colors.ink2} />
            <Text style={{ fontSize: 13, fontWeight: '600', color: colors.ink2 }}>
              worktree
            </Text>
            {worktree.name ? (
              <Mono
                numberOfLines={1}
                style={{ flex: 1, textAlign: 'right', fontSize: 12, color: colors.ink3 }}
              >
                {worktree.name}
              </Mono>
            ) : null}
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Mono
              selectable
              numberOfLines={2}
              style={{ flex: 1, fontSize: 12.5, lineHeight: 18, color: colors.ink2 }}
            >
              {worktree.path}
            </Mono>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="复制 worktree 路径"
              onPress={() => {
                void copyText(worktree.path).then((ok) => {
                  if (ok) setCopiedWorktree(true)
                })
              }}
              style={({ pressed }) => ({
                minHeight: 32,
                paddingHorizontal: 10,
                borderRadius: radius.md,
                backgroundColor: colors.fill,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 5,
                opacity: pressed ? 0.65 : 1,
              })}
            >
              <Icon
                name={copiedWorktree ? 'check' : 'copy'}
                size={13}
                color={copiedWorktree ? colors.ok : colors.ink2}
              />
              <Text
                style={{
                  fontSize: 12.5,
                  fontWeight: '500',
                  color: copiedWorktree ? colors.okInk : colors.ink2,
                }}
              >
                {copiedWorktree ? '已复制' : '复制'}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {pr ? (
        <View
          style={{
            backgroundColor: colors.card,
            borderRadius: radius.card,
            borderWidth: 1,
            borderColor: colors.hair,
            padding: 14,
            gap: 10,
          }}
        >
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <Mono style={{ fontSize: 13, fontWeight: '600', color: colors.ink2 }}>
              #{pr.number}
            </Mono>
            {badge ? (
              <View
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 3,
                  borderRadius: radius.full,
                  backgroundColor: toneColors(colors, badge.tone).bg,
                }}
              >
                <Text
                  style={{
                    fontSize: 12,
                    fontWeight: '600',
                    color: toneColors(colors, badge.tone).fg,
                  }}
                >
                  {badge.statusLabel}
                </Text>
              </View>
            ) : null}
          </View>

          <Text
            numberOfLines={3}
            style={{ fontSize: 15, lineHeight: 21, fontWeight: '600', color: colors.ink }}
          >
            {pr.title}
          </Text>

          <Mono numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: colors.ink3 }}>
            {`${pr.headBranch} → ${pr.baseBranch}`}
          </Mono>

          {hasCiSummary ? (
            <View
              style={{
                backgroundColor: colors.fill,
                borderRadius: radius.md,
                padding: 10,
                gap: 6,
              }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                <Text style={{ fontSize: 12.5, fontWeight: '600', color: colors.ink2 }}>
                  CI 检查
                </Text>
                {pr.checksSummary.total > 0 ? (
                  <>
                    <Text style={{ fontSize: 12.5, color: colors.okInk }}>
                      {`通过 ${pr.checksSummary.passed}`}
                    </Text>
                    {pr.checksSummary.failed > 0 ? (
                      <Text style={{ fontSize: 12.5, fontWeight: '600', color: colors.errInk }}>
                        {`失败 ${pr.checksSummary.failed}`}
                      </Text>
                    ) : null}
                    {pr.checksSummary.pending > 0 ? (
                      <Text style={{ fontSize: 12.5, color: colors.run }}>
                        {`运行中 ${pr.checksSummary.pending}`}
                      </Text>
                    ) : null}
                    <Mono style={{ fontSize: 12, color: colors.ink3 }}>
                      {`共 ${pr.checksSummary.total} 项`}
                    </Mono>
                  </>
                ) : (
                  <Text style={{ fontSize: 12.5, color: colors.ink3 }}>
                    {pr.ciStatus === 'pending'
                      ? '检查运行中'
                      : pr.ciStatus === 'failing'
                        ? '检查失败'
                        : '检查通过'}
                  </Text>
                )}
              </View>
              {failedChecks.length > 0 ? (
                <View style={{ gap: 4 }}>
                  {failedChecks.slice(0, 6).map((check) => {
                    const row = (
                      <View
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 6,
                          paddingVertical: 2,
                        }}
                      >
                        <Icon name="circle-alert" size={13} color={colors.err} />
                        <Mono
                          numberOfLines={1}
                          style={{ flex: 1, fontSize: 12.5, color: colors.errInk }}
                        >
                          {check.name}
                        </Mono>
                        {check.url ? (
                          <Icon name="external-link" size={12} color={colors.ink3} />
                        ) : null}
                      </View>
                    )
                    if (!check.url) return <View key={check.name}>{row}</View>
                    return (
                      <Pressable
                        key={check.name}
                        accessibilityRole="link"
                        accessibilityLabel={`查看 ${check.name} 检查日志`}
                        onPress={() => onOpenUrl(check.url!)}
                        style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
                      >
                        {row}
                      </Pressable>
                    )
                  })}
                  {failedChecks.length > 6 ? (
                    <Text style={{ fontSize: 12, color: colors.ink3 }}>
                      {`另有 ${failedChecks.length - 6} 项失败检查`}
                    </Text>
                  ) : null}
                </View>
              ) : null}
            </View>
          ) : null}

          {safePrUrl ? (
            <Button
              title="打开 PR"
              variant="outline"
              onPress={() => onOpenUrl(safePrUrl)}
            />
          ) : null}
        </View>
      ) : null}

      {quickActions.length > 0 ? (
        <View style={{ gap: 8 }}>
          {quickActions.map((action) => (
            <Button
              key={action.key}
              title={action.label}
              variant="primary"
              onPress={() => {
                onQuickPrompt?.(action.prompt)
                onClose()
              }}
            />
          ))}
        </View>
      ) : null}
    </Sheet>
  )
}
