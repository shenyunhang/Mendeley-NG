import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { errorDetail } from '../shared/errorDetail'
import {
  EXPORT_TEXT_TOO_LARGE,
  IMPORT_PDF_TOO_LARGE,
  isExportTextTooLargeError,
  isImportPdfTooLargeError
} from '../shared/ipcInputCaps'
import { failureDetail } from '../src/lib/actionFailure'
import { documentFieldIndex } from '../src/lib/allDocumentFields'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'

const root = path.resolve(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n')

/** The one-layer rule both size gates used before they shared `errorDetail`.
 *  Reproducing it proves the nested-verdict assertions really catch a drift. */
const oldDetail = (error: unknown): unknown =>
  error instanceof Error ? error.message
    : typeof error === 'string' ? error
      : error && typeof error === 'object' && 'error' in error
        ? (error as { error: unknown }).error
        : null

const rows = [
  { name: 'title', value: 'A', raw: 'A', editable: true },
  { name: 'identifiers.arxiv', value: '2401.1', raw: '2401.1', editable: true },
  { name: 'id', value: 'x', raw: 'x', editable: false },
  { name: 'title', value: 'duplicate', raw: 'duplicate', editable: false }
]

describe('one unwrapping rule on both sides of the IPC boundary', () => {
  it('the leftover detector really fails on a nested Error verdict', () => {
    const nested = { error: { error: new Error(IMPORT_PDF_TOO_LARGE) } }
    expect(oldDetail(nested)).toEqual({ error: new Error(IMPORT_PDF_TOO_LARGE) })
    expect(typeof oldDetail(nested) === 'string' &&
      String(oldDetail(nested)).includes(IMPORT_PDF_TOO_LARGE)).toBe(false)
  })

  it('answers every shape the old rule answered, value for value', () => {
    const values: unknown[] = [
      null, undefined, '', 'ENOENT', new Error('ECONNREFUSED'),
      { error: 'ENOENT' },
      42, true, { message: 'plain object' },
      `Error invoking remote method 'doc:importPdf': Error: ${IMPORT_PDF_TOO_LARGE}`
    ]
    for (const value of values) {
      const old = oldDetail(value)
      expect(errorDetail(value)).toBe(typeof old === 'string' ? old : String(value === null || value === undefined ? '' : value))
    }
    expect(errorDetail(null)).toBe('')
    expect(errorDetail(new Error('ECONNREFUSED'))).toBe('ECONNREFUSED')
    // A message-less Error falls back to its name, as the renderer's
    // classifier always did; the old one-layer rule answered ''.
    const named = new Error('')
    named.name = 'Boom'
    expect(errorDetail(named)).toBe('Boom')
    expect(oldDetail(named)).toBe('')
    expect(errorDetail({ error: 'ENOENT' })).toBe('ENOENT')
    // The old one-layer rule handed back an Error object here and the gate
    // answered false; the shared rule peels it to the string below.
    expect(errorDetail({ error: new Error(IMPORT_PDF_TOO_LARGE) })).toBe(IMPORT_PDF_TOO_LARGE)
    expect(errorDetail(42)).toBe('42')
    expect(errorDetail({ message: 'plain object' })).toBe('[object Object]')
  })

  it('unwraps nested verdicts and stops at a bounded depth', () => {
    expect(errorDetail({ error: { error: new Error(IMPORT_PDF_TOO_LARGE) } }))
      .toBe(IMPORT_PDF_TOO_LARGE)
    expect(errorDetail({ error: { error: { error: 'ENOENT' } } })).toBe('ENOENT')
    let deep: unknown = 'bottom'
    for (let i = 0; i < 40; i++) deep = { error: deep }
    expect(typeof errorDetail(deep)).toBe('string')
    expect(errorDetail(deep).length).toBeLessThan(200)
    const circle: { error?: unknown } = {}
    circle.error = circle
    expect(typeof errorDetail(circle)).toBe('string')
  })

  it('the renderer classifier reads the same rule', () => {
    const values: unknown[] = [
      new Error('ECONNREFUSED'), 'ENOENT', { error: 'ENOENT' },
      { error: { error: new Error('fetch failed') } }, null, 7
    ]
    for (const value of values) expect(failureDetail(value)).toBe(errorDetail(value))
  })

  it('both size gates recognise a wrapped verdict now', () => {
    expect(isImportPdfTooLargeError({ error: { error: new Error(IMPORT_PDF_TOO_LARGE) } }))
      .toBe(true)
    expect(isExportTextTooLargeError({ error: { error: new Error(EXPORT_TEXT_TOO_LARGE) } }))
      .toBe(true)
    expect(isImportPdfTooLargeError(new Error(IMPORT_PDF_TOO_LARGE))).toBe(true)
    expect(isExportTextTooLargeError(`Error invoking remote method: ${EXPORT_TEXT_TOO_LARGE}`))
      .toBe(true)
    expect(isImportPdfTooLargeError(new Error('fetch failed'))).toBe(false)
    expect(isExportTextTooLargeError(null)).toBe(false)
  })

  it('both gates and the classifier import the shared rule', () => {
    expect(read('shared/ipcInputCaps.ts')).toContain("import { errorDetail } from './errorDetail'")
    expect(read('src/lib/actionFailure.ts')).toContain("import { errorDetail } from '../../shared/errorDetail'")
    expect(read('shared/ipcInputCaps.ts')).toContain('return errorDetail(error).includes(IMPORT_PDF_TOO_LARGE)')
    expect(read('src/lib/actionFailure.ts')).toContain('return errorDetail(error)')
  })
})

describe('indexed lookups on the render path', () => {
  it('the field index answers exactly what find and filter answered', () => {
    const index = documentFieldIndex(rows)
    expect(index.editableCount).toBe(rows.filter((f) => f.editable).length)
    for (const name of ['title', 'identifiers.arxiv', 'id', 'missing']) {
      expect(index.byName.get(name)).toEqual(rows.find((f) => f.name === name))
    }
    expect(index.byName.get('title')?.value).toBe('A')
    expect(documentFieldIndex([]).byName.size).toBe(0)
    expect(documentFieldIndex([]).editableCount).toBe(0)
  })

  it('the details panel builds it once per document', () => {
    const panel = read('src/components/DetailsPanel.tsx')
    expect(panel).toContain('documentFieldIndex(allFields)')
    expect(panel).toContain('fieldIndex.byName.get(name)')
    expect(panel).toContain('editableCount: fieldIndex.editableCount')
    expect(panel).not.toContain('allFields.find(')
  })

  it('the reader indexes the selected mark once per annotation table', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('new Map(anns.map((a) => [a.id, a]))')
    expect(viewer).toContain('sel === null ? null : annsById.get(sel) || null')
    expect(viewer).not.toContain('anns.find((a) => a.id === sel)')
  })

  it('switching language no longer re-reads the table or re-subscribes', () => {
    const app = readAppSource(read)
    expect(app).toContain('}, [loadNotes, reloadNotes, refreshAnns])')
    expect(app).not.toContain('[loadNotes, reloadNotes, language, refreshAnns]')
    expect(app).toContain('const tr = translatorRef.current')
    expect(app).toContain("setErr(translatorRef.current('云端操作没有生效，本地改动仍在。'))")
    expect(app).toContain('const offAnns = window.api.onAnnotationsChanged(refreshAnns)')
  })
})

describe('the two standing tooltips use plain language', () => {
  const zhKeys = [
    '选一份已有的授权文件，用来接入你的 Mendeley 账号',
    '主题、字号、PDF 目录、命名模板、全文索引；导入授权文件、检查更新与项目主页也在这里'
  ]

  it('both sentences are whole dictionary keys with English answers', () => {
    const keys = new Set(translatedKeys())
    const en = makeTranslator('en')
    for (const key of zhKeys) expect(keys.has(key), key).toBe(true)
    expect(en(zhKeys[0]!)).toBe('Choose an existing authorization file to connect your Mendeley account')
    expect(en(zhKeys[1]!)).toContain('importing an authorization file')
    for (const key of zhKeys) expect(en(key)).not.toContain('token')
  })

  it('the tooltips call them and no longer show a file name', () => {
    const toolbar = read('src/components/Toolbar.tsx')
    for (const key of zhKeys) expect(toolbar).toContain(`t('${key}')`)
    expect(toolbar).not.toContain('token.json')
    expect(toolbar).not.toContain('导入 token')
  })
})
