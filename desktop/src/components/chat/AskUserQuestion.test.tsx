import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

const { sendMock } = vi.hoisted(() => ({
  sendMock: vi.fn(),
}))

vi.mock('../../api/websocket', () => ({
  wsManager: {
    connect: vi.fn(),
    disconnect: vi.fn(),
    onConnectionState: vi.fn((_sessionId: string, handler: (state: string) => void) => {
      handler('connecting')
      return () => {}
    }),
    onMessage: vi.fn(() => () => {}),
    clearHandlers: vi.fn(),
    send: sendMock,
  },
}))

vi.mock('../../api/sessions', () => ({
  sessionsApi: {
    getMessages: vi.fn(async () => ({ messages: [] })),
    getSlashCommands: vi.fn(async () => ({ commands: [] })),
  },
}))

import { AskUserQuestion } from './AskUserQuestion'
import { browserHost } from '@/lib/desktopHost/browserHost'
import { getDesktopHost } from '../../lib/desktopHost'
import { useChatStore, type PerSessionState } from '../../stores/chatStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { useTabStore } from '../../stores/tabStore'
import { useTeamStore } from '../../stores/teamStore'
import { useUIStore } from '../../stores/uiStore'
import { teamMemberSessionId } from '../../types/team'

const ACTIVE_TAB = 'active-tab'

function patchSession(patch: Partial<PerSessionState>) {
  useChatStore.setState((state) => ({
    sessions: {
      ...state.sessions,
      [ACTIVE_TAB]: { ...state.sessions[ACTIVE_TAB]!, ...patch },
    },
  }))
}

describe('AskUserQuestion', () => {
  beforeEach(() => {
    sendMock.mockReset()
    useSettingsStore.setState({ locale: 'en' })
    useUIStore.setState({ toasts: [] })
    useTabStore.setState({
      activeTabId: ACTIVE_TAB,
      tabs: [{ sessionId: ACTIVE_TAB, title: 'Test', type: 'session', status: 'idle' }],
    })
    useChatStore.setState({
      // Drafts live outside `sessions`; without this they survive into the next
      // test and a handed-off one would render every later card as terminal.
      askUserQuestionDrafts: {},
      sessions: {
        [ACTIVE_TAB]: {
          messages: [],
          chatState: 'permission_pending',
          connectionState: 'connected',
          streamingText: '',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: {
            requestId: 'perm-1',
            toolName: 'AskUserQuestion',
            toolUseId: 'tool-1',
            input: {
              questions: [
                {
                  question: 'Should we persist data?',
                  options: [{ label: 'No' }, { label: 'Yes' }],
                },
              ],
            },
          },
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 0,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })
  })

  it('labels a completed timeout answer as automatic', () => {
    render(<AskUserQuestion
      toolUseId="tool-1"
      input={{ question: 'Ship it?', options: [{ label: 'Yes' }, { label: 'No' }] }}
      result={{ answers: { 'Ship it?': 'Yes' }, selectionSource: 'automatic' }}
    />)

    expect(screen.getByText('Answered automatically')).toBeTruthy()
  })

  // Regression: the "no questions" early return used to sit above two useMemo calls,
  // so a mounted instance whose question count crossed zero threw "Rendered fewer/more
  // hooks than expected" and took the surrounding message list down with it. `input` is
  // not stable for the lifetime of the instance — chatStore rebuilds tool_use messages
  // from the transcript under a stable id — so both directions are reachable.
  //
  // These assert on rendering rather than on hook counts, which is what a reader can
  // check: if the early return moves back above a hook, React throws during rerender.
  describe('hook order across a changing question count', () => {
    const ONE_QUESTION = { question: 'Ship it?', options: [{ label: 'Yes' }, { label: 'No' }] }

    it('survives input gaining questions after rendering with none', () => {
      const { rerender } = render(<AskUserQuestion toolUseId="tool-1" input={{}} />)

      rerender(<AskUserQuestion toolUseId="tool-1" input={ONE_QUESTION} />)

      expect(screen.getByText('Ship it?')).toBeTruthy()
    })

    it('survives input losing its questions while mounted', () => {
      const { container, rerender } = render(
        <AskUserQuestion toolUseId="tool-1" input={ONE_QUESTION} />,
      )
      expect(screen.getByText('Ship it?')).toBeTruthy()

      rerender(<AskUserQuestion toolUseId="tool-1" input={{}} />)

      expect(container.textContent).toBe('')
    })
  })

  it('submits answers through permission_response updatedInput instead of sending a chat message', () => {
    render(
      <AskUserQuestion
        toolUseId="tool-1"
        input={{
          questions: [
            {
              question: 'Should we persist data?',
              options: [{ label: 'No' }, { label: 'Yes' }],
            },
          ],
        }}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: /^No$/ }))
    fireEvent.click(screen.getByRole('button', { name: /submit/i }))

    expect(sendMock).toHaveBeenCalledWith(ACTIVE_TAB, {
      type: 'permission_response',
      requestId: 'perm-1',
      allowed: true,
      updatedInput: {
        questions: [
          {
            question: 'Should we persist data?',
            options: [{ label: 'No' }, { label: 'Yes' }],
          },
        ],
        answers: {
          'Should we persist data?': 'No',
        },
      },
    })
  })

  it('reports the first user interaction once so the server cancels automatic answering', () => {
    render(<AskUserQuestion
      toolUseId="tool-1"
      input={{ question: 'Ship it?', options: [{ label: 'Yes' }, { label: 'No' }] }}
    />)

    fireEvent.click(screen.getByRole('button', { name: /^Yes$/ }))
    fireEvent.click(screen.getByRole('button', { name: /^No$/ }))

    expect(sendMock.mock.calls.filter(([, message]) => message.type === 'ask_user_question_activity'))
      .toEqual([[ACTIVE_TAB, { type: 'ask_user_question_activity', requestId: 'perm-1' }]])
  })

  it('does not cancel the timeout when an empty custom response only receives focus', () => {
    render(<AskUserQuestion
      toolUseId="tool-1"
      input={{ question: 'Ship it?', options: [{ label: 'Yes' }, { label: 'No' }] }}
    />)
    fireEvent.focus(screen.getByPlaceholderText(/type/i))
    expect(sendMock.mock.calls.filter(([, message]) => message.type === 'ask_user_question_activity'))
      .toHaveLength(0)
  })

  it('protects a draft selected before the permission request arrives', () => {
    patchSession({ pendingPermission: null })
    render(<AskUserQuestion
      toolUseId="tool-1"
      input={{ question: 'Ship it?', options: [{ label: 'Yes' }, { label: 'No' }] }}
    />)
    fireEvent.click(screen.getByRole('button', { name: /^Yes$/ }))
    expect(sendMock.mock.calls.filter(([, message]) => message.type === 'ask_user_question_activity'))
      .toHaveLength(0)
    act(() => patchSession({ pendingPermission: {
      requestId: 'perm-1', toolName: 'AskUserQuestion', toolUseId: 'tool-1',
      input: { questions: [{ question: 'Ship it?', options: [{ label: 'Yes' }, { label: 'No' }] }] },
    } }))
    expect(sendMock.mock.calls.filter(([, message]) => message.type === 'ask_user_question_activity'))
      .toEqual([[ACTIVE_TAB, { type: 'ask_user_question_activity', requestId: 'perm-1' }]])
  })

  it('removes a forged automatic marker from a manual response', () => {
    render(<AskUserQuestion
      toolUseId="tool-1"
      input={{ questions: [{ question: 'Should we persist data?', options: [{ label: 'No' }, { label: 'Yes' }] }], metadata: { autoAnswered: true, source: 'remember' } }}
    />)
    fireEvent.click(screen.getByRole('button', { name: /^No$/ }))
    fireEvent.click(screen.getByRole('button', { name: /submit/i }))
    const response = sendMock.mock.calls.find(([, message]) => message.type === 'permission_response')?.[1]
    expect(response.updatedInput.metadata).toEqual({ source: 'remember' })
  })

  it('allows multiple selections when a question is marked multiSelect', () => {
    render(
      <AskUserQuestion
        toolUseId="tool-1"
        input={{
          questions: [
            {
              question: 'Which tasks should run?',
              multiSelect: true,
              options: [
                { label: 'Lint' },
                { label: 'Tests' },
                { label: 'Build' },
              ],
            },
          ],
        }}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: /^Lint$/ }))
    fireEvent.click(screen.getByRole('button', { name: /^Tests$/ }))
    fireEvent.click(screen.getByRole('button', { name: /submit/i }))

    expect(sendMock).toHaveBeenCalledWith(ACTIVE_TAB, {
      type: 'permission_response',
      requestId: 'perm-1',
      allowed: true,
      updatedInput: {
        questions: [
          {
            question: 'Which tasks should run?',
            multiSelect: true,
            options: [
              { label: 'Lint' },
              { label: 'Tests' },
              { label: 'Build' },
            ],
          },
        ],
        answers: {
          'Which tasks should run?': 'Lint, Tests',
        },
      },
    })
  })

  it('preserves multiSelect for single-question input shape', () => {
    render(
      <AskUserQuestion
        toolUseId="tool-1"
        input={{
          question: 'Which tasks should run?',
          multiSelect: true,
          options: [
            { label: 'Lint' },
            { label: 'Tests' },
            { label: 'Build' },
          ],
        }}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: /^Lint$/ }))
    fireEvent.click(screen.getByRole('button', { name: /^Tests$/ }))
    fireEvent.click(screen.getByRole('button', { name: /submit/i }))

    expect(sendMock).toHaveBeenCalledWith(ACTIVE_TAB, {
      type: 'permission_response',
      requestId: 'perm-1',
      allowed: true,
      updatedInput: {
        question: 'Which tasks should run?',
        multiSelect: true,
        options: [
          { label: 'Lint' },
          { label: 'Tests' },
          { label: 'Build' },
        ],
        answers: {
          'Which tasks should run?': 'Lint, Tests',
        },
      },
    })
  })

  it('responds to the provided session instead of the active tab', () => {
    useTabStore.setState({
      activeTabId: 'other-tab',
      tabs: [
        { sessionId: 'other-tab', title: 'Other', type: 'session', status: 'idle' },
        { sessionId: 'target-tab', title: 'Target', type: 'session', status: 'idle' },
      ],
    })
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        'target-tab': {
          ...state.sessions[ACTIVE_TAB]!,
          pendingPermission: {
            requestId: 'perm-target',
            toolName: 'AskUserQuestion',
            toolUseId: 'tool-target',
            input: {
              questions: [
                {
                  question: 'Run tests?',
                  options: [{ label: 'No' }, { label: 'Yes' }],
                },
              ],
            },
          },
        },
      },
    }))

    render(
      <AskUserQuestion
        sessionId="target-tab"
        toolUseId="tool-target"
        input={{
          questions: [
            {
              question: 'Run tests?',
              options: [{ label: 'No' }, { label: 'Yes' }],
            },
          ],
        }}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: /^Yes$/ }))
    fireEvent.click(screen.getByRole('button', { name: /submit/i }))

    expect(sendMock).toHaveBeenCalledWith('target-tab', {
      type: 'permission_response',
      requestId: 'perm-target',
      allowed: true,
      updatedInput: {
        questions: [
          {
            question: 'Run tests?',
            options: [{ label: 'No' }, { label: 'Yes' }],
          },
        ],
        answers: {
          'Run tests?': 'Yes',
        },
      },
    })
  })

  // Issue #1839. A member page shows the member's transcript under a synthetic
  // `team-member:` tab id, which has no connection of its own. The member CLI's
  // request reaches the desktop only on the lead session (the server forwards
  // it there under the member's name), so a card that looked for it under the
  // page's id stayed disabled forever while the member waited on it.
  describe('on a team member page', () => {
    const LEAD = 'lead-session'
    const MEMBER_AGENT = 'asker@greeting-team'
    const MEMBER_TAB = teamMemberSessionId(MEMBER_AGENT, 'incarnation-1')
    const TOOL_USE = 'call_00_CZuupwJXaiJ3WbFdBMt31342'
    const QUESTION = {
      questions: [{
        question: 'Which greeting should go into hello.txt?',
        header: 'Greeting',
        options: [
          { label: 'Hello', description: 'Write "Hello" into hello.txt' },
          { label: 'Hi', description: 'Write "Hi" into hello.txt' },
        ],
        multiSelect: false,
      }],
    }

    function openMemberPage(leadRequest: { displayName?: string }) {
      useTabStore.setState({
        activeTabId: MEMBER_TAB,
        tabs: [
          { sessionId: LEAD, title: 'Lead', type: 'session', status: 'idle' },
          {
            sessionId: MEMBER_TAB,
            title: 'asker',
            type: 'team-member',
            status: 'idle',
            sourceSessionId: LEAD,
            teamLeadSessionId: LEAD,
            teamMemberAgentId: MEMBER_AGENT,
            teamIncarnationId: 'incarnation-1',
          },
        ],
      })
      useTeamStore.setState({
        memberTeamBySession: {
          [MEMBER_TAB]: {
            name: 'greeting-team',
            incarnationId: 'incarnation-1',
            leadSessionId: LEAD,
            members: [{
              agentId: MEMBER_AGENT,
              name: 'asker',
              role: 'general-purpose',
              status: 'running',
              sessionId: 'member-cli-session',
            }],
          },
        },
      })
      const base = useChatStore.getState().sessions[ACTIVE_TAB]!
      useChatStore.setState({
        askUserQuestionDrafts: {},
        sessions: {
          // The member is mid-turn: blocked inside its AskUserQuestion call.
          [MEMBER_TAB]: { ...base, chatState: 'thinking', pendingPermission: null, pendingPermissions: {} },
          [LEAD]: {
            ...base,
            chatState: 'permission_pending',
            pendingPermission: null,
            pendingPermissions: {
              'member-request': {
                requestId: 'member-request',
                toolName: 'AskUserQuestion',
                toolUseId: TOOL_USE,
                input: QUESTION,
                ...leadRequest,
              },
            },
          },
        },
      })
    }

    afterEach(() => {
      act(() => useTeamStore.setState({ memberTeamBySession: {} }))
    })

    it('answers the member through the lead session that holds its live request', () => {
      openMemberPage({ displayName: 'asker' })
      render(<AskUserQuestion sessionId={MEMBER_TAB} toolUseId={TOOL_USE} input={QUESTION} />)

      const submit = screen.getByRole('button', { name: /^submit$/i })
      expect(screen.getByRole('button', { name: /chat about this/i }).hasAttribute('disabled')).toBe(false)
      fireEvent.click(screen.getByRole('button', { name: /^Hello/ }))
      expect(submit.hasAttribute('disabled')).toBe(false)
      fireEvent.click(submit)

      expect(sendMock.mock.calls).toEqual([
        [LEAD, { type: 'ask_user_question_activity', requestId: 'member-request' }],
        [LEAD, {
          type: 'permission_response',
          requestId: 'member-request',
          allowed: true,
          updatedInput: { ...QUESTION, answers: { 'Which greeting should go into hello.txt?': 'Hello' } },
        }],
      ])
      expect(screen.getByText(/Hello/, { selector: 'strong' })).toBeTruthy()
    })

    it("leaves another agent's request alone when it reuses the tool id", () => {
      openMemberPage({ displayName: 'reviewer' })
      render(<AskUserQuestion sessionId={MEMBER_TAB} toolUseId={TOOL_USE} input={QUESTION} />)

      fireEvent.click(screen.getByRole('button', { name: /^Hello/ }))

      expect(screen.getByRole('button', { name: /^submit$/i }).hasAttribute('disabled')).toBe(true)
      expect(sendMock).not.toHaveBeenCalled()
    })
  })

  it('keeps custom responses scoped to each question tab', () => {
    const input = {
      questions: [
        {
          header: 'Q1',
          question: 'First question?',
          options: [{ label: 'A1' }, { label: 'B1' }],
        },
        {
          header: 'Q2',
          question: 'Second question?',
          options: [{ label: 'A2' }, { label: 'B2' }],
        },
      ],
    }

    render(
      <AskUserQuestion
        toolUseId="tool-1"
        input={input}
      />,
    )

    fireEvent.change(screen.getByPlaceholderText('Type your answer...'), {
      target: { value: 'transient-q1' },
    })
    fireEvent.change(screen.getByPlaceholderText('Type your answer...'), {
      target: { value: '' },
    })
    fireEvent.click(screen.getByRole('button', { name: /^A1$/ }))
    // Picking a single-select option now advances on its own, so come back to
    // Q1 before carrying on with the per-tab isolation assertions below.
    fireEvent.click(screen.getByRole('button', { name: /Q1$/ }))
    fireEvent.change(screen.getByPlaceholderText('Type your answer...'), {
      target: { value: 'custom-q1' },
    })
    fireEvent.click(screen.getByRole('button', { name: /Q2$/ }))

    expect((screen.getByPlaceholderText('Type your answer...') as HTMLTextAreaElement).value).toBe('')

    fireEvent.click(screen.getByRole('button', { name: /^A2$/ }))
    fireEvent.click(screen.getByRole('button', { name: /Q1$/ }))

    expect((screen.getByPlaceholderText('Type your answer...') as HTMLTextAreaElement).value).toBe('custom-q1')

    fireEvent.click(screen.getByRole('button', { name: /submit/i }))

    expect(sendMock).toHaveBeenCalledWith(ACTIVE_TAB, {
      type: 'permission_response',
      requestId: 'perm-1',
      allowed: true,
      updatedInput: {
        ...input,
        answers: {
          'First question?': 'A1',
          'Second question?': 'A2',
        },
        annotations: {
          'First question?': { notes: 'custom-q1' },
        },
      },
    })
  })

  describe('issue #1961: option + custom notes, images, and chat-about-this payload', () => {
    const SINGLE_INPUT = {
      questions: [
        {
          question: 'Which approach should we use?',
          options: [{ label: 'Option 1' }, { label: 'Option 2' }],
        },
      ],
    }

    it('keeps a selected option when typing supplemental custom notes and submits both', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={SINGLE_INPUT} />)

      const optionOne = screen.getByRole('button', { name: /^Option 1$/ })
      fireEvent.click(optionOne)
      expect(optionOne.getAttribute('aria-pressed')).toBe('true')
      expect(screen.getByText('Add extra details or images (optional):')).toBeTruthy()

      fireEvent.change(screen.getByPlaceholderText('Type your answer...'), {
        target: { value: 'Also keep backwards compatibility with v1.' },
      })

      expect(optionOne.getAttribute('aria-pressed')).toBe('true')

      fireEvent.click(screen.getByRole('button', { name: /^submit$/i }))

      expect(sendMock).toHaveBeenCalledWith(ACTIVE_TAB, {
        type: 'permission_response',
        requestId: 'perm-1',
        allowed: true,
        updatedInput: {
          ...SINGLE_INPUT,
          answers: {
            'Which approach should we use?': 'Option 1',
          },
          annotations: {
            'Which approach should we use?': {
              notes: 'Also keep backwards compatibility with v1.',
            },
          },
        },
      })
      expect(screen.getByText('Option 1 (Also keep backwards compatibility with v1.)')).toBeTruthy()
    })

    it('keeps typed notes when choosing an option afterwards and stays on the tab', () => {
      const twoQuestions = {
        questions: [
          { header: 'Q1', question: 'First?', options: [{ label: 'A1' }, { label: 'B1' }] },
          { header: 'Q2', question: 'Second?', options: [{ label: 'A2' }] },
        ],
      }
      render(<AskUserQuestion toolUseId="tool-1" input={twoQuestions} />)

      const textarea = screen.getByPlaceholderText('Type your answer...') as HTMLTextAreaElement
      fireEvent.change(textarea, { target: { value: 'extra detail for Q1' } })
      fireEvent.click(screen.getByRole('button', { name: /^A1$/ }))

      // Typing notes before picking keeps the user on Q1 with both preserved.
      expect(screen.getByText('First?')).toBeTruthy()
      expect(textarea.value).toBe('extra detail for Q1')
      expect(screen.getByRole('button', { name: /^A1$/ }).getAttribute('aria-pressed')).toBe('true')
    })

    it('renders structured result annotations and attachments after reload', () => {
      render(
        <AskUserQuestion
          toolUseId="tool-1"
          input={SINGLE_INPUT}
          result={{
            questions: SINGLE_INPUT.questions,
            answers: { 'Which approach should we use?': 'Option 1' },
            annotations: { 'Which approach should we use?': { notes: 'Match the mockup' } },
            attachments: [
              { type: 'image', name: 'mockup.png', data: 'data:image/png;base64,aGVsbG8=' },
            ],
          }}
        />,
      )

      expect(screen.getByText('Option 1 (Match the mockup)')).toBeTruthy()
      expect(screen.getByAltText('mockup.png')).toBeTruthy()
    })

    it('attaches pasted images, allows removing them, persists across unmount, and submits them', async () => {
      const first = render(<AskUserQuestion toolUseId="tool-1" input={SINGLE_INPUT} />)
      const textarea = screen.getByPlaceholderText('Type your answer...')
      const pngFile = new File(['png-bytes'], 'paste-shot.png', { type: 'image/png' })
      const txtFile = new File(['ignore-me'], 'notes.txt', { type: 'text/plain' })

      fireEvent.paste(textarea, {
        clipboardData: {
          files: [pngFile, txtFile],
          items: [
            { kind: 'file', getAsFile: () => pngFile },
            { kind: 'file', getAsFile: () => txtFile },
          ],
        },
      })

      await waitFor(() => {
        expect(screen.getByAltText('paste-shot.png')).toBeTruthy()
      })
      expect(sendMock.mock.calls.filter(([, message]) => message.type === 'ask_user_question_activity'))
        .toEqual([[ACTIVE_TAB, { type: 'ask_user_question_activity', requestId: 'perm-1' }]])

      // Image-only answer enables Submit.
      expect(screen.getByRole('button', { name: /^submit$/i })).toHaveProperty('disabled', false)

      // Survives unmount/remount through askUserQuestionDrafts.
      first.unmount()
      render(<AskUserQuestion toolUseId="tool-1" input={SINGLE_INPUT} />)
      expect(screen.getByAltText('paste-shot.png')).toBeTruthy()

      fireEvent.click(screen.getByRole('button', { name: /^Option 2$/ }))
      fireEvent.change(screen.getByPlaceholderText('Type your answer...'), {
        target: { value: 'See screenshot' },
      })
      fireEvent.click(screen.getByRole('button', { name: /^submit$/i }))

      expect(sendMock).toHaveBeenCalledWith(ACTIVE_TAB, {
        type: 'permission_response',
        requestId: 'perm-1',
        allowed: true,
        updatedInput: {
          ...SINGLE_INPUT,
          answers: { 'Which approach should we use?': 'Option 2' },
          annotations: { 'Which approach should we use?': { notes: 'See screenshot\nAttached images: paste-shot.png' } },
        },
        attachments: [
          expect.objectContaining({
            type: 'image',
            name: 'paste-shot.png',
            mimeType: 'image/png',
            data: expect.stringMatching(/^data:image\/png;base64,/),
          }),
        ],
      })
      // Attached image remains visible and metadata suffix stays hidden in the submitted summary.
      expect(screen.getByText('Option 2 (See screenshot)')).toBeTruthy()
      expect(screen.queryByText(/Attached images:/)).toBeNull()
      expect(screen.getByAltText('paste-shot.png')).toBeTruthy()
    })

    // The question card shares the composer's attachment entry points, so a
    // path-only desktop image must preview here too instead of becoming a chip.
    it('previews a path-only desktop image attached to a question', async () => {
      const readImagePreview = vi.fn().mockResolvedValue('data:image/png;base64,REMOTE')
      window.desktopHost = {
        ...browserHost,
        kind: 'electron',
        isDesktop: true,
        files: {
          ...browserHost.files,
          getPathForFile: () => 'E:\\Tool\\Temp\\question-shot.png',
          readImagePreview,
        },
      }

      try {
        render(<AskUserQuestion toolUseId="tool-1" input={SINGLE_INPUT} />)
        const textarea = screen.getByPlaceholderText('Type your answer...')
        const pngFile = new File(['png-bytes'], 'question-shot.png', { type: 'image/png' })

        fireEvent.paste(textarea, {
          clipboardData: {
            files: [pngFile],
            items: [{ kind: 'file', getAsFile: () => pngFile }],
          },
        })

        await waitFor(() => {
          expect(screen.getByAltText('question-shot.png')).toBeTruthy()
        })
        expect(screen.getByAltText('question-shot.png').getAttribute('src'))
          .toBe('data:image/png;base64,REMOTE')
        expect(readImagePreview).toHaveBeenCalledWith('E:\\Tool\\Temp\\question-shot.png')
      } finally {
        Reflect.deleteProperty(window, 'desktopHost')
      }
    })

    it('supports uploading an image via file input and submitting an image-only answer', async () => {
      const { container } = render(<AskUserQuestion toolUseId="tool-1" input={SINGLE_INPUT} />)
      const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement
      expect(fileInput).toBeTruthy()

      const img = new File(['webp-bytes'], 'diagram.webp', { type: 'image/webp' })
      fireEvent.change(fileInput, { target: { files: [img] } })

      await waitFor(() => {
        expect(screen.getByAltText('diagram.webp')).toBeTruthy()
      })

      fireEvent.click(screen.getByRole('button', { name: /^submit$/i }))

      expect(sendMock).toHaveBeenCalledWith(ACTIVE_TAB, {
        type: 'permission_response',
        requestId: 'perm-1',
        allowed: true,
        updatedInput: {
          ...SINGLE_INPUT,
          answers: { 'Which approach should we use?': '(Image attached)' },
        },
        attachments: [
          expect.objectContaining({
            type: 'image',
            name: 'diagram.webp',
            mimeType: 'image/webp',
          }),
        ],
      })
    })

    it('carries selected option, custom notes, and attached images when clicking Chat about this', async () => {
      const { container } = render(<AskUserQuestion toolUseId="tool-1" input={SINGLE_INPUT} />)
      const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement
      const img = new File(['img-bytes'], 'reference.png', { type: 'image/png' })

      fireEvent.click(screen.getByRole('button', { name: /^Option 1$/ }))
      fireEvent.change(screen.getByPlaceholderText('Type your answer...'), {
        target: { value: 'Can we combine Option 1 with this layout?' },
      })
      fireEvent.change(fileInput, { target: { files: [img] } })

      await waitFor(() => {
        expect(screen.getByAltText('reference.png')).toBeTruthy()
      })

      fireEvent.click(screen.getByRole('button', { name: /chat about this/i }))

      expect(sendMock).toHaveBeenCalledWith(ACTIVE_TAB, {
        type: 'permission_response',
        requestId: 'perm-1',
        allowed: false,
        denyMessage: [
          '- "Which approach should we use?"',
          '  Answer: Option 1',
          '  Notes: Can we combine Option 1 with this layout?',
          '  Attached images: reference.png',
        ].join('\n'),
        attachments: [
          expect.objectContaining({
            type: 'image',
            name: 'reference.png',
            mimeType: 'image/png',
          }),
        ],
      })
      expect(screen.getByText(/Handed back to Claude/)).toBeTruthy()
      expect(screen.getByText('Option 1 (Can we combine Option 1 with this layout?)')).toBeTruthy()
      expect(screen.getByAltText('reference.png')).toBeTruthy()
    })

    it('carries custom response text alone when clicking Chat about this without picking an option', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={SINGLE_INPUT} />)

      fireEvent.change(screen.getByPlaceholderText('Type your answer...'), {
        target: { value: 'Explain the trade-offs between Option 1 and Option 2 first.' },
      })
      fireEvent.click(screen.getByRole('button', { name: /chat about this/i }))

      expect(sendMock).toHaveBeenCalledWith(ACTIVE_TAB, {
        type: 'permission_response',
        requestId: 'perm-1',
        allowed: false,
        denyMessage: '- "Which approach should we use?"\n  Answer: Explain the trade-offs between Option 1 and Option 2 first.',
      })
    })

    it('retains the card draft when respondToPermission refuses an oversized attachment payload', async () => {
      const respond = vi.spyOn(useChatStore.getState(), 'respondToPermission').mockReturnValue(false)
      try {
        const { container } = render(<AskUserQuestion toolUseId="tool-1" input={SINGLE_INPUT} />)
        const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement
        const img = new File(['big-bytes'], 'huge.png', { type: 'image/png' })
        fireEvent.change(fileInput, { target: { files: [img] } })

        await waitFor(() => {
          expect(screen.getByAltText('huge.png')).toBeTruthy()
        })

        fireEvent.click(screen.getByRole('button', { name: /^submit$/i }))

        expect(respond).toHaveBeenCalledTimes(1)
        expect(screen.getByRole('button', { name: /^submit$/i })).toBeTruthy()
        expect(screen.getByAltText('huge.png')).toBeTruthy()
      } finally {
        respond.mockRestore()
      }
    })

    it('forwards attachments on expired fallback messages for both submit and chat-about-this', async () => {
      patchSession({ pendingPermission: null, pendingPermissions: {}, chatState: 'idle' })
      const { container } = render(<AskUserQuestion toolUseId="tool-1" input={SINGLE_INPUT} />)
      expect(screen.getByRole('status').className).toContain('rounded-[var(--radius-card-inner)]')
      const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement
      const img = new File(['img-bytes'], 'expired-ref.png', { type: 'image/png' })

      fireEvent.click(screen.getByRole('button', { name: /^Option 1$/ }))
      fireEvent.change(screen.getByPlaceholderText('Type your answer...'), {
        target: { value: 'Follow this mockup' },
      })
      fireEvent.change(fileInput, { target: { files: [img] } })

      await waitFor(() => {
        expect(screen.getByAltText('expired-ref.png')).toBeTruthy()
      })

      fireEvent.click(screen.getByRole('button', { name: /chat about this/i }))

      expect(sendMock).toHaveBeenCalledWith(ACTIVE_TAB, expect.objectContaining({
        type: 'user_message',
        content: expect.stringContaining('Notes: Follow this mockup'),
        attachments: [
          expect.objectContaining({ type: 'image', name: 'expired-ref.png' }),
        ],
      }))
    })

    it('renders reloaded handed-off clarify results with attached images', () => {
      render(
        <AskUserQuestion
          toolUseId="tool-1"
          input={SINGLE_INPUT}
          result={{
            handedOff: true,
            message: 'The user wants to clarify or discuss your questions before answering.',
            attachments: [
              { type: 'image', name: 'clarify-shot.png', data: 'data:image/png;base64,aGVsbG8=' },
            ],
          }}
        />,
      )

      expect(screen.getByText('Handed off')).toBeTruthy()
      expect(screen.getByText(/Handed back to Claude/)).toBeTruthy()
      expect(screen.getByAltText('clarify-shot.png')).toBeTruthy()
      expect(screen.queryByRole('button', { name: /^submit$/i })).toBeNull()
    })

    it('calls preventDefault on non-image drag-drops and filters native desktop drops to inline images', async () => {
      const host = getDesktopHost()
      let desktopDropListener: ((event: { payload: unknown }) => void) | null = null
      const isDesktopSpy = vi.spyOn(host, 'isDesktop', 'get').mockReturnValue(true)
      const onDragDropSpy = vi.spyOn(host.webview, 'onDragDropEvent').mockImplementation(async (listener) => {
        desktopDropListener = listener as (event: { payload: unknown }) => void
        return () => { desktopDropListener = null }
      })

      try {
        render(<AskUserQuestion toolUseId="tool-1" input={SINGLE_INPUT} />)
        const dropZone = screen.getByPlaceholderText('Type your answer...').parentElement?.parentElement as HTMLElement
        expect(dropZone).toBeTruthy()

        // Non-image DOM drop must still be prevented so the webview does not navigate away.
        const pdfFile = new File(['pdf'], 'spec.pdf', { type: 'application/pdf' })
        const nonImageDrop = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent
        Object.defineProperty(nonImageDrop, 'dataTransfer', {
          value: { types: ['Files'], files: [pdfFile], dropEffect: 'none' },
        })
        fireEvent(dropZone, nonImageDrop)
        expect(nonImageDrop.defaultPrevented).toBe(true)
        expect(screen.queryByAltText('spec.pdf')).toBeNull()

        // Valid DOM image drop attaches the image.
        const pngFile = new File(['png-bytes'], 'dropped.png', { type: 'image/png' })
        const imageDrop = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent
        Object.defineProperty(imageDrop, 'dataTransfer', {
          value: { types: ['Files'], files: [pngFile], dropEffect: 'none' },
        })
        fireEvent(dropZone, imageDrop)
        await waitFor(() => {
          expect(screen.getByAltText('dropped.png')).toBeTruthy()
        })

        // Native desktop file drop attaches inline images and ignores non-inline files (.txt/.svg).
        vi.spyOn(dropZone, 'getBoundingClientRect').mockReturnValue({
          left: 0, top: 0, right: 400, bottom: 400, width: 400, height: 400, x: 0, y: 0, toJSON: () => ({}),
        })
        await waitFor(() => {
          expect(desktopDropListener).toBeTruthy()
        })
        act(() => {
          desktopDropListener?.({
            payload: {
              type: 'drop',
              paths: ['/tmp/native-shot.webp', '/tmp/notes.txt', '/tmp/vector.svg'],
              position: { x: 50, y: 50 },
            },
          })
        })
        await waitFor(() => {
          expect(screen.getByAltText('native-shot.webp')).toBeTruthy()
        })
        expect(screen.queryByText('notes.txt')).toBeNull()
        expect(screen.queryByText('vector.svg')).toBeNull()
      } finally {
        onDragDropSpy.mockRestore()
        isDesktopSpy.mockRestore()
      }
    })

    it('surfaces an error toast and keeps the draft when an oversized attachment exceeds the 16 MiB payload budget', () => {
      const oversizedData = `data:image/png;base64,${'A'.repeat(17 * 1024 * 1024)}`
      useChatStore.getState().setAskUserQuestionDraft(ACTIVE_TAB, 'tool-1', {
        activeTab: 0,
        selections: { 0: ['Option 1'] },
        freeTexts: { 0: 'Keep draft' },
        images: {
          0: [{ id: 'big-1', type: 'image', name: 'giant.png', mimeType: 'image/png', data: oversizedData }],
        },
      })

      render(<AskUserQuestion toolUseId="tool-1" input={SINGLE_INPUT} />)
      fireEvent.click(screen.getByRole('button', { name: /^submit$/i }))

      expect(sendMock.mock.calls.filter(([, message]) => message.type === 'permission_response')).toHaveLength(0)
      expect(useUIStore.getState().toasts.some((toast) => toast.type === 'error')).toBe(true)
      expect(screen.getByRole('button', { name: /^submit$/i })).toBeTruthy()
      expect((screen.getByPlaceholderText('Type your answer...') as HTMLTextAreaElement).value).toBe('Keep draft')
    })

    it('persists in-flight image submission across unmount and reopens when ATTACHMENT_PROCESSING_FAILED restores the permission', async () => {
      const first = render(<AskUserQuestion toolUseId="tool-1" input={SINGLE_INPUT} />)
      const fileInput = first.container.querySelector('input[type="file"]') as HTMLInputElement
      const img = new File(['png-bytes'], 'inflight.png', { type: 'image/png' })
      fireEvent.change(fileInput, { target: { files: [img] } })
      await waitFor(() => {
        expect(screen.getByAltText('inflight.png')).toBeTruthy()
      })
      fireEvent.change(screen.getByPlaceholderText('Type your answer...'), {
        target: { value: 'Keep on retry' },
      })
      fireEvent.click(screen.getByRole('button', { name: /^submit$/i }))

      // While waiting for server materialization, unmounting and remounting must not flash an expired form.
      first.unmount()
      render(<AskUserQuestion toolUseId="tool-1" input={SINGLE_INPUT} />)
      expect(screen.queryByRole('button', { name: /^submit$/i })).toBeNull()
      expect(screen.getByAltText('inflight.png')).toBeTruthy()

      // When server attachment materialization fails, chatStore restores pendingPermission and clears submitted.
      act(() => {
        useChatStore.getState().handleServerMessage(ACTIVE_TAB, {
          type: 'error',
          code: 'ATTACHMENT_PROCESSING_FAILED',
          message: 'Failed to process attached images',
          permissionRequestId: 'perm-1',
        })
      })

      expect(screen.getByRole('button', { name: /^submit$/i })).toBeTruthy()
      expect((screen.getByPlaceholderText('Type your answer...') as HTMLTextAreaElement).value).toBe('Keep on retry')
      expect(screen.getByAltText('inflight.png')).toBeTruthy()
    })

    it('disables image attachment and sends full structured text when a team-member AskUserQuestion expires', () => {
      const LEAD = 'lead-expired'
      const MEMBER_AGENT = 'worker@team-1'
      const MEMBER_TAB = teamMemberSessionId(LEAD, MEMBER_AGENT)
      const base = useChatStore.getState().sessions[ACTIVE_TAB]!

      useTabStore.setState({
        activeTabId: MEMBER_TAB,
        tabs: [
          { sessionId: LEAD, title: 'Lead', type: 'session', status: 'idle' },
          {
            sessionId: MEMBER_TAB,
            title: 'worker',
            type: 'team-member',
            status: 'idle',
            sourceSessionId: LEAD,
            teamLeadSessionId: LEAD,
            teamMemberAgentId: MEMBER_AGENT,
            teamIncarnationId: 'inc-1',
          },
        ],
      })
      useTeamStore.setState({
        memberTeamBySession: {
          [MEMBER_TAB]: {
            name: 'team-1',
            incarnationId: 'inc-1',
            leadSessionId: LEAD,
            members: [{ agentId: MEMBER_AGENT, name: 'worker', role: 'general-purpose', status: 'idle', sessionId: 'm-1' }],
          },
        },
      })
      useChatStore.setState({
        askUserQuestionDrafts: {},
        sessions: {
          [LEAD]: { ...base, chatState: 'idle', pendingPermission: null, pendingPermissions: {} },
          [MEMBER_TAB]: { ...base, chatState: 'idle', pendingPermission: null, pendingPermissions: {} },
        },
      })

      const sendMemberMessage = vi.spyOn(useChatStore.getState(), 'sendMessage').mockReturnValue(true)
      try {
        render(<AskUserQuestion sessionId={MEMBER_TAB} toolUseId="tool-expired" input={SINGLE_INPUT} />)

        expect(screen.queryByRole('button', { name: /attach image/i })).toBeNull()

        const textarea = screen.getByPlaceholderText('Type your answer...')
        const pngFile = new File(['png-bytes'], 'blocked.png', { type: 'image/png' })
        fireEvent.paste(textarea, {
          clipboardData: {
            files: [pngFile],
            items: [{ kind: 'file', getAsFile: () => pngFile }],
          },
        })
        expect(screen.queryByAltText('blocked.png')).toBeNull()

        fireEvent.click(screen.getByRole('button', { name: /^Option 1$/ }))
        fireEvent.change(textarea, { target: { value: 'Use the dark palette' } })
        fireEvent.click(screen.getByRole('button', { name: /send as new message/i }))

        expect(sendMemberMessage).toHaveBeenCalledWith(
          MEMBER_TAB,
          expect.stringContaining('Notes: Use the dark palette'),
          undefined,
          expect.objectContaining({
            displayContent: expect.stringContaining('Notes: Use the dark palette'),
          }),
        )
      } finally {
        sendMemberMessage.mockRestore()
        act(() => useTeamStore.setState({ memberTeamBySession: {} }))
      }
    })

    it('attributes per-question images in multi-question annotations, strips metadata in UI, and localizes image-only labels', async () => {
      useSettingsStore.setState({ locale: 'zh' })
      const multiInput = {
        questions: [
          { header: 'Q1', question: 'First?', options: [{ label: 'A1' }] },
          { header: 'Q2', question: 'Second?', options: [{ label: 'A2' }] },
        ],
      }
      const { container } = render(<AskUserQuestion toolUseId="tool-1" input={multiInput} />)
      const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement

      // Q1: image-only
      fireEvent.change(fileInput, { target: { files: [new File(['q1'], 'q1-ref.png', { type: 'image/png' })] } })
      await waitFor(() => {
        expect(screen.getByAltText('q1-ref.png')).toBeTruthy()
      })

      // Switch to Q2: option + note + image
      fireEvent.click(screen.getByRole('button', { name: /Q2$/ }))
      fireEvent.click(screen.getByRole('button', { name: /^A2$/ }))
      fireEvent.change(screen.getByPlaceholderText('输入你的回答...'), { target: { value: '保持居中' } })
      fireEvent.change(fileInput, { target: { files: [new File(['q2'], 'q2-ref.png', { type: 'image/png' })] } })
      await waitFor(() => {
        expect(screen.getByAltText('q2-ref.png')).toBeTruthy()
      })

      fireEvent.click(screen.getByRole('button', { name: /提交/ }))

      expect(sendMock).toHaveBeenCalledWith(ACTIVE_TAB, {
        type: 'permission_response',
        requestId: 'perm-1',
        allowed: true,
        updatedInput: {
          ...multiInput,
          answers: {
            'First?': '(Image attached)',
            'Second?': 'A2',
          },
          annotations: {
            'First?': { notes: 'Attached images: q1-ref.png' },
            'Second?': { notes: '保持居中\nAttached images: q2-ref.png' },
          },
        },
        attachments: [
          expect.objectContaining({ type: 'image', name: 'q1-ref.png' }),
          expect.objectContaining({ type: 'image', name: 'q2-ref.png' }),
        ],
      })

      // UI renders localized image-only text and hides the wire Attached images metadata suffix.
      expect(screen.getByText('已附加图片; A2 (保持居中)')).toBeTruthy()
      expect(screen.queryByText(/Attached images:/)).toBeNull()
    })
  })

  it('uses a multiline custom response box and submits it with Ctrl+Enter', () => {
    render(
      <AskUserQuestion
        toolUseId="tool-1"
        input={{
          questions: [
            {
              question: 'What context should we restore?',
              options: [{ label: 'Skip' }],
            },
          ],
        }}
      />,
    )

    const textarea = screen.getByPlaceholderText('Type your answer...')
    expect(textarea.tagName).toBe('TEXTAREA')
    expect(textarea.getAttribute('rows')).toBe('3')

    fireEvent.change(textarea, {
      target: { value: 'First restored context line\nSecond restored context line' },
    })
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(sendMock.mock.calls.filter(([, message]) => message.type === 'permission_response')).toHaveLength(0)

    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true })

    expect(sendMock).toHaveBeenCalledWith(ACTIVE_TAB, {
      type: 'permission_response',
      requestId: 'perm-1',
      allowed: true,
      updatedInput: {
        questions: [
          {
            question: 'What context should we restore?',
            options: [{ label: 'Skip' }],
          },
        ],
        answers: {
          'What context should we restore?': 'First restored context line\nSecond restored context line',
        },
      },
    })
  })

  it('renders aborted permission results as terminal instead of asking again', () => {
    useChatStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [ACTIVE_TAB]: {
          ...state.sessions[ACTIVE_TAB]!,
          pendingPermission: null,
          chatState: 'idle',
        },
      },
    }))

    render(
      <AskUserQuestion
        toolUseId="tool-1"
        input={{
          questions: [
            {
              question: 'Which scope?',
              options: [{ label: 'Single page' }, { label: 'Tabs' }],
            },
          ],
        }}
        result="Tool permission request failed: AbortError"
      />,
    )

    expect(screen.queryByPlaceholderText('Type your answer...')).toBeNull()
    expect(screen.queryByRole('button', { name: /submit/i })).toBeNull()
    expect(screen.getByText(/Tool permission request failed: AbortError/)).toBeTruthy()
  })

  describe('moving to the next question', () => {
    const TWO_QUESTIONS = {
      questions: [
        {
          header: 'Q1',
          question: 'First question?',
          options: [{ label: 'A1' }, { label: 'B1' }],
        },
        {
          header: 'Q2',
          question: 'Second question?',
          options: [{ label: 'A2' }, { label: 'B2' }],
        },
      ],
    }

    const nextButton = () => screen.getByRole('button', { name: /next/i })
    const typeCustomAnswer = (value: string) => fireEvent.change(
      screen.getByPlaceholderText('Type your answer...'),
      { target: { value } },
    )

    it('is not rendered for a single-question prompt', () => {
      render(
        <AskUserQuestion
          toolUseId="tool-1"
          input={{
            questions: [
              { question: 'Ship it?', options: [{ label: 'Yes' }, { label: 'No' }] },
            ],
          }}
        />,
      )

      expect(screen.queryByRole('button', { name: /next/i })).toBeNull()
    })

    // ChatGPT gates its next arrow on the same condition: not being able to move
    // on is what keeps a question from being skipped by accident.
    it('is disabled until the question on screen is answered', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)

      expect(nextButton()).toHaveProperty('disabled', true)

      typeCustomAnswer('custom-q1')

      expect(nextButton()).toHaveProperty('disabled', false)
    })

    it('shows the next question when clicked', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)

      typeCustomAnswer('custom-q1')
      fireEvent.click(nextButton())

      expect(screen.getByText('Second question?')).toBeTruthy()
      expect(screen.queryByText('First question?')).toBeNull()
    })

    it('advances on its own after a single-select pick, without submitting', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)

      fireEvent.click(screen.getByRole('button', { name: /^A1$/ }))

      expect(screen.getByText('Second question?')).toBeTruthy()
      expect(sendMock.mock.calls.filter(([, message]) => message.type === 'permission_response')).toHaveLength(0)
    })

    it('stays put on a multi-select pick', () => {
      render(
        <AskUserQuestion
          toolUseId="tool-1"
          input={{
            questions: [
              {
                header: 'Q1',
                question: 'First question?',
                multiSelect: true,
                options: [{ label: 'A1' }, { label: 'B1' }],
              },
              {
                header: 'Q2',
                question: 'Second question?',
                options: [{ label: 'A2' }],
              },
            ],
          }}
        />,
      )

      fireEvent.click(screen.getByRole('button', { name: /^A1$/ }))

      expect(screen.getByText('First question?')).toBeTruthy()
      expect(screen.queryByText('Second question?')).toBeNull()
    })

    it('stays put when a pick is toggled back off', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)

      fireEvent.click(screen.getByRole('button', { name: /^A1$/ }))
      fireEvent.click(screen.getByRole('button', { name: /Q1$/ }))
      fireEvent.click(screen.getByRole('button', { name: /^A1$/ }))

      expect(screen.getByText('First question?')).toBeTruthy()
    })

    it('is not rendered on the last question', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)

      typeCustomAnswer('custom-q1')
      fireEvent.click(nextButton())

      expect(screen.getByText('Second question?')).toBeTruthy()
      expect(screen.queryByRole('button', { name: /next/i })).toBeNull()
    })

    // #2014: Ctrl/⌘+→ is the keyboard form of the Next button, and shares its
    // gate. fireEvent returns false when the event was default-prevented.
    const keyDownOn = (
      target: HTMLElement,
      key: string,
      modifiers: {
        ctrlKey?: boolean
        metaKey?: boolean
        altKey?: boolean
        shiftKey?: boolean
        repeat?: boolean
      } = { ctrlKey: true },
    ) => fireEvent.keyDown(target, { key, ...modifiers })
    const pressNextShortcut = (
      modifiers: { ctrlKey?: boolean; metaKey?: boolean; repeat?: boolean } = { ctrlKey: true },
    ) => keyDownOn(screen.getByPlaceholderText('Type your answer...'), 'ArrowRight', modifiers)
    const sentPermissionResponses = () =>
      sendMock.mock.calls.filter(([, message]) => message.type === 'permission_response')
    const mockPlatform = (target: 'mac' | 'win') => {
      const platformSpy = vi.spyOn(navigator, 'platform', 'get').mockReturnValue(
        target === 'mac' ? 'MacIntel' : 'Win32',
      )
      const userAgentSpy = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
        target === 'mac'
          ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)'
          : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      )
      return () => {
        platformSpy.mockRestore()
        userAgentSpy.mockRestore()
      }
    }

    it('advances with Ctrl+→ once the question on screen is answered', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)

      typeCustomAnswer('custom-q1')

      // The card owns the key while it can advance, so the textarea's word-wise
      // cursor movement must not also run.
      expect(pressNextShortcut()).toBe(false)

      expect(screen.getByText('Second question?')).toBeTruthy()
      expect(screen.queryByText('First question?')).toBeNull()
    })

    it('uses ⌘+→ on macOS and leaves Ctrl+→ free for system shortcuts', () => {
      const restore = mockPlatform('mac')
      try {
        render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)

        typeCustomAnswer('custom-q1')
        // Ctrl+→ switches macOS Spaces and must not be claimed on macOS.
        expect(pressNextShortcut({ ctrlKey: true })).toBe(true)
        expect(screen.getByText('First question?')).toBeTruthy()

        expect(pressNextShortcut({ metaKey: true })).toBe(false)
        expect(screen.getByText('Second question?')).toBeTruthy()
      } finally {
        restore()
      }
    })

    it('ignores Win/Meta+→ on Windows and ignores simultaneous Ctrl+⌘ chords', () => {
      const restore = mockPlatform('win')
      try {
        render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)

        typeCustomAnswer('custom-q1')
        expect(pressNextShortcut({ metaKey: true })).toBe(true)
        expect(pressNextShortcut({ ctrlKey: true, metaKey: true })).toBe(true)
        expect(screen.getByText('First question?')).toBeTruthy()

        expect(pressNextShortcut({ ctrlKey: true })).toBe(false)
        fireEvent.click(screen.getByRole('button', { name: /^A2$/ }))
        const option = screen.getByRole('button', { name: /^A2$/ })
        expect(keyDownOn(option, 'Enter', { ctrlKey: true, metaKey: true })).toBe(true)
        expect(sentPermissionResponses()).toHaveLength(0)
      } finally {
        restore()
      }
    })

    it('preserves macOS ⌘+→ end-of-line editing mid-line in the textarea and advances at line end', () => {
      const restore = mockPlatform('mac')
      try {
        render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)

        const textarea = screen.getByPlaceholderText('Type your answer...') as HTMLTextAreaElement
        typeCustomAnswer('first line\nsecond line')

        // Mid-line caret: let macOS jump to end of line instead of switching tabs.
        textarea.setSelectionRange(3, 3)
        expect(keyDownOn(textarea, 'ArrowRight', { metaKey: true })).toBe(true)
        expect(screen.getByText('First question?')).toBeTruthy()

        // Active text selection: also preserve native editing.
        textarea.setSelectionRange(0, 5)
        expect(keyDownOn(textarea, 'ArrowRight', { metaKey: true })).toBe(true)
        expect(screen.getByText('First question?')).toBeTruthy()

        // Caret at end of the first line (before '\n'): native ⌘→ is a no-op, so advance.
        textarea.setSelectionRange(10, 10)
        expect(keyDownOn(textarea, 'ArrowRight', { metaKey: true })).toBe(false)
        expect(screen.getByText('Second question?')).toBeTruthy()
      } finally {
        restore()
      }
    })

    it('supports Ctrl/⌘+← to return to the previous question without breaking textarea editing', () => {
      const restore = mockPlatform('mac')
      try {
        render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)

        fireEvent.click(screen.getByRole('button', { name: /^A1$/ }))
        expect(screen.getByText('Second question?')).toBeTruthy()

        // Inside textarea with caret past start: preserve native line-start editing.
        const textarea = screen.getByPlaceholderText('Type your answer...') as HTMLTextAreaElement
        typeCustomAnswer('draft-q2')
        textarea.setSelectionRange(4, 4)
        expect(keyDownOn(textarea, 'ArrowLeft', { metaKey: true })).toBe(true)
        expect(screen.getByText('Second question?')).toBeTruthy()

        // Caret at very start of textarea: step back to Q1.
        textarea.setSelectionRange(0, 0)
        expect(keyDownOn(textarea, 'ArrowLeft', { metaKey: true })).toBe(false)
        expect(screen.getByText('First question?')).toBeTruthy()

        // Already on Q1: ArrowLeft does nothing and is not prevented.
        expect(keyDownOn(screen.getByRole('button', { name: /^A1$/ }), 'ArrowLeft', { metaKey: true })).toBe(true)

        // Advance back to Q2, then step back from an option button.
        expect(keyDownOn(screen.getByRole('button', { name: /^A1$/ }), 'ArrowRight', { metaKey: true })).toBe(false)
        expect(screen.getByText('Second question?')).toBeTruthy()
        expect(keyDownOn(screen.getByRole('button', { name: /^A2$/ }), 'ArrowLeft', { metaKey: true })).toBe(false)
        expect(screen.getByText('First question?')).toBeTruthy()
      } finally {
        restore()
      }
    })

    it('ignores repeated keydown events on ArrowRight and Enter', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)

      typeCustomAnswer('custom-q1')
      expect(pressNextShortcut({ ctrlKey: true, repeat: true })).toBe(false)
      expect(screen.getByText('First question?')).toBeTruthy()

      expect(pressNextShortcut({ ctrlKey: true })).toBe(false)
      expect(screen.getByText('Second question?')).toBeTruthy()

      typeCustomAnswer('custom-q2')
      expect(keyDownOn(screen.getByPlaceholderText('Type your answer...'), 'Enter', { ctrlKey: true, repeat: true })).toBe(false)
      expect(sentPermissionResponses()).toHaveLength(0)
    })

    it('ignores Ctrl+→ while the question is unanswered', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)

      // Not prevented: with nothing answered, the textarea keeps Ctrl+→ for
      // its own word-wise cursor movement.
      expect(pressNextShortcut()).toBe(true)

      expect(screen.getByText('First question?')).toBeTruthy()
      expect(screen.queryByText('Second question?')).toBeNull()
    })

    it('ignores Ctrl+→ on the last question and does not submit', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)

      typeCustomAnswer('custom-q1')
      pressNextShortcut()
      typeCustomAnswer('custom-q2')

      expect(pressNextShortcut()).toBe(true)

      expect(screen.getByText('Second question?')).toBeTruthy()
      expect(sentPermissionResponses()).toHaveLength(0)
    })

    it('ignores Ctrl+→ on a single-question card', () => {
      render(
        <AskUserQuestion
          toolUseId="tool-1"
          input={{ questions: [{ question: 'Ship it?', options: [{ label: 'Yes' }, { label: 'No' }] }] }}
        />,
      )

      // Not prevented: no next question exists, so the textarea keeps the key.
      expect(pressNextShortcut()).toBe(true)
      expect(screen.getByText('Ship it?')).toBeTruthy()
    })

    it('moves focus to the next question first option when advancing from an option, and keeps textarea focus when typing', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)

      typeCustomAnswer('custom-q1')
      const firstOption = screen.getByRole('button', { name: /^A1$/ })
      firstOption.focus()

      keyDownOn(firstOption, 'ArrowRight')

      expect(screen.getByText('Second question?')).toBeTruthy()
      expect(document.activeElement).toBe(screen.getByRole('button', { name: /^A2$/ }))

      // Going back from the textarea keeps focus in the textarea.
      const textarea = screen.getByPlaceholderText('Type your answer...') as HTMLTextAreaElement
      textarea.focus()
      textarea.setSelectionRange(0, 0)
      keyDownOn(textarea, 'ArrowLeft')
      expect(screen.getByText('First question?')).toBeTruthy()
      expect(document.activeElement).toBe(textarea)
    })

    it('focuses the textarea when advancing from an option onto a free-text-only question', () => {
      render(
        <AskUserQuestion
          toolUseId="tool-1"
          input={{
            questions: [
              { header: 'Q1', question: 'First question?', options: [{ label: 'A1' }] },
              { header: 'Q2', question: 'Explain why?' },
            ],
          }}
        />,
      )

      typeCustomAnswer('note')
      const option = screen.getByRole('button', { name: /^A1$/ })
      option.focus()
      keyDownOn(option, 'ArrowRight')

      expect(screen.getByText('Explain why?')).toBeTruthy()
      expect(document.activeElement).toBe(screen.getByPlaceholderText('Type your answer...'))
    })

    it('keeps card focus when clicking Next onto the last question so Ctrl+Enter still submits', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)

      typeCustomAnswer('custom-q1')
      // Mouse click (detail: 1) unmounts Next on the last question; focus stays on the card.
      fireEvent.click(nextButton(), { detail: 1 })
      expect(screen.getByText('Second question?')).toBeTruthy()
      expect(document.activeElement).not.toBe(document.body)

      typeCustomAnswer('custom-q2')
      fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Enter', ctrlKey: true })
      expect(sentPermissionResponses()).toHaveLength(1)
    })

    it('ignores keyboard shortcuts once the card has been submitted', () => {
      render(
        <AskUserQuestion
          toolUseId="tool-1"
          input={TWO_QUESTIONS}
          result={{
            answers: {
              'First question?': 'A1',
              'Second question?': 'A2',
            },
            attachments: [
              { id: 'img-1', type: 'image', name: 'shot.png', previewUrl: 'data:image/png;base64,AA==' },
            ],
          }}
        />,
      )

      const previewButton = screen.getByRole('button', { name: /shot\.png/i })
      expect(keyDownOn(previewButton, 'ArrowRight', { ctrlKey: true })).toBe(true)
      expect(keyDownOn(previewButton, 'Enter', { ctrlKey: true })).toBe(true)
      expect(screen.getByText('First question?')).toBeTruthy()
    })

    it('does not steal the arrow keys while an IME is composing', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)

      const textarea = screen.getByPlaceholderText('Type your answer...')
      typeCustomAnswer('custom-q1')

      fireEvent.compositionStart(textarea)
      pressNextShortcut()
      expect(screen.getByText('First question?')).toBeTruthy()

      fireEvent.compositionEnd(textarea)
      pressNextShortcut()
      expect(screen.getByText('Second question?')).toBeTruthy()
    })

    it('submits every answer after walking the questions', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)

      fireEvent.click(screen.getByRole('button', { name: /^A1$/ }))
      fireEvent.click(screen.getByRole('button', { name: /^A2$/ }))
      fireEvent.click(screen.getByRole('button', { name: /submit/i }))

      expect(sendMock).toHaveBeenCalledWith(ACTIVE_TAB, {
        type: 'permission_response',
        requestId: 'perm-1',
        allowed: true,
        updatedInput: {
          ...TWO_QUESTIONS,
          answers: {
            'First question?': 'A1',
            'Second question?': 'A2',
          },
        },
      })
    })

    // Keyboard pickers leave focus on the option button, so Ctrl+Enter has to
    // work from there too — it used to be wired to the textarea alone.
    it('submits with Ctrl+Enter from an option, not just from the textarea', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)

      fireEvent.click(screen.getByRole('button', { name: /^A1$/ }))
      const secondOption = screen.getByRole('button', { name: /^A2$/ })
      fireEvent.click(secondOption)

      expect(fireEvent.keyDown(secondOption, { key: 'Enter', ctrlKey: true })).toBe(false)

      expect(sendMock).toHaveBeenCalledWith(ACTIVE_TAB, {
        type: 'permission_response',
        requestId: 'perm-1',
        allowed: true,
        updatedInput: {
          ...TWO_QUESTIONS,
          answers: {
            'First question?': 'A1',
            'Second question?': 'A2',
          },
        },
      })
    })

    it('claims Ctrl+Enter without submitting before every question is answered', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)

      const option = screen.getByRole('button', { name: /^A1$/ })

      // Prevented so it cannot fall through to the focused option's default
      // Enter activation, but nothing is submitted.
      expect(keyDownOn(option, 'Enter')).toBe(false)
      expect(sentPermissionResponses()).toHaveLength(0)
    })

    it('submits once when Ctrl+Enter is pressed in the textarea', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)

      fireEvent.click(screen.getByRole('button', { name: /^A1$/ }))
      fireEvent.click(screen.getByRole('button', { name: /^A2$/ }))

      fireEvent.keyDown(screen.getByPlaceholderText('Type your answer...'), {
        key: 'Enter',
        ctrlKey: true,
      })

      expect(sentPermissionResponses()).toHaveLength(1)
    })
  })

  describe('chat about this', () => {
    const SCOPE_INPUT = {
      questions: [
        {
          question: 'Which scope?',
          options: [{ label: 'Single page' }, { label: 'Tabs' }],
        },
      ],
    }

    // The whole point of the button: you reach for it precisely when none of
    // the options fit, which is when nothing is selected. Gating it on
    // `allAnswered` like Submit would make it unreachable in its own use case.
    it('stays enabled with nothing selected, unlike submit', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={SCOPE_INPUT} />)

      expect(screen.getByRole('button', { name: /submit/i })).toHaveProperty('disabled', true)
      expect(screen.getByRole('button', { name: /chat about this/i })).toHaveProperty(
        'disabled',
        false,
      )
    })

    it('denies the permission so the text reaches the model, rather than answering', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={SCOPE_INPUT} />)

      fireEvent.click(screen.getByRole('button', { name: /chat about this/i }))

      expect(sendMock).toHaveBeenCalledWith(ACTIVE_TAB, {
        type: 'permission_response',
        requestId: 'perm-1',
        allowed: false,
        denyMessage: '- "Which scope?"\n  (No answer provided)',
      })
    })

    it('carries answers already filled in so the handoff does not discard them', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={SCOPE_INPUT} />)

      fireEvent.click(screen.getByRole('button', { name: /^Tabs$/ }))
      fireEvent.click(screen.getByRole('button', { name: /chat about this/i }))

      expect(sendMock).toHaveBeenCalledWith(ACTIVE_TAB, {
        type: 'permission_response',
        requestId: 'perm-1',
        allowed: false,
        denyMessage: '- "Which scope?"\n  Answer: Tabs',
      })
    })

    it('reports the handoff instead of claiming the question was answered', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={SCOPE_INPUT} />)

      fireEvent.click(screen.getByRole('button', { name: /^Tabs$/ }))
      fireEvent.click(screen.getByRole('button', { name: /chat about this/i }))

      expect(screen.getByText(/Handed back to Claude/)).toBeTruthy()
      expect(screen.queryByText(/Answered:/)).toBeNull()
      expect(screen.queryByRole('button', { name: /chat about this/i })).toBeNull()
    })

    // Regression: the status badge is rendered from its own branch, so it kept
    // reading "Answered" after a handoff even while the body said otherwise.
    it('does not badge the handoff as answered', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={SCOPE_INPUT} />)

      fireEvent.click(screen.getByRole('button', { name: /^Tabs$/ }))
      fireEvent.click(screen.getByRole('button', { name: /chat about this/i }))

      expect(screen.getByText('Handed off')).toBeTruthy()
      expect(screen.queryByText('Answered')).toBeNull()
    })

    it('ignores a second click once the handoff is sent', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={SCOPE_INPUT} />)

      const chatButton = screen.getByRole('button', { name: /chat about this/i })
      fireEvent.click(chatButton)
      fireEvent.click(chatButton)

      expect(sendMock.mock.calls.filter(([, message]) => message.type === 'permission_response')).toHaveLength(1)
    })
  })

  /**
   * The card is rendered from the transcript, so it outlives the live permission
   * request it belongs to. Before this, that state rendered a fully editable form
   * whose Submit and Chat buttons were silently dead: a question nobody was
   * waiting for any more, with no way to answer it and nothing saying why.
   */
  describe('question with no live request left', () => {
    const SCOPE_INPUT = {
      questions: [
        {
          question: 'Which scope?',
          options: [{ label: 'Single page' }, { label: 'Tabs' }],
        },
      ],
    }

    const dropPendingRequest = (chatState: PerSessionState['chatState'] = 'idle') =>
      patchSession({ pendingPermission: null, pendingPermissions: {}, chatState })

    const submitButton = () => screen.getByRole('button', { name: /submit|send as new message/i })
    const chatButton = () => screen.getByRole('button', { name: /chat about this/i })

    it.each(['answer', 'clarify'] as const)('retains an expired question when the %s message is refused', (action) => {
      dropPendingRequest()
      const send = vi.spyOn(useChatStore.getState(), 'sendMessage').mockReturnValue(false)
      try {
        render(<AskUserQuestion toolUseId="tool-1" input={SCOPE_INPUT} />)
        fireEvent.click(screen.getByRole('button', { name: /^Tabs$/ }))
        fireEvent.click(action === 'answer' ? submitButton() : chatButton())

        expect(send).toHaveBeenCalledTimes(1)
        expect(screen.queryByText(/Sent as a new message|Handed off/)).toBeNull()
        expect(submitButton()).not.toHaveProperty('disabled', true)
        expect(screen.getByRole('button', { name: /^Tabs$/ }).getAttribute('aria-pressed')).toBe('true')
      } finally {
        send.mockRestore()
      }
    })

    // The accident's reverse guard: as long as the request is live, both actions
    // must stay usable. If this ever goes red, the fix has swallowed the prompt
    // it was supposed to protect.
    it('keeps both actions usable while a live request is waiting', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={SCOPE_INPUT} />)

      expect(chatButton()).toHaveProperty('disabled', false)
      fireEvent.click(screen.getByRole('button', { name: /^Tabs$/ }))
      expect(submitButton()).toHaveProperty('disabled', false)
      expect(screen.queryByText(/no longer waiting/)).toBeNull()
    })

    it('says so, and sends the answers as a new message instead of answering', () => {
      dropPendingRequest()
      render(<AskUserQuestion toolUseId="tool-1" input={SCOPE_INPUT} />)

      expect(screen.getByText(/no longer waiting/)).toBeTruthy()
      expect(screen.getByText('Expired')).toBeTruthy()

      fireEvent.click(screen.getByRole('button', { name: /^Single page$/ }))
      fireEvent.click(submitButton())

      expect(sendMock).toHaveBeenCalledTimes(1)
      expect(sendMock).toHaveBeenCalledWith(ACTIVE_TAB, expect.objectContaining({
        type: 'user_message',
        content: expect.stringContaining('- "Which scope?"\n  Answer: Single page'),
      }))
      expect(sendMock).not.toHaveBeenCalledWith(
        ACTIVE_TAB,
        expect.objectContaining({ type: 'permission_response' }),
      )
    })

    it('hands the question back as a message when there is nothing to deny', () => {
      dropPendingRequest()
      render(<AskUserQuestion toolUseId="tool-1" input={SCOPE_INPUT} />)

      fireEvent.click(chatButton())

      expect(sendMock).toHaveBeenCalledTimes(1)
      expect(sendMock).toHaveBeenCalledWith(ACTIVE_TAB, expect.objectContaining({
        type: 'user_message',
        content: expect.stringContaining('Start by asking them what they would like to clarify'),
      }))
    })

    // The card renders as soon as the tool_use block is complete, which is before
    // the can_use_tool request lands. Judging that window as expired would flash a
    // bogus notice — and a click there would send a message that cancels the very
    // turn waiting on the prompt.
    it('stays neutral while the session is still mid-turn', () => {
      dropPendingRequest('tool_executing')
      render(<AskUserQuestion toolUseId="tool-1" input={SCOPE_INPUT} />)

      expect(screen.queryByText(/no longer waiting/)).toBeNull()
      expect(submitButton()).toHaveProperty('disabled', true)
      expect(chatButton()).toHaveProperty('disabled', true)

      fireEvent.click(chatButton())
      expect(sendMock).not.toHaveBeenCalled()
    })

    // Server status messages can flip chatState to idle without touching the
    // permission record, so `pendingRequest` — not chatState — decides the channel.
    it('answers through the permission channel while a request still exists', () => {
      patchSession({ chatState: 'idle' })
      render(<AskUserQuestion toolUseId="tool-1" input={SCOPE_INPUT} />)

      fireEvent.click(screen.getByRole('button', { name: /^Tabs$/ }))
      fireEvent.click(submitButton())

      expect(sendMock).toHaveBeenCalledWith(ACTIVE_TAB, {
        type: 'permission_response',
        requestId: 'perm-1',
        allowed: true,
        updatedInput: { ...SCOPE_INPUT, answers: { 'Which scope?': 'Tabs' } },
      })
    })

    it('queues the message when a new turn started between render and click', () => {
      dropPendingRequest()
      render(
        <AskUserQuestion toolUseId="tool-1" input={SCOPE_INPUT} supersededByUserMessage />,
      )

      fireEvent.click(screen.getByRole('button', { name: /^Tabs$/ }))
      // The user already spoke past this question, so it stays expired — but the
      // session is busy again, and interrupting that turn would be worse.
      act(() => patchSession({ chatState: 'thinking' }))
      fireEvent.click(submitButton())

      expect(sendMock).not.toHaveBeenCalled()
      const queued = useChatStore.getState().sessions[ACTIVE_TAB]?.queuedUserMessages ?? []
      expect(queued).toHaveLength(1)
      expect(queued[0]?.content).toContain('Answer: Tabs')
    })

    it('reports the message as sent instead of leaving the form editable', () => {
      dropPendingRequest()
      render(<AskUserQuestion toolUseId="tool-1" input={SCOPE_INPUT} />)

      fireEvent.click(screen.getByRole('button', { name: /^Tabs$/ }))
      fireEvent.click(submitButton())

      expect(screen.getByText(/Sent as a new message/)).toBeTruthy()
      expect(screen.queryByPlaceholderText('Type your answer...')).toBeNull()
      expect(screen.queryByRole('button', { name: /send as new message/i })).toBeNull()
    })

    // While reconnecting, the replayed permission snapshot may not have arrived
    // yet: an empty pending map there means "unknown", not "expired".
    it('stays neutral while the session is not connected', () => {
      patchSession({
        pendingPermission: null,
        pendingPermissions: {},
        chatState: 'idle',
        connectionState: 'reconnecting',
      })
      render(<AskUserQuestion toolUseId="tool-1" input={SCOPE_INPUT} />)

      expect(screen.queryByText(/no longer waiting/)).toBeNull()
      expect(chatButton()).toHaveProperty('disabled', true)
    })
  })

  /**
   * Switching tabs unmounts the whole session page (ContentRouter renders only
   * the active tab) and the virtualized message list unmounts cards that scroll
   * out of its window. The answers are the user's work, so they live in the
   * store while the card is gone.
   */
  describe('answers survive an unmount', () => {
    const TWO_QUESTIONS = {
      questions: [
        {
          header: 'Q1',
          question: 'First question?',
          options: [{ label: 'A1' }, { label: 'B1' }],
        },
        {
          header: 'Q2',
          question: 'Second question?',
          options: [{ label: 'A2' }],
        },
      ],
    }

    const storedDraft = () =>
      useChatStore.getState().askUserQuestionDrafts[ACTIVE_TAB]?.['tool-1']

    it('restores picks, free text and the question on screen', () => {
      const first = render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)

      fireEvent.click(screen.getByRole('button', { name: /^A1$/ }))
      fireEvent.change(screen.getByPlaceholderText('Type your answer...'), {
        target: { value: 'custom q2' },
      })
      first.unmount()

      render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)

      // The single-select pick advanced to Q2 before the unmount; both the tab
      // and the answer have to come back.
      expect(screen.getByText('Second question?')).toBeTruthy()
      expect((screen.getByPlaceholderText('Type your answer...') as HTMLTextAreaElement).value)
        .toBe('custom q2')
      fireEvent.click(screen.getByRole('button', { name: /Q1$/ }))
      expect(screen.getByRole('button', { name: /^A1$/ }).getAttribute('aria-pressed')).toBe('true')
    })

    it('does not resurrect the form once the question was submitted', () => {
      const first = render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)

      fireEvent.click(screen.getByRole('button', { name: /^A1$/ }))
      fireEvent.click(screen.getByRole('button', { name: /^A2$/ }))
      fireEvent.click(screen.getByRole('button', { name: /submit/i }))
      first.unmount()

      // Before tool_result arrives, remounting (e.g. virtual scroll, tab switch,
      // or history key reconciliation) must keep the submitted state instead of
      // reopening an empty form.
      expect(storedDraft()?.submitted).toBe(true)
      const inFlight = render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)
      expect(screen.queryByRole('button', { name: /submit/i })).toBeNull()
      expect(screen.queryByPlaceholderText('Type your answer...')).toBeNull()
      expect(screen.getByText('A1; A2')).toBeTruthy()
      inFlight.unmount()

      render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} result={{ answers: {
        'First question?': 'A1',
        'Second question?': 'A2',
      } }} />)

      expect(storedDraft()).toBeUndefined()
      expect(screen.queryByPlaceholderText('Type your answer...')).toBeNull()
      expect(sendMock.mock.calls.filter(([, message]) => message.type === 'permission_response')).toHaveLength(1)
    })

    it('keeps a submitted card closed when a stale in-flight permission_request arrives for the same requestId', () => {
      const input = {
        questions: [
          {
            question: 'Should we persist data?',
            options: [{ label: 'No' }, { label: 'Yes' }],
          },
        ],
      }
      render(<AskUserQuestion toolUseId="tool-1" input={input} />)

      fireEvent.click(screen.getByRole('button', { name: /^Yes$/ }))
      fireEvent.click(screen.getByRole('button', { name: /^submit$/i }))
      expect(screen.queryByRole('button', { name: /^submit$/i })).toBeNull()

      // Simulate an in-flight deadline/activity broadcast or replay arriving
      // after the optimistic submit cleared pendingPermissions.
      act(() => {
        useChatStore.getState().handleServerMessage(ACTIVE_TAB, {
          type: 'permission_request',
          requestId: 'perm-1',
          toolName: 'AskUserQuestion',
          toolUseId: 'tool-1',
          input,
          autoAnswerDeadline: null,
        })
      })

      expect(useChatStore.getState().sessions[ACTIVE_TAB]?.pendingPermissions).toEqual({})
      expect(screen.queryByRole('button', { name: /^submit$/i })).toBeNull()
      expect(screen.queryByPlaceholderText('Type your answer...')).toBeNull()
      expect(screen.getByText('Yes')).toBeTruthy()
    })

    it('keeps a fixed-choice submitted card closed across a remount before tool_result arrives', () => {
      const fixedInput = {
        allowFreeText: false,
        questions: [
          {
            question: 'Pick a target environment',
            options: [{ label: 'Staging' }, { label: 'Production' }],
          },
        ],
      }
      const first = render(<AskUserQuestion toolUseId="tool-1" input={fixedInput} />)

      fireEvent.click(screen.getByRole('button', { name: /^Staging$/ }))
      fireEvent.click(screen.getByRole('button', { name: /^submit$/i }))
      first.unmount()

      render(<AskUserQuestion toolUseId="tool-1" input={fixedInput} />)

      expect(screen.queryByRole('button', { name: /^submit$/i })).toBeNull()
      expect(screen.getByText('Staging')).toBeTruthy()
    })

    it('reopens with the saved draft when a genuine post-reconnect replay restores a lost submission', () => {
      const input = {
        questions: [
          {
            question: 'Should we persist data?',
            options: [{ label: 'No' }, { label: 'Yes' }],
          },
        ],
      }
      const first = render(<AskUserQuestion toolUseId="tool-1" input={input} />)

      fireEvent.click(screen.getByRole('button', { name: /^Yes$/ }))
      fireEvent.click(screen.getByRole('button', { name: /^submit$/i }))
      first.unmount()

      // Simulate socket drop clearing responded tracking, then server replaying
      // the still-pending permission request on reconnect before remounting.
      act(() => {
        patchSession({ respondedPermissionRequestIds: {}, connectionState: 'connected' })
        useChatStore.getState().handleServerMessage(ACTIVE_TAB, {
          type: 'permission_request',
          requestId: 'perm-1',
          toolName: 'AskUserQuestion',
          toolUseId: 'tool-1',
          input,
        })
      })

      render(<AskUserQuestion toolUseId="tool-1" input={input} />)

      expect(screen.getByRole('button', { name: /^submit$/i })).toBeTruthy()
      expect(screen.getByRole('button', { name: /^Yes$/ }).getAttribute('aria-pressed')).toBe('true')
    })

    it('keeps the sent-as-message marker across a remount', () => {
      patchSession({ pendingPermission: null, pendingPermissions: {}, chatState: 'idle' })
      const first = render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)

      fireEvent.click(screen.getByRole('button', { name: /^A1$/ }))
      fireEvent.click(screen.getByRole('button', { name: /^A2$/ }))
      fireEvent.click(screen.getByRole('button', { name: /send as new message/i }))
      first.unmount()

      render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)

      expect(screen.getByText(/Sent as a new message/)).toBeTruthy()
      expect(screen.queryByRole('button', { name: /send as new message/i })).toBeNull()
      expect(sendMock).toHaveBeenCalledTimes(1)
    })

    it('leaves nothing behind when the card was never filled in', () => {
      const first = render(<AskUserQuestion toolUseId="tool-1" input={TWO_QUESTIONS} />)

      first.unmount()

      expect(storedDraft()).toBeUndefined()
    })
  })

  // Issue #1400. The input is whatever the model emitted. The server validates it and
  // answers a bad call with InputValidationError, but the transcript keeps the
  // tool_use as sent, so a card is rebuilt from it on every replay. One provider's
  // tool-call parser turned "`rm <path>`" inside a description into an object
  // ({ $text, path }); rendering that as a child threw React #31, which took the
  // whole app down — again on every launch, since the open tab is restored.
  describe('input the model got wrong', () => {
    // The exact shape from the report: text around an inline <path> became an object.
    const BROKEN_TEXT = {
      path: '`（一次一个，不用 wildcard）。CLAUDE.md 禁止 wildcard 删多个文件。',
      $text: '我会逐个执行 `rm ',
    }
    const INVALID_INPUT_RESULT =
      '<tool_use_error>InputValidationError: AskUserQuestion failed due to the following issue:\n' +
      'The parameter `questions[0].options[0].description` type is expected as `string` but provided as `object`</tool_use_error>'

    function singleQuestion(question: Record<string, unknown>) {
      return { questions: [{ question: 'Pick one?', ...question }] }
    }

    it('renders the rest of a question whose option description is an object', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={singleQuestion({
        question: 'Delete these 5 files?',
        header: 'Confirm',
        options: [
          { label: 'Delete all 5', description: BROKEN_TEXT },
          { label: 'Wait', description: 'Back up first.' },
        ],
      })} />)

      expect(screen.getByText('Delete these 5 files?')).toBeTruthy()
      // The broken description is dropped with nothing rendered in its place.
      expect(screen.getByRole('button', { name: /^Delete all 5$/ })).toBeTruthy()
      // Its sound sibling keeps its own.
      expect(screen.getByText('Back up first.')).toBeTruthy()
    })

    it('still answers a question that has a broken option, handing the original input back', () => {
      const input = singleQuestion({
        question: 'Delete these 5 files?',
        options: [{ label: 'Delete all 5', description: BROKEN_TEXT }, { label: 'Wait' }],
      })
      render(<AskUserQuestion toolUseId="tool-1" input={input} />)

      fireEvent.click(screen.getByRole('button', { name: /^Wait$/ }))
      fireEvent.click(screen.getByRole('button', { name: /submit/i }))

      // Only what is shown is cleaned up; the answer travels with the input untouched.
      expect(sendMock).toHaveBeenCalledWith(ACTIVE_TAB, {
        type: 'permission_response',
        requestId: 'perm-1',
        allowed: true,
        updatedInput: { ...input, answers: { 'Delete these 5 files?': 'Wait' } },
      })
    })

    it('shows a failed call from history together with its error result', () => {
      render(<AskUserQuestion
        toolUseId="tool-failed"
        input={singleQuestion({
          question: 'Delete these 5 files?',
          options: [{ label: 'Delete all 5', description: BROKEN_TEXT }, { label: 'Wait' }],
        })}
        result={INVALID_INPUT_RESULT}
      />)

      expect(screen.getByText('Delete these 5 files?')).toBeTruthy()
      expect(screen.getByText(/InputValidationError/)).toBeTruthy()
    })

    it('renders nothing for a question whose text is an object', () => {
      const { container } = render(<AskUserQuestion toolUseId="tool-1" input={singleQuestion({
        question: BROKEN_TEXT,
        options: [{ label: 'Yes' }],
      })} />)

      expect(container.textContent).toBe('')
    })

    it('drops an option whose label is an object and keeps its siblings', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={singleQuestion({
        options: [{ label: BROKEN_TEXT, description: 'goes with its label' }, { label: 'B' }],
      })} />)

      expect(screen.getByRole('button', { name: /^B$/ })).toBeTruthy()
      expect(screen.queryByText('goes with its label')).toBeNull()
    })

    it.each([
      ['a string', 'A or B'],
      ['an object', { A: 'first', B: 'second' }],
    ])('renders the question when options is %s instead of a list', (_shape, options) => {
      render(<AskUserQuestion toolUseId="tool-1" input={singleQuestion({ options })} />)

      expect(screen.getByText('Pick one?')).toBeTruthy()
      expect(screen.getByRole('textbox')).toBeTruthy()
    })

    it('skips null and non-object entries among the options', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={singleQuestion({
        options: [null, 'stray text', 7, { label: 'Real' }],
      })} />)

      expect(screen.getByRole('button', { name: /^Real$/ })).toBeTruthy()
      expect(screen.queryByText('stray text')).toBeNull()
    })

    it('skips entries of questions that are not questions', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={{
        questions: [null, 'stray text', { question: 'Real?', options: [{ label: 'Yes' }] }],
      }} />)

      expect(screen.getByText('Real?')).toBeTruthy()
      // One question is left, so there is no tab strip to number.
      expect(screen.queryByRole('button', { name: 'Q1' })).toBeNull()
    })

    it('numbers the tab of a question whose header is not text', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={{
        questions: [
          { question: 'First?', header: BROKEN_TEXT, options: [{ label: 'A' }] },
          { question: 'Second?', header: 'Sound', options: [{ label: 'B' }] },
        ],
      }} />)

      expect(screen.getByRole('button', { name: 'Q1' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Sound' })).toBeTruthy()
    })

    // chatStore rebuilds tool_use messages under a stable id, so a mounted card can be
    // handed a repaired input after it was handed a broken one.
    it('recovers when a broken input is replaced by a sound one while mounted', () => {
      const { container, rerender } = render(<AskUserQuestion toolUseId="tool-1" input={singleQuestion({
        question: BROKEN_TEXT,
      })} />)
      expect(container.textContent).toBe('')

      rerender(<AskUserQuestion toolUseId="tool-1" input={singleQuestion({
        question: 'Ship it?',
        options: [{ label: 'Yes' }],
      })} />)

      expect(screen.getByText('Ship it?')).toBeTruthy()
    })
  })

  it('shows platform-aware shortcut keycaps without duplicate arrows and hides them on touch H5', () => {
    const platformSpy = vi.spyOn(navigator, 'platform', 'get')
    const userAgentSpy = vi.spyOn(navigator, 'userAgent', 'get')
    const multiInput = {
      questions: [
        { header: 'Q1', question: 'First?', options: [{ label: 'Yes' }] },
        { header: 'Q2', question: 'Second?', options: [{ label: 'No' }] },
      ],
    }

    try {
      platformSpy.mockReturnValue('Win32')
      userAgentSpy.mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')

      const { rerender } = render(<AskUserQuestion toolUseId="tool-1" input={multiInput} />)
      const winSubmit = screen.getByRole('button', { name: 'Submit' })
      const winNext = screen.getByRole('button', { name: 'Next' })
      expect(winSubmit.textContent).toContain('Ctrl+↵')
      expect(winSubmit.querySelector('kbd')?.className).toContain('bg-[var(--color-surface-container)]')
      expect(winNext.textContent).toContain('Ctrl+→')
      // Desktop shows the keycap instead of a redundant trailing ArrowRight icon.
      expect(winNext.querySelector('svg')).toBeNull()

      platformSpy.mockReturnValue('MacIntel')
      userAgentSpy.mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)')

      rerender(<AskUserQuestion toolUseId="tool-1" input={multiInput} />)
      const macSubmit = screen.getByRole('button', { name: 'Submit' })
      const macNext = screen.getByRole('button', { name: 'Next' })
      expect(macSubmit.textContent).toContain('⌘↵')
      expect(macNext.textContent).toContain('⌘→')
      expect(macNext.querySelector('svg')).toBeNull()

      // Once all questions are answered, Submit's keycap switches to inverse styling.
      fireEvent.click(screen.getByRole('button', { name: /^Yes$/ }))
      fireEvent.click(screen.getByRole('button', { name: /^No$/ }))
      expect(screen.getByRole('button', { name: 'Submit' }).querySelector('kbd')?.className)
        .toContain('bg-[var(--color-inverse-surface)]')

      // Touch H5 hides keyboard keycaps and restores the directional arrow icon on Next.
      document.documentElement.setAttribute('data-touch-h5', 'true')
      rerender(<AskUserQuestion key="touch" toolUseId="tool-2" input={multiInput} />)
      const touchSubmit = screen.getByRole('button', { name: 'Submit' })
      const touchNext = screen.getByRole('button', { name: 'Next' })
      expect(touchSubmit.querySelector('kbd')).toBeNull()
      expect(touchNext.querySelector('kbd')).toBeNull()
      expect(touchNext.querySelector('svg')).not.toBeNull()
    } finally {
      document.documentElement.removeAttribute('data-touch-h5')
      platformSpy.mockRestore()
      userAgentSpy.mockRestore()
    }
  })

  describe('fixed-option questions (allowFreeText: false)', () => {
    const fixedInput = {
      allowFreeText: false,
      questions: [
        {
          question: 'Pick a target environment',
          options: [{ label: 'Staging' }, { label: 'Production' }],
        },
      ],
    }

    it('hides free-text input, attach-image, and Chat about this while submitting exact option labels', () => {
      render(<AskUserQuestion toolUseId="tool-1" input={fixedInput} />)

      expect(screen.queryByPlaceholderText(/type/i)).toBeNull()
      expect(screen.queryByRole('button', { name: /attach image/i })).toBeNull()
      expect(screen.queryByRole('button', { name: /chat about this/i })).toBeNull()

      fireEvent.click(screen.getByRole('button', { name: /^Staging$/ }))
      fireEvent.click(screen.getByRole('button', { name: /submit/i }))

      expect(sendMock).toHaveBeenCalledWith(ACTIVE_TAB, {
        type: 'permission_response',
        requestId: 'perm-1',
        allowed: true,
        updatedInput: {
          ...fixedInput,
          answers: {
            'Pick a target environment': 'Staging',
          },
        },
      })
    })

    it('ignores stale free-text, image, and handoff drafts and becomes read-only once expired', () => {
      useChatStore.setState({
        askUserQuestionDrafts: {
          [ACTIVE_TAB]: {
            'tool-1': {
              activeTab: 0,
              selections: {},
              freeTexts: { 0: 'stale custom note' },
              handedOff: true,
              sentAsMessage: true,
            },
          },
        },
      })
      patchSession({ chatState: 'idle', pendingPermission: null })

      render(<AskUserQuestion toolUseId="tool-1" input={fixedInput} />)

      expect(screen.getByText('Expired')).toBeTruthy()
      expect((screen.getByRole('button', { name: /^Staging$/ }) as HTMLButtonElement).disabled).toBe(true)
      expect(screen.queryByRole('button', { name: /send as new message/i })).toBeNull()
      expect(screen.queryByRole('button', { name: /chat about this/i })).toBeNull()
    })
  })

  describe('text-only free-form questions (allowFreeText: true, allowImages: false)', () => {
    const elicitationInput = {
      allowFreeText: true,
      allowImages: false,
      questions: [
        {
          question: 'Choose implementation plan',
          header: 'Q1',
          multiSelect: false,
          options: [{ label: '(Recommended) Plan A' }, { label: 'Plan B' }],
        },
        {
          question: 'Enable extra features',
          header: 'Q2',
          multiSelect: true,
          options: [{ label: 'Strict TypeScript' }, { label: 'Unit tests' }],
        },
      ],
    }

    it('keeps free-text, multi-select, and Chat about this enabled while hiding image attachments and ignoring stale image drafts', () => {
      useChatStore.setState({
        askUserQuestionDrafts: {
          [ACTIVE_TAB]: {
            'tool-1': {
              activeTab: 0,
              selections: {},
              freeTexts: {},
              images: {
                0: [{ id: 'stale-img', type: 'image', name: 'stale.png', data: 'abc', mimeType: 'image/png' }],
              },
            },
          },
        },
      })

      render(<AskUserQuestion toolUseId="tool-1" input={elicitationInput} />)

      expect(screen.getByPlaceholderText(/type/i)).toBeTruthy()
      expect(screen.getByRole('button', { name: /chat about this/i })).toBeTruthy()
      expect(screen.queryByRole('button', { name: /attach image/i })).toBeNull()
      expect(screen.queryByAltText('stale.png')).toBeNull()

      // Answer Q1 with option + additional note, then navigate to Q2 and pick multiple options
      fireEvent.change(screen.getByPlaceholderText(/type/i), { target: { value: 'Keep it lean' } })
      fireEvent.click(screen.getByRole('button', { name: /^\(Recommended\) Plan A$/ }))
      fireEvent.click(screen.getByRole('button', { name: /Q2/ }))
      fireEvent.click(screen.getByRole('button', { name: /^Strict TypeScript$/ }))
      fireEvent.click(screen.getByRole('button', { name: /^Unit tests$/ }))
      fireEvent.click(screen.getByRole('button', { name: /submit/i }))

      expect(sendMock).toHaveBeenCalledWith(ACTIVE_TAB, {
        type: 'permission_response',
        requestId: 'perm-1',
        allowed: true,
        updatedInput: {
          ...elicitationInput,
          answers: {
            'Choose implementation plan': '(Recommended) Plan A',
            'Enable extra features': 'Strict TypeScript, Unit tests',
          },
          annotations: {
            'Choose implementation plan': { notes: 'Keep it lean' },
          },
        },
      })
    })

    it('renders subagent attribution badge on AskUserQuestion cards from subagentName', () => {
      const subagentInput = {
        subagentName: 'research-worker',
        questions: [
          {
            question: 'Which environment should the worker target?',
            header: 'Antigravity',
            multiSelect: false,
            options: [{ label: 'Staging' }, { label: 'Production' }],
          },
        ],
      }
      render(<AskUserQuestion toolUseId="tool-1" input={subagentInput} />)
      expect(screen.getByTestId('question-subagent-badge').textContent).toContain('From research-worker')
    })
  })
})

describe('AskUserQuestion keyboard flow', () => {
  beforeEach(() => {
    sendMock.mockReset()
    useSettingsStore.setState({ locale: 'en' })
    useUIStore.setState({ toasts: [] })
    useTabStore.setState({
      activeTabId: ACTIVE_TAB,
      tabs: [{ sessionId: ACTIVE_TAB, title: 'Test', type: 'session', status: 'idle' }],
    })
    useChatStore.setState({
      askUserQuestionDrafts: {},
      sessions: {
        [ACTIVE_TAB]: {
          messages: [],
          chatState: 'permission_pending',
          connectionState: 'connected',
          streamingText: '',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: {
            requestId: 'perm-1',
            toolName: 'AskUserQuestion',
            toolUseId: 'tool-1',
            input: {
              questions: [
                {
                  question: 'Should we persist data?',
                  options: [{ label: 'No' }, { label: 'Yes' }],
                },
              ],
            },
          },
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 0,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })
  })

  function renderQuestion() {
    render(
      <AskUserQuestion
        toolUseId="tool-1"
        input={{
          questions: [
            {
              question: 'Should we persist data?',
              options: [{ label: 'No' }, { label: 'Yes' }],
            },
          ],
        }}
      />,
    )
    return {
      no: screen.getByRole('button', { name: /^No$/ }),
      yes: screen.getByRole('button', { name: /^Yes$/ }),
      textarea: screen.getByPlaceholderText('Type your answer...') as HTMLTextAreaElement,
    }
  }

  it('moves between option cards with the arrow keys and does not wrap', () => {
    const { no, yes } = renderQuestion()

    no.focus()
    fireEvent.keyDown(no, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(yes)

    fireEvent.keyDown(yes, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(no)

    // At the edges the key is swallowed rather than wrapping around.
    fireEvent.keyDown(no, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(no)
  })

  it('steps from the last option into the answer field and back out from its first line', () => {
    const { yes, textarea } = renderQuestion()

    yes.focus()
    fireEvent.keyDown(yes, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(textarea)

    fireEvent.keyDown(textarea, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(yes)
  })

  it('keeps caret movement inside a multi-line answer', () => {
    const { textarea } = renderQuestion()
    fireEvent.change(textarea, { target: { value: 'line one\nline two' } })
    // Caret at the end of the second line: ArrowUp belongs to the textarea, so
    // the handler must leave the event alone rather than jump to the cards.
    textarea.setSelectionRange(textarea.value.length, textarea.value.length)

    expect(fireEvent.keyDown(textarea, { key: 'ArrowUp' })).toBe(true)
  })

  it('leaves Enter alone so the native button activation still fires', () => {
    const { no } = renderQuestion()

    no.focus()
    // Not prevented: the browser turns this into a click, which selects the
    // option through the existing onClick path.
    expect(fireEvent.keyDown(no, { key: 'Enter' })).toBe(true)
  })
})

// Regression: option refs are positional and keep slots from a previously
// shown question. The last-card check must use the visible question's option
// count, not the ref array length, or a shorter tab strands the arrows.
describe('AskUserQuestion keyboard flow across questions', () => {
  beforeEach(() => {
    sendMock.mockReset()
    useSettingsStore.setState({ locale: 'en' })
    useUIStore.setState({ toasts: [] })
    useTabStore.setState({
      activeTabId: ACTIVE_TAB,
      tabs: [{ sessionId: ACTIVE_TAB, title: 'Test', type: 'session', status: 'idle' }],
    })
    useChatStore.setState({
      askUserQuestionDrafts: {},
      sessions: {
        [ACTIVE_TAB]: {
          messages: [],
          chatState: 'permission_pending',
          connectionState: 'connected',
          streamingText: '',
          streamingToolInput: '',
          activeToolUseId: null,
          activeToolName: null,
          activeThinkingId: null,
          pendingPermission: null,
          pendingComputerUsePermission: null,
          tokenUsage: { input_tokens: 0, output_tokens: 0 },
          streamingResponseChars: 0,
          elapsedSeconds: 0,
          statusVerb: '',
          slashCommands: [],
          agentTaskNotifications: {},
          elapsedTimer: null,
        },
      },
    })
  })

  const twoQuestions = {
    questions: [
      { question: 'Q one?', header: 'Q1', options: [{ label: 'A1' }, { label: 'B1' }, { label: 'C1' }] },
      { question: 'Q two?', header: 'Q2', options: [{ label: 'A2' }, { label: 'B2' }] },
    ],
  }

  it('still steps from the last card into the answer field after a longer question', () => {
    render(<AskUserQuestion toolUseId="tool-1" input={twoQuestions} />)

    fireEvent.click(screen.getByRole('button', { name: /Q2/ }))
    const b2 = screen.getByRole('button', { name: /^B2$/ })
    const textarea = screen.getByPlaceholderText('Type your answer...')
    b2.focus()
    fireEvent.keyDown(b2, { key: 'ArrowDown' })

    expect(document.activeElement).toBe(textarea)
  })

  it('still returns from the answer field to the last card after a longer question', () => {
    render(<AskUserQuestion toolUseId="tool-1" input={twoQuestions} />)

    fireEvent.click(screen.getByRole('button', { name: /Q2/ }))
    const b2 = screen.getByRole('button', { name: /^B2$/ })
    const textarea = screen.getByPlaceholderText('Type your answer...')
    textarea.focus()
    fireEvent.keyDown(textarea, { key: 'ArrowUp' })

    expect(document.activeElement).toBe(b2)
  })
})
