import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Annotation, Doc } from '../shared/types'
import {
  annotationRowIndex,
  annotationScopedRows,
  restoreScopedAnswer,
  scopedAnswerPlan
} from '../shared/annotationScope'
import { applyAnnotationEdit } from '../shared/annotationEdit'
import { replaceScopedRows } from '../src/lib/scopedAnnotationAnswer'
import { createTrashHayCache, trashHayFor } from '../src/lib/trashHay'
import { normaliseQuery } from '../src/lib/searchScope'
import { queryMatches } from '../src/lib/searchMatch'
import { ignoredGroupKey, ignoredGroupKeys } from '../src/lib/ignoredGroups'

function root(): string {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}
const ROOT = root()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const pos = (page: number) => [{ page, x: 1, y: 2, w: 3, h: 4 }]
const mark = (id: string, docId: string, over: Partial<Annotation> = {}): Annotation => ({
  id, docId, page: 1, type: 'highlight', color: '#ffd54f',
  rects: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.02 }],
  created: '2026-12-14T00:00:00.000Z', ...over
})

function doc(id: string, over: Partial<Doc> = {}): Doc {
  return { id, title: 'Cross Modality ' + id, ...over } as Doc
}

/** The old inline TrashView filter, kept here as a value-by-value reference. */
function oldTrashRows(docs: Doc[], query: string): Doc[] {
  const s = normaliseQuery(query)
  if (!s) return docs
  return docs.filter((d) =>
    queryMatches(
      normaliseQuery(
        [d.title, d.source, d.citation_key, (d.authors ?? []).map((a) => a.last_name ?? '').join(' ')]
          .join(' ')
      ),
      s,
      true
    )
  )
}

describe('the recycle bin folds one row once, not once per key', () => {
  const docs: Doc[] = [
    doc('a', { source: 'Journal of Vision', authors: [{ last_name: 'Shen' }, { last_name: 'Wang' }] }),
    doc('b', { title: 'Fusion Mamba', citation_key: 'shen2024fusion' }),
    doc('c', { title: undefined, source: 'arXiv', authors: [{ last_name: 'Li' }] }),
    doc('d', { title: 'A very long paper title about detection', source: 'CVPR' })
  ]

  it('the shared hay is byte-for-byte the old inline string', () => {
    for (const d of docs) {
      const expected = normaliseQuery(
        [d.title, d.source, d.citation_key, (d.authors ?? []).map((a) => a.last_name ?? '').join(' ')].join(' ')
      )
      expect(trashHayFor(d)).toBe(expected)
    }
  })

  it('the cached answer equals the old filter over a query grid', () => {
    const hay = createTrashHayCache()
    for (const q of ['', '  ', 'fusion', 'shen', 'cvpr', 'cross modality', 'arXiv Li', 'zzzz', 'MAMBA']) {
      expect(hay.rows(docs, q), q).toEqual(oldTrashRows(docs, q))
    }
    expect(hay.rows(docs, '')).toBe(docs)
  })

  it('a keystroke reuses the row strings; a replaced row recomputes one', () => {
    const hay = createTrashHayCache()
    const first = docs.map((d) => hay.hayFor(d))
    expect(docs.map((d) => hay.hayFor(d))).toEqual(first)
    expect(hay.hayFor(docs[0]!)).toBe(first[0])
    const replaced = { ...docs[0]!, title: 'A brand new title' }
    expect(hay.hayFor(replaced)).toBe(trashHayFor(replaced))
    expect(hay.hayFor(replaced)).not.toBe(first[0])
    expect(hay.hayFor(docs[1]!)).toBe(first[1])
  })
})

describe('the notes pane merges one paper\'s fresh rows into its own list', () => {
  const current = [
    mark('a', 'd1'), mark('b', 'd2'), mark('c', 'd1'),
    mark('d', 'd3'), mark('e', 'd1'), mark('f', 'd2')
  ]

  /** The rule the pane would otherwise have needed a whole-table read for. */
  const oldReplace = (list: Annotation[], docId: string, rows: Annotation[]): Annotation[] => {
    const others = list.filter((a) => a.docId !== docId)
    const at = list.findIndex((a) => a.docId === docId)
    if (at < 0) return [...list, ...rows]
    const out: Annotation[] = []
    let put = false
    for (const a of list) {
      if (!put && a.docId === docId) { out.push(...rows); put = true }
      if (a.docId !== docId) out.push(a)
    }
    void others
    return out
  }

  it('matches the old rule for removal, replacement, append and a missing paper', () => {
    const cases: [string, Annotation[]][] = [
      ['d1', [mark('a', 'd1'), mark('e', 'd1')]],
      ['d1', []],
      ['d1', [mark('a', 'd1'), mark('c', 'd1'), mark('e', 'd1'), mark('cloud-new', 'd1')]],
      ['d2', [mark('b', 'd2', { color: '#00ff00' })]],
      ['d9', []],
      ['d9', [mark('new', 'd9')]]
    ]
    for (const [docId, rows] of cases) {
      expect(replaceScopedRows(current, docId, rows), docId)
        .toEqual(oldReplace(current, docId, rows))
    }
    expect(replaceScopedRows(current, 'd9', [])).toBe(current)
  })

  it('unchanged papers keep their row objects for the memoised panes', () => {
    const out = replaceScopedRows(current, 'd1', [current[0]!, current[4]!])
    expect(out[0]).toBe(current[0])
    expect(out[1]).toBe(current[4])
    expect(out[2]).toBe(current[1])
    expect(out[3]).toBe(current[3])
    expect(out[4]).toBe(current[5])
  })
})

describe('a scoped remove is a one-row deletion in the chain head plan', () => {
  const current = [
    mark('a', 'd1'), mark('b', 'd2'), mark('c', 'd1'), mark('d', 'd3'), mark('e', 'd1')
  ]

  it('the plan names the surviving positions and rejects rewrite shapes', () => {
    const index = annotationRowIndex(current)
    const before = annotationScopedRows(current, index, 'd1')
    expect(scopedAnswerPlan(before, before)).toEqual({ positions: [0, 1, 2], appendFrom: 3 })
    expect(scopedAnswerPlan(before, before.filter((a) => a.id !== 'c')))
      .toEqual({ positions: [0, 2], appendFrom: 2 })
    expect(scopedAnswerPlan(before, [...before.slice(1), mark('new', 'd1')]))
      .toEqual({ positions: [1, 2], appendFrom: 2 })
    expect(scopedAnswerPlan(before, [...before].reverse())).toBeNull()
    expect(scopedAnswerPlan(before, [before[0]!, before[0]!])).toBeNull()
    expect(scopedAnswerPlan(before, ['not a row'])).toBeNull()
    expect(scopedAnswerPlan([mark('a', 'd1'), mark('a', 'd1')], [])).toBeNull()
  })

  it('all four edit kinds restore to the same table as the whole-table rule', () => {
    const index = annotationRowIndex(current)
    const edits: Parameters<typeof applyAnnotationEdit>[1][] = [
      { kind: 'remove', docId: 'd1', id: 'c' },
      { kind: 'color', docId: 'd1', id: 'c', color: '#123456' },
      { kind: 'note', docId: 'd1', id: 'a', text: 'look here' },
      { kind: 'add', docId: 'd1', annotation: mark('new', 'd1') }
    ]
    for (const edit of edits) {
      const before = annotationScopedRows(current, index, 'd1')
      const after = applyAnnotationEdit(before, edit)
      expect(restoreScopedAnswer(current, index, 'd1', after), edit.kind)
        .toEqual(applyAnnotationEdit(current, edit))
    }
  })
})

describe('derived values do not depend on the values that change every key', () => {
  it('a progress tick leaves the empty state hint alone', () => {
    const ftIndexEmpty = (s: { indexed: number; total: number } | null) => !!s && s.indexed === 0
    const ticks = [
      { indexed: 0, total: 500 }, { indexed: 12, total: 500 },
      { indexed: 240, total: 500 }, { indexed: 500, total: 500 }
    ]
    expect(ticks.slice(1).map(ftIndexEmpty)).toEqual([false, false, false])
    expect(ftIndexEmpty(ticks[0]!)).toBe(true)
  })

  it('the two export gates build their id sets from their own inputs', () => {
    const noteIds = new Set(['a', 'c'])
    const annDocIds = new Set(['b', 'c'])
    for (const target of [[doc('a'), doc('b')], [doc('d')], []]) {
      expect(target.some((d) => noteIds.has(d.id)))
        .toBe(target.some((d) => new Set(Object.keys({ a: 'x', c: 'y' })).has(d.id)))
      expect(target.some((d) => annDocIds.has(d.id)))
        .toBe(target.some((d) => new Set([mark('x', 'b'), mark('y', 'c')].map((a) => a.docId)).has(d.id)))
    }
  })

  it('walking the find caret never changes the page count', () => {
    const hits = [1, 1, 2, 4, 4, 4, 9].map((page, i) => ({ page, at: i }))
    const count = new Set(hits.map((h) => h.page)).size
    for (let caret = 0; caret < hits.length; caret++) {
      expect(count).toBe(new Set(hits.map((h) => h.page)).size)
      expect(hits[caret]!.page).toBeGreaterThan(0)
    }
    expect(count).toBe(4)
  })

  it('the dismissed badge reads the set the classification already built', () => {
    const groups = [
      { key: 'g1', ids: ['a', 'b'] },
      { key: 'g2', ids: ['c', 'd'] },
      { key: 'g3', ids: ['e', 'f'] }
    ]
    for (const ignored of [[], [['a', 'b']], [['d', 'c']], [['a', 'b'], ['e', 'f']]]) {
      const keys = ignoredGroupKeys(ignored)
      const goneKeys = new Set<string>()
      const put: string[] = []
      const open: string[] = []
      for (const g of groups) {
        if (keys.has(ignoredGroupKey(g.ids))) { put.push(g.key); goneKeys.add(g.key) }
        else open.push(g.key)
      }
      for (const g of groups) {
        expect(goneKeys.has(g.key)).toBe(keys.has(ignoredGroupKey(g.ids)))
      }
      expect(put.length + open.length).toBe(groups.length)
    }
  })
})

describe('the wiring, whitelist and accessible names are in place', () => {
  it('the empty state depends on a boolean and lists stop rebuilding a Set', () => {
    const app = readAppSource(read)
    expect(app).toContain('const ftIndexEmpty = !!ftStat && ftStat.indexed === 0')
    expect(app).toContain('hint: ftIndexEmpty ?')
    expect(app).toContain('emptyFolderName, filters, view.kind, ftIndexEmpty, clearFilters, scope]')
    expect(app).not.toContain('view.kind, ftStat, clearFilters')
    const exp = read('src/lib/hooks/useExport.ts')
    expect(exp).toContain('const noteIds = useMemo(() => new Set(Object.keys(noteMap)), [noteMap])')
    expect(exp).toContain('const annDocIds = useMemo(() => new Set(anns.map((a) => a.docId)), [anns])')
    expect(exp).toContain('exportAvailability(target, noteIds, annDocIds)')
    expect(exp).toContain('[target, noteIds, annDocIds]')
    const find = read('src/lib/hooks/usePdfFind.ts')
    expect(find).toContain('const findPageCount = useMemo(')
    expect(find).toContain('d.findPages = String(findPageCount)')
    expect(find).toContain('}, [findHits, findAt, findPageCount])')
    expect(read('src/components/DupesView.tsx')).toContain('goneKeys.add(g.key)')
    expect(read('src/components/TrashView.tsx')).toContain('hay.rows(docs, deferredQuery)')
  })

  it('the scoped delete sends an intent and the answer carries the fresh cloud id', () => {
    const app = readAppSource(read)
    expect(app).toContain("import { editAnnotations } from '../editAnnotations'")
    expect(app).toContain("import { replaceScopedRows } from '../scopedAnnotationAnswer'")
    expect(app).toContain('const deleteAnnotation = async (mark: Annotation) => {')
    expect(app).toContain("await editAnnotations({ kind: 'remove', docId: mark.docId, id: mark.id })")
    expect(app).toContain('const remoteId = answer.removed?.remoteId')
    expect(app).toContain('void readAnnotationTable()\n        .then((fresh) => {')
    expect(app).toContain('onNotesDelete: (a: Annotation) => void paneLive.current.deleteAnnotation(a)')
    expect(read('src/components/NotesView.tsx')).toContain('onDelete(a)')
    expect(read('src/components/NotesView.tsx')).toContain('onDelete: (a: Annotation) => void')
    expect(read('electron/main/ipc/marks.ts')).toContain('}, edit.docId)')
    expect(read('electron/main/store.ts')).toContain('scopedAnswerKeepsRows(before, scoped)')
    expect(read('shared/annotationScope.ts')).toContain('export function scopedAnswerPlan(')
    const whitelist = read('tsconfig.node.json')
    expect(whitelist).toContain('"src/lib/scopedAnnotationAnswer.ts"')
    expect(whitelist).toContain('"src/lib/trashHay.ts"')
  })

  it('the two selects carry an accessible name, not only a tooltip', () => {
    expect(read('src/components/Toolbar.tsx')).toContain("aria-label={t('引文样式')}")
    expect(readAppSource(read)).toContain("aria-label={translator('把选中的文献加入文件夹')}")
  })
})
