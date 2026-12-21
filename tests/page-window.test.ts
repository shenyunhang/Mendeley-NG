import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import {
  PAGE_WINDOW_CUSHION,
  pageInWindow,
  pageWindowFor
} from '../src/lib/pageWindow'

const ROOT = path.resolve(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

describe('the detector', () => {
  it('can see a column that keeps a canvas on every page', () => {
    const full = pageWindowFor([], 400)
    expect(full.end - full.start + 1).toBeLessThan(10)
    expect(pageInWindow(399, full)).toBe(false)
    expect(pageInWindow(1, full)).toBe(true)
  })
})

describe('pageWindowFor', () => {
  it('keeps the observer margin plus a cushion on either side', () => {
    expect(pageWindowFor([20, 21, 22], 400)).toEqual({
      start: 20 - PAGE_WINDOW_CUSHION,
      end: 22 + PAGE_WINDOW_CUSHION
    })
  })

  it('clamps both ends to the paper', () => {
    expect(pageWindowFor([1, 2], 9)).toEqual({ start: 1, end: 5 })
    expect(pageWindowFor([8, 9], 9)).toEqual({ start: 5, end: 9 })
    expect(pageWindowFor([1], 2)).toEqual({ start: 1, end: 2 })
  })

  it('ignores malformed and out-of-range page numbers', () => {
    expect(pageWindowFor([0, -3, Number.NaN, 401, 900, 5], 400)).toEqual({
      start: 2,
      end: 8
    })
  })

  it('keeps the previous window when the observer has nothing to say', () => {
    const previous = { start: 40, end: 46 }
    expect(pageWindowFor([], 400, undefined, previous)).toEqual(previous)
    expect(pageWindowFor([], 3, undefined, previous)).toEqual({ start: 3, end: 3 })
  })

  it('starts at the top of the column before the first observer callback', () => {
    expect(pageWindowFor([], 400)).toEqual({ start: 1, end: 7 })
    expect(pageWindowFor([], 2)).toEqual({ start: 1, end: 2 })
    expect(pageWindowFor([], 0)).toEqual({ start: 1, end: 0 })
  })

  it('moves with the reader instead of growing towards both ends', () => {
    const top = pageWindowFor([2, 3], 400)
    const bottom = pageWindowFor([390, 391], 400, undefined, top)
    expect(bottom.start).toBeGreaterThan(380)
    expect(pageInWindow(3, bottom)).toBe(false)
    expect(bottom.end - bottom.start + 1).toBeLessThan(10)
  })

  it('accepts a different cushion without changing the rule', () => {
    expect(pageWindowFor([10], 400, 1)).toEqual({ start: 9, end: 11 })
    expect(pageWindowFor([10], 400, 0)).toEqual({ start: 10, end: 10 })
  })
})

describe('the continuous column wiring', () => {
  const hook = read('src/lib/hooks/useContinuousPages.ts')
  const viewer = read('src/components/PdfViewer.tsx')

  it('forgets paint records for canvases that left the window', () => {
    expect(hook).toContain('painted.current.delete(n)')
    expect(hook).toContain('advanceWindow(visible.current)')
    expect(hook).toContain('SIZE_MEASURE_BATCH')
  })

  it('mounts only the windowed pages but keeps every wrapper', () => {
    expect(viewer).toContain('pageInWindow(n, pageWindow)')
    expect(viewer).toContain('{mounted && (')
    expect(viewer).toContain('useMemo(() => pageNumbers(numPages), [numPages])')
  })

  it('measures sizes in batches through one state update', () => {
    expect(viewer).toContain('sizeOfBatch')
    expect(viewer).toContain('measuredRef.current.clear()')
    // The bounded retry owns the batch's Promise.all now; a page that did
    // not answer gets a second read before the size table keeps a hole.
    expect(viewer).toContain('await measuredSizeBatch(missing, measurePage, current)')
  })
})
