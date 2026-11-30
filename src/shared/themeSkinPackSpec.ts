/**
 * Shared CC-Haha Skin Pack Specification & External Agent Authoring Prompt
 *
 * Defines the portable `.cchaha-skin.zip` format so external Agents (Codex CLI,
 * Antigravity CLI, Claude Code, image generators, or GitHub skin repositories)
 * can author self-contained, upgrade-safe CC-Haha skins with custom artwork
 * and import them in one click.
 */

export const SKIN_PACK_EXTENSION = '.cchaha-skin.zip' as const
export const MAX_SKIN_PACK_ZIP_BYTES = 12 * 1024 * 1024
export const MAX_SKIN_PACK_JSON_BYTES = 1 * 1024 * 1024
export const MAX_SKIN_PACK_UNCOMPRESSED_BYTES = 20 * 1024 * 1024
export const MAX_SKIN_PACK_ENTRIES = 24

const SKIN_PACK_IMAGE_EXT_RE = /\.(?:png|jpe?g|webp)$/i
const SKIN_PACK_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/

export function normalizeSkinPackAssetPath(raw: string): string | null {
  const trimmed = raw.trim().replace(/\\/g, '/')
  if (!trimmed || trimmed.length > 240) return null
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return null
  if (trimmed.startsWith('/') || SKIN_PACK_SCHEME_RE.test(trimmed)) return null
  const stripped = trimmed.replace(/^(?:\.\/)+/, '')
  if (!stripped) return null
  const segments = stripped.split('/')
  if (segments.length > 3) return null
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) return null
  if (segments.length > 1 && segments[0] !== 'assets') return null
  const filename = segments[segments.length - 1]!
  if (!SKIN_PACK_IMAGE_EXT_RE.test(filename)) return null
  return segments.join('/')
}

export function buildExternalSkinAuthoringPrompt(locale: 'zh' | 'en' = 'zh'): string {
  if (locale === 'en') {
    return `# CC-Haha Custom Skin Pack Authoring Specification (.cchaha-skin.zip)

Please create a portable, upgrade-safe **CC-Haha Skin Pack** packaged as \`<slug>.cchaha-skin.zip\` following the exact contract below. Do NOT inject raw CSS files, external URLs, or JavaScript — CC-Haha renders skins through declarative tokens + verified local image assets so skins never break across app updates.

## 1. Required Archive Layout
\`\`\`text
<slug>.cchaha-skin.zip
├── theme.json                 # Required manifest (schemaVersion: 1)
└── assets/                    # Optional bundled artwork (PNG / JPEG / WebP, <= 4 MB each)
    ├── wallpaper.webp         # Optional background image referenced as "./assets/wallpaper.webp"
    └── mascot.webp            # Optional transparent RGBA character art referenced as "./assets/mascot.webp"
\`\`\`

## 2. \`theme.json\` Schema
\`\`\`json
{
  "schemaVersion": 1,
  "id": "replace-with-unique-skin-slug",
  "name": "My Custom Skin",
  "description": "Short description of the aesthetic.",
  "baseGround": "dark",
  "windowBackground": "#1B1316",
  "tokens": {
    "--cc-bg": "#1B1316",
    "--cc-paper": "#20171B",
    "--cc-s0": "#140E11",
    "--cc-s1": "#291E23",
    "--cc-s2": "#241A1F",
    "--cc-user-msg": "#2B1F25",
    "--cc-bd": "#3A2B32",
    "--cc-bd2": "#4D3942",
    "--cc-bd-strong": "#8A6D77",
    "--cc-t1": "#F6ECE4",
    "--cc-t2": "#CBB9AE",
    "--cc-t3": "#9D8B81",
    "--cc-ac": "#D4A24C",
    "--v6c-send-fill": "#D4A24C",
    "--v6c-send-fg": "#1B1316",
    "--cc-code": "#150F12"
  },
  "visuals": {
    "wallpaper": {
      "source": "./assets/wallpaper.webp",
      "scope": "both",
      "opacity": 0.24,
      "blur": 2,
      "position": "center"
    },
    "mascot": {
      "assetId": "./assets/mascot.webp",
      "placement": "both",
      "opacity": 0.38,
      "scale": "md"
    },
    "chrome": {
      "radiusStyle": "soft",
      "surfaceOpacity": 0.90
    }
  }
}
\`\`\`

## 3. Hard Constraints (Validated Automatically on Import)
- **Colors & Contrast (WCAG AA)**:
  - \`baseGround\`: \`"light"\` or \`"dark"\`.
  - \`--cc-t1\` and \`--cc-t2\` MUST achieve >= **4.5:1** contrast against \`--cc-bg\`, \`--cc-s0\`, \`--cc-s1\`, and \`--cc-user-msg\` (aim for >= 7:1 for \`--cc-t1\`).
  - \`--cc-bd-strong\` >= **3.0:1** against \`--cc-bg\`.
  - All token values must be hex (\`#RRGGBB\`) or \`rgba(...)\`. Never use \`url(...)\`, \`@import\`, or semicolons.
  - RGB triplets, accent soft fills, glass layers, and heatmap tokens are derived automatically.
- **Visual Assets**:
  - \`visuals.wallpaper.source\`: either a bundled relative file (\`./assets/<file>.webp|png|jpg\`) or a built-in ambient preset (\`"starlight-study"\`, \`"warm-atelier"\`, \`"soft-blossom"\`, \`"grid-blueprint"\`). Keep \`opacity\` between \`0.04\` and \`0.55\` (recommended \`0.16..0.30\` so chat text stays crisp).
  - \`visuals.mascot.assetId\`: either a bundled transparent RGBA image (\`./assets/<file>.webp|png\`, recommended 512–640px, trimmed) or a built-in Claude mascot (\`"claude-fable"\`, \`"claude-opus"\`). \`placement\`: \`"hero" | "corner" | "both"\`; corner \`opacity\`: \`0.08..0.95\` (recommended \`0.28..0.42\`); \`scale\`: \`"sm" | "md" | "lg"\`.
  - \`visuals.chrome.radiusStyle\`: \`"sharp" | "balanced" | "soft"\`; \`surfaceOpacity\`: \`0.78..0.98\` (recommended \`0.86..0.92\` when a wallpaper is active).
  - Max 4 MB per image, max 12 MB total zip size.

## 4. Packaging Command
Once \`theme.json\` and \`assets/\` are ready inside \`./skin-build/\`, package them into the final skin pack:
\`\`\`bash
(cd skin-build && zip -r ../my-custom-skin.cchaha-skin.zip theme.json assets)
\`\`\`
After creating the \`.cchaha-skin.zip\`, report the file path and contrast check summary so I can import and name it in CC-Haha Settings -> Appearance -> Import Skin Pack.

---
My theme idea / local reference images:
`
  }

  return `# CC-Haha 外部 Agent 自定义皮肤包制作规范（.cchaha-skin.zip）

请严格按照以下契约，为我制作并打包一个自包含、跨版本升级不失效的 **CC-Haha 皮肤包**（\`<slug>.cchaha-skin.zip\`）。
不要编写任意覆盖 DOM 的 CSS 或 JS，也不要使用任何外链 \`url(...)\`；CC-Haha 通过「声明式颜色 Token + 受控视觉槽位 + 本地打包图片资产」渲染皮肤，导入时会自动校验对比度与图片安全格式。

## 1. 标准压缩包目录结构
\`\`\`text
<slug>.cchaha-skin.zip
├── theme.json                 # 必填清单文件（schemaVersion: 1）
└── assets/                    # 可选：自带本地图片资产（PNG / JPEG / WebP，单张 <= 4 MB）
    ├── wallpaper.webp         # 可选背景图，在 theme.json 中用 "./assets/wallpaper.webp" 引用
    └── mascot.webp            # 可选透明底角色立绘，在 theme.json 中用 "./assets/mascot.webp" 引用
\`\`\`

## 2. \`theme.json\` 完整示例
\`\`\`json
{
  "schemaVersion": 1,
  "id": "replace-with-unique-skin-slug",
  "name": "我的自定义皮肤",
  "description": "一句话描述皮肤氛围与配色风格。",
  "baseGround": "dark",
  "windowBackground": "#1B1316",
  "tokens": {
    "--cc-bg": "#1B1316",
    "--cc-paper": "#20171B",
    "--cc-s0": "#140E11",
    "--cc-s1": "#291E23",
    "--cc-s2": "#241A1F",
    "--cc-user-msg": "#2B1F25",
    "--cc-bd": "#3A2B32",
    "--cc-bd2": "#4D3942",
    "--cc-bd-strong": "#8A6D77",
    "--cc-t1": "#F6ECE4",
    "--cc-t2": "#CBB9AE",
    "--cc-t3": "#9D8B81",
    "--cc-ac": "#D4A24C",
    "--v6c-send-fill": "#D4A24C",
    "--v6c-send-fg": "#1B1316",
    "--cc-code": "#150F12"
  },
  "visuals": {
    "wallpaper": {
      "source": "./assets/wallpaper.webp",
      "scope": "both",
      "opacity": 0.24,
      "blur": 2,
      "position": "center"
    },
    "mascot": {
      "assetId": "./assets/mascot.webp",
      "placement": "both",
      "opacity": 0.38,
      "scale": "md"
    },
    "chrome": {
      "radiusStyle": "soft",
      "surfaceOpacity": 0.90
    }
  }
}
\`\`\`

## 3. 硬性规范（导入时自动校验）
- **核心颜色与 WCAG 对比度红线**：
  - \`baseGround\` 必须为 \`"light"\` 或 \`"dark"\`；\`--cc-s0\`（侧栏）、\`--cc-bg\`（主画布）、\`--cc-s1\`（悬浮/高亮）、\`--cc-s2\`（输入框/卡片）请保持 4%–12% 的明度层次。
  - 主/次文字 \`--cc-t1\`、\`--cc-t2\` 相对 \`--cc-bg\`、\`--cc-s0\`、\`--cc-s1\`、\`--cc-user-msg\` 的对比度必须 >= **4.5:1**（\`--cc-t1\` 建议 >= 7:1）；强边框 \`--cc-bd-strong\` 相对 \`--cc-bg\` >= **3.0:1**。
  - 所有颜色仅使用 \`#RRGGBB\` 或 \`rgba(...)\`；禁止出现 \`url(...)\`、\`@import\` 或分号。RGB 三元组、软容器色、玻璃层和热力图色阶会自动编译生成。
  - 可选补充 \`--color-code-keyword\` / \`string\` / \`comment\` / \`function\` / \`number\` / \`type\` 及 \`terminalTokens\`（\`--color-terminal-bg\` 等）。
- **视觉槽位与图片资产**：
  - \`visuals.wallpaper.source\`：支持包内相对路径 \`./assets/<文件名>.webp|png|jpg\`，或直接选用内置底纹 \`"starlight-study"\` / \`"warm-atelier"\` / \`"soft-blossom"\` / \`"grid-blueprint"\`。\`scope\` 可选 \`"canvas" | "sidebar" | "both"\`；\`opacity\` 范围 \`0.04..0.55\`（推荐 \`0.16..0.30\` 保证阅读清晰）；\`blur\` 范围 \`0..24\`。
  - \`visuals.mascot.assetId\`：支持包内透明底立绘 \`./assets/<文件名>.webp|png\`（建议裁边 512–640px 透明 RGBA WebP），或内置角色 \`"claude-fable"\`（Claude 大小姐）/ \`"claude-opus"\`（Claude 妹妹）。\`placement\` 可选 \`"hero" | "corner" | "both"\`；右下角透明度 \`opacity\` 范围 \`0.08..0.95\`（推荐 \`0.28..0.42\`）；\`scale\` 可选 \`"sm" | "md" | "lg"\`。
  - \`visuals.chrome\`：\`radiusStyle\` 可选 \`"sharp"\`（机能直角）/ \`"balanced"\`（默认）/ \`"soft"\`（柔和萌系）；有壁纸时 \`surfaceOpacity\` 建议设 \`0.86..0.92\`（范围 \`0.78..0.98\`）呈现细腻毛玻璃层次。
  - 单张图片 <= 4 MB（仅支持 PNG / JPEG / WebP），整个压缩包 <= 12 MB。

## 4. 打包输出命令
把生成好的 \`theme.json\` 和 \`assets/\` 放进工作目录（如 \`./skin-build/\`）后，直接打包并验证对比度：
\`\`\`bash
(cd skin-build && zip -r ../my-custom-skin.cchaha-skin.zip theme.json assets)
\`\`\`
打包完成后请告诉我 \`.cchaha-skin.zip\` 的完整路径、调色板色值和对比度自检结果，我会在 CC-Haha 的「设置 → 外观 → 导入皮肤包」里一键导入并命名启用。

---
本次我想要的皮肤主题 / 本地参考素材：
`
}
