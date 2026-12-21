import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useSettingsStore } from '@/stores/settingsStore'
import {
  ACTIVITY_DISPLAY_MODE_STORAGE_KEY,
  DEFAULT_ACTIVITY_DISPLAY_MODE,
  useActivityDisplayModeStore,
} from '@/stores/activityDisplayModeStore'
import { useChatAppearanceStore } from '@/stores/chatAppearanceStore'
import { CHAT_APPEARANCE_STORAGE_KEY, DEFAULT_CHAT_APPEARANCE } from '@/lib/chatAppearance'
import {
  DEFAULT_SELECTION_MENU_PLACEMENT,
  SELECTION_MENU_PLACEMENT_STORAGE_KEY,
  useSelectionMenuPlacementStore,
} from '@/stores/selectionMenuPlacementStore'
import { ChatAppearanceSettings } from './ChatAppearanceSettings'

describe('Chat appearance settings', () => {
  beforeEach(() => {
    localStorage.clear()
    useSettingsStore.setState({ locale: 'en' })
    useChatAppearanceStore.setState({ appearance: { ...DEFAULT_CHAT_APPEARANCE } })
    useSelectionMenuPlacementStore.setState({ placement: DEFAULT_SELECTION_MENU_PLACEMENT })
    useActivityDisplayModeStore.setState({ mode: DEFAULT_ACTIVITY_DISPLAY_MODE })
  })

  afterEach(() => {
    cleanup()
    localStorage.clear()
    useChatAppearanceStore.setState(useChatAppearanceStore.getInitialState(), true)
    useSelectionMenuPlacementStore.setState(useSelectionMenuPlacementStore.getInitialState(), true)
    useActivityDisplayModeStore.setState(useActivityDisplayModeStore.getInitialState(), true)
    useSettingsStore.setState(useSettingsStore.getInitialState(), true)
    for (const property of ['--chat-font-family', '--chat-font-size', '--chat-content-max-width']) {
      document.documentElement.style.removeProperty(property)
    }
  })

  it('updates real Markdown preview and saves independent controls immediately', () => {
    render(<ChatAppearanceSettings />)
    const preview = screen.getByRole('region', { name: 'Font preview' })
    expect(preview.querySelector('.chat-reading-markdown')).toBeInTheDocument()
    expect(preview.querySelector('h3')).toHaveTextContent('A clearer conversation')
    expect(preview.querySelector('table')).toBeInTheDocument()
    expect(preview.querySelector('code')).toHaveTextContent('const answer = 42')

    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Chat font' })).getByRole('radio', { name: 'Serif' }))
    fireEvent.change(screen.getByRole('slider', { name: 'Chat font size' }), { target: { value: '24' } })
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Conversation width' })).getByRole('radio', { name: 'Fill available space' }))

    expect(useChatAppearanceStore.getState().appearance).toEqual({ font: 'serif', fontSize: 24, width: 'full' })
    expect(preview.style.getPropertyValue('--chat-font-family')).toContain('Songti SC')
    expect(preview.style.getPropertyValue('--chat-font-size')).toBe('24px')
    expect(document.documentElement.style.getPropertyValue('--chat-content-max-width')).toBe('100%')
    expect(JSON.parse(localStorage.getItem(CHAT_APPEARANCE_STORAGE_KEY)!)).toMatchObject({ font: 'serif', fontSize: 24, width: 'full' })
    expect(useSettingsStore.getState().uiZoom).toBe(useSettingsStore.getInitialState().uiZoom)
  })

  it('defaults the selection menu to the upstream rule and saves opting out', () => {
    render(<ChatAppearanceSettings />)
    const placement = () => screen.getByRole('radiogroup', { name: 'Selection menu' })

    expect(within(placement()).getByRole('radio', { name: 'Automatic' })).toHaveAttribute('aria-checked', 'true')

    fireEvent.click(within(placement()).getByRole('radio', { name: 'Above only' }))

    expect(useSelectionMenuPlacementStore.getState().placement).toBe('above')
    expect(localStorage.getItem(SELECTION_MENU_PLACEMENT_STORAGE_KEY)).toBe('above')
    // The two preferences are independent, in both directions.
    expect(useChatAppearanceStore.getState().appearance).toEqual(DEFAULT_CHAT_APPEARANCE)
    expect(localStorage.getItem(CHAT_APPEARANCE_STORAGE_KEY)).toBeNull()
  })

  it('leaves the bubble placement alone when chat appearance is reset', () => {
    localStorage.setItem(SELECTION_MENU_PLACEMENT_STORAGE_KEY, 'above')
    useSelectionMenuPlacementStore.setState({ placement: 'above' })
    render(<ChatAppearanceSettings />)

    fireEvent.click(screen.getByRole('button', { name: 'Reset chat appearance' }))

    expect(useSelectionMenuPlacementStore.getState().placement).toBe('above')
    expect(localStorage.getItem(SELECTION_MENU_PLACEMENT_STORAGE_KEY)).toBe('above')
  })

  it('defaults activity display mode to compact and saves switching to detailed independently', () => {
    render(<ChatAppearanceSettings />)
    const displayMode = () => screen.getByRole('radiogroup', { name: 'Execution steps & thinking' })

    expect(within(displayMode()).getByRole('radio', { name: 'Compact' })).toHaveAttribute('aria-checked', 'true')

    fireEvent.click(within(displayMode()).getByRole('radio', { name: 'Detailed' }))

    expect(useActivityDisplayModeStore.getState().mode).toBe('detailed')
    expect(localStorage.getItem(ACTIVITY_DISPLAY_MODE_STORAGE_KEY)).toBe('detailed')
    expect(useChatAppearanceStore.getState().appearance).toEqual(DEFAULT_CHAT_APPEARANCE)
    expect(localStorage.getItem(CHAT_APPEARANCE_STORAGE_KEY)).toBeNull()
  })

  it('leaves the activity display mode alone when chat appearance is reset', () => {
    localStorage.setItem(ACTIVITY_DISPLAY_MODE_STORAGE_KEY, 'detailed')
    useActivityDisplayModeStore.setState({ mode: 'detailed' })
    render(<ChatAppearanceSettings />)

    fireEvent.click(screen.getByRole('button', { name: 'Reset chat appearance' }))

    expect(useActivityDisplayModeStore.getState().mode).toBe('detailed')
    expect(localStorage.getItem(ACTIVITY_DISPLAY_MODE_STORAGE_KEY)).toBe('detailed')
  })

  it('restores all controls, saved values and preview together', () => {
    useChatAppearanceStore.getState().setAppearance({ font: 'mono', fontSize: 12, width: 'wide' })
    render(<ChatAppearanceSettings />)
    expect(screen.getByRole('slider')).toHaveAttribute('min', '12')
    expect(screen.getByRole('slider')).toHaveAttribute('max', '24')
    expect(screen.getByRole('slider')).toHaveAttribute('step', '1')

    fireEvent.click(screen.getByRole('button', { name: 'Reset chat appearance' }))

    expect(within(screen.getByRole('radiogroup', { name: 'Chat font' })).getByRole('radio', { name: 'System default' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('slider')).toHaveValue('15')
    expect(within(screen.getByRole('radiogroup', { name: 'Conversation width' })).getByRole('radio', { name: 'Standard' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('region').style.getPropertyValue('--chat-font-size')).toBe('15px')
    expect(JSON.parse(localStorage.getItem(CHAT_APPEARANCE_STORAGE_KEY)!)).toMatchObject(DEFAULT_CHAT_APPEARANCE)
  })
})
