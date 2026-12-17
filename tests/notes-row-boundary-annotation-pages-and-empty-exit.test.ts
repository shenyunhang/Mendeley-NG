/**
 * Why a notes row has a boundary, why one highlight has one page rule, and
 * why an empty filter is no longer a dead end.
 *
 * The notes pane kept every row inline in a nested map, so a keystroke in its
 * own filter, the 1.8 s "Copied" flash, a "show more" press and every 300 ms
 * progress ping from App rebuilt the whole visible window: several dozen
 * composite rows, their tooltips, their accessible names and five inline
 * handlers each. The reader's overlay index and the page-size measurement
 * memo also disagreed about which pages one highlight occupies, so an old
 * local mark was drawn on a page whose height was never measured. Finally a
 * filter with no answer printed a sentence and offered nothing to press.
 *
 * The pure answers are checked value by value against the exact inline
 * expressions they replaced, in both interface languages and with a counting
 * translator. The rest are source-level wiring guards for the memo, the
 * delegates, the live region, the dictionary and the tsconfig whitelist.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { annotationPages } from '../src/lib/annotationPages'
import { createNoteRowLabelCache, noteRowLabels, noteRowStaticLabels } from '../src/lib/noteRowLabels'
import { makeTranslator, translatedKeys, type Translator } from '../src/lib/i18n'
import type { Annotation, Doc, PdfPos } from '../shared/types'
import type { NoteRow } from '../src/lib/notesRows'

const read = (p: string): string =>
  fs.readFileSync(path.join(process.cwd(), p), 'utf8').replace(/\r\n/g, '\n')

const zh = makeTranslator('zh')
const en = makeTranslator('en')
const languages: [string, Translator][] = [['zh', zh], ['en', en]]

function counting(t: Translator): { tr: Translator; calls: () => number } {
  let n = 0
  return {
    tr: (text, vars) => { n += 1; return t(text, vars) },
    calls: () => n
  }
}

const docs: (Doc | undefined)[] = [
  undefined,
  { id: 'd1', title: 'Fusion-Mamba for Cross-Modality Object Detection' } as Doc,
  { id: 'd2', title: '' } as Doc
]

const pos = (page: number): PdfPos => ({ page, x: 0.1, y: 0.2, w: 0.3, h: 0.02 })

const anns: Annotation[] = [
  { id: 'a1', docId: 'd1', page: 4, type: 'highlight', color: '#ff0', rects: [], created: '2026-01-01' },
  { id: 'a2', docId: 'd1', page: 7, type: 'note', color: '#0ff', rects: [], note: '设置', created: '2026-01-02', pos: [pos(7), pos(7), pos(9)] },
  { id: 'a3', docId: 'd2', page: 2, type: 'highlight', color: '#f0f', rects: [], text: 'a quoted line', created: '2026-01-03', pos: [pos(2)] }
]

const labelFor = (a: Annotation, tr: Translator): string => {
  const text = (a.note || a.text || '').replace(/\s+/g, ' ').trim()
  return text || tr(a.type === 'note' ? '笔记' : '高亮')
}

describe('one page rule for every annotation shape', () => {
  /** The exact rule the overlay index used before the shared answer existed. */
  const oldOverlayPages = (a: Annotation): number[] =>
    [...(a.pos?.length ? new Set(a.pos.map((p) => p.page)) : new Set([a.page]))]
  /** The exact rule the size-measurement memo used before the shared answer. */
  const oldMeasuredPages = (a: Annotation): number[] =>
    [...new Set((a.pos || []).map((p) => p.page))]

  it('answers exactly what the overlay index answered on the shape grid', () => {
    const shapes: Annotation[] = [
      ...anns,
      { ...anns[0], pos: [] },
      { ...anns[0], pos: [pos(3), pos(1), pos(3)] },
      { ...anns[0], page: Number.NaN },
      { ...anns[1], pos: [pos(0), pos(-2), pos(4)] }
    ]
    for (const a of shapes) {
      const got = annotationPages(a)
      const old = oldOverlayPages(a).filter((n) => Number.isInteger(n) && n >= 1)
      expect(got, a.id).toEqual([...new Set(old)])
      expect(new Set(got).size, a.id).toBe(got.length)
    }
  })

  it('a legacy highlight now asks for its page size instead of painting on an unmeasured page', () => {
    const legacy = anns[0]
    expect(oldMeasuredPages(legacy)).toEqual([])
    expect(annotationPages(legacy)).toEqual([legacy.page])
    const spanned = anns[1]
    expect(oldMeasuredPages(spanned)).toEqual([7, 9])
    expect(annotationPages(spanned)).toEqual([7, 9])
  })

  it('both call sites use the answer and keep their own dependency lists', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain("import { annotationPages } from '../lib/annotationPages'")
    expect((viewer.match(/annotationPages\(a\)/g) ?? []).length).toBe(2)
    expect(viewer).toContain('const annotationPageNumbers = useMemo(')
    expect(viewer).toContain('}, [anns])')
    expect(viewer).toContain('const annsByPageNumber = useMemo(')
    expect(viewer).not.toContain('a.pos?.length ? new Set(a.pos.map(')
    expect(read('tsconfig.node.json')).toContain('"src/lib/annotationPages.ts"')
  })
})

describe('one answer per notes row, once per row and per language', () => {
  const rows: NoteRow[] = anns.map((a, i) => ({
    a,
    doc: docs[i % docs.length],
    page: a.page
  }))

  it('matches the old inline labels in both languages and never translates the reader\'s words', () => {
    const cache = createNoteRowLabelCache()
    for (const [name, tr] of languages) {
      for (const row of rows) {
        const got = cache.labelsFor(row, tr, labelFor)
        const old = noteRowLabels(row.doc, row.page, row.a, tr, labelFor)
        expect(got, `${name}/${row.a.id}`).toEqual(old)
      }
    }
    const quoted = cache.labelsFor(rows[2], en, labelFor)
    expect(quoted.text).toBe('a quoted line')
    const note = cache.labelsFor(rows[1], en, labelFor)
    expect(note.text).toBe('设置')
  })

  it('a keystroke costs no dictionary lookups, a language switch costs one answer per row', () => {
    const cache = createNoteRowLabelCache()
    const direct = counting(en)
    for (const row of rows) noteRowLabels(row.doc, row.page, row.a, direct.tr, labelFor)
    const steady = counting(en)
    for (const row of rows) cache.labelsFor(row, steady.tr, labelFor)
    expect(steady.calls()).toBe(direct.calls())
    // The pane keeps one translator for the life of a language. The same
    // identity answers every later render without another dictionary call.
    for (const row of rows) cache.labelsFor(row, steady.tr, labelFor)
    expect(steady.calls()).toBe(direct.calls())
    const switched = counting(zh)
    for (const row of rows) cache.labelsFor(row, switched.tr, labelFor)
    expect(switched.calls()).toBe(direct.calls())
    expect(cache.labelsFor(rows[0], en, labelFor))
      .toEqual(noteRowLabels(rows[0].doc, rows[0].page, rows[0].a, en, labelFor))
  })

  it('a new row object or a new label rule answers again, and the static words stay on the translator', () => {
    const cache = createNoteRowLabelCache()
    const got = cache.labelsFor(rows[0], en, labelFor)
    expect(cache.labelsFor(rows[0], en, labelFor)).toBe(got)
    const copy = { ...rows[0] }
    expect(cache.labelsFor(copy, en, labelFor)).toEqual(got)
    expect(cache.labelsFor(copy, en, labelFor)).not.toBe(got)
    const otherLabel = (_a: Annotation, tr: Translator) => tr('笔记')
    expect(cache.labelsFor(rows[0], en, otherLabel)).not.toEqual(got)
    for (const [name, tr] of languages) {
      expect(noteRowStaticLabels(tr), name).toEqual({
        missing: tr('(已不在库中)'),
        deleteHint: tr('删除这条标注'),
        copyLabel: tr('复制'),
        deleteLabel: tr('删除')
      })
    }
  })
})

describe('the notes pane keeps its boundary, statuses and way out', () => {
  /** A memo bails on a shallow-equal prop object. A keystroke in the pane's
   *  own filter leaves the answer arrays and every delegate untouched, so
   *  only the input and the deferred query change. */
  const shallow = (a: Record<string, unknown>, b: Record<string, unknown>): boolean => {
    const ka = Object.keys(a)
    if (ka.length !== Object.keys(b).length) return false
    return ka.every((k) => Object.is(a[k], b[k]))
  }

  it('a keystroke hands each row the very same props', () => {
    const cache = createNoteRowLabelCache()
    const labels = cache.labelsFor({ a: anns[0], doc: docs[1], page: 4 }, en, labelFor)
    const staticLabels = noteRowStaticLabels(en)
    const delegates = {
      onOpen: () => {},
      onDelete: () => {},
      onCopyRow: () => {}
    }
    const before = {
      row: { a: anns[0], doc: docs[1], page: 4 },
      labels, staticLabels, copying: false, deleting: false, ...delegates
    }
    const after = { ...before }
    expect(shallow(before, after)).toBe(true)
    expect(shallow(before, { ...before, copying: true })).toBe(false)
    expect(shallow(before, { ...before, onCopyRow: () => {} })).toBe(false)
  })

  it('the row is memoised, the clipboard gate stays in the pane, and both controls are stable', () => {
    const notes = read('src/components/NotesView.tsx')
    expect(notes).toContain('const NoteRowView = memo(function NoteRowView(')
    expect(notes).toContain('useMemo(() => createNoteRowLabelCache(), [])')
    expect(notes).toContain('const copyRow = useCallback(')
    expect(notes).toContain('}, [clipboardGate, onCopy, tr, onErr, flashCopied])')
    expect(notes).toContain('onCopyRow={copyRow}')
    expect(notes).toContain('onOpen={onOpen}')
    expect(notes).toContain('onDelete={onDelete}')
    expect(notes).toContain('onCopyRow(a, doc)')
    expect(notes).toContain('raceWithTimeout(')
    expect(notes).toContain('if (!aliveRef.current) return')
    expect(notes).toContain('if (aliveRef.current) setCopying(false)')
    expect(notes).toContain('export default memo(NotesView)')
  })

  it('the copy answer is announced and a filter with no answer has a way out', () => {
    const notes = read('src/components/NotesView.tsx')
    expect(notes).toContain('<span className="sr-only" role="status" aria-live="polite">')
    expect(notes).toContain('{copied ?? \'\'}')
    expect(notes).toContain('className="empty" role="status"')
    expect(notes).toContain('{anns.length && (deferredQuery || onlyNotes) ? (')
    expect(notes).toContain('onClick={clearFilters}')
    expect(notes).toContain("tr('清空这些条件')")
    expect(notes).toContain('const clearFilters = useCallback(')
    expect(notes).toContain('setOnlyNotes(false)')
    expect(read('src/styles/statusbar.css')).toContain('.sr-only {')
    expect(read('src/styles/overlays.css')).toContain('.ft-empty-action {')
    const keys = translatedKeys()
    expect(keys).toContain('清空这些条件')
    expect(keys).toContain('已复制')
    for (const [name, tr] of languages) {
      expect(tr('清空这些条件'), name).toBe(name === 'zh' ? '清空这些条件' : 'Clear these conditions')
      expect(tr('已复制'), name).toBe(name === 'zh' ? '已复制' : 'Copied')
    }
  })
})
