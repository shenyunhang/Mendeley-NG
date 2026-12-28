import { clampToRange } from '../../shared/clamp'
import { walkPageCount } from '../../shared/readingPage'

/**
 * Which page boxes of the continuous column are allowed to own a canvas.
 *
 * The column keeps one wrapper per page: their heights are the scroll range,
 * and the IntersectionObserver watches them to decide what to paint. A canvas
 * on every one of them is a different matter. An unpainted `<canvas>` still
 * allocates its default 300x150 backing store, so a long paper was carrying
 * tens of megabytes of blank bitmaps plus a text layer and a set of overlay
 * lookups per page before the reader had scrolled anywhere.
 *
 * The observer's own `visible` set is the cheapest reliable description of
 * where the reader is; a few pages on either side make sure a flick of the
 * wheel lands on a canvas that already exists. This is pure arithmetic so the
 * window can be checked without a DOM.
 */

/** Pages kept mounted beyond the ones the observer called visible. */
export const PAGE_WINDOW_CUSHION = 3

/** Both the page count and the cushion reach this rule from outside it: one
 *  is pdf.js's `/Pages /Count`, the other is an injected window width. A
 *  finite but absurd cushion would mount the whole column in one scroll
 *  frame, so it gets the same named ceiling as every other capacity in the
 *  reader. Ordinary values (0, 1, 3, 6) keep their old answer. [推断] */
export const MAX_PAGE_WINDOW_CUSHION = 64

export function pageWindowCushion(raw: number): number {
  if (!Number.isFinite(raw)) return PAGE_WINDOW_CUSHION
  return clampToRange(Math.floor(raw), 0, MAX_PAGE_WINDOW_CUSHION)
}

export interface PageWindow {
  start: number
  end: number
}

/** A window that is empty because the paper is empty, not because it is
 *  scrolled somewhere odd. */
const EMPTY: PageWindow = { start: 1, end: 0 }

/**
 * @param visible the pages the observer says are inside its margin
 * @param numPages the paper's length
 * @param previous the window already on screen, kept when the observer has
 *   nothing to say for a moment so a fast scroll cannot blank the column
 */
export function pageWindowFor(
  visible: Iterable<number>,
  numPages: number,
  cushion = PAGE_WINDOW_CUSHION,
  previous?: PageWindow
): PageWindow {
  if (!Number.isFinite(numPages) || numPages < 1) return EMPTY
  const lastPage = walkPageCount(numPages)
  const pad = pageWindowCushion(cushion)
  const pages = [...visible]
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= lastPage)
    .sort((a, b) => a - b)
  if (!pages.length) {
    if (previous) {
      return {
        start: Math.min(Math.max(1, previous.start), lastPage),
        end: Math.min(Math.max(0, previous.end), lastPage)
      }
    }
    // Before the first observer callback, the top of the column is the only
    // place the reader can be.
    return { start: 1, end: Math.min(lastPage, pad * 2 + 1) }
  }
  return {
    start: Math.max(1, pages[0] - pad),
    end: Math.min(lastPage, pages[pages.length - 1] + pad)
  }
}

/** Whether page `n` gets its canvas, text layer and overlays mounted. */
export function pageInWindow(n: number, window: PageWindow): boolean {
  return n >= window.start && n <= window.end
}
