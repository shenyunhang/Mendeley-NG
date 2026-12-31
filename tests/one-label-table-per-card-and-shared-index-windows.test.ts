/**
 * This round's surfaces: one label table per toolbar card, one sentence table
 * per hit catalogue, one filter for both index batch loops, and one near-match
 * window rule for both indexes. Every rule is checked value by value against
 * the exact inline expression it replaced, in both interface languages where
 * words are involved, with a counting translator where the point is how much
 * work one render costs. The rest are source-level wiring guards.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { pickIndexBatch } from '../shared/indexBatchRules'
import { sameIndexedFile, type IndexedFileStamp } from '../shared/indexedFileRules'
import { columnPickerLabels, filterMenuLabels, FILTER_ITEMS, sortMenuLabels } from '../src/lib/pickerLabels'
import { hitPercent, hitRowLabels } from '../src/lib/hitRowLabels'
import { noteRowStaticLabels } from '../src/lib/noteRowLabels'
import { isActivationKey } from '../src/lib/keyboardScope'
import { nearSpansInWindows } from '../src/lib/nearWindowRules'
import { nearSpans, wordSpans, type WordSpan } from '../src/lib/searchMatch'
import { COLUMNS, SORT_DIR_TEXT, SORT_KEYS, SORT_LABEL, type ColKey, type SortKey } from '../src/lib/columns'
import { LIST_FILTERS, type ListFilter } from '../src/lib/filters'
import { makeTranslator, type Translator } from '../src/lib/i18n'
import type { Doc } from '../shared/types'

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

function counting(t: Translator): { tr: Translator; calls: () => number } {
  let n = 0
  return {
    tr: (text, vars) => { n += 1; return t(text, vars) },
    calls: () => n
  }
}

/* ------------------------------------------------------- the three cards */

describe('one answer per toolbar card, not per row of every keystroke', () => {
  it('column labels agree with the old inline expressions in both languages', () => {
    for (const [name, tr] of languages) {
      const labels = columnPickerLabels(tr)
      for (const c of COLUMNS) {
        expect(labels.columns.get(c.key), `${name}/${c.key}`).toBe(tr(c.label || 'PDF'))
      }
      expect(labels.lastOne).toBe(tr('至少保留一列'))
      expect(labels.up).toBe(tr('上移'))
      expect(labels.down).toBe(tr('下移'))
      expect(labels.close).toBe(tr('关闭'))
      expect(labels.title).toBe(tr('列'))
      expect(labels.saveView).toBe(tr('保存为视图…'))
      expect(labels.restoreDefault).toBe(tr('恢复默认'))
      expect(labels.resetHint).toBe(tr('回到默认那几列'))
      expect(labels.views).toBe(tr('视图'))
      expect(labels.emptyViews).toBe(tr('还没有保存的视图；点「保存为视图…」把当前列顺序存下来'))
      expect(labels.deleteView).toBe(tr('删除这个视图'))
    }
  })

  it('the column card pays one lookup per column and one per static sentence', () => {
    for (const t of [zh, en]) {
      const c = counting(t)
      columnPickerLabels(c.tr)
      // The saved-view empty state is the eleventh static sentence.
      expect(c.calls()).toBe(COLUMNS.length + 11)
    }
  })

  it('filter labels agree with the old inline expressions across a count grid', () => {
    const counts = (n: number): Record<ListFilter, number> => ({
      star: n, unread: n + 1, nopdf: n * 2, cloud: 0, unfiled: -1
    })
    for (const [name, tr] of languages) {
      for (const n of [0, 1, 7, 5237]) {
        const c = counts(n)
        const labels = filterMenuLabels(c, tr)
        expect(FILTER_ITEMS.map((it) => it.key)).toEqual(LIST_FILTERS)
        for (const it of FILTER_ITEMS) {
          const row = labels.items.get(it.key)!
          expect(row.label, `${name}/${it.key}/${n}`).toBe(tr(it.label))
          expect(row.title).toBe(tr(it.title))
          expect(row.count).toBe(tr('{n} 篇', { n: c[it.key] }))
        }
        expect(labels.close).toBe(tr('关闭'))
        expect(labels.title).toBe(tr('筛选'))
        expect(labels.clear).toBe(tr('全部清除'))
      }
    }
  })

  it('sort labels agree on every key, direction and language', () => {
    for (const [name, tr] of languages) {
      for (const key of SORT_KEYS) {
        for (const dir of [1, -1] as const) {
          const sort = { key, dir }
          const labels = sortMenuLabels(sort, tr)
          const [up, down] = SORT_DIR_TEXT[key]
          const dirText = tr(dir === 1 ? up : down)
          expect(labels.dirText, `${name}/${key}/${dir}`).toBe(dirText)
          expect([...labels.rows.keys()]).toEqual(SORT_KEYS)
          for (const k of SORT_KEYS) {
            const oldTitle = k === key
              ? tr('{dir}　·　点一下反过来', { dir: dirText })
              : tr('按{label}排', { label: tr(SORT_LABEL[k]) })
            expect(labels.rows.get(k)!.label).toBe(tr(SORT_LABEL[k]))
            expect(labels.rows.get(k)!.title).toBe(oldTitle)
          }
          expect(labels.close).toBe(tr('关闭'))
          expect(labels.title).toBe(tr('排序'))
        }
      }
    }
  })

  it('the three cards hang their label tables on their own inputs', () => {
    const picker = read('src/components/ColumnPicker.tsx')
    const filter = read('src/components/FilterMenu.tsx')
    const sort = read('src/components/SortMenu.tsx')
    expect(picker).toContain('useMemo(() => columnPickerLabels(t), [t])')
    expect(filter).toContain('[counts.star, counts.unread, counts.nopdf, counts.cloud, counts.unfiled, t]')
    expect(sort).toContain('useMemo(() => sortMenuLabels(sort, t), [sort, t])')
    // no card still translates in its render body
    for (const [file, src] of [['ColumnPicker', picker], ['FilterMenu', filter], ['SortMenu', sort]] as const) {
      const body = src.slice(src.indexOf('  return ('))
      expect(body, file).not.toMatch(/\bt\('/)
    }
  })
})

/* ------------------------------------------------------------ hit panels */

/** The old inline percentage both panels computed. */
function oldPct(done: number | undefined, total: number | undefined): number {
  return total ? Math.round(((done ?? 0) / total) * 100) : 0
}

describe('the two hit catalogues share sentences, percent and the activation key', () => {
  it('hitPercent agrees with the old expression on a progress grid', () => {
    const values = [undefined, 0, 1, 3, 17, 99, 100, 101, 5237]
    for (const done of values) {
      for (const total of values) {
        expect(hitPercent(done, total), `${done}/${total}`).toBe(oldPct(done, total))
      }
    }
  })

  it('hitRowLabels agrees with the old inline sentences and caches counts', () => {
    for (const [name, tr] of languages) {
      const labels = hitRowLabels(tr)
      expect(labels.near).toBe(tr('相近'))
      expect(labels.nearTitle).toBe(tr('没有完全匹配的结果，这是按词形相近找到的'))
      expect(labels.gone).toBe(tr('这篇已不在库中'))
      expect(labels.goneTitle).toBe(tr('索引里还有这篇，库里已经没有；重建索引能清掉这些旧结果'))
      expect(labels.rebuild).toBe(tr('重建索引'))
      expect(labels.untitled).toBe(tr('(无标题)'))
      expect(labels.openPage).toBe(tr('打开这一页'))
      for (const n of [0, 1, 4, 37, 80]) {
        expect(labels.moreHits(n), `${name}/${n}`).toBe(tr('还有 {n} 处…', { n }))
        expect(labels.morePapers(n)).toBe(tr('再显示 {n} 篇…', { n }))
      }
    }
    const c = counting(en)
    const labels = hitRowLabels(c.tr)
    expect(c.calls()).toBe(8)
    labels.moreHits(4)
    labels.moreHits(4)
    labels.morePapers(80)
    labels.morePapers(80)
    expect(c.calls()).toBe(10)
  })

  it('a held key, a child control and an unrelated key are not an activation', () => {
    const row = {}, child = {}
    const cases = [
      { key: 'Enter', repeat: false, target: row, currentTarget: row, want: true },
      { key: ' ', repeat: false, target: row, currentTarget: row, want: true },
      { key: 'Enter', repeat: true, target: row, currentTarget: row, want: false },
      { key: ' ', repeat: true, target: row, currentTarget: row, want: false },
      { key: 'Enter', repeat: false, target: child, currentTarget: row, want: false },
      { key: 'ArrowDown', repeat: false, target: row, currentTarget: row, want: false },
      { key: 'Escape', repeat: true, target: child, currentTarget: row, want: false }
    ]
    for (const c of cases) expect(isActivationKey(c)).toBe(c.want)
  })

  it('both panels read the shared table and neither holds an inline near/gone sentence', () => {
    for (const file of ['src/components/FullTextView.tsx', 'src/components/RefsView.tsx']) {
      const src = read(file)
      expect(src, file).toContain('useMemo(() => hitRowLabels(t), [t])')
      expect(src, file).toContain('hitPercent(')
      expect(src, file).toContain('if (!isActivationKey(e)) return')
      expect(src, file).not.toContain("t('打开这一页')")
      expect(src, file).not.toContain("t('还有 {n} 处…'")
      expect(src, file).not.toContain('Math.round(')
    }
    const notes = read('src/components/NotesView.tsx')
    expect(notes).toContain('useMemo(() => noteRowStaticLabels(tr), [tr])')
    expect(notes).not.toContain("tr('删除这条标注')")
  })

  it('the notes pane static words match the old inline expressions', () => {
    for (const [name, tr] of languages) {
      const labels = noteRowStaticLabels(tr)
      expect(labels.missing, name).toBe(tr('(已不在库中)'))
      expect(labels.deleteHint).toBe(tr('删除这条标注'))
      expect(labels.copyLabel).toBe(tr('复制'))
      expect(labels.deleteLabel).toBe(tr('删除'))
    }
    const c = counting(en)
    noteRowStaticLabels(c.tr)
    expect(c.calls()).toBe(4)
  })
})

/* ---------------------------------------------------------- index batches */

interface BatchDoc { id: string; localPdf?: string | null }
interface Stat { mtimeMs: number; size: number }
type Stamp = IndexedFileStamp | null | undefined

/** The verbatim filter each of the two loops used before the shared rule. */
function oldPick(stats: { d: BatchDoc; st: Stat | null }[], entries: Record<string, Stamp>, strict: boolean) {
  const todo: { d: BatchDoc; st: Stat }[] = []
  const missing: BatchDoc[] = []
  const unchanged: BatchDoc[] = []
  for (const { d, st } of stats) {
    if (!st) { missing.push(d); continue }
    const prev = entries[d.id]
    if (sameIndexedFile(prev, Math.floor(st.mtimeMs), st.size, strict ? (d.localPdf as string) : undefined)) {
      unchanged.push(d)
      continue
    }
    todo.push({ d, st })
  }
  return { todo, missing, unchanged }
}

describe('both bounded batch loops ask one filter which PDFs to read', () => {
  const docs: BatchDoc[] = [
    { id: 'a', localPdf: '/p/a.pdf' },
    { id: 'b', localPdf: '/p/b.pdf' },
    { id: 'c', localPdf: '/p/c.pdf' },
    { id: 'd', localPdf: '/p/d.pdf' },
    { id: 'e' }
  ]
  const stats: (Stat | null)[] = [
    { mtimeMs: 100.9, size: 20 },
    { mtimeMs: 200, size: 40 },
    null,
    { mtimeMs: 300, size: 60 },
    { mtimeMs: 400, size: 80 }
  ]
  const tables: Record<string, Stamp>[] = [
    {},
    { a: { mtime: 100, size: 20 }, b: { mtime: 200, size: 40 } },
    { a: { mtime: 100, size: 20, file: '/p/a.pdf' }, c: { mtime: 300, size: 60 } },
    { a: { mtime: 100, size: 21 }, b: { mtime: 200, size: 40, file: '/p/old.pdf' } },
    { d: { mtime: 300, size: 60, file: '/p/d.pdf' }, e: { mtime: 400, size: 80 } }
  ]

  it('agrees with both old loops on every table, order and strictness', () => {
    for (const strict of [false, true]) {
      for (const entries of tables) {
        for (const order of [
          [0, 1, 2, 3, 4],
          [4, 3, 2, 1, 0],
          [2, 0, 3]
        ]) {
          const input = order.map((i) => ({ d: docs[i]!, st: stats[i]! }))
          expect(pickIndexBatch(input, entries, strict)).toEqual(oldPick(input, entries, strict))
        }
      }
    }
  })

  it('the rename that only the append must re-read is the one difference', () => {
    const entries = { a: { mtime: 100, size: 20, file: '/p/a.pdf' } }
    const input = [{ d: { id: 'a', localPdf: '/p/renamed.pdf' }, st: { mtimeMs: 100, size: 20 } }]
    expect(pickIndexBatch(input, entries, false).unchanged).toHaveLength(1)
    expect(pickIndexBatch(input, entries, true).todo).toHaveLength(1)
  })

  it('both loops wire the shared rule, and an append now honours a stop', () => {
    const full = read('electron/main/fulltext.ts')
    expect(full).toContain('pickIndexBatch(stats, fresh.entries, false)')
    expect(full).toContain('pickIndexBatch(stats, m.entries, true)')
    expect(full).toContain('progress.done += missing.length + unchanged.length')
    expect((full.match(/if \(cancelled\) break/g) ?? [])).toHaveLength(2)
    expect(full).toContain('if (building || busy) cancelled = true')
    // One declaration, one reset at the start of a build, one after its own
    // write, and one after the append's applyDeferred.
    expect((full.match(/cancelled = false/g) ?? [])).toHaveLength(4)
    // The append's deferred clear is inside a try whose finally owns the
    // busy flag, so a throw in the drain cannot leave the index busy forever.
    expect(full.slice(full.indexOf('clearedWhileAdding = await applyDeferred()')))
      .toMatch(/finally \{[\s\S]{0,240}busy = false/)
  })
})

/* ----------------------------------------------------------- near windows */

/** The verbatim window rule both indexes carried in their own closure. */
function oldNearIn(text: string, anchors: string[], needle: string): WordSpan[] | null {
  const WINDOW_BEFORE = 160
  const WINDOW_AFTER = 200
  const MAX_WINDOWS_PER_DOC = 12
  const tried = new Set<number>()
  for (const a of anchors) {
    let from = 0
    let used = 0
    for (;;) {
      const i = text.indexOf(a, from)
      if (i < 0 || used >= MAX_WINDOWS_PER_DOC) break
      used++
      from = i + Math.max(1, a.length)
      const windowFrom = Math.max(0, i - WINDOW_BEFORE)
      if (tried.has(windowFrom)) continue
      tried.add(windowFrom)
      const windowTo = Math.min(text.length, i + WINDOW_AFTER)
      const spans = wordSpans(text.slice(windowFrom, windowTo)).map((s) => ({ ...s, at: s.at + windowFrom }))
      const near = nearSpans(spans, needle)
      if (near?.length) return near
    }
  }
  return null
}

describe('both near fallbacks cut the same windows', () => {
  const texts = [
    '',
    'attention is all you need',
    'the qwen3 model and the qwen3.5 model both use attention',
    'qwen '.repeat(60) + 'attention',
    'a '.repeat(300) + 'fusion mamba detection ' + 'z '.repeat(300),
    '参考文献 qwen3.5 里提到了 attention is all you need 这段'
  ]
  const anchorSets = [
    [], ['qwen'], ['attention', 'model'], ['a'], ['fusion', 'attention', 'zz']
  ]
  const needles = ['qwen attention', 'attention', 'fusion mamba detection', 'qwen3.5', 'nothing like this']

  it('agrees span by span with the two old inline rules', () => {
    for (const text of texts) {
      for (const anchors of anchorSets) {
        for (const needle of needles) {
          const label = `${text.slice(0, 20)}/${anchors.join(',')}/${needle}`
          expect(nearSpansInWindows(text, anchors, needle), label).toEqual(oldNearIn(text, anchors, needle))
        }
      }
    }
  })

  it('both indexes call the shared rule with their own anchors', () => {
    expect(read('electron/main/fulltext.ts')).toContain('nearSpansInWindows(piece, anchors, needle)')
    expect(read('electron/main/refsindex.ts')).toContain('nearSpansInWindows(hay, anchors, needle)')
    const rule = read('src/lib/nearWindowRules.ts')
    expect(rule).toContain('NEAR_WINDOW_BEFORE = 160')
    expect(rule).toContain('NEAR_WINDOW_AFTER = 200')
    expect(rule).toContain('MAX_NEAR_WINDOWS_PER_DOC = 12')
  })
})

/* ------------------------------------------------------- visual / dictionary */

describe('the touch list, the tooltip and the standing conventions stay put', () => {
  it('the scope select joins the height-only coarse-pointer group', () => {
    const css = read('src/styles/first-run.css')
    const group = css.slice(css.indexOf('.paper-tab-label,'), css.indexOf('.pdf-bar,\n  .ann-box {'))
    expect(group).toContain('.search-wrap > .scope-select')
    expect(group).toContain('.cite-box select')
    expect(group).toContain('min-height: 44px')
    expect(group).not.toContain('min-width: 44px')
  })

  it('the dangerous batch action explains that the bin is recoverable', () => {
    const app = readAppSource(read)
    expect(app).toContain("title={translator('移入回收站后仍可在回收站里恢复，会先问一下')}")
    expect(read('src/lib/i18n.ts')).toContain("'移入回收站后仍可在回收站里恢复，会先问一下':")
    expect(en('移入回收站后仍可在回收站里恢复，会先问一下')).not.toMatch(/[\u4e00-\u9fff]/)
    expect(zh('移入回收站后仍可在回收站里恢复，会先问一下'))
      .toBe('移入回收站后仍可在回收站里恢复，会先问一下')
  })

  it('the default page budget no longer falls back to a stale literal', () => {
    const lines = read('src/lib/fullTextStatusLines.ts')
    expect(lines).toContain('budgetWords(status?.pages ?? DEFAULT_FT_PAGES, t)')
    expect(lines).not.toContain('?? 3,')
  })

  it('the import head line is one answer for text and tooltip', () => {
    const view = read('src/components/ImportView.tsx')
    expect(view).toContain('title={headStat} role="status" aria-live="off">{headStat}</span>')
    expect(view).toContain('const headStat = useMemo(')
  })

  it('the trashed-paper pane reuses the details form rules', () => {
    const panel = read('src/components/TrashedDocPanel.tsx')
    expect(panel).toContain('detailsAuthorsText(doc)')
    expect(panel).toContain('detailsDoi(doc)')
    expect(panel).not.toContain(".join('; ')")
  })

  it('new pure rules are in the node project whitelist', () => {
    const cfg = JSON.parse(read('tsconfig.node.json'))
    for (const f of ['src/lib/pickerLabels.ts', 'src/lib/hitRowLabels.ts', 'src/lib/nearWindowRules.ts']) {
      expect(cfg.include, f).toContain(f)
    }
  })
})
