/**
 * This round's rules, checked with fixed inputs as well as at each wiring
 * point.
 *
 * A PDF-folder re-match now runs over a four-field projection and replaces
 * only the cells whose value changed; the reader retires its bitmap cache and
 * neighbour warms when it unmounts; the auth window has a terminal catch;
 * and the last read-only values, machine-readable find keys and failure
 * announcements are reachable without a mouse. None of this needs a browser
 * or an Electron window: the source-string checks are the same shape as the
 * other guard suites here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { reattachChanges, reattachProjection } from '../shared/reattachPlan'
import { createLibraryWriteDraft, libraryWriteChanged } from '../shared/libraryWriteDraft'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'
import { SHORTCUT_ACCESSIBLE_KEYS } from '../src/lib/shortcutHelp'
import type { Doc } from '../shared/types'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const doc = (id: string, extra: Partial<Doc> = {}): Doc =>
  ({ id, title: '', ...extra }) as Doc

describe('a re-match projects only what the matcher reads', () => {
  it('keeps the order and the four fields, and never edits the cached row', () => {
    const rows = [
      doc('a', { title: 'Alpha', year: 2020, localPdf: '/old/a.pdf', abstract: 'long text' }),
      doc('b', { title: 'Beta', year: null }),
      doc('c', { title: 'Gamma', year: 2019, identifiers: { doi: '10.1/x' } })
    ]
    const before = JSON.stringify(rows)
    const plan = reattachProjection(rows)
    expect(plan).toEqual([
      { id: 'a', title: 'Alpha', year: 2020, localPdf: undefined },
      { id: 'b', title: 'Beta', year: null, localPdf: undefined },
      { id: 'c', title: 'Gamma', year: 2019, localPdf: undefined }
    ])
    expect(Object.keys(plan[0]!).sort()).toEqual(['id', 'localPdf', 'title', 'year'])
    expect('abstract' in plan[0]!).toBe(false)
    expect('identifiers' in plan[2]!).toBe(false)
    expect(JSON.stringify(rows)).toBe(before)
  })

  it('reports nothing when the new folder matched the same files', () => {
    const rows = [doc('a', { localPdf: '/new/a.pdf' }), doc('b')]
    const plan = reattachProjection(rows)
    plan[0]!.localPdf = '/new/a.pdf'
    expect([...reattachChanges(rows, plan)]).toEqual([])
  })

  it('reports both an attachment and a cleared attachment', () => {
    const rows = [
      doc('a', { localPdf: '/old/a.pdf' }),
      doc('b', { localPdf: '/old/b.pdf' }),
      doc('c')
    ]
    const plan = reattachProjection(rows)
    plan[0]!.localPdf = '/new/a.pdf'
    plan[2]!.localPdf = '/new/c.pdf'
    expect([...reattachChanges(rows, plan)]).toEqual([
      ['a', '/new/a.pdf'],
      ['b', undefined],
      ['c', '/new/c.pdf']
    ])
  })

  it('skips an id that moved instead of writing onto an unrelated paper', () => {
    const rows = [doc('a', { localPdf: '/old/a.pdf' }), doc('b')]
    const plan = reattachProjection(rows)
    plan[0]!.id = 'x'
    plan[0]!.localPdf = '/new/x.pdf'
    plan[1]!.localPdf = '/new/b.pdf'
    expect([...reattachChanges(rows, plan)]).toEqual([['b', '/new/b.pdf']])
    expect(reattachChanges(rows, plan.slice(0, 1)).size).toBe(0)
  })

  it('an unchanged folder keeps the draft quiet, a changed one writes one cell', () => {
    const rows = [doc('a', { localPdf: '/new/a.pdf' }), doc('b')]
    const quiet = { docs: [...rows], folders: [] }
    const quietDraft = createLibraryWriteDraft(quiet)
    const quietPlan = reattachProjection(quiet.docs)
    quietPlan[0]!.localPdf = '/new/a.pdf'
    for (const [id, localPdf] of reattachChanges(quiet.docs, quietPlan)) {
      quietDraft.replaceDoc(id, (d) => ({ ...d, localPdf }))
    }
    expect(libraryWriteChanged({ docs: rows, folders: [] }, quiet, 0, quietDraft.writes())).toBe(false)

    const busy = { docs: [...rows], folders: [] }
    const busyDraft = createLibraryWriteDraft(busy)
    const busyPlan = reattachProjection(busy.docs)
    busyPlan[0]!.localPdf = undefined
    for (const [id, localPdf] of reattachChanges(busy.docs, busyPlan)) {
      busyDraft.replaceDoc(id, (d) => ({ ...d, localPdf }))
    }
    expect(busyDraft.writes()).toBe(1)
    expect(busy.docs[0]!.localPdf).toBeUndefined()
    expect(busy.docs[1]).toBe(rows[1])
    expect(libraryWriteChanged({ docs: rows, folders: [] }, busy, 0, busyDraft.writes())).toBe(true)
  })

  it('lives at the only reattach door and the listing gate still comes first', () => {
    const files = read('electron/main/ipc/files.ts')
    const reattach = files.slice(files.indexOf("ipcMain.handle('pdf:reattach'"))
    expect(reattach).toContain('const projection = reattachProjection(lib.docs)')
    expect(reattach).toContain('matchPdfFiles(projection, pdfDir, names)')
    expect(reattach).toContain('reattachChanges(lib.docs, projection)')
    expect(reattach).toContain('draft.replaceDoc(id, (d) => ({ ...d, localPdf }))')
    expect(reattach).toContain('rows = reattachAnswerRows(changes)')
    expect(reattach).not.toContain('rows = lib.docs')
    expect(reattach).not.toContain('lib.docs = rows')
    expect(files).toContain("import { reattachAnswerRows, type ReattachAnswerRow } from '../../../shared/reattachAnswerPlan'")
    expect(reattach.indexOf('if (listingError)')).toBeLessThan(reattach.indexOf('queueLibraryWrite('))
    expect(files).toContain("import { reattachChanges, reattachProjection } from '../../../shared/reattachPlan'")
    expect(read('electron/main/pdfindex.ts')).toContain('export function matchPdfFiles(docs: ReattachMatchRow[]')
    expect(read('shared/reattachPlan.ts')).toContain('export interface ReattachMatchRow')
    expect(read('tsconfig.node.json')).toContain('"shared/**/*.ts"')
  })
})

describe('the reader and auth window let go of their work', () => {
  it('the bitmap cache retires on unmount and a warm stops between rings', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('const prefetchAlive = useRef(true)')
    expect(viewer).toContain('prefetch.current.clear()')
    expect(viewer).toContain('if (!prefetchAlive.current) return')
    expect(viewer).toContain('ignoreFailure(FAILURE.bitmapPrefetchOptional, e)')
    expect((viewer.match(/new PrefetchCache<HTMLCanvasElement>\(/g) ?? [])).toHaveLength(1)
  })

  it('the auth swap has the same terminal catch as the page load', () => {
    const auth = read('electron/main/auth.ts')
    expect(auth).toContain('void swap(code).then(finish).catch((e) => finish({ ok: false, error: ipcErrorText(e) }))')
    expect(auth).toContain('win.loadURL(authorizeUrl(id)).catch((e) => finish({ ok: false, error: ipcErrorText(e) }))')
    expect(auth).toContain('if (settled) return')
  })
})

describe('the last hover-only and silent surfaces are readable', () => {
  it('the bin offers the author line and the year line as whole values', () => {
    const panel = read('src/components/TrashedDocPanel.tsx')
    expect(panel).toContain('const bitsLine = bits.join(' + "' · '" + ')')
    expect(panel).toContain('value={authors}')
    expect(panel).toContain('title={shownAuthors}')
    expect(panel).toContain('value={bitsLine}')
    expect(panel).toContain('title={shownBitsLine}')
    expect((panel.match(/className="trash-doc-value"/g) ?? [])).toHaveLength(4)
    const en = makeTranslator('en')
    const keys = new Set(translatedKeys())
    for (const key of ['把这篇文献的作者复制到剪贴板', '把这条文献信息复制到剪贴板', '复制失败']) {
      expect(keys.has(key), key).toBe(true)
      expect(en(key), key).not.toBe(key)
    }
  })

  it('the find buttons announce the keys the sheet promises', () => {
    expect(SHORTCUT_ACCESSIBLE_KEYS.pdfFind).toBe('Control+F F3 Shift+F3 Enter Shift+Enter')
    expect(SHORTCUT_ACCESSIBLE_KEYS.pdfFindPrev).toBe('Shift+Enter Shift+F3')
    expect(SHORTCUT_ACCESSIBLE_KEYS.pdfFindNext).toBe('Enter F3')
    expect(SHORTCUT_ACCESSIBLE_KEYS.pdfFindClose).toBe('Escape')
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.pdfFind}')
    expect(viewer).toContain('aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.pdfFindPrev}')
    expect(viewer).toContain('aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.pdfFindNext}')
    expect(viewer).toContain('aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.pdfFindClose}')
    expect(viewer).toContain('aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.find}')
    expect(viewer).toContain("title={t('上一个 (Shift+Enter)')}")
    expect(viewer).toContain("title={t('下一个 (Enter / F3)')}")
  })

  it('a failed search announces the empty list that replaced its results', () => {
    expect(read('src/components/FullTextView.tsx')).toContain('<div className="empty" role="alert">')
    expect(read('src/components/RefsView.tsx')).toContain('<div className="empty" role="alert">')
    expect(read('src/components/RefsView.tsx')).toContain('<div className="empty" role="status">')
  })

  it('an all-fields read-only row shows its whole value and explains itself once', () => {
    const panel = read('src/components/DetailsPanel.tsx')
    expect(panel).toContain('title={f.value}')
    expect(panel).toContain("t('由上方表单、专用控件或云端管理，不在这里编辑')")
    expect((panel.match(/className="sr-only"/g) ?? []).length).toBeGreaterThanOrEqual(1)
    expect(panel).toContain('className="all-fields-name" title={f.name}')
  })

  it('the conventions and the smoke criterion name the same rules', () => {
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('换 PDF 目录不再克隆整库')
    expect(handoff).toContain('阅读器卸载时位图邻页缓存跟着退场')
    expect(handoff).toContain('回收站的作者与年份行也拿得走')
    const smoke = read('electron/main/smoke.ts')
    expect(smoke).toContain("import { reattachChanges, reattachProjection } from '../../shared/reattachPlan'")
    expect(smoke).toContain('the reattach plan writes only changed cells')
    expect(smoke).toContain('.toolbar input[placeholder^=')
  })
})
