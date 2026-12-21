import { describe, expect, it } from 'bun:test'
import {
  formatEmptyProjectListReply,
  formatOutOfScopePathReply,
  formatProjectListScopeFooter,
  formatProjectScopeHint,
} from '../project-scope.js'

describe('project scope replies', () => {
  it('keeps the original empty reply when nothing was filtered out', () => {
    expect(formatEmptyProjectListReply('D:/work', 0)).toBe(
      '没有找到最近的项目。发送 /new 会使用默认工作目录：D:/work\n也可以发送 /new /path/to/project 指定项目。',
    )
  })

  it('says the projects exist but sit outside the boundary, and how to widen it', () => {
    const reply = formatEmptyProjectListReply('D:/work', 3)
    expect(reply).toContain('找到 3 个项目')
    expect(reply).toContain('都在 IM 允许的项目范围之外')
    // The three configuration entry points a user can act on.
    expect(reply).toContain('「设置 → IM 适配器」')
    expect(reply).toContain('allowedProjectRoots')
    expect(reply).toContain('ADAPTER_ALLOWED_PROJECT_ROOTS')
    // /new still works without any configuration change.
    expect(reply).toContain('发送 /new 会使用默认工作目录：D:/work')
  })

  it('names the real path instead of pretending a scoped path was not found', () => {
    const reply = formatOutOfScopePathReply('E:/ai营销')
    expect(reply).toContain('路径存在，但不在 IM 允许的项目范围内：E:/ai营销')
    expect(reply).toContain(formatProjectScopeHint())
    expect(reply).not.toContain('未找到匹配')
  })

  it('only appends a footer when the list actually dropped projects', () => {
    expect(formatProjectListScopeFooter(0)).toBeNull()
    expect(formatProjectListScopeFooter(2)).toContain('另有 2 个项目')
    expect(formatProjectListScopeFooter(2)).toContain('未显示')
  })
})
