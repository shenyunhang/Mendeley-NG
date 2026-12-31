/**
 * The renderer's last identity chain and the main process's input bounds.
 *
 * Both are "the answer must not change" work: a prepared normalised query,
 * a stable lookup callback and a bounded payload all remove cost without
 * changing what the reader sees. These tests compare the new rules against
 * the old answers value by value, and pin the wiring with source guards.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  isWithinExportPayloadCaps,
  isWithinLength,
  isValidHighlightBatch,
  limitExportPlanFiles,
  MAX_EXPORT_COPIES,
  MAX_EXPORT_FILES,
  MAX_EXPORT_PATH_LENGTH,
  MAX_EXPORT_PLAN_FILES,
  MAX_EXPORT_TEXT,
  MAX_LEAVE_FAILED_SAMPLE,
  MAX_PDF_NAME_TEMPLATE,
  MAX_PUSH_HIGHLIGHTS,
  MAX_SEARCH_QUERY
} from '../shared/ipcInputCaps'
import { shownSkipCount } from '../shared/skipSample'
import { safeConfigPatch } from '../shared/pathPolicy'
import { idIndex, idIndexVersion } from '../src/lib/refly'
import { savedSearchMatches } from '../src/lib/savedSearch'
import { countSavedSearches } from '../src/lib/savedCounts'
import { normaliseQuery } from '../src/lib/searchScope'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'
import type { Doc, SavedSearch } from '../shared/types'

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

const doc = (id: string, extra: Partial<Doc> = {}) =>
  ({ id, title: `Title ${id}`, ...extra }) as unknown as Doc

describe('bounded export plan: same prefix, honest overflow', () => {
  it('answers exactly what slice plus a count would have answered', () => {
    const files = Array.from({ length: 12 }, (_, i) => `pdf/${i}.pdf`)
    for (const cap of [1, 2, 5, 11, 12, 13, 100]) {
      const got = limitExportPlanFiles(files, cap)
      const room = Math.max(1, Math.floor(cap))
      expect(got.files).toEqual(files.slice(0, room))
      expect(got.overflow).toBe(Math.max(0, files.length - room))
    }
  })

  it('uses the named default and falls back for unusable caps', () => {
    const files = Array.from({ length: MAX_EXPORT_PLAN_FILES + 3 }, (_, i) => `p${i}`)
    const d = limitExportPlanFiles(files)
    expect(d.files).toHaveLength(MAX_EXPORT_PLAN_FILES)
    expect(d.overflow).toBe(3)
    for (const cap of [0, -1, Infinity, NaN]) {
      expect(limitExportPlanFiles(files, cap)).toEqual(d)
    }
  })

  it('never invents an overflow for an empty or short plan', () => {
    expect(limitExportPlanFiles([])).toEqual({ files: [], overflow: 0 })
    expect(limitExportPlanFiles(['a'], 3)).toEqual({ files: ['a'], overflow: 0 })
  })
})

describe('push batch: refuse rather than mis-pair cloud ids', () => {
  const good = { page: 3, x: 0.1, y: 0.2, w: 0.3, h: 0.04 }
  it('accepts the shapes the annotation layer produces', () => {
    expect(isValidHighlightBatch([])).toBe(true)
    expect(isValidHighlightBatch([good])).toBe(true)
    expect(isValidHighlightBatch(Array(MAX_PUSH_HIGHLIGHTS).fill(good))).toBe(true)
    expect(isValidHighlightBatch([{ ...good, page: 0, x: -1, y: 0, w: 0, h: 0 }])).toBe(true)
  })

  it('refuses oversized, non-finite and malformed batches', () => {
    expect(isValidHighlightBatch(Array(MAX_PUSH_HIGHLIGHTS + 1).fill(good))).toBe(false)
    expect(isValidHighlightBatch(Array(MAX_PUSH_HIGHLIGHTS + 1).fill(good), Infinity)).toBe(false)
    expect(isValidHighlightBatch([good], 2)).toBe(true)
    expect(isValidHighlightBatch([good, good, good], 2)).toBe(false)
    for (const k of ['page', 'x', 'y', 'w', 'h']) {
      expect(isValidHighlightBatch([{ ...good, [k]: NaN }])).toBe(false)
      expect(isValidHighlightBatch([{ ...good, [k]: Infinity }])).toBe(false)
      expect(isValidHighlightBatch([{ ...good, [k]: '3' }])).toBe(false)
    }
    for (const bad of [null, undefined, 'x', {}, { items: [good] }, [null], [[good]]]) {
      expect(isValidHighlightBatch(bad)).toBe(false)
    }
  })
})

describe('export payload caps leave the normal export alone', () => {
  const normal = () => ({
    dir: 'C:\\exports\\library',
    files: [
      { name: 'library.bib', text: '@article{a, title={x}}' },
      { name: 'notes.md', text: '' }
    ],
    copies: [{ from: 'C:\\library\\one.pdf', to: 'pdf/one.pdf' }]
  })
  it('accepts the fixed data files plus a whole-library copy plan', () => {
    const p = normal()
    expect(isWithinExportPayloadCaps(p.dir, p.files, p.copies)).toBe(true)
    expect(isWithinExportPayloadCaps(p.dir, p.files, Array(MAX_EXPORT_COPIES).fill(p.copies[0]))).toBe(true)
  })

  it('refuses each unbounded dimension at its exact boundary', () => {
    const p = normal()
    expect(isWithinExportPayloadCaps('x'.repeat(MAX_EXPORT_PATH_LENGTH + 1), p.files, p.copies)).toBe(false)
    expect(isWithinExportPayloadCaps(p.dir, Array(MAX_EXPORT_FILES + 1).fill(p.files[0]), p.copies)).toBe(false)
    expect(isWithinExportPayloadCaps(p.dir, p.files, Array(MAX_EXPORT_COPIES + 1).fill(p.copies[0]))).toBe(false)
    expect(isWithinExportPayloadCaps(p.dir, [{ name: 'a', text: 'x'.repeat(MAX_EXPORT_TEXT + 1) }], [])).toBe(false)
    expect(isWithinExportPayloadCaps(p.dir, [{ name: 'x'.repeat(MAX_EXPORT_PATH_LENGTH + 1), text: '' }], [])).toBe(false)
    expect(isWithinExportPayloadCaps(p.dir, [null], p.copies)).toBe(false)
    expect(isWithinExportPayloadCaps(p.dir, p.files, [{ from: 1, to: 'pdf/a.pdf' }])).toBe(false)
    expect(isWithinExportPayloadCaps(null, p.files, p.copies)).toBe(false)
    expect(isWithinExportPayloadCaps(p.dir, 'not an array', p.copies)).toBe(false)
  })

  it('keeps the string length check free of coercion', () => {
    expect(isWithinLength('', 0)).toBe(true)
    expect(isWithinLength('abc', 3)).toBe(true)
    expect(isWithinLength('abcd', 3)).toBe(false)
    expect(isWithinLength(3, 3)).toBe(false)
    expect(isWithinLength(null, 3)).toBe(false)
  })

  it('drops an oversized rename template and directory from a config patch', () => {
    expect(safeConfigPatch({ pdfNameTemplate: 'x'.repeat(MAX_PDF_NAME_TEMPLATE) }))
      .toEqual({ pdfNameTemplate: 'x'.repeat(MAX_PDF_NAME_TEMPLATE) })
    expect(safeConfigPatch({ pdfNameTemplate: 'x'.repeat(MAX_PDF_NAME_TEMPLATE + 1) }))
      .toEqual({})
    expect(safeConfigPatch({ exportDir: 'x'.repeat(MAX_EXPORT_PATH_LENGTH + 1) })).toEqual({})
    expect(safeConfigPatch({ theme: 'dark', language: 'en' })).toEqual({ theme: 'dark', language: 'en' })
  })

  it('uses the standard sample-plus-total answer for failed copies', () => {
    expect(MAX_LEAVE_FAILED_SAMPLE).toBe(30)
    expect(shownSkipCount(5000, 30)).toBe(5000)
    expect(shownSkipCount(undefined, 30)).toBe(30)
    expect(shownSkipCount(0, 0)).toBe(0)
  })
})

describe('prepared saved-search terms keep the same answers', () => {
  const docs = [
    doc('a', { starred: true, folder_uuids: ['f1'] }),
    doc('b', { folder_uuids: ['f2'] }),
    doc('c', { starred: true })
  ]
  const haystack = new Map([
    ['a', 'graph neural networks for vision'],
    ['b', 'a survey of Mamba state space models'],
    ['c', 'GRAPH   NEURAL Networks in practice']
  ])
  const foldedHay = new Map([...haystack].map(([k, v]) => [k, v.toLowerCase()]))
  const testFor = (k: string) => (k === 'starred' ? (d: Doc) => !!d.starred : undefined)
  const queries = ['', 'graph', 'GRAPH   NEURAL', 'mamba', 'not in any paper', '  vision  ']

  it('a prepared normalised term answers exactly like computing it per pair', () => {
    for (const d of docs) {
      for (const query of queries) {
        for (const allowNear of [false, true]) {
          const without = savedSearchMatches(
            d, { query, starred: false }, testFor, haystack, null,
            { foldedHay, allowNear }
          )
          const withQ = savedSearchMatches(
            d, { query, starred: false }, testFor, haystack, null,
            { foldedHay, allowNear, q: normaliseQuery(query) }
          )
          expect(withQ, `${d.id}/${query}/${allowNear}`).toBe(without)
        }
      }
    }
  })

  it('the sidebar count is unchanged with prepared terms and filters', () => {
    const saved = queries.map((query, i) => ({
      id: `s${i}`,
      query,
      name: query || 'all',
      starred: i === 2,
      filters: i === 3 ? ['starred'] : [],
      folderId: i === 4 ? 'f1' : undefined
    })) as unknown as SavedSearch[]
    const args = {
      docs,
      saved,
      subtree: new Map([['f1', ['f1', 'f1-child']]]),
      testFor,
      haystack,
      foldedHay
    }
    const counted = countSavedSearches(args)
    for (const s of saved) {
      const folderIds = s.folderId ? new Set(args.subtree.get(s.folderId) ?? [s.folderId]) : null
      let expected = 0
      for (const d of docs) {
        if (savedSearchMatches(d, s, testFor, haystack, folderIds, { foldedHay })) expected++
      }
      expect(counted.get(s.id), s.id).toBe(expected)
    }
    expect(counted.size).toBe(saved.length)
  })
})

describe('identifier index version describes answers, not object identity', () => {
  const a = doc('a', { doi: '10.1000/aaa', arxiv: '2401.00001' })
  const b = doc('b', { doi: '10.1000/bbb' })
  it('a star toggle replaces one row but changes no link answer', () => {
    const before = idIndex([a, b])
    const after = idIndex([{ ...a, starred: true } as Doc, b])
    expect(before).not.toBe(after)
    expect(idIndexVersion(after)).toBe(idIndexVersion(before))
  })

  it('an identifier arriving, leaving or renaming does change the version', () => {
    const base = idIndexVersion(idIndex([a, b]))
    expect(idIndexVersion(idIndex([a, b, doc('c', { doi: '10.1000/ccc' })]))).not.toBe(base)
    expect(idIndexVersion(idIndex([a]))).not.toBe(base)
    expect(idIndexVersion(idIndex([doc('a', { doi: '10.1000/aaa', arxiv: '2401.00001', title: 'New title' }), b]))).not.toBe(base)
    expect(idIndexVersion(idIndex([]))).not.toBe(base)
  })

  it('the same library answers the same version on a fresh index', () => {
    expect(idIndexVersion(idIndex([a, b]))).toBe(idIndexVersion(idIndex([a, b])))
  })
})

describe('the wiring stays at the boundary and in the reader', () => {
  const caps = () => read('shared/ipcInputCaps.ts')
  it('the caps sit in one shared module with the named constants', () => {
    expect(caps()).toContain('export const MAX_PDF_NAME_TEMPLATE = 500')
    expect(caps()).toContain('export const MAX_SEARCH_QUERY = 500')
    expect(MAX_SEARCH_QUERY).toBe(500)
    expect(MAX_PDF_NAME_TEMPLATE).toBe(500)
  })

  it('rename, both search channels and the plan use the caps', () => {
    const filesIpc = read('electron/main/ipc/files.ts')
    expect(filesIpc).toContain('isWithinLength(template, MAX_PDF_NAME_TEMPLATE)')
    expect(filesIpc).toContain("error: 'template too long'")
    expect(filesIpc).toContain('isWithinLength(q, MAX_SEARCH_QUERY) ? ftSearchAsync(q) : []')
    expect(read('electron/main/fulltext.ts')).toContain('if (!isWithinLength(q, MAX_SEARCH_QUERY)) return []')
    expect(read('electron/main/refsindex.ts')).toContain('if (!isWithinLength(query, MAX_SEARCH_QUERY)) return []')
    expect(read('electron/main/ipc/system.ts')).toContain('limitExportPlanFiles(Array.isArray(files) ? files : [])')
    expect(read('electron/main/ipc/system.ts')).toContain('isWithinExportPayloadCaps(dir, files, copies)')
    expect(read('electron/main/ipc/system.ts')).toContain('recordSkipSample(failedSample')
    expect(read('electron/main/ipc/marks.ts')).toContain('if (!isValidHighlightBatch(items))')
  })

  it('the reader consumes the honest overflow and failure total', () => {
    const useExport = read('src/lib/hooks/useExport.ts')
    expect(useExport).toContain('if (plan.overflow)')
    expect(useExport).toContain('shownSkipCount(r.failedTotal, r.failed?.length ?? 0)')
    expect(read('src/global.d.ts')).toContain('overflow: number')
    expect(read('src/global.d.ts')).toContain('failedTotal?: number')
    expect(read('electron/preload/index.ts')).toContain('overflow: number')
    expect(read('electron/preload/index.ts')).toContain('failedTotal?: number')
    const app = read('src/lib/hooks/usePdfRename.ts')
    expect(app).toContain("if (planned && preview?.error)")
    expect(app).toContain("translator('PDF 文件名模板太长，请缩短后重试')")
  })

  it('new interface sentences are dictionary keys in both languages', () => {
    const keys = new Set(translatedKeys())
    const en = makeTranslator('en')
    const zh = makeTranslator('zh')
    for (const key of [
      '一次最多规划 {n} 份 PDF，另外 {m} 份没能算进来，请分几次导出。',
      'PDF 文件名模板太长，请缩短后重试'
    ]) {
      expect(keys.has(key), key).toBe(true)
      expect(en(key, { n: 20, m: 3 })).not.toBe(key)
      expect(zh(key)).toBe(key)
    }
  })

  it('the stable lookup and the counted selection are wired', () => {
    const app = readAppSource(read)
    expect(app).toContain('const refIxRef = useRef(refIx)')
    expect(app).toContain('docForRef(refIxRef.current, entry)')
    expect(app).toContain('docForUrl(refIxRef.current, url)')
    expect(app).toContain('idIndexVersion(refIx)')
    expect(app).toContain('linkVersion={linkVersion}')
    expect(app).toContain('const needPdfCount = useMemo(')
    expect(app).not.toContain('needsPdf(selectedDocs).length')
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('last.version === linkVersion')
    expect(viewer).toContain('linkDocRef.current?.(l.url)')
    expect(viewer).toContain('[links, marking, linkVersion, doc.id, t]')
    expect(read('src/lib/savedCounts.ts')).toContain('const q = normaliseQuery(s.query)')
    expect(read('src/lib/savedSearch.ts')).toContain('const q = options?.q ?? normaliseQuery(s.query)')
    expect(read('src/components/RefsView.tsx')).toContain('TITLE_ORDER.compare')
    expect(read('src/components/NotesView.tsx')).toContain('sortedNoteRows(anns, docById, onlyNotes)')
    expect(read('src/lib/notesRows.ts')).toContain('return a < b ? -1 : a > b ? 1 : 0')
  })
})
