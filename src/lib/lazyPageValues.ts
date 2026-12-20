/**
 * A named budget for the per-page values the reader keeps in memory.
 *
 * `useLazyPdfPages` feeds links and citation markers for every page of an
 * open paper. In continuous mode a background walk reads all `1..lastPage`
 * and publishes a screenful at a time, and in single-page mode `ensure`
 * adds one page per read. Both writes used an object spread over *every*
 * page answered so far, and only a document change ever cleared it: a
 * 500-page paper left 63 O(N) rebuilds, 500 keys in React state, and two
 * `PdfViewer` memos holding the ReactNode trees for all 500 pages, even
 * though the mounted window is a handful of pages around the one on screen.
 *
 * The rule is a window around the visible page. Answers outside it are
 * dropped; `ensure` reads a dropped page again when the reader comes back
 * to it, so the answer on screen is unchanged. A batch publishing pages
 * far ahead of the reader is still published in order, but its values do
 * not become permanent state. `pruneLazyPageValues` hands the same array
 * references back for pages that stay in the window, so the two layer
 * memos keep their identity cache hits.
 *
 * Pure: no React, no pdf.js, no clock.
 */

/** How many pages either side of the one on screen keep their values. The
 *  continuous column mounts about three pages either way; the extra room is
 *  for a fast scroll and for the walk's eight-page publish batch. */
export const LAZY_PAGE_VALUE_SPAN = 24

export interface LazyPageWindow {
  lo: number
  hi: number
}

/** A bad ceiling is not a license to drop every answer: fall back to the
 *  named span instead of an infinite or negative one. */
export function lazyPageWindow(
  focus: number,
  span = LAZY_PAGE_VALUE_SPAN
): LazyPageWindow {
  const reach = Number.isFinite(span) && span > 0 ? Math.floor(span) : LAZY_PAGE_VALUE_SPAN
  const at = Number.isFinite(focus) && focus > 0 ? Math.floor(focus) : 1
  return { lo: at - reach, hi: at + reach }
}

function inWindow(n: number, w: LazyPageWindow): boolean {
  return Number.isInteger(n) && n >= w.lo && n <= w.hi
}

/** Overlay one published batch onto the kept values and drop the pages that
 *  fell out of the window. Returns `prev` when nothing changed so a no-op
 *  publish does not re-render the reader. */
export function pruneLazyPageValues<T>(
  prev: Record<number, T[]>,
  batch: Record<number, T[]>,
  focus: number,
  span = LAZY_PAGE_VALUE_SPAN
): Record<number, T[]> {
  const w = lazyPageWindow(focus, span)
  const next: Record<number, T[]> = {}
  let dropped = false
  for (const k of Object.keys(prev)) {
    const n = Number(k)
    if (!inWindow(n, w)) {
      dropped = true
      continue
    }
    next[n] = prev[n]!
  }
  let added = false
  for (const k of Object.keys(batch)) {
    const n = Number(k)
    if (!inWindow(n, w)) continue
    if (next[n] !== batch[n]) {
      next[n] = batch[n]!
      added = true
    }
  }
  return dropped || added ? next : prev
}

/** The single-page read path is the same rule with one entry in the batch. */
export function setLazyPageValue<T>(
  prev: Record<number, T[]>,
  page: number,
  value: T[],
  focus: number,
  span = LAZY_PAGE_VALUE_SPAN
): Record<number, T[]> {
  const batch: Record<number, T[]> = {}
  batch[page] = value
  return pruneLazyPageValues(prev, batch, focus, span)
}
