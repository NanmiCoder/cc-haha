import { useTabStore } from '@/stores/tabStore'
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const openPreviewLink = vi.hoisted(() => vi.fn(() => true))
vi.mock('../../lib/openPreviewLink', () => ({ openPreviewLink }))

const copyTextToClipboard = vi.hoisted(() => vi.fn().mockResolvedValue(true))
vi.mock('@/lib/clipboard', () => ({ copyTextToClipboard }))

import { UserMessage, type UserMessageEditAction } from './UserMessage'
import { withAgentTeamRequest } from '../../lib/agentTeamRequest'
import { withBrowserUseRequest } from '../../lib/browserUseRequest'
import { useCapabilityCatalogStore } from '../../stores/capabilityCatalogStore'
import { useSettingsStore } from '../../stores/settingsStore'

function makeEditAction(overrides: Partial<UserMessageEditAction> = {}): UserMessageEditAction {
  return {
    label: 'Edit and resend',
    editing: false,
    submitting: false,
    disabled: false,
    getDraft: () => ({ text: 'A prompt', attachments: [], sessionReferences: [] }),
    onStart: vi.fn(),
    onCancel: vi.fn(),
    onDraftChange: vi.fn(),
    onSubmit: vi.fn(),
    ...overrides,
  }
}

function bubbleOf(container: HTMLElement): HTMLElement {
  const bubble = container.querySelector<HTMLElement>('[data-message-body="user"]')
  if (!bubble) throw new Error('user message bubble not found')
  return bubble
}

describe('UserMessage', () => {
  it('keeps a teammate Markdown file reference parsed through the click callback', () => {
    render(<UserMessage sessionId="s1" content="[open](docs/literal%2520name.md:7)" teammateFrom="reviewer" />)
    fireEvent.click(screen.getByRole('link', { name: 'open' }))
    expect(openPreviewLink).toHaveBeenCalledWith({ path: 'docs/literal%20name.md', line: 7 }, 's1')
  })

  afterEach(() => {
    useSettingsStore.setState({ locale: 'en' })
    openPreviewLink.mockClear().mockReturnValue(true)
  })

  it('places edit beside copy and fork in the existing hover and keyboard-focus action row', () => {
    useSettingsStore.setState({ locale: 'en' })
    const editAction = makeEditAction()
    const { container } = render(<UserMessage content="A prompt" branchAction={{ label: 'Fork', onBranch: vi.fn() }} editAction={editAction} />)
    const button = screen.getByRole('button', { name: 'Edit and resend' })
    const actions = button.closest('[data-message-actions]')
    expect(actions).toBeTruthy()
    expect(actions?.className).toContain('opacity-0')
    expect(actions?.className).toContain('group-hover:opacity-100')
    expect(actions?.className).toContain('group-focus-within:opacity-100')
    // Hung under the bubble with no layout height, so revealing it never shifts
    // the transcript. It must stay in flow inside the hover shell (see
    // MessageActionBar.overlay.test.tsx for why, #1616).
    expect(actions?.getAttribute('data-placement')).toBe('overlay')
    expect(actions?.className).toContain('h-0')
    expect(actions?.className).not.toMatch(/(^|\s)(absolute|fixed)(\s|$)/)
    expect(actions?.parentElement?.getAttribute('data-message-shell')).toBe('user')
    expect(container.querySelectorAll('[data-message-actions]')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Fork' }).closest('[data-message-actions]')).toBe(actions)
    expect(button.textContent).toBe('')
    button.focus()
    expect(document.activeElement).toBe(button)
    fireEvent.click(button)
    expect(editAction.onStart).toHaveBeenCalledOnce()
  })

  it('replaces the bubble with the inline editor while editing, seeded from the saved draft', () => {
    useSettingsStore.setState({ locale: 'en' })
    const editAction = makeEditAction({
      editing: true,
      getDraft: () => ({ text: 'Draft kept by the list', attachments: [], sessionReferences: [] }),
    })
    const { container } = render(<UserMessage content="Original prompt" editAction={editAction} />)

    expect(container.querySelector('[data-message-body="user"]')).toBeNull()
    expect(container.querySelector('[data-message-actions]')).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Edited message' }).textContent).toBe('Draft kept by the list')
  })

  it('offers edit on an attachment-only prompt, which has no text to copy', () => {
    useSettingsStore.setState({ locale: 'en' })
    render(
      <UserMessage
        content=""
        attachments={[{ type: 'image', name: 'shot.png', data: 'data:image/png;base64,AAAA' }]}
        editAction={makeEditAction()}
      />,
    )

    expect(screen.getByRole('button', { name: 'Edit and resend' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Copy prompt' })).toBeNull()
  })

  it('never offers edit on a teammate message', () => {
    useSettingsStore.setState({ locale: 'en' })
    render(<UserMessage content="Do the review" teammateFrom="reviewer" editAction={makeEditAction()} />)

    expect(screen.queryByRole('button', { name: 'Edit and resend' })).toBeNull()
  })

  it('keeps long URLs inside the message bubble', () => {
    const longUrl = `https://cn.bing.com/search?q=${'encoded'.repeat(60)}`

    const { container } = render(<UserMessage content={longUrl} />)

    const shell = container.querySelector('[data-message-shell="user"]')
    const bubble = bubbleOf(container)

    expect(shell?.className).toContain('min-w-0')
    expect(bubble.className).toContain('min-w-0')
    expect(bubble.className).toContain('max-w-full')
    expect(bubble.className).toContain('whitespace-pre-wrap')
    expect(bubble.style.overflowWrap).toBe('anywhere')
    expect(bubble.style.wordBreak).toBe('break-word')
    // The long text now lives in the anchor, so it has to wrap there too.
    expect(screen.getByRole('link', { name: longUrl }).className).toContain('[overflow-wrap:anywhere]')
  })

  // The copy label was a hardcoded "Copy prompt" literal, so it stayed English
  // under every locale. English is also what `chat.copyPrompt` resolves to, so
  // only a non-English locale can tell the wiring from the old literal.
  it('translates the copy action label instead of hardcoding English', () => {
    useSettingsStore.setState({ locale: 'zh' })

    render(<UserMessage content="把这条复制走" />)

    expect(screen.getByRole('button', { name: '复制提示词' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Copy prompt' })).toBeNull()
  })
})

// #1145. The prompt bubble rendered raw text, so a URL the user typed (or pasted
// back from an earlier reply) could never be clicked — the only clickable copy
// lived in the assistant's output card.
describe('UserMessage bare-URL linkify', () => {
  afterEach(() => {
    openPreviewLink.mockClear().mockReturnValue(true)
  })

  it('turns a bare URL into a link and leaves the prose as text', () => {
    const { container } = render(
      <UserMessage sessionId="s1" content={'把 http://localhost:3000 的样式改一下'} />,
    )

    const link = screen.getByRole('link', { name: 'http://localhost:3000' })
    expect(link.getAttribute('href')).toBe('http://localhost:3000')
    expect(bubbleOf(container).textContent).toBe('把 http://localhost:3000 的样式改一下')
  })

  it('stops the href at CJK punctuation', () => {
    render(<UserMessage sessionId="s1" content={'看看 http://localhost:5173，是不是白屏'} />)

    const link = screen.getByRole('link', { name: 'http://localhost:5173' })
    expect(link.getAttribute('href')).toBe('http://localhost:5173')
  })

  it('routes the click through the shared preview-link handler', () => {
    render(<UserMessage sessionId="s1" content={'打开 http://localhost:3000'} />)

    fireEvent.click(screen.getByRole('link', { name: 'http://localhost:3000' }))
    expect(openPreviewLink).toHaveBeenCalledWith('http://localhost:3000', 's1')
  })

  it.each([
    ['https://example.com:443/page?q=a%2Fb#heading', false],
    ['http://localhost:3000?mode=preview#result', false],
    ['http://localhost:3000/app#result', true],
  ])('copies the exact user-message href %s (Markdown: %s)', async (href, renderMarkdown) => {
    useSettingsStore.setState({ locale: 'en' })
    copyTextToClipboard.mockClear()
    const content = renderMarkdown ? `[Preview](${href})` : `Open ${href}`
    render(<UserMessage sessionId="s1" content={content} renderMarkdown={renderMarkdown} />)
    const link = screen.getByRole('link', { name: renderMarkdown ? 'Preview' : href })
    expect(link.getAttribute('href')).toBe(href)
    expect(fireEvent.contextMenu(link)).toBe(false)

    const copy = await screen.findByRole('menuitem', { name: 'Copy link' })
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'In-app browser', 'System browser', 'Copy link',
    ])
    expect(screen.getByRole('separator')).toBeTruthy()
    fireEvent.click(copy)
    expect(copyTextToClipboard).toHaveBeenCalledExactlyOnceWith(href)
    expect(openPreviewLink).not.toHaveBeenCalled()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('leaves the native context menu alone on plain text', () => {
    const { container } = render(<UserMessage sessionId="s1" content="Just a prompt" />)
    expect(fireEvent.contextMenu(bubbleOf(container))).toBe(true)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('falls back to the anchor default when there is no session', () => {
    render(<UserMessage content={'打开 http://localhost:3000'} />)

    const link = screen.getByRole('link', { name: 'http://localhost:3000' })
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noreferrer noopener')

    fireEvent.click(link)
    expect(openPreviewLink).not.toHaveBeenCalled()
  })

  // Prompts are literal text: linkifying must not smuggle in markdown parsing.
  it('does not render markdown syntax in the prompt', () => {
    const content = '改一下 **bold** 和 `code`，还有 # 标题 与 [x](y)'
    const { container } = render(<UserMessage sessionId="s1" content={content} />)

    const bubble = bubbleOf(container)
    expect(bubble.textContent).toBe(content)
    expect(bubble.querySelector('strong')).toBeNull()
    expect(bubble.querySelector('code')).toBeNull()
    expect(bubble.querySelector('h1')).toBeNull()
    expect(bubble.querySelectorAll('a')).toHaveLength(0)
  })

  it('preserves line breaks around a linkified URL', () => {
    const content = '第一行\n打开 http://localhost:3000\n第三行'
    const { container } = render(<UserMessage sessionId="s1" content={content} />)

    expect(bubbleOf(container).textContent).toBe(content)
    expect(screen.getByRole('link', { name: 'http://localhost:3000' })).toBeTruthy()
  })

  it('renders no link when the prompt has no URL', () => {
    const { container } = render(<UserMessage sessionId="s1" content={'把样式改一下'} />)
    expect(container.querySelectorAll('a')).toHaveLength(0)
  })

  it('attributes a teammate turn and left-aligns it away from the user bubble', () => {
    const { container } = render(
      <UserMessage content="Review the auth diff." teammateFrom="team-lead" />,
    )

    const shell = container.querySelector('[data-message-shell="teammate"]')
    expect(shell).toBeTruthy()
    expect(shell?.getAttribute('data-teammate-from')).toBe('team-lead')
    // Attribution is the point: an unlabelled bubble reads as the operator.
    expect(shell?.textContent).toContain('team-lead')
    expect(shell?.textContent).toContain('teammate message')

    // A teammate turn must not reuse the user's right-aligned bubble, and must
    // not offer branching — the operator did not author it.
    expect(container.querySelector('[data-message-shell="user"]')).toBeNull()
    expect(container.querySelector('[data-message-body="user"]')).toBeNull()
    expect(container.querySelector('[data-message-body="teammate"]')).toBeTruthy()
    expect(container.firstElementChild?.className).toContain('justify-start')
  })

  it('renders teammate communication as markdown inside a quiet neutral card', () => {
    const { container } = render(
      <UserMessage
        content={'**Critical** findings:\n\n- Review `src/auth.ts`\n- Keep replay protection\n\n[Open report](http://localhost:3000/report)'}
        teammateFrom="security-reviewer"
        sessionId="s1"
      />,
    )

    const body = container.querySelector<HTMLElement>('[data-message-body="teammate"]')
    expect(body?.querySelector('strong')?.textContent).toBe('Critical')
    expect(body?.querySelector('code')?.textContent).toBe('src/auth.ts')
    expect(body?.querySelectorAll('li')).toHaveLength(2)
    fireEvent.click(screen.getByRole('link', { name: 'Open report' }))
    expect(openPreviewLink).toHaveBeenCalledWith('http://localhost:3000/report', 's1')

    // The old full-height brand border dominated long reports. A complete
    // neutral outline keeps the card edge legible without repeating identity.
    expect(body?.className).not.toContain('border-l-2')
    expect(body?.className).toContain('border-[var(--color-border)]')
  })

  it('uses the teammate character supplied by the Agent Teams identity map', () => {
    render(
      <UserMessage
        content="Review the auth diff."
        teammateFrom="team-lead"
        teammateAvatarSrc="/agent-teams/team-lead.png"
        teammateAvatarKey="team-lead"
        teammateAccent="var(--color-brand)"
      />,
    )

    const avatar = screen.getByTestId('teammate-message-avatar')
    expect(avatar.getAttribute('data-avatar-key')).toBe('team-lead')
    expect(avatar.querySelector('img')?.getAttribute('src')).toBe('/agent-teams/team-lead.png')
    expect(avatar.querySelector('span')?.style.background).toBe('var(--color-brand)')
  })

  it('keeps an ordinary prompt in the right-aligned user bubble', () => {
    const { container } = render(<UserMessage content="Review the auth diff." />)

    expect(container.querySelector('[data-message-shell="teammate"]')).toBeNull()
    expect(bubbleOf(container).textContent).toBe('Review the auth diff.')
    expect(bubbleOf(container).className).toContain('rounded-[var(--radius-xl)]')
    expect(bubbleOf(container).className).toContain('rounded-br-[var(--radius-xs)]')
    expect(bubbleOf(container).className).toContain('bg-[var(--color-surface-user-msg)]')
    expect(bubbleOf(container).className).not.toContain('shadow-[var(--glass-rim),var(--shadow-card)]')
    expect(container.querySelector('[data-message-shell="user"]')?.className).toContain('max-w-[80%]')
    expect(container.firstElementChild?.className).toContain('justify-end')
  })

  it('tightens facing inner corners on consecutive user bubbles', () => {
    const { container } = render(
      <UserMessage content="Follow-up note" consecutiveBefore consecutiveAfter />,
    )

    const bubble = bubbleOf(container)
    expect(bubble.className).toContain('rounded-tr-[var(--radius-sm)]')
    expect(bubble.className).toContain('rounded-br-[var(--radius-xs)]')
  })

  it('renders Markdown when renderMarkdown is enabled while keeping default operator prompts literal', () => {
    const prompt = 'For EACH PR:\n\n1. Run `gh pr view <N>`\n2. Classify as **RECOMMEND_MERGE**'

    const { container: plainContainer } = render(<UserMessage content={prompt} />)
    expect(bubbleOf(plainContainer).querySelector('code')).toBeNull()
    expect(bubbleOf(plainContainer).querySelector('strong')).toBeNull()

    const { container: mdContainer } = render(<UserMessage content={prompt} renderMarkdown />)
    expect(bubbleOf(mdContainer).querySelector('code')?.textContent).toBe('gh pr view <N>')
    expect(bubbleOf(mdContainer).querySelector('strong')?.textContent).toBe('RECOMMEND_MERGE')
    expect(bubbleOf(mdContainer).querySelectorAll('li')).toHaveLength(2)
  })
})

it('opens the exact referenced conversation from a source chip', () => {
  const open = vi.spyOn(useTabStore.getState(), 'openTab')
  render(<UserMessage content="Use @Review" sessionReferences={[{ sessionId: 'prior' }]} />)
  fireEvent.click(screen.getByRole('button', { name: 'Open session prior' }))
  expect(open).toHaveBeenCalledWith('prior', 'prior')
  open.mockRestore()
})

it('labels a collaboration delivery with its source session above a normal user bubble', () => {
  const open = vi.spyOn(useTabStore.getState(), 'openTab')
  const { container } = render(
    <UserMessage content="只读发现：#1335 未复现" collaboration={{ sourceSessionId: 'root-1', messageId: 'm-1' }} />,
  )

  const label = screen.getByRole('button', { name: 'Sent by root-1 from another session' })
  fireEvent.click(label)
  expect(open).toHaveBeenCalledWith('root-1', 'root-1')
  // Codex parity: the payload stays an ordinary right-aligned user bubble, not a panel row.
  expect(container.firstElementChild?.className).toContain('justify-end')
  expect(bubbleOf(container).textContent).toBe('只读发现：#1335 未复现')
  open.mockRestore()
})

describe('UserMessage capability pills', () => {
  const SKILL = 'Use the Skill tool with skill: "frontend-design" for this request.'
  const TEAM_MODEL_CONTENT = withAgentTeamRequest(`${SKILL} 做个落地页`)

  afterEach(() => {
    useSettingsStore.setState({ locale: 'en' })
    useCapabilityCatalogStore.setState({ entries: {} })
  })

  function pills(container: HTMLElement) {
    return [...bubbleOf(container).querySelectorAll('[data-user-message-pill]')]
      .map((pill) => `${pill.getAttribute('data-user-message-pill')}:${pill.textContent}`)
  }

  it('shows the Agent Team switch as a read-only chip above the bubble', () => {
    useSettingsStore.setState({ locale: 'en' })
    const { container } = render(<UserMessage content="@frontend-design 做个落地页" modelContent={TEAM_MODEL_CONTENT} />)
    const chip = screen.getByTestId('agent-team-chip')
    expect(chip.textContent).toBe('Agent Teams')
    expect(bubbleOf(container).contains(chip)).toBe(false)
    expect(screen.queryByRole('button', { name: 'Remove Agent Teams' })).toBeNull()
  })

  it('shows Browser Use as a read-only target pill above the bubble alongside other capabilities', () => {
    useSettingsStore.setState({ locale: 'en' })
    const modelContent = withAgentTeamRequest(withBrowserUseRequest(`${SKILL} 打开 modeldial.com`, 'workspace'))
    const { container } = render(<UserMessage content="@frontend-design 打开 modeldial.com" modelContent={modelContent} />)

    const browserPill = screen.getByTestId('browser-use-target-pill')
    expect(browserPill.textContent).toContain('Browser')
    expect(browserPill.textContent).toContain('Workspace')
    expect(bubbleOf(container).contains(browserPill)).toBe(false)
    expect(browserPill.querySelector('button')).toBeNull()
    expect(screen.getByTestId('agent-team-chip').textContent).toBe('Agent Teams')
    expect(pills(container)).toEqual(['skill:@frontend-design'])
    expect(bubbleOf(container).textContent).toBe('@frontend-design 打开 modeldial.com')
    expect(bubbleOf(container).textContent).not.toContain('browser-use-request')
  })

  it('renders a live pill and its reloaded copy the same way', () => {
    // Live: the bubble text is the composer projection, the model text the sentence.
    const live = render(<UserMessage content="@Frontend Design 做个落地页" modelContent={TEAM_MODEL_CONTENT} />)
    // Reload: history keeps the sentence in the text (no team block, no modelContent).
    const reloaded = render(<UserMessage content={`${SKILL} 做个落地页`} />)
    for (const { container } of [live, reloaded]) {
      expect(pills(container)).toEqual(['skill:@frontend-design'])
      expect(bubbleOf(container).textContent).toBe('@frontend-design 做个落地页')
      expect(bubbleOf(container).textContent).not.toContain('Use the Skill tool')
    }
    expect(reloaded.container.querySelector('[data-testid="agent-team-chip"]')).toBeNull()
  })

  it('names a pill the way the composer showed it, brand icon included', () => {
    const PLUGIN = 'Use the enabled plugin "amap@official" for this request. Available skill identities: []. '
      + 'MCP server identities: ["plugin:amap:maps"]. Invoke skills using the Skill tool and use only tools currently '
      + 'available from these servers. If unavailable or authentication is required, report that; do not install or authenticate automatically.'
    useCapabilityCatalogStore.getState().remember([
      { kind: 'plugin', id: 'amap@official', name: 'amap', displayName: '高德地图', description: '', source: 'amap@official', icon: '/connectors/amap.svg', modelText: PLUGIN },
      { kind: 'skill', id: 'frontend-design', name: 'frontend-design', displayName: 'Frontend Design', description: '', source: 'skills', modelText: SKILL },
    ])
    // Live (composer projection + model text) and reloaded (sentence only) agree.
    const live = render(<UserMessage content="@Frontend Design 用 @高德地图 查路线" modelContent={`${SKILL} 用 ${PLUGIN} 查路线`} />)
    const reloaded = render(<UserMessage content={`${SKILL} 用 ${PLUGIN} 查路线`} />)
    for (const { container } of [live, reloaded]) {
      expect(pills(container)).toEqual(['skill:@Frontend Design', 'plugin:@高德地图'])
      const brand = bubbleOf(container).querySelector('[data-user-message-pill="plugin"] img')
      expect(brand?.getAttribute('src')).toMatch(/connectors\/amap\.svg$/)
    }
  })

  it('marks a leading slash command inside the bubble', () => {
    const { container } = render(<UserMessage content="/commit 只提交 docs" />)
    expect(pills(container)).toEqual(['command:/commit'])
    expect(bubbleOf(container).textContent).toBe('/commit 只提交 docs')
  })

  it('leaves a plain prompt as plain text', () => {
    const { container } = render(<UserMessage content="分析最近一个版本的commit" />)
    expect(pills(container)).toEqual([])
    expect(screen.queryByTestId('agent-team-chip')).toBeNull()
  })

  it('shows the Agent Team chip for Antigravity + menu /swarm sends without duplicating when /swarm was typed', () => {
    useSettingsStore.setState({ locale: 'en' })
    const armed = render(<UserMessage content="Parallel code audit" modelContent="/swarm Parallel code audit" />)
    expect(armed.container.querySelector('[data-testid="agent-team-chip"]')?.textContent).toBe('Agent Teams')
    expect(bubbleOf(armed.container).textContent).toBe('Parallel code audit')

    const typed = render(<UserMessage content="/swarm Parallel code audit" modelContent="/swarm Parallel code audit" />)
    expect(typed.container.querySelector('[data-testid="agent-team-chip"]')).toBeNull()
    expect(pills(typed.container)).toEqual(['command:/swarm'])
  })
})
