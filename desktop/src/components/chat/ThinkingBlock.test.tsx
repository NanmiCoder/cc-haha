import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'

import { ThinkingBlock, thinkingPreview } from './ThinkingBlock'
import { thinkingTailLines } from './thinkingPreview'
import { useActivityDisplayModeStore } from '../../stores/activityDisplayModeStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { clearDisclosureMemory } from '../../lib/disclosureMemory'

describe('thinkingPreview', () => {
  it('follows the tail while streaming so the row says what it is thinking now', () => {
    const content = 'Diagnosis complete:\nlint is clean\nnow checking the retry path'
    expect(thinkingPreview(content, { streaming: true })).toBe('now checking the retry path')
  })

  it('settles back onto the opening line once the block is done', () => {
    const content = 'The user ran the lifecycle suite and hit real failures.\nSo I will reset #7.'
    expect(thinkingPreview(content)).toBe('The user ran the lifecycle suite and hit real failures.')
  })

  it('skips an opening that is only a heading for what follows', () => {
    // `Diagnosis complete:` is the one line in the block that carries nothing.
    expect(thinkingPreview('Diagnosis complete:\nlint is clean, 2 files left')).toBe('lint is clean, 2 files left')
  })

  it('keeps a long opening that merely happens to end in a colon', () => {
    const content = 'The user wants me to handle GitHub issue #498 about the new KS signature, specifically:\n1. read the issue'
    expect(thinkingPreview(content)).toBe(
      'The user wants me to handle GitHub issue #498 about the new KS signature, specifically:',
    )
  })

  it('keeps a bare heading when it is all there is', () => {
    expect(thinkingPreview('Diagnosis complete:')).toBe('Diagnosis complete:')
  })
})

describe('ThinkingBlock', () => {
  beforeEach(() => {
    useSettingsStore.setState({ locale: 'zh' })
    useActivityDisplayModeStore.setState({ mode: 'compact' })
  })

  afterEach(() => {
    cleanup()
    useSettingsStore.setState({ locale: 'zh' })
    useActivityDisplayModeStore.setState({ mode: 'compact' })
  })

  it('shows the in-progress label while thinking is active', () => {
    render(<ThinkingBlock content="reasoning..." isActive />)
    const toggle = screen.getByRole('button', { expanded: false })
    expect(toggle).toHaveTextContent('思考中')
    expect(toggle).not.toHaveTextContent('已思考')
  })

  it('shows the done label once thinking has completed', () => {
    render(<ThinkingBlock content="reasoning..." isActive={false} />)
    expect(screen.getByRole('button')).toHaveTextContent('已思考')
    expect(screen.getByRole('button')).not.toHaveTextContent('思考中')
  })

  it('defaults to the done label when isActive is omitted', () => {
    render(<ThinkingBlock content="reasoning..." />)
    expect(screen.getByRole('button')).toHaveTextContent('已思考')
  })

  it('localizes both labels in English', () => {
    useSettingsStore.setState({ locale: 'en' })
    const { rerender } = render(<ThinkingBlock content="reasoning..." isActive />)
    expect(screen.getByRole('button', { expanded: false })).toHaveTextContent('Thinking')
    rerender(<ThinkingBlock content="reasoning..." isActive={false} />)
    expect(screen.getByRole('button', { expanded: false })).toHaveTextContent('Thought')
  })

  it('draws a quiet borderless row whose chevron turns and reveals a flush edge-faded body when open', () => {
    const { container } = render(<ThinkingBlock content={'Checking the retry path first'} />)
    const row = screen.getByRole('button')
    expect(container.querySelector('.italic')).toBeNull()
    expect(container.querySelector('style')).toBeNull()
    expect(row.className).toContain('codex-work-row')
    expect(row.textContent).not.toMatch(/[▸▾]/)
    // No noisy live tail preview in the collapsed row.
    expect(screen.queryByText('Checking the retry path first')).toBeNull()
    const chevron = row.querySelector('.lucide-chevron-right')
    expect(chevron).not.toBeNull()
    expect(chevron).not.toHaveClass('rotate-90')

    fireEvent.click(row)

    expect(row.querySelector('.lucide-chevron-right')).toHaveClass('rotate-90')
    const expandedBody = container.querySelector('[data-thinking-content="expanded"]')
    expect(expandedBody).not.toBeNull()
    expect(expandedBody).toHaveClass('codex-edge-fade', 'max-h-[8.75rem]')
    expect(expandedBody).not.toHaveClass('border-l')
    expect(expandedBody?.textContent).toContain('Checking the retry path first')
  })

  it('applies subtle shimmer only while thinking is active', () => {
    const { rerender } = render(<ThinkingBlock content="reasoning..." isActive />)
    expect(screen.getByText('思考中')).toHaveClass('codex-shimmer-text')
    rerender(<ThinkingBlock content="reasoning..." isActive={false} durationLabel="4s" />)
    expect(screen.getByText('已思考 · 4s')).not.toHaveClass('codex-shimmer-text')
  })

  it('leaves settled segments untouched while an expanded block streams', () => {
    // One renderer over the whole text re-parsed all of it on every delta, so a
    // long deliberation starved the paste or keystroke that arrived during it
    // (#1508). The settled segments must keep their DOM; only the tail changes.
    const paragraph = (index: number) => `Paragraph ${index}: ${'reasoning about the request '.repeat(40)}`.trim()
    const settled = Array.from({ length: 4 }, (_, index) => paragraph(index + 1)).join('\n\n')
    const before = `${settled}\n\nStill thinking about`
    const { container, rerender } = render(<ThinkingBlock content={before} isActive />)
    fireEvent.click(screen.getByRole('button', { expanded: false }))
    const body = container.querySelector('[data-thinking-content="expanded"]')!
    const segmentsBefore = Array.from(body.querySelectorAll('.markdown-prose'))
    expect(segmentsBefore.length).toBeGreaterThan(1)
    const settledHtmlBefore = segmentsBefore.slice(0, -1).map((segment) => segment.innerHTML)

    rerender(<ThinkingBlock content={`${before} the retry path`} isActive />)

    const segmentsAfter = Array.from(body.querySelectorAll('.markdown-prose'))
    expect(segmentsAfter).toHaveLength(segmentsBefore.length)
    segmentsBefore.slice(0, -1).forEach((segment, index) => expect(segmentsAfter[index]).toBe(segment))
    expect(segmentsAfter.slice(0, -1).map((segment) => segment.innerHTML)).toEqual(settledHtmlBefore)
    expect(segmentsAfter.at(-1)).toHaveTextContent('Still thinking about the retry path')
    expect(body.textContent).toContain(paragraph(1))
    expect(body.textContent).toContain(paragraph(4))
  })

  it('renders the finished block whole again', () => {
    const paragraph = (index: number) => `Paragraph ${index}: ${'reasoning about the request '.repeat(40)}`.trim()
    const content = `${Array.from({ length: 4 }, (_, index) => paragraph(index + 1)).join('\n\n')}\n\nDone.`
    const { container, rerender } = render(<ThinkingBlock content={content} isActive />)
    fireEvent.click(screen.getByRole('button', { expanded: false }))
    expect(container.querySelectorAll('.markdown-prose').length).toBeGreaterThan(1)

    rerender(<ThinkingBlock content={content} isActive={false} />)

    const bodies = container.querySelectorAll('.markdown-prose')
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toHaveClass('thinking-markdown')
    expect(bodies[0]).toHaveTextContent('Done.')
  })

  it('keeps the expanded state across a virtualized row unmount and remount', () => {
    // Virtualization unmounts rows outside the window. Losing the reader's
    // disclosure choice changes the row height on the way back, which is the
    // scroll jump this key exists to prevent.
    clearDisclosureMemory()
    const content = 'line one\nline two\nline three'
    const first = render(<ThinkingBlock content={content} disclosureKey="think-1" />)
    expect(first.container.querySelector('[data-thinking-content]')).toBeNull()
    fireEvent.click(screen.getByRole('button'))
    expect(first.container.querySelector('[data-thinking-content="expanded"]')).not.toBeNull()
    expect(first.container.querySelector('.markdown-prose')).toHaveClass('chat-reading-markdown')
    expect(screen.getByRole('button')).not.toHaveClass('chat-reading-markdown', 'chat-reading-text')
    first.unmount()
    const second = render(<ThinkingBlock content={content} disclosureKey="think-1" />)
    expect(second.container.querySelector('[data-thinking-content="expanded"]')).not.toBeNull()
  })

  it('keeps edge-fade off for non-overflowing thinking content and tracks scroll position when overflowing (#2084)', () => {
    const { container } = render(<ThinkingBlock content={'Short thought line one\nShort thought line two'} />)
    fireEvent.click(screen.getByRole('button'))
    const expandedBody = container.querySelector<HTMLElement>('[data-thinking-content="expanded"]')!
    expect(expandedBody).toHaveClass('codex-edge-fade', 'max-h-[8.75rem]')
    expect(expandedBody).toHaveAttribute('data-fade-top', 'false')
    expect(expandedBody).toHaveAttribute('data-fade-bottom', 'false')

    let scrollTop = 0
    Object.defineProperty(expandedBody, 'clientHeight', { configurable: true, get: () => 140 })
    Object.defineProperty(expandedBody, 'scrollHeight', { configurable: true, get: () => 400 })
    Object.defineProperty(expandedBody, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => { scrollTop = value },
    })

    fireEvent.scroll(expandedBody)
    expect(expandedBody).toHaveAttribute('data-fade-top', 'false')
    expect(expandedBody).toHaveAttribute('data-fade-bottom', 'true')

    scrollTop = 100
    fireEvent.scroll(expandedBody)
    expect(expandedBody).toHaveAttribute('data-fade-top', 'true')
    expect(expandedBody).toHaveAttribute('data-fade-bottom', 'true')

    scrollTop = 260
    fireEvent.scroll(expandedBody)
    expect(expandedBody).toHaveAttribute('data-fade-top', 'true')
    expect(expandedBody).toHaveAttribute('data-fade-bottom', 'false')
  })

  it('pins streaming thinking to the bottom before syncing fade so data-fade-bottom never flickers true (#2084)', () => {
    const { container, rerender } = render(<ThinkingBlock content="Step 1: inspect" isActive />)
    fireEvent.click(screen.getByRole('button', { expanded: false }))
    const expandedBody = container.querySelector<HTMLElement>('[data-thinking-content="expanded"]')!

    let scrollHeight = 200
    let scrollTop = 60
    Object.defineProperty(expandedBody, 'clientHeight', { configurable: true, get: () => 140 })
    Object.defineProperty(expandedBody, 'scrollHeight', { configurable: true, get: () => scrollHeight })
    Object.defineProperty(expandedBody, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => { scrollTop = value },
    })

    const observedFadeBottomValues: Array<string | null> = []
    const origSetAttribute = expandedBody.setAttribute.bind(expandedBody)
    expandedBody.setAttribute = (name: string, value: string) => {
      if (name === 'data-fade-bottom') observedFadeBottomValues.push(value)
      origSetAttribute(name, value)
    }

    // Stream multiple new lines while keeping the viewport pinned to the bottom.
    scrollHeight = 360
    rerender(<ThinkingBlock content={'Step 1: inspect\n\nStep 2: verify mask'} isActive />)
    expect(scrollTop).toBe(360)
    expect(expandedBody).toHaveAttribute('data-fade-top', 'true')
    expect(expandedBody).toHaveAttribute('data-fade-bottom', 'false')

    scrollHeight = 520
    rerender(<ThinkingBlock content={'Step 1: inspect\n\nStep 2: verify mask\n\nStep 3: done'} isActive />)
    expect(scrollTop).toBe(520)
    expect(expandedBody).toHaveAttribute('data-fade-top', 'true')
    expect(expandedBody).toHaveAttribute('data-fade-bottom', 'false')
    expect(observedFadeBottomValues).not.toContain('true')
  })

  it('auto-expands active thinking in detailed mode, respects manual collapse with a live preview, and settles into a preview row', () => {
    clearDisclosureMemory()
    useActivityDisplayModeStore.setState({ mode: 'detailed' })

    const content = 'Checking the retry path first\nThen verifying the fallback branch'
    const { container } = render(
      <ThinkingBlock content={content} isActive disclosureKey="detailed-think-1" />,
    )

    // Auto-expanded while actively thinking in detailed mode.
    expect(container.querySelector('[data-thinking-content="expanded"]')).not.toBeNull()
    expect(container.querySelector('[data-thinking-preview]')).toBeNull()

    // Clicking while active pins it collapsed and surfaces the streaming tail preview.
    fireEvent.click(screen.getByRole('button'))
    expect(container.querySelector('[data-thinking-content="expanded"]')).toBeNull()
    expect(container.querySelector('[data-thinking-preview]')).toHaveTextContent('Then verifying the fallback branch')

    // Unpinned active thinking settles onto the opening line preview when finished.
    const settledView = render(
      <ThinkingBlock content={content} isActive disclosureKey="detailed-think-2" />,
    )
    expect(settledView.container.querySelector('[data-thinking-content="expanded"]')).not.toBeNull()

    settledView.rerender(
      <ThinkingBlock content={content} isActive={false} disclosureKey="detailed-think-2" />,
    )
    expect(settledView.container.querySelector('[data-thinking-content="expanded"]')).toBeNull()
    expect(settledView.container.querySelector('[data-thinking-preview]')).toHaveTextContent(
      'Checking the retry path first',
    )

    // Clicking a settled detailed row opens it and hides the inline preview.
    fireEvent.click(settledView.container.querySelector('button')!)
    expect(settledView.container.querySelector('[data-thinking-content="expanded"]')).not.toBeNull()
    expect(settledView.container.querySelector('[data-thinking-preview]')).toBeNull()
  })

  it('shows the V1-A live tail cascade under standalone active thinking in compact mode and clears it on expand or settle', () => {
    const content = 'Checking StatusBarController.swift\nVerifying visibleFrame cache invalidation'
    expect(thinkingTailLines(`# Heading\n- ${content}`, 2)).toEqual([
      'Checking StatusBarController.swift',
      'Verifying visibleFrame cache invalidation',
    ])

    render(<ThinkingBlock content={content} isActive />)

    const feed = screen.getByTestId('thinking-live-feed')
    expect(feed.querySelector('[data-thinking-live-prev="true"]')).toHaveTextContent('Checking StatusBarController.swift')
    expect(feed.querySelector('[data-thinking-live-curr="true"]')).toHaveTextContent('Verifying visibleFrame cache invalidation')

    // Clicking the feed expands the full thinking block and hides the live strip.
    fireEvent.click(feed)
    expect(screen.queryByTestId('thinking-live-feed')).toBeNull()

    // Settling a collapsed active block removes the live feed cleanly.
    cleanup()
    const view = render(<ThinkingBlock content={content} isActive />)
    expect(screen.getByTestId('thinking-live-feed')).toBeInTheDocument()
    view.rerender(<ThinkingBlock content={content} isActive={false} />)
    expect(screen.queryByTestId('thinking-live-feed')).toBeNull()

    // Nested timeline thinking opts out via showLiveFeed={false}.
    cleanup()
    render(<ThinkingBlock content={content} isActive showLiveFeed={false} />)
    expect(screen.queryByTestId('thinking-live-feed')).toBeNull()
  })
})
