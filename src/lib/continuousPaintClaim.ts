/**
 * Which paint owns a page of the continuous column.
 *
 * `repaintVisible` is called from several effects inside one React commit:
 * the geometry answer, the mounted window, a zoom and a scroll frame. A claim
 * taken only after `getPage` had answered let two of those passes reach
 * `pg.render` with the same canvas, and pdf.js refuses a second render on a
 * canvas that already has one in flight. The losing paint failed, the column
 * kept a blank page, and the only clue was「第 N 页没能显示」.
 *
 * Ownership is a token rather than a page number. `forgetPaints()` clears the
 * bookkeeping while an old `getPage` is still in flight, so a late answer
 * must neither free the claim of the paint that started afterwards nor drop
 * that paint's render task from the map `forgetPaints()` uses to cancel work.
 *
 * Pure: no React, no DOM, no pdf.js.
 */

/** One paint's claim on one page. Compared by identity, never by shape. */
export type PaintClaim = object

/** Take the page before the first await, or answer null when it is taken. */
export function claimPaintPage(
  busy: Map<number, PaintClaim>,
  page: number
): PaintClaim | null {
  if (busy.has(page)) return null
  const claim: PaintClaim = {}
  busy.set(page, claim)
  return claim
}

/** Give the page back, but only to the paint that still owns it. */
export function releasePaintPage(
  busy: Map<number, PaintClaim>,
  page: number,
  claim: PaintClaim
): boolean {
  if (busy.get(page) !== claim) return false
  busy.delete(page)
  return true
}

/** Forget a finished render task only while it is still the recorded one. */
export function releaseClaimedRenderTask<T>(
  pending: Map<number, T>,
  page: number,
  task: T
): boolean {
  if (pending.get(page) !== task) return false
  pending.delete(page)
  return true
}
