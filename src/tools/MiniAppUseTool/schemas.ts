import { z } from 'zod/v4'

import { flatActionStepSchema } from '../BrowserUseTool/schemas.js'

const miniAppIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(
    /^[A-Za-z0-9_-]+$/,
    'Use a WeChat AppID (wx...) or the mini program identifier reported by MiniAppTabs',
  )

export const miniAppTabsSchema = z.strictObject({
  action: z
    .enum(['list'])
    .optional()
    .describe('List the WeChat mini programs that are currently connected.'),
})

export const miniAppSnapshotSchema = z.strictObject({
  appId: miniAppIdSchema
    .optional()
    .describe(
      'Target mini program AppID or identifier (defaults to the configured default or the only connected mini program).',
    ),
  diff: z
    .boolean()
    .optional()
    .describe('Return a compact diff against the previous snapshot of this mini program.'),
  screenshot: z
    .boolean()
    .optional()
    .describe('Include a compressed viewport screenshot image alongside the accessibility tree.'),
  screenshotFormat: z
    .enum(['jpeg', 'png'])
    .optional()
    .describe('Screenshot image format when screenshot is true (default "jpeg").'),
  includeNonInteractive: z
    .boolean()
    .optional()
    .describe('Include non-interactive structural nodes in addition to interactive @eN elements.'),
  maxNodes: z
    .number()
    .int()
    .min(20)
    .max(2000)
    .optional()
    .describe('Optional cap on serialized snapshot nodes.'),
})

export const miniAppActSchema = z.strictObject({
  appId: miniAppIdSchema
    .optional()
    .describe(
      'Target mini program AppID or identifier (defaults to the configured default or the only connected mini program).',
    ),
  steps: z
    .array(flatActionStepSchema)
    .min(1)
    .max(10)
    .describe(
      'Ordered batch of 1 to 10 flat steps; halts immediately on error, navigation, JS dialog, or a blocked sensitive action.',
    ),
  stopOnNavigation: z
    .boolean()
    .optional()
    .describe('Stop remaining steps if a step triggers mini program navigation (default true).'),
  confirmSensitive: z
    .boolean()
    .optional()
    .describe(
      'Set only after the user explicitly confirmed a payment, login, password, or CAPTCHA step in the chat.',
    ),
})

export const miniAppInspectSchema = z.strictObject({
  appId: miniAppIdSchema
    .optional()
    .describe(
      'Target mini program AppID or identifier (defaults to the configured default or the only connected mini program).',
    ),
  kind: z
    .enum(['console', 'network', 'text', 'html', 'eval'])
    .describe(
      'Inspection mode: console logs, network requests, visible text, HTML snippet, or bounded JS eval.',
    ),
  selector: z
    .string()
    .max(500)
    .optional()
    .describe('Optional CSS selector for text/html inspection.'),
  expression: z
    .string()
    .max(4000)
    .optional()
    .describe('JavaScript expression for kind="eval".'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .describe('Maximum entries to return for console/network logs.'),
  maxChars: z
    .number()
    .int()
    .min(200)
    .max(50_000)
    .optional()
    .describe('Optional character cap for returned text/html/eval content.'),
})

export type MiniAppTabsInput = z.infer<typeof miniAppTabsSchema>
export type MiniAppSnapshotInput = z.infer<typeof miniAppSnapshotSchema>
export type MiniAppActInput = z.infer<typeof miniAppActSchema>
export type MiniAppInspectInput = z.infer<typeof miniAppInspectSchema>

export const MINIAPP_USE_TOOL_NAMES = [
  'MiniAppTabs',
  'MiniAppSnapshot',
  'MiniAppAct',
  'MiniAppInspect',
] as const

export type MiniAppUseToolName = (typeof MINIAPP_USE_TOOL_NAMES)[number]