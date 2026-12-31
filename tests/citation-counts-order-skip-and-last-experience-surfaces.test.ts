/**
 * A refresh that pushes one count row per paper must not re-sort the library,
 * and the last four controls that were missing a rule their siblings already
 * have now share that rule.
 *
 * These cases hold the pure answers value for value and pin each wiring point
 * so a later edit cannot quietly drop one of them again. No browser, no
 * Electron window: the source-string checks are the same shape as the other
 * guard suites in tests/.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { createLibraryOrderCache, countsAffectSort } from '../src/lib/libraryOrder'
import { createActionGuard } from '../src/lib/actionGuard'
import { mergeCitationCountRow, sameCitationCountEntry } from '../shared/citationCountsRow'
import { SHORTCUT_ACCESSIBLE_KEYS } from '../src/lib/shortcutHelp'
import { clipInputText, atInputCap } from '../src/lib/inputCeiling'
import { MAX_CLOUD_BODY_STRING } from '../shared/ipcInputCaps'
import type { CitationCountEntry, CitationCountSource, Doc } from '../shared/types'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const doc = (id: string, title: string): Doc => ({ id, title })
const entry = (count: number, fetchedAt = '2026-12-21T01:00:00.000Z'): CitationCountEntry => ({
  count,
  source: 'crossref',
  doi: '10.1038/nature14539',
  fetchedAt
})
const accepted = (e: CitationCountEntry) =>
  new Map<CitationCountSource, CitationCountEntry>([[e.source, e]])

describe('a count push is not a re-sort unless the reader sorts by counts', () => {
  it('names the only key whose comparator reads the map', () => {
    expect(countsAffectSort({ key: 'citation_count', dir: -1 })).toBe(true)
    for (const key of ['title', 'year', 'authors', 'created', 'starred'] as const) {
      expect(countsAffectSort({ key, dir: 1 })).toBe(false)
    }
    const columns = read('src/lib/columns.ts')
    expect(columns).toContain("if (key === 'citation_count') return citationCounts?.get(d.id) ?? 0")
  })

  it('hands back the same array through thousands of fresh count maps', () => {
    const docs = [doc('a', 'A'), doc('b', 'B'), doc('c', 'C')]
    const sort = { key: 'title' as const, dir: 1 as const }
    const cache = createLibraryOrderCache()
    const first = cache.sorted(docs, sort, new Map([['a', 1]]))
    for (let i = 0; i < 6000; i++) {
      // One push per paper during a refresh: the map is new each time.
      expect(cache.sorted(docs, sort, new Map([['a', i]]))).toBe(first)
    }
    expect(first.map((d) => d.id)).toEqual(['a', 'b', 'c'])
  })

  it('still re-sorts when the count column really changes its order', () => {
    const docs = [doc('a', 'A'), doc('b', 'B')]
    const sort = { key: 'citation_count' as const, dir: -1 as const }
    const cache = createLibraryOrderCache()
    const first = cache.sorted(docs, sort, new Map([['a', 1], ['b', 9]]))
    expect(cache.sorted(docs, sort, new Map([['a', 1], ['b', 9]]))).toBe(first)
    expect(cache.sorted(docs, sort, new Map([['a', 10], ['b', 9]]))).not.toBe(first)
    expect(cache.sorted(docs, sort, new Map([['a', 10], ['b', 9]]))
      .map((d) => d.id)).toEqual(['a', 'b'])
    // A row object changing always produces a new answer.
    expect(cache.sorted([doc('a', 'A'), { ...docs[1]! }], sort,
      new Map([['a', 10], ['b', 9]]))).not.toBe(first)
  })

  it('the fast path in the cache uses the rule', () => {
    expect(read('src/lib/libraryOrder.ts'))
      .toContain('(!countsAffectSort(sort) || order.counts === citationCounts)')
  })
})

describe('a repeated local count does not rewrite the whole table', () => {
  it('compares every field the details pane shows', () => {
    const a = entry(7)
    expect(sameCitationCountEntry(undefined, a)).toBe(false)
    expect(sameCitationCountEntry(a, entry(7))).toBe(true)
    expect(sameCitationCountEntry(a, entry(8))).toBe(false)
    expect(sameCitationCountEntry(a, { ...a, fetchedAt: '2026-12-21T02:00:00.000Z' })).toBe(false)
    expect(sameCitationCountEntry(a, { ...a, doi: '10.1038/other' })).toBe(false)
    expect(sameCitationCountEntry(a, { ...a, source: 'openalex' })).toBe(false)
  })

  it('merges only the named slots and reports whether the row changed', () => {
    const row: Record<string, CitationCountEntry> = { crossref: entry(7) }
    expect(mergeCitationCountRow(row, accepted(entry(7)))).toBe(false)
    expect(row.crossref).toEqual(entry(7))
    expect(mergeCitationCountRow(row, accepted(entry(8)))).toBe(true)
    expect(row.crossref?.count).toBe(8)
    const openalex: CitationCountEntry = { ...entry(3), source: 'openalex' }
    expect(mergeCitationCountRow(row, accepted(openalex))).toBe(true)
    expect(row.crossref?.count).toBe(8)
    expect(row.openalex).toBe(openalex)
  })

  it('the write door can skip, and the decision is at the queue head', () => {
    const src = read('electron/main/citationCounts.ts')
    expect(src).toContain("import { SKIP_JSON_WRITE, queueJsonTransform } from '../../shared/jsonWriteQueue'")
    expect(src).toContain('const news = changedCitationSlots(row, slots)')
    expect(src).toContain('if (news.length) {')
    expect(src).toContain('return changed ? c : SKIP_JSON_WRITE')
    expect(read('shared/jsonWriteQueue.ts')).toContain('if (value === SKIP_JSON_WRITE) return')
  })
})

describe('a refused press names the action that is really running', () => {
  it('reports the first action, not the command just refused', async () => {
    const report = vi.fn<(message: string) => void>()
    const guard = createActionGuard<string>({
      report,
      describe: (e) => String(e),
      busy: (what) => `${what} 还在进行中`
    })
    let release!: () => void
    const pending = new Promise<void>((resolve) => { release = resolve })
    const first = guard.run('全量同步', () => pending)
    expect(guard.isBusy()).toBe(true)
    expect(await guard.run('新建文件夹', () => Promise.resolve())).toBe(false)
    expect(report).toHaveBeenCalledWith('全量同步 还在进行中')
    release()
    expect(await first).toBe(true)
    expect(guard.isBusy()).toBe(false)
    expect(await guard.run('新建文件夹', () => Promise.resolve())).toBe(true)
  })

  it('keeps the boxed name so a null-ish W cannot look busy', () => {
    expect(read('src/lib/actionGuard.ts')).toContain('let running: { what: W } | null = null')
    expect(read('src/lib/actionGuard.ts')).toContain('o.report(o.busy(running.what))')
  })
})

describe('the last four controls join the rules their siblings already use', () => {
  it('the folder filter defers the tree walk but answers the key at once', () => {
    const tree = read('src/components/FolderTree.tsx')
    expect(tree).toContain('useDeferredValue')
    expect(tree).toContain('const deferredFilter = useDeferredValue(filter)')
    expect(tree).toContain('const q = normaliseQuery(deferredFilter)')
    expect(tree).toContain('}, [tree, deferredFilter, collapsed])')
    expect(tree).toContain('}, [saved, deferredFilter])')
    expect(tree).toContain('pagingKey(deferredFilter, rows.length, collapsed.size)')
    expect(tree).toContain('value={filter}')
    expect(tree).toContain('const atCap = paneFilterAtCap(filter)')
  })

  it('the expanded field box knows the cloud PATCH ceiling', () => {
    const details = read('src/components/DetailsPanel.tsx')
    expect(details).toContain('maxLength={MAX_CLOUD_BODY_STRING}')
    expect(details).toContain('aria-describedby={atInputCap(value, MAX_CLOUD_BODY_STRING)')
    expect(details).toContain("id=\"all-fields-cap-hint\"")
    expect(details).toContain('const allFieldsAtCap = useMemo(')
    expect(details).toContain('clipInputText(value, MAX_CLOUD_BODY_STRING).text')
    expect(atInputCap('x'.repeat(MAX_CLOUD_BODY_STRING), MAX_CLOUD_BODY_STRING)).toBe(true)
    expect(clipInputText('x'.repeat(MAX_CLOUD_BODY_STRING + 20), MAX_CLOUD_BODY_STRING).clipped)
      .toBe(true)
    expect(read('shared/ipcInputCaps.ts')).toContain('MAX_CLOUD_BODY_STRING = MAX_NOTE_TEXT')
  })

  it('the import failure line is an error with its own retry', () => {
    const view = read('src/components/ImportView.tsx')
    expect(view).toContain('<div className="pdf-msg import-error" role="alert">')
    expect(view).toContain("title={busy ? t('导入中…') : undefined}")
    expect(view).toContain('aria-busy={busy || undefined}')
    expect(view).toContain('onClick={run}')
    expect(view).toContain(">{t('重试')}</button>")
    expect(view).toContain('<div className="pdf-msg" role="status" title={doneLine}>')
    const css = read('src/styles/first-run.css')
    expect(css).toContain('.pdf-msg.import-error {')
    expect(css).toContain('color: var(--err);')
    expect(css.slice(css.indexOf('.pdf-msg {'), css.indexOf('.pdf-msg[tabindex] {')))
      .not.toContain('cursor: pointer')
  })

  it('the clipped PDF folder has a one-press copy and both hints are announced', () => {
    const app = read('src/components/LibraryList.tsx')
    const from = app.indexOf('translator(\'PDF：{dir}\'')
    // 「改目录」现在也是错误横幅上的一枚恢复按钮；从窗格头往后找，别让更早的
    // 一处把这段切片截成空串。
    const head = app.slice(from, app.indexOf("translator('改目录')", from))
    expect(head).toContain('<CopyValueButton')
    expect(head).toContain('value={pdfDir}')
    expect(head).toContain('label="把当前 PDF 目录的完整路径复制到剪贴板"')
    expect(app).toContain('<div className="setup-hint" role="status">')
    expect(read('src/components/FullTextView.tsx'))
      .toContain('<div className="setup-hint" role="status">')
    expect(read('src/styles/first-run.css')).toContain('.setup-hint button,')
  })

  it('the PDF find box owns the machine-readable keys it answers', () => {
    expect(SHORTCUT_ACCESSIBLE_KEYS.pdfFind).toBe('Control+F F3 Shift+F3 Enter Shift+Enter')
    expect(SHORTCUT_ACCESSIBLE_KEYS.find).toBe('Control+F')
    expect(read('src/components/PdfViewer.tsx'))
      .toContain('aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.pdfFind}')
    expect(read('src/lib/shortcutHelp.ts'))
      .toContain("['F3 / Shift + F3', '阅读时跳到下一个 / 上一个匹配']")
  })

  it('the conventions are written down next to the others', () => {
    const handoff = read('HANDOFF.md').slice(-64000)
    expect(handoff).toContain('排序键之外不认计数地图的新身份')
    expect(handoff).toContain('被引次数表的重复答案不落盘')
    expect(handoff).toContain('忙提示报的是真正在跑的动作')
    expect(handoff).toContain('第四个窗格筛选走 deferred')
    expect(handoff).toContain('全部字段输入框知道云端 PATCH 的上限')
    expect(handoff).toContain('导入失败横幅与成功横幅不再同形')
  })
})
