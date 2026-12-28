import type { PageBox } from './continuousScroll'
import { walkPageCount } from '../../shared/readingPage'

/**
 * Page offsets of the continuous column, kept as a prefix sum.
 *
 * Heights arrive sixteen at a time. The column used to answer every question
 * about a page by walking from page one and adding `h * scale + gap` until it
 * reached that page: a jump retried after every measurement batch cost
 * O(N^2 / 32) additions, the scroll handler did one walk per frame, and the
 * zoom repaint measured every `[data-page]` element with
 * `getBoundingClientRect()` just to find the dozen boxes near the viewport.
 *
 * The sum is stored in PDF points, not CSS pixels, so one table answers at
 * any scale and gap in O(1): `top(n) = points[n-1] * scale + (n-1) * gap`.
 * New heights only append to the table, so a measurement batch costs O(16)
 * rather than O(N). Questions about the viewport are answered by binary
 * search, and only the boxes in that window are ever constructed.
 *
 * This module is pure geometry. The hook owns the DOM and the ref that holds
 * the table; `extendPageTops` mutates that one table in place and hands it
 * back, so a render with no new heights allocates nothing.
 */
export interface PageTops {
  /** points[k] is the sum of h_1..h_k in points. points[0] is zero. */
  points: number[]
  /** How many consecutive pages from page one have a known height. */
  measured: number
}

export interface PageHeights {
  h: number
}

export function emptyPageTops(): PageTops {
  return { points: [0], measured: 0 }
}

/**
 * Whether the heights belong to a different paper.
 *
 * The reader clears `sizes` in an effect, one render after `docKey` changes.
 * Resetting on the key alone would be undone in that same render by extending
 * the fresh table with the previous paper's heights, which are still in
 * `sizes`. The size table turning into a new empty object is the second,
 * later signal that the old heights are gone.
 */
export function shouldResetPageTops(
  previousSizes: Record<number, PageHeights | undefined>,
  sizes: Record<number, PageHeights | undefined>,
  previousKey: string | undefined | null,
  key: string | undefined | null
): boolean {
  if (previousKey !== key) return true
  return previousSizes !== sizes && Object.keys(sizes).length === 0
}

/** Append the consecutive run of newly measured heights. O(new pages). */
export function extendPageTops(
  tops: PageTops,
  sizes: Record<number, PageHeights | undefined>,
  numPages: number
): PageTops {
  const last = walkPageCount(numPages)
  if (last < 1) return tops
  while (tops.measured < last) {
    const s = sizes[tops.measured + 1]
    if (!s || !Number.isFinite(s.h)) break
    tops.points[tops.measured + 1] = (tops.points[tops.measured] ?? 0) + s.h
    tops.measured += 1
  }
  return tops
}

/** Where page `n` starts, or null while the heights above it are unknown. */
export function pageTop(
  tops: PageTops,
  n: number,
  scale: number,
  gap: number
): number | null {
  if (!Number.isFinite(n) || n < 1) return 0
  const at = Math.floor(n) - 1
  if (at >= tops.points.length) return null
  return (tops.points[at] ?? 0) * scale + at * gap
}

/** The page occupying `y` in content coordinates, by binary search. */
export function pageAtOffset(
  tops: PageTops,
  y: number,
  scale: number,
  gap: number
): number | null {
  const count = tops.measured
  if (count < 1 || !Number.isFinite(y)) return null
  // Past the last measured page the column has no answer yet; reporting the
  // last one would say the reader is on a page whose height is unknown.
  const end = pageTop(tops, count + 1, scale, gap)
  if (end === null || y >= end) return null
  let lo = 1
  let hi = count + 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    const t = pageTop(tops, mid, scale, gap)
    if (t !== null && t <= y) lo = mid + 1
    else hi = mid
  }
  return Math.min(count, Math.max(1, lo - 1))
}

/**
 * The only page boxes a repaint has to consider. The viewport is in content
 * coordinates, so no DOM measurement is needed: the hook knows its scrollTop
 * and visible height. `pagesNearViewport` still makes the final decision.
 */
export function pageBoxesNear(
  tops: PageTops,
  scale: number,
  gap: number,
  viewport: { top: number; bottom: number },
  margin: number
): PageBox[] {
  const out: PageBox[] = []
  const count = tops.measured
  if (
    count < 1 ||
    !Number.isFinite(viewport.top) ||
    !Number.isFinite(viewport.bottom) ||
    !Number.isFinite(margin)
  ) return out
  const low = viewport.top - margin
  const high = viewport.bottom + margin
  // First page whose top reaches the lower bound; the page before it is the
  // one spanning that bound. Back off by two so zero-height pages and equal
  // tops cannot drop a boundary box.
  let lo = 1
  let hi = count + 2
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    const t = mid <= count + 1 ? pageTop(tops, mid, scale, gap) : null
    if (t !== null && t < low) lo = mid + 1
    else hi = mid
  }
  const start = Math.max(1, lo - 2)
  // Unmeasured heights cannot grow backwards: cap the walk at the measured run.
  if (start > count) return out
  for (let n = start; n <= count; n++) {
    const top = pageTop(tops, n, scale, gap)
    if (top === null) break
    if (top > high) break
    const bottom = pageTop(tops, n + 1, scale, gap) ?? top
    out.push({ page: n, top, bottom })
  }
  return out
}
