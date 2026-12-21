import { execFileSync } from 'node:child_process'
import { test } from 'bun:test'

test('live tool groups show every step inline and keep the reader disclosure choice across streaming updates', () => {
  const script = `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    mock.module(${JSON.stringify(import.meta.resolve('react-native'))}, () => ({ Pressable: 'Pressable', View: 'View' }))
    mock.module(${JSON.stringify(import.meta.resolve('../Text'))}, () => ({ Text: 'Text' }))
    mock.module(${JSON.stringify(import.meta.resolve('../kit'))}, () => ({
      DiffView: 'DiffView', HaloDot: 'HaloDot', Icon: 'Icon', Mono: 'Mono', Spinner: 'Spinner', useColors: () => ({}),
    }))
    mock.module(${JSON.stringify(import.meta.resolve('./ToolImages'))}, () => ({ ToolImageStrip: 'ToolImageStrip' }))
    const { StepGroup } = require(${JSON.stringify(import.meta.resolve('./StepGroup'))})
    const { chatReducer, createChatState } = require(${JSON.stringify(import.meta.resolve('../../core/chat'))})
    const { buildChatRows, toggleGroupOpen } = require(${JSON.stringify(import.meta.resolve('./steps'))})
    const flatten = node => {
      if (Array.isArray(node)) return node.flatMap(flatten)
      if (!node || typeof node !== 'object') return []
      if (typeof node.type === 'function') return flatten(node.type(node.props))
      if (typeof node.type?.type === 'function') return flatten(node.type.type(node.props))
      return [node, ...flatten(node.props?.children)]
    }
    let state = createChatState('streaming-tools')
    let ui = { expanded: new Set(), open: new Set(), closed: new Set() }
    const event = value => { state = chatReducer(state, value) }
    const group = () => buildChatRows(state.items, state.turnActive).find(row => row.kind === 'steps')
    const render = (row = group()) => flatten(StepGroup.type({
      row,
      context: { workDir: '/repo', waiting: new Set(), background: new Set(), activeThinkingId: state.activeThinkingId, turnActive: state.turnActive },
      ui,
      onToggleStep: () => {},
      onToggleOpen: (key, live) => { ui = toggleGroupOpen(ui, key, live) },
    }))
    const disclosure = nodes => nodes.find(node => node.type === 'Pressable' && ['收起步骤', '展开步骤'].includes(node.props.accessibilityHint))
    const labels = nodes => nodes.filter(node => node.type === 'Pressable').map(node => node.props.accessibilityLabel)
    event({ type: 'content_start', blockType: 'tool_use', toolName: 'Read', toolUseId: 'read-1' })
    event({ type: 'tool_use_complete', toolName: 'Read', toolUseId: 'read-1', input: { file_path: '/repo/src/app.ts' } })
    event({ type: 'tool_result', toolUseId: 'read-1', content: 'export {}', isError: false })
    event({ type: 'thinking', text: 'Inspect the test command next.' })
    event({ type: 'content_start', blockType: 'tool_use', toolName: 'Bash', toolUseId: 'bash-1' })
    event({ type: 'tool_use_complete', toolName: 'Bash', toolUseId: 'bash-1', input: { command: 'bun test' } })
    let nodes = render()
    // Previously the group was closed, and its currently running step was
    // removed even after opening it. Both must remain in the live timeline.
    assert.equal(disclosure(nodes).props.accessibilityState.expanded, true, 'a live group must open without a tap')
    assert.ok(labels(nodes).includes('读取 src/app.ts'), 'earlier steps stay visible while the next tool starts')
    assert.ok(labels(nodes).includes('思考过程'))
    assert.ok(labels(nodes).includes('运行 bun test'), 'show the executing step in place')
    const firstKey = group().key
    event({ type: 'tool_result', toolUseId: 'bash-1', content: 'passed', isError: false })
    assert.equal(disclosure(render()).props.accessibilityState.expanded, true, 'gaps between tools must not fold the live run')
    disclosure(render()).props.onPress()
    assert.equal(disclosure(render()).props.accessibilityState.expanded, false, 'a reader may collapse the live group')
    event({ type: 'content_start', blockType: 'tool_use', toolName: 'Read', toolUseId: 'read-2' })
    event({ type: 'tool_use_complete', toolName: 'Read', toolUseId: 'read-2', input: { file_path: '/repo/src/check.ts' } })
    assert.equal(group().key, firstKey)
    const collapsedLiveNodes = render()
    assert.equal(disclosure(collapsedLiveNodes).props.accessibilityState.expanded, false, 'new steps preserve a manual collapse')
    assert.ok(disclosure(collapsedLiveNodes).props.accessibilityLabel.includes('进行中'), 'collapsed running group tail shows 进行中')
    const cascade = collapsedLiveNodes.find(node => node.props?.testID === 'step-group-live-cascade')
    assert.ok(cascade, 'collapsed running group shows compact live cascade feed')
    assert.ok(collapsedLiveNodes.some(node => node.props?.testID === 'step-group-live-cascade-prev'), 'live cascade shows previous finished step')
    assert.ok(collapsedLiveNodes.some(node => node.props?.testID === 'step-group-live-cascade-curr'), 'live cascade shows current active step')
    cascade.props.onPress()
    assert.equal(disclosure(render()).props.accessibilityState.expanded, true, 'tapping live cascade expands the group')
    assert.ok(labels(render()).includes('读取 src/check.ts'))

    // ACP raw aliases render DiffView / CodeText when expanded.
    const acpGroup = {
      kind: 'steps',
      key: 'steps:acp',
      live: false,
      segments: [{ key: 'edit', icon: 'pencil', text: '编辑 1 个文件', count: 1 }],
      steps: [
        {
          id: 'acp-edit',
          type: 'tool',
          toolName: 'replace_file_content',
          toolUseId: 'acp-edit',
          input: { TargetFile: '/repo/a.ts', TargetContent: 'old', ReplacementContent: 'new' },
          result: 'ok',
        },
        {
          id: 'acp-write',
          type: 'tool',
          toolName: 'write_to_file',
          toolUseId: 'acp-write',
          input: { TargetFile: '/repo/b.ts', CodeContent: 'export const x = 1' },
          result: 'ok',
        },
      ],
    }
    const prevUi = ui
    ui = { expanded: new Set(['acp-edit', 'acp-write']), open: new Set(['steps:acp']), closed: new Set() }
    const acpNodes = render(acpGroup)
    assert.ok(acpNodes.some(node => node.type === 'DiffView'), 'replace_file_content renders DiffView')
    assert.ok(acpNodes.some(node => node.type === 'Mono' && String(node.props?.children).includes('export const x = 1')), 'write_to_file renders CodeContent')
    ui = prevUi
    event({ type: 'status', state: 'idle' })
    assert.equal(disclosure(render()).props.accessibilityState.expanded, true, 'manual expansion survives the turn finishing')
    ui = { expanded: new Set(), open: new Set(), closed: new Set() }
    assert.equal(disclosure(render()).props.accessibilityState.expanded, false, 'settled history starts folded')
    disclosure(render()).props.onPress()
    assert.equal(disclosure(render()).props.accessibilityState.expanded, true, 'history remains expandable')
    ui = { expanded: new Set(), open: new Set(), closed: new Set() }
    const onlyCurrent = { ...group(), key: 'steps:current', live: true, steps: [{ id: 'current', type: 'tool', toolName: 'Bash', toolUseId: 'current', pending: true, input: { command: 'bun lint' } }] }
    assert.ok(labels(render(onlyCurrent)).includes('运行 bun lint'), 'the first unfinished tool must not vanish')

    // A screenshot the agent read: under its step while open, under the summary once folded.
    state = createChatState('screenshot')
    ui = { expanded: new Set(), open: new Set(), closed: new Set() }
    const shot = { type: 'image', source: { type: 'ref', media_type: 'image/png', url: '/api/sessions/s/tool-images/read-shot/0', width: 1920, height: 1139 } }
    event({ type: 'content_start', blockType: 'tool_use', toolName: 'Read', toolUseId: 'read-shot' })
    event({ type: 'tool_use_complete', toolName: 'Read', toolUseId: 'read-shot', input: { file_path: '/tmp/todo/shot-final.png' } })
    event({ type: 'tool_result', toolUseId: 'read-shot', content: [shot], isError: false })
    event({ type: 'content_start', blockType: 'tool_use', toolName: 'Bash', toolUseId: 'after-shot' })
    const strips = nodes => nodes.filter(node => node.type === 'ToolImageStrip')
    let open = render()
    assert.equal(strips(open).length, 1, 'the live group shows the image under its step')
    assert.deepEqual(strips(open)[0].props.images, [{ image: { mimeType: 'image/png', url: '/api/sessions/s/tool-images/read-shot/0', width: 1920, height: 1139 }, name: 'shot-final.png' }])
    const order = open.filter(node => node.type === 'ToolImageStrip' || /^(读取|运行)/.test(node.props?.accessibilityLabel ?? ''))
    assert.deepEqual(order.map(node => node.type === 'ToolImageStrip' ? 'strip' : node.props.accessibilityLabel.split(' ')[0]), ['读取', 'strip', '运行'])
    event({ type: 'tool_result', toolUseId: 'after-shot', content: 'ok', isError: false })
    event({ type: 'status', state: 'idle' })
    const folded = render()
    assert.equal(disclosure(folded).props.accessibilityState.expanded, false)
    assert.equal(strips(folded).length, 1, 'a folded group keeps its images visible under the summary')
    assert.equal(strips(folded)[0].props.images[0].name, 'shot-final.png')
  `
  try {
    execFileSync(process.execPath, ['--no-env-file', '-e', script], { stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    throw new Error(String((error as { stderr?: Buffer }).stderr || error))
  }
})

test('ToolImagePreview defers iOS ImagePreview presentation until fallback Modal dismisses and remote MarkdownInlineImage opens URL', () => {
  const script = `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    const React = require(${JSON.stringify(import.meta.resolve('react'))})
    let stateSlots = []
    let cursor = 0
    const resetRender = () => { cursor = 0 }
    mock.module(${JSON.stringify(import.meta.resolve('react'))}, () => ({
      ...React,
      default: React,
      useState: initial => {
        const index = cursor++
        if (!(index in stateSlots)) stateSlots[index] = typeof initial === 'function' ? initial() : initial
        const set = value => { stateSlots[index] = typeof value === 'function' ? value(stateSlots[index]) : value }
        return [stateSlots[index], set]
      },
      useMemo: fn => fn(),
      useEffect: () => {},
      useContext: ctx => ctx?._currentValue,
    }))
    mock.module(${JSON.stringify(import.meta.resolve('react-native'))}, () => ({
      Image: 'Image',
      Keyboard: { dismiss: () => {} },
      Modal: 'Modal',
      Platform: { OS: 'ios' },
      Pressable: 'Pressable',
      View: 'View',
    }))
    mock.module(${JSON.stringify(import.meta.resolve('../Text'))}, () => ({ Text: 'Text' }))
    mock.module(${JSON.stringify(import.meta.resolve('../kit'))}, () => ({
      Icon: 'Icon', Spinner: 'Spinner', useColors: () => ({ fill: '#eee', cardRaised: '#fff', ink: '#111', ink2: '#444', ink3: '#666', brand: '#0169CC' }),
    }))
    mock.module(${JSON.stringify(import.meta.resolve('./ImagePreview'))}, () => ({ ImagePreview: 'ImagePreview' }))
    const { ChatMediaContext, ToolImageLoaderContext } = require(${JSON.stringify(import.meta.resolve('./toolImageContext'))})
    const { MarkdownInlineImage, ToolImagePreview } = require(${JSON.stringify(import.meta.resolve('./ToolImages'))})
    const flatten = node => {
      if (Array.isArray(node)) return node.flatMap(flatten)
      if (!node || typeof node !== 'object') return []
      if (typeof node.type === 'function') return flatten(node.type(node.props))
      return [node, ...flatten(node.props?.children)]
    }

    // 1. iOS modal handover: uncached image starts in visible fallback Modal, then flips visible=false
    // when the image arrives, and only mounts ImagePreview after onDismiss fires.
    let cachedUri
    ToolImageLoaderContext._currentValue = {
      peek: () => cachedUri,
      load: () => new Promise(() => {}),
    }
    const imgs = [{ image: { mimeType: 'image/png', url: '/api/sessions/s/media-image?path=%2Fa.png' }, name: 'a.png' }]
    resetRender()
    let tree = flatten(ToolImagePreview({ images: imgs, initialIndex: 0, onClose: () => {} }))
    let modal = tree.find(n => n.type === 'Modal')
    assert.ok(modal, 'loading state mounts fallback Modal')
    assert.equal(modal.props.visible, true)
    assert.equal(modal.props.statusBarTranslucent, true)
    assert.equal(tree.some(n => n.type === 'ImagePreview'), false)
    assert.ok(tree.some(n => n.type === 'Pressable' && n.props.accessibilityLabel === '关闭图片预览'), 'backdrop dismiss pressable exists')

    // Image becomes available -> same component keeps fallback Modal mounted with visible=false until onDismiss.
    cachedUri = 'data:image/png;base64,AA=='
    resetRender()
    tree = flatten(ToolImagePreview({ images: imgs, initialIndex: 0, onClose: () => {} }))
    modal = tree.find(n => n.type === 'Modal')
    assert.ok(modal, 'fallback Modal remains mounted while dismissing on iOS')
    assert.equal(modal.props.visible, false, 'fallback Modal switches visible=false before ImagePreview mounts')
    assert.equal(tree.some(n => n.type === 'ImagePreview'), false, 'ImagePreview must not mount in same commit as fallback Modal dismissal')

    // UIKit finishes dismissal -> onDismiss fires -> next render mounts ImagePreview cleanly.
    modal.props.onDismiss()
    resetRender()
    tree = flatten(ToolImagePreview({ images: imgs, initialIndex: 0, onClose: () => {} }))
    assert.equal(tree.some(n => n.type === 'Modal'), false)
    assert.equal(tree.some(n => n.type === 'ImagePreview'), true, 'ImagePreview mounts cleanly after onDismiss')

    // 2. Remote https:// MarkdownInlineImage pill is tappable and calls media.onOpenUrl(src).
    stateSlots = []
    const opened = []
    ChatMediaContext._currentValue = { sessionId: 's', onOpenUrl: url => opened.push(url) }
    resetRender()
    const remoteTree = flatten(MarkdownInlineImage({ src: 'https://example.com/chart.png', alt: 'Chart' }))
    const link = remoteTree.find(n => n.type === 'Pressable' && n.props.accessibilityRole === 'link')
    assert.ok(link, 'remote https:// image pill must be pressable')
    link.props.onPress()
    assert.deepEqual(opened, ['https://example.com/chart.png'])
  `
  try {
    execFileSync(process.execPath, ['--no-env-file', '-e', script], { stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    throw new Error(String((error as { stderr?: Buffer }).stderr || error))
  }
})
