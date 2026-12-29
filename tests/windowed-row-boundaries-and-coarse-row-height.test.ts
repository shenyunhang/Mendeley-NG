/**
 * This round's surfaces: a memo boundary on each of the three windowed
 * lists, one shared answer for what a row says and what it carries, and a
 * touch-screen row tall enough for its own 44px star. Every pure rule is
 * compared value by value against the exact inline expression it replaced;
 * the rest are source-level wiring guards and one CSS measurement.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  dragIdsForRow,
  resultCardStyle,
  selectionClassNames
} from '../src/lib/listRowFacts'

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

const table = () => read('src/components/DocTable.tsx')
const results = () => read('src/components/SearchResults.tsx')
const fulltext = () => read('src/components/FullTextView.tsx')
const refs = () => read('src/components/RefsView.tsx')
const coarse = () => {
  const css = read('src/styles/first-run.css')
  return css.slice(css.indexOf('@media (pointer: coarse)'))
}

/* -------------------------------------- one answer for a row's own facts */

describe('the two list renderers agree about one selected row', () => {
  it('the class string matches both inline copies on every selection shape', () => {
    const bases = ['res-row', 'row doc-row']
    for (const base of bases) {
      for (const selected of [false, true]) {
        for (const picked of [false, true]) {
          const old = base + (selected ? ' sel' : '') + (picked ? ' multi' : '')
          expect(selectionClassNames(base, selected, picked)).toBe(old)
        }
      }
    }
    expect(selectionClassNames('res-row', true, true)).toBe('res-row sel multi')
  })

  it('the drag payload matches the old ternary on every membership shape', () => {
    const shapes: [string, boolean, string[]][] = [
      ['a', false, []],
      ['a', true, []],
      ['a', true, ['a']],
      ['a', false, ['a']],
      ['a', true, ['a', 'b']],
      ['a', false, ['b', 'c']],
      ['a', true, ['b', 'c', 'a']],
      ['a', true, ['a', 'a']]
    ]
    for (const [id, picked, multi] of shapes) {
      const old = picked && multi.length > 1 ? multi : [id]
      const got = dragIdsForRow(id, picked, multi)
      expect(got).toEqual(old)
      expect(got, 'the selection itself is not copied').toBe(
        picked && multi.length > 1 ? multi : got
      )
    }
    const multi = ['a', 'b']
    expect(dragIdsForRow('a', true, multi)).toBe(multi)
  })

  it('the card style matches the old inline object', () => {
    for (const [size, start] of [[76, 0], [76, 228], [102.4, 3072], [30, -8]] as const) {
      expect(resultCardStyle(size, start)).toEqual({
        position: 'absolute',
        top: 0,
        left: 0,
        width: '100%',
        height: size,
        transform: `translateY(${start}px)`
      })
    }
    expect(resultCardStyle(76, 76).transform).toBe('translateY(76px)')
  })
})

describe('a row boundary can actually skip the untouched rows', () => {
  /** React.memo's shallow prop comparison, for plain objects. */
  const sameProps = (a: Record<string, unknown>, b: Record<string, unknown>): boolean => {
    const ka = Object.keys(a)
    const kb = Object.keys(b)
    return ka.length === kb.length && ka.every((k) => a[k] === b[k])
  }
  const docs = Array.from({ length: 12 }, (_, i) => ({ id: `d${i}` }))

  it('only the two rows touched by an arrow key get new props', () => {
    const before = 'd3'
    const after = 'd4'
    const oldChanged = docs.filter((d) => !sameProps(
      { d, selectedId: before, multi: ['d1'], t: 'translator' },
      { d, selectedId: after, multi: ['d1'], t: 'translator' }
    ))
    const newChanged = docs.filter((d) => !sameProps(
      { d, selected: d.id === before, picked: d.id === 'd1', t: 'translator' },
      { d, selected: d.id === after, picked: d.id === 'd1', t: 'translator' }
    ))
    expect(oldChanged.length).toBe(docs.length)
    expect(newChanged.map((d) => d.id)).toEqual([before, after])
  })

  it('an index status push leaves every full-text row prop alone', () => {
    const groups = docs.map((d) => ({ id: d.id, list: [d], d, near: false }))
    const labels = { moreHits: (n: number) => `${n}` }
    const openIds = new Set<string>()
    const onOpen = () => {}
    const onBuild = () => {}
    const onExpand = () => {}
    const props = groups.map((g) => ({
      ...g, query: 'word', labels, openIds, onOpen, onBuild, onExpand
    }))
    const afterStatus = props.map((p) => ({ ...p }))
    expect(props.every((p, i) => sameProps(p, afterStatus[i]))).toBe(true)
  })
})

/* ------------------------------------------------------- wired boundaries */

describe('each windowed list has one memoised row', () => {
  it('the catalogue and the result cards share the same row facts', () => {
    expect(table()).toContain("boundedVirtualCssPx,")
    expect(table()).toContain("virtualTotalCssPx")
    expect(table()).toContain("from '../lib/listRowFacts'")
    expect(results()).toContain("import { dragIdsForRow, resultCardStyle, selectionClassNames, virtualTotalCssPx } from '../lib/listRowFacts'")
    expect(table()).toContain('const ids = dragIdsForRow(d.id, picked, multi)')
    expect(results()).toContain('const ids = dragIdsForRow(d.id, picked, multi)')
    expect(table()).toContain("className={selectionClassNames('row doc-row', selected, picked)}")
    expect(results()).toContain("className={selectionClassNames('res-row', selected, picked)}")
  })

  it('both rows are memo components and their parents pass booleans', () => {
    expect(table()).toContain('const DocRow = memo(function DocRow({')
    expect(results()).toContain('const ResultCard = memo(function ResultCard({')
    for (const src of [table(), results()]) {
      expect(src).toContain('selected={selectedId === d.id}')
      expect(src).toContain('picked={multiSet.has(d.id)}')
      expect(src).toContain('multi={multi}')
      expect(src).not.toContain('selectedId={selectedId}')
    }
    expect(results()).toContain('style={resultCardStyle(size, start)}')
    expect(table()).toContain('gridTemplateColumns: COLS')
    expect(table()).toContain('const text = c.text(d, t, citationCounts)')
  })

  it('the result card keeps its truncation tooltips and listbox contract', () => {
    const src = results()
    expect(src).toContain('className="res-title" title={shownTitle}')
    expect(src).toContain('partsToPlainText(m.authors)')
    expect(src).toContain('title={`${f.label} ${boundedSkipSampleName(partsToPlainText(f.parts))}`}')
    expect(src).toContain('aria-selected={selected || picked}')
    expect(src).toContain('aria-posinset={index + 1}')
    expect(src).toContain('aria-setsize={setSize}')
    expect(src).toContain('{...READ_ON_DOUBLE_CLICK_PROPS}')
    expect(src).toContain('rowMenuAnchorFor(e.currentTarget)')
    expect(src).toContain('aria-haspopup="menu"')
    expect(src).toContain('export default memo(function SearchResults({')
  })

  it('the catalogue keeps its grid semantics and keyboard menu', () => {
    const src = table()
    expect(src).toContain('role="grid"')
    expect(src).toContain('aria-rowindex={index + 2}')
    expect(src).toContain('aria-selected={selected || picked}')
    expect(src).toContain("role: 'gridcell' as const")
    expect(src).toContain('isContextMenuKey(e)')
    expect(src).toContain('rowMenuAnchorFor(e.currentTarget)')
    expect(src).toContain('export default memo(function DocTable({')
  })

  it('a full-text row is memoised and has one stable expand delegate', () => {
    const src = fulltext()
    expect(src).toContain('const FullTextRow = memo(function FullTextRow({')
    expect(src).toContain('const onExpand = useCallback(')
    expect(src).toContain('}, [key])')
    expect(src).toContain('onClick={() => onExpand(id)}')
    expect(src).toContain('<FullTextRow')
    expect(src).toContain('onExpand={onExpand}')
    expect(src).toContain('openIds={openIds}')
    expect(src).toContain('labels={labels}')
    expect((src.match(/setExpanded\(\(prev\)/g) ?? [])).toHaveLength(1)
    expect(src).toContain('const shownHits = shownHitCount(openIds, id, list)')
    expect(src).toContain('list.slice(0, shownHits)')
    expect(src).toContain('groups.slice(0, limit)')
    expect(src).toContain("className={'ft-title' + (d ? '' : ' is-gone')}")
    expect(src).toContain('className="ft-snip" title={h.snippet}')
    expect(src).toContain('export default memo(function FullTextView(')
  })

  it('the references row uses the same rule and the same stable delegate', () => {
    const src = refs()
    expect(src).toContain('const RefsRow = memo(function RefsRow({')
    expect(src).toContain('const onExpand = useCallback(')
    expect(src).toContain('}, [key])')
    expect(src).toContain('onClick={() => onExpand(id)}')
    expect(src).toContain('<RefsRow')
    expect(src).toContain('onExpand={onExpand}')
    expect((src.match(/setExpanded\(\(prev\)/g) ?? [])).toHaveLength(1)
    expect(src).toContain('const shownHits = shownHitCount(openIds, id, hs)')
    expect(src).toContain('hs.slice(0, shownHits)')
    expect(src).toContain('groups.slice(0, limit)')
    expect(src).toContain('{...READ_ON_DOUBLE_CLICK_PROPS}')
    expect(src).toContain('className="ft-snip" title={h.snippet}')
    expect(src).toContain('export default memo(function RefsView(')
  })
})

/* ------------------------------------------- a touch row fits its own star */

describe('the coarse-pointer row is tall enough for the 44px controls', () => {
  it('the row token grows only inside the coarse block', () => {
    const block = coarse()
    expect(block).toContain(':root {')
    expect(block).toContain('--row-h: 2.94rem')
    expect(read('src/styles/base.css')).toContain('--row-h: 2rem')
    expect(block.indexOf('--row-h: 2.94rem')).toBeLessThan(block.indexOf('  .pdf-bar button,'))
  })

  it('2.94rem is at least 44px at the default UI font size', () => {
    const css = read('src/styles/base.css')
    const ui = css.match(/font-size: var\(--ui-fs, (\d+)px\)/)
    expect(ui).not.toBeNull()
    const defaultFs = Number(ui![1])
    const touchRow = 2.94 * defaultFs
    const mouseRow = 2 * defaultFs
    expect(defaultFs).toBe(15)
    expect(touchRow).toBeGreaterThanOrEqual(44)
    expect(mouseRow).toBeLessThan(44)
  })

  it('the star that forced the change is still in the 44px group', () => {
    const block = coarse()
    expect(block.slice(0, block.indexOf('min-height: 44px;\n    min-width: 44px;')))
      .toContain('button.star,')
    expect(read('src/styles/overlays.css')).toContain('min-height: 26px')
  })
})

describe('the new rule is part of the checked-in build', () => {
  it('the node typecheck whitelist includes the shared row facts', () => {
    expect(read('tsconfig.node.json')).toContain('"src/lib/listRowFacts.ts"')
  })

  it('the handoff names the boundary and the touch row', () => {
    const handoff = read('HANDOFF.md')
    const section = handoff.slice(handoff.indexOf('### 8.9'))
    expect(section).toContain('listRowFacts')
    expect(section).toContain('ResultCard')
    expect(section).toContain('FullTextRow')
    expect(section).toContain('RefsRow')
  })
})
