import { MAX_READING_PAGE } from '../../shared/readingPage'

/**
 * Where page `n` starts in the continuous column.
 *
 * The column is a stack of pages with a fixed gap, so the offset of a page is
 * the sum of the heights of everything above it.  Those heights arrive one
 * at a time from pdf.js; until all of them are known the offset is not merely
 * unknown, it is *wrong* to guess — a jump made against a half-filled table
 * lands short and the next scroll event then reports the page the reader was
 * actually shown, overwriting the page box with the wrong number.
 *
 * Returning null says "not yet" to the caller, which is the whole difference
 * from the old behaviour: `scrollToPage` used to return silently on a missing
 * size and never be called again, leaving the page box on 20 with the column
 * still at the top.  The hook keeps the target and retries when the next
 * height arrives.
 *
 * This is the linear reference: the reader answers offsets from the prefix
 * sum in `continuousGeometry.ts` in O(1). Keeping both lets the tests check
 * every new answer against the rule the column was originally built on.
 */
export function continuousPageTop(
  n: number,
  sizes: Record<number, { h: number } | undefined>,
  scale: number,
  gap: number
): number | null {
  if (!Number.isFinite(n) || n < 1) return 0
  // The linear reference is checked against the prefix sum in the tests, but
  // `n` is still the paper's page count: a finite astronomical answer would
  // turn this reference walk into a main-thread loop. Keep fractional input
  // exactly where it was, only cap the top of the range.
  const last = Math.min(n, MAX_READING_PAGE)
  let top = 0
  for (let i = 1; i < last; i++) {
    const s = sizes[i]
    if (!s || !Number.isFinite(s.h)) return null
    top += s.h * scale + gap
  }
  return top
}

/** How far outside the viewport a page is still painted ahead of the reader.
 *  Shared by the scroll frame's visibility answer and the repaint after a
 *  zoom, so the two cannot disagree about what "nearby" means. */
export const REPAINT_MARGIN_PX = 700

export interface PageBox {
  page: number
  top: number
  bottom: number
}

/**
 * Which pages a repaint has to touch after the scale moved.
 *
 * A zoom invalidates every bitmap, but only the pages near the viewport are
 * on screen: repainting the whole column turns one step of a Ctrl+wheel
 * gesture into one full-page pdf.js render per page in the paper. The
 * full-window reader has more room and therefore more pages in view, which is
 * exactly why it felt so much worse than the side pane.
 *
 * Pure geometry: `pageBoxesNear` supplies only the boxes in the window, and
 * this decides which of them a repaint may touch.
 */
export function pagesNearViewport(
  viewport: { top: number; bottom: number },
  boxes: readonly PageBox[],
  margin: number
): number[] {
  const out: number[] = []
  for (const b of boxes) {
    if (!Number.isFinite(b.page) || b.page < 1) continue
    if (!Number.isFinite(b.top) || !Number.isFinite(b.bottom)) continue
    if (b.bottom < viewport.top - margin) continue
    if (b.top > viewport.bottom + margin) continue
    out.push(b.page)
  }
  return out
}
