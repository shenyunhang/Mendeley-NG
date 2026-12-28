import { REPAINT_MARGIN_PX, pagesNearViewport, type PageBox } from './continuousScroll'
import { PAGE_WINDOW_CUSHION, pageWindowCushion } from './pageWindow'
import { walkPageCount } from '../../shared/readingPage'

/**
 * Which pages of the continuous column are near the reader.
 *
 * For a long paper the column had one IntersectionObserver target per page:
 * a thousand-page document registered a thousand targets, and changing the
 * pdf disconnected and re-registered every one of them. The prefix sum in
 * `continuousGeometry.ts` already knows every offset, so one scroll frame
 * can answer the same question from a handful of boxes with no DOM walk and
 * no observer at all. The margin is the same one the observer used, so the
 * mounted window and the painted pages do not disagree about "nearby".
 *
 * Pure rules: the hook owns the scroller and the live set, this module only
 * decides the answer and whether that answer is news.
 */
export interface Viewport {
  top: number
  bottom: number
}

/** The visible range in content coordinates. One layout read per frame. */
export function viewportOf(scrollTop: number, height: number): Viewport {
  const top = Number.isFinite(scrollTop) ? scrollTop : 0
  const h = Number.isFinite(height) && height > 0 ? height : 0
  return { top, bottom: top + h }
}

/**
 * The pages to mount before the first height has arrived.
 *
 * An observer answered this from the wrapper DOM immediately, so switching
 * papers with the zoom held still put ink on the new paper at once. The
 * prefix sum has no boxes until the first measurement batch, and the top of
 * the column is the only place the reader can be at that moment; a few pages
 * there are enough for `pageWindowFor` to mount the same window it used to.
 */
export function unmeasuredPagesFor(
  numPages: number,
  cushion = PAGE_WINDOW_CUSHION
): number[] {
  if (!Number.isFinite(numPages) || numPages < 1) return []
  // The array is built in one scroll frame, so its length answers to the same
  // page-count and cushion ceilings as the mounted window.
  const count = Math.min(walkPageCount(numPages), Math.max(1, pageWindowCushion(cushion)))
  return Array.from({ length: count }, (_, i) => i + 1)
}

/** The pages whose boxes overlap the viewport expanded by `margin`. */
export function visiblePagesFromScroll(
  view: Viewport,
  boxes: readonly PageBox[],
  margin = REPAINT_MARGIN_PX
): number[] {
  return pagesNearViewport(view, boxes, margin)
}

/**
 * Put the answer into the live set, and say whether it changed.
 *
 * A wheel can fire several scroll events in one frame, and a column whose
 * viewport did not move still gets an occasional scroll event. Repainting
 * the visible pages on every one of those used to restart `paintPage` for
 * each of them; it is idempotent, but it still allocates a promise and a
 * pdf.js lookup per page per frame.
 */
export function applyVisiblePages(
  current: Set<number>,
  pages: readonly number[]
): boolean {
  const next = new Set<number>()
  for (const p of pages) {
    if (!Number.isFinite(p) || p < 1) continue
    next.add(Math.floor(p))
  }
  let changed = next.size !== current.size
  if (!changed) {
    for (const p of next) {
      if (!current.has(p)) {
        changed = true
        break
      }
    }
  }
  if (!changed) return false
  current.clear()
  for (const p of next) current.add(p)
  return true
}
