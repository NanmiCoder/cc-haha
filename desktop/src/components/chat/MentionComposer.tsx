/**
 * ProseMirror-backed composer editor.
 *
 * Replaces the plain <textarea> so @-mentions can render as inline pills
 * (atom nodes) while everything upstream still speaks plain text: the parent
 * owns a projected `value` string plus the `mentions` array, and this
 * component keeps the PM document in sync with both directions.
 *
 *  - User edits flow out through `onChange(projectedText, mentions)`.
 *  - Programmatic writes flow in through the `value`/`mentions` props; when
 *    they diverge from the last projection the doc is rebuilt (caret kept at
 *    the same projected offset).
 *
 * Keyboard and paste handling are delegated to the parent: `onKeyDown` /
 * `onPaste` return `true` to mark the event handled (same contract as the old
 * textarea handlers calling preventDefault).
 */
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { Slice, type Node as PMNode } from 'prosemirror-model'
import { EditorState, Plugin, PluginKey, TextSelection } from 'prosemirror-state'
import { Decoration, DecorationSet, EditorView } from 'prosemirror-view'
import { keymap } from 'prosemirror-keymap'
import { history, redo, undo } from 'prosemirror-history'
import { baseKeymap, splitBlock } from 'prosemirror-commands'
import { findKeywordRanges } from '../../../../src/utils/workflows/keyword'
import {
  buildComposerDoc,
  composerSchema,
  deleteAdjacentMentionAtom,
  pmPosToTextOffset,
  projectComposerDoc,
  projectedDocLength,
  serializeComposerDoc,
  textOffsetToPmPos,
} from './composerEditor'
import type { ComposerMention } from '../../lib/composerMentions'
import { mentionsEqual } from '../../lib/composerMentions'
import { useSettingsStore } from '../../stores/settingsStore'
import { COMPOSER_KBD } from './composerMenuStyles'

export type MentionComposerHandle = {
  focus: () => void
  /** Focus the editor and put the caret at the end of the draft, ready to type. */
  focusAtEnd: () => void
  /** Caret/selection as offsets in the projected plain text. */
  getSelectionOffsets: () => { start: number; end: number }
  setSelectionOffsets: (start: number, end?: number) => void
  /** Whether the editable element currently holds keyboard focus. */
  hasFocus: () => boolean
  /**
   * Whether the collapsed caret is on the first visual/logical line (`'up'`)
   * or last visual/logical line (`'down'`), so ArrowUp/ArrowDown cannot move
   * further inside the document. Returns false for range selections.
   */
  isSelectionAtBoundary: (direction: 'up' | 'down') => boolean
  /**
   * Synchronously replaces the document content and places the caret at the
   * requested boundary/offset without firing `onChange`. Used by prompt
   * history navigation so rapid ArrowUp/ArrowDown presses see the updated
   * caret position immediately.
   */
  replaceContent: (text: string, mentions: ComposerMention[], cursor: 'start' | 'end' | number) => void
  /**
   * Replaces the projected-text range with plain text as one editor
   * transaction, so a single undo removes it (unlike a `value` rewrite, which
   * resets history). The caret lands after the inserted text.
   *
   * `flash` tints the new text for a moment, for writes the user did not type
   * (dictation) and so has to find in the draft.
   */
  insertTextAtOffsets: (start: number, end: number, text: string, options?: { flash?: boolean }) => void
  /**
   * Replaces the whole document as a single editor transaction so Cmd/Ctrl+Z
   * restores the previous draft (including mention pills) in one step.
   */
  replaceContentWithHistory: (text: string, mentions: ComposerMention[], options?: { flash?: boolean }) => void
  /**
   * Content for the model: text with each mention pill serialized to
   * file paths or explicit skill/plugin requests. Read from the live document, so literal text that
   * merely looks like a pill's token is never rewritten.
   */
  getModelContent: () => string
}

export type MentionComposerProps = {
  value: string
  mentions: ComposerMention[]
  onChange: (text: string, mentions: ComposerMention[]) => void
  onKeyDown?: (event: KeyboardEvent) => boolean
  onPaste?: (event: ClipboardEvent) => boolean
  onMentionClick?: (mention: ComposerMention) => void
  onCompositionStart?: () => void
  onCompositionEnd?: () => void
  placeholder?: string
  disabled?: boolean
  /** Class for the outer wrapper div (layout concerns: flex-1, etc). */
  className?: string
  /** Class for the editable element itself (padding, font size, max-height). */
  editorClassName?: string
  /** Extra aria-* attributes applied to the editable element. */
  aria?: Record<string, string | undefined>
  /** Exposes the wrapper div for outside-press dismissal checks. */
  rootRef?: React.Ref<HTMLDivElement>
  /**
   * Predicted next prompt drawn as ghost text while the draft is empty. The
   * parent decides when it applies and handles accepting it (Tab).
   */
  ghostText?: string | null
}

/**
 * Lets tests reach the live EditorView from the rendered DOM. Keyed by the
 * editable element (`[data-composer-editor]`).
 */
const composerViewRegistry = new WeakMap<HTMLElement, EditorView>()
const workflowKeywordPluginKey = new PluginKey('workflow-keyword-highlight')
const insertionFlashPluginKey = new PluginKey<DecorationSet>('insertion-flash')
const promptSuggestionPluginKey = new PluginKey('prompt-suggestion-ghost')
/** Matches `composer-insertion-flash` in globals.css. */
export const INSERTION_FLASH_MS = 1600

/**
 * Holds the one range `insertTextAtOffsets({ flash })` marked. Any other edit
 * drops it: a tint that follows the text around after the user starts typing
 * reads as a selection, not as "this is what just arrived".
 */
function insertionFlashPlugin() {
  return new Plugin<DecorationSet>({
    key: insertionFlashPluginKey,
    state: {
      init: () => DecorationSet.empty,
      apply: (tr, current) => {
        const range = tr.getMeta(insertionFlashPluginKey) as { from: number; to: number } | null | undefined
        if (range === null) return DecorationSet.empty
        if (range) {
          return DecorationSet.create(tr.doc, [
            Decoration.inline(range.from, range.to, { class: 'composer-insertion-flash' }),
          ])
        }
        return tr.docChanged ? DecorationSet.empty : current
      },
    },
    props: {
      decorations: (state) => insertionFlashPluginKey.getState(state),
    },
  })
}

export function getComposerViewForTesting(element: HTMLElement | null): EditorView | undefined {
  return element ? composerViewRegistry.get(element) : undefined
}

function isEmptyComposerDoc(doc: PMNode): boolean {
  return doc.childCount === 1 && doc.firstChild!.content.size === 0
}

type PromptSuggestionGhost = {
  text: string | null
  /** IME composition in progress: keep widget DOM away from the composition. */
  composing: boolean
}

function showsPromptSuggestion(doc: PMNode, ghost: PromptSuggestionGhost): boolean {
  return !!ghost.text && !ghost.composing && isEmptyComposerDoc(doc)
}

function promptSuggestionWidget(text: string): HTMLElement {
  const wrapper = document.createElement('span')
  wrapper.className = 'composer-prompt-suggestion'
  wrapper.setAttribute('contenteditable', 'false')
  wrapper.setAttribute('aria-hidden', 'true')
  wrapper.setAttribute('data-prompt-suggestion', 'true')
  const label = document.createElement('span')
  label.className = 'composer-prompt-suggestion-text'
  label.textContent = text
  const key = document.createElement('kbd')
  key.className = `${COMPOSER_KBD} composer-prompt-suggestion-key`
  key.textContent = 'Tab'
  wrapper.append(label, key)
  return wrapper
}

/**
 * Ghost text for the predicted next prompt. A widget after the caret, so the
 * caret stays at the start of the empty line and clicks fall through to the
 * paragraph (`pointer-events: none` in globals.css).
 */
function promptSuggestionPlugin(ghostRef: { current: PromptSuggestionGhost }) {
  return new Plugin({
    key: promptSuggestionPluginKey,
    props: {
      decorations: (state) => {
        const ghost = ghostRef.current
        if (!ghost.text || !showsPromptSuggestion(state.doc, ghost)) return DecorationSet.empty
        const text = ghost.text
        return DecorationSet.create(state.doc, [
          Decoration.widget(1, () => promptSuggestionWidget(text), {
            side: 1,
            key: `prompt-suggestion:${text}`,
            ignoreSelection: true,
          }),
        ])
      },
      handleDOMEvents: {
        // Drop the widget before the IME writes into the line, and bring it
        // back only when the composition left the draft empty.
        compositionstart: (view) => {
          const wasShowing = showsPromptSuggestion(view.state.doc, ghostRef.current)
          ghostRef.current = { ...ghostRef.current, composing: true }
          if (wasShowing) view.dispatch(view.state.tr.setMeta(promptSuggestionPluginKey, true).setMeta('addToHistory', false))
          return false
        },
        compositionend: (view) => {
          ghostRef.current = { ...ghostRef.current, composing: false }
          if (showsPromptSuggestion(view.state.doc, ghostRef.current)) {
            view.dispatch(view.state.tr.setMeta(promptSuggestionPluginKey, true).setMeta('addToHistory', false))
          }
          return false
        },
      },
    },
  })
}

function syncEmptyState(view: EditorView, placeholder?: string, ghost?: PromptSuggestionGhost) {
  const doc = view.state.doc
  const isEmpty = isEmptyComposerDoc(doc)
  if (isEmpty) {
    view.dom.setAttribute('data-empty', 'true')
    // The ghost suggestion takes the placeholder's line; never draw both.
    const ghostShowing = !!ghost && showsPromptSuggestion(doc, ghost)
    view.dom.setAttribute('data-placeholder', ghostShowing ? '' : placeholder ?? '')
    view.dom.setAttribute('aria-placeholder', placeholder ?? '')
  } else {
    view.dom.removeAttribute('data-empty')
    view.dom.removeAttribute('data-placeholder')
    view.dom.removeAttribute('aria-placeholder')
  }
}

function workflowKeywordDecorations(doc: PMNode, enabled: boolean): DecorationSet {
  if (!enabled) return DecorationSet.empty

  const text = projectComposerDoc(doc).text
  const decorations = findKeywordRanges(text).map((range) =>
    Decoration.inline(
      textOffsetToPmPos(doc, range.start),
      textOffsetToPmPos(doc, range.end),
      {
        class: 'composer-workflow-keyword',
        'data-workflow-keyword': 'true',
      },
    ),
  )
  return DecorationSet.create(doc, decorations)
}

export const MentionComposer = forwardRef<MentionComposerHandle, MentionComposerProps>(
  function MentionComposer(props, ref) {
    const {
      value,
      mentions,
      onCompositionStart,
      onCompositionEnd,
      placeholder,
      className,
      editorClassName,
      aria,
      rootRef,
      disabled,
      ghostText,
    } = props

    const containerRef = useRef<HTMLDivElement | null>(null)
    const viewRef = useRef<EditorView | null>(null)
    const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const workflowKeywordTriggerEnabled = useSettingsStore(
      (state) => state.workflowKeywordTriggerEnabled,
    )
    const workflowKeywordTriggerEnabledRef = useRef(workflowKeywordTriggerEnabled)
    workflowKeywordTriggerEnabledRef.current = workflowKeywordTriggerEnabled
    const propsRef = useRef(props)
    propsRef.current = props
    const lastProjectedRef = useRef({ text: value, mentions })
    const ghostRef = useRef<PromptSuggestionGhost>({ text: ghostText || null, composing: false })

    useEffect(() => {
      const container = containerRef.current
      if (!container) return

      const view = new EditorView(container, {
        state: EditorState.create({
          schema: composerSchema,
          doc: buildComposerDoc(propsRef.current.value, propsRef.current.mentions),
          plugins: [
            new Plugin({
              key: new PluginKey('mention-composer-props'),
              props: {
                handleKeyDown: (_view, event) => {
                  const chip = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('[data-mention-kind]') : null
                  if (chip && (event.key === 'Enter' || event.key === ' ')) {
                    const mention = propsRef.current.mentions.find(item => item.kind === chip.dataset.mentionKind && item.id === chip.dataset.mentionId)
                    if (mention) { event.preventDefault(); propsRef.current.onMentionClick?.(mention); return true }
                  }
                  return propsRef.current.onKeyDown?.(event) ?? false
                },
                handleClickOn: (_view, _pos, node, _nodePos, _event, direct) => {
                  if (!direct || !['skill', 'plugin'].includes(node.attrs.kind)) return false
                  propsRef.current.onMentionClick?.({ ...node.attrs, tokenOrdinal: 0 } as ComposerMention)
                  return true
                },
                handlePaste: (editorView, event, _slice) => {
                  if (propsRef.current.onPaste?.(event)) return true

                  const clipboard = event.clipboardData
                  if (!clipboard) return false
                  const html = clipboard.getData('text/html')
                  // Preserve ProseMirror's own slice metadata so copied mention
                  // atoms remain atoms. External rich text only projects to
                  // plain composer text, so its text/plain representation is
                  // the authoritative source for exact line and blank-line
                  // boundaries (Feishu uses empty HTML blocks for blank lines).
                  if (html.includes('data-pm-slice')) return false
                  const text = clipboard.getData('text/plain')
                  if (!text) return false

                  const normalizedText = text.replace(/\r\n?/g, '\n')
                  const pastedDoc = buildComposerDoc(normalizedText, [])
                  editorView.dispatch(
                    editorView.state.tr
                      .replaceSelection(Slice.maxOpen(pastedDoc.content))
                      .scrollIntoView(),
                  )
                  return true
                },
                handleDOMEvents: {
                  // File drops belong to the composer's outer drop zone, which
                  // turns them into attachments. Left to ProseMirror, a drop
                  // that also carries text (some platforms attach the file
                  // name) would insert that text alongside the attachment.
                  drop: () => true,
                },
              },
            }),
            new Plugin({
              key: workflowKeywordPluginKey,
              props: {
                decorations: (state) => workflowKeywordDecorations(
                  state.doc,
                  workflowKeywordTriggerEnabledRef.current,
                ),
              },
            }),
            insertionFlashPlugin(),
            promptSuggestionPlugin(ghostRef),
            history(),
            // Whole-pill deletion, ahead of baseKeymap's structural commands.
            keymap({
              'Backspace': deleteAdjacentMentionAtom('backward'),
              'Delete': deleteAdjacentMentionAtom('forward'),
              // Unlike a textarea, ProseMirror does not include Shift+Enter in
              // its base keymap. Keep the composer's configured newline path
              // explicit instead of relying on browser contenteditable behavior.
              'Shift-Enter': splitBlock,
            }),
            keymap({ 'Mod-z': undo, 'Mod-y': redo, 'Mod-Shift-z': redo }),
            keymap(baseKeymap),
          ],
        }),
        dispatchTransaction: (tr) => {
          const currentView = viewRef.current
          if (!currentView) return
          currentView.updateState(currentView.state.apply(tr))
          if (tr.docChanged) {
            const projected = projectComposerDoc(currentView.state.doc)
            lastProjectedRef.current = projected
            propsRef.current.onChange(projected.text, projected.mentions)
          }
          syncEmptyState(currentView, propsRef.current.placeholder, ghostRef.current)
        },
        attributes: {
          role: 'textbox',
          'aria-multiline': 'true',
          'data-composer-editor': 'true',
          class: 'composer-pm',
        },
        editable: () => !propsRef.current.disabled,
      })

      viewRef.current = view
      composerViewRegistry.set(view.dom, view)
      syncEmptyState(view, propsRef.current.placeholder, ghostRef.current)

      return () => {
        if (flashTimerRef.current) clearTimeout(flashTimerRef.current)
        composerViewRegistry.delete(view.dom)
        viewRef.current = null
        view.destroy()
      }
    }, [])

    // External writes: the parent replaced the text (slash replacement,
    // draft restore, submit, ...) — rebuild the doc, keeping the caret at the
    // same projected offset. History starts over with the new state: mapping
    // the old undo stack across a full replacement would let Cmd+Z resurrect
    // already-sent text or apply another tab's steps to this draft.
    useEffect(() => {
      const view = viewRef.current
      if (!view) return
      const last = lastProjectedRef.current
      if (value === last.text && mentionsEqual(mentions, last.mentions)) return

      const previousAnchor = pmPosToTextOffset(view.state.doc, view.state.selection.anchor)
      const doc = buildComposerDoc(value, mentions)
      const nextAnchor = textOffsetToPmPos(doc, Math.min(previousAnchor, projectedDocLength(doc)))
      lastProjectedRef.current = { text: value, mentions }
      view.updateState(EditorState.create({
        schema: composerSchema,
        doc,
        plugins: view.state.plugins,
        selection: TextSelection.near(doc.resolve(nextAnchor)),
      }))
      syncEmptyState(view, propsRef.current.placeholder, ghostRef.current)
    }, [value, mentions])

    // A new, accepted or dismissed suggestion: an empty transaction redraws
    // the widget and the placeholder that yields to it.
    useEffect(() => {
      const text = ghostText || null
      if (ghostRef.current.text === text) return
      ghostRef.current = { ...ghostRef.current, text }
      const view = viewRef.current
      if (!view) return
      view.dispatch(view.state.tr.setMeta(promptSuggestionPluginKey, true).setMeta('addToHistory', false))
    }, [ghostText])

    // The setting can change while the current draft stays untouched. An
    // empty transaction makes ProseMirror recompute decorations immediately,
    // so the visible opt-in warning and the persisted runtime gate stay joined.
    useEffect(() => {
      const view = viewRef.current
      if (!view) return
      view.dispatch(view.state.tr.setMeta(
        workflowKeywordPluginKey,
        workflowKeywordTriggerEnabled,
      ))
    }, [workflowKeywordTriggerEnabled])

    // ProseMirror only re-reads `editable` while updating the view, so a disabled
    // flip that changes nothing else (no new value, same placeholder) used to
    // leave the editor typing-editable. An empty transaction forces the
    // recompute — same trick as the workflow gate above.
    useEffect(() => {
      const view = viewRef.current
      if (!view) return
      view.dispatch(view.state.tr)
    }, [disabled])

    // Dynamic editor chrome: classes and aria attributes are not part of the
    // document, so they are applied straight to the editable element.
    useEffect(() => {
      const view = viewRef.current
      if (!view) return
      view.dom.className = `composer-pm${editorClassName ? ` ${editorClassName}` : ''}`
    }, [editorClassName])

    useEffect(() => {
      const view = viewRef.current
      if (!view) return
      syncEmptyState(view, placeholder, ghostRef.current)
    }, [placeholder])

    useEffect(() => {
      const view = viewRef.current
      if (!view || !aria) return
      for (const [name, attributeValue] of Object.entries(aria)) {
        if (attributeValue === undefined) view.dom.removeAttribute(name)
        else view.dom.setAttribute(name, attributeValue)
      }
    }, [aria])

    useImperativeHandle(ref, () => ({
      focus: () => viewRef.current?.focus(),
      focusAtEnd: () => {
        const view = viewRef.current
        if (!view) return
        view.focus()
        // Same offset math as `setSelectionOffsets`, so a trailing mention pill
        // lands the caret after it rather than inside it.
        const end = projectedDocLength(view.state.doc)
        const pos = textOffsetToPmPos(view.state.doc, end)
        view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(pos))))
      },
      getSelectionOffsets: () => {
        const view = viewRef.current
        if (!view) return { start: 0, end: 0 }
        const { from, to } = view.state.selection
        return {
          start: pmPosToTextOffset(view.state.doc, from),
          end: pmPosToTextOffset(view.state.doc, to),
        }
      },
      setSelectionOffsets: (start, end = start) => {
        const view = viewRef.current
        if (!view) return
        const docLength = projectedDocLength(view.state.doc)
        const from = textOffsetToPmPos(view.state.doc, Math.min(start, docLength))
        const to = textOffsetToPmPos(view.state.doc, Math.min(end, docLength))
        const selection = from === to
          ? TextSelection.near(view.state.doc.resolve(from))
          : TextSelection.create(view.state.doc, from, to)
        view.dispatch(view.state.tr.setSelection(selection))
      },
      hasFocus: () => viewRef.current?.hasFocus() ?? false,
      isSelectionAtBoundary: (direction) => {
        const view = viewRef.current
        if (!view) return false
        const { empty, $from, $to } = view.state.selection
        if (!empty) return false
        if (isEmptyComposerDoc(view.state.doc)) return true
        if ($from.depth < 1 || $to.depth < 1) return false
        const blockIndex = direction === 'up' ? $from.index(0) : $to.index(0)
        const expectedBlockIndex = direction === 'up' ? 0 : view.state.doc.childCount - 1
        if (blockIndex !== expectedBlockIndex) return false
        const projectedText = projectComposerDoc(view.state.doc).text
        const offset = pmPosToTextOffset(view.state.doc, $from.pos)
        if (direction === 'up' && projectedText.lastIndexOf('\n', offset - 1) !== -1 && offset > 0) {
          return false
        }
        if (direction === 'down' && projectedText.indexOf('\n', offset) !== -1) {
          return false
        }
        try {
          return view.endOfTextblock(direction)
        } catch {
          return true
        }
      },
      replaceContent: (text, nextMentions, cursor) => {
        const view = viewRef.current
        if (!view) return
        const doc = buildComposerDoc(text, nextMentions)
        const docLength = projectedDocLength(doc)
        const targetOffset = cursor === 'start'
          ? 0
          : cursor === 'end'
            ? docLength
            : Math.max(0, Math.min(cursor, docLength))
        const pmPos = textOffsetToPmPos(doc, targetOffset)
        lastProjectedRef.current = { text, mentions: nextMentions }
        view.updateState(EditorState.create({
          schema: composerSchema,
          doc,
          plugins: view.state.plugins,
          selection: TextSelection.near(doc.resolve(pmPos)),
        }))
        view.dispatch(view.state.tr.scrollIntoView().setMeta('addToHistory', false))
        syncEmptyState(view, propsRef.current.placeholder, ghostRef.current)
      },
      insertTextAtOffsets: (start, end, text, options) => {
        const view = viewRef.current
        if (!view || !text) return
        const docLength = projectedDocLength(view.state.doc)
        const from = textOffsetToPmPos(view.state.doc, Math.min(start, docLength))
        const to = textOffsetToPmPos(view.state.doc, Math.min(Math.max(start, end), docLength))
        const tr = view.state.tr.insertText(text, from, to)
        tr.setSelection(TextSelection.near(tr.doc.resolve(from + text.length)))
        if (options?.flash) tr.setMeta(insertionFlashPluginKey, { from, to: from + text.length })
        view.dispatch(tr.scrollIntoView())
        if (!options?.flash) return
        if (flashTimerRef.current) clearTimeout(flashTimerRef.current)
        flashTimerRef.current = setTimeout(() => {
          flashTimerRef.current = null
          const current = viewRef.current
          if (!current || insertionFlashPluginKey.getState(current.state) === DecorationSet.empty) return
          current.dispatch(current.state.tr
            .setMeta(insertionFlashPluginKey, null)
            .setMeta('addToHistory', false))
        }, INSERTION_FLASH_MS)
      },
      replaceContentWithHistory: (text, nextMentions, options) => {
        const view = viewRef.current
        if (!view) return
        const nextDoc = buildComposerDoc(text, nextMentions)
        const tr = view.state.tr.replaceWith(0, view.state.doc.content.size, nextDoc.content)
        tr.setSelection(TextSelection.atEnd(tr.doc))
        if (options?.flash && tr.doc.content.size > 2) {
          tr.setMeta(insertionFlashPluginKey, { from: 1, to: tr.doc.content.size - 1 })
        }
        view.dispatch(tr.scrollIntoView())
        if (!options?.flash) return
        if (flashTimerRef.current) clearTimeout(flashTimerRef.current)
        flashTimerRef.current = setTimeout(() => {
          flashTimerRef.current = null
          const current = viewRef.current
          if (!current || insertionFlashPluginKey.getState(current.state) === DecorationSet.empty) return
          current.dispatch(current.state.tr
            .setMeta(insertionFlashPluginKey, null)
            .setMeta('addToHistory', false))
        }, INSERTION_FLASH_MS)
      },
      getModelContent: () => {
        const view = viewRef.current
        return view ? serializeComposerDoc(view.state.doc) : ''
      },
    }), [])

    return (
      <div
        ref={(node) => {
          containerRef.current = node
          if (typeof rootRef === 'function') rootRef(node)
          else if (rootRef) (rootRef as React.MutableRefObject<HTMLDivElement | null>).current = node
        }}
        className={className}
        onCompositionStart={onCompositionStart}
        onCompositionEnd={onCompositionEnd}
      />
    )
  },
)
