import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import {
  applyVisiblePages,
  unmeasuredPagesFor,
  viewportOf,
  visiblePagesFromScroll
} from '../src/lib/continuousVisibility'
import {
  emptyPageTops,
  extendPageTops,
  pageBoxesNear
} from '../src/lib/continuousGeometry'
import { continuousPageTop, REPAINT_MARGIN_PX } from '../src/lib/continuousScroll'
import { PGAP } from '../src/lib/pdfgeom'

const ROOT = path.resolve(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

/** Sizes of a paper with mixed portrait and landscape pages. */
function sizesOf(count: number): Record<number, { w: number; h: number }> {
  const sizes: Record<number, { w: number; h: number }> = {}
  for (let n = 1; n <= count; n++) {
    sizes[n] = n % 7 === 0 ? { w: 842, h: 595 } : { w: 595, h: 842 }
  }
  return sizes
}

/**
 * The observer's answer, copied from what an IntersectionObserver with
 * `rootMargin` does: every page box in the paper, kept when it overlaps the
 * expanded root box. This is the O(N) reference the geometry must match
 * exactly, not approximately.
 */
function observerAnswer(
  sizes: Record<number, { w: number; h: number }>,
  count: number,
  scale: number,
  scrollTop: number,
  height: number,
  margin: number
): number[] {
  const view = { top: scrollTop, bottom: scrollTop + height }
  const out: number[] = []
  for (let n = 1; n <= count; n++) {
    const top = continuousPageTop(n, sizes, scale, PGAP)
    const bottom = continuousPageTop(n + 1, sizes, scale, PGAP)
    if (top === null || bottom === null) continue
    if (bottom < view.top - margin || top > view.bottom + margin) continue
    out.push(n)
  }
  return out
}

describe('the viewport is one layout read', () => {
  it('answers in content coordinates and survives bad numbers', () => {
    expect(viewportOf(2400, 900)).toEqual({ top: 2400, bottom: 3300 })
    expect(viewportOf(0, 0)).toEqual({ top: 0, bottom: 0 })
    expect(viewportOf(Number.NaN, -20)).toEqual({ top: 0, bottom: 0 })
    expect(viewportOf(100, Number.POSITIVE_INFINITY)).toEqual({ top: 100, bottom: 100 })
  })
})

describe('the geometry answer is the observer answer', () => {
  const sizes = sizesOf(120)
  const tops = extendPageTops(emptyPageTops(), sizes, 120)

  it('matches page for page at every scale, scroll offset and margin', () => {
    let checked = 0
    for (const scale of [0.6, 1, 1.4, 2.2]) {
      for (const height of [420, 900, 1400]) {
        for (const scrollTop of [0, 700, 5100, 24000, 90000]) {
          for (const margin of [0, REPAINT_MARGIN_PX]) {
            const view = viewportOf(scrollTop, height)
            const boxes = pageBoxesNear(tops, scale, PGAP, view, margin)
            expect(visiblePagesFromScroll(view, boxes, margin))
              .toEqual(observerAnswer(sizes, 120, scale, scrollTop, height, margin))
            checked += 1
          }
        }
      }
    }
    expect(checked).toBe(120)
  })

  it('never builds a box per page on a long paper', () => {
    const long = sizesOf(5000)
    const longTops = extendPageTops(emptyPageTops(), long, 5000)
    const view = viewportOf(400000, 900)
    const boxes = pageBoxesNear(longTops, 1, PGAP, view, REPAINT_MARGIN_PX)
    expect(boxes.length).toBeGreaterThan(0)
    expect(boxes.length).toBeLessThan(20)
    const pages = visiblePagesFromScroll(view, boxes)
    expect(pages.length).toBeGreaterThan(0)
    // the reference would walk all five thousand pages for the same answer
    expect(observerAnswer(long, 5000, 1, 400000, 900, REPAINT_MARGIN_PX)).toEqual(pages)
  })

  it('gives nothing while no height is known', () => {
    const view = viewportOf(0, 900)
    expect(visiblePagesFromScroll(view, [], REPAINT_MARGIN_PX)).toEqual([])
    expect(pageBoxesNear(emptyPageTops(), 1, PGAP, view, REPAINT_MARGIN_PX)).toEqual([])
  })
})

describe('a paper whose heights have not arrived yet', () => {
  it('mounts the top of the column rather than waiting for the first batch', () => {
    expect(unmeasuredPagesFor(78)).toEqual([1, 2, 3])
    expect(unmeasuredPagesFor(2)).toEqual([1, 2])
    expect(unmeasuredPagesFor(0)).toEqual([])
    expect(unmeasuredPagesFor(Number.NaN)).toEqual([])
    expect(unmeasuredPagesFor(78, 6)).toEqual([1, 2, 3, 4, 5, 6])
    // `pageWindowFor` adds its own cushion on either side
    expect(unmeasuredPagesFor(78).length).toBe(3)
  })
})

describe('the live set only changes when the answer does', () => {
  it('says whether the frame has news', () => {
    const live = new Set<number>()
    expect(applyVisiblePages(live, [3, 4, 5])).toBe(true)
    expect([...live]).toEqual([3, 4, 5])
    expect(applyVisiblePages(live, [5, 4, 3])).toBe(false)
    expect([...live]).toEqual([3, 4, 5])
    expect(applyVisiblePages(live, [4, 5, 6])).toBe(true)
    expect([...live]).toEqual([4, 5, 6])
    expect(applyVisiblePages(live, [])).toBe(true)
    expect(live.size).toBe(0)
  })

  it('drops duplicates and malformed page numbers', () => {
    const live = new Set<number>([1])
    expect(applyVisiblePages(live, [2, 2, Number.NaN, -1, 0, 3.7])).toBe(true)
    expect([...live]).toEqual([2, 3])
  })

  it('one burst of scroll events at the same offset repaints once', () => {
    const sizes = sizesOf(60)
    const tops = extendPageTops(emptyPageTops(), sizes, 60)
    const live = new Set<number>()
    let repaints = 0
    for (let frame = 0; frame < 12; frame++) {
      // a wheel burst: several events, one settled offset
      for (let event = 0; event < 4; event++) {
        const view = viewportOf(12000, 900)
        const boxes = pageBoxesNear(tops, 1, PGAP, view, REPAINT_MARGIN_PX)
        if (applyVisiblePages(live, visiblePagesFromScroll(view, boxes))) repaints += 1
      }
    }
    expect(repaints).toBe(1)
    // a real scroll still moves the set
    const view = viewportOf(20000, 900)
    const boxes = pageBoxesNear(tops, 1, PGAP, view, REPAINT_MARGIN_PX)
    expect(applyVisiblePages(live, visiblePagesFromScroll(view, boxes))).toBe(true)
  })
})

describe('the column has no observer to re-register', () => {
  const hook = read('src/lib/hooks/useContinuousPages.ts')

  it('answers visibility on the scroll frame and on layout commits', () => {
    expect(hook).toContain('syncVisibility(scaleRef.current, true)')
    expect(hook).toContain('syncVisibility(scaleRef.current)')
    expect(hook).toContain('syncVisibilityRef.current(scale, true)')
    expect(hook).toContain('unmeasuredPagesFor(numPagesRef.current)')
    expect(hook).toContain('visiblePagesFromScroll(view, boxes, REPAINT_MARGIN_PX)')
    expect(hook).toContain('applyVisiblePages(visible.current, pages)')
    expect(hook).toContain('viewportOf(root.scrollTop, root.getBoundingClientRect().height)')
    expect(hook).toContain('advanceWindow(visible.current)')
    expect(hook).toContain('}, [readScrollPage, syncVisibility])')
  })

  it('no longer observes one target per wrapper', () => {
    expect(hook).not.toContain('new IntersectionObserver')
    expect(hook).not.toContain('io.observe(el)')
    expect(hook).not.toContain("querySelectorAll('[data-page]')")
    // the wrappers themselves stay: they are the scroll geometry
    expect(read('src/components/PdfViewer.tsx')).toContain('useMemo(() => pageNumbers(numPages), [numPages])')
  })

  it('the pure rule is in the node typecheck whitelist', () => {
    expect(read('tsconfig.node.json')).toContain('"src/lib/continuousVisibility.ts"')
  })
})
