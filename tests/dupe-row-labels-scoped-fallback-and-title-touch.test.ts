/**
 * This round's surfaces: one sentence table per duplicate pane, one row
 * answer per document, one narrow write guard for the scoped fallback, and
 * a 44px press surface for the result title. Every rule is compared value
 * by value against the exact inline expression it replaced, in both
 * interface languages, with a counting translator where the point is how
 * much work one render costs. The rest are source-level wiring guards.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  DUPE_REASON_KEY,
  createDupeRowLabelCache,
  dupeCountLines,
  dupeStaticLabels
} from '../src/lib/dupeRowLabels'
import { makeTranslator, translatedKeys, type Translator } from '../src/lib/i18n'
import { trashOpenHint } from '../src/lib/trashRowLabels'
import {
  annotationRowIndex,
  scopedFallbackChanged,
  type AnnotationRowIndex
} from '../shared/annotationScope'
import { annotationTableChanged } from '../shared/annotationWriteDraft'
import type { Annotation, Doc } from '../shared/types'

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

const zh = makeTranslator('zh')
const en = makeTranslator('en')
const languages: [string, Translator][] = [['zh', zh], ['en', en]]
const keys = new Set(translatedKeys())

function counting(t: Translator): { tr: Translator; calls: () => number } {
  let n = 0
  return {
    tr: (text, vars) => { n += 1; return t(text, vars) },
    calls: () => n
  }
}

const doc = (id: string, extra: Partial<Doc> = {}): Doc =>
  ({ id, title: '', ...extra }) as Doc

/* ------------------------------------------- one table per duplicate pane */

describe('the duplicate pane answers its fixed sentences once per language', () => {
  it('every fixed label agrees with the old inline expression', () => {
    for (const [name, tr] of languages) {
      const labels = dupeStaticLabels(tr)
      expect(labels.paneTitle, name).toBe(tr('查重'))
      expect(labels.back).toBe(tr('返回库'))
      expect(labels.dismissedHint).toBe(tr('被标为「不是重复」的那些组。列出来，就能改回去。'))
      expect(labels.errorIgnore).toBe(tr('忽略'))
      expect(labels.titleOnlyWarn).toBe(tr('仅标题相同，可能是不同文件（如多份 rebuttal）'))
      expect(labels.reasons.doi).toBe(tr(DUPE_REASON_KEY.doi))
      expect(labels.reasons.arxiv).toBe(tr(DUPE_REASON_KEY.arxiv))
      expect(labels.reasons.title).toBe(tr(DUPE_REASON_KEY.title))
      expect(labels.ignoreHint).toBe(tr('这两条不是同一篇，以后别再报了（可以撤销）'))
      expect(labels.undoIgnoreHint).toBe(tr('撤销：这一组以后还会报'))
      expect(labels.ignoreLabel).toBe(tr('不是重复'))
      expect(labels.undoIgnoreLabel).toBe(tr('撤销「不是重复」'))
      expect(labels.mergeBusy).toBe(tr('合并中…'))
      expect(labels.merge).toBe(tr('合并'))
      expect(labels.untitled).toBe(tr('(无标题)'))
      expect(labels.pdfTag).toBe(tr(' · 有PDF'))
      expect(labels.noPdfTag).toBe(tr(' · 无PDF'))
      expect(labels.keeper).toBe(tr('保留'))
      expect(labels.setKeeper).toBe(tr('设为保留'))
      expect(labels.noDuplicates).toBe(tr('没有发现重复'))
    }
  })

  it('the fixed table pays exactly one lookup per sentence', () => {
    for (const t of [zh, en]) {
      const c = counting(t)
      dupeStaticLabels(c.tr)
      expect(c.calls()).toBe(20)
    }
  })

  it('every Chinese literal it owns is a whole dictionary key', () => {
    const chinese = [...read('src/lib/dupeRowLabels.ts').matchAll(/'([^'\n]*[\u4e00-\u9fff][^'\n]*)'/g)]
      .map((m) => m[1])
    expect(chinese.length).toBeGreaterThan(10)
    for (const text of chinese) expect(keys.has(text.replace(/\\n/g, '\n')), text).toBe(true)
  })
})

describe('the five count sentences only pay for distinct numbers', () => {
  const numbers = [0, 1, 2, 3, 7, 40, 5237]
  const pairs: [string, keyof ReturnType<typeof dupeCountLines>, string][] = [
    ['head', 'head', '{n} 组 · 合并会保留最完整的一条，其余移入回收站'],
    ['dismissed', 'dismissed', '不是重复 {n} 组'],
    ['rows', 'rows', '{n} 条'],
    ['putAside', 'putAside', '看看被放下的 {n} 组'],
    ['more', 'more', '再显示 {n} 组…']
  ]

  it('agrees with the old interpolation on a number grid in both languages', () => {
    for (const [name, tr] of languages) {
      const lines = dupeCountLines(tr)
      for (const [label, method, key] of pairs) {
        for (const n of numbers) {
          expect(lines[method](n), `${name}/${label}/${n}`).toBe(tr(key, { n }))
        }
      }
    }
  })

  it('forty groups with two or three records pay for two row numbers, not forty', () => {
    for (const t of [zh, en]) {
      const c = counting(t)
      const lines = dupeCountLines(c.tr)
      for (let group = 0; group < 40; group++) lines.rows(group % 2 ? 2 : 3)
      lines.head(40)
      lines.dismissed(4)
      lines.putAside(4)
      lines.more(37)
      // rows(2), rows(3) and one lookup for each of the other four sentences
      expect(c.calls()).toBe(6)
    }
  })
})

describe('one answer per duplicate row, shared with the recycle bin', () => {
  const rows = [
    doc('a', { title: 'Fusion-Mamba', localPdf: '/papers/a.pdf' }),
    doc('b', { title: 'A very long paper title that clips', localPdf: undefined }),
    doc('c', { title: '', localPdf: '/papers/c.pdf' })
  ]

  it('the hint, title and PDF tag agree with the old inline expressions', () => {
    for (const [name, tr] of languages) {
      const labels = dupeStaticLabels(tr)
      const cache = createDupeRowLabelCache(labels, tr)
      for (const d of rows) {
        const row = cache.row(d)
        expect(row.hint, `${name}/${d.id}`).toBe(trashOpenHint(d, tr))
        expect(row.hint).toBe(tr(
          d.localPdf ? '{title}　点一下打开 PDF' : '{title}　没有本地文件，点一下看详情',
          { title: d.title ?? '' }
        ))
        expect(row.title).toBe(d.title || tr('(无标题)'))
        expect(row.pdfTag).toBe(tr(d.localPdf ? ' · 有PDF' : ' · 无PDF'))
      }
    }
  })

  it('the clipped metadata line and its whole sentence come from the reader fields', () => {
    for (const [name, tr] of languages) {
      const labels = dupeStaticLabels(tr)
      const cache = createDupeRowLabelCache(labels, tr)
      const detailed = doc('d', {
        title: 'Fusion-Mamba',
        authors: [{ first_name: 'Yunhang', last_name: 'Shen' }],
        year: 2024,
        source: 'A very long journal name that clips in a narrow pane'
      })
      expect(cache.row(detailed).meta).toBe(
        'Shen 2024 · A very long journal name that clips in a narrow pane' + labels.noPdfTag
      )
      expect(cache.row(rows[1]).meta).toBe(labels.noPdfTag)
      expect(cache.row(detailed).whole).toBe(`${detailed.title} · ${cache.row(detailed).meta}`)
      expect(cache.row(rows[0]).whole).toBe(`${rows[0].title} · ${cache.row(rows[0]).meta}`)
      expect(cache.row(rows[2]).whole.startsWith(tr('(无标题)')), name).toBe(true)
    }
  })

  it('a row answers once and a repeat answer costs no lookup at all', () => {
    for (const t of [zh, en]) {
      const c = counting(t)
      const cache = createDupeRowLabelCache(dupeStaticLabels(t), c.tr)
      cache.row(rows[0])
      expect(c.calls()).toBe(1)
      for (let pass = 0; pass < 3; pass++) {
        for (const d of rows) cache.row(d)
      }
      // one hint per distinct row: the title and PDF tag come from the
      // language table, not from a second dictionary lookup per row
      expect(c.calls()).toBe(rows.length)
      expect(cache.row(rows[1])).toBe(cache.row(rows[1]))
    }
  })

  it('a renamed document is a new object and gets a new answer', () => {
    const cache = createDupeRowLabelCache(dupeStaticLabels(zh), zh)
    const before = cache.row(rows[0])
    const renamed = doc('a', { title: 'A New Title', localPdf: '/papers/a.pdf' })
    expect(cache.row(renamed).hint).toBe(trashOpenHint(renamed, zh))
    expect(cache.row(rows[0])).toBe(before)
  })
})

/* ------------------------------------------------- the scoped fallback gate */

type Row = Record<string, unknown> & { id: string; docId: string }

const row = (id: string, docId: string, extra: Record<string, unknown> = {}): Row =>
  ({ id, docId, rects: [{ x: 1, y: 2 }], pos: [3, 4], ...extra })

function grid(docId: string): Row[] {
  return [
    row('1', 'other', { pos: [1] }),
    row('2', docId, { color: 'yellow' }),
    row('3', 'other'),
    row('4', docId, { note: 'kept' }),
    row('5', 'other', { rects: [{ x: 9 }] })
  ]
}

/** The production table is typed Annotation[]; the shape grid only needs
 *  the fields the two write gates actually look at. */
const asRows = (rows: Row[]): Annotation[] => rows as unknown as Annotation[]
const fast = (before: Row[], after: Row[], index: AnnotationRowIndex, docId: string) =>
  scopedFallbackChanged(asRows(before), asRows(after), index, docId)

describe('the scoped fallback answers changed without a second whole-table walk', () => {
  it('agrees with the whole-table guard on a shape grid', () => {
    const before = grid('paper')
    const index: AnnotationRowIndex = annotationRowIndex(asRows(before))
    const shapes: Row[][] = [
      before,
      before.slice(),
      before.map((r) => ({ ...r })),
      before.map((r) => (r.id === '2' ? { ...r, color: 'cyan' } : r)),
      before.map((r) => (r.id === '4' ? { ...r, pos: [3, 5] } : r)),
      before.filter((r) => r.id !== '2'),
      [...before, row('6', 'paper')],
      before.slice().reverse()
    ]
    for (const [i, after] of shapes.entries()) {
      const answer = fast(before, after, index, 'paper')
      const old = annotationTableChanged(before, after)
      // A null answer means "ask the whole-table guard", so the wired door
      // still gives the old answer; a non-null one must equal it exactly.
      expect(answer === null ? old : answer, `shape ${i}`).toBe(old)
    }
  })

  it('the pure-mutator shape takes the fast path for every kind of edit', () => {
    const before = grid('paper')
    const index = annotationRowIndex(asRows(before))
    const edits: [Row[], boolean | null][] = [
      [before.slice(), false],
      [before.map((r) => (r.id === '2' ? { ...r, color: 'cyan' } : r)), true],
      // An answer that rebuilt a row outside the paper breaks the purity
      // contract, so the narrow rule declines and the old guard decides.
      [before.map((r) => (r.id === '1' ? { ...r, color: 'cyan' } : r)), null],
      [before.filter((r) => r.id !== '2'), true],
      [[...before, row('6', 'paper')], true]
    ]
    for (const [after, expected] of edits) {
      expect(fast(before, after, index, 'paper')).toBe(expected)
    }
  })

  it('a mutator that rebuilt rows outside the paper asks for the old guard', () => {
    const before = grid('paper')
    const index = annotationRowIndex(asRows(before))
    const rebuilt = before.map((r) => ({ ...r }))
    expect(fast(before, rebuilt, index, 'paper')).toBeNull()
    expect(annotationTableChanged(before, rebuilt)).toBe(false)
  })

  it('a stale index or an unknown paper cannot misreport a write', () => {
    const before = grid('paper')
    const stale = annotationRowIndex(asRows(before.slice(0, 2)))
    const changed = before.map((r) => (r.id === '4' ? { ...r, note: 'edited' } : r))
    expect(fast(before, changed, stale, 'paper')).toBeNull()
    expect(fast(before, changed, annotationRowIndex(asRows(before)), 'unknown')).toBeNull()
    const scrambled = new Map<string, number[]>([['paper', [3, 1, 1, 99]]])
    const answer = fast(before, changed, scrambled, 'paper')
    const old = annotationTableChanged(before, changed)
    expect(answer === null ? old : answer).toBe(old)
  })

  it('the caller still owns the null answer and the array check', () => {
    const store = read('electron/main/store.ts')
    expect(store).toContain('scopedFallbackChanged(')
    expect(store).toContain("from '../../shared/annotationScope'")
    expect(store).toContain('if (Array.isArray(next)) {')
    expect(store).toContain("if (!Array.isArray(next)) throw new Error('标注列表格式不正确，原文件未被替换。')")
    expect(store).toContain('? annotationTableChanged(current, next)')
    expect(read('shared/annotationScope.ts')).toContain('export function scopedFallbackChanged(')
  })
})

/* ------------------------------------------------------------ wiring / CSS */

describe('the pane, the whitelist and the touch surface stay wired', () => {
  it('the duplicate pane reads all three tables and no per-row translator calls', () => {
    const pane = read('src/components/DupesView.tsx')
    expect(pane).toContain("from '../lib/dupeRowLabels'")
    expect(pane).toContain('const t = useI18n()')
    for (const needle of [
      'const labels = useMemo(() => dupeStaticLabels(t), [t])',
      'const counts = useMemo(() => dupeCountLines(t), [t])',
      'const rowLabels = useMemo(() => createDupeRowLabelCache(labels, t), [labels, t])',
      'const row = rowLabels.row(d)',
      'title={row.hint}',
      'aria-label={row.hint}',
      'aria-describedby={metaId}',
      'className="n" title={row.meta}',
      '<span className="sr-only" id={metaId}>{row.whole}</span>',
      '<div className="empty" role="status">',
      'className="pane-head-stat" title={headStat}',
      'className="pane-warn" title={titleOnlyWarn}'
    ]) expect(pane, needle).toContain(needle)
    expect(pane).not.toContain('REASON_KEY')
    // The empty state's two sentences stay inline on purpose: their own
    // accessibility guard names them verbatim.
    expect(pane).toContain("t('这些组都被标为「不是重复」了。')")
    expect(pane).toContain("t('看看被放下的 {n} 组', { n: put.length })")
    expect(read('tsconfig.node.json')).toContain('"src/lib/dupeRowLabels.ts"')
  })

  it('the result title joins the height-only coarse-pointer group', () => {
    const css = read('src/styles/first-run.css')
    const group = css.slice(css.indexOf('.paper-tab-label,'), css.indexOf('.pdf-bar,\n  .ann-box {'))
    expect(group).toContain('.ft-title,')
    expect(group).toContain('.ft-hit,')
    expect(group).toContain('min-height: 44px')
    expect(group).not.toContain('min-width: 44px')
    expect(read('src/components/FullTextView.tsx')).toContain("className={'ft-title' + (d ? '' : ' is-gone')}")
    expect(read('src/components/RefsView.tsx')).toContain("className={'ft-title' + (d ? '' : ' is-gone')}")
  })
})
