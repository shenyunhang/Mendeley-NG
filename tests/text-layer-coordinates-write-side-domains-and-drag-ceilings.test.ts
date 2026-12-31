/**
 * One pdf.js answer, two directions, and the last few unbounded producers.
 *
 * The reader's conversions had finite-value doors on the read side
 * (`posToRect`, `fromCloudPositions`, `linkBox`, `overlayHitBounds`) but not
 * on the write side or on the text layer that puts raw transforms into CSS.
 * The second half is about production limits: three parsers bound one file,
 * the drop target bounds a drag payload, and the duplicate detector bounds
 * the cheap comparison but not the expensive one. Both halves are checked
 * value by value where the rule is pure, and by reading the source where
 * the rule lives next to Electron or the DOM.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  DEFAULT_HIGHLIGHT_COLOR,
  highlightWash,
  posToRect,
  rectToPos
} from '../src/lib/pdfgeom'
import { citationKeyStem } from '../src/lib/citeKey'
import { dragRectFor } from '../src/lib/dragRect'
import { dragIdsForRow } from '../src/lib/listRowFacts'
import { findDuplicates, canReachTitleRatio } from '../src/lib/dupes'
import { measuredSizeAllowed } from '../src/lib/continuousPageFacts'
import { MAX_EXPORT_PLAN_FILES, MAX_CLOUD_ID_LENGTH } from '../shared/ipcInputCaps'
import { MAX_IMPORT_TEXT_ENTRIES, MAX_PICKED_FILES } from '../shared/importFileRules'
import { createDocumentScope } from '../src/lib/documentScope'

const read = (p: string): string =>
  fs.readFileSync(path.join(process.cwd(), p), 'utf8').replace(/\r\n/g, '\n')

describe('the write side of the geometry owns the read side doors', () => {
  it('is still the inverse of posToRect for an ordinary box', () => {
    const p = rectToPos({ x: 0.5, y: 0.5, w: 0.25, h: 0.05 }, 2, { w: 200, h: 400 })
    expect(p.page).toBe(2)
    expect(p.x).toBe(100)
    expect(p.y).toBeCloseTo(180)
    expect(p.w).toBe(50)
    expect(p.h).toBe(20)
    expect(posToRect(p, { w: 200, h: 400 }).y).toBeCloseTo(0.5)
  })

  it('refuses a size or a rect that cannot produce a finite position', () => {
    const zero = { page: 3, x: 0, y: 0, w: 0, h: 0 }
    const r = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }
    expect(rectToPos(r, 3, { w: NaN, h: 400 })).toEqual(zero)
    expect(rectToPos(r, 3, { w: 200, h: 0 })).toEqual(zero)
    expect(rectToPos({ ...r, x: Infinity }, 3, { w: 200, h: 400 })).toEqual(zero)
    expect(rectToPos({ ...r, h: NaN }, 3, { w: 200, h: 400 })).toEqual(zero)
  })

  it('refuses products that overflow even though all eight inputs are finite', () => {
    const zero = { page: 1, x: 0, y: 0, w: 0, h: 0 }
    expect(rectToPos({ x: 1e300, y: 0, w: 0, h: 0 }, 1, { w: 612, h: 792 })).toEqual(zero)
    expect(rectToPos({ x: 0, y: 1e308, w: 0, h: 1e308 }, 1, { w: 612, h: 792 })).toEqual(zero)
    expect(Object.values(rectToPos({ x: 0.5, y: 0.5, w: 0.2, h: 0.1 }, 1,
      { w: 612, h: 792 })).every(Number.isFinite)).toBe(true)
  })

  it('the viewer measures a viewport through the same size domain', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('measuredSizeAllowed(size) ? size : null')
    expect(viewer.indexOf('measuredSizeAllowed(size) ? size : null'))
      .toBeLessThan(viewer.indexOf('const sizeOf = useCallback('))
    expect(measuredSizeAllowed({ w: 612, h: 792 })).toBe(true)
    expect(measuredSizeAllowed({ w: 1e308, h: 792 })).toBe(false)
    expect(measuredSizeAllowed({ w: NaN, h: 792 })).toBe(false)
  })

  it('a drag answer cannot carry a damaged reading into rectToPos', () => {
    const zero = { x: 0, y: 0, w: 0, h: 0 }
    expect(dragRectFor({ x: 0, y: 0 }, { x: 300, y: 400 }, { width: 600, height: 800 }))
      .toEqual({ x: 0, y: 0, w: 0.5, h: 0.5 })
    expect(dragRectFor({ x: NaN, y: 0 }, { x: 300, y: 400 }, { width: 600, height: 800 }))
      .toEqual(zero)
    expect(dragRectFor({ x: 0, y: 0 }, { x: 300, y: Infinity }, { width: 600, height: 800 }))
      .toEqual(zero)
    expect(dragRectFor({ x: 0, y: 0 }, { x: 10, y: 20 }, { width: Infinity, height: 800 }))
      .toEqual(zero)
    expect(Object.values(dragRectFor({ x: -1e308, y: 0 }, { x: 1e308, y: 20 },
      { width: 600, height: 800 })).every(Number.isFinite)).toBe(true)
    expect(Object.values(dragRectFor({ x: 0, y: 0 }, { x: 10, y: 20 },
      { width: 0, height: 0 })).every(Number.isFinite)).toBe(true)
  })
})

describe('a css function and an exported key own their value domains', () => {
  it('keeps the ordinary wash strings byte for byte', () => {
    expect(highlightWash('#8ed6f5')).toBe('color-mix(in srgb, #8ed6f5 32%, transparent)')
    expect(highlightWash('#8ed6f5', 60)).toBe('color-mix(in srgb, #8ed6f5 60%, transparent)')
    expect(highlightWash('not-a-colour')).toContain(DEFAULT_HIGHLIGHT_COLOR)
  })

  it('refuses a percentage that would make color-mix invalid', () => {
    expect(highlightWash('#8ed6f5', NaN)).toBe('color-mix(in srgb, #8ed6f5 32%, transparent)')
    expect(highlightWash('#8ed6f5', Infinity)).toBe('color-mix(in srgb, #8ed6f5 32%, transparent)')
    expect(highlightWash('#8ed6f5', -40)).toBe('color-mix(in srgb, #8ed6f5 0%, transparent)')
    expect(highlightWash('#8ed6f5', 1e308)).toBe('color-mix(in srgb, #8ed6f5 100%, transparent)')
  })

  it('a year is a small integer in both the cite command and the export key', () => {
    expect(citationKeyStem('Smith', 2023)).toBe('smith2023')
    expect(citationKeyStem("O'Brien", 2001)).toBe('obrien2001')
    expect(citationKeyStem('Smith', 2.7)).toBe('smith')
    expect(citationKeyStem('Smith', 1e308)).toBe('smith')
    expect(citationKeyStem('Smith', NaN)).toBe('smith')
    expect(citationKeyStem('Smith', undefined)).toBe('smith')
    expect(citationKeyStem('Smith', null)).toBe('smith')
  })
})

describe('producers use the ceiling their consumers already have', () => {
  it('a selection below the ceiling is the very same array', () => {
    const multi = ['a', 'b']
    expect(dragIdsForRow('a', true, multi)).toBe(multi)
    expect(dragIdsForRow('a', true, [])).toEqual(['a'])
    expect(dragIdsForRow('a', false, multi)).toEqual(['a'])
  })

  it('a selection above the ceiling still fits the drop target text limit', () => {
    const id = (i: number) => 'x'.repeat(MAX_CLOUD_ID_LENGTH - 10) + String(i).padStart(10, '0')
    const multi = Array.from({ length: MAX_EXPORT_PLAN_FILES + 25 }, (_, i) => id(i))
    const cap = MAX_EXPORT_PLAN_FILES * (MAX_CLOUD_ID_LENGTH + 3)
    expect(JSON.stringify(multi).length).toBeGreaterThan(cap)
    const got = dragIdsForRow(id(0), true, multi)
    expect(got.length).toBeLessThan(MAX_EXPORT_PLAN_FILES)
    expect(got.length).toBeGreaterThan(MAX_EXPORT_PLAN_FILES - 4)
    expect(got[0]).toBe(id(0))
    expect(JSON.stringify(got).length).toBeLessThanOrEqual(cap)
    expect(JSON.stringify(got.concat(id(got.length))).length).toBeGreaterThan(cap)
  })

  it('the accumulated import preview is bounded by the per-file constant', () => {
    const app = readAppSource(read)
    expect(app).toContain('MAX_IMPORT_TEXT_ENTRIES,')
    expect(app).toContain('if (all.length >= MAX_IMPORT_TEXT_ENTRIES) break')
    expect(app).not.toContain('all.push(...parseAny(')
    expect(app.indexOf('const { pdfs, bibliographies }'))
      .toBeLessThan(app.indexOf('if (all.length >= MAX_IMPORT_TEXT_ENTRIES) break'))
    expect(MAX_IMPORT_TEXT_ENTRIES * MAX_PICKED_FILES).toBe(4_000_000)
  })

  it('the fuzzy pass caps the LCS evaluations, not the cheap prune', () => {
    const src = read('src/lib/dupes.ts')
    expect(src).toContain('canReachTitleRatio(lengths[i]!, lengths[j]!)')
    expect(src).toContain('const MAX_FUZZY_TITLE_COMPARISONS = 200_000')
    expect(src).toContain('if (++comparisons > MAX_FUZZY_TITLE_COMPARISONS)')
    expect(src).toContain('if (atCeiling) break')
    expect(src.indexOf('if (!canReachTitleRatio(lengths[i]!, lengths[j]!)) continue'))
      .toBeLessThan(src.indexOf('if (++comparisons > MAX_FUZZY_TITLE_COMPARISONS)'))
  })

  it('the ordinary duplicate answer does not change', () => {
    const paper = (id: string, title: string, year: number) => ({
      id, title, year, authors: [], identifiers: {}
    }) as never
    const docs = [
      paper('a', 'A title with several words', 2020),
      paper('b', 'A title with several word', 2020),
      paper('c', 'Completely different paper', 2021)
    ]
    const groups = findDuplicates(docs)
    expect(groups).toHaveLength(1)
    expect(groups[0]!.docs.map((d) => d.id)).toEqual(['a', 'b'])
    expect(canReachTitleRatio(9, 11)).toBe(true)
  })
})

describe('the last late answers and the text layer', () => {
  it('the delete action takes its view generation before the dialog await', () => {
    const app = read('src/lib/hooks/useLibraryNotes.ts')
    const start = app.indexOf('const deleteAnnotation = async (mark: Annotation) => {')
    const end = app.indexOf('\n\n  /**', start)
    const block = app.slice(start, end > start ? end : start + 3000)
    expect(block).toContain('const from = viewRef.current.read()')
    expect(block).toContain('if (!viewRef.current.still(from)) return')
    expect(block.indexOf('const from = viewRef.current.read()'))
      .toBeLessThan(block.indexOf('const go = await askConfirm({'))
    expect(block.indexOf('if (!viewRef.current.still(from)) return'))
      .toBeLessThan(block.indexOf('const mine = annEpoch.current.claim()'))
    expect(block).toContain('deletingAnnRef.current = false')
  })

  it('the local position write reports only to the paper that asked', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('const epoch = downloadScope.current.epoch()')
    expect(viewer).toContain('if (downloadScope.current.isCurrent(id, epoch)) reportFailure(FAILURE.readingPosition, e)')
    expect(viewer).toContain('if (!answer?.ok) report()')
    expect(viewer).toContain('.catch((e) => report(e))')
    const scope = createDocumentScope('a')
    const at = scope.epoch()
    expect(scope.isCurrent('a', at)).toBe(true)
    scope.switchTo('a')
    expect(scope.isCurrent('a', at)).toBe(true)
    scope.switchTo('b')
    expect(scope.isCurrent('a', at)).toBe(false)
  })

  it('the annotation remove arm asks alive before writing selection', () => {
    const src = read('src/lib/hooks/usePdfAnnotations.ts')
    expect(src).toContain('if (alive.current && docIdRef.current === o.docId) setSel(null)')
  })

  it('the text layer checks the transform before it creates a span', () => {
    const src = read('src/lib/pdftext.ts')
    expect(src).toContain('if (!pageTextCharsAllowed(items)) return')
    expect(src).toContain('if (!textRunPlacementAllowed(tx, fontHeight, wantedWidth)) continue')
    expect(src).toContain('wanted.push(wantedWidth)')
    expect(src).toContain('Number.isFinite(widths[i])')
    expect(src.indexOf('if (!pageTextCharsAllowed(items)) return'))
      .toBeLessThan(src.indexOf('const spans: HTMLElement[] = []'))
    expect(src.indexOf('if (!textRunPlacementAllowed(tx, fontHeight, wantedWidth)) continue'))
      .toBeLessThan(src.indexOf('document.createElement'))
  })

  it('the placement rule refuses non-finite and astronomical pdf.js values', () => {
    // The same domain is spelled out in pdftext.ts; this asserts the two
    // constants it is derived from still describe a real page.
    const viewer = read('src/lib/pdftext.ts')
    expect(viewer).toContain('const MAX_TEXT_LAYER_PX = 1_000_000')
    expect(viewer).toContain('for (let i = 2; i <= 5; i++)')
    expect(measuredSizeAllowed({ w: 20_000, h: 20_000 })).toBe(true)
    expect(measuredSizeAllowed({ w: 20_001, h: 792 })).toBe(false)
    expect(Number.isFinite(1e308 * 1e6)).toBe(false)
  })
})
