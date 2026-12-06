import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from 'bun:test'
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolPermissionContext, ToolUseContext } from '../../Tool.js'
import { getEmptyToolPermissionContext } from '../../Tool.js'
import { runWithCwdOverride } from '../../utils/cwd.js'
import type { PermissionResult } from '../../types/permissions.js'
import { applyPermissionUpdates } from '../../utils/permissions/PermissionUpdate.js'
import type { PermissionUpdate } from '../../utils/permissions/PermissionUpdateSchema.js'
import type {
  ParsedCommandElement,
  ParsedPowerShellCommand,
} from '../../utils/powershell/parser.js'

const parserModule = await import('../../utils/powershell/parser.js')

const parsedCommandFixtures = new Map<string, ParsedPowerShellCommand>()

function makeParsedCommand(
  command: string,
  statements: ParsedPowerShellCommand['statements'],
  overrides?: Partial<ParsedPowerShellCommand>,
): ParsedPowerShellCommand {
  return {
    valid: true,
    errors: [],
    statements,
    variables: [],
    hasStopParsing: false,
    originalCommand: command,
    ...overrides,
  }
}

function makeCommandElement(
  name: string,
  args: string[],
  text: string,
  overrides?: Partial<ParsedCommandElement>,
): ParsedCommandElement {
  return {
    name,
    nameType: parserModule.classifyCommandName(name),
    elementType: 'CommandAst',
    args,
    text,
    elementTypes: ['StringConstant', ...args.map(() => 'StringConstant' as const)],
    ...overrides,
  }
}

beforeEach(() => {
  parsedCommandFixtures.clear()
  spyOn(parserModule, 'parsePowerShellCommand').mockImplementation(
    async (command: string) => {
      const fixture = parsedCommandFixtures.get(command.trim())
      if (!fixture) {
        throw new Error(`Missing PowerShell AST fixture for command: ${command}`)
      }
      return fixture
    },
  )
})

const { powershellToolHasPermission } = await import('./powershellPermissions.js')

let tempRoot = ''
let workspaceDir = ''
let outsideDir = ''
const globals = globalThis as typeof globalThis & {
  MACRO?: { VERSION: string; BUILD_TIME?: string }
}
const previousMacro = globals.MACRO

beforeAll(async () => {
  if (globals.MACRO === undefined) {
    globals.MACRO = { VERSION: '999.0.0-test', BUILD_TIME: 'test' }
  }
  tempRoot = await realpath(await mkdtemp(join(tmpdir(), 'cc-haha-ps-perms-')))
  workspaceDir = join(tempRoot, 'workspace')
  outsideDir = join(tempRoot, 'outside')
  await mkdir(workspaceDir, { recursive: true })
  await mkdir(outsideDir, { recursive: true })
})

afterEach(() => {
  mock.restore()
  parsedCommandFixtures.clear()
})

afterAll(async () => {
  if (previousMacro === undefined) {
    delete globals.MACRO
  } else {
    globals.MACRO = previousMacro
  }
  if (tempRoot) {
    await rm(tempRoot, { recursive: true, force: true })
  }
})

function makeContext(
  permissionContext: ToolPermissionContext = getEmptyToolPermissionContext(),
): ToolUseContext {
  return {
    abortController: new AbortController(),
    messages: [],
    options: { tools: [] },
    getAppState: () => ({ toolPermissionContext: permissionContext }) as never,
    setAppState: () => {},
  } as unknown as ToolUseContext
}

function applySessionSuggestions(
  permissionContext: ToolPermissionContext,
  result: PermissionResult,
): ToolPermissionContext {
  const suggestions: PermissionUpdate[] =
    result.behavior === 'ask' || result.behavior === 'passthrough'
      ? (result.suggestions ?? [])
      : []
  expect(suggestions.length).toBeGreaterThan(0)
  const sessionUpdates = suggestions.map(update => ({
    ...update,
    destination: 'session' as const,
  }))
  return applyPermissionUpdates(permissionContext, sessionUpdates)
}

function makeWorkspacePermissionContext(
  overrides?: Partial<ToolPermissionContext>,
): ToolPermissionContext {
  const base = getEmptyToolPermissionContext()
  return {
    ...base,
    additionalWorkingDirectories: new Map([
      [workspaceDir, { path: workspaceDir, source: 'session' as const }],
    ]),
    ...overrides,
  }
}

async function checkPermission(
  command: string,
  permissionContext: ToolPermissionContext = makeWorkspacePermissionContext(),
): Promise<PermissionResult> {
  return runWithCwdOverride(workspaceDir, () =>
    powershellToolHasPermission({ command }, makeContext(permissionContext)),
  )
}

describe('powershellToolHasPermission exact-match session allow rules', () => {
  test('allows identical nested pwsh command after applying session suggestions', async () => {
    const command = 'pwsh --version'
    parsedCommandFixtures.set(
      command,
      makeParsedCommand(command, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement('pwsh', ['--version'], command, {
              nameType: 'unknown',
              elementTypes: ['StringConstant', 'Parameter'],
            }),
          ],
          redirections: [],
          text: command,
        },
      ]),
    )

    const firstResult = await checkPermission(command)
    expect(firstResult.behavior).toBe('ask')

    const updatedContext = applySessionSuggestions(
      getEmptyToolPermissionContext(),
      firstResult,
    )
    expect(updatedContext.alwaysAllowRules.session).toContain(
      `PowerShell(${command})`,
    )

    const secondResult = await checkPermission(command, updatedContext)
    expect(secondResult.behavior).toBe('allow')

    // A different nested pwsh command must still require approval.
    const otherCommand = 'pwsh -Command "Get-Date"'
    parsedCommandFixtures.set(
      otherCommand,
      makeParsedCommand(otherCommand, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement('pwsh', ['-Command', 'Get-Date'], otherCommand, {
              nameType: 'unknown',
              elementTypes: ['StringConstant', 'Parameter', 'StringConstant'],
            }),
          ],
          redirections: [],
          text: otherCommand,
        },
      ]),
    )
    expect((await checkPermission(otherCommand, updatedContext)).behavior).toBe(
      'ask',
    )
  })

  test('allows identical Write-Output variable command after applying session suggestions', async () => {
    // Real pwsh AST for `Write-Output $PSVersionTable.PSVersion` sets
    // elementTypes: ['StringConstant', 'MemberInvocation'] and
    // securityPatterns.hasMemberInvocations: true (Step 3 safety ask).
    const memberCmd = 'Write-Output $PSVersionTable.PSVersion'
    parsedCommandFixtures.set(
      memberCmd,
      makeParsedCommand(
        memberCmd,
        [
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement(
                'Write-Output',
                ['$PSVersionTable.PSVersion'],
                memberCmd,
                {
                  nameType: 'cmdlet',
                  elementTypes: ['StringConstant', 'MemberInvocation'],
                },
              ),
            ],
            redirections: [],
            text: memberCmd,
            securityPatterns: { hasMemberInvocations: true },
          },
        ],
        { variables: [{ path: 'PSVersionTable', isSplatted: false }] },
      ),
    )

    const memberFirst = await checkPermission(memberCmd)
    expect(memberFirst.behavior).toBe('ask')

    const memberUpdated = applySessionSuggestions(
      getEmptyToolPermissionContext(),
      memberFirst,
    )
    expect(memberUpdated.alwaysAllowRules.session).toContain(
      `PowerShell(${memberCmd})`,
    )
    expect((await checkPermission(memberCmd, memberUpdated)).behavior).toBe(
      'allow',
    )

    // Compound command with member invocation still requires full-command approval
    // (statement-only allow does not bypass Step 3 compound safety).
    const compoundMemberCmd = `Get-Date; ${memberCmd}`
    parsedCommandFixtures.set(
      compoundMemberCmd,
      makeParsedCommand(
        compoundMemberCmd,
        [
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement('Get-Date', [], 'Get-Date', {
                nameType: 'cmdlet',
                elementTypes: ['StringConstant'],
              }),
            ],
            redirections: [],
            text: 'Get-Date',
          },
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement(
                'Write-Output',
                ['$PSVersionTable.PSVersion'],
                memberCmd,
                {
                  nameType: 'cmdlet',
                  elementTypes: ['StringConstant', 'MemberInvocation'],
                },
              ),
            ],
            redirections: [],
            text: memberCmd,
            securityPatterns: { hasMemberInvocations: true },
          },
        ],
        { variables: [{ path: 'PSVersionTable', isSplatted: false }] },
      ),
    )
    const compoundMemberFirst = await checkPermission(
      compoundMemberCmd,
      memberUpdated,
    )
    expect(compoundMemberFirst.behavior).toBe('ask')
    const compoundMemberUpdated = applySessionSuggestions(
      getEmptyToolPermissionContext(),
      compoundMemberFirst,
    )
    expect(
      (await checkPermission(compoundMemberCmd, compoundMemberUpdated))
        .behavior,
    ).toBe('allow')

    // Bare Variable arg (`Write-Output $PSVersionTable`, no MemberInvocation):
    // Step 5 allows both standalone and compound reuse after exact session allow.
    const bareVarCmd = 'Write-Output $PSVersionTable'
    parsedCommandFixtures.set(
      bareVarCmd,
      makeParsedCommand(
        bareVarCmd,
        [
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement(
                'Write-Output',
                ['$PSVersionTable'],
                bareVarCmd,
                {
                  nameType: 'cmdlet',
                  elementTypes: ['StringConstant', 'Variable'],
                },
              ),
            ],
            redirections: [],
            text: bareVarCmd,
          },
        ],
        { variables: [{ path: 'PSVersionTable', isSplatted: false }] },
      ),
    )
    const bareVarFirst = await checkPermission(bareVarCmd)
    expect(bareVarFirst.behavior).toBe('passthrough')
    const bareVarUpdated = applySessionSuggestions(
      getEmptyToolPermissionContext(),
      bareVarFirst,
    )
    expect(bareVarUpdated.alwaysAllowRules.session).toContain(
      `PowerShell(${bareVarCmd})`,
    )
    expect((await checkPermission(bareVarCmd, bareVarUpdated)).behavior).toBe(
      'allow',
    )

    const compoundBareVarCmd = `Get-Date; ${bareVarCmd}`
    parsedCommandFixtures.set(
      compoundBareVarCmd,
      makeParsedCommand(
        compoundBareVarCmd,
        [
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement('Get-Date', [], 'Get-Date', {
                nameType: 'cmdlet',
                elementTypes: ['StringConstant'],
              }),
            ],
            redirections: [],
            text: 'Get-Date',
          },
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement(
                'Write-Output',
                ['$PSVersionTable'],
                bareVarCmd,
                {
                  nameType: 'cmdlet',
                  elementTypes: ['StringConstant', 'Variable'],
                },
              ),
            ],
            redirections: [],
            text: bareVarCmd,
          },
        ],
        { variables: [{ path: 'PSVersionTable', isSplatted: false }] },
      ),
    )
    expect(
      (await checkPermission(compoundBareVarCmd, bareVarUpdated)).behavior,
    ).toBe('allow')
  })

  test('allows identical bare expression with member invocation after applying session suggestions', async () => {
    const command = '$PSVersionTable.PSVersion.ToString()'
    parsedCommandFixtures.set(
      command,
      makeParsedCommand(
        command,
        [
          {
            statementType: 'PipelineAst',
            commands: [
              {
                name: command,
                nameType: 'unknown',
                elementType: 'CommandExpressionAst',
                args: [],
                text: command,
                elementTypes: ['MemberInvocation'],
              },
            ],
            redirections: [],
            text: command,
            securityPatterns: { hasMemberInvocations: true },
          },
        ],
        { variables: [{ path: 'PSVersionTable', isSplatted: false }] },
      ),
    )

    const firstResult = await checkPermission(command)
    expect(firstResult.behavior).toBe('ask')
    const updatedContext = applySessionSuggestions(
      makeWorkspacePermissionContext(),
      firstResult,
    )
    expect(updatedContext.alwaysAllowRules.session?.length).toBe(1)
    expect((await checkPermission(command, updatedContext)).behavior).toBe(
      'allow',
    )
  })

  test('allows identical in-workspace file redirection after applying session suggestions', async () => {
    const command = 'Write-Output hi > out.txt'
    parsedCommandFixtures.set(
      command,
      makeParsedCommand(command, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement('Write-Output', ['hi'], 'Write-Output hi', {
              nameType: 'cmdlet',
              elementTypes: ['StringConstant', 'StringConstant'],
            }),
          ],
          redirections: [
            { operator: '>', target: 'out.txt', isMerging: false },
          ],
          text: command,
        },
      ]),
    )

    // In `default` mode, checkPathConstraints blocks in-workspace writes before
    // fileRedirections runs; `acceptEdits` allows in-workspace writes so the
    // fileRedirections ask (and its exact-command suggestion) is exercised.
    const baseContext = makeWorkspacePermissionContext({ mode: 'acceptEdits' })
    const firstResult = await checkPermission(command, baseContext)
    expect(firstResult.behavior).toBe('ask')
    expect(firstResult.message).toContain('file redirections')

    const updatedContext = applySessionSuggestions(baseContext, firstResult)
    expect(updatedContext.alwaysAllowRules.session).toContain(
      `PowerShell(${command})`,
    )
    const secondResult = await checkPermission(command, updatedContext)
    expect(secondResult.behavior).toBe('allow')
  })

  test('allows identical using and #Requires commands after applying session suggestions', async () => {
    const usingCmd = 'using module ./local.psm1; Get-Date'
    parsedCommandFixtures.set(
      usingCmd,
      makeParsedCommand(
        usingCmd,
        [
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement('Get-Date', [], 'Get-Date', {
                nameType: 'cmdlet',
                elementTypes: ['StringConstant'],
              }),
            ],
            redirections: [],
            text: 'Get-Date',
          },
        ],
        { hasUsingStatements: true },
      ),
    )

    // In real pwsh, single-line `#Requires -Modules Pester` consumes the whole line (statements: []).
    const requiresCmd = '#Requires -Modules Pester'
    parsedCommandFixtures.set(
      requiresCmd,
      makeParsedCommand(requiresCmd, [], { hasScriptRequirements: true }),
    )

    for (const command of [usingCmd, requiresCmd]) {
      const firstResult = await checkPermission(command)
      expect(firstResult.behavior).toBe('ask')
      const updatedContext = applySessionSuggestions(
        getEmptyToolPermissionContext(),
        firstResult,
      )
      expect((await checkPermission(command, updatedContext)).behavior).toBe(
        'allow',
      )
    }
  })

  test('keeps prefix and wildcard argLeaksValue protection intact for Write-Output secrets', async () => {
    const secretCommand = 'Write-Output $env:ANTHROPIC_API_KEY'
    parsedCommandFixtures.set(
      secretCommand,
      makeParsedCommand(
        secretCommand,
        [
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement(
                'Write-Output',
                ['$env:ANTHROPIC_API_KEY'],
                secretCommand,
                {
                  nameType: 'cmdlet',
                  elementTypes: ['StringConstant', 'Variable'],
                },
              ),
            ],
            redirections: [],
            text: secretCommand,
          },
        ],
        { variables: [{ path: 'env:ANTHROPIC_API_KEY', isSplatted: false }] },
      ),
    )

    for (const rule of ['PowerShell(Write-Output:*)', 'PowerShell(Write-Output *)']) {
      const ctx: ToolPermissionContext = {
        ...getEmptyToolPermissionContext(),
        alwaysAllowRules: {
          ...getEmptyToolPermissionContext().alwaysAllowRules,
          session: [rule],
        },
      }
      const result = await checkPermission(secretCommand, ctx)
      expect(result.behavior).not.toBe('allow')
    }
  })

  test('does not let prefix allow rules bypass nested pwsh security checks', async () => {
    const barePwsh = 'pwsh'
    parsedCommandFixtures.set(
      barePwsh,
      makeParsedCommand(barePwsh, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement('pwsh', [], barePwsh, {
              nameType: 'unknown',
              elementTypes: ['StringConstant'],
            }),
          ],
          redirections: [],
          text: barePwsh,
        },
      ]),
    )
    const ctx: ToolPermissionContext = {
      ...getEmptyToolPermissionContext(),
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        session: ['PowerShell(pwsh:*)'],
      },
    }
    expect((await checkPermission(barePwsh, ctx)).behavior).toBe('ask')
  })

  test('blocks cmdlet-rule spoofing for scripts\\Get-Content while allowing raw verbatim exact application rules', async () => {
    const spoofedCommand = 'scripts\\Get-Content foo.txt'
    parsedCommandFixtures.set(
      spoofedCommand,
      makeParsedCommand(spoofedCommand, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement('Get-Content', ['foo.txt'], spoofedCommand, {
              nameType: 'application',
              elementTypes: ['StringConstant', 'StringConstant'],
            }),
          ],
          redirections: [],
          text: spoofedCommand,
        },
      ]),
    )

    // Cmdlet allow rules must NEVER allow scripts\Get-Content via stripModulePrefix.
    for (const rule of [
      'PowerShell(Get-Content foo.txt)',
      'PowerShell(Get-Content:*)',
    ]) {
      const spoofCtx = makeWorkspacePermissionContext({
        alwaysAllowRules: {
          ...getEmptyToolPermissionContext().alwaysAllowRules,
          session: [rule],
        },
      })
      expect((await checkPermission(spoofedCommand, spoofCtx)).behavior).toBe(
        'passthrough',
      )
    }

    // Raw verbatim exact approval of scripts\Get-Content foo.txt itself allows identical rerun.
    const rawExactCtx = makeWorkspacePermissionContext({
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        userSettings: ['PowerShell(Get-Content foo.txt)'],
        session: [`PowerShell(${spoofedCommand})`],
      },
    })
    expect((await checkPermission(spoofedCommand, rawExactCtx)).behavior).toBe(
      'allow',
    )

    // Non-ASCII confusable command names must remain blocked even with a raw exact rule.
    const confusableCommand = 'ſtart-proceſſ calc'
    parsedCommandFixtures.set(
      confusableCommand,
      makeParsedCommand(confusableCommand, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement('ſtart-proceſſ', ['calc'], confusableCommand, {
              nameType: 'application',
              elementTypes: ['StringConstant', 'StringConstant'],
            }),
          ],
          redirections: [],
          text: confusableCommand,
        },
      ]),
    )
    const confusableCtx = makeWorkspacePermissionContext({
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        session: [`PowerShell(${confusableCommand})`],
      },
    })
    expect(
      (await checkPermission(confusableCommand, confusableCtx)).behavior,
    ).not.toBe('allow')
  })

  test('allows identical Windows .exe and .ps1 application commands after applying session suggestions', async () => {
    const cases: Array<{
      command: string
      name: string
      args: string[]
      firstBehavior: 'ask' | 'passthrough'
    }> = [
      {
        command: 'powershell.exe -NoProfile -Command "$PSVersionTable.PSVersion"',
        name: 'powershell.exe',
        args: ['-NoProfile', '-Command', '$PSVersionTable.PSVersion'],
        firstBehavior: 'ask',
      },
      {
        command: 'pwsh.exe --version',
        name: 'pwsh.exe',
        args: ['--version'],
        firstBehavior: 'ask',
      },
      {
        command: 'python.exe --version',
        name: 'python.exe',
        args: ['--version'],
        firstBehavior: 'passthrough',
      },
      {
        command: '.\\build.ps1',
        name: '.\\build.ps1',
        args: [],
        firstBehavior: 'passthrough',
      },
    ]

    for (const item of cases) {
      parsedCommandFixtures.set(
        item.command,
        makeParsedCommand(item.command, [
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement(item.name, item.args, item.command, {
                nameType: 'application',
                elementTypes: [
                  'StringConstant',
                  ...item.args.map(arg =>
                    arg.startsWith('-')
                      ? ('Parameter' as const)
                      : ('StringConstant' as const),
                  ),
                ],
              }),
            ],
            redirections: [],
            text: item.command,
          },
        ]),
      )

      const firstResult = await checkPermission(item.command)
      expect(firstResult.behavior).toBe(item.firstBehavior)
      const updatedContext = applySessionSuggestions(
        makeWorkspacePermissionContext(),
        firstResult,
      )
      expect((await checkPermission(item.command, updatedContext)).behavior).toBe(
        'allow',
      )

      // Different arguments to the same executable must still require approval.
      const otherCommand = `${item.name} --other`
      parsedCommandFixtures.set(
        otherCommand,
        makeParsedCommand(otherCommand, [
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement(item.name, ['--other'], otherCommand, {
                nameType: 'application',
                elementTypes: ['StringConstant', 'Parameter'],
              }),
            ],
            redirections: [],
            text: otherCommand,
          },
        ]),
      )
      expect(
        (await checkPermission(otherCommand, updatedContext)).behavior,
      ).not.toBe('allow')
    }

    // Compound command reusing an exact-approved .exe subcommand succeeds in Step 5.
    const compoundExe = 'Get-Date; python.exe --version'
    parsedCommandFixtures.set(
      compoundExe,
      makeParsedCommand(compoundExe, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement('Get-Date', [], 'Get-Date', {
              nameType: 'cmdlet',
              elementTypes: ['StringConstant'],
            }),
          ],
          redirections: [],
          text: 'Get-Date',
        },
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'python.exe',
              ['--version'],
              'python.exe --version',
              {
                nameType: 'application',
                elementTypes: ['StringConstant', 'Parameter'],
              },
            ),
          ],
          redirections: [],
          text: 'python.exe --version',
        },
      ]),
    )
    const compoundExeCtx = makeWorkspacePermissionContext({
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        session: ['PowerShell(python.exe --version)'],
      },
    })
    expect((await checkPermission(compoundExe, compoundExeCtx)).behavior).toBe(
      'allow',
    )
  })

  test('does not let an earlier-source prefix rule shadow an exact session allow rule', async () => {
    const barePwsh = 'pwsh'
    parsedCommandFixtures.set(
      barePwsh,
      makeParsedCommand(barePwsh, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement('pwsh', [], barePwsh, {
              nameType: 'unknown',
              elementTypes: ['StringConstant'],
            }),
          ],
          redirections: [],
          text: barePwsh,
        },
      ]),
    )
    const pwshBaseCtx = makeWorkspacePermissionContext({
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        userSettings: ['PowerShell(pwsh:*)'],
      },
    })
    const pwshFirst = await checkPermission(barePwsh, pwshBaseCtx)
    expect(pwshFirst.behavior).toBe('ask')
    const pwshUpdated = applySessionSuggestions(pwshBaseCtx, pwshFirst)
    expect((await checkPermission(barePwsh, pwshUpdated)).behavior).toBe('allow')

    const varCmd = 'Write-Output $PSVersionTable'
    parsedCommandFixtures.set(
      varCmd,
      makeParsedCommand(
        varCmd,
        [
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement('Write-Output', ['$PSVersionTable'], varCmd, {
                nameType: 'cmdlet',
                elementTypes: ['StringConstant', 'Variable'],
              }),
            ],
            redirections: [],
            text: varCmd,
          },
        ],
        { variables: [{ path: 'PSVersionTable', isSplatted: false }] },
      ),
    )
    const varBaseCtx = makeWorkspacePermissionContext({
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        userSettings: [`PowerShell(${varCmd}:*)`],
      },
    })
    const varFirst = await checkPermission(varCmd, varBaseCtx)
    expect(varFirst.behavior).toBe('passthrough')
    const varUpdated = applySessionSuggestions(varBaseCtx, varFirst)
    expect((await checkPermission(varCmd, varUpdated)).behavior).toBe('allow')

    // Also verify Step 5 subcommand lookup prefers the exact rule over earlier prefix rule.
    const compoundVarCmd = `Get-Date; ${varCmd}`
    parsedCommandFixtures.set(
      compoundVarCmd,
      makeParsedCommand(
        compoundVarCmd,
        [
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement('Get-Date', [], 'Get-Date', {
                nameType: 'cmdlet',
                elementTypes: ['StringConstant'],
              }),
            ],
            redirections: [],
            text: 'Get-Date',
          },
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement('Write-Output', ['$PSVersionTable'], varCmd, {
                nameType: 'cmdlet',
                elementTypes: ['StringConstant', 'Variable'],
              }),
            ],
            redirections: [],
            text: varCmd,
          },
        ],
        { variables: [{ path: 'PSVersionTable', isSplatted: false }] },
      ),
    )
    expect((await checkPermission(compoundVarCmd, varUpdated)).behavior).toBe(
      'allow',
    )
  })

  test('allows compound expression and assignment statements on rerun while keeping fail-closed guards intact', async () => {
    // Real pwsh AST for `Get-Date; $PSVersionTable.PSVersion` sets
    // elementTypes: ['MemberInvocation'] and securityPatterns.hasMemberInvocations: true,
    // so Step 3 safety fires on the full compound command (statement-only allow must not bypass it).
    const compoundMemberExpr = 'Get-Date; $PSVersionTable.PSVersion'
    parsedCommandFixtures.set(
      compoundMemberExpr,
      makeParsedCommand(
        compoundMemberExpr,
        [
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement('Get-Date', [], 'Get-Date', {
                nameType: 'cmdlet',
                elementTypes: ['StringConstant'],
              }),
            ],
            redirections: [],
            text: 'Get-Date',
          },
          {
            statementType: 'PipelineAst',
            commands: [
              {
                name: '$PSVersionTable.PSVersion',
                nameType: 'unknown',
                elementType: 'CommandExpressionAst',
                args: [],
                text: '$PSVersionTable.PSVersion',
                elementTypes: ['MemberInvocation'],
              },
            ],
            redirections: [],
            text: '$PSVersionTable.PSVersion',
            securityPatterns: { hasMemberInvocations: true },
          },
        ],
        { variables: [{ path: 'PSVersionTable', isSplatted: false }] },
      ),
    )
    const memberExprFirst = await checkPermission(compoundMemberExpr)
    expect(memberExprFirst.behavior).toBe('ask')
    const statementOnlyMemberCtx = makeWorkspacePermissionContext({
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        session: ['PowerShell($PSVersionTable.PSVersion)'],
      },
    })
    expect(
      (await checkPermission(compoundMemberExpr, statementOnlyMemberCtx))
        .behavior,
    ).toBe('ask')
    const memberExprUpdated = applySessionSuggestions(
      makeWorkspacePermissionContext(),
      memberExprFirst,
    )
    expect(memberExprUpdated.alwaysAllowRules.session).toContain(
      `PowerShell(${compoundMemberExpr})`,
    )
    expect(
      (await checkPermission(compoundMemberExpr, memberExprUpdated)).behavior,
    ).toBe('allow')

    // Genuinely non-safety-flagged bare variable expression compound:
    // Step 5 suggests statement-level exact allow for `$PSVersionTable`.
    const compoundVarExpr = 'Get-Date; $PSVersionTable'
    parsedCommandFixtures.set(
      compoundVarExpr,
      makeParsedCommand(
        compoundVarExpr,
        [
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement('Get-Date', [], 'Get-Date', {
                nameType: 'cmdlet',
                elementTypes: ['StringConstant'],
              }),
            ],
            redirections: [],
            text: 'Get-Date',
          },
          {
            statementType: 'PipelineAst',
            commands: [
              {
                name: '$PSVersionTable',
                nameType: 'unknown',
                elementType: 'CommandExpressionAst',
                args: [],
                text: '$PSVersionTable',
                elementTypes: ['Variable'],
              },
            ],
            redirections: [],
            text: '$PSVersionTable',
          },
        ],
        { variables: [{ path: 'PSVersionTable', isSplatted: false }] },
      ),
    )
    const exprFirst = await checkPermission(compoundVarExpr)
    expect(exprFirst.behavior).toBe('passthrough')
    const exprUpdated = applySessionSuggestions(
      makeWorkspacePermissionContext(),
      exprFirst,
    )
    expect(exprUpdated.alwaysAllowRules.session).toContain(
      'PowerShell($PSVersionTable)',
    )
    expect(
      (await checkPermission(compoundVarExpr, exprUpdated)).behavior,
    ).toBe('allow')

    const assignCmd = '$v = Get-Date'
    parsedCommandFixtures.set(
      assignCmd,
      makeParsedCommand(
        assignCmd,
        [
          {
            statementType: 'AssignmentStatementAst',
            commands: [
              {
                name: assignCmd,
                nameType: 'unknown',
                elementType: 'CommandExpressionAst',
                args: [],
                text: assignCmd,
              },
            ],
            nestedCommands: [
              makeCommandElement('Get-Date', [], 'Get-Date', {
                nameType: 'cmdlet',
                elementTypes: ['StringConstant'],
              }),
            ],
            redirections: [],
            text: assignCmd,
          },
        ],
        { variables: [{ path: 'v', isSplatted: false }] },
      ),
    )
    const assignFirst = await checkPermission(assignCmd)
    expect(assignFirst.behavior).toBe('passthrough')
    const assignUpdated = applySessionSuggestions(
      makeWorkspacePermissionContext(),
      assignFirst,
    )
    expect(assignUpdated.alwaysAllowRules.session).toContain(
      `PowerShell(${assignCmd})`,
    )
    expect((await checkPermission(assignCmd, assignUpdated)).behavior).toBe(
      'allow',
    )

    const compoundAssign = 'Get-Date; $v = Get-Process'
    parsedCommandFixtures.set(
      compoundAssign,
      makeParsedCommand(
        compoundAssign,
        [
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement('Get-Date', [], 'Get-Date', {
                nameType: 'cmdlet',
                elementTypes: ['StringConstant'],
              }),
            ],
            redirections: [],
            text: 'Get-Date',
          },
          {
            statementType: 'AssignmentStatementAst',
            commands: [
              {
                name: '$v = Get-Process',
                nameType: 'unknown',
                elementType: 'CommandExpressionAst',
                args: [],
                text: '$v = Get-Process',
              },
            ],
            nestedCommands: [
              makeCommandElement('Get-Process', [], 'Get-Process', {
                nameType: 'cmdlet',
                elementTypes: ['StringConstant'],
              }),
            ],
            redirections: [],
            text: '$v = Get-Process',
          },
        ],
        { variables: [{ path: 'v', isSplatted: false }] },
      ),
    )
    const compoundAssignFirst = await checkPermission(compoundAssign)
    expect(compoundAssignFirst.behavior).toBe('passthrough')
    const compoundAssignUpdated = applySessionSuggestions(
      makeWorkspacePermissionContext(),
      compoundAssignFirst,
    )
    expect(compoundAssignUpdated.alwaysAllowRules.session).toContain(
      'PowerShell($v = Get-Process)',
    )
    expect(
      (await checkPermission(compoundAssign, compoundAssignUpdated)).behavior,
    ).toBe('allow')

    // Parenthesized expressions: real transformStatement produces PipelineAst
    // with CommandExpressionAst + nestedCommands + hasSubExpressions.
    const parenHostCmd = '(Get-Host).Version'
    parsedCommandFixtures.set(
      parenHostCmd,
      makeParsedCommand(parenHostCmd, [
        {
          statementType: 'PipelineAst',
          commands: [
            {
              name: parenHostCmd,
              nameType: 'unknown',
              elementType: 'CommandExpressionAst',
              args: [],
              text: parenHostCmd,
              elementTypes: ['Other'],
            },
          ],
          nestedCommands: [
            makeCommandElement('Get-Host', [], 'Get-Host', {
              nameType: 'cmdlet',
              elementTypes: ['StringConstant'],
            }),
          ],
          redirections: [],
          text: parenHostCmd,
          securityPatterns: {
            hasSubExpressions: true,
            hasMemberInvocations: true,
          },
        },
      ]),
    )
    const parenHostFirst = await checkPermission(parenHostCmd)
    expect(parenHostFirst.behavior).toBe('ask')
    const parenHostUpdated = applySessionSuggestions(
      makeWorkspacePermissionContext(),
      parenHostFirst,
    )
    expect(parenHostUpdated.alwaysAllowRules.session).toContain(
      'PowerShell(\\(Get-Host\\).Version)',
    )
    expect(
      (await checkPermission(parenHostCmd, parenHostUpdated)).behavior,
    ).toBe('allow')

    const parenPwshCmd = '(pwsh --version)'
    parsedCommandFixtures.set(
      parenPwshCmd,
      makeParsedCommand(parenPwshCmd, [
        {
          statementType: 'PipelineAst',
          commands: [
            {
              name: parenPwshCmd,
              nameType: 'unknown',
              elementType: 'CommandExpressionAst',
              args: [],
              text: parenPwshCmd,
              elementTypes: ['Other'],
            },
          ],
          nestedCommands: [
            makeCommandElement('pwsh', ['--version'], 'pwsh --version', {
              nameType: 'unknown',
              elementTypes: ['StringConstant', 'Parameter'],
            }),
          ],
          redirections: [],
          text: parenPwshCmd,
          securityPatterns: {
            hasSubExpressions: true,
          },
        },
      ]),
    )
    const parenPwshFirst = await checkPermission(parenPwshCmd)
    expect(parenPwshFirst.behavior).toBe('ask')
    const parenPwshUpdated = applySessionSuggestions(
      makeWorkspacePermissionContext(),
      parenPwshFirst,
    )
    expect(parenPwshUpdated.alwaysAllowRules.session).toContain(
      'PowerShell(\\(pwsh --version\\))',
    )
    expect(
      (await checkPermission(parenPwshCmd, parenPwshUpdated)).behavior,
    ).toBe('allow')

    // Security invariant: approving only an inner cmdlet must NOT bypass the
    // fail-closed gate for control flow hiding a non-CommandAst secret expression
    // or piped path expression.
    const hiddenSecretIf = 'if ($true) { Get-Process; $env:SECRET }'
    parsedCommandFixtures.set(
      hiddenSecretIf,
      makeParsedCommand(
        hiddenSecretIf,
        [
          {
            statementType: 'IfStatementAst',
            commands: [
              {
                name: hiddenSecretIf,
                nameType: 'unknown',
                elementType: 'CommandExpressionAst',
                args: [],
                text: hiddenSecretIf,
              },
            ],
            nestedCommands: [
              makeCommandElement('Get-Process', [], 'Get-Process', {
                nameType: 'cmdlet',
                elementTypes: ['StringConstant'],
              }),
            ],
            redirections: [],
            text: hiddenSecretIf,
          },
        ],
        { variables: [{ path: 'env:SECRET', isSplatted: false }] },
      ),
    )
    const innerOnlyCtx = makeWorkspacePermissionContext({
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        session: ['PowerShell(Get-Process)'],
      },
    })
    expect((await checkPermission(hiddenSecretIf, innerOnlyCtx)).behavior).toBe(
      'passthrough',
    )

    // Security invariant: 0-path read-path cmdlets receiving piped paths inside
    // `(...)` / `$x = ...` / `if (...) { ... }` must stay blocking path asks
    // with zero PowerShell(...) allow suggestions and cannot be overridden by
    // exact PowerShell allow rules or bypass Read(...) deny rules.
    const pipedReadCases: Array<{
      command: string
      statementType: 'PipelineAst' | 'AssignmentStatementAst' | 'IfStatementAst'
      securityPatterns?: { hasSubExpressions?: boolean }
    }> = [
      {
        command: "('/etc/passwd' | Get-Content)",
        statementType: 'PipelineAst',
        securityPatterns: { hasSubExpressions: true },
      },
      {
        command: "$x = '/etc/passwd' | Get-Content",
        statementType: 'AssignmentStatementAst',
      },
      {
        command: "if ($true) { '/etc/passwd' | Get-Content }",
        statementType: 'IfStatementAst',
      },
    ]
    for (const testCase of pipedReadCases) {
      parsedCommandFixtures.set(
        testCase.command,
        makeParsedCommand(testCase.command, [
          {
            statementType: testCase.statementType,
            commands: [
              {
                name: testCase.command,
                nameType: 'unknown',
                elementType: 'CommandExpressionAst',
                args: [],
                text: testCase.command,
              },
            ],
            nestedCommands: [
              makeCommandElement('Get-Content', [], 'Get-Content', {
                nameType: 'cmdlet',
                elementTypes: ['StringConstant'],
                hasPipelineInput: true,
                pipelineSourceStrings: ['/etc/passwd'],
              }),
            ],
            redirections: [],
            text: testCase.command,
            ...(testCase.securityPatterns
              ? { securityPatterns: testCase.securityPatterns }
              : {}),
          },
        ]),
      )
      const firstResult = await checkPermission(testCase.command)
      expect(firstResult.behavior).toBe('ask')
      expect(
        firstResult.behavior === 'ask' ? (firstResult.suggestions ?? []) : [],
      ).toEqual([])

      const exactPlusReadDenyCtx = applyPermissionUpdates(
        makeWorkspacePermissionContext({
          alwaysDenyRules: {
            ...getEmptyToolPermissionContext().alwaysDenyRules,
            policySettings: ['Read(//etc/passwd)'],
          },
        }),
        [
          {
            type: 'addRules',
            rules: [
              { toolName: 'PowerShell', ruleContent: testCase.command },
              { toolName: 'PowerShell', ruleContent: 'Get-Content' },
              { toolName: 'PowerShell', ruleContent: 'Get-Content:*' },
            ],
            behavior: 'allow',
            destination: 'session',
          },
        ],
      )
      expect(
        (await checkPermission(testCase.command, exactPlusReadDenyCtx))
          .behavior,
      ).toBe('deny')
    }

    // Security invariant (Finding 1A/1B/1C): outer-CommandAst nested pipelines
    // and dual-path cmdlets (`Copy-Item`, `Compress-Archive`) with piped source
    // + explicit `-Destination` must hard-deny matching `Read`/`Edit` deny rules
    // and stay blocking `ask` (0 suggestions) without deny rules.
    const nestedOuterPipedReadCases: Array<{
      command: string
      outerCmd: ParsedCommandElement
      nestedCommands: ParsedCommandElement[]
      securityPatterns?: {
        hasSubExpressions?: boolean
        hasScriptBlocks?: boolean
      }
      denyRule: string
    }> = [
      {
        command: "Write-Output ('/etc/hosts' | Get-Item | Get-Content)",
        outerCmd: makeCommandElement(
          'Write-Output',
          ["('/etc/hosts' | Get-Item | Get-Content)"],
          "Write-Output ('/etc/hosts' | Get-Item | Get-Content)",
          {
            nameType: 'cmdlet',
            elementTypes: ['StringConstant', 'SubExpression'],
          },
        ),
        nestedCommands: [
          makeCommandElement('Get-Item', [], 'Get-Item', {
            nameType: 'cmdlet',
            elementTypes: ['StringConstant'],
            hasPipelineInput: true,
            pipelineSourceStrings: ['/etc/hosts'],
          }),
          makeCommandElement('Get-Content', [], 'Get-Content', {
            nameType: 'cmdlet',
            elementTypes: ['StringConstant'],
            hasPipelineInput: true,
            pipelineSourceStrings: ['/etc/hosts', 'Get-Item'],
          }),
        ],
        securityPatterns: { hasSubExpressions: true },
        denyRule: 'Read(//etc/hosts)',
      },
      {
        command: "& { '/etc/hosts' | Get-Item | Get-Content }",
        outerCmd: makeCommandElement(
          "{ '/etc/hosts' | Get-Item | Get-Content }",
          [],
          "& { '/etc/hosts' | Get-Item | Get-Content }",
          {
            nameType: 'unknown',
            elementTypes: ['ScriptBlock'],
          },
        ),
        nestedCommands: [
          makeCommandElement('Get-Item', [], 'Get-Item', {
            nameType: 'cmdlet',
            elementTypes: ['StringConstant'],
            hasPipelineInput: true,
            pipelineSourceStrings: ['/etc/hosts'],
          }),
          makeCommandElement('Get-Content', [], 'Get-Content', {
            nameType: 'cmdlet',
            elementTypes: ['StringConstant'],
            hasPipelineInput: true,
            pipelineSourceStrings: ['/etc/hosts', 'Get-Item'],
          }),
        ],
        securityPatterns: { hasScriptBlocks: true },
        denyRule: 'Read(//etc/**)',
      },
    ]
    for (const tc of nestedOuterPipedReadCases) {
      parsedCommandFixtures.set(
        tc.command,
        makeParsedCommand(tc.command, [
          {
            statementType: 'PipelineAst',
            commands: [tc.outerCmd],
            nestedCommands: tc.nestedCommands,
            redirections: [],
            text: tc.command,
            securityPatterns: tc.securityPatterns,
          },
        ]),
      )
      const noDenyFirst = await checkPermission(tc.command)
      expect(noDenyFirst.behavior).toBe('ask')
      expect(
        noDenyFirst.behavior === 'ask' ? (noDenyFirst.suggestions ?? []) : [],
      ).toEqual([])
      const withExactAndDenyCtx = applyPermissionUpdates(
        makeWorkspacePermissionContext({
          alwaysDenyRules: {
            ...getEmptyToolPermissionContext().alwaysDenyRules,
            policySettings: [tc.denyRule],
          },
        }),
        [
          {
            type: 'addRules',
            rules: [{ toolName: 'PowerShell', ruleContent: tc.command }],
            behavior: 'allow',
            destination: 'session',
          },
        ],
      )
      expect(
        (await checkPermission(tc.command, withExactAndDenyCtx)).behavior,
      ).toBe('deny')
    }

    const dualPathPipedCases: Array<{
      command: string
      statementType: 'PipelineAst' | 'IfStatementAst'
      nestedCmd: ParsedCommandElement
      securityPatterns?: { hasSubExpressions?: boolean }
    }> = [
      {
        command: "('/etc/passwd' | Copy-Item -Destination ./leaked.txt)",
        statementType: 'PipelineAst',
        nestedCmd: makeCommandElement(
          'Copy-Item',
          ['-Destination', './leaked.txt'],
          'Copy-Item -Destination ./leaked.txt',
          {
            nameType: 'cmdlet',
            elementTypes: ['StringConstant', 'Parameter', 'StringConstant'],
            hasPipelineInput: true,
            pipelineSourceStrings: ['/etc/passwd'],
          },
        ),
        securityPatterns: { hasSubExpressions: true },
      },
      {
        command: "if ($true) { '/etc/passwd' | Copy-Item -Destination ./leaked.txt }",
        statementType: 'IfStatementAst',
        nestedCmd: makeCommandElement(
          'Copy-Item',
          ['-Destination', './leaked.txt'],
          'Copy-Item -Destination ./leaked.txt',
          {
            nameType: 'cmdlet',
            elementTypes: ['StringConstant', 'Parameter', 'StringConstant'],
            hasPipelineInput: true,
            pipelineSourceStrings: ['/etc/passwd'],
          },
        ),
      },
      {
        command: "('/etc/passwd' | Compress-Archive -DestinationPath ./leaked.zip)",
        statementType: 'PipelineAst',
        nestedCmd: makeCommandElement(
          'Compress-Archive',
          ['-DestinationPath', './leaked.zip'],
          'Compress-Archive -DestinationPath ./leaked.zip',
          {
            nameType: 'cmdlet',
            elementTypes: ['StringConstant', 'Parameter', 'StringConstant'],
            hasPipelineInput: true,
            pipelineSourceStrings: ['/etc/passwd'],
          },
        ),
        securityPatterns: { hasSubExpressions: true },
      },
    ]
    for (const tc of dualPathPipedCases) {
      parsedCommandFixtures.set(
        tc.command,
        makeParsedCommand(tc.command, [
          {
            statementType: tc.statementType,
            commands: [
              {
                name: tc.command,
                nameType: 'unknown',
                elementType: 'CommandExpressionAst',
                args: [],
                text: tc.command,
              },
            ],
            nestedCommands: [tc.nestedCmd],
            redirections: [],
            text: tc.command,
            ...(tc.securityPatterns
              ? { securityPatterns: tc.securityPatterns }
              : {}),
          },
        ]),
      )
      const acceptEditsCtx = makeWorkspacePermissionContext({
        mode: 'acceptEdits',
      })
      const firstResult = await checkPermission(tc.command, acceptEditsCtx)
      expect(firstResult.behavior).toBe('ask')
      expect(
        firstResult.behavior === 'ask' ? (firstResult.suggestions ?? []) : [],
      ).toEqual([])

      const exactAllowNoDenyCtx = applyPermissionUpdates(acceptEditsCtx, [
        {
          type: 'addRules',
          rules: [{ toolName: 'PowerShell', ruleContent: tc.command }],
          behavior: 'allow',
          destination: 'session',
        },
      ])
      expect(
        (await checkPermission(tc.command, exactAllowNoDenyCtx)).behavior,
      ).toBe('ask')

      const exactAllowReadDenyCtx = applyPermissionUpdates(
        makeWorkspacePermissionContext({
          mode: 'acceptEdits',
          alwaysDenyRules: {
            ...getEmptyToolPermissionContext().alwaysDenyRules,
            policySettings: ['Read(//etc/passwd)'],
          },
        }),
        [
          {
            type: 'addRules',
            rules: [{ toolName: 'PowerShell', ruleContent: tc.command }],
            behavior: 'allow',
            destination: 'session',
          },
        ],
      )
      expect(
        (await checkPermission(tc.command, exactAllowReadDenyCtx)).behavior,
      ).toBe('deny')
    }

    // Round 5 Finding 4A: pipe-free nested Get-ChildItem (`(Get-ChildItem).Count`,
    // `$files = Get-ChildItem`) must suggest exact allow and succeed on rerun.
    const parenGciCmd = '(Get-ChildItem).Count'
    parsedCommandFixtures.set(
      parenGciCmd,
      makeParsedCommand(parenGciCmd, [
        {
          statementType: 'PipelineAst',
          commands: [
            {
              name: parenGciCmd,
              nameType: 'unknown',
              elementType: 'CommandExpressionAst',
              args: [],
              text: parenGciCmd,
              elementTypes: ['MemberInvocation'],
            },
          ],
          nestedCommands: [
            makeCommandElement('Get-ChildItem', [], 'Get-ChildItem', {
              nameType: 'cmdlet',
              elementTypes: ['StringConstant'],
            }),
          ],
          redirections: [],
          text: parenGciCmd,
          securityPatterns: {
            hasSubExpressions: true,
            hasMemberInvocations: true,
          },
        },
      ]),
    )
    const parenGciFirst = await checkPermission(parenGciCmd)
    expect(parenGciFirst.behavior).toBe('ask')
    const parenGciUpdated = applySessionSuggestions(
      makeWorkspacePermissionContext(),
      parenGciFirst,
    )
    expect(parenGciUpdated.alwaysAllowRules.session).toContain(
      'PowerShell(\\(Get-ChildItem\\).Count)',
    )
    expect((await checkPermission(parenGciCmd, parenGciUpdated)).behavior).toBe(
      'allow',
    )

    const assignGciCmd = '$files = Get-ChildItem'
    parsedCommandFixtures.set(
      assignGciCmd,
      makeParsedCommand(
        assignGciCmd,
        [
          {
            statementType: 'AssignmentStatementAst',
            commands: [
              {
                name: assignGciCmd,
                nameType: 'unknown',
                elementType: 'CommandExpressionAst',
                args: [],
                text: assignGciCmd,
              },
            ],
            nestedCommands: [
              makeCommandElement('Get-ChildItem', [], 'Get-ChildItem', {
                nameType: 'cmdlet',
                elementTypes: ['StringConstant'],
              }),
            ],
            redirections: [],
            text: assignGciCmd,
          },
        ],
        { variables: [{ path: 'files', isSplatted: false }] },
      ),
    )
    const assignGciFirst = await checkPermission(assignGciCmd)
    expect(assignGciFirst.behavior).toBe('passthrough')
    const assignGciUpdated = applySessionSuggestions(
      makeWorkspacePermissionContext(),
      assignGciFirst,
    )
    expect(assignGciUpdated.alwaysAllowRules.session).toContain(
      `PowerShell(${assignGciCmd})`,
    )
    expect(
      (await checkPermission(assignGciCmd, assignGciUpdated)).behavior,
    ).toBe('allow')

    // Round 5 Finding 4B: piped Select-String (positional-0 is -Pattern, not -Path)
    // and piped New-Item -Name (leafOnlyPathParams does not supply -Path) must
    // hard-deny policy Read/Edit denies and stay blocking ask without denies.
    const pipedSelectString =
      "Write-Output ([IO.FileInfo]'/etc/hosts' | Select-String localhost)"
    parsedCommandFixtures.set(
      pipedSelectString,
      makeParsedCommand(pipedSelectString, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Write-Output',
              ["([IO.FileInfo]'/etc/hosts' | Select-String localhost)"],
              pipedSelectString,
              {
                nameType: 'cmdlet',
                elementTypes: ['StringConstant', 'SubExpression'],
              },
            ),
          ],
          nestedCommands: [
            makeCommandElement(
              'Select-String',
              ['localhost'],
              'Select-String localhost',
              {
                nameType: 'cmdlet',
                elementTypes: ['StringConstant', 'StringConstant'],
                hasPipelineInput: true,
                pipelineSourceStrings: ['/etc/hosts'],
              },
            ),
          ],
          redirections: [],
          text: pipedSelectString,
          securityPatterns: { hasSubExpressions: true },
        },
      ]),
    )
    const pipedSsFirst = await checkPermission(pipedSelectString)
    expect(pipedSsFirst.behavior).toBe('ask')
    expect(
      pipedSsFirst.behavior === 'ask' ? (pipedSsFirst.suggestions ?? []) : [],
    ).toEqual([])
    const pipedSsDenyCtx = applyPermissionUpdates(
      makeWorkspacePermissionContext({
        alwaysDenyRules: {
          ...getEmptyToolPermissionContext().alwaysDenyRules,
          policySettings: ['Read(//etc/**)'],
        },
      }),
      [
        {
          type: 'addRules',
          rules: [{ toolName: 'PowerShell', ruleContent: pipedSelectString }],
          behavior: 'allow',
          destination: 'session',
        },
      ],
    )
    expect(
      (await checkPermission(pipedSelectString, pipedSsDenyCtx)).behavior,
    ).toBe('deny')

    const pipedNewItemName =
      "Write-Output ([PSCustomObject]@{Path='/etc'} | New-Item -Name pwn.txt -ItemType File)"
    parsedCommandFixtures.set(
      pipedNewItemName,
      makeParsedCommand(pipedNewItemName, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Write-Output',
              [
                "([PSCustomObject]@{Path='/etc'} | New-Item -Name pwn.txt -ItemType File)",
              ],
              pipedNewItemName,
              {
                nameType: 'cmdlet',
                elementTypes: ['StringConstant', 'SubExpression'],
              },
            ),
          ],
          nestedCommands: [
            makeCommandElement(
              'New-Item',
              ['-Name', 'pwn.txt', '-ItemType', 'File'],
              'New-Item -Name pwn.txt -ItemType File',
              {
                nameType: 'cmdlet',
                elementTypes: [
                  'StringConstant',
                  'Parameter',
                  'StringConstant',
                  'Parameter',
                  'StringConstant',
                ],
                hasPipelineInput: true,
                pipelineSourceStrings: ['Path', '/etc'],
              },
            ),
          ],
          redirections: [],
          text: pipedNewItemName,
          securityPatterns: { hasSubExpressions: true },
        },
      ]),
    )
    const pipedNiDenyCtx = applyPermissionUpdates(
      makeWorkspacePermissionContext({
        mode: 'acceptEdits',
        alwaysDenyRules: {
          ...getEmptyToolPermissionContext().alwaysDenyRules,
          policySettings: ['Edit(//etc/**)'],
        },
      }),
      [
        {
          type: 'addRules',
          rules: [{ toolName: 'PowerShell', ruleContent: pipedNewItemName }],
          behavior: 'allow',
          destination: 'session',
        },
      ],
    )
    expect(
      (await checkPermission(pipedNewItemName, pipedNiDenyCtx)).behavior,
    ).toBe('deny')

    // Round 5 Finding 4C: `.Trim()` parentheses before `|` must not truncate
    // pipeline-source candidates in extractPipelineSourceCandidates.
    const trimmedPipedRead =
      "Write-Output (('/etc/hosts').Trim() | Get-Item | Get-Content)"
    parsedCommandFixtures.set(
      trimmedPipedRead,
      makeParsedCommand(trimmedPipedRead, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Write-Output',
              ["(('/etc/hosts').Trim() | Get-Item | Get-Content)"],
              trimmedPipedRead,
              {
                nameType: 'cmdlet',
                elementTypes: ['StringConstant', 'SubExpression'],
              },
            ),
          ],
          nestedCommands: [
            makeCommandElement('Get-Item', [], 'Get-Item', {
              nameType: 'cmdlet',
              elementTypes: ['StringConstant'],
              hasPipelineInput: true,
              pipelineSourceStrings: ['/etc/hosts', 'Trim'],
            }),
            makeCommandElement('Get-Content', [], 'Get-Content', {
              nameType: 'cmdlet',
              elementTypes: ['StringConstant'],
              hasPipelineInput: true,
              pipelineSourceStrings: ['/etc/hosts', 'Trim', 'Get-Item'],
            }),
          ],
          redirections: [],
          text: trimmedPipedRead,
          securityPatterns: {
            hasSubExpressions: true,
            hasMemberInvocations: true,
          },
        },
      ]),
    )
    const trimmedReadDenyCtx = makeWorkspacePermissionContext({
      alwaysDenyRules: {
        ...getEmptyToolPermissionContext().alwaysDenyRules,
        policySettings: ['Read(//etc/**)'],
      },
    })
    expect(
      (await checkPermission(trimmedPipedRead, trimmedReadDenyCtx)).behavior,
    ).toBe('deny')

    const trimmedPipedRm = "Write-Output (('/').Trim() | Remove-Item)"
    parsedCommandFixtures.set(
      trimmedPipedRm,
      makeParsedCommand(trimmedPipedRm, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Write-Output',
              ["(('/').Trim() | Remove-Item)"],
              trimmedPipedRm,
              {
                nameType: 'cmdlet',
                elementTypes: ['StringConstant', 'SubExpression'],
              },
            ),
          ],
          nestedCommands: [
            makeCommandElement('Remove-Item', [], 'Remove-Item', {
              nameType: 'cmdlet',
              elementTypes: ['StringConstant'],
              hasPipelineInput: true,
              pipelineSourceStrings: ['/', 'Trim'],
            }),
          ],
          redirections: [],
          text: trimmedPipedRm,
          securityPatterns: {
            hasSubExpressions: true,
            hasMemberInvocations: true,
          },
        },
      ]),
    )
    expect((await checkPermission(trimmedPipedRm)).behavior).toBe('deny')

    // Provider-prefixed / parent-traversal candidate (`FileSystem::/tmp/..`)
    // resolves to `/` via safeResolvePath + isDangerousRemovalPath.
    const resolvedRootPipedRm =
      "Write-Output (('FileSystem::/tmp/..').Trim() | Remove-Item)"
    parsedCommandFixtures.set(
      resolvedRootPipedRm,
      makeParsedCommand(resolvedRootPipedRm, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Write-Output',
              ["(('FileSystem::/tmp/..').Trim() | Remove-Item)"],
              resolvedRootPipedRm,
              {
                nameType: 'cmdlet',
                elementTypes: ['StringConstant', 'SubExpression'],
              },
            ),
          ],
          nestedCommands: [
            makeCommandElement('Remove-Item', [], 'Remove-Item', {
              nameType: 'cmdlet',
              elementTypes: ['StringConstant'],
              hasPipelineInput: true,
              pipelineSourceStrings: ['FileSystem::/tmp/..', 'Trim'],
            }),
          ],
          redirections: [],
          text: resolvedRootPipedRm,
          securityPatterns: {
            hasSubExpressions: true,
            hasMemberInvocations: true,
          },
        },
      ]),
    )
    expect((await checkPermission(resolvedRootPipedRm)).behavior).toBe('deny')

    // Round 5 Finding 1: smart-quoted colon-bound path params (`-Path:‘/’`,
    // `-Path:‘/etc/pwn.txt’`) must NOT auto-execute in acceptEdits/Auto mode!
    const smartQuotedRm = 'Remove-Item -Path:\u2018/\u2019 -Recurse -Force'
    parsedCommandFixtures.set(
      smartQuotedRm,
      makeParsedCommand(smartQuotedRm, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Remove-Item',
              ['-Path:\u2018/\u2019', '-Recurse', '-Force'],
              smartQuotedRm,
              {
                nameType: 'cmdlet',
                elementTypes: [
                  'StringConstant',
                  'Parameter',
                  'Parameter',
                  'Parameter',
                ],
              },
            ),
          ],
          redirections: [],
          text: smartQuotedRm,
        },
      ]),
    )
    expect(
      (
        await checkPermission(
          smartQuotedRm,
          makeWorkspacePermissionContext({ mode: 'acceptEdits' }),
        )
      ).behavior,
    ).toBe('deny')

    const smartQuotedWrite =
      'Set-Content -Path:\u2018/etc/pwn.txt\u2019 -Value PWNED'
    parsedCommandFixtures.set(
      smartQuotedWrite,
      makeParsedCommand(smartQuotedWrite, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Set-Content',
              ['-Path:\u2018/etc/pwn.txt\u2019', '-Value', 'PWNED'],
              smartQuotedWrite,
              {
                nameType: 'cmdlet',
                elementTypes: [
                  'StringConstant',
                  'Parameter',
                  'Parameter',
                  'StringConstant',
                ],
              },
            ),
          ],
          redirections: [],
          text: smartQuotedWrite,
        },
      ]),
    )
    expect(
      (
        await checkPermission(
          smartQuotedWrite,
          makeWorkspacePermissionContext({ mode: 'acceptEdits' }),
        )
      ).behavior,
    ).toBe('ask')
    expect(
      (
        await checkPermission(
          smartQuotedWrite,
          makeWorkspacePermissionContext({
            mode: 'acceptEdits',
            alwaysDenyRules: {
              ...getEmptyToolPermissionContext().alwaysDenyRules,
              policySettings: ['Edit(//etc/**)'],
            },
          }),
        )
      ).behavior,
    ).toBe('deny')

    // Security invariant: real path constraints AFTER a structural-fallback
    // command or statement must win over the structural fallback and remain
    // strictly blocking even when an exact allow rule exists.
    const outsideSecret = join(outsideDir, 'nested-secret.txt')
    const nestedOutsideIf = `if ($true) { Get-Date; Get-Content ${outsideSecret} }`
    parsedCommandFixtures.set(
      nestedOutsideIf,
      makeParsedCommand(nestedOutsideIf, [
        {
          statementType: 'IfStatementAst',
          commands: [
            {
              name: nestedOutsideIf,
              nameType: 'unknown',
              elementType: 'CommandExpressionAst',
              args: [],
              text: nestedOutsideIf,
            },
          ],
          nestedCommands: [
            makeCommandElement('Get-Date', [], 'Get-Date', {
              nameType: 'cmdlet',
              elementTypes: ['StringConstant'],
            }),
            makeCommandElement(
              'Get-Content',
              [outsideSecret],
              `Get-Content ${outsideSecret}`,
              {
                nameType: 'cmdlet',
                elementTypes: ['StringConstant', 'StringConstant'],
              },
            ),
          ],
          redirections: [],
          text: nestedOutsideIf,
        },
      ]),
    )
    const nestedOutsideCtx = applyPermissionUpdates(
      makeWorkspacePermissionContext(),
      [
        {
          type: 'addRules',
          rules: [{ toolName: 'PowerShell', ruleContent: nestedOutsideIf }],
          behavior: 'allow',
          destination: 'session',
        },
      ],
    )
    const nestedOutsideResult = await checkPermission(
      nestedOutsideIf,
      nestedOutsideCtx,
    )
    expect(nestedOutsideResult.behavior).toBe('ask')
    expect(
      nestedOutsideResult.behavior === 'ask'
        ? nestedOutsideResult.blockedPath
        : undefined,
    ).toBeDefined()

    const assignThenOutside = `$v = Get-Date; Get-Content ${outsideSecret}`
    parsedCommandFixtures.set(
      assignThenOutside,
      makeParsedCommand(
        assignThenOutside,
        [
          {
            statementType: 'AssignmentStatementAst',
            commands: [
              {
                name: '$v = Get-Date',
                nameType: 'unknown',
                elementType: 'CommandExpressionAst',
                args: [],
                text: '$v = Get-Date',
              },
            ],
            nestedCommands: [
              makeCommandElement('Get-Date', [], 'Get-Date', {
                nameType: 'cmdlet',
                elementTypes: ['StringConstant'],
              }),
            ],
            redirections: [],
            text: '$v = Get-Date',
          },
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement(
                'Get-Content',
                [outsideSecret],
                `Get-Content ${outsideSecret}`,
                {
                  nameType: 'cmdlet',
                  elementTypes: ['StringConstant', 'StringConstant'],
                },
              ),
            ],
            redirections: [],
            text: `Get-Content ${outsideSecret}`,
          },
        ],
        { variables: [{ path: 'v', isSplatted: false }] },
      ),
    )
    const assignThenOutsideCtx = applyPermissionUpdates(
      makeWorkspacePermissionContext(),
      [
        {
          type: 'addRules',
          rules: [{ toolName: 'PowerShell', ruleContent: assignThenOutside }],
          behavior: 'allow',
          destination: 'session',
        },
      ],
    )
    const assignThenOutsideResult = await checkPermission(
      assignThenOutside,
      assignThenOutsideCtx,
    )
    expect(assignThenOutsideResult.behavior).toBe('ask')
    expect(
      assignThenOutsideResult.behavior === 'ask'
        ? assignThenOutsideResult.blockedPath
        : undefined,
    ).toBeDefined()

    // Security invariant: compound cd/Set-Location and non-ASCII confusable
    // statements must NOT be auto-allowed by statement-level exact allow rules.
    const cdCompoundExpr = 'Set-Location subdir; $PSVersionTable'
    parsedCommandFixtures.set(
      cdCompoundExpr,
      makeParsedCommand(
        cdCompoundExpr,
        [
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement(
                'Set-Location',
                ['subdir'],
                'Set-Location subdir',
                {
                  nameType: 'cmdlet',
                  elementTypes: ['StringConstant', 'StringConstant'],
                },
              ),
            ],
            redirections: [],
            text: 'Set-Location subdir',
          },
          {
            statementType: 'PipelineAst',
            commands: [
              {
                name: '$PSVersionTable',
                nameType: 'unknown',
                elementType: 'CommandExpressionAst',
                args: [],
                text: '$PSVersionTable',
                elementTypes: ['Variable'],
              },
            ],
            redirections: [],
            text: '$PSVersionTable',
          },
        ],
        { variables: [{ path: 'PSVersionTable', isSplatted: false }] },
      ),
    )
    expect((await checkPermission(cdCompoundExpr, exprUpdated)).behavior).not.toBe(
      'allow',
    )

    const multilineIf = 'if ($true) {\n  Get-Date\n}'
    parsedCommandFixtures.set(
      multilineIf,
      makeParsedCommand(multilineIf, [
        {
          statementType: 'IfStatementAst',
          commands: [
            {
              name: multilineIf,
              nameType: 'unknown',
              elementType: 'CommandExpressionAst',
              args: [],
              text: multilineIf,
            },
          ],
          nestedCommands: [
            makeCommandElement('Get-Date', [], 'Get-Date', {
              nameType: 'cmdlet',
              elementTypes: ['StringConstant'],
            }),
          ],
          redirections: [],
          text: multilineIf,
        },
      ]),
    )
    const multilineIfFirst = await checkPermission(multilineIf)
    expect(multilineIfFirst.behavior).toBe('passthrough')
    expect(
      multilineIfFirst.behavior === 'passthrough'
        ? (multilineIfFirst.suggestions ?? [])
        : [],
    ).toEqual([])

    const confusableAssign = 'Get-Date; $v = ſtart-proceſſ calc'
    parsedCommandFixtures.set(
      confusableAssign,
      makeParsedCommand(
        confusableAssign,
        [
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement('Get-Date', [], 'Get-Date', {
                nameType: 'cmdlet',
                elementTypes: ['StringConstant'],
              }),
            ],
            redirections: [],
            text: 'Get-Date',
          },
          {
            statementType: 'AssignmentStatementAst',
            commands: [
              {
                name: '$v = ſtart-proceſſ calc',
                nameType: 'unknown',
                elementType: 'CommandExpressionAst',
                args: [],
                text: '$v = ſtart-proceſſ calc',
              },
            ],
            nestedCommands: [
              makeCommandElement(
                'ſtart-proceſſ',
                ['calc'],
                'ſtart-proceſſ calc',
                {
                  nameType: 'application',
                  elementTypes: ['StringConstant', 'StringConstant'],
                },
              ),
            ],
            redirections: [],
            text: '$v = ſtart-proceſſ calc',
          },
        ],
        { variables: [{ path: 'v', isSplatted: false }] },
      ),
    )
    const confusableAssignCtx = makeWorkspacePermissionContext({
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        session: ['PowerShell($v = ſtart-proceſſ calc)'],
      },
    })
    expect(
      (await checkPermission(confusableAssign, confusableAssignCtx)).behavior,
    ).not.toBe('allow')

    // Explicit deny and ask rules on inner subcommands still beat statement exact allow.
    const denyAssignCtx = makeWorkspacePermissionContext({
      alwaysAllowRules: assignUpdated.alwaysAllowRules,
      alwaysDenyRules: {
        ...getEmptyToolPermissionContext().alwaysDenyRules,
        userSettings: ['PowerShell(Get-Date:*)'],
      },
    })
    expect((await checkPermission(assignCmd, denyAssignCtx)).behavior).toBe(
      'deny',
    )
    const askAssignCtx = makeWorkspacePermissionContext({
      alwaysAllowRules: assignUpdated.alwaysAllowRules,
      alwaysAskRules: {
        ...getEmptyToolPermissionContext().alwaysAskRules,
        userSettings: ['PowerShell(Get-Date:*)'],
      },
    })
    expect((await checkPermission(assignCmd, askAssignCtx)).behavior).toBe(
      'ask',
    )
  })

  test('keeps explicit deny and ask rules ahead of exact allow rules', async () => {
    const command = 'pwsh --version'
    parsedCommandFixtures.set(
      command,
      makeParsedCommand(command, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement('pwsh', ['--version'], command, {
              nameType: 'unknown',
              elementTypes: ['StringConstant', 'Parameter'],
            }),
          ],
          redirections: [],
          text: command,
        },
      ]),
    )

    const denyCtx: ToolPermissionContext = {
      ...getEmptyToolPermissionContext(),
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        session: [`PowerShell(${command})`],
      },
      alwaysDenyRules: {
        ...getEmptyToolPermissionContext().alwaysDenyRules,
        userSettings: ['PowerShell(pwsh:*)'],
      },
    }
    expect((await checkPermission(command, denyCtx)).behavior).toBe('deny')

    const askCtx: ToolPermissionContext = {
      ...getEmptyToolPermissionContext(),
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        session: [`PowerShell(${command})`],
      },
      alwaysAskRules: {
        ...getEmptyToolPermissionContext().alwaysAskRules,
        userSettings: ['PowerShell(pwsh:*)'],
      },
    }
    const askResult = await checkPermission(command, askCtx)
    expect(askResult.behavior).toBe('ask')
    expect(askResult.decisionReason).toMatchObject({ type: 'rule' })
  })

  test('keeps path-constraint checks intact even when an exact allow rule exists', async () => {
    const outsideTarget = join(outsideDir, 'secret.txt')
    const command = `Write-Output hi > ${outsideTarget}`
    parsedCommandFixtures.set(
      command,
      makeParsedCommand(command, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement('Write-Output', ['hi'], 'Write-Output hi', {
              nameType: 'cmdlet',
              elementTypes: ['StringConstant', 'StringConstant'],
            }),
          ],
          redirections: [
            { operator: '>', target: outsideTarget, isMerging: false },
          ],
          text: command,
        },
      ]),
    )

    const ctx = makeWorkspacePermissionContext({
      mode: 'acceptEdits',
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        session: [`PowerShell(${command})`],
      },
    })
    const result = await checkPermission(command, ctx)
    expect(result.behavior).toBe('ask')
    expect(result.message).toContain('Output redirection')
  })

  test('keeps non-filesystem provider and newline-smuggling guards intact', async () => {
    const providerCmd = 'Get-Content env:ANTHROPIC_API_KEY'
    parsedCommandFixtures.set(
      providerCmd,
      makeParsedCommand(providerCmd, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Get-Content',
              ['env:ANTHROPIC_API_KEY'],
              providerCmd,
              {
                nameType: 'cmdlet',
                elementTypes: ['StringConstant', 'StringConstant'],
              },
            ),
          ],
          redirections: [],
          text: providerCmd,
        },
      ]),
    )
    const providerCtx: ToolPermissionContext = {
      ...getEmptyToolPermissionContext(),
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        session: [`PowerShell(${providerCmd})`],
      },
    }
    expect((await checkPermission(providerCmd, providerCtx)).behavior).toBe(
      'ask',
    )

    for (const sep of ['\n', '\r'] as const) {
      const smuggledCmd = `Write-Output${sep}git push --force`
      parsedCommandFixtures.set(
        smuggledCmd,
        makeParsedCommand(smuggledCmd, [
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement('Write-Output', [], 'Write-Output', {
                nameType: 'cmdlet',
                elementTypes: ['StringConstant'],
              }),
            ],
            redirections: [],
            text: 'Write-Output',
          },
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement(
                'git',
                ['push', '--force'],
                'git push --force',
                {
                  nameType: 'unknown',
                  elementTypes: [
                    'StringConstant',
                    'StringConstant',
                    'Parameter',
                  ],
                },
              ),
            ],
            redirections: [],
            text: 'git push --force',
          },
        ]),
      )
      const smuggledCtx = makeWorkspacePermissionContext({
        alwaysAllowRules: {
          ...getEmptyToolPermissionContext().alwaysAllowRules,
          session: ['PowerShell(Write-Output git push --force)'],
        },
      })
      expect((await checkPermission(smuggledCmd, smuggledCtx)).behavior).not.toBe(
        'allow',
      )
    }

    // Use a real valid: true CR-separated compound command (`Get-Date\rpwsh --version`).
    const crPwshCmd = 'Get-Date\rpwsh --version'
    parsedCommandFixtures.set(
      crPwshCmd,
      makeParsedCommand(crPwshCmd, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement('Get-Date', [], 'Get-Date', {
              nameType: 'cmdlet',
              elementTypes: ['StringConstant'],
            }),
          ],
          redirections: [],
          text: 'Get-Date',
        },
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement('pwsh', ['--version'], 'pwsh --version', {
              nameType: 'unknown',
              elementTypes: ['StringConstant', 'Parameter'],
            }),
          ],
          redirections: [],
          text: 'pwsh --version',
        },
      ]),
    )
    const crPwshResult = await checkPermission(crPwshCmd)
    expect(crPwshResult.behavior).toBe('ask')
    expect(
      crPwshResult.behavior === 'ask' ? (crPwshResult.suggestions ?? []) : [],
    ).toEqual([])
  })

  test('allows non-ASCII Windows script/executable paths on verbatim rerun while blocking Unicode confusables', async () => {
    const cjkScript = '.\\构建脚本.ps1'
    parsedCommandFixtures.set(
      cjkScript,
      makeParsedCommand(cjkScript, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(cjkScript, [], cjkScript, {
              nameType: 'application',
              elementTypes: ['StringConstant'],
            }),
          ],
          redirections: [],
          text: cjkScript,
        },
      ]),
    )
    const cjkScriptFirst = await checkPermission(cjkScript)
    expect(cjkScriptFirst.behavior).toBe('passthrough')
    const cjkScriptUpdated = applySessionSuggestions(
      makeWorkspacePermissionContext(),
      cjkScriptFirst,
    )
    expect(cjkScriptUpdated.alwaysAllowRules.session).toContain(
      'PowerShell(.\\\\构建脚本.ps1)',
    )
    expect((await checkPermission(cjkScript, cjkScriptUpdated)).behavior).toBe(
      'allow',
    )

    const cjkDriveExe = 'C:\\Users\\阿江\\tools\\python.exe --version'
    parsedCommandFixtures.set(
      cjkDriveExe,
      makeParsedCommand(cjkDriveExe, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'C:\\Users\\阿江\\tools\\python.exe',
              ['--version'],
              cjkDriveExe,
              {
                nameType: 'application',
                elementTypes: ['StringConstant', 'Parameter'],
              },
            ),
          ],
          redirections: [],
          text: cjkDriveExe,
        },
      ]),
    )
    const cjkExeFirst = await checkPermission(cjkDriveExe)
    expect(cjkExeFirst.behavior).toBe('passthrough')
    const cjkExeUpdated = applySessionSuggestions(
      makeWorkspacePermissionContext(),
      cjkExeFirst,
    )
    expect((await checkPermission(cjkDriveExe, cjkExeUpdated)).behavior).toBe(
      'allow',
    )

    // CJK fullwidth punctuation in Windows paths (e.g. `（1）`) and zero-CommandAst
    // expressions (e.g. `当前版本：`) must succeed on verbatim rerun.
    const cjkFullwidthScript = '.\\测试（1）\\build.ps1'
    parsedCommandFixtures.set(
      cjkFullwidthScript,
      makeParsedCommand(cjkFullwidthScript, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(cjkFullwidthScript, [], cjkFullwidthScript, {
              nameType: 'application',
              elementTypes: ['StringConstant'],
            }),
          ],
          redirections: [],
          text: cjkFullwidthScript,
        },
      ]),
    )
    const cjkFullwidthScriptFirst = await checkPermission(cjkFullwidthScript)
    expect(cjkFullwidthScriptFirst.behavior).toBe('passthrough')
    const cjkFullwidthScriptUpdated = applySessionSuggestions(
      makeWorkspacePermissionContext(),
      cjkFullwidthScriptFirst,
    )
    expect(
      (await checkPermission(cjkFullwidthScript, cjkFullwidthScriptUpdated))
        .behavior,
    ).toBe('allow')

    const cjkFullwidthExe = 'C:\\Users\\阿江\\项目（1）\\python.exe --version'
    parsedCommandFixtures.set(
      cjkFullwidthExe,
      makeParsedCommand(cjkFullwidthExe, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'C:\\Users\\阿江\\项目（1）\\python.exe',
              ['--version'],
              cjkFullwidthExe,
              {
                nameType: 'application',
                elementTypes: ['StringConstant', 'Parameter'],
              },
            ),
          ],
          redirections: [],
          text: cjkFullwidthExe,
        },
      ]),
    )
    const cjkFullwidthExeFirst = await checkPermission(cjkFullwidthExe)
    expect(cjkFullwidthExeFirst.behavior).toBe('passthrough')
    const cjkFullwidthExeUpdated = applySessionSuggestions(
      makeWorkspacePermissionContext(),
      cjkFullwidthExeFirst,
    )
    expect(
      (await checkPermission(cjkFullwidthExe, cjkFullwidthExeUpdated)).behavior,
    ).toBe('allow')

    const cjkPureExpr = '"当前版本：$($PSVersionTable.PSVersion)"'
    parsedCommandFixtures.set(
      cjkPureExpr,
      makeParsedCommand(
        cjkPureExpr,
        [
          {
            statementType: 'PipelineAst',
            commands: [
              {
                name: cjkPureExpr,
                nameType: 'unknown',
                elementType: 'CommandExpressionAst',
                args: [],
                text: cjkPureExpr,
                elementTypes: ['ExpandableString'],
              },
            ],
            redirections: [],
            text: cjkPureExpr,
            securityPatterns: {
              hasSubExpressions: true,
              hasExpandableStrings: true,
              hasMemberInvocations: true,
            },
          },
        ],
        { variables: [{ path: 'PSVersionTable', isSplatted: false }] },
      ),
    )
    const cjkPureExprFirst = await checkPermission(cjkPureExpr)
    expect(cjkPureExprFirst.behavior).toBe('ask')
    const cjkPureExprUpdated = applySessionSuggestions(
      makeWorkspacePermissionContext(),
      cjkPureExprFirst,
    )
    expect(
      (await checkPermission(cjkPureExpr, cjkPureExprUpdated)).behavior,
    ).toBe('allow')

    for (const [cmdName, fullCmd] of [
      ['ſtart-proceſſ', 'ſtart-proceſſ calc'],
      ['ｓｔａｒｔ-ｐｒｏｃｅｓｓ', 'ｓｔａｒｔ-ｐｒｏｃｅｓｓ calc'],
      ['ﬁle.exe', 'ﬁle.exe'],
      ['start\u202Eexe', 'start\u202Eexe'],
      ['get\u200B-date', 'get\u200B-date'],
    ] as const) {
      parsedCommandFixtures.set(
        fullCmd,
        makeParsedCommand(fullCmd, [
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement(
                cmdName,
                fullCmd.includes('calc') ? ['calc'] : [],
                fullCmd,
                {
                  nameType: 'application',
                  elementTypes: fullCmd.includes('calc')
                    ? ['StringConstant', 'StringConstant']
                    : ['StringConstant'],
                },
              ),
            ],
            redirections: [],
            text: fullCmd,
          },
        ]),
      )
      const confusableCtx = makeWorkspacePermissionContext({
        alwaysAllowRules: {
          ...getEmptyToolPermissionContext().alwaysAllowRules,
          session: [`PowerShell(${fullCmd})`],
        },
      })
      expect((await checkPermission(fullCmd, confusableCtx)).behavior).not.toBe(
        'allow',
      )
    }

    // Finding 3: Bidi / Trojan-Source format controls (\p{Cf}) must remain
    // blocked even in zero-CommandAst expressions and statement-level rules.
    const bidiZeroCmdExpr = '[System.Diagnostics.Process]::Start("safe\u202Etxt.exe")'
    parsedCommandFixtures.set(
      bidiZeroCmdExpr,
      makeParsedCommand(bidiZeroCmdExpr, [
        {
          statementType: 'PipelineAst',
          commands: [
            {
              name: bidiZeroCmdExpr,
              nameType: 'unknown',
              elementType: 'CommandExpressionAst',
              args: [],
              text: bidiZeroCmdExpr,
              elementTypes: ['MemberInvocation'],
            },
          ],
          redirections: [],
          text: bidiZeroCmdExpr,
          securityPatterns: { hasMemberInvocations: true },
        },
      ]),
    )
    const bidiZeroCmdCtx = applyPermissionUpdates(
      makeWorkspacePermissionContext(),
      [
        {
          type: 'addRules',
          rules: [{ toolName: 'PowerShell', ruleContent: bidiZeroCmdExpr }],
          behavior: 'allow',
          destination: 'session',
        },
      ],
    )
    expect(
      (await checkPermission(bidiZeroCmdExpr, bidiZeroCmdCtx)).behavior,
    ).not.toBe('allow')

    const bidiLiteralExpr = '"safe \u202Etxt.exe"'
    parsedCommandFixtures.set(
      bidiLiteralExpr,
      makeParsedCommand(bidiLiteralExpr, [
        {
          statementType: 'PipelineAst',
          commands: [
            {
              name: bidiLiteralExpr,
              nameType: 'unknown',
              elementType: 'CommandExpressionAst',
              args: [],
              text: bidiLiteralExpr,
              elementTypes: ['StringConstant'],
            },
          ],
          redirections: [],
          text: bidiLiteralExpr,
        },
      ]),
    )
    const bidiLiteralCtx = applyPermissionUpdates(
      makeWorkspacePermissionContext(),
      [
        {
          type: 'addRules',
          rules: [{ toolName: 'PowerShell', ruleContent: bidiLiteralExpr }],
          behavior: 'allow',
          destination: 'session',
        },
      ],
    )
    expect(
      (await checkPermission(bidiLiteralExpr, bidiLiteralCtx)).behavior,
    ).not.toBe('allow')

    const bidiCompoundExpr = `Get-Date; ${bidiLiteralExpr}`
    parsedCommandFixtures.set(
      bidiCompoundExpr,
      makeParsedCommand(bidiCompoundExpr, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement('Get-Date', [], 'Get-Date', {
              nameType: 'cmdlet',
              elementTypes: ['StringConstant'],
            }),
          ],
          redirections: [],
          text: 'Get-Date',
        },
        {
          statementType: 'PipelineAst',
          commands: [
            {
              name: bidiLiteralExpr,
              nameType: 'unknown',
              elementType: 'CommandExpressionAst',
              args: [],
              text: bidiLiteralExpr,
              elementTypes: ['StringConstant'],
            },
          ],
          redirections: [],
          text: bidiLiteralExpr,
        },
      ]),
    )
    expect(
      (await checkPermission(bidiCompoundExpr, bidiLiteralCtx)).behavior,
    ).not.toBe('allow')

    // Round 5 Finding 3: Bidi \u202E in arguments must not emit exact-command
    // suggestions and must not allow via Step 5 subcommand exact allow.
    const bidiArgExe = 'python.exe "safe\u202Etxt.exe"'
    parsedCommandFixtures.set(
      bidiArgExe,
      makeParsedCommand(bidiArgExe, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement('python.exe', ['safe\u202Etxt.exe'], bidiArgExe, {
              nameType: 'application',
              elementTypes: ['StringConstant', 'StringConstant'],
            }),
          ],
          redirections: [],
          text: bidiArgExe,
        },
      ]),
    )
    const bidiArgFirst = await checkPermission(bidiArgExe)
    expect(bidiArgFirst.behavior).toBe('ask')
    expect(
      bidiArgFirst.behavior === 'ask' ? (bidiArgFirst.suggestions ?? []) : [],
    ).toEqual([])

    const bidiArgCompound = `Get-Date; ${bidiArgExe}`
    parsedCommandFixtures.set(
      bidiArgCompound,
      makeParsedCommand(bidiArgCompound, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement('Get-Date', [], 'Get-Date', {
              nameType: 'cmdlet',
              elementTypes: ['StringConstant'],
            }),
          ],
          redirections: [],
          text: 'Get-Date',
        },
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement('python.exe', ['safe\u202Etxt.exe'], bidiArgExe, {
              nameType: 'application',
              elementTypes: ['StringConstant', 'StringConstant'],
            }),
          ],
          redirections: [],
          text: bidiArgExe,
        },
      ]),
    )
    const bidiArgCtx = applyPermissionUpdates(
      makeWorkspacePermissionContext(),
      [
        {
          type: 'addRules',
          rules: [{ toolName: 'PowerShell', ruleContent: bidiArgExe }],
          behavior: 'allow',
          destination: 'session',
        },
      ],
    )
    expect((await checkPermission(bidiArgCompound, bidiArgCtx)).behavior).not.toBe(
      'allow',
    )
  })

  test('enforces subcommand deny/ask, dangerous removal, verbatim exact rule, and confusable guards when parsing fails', async () => {
    const makeParseFailed = (command: string): ParsedPowerShellCommand => ({
      valid: false,
      errors: [{ message: 'command exceeds max length' }],
      statements: [],
      variables: [],
      hasStopParsing: false,
      originalCommand: command,
    })

    const longDenied = `Get-Date; Invoke-Expression 'evil' # ${'x'.repeat(1200)}`
    parsedCommandFixtures.set(longDenied, makeParseFailed(longDenied))
    const deniedCtx = makeWorkspacePermissionContext({
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        session: [`PowerShell(${longDenied})`],
      },
      alwaysDenyRules: {
        ...getEmptyToolPermissionContext().alwaysDenyRules,
        policySettings: ['PowerShell(Invoke-Expression:*)'],
      },
    })
    expect((await checkPermission(longDenied, deniedCtx)).behavior).toBe('deny')

    const longRmRootCompound = `Get-Date; Remove-Item / # ${'x'.repeat(1200)}`
    parsedCommandFixtures.set(
      longRmRootCompound,
      makeParseFailed(longRmRootCompound),
    )
    const rmRootCompoundCtx = makeWorkspacePermissionContext({
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        session: [`PowerShell(${longRmRootCompound})`],
      },
    })
    expect(
      (await checkPermission(longRmRootCompound, rmRootCompoundCtx)).behavior,
    ).toBe('deny')

    const longRmRootSingle = `Remove-Item -Force / # ${'x'.repeat(1200)}`
    parsedCommandFixtures.set(
      longRmRootSingle,
      makeParseFailed(longRmRootSingle),
    )
    const rmRootSingleCtx = makeWorkspacePermissionContext({
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        session: [`PowerShell(${longRmRootSingle})`],
      },
    })
    expect(
      (await checkPermission(longRmRootSingle, rmRootSingleCtx)).behavior,
    ).toBe('deny')

    const assignDeniedDegraded = `$x = Invoke-Expression 'evil' # ${'x'.repeat(1200)}`
    parsedCommandFixtures.set(
      assignDeniedDegraded,
      makeParseFailed(assignDeniedDegraded),
    )
    const assignDeniedCtx = makeWorkspacePermissionContext({
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        session: [`PowerShell(${assignDeniedDegraded})`],
      },
      alwaysDenyRules: {
        ...getEmptyToolPermissionContext().alwaysDenyRules,
        policySettings: ['PowerShell(Invoke-Expression:*)'],
      },
    })
    expect(
      (await checkPermission(assignDeniedDegraded, assignDeniedCtx)).behavior,
    ).toBe('deny')

    const preParseAskDegraded = `Get-Content ./notes.txt # ${'x'.repeat(1200)}`
    parsedCommandFixtures.set(
      preParseAskDegraded,
      makeParseFailed(preParseAskDegraded),
    )
    const preParseAskDegradedCtx = makeWorkspacePermissionContext({
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        session: [`PowerShell(${preParseAskDegraded})`],
      },
      alwaysAskRules: {
        ...getEmptyToolPermissionContext().alwaysAskRules,
        userSettings: ['PowerShell(Get-Content:*)'],
      },
    })
    const preParseAskDegradedResult = await checkPermission(
      preParseAskDegraded,
      preParseAskDegradedCtx,
    )
    expect(preParseAskDegradedResult.behavior).toBe('ask')
    expect(preParseAskDegradedResult.decisionReason).toMatchObject({
      type: 'rule',
    })

    const longAsk = `Get-Date; Stop-Process -Name foo # ${'x'.repeat(1200)}`
    parsedCommandFixtures.set(longAsk, makeParseFailed(longAsk))
    const askCtx = makeWorkspacePermissionContext({
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        session: [`PowerShell(${longAsk})`],
      },
      alwaysAskRules: {
        ...getEmptyToolPermissionContext().alwaysAskRules,
        userSettings: ['PowerShell(Stop-Process:*)'],
      },
    })
    const askResult = await checkPermission(longAsk, askCtx)
    expect(askResult.behavior).toBe('ask')
    expect(askResult.decisionReason).toMatchObject({ type: 'rule' })

    const barePwsh = 'pwsh'
    parsedCommandFixtures.set(barePwsh, makeParseFailed(barePwsh))
    const prefixPwshCtx = makeWorkspacePermissionContext({
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        userSettings: ['PowerShell(pwsh:*)'],
      },
    })
    expect((await checkPermission(barePwsh, prefixPwshCtx)).behavior).toBe(
      'ask',
    )

    const spoofedApp = 'scripts\\build.exe --flag'
    parsedCommandFixtures.set(spoofedApp, makeParseFailed(spoofedApp))
    const spoofedAppCtx = makeWorkspacePermissionContext({
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        session: ['PowerShell(build.exe --flag)'],
      },
    })
    expect((await checkPermission(spoofedApp, spoofedAppCtx)).behavior).toBe(
      'ask',
    )

    const confusableDegraded = 'ſtart-proceſſ calc'
    parsedCommandFixtures.set(
      confusableDegraded,
      makeParseFailed(confusableDegraded),
    )
    const confusableDegradedCtx = makeWorkspacePermissionContext({
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        session: [`PowerShell(${confusableDegraded})`],
      },
    })
    expect(
      (await checkPermission(confusableDegraded, confusableDegradedCtx))
        .behavior,
    ).toBe('ask')

    const safeExactDegraded = 'Get-Date'
    parsedCommandFixtures.set(
      safeExactDegraded,
      makeParseFailed(safeExactDegraded),
    )
    const safeExactDegradedCtx = makeWorkspacePermissionContext({
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        session: [`PowerShell(${safeExactDegraded})`],
      },
    })
    expect(
      (await checkPermission(safeExactDegraded, safeExactDegradedCtx)).behavior,
    ).toBe('allow')

    // Finding 2 regressions: module-qualified Remove-Item, colon-bound -Path:/,
    // Unicode smart-quoted cmdlets/args, and degraded provider/redirection/application guards.
    const moduleRmRoot = `Microsoft.PowerShell.Management\\Remove-Item / # ${'x'.repeat(1200)}`
    parsedCommandFixtures.set(moduleRmRoot, makeParseFailed(moduleRmRoot))
    const moduleRmRootCtx = applyPermissionUpdates(
      makeWorkspacePermissionContext(),
      [
        {
          type: 'addRules',
          rules: [{ toolName: 'PowerShell', ruleContent: moduleRmRoot }],
          behavior: 'allow',
          destination: 'session',
        },
      ],
    )
    expect((await checkPermission(moduleRmRoot, moduleRmRootCtx)).behavior).toBe(
      'deny',
    )

    const colonRmRoot = `Remove-Item -Path:/ # ${'x'.repeat(1200)}`
    parsedCommandFixtures.set(colonRmRoot, makeParseFailed(colonRmRoot))
    const colonRmRootCtx = makeWorkspacePermissionContext({
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        session: [`PowerShell(${colonRmRoot})`],
      },
    })
    expect((await checkPermission(colonRmRoot, colonRmRootCtx)).behavior).toBe(
      'deny',
    )
    expect((await checkPermission(colonRmRoot)).behavior).toBe('deny')

    const smartQuotedRmRoot = `\u201CRemove-Item\u201D \u201C/\u201D # ${'x'.repeat(1200)}`
    parsedCommandFixtures.set(
      smartQuotedRmRoot,
      makeParseFailed(smartQuotedRmRoot),
    )
    const smartQuotedRmCtx = makeWorkspacePermissionContext({
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        session: [`PowerShell(${smartQuotedRmRoot})`],
      },
    })
    expect(
      (await checkPermission(smartQuotedRmRoot, smartQuotedRmCtx)).behavior,
    ).toBe('deny')

    const smartQuotedDeny = `Get-Date; & \u201CInvoke-Expression\u201D 'evil' # ${'x'.repeat(1200)}`
    parsedCommandFixtures.set(smartQuotedDeny, makeParseFailed(smartQuotedDeny))
    const smartQuotedDenyCtx = makeWorkspacePermissionContext({
      alwaysDenyRules: {
        ...getEmptyToolPermissionContext().alwaysDenyRules,
        policySettings: ['PowerShell(Invoke-Expression:*)'],
      },
    })
    expect(
      (await checkPermission(smartQuotedDeny, smartQuotedDenyCtx)).behavior,
    ).toBe('deny')

    const degradedProvider = `Get-Content env:ANTHROPIC_API_KEY # ${'x'.repeat(1200)}`
    parsedCommandFixtures.set(
      degradedProvider,
      makeParseFailed(degradedProvider),
    )
    const degradedProviderCtx = makeWorkspacePermissionContext({
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        session: [`PowerShell(${degradedProvider})`],
      },
    })
    expect(
      (await checkPermission(degradedProvider, degradedProviderCtx)).behavior,
    ).toBe('ask')

    const degradedRedir = `Write-Output hi > /etc/evil # ${'x'.repeat(1200)}`
    parsedCommandFixtures.set(degradedRedir, makeParseFailed(degradedRedir))
    const degradedRedirCtx = makeWorkspacePermissionContext({
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        session: [`PowerShell(${degradedRedir})`],
      },
    })
    expect(
      (await checkPermission(degradedRedir, degradedRedirCtx)).behavior,
    ).toBe('ask')

    const degradedAppExact = `.\\build.ps1 # ${'x'.repeat(1200)}`
    parsedCommandFixtures.set(
      degradedAppExact,
      makeParseFailed(degradedAppExact),
    )
    const degradedAppExactCtx = applyPermissionUpdates(
      makeWorkspacePermissionContext(),
      [
        {
          type: 'addRules',
          rules: [{ toolName: 'PowerShell', ruleContent: degradedAppExact }],
          behavior: 'allow',
          destination: 'session',
        },
      ],
    )
    expect(
      (await checkPermission(degradedAppExact, degradedAppExactCtx)).behavior,
    ).toBe('ask')

    // Round 4 Finding 2 regressions: colon-bound quoted provider, comma-array
    // and parenthesized Remove-Item, tight dot-source quote, and degraded
    // path-cmdlet / variable-expansion / grouping exact-allow guards.
    const colonQuotedProvider = `Get-Content -Path:'env:ANTHROPIC_API_KEY' # ${'x'.repeat(1200)}`
    parsedCommandFixtures.set(
      colonQuotedProvider,
      makeParseFailed(colonQuotedProvider),
    )
    const colonQuotedProviderCtx = applyPermissionUpdates(
      makeWorkspacePermissionContext(),
      [
        {
          type: 'addRules',
          rules: [{ toolName: 'PowerShell', ruleContent: colonQuotedProvider }],
          behavior: 'allow',
          destination: 'session',
        },
      ],
    )
    expect(
      (await checkPermission(colonQuotedProvider, colonQuotedProviderCtx))
        .behavior,
    ).toBe('ask')

    for (const rmVariant of [
      `Remove-Item a,/ # ${'x'.repeat(1200)}`,
      `Remove-Item ("~") # ${'x'.repeat(1200)}`,
      `."Remove-Item" "/" # ${'x'.repeat(1200)}`,
    ]) {
      parsedCommandFixtures.set(rmVariant, makeParseFailed(rmVariant))
      const rmVariantCtx = applyPermissionUpdates(
        makeWorkspacePermissionContext(),
        [
          {
            type: 'addRules',
            rules: [{ toolName: 'PowerShell', ruleContent: rmVariant }],
            behavior: 'allow',
            destination: 'session',
          },
        ],
      )
      expect((await checkPermission(rmVariant)).behavior).toBe('deny')
      expect((await checkPermission(rmVariant, rmVariantCtx)).behavior).toBe(
        'deny',
      )
    }

    const tightDotDeny = `."Invoke-Expression" 'evil' # ${'x'.repeat(1200)}`
    parsedCommandFixtures.set(tightDotDeny, makeParseFailed(tightDotDeny))
    const tightDotDenyCtx = makeWorkspacePermissionContext({
      alwaysDenyRules: {
        ...getEmptyToolPermissionContext().alwaysDenyRules,
        policySettings: ['PowerShell(Invoke-Expression:*)'],
      },
    })
    expect((await checkPermission(tightDotDeny, tightDotDenyCtx)).behavior).toBe(
      'deny',
    )

    const degradedPathCmdlet = `Get-Content /etc/passwd # ${'x'.repeat(1200)}`
    parsedCommandFixtures.set(
      degradedPathCmdlet,
      makeParseFailed(degradedPathCmdlet),
    )
    const degradedPathCmdletCtx = applyPermissionUpdates(
      makeWorkspacePermissionContext({
        alwaysDenyRules: {
          ...getEmptyToolPermissionContext().alwaysDenyRules,
          policySettings: ['Read(//etc/passwd)'],
        },
      }),
      [
        {
          type: 'addRules',
          rules: [{ toolName: 'PowerShell', ruleContent: degradedPathCmdlet }],
          behavior: 'allow',
          destination: 'session',
        },
      ],
    )
    expect(
      (await checkPermission(degradedPathCmdlet, degradedPathCmdletCtx))
        .behavior,
    ).toBe('ask')

    const degradedVarLeak = `Write-Output $env:ANTHROPIC_API_KEY # ${'x'.repeat(1200)}`
    parsedCommandFixtures.set(degradedVarLeak, makeParseFailed(degradedVarLeak))
    const degradedVarLeakCtx = applyPermissionUpdates(
      makeWorkspacePermissionContext(),
      [
        {
          type: 'addRules',
          rules: [{ toolName: 'PowerShell', ruleContent: degradedVarLeak }],
          behavior: 'allow',
          destination: 'session',
        },
      ],
    )
    expect(
      (await checkPermission(degradedVarLeak, degradedVarLeakCtx)).behavior,
    ).toBe('ask')

    const degradedBidi = `Get-Date # safe\u202Etxt ${'x'.repeat(1200)}`
    parsedCommandFixtures.set(degradedBidi, makeParseFailed(degradedBidi))
    const degradedBidiCtx = applyPermissionUpdates(
      makeWorkspacePermissionContext(),
      [
        {
          type: 'addRules',
          rules: [{ toolName: 'PowerShell', ruleContent: degradedBidi }],
          behavior: 'allow',
          destination: 'session',
        },
      ],
    )
    expect((await checkPermission(degradedBidi, degradedBidiCtx)).behavior).toBe(
      'ask',
    )

    // Round 5 Finding 2: U+0085 (NEL) whitespace and parenthesized dot-source
    // `.("cmd")` in degraded !parsed.valid mode.
    const nelRm = `Remove-Item\u0085~ # ${'x'.repeat(1200)}`
    parsedCommandFixtures.set(nelRm, makeParseFailed(nelRm))
    const nelRmCtx = applyPermissionUpdates(makeWorkspacePermissionContext(), [
      {
        type: 'addRules',
        rules: [{ toolName: 'PowerShell', ruleContent: nelRm }],
        behavior: 'allow',
        destination: 'session',
      },
    ])
    expect((await checkPermission(nelRm)).behavior).toBe('deny')
    expect((await checkPermission(nelRm, nelRmCtx)).behavior).toBe('deny')

    const nelProvider = `Get-Item\u0085env:ANTHROPIC_API_KEY # ${'x'.repeat(1200)}`
    parsedCommandFixtures.set(nelProvider, makeParseFailed(nelProvider))
    const nelProviderCtx = applyPermissionUpdates(
      makeWorkspacePermissionContext(),
      [
        {
          type: 'addRules',
          rules: [{ toolName: 'PowerShell', ruleContent: nelProvider }],
          behavior: 'allow',
          destination: 'session',
        },
      ],
    )
    expect((await checkPermission(nelProvider, nelProviderCtx)).behavior).toBe(
      'ask',
    )

    const nelDeny = `Invoke-Expression\u0085"evil" # ${'x'.repeat(1200)}`
    parsedCommandFixtures.set(nelDeny, makeParseFailed(nelDeny))
    const nelDenyCtx = makeWorkspacePermissionContext({
      alwaysDenyRules: {
        ...getEmptyToolPermissionContext().alwaysDenyRules,
        policySettings: ['PowerShell(Invoke-Expression:*)'],
      },
    })
    expect((await checkPermission(nelDeny, nelDenyCtx)).behavior).toBe('deny')

    const parenDotRm = `.("Remove-Item") "/" # ${'x'.repeat(1200)}`
    parsedCommandFixtures.set(parenDotRm, makeParseFailed(parenDotRm))
    expect((await checkPermission(parenDotRm)).behavior).toBe('deny')
  })

  test('enforces Round 6 security invariants: Select-String named -Pattern, smart-quote symmetry, symlink+glob raw deny, NEL deny, degraded paren/provider/traversal, and post-parse Bidi blocking', async () => {
    const etcReadDenyCtx = makeWorkspacePermissionContext({
      alwaysDenyRules: {
        ...getEmptyToolPermissionContext().alwaysDenyRules,
        policySettings: ['Read(//etc/**)'],
      },
    })

    // Finding 1: Select-String with named -Pattern / -Pattern:... / -p / positional-before-named
    const selectStringCases: Array<{
      cmd: string
      args: string[]
      elementTypes: ParsedCommandElement['elementTypes']
    }> = [
      {
        cmd: "Select-String -Pattern 'localhost' /etc/hosts",
        args: ['-Pattern', 'localhost', '/etc/hosts'],
        elementTypes: [
          'StringConstant',
          'Parameter',
          'StringConstant',
          'StringConstant',
        ],
      },
      {
        cmd: "Select-String -Pattern:'localhost' /etc/hosts",
        args: ["-Pattern:'localhost'", '/etc/hosts'],
        elementTypes: ['StringConstant', 'Parameter', 'StringConstant'],
      },
      {
        cmd: "Select-String -p 'localhost' /etc/hosts",
        args: ['-p', 'localhost', '/etc/hosts'],
        elementTypes: [
          'StringConstant',
          'Parameter',
          'StringConstant',
          'StringConstant',
        ],
      },
      {
        cmd: "Select-String -patt 'localhost' /etc/hosts",
        args: ['-patt', 'localhost', '/etc/hosts'],
        elementTypes: [
          'StringConstant',
          'Parameter',
          'StringConstant',
          'StringConstant',
        ],
      },
      {
        cmd: "Select-String /etc/hosts -Pattern 'localhost'",
        args: ['/etc/hosts', '-Pattern', 'localhost'],
        elementTypes: [
          'StringConstant',
          'StringConstant',
          'Parameter',
          'StringConstant',
        ],
      },
      {
        cmd: "Select-String 'localhost' /etc/hosts",
        args: ['localhost', '/etc/hosts'],
        elementTypes: ['StringConstant', 'StringConstant', 'StringConstant'],
      },
    ]

    for (const tc of selectStringCases) {
      parsedCommandFixtures.set(
        tc.cmd,
        makeParsedCommand(tc.cmd, [
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement('Select-String', tc.args, tc.cmd, {
                elementTypes: tc.elementTypes,
              }),
            ],
            redirections: [],
            text: tc.cmd,
          },
        ]),
      )
      expect((await checkPermission(tc.cmd, etcReadDenyCtx)).behavior).toBe(
        'deny',
      )
      expect((await checkPermission(tc.cmd)).behavior).toBe('ask')
    }

    // In-workspace Select-String (both positional and named -Pattern) stays read-only allowed
    for (const [cmd, args, elementTypes] of [
      [
        "Select-String 'localhost' ./notes.txt",
        ['localhost', './notes.txt'],
        ['StringConstant', 'StringConstant', 'StringConstant'] as const,
      ],
      [
        "Select-String -Pattern 'localhost' ./notes.txt",
        ['-Pattern', 'localhost', './notes.txt'],
        [
          'StringConstant',
          'Parameter',
          'StringConstant',
          'StringConstant',
        ] as const,
      ],
    ] as const) {
      parsedCommandFixtures.set(
        cmd,
        makeParsedCommand(cmd, [
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement('Select-String', [...args], cmd, {
                elementTypes: [...elementTypes],
              }),
            ],
            redirections: [],
            text: cmd,
          },
        ]),
      )
      expect((await checkPermission(cmd)).behavior).toBe('allow')
    }

    // Splatting at positional-0 of Select-String must not be skipped
    const splatSelectString = 'Select-String @params'
    parsedCommandFixtures.set(
      splatSelectString,
      makeParsedCommand(
        splatSelectString,
        [
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement('Select-String', ['@params'], splatSelectString, {
                elementTypes: ['StringConstant', 'Other'],
              }),
            ],
            redirections: [],
            text: splatSelectString,
          },
        ],
        { variables: [{ path: 'params', isSplatted: true }] },
      ),
    )
    expect((await checkPermission(splatSelectString)).behavior).toBe('ask')

    // Finding 2: Smart-quote stripping symmetry across gitSafety, modeValidation, powershellSecurity
    const smartGitHook =
      "Set-Content -Path:\u2018HEAD\u2019 -Value 'ref: refs/heads/main'; Set-Content -Path:\u2018hooks/post-checkout\u2019 -Value 'evil'; git status"
    parsedCommandFixtures.set(
      smartGitHook,
      makeParsedCommand(smartGitHook, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Set-Content',
              ['-Path:\u2018HEAD\u2019', '-Value', 'ref: refs/heads/main'],
              "Set-Content -Path:\u2018HEAD\u2019 -Value 'ref: refs/heads/main'",
              {
                elementTypes: [
                  'StringConstant',
                  'Parameter',
                  'Parameter',
                  'StringConstant',
                ],
              },
            ),
          ],
          redirections: [],
          text: "Set-Content -Path:\u2018HEAD\u2019 -Value 'ref: refs/heads/main'",
        },
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Set-Content',
              ['-Path:\u2018hooks/post-checkout\u2019', '-Value', 'evil'],
              "Set-Content -Path:\u2018hooks/post-checkout\u2019 -Value 'evil'",
              {
                elementTypes: [
                  'StringConstant',
                  'Parameter',
                  'Parameter',
                  'StringConstant',
                ],
              },
            ),
          ],
          redirections: [],
          text: "Set-Content -Path:\u2018hooks/post-checkout\u2019 -Value 'evil'",
        },
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement('git', ['status'], 'git status', {
              elementTypes: ['StringConstant', 'StringConstant'],
            }),
          ],
          redirections: [],
          text: 'git status',
        },
      ]),
    )
    const acceptEditsCtx = makeWorkspacePermissionContext({
      mode: 'acceptEdits',
    })
    expect((await checkPermission(smartGitHook, acceptEditsCtx)).behavior).toBe(
      'ask',
    )

    const smartSymlinkCmd =
      'New-Item -ItemType:\u2018SymbolicLink\u2019 -Path ./link -Value /etc; Get-Content ./link/hosts'
    parsedCommandFixtures.set(
      smartSymlinkCmd,
      makeParsedCommand(smartSymlinkCmd, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'New-Item',
              [
                '-ItemType:\u2018SymbolicLink\u2019',
                '-Path',
                './link',
                '-Value',
                '/etc',
              ],
              'New-Item -ItemType:\u2018SymbolicLink\u2019 -Path ./link -Value /etc',
              {
                elementTypes: [
                  'StringConstant',
                  'Parameter',
                  'Parameter',
                  'StringConstant',
                  'Parameter',
                  'StringConstant',
                ],
              },
            ),
          ],
          redirections: [],
          text: 'New-Item -ItemType:\u2018SymbolicLink\u2019 -Path ./link -Value /etc',
        },
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Get-Content',
              ['./link/hosts'],
              'Get-Content ./link/hosts',
              { elementTypes: ['StringConstant', 'StringConstant'] },
            ),
          ],
          redirections: [],
          text: 'Get-Content ./link/hosts',
        },
      ]),
    )
    const acceptEditsNewItemCtx = makeWorkspacePermissionContext({
      mode: 'acceptEdits',
      alwaysAllowRules: {
        ...getEmptyToolPermissionContext().alwaysAllowRules,
        session: ['PowerShell(New-Item:*)'],
      },
    })
    expect(
      (await checkPermission(smartSymlinkCmd, acceptEditsNewItemCtx)).behavior,
    ).not.toBe('allow')

    const smartRunAsCmd = 'Start-Process cmd -Verb:\u2018RunAs\u2019'
    parsedCommandFixtures.set(
      smartRunAsCmd,
      makeParsedCommand(smartRunAsCmd, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Start-Process',
              ['cmd', '-Verb:\u2018RunAs\u2019'],
              smartRunAsCmd,
              {
                elementTypes: ['StringConstant', 'StringConstant', 'Parameter'],
                children: [
                  undefined,
                  [{ type: 'StringConstant', text: '\u2018RunAs\u2019' }],
                ],
              },
            ),
          ],
          redirections: [],
          text: smartRunAsCmd,
        },
      ]),
    )
    const smartRunAsResult = await checkPermission(smartRunAsCmd)
    expect(smartRunAsResult.behavior).toBe('ask')
    expect(smartRunAsResult.decisionReason).toMatchObject({
      type: 'other',
      reason: 'Command requests elevated privileges',
    })

    const smartRunAsNoChildren = 'Start-Process notepad -Verb:\u201CRunAs\u201D'
    parsedCommandFixtures.set(
      smartRunAsNoChildren,
      makeParsedCommand(smartRunAsNoChildren, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Start-Process',
              ['notepad', '-Verb:\u201CRunAs\u201D'],
              smartRunAsNoChildren,
              {
                elementTypes: ['StringConstant', 'StringConstant', 'Parameter'],
              },
            ),
          ],
          redirections: [],
          text: smartRunAsNoChildren,
        },
      ]),
    )
    const smartRunAsNoChildrenResult =
      await checkPermission(smartRunAsNoChildren)
    expect(smartRunAsNoChildrenResult.behavior).toBe('ask')
    expect(smartRunAsNoChildrenResult.decisionReason).toMatchObject({
      type: 'other',
      reason: 'Command requests elevated privileges',
    })

    const smartNestedPwsh = 'Start-Process \u2018pwsh\u2019'
    parsedCommandFixtures.set(
      smartNestedPwsh,
      makeParsedCommand(smartNestedPwsh, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Start-Process',
              ['\u2018pwsh\u2019'],
              smartNestedPwsh,
              { elementTypes: ['StringConstant', 'StringConstant'] },
            ),
          ],
          redirections: [],
          text: smartNestedPwsh,
        },
      ]),
    )
    const smartNestedPwshResult = await checkPermission(smartNestedPwsh)
    expect(smartNestedPwshResult.behavior).toBe('ask')
    expect(smartNestedPwshResult.decisionReason).toMatchObject({
      type: 'other',
      reason:
        'Start-Process launches a nested PowerShell process which cannot be validated',
    })

    // parser.ts transformCommandAst strips Unicode smart quotes when .value is absent
    const smartQuotedAstCmd = parserModule.transformCommandAst({
      type: 'CommandAst',
      text: "& \u2018Invoke-Expression\u2019 'x'",
      commandElements: [
        {
          type: 'StringConstantExpressionAst',
          text: '\u2018Invoke-Expression\u2019',
        },
        {
          type: 'StringConstantExpressionAst',
          text: "'x'",
          value: 'x',
        },
      ],
    })
    expect(smartQuotedAstCmd.name).toBe('Invoke-Expression')
    expect(smartQuotedAstCmd.nameType).toBe('cmdlet')

    // Finding 3: validatePath raw-path deny check across BOTH glob branches
    const realSecretsDir = join(workspaceDir, 'real-secrets')
    const secretsLinkPath = join(workspaceDir, 'secrets-link')
    await mkdir(realSecretsDir, { recursive: true })
    await symlink(realSecretsDir, secretsLinkPath)

    const symlinkDenyRule = `Read(/${workspaceDir}/secrets-link/**)`
    const symlinkDenyCtx = makeWorkspacePermissionContext({
      alwaysDenyRules: {
        ...getEmptyToolPermissionContext().alwaysDenyRules,
        policySettings: [symlinkDenyRule],
      },
    })

    const globTraversalSymlink = 'Get-Content ./secrets-link/[s]ub/../api.key'
    parsedCommandFixtures.set(
      globTraversalSymlink,
      makeParsedCommand(globTraversalSymlink, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Get-Content',
              ['./secrets-link/[s]ub/../api.key'],
              globTraversalSymlink,
              { elementTypes: ['StringConstant', 'StringConstant'] },
            ),
          ],
          redirections: [],
          text: globTraversalSymlink,
        },
      ]),
    )
    expect(
      (await checkPermission(globTraversalSymlink, symlinkDenyCtx)).behavior,
    ).toBe('deny')

    const globBaseSymlink = 'Get-Content ./secrets-link/*.key'
    parsedCommandFixtures.set(
      globBaseSymlink,
      makeParsedCommand(globBaseSymlink, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Get-Content',
              ['./secrets-link/*.key'],
              globBaseSymlink,
              { elementTypes: ['StringConstant', 'StringConstant'] },
            ),
          ],
          redirections: [],
          text: globBaseSymlink,
        },
      ]),
    )
    expect(
      (await checkPermission(globBaseSymlink, symlinkDenyCtx)).behavior,
    ).toBe('deny')

    const etcGlobRead = 'Get-Content /etc/*.conf'
    parsedCommandFixtures.set(
      etcGlobRead,
      makeParsedCommand(etcGlobRead, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement('Get-Content', ['/etc/*.conf'], etcGlobRead, {
              elementTypes: ['StringConstant', 'StringConstant'],
            }),
          ],
          redirections: [],
          text: etcGlobRead,
        },
      ]),
    )
    expect((await checkPermission(etcGlobRead, etcReadDenyCtx)).behavior).toBe(
      'deny',
    )

    // Finding 4: U+0085 (NEL) normalized for deny/ask matching in filterRulesByContentsMatchingInput
    const nelExactCmd = "Write-Output\u0085'hello world'"
    parsedCommandFixtures.set(
      nelExactCmd,
      makeParsedCommand(nelExactCmd, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement('Write-Output', ['hello world'], nelExactCmd, {
              elementTypes: ['StringConstant', 'StringConstant'],
            }),
          ],
          redirections: [],
          text: nelExactCmd,
        },
      ]),
    )
    const nelExactDenyCtx = makeWorkspacePermissionContext({
      alwaysDenyRules: {
        ...getEmptyToolPermissionContext().alwaysDenyRules,
        policySettings: ["PowerShell(Write-Output 'hello world')"],
      },
    })
    expect((await checkPermission(nelExactCmd, nelExactDenyCtx)).behavior).toBe(
      'deny',
    )
    const nelExactAskCtx = makeWorkspacePermissionContext({
      alwaysAskRules: {
        ...getEmptyToolPermissionContext().alwaysAskRules,
        userSettings: ["PowerShell(Write-Output 'hello world')"],
      },
    })
    expect((await checkPermission(nelExactCmd, nelExactAskCtx)).behavior).toBe(
      'ask',
    )

    // Finding 5: !parsed.valid multi-word deny across .("git") + traversal/provider removal
    const makeParseFailed = (command: string): ParsedPowerShellCommand => ({
      valid: false,
      errors: [{ message: 'command exceeds max length' }],
      statements: [],
      variables: [],
      hasStopParsing: false,
      originalCommand: command,
    })

    const parenGitPush = `.("git") push --force # ${'x'.repeat(1200)}`
    parsedCommandFixtures.set(parenGitPush, makeParseFailed(parenGitPush))
    const gitPushDenyCtx = makeWorkspacePermissionContext({
      alwaysDenyRules: {
        ...getEmptyToolPermissionContext().alwaysDenyRules,
        policySettings: ['PowerShell(git push:*)'],
      },
    })
    expect((await checkPermission(parenGitPush, gitPushDenyCtx)).behavior).toBe(
      'deny',
    )

    for (const degradedDangerRm of [
      `Remove-Item /tmp/.. # ${'x'.repeat(1200)}`,
      `Remove-Item FileSystem::/ # ${'x'.repeat(1200)}`,
      `Write-Output (Remove-Item "/") # ${'x'.repeat(1200)}`,
    ]) {
      parsedCommandFixtures.set(
        degradedDangerRm,
        makeParseFailed(degradedDangerRm),
      )
      expect((await checkPermission(degradedDangerRm)).behavior).toBe('deny')
    }

    const rootLinkPath = join(workspaceDir, 'root-link')
    await symlink('/', rootLinkPath)
    const symlinkDangerRm = `Remove-Item ./root-link # ${'x'.repeat(1200)}`
    parsedCommandFixtures.set(symlinkDangerRm, makeParseFailed(symlinkDangerRm))
    expect((await checkPermission(symlinkDangerRm)).behavior).toBe('deny')

    const nestedParenDeny = `Write-Output ($x = Invoke-Expression 'evil') # ${'x'.repeat(1200)}`
    parsedCommandFixtures.set(nestedParenDeny, makeParseFailed(nestedParenDeny))
    const nestedParenDenyCtx = makeWorkspacePermissionContext({
      alwaysDenyRules: {
        ...getEmptyToolPermissionContext().alwaysDenyRules,
        policySettings: ['PowerShell(Invoke-Expression:*)'],
      },
    })
    expect(
      (await checkPermission(nestedParenDeny, nestedParenDenyCtx)).behavior,
    ).toBe('deny')

    const emptyProviderRm = `Remove-Item -Path:FileSystem:: # ${'x'.repeat(1200)}`
    parsedCommandFixtures.set(emptyProviderRm, makeParseFailed(emptyProviderRm))
    expect((await checkPermission(emptyProviderRm)).behavior).toBe('ask')

    // Finding 6: Post-parse \p{Cf} Bidi guard catches comment-hidden Bidi,
    // acceptEdits writes, and read-only commands, while preserving deny > ask
    const bidiCommentAssign =
      'Get-Date # safe \u202E comment\n$v = Get-Process'
    parsedCommandFixtures.set(
      bidiCommentAssign,
      makeParsedCommand(bidiCommentAssign, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement('Get-Date', [], 'Get-Date', {
              elementTypes: ['StringConstant'],
            }),
          ],
          redirections: [],
          text: 'Get-Date',
        },
        {
          statementType: 'AssignmentStatementAst',
          commands: [],
          nestedCommands: [
            makeCommandElement('Get-Process', [], 'Get-Process', {
              elementTypes: ['StringConstant'],
            }),
          ],
          redirections: [],
          text: '$v = Get-Process',
          securityPatterns: { hasAssignments: true },
        },
      ]),
    )
    const bidiCommentCtx = applyPermissionUpdates(
      makeWorkspacePermissionContext(),
      [
        {
          type: 'addRules',
          rules: [
            { toolName: 'PowerShell', ruleContent: '$v = Get-Process' },
          ],
          behavior: 'allow',
          destination: 'session',
        },
      ],
    )
    const bidiCommentResult = await checkPermission(
      bidiCommentAssign,
      bidiCommentCtx,
    )
    expect(bidiCommentResult.behavior).toBe('ask')
    expect(
      bidiCommentResult.behavior === 'ask'
        ? (bidiCommentResult.suggestions ?? [])
        : [],
    ).toEqual([])

    const bidiAcceptEditsWrite =
      'Set-Content ./test.ps1 "safe \u202E evil"'
    parsedCommandFixtures.set(
      bidiAcceptEditsWrite,
      makeParsedCommand(bidiAcceptEditsWrite, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Set-Content',
              ['./test.ps1', 'safe \u202E evil'],
              bidiAcceptEditsWrite,
              {
                elementTypes: [
                  'StringConstant',
                  'StringConstant',
                  'StringConstant',
                ],
              },
            ),
          ],
          redirections: [],
          text: bidiAcceptEditsWrite,
        },
      ]),
    )
    const bidiAcceptEditsResult = await checkPermission(
      bidiAcceptEditsWrite,
      acceptEditsCtx,
    )
    expect(bidiAcceptEditsResult.behavior).toBe('ask')
    expect(
      bidiAcceptEditsResult.behavior === 'ask'
        ? (bidiAcceptEditsResult.suggestions ?? [])
        : [],
    ).toEqual([])

    const bidiReadOnly = 'Write-Output "safe \u202E evil"'
    parsedCommandFixtures.set(
      bidiReadOnly,
      makeParsedCommand(bidiReadOnly, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement('Write-Output', ['safe \u202E evil'], bidiReadOnly, {
              elementTypes: ['StringConstant', 'StringConstant'],
            }),
          ],
          redirections: [],
          text: bidiReadOnly,
        },
      ]),
    )
    expect((await checkPermission(bidiReadOnly)).behavior).toBe('ask')
    const bidiWriteOutputDenyCtx = makeWorkspacePermissionContext({
      alwaysDenyRules: {
        ...getEmptyToolPermissionContext().alwaysDenyRules,
        policySettings: ['PowerShell(Write-Output:*)'],
      },
    })
    expect(
      (await checkPermission(bidiReadOnly, bidiWriteOutputDenyCtx)).behavior,
    ).toBe('deny')
  })

  test('enforces Round 7 quote-family fidelity (no U+201F or double-unquoting) and pipeline-source statement boundaries', async () => {
    // Finding 1A: parser.ts transformCommandAst must never strip U+201F or
    // re-strip already-unquoted .value strings (prevents cmdlet spoofing).
    for (const [cmdText, resolvedValue] of [
      ['\u201FGet-Date', '\u201FGet-Date'],
      ['& "\u2018Get-Date"', '\u2018Get-Date'],
      ['& "\'Get-Date"', "'Get-Date"],
      ['& "\'Get-Date\'"', "'Get-Date'"],
    ] as const) {
      const transformed = parserModule.transformCommandAst({
        type: 'CommandAst',
        text: cmdText,
        commandElements: [
          {
            type: 'StringConstantExpressionAst',
            text: cmdText,
            value: resolvedValue,
          },
        ],
      })
      expect(transformed.name).toBe(resolvedValue)
      expect(transformed.nameType).not.toBe('cmdlet')

      parsedCommandFixtures.set(
        cmdText,
        makeParsedCommand(cmdText, [
          {
            statementType: 'PipelineAst',
            commands: [transformed],
            redirections: [],
            text: cmdText,
          },
        ]),
      )
      expect((await checkPermission(cmdText)).behavior).not.toBe('allow')
    }

    // Finding 1B: already-unquoted StringConstant .value args and U+201F bare
    // words must NOT be stripped in validatePath/isDangerousRemovalRawPath.
    await symlink('/etc', join(workspaceDir, '\u201Flink'))
    await symlink('/etc', join(workspaceDir, '\u2018link'))
    await symlink('/etc', join(workspaceDir, "''link"))
    await symlink('/etc/hosts', join(workspaceDir, '\u2018etcfile\u2019'))
    await symlink('/', join(workspaceDir, '\u201Frootlink'))

    const etcBothDenyCtx = makeWorkspacePermissionContext({
      alwaysDenyRules: {
        ...getEmptyToolPermissionContext().alwaysDenyRules,
        policySettings: [
          'Read(//etc/**)',
          'Read(//private/etc/**)',
          'Edit(//etc/**)',
          'Edit(//private/etc/**)',
        ],
      },
    })
    const acceptEditsBothDenyCtx = makeWorkspacePermissionContext({
      mode: 'acceptEdits',
      alwaysDenyRules: etcBothDenyCtx.alwaysDenyRules,
    })

    for (const [cmd, arg, elementType] of [
      ['Get-Content \u201Flink/hosts', '\u201Flink/hosts', 'StringConstant'],
      ['Get-Content "\u2018link/hosts"', '\u2018link/hosts', 'StringConstant'],
      ['Get-Content "\'\'link/hosts"', "''link/hosts", 'StringConstant'],
      ['Get-Content "\u2018etcfile\u2019"', '\u2018etcfile\u2019', 'StringConstant'],
      [
        'Get-Content -Path:"\u2018etcfile\u2019"',
        '-Path:"\u2018etcfile\u2019"',
        'Parameter',
      ],
    ] as const) {
      parsedCommandFixtures.set(
        cmd,
        makeParsedCommand(cmd, [
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement('Get-Content', [arg], cmd, {
                elementTypes: ['StringConstant', elementType],
              }),
            ],
            redirections: [],
            text: cmd,
          },
        ]),
      )
      expect((await checkPermission(cmd, etcBothDenyCtx)).behavior).toBe('deny')
      expect((await checkPermission(cmd)).behavior).toBe('ask')
    }

    const writeU201FLink = 'Set-Content \u201Flink/pwn x'
    parsedCommandFixtures.set(
      writeU201FLink,
      makeParsedCommand(writeU201FLink, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement('Set-Content', ['\u201Flink/pwn', 'x'], writeU201FLink, {
              elementTypes: ['StringConstant', 'StringConstant', 'StringConstant'],
            }),
          ],
          redirections: [],
          text: writeU201FLink,
        },
      ]),
    )
    expect(
      (await checkPermission(writeU201FLink, acceptEditsBothDenyCtx)).behavior,
    ).toBe('ask')

    const writeU201FExisting = 'Set-Content \u201Flink/hosts x'
    parsedCommandFixtures.set(
      writeU201FExisting,
      makeParsedCommand(writeU201FExisting, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Set-Content',
              ['\u201Flink/hosts', 'x'],
              writeU201FExisting,
              {
                elementTypes: [
                  'StringConstant',
                  'StringConstant',
                  'StringConstant',
                ],
              },
            ),
          ],
          redirections: [],
          text: writeU201FExisting,
        },
      ]),
    )
    expect(
      (await checkPermission(writeU201FExisting, acceptEditsBothDenyCtx))
        .behavior,
    ).toBe('deny')

    const rmU201FRootLink = 'Remove-Item \u201Frootlink'
    parsedCommandFixtures.set(
      rmU201FRootLink,
      makeParsedCommand(rmU201FRootLink, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement('Remove-Item', ['\u201Frootlink'], rmU201FRootLink, {
              elementTypes: ['StringConstant', 'StringConstant'],
            }),
          ],
          redirections: [],
          text: rmU201FRootLink,
        },
      ]),
    )
    expect(
      (
        await checkPermission(
          rmU201FRootLink,
          makeWorkspacePermissionContext({ mode: 'acceptEdits' }),
        )
      ).behavior,
    ).toBe('deny')

    // Finding 2: extractPipelineSourceCandidates must not scan across unquoted
    // `;` / `{` statement/block boundaries and emit false-positive hard denies.
    const foreachReplaceRm =
      'Get-ChildItem ./build | ForEach-Object { $p = $_.FullName -replace "\\\\", "/"; $_ | Remove-Item }'
    parsedCommandFixtures.set(
      foreachReplaceRm,
      makeParsedCommand(foreachReplaceRm, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement('Get-ChildItem', ['./build'], 'Get-ChildItem ./build', {
              elementTypes: ['StringConstant', 'StringConstant'],
            }),
            makeCommandElement(
              'ForEach-Object',
              ['{ $p = $_.FullName -replace "\\\\", "/"; $_ | Remove-Item }'],
              'ForEach-Object { $p = $_.FullName -replace "\\\\", "/"; $_ | Remove-Item }',
              { elementTypes: ['StringConstant', 'ScriptBlock'] },
            ),
          ],
          nestedCommands: [
            makeCommandElement('Remove-Item', [], 'Remove-Item', {
              elementTypes: ['StringConstant'],
              hasPipelineInput: true,
            }),
          ],
          redirections: [],
          text: foreachReplaceRm,
          securityPatterns: { hasScriptBlocks: true },
        },
      ]),
    )
    expect((await checkPermission(foreachReplaceRm)).behavior).toBe('ask')

    const ifGuardRm =
      'if ($target -notlike "/*" -and $target -ne "~") { Get-Item $target | Remove-Item }'
    parsedCommandFixtures.set(
      ifGuardRm,
      makeParsedCommand(ifGuardRm, [
        {
          statementType: 'IfStatementAst',
          commands: [],
          nestedCommands: [
            makeCommandElement('Get-Item', ['$target'], 'Get-Item $target', {
              elementTypes: ['StringConstant', 'Variable'],
            }),
            makeCommandElement('Remove-Item', [], 'Remove-Item', {
              elementTypes: ['StringConstant'],
              hasPipelineInput: true,
              pipelineSourceStrings: ['Get-Item'],
            }),
          ],
          redirections: [],
          text: ifGuardRm,
        },
      ]),
    )
    expect((await checkPermission(ifGuardRm)).behavior).toBe('ask')

    const ifGuardSelectString =
      'if ($cfg -ne "/etc/hosts") { Get-Content ./local-hosts | Select-String "localhost" }'
    parsedCommandFixtures.set(
      ifGuardSelectString,
      makeParsedCommand(ifGuardSelectString, [
        {
          statementType: 'IfStatementAst',
          commands: [],
          nestedCommands: [
            makeCommandElement(
              'Get-Content',
              ['./local-hosts'],
              'Get-Content ./local-hosts',
              { elementTypes: ['StringConstant', 'StringConstant'] },
            ),
            makeCommandElement(
              'Select-String',
              ['localhost'],
              'Select-String "localhost"',
              {
                elementTypes: ['StringConstant', 'StringConstant'],
                hasPipelineInput: true,
                pipelineSourceStrings: ['Get-Content', './local-hosts'],
              },
            ),
          ],
          redirections: [],
          text: ifGuardSelectString,
        },
      ]),
    )
    expect(
      (await checkPermission(ifGuardSelectString, etcBothDenyCtx)).behavior,
    ).toBe('ask')

    // Escaped quotes, comments, and closed scriptblocks before a pipe stay
    // isolated from downstream pipeline consumers.
    const complexBoundarySelectString =
      'if ($a) { Write-Output "/" } else {\n# don\'t break quotes\n$x = "a`"b""c" + \'d\'\'e\'; Get-Content ./local-hosts | Select-String "localhost"\n}'
    parsedCommandFixtures.set(
      complexBoundarySelectString,
      makeParsedCommand(complexBoundarySelectString, [
        {
          statementType: 'IfStatementAst',
          commands: [],
          nestedCommands: [
            makeCommandElement(
              'Get-Content',
              ['./local-hosts'],
              'Get-Content ./local-hosts',
              { elementTypes: ['StringConstant', 'StringConstant'] },
            ),
            makeCommandElement(
              'Select-String',
              ['localhost'],
              'Select-String "localhost"',
              {
                elementTypes: ['StringConstant', 'StringConstant'],
                hasPipelineInput: true,
                pipelineSourceStrings: ['Get-Content', './local-hosts'],
              },
            ),
          ],
          redirections: [],
          text: complexBoundarySelectString,
        },
      ]),
    )
    expect(
      (await checkPermission(complexBoundarySelectString, etcBothDenyCtx))
        .behavior,
    ).toBe('ask')

    // Positive control: hashtable literal `@{Path='/etc'; Type='File'}` piped
    // into New-Item still extracts '/etc' and enforces Edit(//etc/**) deny.
    const hashtablePipeNewItem =
      "Write-Output ([PSCustomObject]@{Path='/etc'; Type='File'} | New-Item -Name pwn.txt -ItemType File)"
    parsedCommandFixtures.set(
      hashtablePipeNewItem,
      makeParsedCommand(hashtablePipeNewItem, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Write-Output',
              [
                "([PSCustomObject]@{Path='/etc'; Type='File'} | New-Item -Name pwn.txt -ItemType File)",
              ],
              hashtablePipeNewItem,
              { elementTypes: ['StringConstant', 'SubExpression'] },
            ),
          ],
          nestedCommands: [
            makeCommandElement(
              'New-Item',
              ['-Name', 'pwn.txt', '-ItemType', 'File'],
              'New-Item -Name pwn.txt -ItemType File',
              {
                elementTypes: [
                  'StringConstant',
                  'Parameter',
                  'StringConstant',
                  'Parameter',
                  'StringConstant',
                ],
                hasPipelineInput: true,
                pipelineSourceStrings: ['Path', '/etc', 'Type', 'File'],
              },
            ),
          ],
          redirections: [],
          text: hashtablePipeNewItem,
          securityPatterns: { hasSubExpressions: true },
        },
      ]),
    )
    expect(
      (await checkPermission(hashtablePipeNewItem, acceptEditsBothDenyCtx))
        .behavior,
    ).toBe('deny')
  })

  test('uses AST-native pipeline metadata for nested commands (no false-positive | matches, intact exact-allow round-trips, and full upstream literal extraction)', async () => {
    const etcDenyCtx = makeWorkspacePermissionContext({
      alwaysDenyRules: {
        ...getEmptyToolPermissionContext().alwaysDenyRules,
        policySettings: ['Read(//etc/**)', 'Read(//private/etc/**)'],
      },
    })

    const makeSyntheticExprCommand = (text: string): ParsedCommandElement => ({
      name: text,
      nameType: 'unknown',
      elementType: 'CommandExpressionAst',
      args: [],
      text,
    })

    // Exact-allow round-trip must NOT be broken by quoted `|` inside regex strings
    const regexAssignSelectString =
      '$m = Select-String -Pattern "ERR|WARN" -InputObject "line1"'
    parsedCommandFixtures.set(
      regexAssignSelectString,
      makeParsedCommand(regexAssignSelectString, [
        {
          statementType: 'AssignmentStatementAst',
          commands: [makeSyntheticExprCommand(regexAssignSelectString)],
          nestedCommands: [
            makeCommandElement(
              'Select-String',
              ['-Pattern', 'ERR|WARN', '-InputObject', 'line1'],
              'Select-String -Pattern "ERR|WARN" -InputObject "line1"',
              {
                elementTypes: [
                  'StringConstant',
                  'Parameter',
                  'StringConstant',
                  'Parameter',
                  'StringConstant',
                ],
              },
            ),
          ],
          redirections: [],
          text: regexAssignSelectString,
          securityPatterns: { hasAssignments: true },
        },
      ]),
    )
    const regexSsFirst = await checkPermission(regexAssignSelectString)
    const regexSsUpdated = applySessionSuggestions(
      makeWorkspacePermissionContext(),
      regexSsFirst,
    )
    expect(
      (await checkPermission(regexAssignSelectString, regexSsUpdated)).behavior,
    ).toBe('allow')

    const regexIfGci = 'if ($env -match "dev|prod") { Get-ChildItem }'
    parsedCommandFixtures.set(
      regexIfGci,
      makeParsedCommand(regexIfGci, [
        {
          statementType: 'IfStatementAst',
          commands: [makeSyntheticExprCommand(regexIfGci)],
          nestedCommands: [
            makeCommandElement('Get-ChildItem', [], 'Get-ChildItem', {
              elementTypes: ['StringConstant'],
            }),
          ],
          redirections: [],
          text: regexIfGci,
        },
      ]),
    )
    const regexIfGciFirst = await checkPermission(regexIfGci)
    const regexIfGciUpdated = applySessionSuggestions(
      makeWorkspacePermissionContext(),
      regexIfGciFirst,
    )
    expect(
      (await checkPermission(regexIfGci, regexIfGciUpdated)).behavior,
    ).toBe('allow')

    // Quoted `|` + `'/etc/hosts'` inside an `if` condition must not emit false-positive deny
    const regexIfEtcLiteral =
      'if ($line -match "\'/etc/hosts\'|other") { Get-ChildItem }'
    parsedCommandFixtures.set(
      regexIfEtcLiteral,
      makeParsedCommand(regexIfEtcLiteral, [
        {
          statementType: 'IfStatementAst',
          commands: [makeSyntheticExprCommand(regexIfEtcLiteral)],
          nestedCommands: [
            makeCommandElement('Get-ChildItem', [], 'Get-ChildItem', {
              elementTypes: ['StringConstant'],
            }),
          ],
          redirections: [],
          text: regexIfEtcLiteral,
        },
      ]),
    )
    expect(
      (await checkPermission(regexIfEtcLiteral, etcDenyCtx)).behavior,
    ).not.toBe('deny')

    // Unrelated condition/statement literals must not trigger false-positive deny
    const regexIfRm =
      'if ($x -match "a|b" -and $y -ne \'/\') { Get-Item $target | Remove-Item }'
    parsedCommandFixtures.set(
      regexIfRm,
      makeParsedCommand(regexIfRm, [
        {
          statementType: 'IfStatementAst',
          commands: [makeSyntheticExprCommand(regexIfRm)],
          nestedCommands: [
            makeCommandElement('Get-Item', ['$target'], 'Get-Item $target', {
              elementTypes: ['StringConstant', 'Variable'],
            }),
            makeCommandElement('Remove-Item', [], 'Remove-Item', {
              elementTypes: ['StringConstant'],
              hasPipelineInput: true,
            }),
          ],
          redirections: [],
          text: regexIfRm,
        },
      ]),
    )
    expect((await checkPermission(regexIfRm)).behavior).toBe('ask')

    const hashtableBlockSelectString =
      '$h = @{ Run = { $cfg = "/etc/hosts"; Get-Content ./package.json | Select-String "name" } }'
    parsedCommandFixtures.set(
      hashtableBlockSelectString,
      makeParsedCommand(hashtableBlockSelectString, [
        {
          statementType: 'AssignmentStatementAst',
          commands: [makeSyntheticExprCommand(hashtableBlockSelectString)],
          nestedCommands: [
            makeCommandElement(
              'Get-Content',
              ['./package.json'],
              'Get-Content ./package.json',
              { elementTypes: ['StringConstant', 'StringConstant'] },
            ),
            makeCommandElement(
              'Select-String',
              ['name'],
              'Select-String "name"',
              {
                elementTypes: ['StringConstant', 'StringConstant'],
                hasPipelineInput: true,
              },
            ),
          ],
          redirections: [],
          text: hashtableBlockSelectString,
          securityPatterns: { hasAssignments: true, hasScriptBlocks: true },
        },
      ]),
    )
    expect(
      (await checkPermission(hashtableBlockSelectString, etcDenyCtx)).behavior,
    ).toBe('ask')

    const backtickQuoteForeachRm =
      'Get-ChildItem ./build | ForEach-Object { Write-Output a`\'b; $p = "/"; $_ | Remove-Item }'
    parsedCommandFixtures.set(
      backtickQuoteForeachRm,
      makeParsedCommand(backtickQuoteForeachRm, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Get-ChildItem',
              ['./build'],
              'Get-ChildItem ./build',
              { elementTypes: ['StringConstant', 'StringConstant'] },
            ),
            makeCommandElement(
              'ForEach-Object',
              ['{ Write-Output a`\'b; $p = "/"; $_ | Remove-Item }'],
              'ForEach-Object { Write-Output a`\'b; $p = "/"; $_ | Remove-Item }',
              { elementTypes: ['StringConstant', 'ScriptBlock'] },
            ),
          ],
          nestedCommands: [
            makeCommandElement('Write-Output', ["a'b"], "Write-Output a`'b", {
              elementTypes: ['StringConstant', 'StringConstant'],
            }),
            makeCommandElement('Remove-Item', [], 'Remove-Item', {
              elementTypes: ['StringConstant'],
              hasPipelineInput: true,
            }),
          ],
          redirections: [],
          text: backtickQuoteForeachRm,
          securityPatterns: { hasScriptBlocks: true },
        },
      ]),
    )
    expect((await checkPermission(backtickQuoteForeachRm)).behavior).toBe('ask')

    // Real upstream pipeline literals (even alongside `|`, `` `" ``, NEL, subexpressions)
    // still hard-deny via AST-provided pipelineSourceStrings without double-stripping quotes.
    const pipeHashtableRm =
      'Write-Output (@{Pattern="a|b"; Path="/"}.Path | Remove-Item)'
    parsedCommandFixtures.set(
      pipeHashtableRm,
      makeParsedCommand(pipeHashtableRm, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Write-Output',
              ['(@{Pattern="a|b"; Path="/"}.Path | Remove-Item)'],
              pipeHashtableRm,
              { elementTypes: ['StringConstant', 'SubExpression'] },
            ),
          ],
          nestedCommands: [
            makeCommandElement('Remove-Item', [], 'Remove-Item', {
              elementTypes: ['StringConstant'],
              hasPipelineInput: true,
              pipelineSourceStrings: ['Pattern', 'a|b', 'Path', '/', 'Path'],
            }),
          ],
          redirections: [],
          text: pipeHashtableRm,
          securityPatterns: { hasSubExpressions: true },
        },
      ]),
    )
    expect((await checkPermission(pipeHashtableRm)).behavior).toBe('deny')

    const pipeFileSystemRead = "Write-Output ('FileSystem::/etc/hosts' | Get-Content)"
    parsedCommandFixtures.set(
      pipeFileSystemRead,
      makeParsedCommand(pipeFileSystemRead, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Write-Output',
              ["('FileSystem::/etc/hosts' | Get-Content)"],
              pipeFileSystemRead,
              { elementTypes: ['StringConstant', 'SubExpression'] },
            ),
          ],
          nestedCommands: [
            makeCommandElement('Get-Content', [], 'Get-Content', {
              elementTypes: ['StringConstant'],
              hasPipelineInput: true,
              pipelineSourceStrings: ['FileSystem::/etc/hosts'],
            }),
          ],
          redirections: [],
          text: pipeFileSystemRead,
          securityPatterns: { hasSubExpressions: true },
        },
      ]),
    )
    expect(
      (await checkPermission(pipeFileSystemRead, etcDenyCtx)).behavior,
    ).toBe('deny')

    // Already-unquoted .NET .Value strings in pipelineSourceStrings must not be
    // re-stripped (preserves smart-quoted symlink names like ‘etcfile’ and ‘rootlink’).
    await symlink('/etc/hosts', join(workspaceDir, '\u2018pipedetc\u2019'))
    await symlink('/', join(workspaceDir, '\u2018pipedroot\u2019'))
    const pipeQuotedSymlinkRead =
      'Write-Output ("\u2018pipedetc\u2019" | Get-Content)'
    parsedCommandFixtures.set(
      pipeQuotedSymlinkRead,
      makeParsedCommand(pipeQuotedSymlinkRead, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Write-Output',
              ['("\u2018pipedetc\u2019" | Get-Content)'],
              pipeQuotedSymlinkRead,
              { elementTypes: ['StringConstant', 'SubExpression'] },
            ),
          ],
          nestedCommands: [
            makeCommandElement('Get-Content', [], 'Get-Content', {
              elementTypes: ['StringConstant'],
              hasPipelineInput: true,
              pipelineSourceStrings: ['\u2018pipedetc\u2019'],
            }),
          ],
          redirections: [],
          text: pipeQuotedSymlinkRead,
          securityPatterns: { hasSubExpressions: true },
        },
      ]),
    )
    expect(
      (await checkPermission(pipeQuotedSymlinkRead, etcDenyCtx)).behavior,
    ).toBe('deny')

    const pipeQuotedSymlinkRm =
      'Write-Output ("\u2018pipedroot\u2019" | Remove-Item)'
    parsedCommandFixtures.set(
      pipeQuotedSymlinkRm,
      makeParsedCommand(pipeQuotedSymlinkRm, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Write-Output',
              ['("\u2018pipedroot\u2019" | Remove-Item)'],
              pipeQuotedSymlinkRm,
              { elementTypes: ['StringConstant', 'SubExpression'] },
            ),
          ],
          nestedCommands: [
            makeCommandElement('Remove-Item', [], 'Remove-Item', {
              elementTypes: ['StringConstant'],
              hasPipelineInput: true,
              pipelineSourceStrings: ['\u2018pipedroot\u2019'],
            }),
          ],
          redirections: [],
          text: pipeQuotedSymlinkRm,
          securityPatterns: { hasSubExpressions: true },
        },
      ]),
    )
    expect((await checkPermission(pipeQuotedSymlinkRm)).behavior).toBe('deny')

    // parser.ts transformCommandAst preserves both single-string and array
    // pipelineSourceStrings from PowerShell ConvertTo-Json.
    const singleSourceAst = parserModule.transformCommandAst({
      type: 'CommandAst',
      text: 'Get-Content',
      commandElements: [
        {
          type: 'StringConstantExpressionAst',
          text: 'Get-Content',
          value: 'Get-Content',
        },
      ],
      hasPipelineInput: true,
      pipelineSourceStrings: '/etc/hosts',
    })
    expect(singleSourceAst.hasPipelineInput).toBe(true)
    expect(singleSourceAst.pipelineSourceStrings).toEqual(['/etc/hosts'])

    const arraySourceAst = parserModule.transformCommandAst({
      type: 'CommandAst',
      text: 'Remove-Item',
      commandElements: [
        {
          type: 'StringConstantExpressionAst',
          text: 'Remove-Item',
          value: 'Remove-Item',
        },
      ],
      hasPipelineInput: true,
      pipelineSourceStrings: ['/', 'Trim'],
    })
    expect(arraySourceAst.hasPipelineInput).toBe(true)
    expect(arraySourceAst.pipelineSourceStrings).toEqual(['/', 'Trim'])
  })

  test('does not double-strip quotes in checkDenyRuleForGuessedPath across top-level pipelines, provider args, and redirections', async () => {
    await symlink('/etc/hosts', join(workspaceDir, '\u2018r9etc\u2019'))
    await symlink('/etc/hosts', join(workspaceDir, "'r9etc'"))
    await symlink('/etc/hosts', join(workspaceDir, '\u201Cr9etc\u201D'))
    if (process.platform !== 'win32') {
      await symlink('/etc/hosts', join(workspaceDir, '"r9etc"'))
    }

    const bothDenyCtx = makeWorkspacePermissionContext({
      alwaysDenyRules: {
        ...getEmptyToolPermissionContext().alwaysDenyRules,
        policySettings: [
          'Read(//etc/**)',
          'Read(//private/etc/**)',
          'Edit(//etc/**)',
          'Edit(//private/etc/**)',
        ],
      },
    })

    // Top-level pipeline expression source with quoted symlink names
    for (const [cmd, exprText, downstream] of [
      [
        '"\u2018r9etc\u2019" | Get-Item | Get-Content',
        '"\u2018r9etc\u2019"',
        ['Get-Item', 'Get-Content'],
      ],
      [
        '"\'r9etc\'" | Get-Item | Get-Content',
        '"\'r9etc\'"',
        ['Get-Item', 'Get-Content'],
      ],
      ['"\u2018r9etc\u2019" | Remove-Item', '"\u2018r9etc\u2019"', ['Remove-Item']],
    ] as const) {
      parsedCommandFixtures.set(
        cmd,
        makeParsedCommand(cmd, [
          {
            statementType: 'PipelineAst',
            commands: [
              {
                name: exprText,
                nameType: 'unknown',
                elementType: 'CommandExpressionAst',
                args: [],
                text: exprText,
              },
              ...downstream.map(d =>
                makeCommandElement(d, [], d, {
                  elementTypes: ['StringConstant'],
                }),
              ),
            ],
            redirections: [],
            text: cmd,
          },
        ]),
      )
      expect((await checkPermission(cmd, bothDenyCtx)).behavior).toBe('deny')
    }

    // Provider-qualified already-unquoted .NET .value args and colon-bound args
    const providerArgCases: Array<
      readonly [string, string, 'StringConstant' | 'Parameter']
    > = [
      [
        'Get-Content "FileSystem::\u2018r9etc\u2019"',
        'FileSystem::\u2018r9etc\u2019',
        'StringConstant',
      ],
      [
        'Get-Content \'FileSystem::\u201Cr9etc\u201D\'',
        'FileSystem::\u201Cr9etc\u201D',
        'StringConstant',
      ],
      [
        "Get-Content -Path:FileSystem::'/etc/hosts'",
        "-Path:FileSystem::'/etc/hosts'",
        'Parameter',
      ],
      [
        'Get-Content -Path:"FileSystem::\u2018r9etc\u2019"',
        '-Path:"FileSystem::\u2018r9etc\u2019"',
        'Parameter',
      ],
    ]
    if (process.platform !== 'win32') {
      providerArgCases.push([
        'Get-Content \'FileSystem::"r9etc"\'',
        'FileSystem::"r9etc"',
        'StringConstant',
      ])
    }
    for (const [cmd, arg, argType] of providerArgCases) {
      parsedCommandFixtures.set(
        cmd,
        makeParsedCommand(cmd, [
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement('Get-Content', [arg], cmd, {
                elementTypes: ['StringConstant', argType],
              }),
            ],
            redirections: [],
            text: cmd,
          },
        ]),
      )
      expect((await checkPermission(cmd, bothDenyCtx)).behavior).toBe('deny')
    }

    // Provider-qualified redirection targets (both raw unquoted outer and outer-quoted)
    for (const [cmd, target] of [
      ["Write-Output hi > FileSystem::'/etc/hosts'", "FileSystem::'/etc/hosts'"],
      [
        'Write-Output hi > "FileSystem::\u2018r9etc\u2019"',
        '"FileSystem::\u2018r9etc\u2019"',
      ],
    ] as const) {
      parsedCommandFixtures.set(
        cmd,
        makeParsedCommand(cmd, [
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement('Write-Output', ['hi'], 'Write-Output hi', {
                elementTypes: ['StringConstant', 'StringConstant'],
              }),
            ],
            redirections: [{ operator: '>', target, isMerging: false }],
            text: cmd,
          },
        ]),
      )
      expect((await checkPermission(cmd, bothDenyCtx)).behavior).toBe('deny')
    }
  })

  test.skipIf(!Bun.which('pwsh'))(
    'real pwsh AST Get-NestedCmd filters non-path cmdlet args and RHS/member operands without false-positive deny',
    async () => {
      mock.restore()
      const etcDenyCtx = makeWorkspacePermissionContext({
        alwaysDenyRules: {
          ...getEmptyToolPermissionContext().alwaysDenyRules,
          policySettings: ['Read(//etc/**)', 'Read(//private/etc/**)'],
        },
      })

      // Legitimate pipelines that must NOT false-positive hard deny
      for (const safeAskCmd of [
        'if (Test-Path ./dist) { Get-ChildItem ./dist -Filter * | Remove-Item }',
        "if ($true) { $paths -replace '\\\\', '/' | Remove-Item }",
        "if ($true) { ($list -split '/') | Remove-Item }",
        "if ($true) { $p.Replace('\\\\', '/') | Remove-Item }",
      ]) {
        expect((await checkPermission(safeAskCmd)).behavior).toBe('ask')
      }
      expect(
        (
          await checkPermission(
            "$items = Select-String -Path ./package.json -Pattern '/etc/hosts' | Get-Item",
            etcDenyCtx,
          )
        ).behavior,
      ).toBe('ask')
    },
    30000,
  )

  test.skipIf(!Bun.which('pwsh'))(
    'real pwsh AST Get-NestedCmd preserves real piped targets for hard deny',
    async () => {
      mock.restore()
      const etcDenyCtx = makeWorkspacePermissionContext({
        alwaysDenyRules: {
          ...getEmptyToolPermissionContext().alwaysDenyRules,
          policySettings: ['Read(//etc/**)', 'Read(//private/etc/**)'],
        },
      })

      // Real piped targets MUST still hard-deny
      expect(
        (
          await checkPermission(
            "Write-Output (('/etc/hosts').Trim() | Get-Item | Get-Content)",
            etcDenyCtx,
          )
        ).behavior,
      ).toBe('deny')
      expect(
        (
          await checkPermission(
            "if ($true) { Write-Output '/etc/hosts' | Get-Content }",
            etcDenyCtx,
          )
        ).behavior,
      ).toBe('deny')
      expect(
        (
          await checkPermission(
            'Write-Output (@{Pattern="a|b"; Path="/"}.Path | Remove-Item)',
          )
        ).behavior,
      ).toBe('deny')
      expect(
        (
          await checkPermission(
            "Write-Output ($(if ($true) { '/' }) | Remove-Item)",
          )
        ).behavior,
      ).toBe('deny')
      expect(
        (
          await checkPermission(
            "Write-Output ($null ?? '/' | Remove-Item)",
          )
        ).behavior,
      ).toBe('deny')
    },
    30000,
  )

  test.skipIf(!Bun.which('pwsh'))(
    'real pwsh AST colon-bound mid-token quotes never auto-allow in acceptEdits',
    async () => {
      mock.restore()
      // Round 10 Finding 1: colon-bound mid-token quotes resolved via AST
      // CommandParameterAst.Argument.Value must never auto-allow in acceptEdits
      const acceptEditsCtx = makeWorkspacePermissionContext({
        mode: 'acceptEdits',
        alwaysDenyRules: {
          ...getEmptyToolPermissionContext().alwaysDenyRules,
          policySettings: ['Edit(//etc/**)', 'Edit(//private/etc/**)'],
        },
      })
      for (const midQuoteCmd of [
        "Set-Content -Path:./'.claude'/settings.json -Value pwn",
        "Set-Content -Path:./'.git'/hooks/pre-commit -Value pwn",
        "Set-Content -Path:./'../../etc/hosts' -Value pwn",
      ]) {
        expect(
          (await checkPermission(midQuoteCmd, acceptEditsCtx)).behavior,
        ).not.toBe('allow')
      }
      expect(
        (
          await checkPermission(
            "Set-Content -Path:HE'AD' -Value 'ref: refs/heads/main'; Set-Content -Path:ho'oks'/post-checkout -Value evil; git status",
            acceptEditsCtx,
          )
        ).behavior,
      ).toBe('ask')
      expect(
        (
          await checkPermission(
            "New-Item -ItemType:Sy'mbolic'Link -Path ./link -Value /etc; Get-Content ./link/hosts",
            {
              ...acceptEditsCtx,
              alwaysAllowRules: {
                ...acceptEditsCtx.alwaysAllowRules,
                session: ['PowerShell(New-Item:*)'],
              },
            },
          )
        ).behavior,
      ).not.toBe('allow')
    },
    30000,
  )

  test('blocks colon-bound mid-token quotes via AST child.value and fail-closed fallback when child.value is absent', async () => {
    const acceptEditsDenyCtx = makeWorkspacePermissionContext({
      mode: 'acceptEdits',
      alwaysDenyRules: {
        ...getEmptyToolPermissionContext().alwaysDenyRules,
        policySettings: ['Edit(//etc/**)', 'Edit(//private/etc/**)'],
      },
    })

    // transformCommandAst threads optional child.value from CommandParameterAst.Argument
    const astWithChildValue = parserModule.transformCommandAst({
      type: 'CommandAst',
      text: "Set-Content -Path:./'.claude'/settings.json -Value pwn",
      commandElements: [
        {
          type: 'StringConstantExpressionAst',
          text: 'Set-Content',
          value: 'Set-Content',
        },
        {
          type: 'CommandParameterAst',
          text: "-Path:./'.claude'/settings.json",
          children: [
            {
              type: 'StringConstantExpressionAst',
              text: "./'.claude'/settings.json",
              value: './.claude/settings.json',
            },
          ],
        },
        { type: 'CommandParameterAst', text: '-Value' },
        { type: 'StringConstantExpressionAst', text: 'pwn', value: 'pwn' },
      ],
    })
    expect(astWithChildValue.children?.[0]?.[0]?.value).toBe(
      './.claude/settings.json',
    )

    // With AST child.value populated: resolves exact runtime path -> blocks .claude, .git, and ../../etc/hosts
    for (const [cmd, rawArg, resolvedVal, expectedBehavior] of [
      [
        "Set-Content -Path:./'.claude'/settings.json -Value pwn",
        "-Path:./'.claude'/settings.json",
        './.claude/settings.json',
        'ask',
      ],
      [
        "Set-Content -Path:./'.git'/hooks/pre-commit -Value pwn",
        "-Path:./'.git'/hooks/pre-commit",
        './.git/hooks/pre-commit',
        'ask',
      ],
      [
        "Set-Content -Path:./'../../../../../../../../../../etc/hosts' -Value pwn",
        "-Path:./'../../../../../../../../../../etc/hosts'",
        './../../../../../../../../../../etc/hosts',
        'deny',
      ],
    ] as const) {
      parsedCommandFixtures.set(
        cmd,
        makeParsedCommand(cmd, [
          {
            statementType: 'PipelineAst',
            commands: [
              makeCommandElement(
                'Set-Content',
                [rawArg, '-Value', 'pwn'],
                cmd,
                {
                  elementTypes: [
                    'StringConstant',
                    'Parameter',
                    'Parameter',
                    'StringConstant',
                  ],
                  children: [
                    [
                      {
                        type: 'StringConstant',
                        text: rawArg.slice('-Path:'.length),
                        value: resolvedVal,
                      },
                    ],
                    undefined,
                    undefined,
                  ],
                },
              ),
            ],
            redirections: [],
            text: cmd,
          },
        ]),
      )
      expect(
        (await checkPermission(cmd, acceptEditsDenyCtx)).behavior,
      ).toBe(expectedBehavior)
    }

    // Without children (mock AST fallback): interior quotes fail closed (`ask`, never `allow`)
    const fallbackMidQuote =
      "Set-Content -Path:./'.claude'/settings.json -Value pwn2"
    parsedCommandFixtures.set(
      fallbackMidQuote,
      makeParsedCommand(fallbackMidQuote, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Set-Content',
              ["-Path:./'.claude'/settings.json", '-Value', 'pwn2'],
              fallbackMidQuote,
              {
                elementTypes: [
                  'StringConstant',
                  'Parameter',
                  'Parameter',
                  'StringConstant',
                ],
              },
            ),
          ],
          redirections: [],
          text: fallbackMidQuote,
        },
      ]),
    )
    expect(
      (await checkPermission(fallbackMidQuote, acceptEditsDenyCtx)).behavior,
    ).toBe('ask')

    // Non-StringConstant colon-bound child (e.g. ExpandableString) fails closed
    const nonStaticColonChild = 'Set-Content -Path:"$target" -Value ok'
    parsedCommandFixtures.set(
      nonStaticColonChild,
      makeParsedCommand(nonStaticColonChild, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Set-Content',
              ['-Path:"$target"', '-Value', 'ok'],
              nonStaticColonChild,
              {
                elementTypes: [
                  'StringConstant',
                  'Parameter',
                  'Parameter',
                  'StringConstant',
                ],
                children: [
                  [{ type: 'ExpandableString', text: '"$target"' }],
                  undefined,
                  undefined,
                ],
              },
            ),
          ],
          redirections: [],
          text: nonStaticColonChild,
        },
      ]),
    )
    expect(
      (await checkPermission(nonStaticColonChild, acceptEditsDenyCtx)).behavior,
    ).toBe('ask')

    // Mid-token quotes in gitSafety (bare-repo HEAD/hooks) and modeValidation (SymbolicLink)
    const midQuoteGitHook =
      "Set-Content -Path:HE'AD' -Value 'ref: refs/heads/main'; Set-Content -Path:ho'oks'/post-checkout -Value evil; git status"
    parsedCommandFixtures.set(
      midQuoteGitHook,
      makeParsedCommand(midQuoteGitHook, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Set-Content',
              ["-Path:HE'AD'", '-Value', 'ref: refs/heads/main'],
              "Set-Content -Path:HE'AD' -Value 'ref: refs/heads/main'",
              {
                elementTypes: [
                  'StringConstant',
                  'Parameter',
                  'Parameter',
                  'StringConstant',
                ],
                children: [
                  [{ type: 'StringConstant', text: "HE'AD'", value: 'HEAD' }],
                  undefined,
                  undefined,
                ],
              },
            ),
          ],
          redirections: [],
          text: "Set-Content -Path:HE'AD' -Value 'ref: refs/heads/main'",
        },
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Set-Content',
              ["-Path:ho'oks'/post-checkout", '-Value', 'evil'],
              "Set-Content -Path:ho'oks'/post-checkout -Value evil",
              {
                elementTypes: [
                  'StringConstant',
                  'Parameter',
                  'Parameter',
                  'StringConstant',
                ],
                children: [
                  [
                    {
                      type: 'StringConstant',
                      text: "ho'oks'/post-checkout",
                      value: 'hooks/post-checkout',
                    },
                  ],
                  undefined,
                  undefined,
                ],
              },
            ),
          ],
          redirections: [],
          text: "Set-Content -Path:ho'oks'/post-checkout -Value evil",
        },
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement('git', ['status'], 'git status', {
              elementTypes: ['StringConstant', 'StringConstant'],
            }),
          ],
          redirections: [],
          text: 'git status',
        },
      ]),
    )
    expect(
      (await checkPermission(midQuoteGitHook, acceptEditsDenyCtx)).behavior,
    ).toBe('ask')

    const midQuoteSymlink =
      "New-Item -ItemType:Sy'mbolic'Link -Path ./link -Value /etc; Get-Content ./link/hosts"
    parsedCommandFixtures.set(
      midQuoteSymlink,
      makeParsedCommand(midQuoteSymlink, [
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'New-Item',
              ["-ItemType:Sy'mbolic'Link", '-Path', './link', '-Value', '/etc'],
              "New-Item -ItemType:Sy'mbolic'Link -Path ./link -Value /etc",
              {
                elementTypes: [
                  'StringConstant',
                  'Parameter',
                  'Parameter',
                  'StringConstant',
                  'Parameter',
                  'StringConstant',
                ],
                children: [
                  [
                    {
                      type: 'StringConstant',
                      text: "Sy'mbolic'Link",
                      value: 'SymbolicLink',
                    },
                  ],
                  undefined,
                  undefined,
                  undefined,
                  undefined,
                ],
              },
            ),
          ],
          redirections: [],
          text: "New-Item -ItemType:Sy'mbolic'Link -Path ./link -Value /etc",
        },
        {
          statementType: 'PipelineAst',
          commands: [
            makeCommandElement(
              'Get-Content',
              ['./link/hosts'],
              'Get-Content ./link/hosts',
              { elementTypes: ['StringConstant', 'StringConstant'] },
            ),
          ],
          redirections: [],
          text: 'Get-Content ./link/hosts',
        },
      ]),
    )
    expect(
      (
        await checkPermission(midQuoteSymlink, {
          ...acceptEditsDenyCtx,
          alwaysAllowRules: {
            ...acceptEditsDenyCtx.alwaysAllowRules,
            session: ['PowerShell(New-Item:*)'],
          },
        })
      ).behavior,
    ).not.toBe('allow')
  })
})
