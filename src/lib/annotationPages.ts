/**
 * Which pages one highlight belongs to.
 *
 * An annotation from the cloud carries `pos` in PDF points and can span
 * several pages; an older local one carries only `page` and `rects`. Three
 * places had to answer "which pages is this mark on", and two of them wrote
 * their own version: the overlay index used `pos` with `page` as its
 * fallback, while the size-measurement memo walked `pos` alone. A legacy
 * highlight therefore got drawn but never asked for its page size, so the
 * continuous column laid that page out with no height and the ink vanished
 * on a paper whose annotations all came from the old shape.
 *
 * One pure rule now answers all three callers. Duplicated positions collapse
 * (a mark can hold several rects on the same page), and pages that are not
 * positive integers are dropped: the old index kept them under a `undefined`
 * or `NaN` key that no page number could ever reach. No React, no DOM, no
 * Electron, no clock; the caller decides what the answer is used for.
 */
import type { Annotation } from '../../shared/types'

/** Pages in the order they appear in `pos`, with duplicates removed. */
export function annotationPages(a: Annotation): number[] {
  const pos = a.pos
  if (pos && pos.length) {
    const out: number[] = []
    const seen = new Set<number>()
    for (const p of pos) {
      const n = p.page
      if (!Number.isInteger(n) || n < 1 || seen.has(n)) continue
      seen.add(n)
      out.push(n)
    }
    return out
  }
  const n = a.page
  return Number.isInteger(n) && n >= 1 ? [n] : []
}
