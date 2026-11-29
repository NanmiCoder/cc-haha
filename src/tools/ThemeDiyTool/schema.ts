import { z } from 'zod/v4'

const tokenMapSchema = z.record(z.string().min(1).max(64), z.string().min(1).max(320))

export const themeDiyInputSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('inspect'),
  }),
  z.strictObject({
    action: z.literal('preview'),
    id: z.string().min(1).max(64).optional(),
    name: z.string().min(1).max(64).optional(),
    description: z.string().max(240).optional(),
    baseGround: z.enum(['light', 'dark']).optional(),
    tokens: tokenMapSchema.optional(),
    terminalTokens: tokenMapSchema.optional(),
    windowBackground: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    patch: z.boolean().optional(),
  }),
  z.strictObject({
    action: z.literal('save'),
    id: z.string().min(1).max(64).optional(),
    name: z.string().min(1).max(64).optional(),
    description: z.string().max(240).optional(),
    baseGround: z.enum(['light', 'dark']).optional(),
    tokens: tokenMapSchema.optional(),
    terminalTokens: tokenMapSchema.optional(),
    windowBackground: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    activate: z.boolean().optional(),
  }),
  z.strictObject({
    action: z.literal('undo'),
  }),
  z.strictObject({
    action: z.literal('reset'),
  }),
  z.strictObject({
    action: z.literal('apply'),
    customThemeId: z.string().min(1).max(64).nullable(),
    scope: z.enum(['active', 'light', 'dark']).optional(),
  }),
  z.strictObject({
    action: z.literal('delete'),
    id: z.string().min(1).max(64),
  }),
])

export type ThemeDiyInput = z.infer<typeof themeDiyInputSchema>

export const themeDiyInputJSONSchema = {
  type: 'object',
  required: ['action'],
  properties: {
    action: {
      type: 'string',
      enum: ['inspect', 'preview', 'save', 'undo', 'reset', 'apply', 'delete'],
      description: 'Theme DIY operation: inspect current state, preview a live hot-reloaded draft, save as a named theme, undo previous preview, reset preview, apply a saved theme (or null for default), or delete a saved theme.',
    },
    id: {
      type: 'string',
      description: 'Optional kebab-case slug identifier for the theme (auto-generated from name when omitted).',
    },
    name: {
      type: 'string',
      description: 'Display name of the custom theme (e.g., "Warm Paper", "Cyberpunk Cyan").',
    },
    description: {
      type: 'string',
      description: 'Short description of the palette aesthetic.',
    },
    baseGround: {
      type: 'string',
      enum: ['light', 'dark'],
      description: 'Underlying ground polarity ("light" or "dark"). Determines dark: utility variant and baseline token defaults.',
    },
    tokens: {
      type: 'object',
      additionalProperties: { type: 'string' },
      description: 'Allowlisted CC-Haha CSS custom properties such as --cc-bg, --cc-s0, --cc-s1, --cc-s2, --cc-bd, --cc-bd2, --cc-bd-strong, --cc-t1, --cc-t2, --cc-t3, --cc-ac, --cc-ok, --cc-wn, --cc-er, --v6c-send-fill, --color-code-keyword, etc. RGB triplets and glass fills are auto-derived.',
    },
    terminalTokens: {
      type: 'object',
      additionalProperties: { type: 'string' },
      description: 'Optional terminal CSS custom properties (--color-terminal-bg, --color-terminal-fg, --color-terminal-ansi-*).',
    },
    windowBackground: {
      type: 'string',
      description: 'Optional 6-digit hex background for native window startup paint (defaults to --cc-bg).',
    },
    patch: {
      type: 'boolean',
      description: 'For preview: when true, merges provided tokens on top of the current preview or active custom theme instead of starting from scratch.',
    },
    activate: {
      type: 'boolean',
      description: 'For save: whether to activate the saved theme immediately (default true).',
    },
    customThemeId: {
      type: ['string', 'null'],
      description: 'For apply: custom theme id to activate, or null to restore built-in default.',
    },
    scope: {
      type: 'string',
      enum: ['active', 'light', 'dark'],
      description: 'For apply: whether to apply globally or assign to light/dark follow-system slot.',
    },
  },
} as const
