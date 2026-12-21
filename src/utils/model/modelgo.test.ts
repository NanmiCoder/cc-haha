import { expect, test } from 'bun:test'
import { PROVIDER_PRESETS } from '../../server/config/providerPresets.js'
import { getContextWindowForModel, getModelMaxOutputTokens } from '../context.js'
import { getDefaultEffortForModel } from '../effort.js'
import {
  modelRejectsManualThinking,
  modelRequiresThinking,
  modelSupportsAdaptiveThinking,
  modelUsesBoundThinking,
} from '../thinking.js'
import { firstPartyNameToCanonical, parseUserSpecifiedModel } from './model.js'

test('canonicalizes ModelGo dotted Claude defaults without rewriting outbound IDs', () => {
  const preset = PROVIDER_PRESETS.find(candidate => candidate.id === 'modelgo')!
  const cases = [
    [preset.defaultModels.opus, 'claude-opus-5-5', false],
    [preset.defaultModels.sonnet, 'claude-sonnet-5-5', false],
    [preset.defaultModels.fable!, 'claude-fable-5-2', true],
  ] as const

  for (const [model, canonical, boundThinking] of cases) {
    expect(firstPartyNameToCanonical(model)).toBe(canonical)
    expect(firstPartyNameToCanonical(`${model}[1m]`)).toBe(canonical)
    expect(parseUserSpecifiedModel(model)).toBe(model)
    expect(getContextWindowForModel(model)).toBe(1_000_000)
    expect(getModelMaxOutputTokens(model)).toEqual({ default: 128_000, upperLimit: 128_000 })
    expect(modelRequiresThinking(model)).toBe(true)
    expect(modelSupportsAdaptiveThinking(model)).toBe(true)
    expect(modelRejectsManualThinking(model)).toBe(true)
    expect(modelUsesBoundThinking(model)).toBe(boundThinking)
    expect(getDefaultEffortForModel(model)).toBe('medium')
  }
})
