/**
 * The three remaining catalogue-sized panes answer with a window, not with
 * one DOM node per row. These are source-level guards because the UI driving
 * lives in the smoke run; the window rule itself is checked in
 * tests/result-paging.test.ts.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { pagingKey, firstPage, remainingCount, RESULT_PAGE_SIZE, shownLimit } from '../src/lib/resultPaging'
import { toExitReadme } from '../src/lib/export'
import { makeTranslator } from '../src/lib/i18n'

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

const notes = () => read('src/components/NotesView.tsx')
const trash = () => read('src/components/TrashView.tsx')
const dupes = () => read('src/components/DupesView.tsx')
const imp = () => read('src/components/ImportView.tsx')
const byId = () => read('src/components/AddByIdView.tsx')
const viewer = () => read('src/components/PdfViewer.tsx')

describe('pagingKey names the whole answer, not one control', () => {
  it('separates parts with a character that cannot be typed in a filter', () => {
    expect(pagingKey('a', true, 3)).toBe('a\u0000true\u00003')
    expect(pagingKey('a', true, 3)).not.toBe(pagingKey('a\u0000true', false, 3))
    expect(pagingKey('', false)).toBe('\u0000false')
  })

  it('a changed key is a fresh first page, computed during render', () => {
    const page = firstPage(pagingKey('', false))
    expect(shownLimit({ key: pagingKey('', false), limit: 120 }, pagingKey('the', true), 1000))
      .toBe(RESULT_PAGE_SIZE)
    expect(remainingCount(page, pagingKey('the', true), 87)).toBe(47)
  })
})

describe('the annotation, trash, duplicate and import panes draw a window', () => {
  for (const [name, src] of [
    ['annotations', notes],
    ['trash', trash],
    ['duplicates', dupes],
    ['import', imp],
    ['add by identifier', byId]
  ] as const) {
    it(`${name} slices the drawn list and offers a real next press`, () => {
      const text = src()
      expect(text).toContain("from '../lib/resultPaging'")
      expect(text).toContain('const limit = shownLimit(')
      expect(text).toContain('const more = nextPage(')
      expect(text).toContain('.slice(0, limit).map(')
      expect(text).toContain('className="ft-more-pager"')
      expect(text).toContain('remainingCount(')
      expect(text).toContain('onClick={() => setPage(more)}')
    })
  }

  it('the annotation window resets on the filter and the checkbox', () => {
    expect(notes()).toContain('pagingKey(deferredQuery, onlyNotes)')
    expect(notes()).toContain('const deferredQuery = useDeferredValue(q)')
    expect(notes()).toContain('[sorted, deferredQuery, tr]')
  })

  it('the trash window resets on the filter', () => {
    expect(trash()).toContain('const deferredQuery = useDeferredValue(q)')
    expect(trash()).toContain('shownLimit(page, key, rows.length)')
    expect(trash()).toContain('[docs, deferredQuery, hay]')
  })

  it('the duplicate window resets when groups are dismissed or brought back', () => {
    expect(dupes()).toContain('pagingKey(showIgnored, open.length, put.length)')
    expect(dupes()).toContain('const listedGroups = useMemo(')
    // The pager sentence is answered once per distinct number by the
    // pane's count table; it is no longer interpolated inside the JSX.
    expect(dupes()).toContain("from '../lib/dupeRowLabels'")
    expect(dupes()).toContain('counts.more(remainingCount(page, key, listedGroups.length))')
  })

  it('the identifier results reset on a new answer, not on a checkbox press', () => {
    expect(byId()).toContain('pagingKey(found.length, found.reduce((n, f) => n + f.cands.length, 0))')
    expect(byId()).not.toContain('pagingKey(picked.length')
  })

  it('the reader sidebar windows both the outline and the annotations', () => {
    expect(viewer()).toContain("from '../lib/resultPaging'")
    expect(viewer()).toContain('const sideKey = pagingKey(side, sideCount, doc.id)')
    expect(viewer()).toContain('const limit = shownLimit(sidePage, sideKey, sideCount)')
    expect(viewer()).toContain('(outline ?? []).slice(0, limit).map(')
    expect(viewer()).toContain('annsByPage.slice(0, limit).map(')
    expect(viewer()).toContain('onClick={() => setSidePage(more)}')
  })
})

describe('the panes share one visual rhythm', () => {
  it('a spacer really is a spacer in every flex row', () => {
    expect(read('src/styles/base.css')).toContain('.grow {')
    expect(read('src/styles/base.css')).toContain('flex: 1 1 auto;')
  })

  it('inline chrome styles give way to shared classes', () => {
    expect(notes()).not.toContain("fontSize: '0.733rem'")
    expect(notes()).toContain('className="pane-head-stat"')
    expect(notes()).toContain('className="notes-filter"')
    expect(trash()).toContain('className="pane-search"')
    expect(trash()).not.toContain("style={{ padding: '6px 8px'")
    expect(dupes()).not.toContain("style={{ color: 'var(--fg-dim)' }}")
    expect(dupes()).toContain('className="pane-warn"')
  })

  it('filter fields have an accessible name and a one-press clear', () => {
    expect(notes()).toContain("aria-label={tr('在标注里筛选（笔记内容、篇名）')}")
    expect(trash()).toContain("aria-label={t('在回收站里筛选')}")
    for (const src of [notes(), trash()]) {
      expect(src).toContain('className="search-clear"')
    }
    expect(notes()).toContain("aria-label={tr('清空搜索')}")
    expect(trash()).toContain("aria-label={t('清空搜索')}")
    expect(read('src/styles/panes.css')).toContain('.pane-search .search-clear')
    expect(read('src/styles/overlays.css')).toContain('.notes-filter input')
    expect(read('src/styles/overlays.css').slice(
      read('src/styles/overlays.css').indexOf('.notes-act {')
    ).slice(0, 300)).toContain('min-height: 26px')
    expect(read('src/styles/panes.css').slice(
      read('src/styles/panes.css').indexOf('.pane-warn {')
    ).slice(0, 220)).toContain('text-overflow: ellipsis')
  })
})

describe('open and reveal commands answer with one actionable line', () => {
  const details = () => read('src/components/DetailsPanel.tsx')
  const trashed = () => read('src/components/TrashedDocPanel.tsx')

  it('no bare void window.api call is left in either pane', () => {
    for (const src of [details(), trashed()]) {
      expect(src).toContain("from '../lib/localAckAnswer'")
      expect(src).toContain('runBoundAcknowledgedAction(')
      expect(src).not.toContain('void window.api.')
      expect(src).toContain('onErr?: (message: string) => void')
    }
  })

  it('App hands both panes the one visible error line', () => {
    expect(read('src/components/ReadingPane.tsx').slice(
      read('src/components/ReadingPane.tsx').indexOf('<TrashedDocPanel')
    ).slice(0, 900)).toContain('onErr={setErr}')
  })

  it('a false clipboard gives a visible answer on both copy paths', () => {
    expect(notes()).toContain("'复制列表失败'")
    expect(notes()).toContain("'复制失败'")
    expect(notes()).toContain('Promise<boolean>')
    // The copy text moved into a stable delegate so the pane can be
    // memoised; the boolean answer and the one visible receipt stay.
    const app = readAppSource(read)
    const delegates = app.indexOf('const panes = paneDelegates')
    expect(delegates).toBeGreaterThan(0)
    expect(app.slice(app.indexOf('onNotesCopy:', delegates)).slice(0, 400))
      .toContain('window.api.copyText(')
    expect(app).toContain('onCopy={panes.onNotesCopy}')
  })
})

describe('the note left in the export folder follows the interface language', () => {
  const full = { docs: 12, notes: 3, anns: 5, pdfs: 7 }

  it('Chinese is byte-for-byte the note the smoke run asserts on', () => {
    const text = toExitReadme(full)
    expect(text).toContain('12 篇文献、3 条笔记、5 条标注、7 份 PDF')
    expect(text).toContain('BibTeX')
    expect(text).toContain('RIS')
    expect(text).toContain('notes.md')
    expect(text).toContain('annotations.md')
    expect(text).toContain('pdf/')
    expect(text).toContain('两件没有导入格式的事')
    expect(text).toContain('这次导出没有改动库里的任何东西，也没有联网。')
  })

  it('English mode writes an English note, with the same file names', () => {
    const text = toExitReadme(full, makeTranslator('en'))
    expect(text).toContain('12 papers, 3 notes, 5 annotations, 7 PDFs')
    expect(text).toContain('BibTeX')
    expect(text).toContain('notes.md')
    expect(text).toContain('annotations.md')
    expect(text).toContain('pdf/')
    expect(text).toContain('Two things no other tool can import')
    expect(text).toContain('This export changed nothing in the library')
    expect(text).not.toMatch(/[\u4e00-\u9fff]/)
    expect(toExitReadme({ docs: 12, notes: 0, anns: 0, pdfs: 0 }, makeTranslator('en')))
      .not.toContain('notes.md')
  })

  it('the export hook passes its translator to the readme', () => {
    expect(read('src/lib/hooks/useExport.ts')).toContain('}, t) }')
  })
})
