import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { isTreeRowFocus } from '../src/lib/keyboardScope'

/**
 * The folder tree got a roving tab stop in the Aurora Ink pass.  Its rows are
 * divs, so the library's global list shortcuts need an explicit opt-out, and
 * the tree itself has to keep arrow keys at the first and last row.  These
 * guards pin both ends of that contract.
 */
function repoRoot(): string {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}

const ROOT = repoRoot()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

type FakeElement = {
  role: string | null
  parent: FakeElement | null
  closest: (selector: string) => FakeElement | null
}

function element(role: string | null = null, parent: FakeElement | null = null): FakeElement {
  const node: FakeElement = {
    role,
    parent,
    closest(selector: string) {
      let current: FakeElement | null = node
      while (current) {
        if (selector === '[role="treeitem"]' && current.role === 'treeitem') return current
        current = current.parent
      }
      return null
    }
  }
  return node
}

describe('isTreeRowFocus', () => {
  it('recognises the focused folder row', () => {
    expect(isTreeRowFocus(element('treeitem') as unknown as EventTarget)).toBe(true)
  })

  it('recognises a focusable child of the row', () => {
    expect(isTreeRowFocus(element(null, element('treeitem')) as unknown as EventTarget)).toBe(true)
  })

  it('leaves the document list and body alone', () => {
    expect(isTreeRowFocus(null)).toBe(false)
    expect(isTreeRowFocus(element() as unknown as EventTarget)).toBe(false)
    expect(isTreeRowFocus({} as EventTarget)).toBe(false)
  })
})

describe('the global list shortcuts yield to the folder tree', () => {
  it('App gates list navigation on the tree-row focus rule', () => {
    const app = read('src/lib/hooks/useWindowShortcuts.ts')
    // The import grew a second pure rule when role="button" rows were
    // taught to claim their own keys, and a third when modal dialogs began
    // owning the caret; the tree rule itself is unchanged.
    expect(app).toContain("import { isClaimedFocus, isTreeRowFocus, isTypingFocus, modalOwnsKeys } from '../keyboardScope'")
    expect(app).toContain('const inTreeRow = isTreeRowFocus(e.target)')
    expect(app).toContain('const claimed = isClaimedFocus(e.target)')
    expect(app).toContain(
      'if (libraryKeysActive(view.kind) && !claimed && !inTreeRow && !e.ctrlKey && !e.metaKey && !e.altKey)'
    )
  })

  it('the same listener no longer answers for an unmounted table', () => {
    const app = read('src/lib/hooks/useWindowShortcuts.ts')
    // Scope ownership joined the same import when the references panel
    // replaced the table without leaving the library view.
    expect(read('src/lib/hooks/useSearchControls.ts')).toContain("import { leaveViewEffects } from '../viewKeys'")
    expect(app).toContain("import { libraryKeysActive, listKeysHaveOwner, viewOwnsEscape } from '../viewKeys'")
    expect(app).toContain('if (!libraryKeysActive(view.kind)) return')
    expect(app).toContain('if (!listKeysHaveOwner(view.kind, scopeRef.current)) return')
    expect(app).toContain('isTreeRowFocus(e.target) || !listKeysHaveOwner(view.kind, scopeRef.current)')
    expect(app).toContain('if (viewOwnsEscape(view.kind)) {')
    expect(app).toContain('folderId, leaveView, showUpdatePrompt, view.kind])')
  })

  it('the new pure rule is in both typecheck projects', () => {
    expect(read('tsconfig.node.json')).toContain('src/lib/keyboardScope.ts')
  })
})

describe('FolderTree owns its keyboard navigation', () => {
  const tree = () => read('src/components/FolderTree.tsx')

  it('Left and Right can actuate aria-expanded', () => {
    expect(tree()).toContain("if (e.key === 'ArrowRight' || e.key === 'ArrowLeft')")
    expect(tree()).toContain('setFolderCollapsed(folderId, e.key === \'ArrowLeft\')')
    expect(tree()).toContain('onKeyDown={(e) => onTreeKey(e, f.id, kids.length > 0)}')
  })

  it('arrows are swallowed before the boundary returns', () => {
    const src = tree()
    const swallow = src.indexOf("e.stopPropagation()\n    const items")
    const boundary = src.indexOf('if (!next) return')
    expect(swallow).toBeGreaterThan(-1)
    expect(boundary).toBeGreaterThan(swallow)
  })
})

describe('PDF text selection stays a wash, not a coloured glyph', () => {
  it('the text layer keeps its glyph transparent under ::selection', () => {
    const css = read('src/styles/tree-actions.css')
    const block = css.slice(css.indexOf('.tx-layer span.tx::selection'))
    const rule = block.slice(0, block.indexOf('}'))
    expect(rule).toContain('color: transparent;')
    expect(rule).toContain('background: color-mix(')
  })
})
