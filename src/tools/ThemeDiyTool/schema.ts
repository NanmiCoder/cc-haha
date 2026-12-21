import { z } from 'zod/v4'

const tokenMapSchema = z.record(z.string().min(1).max(64), z.string().min(1).max(320))

const wallpaperSchema = z.strictObject({
  source: z.string().min(1).max(80),
  scope: z.enum(['canvas', 'sidebar', 'both']).optional(),
  opacity: z.number().min(0.04).max(0.55).optional(),
  blur: z.number().min(0).max(24).optional(),
  position: z.enum(['center', 'top', 'bottom', 'left', 'right']).optional(),
})

const mascotSchema = z.strictObject({
  assetId: z.string().min(1).max(80),
  placement: z.enum(['hero', 'corner', 'both']).optional(),
  opacity: z.number().min(0.08).max(0.95).optional(),
  scale: z.enum(['sm', 'md', 'lg']).optional(),
})

const chromeSchema = z.strictObject({
  radiusStyle: z.enum(['sharp', 'balanced', 'soft']).optional(),
  surfaceOpacity: z.number().min(0.78).max(0.98).optional(),
})

const visualsSchema = z.strictObject({
  wallpaper: wallpaperSchema.nullable().optional(),
  mascot: mascotSchema.nullable().optional(),
  chrome: chromeSchema.nullable().optional(),
})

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
    visuals: visualsSchema.optional(),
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
    visuals: visualsSchema.optional(),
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
    visuals: {
      type: 'object',
      description: 'Optional declarative visual layers: ambient/uploaded wallpaper, built-in Claude mascot artwork ("claude-fable" | "claude-opus" | "asset:<id>"), and chrome radius/glass feel. Pass null for a subfield with patch:true to clear that slot.',
      properties: {
        wallpaper: {
          type: ['object', 'null'],
          properties: {
            source: { type: 'string', description: 'Built-in ambient preset ("starlight-study", "warm-atelier", "soft-blossom", "grid-blueprint") or uploaded asset ref ("asset:<id>").' },
            scope: { type: 'string', enum: ['canvas', 'sidebar', 'both'] },
            opacity: { type: 'number', description: 'Layer opacity between 0.04 and 0.55.' },
            blur: { type: 'number', description: 'Image blur in px between 0 and 24.' },
            position: { type: 'string', enum: ['center', 'top', 'bottom', 'left', 'right'] },
          },
          required: ['source'],
        },
        mascot: {
          type: ['object', 'null'],
          properties: {
            assetId: { type: 'string', description: 'Built-in mascot id ("claude-fable" for Lady Claude, "claude-opus" for Claude Tea Party) or uploaded asset ref ("asset:<id>").' },
            placement: { type: 'string', enum: ['hero', 'corner', 'both'] },
            opacity: { type: 'number', description: 'Corner companion opacity between 0.08 and 0.95 (hero stays crisp).' },
            scale: { type: 'string', enum: ['sm', 'md', 'lg'] },
          },
          required: ['assetId'],
        },
        chrome: {
          type: ['object', 'null'],
          properties: {
            radiusStyle: { type: 'string', enum: ['sharp', 'balanced', 'soft'] },
            surfaceOpacity: { type: 'number', description: 'Glass surface opacity between 0.78 and 0.98 when a wallpaper is active.' },
          },
        },
      },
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
