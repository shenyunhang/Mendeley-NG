/**
 * This round's four rules, checked with fixed inputs as well as at each
 * wiring point.
 *
 * The reading-position door now bounds its value as well as its key; the
 * full-text status channel reads the cold library on libuv; the reader's
 * scalar answers keep their identity like its array answers do; and the
 * duplicate pane's clipped metadata is reachable by hover, keyboard and
 * screen reader. None of these needs a browser or an Electron window: the
 * source-string checks are the same shape as the other guard suites here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { MAX_READING_PAGE, normalizeReadingPage } from '../shared/readingPage'
import { ftDocsPlan } from '../shared/ftDocsPlan'
import { forDocumentOrCurrent } from '../src/lib/documentScope'
import { dupeRowMeta, dupeStaticLabels, createDupeRowLabelCache } from '../src/lib/dupeRowLabels'
import { makeTranslator } from '../src/lib/i18n'
import type { Doc } from '../shared/types'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const doc = (id: string, extra: Partial<Doc> = {}): Doc =>
  ({ id, title: '', ...extra }) as Doc

describe('a reading position is never a value JSON cannot hold', () => {
  it('answers the old expression for every finite positive page', () => {
    for (const page of [1, 2, 7.9, 12, 999, '13', 100_000]) {
      expect(normalizeReadingPage(page)).toBe(Math.max(1, Math.floor(Number(page) || 1)))
    }
    expect(normalizeReadingPage(0)).toBe(1)
    expect(normalizeReadingPage(-4)).toBe(1)
    expect(normalizeReadingPage(undefined)).toBe(1)
    expect(normalizeReadingPage({})).toBe(1)
  })

  it('puts non-finite and astronomical payloads on a whole, bounded page', () => {
    for (const page of [Infinity, -Infinity, NaN, 'Infinity', 1e400, null, {}, []]) {
      const n = normalizeReadingPage(page)
      expect(Number.isInteger(n)).toBe(true)
      expect(n).toBeGreaterThanOrEqual(1)
      expect(n).toBeLessThanOrEqual(MAX_READING_PAGE)
      expect(JSON.stringify({ n }).includes('null')).toBe(false)
    }
    expect(normalizeReadingPage(Number.MAX_VALUE)).toBe(MAX_READING_PAGE)
    expect(normalizeReadingPage(MAX_READING_PAGE + 1)).toBe(MAX_READING_PAGE)
  })

  it('lives at the one write door, and the doc-id rule is unchanged', () => {
    const store = read('electron/main/store.ts')
    expect(store).toContain("import { normalizeReadingPage } from '../../shared/readingPage'")
    expect(store).toContain('const next = normalizeReadingPage(page)')
    expect(store).toContain('if (!tableEntryChanged(reading, docId, next)) return SKIP_JSON_WRITE')
    const marks = read('electron/main/ipc/marks.ts')
    expect(marks).toContain('if (!isDocIdAllowed(docId) || !docId)')
    expect(marks.indexOf('isDocIdAllowed(docId)', marks.indexOf("'reading:set'")))
      .toBeLessThan(marks.indexOf('await setReadingAsync(docId, page)'))
    expect(read('shared/ipcInputCaps.ts')).toContain('normalizeReadingPage')
  })
})

describe('one plan serves the synchronous and the async full-text door', () => {
  const rows: Doc[] = [
    doc('a', { localPdf: '/a.pdf' }),
    doc('b'),
    doc('c', { localPdf: '/c.pdf' }),
    doc('d', { localPdf: '/d.pdf' })
  ]

  it('without a ceiling, hands back the very same snapshot array', () => {
    expect(ftDocsPlan(rows, 0)).toBe(rows)
    expect(ftDocsPlan(rows, -1)).toBe(rows)
  })

  it('with a ceiling, keeps only the first papers with a file', () => {
    expect(ftDocsPlan(rows, 2).map((d) => d.id)).toEqual(['a', 'c'])
    expect(ftDocsPlan(rows, 1).map((d) => d.id)).toEqual(['a'])
    expect(ftDocsPlan(rows, 99)).toHaveLength(3)
    expect(ftDocsPlan(rows, NaN)).toEqual([])
  })

  it('both doors read it and the status handler awaits the async one', () => {
    const ftops = read('electron/main/ftops.ts')
    expect(ftops).toContain("import { ftDocsPlan } from '../../shared/ftDocsPlan'")
    expect(ftops).toContain('export function ftDocs(): Doc[]')
    expect(ftops).toContain('const all = loadLibrarySnapshot()?.docs ?? []')
    expect(ftops).toContain('export async function ftDocsAsync(): Promise<Doc[]>')
    expect(ftops).toContain('const all = (await loadLibrarySnapshotAsync())?.docs ?? []')
    // One normalised env read for both doors: NaN used to reach ftDocsPlan
    // as a real slice bound and make the whole index cover no papers.
    expect((ftops.match(/ftDocsPlan\(all, ftEnvLimit\(\)\)/g) ?? [])).toHaveLength(2)
    expect(ftops).toContain('return Number.isFinite(n) ? n : 0')
    expect(ftops).toContain('sendFtProgress(await ftStatusAnswerAsync())')
    expect(ftops).toContain('const ftStatusFlights = createIdentityAnswerFlights<FtStatus>()')
    const files = read('electron/main/ipc/files.ts')
    expect(files).toContain("import { ftDocsAsync, ftStatusAnswerAsync, indexAdded, indexAddedMany, startBuildAsync } from '../ftops'")
    expect(files).toContain("return ftStatusAnswerAsync()")
    expect(files).toContain("ipcMain.handle('ft:status', async () => ftStatusAsync(await ftDocsAsync()))")
  })
})

describe('a document-scoped scalar keeps the identity React already holds', () => {
  it('a repeat answer is the same object', () => {
    const prev = { docId: 'a', value: false }
    expect(forDocumentOrCurrent(prev, { docId: 'a', value: false })).toBe(prev)
    expect(forDocumentOrCurrent(null, { docId: 'a', value: false })).toEqual({ docId: 'a', value: false })
    const next = { docId: 'a', value: true }
    expect(forDocumentOrCurrent(prev, next)).toBe(next)
    expect(forDocumentOrCurrent(prev, { docId: 'b', value: false })).toEqual({ docId: 'b', value: false })
    const selected = { docId: 'a', value: null }
    expect(forDocumentOrCurrent(selected, { docId: 'a', value: null })).toBe(selected)
    expect(forDocumentOrCurrent(selected, { docId: 'a', value: 'mark-1' })).toEqual({
      docId: 'a', value: 'mark-1'
    })
  })

  it('all five scalar writers in the annotations hook use the updater', () => {
    const hook = read('src/lib/hooks/usePdfAnnotations.ts')
    expect(hook).toContain('forDocumentOrCurrent,')
    expect((hook.match(/setLoadFailedAnswer\(\(prev\) => forDocumentOrCurrent\(/g) ?? [])).toHaveLength(3)
    expect((hook.match(/setSelectedAnswer\(\(prev\) => forDocumentOrCurrent\(/g) ?? [])).toHaveLength(1)
    expect((hook.match(/setJustMadeAnswer\(\(prev\) => forDocumentOrCurrent\(/g) ?? [])).toHaveLength(1)
    // The generation guard still owns which read may write at all.
    expect(hook).toContain('setAnnotationsAnswer((prev) => scopedAnnotationRowsOrCurrent(prev, state))')
    expect(read('src/lib/documentScope.ts')).toContain('export function forDocumentOrCurrent')
  })
})

describe('a clipped duplicate row can still be told apart', () => {
  it('the metadata line and the whole sentence use the same reader fields', () => {
    const t = makeTranslator('zh')
    const labels = dupeStaticLabels(t)
    const d = doc('x', {
      title: 'Fusion-Mamba',
      authors: [{ first_name: 'Yunhang', last_name: 'Shen' }],
      year: 2024,
      source: 'A journal with a very long name'
    })
    expect(dupeRowMeta(d, labels)).toBe('Shen 2024 · A journal with a very long name' + labels.noPdfTag)
    const row = createDupeRowLabelCache(labels, t).row(d)
    expect(row.whole).toBe(`${row.title} · ${row.meta}`)
    expect(row.hint).toContain('Fusion-Mamba')
  })

  it('the pane names the sentence, describes the press and announces the empty state', () => {
    const pane = read('src/components/DupesView.tsx')
    expect(pane).toContain('className="n" title={row.meta}')
    expect(pane).toContain('aria-describedby={metaId}')
    expect(pane).toContain('<span className="sr-only" id={metaId}>{row.whole}</span>')
    expect(pane).toContain('<div className="empty" role="status">')
    expect(pane).toContain('aria-label={row.hint}')
  })

  it('the cap hint exists exactly when an input describes it by name', () => {
    const details = read('src/components/DetailsPanel.tsx')
    expect(details).toContain('const allFieldsAtCap = useMemo(')
    expect(details).toContain('atInputCap(fieldRowValue(f, fieldEdits, f.name), MAX_CLOUD_BODY_STRING)')
    expect(details).toContain('[allFields, fieldEdits]')
    expect(details).toContain('id="all-fields-cap-hint"')
  })

  it('a wait that lasts seconds says it is still busy', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('<div className="pdf-opening" role="status" aria-busy="true">')
    expect(viewer).toContain('<span className="busy-dot" />')
  })
})
