import type { PageHeights } from './continuousGeometry'

/**
 * Which in-flight answers of the continuous column may still be written.
 *
 * The column does not remount when another paper is opened: `.pg-wrap`
 * wrappers and their canvases stay in the document, and only the pdf.js proxy
 * behind them changes. `forgetPaints()` cancels the render tasks it knows
 * about and clears every paint record, but it cannot cancel a `getPage()`
 * promise already in flight. That promise resumes with the *old* page, draws
 * it onto a canvas that now belongs to the new paper, writes the old text
 * layer, and records the bitmap key `page:scale:dpr`, which has nothing in it
 * to say which document the bitmap was of. The new paper's own repaint then
 * sees the key already recorded and skips the page, so the old ink is left on
 * the column with no banner and no way to ask for a redraw.
 *
 * The same shape applies to page heights measured in batches. The reset
 * effect clears `sizes`, but a batch awaited before the switch can settle
 * afterwards and write the old paper's heights into the empty table. The
 * prefix sum only resets on the one render where `sizes` becomes empty, so
 * those heights are never corrected: every page offset, jump and visible-page
 * answer for the new paper is then computed from the old one's geometry.
 */

/** Whether a paint started under one bitmap generation may still commit.
 *
 *  The generation is the one `createContinuousGenerations` handed out when
 *  the batch of draws started; `current` is read again at each await
 *  boundary. `alive` covers leaving the reader entirely, and
 *  `canvasStillMounted` covers the page leaving the mounted window while
 *  pdf.js was drawing. All four have to hold, because each of them leaves a
 *  canvas that belongs to something other than the read that started. */
export function mayCommitPaint(
  generation: number,
  current: number,
  alive: boolean,
  canvasStillMounted: boolean
): boolean {
  return generation === current && alive && canvasStillMounted
}

/**
 * Merge one batch of measured heights into the size table, or leave it alone.
 *
 * `accepted` is the document scope's answer at the moment the updater runs,
 * not when the batch was requested: React may run a state updater later than
 * the promise that queued it, and an epoch captured only before the await
 * would miss a switch that happened in between. Returning `prev` as-is lets
 * React bail out of the render, which matters because `sizes` drives the
 * whole column's layout.
 *
 * One deliberate break from the old inline loop: a height that is not a
 * finite number is dropped. `extendPageTops` already refuses such a height,
 * so keeping it in the table could never append an offset, and a fit or a
 * jump that reads `sizes` directly would be handed a NaN to divide by.
 */
export function mergeMeasuredSizes<S extends PageHeights>(
  prev: Record<number, S>,
  got: readonly (readonly [number, S | null])[],
  accepted: boolean
): Record<number, S> {
  if (!accepted) return prev
  let next = prev
  for (const [n, s] of got) {
    if (!s || !Number.isFinite(s.h) || next[n]) continue
    if (next === prev) next = { ...prev }
    next[n] = s
  }
  return next
}
