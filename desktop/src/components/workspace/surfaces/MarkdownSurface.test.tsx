import '@testing-library/jest-dom/vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sessionsApi } from '@/api/sessions'
import { resetWorkspaceFileStatsForTests } from '@/lib/workspaceFileStats'
import { useSettingsStore } from '@/stores/settingsStore'
import { MarkdownSurface } from './MarkdownSurface'

const openPreviewLink = vi.hoisted(() => vi.fn(() => true))
vi.mock('@/lib/openPreviewLink', () => ({ openPreviewLink }))
const statWorkspaceFiles = vi.spyOn(sessionsApi, 'statWorkspaceFiles')

function renderSurface(props: Partial<Parameters<typeof MarkdownSurface>[0]> = {}) {
  return render(
    <MarkdownSurface
      value={props.value ?? '# Title'}
      path={props.path ?? 'docs/guide.md'}
      sessionId={props.sessionId ?? 'session-1'}
      workDir={props.workDir ?? '/work'}
      onAddSelection={props.onAddSelection ?? vi.fn()}
    />,
  )
}

function imageSources(container: HTMLElement) {
  return Array.from(container.querySelectorAll('img')).map((image) => image.getAttribute('src'))
}

describe('MarkdownSurface', () => {
  beforeEach(() => {
    useSettingsStore.setState({ locale: 'en' })
    openPreviewLink.mockClear()
    resetWorkspaceFileStatsForTests()
    statWorkspaceFiles.mockReset().mockImplementation(async (_sessionId, paths) => ({
      files: paths.map((path) => ({ path, state: 'file' as const })),
    }))
  })

  afterEach(() => {
    resetWorkspaceFileStatsForTests()
  })

  it('resolves a relative image against the document directory instead of leaving it raw', () => {
    // A bare `img/shot.png` would resolve against the app origin and 404; the
    // workspace resolver rewrites it to the sandboxed session file route.
    const { container } = renderSurface({
      value: '![shot](img/shot.png)',
      path: 'docs/guide.md',
    })

    const [src] = imageSources(container)
    expect(src).not.toBe('img/shot.png')
    expect(src).toContain('/preview-fs/session-1/docs/img/shot.png')
  })

  it('walks the document directory up for a parent-relative image', () => {
    const { container } = renderSurface({
      value: '![logo](../assets/logo.png)',
      path: 'docs/guide.md',
    })

    expect(imageSources(container)[0]).toContain('/preview-fs/session-1/assets/logo.png')
  })

  it('sends an absolute image path through the local-file route', () => {
    const { container } = renderSurface({
      value: '![shot](/Users/me/shot.png)',
    })

    expect(imageSources(container)[0]).toContain('/local-file/')
  })

  it('leaves remote and inline images untouched', () => {
    const { container } = renderSurface({
      value: [
        '![badge](https://img.shields.io/badge/stars-1k.svg)',
        '![inline](data:image/png;base64,iVBORw0KGgo=)',
      ].join('\n\n'),
    })

    expect(imageSources(container)).toEqual([
      'https://img.shields.io/badge/stars-1k.svg',
      'data:image/png;base64,iVBORw0KGgo=',
    ])
  })

  it('resolves relative HTML <img> tags when the document path is absolute inside or outside workDir', () => {
    const { container } = renderSurface({
      value: '<p align="center"><img src="./assets/readme/hero.png" width="100%" alt="hero banner"></p>',
      path: '/work/README_ZH.md',
      workDir: '/work',
    })

    expect(imageSources(container)).toEqual([
      expect.stringContaining('/preview-fs/session-1/assets/readme/hero.png'),
    ])
    expect(imageSources(container)[0]).not.toContain('/preview-fs/session-1/work/')

    const { container: outsideContainer } = renderSurface({
      value: '<p align="center"><img src="./assets/shot.png" alt="outside shot"></p>',
      path: '/Users/me/notes/README.md',
      workDir: '/work',
    })

    expect(imageSources(outsideContainer)).toEqual([
      expect.stringContaining('/local-file/Users/me/notes/assets/shot.png'),
    ])
  })

  it('rebuilds the resolver when the document changes so images follow the new file', () => {
    const { container, rerender } = renderSurface({
      value: '![shot](img/shot.png)',
      path: 'docs/guide.md',
    })
    expect(imageSources(container)[0]).toContain('/preview-fs/session-1/docs/img/shot.png')

    rerender(
      <MarkdownSurface
        value={'![shot](img/shot.png)'}
        path="manual/intro.md"
        sessionId="session-1"
        workDir="/work"
        onAddSelection={vi.fn()}
      />,
    )

    expect(imageSources(container)[0]).toContain('/preview-fs/session-1/manual/img/shot.png')
  })

  it('adds a selection to the chat with the line range it covers in the source', async () => {
    // The rendered prose has no line numbers, so the range has to come from the
    // raw Markdown the surface was given.
    const onAddSelection = vi.fn()
    const value = ['# Title', '', 'alpha paragraph', '', 'beta paragraph'].join('\n')
    const { container } = renderSurface({ value, onAddSelection })
    const surface = container.firstElementChild as HTMLElement

    const paragraph = screen.getByText('beta paragraph')
    const range = document.createRange()
    range.setStart(paragraph.firstChild!, 0)
    range.setEnd(paragraph.firstChild!, 'beta paragraph'.length)
    Object.assign(range, {
      getBoundingClientRect: () => ({
        left: 130, top: 60, right: 260, bottom: 78, width: 130, height: 18, x: 130, y: 60, toJSON: () => ({}),
      }),
    })
    Object.assign(surface, {
      getBoundingClientRect: () => ({
        left: 100, top: 24, right: 520, bottom: 420, width: 420, height: 396, x: 100, y: 24, toJSON: () => ({}),
      }),
    })
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)

    await act(async () => {
      fireEvent.mouseUp(surface, { clientX: 190, clientY: 80 })
    })

    fireEvent.click(screen.getByRole('button', { name: 'Add to chat' }))

    expect(onAddSelection).toHaveBeenCalledWith({
      text: 'beta paragraph',
      startLine: 5,
      endLine: 5,
    })
  })

  it('keeps the selection menu closed for a right-click', async () => {
    const value = 'alpha paragraph'
    const { container } = renderSurface({ value })
    const surface = container.firstElementChild as HTMLElement

    const paragraph = screen.getByText('alpha paragraph')
    const range = document.createRange()
    range.setStart(paragraph.firstChild!, 0)
    range.setEnd(paragraph.firstChild!, 5)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)

    await act(async () => {
      fireEvent.mouseUp(surface, { button: 2, clientX: 190, clientY: 80 })
    })

    expect(screen.queryByRole('button', { name: 'Add to chat' })).not.toBeInTheDocument()
  })

  it('routes clicked relative links (including query/fragment suffixes) against the document directory', async () => {
    renderSurface({
      value: '[final video](../outputs/demo.mp4#t=5) and [cover](img/hero.png?v=1)',
      path: 'docs/guide.md',
    })

    fireEvent.click(screen.getByRole('link', { name: 'final video' }))
    expect(openPreviewLink).toHaveBeenCalledWith('outputs/demo.mp4', 'session-1')

    fireEvent.click(screen.getByRole('link', { name: 'cover' }))
    await waitFor(() => expect(openPreviewLink).toHaveBeenCalledWith('docs/img/hero.png', 'session-1'))
  })

  it('preserves the home prefix when walking relative links in a home-relative markdown document', () => {
    renderSurface({
      value: '[sibling](../other.md) and [parent](../../outside.md)',
      path: '~/docs/guide.md',
    })

    fireEvent.click(screen.getByRole('link', { name: 'sibling' }))
    expect(openPreviewLink).toHaveBeenCalledWith({ path: '~/other.md' }, 'session-1')

    fireEvent.click(screen.getByRole('link', { name: 'parent' }))
    expect(openPreviewLink).toHaveBeenCalledWith({ path: '~/../outside.md' }, 'session-1')
  })

  it('does not fall back to the session workDir for unprefixed relative links or code spans in outside-workspace docs', async () => {
    // Regression anchor: an unprefixed `README.md` or `helper.ts` inside an
    // outside-workspace or `~/...` document belongs to that document's folder,
    // never to the unrelated session workspace root.
    statWorkspaceFiles.mockImplementation(async (_sessionId, paths) => ({
      files: paths.map((candidate) => ({
        path: candidate,
        state: candidate === 'README.md' ? 'file' as const : candidate.startsWith('~/') ? 'unavailable' as const : 'missing' as const,
      })),
    }))

    renderSurface({
      value: 'See [guide](README.md) and `helper.ts`.',
      path: '~/docs/guide.md',
      workDir: '/work',
    })

    const codeLink = await screen.findByRole('link', { name: 'helper.ts' })
    expect(codeLink).toBeInTheDocument()
    expect(statWorkspaceFiles).not.toHaveBeenCalledWith('session-1', expect.arrayContaining(['helper.ts']))

    fireEvent.click(screen.getByRole('link', { name: 'guide' }))
    expect(openPreviewLink).toHaveBeenCalledWith({ path: '~/docs/README.md' }, 'session-1')

    openPreviewLink.mockClear()
    const { container } = renderSurface({
      value: 'Read [notes](README.md).',
      path: '/Users/me/notes/docs/guide.md',
      workDir: '/work',
    })
    fireEvent.click(container.querySelector('a')!)
    expect(openPreviewLink).toHaveBeenCalledWith({ path: '/Users/me/notes/docs/README.md' }, 'session-1')
  })

  it('resolves repo-root inline code paths in nested docs and does not link missing example names', async () => {
    statWorkspaceFiles.mockImplementation(async (_sessionId, paths) => ({
      files: paths.map((candidate) => ({
        path: candidate,
        state: candidate === 'src/server/index.ts' ? 'file' as const : 'missing' as const,
      })),
    }))
    renderSurface({
      value: 'See `src/server/index.ts:42` and example `missing.ts`.',
      path: 'docs/guide.md',
    })

    const link = await screen.findByRole('link', { name: 'src/server/index.ts:42' })
    fireEvent.click(link)
    await waitFor(() => expect(openPreviewLink).toHaveBeenCalledWith({ path: 'src/server/index.ts', line: 42 }, 'session-1'))
    expect(screen.queryByRole('link', { name: 'missing.ts' })).toBeNull()
  })
})
