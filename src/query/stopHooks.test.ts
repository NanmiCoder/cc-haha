import { describe, expect, test } from 'bun:test'
import {
  formatGoalContinuationStatusOutput,
  formatGoalEvaluatorTimeoutPreservedOutput,
  isGoalEvaluatorTimeoutError,
  shouldLetGoalPromptHookContinue,
} from './stopHooks.js'

describe('stop hook goal continuation', () => {
  test('converts unmet managed /goal prompt hooks into normal blocking continuation', () => {
    expect(
      shouldLetGoalPromptHookContinue({
        preventContinuation: true,
        blockingError: {
          blockingError: 'Prompt hook condition was not met: keep working',
          command: '<cc-haha-goal-hook>\nship the feature',
        },
      }),
    ).toBe(true)
  })

  test('preserves prevent-continuation semantics for non-goal hooks', () => {
    expect(
      shouldLetGoalPromptHookContinue({
        preventContinuation: true,
        blockingError: {
          blockingError: 'Prompt hook condition was not met: stop',
          command: 'ordinary prompt hook',
        },
      }),
    ).toBe(false)

    expect(
      shouldLetGoalPromptHookContinue({
        preventContinuation: false,
        blockingError: {
          blockingError: 'Prompt hook condition was not met: keep working',
          command: '<cc-haha-goal-hook>\nship the feature',
        },
      }),
    ).toBe(false)
  })

  test('formats goal continuation status output for visible transcript separators', () => {
    expect(
      formatGoalContinuationStatusOutput(
        'Prompt hook condition was not met: finish <release> & verify',
      ),
    ).toBe('Goal continuing: finish release verify')
  })

  test('detects transient /goal evaluator timeout errors and formats preserved status output', () => {
    expect(isGoalEvaluatorTimeoutError('Goal evaluator failed: evaluation timed out')).toBe(true)
    expect(isGoalEvaluatorTimeoutError('evaluation timed out')).toBe(true)
    expect(isGoalEvaluatorTimeoutError('Goal evaluator API error: 400 invalid_request_error')).toBe(false)
    expect(
      isGoalEvaluatorTimeoutError('Goal evaluator API error: 400 evaluation timed out'),
    ).toBe(false)
    expect(isGoalEvaluatorTimeoutError('Goal evaluator failed: response was not valid JSON')).toBe(false)
    expect(
      formatGoalEvaluatorTimeoutPreservedOutput('Goal evaluator failed: evaluation timed out'),
    ).toBe('Goal preserved: Goal evaluator failed: evaluation timed out')
    expect(formatGoalEvaluatorTimeoutPreservedOutput('   ')).toBe(
      'Goal preserved: Goal evaluator timed out',
    )
    expect(formatGoalEvaluatorTimeoutPreservedOutput('timed out <tag>')).toBe(
      'Goal preserved: timed out &lt;tag&gt;',
    )
  })
})
