import { fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import type { ButtonHTMLAttributes } from 'react'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

import { Button } from './Button'
import { Dropdown } from './Dropdown'
import { IconButton } from './IconButton'
import { Input } from './Input'
import { Kbd } from './Kbd'
import { ScrollArea } from './ScrollArea'
import { SearchField } from './SearchField'
import { TextArea } from './TextArea'
import { Tooltip } from './Tooltip'

const SRC_ROOT = join(process.cwd(), 'src')
const SKIP_DIRS = new Set(['node_modules', 'dist', 'preview-agent', '__tests__', 'test'])

function collectTsxFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry) || entry.startsWith('.')) continue
    const fullPath = join(dir, entry)
    if (statSync(fullPath).isDirectory()) collectTsxFiles(fullPath, out)
    else if (entry.endsWith('.tsx') && !entry.endsWith('.test.tsx')) out.push(fullPath)
  }
  return out
}

function jsxTagName(expr: ts.Expression | undefined, sf: ts.SourceFile): string | null {
  if (!expr) return null
  if (ts.isParenthesizedExpression(expr)) return jsxTagName(expr.expression, sf)
  if (ts.isJsxElement(expr)) return expr.openingElement.tagName.getText(sf)
  if (ts.isJsxSelfClosingElement(expr)) return expr.tagName.getText(sf)
  return null
}

function isForwardRefExpression(expr: ts.Expression | undefined, sf: ts.SourceFile): boolean {
  if (!expr) return false
  if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)) {
    return isForwardRefExpression(expr.expression, sf)
  }
  if (!ts.isCallExpression(expr)) return false
  const callee = expr.expression.getText(sf)
  if (callee === 'forwardRef' || callee === 'React.forwardRef') return true
  if (callee === 'memo' || callee === 'React.memo') {
    return isForwardRefExpression(expr.arguments[0], sf)
  }
  return false
}

function fileDeclaresForwardRef(sf: ts.SourceFile, symbolName: string): boolean | null {
  let found = false
  let forwarded = false

  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === symbolName) {
      found = true
      if (isForwardRefExpression(node.initializer, sf)) forwarded = true
    } else if (ts.isFunctionDeclaration(node) && node.name?.text === symbolName) {
      found = true
    }
    ts.forEachChild(node, visit)
  }

  visit(sf)
  return found ? forwarded : null
}

function resolveImportFile(fromFile: string, specifier: string): string | null {
  const base = specifier.startsWith('@/')
    ? join(SRC_ROOT, specifier.slice(2))
    : specifier.startsWith('.')
      ? resolve(dirname(fromFile), specifier)
      : null
  if (!base) return null
  for (const candidate of [base, `${base}.tsx`, `${base}.ts`, join(base, 'index.tsx'), join(base, 'index.ts')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  }
  return null
}

function findImportBinding(sf: ts.SourceFile, localName: string): { specifier: string; importedName: string } | null {
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue
    const specifier = stmt.moduleSpecifier.text
    const clause = stmt.importClause
    if (!clause) continue
    if (clause.name?.text === localName) return { specifier, importedName: 'default' }
    if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const el of clause.namedBindings.elements) {
        if (el.name.text === localName) {
          return { specifier, importedName: el.propertyName?.text ?? el.name.text }
        }
      }
    }
  }
  return null
}

export function findNonForwardRefOverlayTriggers(
  filePath: string,
  sourceText: string,
  loadFile: (absPath: string) => string = (absPath) => readFileSync(absPath, 'utf8'),
): string[] {
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const violations: string[] = []
  const cache = new Map<string, ts.SourceFile>()

  const getSf = (absPath: string) => {
    const cached = cache.get(absPath)
    if (cached) return cached
    const parsed = ts.createSourceFile(absPath, loadFile(absPath), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    cache.set(absPath, parsed)
    return parsed
  }

  function checkComponent(overlay: 'Tooltip' | 'Dropdown', name: string, node: ts.Node) {
    if (!/^[A-Z]/.test(name)) return
    const localResult = fileDeclaresForwardRef(sf, name)
    if (localResult === true) return
    if (localResult === false) {
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
      violations.push(`${relative(SRC_ROOT, filePath)}:${line} <${overlay}> trigger <${name}> must use forwardRef`)
      return
    }
    const imported = findImportBinding(sf, name)
    if (!imported) return
    const targetFile = resolveImportFile(filePath, imported.specifier)
    if (!targetFile) return
    const targetResult = fileDeclaresForwardRef(getSf(targetFile), imported.importedName)
    if (targetResult !== true) {
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
      violations.push(`${relative(SRC_ROOT, filePath)}:${line} <${overlay}> trigger <${name}> (${relative(SRC_ROOT, targetFile)}) must use forwardRef`)
    }
  }

  function visit(node: ts.Node) {
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText(sf) === 'Tooltip') {
      const firstChild = node.children.find(
        (child): child is ts.JsxElement | ts.JsxSelfClosingElement | ts.JsxExpression =>
          ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child) || (ts.isJsxExpression(child) && Boolean(child.expression)),
      )
      if (firstChild) {
        const expr = ts.isJsxExpression(firstChild) ? firstChild.expression : firstChild
        const name = jsxTagName(expr, sf)
        if (name) checkComponent('Tooltip', name, firstChild)
      }
    }
    if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && node.tagName.getText(sf) === 'Dropdown') {
      const triggerAttr = node.attributes.properties.find(
        (prop): prop is ts.JsxAttribute => ts.isJsxAttribute(prop) && prop.name.getText(sf) === 'trigger',
      )
      if (triggerAttr?.initializer && ts.isJsxExpression(triggerAttr.initializer)) {
        const name = jsxTagName(triggerAttr.initializer.expression, sf)
        if (name) checkComponent('Dropdown', name, triggerAttr)
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(sf)
  return violations
}

describe('overlay trigger forwardRef contract', () => {
  it('verifies every custom component passed to Tooltip or Dropdown across desktop/src uses forwardRef', () => {
    const violations = collectTsxFiles(SRC_ROOT).flatMap((file) => {
      const source = readFileSync(file, 'utf8')
      if (!source.includes('<Tooltip') && !source.includes('<Dropdown')) return []
      return findNonForwardRefOverlayTriggers(file, source)
    })
    expect(violations).toEqual([])
  })

  it('catches a non-forwardRef custom trigger in static AST analysis', () => {
    const sample = `
      function PlainChip({ children, ...rest }: { children: string }) {
        return <button type="button" {...rest}>{children}</button>
      }
      export function Demo() {
        return (
          <>
            <Tooltip content="Hint"><PlainChip>Hover</PlainChip></Tooltip>
            <Dropdown items={[]} value="" onChange={() => {}} trigger={<PlainChip>Pick</PlainChip>} />
          </>
        )
      }
    `
    const findings = findNonForwardRefOverlayTriggers(join(SRC_ROOT, 'components/ui/Synthetic.tsx'), sample)
    expect(findings).toHaveLength(2)
    expect(findings[0]).toContain('<Tooltip> trigger <PlainChip> must use forwardRef')
    expect(findings[1]).toContain('<Dropdown> trigger <PlainChip> must use forwardRef')
  })

  it('anchors forwardRef UI primitives inside Tooltip without ref warnings', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const cases = [
        { label: 'Button', element: <Button>Open</Button>, role: 'button' as const },
        { label: 'IconButton', element: <IconButton icon={<span />} label="Run" />, role: 'button' as const },
        { label: 'Input', element: <Input aria-label="Name" />, role: 'textbox' as const },
        { label: 'SearchField', element: <SearchField label="Find" clearLabel="Clear find" value="" onChange={() => {}} />, role: 'searchbox' as const },
        { label: 'TextArea', element: <TextArea aria-label="Notes" />, role: 'textbox' as const },
      ]

      for (const item of cases) {
        const { unmount } = render(<Tooltip content={`Tip for ${item.label}`} delay={0}>{item.element}</Tooltip>)
        const target = screen.getByRole(item.role)
        fireEvent.focus(target)
        const tooltip = screen.getByRole('tooltip')
        expect(target).toHaveAttribute('aria-describedby', tooltip.id)
        unmount()
      }

      const { unmount: unmountKbd } = render(<Tooltip content="Shortcut" delay={0}><Kbd tabIndex={0}>⌘K</Kbd></Tooltip>)
      fireEvent.focus(screen.getByText('⌘K'))
      expect(screen.getByRole('tooltip')).toBeInTheDocument()
      unmountKbd()

      const { unmount: unmountScroll } = render(<Tooltip content="Area" delay={0}><ScrollArea tabIndex={0}>Body</ScrollArea></Tooltip>)
      fireEvent.focus(screen.getByText('Body'))
      expect(screen.getByRole('tooltip')).toBeInTheDocument()
      unmountScroll()

      const allErrors = errorSpy.mock.calls.map((args) => args.join(' ')).join('\n')
      const allWarns = warnSpy.mock.calls.map((args) => args.join(' ')).join('\n')
      expect(allErrors).not.toContain('Function components cannot be given refs')
      expect(allWarns).not.toContain('[Tooltip]')
    } finally {
      errorSpy.mockRestore()
      warnSpy.mockRestore()
    }
  })

  it('returns focus to forwardRef triggers in Dropdown without ref warnings', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const items = [{ value: 'a', label: 'Alpha' }]
      for (const trigger of [<Button key="b">Choose</Button>, <IconButton key="i" icon={<span />} label="Choose" />]) {
        const { unmount } = render(<Dropdown items={items} value="a" onChange={() => {}} label="Choose" trigger={trigger} />)
        const button = screen.getByRole('button', { name: 'Choose' })
        fireEvent.click(button)
        const list = screen.getByRole('listbox')
        fireEvent.keyDown(list, { key: 'Escape' })
        expect(button).toHaveFocus()
        unmount()
      }

      const allErrors = errorSpy.mock.calls.map((args) => args.join(' ')).join('\n')
      const allWarns = warnSpy.mock.calls.map((args) => args.join(' ')).join('\n')
      expect(allErrors).not.toContain('Function components cannot be given refs')
      expect(allWarns).not.toContain('[Dropdown]')
    } finally {
      errorSpy.mockRestore()
      warnSpy.mockRestore()
    }
  })

  it('surfaces loud warnings when a non-forwardRef function component is passed to Tooltip or Dropdown', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    function BadTrigger(props: ButtonHTMLAttributes<HTMLButtonElement>) {
      return <button type="button" {...props}>Bad</button>
    }
    try {
      const { unmount: unmountTooltip } = render(<Tooltip content="Broken" delay={0}><BadTrigger /></Tooltip>)
      fireEvent.focus(screen.getByRole('button', { name: 'Bad' }))
      expect(warnSpy.mock.calls.some((args) => String(args[0]).includes('[Tooltip]'))).toBe(true)
      unmountTooltip()

      warnSpy.mockClear()
      const { unmount: unmountDropdown } = render(
        <Dropdown items={[{ value: 'a', label: 'Alpha' }]} value="a" onChange={() => {}} trigger={<BadTrigger />} />,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Bad' }))
      expect(warnSpy.mock.calls.some((args) => String(args[0]).includes('[Dropdown]'))).toBe(true)
      expect(errorSpy.mock.calls.some((args) => args.join(' ').includes('Function components cannot be given refs'))).toBe(true)
      unmountDropdown()
    } finally {
      errorSpy.mockRestore()
      warnSpy.mockRestore()
    }
  })
})
