/**
 * This round's surfaces: derived chrome that only changes with its own input,
 * busy states that share one rule, a trust guard that trusts its snapshot
 * identity instead of a clock, and two bounded answers that used to sort or
 * scan the whole list.
 *
 * The pure rules are checked against the exact expressions they replaced, so
 * a "refactor" that quietly changes a tooltip, a badge or a summary fails
 * here rather than in a smoke run hours later. The rest are source-level
 * wiring guards for the CSS / ARIA / memo half of the same change.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))

import {
  columnPickerIndex,
  savedViewTitle,
  savedViewTitles
} from '../src/lib/columnPickerFacts'
import { CITE_STYLES, citeStyleOptions, type CiteStyle } from '../src/lib/cite'
import { COLUMNS, COL_BY_KEY, type ColKey } from '../src/lib/columns'
import { searchBoxTitle } from '../src/lib/recentSearches'
import { skipReasonLine } from '../src/lib/skipNames'
import { budgetWords, fullTextStatusLines } from '../src/lib/fullTextStatusLines'
import { detailsFormBaseline, detailsFormDirty } from '../src/lib/detailsForm'
import { updateBusy } from '../src/lib/updateText'
import { pdfGuardCacheHit } from '../shared/pdfGuardCache'
import { slowestIpc, type IpcTimingRecord } from '../electron/main/ipc/timing'
import { annotateNearGroups, groupHitsByDocId, hasNearHit } from '../src/lib/hitGroups'
import { makeTranslator, translatedKeys, type Translator } from '../src/lib/i18n'
import { FULL_TEXT_ALL_PAGES, type Doc, type FtStatus, type SavedView, type UpdateState } from '../shared/types'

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

const zh = makeTranslator('zh')
const en = makeTranslator('en')
const KEYS = new Set(translatedKeys())

const doc = (id: string, title: string): Doc => ({ id, title } as Doc)
const hit = (docId: string, near?: boolean) => ({ docId, page: 1, near } as { docId: string; page: number; near?: boolean })

describe('the column card answers its two derived questions once', () => {
  it('columnPickerIndex agrees with includes and indexOf on every layout', () => {
    for (const cols of [
      [], ['title'], ['star', 'title', 'year'],
      ['title', 'title'], [...COLUMNS.map((c) => c.key)]
    ] as ColKey[][]) {
      const index = columnPickerIndex(cols)
      for (const c of COLUMNS) {
        const i = index.get(c.key) ?? -1
        expect(i).toBe(cols.indexOf(c.key))
        expect(i >= 0).toBe(cols.includes(c.key))
      }
      expect(index.size).toBe(new Set(cols).size)
    }
  })

  it('savedViewTitle agrees with the old inline template in both languages', () => {
    const views: SavedView[] = [
      { id: 'a', name: '阅读视图', cols: [] },
      { id: 'b', name: 'Review', cols: ['title', 'authors', 'year'] },
      { id: 'c', name: '旧配置', cols: ['title', 'not-a-column'] }
    ]
    for (const t of [zh, en]) {
      for (const v of views) {
        const old = `${v.name} · ${v.cols
          .map((k) => t(COL_BY_KEY.get(k as ColKey)?.label || 'PDF'))
          .join(' · ')}`
        expect(savedViewTitle(v, t)).toBe(old)
      }
    }
    expect(en(savedViewTitle(views[1]!, en) === '' ? '' : 'PDF')).toBe('PDF')
    expect(savedViewTitle(views[1]!, en)).toContain('Title')
    expect(savedViewTitle(views[2]!, en)).toContain('PDF')
  })

  it('savedViewTitles answers once per id and keeps the last duplicate', () => {
    const views: SavedView[] = [
      { id: 'x', name: 'One', cols: ['title'] },
      { id: 'x', name: 'Two', cols: ['year'] }
    ]
    const titles = savedViewTitles(views, zh)
    expect(titles.size).toBe(1)
    expect(titles.get('x')).toBe(savedViewTitle(views[1]!, zh))
    expect(titles.get('missing')).toBeUndefined()
  })

  it('the picker memoises both answers and no longer scans cols per row', () => {
    const picker = read('src/components/ColumnPicker.tsx')
    expect(picker).toContain('const colIndex = useMemo(() => columnPickerIndex(cols), [cols])')
    expect(picker).toContain('const viewTitles = useMemo(() => savedViewTitles(views, t), [views, t])')
    expect(picker).toContain('const i = colIndex.get(c.key) ?? -1')
    expect(picker).toContain('title={viewTitles.get(v.id)}')
    expect(picker).not.toContain('cols.indexOf(c.key)')
    expect(picker).toContain('const lastOne = on && cols.length === 1')
  })
})

describe('three translated labels leave the render body', () => {
  it('searchBoxTitle is the exact old two-key sentence', () => {
    for (const t of [zh, en]) {
      expect(searchBoxTitle(t)).toBe(
        t('标题、作者、期刊、引用键、DOI、摘要、类型、关键词、标签，以及这篇上写的本地笔记') +
        ' · ' + t('聚焦后按 ↓ 选最近用过的搜索词')
      )
    }
    expect(searchBoxTitle(en)).toContain('recent')
    for (const key of [
      '标题、作者、期刊、引用键、DOI、摘要、类型、关键词、标签，以及这篇上写的本地笔记',
      '聚焦后按 ↓ 选最近用过的搜索词'
    ]) expect(KEYS.has(key)).toBe(true)
  })

  it('citeStyleOptions is the old option list with translated labels', () => {
    for (const t of [zh, en]) {
      expect(citeStyleOptions(t)).toEqual(
        CITE_STYLES.map((c) => ({ key: c.key, label: t(c.label), sample: c.sample }))
      )
    }
    expect(citeStyleOptions(zh)).toHaveLength(CITE_STYLES.length)
    expect(citeStyleOptions(en)[5]!.label).toBe('BibTeX entry')
  })

  it('skipReasonLine is the old chip text once, in both languages', () => {
    const s = { name: 'scan-0042.pdf', why: '没有文本层（扫描件）' }
    for (const t of [zh, en]) {
      expect(skipReasonLine(s, t)).toBe(`${s.name} · ${t(s.why)}`)
    }
    expect(skipReasonLine(s, en)).toBe('scan-0042.pdf · No text layer (scanned)')
    const view = read('src/components/FullTextView.tsx')
    expect(view).toContain('const line = skipReasonLine(s, t)')
    expect(view).toContain('title={line}')
  })

  it('the toolbar and settings sheet hang the labels off t', () => {
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).toContain('const citeOptions = useMemo(() => citeStyleOptions(t), [t])')
    expect(toolbar).toContain('searchBoxTitle(t, p.view.kind, p.scope)')
    expect(toolbar).toContain('[t, p.view.kind, p.scope]')
    expect(toolbar).toContain('title={searchTitle}')
    expect(toolbar).toContain('{citeOptions.map((c) => (')
    expect(toolbar).not.toContain('{CITE_STYLES.map(')
    expect(read('src/components/Settings.tsx'))
      .toContain('const shortcuts = useMemo(() => shortcutRows(t), [t])')
  })
})

describe('the full-text pane shares one memo for its three long sentences', () => {
  const status = (over: Partial<FtStatus> = {}): FtStatus => ({
    indexed: 12, total: 30, building: false, done: 30, pages: FULL_TEXT_ALL_PAGES,
    bytes: 4096, skipped: [], ...over
  })
  const statuses: (FtStatus | null)[] = [
    null,
    status(),
    status({ pages: 3, indexed: 7 }),
    status({ legacy: true }),
    status({ voided: 'budget', voidedPages: 3, pages: 8 }),
    status({ voided: 'format' })
  ]
  /** The old render-body expressions, kept only as value oracles. */
  const oldReason = (s: FtStatus | null, t: Translator): string =>
    s?.voided === 'budget'
      ? t('「每篇索引页数」从「{from}」改成了「{to}」：按旧范围读出来的索引对不上新的范围，所以作废了。不是更新弄丢的，是你刚改的——把设置改回去，或者重建一遍。', {
        from: budgetWords(s.voidedPages ?? FULL_TEXT_ALL_PAGES, t),
        to: budgetWords(s.pages, t)
      })
      : s?.legacy
        ? t('这次更新改进了索引的存放方式，中途停下半次还能接着建，不用从头再来。旧索引读不了，重建一遍就好。')
        : t('建索引会读一遍本地 PDF 的正文，几千篇要几分钟——中途可以停，下次会接着读。')
  const oldStat = (s: FtStatus | null, t: Translator): string =>
    s
      ? t('已索引 {indexed} / {total} 篇 · 每篇{budget}', {
        indexed: s.indexed, total: s.total, budget: budgetWords(s.pages, t)
      })
      : t('索引状态还没读到')
  const oldBudget = (s: FtStatus | null, everyPage: boolean, t: Translator): string =>
    everyPage
      ? t('默认读完整篇 PDF，正文、参考文献和附录都在搜索范围内。')
      : t('当前只取每篇的{budget}：标题、作者、摘要和引言开头，正文后面的部分还读不到。要搜整篇，去「设置 ▸ 全文检索」把「每篇索引页数」填「全部」。', {
        budget: budgetWords(s?.pages ?? 3, t)
      })

  it('answers all three sentences exactly as the old body did', () => {
    for (const t of [zh, en]) {
      for (const s of statuses) {
        const lines = fullTextStatusLines(s, t)
        expect(lines.indexReason).toBe(oldReason(s, t))
        expect(lines.indexStat).toBe(oldStat(s, t))
        expect(lines.budgetReason).toBe(oldBudget(s, lines.everyPage, t))
      }
    }
    expect(fullTextStatusLines(null, zh).everyPage).toBe(true)
    expect(fullTextStatusLines(status({ pages: 3 }), zh).everyPage).toBe(false)
  })

  it('the English sentences really are English and the keys are in the dictionary', () => {
    const lines = fullTextStatusLines(status({ pages: 3, voided: 'budget', voidedPages: 8 }), en)
    expect(lines.indexStat).toContain('pages')
    expect(lines.indexReason).toContain('index built for the old range')
    expect(lines.budgetReason).toContain('Settings')
    for (const key of ['全文', '前 {budget} 页', '索引状态还没读到']) expect(KEYS.has(key)).toBe(true)
  })

  it('the pane uses the shared memo and keeps the clipped head tooltip', () => {
    const view = read('src/components/FullTextView.tsx')
    expect(view).toContain('const statusLines = useMemo(() => fullTextStatusLines(status, t), [status, t])')
    expect(view).toContain('const { everyPage, indexReason, indexStat, budgetReason } = statusLines')
    expect(view).toContain('className="pane-head-stat" title={indexStat}')
    expect(view).not.toContain('function budgetWords(')
  })
})

describe('the metadata dirty check does not rebuild the saved side per keystroke', () => {
  const base: Doc = {
    id: 'd', title: 'Fusion-Mamba', year: 2024, source: 'CVPR',
    citation_key: 'shen2024fusion', identifiers: { doi: '10.1/x' },
    abstract: 'abstract', volume: '1', issue: '2', pages: '3-9',
    publisher: 'IEEE', url: 'https://example.org', keywords: ['detection', 'mamba'],
    authors: [{ last_name: 'Shen', first_name: 'Yunhang' }, { last_name: 'Li' }],
    localPdf: undefined
  } as unknown as Doc

  /** The old saved-side reads, kept only as a value oracle. */
  const oldBaseline = (d: Doc) => ({
    title: d.title ?? '',
    authors: (d.authors ?? [])
      .map((a) => [a.last_name, a.first_name].filter(Boolean).join(', '))
      .filter(Boolean).join('; '),
    year: d.year != null ? String(d.year) : '',
    source: d.source ?? '',
    citation_key: d.citation_key ?? '',
    doi: d.identifiers?.doi ?? d.doi ?? '',
    abstract: d.abstract ?? '',
    volume: d.volume ?? '',
    issue: d.issue ?? '',
    pages: d.pages ?? '',
    publisher: d.publisher ?? '',
    url: d.url ?? '',
    keywords: (d.keywords ?? []).join(', ')
  })
  const oldDirty = (form: ReturnType<typeof oldBaseline>, d: Doc, fieldDirty: boolean): boolean => {
    const b = oldBaseline(d)
    return form.title !== b.title || form.authors !== b.authors || form.year !== b.year ||
      form.source !== b.source || form.citation_key !== b.citation_key || form.doi !== b.doi ||
      form.abstract !== b.abstract || form.volume !== b.volume || form.issue !== b.issue ||
      form.pages !== b.pages || form.publisher !== b.publisher || form.url !== b.url ||
      form.keywords !== b.keywords || fieldDirty
  }

  it('baseline matches the old reads on a full record, an empty record and a doi fallback', () => {
    for (const d of [base, { id: 'x' } as Doc, { id: 'y', doi: '10.2/y' } as Doc]) {
      expect(detailsFormBaseline(d)).toEqual(oldBaseline(d))
    }
  })

  it('dirty agrees with the old expression for every single field edit', () => {
    const b = detailsFormBaseline(base)
    const fields = Object.keys(b) as (keyof typeof b)[]
    for (const field of fields) {
      const form = { ...b, [field]: b[field] + ' edited' }
      expect(detailsFormDirty(form, b, false)).toBe(oldDirty(form, base, false))
      expect(detailsFormDirty(form, b, false)).toBe(true)
    }
    expect(detailsFormDirty(b, b, false)).toBe(false)
    expect(detailsFormDirty(b, b, true)).toBe(true)
    expect(detailsFormDirty({ ...b, type: 'book' } as typeof b, b, false)).toBe(false)
  })

  it('the panel memoises the baseline on the document alone', () => {
    const panel = read('src/components/DetailsPanel.tsx')
    expect(panel).toContain('const baseline = useMemo(() => detailsFormBaseline(doc), [doc])')
    expect(panel).toContain('() => detailsFormDirty(form, baseline, fieldDirty)')
    expect(panel).toContain('[form, baseline, fieldDirty]')
    expect(panel).toContain('function formFromDoc(doc: Doc)')
    expect(panel).toContain('...detailsFormBaseline(doc)')
    expect(panel).not.toContain('authorsToText(doc)')
  })
})

describe('busy controls say so through one rule', () => {
  it('updateBusy names exactly the two phases the disabled gate used', () => {
    const phases: UpdateState['phase'][] = [
      'idle', 'checking', 'available', 'not-available', 'downloading',
      'downloaded', 'error', 'unsupported'
    ]
    for (const phase of phases) {
      const upd = { phase } as UpdateState
      expect(updateBusy(upd)).toBe(!!upd && ['checking', 'downloading'].includes(upd.phase))
    }
    expect(updateBusy(null)).toBe(false)
    expect(updateBusy(undefined)).toBe(false)
  })

  it('the settings sheet, the toolbar menu and the two build panes are wired', () => {
    const settings = read('src/components/Settings.tsx')
    expect(settings).toContain('aria-busy={syncBusy || undefined}')
    expect(settings).toContain('disabled={updAction.disabled}')
    expect(settings).toContain('aria-busy={updAction.disabled || undefined}')
    expect(read('src/components/Toolbar.tsx')).toContain('disabled: updateActionFor(p.upd).disabled,')
    for (const [file, needle] of [
      ['src/components/FullTextView.tsx', 'aria-busy={building || undefined}'],
      ['src/components/RefsView.tsx', 'aria-busy={building || undefined}'],
      ['src/components/RefsView.tsx', 'aria-busy={stopping || undefined}']
    ] as const) expect(read(file)).toContain(needle)
    expect(read('src/lib/hooks/useLibraryNotes.ts')).toContain('useSyncExternalStore')
  })

  it('coarse pointers get 44px on the controls that still declared 26px', () => {
    const css = read('src/styles/first-run.css')
    const block = css.slice(css.indexOf('@media (pointer: coarse)'))
    for (const selector of [
      '.pane-head-btn', '.row-menu-item', '.ft-more', '.col-views .ol-row-open',
      '.notes-row-open', '.cite-open',
      '.pane-error-actions button', 'button.ol-row',
      '.trash-doc-actions button', '.trash-list .trash-row button',
      '.folders .ft-more-pager .ft-empty-action'
    ]) expect(block).toContain(selector)
    expect(block).toContain('min-height: 44px')
    expect(block).toContain('min-width: 44px')
    expect(codeOnly(read('src/styles/panes.css'))).toContain('.pane-head-btn')
  })
})

describe('a stamp-checked snapshot needs no TTL', () => {
  it('pdfGuardCacheHit agrees with the clock-free half of the old guard', () => {
    const lib = { docs: [] }
    const allowed = (p: string) => p.length > 0
    const cache = { lib, pdfDir: 'C:/pdfs', allowed }
    expect(pdfGuardCacheHit(cache, lib, 'C:/pdfs')).toBe(allowed)
    expect(pdfGuardCacheHit(cache, { docs: [] }, 'C:/pdfs')).toBeNull()
    expect(pdfGuardCacheHit(cache, lib, 'D:/other')).toBeNull()
    expect(pdfGuardCacheHit(null, lib, 'C:/pdfs')).toBeNull()
    expect(pdfGuardCacheHit(undefined, lib, 'C:/pdfs')).toBeNull()
    expect(pdfGuardCacheHit(cache, null, 'C:/pdfs')).toBeNull()
  })

  it('the main process asks the pure rule and keeps the trust boundary', () => {
    const src = read('electron/main/ipc/system.ts')
    expect(src).toContain('pdfGuardCacheHit(pdfGuardCache, lib, cfg.pdfDir)')
    expect(src).toContain('pdfGuardCache = { lib, pdfDir: cfg.pdfDir, allowed }')
    expect(src).toContain('canServePdf({ candidate: p, roots, knownSet })')
    expect(src).not.toContain('PDF_GUARD_TTL_MS')
    expect(src).not.toContain('Date.now()')
  })
})

describe('two bounded answers replace a whole-list pass', () => {
  const record = (channel: string, syncMs: number): IpcTimingRecord => ({
    channel, syncMs, totalMs: syncMs, settled: 'sync'
  })
  const oldSlowest = (list: readonly IpcTimingRecord[], n: number) =>
    [...list].sort((a, b) => b.syncMs - a.syncMs).slice(0, n)
      .map((r) => ({ channel: r.channel, syncMs: r.syncMs, settled: r.settled }))

  it('slowestIpc matches the stable sort on ties, negatives and short lists', () => {
    const list = [
      record('a', 3), record('b', 9), record('c', 9), record('d', 0),
      record('e', 12.5), record('f', 3), record('g', -1)
    ]
    for (const n of [0, 1, 2, 3, 8, 20]) expect(slowestIpc(list, n)).toEqual(oldSlowest(list, n))
    for (let seed = 1; seed <= 20; seed++) {
      const xs = Array.from({ length: 40 }, (_, i) =>
        record('ch' + i, ((i * seed * 7) % 11) - 5))
      for (const n of [1, 4, 8]) expect(slowestIpc(xs, n)).toEqual(oldSlowest(xs, n))
    }
    expect(slowestIpc([], 8)).toEqual([])
  })

  it('the summary uses the bounded answer and no longer sorts a copy', () => {
    const src = read('electron/main/ipc/timing.ts')
    expect(src).toContain('const slowest = slowestIpc(list, 8)')
    expect(src).toContain('export function slowestIpc(')
    expect(src).not.toContain('.sort((a, b) => b.syncMs - a.syncMs)')
  })

  it('hasNearHit and annotateNearGroups agree with the per-row some', () => {
    const index = new Map<string, Doc>([['a', doc('a', 'Alpha')], ['b', doc('b', 'Beta')]])
    const hits = [hit('a'), hit('b'), hit('a', true), hit('gone')]
    const groups = groupHitsByDocId(hits, index)
    for (const g of groups) expect(hasNearHit(g.hs)).toBe(g.hs.some((h) => h.near))
    expect(annotateNearGroups(groups).map((g) => g.near)).toEqual([true, false, false])
    expect(annotateNearGroups(groups).map((g) => g.id)).toEqual(groups.map((g) => g.id))
    expect(groups.every((g) => !('near' in g))).toBe(true)
    expect(hasNearHit([])).toBe(false)
  })

  it('both panes annotate in their groups memo and read the answer in JSX', () => {
    for (const file of ['src/components/FullTextView.tsx', 'src/components/RefsView.tsx']) {
      const src = read(file)
      expect(src).toContain('annotateNearGroups(groupHitsByDocId(')
      expect(src).toContain('{near ? (')
      expect(src).not.toContain('.some((h) => h.near)')
    }
  })
})

describe('the new pure rules are in the node typecheck whitelist', () => {
  it('tsconfig.node.json lists every module a test imports', () => {
    const cfg = read('tsconfig.node.json')
    for (const file of [
      'src/lib/columnPickerFacts.ts',
      'src/lib/detailsForm.ts',
      'src/lib/fullTextStatusLines.ts'
    ]) expect(cfg).toContain(`"${file}"`)
    expect(cfg).toContain('"shared/**/*.ts"')
  })
})
