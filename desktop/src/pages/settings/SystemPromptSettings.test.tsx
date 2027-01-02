import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settingsApi } from '@/api/settings'
import { useSettingsStore } from '@/stores/settingsStore'
import {
  DEFAULT_CUSTOM_SYSTEM_PROMPT_SETTINGS,
} from '../../../../src/shared/customSystemPromptSettings'
import { SystemPromptSettings } from './SystemPromptSettings'

describe('System prompt settings', () => {
  beforeEach(() => {
    useSettingsStore.setState({
      locale: 'zh',
      customSystemPrompt: DEFAULT_CUSTOM_SYSTEM_PROMPT_SETTINGS,
    })
    vi.spyOn(settingsApi, 'updateUser').mockResolvedValue({ ok: true })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    useSettingsStore.setState(useSettingsStore.getInitialState(), true)
  })

  it('starts unchanged with no text editor', () => {
    render(<SystemPromptSettings />)

    expect(screen.getByRole('radio', { name: '不修改' })).toBeChecked()
    expect(screen.queryByRole('textbox', { name: '提示词内容' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()
  })

  it('saves trimmed append text', async () => {
    render(<SystemPromptSettings />)

    fireEvent.click(screen.getByRole('radio', { name: '追加' }))
    const textarea = screen.getByRole('textbox', { name: '提示词内容' })
    fireEvent.change(textarea, { target: { value: '  始终用中文回答。  ' } })

    const save = screen.getByRole('button', { name: '保存' })
    expect(save).toBeEnabled()
    fireEvent.click(save)

    await waitFor(() => {
      expect(settingsApi.updateUser).toHaveBeenCalledWith({
        customSystemPrompt: { mode: 'append', text: '始终用中文回答。' },
      })
    })
    await waitFor(() => {
      expect(useSettingsStore.getState().customSystemPrompt).toEqual({
        mode: 'append',
        text: '始终用中文回答。',
      })
    })
  })

  it('keeps saving disabled while a chosen mode has no text', () => {
    render(<SystemPromptSettings />)

    fireEvent.click(screen.getByRole('radio', { name: '替换' }))

    expect(screen.getByRole('textbox', { name: '提示词内容' })).toHaveValue('')
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()
  })

  it('shows the stored text and reports a failed save', async () => {
    useSettingsStore.setState({
      customSystemPrompt: { mode: 'replace', text: 'Only answer with SQL.' },
    })
    vi.mocked(settingsApi.updateUser).mockRejectedValue(new Error('fixture failure'))

    render(<SystemPromptSettings />)
    expect(screen.getByRole('radio', { name: '替换' })).toBeChecked()
    expect(screen.getByRole('textbox', { name: '提示词内容' })).toHaveValue('Only answer with SQL.')

    fireEvent.change(screen.getByRole('textbox', { name: '提示词内容' }), {
      target: { value: 'Only answer with Python.' },
    })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('保存系统提示词失败')
    })
    expect(useSettingsStore.getState().customSystemPrompt).toEqual({
      mode: 'replace',
      text: 'Only answer with SQL.',
    })
  })
})
