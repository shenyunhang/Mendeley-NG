/**
 * This round's surfaces: a write gate that compares without allocating two
 * key arrays per row, a tree whose single tab stop is answered by two sets,
 * and the last few presses, tooltips and empty states that had no receipt.
 *
 * The two pure rules are checked value by value against the exact expressions
 * they replaced. The rest are source-level wiring guards for the CSS / ARIA /
 * catch / memo half of the same change.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { sameJsonValue } from '../shared/jsonValue'
import { annotationTableChanged } from '../shared/annotationWriteDraft'
import { ALL_TREE_ROW, rovingTreeId } from '../src/lib/treeRoving'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'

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
const codeOnly = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '')
const rule = (css: string, selector: string): string =>
  css.slice(css.indexOf(selector)).split('}')[0]!

/** The old object branch of `equal`, kept here as a value-level oracle. */
function oldSameJsonValue(a: unknown, b: unknown, maxDepth = 4): boolean {
  const equal = (x: unknown, y: unknown, depth: number): boolean => {
    if (x === y) return true
    if (depth <= 0 || !x || !y || typeof x !== 'object' || typeof y !== 'object') return false
    if (Array.isArray(x) || Array.isArray(y)) {
      if (!Array.isArray(x) || !Array.isArray(y) || x.length !== y.length) return false
      for (let i = 0; i < x.length; i++) if (!equal(x[i], y[i], depth - 1)) return false
      return true
    }
    const left = x as Record<string, unknown>
    const right = y as Record<string, unknown>
    const keys = (o: Record<string, unknown>) => Object.keys(o).filter((k) => o[k] !== undefined)
    const leftKeys = keys(left)
    const rightKeys = keys(right)
    if (leftKeys.length !== rightKeys.length) return false
    for (const key of leftKeys) {
      if (!Object.prototype.hasOwnProperty.call(right, key)) return false
      if (!equal(left[key], right[key], depth - 1)) return false
    }
    return true
  }
  return equal(a, b, maxDepth)
}

describe('the write gate compares rows without allocating key arrays', () => {
  const box = (x: number) => ({ x, y: x + 1, w: 2, h: 3 })
  const rows: unknown[] = [
    { id: 'a', docId: 'd1', color: 'yellow', rects: [box(1), box(4)], pos: [{ page: 2, y: 0.5 }] },
    { id: 'b', docId: 'd2', color: 'green', rects: [], pos: [] },
    { id: 'c', note: undefined, year: 2024, tags: ['to-read'] },
    { id: 'd', note: '', year: 0, tags: [] },
    {}, [], null, 0, false, 'plain',
    { a: { b: { c: { d: { e: 1 } } } } }
  ]
  const withInherited = Object.create({ inherited: 'from the prototype' }) as Record<string, unknown>
  withInherited.own = 1
  const withInheritedToo = Object.create({ inherited: 'from the prototype' }) as Record<string, unknown>
  withInheritedToo.own = 1
  const otherInherited = Object.create({ inherited: 'different' }) as Record<string, unknown>
  otherInherited.own = 1
  const shapes: unknown[] = [
    ...rows,
    { id: 'a', docId: 'd1', color: 'yellow', rects: [box(1), box(4)], pos: [{ page: 2, y: 0.5 }] },
    { id: 'a', docId: 'd1', color: 'blue', rects: [box(1), box(4)], pos: [{ page: 2, y: 0.5 }] },
    { id: 'a', docId: 'd1', color: 'yellow', rects: [box(1)], pos: [{ page: 2, y: 0.5 }] },
    { id: 'c', year: 2024, tags: ['to-read'] },
    { id: 'c', note: undefined, year: 2025, tags: ['to-read'] },
    { id: 'c', note: undefined, year: 2024, tags: ['to-read'], extra: 1 },
    withInherited, withInheritedToo, otherInherited,
    { own: 1 }, { own: 1, inherited: 'from the prototype' },
    { own: 1, inherited: undefined },
    [box(1), box(2)], [box(1), box(3)], [box(1)],
    { a: { b: { c: { d: { e: 1 } } } } },
    { a: { b: { c: { d: { e: 2 } } } } }
  ]

  it('answers exactly as the old key-array rule on the whole shape grid', () => {
    for (const depth of [0, 1, 2, 3, 4, 6]) {
      for (const a of shapes) {
        for (const b of shapes) {
          expect(sameJsonValue(a, b, depth), `${JSON.stringify(a)} vs ${JSON.stringify(b)} at ${depth}`)
            .toBe(oldSameJsonValue(a, b, depth))
        }
      }
    }
  })

  it('still answers unchanged for two freshly spread annotation tables', () => {
    const first = shapes.slice(0, 3)
    const second = first.map((r) => ({ ...(r as object) }))
    expect(annotationTableChanged(first, second)).toBe(false)
    expect(annotationTableChanged(first, [...second.slice(0, 2), { ...(second[2] as object), year: 2025 }]))
      .toBe(true)
    expect(annotationTableChanged(first, second.slice(0, 2))).toBe(true)
  })

  it('the shared module no longer allocates keys arrays per object', () => {
    const source = codeOnly(read('shared/jsonValue.ts'))
    expect(source).not.toContain('Object.keys(')
    expect(source).toContain('hasOwnProperty.call')
    expect(source).toContain('for (const key in left)')
  })
})

describe('one tab stop for the whole folder column', () => {
  const savedIds = new Set(['s1', 's2'])
  const shownIds = new Set(['f1', 'f2'])
  const oldRule = (
    activeSearch: string | null | undefined,
    selected: string | null,
    saved: string[],
    shown: string[]
  ): string =>
    activeSearch && saved.some((s) => s === activeSearch)
      ? `s:${activeSearch}`
      : selected && shown.some((r) => r === selected)
        ? `f:${selected}`
        : 'all'

  it('agrees with the old inline walk on every selection state', () => {
    expect(ALL_TREE_ROW).toBe('all')
    for (const activeSearch of [null, undefined, '', 's1', 's3']) {
      for (const selected of [null, '', 'f1', 'f3', 's1']) {
        for (const saved of [[], ['s1'], ['s1', 's2'], ['s3']]) {
          for (const shown of [[], ['f1'], ['f1', 'f2'], ['f3']]) {
            expect(
              rovingTreeId(activeSearch, selected, new Set(saved), new Set(shown)),
              `${activeSearch} / ${selected} / ${saved} / ${shown}`
            ).toBe(oldRule(activeSearch, selected, saved, shown))
          }
        }
      }
    }
    expect(rovingTreeId('s1', 'f1', savedIds, shownIds)).toBe('s:s1')
    expect(rovingTreeId(null, 'f2', savedIds, shownIds)).toBe('f:f2')
    expect(rovingTreeId('s3', 'f3', savedIds, shownIds)).toBe('all')
  })

  it('the column builds both sets from their own inputs', () => {
    const source = read('src/components/FolderTree.tsx')
    expect(source).toContain("import { rovingTreeId } from '../lib/treeRoving'")
    expect(source).toContain('new Set((saved ?? []).map((s) => s.id)), [saved]')
    expect(source).toContain('[rows, limit]')
    expect(source).toContain('rovingTreeId(activeSearch, selected, savedIds, shownFolderIds)')
    expect(source).not.toContain('saved?.some(')
    // The rename effect's own visibility check is the one surviving walk.
    expect(source.match(/shownRows\.some\(/g)?.length).toBe(1)
    expect(read('src/lib/hooks/usePaperTabs.ts')).toContain('new Set(openPapers.map((p) => p.id)), [openPapers]')
    expect(readAppSource(read)).not.toContain('openPapers.some(')
    expect(read('tsconfig.node.json')).toContain('"src/lib/treeRoving.ts"')
  })
})

describe('the last presses, explanations and empty states have a receipt', () => {
  it('the touch rule covers the four height-only controls', () => {
    const css = read('src/styles/first-run.css')
    const block = codeOnly(css.slice(css.indexOf('@media (pointer: coarse)')))
    const heightOnly = block.slice(block.indexOf('.paper-tab-label,'), block.indexOf('.paper-tab-label,') + 200)
    for (const selector of ['.paper-tab-label', '.cite-box select', '.ft-hit', '.drop-root']) {
      expect(heightOnly).toContain(selector)
    }
    expect(heightOnly).toContain('min-height: 44px')
    expect(heightOnly).not.toContain('min-width: 44px')
    expect(block).toContain('min-height: 44px')
    expect(block).toContain('min-width: 44px')
  })

  it('the highlight rectangle has a visible press state', () => {
    const css = read('src/styles/pdf.css')
    expect(rule(css, '.ann-hit:active {')).toContain('2px solid var(--paper-ring)')
    expect(rule(css, '.ann-hit:focus-visible {')).toContain('2px solid var(--paper-ring)')
  })

  it('the counted note is explained to a screen reader and the menu head steps out', () => {
    const menu = read('src/components/MenuButton.tsx')
    expect(menu).toContain('className="sr-only"')
    expect(menu).toContain('it.title !== it.label')
    const rowMenu = read('src/components/RowMenu.tsx')
    expect(rowMenu).toContain('className="row-menu-head" title={head} role="presentation"')
    expect(read('src/styles/statusbar.css')).toContain('.sr-only {')
  })

  it('the empty import preview names the next step in both languages', () => {
    const view = read('src/components/ImportView.tsx')
    expect(view).toContain("className=\"ft-empty-action\" onClick={onClose}")
    expect(view).toContain("t('返回列表重新选文件')")
    const keys = translatedKeys()
    expect(keys).toContain('返回列表重新选文件')
    expect(keys).toContain('修改高亮颜色失败')
    const en = makeTranslator('en')
    expect(en('返回列表重新选文件')).toContain('another file')
    expect(en('修改高亮颜色失败')).toContain('highlight')
  })

  it('no floating promise is left in the two index commands or the two highlight actions', () => {
    const app = readAppSource(read)
    expect(app).toContain('})().catch((e) => ignoreFailure(FAILURE.indexStatusOptional, e))')
    expect(app.match(/\}\)\(\)\.catch\(\(e\) => ignoreFailure\(/g)?.length ?? 0).toBe(2)
    expect(app).toContain('live.buildIndex(rebuild)')
    expect(app).toContain('live.clearIndex()')
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain("void recolor(selected.id, c)")
    expect(viewer).toContain("void remove(selected.id)")
    // The three annotation edits still answer their own failure, but the
    // report's derived answer now has a named tail too.
    expect(viewer.match(/\.catch\(\(e\) => ignoreFailure\(FAILURE\.annotationEditTail, e\)\)/g) ?? [])
      .toHaveLength(3)
  })
})
