import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'

const { runtimeMocks } = vi.hoisted(() => ({
  runtimeMocks: { isMobileViewport: false, isDesktopRuntime: false },
}))

vi.mock('../../hooks/useMobileViewport', () => ({
  useMobileViewport: () => runtimeMocks.isMobileViewport,
}))

vi.mock('../../lib/desktopRuntime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/desktopRuntime')>()
  return { ...actual, isDesktopRuntime: () => runtimeMocks.isDesktopRuntime }
})

import { ModelSelector, type ModelSelectorHandle } from './ModelSelector'
import { TOUCH_H5_ATTRIBUTE } from '../../lib/touchH5'
import { useChatStore } from '../../stores/chatStore'
import { useHahaOAuthStore } from '../../stores/hahaOAuthStore'
import { useHahaOpenAIOAuthStore } from '../../stores/hahaOpenAIOAuthStore'
import { useHahaGrokOAuthStore } from '../../stores/hahaGrokOAuthStore'
import { useHahaDeepSeekOAuthStore } from '../../stores/hahaDeepSeekOAuthStore'
import { useProviderStore } from '../../stores/providerStore'
import { useSessionRuntimeStore } from '../../stores/sessionRuntimeStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { useTabStore, SETTINGS_TAB_ID } from '../../stores/tabStore'
import { useUIStore } from '../../stores/uiStore'
import { useMagpieStore } from '../../stores/magpieStore'
import { providersApi } from '../../api/providers'
import { modelsApi } from '../../api/models'
import { useSessionStore } from '@/stores/sessionStore'
import { OPENAI_OFFICIAL_PROVIDER_ID } from '../../constants/openaiOfficialProvider'
import type { ModelInfo } from '../../types/settings'

const MODELS: ModelInfo[] = [
  { id: 'alpha', name: 'Alpha', description: 'Fast model', context: '128k' },
  { id: 'beta', name: 'Beta', description: 'Careful model', context: '200k' },
]

async function clickByRole(name: RegExp | string, role: 'button' | 'option' = 'button') {
  await act(async () => {
    fireEvent.click(screen.getByRole(role, { name }))
    await Promise.resolve()
  })
}

afterEach(() => {
  cleanup()
  Object.assign(runtimeMocks, { isMobileViewport: false, isDesktopRuntime: false })
  useSettingsStore.setState(useSettingsStore.getInitialState(), true)
  useProviderStore.setState(useProviderStore.getInitialState(), true)
  useSessionRuntimeStore.setState(useSessionRuntimeStore.getInitialState(), true)
  useSessionStore.setState(useSessionStore.getInitialState(), true)
  useChatStore.setState(useChatStore.getInitialState(), true)
  useHahaOAuthStore.setState(useHahaOAuthStore.getInitialState(), true)
  useHahaOpenAIOAuthStore.setState(useHahaOpenAIOAuthStore.getInitialState(), true)
  useHahaGrokOAuthStore.setState(useHahaGrokOAuthStore.getInitialState(), true)
  useHahaDeepSeekOAuthStore.setState(useHahaDeepSeekOAuthStore.getInitialState(), true)
  useTabStore.setState(useTabStore.getInitialState(), true)
  useUIStore.setState(useUIStore.getInitialState(), true)
  useMagpieStore.setState(useMagpieStore.getInitialState(), true)
  vi.restoreAllMocks()
})

beforeEach(() => {
  useHahaOAuthStore.setState({ fetchStatus: async () => {} })
  useHahaOpenAIOAuthStore.setState({ fetchStatus: async () => {} })
  useHahaGrokOAuthStore.setState({ fetchStatus: async () => {} })
  useHahaDeepSeekOAuthStore.setState({ fetchStatus: async () => {} })
})

describe('ModelSelector', () => {
  // The composer toolbar is `justify-end`. If the selector cannot shrink, a
  // narrow column makes the fixed controls (named permission chip, context
  // ring, voice/optimize, run key) push the whole trailing group left, over the
  // leading "+" and outside the composer card. The selector must be the one
  // item that gives up model-name width, ellipsizing its truncated span.
  it('keeps the toolbar selector shrinkable so a narrow row ellipsizes instead of overflowing', () => {
    useSettingsStore.setState({ locale: 'en', availableModels: MODELS, currentModel: MODELS[0] })
    render(<ModelSelector value="alpha" />)

    const shell = screen.getByTestId('model-selector-shell')
    expect(shell).toHaveClass('min-w-0', 'shrink')
    expect(shell).not.toHaveClass('shrink-0')
  })

  it('navigates filtered models from the search field and selects with Enter (#2106)', async () => {
    useSettingsStore.setState({ locale: 'en', availableModels: MODELS, currentModel: MODELS[0] })
    const onChange = vi.fn()
    const onSelectComplete = vi.fn()
    render(<ModelSelector value="alpha" onChange={onChange} onSelectComplete={onSelectComplete} />)

    await clickByRole(/alpha/i)
    const dropdown = screen.getByTestId('model-selector-dropdown')
    const search = within(dropdown).getByRole('combobox', { name: 'Search models' })
    const alpha = within(dropdown).getByRole('option', { name: /Alpha/ })
    const beta = within(dropdown).getByRole('option', { name: /Beta/ })

    expect(search).toHaveAttribute('role', 'combobox')
    expect(search).toHaveAttribute('aria-controls', alpha.closest('[role="listbox"]')?.id)
    expect(search).toHaveAttribute('aria-expanded', 'true')
    // Before keyboard navigation begins, the selected option has the resting
    // highlight without the active-option focus ring.
    expect(alpha).toHaveClass('v6c-row-highlight')
    expect(alpha).not.toHaveClass('ring-[var(--color-border-focus)]')
    fireEvent.change(search, { target: { value: 'model' } })

    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(search).toHaveAttribute('aria-activedescendant', alpha.id)
    expect(alpha).toHaveAttribute('aria-selected', 'true')
    expect(alpha).toHaveClass('v6c-row-highlight', 'ring-[var(--color-border-focus)]')

    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(search).toHaveAttribute('aria-activedescendant', beta.id)
    expect(beta).toHaveAttribute('aria-selected', 'false')
    expect(alpha).toHaveAttribute('aria-selected', 'true')
    // Only the keyboard-active row keeps v6c-row-highlight; the previously
    // selected row drops to a quiet hover tint so two rows never compete.
    expect(beta).toHaveClass('v6c-row-highlight', 'ring-[var(--color-border-focus)]')
    expect(alpha).not.toHaveClass('v6c-row-highlight')
    expect(alpha).toHaveClass('bg-[var(--color-surface-hover)]')

    fireEvent.keyDown(search, { key: 'ArrowUp' })
    expect(search).toHaveAttribute('aria-activedescendant', alpha.id)
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(search).toHaveAttribute('aria-activedescendant', beta.id)
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(search).toHaveAttribute('aria-activedescendant', alpha.id)
    fireEvent.keyDown(search, { key: 'ArrowUp' })
    expect(search).toHaveAttribute('aria-activedescendant', beta.id)

    fireEvent.keyDown(search, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith('beta')
    await waitFor(() => expect(onSelectComplete).toHaveBeenCalledTimes(1))
    expect(screen.queryByTestId('model-selector-dropdown')).not.toBeInTheDocument()
  })

  it('navigates provider-scoped runtime models with the keyboard (#2106)', async () => {
    useSettingsStore.setState({
      locale: 'en',
      effortLevel: 'high',
      activeProviderName: 'Keyboard Provider',
      availableModels: [],
      currentModel: null,
    })
    useProviderStore.setState({
      activeId: 'keyboard-provider',
      hasLoadedProviders: true,
      isLoading: false,
      providers: [{
        id: 'keyboard-provider',
        presetId: 'custom',
        name: 'Keyboard Provider',
        apiFormat: 'anthropic',
        apiKey: 'fixture',
        baseUrl: 'http://127.0.0.1:1',
        models: { main: 'runtime-alpha', haiku: 'runtime-beta', sonnet: '', opus: '' },
      }],
    })
    useSessionRuntimeStore.getState().setSelection('keyboard-session', {
      providerId: 'keyboard-provider',
      modelId: 'runtime-alpha',
      effortLevel: 'high',
    })
    const onRuntimeSelectionChange = vi.fn()
    const onSelectComplete = vi.fn()
    const { rerender } = render(
      <ModelSelector
        runtimeKey="keyboard-session"
        onRuntimeSelectionChange={onRuntimeSelectionChange}
        onSelectComplete={onSelectComplete}
      />,
    )

    await clickByRole('runtime-alpha, Keyboard Provider')
    const dropdown = screen.getByTestId('model-selector-dropdown')
    const search = within(dropdown).getByRole('combobox', { name: 'Search models' })
    const alpha = within(dropdown).getByRole('option', { name: /runtime-alpha/ })
    const beta = within(dropdown).getByRole('option', { name: /runtime-beta/ })

    const group = within(dropdown).getByRole('group', { name: 'Keyboard Provider' })
    expect(group.firstElementChild).toHaveAttribute('aria-hidden', 'true')

    expect(alpha).toHaveAttribute('aria-selected', 'true')
    expect(beta).toHaveAttribute('aria-selected', 'false')
    fireEvent.change(search, { target: { value: 'runtime' } })
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(search).toHaveAttribute('aria-activedescendant', alpha.id)
    expect(alpha).toHaveClass('v6c-row-highlight', 'ring-[var(--color-border-focus)]')
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(search).toHaveAttribute('aria-activedescendant', beta.id)
    expect(beta).toHaveAttribute('aria-selected', 'false')
    expect(alpha).toHaveAttribute('aria-selected', 'true')
    expect(beta).toHaveClass('v6c-row-highlight', 'ring-[var(--color-border-focus)]')
    expect(alpha).not.toHaveClass('v6c-row-highlight')
    expect(alpha).toHaveClass('bg-[var(--color-surface-hover)]')

    rerender(
      <ModelSelector
        runtimeKey="keyboard-session"
        onRuntimeSelectionChange={onRuntimeSelectionChange}
        onSelectComplete={onSelectComplete}
      />,
    )
    fireEvent.keyDown(search, { key: 'Enter' })

    expect(onRuntimeSelectionChange).toHaveBeenCalledWith({
      providerId: 'keyboard-provider',
      modelId: 'runtime-beta',
      effortLevel: 'high',
    })
    expect(useSessionRuntimeStore.getState().selections['keyboard-session']).toEqual({
      providerId: 'keyboard-provider',
      modelId: 'runtime-beta',
      effortLevel: 'high',
    })
    await waitFor(() => expect(onSelectComplete).toHaveBeenCalledTimes(1))
  })

  it('does not confirm a highlighted model while the search input is composing (#2106)', async () => {
    useSettingsStore.setState({ locale: 'en', availableModels: MODELS, currentModel: MODELS[0] })
    const onChange = vi.fn()
    const onSelectComplete = vi.fn()
    render(<ModelSelector value="alpha" onChange={onChange} onSelectComplete={onSelectComplete} />)

    await clickByRole(/alpha/i)
    const dropdown = screen.getByTestId('model-selector-dropdown')
    const search = within(dropdown).getByRole('combobox', { name: 'Search models' })
    fireEvent.keyDown(search, { key: 'ArrowDown' })

    fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(search, { key: 'Enter', keyCode: 229 })
    expect(onChange).not.toHaveBeenCalled()
    expect(onSelectComplete).not.toHaveBeenCalled()
    expect(screen.getByTestId('model-selector-dropdown')).toBeInTheDocument()

    fireEvent.keyDown(search, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith('alpha')
    await waitFor(() => expect(onSelectComplete).toHaveBeenCalledTimes(1))
  })

  it('keeps model options reachable with Tab (#2106)', async () => {
    useSettingsStore.setState({ locale: 'en', availableModels: MODELS, currentModel: MODELS[0] })
    render(<ModelSelector value="alpha" onChange={vi.fn()} />)

    await clickByRole(/alpha/i)
    const options = within(screen.getByTestId('model-selector-dropdown')).getAllByRole('option')
    expect(options).toHaveLength(2)
    for (const option of options) expect(option.tabIndex).toBe(0)
  })

  it('does not restore composer focus when only reasoning effort changes (#2106)', async () => {
    useSettingsStore.setState({ locale: 'en', effortLevel: 'high' })
    useProviderStore.setState({
      activeId: 'focus-provider',
      hasLoadedProviders: true,
      isLoading: false,
      providers: [{
        id: 'focus-provider',
        presetId: 'custom',
        name: 'Focus Provider',
        apiFormat: 'anthropic',
        apiKey: 'fixture',
        baseUrl: 'http://127.0.0.1:1',
        models: { main: 'focus-model', haiku: '', sonnet: '', opus: '' },
      }],
    })
    useSessionRuntimeStore.getState().setSelection('focus-session', {
      providerId: 'focus-provider',
      modelId: 'focus-model',
      effortLevel: 'high',
    })
    const onRuntimeSelectionChange = vi.fn()
    const onSelectComplete = vi.fn()
    render(
      <ModelSelector
        runtimeKey="focus-session"
        onRuntimeSelectionChange={onRuntimeSelectionChange}
        onSelectComplete={onSelectComplete}
      />,
    )

    await clickByRole('Effort: High')
    const slider = screen.getByRole('slider', { name: 'Effort' })
    slider.focus()
    fireEvent.keyDown(slider, { key: 'ArrowRight' })

    expect(onRuntimeSelectionChange).toHaveBeenCalledWith({
      providerId: 'focus-provider',
      modelId: 'focus-model',
      effortLevel: 'xhigh',
    })
    expect(slider).toHaveFocus()
    expect(onSelectComplete).not.toHaveBeenCalled()
  })

  it('keeps Enter and arrows inert when the model search has no matches (#2106)', async () => {
    useSettingsStore.setState({ locale: 'en', availableModels: MODELS, currentModel: MODELS[0] })
    const onChange = vi.fn()
    const onSelectComplete = vi.fn()
    render(<ModelSelector value="alpha" onChange={onChange} onSelectComplete={onSelectComplete} />)

    await clickByRole(/alpha/i)
    const dropdown = screen.getByTestId('model-selector-dropdown')
    const search = within(dropdown).getByRole('combobox', { name: 'Search models' })
    fireEvent.change(search, { target: { value: 'missing' } })
    const status = within(dropdown).getByRole('status')
    expect(status).toHaveTextContent('No matching models')
    expect(within(dropdown).getByRole('listbox')).not.toContainElement(status)

    fireEvent.keyDown(search, { key: 'ArrowDown' })
    fireEvent.keyDown(search, { key: 'ArrowUp' })
    expect(search).not.toHaveAttribute('aria-activedescendant')
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(onChange).not.toHaveBeenCalled()
    expect(onSelectComplete).not.toHaveBeenCalled()
    expect(screen.getByTestId('model-selector-dropdown')).toBeInTheDocument()
  })

  it('closes without selecting on Escape and restores focus to the trigger (#2106)', async () => {
    useSettingsStore.setState({ locale: 'en', availableModels: MODELS, currentModel: MODELS[0] })
    const onChange = vi.fn()
    const onSelectComplete = vi.fn()
    render(<ModelSelector value="alpha" onChange={onChange} onSelectComplete={onSelectComplete} />)

    const trigger = screen.getByRole('button', { name: /alpha/i })
    trigger.focus()
    await clickByRole(/alpha/i)
    const dropdown = screen.getByTestId('model-selector-dropdown')
    const search = within(dropdown).getByRole('combobox', { name: 'Search models' })
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    fireEvent.keyDown(search, { key: 'Escape' })

    expect(onChange).not.toHaveBeenCalled()
    expect(onSelectComplete).not.toHaveBeenCalled()
    expect(screen.queryByTestId('model-selector-dropdown')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('restores focus to an imperative opener (e.g. /model from composer) on Escape without stealing focus on outside click (#2106)', async () => {
    useSettingsStore.setState({ locale: 'en', availableModels: MODELS, currentModel: MODELS[0] })
    const ref = createRef<ModelSelectorHandle>()
    render(
      <>
        <input aria-label="Mock composer" />
        <button type="button">Outside target</button>
        <ModelSelector ref={ref} value="alpha" onChange={vi.fn()} />
      </>,
    )

    const composer = screen.getByRole('textbox', { name: 'Mock composer' })
    composer.focus()
    await act(async () => {
      ref.current?.open()
      await Promise.resolve()
    })
    const search = within(screen.getByTestId('model-selector-dropdown')).getByRole('combobox', { name: 'Search models' })
    expect(search).toHaveFocus()

    fireEvent.keyDown(search, { key: 'Escape' })
    expect(screen.queryByTestId('model-selector-dropdown')).not.toBeInTheDocument()
    expect(composer).toHaveFocus()

    await act(async () => {
      ref.current?.open()
      await Promise.resolve()
    })
    const outside = screen.getByRole('button', { name: 'Outside target' })
    outside.focus()
    fireEvent.pointerDown(outside)
    expect(screen.queryByTestId('model-selector-dropdown')).not.toBeInTheDocument()
    expect(outside).toHaveFocus()
  })

  it('returns focus to the trigger after Enter selection when onSelectComplete is omitted (#2106)', async () => {
    useSettingsStore.setState({ locale: 'en', availableModels: MODELS, currentModel: MODELS[0] })
    const onChange = vi.fn()
    render(<ModelSelector value="alpha" onChange={onChange} />)

    const trigger = screen.getByRole('button', { name: /alpha/i })
    await clickByRole(/alpha/i)
    const search = within(screen.getByTestId('model-selector-dropdown')).getByRole('combobox', { name: 'Search models' })
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    fireEvent.keyDown(search, { key: 'Enter' })

    expect(onChange).toHaveBeenCalledWith('beta')
    expect(screen.queryByTestId('model-selector-dropdown')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('auto-focuses search on narrow desktop browsers while keeping touch H5 sheet focus off the input (#2106)', async () => {
    Object.assign(runtimeMocks, { isMobileViewport: true, isDesktopRuntime: false })
    useSettingsStore.setState({ locale: 'en', availableModels: MODELS, currentModel: MODELS[0] })

    const { unmount } = render(<ModelSelector value="alpha" onChange={vi.fn()} />)
    await clickByRole(/alpha/i)
    let sheet = screen.getByTestId('model-selector-dropdown')
    let search = within(sheet).getByRole('combobox', { name: 'Search models' })
    expect(sheet).toHaveAttribute('tabindex', '-1')
    expect(search).toHaveFocus()
    unmount()

    document.documentElement.setAttribute(TOUCH_H5_ATTRIBUTE, '')
    try {
      render(<ModelSelector value="alpha" onChange={vi.fn()} />)
      await clickByRole(/alpha/i)
      sheet = screen.getByTestId('model-selector-dropdown')
      search = within(sheet).getByRole('combobox', { name: 'Search models' })
      expect(sheet).toHaveAttribute('tabindex', '-1')
      expect(sheet).toHaveFocus()
      expect(search).not.toHaveFocus()

      // A hardware-keyboard ArrowDown from the sheet moves focus into the
      // combobox so aria-activedescendant lives on the focused element.
      fireEvent.keyDown(sheet, { key: 'ArrowDown' })
      expect(search).toHaveFocus()
      expect(search).toHaveAttribute('aria-activedescendant', within(sheet).getByRole('option', { name: /Alpha/ }).id)
    } finally {
      document.documentElement.removeAttribute(TOUCH_H5_ATTRIBUTE)
    }
  })

  it('resets keyboard navigation when the search query changes (#2106)', async () => {
    useSettingsStore.setState({ locale: 'en', availableModels: MODELS, currentModel: MODELS[0] })
    const onChange = vi.fn()
    render(<ModelSelector value="alpha" onChange={onChange} />)

    await clickByRole(/alpha/i)
    const dropdown = screen.getByTestId('model-selector-dropdown')
    const search = within(dropdown).getByRole('combobox', { name: 'Search models' })
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(search).toHaveAttribute('aria-activedescendant')

    fireEvent.change(search, { target: { value: 'careful' } })
    expect(search).not.toHaveAttribute('aria-activedescendant')
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(onChange).not.toHaveBeenCalled()

    fireEvent.keyDown(search, { key: 'ArrowDown' })
    const beta = within(dropdown).getByRole('option', { name: /Beta/ })
    expect(search).toHaveAttribute('aria-activedescendant', beta.id)
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith('beta')
  })

  it('lists every model Magpie serves on the Magpie provider, not only its mapped slots', async () => {
    useSettingsStore.setState({ locale: 'en' })
    const magpieState = {
      status: { installed: true, running: true, baseUrl: 'http://127.0.0.1:3425' },
      models: [
        { id: 'kimi/kimi-k3', runtimeId: 'kimi/kimi-k3', displayName: 'Kimi K3', provider: 'kimi', isGroup: false, contextWindow: 262_144, reasoningEfforts: ['high'] },
        { id: 'deepseek/deepseek-v4-pro', runtimeId: 'deepseek/deepseek-v4-pro', displayName: 'DeepSeek V4 Pro', provider: 'deepseek', isGroup: false, contextWindow: 1_000_000, reasoningEfforts: [] },
        { id: 'ollama/qwen3.6:27b', runtimeId: 'ollama/qwen3.6:27b', displayName: 'Qwen3.6 27B', provider: 'ollama', isGroup: false, reasoningEfforts: [] },
      ],
    }
    // Opening the picker reads the catalog again.
    const refresh = vi.spyOn(providersApi, 'magpie').mockResolvedValue(magpieState)
    useMagpieStore.setState({ state: magpieState })
    useProviderStore.setState({
      activeId: 'magpie-1', hasLoadedProviders: true, isLoading: false,
      providers: [{
        id: 'magpie-1', presetId: 'magpie', name: 'Magpie',
        apiFormat: 'anthropic', apiKey: '', baseUrl: 'http://127.0.0.1:3425',
        models: { main: 'kimi/kimi-k3', haiku: 'kimi/kimi-k3', sonnet: 'kimi/kimi-k3', opus: 'kimi/kimi-k3' },
      }],
    })
    const runtimeChange = vi.fn()
    render(<ModelSelector runtimeKey="__draft__" onRuntimeSelectionChange={runtimeChange} />)
    await clickByRole(/, Magpie$/)

    expect(refresh).toHaveBeenCalled()
    const dropdown = within(screen.getByTestId('model-selector-dropdown'))
    expect(dropdown.getByRole('option', { name: /deepseek\/deepseek-v4-pro/ })).toHaveTextContent('DeepSeek V4 Pro · Context 1M')
    expect(dropdown.getByRole('option', { name: /ollama\/qwen3.6:27b/ })).toHaveTextContent('Qwen3.6 27B · Context unknown')
    fireEvent.click(dropdown.getByRole('option', { name: /deepseek\/deepseek-v4-pro/ }))
    expect(runtimeChange).toHaveBeenLastCalledWith(expect.objectContaining({
      providerId: 'magpie-1', modelId: 'deepseek/deepseek-v4-pro',
    }))
  })

  it('shows the configured default for an opened session whose saved provider was removed', () => {
    useSettingsStore.setState({ locale: 'en', effortLevel: 'high' })
    useProviderStore.setState({
      activeId: 'replacement', hasLoadedProviders: true, isLoading: false,
      providers: [{
        id: 'replacement', presetId: 'custom', name: 'Replacement',
        apiFormat: 'anthropic', apiKey: 'fixture', baseUrl: 'http://127.0.0.1:1',
        models: { main: 'current-model', haiku: '', sonnet: '', opus: '' },
      }],
    })
    useSessionRuntimeStore.getState().setSelection('restored-session', {
      providerId: 'deleted-provider', modelId: 'old-model', effortLevel: 'max',
    })

    render(<ModelSelector runtimeKey="restored-session" />)

    expect(screen.getByRole('button', { name: 'current-model, Replacement' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Select model' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /High/ })).toBeInTheDocument()
  })

  it('keeps a restored official model visible before lazy OAuth status is fetched', () => {
    useSettingsStore.setState({ locale: 'en' })
    useProviderStore.setState({ hasLoadedProviders: true, providers: [], activeId: null })
    useSessionRuntimeStore.getState().setSelection('official-restored', {
      providerId: null, modelId: 'claude-opus-4-8', effortLevel: 'high',
    })
    const fetchStatus = vi.fn(async () => {})
    useHahaOAuthStore.setState({ status: null, fetchStatus })

    render(<ModelSelector runtimeKey="official-restored" />)

    expect(screen.getByRole('button', { name: 'Opus 4.8, Claude Official' })).toBeInTheDocument()
    expect(fetchStatus).not.toHaveBeenCalled()
  })

  it('keeps a long model label shrinkable in a fluid desktop toolbar', () => {
    useSettingsStore.setState({ locale: 'en', availableModels: MODELS, currentModel: MODELS[0] })
    render(<ModelSelector value="alpha" onChange={vi.fn()} fluid />)
    const button = screen.getByRole('button', { name: /alpha/i })
    expect(button).toHaveClass('min-w-0', 'flex-1')
    expect(button.querySelector('span')).toHaveClass('truncate')
  })

  it.each([true, false])('sends each provider slot with 1M=%s and preserves reasoning controls', async (enabled) => {
    useSettingsStore.setState({ locale: 'en', effortLevel: 'high' })
    useProviderStore.setState({
      activeId: 'provider-1m', hasLoadedProviders: true, isLoading: false,
      providers: [{
        id: 'provider-1m', presetId: 'custom', name: 'Provider 1M',
        apiFormat: 'anthropic', apiKey: 'fixture', baseUrl: 'http://127.0.0.1:9999',
        models: { main: 'main-model', fable: 'fable-model', haiku: 'haiku-model', sonnet: 'sonnet-model', opus: 'opus-model' },
        model1mSupport: { main: enabled, fable: enabled, haiku: enabled, sonnet: enabled, opus: enabled },
      }],
    })
    const runtimeChange = vi.fn()
    render(<ModelSelector runtimeKey="__draft__" onRuntimeSelectionChange={runtimeChange} />)
    for (const slot of ['main', 'fable', 'haiku', 'sonnet', 'opus']) {
      await clickByRole(/, Provider 1M$/)
      fireEvent.click(within(screen.getByTestId('model-selector-dropdown')).getByRole('option', { name: new RegExp(`^${slot}-model`) }))
      expect(runtimeChange).toHaveBeenLastCalledWith({
        providerId: 'provider-1m', modelId: `${slot}-model${enabled ? '[1m]' : ''}`, effortLevel: 'high',
      })
      expect(screen.getByRole('button', { name: /High/ })).toBeInTheDocument()
    }
  })

  it('finds a separately configured Fable model by provider, role and model ID', async () => {
    useSettingsStore.setState({ locale: 'en' })
    useProviderStore.setState({
      activeId: 'relay', hasLoadedProviders: true, isLoading: false,
      providers: [{
        id: 'relay', presetId: 'custom', name: 'AruHub',
        apiFormat: 'anthropic', apiKey: 'fixture', baseUrl: 'http://127.0.0.1:9999',
        models: {
          main: 'claude-opus-5-5', fable: 'claude-fable-5-1',
          haiku: 'claude-opus-5-5', sonnet: 'claude-opus-5-5', opus: 'claude-opus-5-5',
        },
      }],
    })
    const runtimeChange = vi.fn()
    render(<ModelSelector runtimeKey="__draft__" onRuntimeSelectionChange={runtimeChange} />)
    await clickByRole(/, AruHub$/)
    const dropdown = within(screen.getByTestId('model-selector-dropdown'))
    const search = dropdown.getByRole('combobox', { name: 'Search models' })
    for (const query of ['Aru', 'Fable Model', 'claude-fable-5-1']) {
      fireEvent.change(search, { target: { value: query } })
      expect(dropdown.getByRole('option', { name: /claude-fable-5-1/ })).toBeInTheDocument()
    }
    fireEvent.click(dropdown.getByRole('option', { name: /claude-fable-5-1/ }))
    expect(runtimeChange).toHaveBeenLastCalledWith(expect.objectContaining({
      providerId: 'relay', modelId: 'claude-fable-5-1',
    }))
  })

  it.each(['unknown', 'mixed', 'anthropic'] as const)(
    'allows cross-protocol selection despite retained %s session metadata', async (sessionApiFormat) => {
      const sessionId = 'protocol-rollback-session'
      // Older API responses and hydrated state can still contain the removed lock.
      const legacySession = {
        id: sessionId, title: 'Existing session', messageCount: 2,
        createdAt: '2026-09-09T00:00:00.000Z', modifiedAt: '2026-09-09T00:00:00.000Z',
        projectPath: '/fixture/project', workDir: '/fixture/project', workDirExists: true, sessionApiFormat,
      }
      const legacyChat = { ...useChatStore.getState().getSession(sessionId), sessionApiFormat }
      useSessionStore.setState({ sessions: [legacySession] })
      useChatStore.setState({ sessions: { [sessionId]: legacyChat } })
      useSettingsStore.setState({ locale: 'en' })
      useProviderStore.setState({
        activeId: 'provider-a', hasLoadedProviders: true, isLoading: false,
        providers: (['anthropic', 'openai_chat', 'openai_responses'] as const).map((apiFormat, index) => ({
          id: `provider-${['a', 'b', 'c'][index]}`, name: `Provider ${index + 1}`, apiFormat,
          presetId: 'custom', apiKey: 'fixture', baseUrl: 'http://127.0.0.1:9999',
          models: { main: `model-${index + 1}`, haiku: '', sonnet: '', opus: '' },
        })),
      })
      useSessionRuntimeStore.getState().setSelection(sessionId, { providerId: 'provider-a', modelId: 'model-1' })
      const runtimeChange = vi.fn()
      render(<ModelSelector runtimeKey={sessionId} onRuntimeSelectionChange={runtimeChange} />)

      await clickByRole('model-1, Provider 1')
      expect(screen.getByRole('option', { name: /model-2/ })).toBeEnabled()
      expect(screen.getByRole('option', { name: /model-3/ })).toBeEnabled()
      await clickByRole(/model-2/, 'option')
      expect(runtimeChange).toHaveBeenLastCalledWith(expect.objectContaining({ providerId: 'provider-b', modelId: 'model-2' }))
      await clickByRole('model-2, Provider 2')
      await clickByRole(/model-3/, 'option')
      expect(runtimeChange).toHaveBeenLastCalledWith(expect.objectContaining({ providerId: 'provider-c', modelId: 'model-3' }))
    },
  )

  function renderClaudeOfficialWithLegacyModels() {
    const legacyModels: ModelInfo[] = [
      { id: 'claude-opus-4-7', name: 'Opus 4.7', description: 'Legacy Opus', context: '1m' },
      { id: 'claude-sonnet-4-6', name: 'Sonnet 4.6', description: 'Legacy Sonnet', context: '200k' },
      { id: 'claude-haiku-4-5', name: 'Haiku 4.5', description: 'Legacy Haiku', context: '200k' },
    ]
    useHahaOAuthStore.setState({
      status: {
        loggedIn: true,
        expiresAt: null,
        scopes: [],
        subscriptionType: 'pro',
      },
      fetchStatus: async () => {},
    })
    useSettingsStore.setState({
      locale: 'en',
      availableModels: legacyModels,
      currentModel: legacyModels[0],
      activeProviderName: 'Claude Official',
    })
    useProviderStore.setState({
      providers: [],
      activeId: null,
      hasLoadedProviders: true,
      isLoading: false,
    })

    const onRuntimeChange = vi.fn()
    render(<ModelSelector runtimeKey="session-claude-legacy" onRuntimeSelectionChange={onRuntimeChange} />)
    return onRuntimeChange
  }

  it('keeps the current Claude Official catalog visible when the API returns legacy settings models', async () => {
    const onRuntimeChange = renderClaudeOfficialWithLegacyModels()

    await clickByRole(/Opus 4\.7/i)

    expect(screen.getByRole('option', { name: /Fable 5\.1/ })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /Opus 5\.5/ })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /^Opus 5 / })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /Opus 4\.8/ })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /Sonnet 5\.5/ })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /^Sonnet 5 / })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /Opus 4\.7/ })).toBeInTheDocument()
    await clickByRole(/Opus 5\.5/, 'option')
    expect(onRuntimeChange).toHaveBeenCalledWith(expect.objectContaining({
      providerId: null, modelId: 'claude-opus-5-5',
    }))
  })

  it('selects Sonnet 5.5 from the Claude Official catalog instead of the Sonnet 5 it supersedes', async () => {
    const onRuntimeChange = renderClaudeOfficialWithLegacyModels()

    await clickByRole(/Opus 4\.7/i)
    await clickByRole(/Sonnet 5\.5/, 'option')

    expect(onRuntimeChange).toHaveBeenCalledWith(expect.objectContaining({
      providerId: null, modelId: 'claude-sonnet-5-5',
    }))
    expect(onRuntimeChange).not.toHaveBeenCalledWith(expect.objectContaining({
      modelId: 'claude-sonnet-5',
    }))
  })

  it('does not query official OAuth status when mounted', () => {
    const fetchClaudeStatus = vi.fn(async () => {})
    const fetchOpenAIStatus = vi.fn(async () => {})
    useHahaOAuthStore.setState({ fetchStatus: fetchClaudeStatus })
    useHahaOpenAIOAuthStore.setState({ fetchStatus: fetchOpenAIStatus })
    useSettingsStore.setState({
      locale: 'en',
      availableModels: MODELS,
      currentModel: MODELS[0],
      activeProviderName: 'Provider A',
    })
    useProviderStore.setState({
      providers: [],
      activeId: 'provider-a',
      hasLoadedProviders: true,
      isLoading: true,
    })

    render(<ModelSelector runtimeKey="session-no-keychain-prompt" />)

    expect(fetchClaudeStatus).not.toHaveBeenCalled()
    expect(fetchOpenAIStatus).not.toHaveBeenCalled()
  })

  it('queries official OAuth status once when the runtime dropdown is opened', async () => {
    const fetchClaudeStatus = vi.fn(async () => {})
    const fetchOpenAIStatus = vi.fn(async () => {})
    useHahaOAuthStore.setState({ fetchStatus: fetchClaudeStatus })
    useHahaOpenAIOAuthStore.setState({ fetchStatus: fetchOpenAIStatus })
    useSettingsStore.setState({
      locale: 'en',
      availableModels: MODELS,
      currentModel: MODELS[0],
      activeProviderName: 'Provider A',
    })
    useProviderStore.setState({
      providers: [{
        id: 'provider-a',
        presetId: 'custom',
        name: 'Provider A',
        apiKey: '***',
        baseUrl: 'https://api.example.com',
        apiFormat: 'anthropic',
        models: {
          main: 'provider-main',
          haiku: '',
          sonnet: '',
          opus: '',
        },
      }],
      activeId: 'provider-a',
      hasLoadedProviders: true,
      isLoading: true,
    })

    render(<ModelSelector runtimeKey="session-oauth-on-open" />)

    await clickByRole(/provider-main/i)
    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' })
      await Promise.resolve()
    })
    await clickByRole(/provider-main/i)

    expect(fetchClaudeStatus).toHaveBeenCalledTimes(1)
    expect(fetchOpenAIStatus).toHaveBeenCalledTimes(1)
  })

  it('does not query official OAuth status for plain model dropdowns', async () => {
    const fetchClaudeStatus = vi.fn(async () => {})
    const fetchOpenAIStatus = vi.fn(async () => {})
    useHahaOAuthStore.setState({ fetchStatus: fetchClaudeStatus })
    useHahaOpenAIOAuthStore.setState({ fetchStatus: fetchOpenAIStatus })
    useSettingsStore.setState({
      locale: 'en',
      availableModels: MODELS,
      currentModel: MODELS[0],
    })

    render(<ModelSelector value="alpha" onChange={vi.fn()} />)

    await clickByRole(/alpha/i)

    expect(fetchClaudeStatus).not.toHaveBeenCalled()
    expect(fetchOpenAIStatus).not.toHaveBeenCalled()
  })

  it('routes an unconfigured runtime to provider settings instead of showing a fallback model', async () => {
    const fetchClaudeStatus = vi.fn(async () => {
      useHahaOAuthStore.setState({ status: { loggedIn: false } })
    })
    const fetchOpenAIStatus = vi.fn(async () => {
      useHahaOpenAIOAuthStore.setState({ status: { loggedIn: false } })
    })
    const fetchGrokStatus = vi.fn(async () => {
      useHahaGrokOAuthStore.setState({ status: { loggedIn: false } })
    })
    const fetchDeepSeekStatus = vi.fn(async () => {
      useHahaDeepSeekOAuthStore.setState({ status: { loggedIn: false } })
    })
    useHahaOAuthStore.setState({ fetchStatus: fetchClaudeStatus })
    useHahaOpenAIOAuthStore.setState({ fetchStatus: fetchOpenAIStatus })
    useHahaGrokOAuthStore.setState({ fetchStatus: fetchGrokStatus })
    useHahaDeepSeekOAuthStore.setState({ fetchStatus: fetchDeepSeekStatus })
    useSettingsStore.setState({
      locale: 'en',
      availableModels: MODELS,
      currentModel: {
        id: 'claude-opus-4-8',
        name: 'Opus 4.8',
        description: 'Fallback model',
        context: '1m',
      },
      activeProviderName: null,
    })
    useProviderStore.setState({
      providers: [],
      activeId: null,
      hasLoadedProviders: true,
      isLoading: false,
    })

    render(<ModelSelector runtimeKey="unconfigured-session" />)

    expect(screen.queryByText('Opus 4.8')).not.toBeInTheDocument()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Configure model provider' }))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(useUIStore.getState().pendingSettingsTab).toBe('providers')
    })
    expect(fetchClaudeStatus).toHaveBeenCalledTimes(1)
    expect(fetchOpenAIStatus).toHaveBeenCalledTimes(1)
    expect(fetchGrokStatus).toHaveBeenCalledTimes(1)
    expect(fetchDeepSeekStatus).toHaveBeenCalledTimes(1)
    expect(useTabStore.getState().activeTabId).toBe(SETTINGS_TAB_ID)
    expect(screen.queryByTestId('model-selector-dropdown')).not.toBeInTheDocument()
  })

  it('routes directly to provider settings when every official login is already known to be unavailable', () => {
    const fetchClaudeStatus = vi.fn(async () => {})
    const fetchOpenAIStatus = vi.fn(async () => {})
    const fetchGrokStatus = vi.fn(async () => {})
    const fetchDeepSeekStatus = vi.fn(async () => {})
    useHahaOAuthStore.setState({ status: { loggedIn: false }, fetchStatus: fetchClaudeStatus })
    useHahaOpenAIOAuthStore.setState({ status: { loggedIn: false }, fetchStatus: fetchOpenAIStatus })
    useHahaGrokOAuthStore.setState({ status: { loggedIn: false }, fetchStatus: fetchGrokStatus })
    useHahaDeepSeekOAuthStore.setState({ status: { loggedIn: false }, fetchStatus: fetchDeepSeekStatus })
    useSettingsStore.setState({
      locale: 'en',
      currentModel: {
        id: 'claude-opus-4-8',
        name: 'Opus 4.8',
        description: 'Fallback model',
        context: '1m',
      },
    })
    useProviderStore.setState({
      providers: [],
      activeId: null,
      hasLoadedProviders: true,
      isLoading: false,
    })

    render(<ModelSelector runtimeKey="known-unconfigured-session" />)
    fireEvent.click(screen.getByRole('button', { name: 'Configure model provider' }))

    expect(fetchClaudeStatus).not.toHaveBeenCalled()
    expect(fetchOpenAIStatus).not.toHaveBeenCalled()
    expect(fetchGrokStatus).not.toHaveBeenCalled()
    expect(fetchDeepSeekStatus).not.toHaveBeenCalled()
    expect(useUIStore.getState().pendingSettingsTab).toBe('providers')
    expect(useTabStore.getState().activeTabId).toBe(SETTINGS_TAB_ID)
  })

  it('opens Claude Official models when the configuration check finds a login', async () => {
    let resolveClaudeStatus!: () => void
    const fetchClaudeStatus = vi.fn(() => new Promise<void>((resolve) => {
      resolveClaudeStatus = () => {
        useHahaOAuthStore.setState({
          status: { loggedIn: true, expiresAt: null, scopes: [], subscriptionType: 'pro' },
        })
        resolve()
      }
    }))
    useHahaOAuthStore.setState({ fetchStatus: fetchClaudeStatus })
    useSettingsStore.setState({
      locale: 'en',
      availableModels: MODELS,
      currentModel: MODELS[0],
      activeProviderName: null,
    })
    useProviderStore.setState({
      providers: [],
      activeId: null,
      hasLoadedProviders: true,
      isLoading: false,
    })

    render(<ModelSelector runtimeKey="claude-login-session" />)
    expect(screen.queryByRole('button', { name: 'Configure model provider' })).not.toBeInTheDocument()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Loading...' }))
      resolveClaudeStatus()
      await Promise.resolve()
    })

    const dropdown = await screen.findByTestId('model-selector-dropdown')
    expect(within(dropdown).getByRole('option', { name: /Alpha/ })).toBeInTheDocument()
    expect(fetchClaudeStatus).toHaveBeenCalledTimes(1)
    expect(useUIStore.getState().pendingSettingsTab).toBeNull()
  })

  it('waits for saved providers before deciding that the runtime is unconfigured', async () => {
    const provider = {
      id: 'provider-late',
      presetId: 'custom',
      name: 'Late Provider',
      apiKey: '***',
      baseUrl: 'https://api.example.com',
      apiFormat: 'anthropic' as const,
      models: {
        main: 'late-main',
        haiku: '',
        sonnet: '',
        opus: '',
      },
    }
    const fetchProviders = vi.fn(async () => {
      useProviderStore.setState({
        providers: [provider],
        activeId: provider.id,
        hasLoadedProviders: true,
        isLoading: false,
      })
    })
    useHahaOAuthStore.setState({ status: { loggedIn: false } })
    useHahaOpenAIOAuthStore.setState({ status: { loggedIn: false } })
    useHahaGrokOAuthStore.setState({ status: { loggedIn: false } })
    useSettingsStore.setState({ locale: 'en', activeProviderName: null })
    useProviderStore.setState({
      providers: [],
      activeId: null,
      hasLoadedProviders: false,
      isLoading: true,
      fetchProviders,
    })

    render(<ModelSelector runtimeKey="provider-loading-session" />)
    expect(screen.queryByRole('button', { name: 'Configure model provider' })).not.toBeInTheDocument()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Loading...' }))
      await Promise.resolve()
    })

    const dropdown = await screen.findByTestId('model-selector-dropdown')
    expect(within(dropdown).getByRole('option', { name: /late-main/ })).toBeInTheDocument()
    expect(fetchProviders).toHaveBeenCalledTimes(1)
    expect(useUIStore.getState().pendingSettingsTab).toBeNull()
  })

  it('uses controlled model selection without mutating settings directly', async () => {
    const onChange = vi.fn()
    useSettingsStore.setState({
      locale: 'en',
      availableModels: MODELS,
      currentModel: MODELS[0],
    })

    render(<ModelSelector value="alpha" onChange={onChange} />)

    await clickByRole(/alpha/i)
    await clickByRole(/Beta/, 'option')

    expect(onChange).toHaveBeenCalledWith('beta')
  })

  it('uses caller-supplied models in the reusable field appearance', async () => {
    const onChange = vi.fn()
    useSettingsStore.setState({
      locale: 'en',
      availableModels: MODELS,
      currentModel: MODELS[0],
    })
    const agentModels: ModelInfo[] = [
      { id: 'inherit', name: 'Inherit from parent', description: 'Use the parent model', context: '' },
      { id: 'provider-model', name: 'Provider Model', description: 'Configured model', context: '200k' },
    ]

    render(
      <ModelSelector
        value="inherit"
        onChange={onChange}
        models={agentModels}
        ariaLabel="Model"
        appearance="field"
      />,
    )

    const trigger = screen.getByRole('button', { name: 'Model' })
    expect(trigger.parentElement).toHaveClass('h-10', 'border-[var(--color-border)]')
    fireEvent.click(trigger)
    const dropdown = screen.getByTestId('model-selector-dropdown')
    expect(within(dropdown).queryByRole('option', { name: /Alpha/ })).not.toBeInTheDocument()
    fireEvent.click(within(dropdown).getByRole('option', { name: /Provider Model/ }))

    expect(onChange).toHaveBeenCalledWith('provider-model')
  })

  it('routes uncontrolled model changes through settings actions', async () => {
    const setModel = vi.fn(async () => {})
    useSettingsStore.setState({
      locale: 'en',
      availableModels: MODELS,
      currentModel: MODELS[0],
      effortLevel: 'max',
      setModel,
    })

    render(<ModelSelector />)

    await clickByRole(/alpha/i)
    await clickByRole(/Beta/, 'option')
    expect(setModel).toHaveBeenCalledWith('beta')
  })

  it('filters models by name or description and shows a clearable empty state', async () => {
    const onChange = vi.fn()
    useSettingsStore.setState({
      locale: 'en',
      availableModels: MODELS,
      currentModel: MODELS[0],
    })

    render(<ModelSelector value="alpha" onChange={onChange} />)

    await clickByRole(/alpha/i)
    const dropdown = screen.getByTestId('model-selector-dropdown')
    const search = within(dropdown).getByRole('combobox', { name: 'Search models' })

    expect(search).toHaveFocus()
    // The header lives outside the scroll region: a sticky header inside
    // `overflow-y-auto` lets scrolled items paint through it on the desktop
    // shell, so the contract is a hard clip below the header instead.
    expect(search.closest('.overflow-y-auto')).toBeNull()
    expect(dropdown).toHaveClass('overflow-hidden')

    fireEvent.change(search, { target: { value: 'careful' } })
    expect(within(dropdown).queryByRole('option', { name: /Alpha/ })).not.toBeInTheDocument()
    expect(within(dropdown).getByRole('option', { name: /Beta/ })).toBeInTheDocument()

    fireEvent.change(search, { target: { value: 'missing' } })
    expect(within(dropdown).getByRole('status')).toHaveTextContent('No matching models')

    fireEvent.click(within(dropdown).getByRole('button', { name: 'Clear model search' }))
    expect(within(dropdown).getByRole('option', { name: /Alpha/ })).toBeInTheDocument()
    expect(within(dropdown).getByRole('option', { name: /Beta/ })).toBeInTheDocument()
  })

  it('keeps the H5 search field in the fixed sheet header with a 44px touch target', async () => {
    Object.assign(runtimeMocks, { isMobileViewport: true, isDesktopRuntime: false })
    useSettingsStore.setState({
      locale: 'en',
      availableModels: MODELS,
      currentModel: MODELS[0],
    })

    render(<ModelSelector value="alpha" onChange={vi.fn()} />)

    await clickByRole(/alpha/i)
    const sheet = screen.getByTestId('model-selector-dropdown')
    const search = within(sheet).getByRole('combobox', { name: 'Search models' })
    const scrollRegion = sheet.children[1]

    expect(search).toHaveClass('h-11')
    expect(sheet.children[0]?.contains(search)).toBe(true)
    expect(scrollRegion?.contains(search)).toBe(false)
  })

  it('selects provider-scoped runtime models and mirrors session selections', async () => {
    const setSessionRuntime = vi.fn()
    useSettingsStore.setState({
      locale: 'en',
      availableModels: MODELS,
      currentModel: MODELS[0],
      activeProviderName: 'Provider A',
      effortLevel: 'high',
    })
    useProviderStore.setState({
      providers: [{
        id: 'provider-a',
        presetId: 'custom',
        name: 'Provider A',
        apiKey: '***',
        baseUrl: 'https://api.example.com',
        apiFormat: 'anthropic',
        models: {
          main: 'provider-main',
          haiku: 'provider-fast',
          sonnet: 'provider-main',
          opus: '',
        },
      }],
      activeId: 'provider-a',
      hasLoadedProviders: true,
      isLoading: true,
    })
    useChatStore.setState({
      setSessionRuntime,
    } as Partial<ReturnType<typeof useChatStore.getState>>)

    render(<ModelSelector runtimeKey="session-1" />)

    await clickByRole(/provider-main/i)
    const dropdown = screen.getByTestId('model-selector-dropdown')
    const search = within(dropdown).getByRole('combobox', { name: 'Search models' })
    fireEvent.change(search, { target: { value: 'provider a' } })
    expect(within(dropdown).getByRole('option', { name: /provider-main/ })).toBeInTheDocument()
    expect(within(dropdown).getByRole('option', { name: /provider-fast/ })).toBeInTheDocument()

    fireEvent.change(search, {
      target: { value: 'fast' },
    })
    expect(within(dropdown).queryByRole('option', { name: /provider-main/ })).not.toBeInTheDocument()
    await act(async () => {
      fireEvent.click(within(dropdown).getByRole('option', { name: /provider-fast/ }))
      await Promise.resolve()
    })

    expect(useSessionRuntimeStore.getState().selections['session-1']).toEqual({
      providerId: 'provider-a',
      modelId: 'provider-fast',
      effortLevel: 'high',
    })
    expect(setSessionRuntime).toHaveBeenCalledWith('session-1', {
      providerId: 'provider-a',
      modelId: 'provider-fast',
      effortLevel: 'high',
    })
  })

  it('defaults blank runtime selections to the model selected in settings', async () => {
    useSettingsStore.setState({
      locale: 'en',
      availableModels: [
        { id: 'deepseek-v4-flash', name: 'deepseek-v4-flash', description: 'Main Model · Haiku Model', context: '' },
        { id: 'deepseek-v4-pro', name: 'deepseek-v4-pro', description: 'Sonnet Model · Opus Model', context: '' },
      ],
      currentModel: { id: 'deepseek-v4-pro', name: 'deepseek-v4-pro', description: 'Sonnet Model · Opus Model', context: '' },
      activeProviderName: 'Custom-DeepSeek-OpenAI',
    })
    useProviderStore.setState({
      providers: [{
        id: 'deepseek-provider',
        presetId: 'custom',
        name: 'Custom-DeepSeek-OpenAI',
        apiKey: '***',
        baseUrl: 'https://api.deepseek.com',
        apiFormat: 'openai_chat',
        models: {
          main: 'deepseek-v4-flash',
          haiku: 'deepseek-v4-flash',
          sonnet: 'deepseek-v4-pro',
          opus: 'deepseek-v4-pro',
        },
      }],
      activeId: 'deepseek-provider',
      hasLoadedProviders: true,
      isLoading: true,
    })

    render(<ModelSelector runtimeKey="blank-session" />)

    const trigger = screen.getByRole('button', { name: /deepseek-v4-pro/i })
    await act(async () => {
      fireEvent.click(trigger)
      await Promise.resolve()
    })

    const configuredOption = screen
      .getAllByRole('option', { name: /deepseek-v4-pro/i })
      .find((button) => button.textContent?.includes('Sonnet Model'))
    expect(configuredOption).toBeDefined()
    // V6C menu selection: raised glass row highlight plus the terracotta check.
    expect(configuredOption).toHaveAttribute('aria-current', 'true')
    expect(configuredOption?.className).toContain('v6c-row-highlight')
    expect(configuredOption?.querySelector('svg.lucide-check')).toHaveClass('text-[var(--color-brand)]')
  })

  it('closes the focus ring on both halves of the segmented control', () => {
    useHahaOAuthStore.setState({
      status: { loggedIn: true, expiresAt: null, scopes: [], subscriptionType: 'pro' },
      fetchStatus: async () => {},
    })
    useSettingsStore.setState({
      locale: 'en',
      availableModels: MODELS,
      currentModel: MODELS[0],
      activeProviderName: 'Provider A',
      effortLevel: 'max',
    })
    useProviderStore.setState({ hasLoadedProviders: true, isLoading: false })
    useSessionRuntimeStore.getState().setSelection('session-ring', {
      providerId: null,
      modelId: 'alpha',
      effortLevel: 'max',
    })

    const { container } = render(<ModelSelector runtimeKey="session-ring" />)
    const [modelHalf, effortHalf] = [...container.querySelectorAll('button')]

    // The ring traces `border-radius`. Each half is rounded on one side only,
    // so without this the focused half drew a box that was round down one edge
    // and square down the other.
    expect(modelHalf).toHaveClass('rounded-l-[var(--radius-control)]', 'focus-visible:rounded-[var(--radius-control)]')
    expect(effortHalf).toHaveClass('rounded-r-[var(--radius-control)]', 'focus-visible:rounded-[var(--radius-control)]')
  })

  // On the phone composer this control sits between two 44px buttons and opens
  // a bottom sheet. `compact` cannot drive the height: the desktop composer
  // also sets it, and there it narrows for the right panel, not for touch.
  it.each([
    ['browser H5', { isMobileViewport: true, isDesktopRuntime: false }, true],
    ['desktop compact composer', { isMobileViewport: false, isDesktopRuntime: false }, false],
    ['narrow Electron window', { isMobileViewport: true, isDesktopRuntime: true }, false],
  ])('stretches both halves to the 44px touch target only on %s', (_name, runtime, expected) => {
    Object.assign(runtimeMocks, runtime)
    useSettingsStore.setState({
      locale: 'en',
      availableModels: MODELS,
      currentModel: MODELS[0],
      activeProviderName: 'Provider A',
      effortLevel: 'max',
    })
    useProviderStore.setState({ hasLoadedProviders: true, isLoading: false })
    useSessionRuntimeStore.getState().setSelection('session-touch', {
      providerId: null,
      modelId: 'alpha',
      effortLevel: 'max',
    })

    const { container } = render(<ModelSelector runtimeKey="session-touch" compact />)
    const segmented = container.querySelector('[data-testid="model-selector-shell"] > div')

    expect(segmented).toHaveClass('items-stretch')
    expect(segmented?.classList.contains('min-h-11')).toBe(expected)
  })

  it('keeps every CLI effort stop scoped to the selected session', async () => {
    const setSessionRuntime = vi.fn()
    useSettingsStore.setState({
      locale: 'en',
      availableModels: MODELS,
      currentModel: MODELS[0],
      activeProviderName: 'Kimi',
      effortLevel: 'max',
    })
    useProviderStore.setState({
      providers: [{
        id: 'kimi-provider',
        presetId: 'kimi',
        name: 'Kimi',
        apiKey: '***',
        baseUrl: 'https://api.kimi.com/coding/',
        apiFormat: 'anthropic',
        models: {
          main: 'k3',
          haiku: 'k3',
          sonnet: 'k3',
          opus: 'k3',
        },
      }],
      activeId: 'kimi-provider',
      hasLoadedProviders: true,
      isLoading: true,
    })
    useSessionRuntimeStore.getState().setSelection('session-1', {
      providerId: 'kimi-provider',
      modelId: 'k3',
      effortLevel: 'max',
    })
    useSessionRuntimeStore.getState().setSelection('session-2', {
      providerId: 'kimi-provider',
      modelId: 'k3',
      effortLevel: 'max',
    })
    useChatStore.setState({
      setSessionRuntime,
    } as Partial<ReturnType<typeof useChatStore.getState>>)

    render(<ModelSelector runtimeKey="session-1" />)

    await clickByRole('Effort: Max')
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Effort' }), { key: 'ArrowLeft' })

    expect(useSessionRuntimeStore.getState().selections['session-1']).toEqual({
      providerId: 'kimi-provider',
      modelId: 'k3',
      effortLevel: 'xhigh',
    })
    expect(useSessionRuntimeStore.getState().selections['session-2']).toEqual({
      providerId: 'kimi-provider',
      modelId: 'k3',
      effortLevel: 'max',
    })
    expect(setSessionRuntime).toHaveBeenCalledWith('session-1', {
      providerId: 'kimi-provider',
      modelId: 'k3',
      effortLevel: 'xhigh',
    })
    expect(useSettingsStore.getState().effortLevel).toBe('max')
  })

  it('keeps effort selectable for unlisted Claude models from compatible providers', async () => {
    const setSessionRuntime = vi.fn()
    useSettingsStore.setState({
      locale: 'en',
      availableModels: [],
      currentModel: null,
      activeProviderName: 'XuanShu API',
      effortLevel: 'high',
    })
    useProviderStore.setState({
      providers: [{
        id: 'xuanshuapi-provider',
        presetId: 'xuanshuapi',
        name: 'XuanShu API',
        apiKey: '***',
        baseUrl: 'https://www.xuanshuapi.com',
        apiFormat: 'anthropic',
        models: {
          main: 'claude-opus-5',
          haiku: 'claude-haiku-4-5',
          sonnet: 'claude-sonnet-5',
          opus: 'claude-opus-5',
        },
      }],
      activeId: 'xuanshuapi-provider',
      hasLoadedProviders: true,
      isLoading: false,
    })
    useSessionRuntimeStore.getState().setSelection('session-claude-future', {
      providerId: 'xuanshuapi-provider',
      modelId: 'claude-opus-5',
      effortLevel: 'high',
    })
    useChatStore.setState({
      setSessionRuntime,
    } as Partial<ReturnType<typeof useChatStore.getState>>)

    render(<ModelSelector runtimeKey="session-claude-future" />)

    expect(screen.getByRole('button', { name: 'Effort: High' })).toBeInTheDocument()
    await clickByRole('Effort: High')
    expect(screen.getAllByTestId('reasoning-effort-stop')).toHaveLength(5)
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Effort' }), { key: 'ArrowRight' })

    const expectedSelection = {
      providerId: 'xuanshuapi-provider',
      modelId: 'claude-opus-5',
      effortLevel: 'xhigh',
    }
    expect(useSessionRuntimeStore.getState().selections['session-claude-future']).toEqual(
      expectedSelection,
    )
    expect(setSessionRuntime).toHaveBeenCalledWith('session-claude-future', expectedSelection)

    await clickByRole('claude-opus-5, XuanShu API')
    await clickByRole(/claude-sonnet-5/i, 'option')

    expect(screen.getByRole('button', { name: 'Effort: X-High' })).toBeInTheDocument()
    expect(useSessionRuntimeStore.getState().selections['session-claude-future']).toEqual({
      providerId: 'xuanshuapi-provider',
      modelId: 'claude-sonnet-5',
      effortLevel: 'xhigh',
    })
  })

  it('keeps effort selectable for OpenAI Responses models from compatible providers', async () => {
    useSettingsStore.setState({
      locale: 'en',
      availableModels: [],
      currentModel: null,
      activeProviderName: 'Sub2API-ChatGPT',
      effortLevel: 'high',
    })
    useProviderStore.setState({
      providers: [{
        id: 'sub2api-provider',
        presetId: 'custom',
        name: 'Sub2API-ChatGPT',
        apiKey: '***',
        baseUrl: 'https://api.example.com/v1',
        apiFormat: 'openai_responses',
        models: {
          main: 'gpt-5.6-sol',
          haiku: 'gpt-5.6-luna',
          sonnet: 'gpt-5.6-terra',
          opus: 'gpt-5.6-sol',
        },
      }],
      activeId: 'sub2api-provider',
      hasLoadedProviders: true,
      isLoading: false,
    })
    useSessionRuntimeStore.getState().setSelection('session-openai-compatible', {
      providerId: 'sub2api-provider',
      modelId: 'gpt-5.6-sol',
      effortLevel: 'high',
    })

    render(<ModelSelector runtimeKey="session-openai-compatible" />)

    expect(screen.getByRole('button', { name: 'Effort: High' })).toBeInTheDocument()
    await clickByRole('Effort: High')
    expect(screen.getAllByTestId('reasoning-effort-stop')).toHaveLength(5)
  })

  it('keeps effort editable for a GPT relay even when beta headers are disabled', async () => {
    useSettingsStore.setState({
      locale: 'en',
      availableModels: [],
      currentModel: null,
      activeProviderName: 'Direct GPT Gateway',
      effortLevel: 'high',
    })
    useProviderStore.setState({
      providers: [{
        id: 'direct-gpt-provider',
        presetId: 'custom',
        name: 'Direct GPT Gateway',
        apiKey: '***',
        baseUrl: 'https://api.example.com',
        apiFormat: 'anthropic',
        disableExperimentalBetas: true,
        models: {
          main: 'gpt-5.6-sol',
          haiku: 'gpt-5.6-sol',
          sonnet: 'gpt-5.6-sol',
          opus: 'gpt-5.6-sol',
        },
      }],
      activeId: 'direct-gpt-provider',
      hasLoadedProviders: true,
      isLoading: false,
    })
    useSessionRuntimeStore.getState().setSelection('session-direct-disabled-effort', {
      providerId: 'direct-gpt-provider',
      modelId: 'gpt-5.6-sol',
      effortLevel: 'xhigh',
    })

    render(<ModelSelector runtimeKey="session-direct-disabled-effort" />)

    expect(screen.getByRole('button', { name: 'gpt-5.6-sol, Direct GPT Gateway' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Effort: X-High' })).toBeInTheDocument()
    await clickByRole('Effort: X-High')
    expect(screen.getAllByTestId('reasoning-effort-stop')).toHaveLength(5)
  })

  it('does not offer an effort control that a non-GPT direct provider has explicitly disabled', () => {
    useSettingsStore.setState({
      locale: 'en',
      availableModels: [],
      currentModel: null,
      activeProviderName: 'Direct Claude Gateway',
      effortLevel: 'high',
    })
    useProviderStore.setState({
      providers: [{
        id: 'direct-claude-provider',
        presetId: 'custom',
        name: 'Direct Claude Gateway',
        apiKey: '***',
        baseUrl: 'https://api.example.com',
        apiFormat: 'anthropic',
        disableExperimentalBetas: true,
        models: {
          main: 'claude-opus-4-8',
          haiku: 'claude-opus-4-8',
          sonnet: 'claude-opus-4-8',
          opus: 'claude-opus-4-8',
        },
      }],
      activeId: 'direct-claude-provider',
      hasLoadedProviders: true,
      isLoading: false,
    })
    useSessionRuntimeStore.getState().setSelection('session-direct-disabled-claude-effort', {
      providerId: 'direct-claude-provider',
      modelId: 'claude-opus-4-8',
      effortLevel: 'high',
    })

    render(<ModelSelector runtimeKey="session-direct-disabled-claude-effort" />)

    expect(screen.getByRole('button', { name: 'claude-opus-4-8, Direct Claude Gateway' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Effort:/ })).not.toBeInTheDocument()
  })

  it('uses the ChatGPT Official catalog when that built-in provider is active', async () => {
    const openAIModels: ModelInfo[] = [
      {
        id: 'gpt-5.3-codex',
        name: 'GPT-5.3 Codex',
        description: 'Best for coding and agentic work',
        context: '',
        defaultReasoningEffort: 'medium',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
      },
      {
        id: 'gpt-5.5',
        name: 'GPT-5.5',
        description: 'Latest general-purpose model',
        context: '',
        defaultReasoningEffort: 'medium',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
      },
    ]
    const setSessionRuntime = vi.fn()
    useHahaOpenAIOAuthStore.setState({
      status: { loggedIn: true, expiresAt: null, email: null, accountId: null },
      fetchStatus: async () => {},
    })
    useSettingsStore.setState({
      locale: 'en',
      effortLevel: 'max',
      availableModels: openAIModels,
      currentModel: openAIModels[0],
      activeProviderName: 'ChatGPT Official',
    })
    useProviderStore.setState({
      providers: [],
      activeId: OPENAI_OFFICIAL_PROVIDER_ID,
      hasLoadedProviders: true,
      isLoading: true,
    })
    useChatStore.setState({
      setSessionRuntime,
    } as Partial<ReturnType<typeof useChatStore.getState>>)

    render(<ModelSelector runtimeKey="session-openai" />)

    await clickByRole(/GPT-5\.3 Codex/i)
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: /GPT-5\.5/ }))
      await Promise.resolve()
    })

    expect(useSessionRuntimeStore.getState().selections['session-openai']).toEqual({
      providerId: OPENAI_OFFICIAL_PROVIDER_ID,
      modelId: 'gpt-5.5',
      effortLevel: 'medium',
    })
    expect(setSessionRuntime).toHaveBeenCalledWith('session-openai', {
      providerId: OPENAI_OFFICIAL_PROVIDER_ID,
      modelId: 'gpt-5.5',
      effortLevel: 'medium',
    })
  })

  it('uses each ChatGPT model reasoning catalog and resets unsupported effort to its default', async () => {
    const openAIModels: ModelInfo[] = [
      {
        id: 'gpt-5.6-sol',
        name: 'GPT-5.6-Sol',
        description: 'Frontier model',
        context: '353400',
        defaultReasoningEffort: 'low',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
      {
        id: 'gpt-5.5',
        name: 'GPT-5.5',
        description: 'General model',
        context: '258400',
        defaultReasoningEffort: 'medium',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
      },
    ]
    useHahaOpenAIOAuthStore.setState({
      status: { loggedIn: true, expiresAt: null, email: null, accountId: null },
      fetchStatus: async () => {},
    })
    useSettingsStore.setState({
      locale: 'en',
      availableModels: openAIModels,
      currentModel: openAIModels[0],
      activeProviderName: 'ChatGPT Official',
      effortLevel: 'max',
    })
    useProviderStore.setState({
      providers: [],
      activeId: OPENAI_OFFICIAL_PROVIDER_ID,
      hasLoadedProviders: true,
      isLoading: true,
    })
    useSessionRuntimeStore.getState().setSelection('session-openai-effort', {
      providerId: OPENAI_OFFICIAL_PROVIDER_ID,
      modelId: 'gpt-5.6-sol',
      effortLevel: 'max',
    })

    render(<ModelSelector runtimeKey="session-openai-effort" />)

    expect(screen.getByRole('button', { name: 'GPT-5.6-Sol, ChatGPT Official' })).toHaveAttribute(
      'title',
      'ChatGPT Official · GPT-5.6-Sol',
    )
    expect(screen.queryByTestId('model-provider-badge')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Effort: Max' })).toBeInTheDocument()
    await clickByRole('Effort: Max')
    expect(screen.getByRole('slider', { name: 'Effort' })).toHaveAttribute('aria-valuemax', '4')
    expect(screen.getAllByTestId('reasoning-effort-stop')).toHaveLength(5)
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Effort' }), { key: 'Escape' })

    await clickByRole(/GPT-5\.6-Sol/i)
    await clickByRole(/GPT-5\.5/, 'option')

    expect(useSessionRuntimeStore.getState().selections['session-openai-effort']).toEqual({
      providerId: OPENAI_OFFICIAL_PROVIDER_ID,
      modelId: 'gpt-5.5',
      effortLevel: 'medium',
    })

    expect(screen.getByRole('button', { name: 'Effort: Medium' })).toBeInTheDocument()
    await clickByRole('Effort: Medium')
    expect(screen.getByRole('slider', { name: 'Effort' })).toHaveAttribute('aria-valuemax', '3')
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Effort' }), { key: 'End' })
    expect(screen.getByRole('slider', { name: 'Effort' })).toHaveAttribute('aria-valuetext', 'X-High')

    expect(useSessionRuntimeStore.getState().selections['session-openai-effort']).toEqual({
      providerId: OPENAI_OFFICIAL_PROVIDER_ID,
      modelId: 'gpt-5.5',
      effortLevel: 'xhigh',
    })
  })

  it('toggles Fast only for ChatGPT Official OAuth and keeps it across effort and model changes', async () => {
    const setSessionRuntime = vi.fn()
    useHahaOpenAIOAuthStore.setState({
      status: { loggedIn: true, expiresAt: null, email: null, accountId: null },
      fetchStatus: async () => {},
    })
    useSettingsStore.setState({ locale: 'zh', effortLevel: 'high' })
    useProviderStore.setState({ providers: [], activeId: OPENAI_OFFICIAL_PROVIDER_ID, hasLoadedProviders: true })
    useChatStore.setState({ setSessionRuntime } as Partial<ReturnType<typeof useChatStore.getState>>)
    useSessionRuntimeStore.getState().setSelection('fast-session', {
      providerId: OPENAI_OFFICIAL_PROVIDER_ID, modelId: 'gpt-6-sol', effortLevel: 'high',
    })

    const onSelectComplete = vi.fn()
    render(<ModelSelector runtimeKey="fast-session" onSelectComplete={onSelectComplete} />)
    await clickByRole('推理强度: 高')
    const fast = screen.getByRole('switch', { name: 'Fast 模式' })
    expect(fast).not.toBeChecked()
    expect(screen.getByText(/1.5/)).toBeInTheDocument()
    fireEvent.click(fast)
    expect(fast).toBeChecked()
    expect(onSelectComplete).not.toHaveBeenCalled()
    expect(setSessionRuntime).toHaveBeenLastCalledWith('fast-session', {
      providerId: OPENAI_OFFICIAL_PROVIDER_ID, modelId: 'gpt-6-sol', effortLevel: 'high', openAIFastMode: true,
    })
    fireEvent.keyDown(screen.getByRole('slider', { name: '推理强度' }), { key: 'ArrowLeft' })
    expect(useSessionRuntimeStore.getState().selections['fast-session']).toMatchObject({ effortLevel: 'medium', openAIFastMode: true })
    expect(onSelectComplete).not.toHaveBeenCalled()
    await clickByRole(/GPT-6-Sol/i)
    await clickByRole(/GPT-6-Luna/i, 'option')
    expect(useSessionRuntimeStore.getState().selections['fast-session']).toMatchObject({ modelId: 'gpt-6-luna', openAIFastMode: true })
    await waitFor(() => expect(onSelectComplete).toHaveBeenCalledTimes(1))
    await clickByRole('推理强度: 中 · Fast 模式')
    fireEvent.click(screen.getByRole('switch', { name: 'Fast 模式' }))
    expect(useSessionRuntimeStore.getState().selections['fast-session']).toMatchObject({ openAIFastMode: false })
    expect(setSessionRuntime).toHaveBeenLastCalledWith('fast-session', expect.objectContaining({ openAIFastMode: false }))
    expect(onSelectComplete).toHaveBeenCalledTimes(1)
  })

  it('offers Claude Fast mode (not OAuth openAIFastMode) for Claude Official and never offers Fast for non-Claude API-key providers', async () => {
    const setFastMode = vi.fn().mockResolvedValue(undefined)
    useSettingsStore.setState({ locale: 'en', effortLevel: 'high', fastMode: false, setFastMode })
    useProviderStore.setState({
      providers: [{
        id: 'kimi', presetId: 'kimi', name: 'Kimi', apiFormat: 'anthropic',
        apiKey: 'fixture', baseUrl: 'http://127.0.0.1:1',
        models: { main: 'kimi-k2.5', haiku: '', sonnet: '', opus: '' },
      }],
      activeId: null,
      hasLoadedProviders: true,
    })
    useSessionRuntimeStore.getState().setSelection('claude-session', {
      providerId: null, modelId: 'claude-opus-4-8', effortLevel: 'high',
    })
    const { rerender } = render(<ModelSelector runtimeKey="claude-session" />)
    const fastToggle = screen.getByTestId('claude-fast-mode-toggle')
    expect(fastToggle).toHaveClass('hover:bg-[var(--color-surface-hover)]', 'rounded-[var(--radius-sm)]')
    expect(fastToggle).not.toHaveClass('hover:bg-[var(--color-surface-container)]')

    Object.assign(runtimeMocks, { isMobileViewport: true, isDesktopRuntime: false })
    rerender(<ModelSelector runtimeKey="claude-session" />)
    expect(screen.getByTestId('claude-fast-mode-toggle')).toHaveClass('rounded-[var(--radius-control)]')
    Object.assign(runtimeMocks, { isMobileViewport: false, isDesktopRuntime: false })
    rerender(<ModelSelector runtimeKey="claude-session" />)

    await clickByRole('Effort: High')
    const claudeFastSwitch = screen.getByRole('switch', { name: 'Fast mode' })
    expect(claudeFastSwitch).not.toBeDisabled()
    fireEvent.click(claudeFastSwitch)
    expect(setFastMode).toHaveBeenCalledWith(true)
    expect(useSessionRuntimeStore.getState().selections['claude-session']?.openAIFastMode).toBeUndefined()

    useSessionRuntimeStore.getState().setSelection('kimi-session', {
      providerId: 'kimi', modelId: 'kimi-k2.5', effortLevel: 'high',
    })
    rerender(<ModelSelector runtimeKey="kimi-session" />)
    await clickByRole('Effort: High')
    expect(screen.queryByRole('switch', { name: 'Fast mode' })).not.toBeInTheDocument()
  })

  it('keeps xhigh but drops OAuth Fast when switching from GPT-5.6-Sol to Kimi', async () => {
    const solModel: ModelInfo = {
      id: 'gpt-5.6-sol',
      name: 'GPT-5.6-Sol',
      description: 'Frontier model',
      context: '353400',
      defaultReasoningEffort: 'low',
      supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    }
    const setSessionRuntime = vi.fn()
    useHahaOpenAIOAuthStore.setState({
      status: { loggedIn: true, expiresAt: null, email: null, accountId: null },
      fetchStatus: async () => {},
    })
    useSettingsStore.setState({
      locale: 'en',
      availableModels: [solModel],
      currentModel: solModel,
      activeProviderName: 'ChatGPT Official',
      effortLevel: 'max',
    })
    useProviderStore.setState({
      providers: [{
        id: 'kimi-provider',
        presetId: 'kimi',
        name: 'Kimi',
        apiKey: '***',
        baseUrl: 'https://api.kimi.com/coding/',
        apiFormat: 'anthropic',
        models: {
          main: 'k3',
          haiku: 'k3',
          sonnet: 'k3',
          opus: 'k3',
        },
      }],
      activeId: OPENAI_OFFICIAL_PROVIDER_ID,
      hasLoadedProviders: true,
      isLoading: true,
    })
    useSessionRuntimeStore.getState().setSelection('session-kimi-switch', {
      providerId: OPENAI_OFFICIAL_PROVIDER_ID,
      modelId: 'gpt-5.6-sol',
      effortLevel: 'xhigh',
      openAIFastMode: true,
    })
    useChatStore.setState({
      setSessionRuntime,
    } as Partial<ReturnType<typeof useChatStore.getState>>)

    render(<ModelSelector runtimeKey="session-kimi-switch" />)

    await clickByRole(/GPT-5\.6-Sol/i)
    await clickByRole(/^k3/i, 'option')

    const expectedSelection = {
      providerId: 'kimi-provider',
      modelId: 'k3',
      effortLevel: 'xhigh',
    }
    expect(useSessionRuntimeStore.getState().selections['session-kimi-switch']).toEqual(
      expectedSelection,
    )
    expect(setSessionRuntime).toHaveBeenCalledWith('session-kimi-switch', expectedSelection)
    expect(screen.getByRole('button', { name: 'Effort: X-High' })).toBeInTheDocument()
  })

  it('shows only low, high, and max for the GLM 5.3 standard API profile', async () => {
    useSettingsStore.setState({
      locale: 'en',
      effortLevel: 'medium',
    })
    useProviderStore.setState({
      providers: [{
        id: 'zhipu-provider',
        presetId: 'zhipuglm',
        name: 'Zhipu GLM',
        apiKey: '***',
        baseUrl: 'https://open.bigmodel.cn/api/anthropic',
        apiFormat: 'anthropic',
        models: {
          main: 'glm-5.3-flash[1m]',
          haiku: 'glm-5.3-flash[1m]',
          sonnet: 'glm-5.3[1m]',
          opus: 'glm-5.3[1m]',
        },
      }],
      activeId: 'zhipu-provider',
      hasLoadedProviders: true,
      isLoading: false,
    })
    useSessionRuntimeStore.getState().setSelection('session-zhipu-5-3', {
      providerId: 'zhipu-provider',
      modelId: 'glm-5.3-flash[1m]',
      effortLevel: 'medium',
    })

    render(<ModelSelector runtimeKey="session-zhipu-5-3" />)

    expect(screen.getByRole('button', { name: 'Effort: Max' })).toBeInTheDocument()
    await clickByRole('Effort: Max')
    expect(screen.getByRole('slider', { name: 'Effort' })).toHaveAttribute('aria-valuemax', '2')
    expect(screen.getAllByTestId('reasoning-effort-stop')).toHaveLength(3)
  })

  it('selects Grok Official models for a logged-in runtime', async () => {
    const grokModels: ModelInfo[] = [{
      id: 'grok-4.5',
      name: 'Grok 4.5',
      description: 'Grok frontier text model',
      context: '',
      supportedReasoningEfforts: [],
    }]
    useHahaGrokOAuthStore.setState({
      status: { loggedIn: true, expiresAt: null, email: 'grok@example.com' },
      fetchStatus: async () => {},
    })
    useSettingsStore.setState({
      locale: 'en',
      availableModels: grokModels,
      currentModel: grokModels[0],
      activeProviderName: 'Grok Official',
    })
    useProviderStore.setState({
      providers: [],
      activeId: 'grok-official',
      hasLoadedProviders: true,
      isLoading: false,
    })

    render(<ModelSelector runtimeKey="session-grok" />)
    await clickByRole(/Grok 4\.5/i)
    await clickByRole(/Grok 4\.5/i, 'option')

    expect(useSessionRuntimeStore.getState().selections['session-grok']).toMatchObject({
      providerId: 'grok-official',
      modelId: 'grok-4.5',
    })
    expect(screen.queryByRole('button', { name: /Effort:/i })).not.toBeInTheDocument()
  })

  describe('DeepSeek Account', () => {
    const savedProvider = {
      id: 'provider-a',
      presetId: 'custom',
      name: 'Provider A',
      apiKey: '***',
      baseUrl: 'https://api.example.com',
      apiFormat: 'anthropic' as const,
      models: { main: 'provider-main', haiku: '', sonnet: '', opus: '' },
    }

    function useSavedProviderActive() {
      useSettingsStore.setState({
        locale: 'en',
        availableModels: MODELS,
        currentModel: MODELS[0],
        activeProviderName: 'Provider A',
      })
      useProviderStore.setState({
        providers: [savedProvider],
        activeId: 'provider-a',
        hasLoadedProviders: true,
        isLoading: false,
      })
      useHahaOAuthStore.setState({ status: { loggedIn: false }, fetchStatus: async () => {} })
      useHahaOpenAIOAuthStore.setState({ status: { loggedIn: false }, fetchStatus: async () => {} })
      useHahaGrokOAuthStore.setState({ status: { loggedIn: false }, fetchStatus: async () => {} })
    }

    it('does not offer DeepSeek Account models while signed out', async () => {
      useSavedProviderActive()
      useHahaDeepSeekOAuthStore.setState({ status: { loggedIn: false }, fetchStatus: async () => {} })

      render(<ModelSelector runtimeKey="session-ds-out" />)
      await clickByRole(/provider-main/i)

      const dropdown = screen.getByTestId('model-selector-dropdown')
      expect(dropdown.textContent).toContain('Provider A')
      expect(dropdown.textContent).not.toContain('DeepSeek Account')
      expect(dropdown.textContent).not.toContain('deepseek-v4')
    })

    it('lists the account models once signed in and selects one for the session', async () => {
      useSavedProviderActive()
      useHahaDeepSeekOAuthStore.setState({
        status: { loggedIn: true, name: 'Ada', contact: 'a***@example.com' },
        fetchStatus: async () => {},
      })

      render(<ModelSelector runtimeKey="session-ds-in" />)
      await clickByRole(/provider-main/i)

      const dropdown = screen.getByTestId('model-selector-dropdown')
      expect(dropdown.textContent).toContain('DeepSeek Account')
      // The `[1m]` alias row stands for the listed Flash model instead of
      // repeating it; Pro remains available as an explicit alternative.
      expect(dropdown.textContent).not.toContain('deepseek-v4-flash')
      expect(within(dropdown).getAllByRole('option', { name: /DeepSeek-V4\.1-Flash/ })).toHaveLength(1)
      expect(within(dropdown).getAllByRole('option', { name: /DeepSeek-V4-Pro/ })).toHaveLength(1)
      await act(async () => {
        fireEvent.click(within(dropdown).getByRole('option', { name: /DeepSeek-V4\.1-Flash/ }))
        await Promise.resolve()
      })

      expect(useSessionRuntimeStore.getState().selections['session-ds-in']).toMatchObject({
        providerId: 'deepseek-account',
        modelId: 'deepseek-flash[1m]',
      })
    })

    it('builds the account alias rows from the mapping saved in Settings', async () => {
      useSavedProviderActive()
      useProviderStore.setState({
        deepSeekAccountModels: {
          main: 'deepseek-flash',
          haiku: 'deepseek-flash',
          sonnet: 'deepseek-v4-pro',
          opus: 'deepseek-v4-pro',
        },
      })
      useHahaDeepSeekOAuthStore.setState({
        status: { loggedIn: true, name: null, contact: null },
        fetchStatus: async () => {},
      })

      render(<ModelSelector runtimeKey="session-ds-saved" />)
      await clickByRole(/provider-main/i)

      const dropdown = screen.getByTestId('model-selector-dropdown')
      const flash = within(dropdown).getByRole('option', { name: /DeepSeek-V4\.1-Flash/ })
      expect(flash.textContent).toContain('Main Model · Haiku Model')
      const pro = within(dropdown).getByRole('option', { name: /DeepSeek-V4-Pro/ })
      expect(pro.textContent).toContain('Sonnet Model · Opus Model')
      // The default mapping's `[1m]` alias is not what the user saved.
      expect(dropdown.textContent).not.toContain('deepseek-v4-pro[1m]')
      await act(async () => {
        fireEvent.click(pro)
        await Promise.resolve()
      })
      expect(useSessionRuntimeStore.getState().selections['session-ds-saved']).toMatchObject({
        providerId: 'deepseek-account',
        modelId: 'deepseek-v4-pro',
      })
    })

    it('offers the models of the live account listing while the account is the default provider', async () => {
      useHahaOAuthStore.setState({ status: { loggedIn: false }, fetchStatus: async () => {} })
      useHahaOpenAIOAuthStore.setState({ status: { loggedIn: false }, fetchStatus: async () => {} })
      useHahaGrokOAuthStore.setState({ status: { loggedIn: false }, fetchStatus: async () => {} })
      useHahaDeepSeekOAuthStore.setState({ status: { loggedIn: true, name: null, contact: null }, fetchStatus: async () => {} })
      const listed = [
        { id: 'deepseek-v4-pro[1m]', name: 'DeepSeek-V4-Pro', description: 'Main model', context: '1048576' },
        { id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', description: 'Haiku model', context: '1048576' },
        { id: 'deepseek-v5-preview', name: 'DeepSeek-V5-Preview', description: '', context: '' },
      ]
      useSettingsStore.setState({
        locale: 'en',
        availableModels: listed,
        currentModel: listed[0],
        activeProviderName: 'DeepSeek Account',
      })
      useProviderStore.setState({
        providers: [],
        activeId: 'deepseek-account',
        hasLoadedProviders: true,
        isLoading: false,
      })

      render(<ModelSelector runtimeKey="session-ds-live" />)
      await clickByRole(/DeepSeek-V4-Pro/i)

      const dropdown = screen.getByTestId('model-selector-dropdown')
      await act(async () => {
        fireEvent.click(within(dropdown).getByRole('option', { name: /DeepSeek-V5-Preview/ }))
        await Promise.resolve()
      })
      expect(useSessionRuntimeStore.getState().selections['session-ds-live']).toMatchObject({
        providerId: 'deepseek-account',
        modelId: 'deepseek-v5-preview',
      })
    })

    it.each([
      ['deepseek-v4-pro[1m]', 'DeepSeek-V4-Pro'],
      ['deepseek-flash', 'DeepSeek-V4.1-Flash'],
    ])('keeps restored DeepSeek selection %s and its catalog display name', (modelId, modelName) => {
      useSavedProviderActive()
      useHahaDeepSeekOAuthStore.setState({ status: null, fetchStatus: async () => {} })
      useSessionRuntimeStore.getState().setSelection('session-ds-restored', {
        providerId: 'deepseek-account',
        modelId,
      })

      render(<ModelSelector runtimeKey="session-ds-restored" />)

      expect(screen.getByRole('button', { name: `${modelName}, DeepSeek Account` })).toBeInTheDocument()
      expect(useSessionRuntimeStore.getState().selections['session-ds-restored']).toMatchObject({
        providerId: 'deepseek-account',
        modelId,
      })
    })

    it('fetches the DeepSeek sign-in status when the selector opens', async () => {
      useSavedProviderActive()
      const fetchStatus = vi.fn(async () => {})
      useHahaDeepSeekOAuthStore.setState({ status: null, fetchStatus })

      render(<ModelSelector runtimeKey="session-ds-lazy" />)
      expect(fetchStatus).not.toHaveBeenCalled()
      await clickByRole(/provider-main/i)

      expect(fetchStatus).toHaveBeenCalledTimes(1)
    })

    it('opens the selector instead of routing to settings when DeepSeek is the only login', async () => {
      useSettingsStore.setState({ locale: 'en', currentModel: undefined, activeProviderName: null })
      useProviderStore.setState({ providers: [], activeId: null, hasLoadedProviders: true, isLoading: false })
      useHahaOAuthStore.setState({ status: { loggedIn: false }, fetchStatus: async () => {} })
      useHahaOpenAIOAuthStore.setState({ status: { loggedIn: false }, fetchStatus: async () => {} })
      useHahaGrokOAuthStore.setState({ status: { loggedIn: false }, fetchStatus: async () => {} })
      useHahaDeepSeekOAuthStore.setState({
        status: { loggedIn: true, name: null, contact: null },
        fetchStatus: async () => {},
      })

      render(<ModelSelector runtimeKey="session-ds-only" />)
      await act(async () => {
        fireEvent.click(screen.getByRole('button'))
        await Promise.resolve()
      })

      expect(useUIStore.getState().pendingSettingsTab).not.toBe('providers')
      expect(screen.getByTestId('model-selector-dropdown').textContent).toContain('DeepSeek Account')
    })

    it('opens the selector after the status fetch finds a DeepSeek login nobody had checked yet', async () => {
      useSettingsStore.setState({ locale: 'en', currentModel: undefined, activeProviderName: null })
      useProviderStore.setState({ providers: [], activeId: null, hasLoadedProviders: true, isLoading: false })
      useHahaOAuthStore.setState({ status: null, fetchStatus: async () => {
        useHahaOAuthStore.setState({ status: { loggedIn: false } })
      } })
      useHahaOpenAIOAuthStore.setState({ status: null, fetchStatus: async () => {
        useHahaOpenAIOAuthStore.setState({ status: { loggedIn: false } })
      } })
      useHahaGrokOAuthStore.setState({ status: null, fetchStatus: async () => {
        useHahaGrokOAuthStore.setState({ status: { loggedIn: false } })
      } })
      useHahaDeepSeekOAuthStore.setState({ status: null, fetchStatus: async () => {
        useHahaDeepSeekOAuthStore.setState({ status: { loggedIn: true, name: null, contact: null } })
      } })

      render(<ModelSelector runtimeKey="session-ds-late" />)
      await act(async () => {
        fireEvent.click(screen.getByRole('button'))
        await Promise.resolve()
      })

      await waitFor(() => {
        expect(screen.getByTestId('model-selector-dropdown').textContent).toContain('DeepSeek Account')
      })
      expect(useUIStore.getState().pendingSettingsTab).not.toBe('providers')
    })
  })

  it('replaces a stale Grok runtime model with the current official default', async () => {
    const grokModels: ModelInfo[] = [{
      id: 'grok-4.7',
      name: 'Grok 4.7',
      description: "SpaceXAI's latest frontier model",
      context: '500000',
      defaultReasoningEffort: 'high',
      supportedReasoningEfforts: ['xhigh', 'high', 'medium', 'low'],
    }]
    useHahaGrokOAuthStore.setState({
      status: { loggedIn: true, expiresAt: null, email: 'grok@example.com' },
      fetchStatus: async () => {},
    })
    useSettingsStore.setState({
      locale: 'en',
      availableModels: grokModels,
      currentModel: grokModels[0],
      activeProviderName: 'Grok Official',
      effortLevel: 'max',
    })
    useProviderStore.setState({
      providers: [],
      activeId: 'grok-official',
      hasLoadedProviders: true,
      isLoading: false,
    })
    useSessionRuntimeStore.getState().setSelection('session-stale-grok', {
      providerId: 'grok-official',
      modelId: 'grok-build',
      effortLevel: 'max',
    })
    render(<ModelSelector runtimeKey="session-stale-grok" />)

    expect(screen.queryByText('grok-build')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Grok 4.7, Grok Official' })).toBeInTheDocument()
    await waitFor(() => {
      expect(useSessionRuntimeStore.getState().selections['session-stale-grok']).toEqual({
        providerId: 'grok-official',
        modelId: 'grok-4.7',
        effortLevel: 'high',
      })
    })
  })

  it('keeps temporary side chat model choices within its inherited provider', async () => {
    useProviderStore.setState({ providers: ['a', 'b'].map(id => ({ id, presetId: 'custom', name: `Provider ${id}`, apiKey: 'fixture', baseUrl: 'https://fixture.invalid', apiFormat: 'anthropic' as const, models: { main: `model-${id}`, sonnet: `alternate-${id}`, haiku: '', opus: '' } })), activeId: 'a', hasLoadedProviders: true })
    useSessionRuntimeStore.getState().setSelection('side-model', { providerId: 'a', modelId: 'model-a', effortLevel: 'high' })
    render(<ModelSelector runtimeKey="side-model" lockedProviderId="a" />)
    await clickByRole(/model-a/i)
    const dropdown = screen.getByTestId('model-selector-dropdown')
    expect(dropdown.textContent).toContain('alternate-a')
    expect(dropdown.textContent).not.toContain('Provider b')
    expect(dropdown.textContent).not.toContain('Claude Official')
    await clickByRole(/alternate-a/i, 'option')
    expect(useSessionRuntimeStore.getState().selections['side-model']?.effortLevel).toBe('high')
    const effort = screen.queryByRole('button', { name: /effort:/i })
    if (effort) expect(effort).toBeDisabled()
  })

  it('hides official provider sections when OAuth is not logged in', async () => {
    useHahaOAuthStore.setState({ status: { loggedIn: false }, fetchStatus: async () => {} })
    useHahaOpenAIOAuthStore.setState({ status: { loggedIn: false }, fetchStatus: async () => {} })
    useHahaGrokOAuthStore.setState({ status: { loggedIn: false }, fetchStatus: async () => {} })
    useSettingsStore.setState({
      locale: 'en',
      availableModels: MODELS,
      currentModel: MODELS[0],
      activeProviderName: 'Provider A',
    })
    useProviderStore.setState({
      providers: [{
        id: 'provider-a',
        presetId: 'custom',
        name: 'Provider A',
        apiKey: '***',
        baseUrl: 'https://api.example.com',
        apiFormat: 'anthropic',
        models: {
          main: 'provider-main',
          haiku: '',
          sonnet: '',
          opus: '',
        },
      }],
      activeId: 'provider-a',
      hasLoadedProviders: true,
      isLoading: true,
    })

    render(<ModelSelector runtimeKey="session-hide" />)

    await clickByRole(/provider-main/i)

    const dropdown = screen.getByTestId('model-selector-dropdown')
    expect(dropdown.textContent).not.toContain('Claude Official')
    expect(dropdown.textContent).not.toContain('ChatGPT Official')
    expect(dropdown.textContent).toContain('Provider A')
  })

  it('portals the dropdown outside clipping containers and positions it below the trigger', async () => {
    useSettingsStore.setState({
      locale: 'en',
      availableModels: MODELS,
      currentModel: MODELS[0],
    })

    const { container } = render(
      <div data-testid="scroll-container" className="overflow-hidden">
        <ModelSelector value="alpha" onChange={vi.fn()} />
      </div>,
    )

    const trigger = screen.getByRole('button', { name: /alpha/i })
    Object.defineProperty(trigger.parentElement, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        top: 120,
        right: 520,
        bottom: 150,
        left: 240,
        width: 280,
        height: 30,
        x: 240,
        y: 120,
        toJSON: () => {},
      }),
    })

    await act(async () => {
      fireEvent.click(trigger)
      await Promise.resolve()
    })

    const dropdown = screen.getByTestId('model-selector-dropdown')
    expect(container.contains(dropdown)).toBe(false)
    expect(document.body.contains(dropdown)).toBe(true)
    expect(dropdown.className).toContain('fixed')
    expect(dropdown.style.top).toBe('158px')
    expect(dropdown.style.left).toBe('160px')
    expect(dropdown.style.width).toBe('360px')
  })
})

describe('delegation catalog', () => {
  it('uses server provider identity without reconciling it against stale global providers', async () => {
    useSettingsStore.setState({ locale: 'en' })
    const fetchProviders = vi.fn()
    useProviderStore.setState({ hasLoadedProviders: true, providers: [], fetchProviders })
    const onRuntimeSelectionChange = vi.fn()
    render(<ModelSelector ariaLabel="Delegated model" runtimeSelection={{ providerId: 'server-one', modelId: 'same' }} onRuntimeSelectionChange={onRuntimeSelectionChange} runtimeChoices={[
      { providerId: 'server-one', providerName: 'Channel one', isDefault: false, models: [{ id: 'same', name: 'Same', description: '', context: '', supportedReasoningEfforts: [] }] },
      { providerId: 'server-two', providerName: 'Channel two', isDefault: false, models: [{ id: 'same', name: 'Same', description: '', context: '', supportedReasoningEfforts: [] }] },
    ]} />)
    expect(screen.getByRole('button', { name: 'Delegated model' })).toHaveTextContent('Channel one')
    await clickByRole('Delegated model')
    const matches = screen.getAllByRole('option', { name: 'Same' })
    fireEvent.click(matches[1]!)
    expect(onRuntimeSelectionChange).toHaveBeenCalledWith(expect.objectContaining({ providerId: 'server-two', modelId: 'same' }))
    expect(fetchProviders).not.toHaveBeenCalled()
  })
})

describe('controlled runtime pickers outside the composer', () => {
  const zhipu = {
    id: 'zhipu', presetId: 'zhipuglm', name: 'Zhipu', apiFormat: 'anthropic' as const,
    apiKey: 'fixture', baseUrl: 'http://127.0.0.1:1',
    models: { main: 'glm-5.3', haiku: 'glm-5.3', sonnet: 'glm-5.3', opus: 'glm-5.3' },
  }

  it('edits a member effort in place, limited to what its provider model accepts', async () => {
    useSettingsStore.setState({ locale: 'en', effortLevel: 'high' })
    useProviderStore.setState({ hasLoadedProviders: true, providers: [zhipu], activeId: null })
    const onRuntimeSelectionChange = vi.fn()
    render(<ModelSelector appearance="field" effortEditable ariaLabel="Member model" runtimeSelection={{ providerId: 'zhipu', modelId: 'glm-5.3', effortLevel: 'high' }} onRuntimeSelectionChange={onRuntimeSelectionChange} />)

    // A field shows its provider even while the effort pill is present.
    expect(screen.getByRole('button', { name: 'Member model' })).toHaveTextContent('Zhipu')
    await clickByRole(/^Effort: High/)
    const stops = within(screen.getByTestId('reasoning-effort-popover')).getAllByTestId('reasoning-effort-stop')
    expect(stops.map(stop => stop.getAttribute('title'))).toEqual(['Low', 'High', 'Max'])
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Effort' }), { key: 'ArrowRight' })

    expect(onRuntimeSelectionChange).toHaveBeenCalledWith({ providerId: 'zhipu', modelId: 'glm-5.3', effortLevel: 'max' })
    // Controlled pickers own no session: nothing is written to the session store.
    expect(useSessionRuntimeStore.getState().selections).toEqual({})
  })

  it('says Default for a member without an effort instead of borrowing the composer level', async () => {
    // A member launched without an effort runs on its model's default, so the
    // global composer default ("Low" here) must not be shown as its effort.
    useSettingsStore.setState({ locale: 'en', effortLevel: 'low' })
    useProviderStore.setState({ hasLoadedProviders: true, providers: [zhipu], activeId: null })
    const onRuntimeSelectionChange = vi.fn()
    render(<ModelSelector appearance="field" effortEditable ariaLabel="Member model" runtimeSelection={{ providerId: 'zhipu', modelId: 'glm-5.3' }} onRuntimeSelectionChange={onRuntimeSelectionChange} />)

    await clickByRole('Effort: Default')
    const stops = within(screen.getByTestId('reasoning-effort-popover')).getAllByTestId('reasoning-effort-stop')
    expect(stops.filter(stop => stop.hasAttribute('data-selected'))).toHaveLength(0)
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Effort' }), { key: 'End' })
    expect(onRuntimeSelectionChange).toHaveBeenCalledWith({ providerId: 'zhipu', modelId: 'glm-5.3', effortLevel: 'max' })
  })

  it('hands an effort change alone to onEffortChange when the picker stands in for several runtimes', async () => {
    useSettingsStore.setState({ locale: 'en', effortLevel: 'high' })
    useProviderStore.setState({ hasLoadedProviders: true, providers: [zhipu], activeId: null })
    const onRuntimeSelectionChange = vi.fn()
    const onEffortChange = vi.fn()
    render(<ModelSelector appearance="field" effortEditable ariaLabel="Batch model" runtimeSelection={{ providerId: 'zhipu', modelId: 'glm-5.3', effortLevel: 'high' }} onRuntimeSelectionChange={onRuntimeSelectionChange} onEffortChange={onEffortChange} />)

    await clickByRole(/^Effort: High/)
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Effort' }), { key: 'ArrowLeft' })

    expect(onEffortChange).toHaveBeenCalledWith('low')
    expect(onRuntimeSelectionChange).not.toHaveBeenCalled()
  })

  it('keeps leading non-provider choices intact and lists only saved API providers', async () => {
    useSettingsStore.setState({ locale: 'en' })
    useProviderStore.setState({ hasLoadedProviders: true, providers: [zhipu], activeId: 'zhipu' })
    useHahaOAuthStore.setState({ status: { loggedIn: true } as never })
    const onRuntimeSelectionChange = vi.fn()
    render(<ModelSelector
      appearance="field"
      ariaLabel="Agent model"
      savedProvidersOnly
      leadingChoices={[{ providerId: '__session__', providerName: 'Session provider', isDefault: false, models: [
        { id: 'inherit', name: 'Inherit from parent', description: '', context: '' },
        { id: 'opus', name: 'opus', description: '', context: '' },
      ] }]}
      runtimeSelection={{ providerId: '__session__', modelId: 'inherit' }}
      onRuntimeSelectionChange={onRuntimeSelectionChange}
    />)

    // The unknown leading provider id is not "repaired" into the active provider.
    expect(screen.getByRole('button', { name: 'Agent model' })).toHaveTextContent('Inherit from parent')
    await clickByRole('Agent model')
    const picker = screen.getByTestId('model-selector-dropdown')
    expect(within(picker).getByText('Session provider')).toBeInTheDocument()
    expect(within(picker).getByText('Zhipu')).toBeInTheDocument()
    expect(within(picker).queryByText('Claude Official')).not.toBeInTheDocument()
    fireEvent.click(within(picker).getByRole('option', { name: /^opus/ }))
    expect(onRuntimeSelectionChange).toHaveBeenCalledWith(expect.objectContaining({ providerId: '__session__', modelId: 'opus' }))
  })

  it('keeps the frosted-glass model dropdown focused on model selection while effort stays in its standalone popover', async () => {
    useSettingsStore.setState({ locale: 'en', effortLevel: 'high' })
    useHahaOAuthStore.setState({ status: { loggedIn: true } as never })
    useSessionRuntimeStore.getState().setSelection('session-docked', {
      providerId: null,
      modelId: 'claude-opus-4-8',
      effortLevel: 'high',
    })
    render(<ModelSelector runtimeKey="session-docked" />)

    await clickByRole('Opus 4.8, Claude Official')
    const dropdown = screen.getByTestId('model-selector-dropdown')
    expect(dropdown).toHaveClass('dropdown-glass', 'popover-motion', 'rounded-[var(--radius-xl)]')
    expect(within(dropdown).queryByTestId('model-selector-docked-controls')).not.toBeInTheDocument()
    expect(within(dropdown).queryByTestId('model-selector-permissions-shortcut')).not.toBeInTheDocument()

    // Effort adjustment lives exclusively in the standalone ReasoningEffortPopover.
    await clickByRole('Effort: High')
    expect(screen.queryByTestId('model-selector-dropdown')).not.toBeInTheDocument()
    const popover = screen.getByTestId('reasoning-effort-popover')
    expect(popover).toBeInTheDocument()
    const slider = within(popover).getByRole('slider')
    fireEvent.keyDown(slider, { key: 'End' })
    expect(useSessionRuntimeStore.getState().selections['session-docked']?.effortLevel).toBe('max')
  })

  it('isolates Antigravity models and thinking levels when locked to antigravity-acp and never mixes them into cc-haha', async () => {
    useSettingsStore.setState({ locale: 'en' })
    useHahaOAuthStore.setState({ status: { loggedIn: true } as never })
    const discoverMock = vi.fn(async () => ({
      id: 'antigravity-acp' as const,
      kind: 'acp' as const,
      status: 'ready' as const,
      models: [
        { id: 'gemini-3.8-pro', name: 'Gemini 3.8 Pro', supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'] as ('low' | 'medium' | 'high' | 'xhigh')[], defaultReasoningEffort: 'high' as const },
        { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', supportedReasoningEfforts: ['low', 'medium', 'high'] as ('low' | 'medium' | 'high')[], defaultReasoningEffort: 'medium' as const },
      ],
      currentModelId: 'gemini-3.8-pro',
    }))
    useProviderStore.setState({
      providers: [],
      activeId: null,
      hasLoadedProviders: true,
      antigravity: {
        id: 'antigravity-acp',
        kind: 'acp',
        status: 'ready',
        models: [
          { id: 'gemini-3.8-pro', name: 'Gemini 3.8 Pro', supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'], defaultReasoningEffort: 'high' },
          { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', supportedReasoningEfforts: ['low', 'medium', 'high'], defaultReasoningEffort: 'medium' },
        ],
        currentModelId: 'gemini-3.8-pro',
      },
      discoverAntigravity: discoverMock,
    })

    // In cc-haha mode (not locked to antigravity-acp), Antigravity models are never mixed in.
    const { unmount } = render(<ModelSelector runtimeKey="__draft__" />)
    await clickByRole(/Claude Official/)
    expect(screen.getByTestId('model-selector-dropdown')).not.toHaveTextContent('Gemini 3.8 Pro')
    unmount()

    // In Antigravity locked mode, ONLY Antigravity models appear and Thinking Level remains editable.
    useSessionRuntimeStore.getState().setSelection('ag-session', {
      providerId: 'antigravity-acp',
      modelId: 'gemini-3.8-pro',
      effortLevel: 'high',
    })
    const onRuntimeSelectionChange = vi.fn()
    render(
      <ModelSelector
        runtimeKey="ag-session"
        lockedProviderId="antigravity-acp"
        onRuntimeSelectionChange={onRuntimeSelectionChange}
      />,
    )

    await clickByRole('Gemini 3.8 Pro, Antigravity')
    const dropdown = within(screen.getByTestId('model-selector-dropdown'))
    expect(dropdown.getByRole('option', { name: /Gemini 3\.8 Pro/ })).toBeInTheDocument()
    expect(dropdown.getByRole('option', { name: /Gemini 3\.8 Flash/ })).toBeInTheDocument()
    expect(screen.getByTestId('model-selector-dropdown')).not.toHaveTextContent('Claude Official')

    // Thinking level popover is enabled even though lockedProviderId is set.
    await clickByRole(/High/)
    const effortPopover = screen.getByTestId('reasoning-effort-popover')
    const stops = within(effortPopover).getAllByTestId('reasoning-effort-stop')
    expect(stops.map((el) => el.textContent)).toEqual(['Low', 'Medium', 'High', 'X-High'])
    fireEvent.keyDown(within(effortPopover).getByRole('slider'), { key: 'End' })
    expect(onRuntimeSelectionChange).toHaveBeenLastCalledWith({
      providerId: 'antigravity-acp',
      modelId: 'gemini-3.8-pro',
      effortLevel: 'xhigh',
    })

    // Switching model stays inside Antigravity.
    await clickByRole('Gemini 3.8 Pro, Antigravity')
    fireEvent.click(within(screen.getByTestId('model-selector-dropdown')).getByRole('option', { name: /Gemini 3\.8 Flash/ }))
    expect(onRuntimeSelectionChange).toHaveBeenLastCalledWith({
      providerId: 'antigravity-acp',
      modelId: 'gemini-3.8-flash',
      effortLevel: 'medium',
    })
  })

  it('auto-discovers Antigravity models when opened in unchecked state, shows loading instead of a lonely default model, and shows login instructions when login_required', async () => {
    useSettingsStore.setState({ locale: 'en' })
    const discoverMock = vi.fn(async () => ({
      id: 'antigravity-acp' as const,
      kind: 'acp' as const,
      status: 'login_required' as const,
      models: [],
    }))
    useProviderStore.setState({
      hasLoadedProviders: true,
      antigravityDiscovering: false,
      antigravity: {
        id: 'antigravity-acp',
        kind: 'acp',
        status: 'unchecked',
        models: [],
      },
      discoverAntigravity: discoverMock,
    })
    useSessionRuntimeStore.getState().setSelection('ag-unchecked', {
      providerId: 'antigravity-acp',
      modelId: 'agent-default',
    })

    const { rerender } = render(
      <ModelSelector runtimeKey="ag-unchecked" lockedProviderId="antigravity-acp" />,
    )
    await clickByRole(/Antigravity/)
    expect(discoverMock).toHaveBeenCalledTimes(1)
    const dropdown = screen.getByTestId('model-selector-dropdown')
    const loadingNotice = within(dropdown).getByTestId('antigravity-models-loading')
    expect(loadingNotice).toBeInTheDocument()
    expect(loadingNotice.querySelector('svg.animate-spin')).toBeInTheDocument()
    expect(within(dropdown).queryByRole('option', { name: /Default model/ })).not.toBeInTheDocument()

    act(() => {
      useProviderStore.setState({
        antigravityDiscovering: false,
        antigravity: { id: 'antigravity-acp', kind: 'acp', status: 'login_required', models: [] },
      })
    })
    rerender(<ModelSelector runtimeKey="ag-unchecked" lockedProviderId="antigravity-acp" />)
    const notice = within(screen.getByTestId('model-selector-dropdown')).getByRole('status')
    expect(notice).toHaveTextContent('agy acp --login')
    expect(notice).toHaveClass('rounded-[var(--radius-control)]')
    expect(within(screen.getByTestId('model-selector-dropdown')).queryByRole('option', { name: /Default model/ })).not.toBeInTheDocument()
  })

  it('adapts per-model Antigravity reasoning efforts: 3 levels for Carbon, 0 levels (hidden) for Orchestrator, and clamps xhigh on switch', async () => {
    useSettingsStore.setState({ locale: 'en', effortLevel: 'high' })
    useProviderStore.setState({
      hasLoadedProviders: true,
      antigravityDiscovering: false,
      antigravity: {
        id: 'antigravity-acp',
        kind: 'acp',
        status: 'ready',
        models: [
          { id: 'gemini-4-neon', name: 'Gemini 4 Neon', supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'], defaultReasoningEffort: 'high' },
          { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon', supportedReasoningEfforts: ['low', 'medium', 'high'], defaultReasoningEffort: 'high' },
          { id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)', supportedReasoningEfforts: [] },
        ],
        currentModelId: 'gemini-4-neon',
        currentEffortLevel: 'high',
      },
    })
    useSessionRuntimeStore.getState().setSelection('ag-per-model', {
      providerId: 'antigravity-acp',
      modelId: 'gemini-4-neon',
      effortLevel: 'xhigh',
    })

    const onRuntimeSelectionChange = vi.fn()
    render(
      <ModelSelector
        runtimeKey="ag-per-model"
        lockedProviderId="antigravity-acp"
        onRuntimeSelectionChange={onRuntimeSelectionChange}
      />,
    )

    // On Gemini 4 Neon, X-High is available in the standalone effort popover
    await clickByRole(/X-High/)
    let effortPopover = within(screen.getByTestId('reasoning-effort-popover'))
    expect(effortPopover.getAllByTestId('reasoning-effort-stop').map((el) => el.textContent)).toEqual([
      'Low', 'Medium', 'High', 'X-High',
    ])

    // Switching from Neon (xhigh) to Carbon (3 levels) clamps effort to Carbon's default (high)
    await clickByRole('Gemini 4 Neon, Antigravity')
    let dropdown = within(screen.getByTestId('model-selector-dropdown'))
    const carbonButton = dropdown.getByRole('option', { name: /Gemini 4 Carbon/ })
    expect(carbonButton).toHaveAttribute('type', 'button')
    fireEvent.click(carbonButton)
    expect(onRuntimeSelectionChange).toHaveBeenLastCalledWith({
      providerId: 'antigravity-acp',
      modelId: 'gemini-4-carbon',
      effortLevel: 'high',
    })

    // Reopen effort popover on Carbon: only Low / Medium / High (NO X-High!)
    await clickByRole(/High/)
    effortPopover = within(screen.getByTestId('reasoning-effort-popover'))
    expect(effortPopover.getAllByTestId('reasoning-effort-stop').map((el) => el.textContent)).toEqual([
      'Low', 'Medium', 'High',
    ])

    // Switching to Orchestrator (supportedReasoningEfforts: []) clears effortLevel and hides the effort control
    await clickByRole('Gemini 4 Carbon, Antigravity')
    dropdown = within(screen.getByTestId('model-selector-dropdown'))
    fireEvent.click(dropdown.getByRole('option', { name: /Orchestrator \(Neon\)/ }))
    expect(onRuntimeSelectionChange).toHaveBeenLastCalledWith({
      providerId: 'antigravity-acp',
      modelId: 'gemini-pro-orchestrator-neon',
    })

    expect(screen.queryByRole('button', { name: /Low|Medium|High|X-High/ })).not.toBeInTheDocument()
  })

  it('does not overwrite persisted Antigravity last selection when switching model or effort inside a side chat', async () => {
    localStorage.setItem('cc-haha-antigravity-last-selection', JSON.stringify({ modelId: 'gemini-4-neon', effortLevel: 'high' }))
    try {
      useSettingsStore.setState({ locale: 'en', effortLevel: 'high' })
      useProviderStore.setState({
        hasLoadedProviders: true,
        antigravityDiscovering: false,
        antigravity: {
          id: 'antigravity-acp',
          kind: 'acp',
          status: 'ready',
          models: [
            { id: 'gemini-4-neon', name: 'Gemini 4 Neon', supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'], defaultReasoningEffort: 'high' },
            { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', supportedReasoningEfforts: ['low', 'medium', 'high'], defaultReasoningEffort: 'medium' },
          ],
          currentModelId: 'gemini-4-neon',
          currentEffortLevel: 'high',
        },
      })
      useSessionRuntimeStore.getState().setSelection('side-agy-ephemeral', {
        providerId: 'antigravity-acp',
        modelId: 'gemini-4-neon',
        effortLevel: 'high',
      })

      const onRuntimeSelectionChange = vi.fn()
      render(
        <ModelSelector
          runtimeKey="side-agy-ephemeral"
          lockedProviderId="antigravity-acp"
          onRuntimeSelectionChange={onRuntimeSelectionChange}
        />,
      )

      // Switch model inside side chat (high is supported by Flash, so effort is preserved)
      await clickByRole('Gemini 4 Neon, Antigravity')
      fireEvent.click(within(screen.getByTestId('model-selector-dropdown')).getByRole('option', { name: /Gemini 3\.8 Flash/ }))
      expect(onRuntimeSelectionChange).toHaveBeenLastCalledWith({
        providerId: 'antigravity-acp',
        modelId: 'gemini-3.8-flash',
        effortLevel: 'high',
      })

      // Switch effort inside side chat
      await clickByRole(/High/)
      const effortPopover = within(screen.getByTestId('reasoning-effort-popover'))
      fireEvent.keyDown(effortPopover.getByRole('slider'), { key: 'Home' })
      expect(onRuntimeSelectionChange).toHaveBeenLastCalledWith({
        providerId: 'antigravity-acp',
        modelId: 'gemini-3.8-flash',
        effortLevel: 'low',
      })

      // Global persisted Antigravity default must remain untouched
      expect(JSON.parse(localStorage.getItem('cc-haha-antigravity-last-selection') ?? '{}')).toEqual({
        modelId: 'gemini-4-neon',
        effortLevel: 'high',
      })
    } finally {
      localStorage.removeItem('cc-haha-antigravity-last-selection')
    }
  })

  it('loads and displays each signed-in official provider live model catalog regardless of default provider (#2054)', async () => {
    const claudeModels: ModelInfo[] = [
      { id: 'claude-opus-5-5', name: 'Opus 5.5', description: 'Claude Opus', context: '1m' },
      { id: 'claude-future-6', name: 'Claude Future 6', description: 'Live Claude model', context: '1m' },
    ]
    const openAIModels: ModelInfo[] = [
      {
        id: 'gpt-6.2-astra',
        name: 'GPT-6.2 Astra',
        description: 'Live ChatGPT Astra',
        context: '400000',
        defaultReasoningEffort: 'high',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
      },
      {
        id: 'gpt-6.2-sol',
        name: 'GPT-6.2 Sol',
        description: 'Live ChatGPT Sol',
        context: '400000',
        defaultReasoningEffort: 'medium',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
      },
    ]
    const grokModels: ModelInfo[] = [
      { id: 'grok-5-live', name: 'Grok 5 Live', description: 'Live Grok model', context: '500000' },
    ]
    const catalogSpy = vi.spyOn(modelsApi, 'catalog').mockImplementation(async (providerId) => {
      if (providerId === 'claude-official') return { models: claudeModels }
      if (providerId === 'openai-official') return { models: openAIModels }
      if (providerId === 'grok-official') return { models: grokModels }
      return { models: [] }
    })

    useHahaOAuthStore.setState({
      status: { loggedIn: true, expiresAt: null, scopes: [], subscriptionType: 'max' },
      fetchStatus: async () => {},
    })
    useHahaOpenAIOAuthStore.setState({
      status: { loggedIn: true, expiresAt: null, accountId: 'acct-1', email: 'user@example.test' },
      fetchStatus: async () => {},
    })
    useHahaGrokOAuthStore.setState({
      status: { loggedIn: true, expiresAt: null, email: 'user@example.test' },
      fetchStatus: async () => {},
    })
    useHahaDeepSeekOAuthStore.setState({
      status: { loggedIn: false },
      fetchStatus: async () => {},
    })
    // Claude Official is the default provider; ChatGPT Official and Grok Official are non-default.
    useSettingsStore.setState({
      locale: 'en',
      availableModels: claudeModels,
      currentModel: claudeModels[0],
      activeProviderName: null,
    })
    useProviderStore.setState({
      providers: [],
      activeId: null,
      hasLoadedProviders: true,
      isLoading: false,
    })

    const onRuntimeSelectionChange = vi.fn()
    render(<ModelSelector runtimeKey="__draft__" onRuntimeSelectionChange={onRuntimeSelectionChange} />)

    await clickByRole(/Opus 5\.5/)
    const dropdown = within(screen.getByTestId('model-selector-dropdown'))

    await waitFor(() => {
      expect(dropdown.getByRole('option', { name: /GPT-6\.2 Astra/ })).toBeInTheDocument()
      expect(dropdown.getByRole('option', { name: /GPT-6\.2 Sol/ })).toBeInTheDocument()
      expect(dropdown.getByRole('option', { name: /Grok 5 Live/ })).toBeInTheDocument()
    })
    expect(catalogSpy).toHaveBeenCalledWith('claude-official')
    expect(catalogSpy).toHaveBeenCalledWith('openai-official')
    expect(catalogSpy).toHaveBeenCalledWith('grok-official')

    fireEvent.click(dropdown.getByRole('option', { name: /GPT-6\.2 Sol/ }))
    expect(onRuntimeSelectionChange).toHaveBeenLastCalledWith(expect.objectContaining({
      providerId: OPENAI_OFFICIAL_PROVIDER_ID,
      modelId: 'gpt-6.2-sol',
    }))

    // Reopening reuses the cached catalogs without refetching.
    await clickByRole(/GPT-6\.2 Sol/)
    expect(catalogSpy).toHaveBeenCalledTimes(3)
  })

  it('loads Claude Official and DeepSeek Account live catalogs when ChatGPT Official is the default provider (#2054)', async () => {
    const openAIModels: ModelInfo[] = [
      { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', description: 'Live ChatGPT Astra', context: '400000' },
    ]
    const claudeLiveModels: ModelInfo[] = [
      { id: 'claude-opus-5-5', name: 'Opus 5.5', description: 'Claude Opus', context: '1m' },
      { id: 'claude-live-preview', name: 'Claude Live Preview', description: 'Account-only Claude model', context: '1m' },
    ]
    const deepSeekLiveModels: ModelInfo[] = [
      { id: 'deepseek-v5-live', name: 'DeepSeek V5 Live', description: '', context: '1048576' },
    ]
    const catalogSpy = vi.spyOn(modelsApi, 'catalog').mockImplementation(async (providerId) => {
      if (providerId === 'claude-official') return { models: claudeLiveModels }
      if (providerId === 'deepseek-account') return { models: deepSeekLiveModels }
      return { models: [] }
    })

    useHahaOAuthStore.setState({
      status: { loggedIn: true, expiresAt: null, scopes: [], subscriptionType: 'max' },
      fetchStatus: async () => {},
    })
    useHahaOpenAIOAuthStore.setState({
      status: { loggedIn: true, expiresAt: null, accountId: 'acct-1', email: 'user@example.test' },
      fetchStatus: async () => {},
    })
    useHahaGrokOAuthStore.setState({
      status: { loggedIn: false },
      fetchStatus: async () => {},
    })
    useHahaDeepSeekOAuthStore.setState({
      status: { loggedIn: true, contact: 'user@example.test', name: 'User' },
      fetchStatus: async () => {},
    })
    useSettingsStore.setState({
      locale: 'en',
      availableModels: openAIModels,
      currentModel: openAIModels[0],
      activeProviderName: 'ChatGPT Official',
    })
    useProviderStore.setState({
      providers: [],
      activeId: OPENAI_OFFICIAL_PROVIDER_ID,
      hasLoadedProviders: true,
      isLoading: false,
    })

    const onRuntimeSelectionChange = vi.fn()
    render(<ModelSelector runtimeKey="__draft__" onRuntimeSelectionChange={onRuntimeSelectionChange} />)

    await clickByRole(/GPT-6\.2 Astra/)
    const dropdown = within(screen.getByTestId('model-selector-dropdown'))

    await waitFor(() => {
      expect(dropdown.getByRole('option', { name: /Claude Live Preview/ })).toBeInTheDocument()
      expect(dropdown.getByRole('option', { name: /DeepSeek V5 Live/ })).toBeInTheDocument()
    })
    expect(catalogSpy).toHaveBeenCalledWith('claude-official')
    expect(catalogSpy).toHaveBeenCalledWith('deepseek-account')
    expect(catalogSpy).toHaveBeenCalledWith('openai-official')

    fireEvent.click(dropdown.getByRole('option', { name: /Opus 5\.5/ }))
    expect(onRuntimeSelectionChange).toHaveBeenLastCalledWith(expect.objectContaining({
      providerId: null,
      modelId: 'claude-opus-5-5',
    }))
  })

  it('fetches the live catalog for ChatGPT Official even when it is the default provider whose startup list had only bundled fallback', async () => {
    const startupFallbackModels: ModelInfo[] = [
      { id: 'gpt-6-astra', name: 'GPT-6 Astra', description: 'Bundled Astra', context: '258400' },
      { id: 'gpt-6-sol', name: 'GPT-6-Sol', description: 'Bundled Sol', context: '258400' },
      { id: 'gpt-6.1-sol', name: 'GPT-6.1-Sol', description: 'Bundled 6.1 Sol', context: '258400' },
    ]
    const liveOpenAIModels: ModelInfo[] = [
      { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', description: 'Live Astra', context: '258400' },
      { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', description: 'Live Sol', context: '475000' },
    ]
    const catalogSpy = vi.spyOn(modelsApi, 'catalog').mockImplementation(async (providerId) => {
      if (providerId === 'openai-official') return { models: liveOpenAIModels }
      return { models: [] }
    })

    useHahaOAuthStore.setState({ status: { loggedIn: false }, fetchStatus: async () => {} })
    useHahaOpenAIOAuthStore.setState({
      status: { loggedIn: true, expiresAt: null, accountId: 'acct-1', email: 'user@example.test' },
      fetchStatus: async () => {},
    })
    useHahaGrokOAuthStore.setState({ status: { loggedIn: false }, fetchStatus: async () => {} })
    useHahaDeepSeekOAuthStore.setState({ status: { loggedIn: false }, fetchStatus: async () => {} })
    useSettingsStore.setState({
      locale: 'en',
      availableModels: startupFallbackModels,
      currentModel: startupFallbackModels[1],
      activeProviderName: 'ChatGPT Official',
    })
    useProviderStore.setState({
      providers: [],
      activeId: OPENAI_OFFICIAL_PROVIDER_ID,
      hasLoadedProviders: true,
      isLoading: false,
    })

    render(<ModelSelector runtimeKey="__draft__" />)

    await clickByRole(/GPT-6-Sol/)
    const dropdown = within(screen.getByTestId('model-selector-dropdown'))

    await waitFor(() => {
      expect(dropdown.getByRole('option', { name: /GPT-6\.2-Sol/ })).toBeInTheDocument()
      expect(dropdown.getByRole('option', { name: /GPT-6\.2 Astra/ })).toBeInTheDocument()
    })
    expect(catalogSpy).toHaveBeenCalledWith('openai-official')
  })

  it('does not freeze a fallback catalog in providerStore and retries on the next open', async () => {
    const fallbackModels: ModelInfo[] = [
      { id: 'gpt-6-sol', name: 'GPT-6-Sol', description: 'Bundled Sol', context: '258400' },
    ]
    const liveModels: ModelInfo[] = [
      { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', description: 'Live Sol', context: '475000' },
    ]
    const catalogSpy = vi.spyOn(modelsApi, 'catalog')
      .mockResolvedValueOnce({ models: fallbackModels, fallback: true })
      .mockResolvedValueOnce({ models: liveModels })

    useHahaOAuthStore.setState({ status: { loggedIn: false }, fetchStatus: async () => {} })
    useHahaOpenAIOAuthStore.setState({
      status: { loggedIn: true, expiresAt: null, accountId: 'acct-1', email: 'user@example.test' },
      fetchStatus: async () => {},
    })
    useHahaGrokOAuthStore.setState({ status: { loggedIn: false }, fetchStatus: async () => {} })
    useHahaDeepSeekOAuthStore.setState({ status: { loggedIn: false }, fetchStatus: async () => {} })
    useSettingsStore.setState({
      locale: 'en',
      availableModels: fallbackModels,
      currentModel: fallbackModels[0],
      activeProviderName: 'ChatGPT Official',
    })
    useProviderStore.setState({
      providers: [],
      activeId: OPENAI_OFFICIAL_PROVIDER_ID,
      hasLoadedProviders: true,
      isLoading: false,
    })

    render(<ModelSelector runtimeKey="__draft__" />)

    // First open receives a fallback response (e.g. transient upstream failure).
    await clickByRole(/^GPT-6-Sol, ChatGPT Official$/)
    await waitFor(() => expect(catalogSpy).toHaveBeenCalledTimes(1))
    expect(useProviderStore.getState().officialCatalogs['openai-official']).toBeUndefined()

    // Close and reopen once upstream recovers: retries and caches the live catalog.
    await clickByRole(/^GPT-6-Sol, ChatGPT Official$/)
    await clickByRole(/^GPT-6-Sol, ChatGPT Official$/)
    const dropdown = within(screen.getByTestId('model-selector-dropdown'))
    await waitFor(() => {
      expect(dropdown.getByRole('option', { name: /GPT-6\.2-Sol/ })).toBeInTheDocument()
    })
    expect(catalogSpy).toHaveBeenCalledTimes(2)
    expect(useProviderStore.getState().officialCatalogs['openai-official']).toEqual(liveModels)
  })

  it('includes Antigravity alongside other providers when includeAntigravity is enabled without locking out switching back', async () => {
    useSettingsStore.setState({
      locale: 'en',
      availableModels: [
        { id: 'deepseek-chat', name: 'DeepSeek Chat', description: 'Main', context: '128k' },
      ],
      currentModel: { id: 'deepseek-chat', name: 'DeepSeek Chat', description: 'Main', context: '128k' },
      activeProviderName: 'DeepSeek',
    })
    useProviderStore.setState({
      providers: [
        {
          id: 'deepseek-1',
          name: 'DeepSeek',
          presetId: 'deepseek',
          baseUrl: 'https://api.deepseek.com',
          apiKey: 'sk-test',
          apiFormat: 'anthropic',
          models: { main: 'deepseek-chat', haiku: 'deepseek-chat', sonnet: 'deepseek-chat', opus: 'deepseek-chat' },
        },
      ],
      activeId: 'deepseek-1',
      hasLoadedProviders: true,
      isLoading: false,
      antigravityEnabled: true,
      antigravity: {
        id: 'antigravity-acp',
        kind: 'acp',
        status: 'ready',
        currentModelId: 'gemini-4-neon',
        currentEffortLevel: 'high',
        models: [
          {
            id: 'gemini-4-neon',
            name: 'Gemini 4 Neon',
            supportedReasoningEfforts: ['low', 'medium', 'high'],
            defaultReasoningEffort: 'high',
          },
        ],
      },
    })
    useSessionRuntimeStore.getState().setSelection('side-theme-1', {
      providerId: 'deepseek-1',
      modelId: 'deepseek-chat',
    })
    const onRuntimeSelectionChange = vi.fn()
    render(
      <ModelSelector
        runtimeKey="side-theme-1"
        includeAntigravity
        onRuntimeSelectionChange={onRuntimeSelectionChange}
      />,
    )

    await clickByRole(/deepseek-chat/i)
    const dropdown = within(screen.getByTestId('model-selector-dropdown'))
    expect(dropdown.getByRole('option', { name: /Gemini 4 Neon/ })).toBeInTheDocument()
    expect(dropdown.getByRole('option', { name: /deepseek-chat/ })).toBeInTheDocument()

    // Select Antigravity model
    fireEvent.click(dropdown.getByRole('option', { name: /Gemini 4 Neon/ }))
    expect(onRuntimeSelectionChange).toHaveBeenLastCalledWith(expect.objectContaining({
      providerId: 'antigravity-acp',
      modelId: 'gemini-4-neon',
    }))

    // Reopen while still unlocked: DeepSeek remains selectable so user can switch back before sending
    await clickByRole(/Gemini 4 Neon/)
    const reopened = within(screen.getByTestId('model-selector-dropdown'))
    expect(reopened.getByRole('option', { name: /deepseek-chat/ })).toBeInTheDocument()
    expect(reopened.getByRole('option', { name: /Gemini 4 Neon/ })).toBeInTheDocument()
  })

  it('collapses multiple Antigravity Orchestrator presets into one row and switches presets from the right-hand segmented pill', async () => {
    localStorage.removeItem('cc-haha-antigravity-last-selection')
    useSettingsStore.setState({ locale: 'en', effortLevel: 'high' })
    useProviderStore.setState({
      hasLoadedProviders: true,
      antigravityDiscovering: false,
      antigravity: {
        id: 'antigravity-acp',
        kind: 'acp',
        status: 'ready',
        models: [
          { id: 'gemini-4-neon', name: 'Gemini 4 Neon', supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'], defaultReasoningEffort: 'high' },
          { id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)', supportedReasoningEfforts: [] },
          { id: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)', supportedReasoningEfforts: [] },
          { id: 'gemini-pro-orchestrator-argon', name: 'Orchestrator (Argon)', supportedReasoningEfforts: [] },
          { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', supportedReasoningEfforts: ['low', 'medium', 'high'], defaultReasoningEffort: 'high' },
        ],
        currentModelId: 'gemini-4-neon',
        currentEffortLevel: 'high',
      },
    })
    useSessionRuntimeStore.getState().setSelection('ag-orchestrator-group', {
      providerId: 'antigravity-acp',
      modelId: 'gemini-4-neon',
      effortLevel: 'high',
    })

    const onRuntimeSelectionChange = vi.fn()
    render(
      <ModelSelector
        runtimeKey="ag-orchestrator-group"
        lockedProviderId="antigravity-acp"
        onRuntimeSelectionChange={onRuntimeSelectionChange}
      />,
    )

    // Dropdown collapses all 3 Orchestrator presets into a single row showing the default variant
    await clickByRole('Gemini 4 Neon, Antigravity')
    let dropdown = within(screen.getByTestId('model-selector-dropdown'))
    expect(dropdown.getAllByTestId('antigravity-orchestrator-option')).toHaveLength(1)
    expect(dropdown.queryByRole('option', { name: /Orchestrator \(Neon\)/ })).not.toBeInTheDocument()
    expect(dropdown.queryByRole('option', { name: /Orchestrator \(Carbon\)/ })).not.toBeInTheDocument()
    expect(dropdown.queryByRole('option', { name: /Orchestrator \(Argon\)/ })).not.toBeInTheDocument()
    expect(dropdown.getByTestId('antigravity-orchestrator-option')).toHaveTextContent('Orchestrator')
    expect(dropdown.getByTestId('antigravity-orchestrator-option')).toHaveTextContent('Neon')

    // Keyboard navigation steps across the single collapsed Orchestrator row without phantom stops
    const searchInput = dropdown.getByPlaceholderText('Search models')
    fireEvent.keyDown(searchInput, { key: 'ArrowDown' }) // Gemini 4 Neon
    fireEvent.keyDown(searchInput, { key: 'ArrowDown' }) // Collapsed Orchestrator
    expect(searchInput.getAttribute('aria-activedescendant')).toBe(
      dropdown.getByTestId('antigravity-orchestrator-option').id,
    )
    fireEvent.keyDown(searchInput, { key: 'ArrowDown' }) // Claude Opus 5.5 (not a hidden Carbon/Argon row)
    expect(searchInput.getAttribute('aria-activedescendant')).toBe(
      dropdown.getByRole('option', { name: /Claude Opus 5\.5/ }).id,
    )
    fireEvent.keyDown(searchInput, { key: 'ArrowUp' }) // Back to collapsed Orchestrator
    fireEvent.keyDown(searchInput, { key: 'Enter' })
    expect(onRuntimeSelectionChange).toHaveBeenLastCalledWith({
      providerId: 'antigravity-acp',
      modelId: 'gemini-pro-orchestrator-neon',
    })

    // Trigger renders [ Orchestrator | Neon ] with no reasoning effort control
    expect(screen.getByRole('button', { name: 'Orchestrator, Antigravity' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Effort:/ })).not.toBeInTheDocument()
    const presetTrigger = screen.getByTestId('antigravity-orchestrator-preset-trigger')
    expect(presetTrigger).toHaveTextContent('Neon')

    // Clicking the right-hand pill opens the segmented popover with Neon / Carbon / Argon
    fireEvent.click(presetTrigger)
    const presetPopover = within(screen.getByTestId('reasoning-effort-popover'))
    expect(presetPopover.getAllByTestId('reasoning-effort-stop').map((el) => el.textContent)).toEqual([
      'Neon', 'Carbon', 'Argon',
    ])

    // ArrowRight switches from Neon to Carbon (gemini-pro-orchestrator) cleanly
    fireEvent.keyDown(presetPopover.getByRole('slider'), { key: 'ArrowRight' })
    expect(onRuntimeSelectionChange).toHaveBeenLastCalledWith({
      providerId: 'antigravity-acp',
      modelId: 'gemini-pro-orchestrator',
    })
    expect(screen.getByTestId('antigravity-orchestrator-preset-trigger')).toHaveTextContent('Carbon')

    // Switching to a single model and reopening remembers Carbon on the collapsed Orchestrator row
    await clickByRole('Orchestrator, Antigravity')
    dropdown = within(screen.getByTestId('model-selector-dropdown'))
    fireEvent.click(dropdown.getByRole('option', { name: /Gemini 4 Neon/ }))
    await clickByRole('Gemini 4 Neon, Antigravity')
    dropdown = within(screen.getByTestId('model-selector-dropdown'))
    expect(dropdown.getByTestId('antigravity-orchestrator-option')).toHaveTextContent('Carbon')
    fireEvent.click(dropdown.getByTestId('antigravity-orchestrator-option'))
    expect(onRuntimeSelectionChange).toHaveBeenLastCalledWith({
      providerId: 'antigravity-acp',
      modelId: 'gemini-pro-orchestrator',
    })

    // Searching a specific variant surfaces it directly for 1-click selection
    await clickByRole('Orchestrator, Antigravity')
    dropdown = within(screen.getByTestId('model-selector-dropdown'))
    fireEvent.change(dropdown.getByPlaceholderText('Search models'), { target: { value: 'argon' } })
    fireEvent.click(dropdown.getByRole('option', { name: /Orchestrator \(Argon\)/ }))
    expect(onRuntimeSelectionChange).toHaveBeenLastCalledWith({
      providerId: 'antigravity-acp',
      modelId: 'gemini-pro-orchestrator-argon',
    })
    localStorage.removeItem('cc-haha-antigravity-last-selection')
  })

  it('does not flash a reasoning effort pill for an undiscovered Antigravity Orchestrator selection', () => {
    useSettingsStore.setState({ locale: 'en', effortLevel: 'high' })
    useProviderStore.setState({
      hasLoadedProviders: true,
      antigravityDiscovering: true,
      antigravity: {
        id: 'antigravity-acp',
        kind: 'acp',
        status: 'unchecked',
        models: [],
      },
    })
    useSessionRuntimeStore.getState().setSelection('ag-orchestrator-fallback', {
      providerId: 'antigravity-acp',
      modelId: 'gemini-pro-orchestrator-neon',
    })

    render(
      <ModelSelector
        runtimeKey="ag-orchestrator-fallback"
        lockedProviderId="antigravity-acp"
      />,
    )

    expect(screen.getByRole('button', { name: 'Orchestrator (Neon), Antigravity' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Low|Medium|High|X-High/ })).not.toBeInTheDocument()
    expect(screen.queryByTestId('antigravity-orchestrator-preset-trigger')).not.toBeInTheDocument()
  })
})

describe('cold-start provider and OAuth resolution (#2117)', () => {
  it('shows a loading state instead of Configure model provider on cold start before providers finish loading (#2117)', async () => {
    let resolveProviders!: () => void
    const provider = {
      id: 'provider-cold-start',
      presetId: 'custom',
      name: 'Cold Start Provider',
      apiKey: 'fixture',
      baseUrl: 'http://127.0.0.1:1',
      apiFormat: 'anthropic' as const,
      models: { main: 'cold-main', haiku: '', sonnet: '', opus: '' },
    }
    const fetchProviders = vi.fn(() => new Promise<void>((resolve) => {
      resolveProviders = () => {
        useProviderStore.setState({
          providers: [provider],
          activeId: provider.id,
          hasLoadedProviders: true,
          isLoading: false,
          error: null,
        })
        resolve()
      }
    }))
    useSettingsStore.setState({ locale: 'en', activeProviderName: null, currentModel: null })
    useProviderStore.setState({
      providers: [],
      activeId: null,
      hasLoadedProviders: false,
      isLoading: false,
      error: null,
      fetchProviders,
    })

    render(<ModelSelector runtimeKey="__draft__" />)

    expect(fetchProviders).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'Configure model provider' })).not.toBeInTheDocument()
    const loadingButton = screen.getByRole('button', { name: 'Loading...' })
    expect(loadingButton).toBeInTheDocument()
    expect(loadingButton.querySelector('svg.animate-spin')).toBeInTheDocument()

    await act(async () => {
      resolveProviders()
      await Promise.resolve()
    })

    expect(screen.getByRole('button', { name: 'cold-main, Cold Start Provider' })).toBeInTheDocument()
  })

  it('checks official OAuth status on cold start when no saved providers exist so OAuth-only users are not stuck on Configure model provider (#2117)', async () => {
    let resolveClaudeOAuth!: () => void
    const fetchClaudeStatus = vi.fn(() => new Promise<void>((resolve) => {
      resolveClaudeOAuth = () => {
        useHahaOAuthStore.setState({
          status: { loggedIn: true, expiresAt: null, scopes: [], subscriptionType: 'pro' },
        })
        resolve()
      }
    }))
    const fetchOpenAIStatus = vi.fn(async () => {
      useHahaOpenAIOAuthStore.setState({ status: { loggedIn: false } })
    })
    const fetchGrokStatus = vi.fn(async () => {
      useHahaGrokOAuthStore.setState({ status: { loggedIn: false } })
    })
    const fetchDeepSeekStatus = vi.fn(async () => {
      useHahaDeepSeekOAuthStore.setState({ status: { loggedIn: false } })
    })
    useHahaOAuthStore.setState({ status: null, fetchStatus: fetchClaudeStatus })
    useHahaOpenAIOAuthStore.setState({ status: null, fetchStatus: fetchOpenAIStatus })
    useHahaGrokOAuthStore.setState({ status: null, fetchStatus: fetchGrokStatus })
    useHahaDeepSeekOAuthStore.setState({ status: null, fetchStatus: fetchDeepSeekStatus })

    const fetchProviders = vi.fn(async () => {
      useProviderStore.setState({
        providers: [],
        activeId: null,
        hasLoadedProviders: true,
        isLoading: false,
        error: null,
      })
    })
    useSettingsStore.setState({
      locale: 'en',
      availableModels: MODELS,
      currentModel: MODELS[0],
      activeProviderName: null,
    })
    useProviderStore.setState({
      providers: [],
      activeId: null,
      hasLoadedProviders: false,
      isLoading: false,
      error: null,
      fetchProviders,
    })

    render(<ModelSelector runtimeKey="__draft__" />)

    await waitFor(() => {
      expect(fetchClaudeStatus).toHaveBeenCalledTimes(1)
    })
    expect(screen.queryByRole('button', { name: 'Configure model provider' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Loading...' })).toBeInTheDocument()

    await act(async () => {
      resolveClaudeOAuth()
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Alpha, Claude Official' })).toBeInTheDocument()
    })
    expect(screen.queryByRole('button', { name: 'Configure model provider' })).not.toBeInTheDocument()
  })

  it('recovers automatically when the initial cold-start fetchProviders attempt fails (#2117)', async () => {
    vi.useFakeTimers()
    try {
      const provider = {
        id: 'provider-recovered',
        presetId: 'custom',
        name: 'Recovered Provider',
        apiKey: 'fixture',
        baseUrl: 'http://127.0.0.1:1',
        apiFormat: 'anthropic' as const,
        models: { main: 'recovered-main', haiku: '', sonnet: '', opus: '' },
      }
      let attempts = 0
      const fetchProviders = vi.fn(async () => {
        attempts += 1
        useProviderStore.setState({ isLoading: true, error: null })
        if (attempts === 1) {
          useProviderStore.setState({
            isLoading: false,
            error: 'Sidecar still starting',
            hasLoadedProviders: false,
          })
          return
        }
        useProviderStore.setState({
          providers: [provider],
          activeId: provider.id,
          hasLoadedProviders: true,
          isLoading: false,
          error: null,
        })
      })
      useSettingsStore.setState({ locale: 'en', activeProviderName: null, currentModel: null })
      useProviderStore.setState({
        providers: [],
        activeId: null,
        hasLoadedProviders: false,
        isLoading: false,
        error: null,
        fetchProviders,
      })

      render(<ModelSelector runtimeKey="__draft__" />)

      await act(async () => {
        await Promise.resolve()
      })
      expect(fetchProviders).toHaveBeenCalledTimes(1)
      expect(screen.queryByRole('button', { name: 'Configure model provider' })).not.toBeInTheDocument()

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000)
      })

      expect(fetchProviders).toHaveBeenCalledTimes(2)
      expect(screen.getByRole('button', { name: 'recovered-main, Recovered Provider' })).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('falls back to a neutral Select model state after bounded cold-start retries fail and still recovers on click (#2117)', async () => {
    vi.useFakeTimers()
    try {
      const provider = {
        id: 'provider-click-recover',
        presetId: 'custom',
        name: 'Click Recovery Provider',
        apiKey: 'fixture',
        baseUrl: 'http://127.0.0.1:1',
        apiFormat: 'anthropic' as const,
        models: { main: 'click-main', haiku: '', sonnet: '', opus: '' },
      }
      let attempts = 0
      const fetchProviders = vi.fn(async () => {
        attempts += 1
        if (attempts <= 4) {
          throw new Error('ECONNREFUSED')
        }
        useProviderStore.setState({
          providers: [provider],
          activeId: provider.id,
          hasLoadedProviders: true,
          isLoading: false,
          error: null,
        })
      })
      useSettingsStore.setState({ locale: 'en', activeProviderName: null, currentModel: null })
      useProviderStore.setState({
        providers: [],
        activeId: null,
        hasLoadedProviders: false,
        isLoading: false,
        error: null,
        fetchProviders,
      })

      render(<ModelSelector runtimeKey="__draft__" />)

      for (const stepMs of [0, 1_000, 2_000, 4_000, 5_000]) {
        await act(async () => {
          if (stepMs > 0) {
            await vi.advanceTimersByTimeAsync(stepMs)
          } else {
            await Promise.resolve()
          }
        })
      }

      // 1 initial attempt + 3 bounded backoff retries (1s, 2s, 4s); never tight-loops.
      expect(fetchProviders).toHaveBeenCalledTimes(4)
      expect(screen.queryByRole('button', { name: 'Configure model provider' })).not.toBeInTheDocument()
      const neutralButton = screen.getByRole('button', { name: 'Select model' })
      expect(neutralButton).toBeInTheDocument()

      // Clicking after bounded retries still retries fetchProviders and opens the model dropdown.
      await act(async () => {
        fireEvent.click(neutralButton)
        await Promise.resolve()
      })

      expect(fetchProviders).toHaveBeenCalledTimes(5)
      expect(screen.getByTestId('model-selector-dropdown')).toBeInTheDocument()
      expect(within(screen.getByTestId('model-selector-dropdown')).getByRole('option', { name: /click-main/ })).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('opens Antigravity models from openSelector on cold start when includeAntigravity is enabled and no other provider exists (#2117)', async () => {
    const fetchProviders = vi.fn(async () => {
      useProviderStore.setState({
        providers: [],
        activeId: null,
        hasLoadedProviders: true,
        isLoading: false,
        antigravityEnabled: true,
        antigravity: {
          id: 'antigravity-acp',
          kind: 'acp',
          status: 'ready',
          currentModelId: 'gemini-4-neon',
          models: [
            {
              id: 'gemini-4-neon',
              name: 'Gemini 4 Neon',
              supportedReasoningEfforts: ['low', 'medium', 'high'],
              defaultReasoningEffort: 'high',
            },
          ],
        },
      })
    })
    useHahaOAuthStore.setState({ status: { loggedIn: false } })
    useHahaOpenAIOAuthStore.setState({ status: { loggedIn: false } })
    useHahaGrokOAuthStore.setState({ status: { loggedIn: false } })
    useHahaDeepSeekOAuthStore.setState({ status: { loggedIn: false } })
    useSettingsStore.setState({ locale: 'en', activeProviderName: null, currentModel: null })
    useProviderStore.setState({
      providers: [],
      activeId: null,
      hasLoadedProviders: false,
      isLoading: true,
      antigravityEnabled: true,
      antigravity: undefined,
      fetchProviders,
    })

    render(<ModelSelector runtimeKey="side-theme-cold" includeAntigravity />)

    expect(screen.queryByRole('button', { name: 'Configure model provider' })).not.toBeInTheDocument()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Loading...' }))
      await Promise.resolve()
    })

    const dropdown = await screen.findByTestId('model-selector-dropdown')
    expect(within(dropdown).getByRole('option', { name: /Gemini 4 Neon/ })).toBeInTheDocument()
    expect(useUIStore.getState().pendingSettingsTab).toBeNull()
  })

  it('reuses the in-flight cold-start fetchProviders promise when clicked before providers finish loading (#2117)', async () => {
    let resolveProviders!: () => void
    const provider = {
      id: 'provider-inflight',
      presetId: 'custom',
      name: 'In-Flight Provider',
      apiKey: 'fixture',
      baseUrl: 'http://127.0.0.1:1',
      apiFormat: 'anthropic' as const,
      models: { main: 'inflight-main', haiku: '', sonnet: '', opus: '' },
    }
    const fetchProviders = vi.fn(() => new Promise<void>((resolve) => {
      resolveProviders = () => {
        useProviderStore.setState({
          providers: [provider],
          activeId: provider.id,
          hasLoadedProviders: true,
          isLoading: false,
          error: null,
        })
        resolve()
      }
    }))
    useSettingsStore.setState({ locale: 'en', activeProviderName: null, currentModel: null })
    useProviderStore.setState({
      providers: [],
      activeId: null,
      hasLoadedProviders: false,
      isLoading: false,
      error: null,
      fetchProviders,
    })

    render(<ModelSelector runtimeKey="__draft__" />)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Loading...' }))
      resolveProviders()
      await Promise.resolve()
    })

    const dropdown = await screen.findByTestId('model-selector-dropdown')
    expect(within(dropdown).getByRole('option', { name: /inflight-main/ })).toBeInTheDocument()
    expect(fetchProviders).toHaveBeenCalledTimes(1)
  })

  it('routes a savedProvidersOnly cold-start picker to provider settings without querying OAuth when no saved providers exist (#2117)', async () => {
    const fetchClaudeStatus = vi.fn(async () => {})
    useHahaOAuthStore.setState({ status: null, fetchStatus: fetchClaudeStatus })
    const fetchProviders = vi.fn(async () => {
      useProviderStore.setState({
        providers: [],
        activeId: null,
        hasLoadedProviders: true,
        isLoading: false,
        error: null,
      })
    })
    useSettingsStore.setState({ locale: 'en', activeProviderName: null, currentModel: null })
    useProviderStore.setState({
      providers: [],
      activeId: null,
      hasLoadedProviders: false,
      isLoading: true,
      error: null,
      fetchProviders,
    })

    render(<ModelSelector runtimeKey="saved-only-cold" savedProvidersOnly />)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Loading...' }))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(useUIStore.getState().pendingSettingsTab).toBe('providers')
    })
    expect(fetchClaudeStatus).not.toHaveBeenCalled()
    expect(useTabStore.getState().activeTabId).toBe(SETTINGS_TAB_ID)
  })
})
