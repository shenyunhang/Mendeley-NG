import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  emptyPageTops,
  extendPageTops,
  pageAtOffset,
  pageBoxesNear,
  pageTop,
  shouldResetPageTops,
  type PageTops
} from '../src/lib/continuousGeometry'
import {
  REPAINT_MARGIN_PX,
  continuousPageTop,
  pagesNearViewport,
  type PageBox
} from '../src/lib/continuousScroll'

function rootUp(): string {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}
const ROOT = rootUp()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const PGAP = 14
/** Uneven pages: a cover, a landscape figure and a long appendix. */
const sizes = (n: number): Record<number, { h: number }> => {
  const out: Record<number, { h: number }> = {}
  for (let i = 1; i <= n; i++) out[i] = { h: i === 1 ? 400 : 700 + (i % 7) * 37 }
  return out
}

/** Measure in batches, exactly as the hook does. */
function measuredInBatches(all: Record<number, { h: number }>, n: number, batch = 16): PageTops {
  const tops = emptyPageTops()
  for (let first = 1; first <= n; first += batch) {
    const seen: Record<number, { h: number }> = {}
    for (let k = 1; k <= Math.min(n, first + batch - 1); k++) seen[k] = all[k]!
    extendPageTops(tops, seen, n)
  }
  return tops
}

/** The old scroll handler, as a linear reference for the binary search. */
function legacyPageAt(
  all: Record<number, { h: number }>,
  n: number,
  y: number,
  scale: number,
  gap: number
): number | null {
  let top = 0
  for (let p = 1; p <= n; p++) {
    const s = all[p]
    if (!s) return null
    const h = s.h * scale + gap
    if (y < top + h) return p
    top += h
  }
  return null
}

function allBoxes(
  all: Record<number, { h: number }>,
  n: number,
  scale: number,
  gap: number
): PageBox[] {
  const out: PageBox[] = []
  for (let p = 1; p <= n; p++) {
    const top = continuousPageTop(p, all, scale, gap)
    const bottom = continuousPageTop(p + 1, all, scale, gap)
    if (top === null || bottom === null) continue
    out.push({ page: p, top, bottom })
  }
  return out
}

describe('the prefix sum is the old linear rule', () => {
  it.each([[1, 14], [2, 14], [0.5, 0], [3.25, 8]])(
    'answers every page top at scale %s and gap %s',
    (scale, gap) => {
      const all = sizes(120)
      const tops = measuredInBatches(all, 120)
      expect(tops.measured).toBe(120)
      for (let n = 1; n <= 121; n++) {
        expect(pageTop(tops, n, scale, gap)).toBe(continuousPageTop(n, all, scale, gap))
      }
    }
  )

  it('only extends as far as the consecutive measured run', () => {
    const tops = emptyPageTops()
    extendPageTops(tops, { 1: { h: 100 }, 3: { h: 300 } }, 40)
    expect(tops.measured).toBe(1)
    expect(pageTop(tops, 2, 2, 10)).toBe(continuousPageTop(2, { 1: { h: 100 } }, 2, 10))
    expect(pageTop(tops, 3, 2, 10)).toBeNull()
    extendPageTops(tops, { 1: { h: 100 }, 2: { h: 50 }, 3: { h: 300 } }, 40)
    expect(tops.measured).toBe(3)
    expect(pageTop(tops, 4, 1, 10)).toBe(
      continuousPageTop(4, { 1: { h: 100 }, 2: { h: 50 }, 3: { h: 300 } }, 1, 10)
    )
  })

  it('does not allocate when nothing new arrived and ignores bad heights', () => {
    const all = sizes(32)
    const tops = measuredInBatches(all, 32)
    expect(extendPageTops(tops, all, 32)).toBe(tops)
    expect(tops.points).toHaveLength(33)
    const withBad = emptyPageTops()
    extendPageTops(withBad, { 1: { h: NaN } }, 8)
    expect(withBad.measured).toBe(0)
    extendPageTops(withBad, { 1: undefined }, 8)
    expect(withBad.measured).toBe(0)
  })

  it('resets when the document changes and when its old heights are cleared', () => {
    const old = sizes(16)
    const empty: Record<number, { h: number }> = {}
    expect(shouldResetPageTops(old, old, 'a.pdf', 'a.pdf')).toBe(false)
    expect(shouldResetPageTops(old, { ...old, 17: { h: 700 } }, 'a.pdf', 'a.pdf')).toBe(false)
    expect(shouldResetPageTops(old, old, 'a.pdf', 'b.pdf')).toBe(true)
    // `setSizes({})` lands one render after the key changed.
    expect(shouldResetPageTops(old, empty, 'b.pdf', 'b.pdf')).toBe(true)
    expect(shouldResetPageTops(empty, empty, 'b.pdf', 'b.pdf')).toBe(false)
  })

  it('treats an invalid page number as page one, like the reference', () => {
    const tops = measuredInBatches(sizes(4), 4)
    for (const n of [NaN, 0, -3]) {
      expect(pageTop(tops, n, 2, PGAP)).toBe(continuousPageTop(n, {}, 2, PGAP))
    }
  })
})

describe('one frame of scrolling is one binary search', () => {
  it.each([[1, 14], [2, 14], [0.75, 20]])(
    'agrees with the linear handler at scale %s, gap %s',
    (scale, gap) => {
      const n = 80
      const all = sizes(n)
      const tops = measuredInBatches(all, n)
      for (let y = 0; y < 62000; y += 137) {
        expect(pageAtOffset(tops, y, scale, gap)).toBe(
          legacyPageAt(all, n, y, scale, gap)
        )
      }
    }
  )

  it('has no answer beyond the measured run, so a pending jump stays pending', () => {
    const all = sizes(60)
    const partial: Record<number, { h: number }> = {}
    for (let i = 1; i <= 16; i++) partial[i] = all[i]!
    const tops = emptyPageTops()
    extendPageTops(tops, partial, 60)
    expect(pageAtOffset(tops, 300, 1, PGAP)).toBe(1)
    expect(pageAtOffset(tops, 100000, 1, PGAP)).toBeNull()
    expect(pageTop(tops, 40, 1, PGAP)).toBeNull()
  })
})

describe('a zoom measures one rectangle, not the whole column', () => {
  it.each([
    [{ top: 0, bottom: 900 }, REPAINT_MARGIN_PX],
    [{ top: 34000, bottom: 34900 }, REPAINT_MARGIN_PX],
    [{ top: 100000, bottom: 101000 }, 0]
  ] as const)('picks exactly the boxes the full table would at %j', (view, margin) => {
    const n = 300
    const all = sizes(n)
    const scale = 1.5
    const tops = measuredInBatches(all, n)
    const boxes = pageBoxesNear(tops, scale, PGAP, view, margin)
    expect(pagesNearViewport(view, boxes, margin)).toEqual(
      pagesNearViewport(view, allBoxes(all, n, scale, PGAP), margin)
    )
    expect(boxes.length).toBeLessThan(12)
  })

  it('a long paper still constructs only the window of boxes', () => {
    const n = 5000
    const all = sizes(n)
    const tops = measuredInBatches(all, n)
    const view = { top: 2000000, bottom: 2000900 }
    const boxes = pageBoxesNear(tops, 1, PGAP, view, REPAINT_MARGIN_PX)
    expect(boxes.length).toBeLessThan(20)
    expect(pagesNearViewport(view, boxes, REPAINT_MARGIN_PX)).toEqual(
      pagesNearViewport(view, allBoxes(all, n, 1, PGAP), REPAINT_MARGIN_PX)
    )
  })

  it('an empty or malformed view needs no boxes', () => {
    const tops = measuredInBatches(sizes(20), 20)
    expect(pageBoxesNear(tops, 1, PGAP, { top: NaN, bottom: 900 }, 700)).toEqual([])
    expect(pageBoxesNear(emptyPageTops(), 1, PGAP, { top: 0, bottom: 900 }, 700)).toEqual([])
  })
})

describe('the reader uses the prefix sum everywhere it used to walk', () => {
  it('the hook no longer measures every wrapper or scans from page one', () => {
    const hook = read('src/lib/hooks/useContinuousPages.ts')
    expect(hook).toContain('extendPageTops,')
    expect(hook).toContain('pageBoxesNear,')
    expect(hook).toContain('emptyPageTops,')
    expect(hook).toContain('extendPageTops(tops.current, sizes, numPages)')
    expect(hook).toContain(
      'shouldResetPageTops(topsSizes.current, sizes, topsDocKey.current, o.docKey)'
    )
    expect(hook).toContain('pageTop(tops.current, t.n, scale, PGAP)')
    expect(hook).toContain('pageAtOffset(tops.current, el.scrollTop + 24, scaleRef.current, PGAP)')
    expect(hook).toContain('pageBoxesNear(')
    expect(hook).toContain('root.getBoundingClientRect().height')
    expect(hook).not.toContain('continuousPageTop(t.n')
    expect(hook).not.toContain('[...root.querySelectorAll(\'[data-page]\')].map')
    expect(hook).not.toContain('let top = 0')
    expect(hook).not.toContain('for (let n = 1; n <= numPagesRef.current; n++)')
    expect(hook).not.toContain('sizesRef:')
  })

  it('the smoke judge and the whitelist know the new module', () => {
    expect(read('electron/main/smoke.ts')).toContain(
      "continuousSrc.includes('pageTop(tops.current, t.n, scale, PGAP)')"
    )
    expect(read('tsconfig.node.json')).toContain('"src/lib/continuousGeometry.ts"')
  })
})
