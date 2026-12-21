import { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  ImagePlus,
  Palette,
  RefreshCw,
  RotateCcw,
  Save,
  Undo2,
  X,
} from 'lucide-react'
import { ChatInput } from '@/components/chat/ChatInput'
import { MessageList } from '@/components/chat/MessageList'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { IconButton } from '@/components/ui/IconButton'
import { Input } from '@/components/ui/Input'
import { Spinner } from '@/components/ui/Spinner'
import { useTranslation } from '@/i18n'
import { useMobileViewport } from '@/hooks/useMobileViewport'
import { getDesktopHost } from '@/lib/desktopHost'
import { isDesktopRuntime } from '@/lib/desktopRuntime'
import { useChatStore } from '@/stores/chatStore'
import { useCustomThemeStore } from '@/stores/customThemeStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUIStore } from '@/stores/uiStore'
import { buildExternalSkinAuthoringPrompt } from '../../../../src/shared/themeSkinPackSpec'
import { BUILTIN_THEME_SKINS, type BuiltinThemeSkinId } from '../../../../src/shared/themeBuiltinSkins'
import { BUILTIN_MASCOT_URLS } from './themeVisualAssets'

type ThemeDiyStudioProps = {
  standalone?: boolean
  visible?: boolean
  onClose?: () => void
}

export function ThemeDiyStudio({
  standalone = false,
  visible = true,
  onClose,
}: ThemeDiyStudioProps) {
  const t = useTranslation()
  const isMobileBrowser = useMobileViewport() && !isDesktopRuntime()
  const locale = useSettingsStore((s) => s.locale)
  const diySessionId = useCustomThemeStore((s) => s.diySessionId)
  const diySessionLoading = useCustomThemeStore((s) => s.diySessionLoading)
  const diySessionError = useCustomThemeStore((s) => s.diySessionError)
  const preview = useCustomThemeStore((s) => s.preview)
  const previewEnabled = useCustomThemeStore((s) => s.previewEnabled)
  const canUndoPreview = useCustomThemeStore((s) => s.canUndoPreview)
  const setPreviewEnabled = useCustomThemeStore((s) => s.setPreviewEnabled)
  const undoPreview = useCustomThemeStore((s) => s.undoPreview)
  const commitPreview = useCustomThemeStore((s) => s.commitPreview)
  const clearPreview = useCustomThemeStore((s) => s.clearPreview)
  const resetDiySession = useCustomThemeStore((s) => s.resetDiySession)
  const uploadThemeAsset = useCustomThemeStore((s) => s.uploadThemeAsset)
  const previewBuiltinSkin = useCustomThemeStore((s) => s.previewBuiltinSkin)
  const addToast = useUIStore((s) => s.addToast)
  const assetInputRef = useRef<HTMLInputElement | null>(null)

  const [saveOpen, setSaveOpen] = useState(false)
  const [saveName, setSaveName] = useState('')
  const [busyAction, setBusyAction] = useState<'save' | 'undo' | 'reset' | 'restart' | 'upload' | 'preset' | null>(null)

  const sessionState = useChatStore((s) => (diySessionId ? s.sessions[diySessionId] : undefined))
  const isEmpty = !sessionState?.messages.length && !sessionState?.streamingText && (sessionState?.chatState ?? 'idle') === 'idle'

  useEffect(() => {
    if (preview?.name) {
      setSaveName(preview.name)
    }
  }, [preview?.name])

  const handleOpenStandaloneWindow = () => {
    void getDesktopHost().window.openThemeDiyWindow()
      .then(() => {
        onClose?.()
      })
      .catch((error) => {
        addToast({ type: 'error', message: error instanceof Error ? error.message : t('themeDiy.actionFailed') })
      })
  }

  const handleUndo = async () => {
    setBusyAction('undo')
    try {
      await undoPreview()
    } catch (error) {
      addToast({ type: 'error', message: error instanceof Error ? error.message : t('themeDiy.actionFailed') })
    } finally {
      setBusyAction(null)
    }
  }

  const handleReset = async () => {
    setBusyAction('reset')
    try {
      await clearPreview()
      setSaveOpen(false)
      addToast({ type: 'info', message: t('themeDiy.previewCleared') })
    } catch (error) {
      addToast({ type: 'error', message: error instanceof Error ? error.message : t('themeDiy.actionFailed') })
    } finally {
      setBusyAction(null)
    }
  }

  const handleSave = async () => {
    const trimmed = saveName.trim() || preview?.name || t('themeDiy.untitledTheme')
    setBusyAction('save')
    try {
      const saved = await commitPreview(trimmed, preview?.description)
      setSaveOpen(false)
      if (saved) {
        addToast({ type: 'success', message: t('themeDiy.savedToast', { name: saved.name }) })
      }
    } catch (error) {
      addToast({ type: 'error', message: error instanceof Error ? error.message : t('themeDiy.actionFailed') })
    } finally {
      setBusyAction(null)
    }
  }

  const handleRestartChat = async () => {
    setBusyAction('restart')
    try {
      await resetDiySession()
    } catch (error) {
      addToast({ type: 'error', message: error instanceof Error ? error.message : t('themeDiy.actionFailed') })
    } finally {
      setBusyAction(null)
    }
  }

  const handleQuickPrompt = (prompt: string) => {
    if (!diySessionId) return
    const chat = useChatStore.getState()
    if ((chat.sessions[diySessionId]?.chatState ?? 'idle') === 'idle') {
      if (!chat.sendMessage(diySessionId, prompt)) {
        chat.queueComposerPrefill(diySessionId, { text: prompt, mode: 'replace' })
      }
    } else {
      chat.queueUserMessage(diySessionId, { content: prompt, displayContent: prompt })
    }
  }

  const handleCopyAgentSpec = async () => {
    try {
      const prompt = buildExternalSkinAuthoringPrompt(locale === 'en' ? 'en' : 'zh')
      await navigator.clipboard.writeText(prompt)
      addToast({ type: 'success', message: t('themeDiy.copiedAgentSpecToast') })
    } catch {
      addToast({ type: 'error', message: t('themeDiy.copyFailed') })
    }
  }

  const handleUploadAsset = async (file: File | undefined) => {
    if (!file) return
    setBusyAction('upload')
    try {
      const asset = await uploadThemeAsset(file)
      addToast({ type: 'success', message: t('themeDiy.assetUploadedToast', { ref: asset.ref }) })
      if (diySessionId) {
        useChatStore.getState().queueComposerPrefill(diySessionId, {
          text: t('themeDiy.assetUploadPrompt', { ref: asset.ref }),
          mode: 'replace',
        })
      }
    } catch (error) {
      addToast({ type: 'error', message: error instanceof Error ? error.message : t('themeDiy.actionFailed') })
    } finally {
      setBusyAction(null)
    }
  }

  const handlePreviewBuiltinSkin = async (skinId: BuiltinThemeSkinId) => {
    setBusyAction('preset')
    try {
      await previewBuiltinSkin(skinId, locale)
    } catch (error) {
      addToast({ type: 'error', message: error instanceof Error ? error.message : t('themeDiy.actionFailed') })
    } finally {
      setBusyAction(null)
    }
  }

  const contrastErrors = preview ? preview.contrast.issues.filter((issue) => issue.severity === 'error').length : 0

  const quickPrompts = [
    { label: t('themeDiy.presetBlossomLabel'), prompt: t('themeDiy.presetBlossomPrompt') },
    { label: t('themeDiy.presetMechaGridLabel'), prompt: t('themeDiy.presetMechaGridPrompt') },
    { label: t('themeDiy.presetLadyClaudeLabel'), prompt: t('themeDiy.presetLadyClaudePrompt') },
    { label: t('themeDiy.presetTeaPartyLabel'), prompt: t('themeDiy.presetTeaPartyPrompt') },
  ]

  return (
    <section
      aria-label={t('themeDiy.title')}
      data-testid="theme-diy-studio"
      className={`v6c-main-canvas flex h-full min-h-0 flex-col text-[var(--color-text-primary)] ${
        standalone ? 'bg-[var(--color-surface-glass,var(--color-surface))]' : 'bg-[var(--color-surface)]'
      }`}
    >
      {/* Header */}
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--color-border)] bg-[var(--color-surface-sidebar)] px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-brand-soft)] text-[var(--color-on-brand-soft)]">
            <Palette className="h-4 w-4" strokeWidth={1.75} />
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-[13px] font-semibold text-[var(--color-text-primary)]">
              {t('themeDiy.title')}
            </h2>
            <p className="truncate text-[11px] text-[var(--color-text-tertiary)]">
              {t('themeDiy.subtitle')}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <input
            ref={assetInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            data-testid="theme-diy-asset-input"
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              void handleUploadAsset(file)
            }}
          />
          <IconButton
            size="sm"
            tone="muted"
            icon={<Copy className="h-3.5 w-3.5" strokeWidth={1.75} />}
            label={t('themeDiy.copyAgentSpec')}
            onClick={() => void handleCopyAgentSpec()}
          />
          <IconButton
            size="sm"
            tone="muted"
            icon={<ImagePlus className="h-3.5 w-3.5" strokeWidth={1.75} />}
            label={t('themeDiy.uploadAsset')}
            disabled={busyAction === 'upload' || diySessionLoading}
            onClick={() => assetInputRef.current?.click()}
          />
          <Button
            size="xs"
            variant="ghost"
            data-testid="theme-diy-clear-chat"
            icon={<RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />}
            disabled={busyAction === 'restart' || diySessionLoading}
            onClick={() => void handleRestartChat()}
          >
            {t('themeDiy.clearChat')}
          </Button>
          {!standalone && !isMobileBrowser && (
            <IconButton
              size="sm"
              tone="muted"
              icon={<ExternalLink className="h-3.5 w-3.5" strokeWidth={1.75} />}
              label={t('themeDiy.popoutWindow')}
              onClick={handleOpenStandaloneWindow}
            />
          )}
          {!standalone && onClose && (
            <IconButton
              size="sm"
              tone="muted"
              icon={<X className="h-4 w-4" strokeWidth={1.75} />}
              label={t('themeDiy.close')}
              onClick={onClose}
            />
          )}
        </div>
      </header>

      {/* Instant Built-in Claude Skins Quick Switcher */}
      <div
        data-testid="theme-diy-builtin-switcher"
        className="shrink-0 border-b border-[var(--color-border)] bg-[var(--color-surface-container-low)]/85 px-3.5 py-2"
      >
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-[var(--color-text-secondary)]">
            {t('themeDiy.builtinSkinsQuickTitle')}
          </span>
          <span className="text-[11px] text-[var(--color-text-tertiary)]">
            {t('themeDiy.builtinSkinsQuickHint')}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-2">
          {BUILTIN_THEME_SKINS.map((skin) => {
            const isActivePreview = preview?.id === skin.id && previewEnabled
            const mascotUrl = skin.visuals.mascot ? BUILTIN_MASCOT_URLS[skin.visuals.mascot.assetId] : null
            const displayName = locale === 'en' ? skin.nameEn : skin.name
            return (
              <button
                key={skin.id}
                type="button"
                data-testid={`diy-builtin-skin-${skin.id}`}
                aria-pressed={isActivePreview}
                disabled={busyAction !== null}
                onClick={() => void handlePreviewBuiltinSkin(skin.id)}
                className={`group flex min-w-0 items-center gap-2.5 rounded-[var(--radius-md)] border px-2.5 py-1.5 text-left transition-all ${
                  isActivePreview
                    ? 'border-[var(--color-brand)] bg-[var(--color-brand-soft)]/50 shadow-[0_0_0_1px_var(--color-brand)]'
                    : 'border-[var(--color-border)] bg-[var(--color-surface)]/90 hover:border-[var(--color-border-strong)]'
                }`}
              >
                <span
                  className="relative flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[var(--radius-sm)] border border-[var(--color-outline)]"
                  style={{ backgroundColor: skin.swatch.background }}
                >
                  {mascotUrl && (
                    <img
                      src={mascotUrl}
                      alt=""
                      draggable={false}
                      className="h-8 w-auto object-contain transition-transform duration-200 group-hover:scale-105"
                    />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1">
                    <span className="truncate text-[12px] font-medium text-[var(--color-text-primary)]">
                      {displayName}
                    </span>
                    {isActivePreview && (
                      <Check className="h-3 w-3 shrink-0 text-[var(--color-brand)]" strokeWidth={2.25} />
                    )}
                  </span>
                  <span className="mt-0.5 flex items-center gap-1.5">
                    <span className="inline-flex items-center gap-0.5" aria-hidden="true">
                      <span className="h-2.5 w-2.5 rounded-full border border-black/15" style={{ backgroundColor: skin.swatch.background }} />
                      <span className="h-2.5 w-2.5 rounded-full border border-black/15" style={{ backgroundColor: skin.swatch.accent }} />
                    </span>
                    <span className="truncate text-[11px] text-[var(--color-text-tertiary)]">
                      {skin.baseGround === 'dark' ? t('settings.general.appearance.dark') : t('settings.general.appearance.white')}
                    </span>
                  </span>
                </span>
              </button>
            )
          })}
        </div>
      </div>

      {/* Live Preview Control Bar */}
      {preview && (
        <div
          data-testid="theme-diy-preview-bar"
          className="shrink-0 border-b border-[var(--color-border)] bg-[var(--color-surface-container-low)] px-3.5 py-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="flex shrink-0 items-center gap-1" aria-hidden="true">
                <span
                  className="h-3.5 w-3.5 rounded-full border border-[var(--color-outline)]"
                  style={{ backgroundColor: preview.swatch.sidebar }}
                />
                <span
                  className="h-3.5 w-3.5 rounded-full border border-[var(--color-outline)]"
                  style={{ backgroundColor: preview.swatch.background }}
                />
                <span
                  className="h-3.5 w-3.5 rounded-full border border-[var(--color-outline)]"
                  style={{ backgroundColor: preview.swatch.accent }}
                />
              </span>
              <span className="truncate text-[12px] font-medium text-[var(--color-text-primary)]">
                {preview.name}
              </span>
              <Badge tone={preview.contrast.passed ? 'success' : 'warning'} size="sm">
                {preview.contrast.passed ? (
                  <span className="inline-flex items-center gap-1">
                    <Check className="h-3 w-3" strokeWidth={1.75} />
                    {t('themeDiy.contrastPass')}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1">
                    <AlertTriangle className="h-3 w-3" strokeWidth={1.75} />
                    {t('themeDiy.contrastWarn', { count: contrastErrors })}
                  </span>
                )}
              </Badge>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="xs"
                variant="secondary"
                icon={previewEnabled ? <Eye className="h-3.5 w-3.5" strokeWidth={1.75} /> : <EyeOff className="h-3.5 w-3.5" strokeWidth={1.75} />}
                onClick={() => setPreviewEnabled(!previewEnabled)}
              >
                {previewEnabled ? t('themeDiy.previewOn') : t('themeDiy.previewOff')}
              </Button>
              <Button
                size="xs"
                variant="secondary"
                icon={<Undo2 className="h-3.5 w-3.5" strokeWidth={1.75} />}
                disabled={!canUndoPreview || busyAction !== null}
                onClick={() => void handleUndo()}
              >
                {t('themeDiy.undo')}
              </Button>
              <Button
                size="xs"
                variant="secondary"
                icon={<RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} />}
                disabled={busyAction !== null}
                onClick={() => void handleReset()}
              >
                {t('themeDiy.reset')}
              </Button>
              <Button
                size="xs"
                variant="primary"
                icon={<Save className="h-3.5 w-3.5" strokeWidth={1.75} />}
                disabled={busyAction !== null}
                onClick={() => setSaveOpen((open) => !open)}
              >
                {t('themeDiy.save')}
              </Button>
            </div>
          </div>

          {saveOpen && (
            <form
              className="mt-2.5 flex items-center gap-2 border-t border-[var(--color-border)] pt-2.5"
              onSubmit={(event) => {
                event.preventDefault()
                void handleSave()
              }}
            >
              <Input
                value={saveName}
                onChange={(event) => setSaveName(event.target.value)}
                placeholder={t('themeDiy.saveNamePlaceholder')}
                aria-label={t('themeDiy.saveNamePlaceholder')}
                className="min-w-0 flex-1"
              />
              <Button size="sm" variant="primary" type="submit" disabled={busyAction === 'save'}>
                {t('themeDiy.confirmSave')}
              </Button>
            </form>
          )}
        </div>
      )}

      {/* Composer-Backed Chat Area */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {diySessionLoading && !diySessionId ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-[13px] text-[var(--color-text-tertiary)]">
            <Spinner size={16} />
            <span>{t('themeDiy.startingSession')}</span>
          </div>
        ) : diySessionError && !diySessionId ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
            <p className="text-[13px] text-[var(--color-error)]" role="alert">{diySessionError}</p>
            <Button size="sm" variant="secondary" onClick={() => void handleRestartChat()}>
              {t('themeDiy.retry')}
            </Button>
          </div>
        ) : diySessionId ? (
          <>
            <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
              {isEmpty && (
                <div className="pointer-events-none absolute inset-0 z-[var(--z-raised)] flex flex-col items-center justify-center px-5">
                  <div className="pointer-events-auto flex max-w-[440px] flex-col items-center gap-4 text-center">
                    <div
                      data-testid="theme-diy-mascot-showcase"
                      className="flex items-end justify-center gap-4"
                    >
                      {BUILTIN_THEME_SKINS.map((skin) => {
                        const isActivePreview = preview?.id === skin.id && previewEnabled
                        const mascotUrl = skin.visuals.mascot ? BUILTIN_MASCOT_URLS[skin.visuals.mascot.assetId] : null
                        const displayName = locale === 'en' ? skin.nameEn : skin.name
                        return (
                          <button
                            key={skin.id}
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() => void handlePreviewBuiltinSkin(skin.id)}
                            className={`group flex flex-col items-center gap-1.5 rounded-[var(--radius-lg)] border px-3.5 py-2.5 transition-all ${
                              isActivePreview
                                ? 'border-[var(--color-brand)] bg-[var(--color-brand-soft)]/45 shadow-[0_0_0_1px_var(--color-brand)]'
                                : 'border-[var(--color-border)] bg-[var(--color-surface-container-low)]/90 hover:border-[var(--color-brand)]'
                            }`}
                          >
                            {mascotUrl && (
                              <img
                                src={mascotUrl}
                                alt={displayName}
                                draggable={false}
                                className="h-16 w-auto object-contain transition-transform duration-200 group-hover:-translate-y-0.5"
                              />
                            )}
                            <span className="text-[11px] font-medium text-[var(--color-text-primary)]">
                              {displayName}
                            </span>
                            <span className="text-[11px] text-[var(--color-text-tertiary)]">
                              {t('themeDiy.clickToPreviewNow')}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                    <EmptyState
                      variant="plain"
                      title={t('themeDiy.emptyTitle')}
                      description={t('themeDiy.builtinMascotsHint')}
                    />
                    <div className="flex flex-wrap justify-center gap-2">
                      {quickPrompts.map((item) => (
                        <Button
                          key={item.label}
                          size="xs"
                          variant="secondary"
                          onClick={() => handleQuickPrompt(item.prompt)}
                        >
                          {item.label}
                        </Button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
              <MessageList sessionId={diySessionId} visible={visible} compact={!standalone} />
            </div>
            <ChatInput sessionId={diySessionId} compact={!standalone} visible={visible} />
          </>
        ) : null}
      </div>
    </section>
  )
}
