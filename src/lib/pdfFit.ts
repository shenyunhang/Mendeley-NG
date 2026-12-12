import type { Size } from './pdfgeom'

/**
 * Choosing a fitted zoom, and deciding whether a recomputed one is worth
 * committing.
 *
 * `fit-width` is not a one-off calculation: the column's page heights arrive
 * sixteen at a time, and a ResizeObserver fires once per step of a window
 * drag. Every recomputation used to call `setScale`, and every new scale made
 * `useContinuousPages` cancel the in-flight pdf.js renders, forget which
 * pages were painted and repaint the whole viewport on the next frame. A
 * paper with slightly different page widths therefore stuttered its way
 * through the first seconds of reading, and dragging the window edge
 * restarted the paper once per resize event.
 *
 * The geometry is pure so the decision can be checked against a simulated
 * stream of measurement batches without opening a PDF.
 */

/** Relative difference below which a refit is not a visible change. The fit
 *  already reserves `FIT_PAD + SCROLLBAR` px, so a few tenths of a percent
 *  cannot change which words are on screen; it can only restart a paint. */
export const FIT_SCALE_COMMIT_RATIO = 0.004

/** A floor for the comparison so a zoom near zero cannot make a tiny absolute
 *  difference look enormous. */
const REFERENCE = 0.001

export type FitMode = 'fit-width' | 'fit-page'

/**
 * The widest measured page. In continuous mode one scale has to serve the
 * whole column, so fitting the page currently at the top would make the scale
 * move while scrolling; fitting the widest one keeps it stable. Unmeasured or
 * malformed entries are skipped rather than aborting the fit.
 */
export function widestMeasuredSize(
  sizes: Record<number, Size | undefined>
): Size | null {
  let widest: Size | null = null
  for (const key of Object.keys(sizes)) {
    const s = sizes[Number(key)]
    if (!s || !Number.isFinite(s.w) || !Number.isFinite(s.h)) continue
    if (s.w <= 0 || s.h <= 0) continue
    if (!widest || s.w > widest.w) widest = s
  }
  return widest
}

/** The unclamped fitted scale, or null when the box or the page is unusable. */
export function fitScaleFor(o: {
  mode: FitMode
  availW: number
  availH: number
  size: Size
}): number | null {
  const { availW, availH, size } = o
  if (
    !Number.isFinite(availW) || !Number.isFinite(availH) ||
    availW <= 0 || availH <= 0 ||
    !Number.isFinite(size.w) || !Number.isFinite(size.h) ||
    size.w <= 0 || size.h <= 0
  ) return null
  const byWidth = availW / size.w
  return o.mode === 'fit-width' ? byWidth : Math.min(byWidth, availH / size.h)
}

/**
 * Whether a fitted scale differs enough from the one on screen to deserve a
 * new paint. Call with both values already clamped, so a fit that clamps to
 * the same end of the range is a no-op.
 */
export function shouldCommitFitScale(
  current: number,
  next: number,
  ratio = FIT_SCALE_COMMIT_RATIO
): boolean {
  if (!Number.isFinite(current) || !Number.isFinite(next)) return false
  if (current === next) return false
  const span = Math.max(Math.abs(current), Math.abs(next), REFERENCE)
  return Math.abs(next - current) / span >= Math.max(0, ratio)
}
