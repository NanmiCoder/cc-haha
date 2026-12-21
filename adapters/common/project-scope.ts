/**
 * IM 项目范围（allowedProjectRoots）的用户可见文案。
 *
 * 适配器的项目边界（#1191）是刻意的纵深防御：`/projects` 与 `/new <路径>`
 * 都会丢弃边界外的项目。丢弃本身是对的，但过去丢弃是完全静默的——桌面端
 * 注册在其他盘符（如 E:\）上的项目在 IM 里"凭空消失"，`/new <存在的路径>`
 * 也谎报「未找到匹配」，用户无从知道是边界原因，更无从知道去哪里放宽。
 *
 * 这些 helper 把"有项目、但被边界挡住"变成一句话说明 + 修复指引。边界本身
 * 不在这里放松：指引指向的是用户自己的配置入口（桌面设置页、adapters.json、
 * 环境变量），放宽永远是用户显式的动作。
 */

/** 项目被边界挡住时，指向三个配置入口的一句话。 */
export function formatProjectScopeHint(): string {
  return '允许访问的项目目录可在桌面端「设置 → IM 适配器」中添加；也可以编辑 ~/.claude/adapters.json 的 allowedProjectRoots，或设置环境变量 ADAPTER_ALLOWED_PROJECT_ROOTS。'
}

/**
 * `/projects` 的空列表回复。列表为空有两种完全不同的原因：服务器没有
 * 最近项目（原文案），或服务器有、但全部落在边界外（必须说出来，否则
 * 用户会以为会话历史丢了）。
 */
export function formatEmptyProjectListReply(defaultWorkDir: string, outOfScopeCount: number): string {
  if (outOfScopeCount <= 0) {
    return `没有找到最近的项目。发送 /new 会使用默认工作目录：${defaultWorkDir}\n也可以发送 /new /path/to/project 指定项目。`
  }
  return `找到 ${outOfScopeCount} 个项目，但都在 IM 允许的项目范围之外，未予显示。\n\n${formatProjectScopeHint()}\n\n发送 /new 会使用默认工作目录：${defaultWorkDir}\n也可以发送 /new /path/to/project 指定项目。`
}

/**
 * `/new <绝对路径>` 指向一个真实存在、但落在边界外的目录时的回复。
 * 过去这种情况谎报「未找到匹配」——路径明明存在，只是不在范围内。
 */
export function formatOutOfScopePathReply(scopePath: string): string {
  return `路径存在，但不在 IM 允许的项目范围内：${scopePath}\n\n${formatProjectScopeHint()}`
}

/** 项目列表非空、但部分项目被边界过滤时，附在列表尾部的说明。 */
export function formatProjectListScopeFooter(outOfScopeCount: number): string | null {
  return outOfScopeCount > 0
    ? `\n\n另有 ${outOfScopeCount} 个项目在 IM 允许的项目范围之外，未显示。`
    : null
}
