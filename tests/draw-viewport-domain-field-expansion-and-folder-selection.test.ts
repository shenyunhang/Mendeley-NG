import { readAppSource } from './appSource'
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  MAX_DRAW_VIEWPORT_CSS_PX,
  bitmapPixelSize,
  viewportDrawingAllowed
} from '../src/lib/bitmapPixelSize'
import { DEFAULT_HIGHLIGHT_COLOR, annotationDotColor, highlightWash } from '../src/lib/pdfgeom'
import { allDocumentFields, documentFieldsToPatch } from '../src/lib/allDocumentFields'
import { MAX_CLOUD_BODY_STRING } from '../shared/ipcInputCaps'
import { citationCountChanges, applyCitationCountChanges } from '../shared/citationCountsChanged'
import { MAX_CITATION_ENTRIES_PER_ROW, mergeCitationCountTable } from '../shared/citationCountsTable'
import type { CitationCountChange, CitationCountEntry, CitationCountsChanged, CitationCountsTable, Doc } from '../shared/types'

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
/** Source-string guards must survive a CRLF checkout on windows-latest. */
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const paper = (patch: Record<string, unknown>): Doc => ({ id: 'paper-1', ...patch } as Doc)
const entry = (source: string, count: number): CitationCountEntry =>
  ({ source, count, doi: '10.1038/nature14539', fetchedAt: '2026-12-29T01:00:00.000Z' } as CitationCountEntry)
const change = (docId: string, ...entries: CitationCountEntry[]): CitationCountChange =>
  ({ docId, entries })

describe('one viewport domain covers every drawing consumer', () => {
  it('accepts a letter page at the reader maximum scale', () => {
    expect(viewportDrawingAllowed({ width: 612 * 6, height: 792 * 6 })).toBe(true)
    expect(viewportDrawingAllowed({ width: 0.2, height: 0.3 })).toBe(true)
    expect(MAX_DRAW_VIEWPORT_CSS_PX).toBe(120_000)
    expect(viewportDrawingAllowed({ width: MAX_DRAW_VIEWPORT_CSS_PX, height: 1 })).toBe(true)
  })

  it('refuses non-finite, non-positive and astronomical viewports', () => {
    for (const bad of [NaN, Infinity, -Infinity, 0, -1, MAX_DRAW_VIEWPORT_CSS_PX + 1, 1e308]) {
      expect(viewportDrawingAllowed({ width: bad, height: 792 })).toBe(false)
      expect(viewportDrawingAllowed({ width: 612, height: bad })).toBe(false)
    }
    expect(viewportDrawingAllowed(null)).toBe(false)
    expect(viewportDrawingAllowed(undefined)).toBe(false)
  })

  it('does not change the shared pixel-size rule', () => {
    expect(bitmapPixelSize({ width: 100.9, height: 50.5 }, 2)).toEqual({ width: 201, height: 101 })
  })

  it('gates both viewer chains and the continuous column before sizing a canvas', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    const column = read('src/lib/hooks/useContinuousPages.ts')
    expect((viewer.match(/viewportDrawingAllowed\(viewport\)/g) ?? [])).toHaveLength(2)
    expect(viewer.indexOf("throw new Error('pdf viewport outside the drawing domain')"))
      .toBeGreaterThan(viewer.indexOf('const renderTo = useCallback('))
    expect(viewer.indexOf('if (!viewportDrawingAllowed(viewport)) return'))
      .toBeGreaterThan(viewer.indexOf('const render = useCallback('))
    expect(column).toContain('if (!viewportDrawingAllowed(viewport)) return')
    expect(column.indexOf('if (!viewportDrawingAllowed(viewport)) return'))
      .toBeLessThan(column.indexOf('const pixels = bitmapPixelSize(viewport, dpr)'))
  })
})

describe('one colour domain covers both annotation surfaces', () => {
  it('honours only a plain six-digit hex', () => {
    expect(annotationDotColor('#8ed6f5')).toBe('#8ed6f5')
    expect(annotationDotColor('#A99BF5')).toBe('#A99BF5')
    for (const bad of [undefined, '', 'red', 'url(x)', '#fff); background: red', '#12345']) {
      expect(annotationDotColor(bad)).toBe(DEFAULT_HIGHLIGHT_COLOR)
    }
    expect(highlightWash('url(x)')).toContain(DEFAULT_HIGHLIGHT_COLOR)
  })

  it('the outline dot no longer writes the raw annotation colour into CSS', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('style={{ background: annotationDotColor(a.color) }}')
    expect(viewer).not.toContain('style={{ background: a.color }}')
  })
})

describe('the field expansion answers in the same domain as the PATCH body', () => {
  it('bounds the root key walk', () => {
    const wide: Record<string, unknown> = {}
    for (let i = 0; i < 200; i++) wide[`k${i}`] = `v${i}`
    const rows = allDocumentFields(paper(wide))
    expect(rows.length).toBe(128)
    expect(rows.every((f) => f.name === 'id' || f.name.startsWith('k'))).toBe(true)
  })

  it('bounds the total row count even when each array is individually legal', () => {
    const arrays = Array.from({ length: 4 }, () => Array.from({ length: 1024 }, (_, i) => `v${i}`))
    const rows = allDocumentFields(paper({ a: arrays[0], b: arrays[1], c: arrays[2], d: arrays[3] }))
    expect(rows.length).toBe(2048)
  })

  it('caps a cached string and a stringified object before the panel renders them', () => {
    const long = 'x'.repeat(MAX_CLOUD_BODY_STRING + 500)
    const d = paper({ note: long, nested: { blob: 'y'.repeat(MAX_CLOUD_BODY_STRING + 500) } })
    expect(allDocumentFields(d).find((f) => f.name === 'note')?.value).toHaveLength(MAX_CLOUD_BODY_STRING)
    const objectRow = allDocumentFields(paper({ identifiers: { blob: { long } } }))
      .find((f) => f.name === 'identifiers.blob')
    expect(objectRow?.value).toHaveLength(MAX_CLOUD_BODY_STRING)
    expect(objectRow?.value.startsWith('{"long":"xxxx')).toBe(true)
  })

  it('caps the joined people row', () => {
    const people = Array.from({ length: 1024 }, () => ({ last_name: 'D'.repeat(1000), first_name: 'J' }))
    const value = allDocumentFields(paper({ authors: people })).find((f) => f.name === 'authors')?.value
    expect(value).toHaveLength(MAX_CLOUD_BODY_STRING)
  })

  it('bounds the edit walk on the way back to a PATCH body', () => {
    const edits: Record<string, string> = {}
    for (let i = 0; i < 2100; i++) edits[`k${i}`] = 'v'
    const body = documentFieldsToPatch(edits, [], paper({}))
    expect(Object.keys(body)).toHaveLength(2048)
  })
})

describe('the renderer answers in the producer batch domain', () => {
  it('takes a prefix of one message in arrival order', () => {
    const many = Array.from({ length: 1030 }, (_, i) => change(`d${i}`, entry('crossref', i)))
    const got = citationCountChanges({ changes: many })
    expect(got).toHaveLength(1024)
    expect(got[0]).toBe(many[0])
    expect(got[1023]).toBe(many[1023])
    expect(citationCountChanges({ changes: [] })).toEqual([])
    expect(citationCountChanges({ changes: 'bad' } as unknown as CitationCountsChanged)).toEqual([])
  })

  it('caps entries per paper in the shared value rule', () => {
    expect(MAX_CITATION_ENTRIES_PER_ROW).toBe(32)
    const entries = Array.from({ length: 40 }, (_, i) => entry(`s${i}`, i))
    const table = mergeCitationCountTable({}, 'a', entries)
    expect(Object.keys(table.a ?? {})).toHaveLength(32)
  })

  it('keeps the reference per-paper walk for ordinary payloads', () => {
    const table: CitationCountsTable = { a: { crossref: entry('crossref', 7) } }
    const payloads: CitationCountsChanged[] = [
      change('a', entry('crossref', 7)),
      { changes: [change('a', entry('openalex', 4)), change('b', entry('crossref', 2))] }
    ]
    for (const payload of payloads) {
      const reference = citationCountChanges(payload)
        .reduce((t, c) => mergeCitationCountTable(t, c.docId, c.entries), table)
      expect(applyCitationCountChanges(table, payload)).toEqual(reference)
    }
  })
})

describe('a late folder delete answer asks the updater, not the old closure', () => {
  it('uses a functional updater and drops the stale dependency', () => {
    const app = readAppSource(read)
    expect(app).toContain('setFolderId((cur) => (cur && gone.has(cur) ? null : cur))')
    expect(app).not.toContain('if (folderId && gone.has(folderId)) setFolderId(null)')
    const at = app.indexOf('const deleteFolder = useCallback(')
    const tail = app.slice(at, at + 1400)
    expect(tail).toContain('}, [folders, tree, askConfirm])')
    expect(tail).not.toContain('folderId])')
  })
})
