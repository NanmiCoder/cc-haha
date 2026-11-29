import { buildTool } from '../../Tool.js'
import { callThemeDiyBridge } from './bridge.js'
import { isDesktopThemeDiyAvailable } from './gate.js'
import { themeDiyInputJSONSchema, themeDiyInputSchema } from './schema.js'

const description = `Design, live-preview, audit WCAG contrast, save, undo, or reset custom CC-Haha UI color themes in real time.
Use whenever the user asks to customize, DIY, restyle, or adjust the app's color palette, theme, skin, contrast, or dark/light mood.
- Start with action:"inspect" if you need to see the current active theme, preview draft, or saved themes.
- Use action:"preview" to apply a draft theme immediately via hot-reload so the user sees the UI transform live without overwriting saved themes. Set patch:true to tweak individual tokens incrementally on top of the current preview.
- Always check the returned contrast audit report: if contrast.passed is false or any error issues exist, immediately adjust the offending tokens and call preview again so the result stays crisp and readable (WCAG AA >= 4.5:1 for text).
- Use action:"save" when the user asks to save/keep the theme (or omit tokens to commit the current preview draft directly).
- Use action:"undo" to step back to the previous preview version, action:"reset" to clear preview, action:"apply" to switch to a saved theme or null for built-in default, and action:"delete" to remove a saved theme.
- Only operate through this tool; never edit repository CSS files or ~/.claude/settings.json when customizing the user's theme.`

export const ThemeDiyTool = buildTool({
  name: 'ThemeDiy',
  searchHint: 'diy custom theme skin palette colors contrast live preview dark light appearance',
  alwaysLoad: true,
  maxResultSizeChars: 100_000,
  inputSchema: themeDiyInputSchema,
  inputJSONSchema: themeDiyInputJSONSchema,
  isEnabled: isDesktopThemeDiyAvailable,
  isReadOnly: (input) => input.action === 'inspect',
  isConcurrencySafe: (input) => input.action === 'inspect',
  async description() { return description },
  async prompt() { return description },
  renderToolUseMessage() { return null },
  async call(input, context) {
    const payload = themeDiyInputSchema.parse(input)
    return { data: await callThemeDiyBridge(payload, context.abortController.signal) }
  },
  mapToolResultToToolResultBlockParam(data, toolUseId) {
    return {
      type: 'tool_result' as const,
      tool_use_id: toolUseId,
      content: JSON.stringify(data),
    }
  },
})
