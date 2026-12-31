import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { isAnnotationSyncIntentAllowed } from '../shared/annotationSyncIntent'
import { isDestinationPageAllowed, MAX_READING_PAGE } from '../shared/readingPage'
import { MAX_EXPORT_PATH_LENGTH } from '../shared/ipcInputCaps'
import { boundedSkipSampleName } from '../shared/skipSample'
import { MAX_CORPUS_BYTES } from '../shared/readBudget'
import { annotationPages } from '../src/lib/annotationPages'
import { fromCloudPositions, posToRect, type Rect } from '../src/lib/pdfgeom'
import { overlayHitBounds, sameOverlayHit, type OverlayHitFacts } from '../src/lib/annotationOverlay'
import { sortedNoteRows } from '../src/lib/notesRows'
import { toAnnotationsMarkdown } from '../src/lib/export'
import { canServePdf, pdfPathKey } from '../shared/pathPolicy'
import { MAX_DIALOG_TEXT } from '../shared/ipcInputCaps'
import type { Annotation, CloudAnnotation, Doc } from '../shared/types'

const root = path.resolve(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n')

const corners = (page: number, ax = 1, ay = 2, bx = 4, by = 6) => [
  { top_left: { x: ax, y: ay }, bottom_right: { x: bx, y: by }, page }
]
const cloud = (positions: ReturnType<typeof corners>): CloudAnnotation => ({
  id: 'c1',
  document_id: 'd1',
  type: 'highlight',
  text: 'a sentence',
  positions
})
const intent = (positions: unknown) =>
  ({ docId: 'd1', cloud: [{ ...cloud([]), positions }], uploaded: [] })

const ann = (over: Partial<Annotation> = {}): Annotation => ({
  id: 'a1',
  docId: 'd1',
  page: 3,
  type: 'highlight',
  color: '#ffd54f',
  rects: [],
  created: '2026-12-20T00:00:00.000Z',
  ...over
})

describe('a cloud corner pair is a page and a finite derived box', () => {
  it('the shared destination domain is the one the intent reads', () => {
    expect(isDestinationPageAllowed(1)).toBe(true)
    expect(isDestinationPageAllowed(MAX_READING_PAGE)).toBe(true)
    // The predicate bounds the range; `cloudPositionsAllowed` adds the
    // integer check that a page key needs.
    expect(isDestinationPageAllowed(1.5)).toBe(true)
    expect(isDestinationPageAllowed(0)).toBe(false)
    expect(isDestinationPageAllowed(MAX_READING_PAGE + 1)).toBe(false)
    expect(isDestinationPageAllowed(Number.POSITIVE_INFINITY)).toBe(false)
  })

  it('an ordinary corner pair still passes the scoped sync intent', () => {
    expect(isAnnotationSyncIntentAllowed(intent(corners(1)))).toBe(true)
    expect(isAnnotationSyncIntentAllowed(intent(corners(MAX_READING_PAGE)))).toBe(true)
  })

  it('finite corners whose difference overflows are refused before the write', () => {
    expect(isAnnotationSyncIntentAllowed(intent(corners(1, -1e308, 0, 1e308, 0)))).toBe(false)
    expect(isAnnotationSyncIntentAllowed(intent(corners(1, 0, -1e308, 1, 1e308)))).toBe(false)
  })

  it('fractional, zero and astronomical pages are refused', () => {
    expect(isAnnotationSyncIntentAllowed(intent(corners(1.5)))).toBe(false)
    expect(isAnnotationSyncIntentAllowed(intent(corners(0)))).toBe(false)
    expect(isAnnotationSyncIntentAllowed(intent(corners(-2)))).toBe(false)
    expect(isAnnotationSyncIntentAllowed(intent(corners(MAX_READING_PAGE + 1)))).toBe(false)
  })

  it('fromCloudPositions drops malformed corners and out-of-domain pages', () => {
    const c = cloud([]) as unknown as CloudAnnotation
    ;(c as { positions: unknown[] }).positions = [
      { top_left: { x: 1, y: 2 }, bottom_right: { x: 4, y: 6 }, page: 2 },
      { top_left: { x: -1e308, y: 0 }, bottom_right: { x: 1e308, y: 1 }, page: 2 },
      { top_left: { x: 1, y: 2 }, bottom_right: { x: 4, y: 6 }, page: 0 },
      { top_left: { x: 1, y: 2 }, bottom_right: { x: 4, y: 6 }, page: MAX_READING_PAGE + 1 },
      { page: 1 }
    ]
    expect(fromCloudPositions(c)).toEqual([{ page: 2, x: 1, y: 2, w: 3, h: 4 }])
  })

  it('a reversed corner pair still measures correctly', () => {
    expect(fromCloudPositions(cloud(corners(7, 10, 50, 5, 20)))).toEqual([
      { page: 7, x: 5, y: 20, w: 5, h: 30 }
    ])
  })

  it('posToRect answers a zero rect for a non-finite position too', () => {
    expect(posToRect({ page: 1, x: NaN, y: 0, w: 1, h: 1 }, { w: 200, h: 400 }))
      .toEqual({ x: 0, y: 0, w: 0, h: 0 })
    expect(posToRect({ page: 1, x: 0, y: 0, w: Number.POSITIVE_INFINITY, h: 1 }, { w: 200, h: 400 }))
      .toEqual({ x: 0, y: 0, w: 0, h: 0 })
    expect(posToRect({ page: 1, x: 10, y: 20, w: 20, h: 10 }, { w: 200, h: 400 }))
      .toEqual({ x: 0.05, y: 0.925, w: 0.1, h: 0.025 })
  })
})

describe('the drawn overlay and the four page consumers share one value domain', () => {
  it('a NaN rect cannot reach a CSS percentage', () => {
    expect(overlayHitBounds({ x: NaN, y: 0, w: 0.2, h: 0.02 }))
      .toEqual({ left: '0%', top: '0%', width: '0%', height: '0%' })
    expect(overlayHitBounds({ x: 0.1, y: 0.2, w: 0.3, h: 0.04 }))
      .toEqual({ left: '10%', top: '20%', width: '30%', height: '4%' })
  })

  it('two NaN rects still compare equal so the memo does not repaint forever', () => {
    const onSelect = () => {}
    const facts = (rect: Rect): OverlayHitFacts => ({
      id: 'a1', rect, selected: false, note: '', color: '#ffd54f',
      highlightLabel: '高亮', onSelect
    })
    expect(sameOverlayHit(facts({ x: NaN, y: 0, w: 1, h: 1 }), facts({ x: NaN, y: 0, w: 1, h: 1 })))
      .toBe(true)
    expect(sameOverlayHit(facts({ x: 0, y: 0, w: 1, h: 1 }), facts({ x: NaN, y: 0, w: 1, h: 1 })))
      .toBe(false)
  })

  it('annotationPages is the one rule the notes list, the export and the copy text read', () => {
    expect(annotationPages(ann({ pos: [{ page: NaN, x: 0, y: 0, w: 1, h: 1 }] }))).toEqual([])
    expect(annotationPages(ann({ page: NaN }))).toEqual([])
    const doc: Doc = { id: 'd1', title: 'A paper' }
    const bad = ann({ page: NaN, text: 'a sentence' })
    expect(sortedNoteRows([bad], new Map([['d1', doc]]), false)[0]?.page).toBe(1)
    const out = toAnnotationsMarkdown([doc], [bad], [doc])
    expect(out).toContain('> — p1')
    expect(out).not.toContain('pNaN')
    for (const file of [
      'src/lib/notesRows.ts', 'src/lib/export.ts', 'src/lib/hooks/usePaneActions.ts', 'src/lib/hooks/usePdfAnnotations.ts'
    ]) {
      expect(read(file)).toContain('annotationPages')
    }
  })

  it('the sidebar jump clamps through goPage rather than setting page directly', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('goPage(a.page)')
    expect(viewer).not.toContain('setPage(a.page)')
    expect((viewer.match(/annotationPages\(a\)/g) ?? [])).toHaveLength(2)
  })
})

describe('the last two main-process producers read their own existing caps', () => {
  it('both knownSet producers bound localPdf before pdfPathKey resolves it', () => {
    for (const file of ['electron/main/index.ts', 'electron/main/ipc/system.ts']) {
      const src = read(file)
      expect(src).toContain('pdfPathKey(p)')
      expect(src).toContain('isWithinLength(p, MAX_EXPORT_PATH_LENGTH)')
      expect(src.indexOf('isWithinLength(p, MAX_EXPORT_PATH_LENGTH')).toBeLessThan(src.indexOf('pdfPathKey(p)'))
    }
    // An over-long hand-edited row resolves to a short absolute path. The
    // trust boundary's knownSet arm has no length check, so the producer
    // has to keep that row out of the set entirely.
    const long = 'C:' + path.sep + 'a' + (path.sep + '..').repeat(MAX_EXPORT_PATH_LENGTH / 3) + path.sep + 'token.json'
    expect(long.length).toBeGreaterThan(MAX_EXPORT_PATH_LENGTH)
    expect(pdfPathKey(long).length).toBeLessThan(MAX_EXPORT_PATH_LENGTH)
    expect(canServePdf({ candidate: pdfPathKey(long), roots: [], knownSet: new Set([pdfPathKey(long)]) }))
      .toBe(true)
  })

  it('the full-text status current and the corpus writer are both capped', () => {
    const ft = read('electron/main/fulltext.ts')
    expect(ft).toContain('progress.current = boundedSkipSampleName(cur)')
    expect(ft).toContain('if (anchor.byteAt + buf.length > MAX_CORPUS_BYTES) return anchor')
    expect(ft.indexOf('if (anchor.byteAt + buf.length > MAX_CORPUS_BYTES) return anchor'))
      .toBeLessThan(ft.indexOf('await out.write(buf, 0, buf.length, anchor.byteAt)'))
    expect(MAX_CORPUS_BYTES).toBe(320 * 1024 * 1024)
    expect(boundedSkipSampleName('a'.repeat(MAX_DIALOG_TEXT + 50)).length).toBe(MAX_DIALOG_TEXT)
  })

  it('the start-up push reads the shape door as well as the id door', () => {
    const marks = read('electron/main/ipc/marks.ts')
    const from = marks.indexOf('const created = await c.createAnnotation(')
    const block = marks.slice(from, from + 1100)
    expect(block).toContain('isCloudAnswerAllowed(created) && isCloudIdAllowed(created.id)')
    expect(block.indexOf('isCloudIdAllowed(created.id)')).toBeLessThan(block.indexOf('remoteId: created.id'))
  })
})
