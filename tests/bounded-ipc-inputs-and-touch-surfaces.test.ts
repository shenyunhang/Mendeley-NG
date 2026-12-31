/**
 * The IPC boundary's last unbounded shapes, one abandoned promise and the
 * touch hit areas outside the reader.
 *
 * Every new rule is compared against the old answer value by value: the
 * legitimate shapes a reader can produce keep exactly the same verdict, and
 * the source guards pin which handler owns which door. The CSS guard is here
 * too because the 44px rule used to cover only two of the window's bars.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  FORBIDDEN_DOC_ID_KEYS,
  isAnnotationRowAllowed,
  isAnnotationTableAllowed,
  isDocIdAllowed,
  isNoteInputAllowed,
  isWithinExportPayloadCaps,
  isWithinLength,
  MAX_ANNOTATION_ROWS,
  MAX_ANNOTATION_ROW_BOXES,
  MAX_ANNOTATION_ROW_COLOR,
  MAX_ANNOTATION_ROW_ID_LENGTH,
  MAX_ANNOTATION_ROW_TEXT,
  MAX_EXPORT_FILES,
  MAX_EXPORT_TEXT,
  MAX_EXPORT_TOTAL_TEXT,
  MAX_NOTE_DOC_ID_LENGTH,
  MAX_NOTE_TEXT
} from '../shared/ipcInputCaps'
import {
  MAX_ANNOTATION_EDIT_BOXES,
  MAX_ANNOTATION_EDIT_COLOR,
  MAX_ANNOTATION_EDIT_ID_LENGTH,
  MAX_ANNOTATION_EDIT_TEXT
} from '../shared/annotationEdit'
import {
  isAllowedColWidth,
  MAX_COL_WIDTH_PX,
  MIN_COL_WIDTH_PX,
  MIN_STORED_COL_WIDTH_PX
} from '../shared/colWidthCaps'
import { safeConfigPatch } from '../shared/pathPolicy'
import { settledWork, takeSettled } from '../shared/settledWork'
import { clampColWidth, MAX_PX, MIN_PX, type ColumnDef } from '../src/lib/columns'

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

describe('one document-id rule for every local JSON map and cloud door', () => {
  const oldRule = (v: unknown) => isWithinLength(v, MAX_NOTE_DOC_ID_LENGTH)

  it('keeps the old length answer on everything but prototype-shaped keys', () => {
    for (const v of ['', 'doc-1', 'a'.repeat(MAX_NOTE_DOC_ID_LENGTH), 'a'.repeat(MAX_NOTE_DOC_ID_LENGTH + 1), 42, null, undefined, {}, ['a']]) {
      const wanted = FORBIDDEN_DOC_ID_KEYS.includes(v as never) ? false : oldRule(v)
      expect(isDocIdAllowed(v), String(v)).toBe(wanted)
    }
    for (const key of FORBIDDEN_DOC_ID_KEYS) {
      expect(oldRule(key)).toBe(true)
      expect(isDocIdAllowed(key)).toBe(false)
    }
    expect(isDocIdAllowed('a'.repeat(11), 10)).toBe(false)
    expect(isDocIdAllowed('a'.repeat(10), 10)).toBe(true)
  })

  it('the note door still bounds text but now shares the id rule', () => {
    expect(isNoteInputAllowed('doc-1', '')).toBe(true)
    expect(isNoteInputAllowed('doc-1', 'x'.repeat(MAX_NOTE_TEXT))).toBe(true)
    expect(isNoteInputAllowed('doc-1', 'x'.repeat(MAX_NOTE_TEXT + 1))).toBe(false)
    expect(isNoteInputAllowed('__proto__', 'ok')).toBe(false)
    expect(isNoteInputAllowed('doc-1', 'ok', 2)).toBe(true)
  })
})

describe('the whole-table annotation door agrees with the scoped edit door', () => {
  const row = (extra: Record<string, unknown> = {}) => ({
    id: 'mark-1',
    docId: 'paper-a',
    page: 3,
    type: 'highlight',
    color: '#ffd54f',
    rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.04 }],
    text: 'a sentence',
    created: '2026-12-14T00:00:00.000Z',
    ...extra
  })
  const oldRule = (items: unknown, cap = MAX_ANNOTATION_ROWS) =>
    Array.isArray(items) && items.length <= (Number.isFinite(cap) && cap > 0 ? Math.max(1, Math.floor(cap)) : MAX_ANNOTATION_ROWS)

  it('uses the same named caps as the edit intent', () => {
    expect(MAX_ANNOTATION_EDIT_ID_LENGTH).toBe(MAX_ANNOTATION_ROW_ID_LENGTH)
    expect(MAX_ANNOTATION_EDIT_COLOR).toBe(MAX_ANNOTATION_ROW_COLOR)
    expect(MAX_ANNOTATION_EDIT_TEXT).toBe(MAX_ANNOTATION_ROW_TEXT)
    expect(MAX_ANNOTATION_EDIT_BOXES).toBe(MAX_ANNOTATION_ROW_BOXES)
  })

  it('answers what the row-count-only rule answered for real rows', () => {
    const shapes = [new Array(MAX_ANNOTATION_ROWS).fill({}), [], [row()], [row(), row({ note: 'a note', pos: [{ page: 1, x: 0, y: 0 }] })], [{}], [row({ text: 'x'.repeat(MAX_ANNOTATION_ROW_TEXT) })]]
    for (const items of shapes) {
      expect(isAnnotationTableAllowed(items)).toBe(oldRule(items))
      expect(isAnnotationTableAllowed(items, 3)).toBe(oldRule(items, 3))
    }
    for (const bad of [null, 'rows', 42]) {
      expect(isAnnotationTableAllowed(bad)).toBe(oldRule(bad))
      expect(isAnnotationTableAllowed(bad)).toBe(false)
    }
    // The old row-count rule let malformed rows through to the store's
    // shape assertion; the new row rule answers at the boundary instead.
    for (const bad of [[null], ['row']]) {
      expect(oldRule(bad)).toBe(true)
      expect(isAnnotationTableAllowed(bad)).toBe(false)
    }
  })

  it('refuses the unbounded strings and box lists the old door accepted', () => {
    expect(isAnnotationRowAllowed(row())).toBe(true)
    const oversized: Record<string, unknown>[] = [
      { text: 'x'.repeat(MAX_ANNOTATION_ROW_TEXT + 1) },
      { note: 'x'.repeat(MAX_NOTE_TEXT + 1) },
      { id: 'x'.repeat(MAX_ANNOTATION_ROW_ID_LENGTH + 1) },
      { docId: 'x'.repeat(MAX_ANNOTATION_ROW_ID_LENGTH + 1) },
      { color: 'x'.repeat(MAX_ANNOTATION_ROW_COLOR + 1) },
      { created: 'x'.repeat(MAX_ANNOTATION_ROW_ID_LENGTH + 1) },
      { remoteId: 'x'.repeat(MAX_ANNOTATION_ROW_ID_LENGTH + 1) },
      { rects: Array(MAX_ANNOTATION_ROW_BOXES + 1).fill({ x: 0, y: 0, w: 1, h: 1 }) },
      { pos: Array(MAX_ANNOTATION_ROW_BOXES + 1).fill({ page: 1, x: 0, y: 0 }) },
      { page: Number.POSITIVE_INFINITY }
    ]
    for (const extra of oversized) {
      expect(isAnnotationRowAllowed(row(extra))).toBe(false)
      expect(oldRule([row(extra)])).toBe(true)
      expect(isAnnotationTableAllowed([row(extra)])).toBe(false)
    }
    expect(isAnnotationRowAllowed(row({ rects: Array(MAX_ANNOTATION_ROW_BOXES).fill({ x: 0, y: 0, w: 1, h: 1 }) }))).toBe(true)
  })
})

describe('one export press has a total text budget as well as a per-file one', () => {
  const normal = () => ({
    dir: 'C:\\exports\\library',
    files: [
      { name: 'library.bib', text: '@article{a, title={x}}' },
      { name: 'notes.md', text: 'notes' }
    ],
    copies: [{ from: 'C:\\library\\one.pdf', to: 'pdf/one.pdf' }]
  })
  const oldRule = (dir: unknown, files: unknown, copies: unknown) => {
    if (!isWithinLength(dir, 4096)) return false
    if (!Array.isArray(files) || files.length > MAX_EXPORT_FILES) return false
    if (!Array.isArray(copies) || copies.length > 20_000) return false
    return files.every((f) => f && typeof f === 'object' && !Array.isArray(f) &&
      isWithinLength((f as Record<string, unknown>).name, 4096) &&
      isWithinLength((f as Record<string, unknown>).text, MAX_EXPORT_TEXT))
  }

  it('keeps the ordinary export answer, with an injectable budget for tests', () => {
    const p = normal()
    expect(isWithinExportPayloadCaps(p.dir, p.files, p.copies)).toBe(oldRule(p.dir, p.files, p.copies))
    expect(isWithinExportPayloadCaps(p.dir, p.files, p.copies)).toBe(true)
    expect(isWithinExportPayloadCaps(p.dir, p.files, p.copies, 10)).toBe(false)
    expect(oldRule(p.dir, p.files, p.copies)).toBe(true)
  })

  it('refuses a legal-per-file payload whose sum exceeds the budget', () => {
    const text = 'x'.repeat(1024)
    const files = Array.from({ length: 8 }, (_, i) => ({ name: `f${i}.txt`, text }))
    for (const cap of [1024, 4095, 4096, 8192]) {
      const wanted = 8 * text.length <= cap
      expect(isWithinExportPayloadCaps('C:\\exports', files, [], cap)).toBe(wanted)
      expect(oldRule('C:\\exports', files, [])).toBe(true)
    }
    expect(isWithinExportPayloadCaps('C:\\exports', files, [], Number.NaN)).toBe(true)
    expect(MAX_EXPORT_TOTAL_TEXT).toBe(2 * MAX_EXPORT_TEXT)
  })
})

describe('a config write persists only shapes the window can read', () => {
  const oldColWidths = (v: unknown) =>
    !!v && typeof v === 'object' && !Array.isArray(v) &&
    Object.values(v).every((n) => typeof n === 'number' && Number.isFinite(n))
  const def = {} as ColumnDef

  it('the stored width range keeps the painted answer unchanged', () => {
    expect(MIN_PX).toBe(MIN_COL_WIDTH_PX)
    expect(MAX_PX).toBe(MAX_COL_WIDTH_PX)
    for (const width of [1, 10, MIN_STORED_COL_WIDTH_PX, 47.6, MIN_PX, 300, MAX_PX, MAX_PX + 1, 1e300, 0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(isAllowedColWidth(width)).toBe(oldColWidths({ title: width }) &&
        width >= MIN_STORED_COL_WIDTH_PX && width <= MAX_COL_WIDTH_PX)
      const painted = clampColWidth(def, width as number)
      if (isAllowedColWidth(width)) {
        expect(painted).toBeGreaterThanOrEqual(MIN_PX)
        expect(painted).toBeLessThanOrEqual(MAX_PX)
      }
    }
    expect(safeConfigPatch({ colWidths: { title: 10 } })).toEqual({ colWidths: { title: 10 } })
    expect(safeConfigPatch({ colWidths: { title: 300 } })).toEqual({ colWidths: { title: 300 } })
    expect(safeConfigPatch({ colWidths: { title: -5 } })).toEqual({})
    expect(safeConfigPatch({ colWidths: { title: 1e300 } })).toEqual({})
    expect(safeConfigPatch({ colWidths: { title: Number.NaN } })).toEqual({})
  })

  it('the saved-list shapes stay valid and their unbounded twins do not', () => {
    const search = { id: 's1', name: ' confocal ', query: 'confocal', filters: ['2024'], starred: true }
    const view = { id: 'v1', name: 'Reading', cols: ['title', 'year'] }
    expect(safeConfigPatch({ savedSearches: [search], views: [view], cols: ['title'], dupeIgnores: [['a', 'b']], sort: { key: 'year', dir: -1 } })).toEqual({
      savedSearches: [search], views: [view], cols: ['title'], dupeIgnores: [['a', 'b']], sort: { key: 'year', dir: -1 }
    })
    const rejects: unknown[] = [
      { savedSearches: [{ ...search, name: 'x'.repeat(501) }] },
      { savedSearches: [{ ...search, query: 'x'.repeat(501) }] },
      { savedSearches: [{ ...search, id: 'x'.repeat(201) }] },
      { savedSearches: [{ ...search, filters: Array(65).fill('f') }] },
      { savedSearches: [{ ...search, filters: ['x'.repeat(501)] }] },
      { views: [{ ...view, cols: Array(65).fill('title') }] },
      { views: [{ ...view, name: 'x'.repeat(501) }] },
      { cols: Array(65).fill('title') },
      { cols: ['x'.repeat(201)] },
      { dupeIgnores: Array(1001).fill(['a', 'b']) },
      { dupeIgnores: [Array(65).fill('a')] },
      { dupeIgnores: [['x'.repeat(201)]] },
      { sort: { key: 'x'.repeat(201), dir: 1 } }
    ]
    for (const patch of rejects) expect(safeConfigPatch(patch)).toEqual({})
  })

  it('a saved window rectangle stays inside a plausible desktop range', () => {
    const good = { x: 0, y: 0, width: 800, height: 600 }
    expect(safeConfigPatch({ window: good })).toEqual({ window: good })
    expect(safeConfigPatch({ window: { ...good, maximized: true } })).toEqual({ window: { ...good, maximized: true } })
    // A monitor to the left of the primary one has a negative x.
    expect(safeConfigPatch({ window: { ...good, x: -1920 } })).toEqual({ window: { ...good, x: -1920 } })
    for (const patch of [
      { window: { ...good, width: -5 } },
      { window: { ...good, x: 1e300 } },
      { window: { ...good, y: -1e6 } },
      { window: { ...good, height: Number.POSITIVE_INFINITY } }
    ]) expect(safeConfigPatch(patch)).toEqual({})
  })
})

describe('an early cloud refusal does not abandon the bin listing', () => {
  it('settledWork turns the refused readdir into a held value', async () => {
    const held = settledWork(Promise.reject(new Error('disk went away')))
    await Promise.resolve()
    const answer = await held
    expect(answer.ok).toBe(false)
    expect(() => takeSettled(answer)).toThrow('disk went away')
    const good = await settledWork(Promise.resolve(['a.pdf']))
    expect(takeSettled(good)).toEqual(['a.pdf'])
  })
})

describe('the wiring stays at the boundary, in the reader and in the CSS', () => {
  it('the same caps own both annotation edit doors', () => {
    expect(read('shared/annotationEdit.ts')).toContain('MAX_ANNOTATION_ROW_ID_LENGTH')
    expect(read('shared/ipcInputCaps.ts')).toContain('if (!isAnnotationRowAllowed(row)) return false')
    expect(read('electron/main/ipc/marks.ts')).toContain('if (!isAnnotationTableAllowed(list))')
  })

  it('the three document-id doors use the shared rule', () => {
    const marks = read('electron/main/ipc/marks.ts')
    expect(marks).toContain('isDocIdAllowed')
    expect(marks.match(/if \(!isDocIdAllowed\(docId\) \|\| !docId\)/g) ?? []).toHaveLength(2)
    expect(marks.indexOf('isDocIdAllowed(docId)', marks.indexOf("'reading:set'")))
      .toBeLessThan(marks.indexOf('await setReadingAsync(docId, page)'))
    expect(marks).toContain('if (!isNoteInputAllowed(docId, text))')
  })

  it('the bin holds its listing and the save dialog bounds its filter name', () => {
    const docs = read('electron/main/ipc/docs.ts')
    expect(docs).toContain('const namesReady = cfg.pdfDir ? settledWork(readPdfNames(cfg.pdfDir)) : null')
    expect(docs).toContain('matchPdfFiles(docs, cfg.pdfDir, takeSettled(await namesReady))')
    const system = read('electron/main/ipc/system.ts')
    expect(system).toContain("const safeKind = dialogLabel(kind, '文件')")
    expect(system).toContain('filters: [{ name: safeKind, extensions: [safeExt] }]')
    expect(system).toContain('title: dialogLabel(title, `导出为 ${safeKind}`)')
  })

  it('every best-effort status read has a named catch', () => {
    const app = readAppSource(read)
    // Three status reads, the two index commands whose confirmation chain is
    // an async IIFE, and restoring a body-scoped saved search; all six are
    // best-effort and named.
    expect(app.match(/\.catch\(\(e\) => ignoreFailure\(FAILURE\.indexStatusOptional, e\)\)/g) ?? []).toHaveLength(6)
    expect(read('shared/failures.ts')).toContain('indexStatusOptional')
  })

  it('the config boundary reads the shared range and list rules', () => {
    const policy = read('shared/pathPolicy.ts')
    for (const needle of ['isAllowedColWidth', 'isShortStringArray', 'isDupeIgnoreGroups', 'isAllowedWindowNumber', 'MAX_SEARCH_QUERY']) {
      expect(policy).toContain(needle)
    }
    expect(read('src/lib/columns.ts')).toContain('export const MIN_PX = MIN_COL_WIDTH_PX')
    expect(read('src/lib/columns.ts')).toContain('export const MAX_PX = MAX_COL_WIDTH_PX')
  })

  it('the coarse-pointer rule covers the whole chrome, not just two bars', () => {
    const css = read('src/styles/first-run.css')
    const block = css.slice(css.indexOf('@media (pointer: coarse)'))
    for (const selector of [
      '.pdf-bar button', '.ann-box input', 'button.mini-btn', 'button.mini',
      '.search-clear', '.menu-item', '.paper-tab-pin', '.paper-tab-close',
      '.err-close', '.col-row label', '.sort-pick', 'button.star',
      '.notes-act', '.status-restart', '.folder-row .acts button'
    ]) expect(block).toContain(selector)
    expect(block).toContain('min-height: 44px')
    expect(block).toContain('min-width: 44px')
    expect(block).toContain('overscroll-behavior-x: contain')
  })
})
