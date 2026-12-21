import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { ToolCallBlock } from './ToolCallBlock'
import { ToolCallGroup } from './ToolCallGroup'
import { useActivityDisplayModeStore } from '../../stores/activityDisplayModeStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { translate } from '../../i18n'

const t = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) =>
  translate('en', key, params)

function openRow(container: HTMLElement) {
  fireEvent.click(container.querySelector('[data-chat-disclosure="true"]')!)
}

describe('ToolCallBlock · timeline row', () => {
  beforeEach(() => {
    useSettingsStore.setState({ locale: 'en' })
    useActivityDisplayModeStore.setState({ mode: 'compact' })
  })

  afterEach(() => {
    cleanup()
    useActivityDisplayModeStore.setState({ mode: 'compact' })
  })

  it('shows an edit as +N −N on the row and the same counts on its diff block', () => {
    const { container } = render(
      <ToolCallBlock
        chrome="row"
        toolName="Edit"
        input={{ file_path: '/repo/src/validators.ts', old_string: 'a\nb', new_string: 'a\nB\nc' }}
        result={{ content: 'The file has been updated.', isError: false }}
      />,
    )

    const head = container.querySelector<HTMLElement>('[data-chat-disclosure="true"]')!
    expect(head.textContent).toContain(t('toolVerb.edit'))
    expect(head.textContent).toContain('validators.ts')
    expect(head.textContent).toContain('+2')
    expect(head.textContent).toContain('−1')
    expect(head.getAttribute('title')).toBe('Edit · /repo/src/validators.ts')

    openRow(container)
    const diff = within(container.querySelector<HTMLElement>('[data-diff-block]')!)
    expect(diff.getByText('+2')).toBeTruthy()
    expect(diff.getByText('−1')).toBeTruthy()
    // The directory gives way first; the file name always stays readable.
    expect(diff.getByText('validators.ts').className).toContain('shrink-0')
    expect(diff.getByTitle('/repo/src/validators.ts')).toBeTruthy()
  })

  it('draws a TodoWrite call as its checklist rather than its JSON', () => {
    const { container } = render(
      <ToolCallBlock
        chrome="row"
        toolName="TodoWrite"
        input={{
          todos: [
            { content: 'Read the form', status: 'completed', activeForm: 'Reading' },
            { content: 'Extract validators', status: 'in_progress', activeForm: 'Extracting' },
            { content: 'Add tests', status: 'pending', activeForm: 'Adding' },
          ],
        }}
        result={{ content: 'Todos have been modified successfully.', isError: false }}
      />,
    )

    const head = container.querySelector<HTMLElement>('[data-chat-disclosure="true"]')!
    expect(head.textContent).toContain(t('toolVerb.updateTodos'))
    expect(head.textContent).not.toContain('TodoWrite')
    expect(head.textContent).toContain(t('tool.itemCountPlural', { count: 3 }))

    openRow(container)
    const items = [...container.querySelectorAll('[data-todo-list] li')]
    expect(items.map((item) => item.getAttribute('data-todo-status'))).toEqual(['completed', 'in_progress', 'pending'])
    expect(items[0]?.querySelector('span')?.className).toContain('line-through')
    expect(container.textContent).not.toContain('activeForm')
    expect(container.textContent).not.toContain('Todos have been modified')
  })

  it('lays grep hits out as file:line plus code, with the match marked', () => {
    const { container } = render(
      <ToolCallBlock
        chrome="row"
        toolName="Grep"
        input={{ pattern: 'EMAIL_RE', output_mode: 'content', '-n': true }}
        result={{ content: 'src/a.ts:3:const EMAIL_RE = /x/\nsrc/b.ts:9:EMAIL_RE.test(v)', isError: false }}
      />,
    )

    const head = container.querySelector<HTMLElement>('[data-chat-disclosure="true"]')!
    expect(head.textContent).toContain(t('toolVerb.search'))
    expect(head.textContent).toContain('EMAIL_RE')
    expect(head.textContent).toContain(`${t('tool.fileCountPlural', { count: 2 })} · ${t('tool.matchCountPlural', { count: 2 })}`)

    openRow(container)
    const hits = container.querySelector<HTMLElement>('[data-search-result]')!
    expect(hits.textContent).toContain('src/a.ts:3')
    expect([...hits.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual(['EMAIL_RE', 'EMAIL_RE'])
    expect(hits.getAttribute('data-fade-top')).toBe('false')
    expect(hits.getAttribute('data-fade-bottom')).toBe('false')
  })

  it('heads a shell call with its exit code, not window decoration', () => {
    const { container } = render(
      <ToolCallBlock
        chrome="row"
        toolName="Bash"
        input={{ command: 'git show HEAD --no-stat', description: 'Show the commit' }}
        result={{ content: 'fatal: unrecognized argument: --no-stat\nExit code 128', isError: true }}
        durationMs={420}
      />,
    )

    openRow(container)
    const terminal = container.querySelector<HTMLElement>('[data-terminal-chrome]')!
    expect(within(terminal).getByText(t('tool.exitCode', { code: 128 }))).toBeTruthy()
    expect(terminal.querySelector('[data-shell-exit]')?.className).toContain('--color-error-container')
    expect(terminal.textContent).toContain('420ms')
    expect(terminal.textContent).toContain('git show HEAD --no-stat')
    // A light theme gets a sunken code ground, never the old black slab.
    expect(terminal.className).toContain('bg-[var(--color-code-bg)]')
    expect(terminal.className).not.toContain('terminal-bg')
  })

  it('reports a successful command as exit 0', () => {
    const { container } = render(
      <ToolCallBlock
        chrome="row"
        toolName="Bash"
        input={{ command: 'ls' }}
        result={{ content: 'a.txt', isError: false }}
      />,
    )
    openRow(container)
    expect(screen.getByText(t('tool.exitCode', { code: 0 })).className).toContain('--color-success-container')
  })

  it('keeps running/recovered nodes calm monochrome and reserves color for waiting and blocking failures', () => {
    const { container, rerender } = render(
      <ToolCallBlock chrome="row" toolName="Bash" input={{ command: 'sleep 1' }} running />,
    )
    const node = () => container.querySelector<HTMLElement>('[data-tool-node]')!
    expect(node().getAttribute('data-tool-node')).toBe('running')
    expect(node().className).toContain('--color-text-tertiary')

    rerender(<ToolCallBlock chrome="row" toolName="Bash" input={{ command: 'sleep 1' }} awaitingApproval />)
    expect(node().getAttribute('data-tool-node')).toBe('waiting')
    expect(node().className).toContain('--color-warning')
    expect(container.textContent).toContain(t('permission.awaitingApproval'))

    // Self-recovered intermediate error: completely monochrome, zero red chrome.
    rerender(
      <ToolCallBlock
        chrome="row"
        toolName="Bash"
        input={{ command: 'sleep 1' }}
        result={{ content: 'boom\nExit code 1', isError: true }}
        errorSeverity="recovered"
      />,
    )
    expect(node().getAttribute('data-tool-node')).toBe('recovered')
    expect(node().className).not.toContain('--color-error')
    expect(container.querySelector('[data-tool-status="recovered"]')?.className).not.toContain('v6c-ring-error')
    openRow(container)
    const recoveredExit = container.querySelector('[data-shell-exit="1"]')
    expect(recoveredExit).toBeTruthy()
    expect(recoveredExit?.className).not.toContain('--color-error')

    // Blocking unrecovered failure: restrained error ink, no red container box.
    rerender(
      <ToolCallBlock
        chrome="row"
        toolName="Bash"
        input={{ command: 'sleep 1' }}
        result={{ content: 'boom\nExit code 1', isError: true }}
        errorSeverity="blocking"
      />,
    )
    expect(node().getAttribute('data-tool-node')).toBe('error')
    expect(node().className).toContain('--color-error')
    expect(node().className).not.toContain('--color-error-container')
  })

  it('renders send_message payload as Markdown instead of raw escaped JSON', () => {
    const { container } = render(
      <ToolCallBlock
        chrome="row"
        toolName="send_message"
        input={{
          Message: '# Audit Report\n\n- Check `src/index.ts`\n- **PASS**',
          Recipient: 'parent-conv-1',
        }}
        result={{ content: 'Message sent to parent-conv-1.', isError: false }}
      />,
    )

    openRow(container)
    const markdownBox = container.querySelector<HTMLElement>('[data-agent-message-markdown]')
    expect(markdownBox).not.toBeNull()
    expect(markdownBox?.getAttribute('data-fade-top')).toBe('false')
    expect(markdownBox?.getAttribute('data-fade-bottom')).toBe('false')
    expect(markdownBox?.querySelector('h1')?.textContent).toBe('Audit Report')
    expect(markdownBox?.querySelector('code')?.textContent).toBe('src/index.ts')
    expect(markdownBox?.querySelector('strong')?.textContent).toBe('PASS')
    // Remaining metadata (Recipient) stays visible without duplicating raw Message text in JSON
    expect(container.textContent).toContain('parent-conv-1')
    expect(container.textContent).not.toContain('# Audit Report\\n\\n')
  })

  it('disables edge-fade masks on short non-overflowing bash output and updates fades on scroll (#2084)', () => {
    const { container } = render(
      <ToolCallBlock
        chrome="row"
        toolName="Bash"
        input={{
          command: "gh release view -R upx/upx --json tagName,assets --jq '{tag: .tagName, windows: [.assets[].name]}'",
        }}
        result={{
          content: 'Exit code 127\n/usr/bin/bash: line 1: gh: command not found',
          isError: true,
        }}
        errorSeverity="recovered"
      />,
    )

    openRow(container)
    const output = container.querySelector<HTMLElement>('[data-shell-output]')!
    expect(output).toBeTruthy()
    expect(output.className).toContain('scroll-edge-fade')
    // Non-overflowing 2-line output must not sit under top/bottom transparent masks.
    expect(output.getAttribute('data-fade-top')).toBe('false')
    expect(output.getAttribute('data-fade-bottom')).toBe('false')

    // Simulate overflowing output scrolling from top -> middle -> bottom.
    let scrollTop = 0
    Object.defineProperty(output, 'clientHeight', { configurable: true, get: () => 420 })
    Object.defineProperty(output, 'scrollHeight', { configurable: true, get: () => 960 })
    Object.defineProperty(output, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => { scrollTop = value },
    })

    fireEvent.scroll(output)
    expect(output.getAttribute('data-fade-top')).toBe('false')
    expect(output.getAttribute('data-fade-bottom')).toBe('true')

    scrollTop = 180
    fireEvent.scroll(output)
    expect(output.getAttribute('data-fade-top')).toBe('true')
    expect(output.getAttribute('data-fade-bottom')).toBe('true')

    scrollTop = 540
    fireEvent.scroll(output)
    expect(output.getAttribute('data-fade-top')).toBe('true')
    expect(output.getAttribute('data-fade-bottom')).toBe('false')
  })

  it('wraps long bash commands with anywhere-wrap and min-w-0 containers so nothing clips horizontally (#2084)', () => {
    const longCommand = "gh release view -R upx/upx --json tagName,assets --jq '{tag:.tagName,windows:[.assets[].name|select(test(\"win64\"))]}'"
    const { container } = render(
      <ToolCallBlock
        chrome="row"
        toolName="Bash"
        input={{ command: longCommand }}
        result={{ content: 'ok', isError: false }}
      />,
    )

    openRow(container)
    const terminal = container.querySelector<HTMLElement>('[data-terminal-chrome]')!
    const commandEl = container.querySelector<HTMLElement>('[data-shell-command]')!
    const outputEl = container.querySelector<HTMLElement>('[data-shell-output]')!

    expect(terminal.className).toContain('min-w-0')
    expect(commandEl.textContent).toContain(longCommand)
    expect(commandEl.className).toContain('whitespace-pre-wrap')
    expect(commandEl.className).toContain('break-words')
    expect(commandEl.className).toContain('wrap-anywhere')
    expect(commandEl.className).not.toContain('[overflow-wrap:anywhere]')
    expect(commandEl.className).toContain('min-w-0')
    expect(commandEl.className).not.toContain('truncate')
    expect(commandEl.className).not.toContain('whitespace-nowrap')
    expect(outputEl.className).toContain('wrap-anywhere')
    expect(outputEl.className).not.toContain('[overflow-wrap:anywhere]')
    expect(outputEl.className).toContain('min-w-0')
  })

  it('re-syncs edge-fade state when toggling ShellTerminal show-more / show-less output (#2084)', () => {
    const lines = Array.from({ length: 30 }, (_, index) => `line-${index + 1}`).join('\n')
    const { container } = render(
      <ToolCallBlock
        chrome="row"
        toolName="Bash"
        input={{ command: 'seq 30' }}
        result={{ content: lines, isError: false }}
      />,
    )

    openRow(container)
    const output = container.querySelector<HTMLElement>('[data-shell-output]')!
    let clientHeight = 240
    let scrollHeight = 240
    let scrollTop = 0
    Object.defineProperty(output, 'clientHeight', { configurable: true, get: () => clientHeight })
    Object.defineProperty(output, 'scrollHeight', { configurable: true, get: () => scrollHeight })
    Object.defineProperty(output, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => { scrollTop = value },
    })

    // Collapsed 12-line window fits without scrolling -> no fade masks.
    expect(output.getAttribute('data-fade-top')).toBe('false')
    expect(output.getAttribute('data-fade-bottom')).toBe('false')

    // Expanding to all 30 lines overflows max-h-[420px] -> bottom fade enables synchronously.
    clientHeight = 420
    scrollHeight = 700
    fireEvent.click(screen.getByRole('button', { name: /18 more lines/ }))
    expect(output.getAttribute('data-fade-top')).toBe('false')
    expect(output.getAttribute('data-fade-bottom')).toBe('true')

    // Collapsing back to 12 lines clears overflow -> both fade masks turn off.
    clientHeight = 240
    scrollHeight = 240
    scrollTop = 0
    fireEvent.click(screen.getByRole('button', { name: /Show less/ }))
    expect(output.getAttribute('data-fade-top')).toBe('false')
    expect(output.getAttribute('data-fade-bottom')).toBe('false')
  })

  it('drives edge-fade dynamically inside ToolCallGroup agent result modal (#2084)', () => {
    const agentCall = {
      id: 'msg-agent-1',
      type: 'tool_use' as const,
      toolUseId: 'tool-agent-1',
      toolName: 'Agent',
      input: { description: 'Audit build output', prompt: 'Check build' },
      timestamp: 1000,
    }
    const agentResult = {
      id: 'msg-agent-res-1',
      type: 'tool_result' as const,
      toolUseId: 'tool-agent-1',
      content: 'All checks passed cleanly.',
      isError: false,
      timestamp: 2000,
    }
    const { container } = render(
      <ToolCallGroup
        toolCalls={[agentCall]}
        resultMap={new Map([[agentCall.toolUseId, agentResult]])}
        childToolCallsByParent={new Map()}
        agentTaskNotifications={{}}
      />,
    )

    openRow(container)
    fireEvent.click(screen.getByRole('button', { name: t('agentStatus.viewResult') }))
    const modalScroller = document.querySelector<HTMLElement>('[role="dialog"] .scroll-edge-fade')!
    expect(modalScroller).toBeTruthy()
    expect(modalScroller.getAttribute('data-fade-top')).toBe('false')
    expect(modalScroller.getAttribute('data-fade-bottom')).toBe('false')

    let scrollTop = 0
    Object.defineProperty(modalScroller, 'clientHeight', { configurable: true, get: () => 500 })
    Object.defineProperty(modalScroller, 'scrollHeight', { configurable: true, get: () => 1200 })
    Object.defineProperty(modalScroller, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => { scrollTop = value },
    })

    fireEvent.scroll(modalScroller)
    expect(modalScroller.getAttribute('data-fade-top')).toBe('false')
    expect(modalScroller.getAttribute('data-fade-bottom')).toBe('true')

    scrollTop = 700
    fireEvent.scroll(modalScroller)
    expect(modalScroller.getAttribute('data-fade-top')).toBe('true')
    expect(modalScroller.getAttribute('data-fade-bottom')).toBe('false')
  })

  it('surfaces fuller file paths, Bash commands, search scopes, and TodoWrite progress when detailed is enabled', () => {
    const { container: bashRow } = render(
      <ToolCallBlock
        chrome="row"
        detailed
        toolName="Bash"
        input={{ description: 'Run unit tests', command: 'bun run test -- ActivityGroup.test.tsx' }}
        result={{ content: 'ok', isError: false }}
      />,
    )
    const bashHead = bashRow.querySelector<HTMLElement>('[data-chat-disclosure="true"]')!
    expect(bashHead.textContent).toContain('Run unit tests')
    expect(bashHead.textContent).toContain('bun run test -- ActivityGroup.test.tsx')

    const { container: readRow } = render(
      <ToolCallBlock
        chrome="row"
        detailed
        toolName="Read"
        input={{ file_path: '/repo/desktop/src/components/chat/ActivityGroup.tsx', offset: 100, limit: 80 }}
        result={{ content: 'line1\nline2', isError: false }}
      />,
    )
    expect(readRow.querySelector('[data-chat-disclosure="true"]')?.textContent).toContain(
      'chat/ActivityGroup.tsx:100-179',
    )

    const { container: grepRow } = render(
      <ToolCallBlock
        chrome="row"
        detailed
        toolName="Grep"
        input={{ pattern: 'ThinkingBlock', path: '/repo/desktop/src/components/chat', glob: '*.tsx' }}
        result={{ content: 'src/a.ts:1:ThinkingBlock', isError: false }}
      />,
    )
    expect(grepRow.querySelector('[data-chat-disclosure="true"]')?.textContent).toContain(
      'ThinkingBlock · components/chat · *.tsx',
    )

    const { container: todoRow } = render(
      <ToolCallBlock
        chrome="row"
        detailed
        toolName="TodoWrite"
        input={{
          todos: [
            { content: 'Add store', status: 'completed' },
            { content: 'Wire settings UI', status: 'in_progress' },
          ],
        }}
        result={{ content: 'ok', isError: false }}
      />,
    )
    expect(todoRow.querySelector('[data-chat-disclosure="true"]')?.textContent).toContain(
      '1/2 · Wire settings UI',
    )
  })

  it('auto-expands AgentToolGroup in detailed mode so dispatched subagents are visible without clicking', () => {
    useActivityDisplayModeStore.setState({ mode: 'detailed' })
    const agentCall = {
      id: 'agent-detailed-1',
      type: 'tool_use' as const,
      toolUseId: 'tool-agent-detailed-1',
      toolName: 'Agent',
      input: { description: 'Audit persistence migrations', subagent_type: 'research' },
      timestamp: 1000,
    }
    render(
      <ToolCallGroup
        toolCalls={[agentCall]}
        resultMap={new Map()}
        childToolCallsByParent={new Map()}
        agentTaskNotifications={{}}
      />,
    )

    expect(screen.getByText('Audit persistence migrations')).toBeTruthy()
    expect(screen.getByText('research')).toBeTruthy()
  })
})
