import { MAX_PAGE_VIEWPORT_POINTS } from './continuousPageFacts'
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
    // The same `sizes` table feeds continuousPageBox, where a pdf.js viewport
    // becomes inline CSS on two wrappers per page and is bounded by
    // measuredSizeAllowed. The fit was the last reader of that table to trust
    // any finite positive pair: a 1e9-point width would produce a scale of
    // 0.0009 and repaint the whole column for a page that cannot be drawn.
    if (s.w > MAX_PAGE_VIEWPORT_POINTS || s.h > MAX_PAGE_VIEWPORT_POINTS) continue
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
 * The pages that can decide the scale of a whole column.
 *
 * One scale serves every page in continuous mode. `fit-width` is decided by
 * the widest page, but `fit-page` also has to respect the height of the
 * viewport, and the page that binds it is not necessarily that widest one: a
 * portrait page can be narrow and tall, so fitting the widest landscape page
 * cut the tall one off at the bottom. Picking `widest.h` as "the height of
 * the document" was the bug; the honest answer is the smallest scale that
 * still puts **every** measured page inside the box.
 *
 * A size that is no wider and no taller than another cannot set a smaller
 * scale, so only the non-dominated sizes matter. Most papers have one or two
 * distinct page boxes, which keeps the fit effect O(1) in the number of
 * measured pages; the frontier is built once per measurement batch. It is
 * ordered widest first, so index 0 is still the old `widest` answer and
 * `fit-width` cannot change by even a rounding step.
 */
export function columnFitCandidates(
  sizes: Record<number, Size | undefined>
): Size[] {
  // Sorted widest first, the running tallest height is the whole dominance
  // test: anything seen later is no wider, so it can only matter if it is
  // taller than every page before it. A quadratic "is any other page bigger"
  // scan would walk the measured pages of a thousand-page paper once per
  // sixteen-page measurement batch, which is exactly the stall this fit was
  // already memoised to avoid.
  const seen = new Set<string>()
  const valid: Size[] = []
  for (const key of Object.keys(sizes)) {
    const s = sizes[Number(key)]
    if (!s || !Number.isFinite(s.w) || !Number.isFinite(s.h)) continue
    if (s.w <= 0 || s.h <= 0) continue
    if (s.w > MAX_PAGE_VIEWPORT_POINTS || s.h > MAX_PAGE_VIEWPORT_POINTS) continue
    const id = `${s.w}:${s.h}`
    if (seen.has(id)) continue
    seen.add(id)
    valid.push(s)
  }
  valid.sort((a, b) => b.w - a.w || b.h - a.h)
  const frontier: Size[] = []
  let tallest = 0
  for (const s of valid) {
    if (s.h <= tallest) continue
    tallest = s.h
    frontier.push(s)
  }
  return frontier
}

/** The unclamped fitted scale for a whole column, or null when the box or
 *  every measured page is unusable. `fit-width` keeps its old answer exactly;
 *  `fit-page` takes the binding page instead of the widest one. */
export function fitScaleForColumn(o: {
  mode: FitMode
  availW: number
  availH: number
  candidates: readonly Size[]
}): number | null {
  const { availW, availH, candidates } = o
  if (
    !Number.isFinite(availW) || !Number.isFinite(availH) ||
    availW <= 0 || availH <= 0 || !candidates.length
  ) return null
  let scale = Number.POSITIVE_INFINITY
  for (const s of candidates) {
    const fitted = fitScaleFor({ mode: o.mode, availW, availH, size: s })
    if (fitted === null) continue
    if (fitted < scale) scale = fitted
  }
  return Number.isFinite(scale) ? scale : null
}

/** Whether a fitted scale differs enough from the one on screen to deserve a
 *  new paint. Call with both values already clamped, so a fit that clamps to
 *  the same end of the range is a no-op.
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

/**
 * Whether a column fit deserves a repaint while heights are still arriving.
 *
 * `fitScaleForColumn` answers from the pages measured so far. A later batch
 * can reveal a wider or taller page and make the whole column smaller, and
 * that shrink cancels every in-flight pdf.js render and repaints the
 * viewport. On a paper with a landscape insert this happened once per
 * sixteen-page batch during the first seconds of reading.
 *
 * Only the shrinking intermediate answers are withheld: a growing answer
 * is a real layout change (a wider window, a different document), a press
 * of a fit button is an explicit request, and the last measurement batch
 * commits the final answer. So the settled scale is unchanged; only the
 * number of repaints on the way there is smaller.
 */
export function shouldCommitColumnFit(o: {
  current: number
  next: number
  mode: FitMode
  measured: number
  numPages: number
  forced?: boolean
  ratio?: number
}): boolean {
  if (!shouldCommitFitScale(o.current, o.next, o.ratio)) return false
  if (o.forced) return true
  const complete =
    Number.isFinite(o.numPages) &&
    o.numPages > 0 &&
    Number.isFinite(o.measured) &&
    o.measured >= o.numPages
  if (complete) return true
  return o.next >= o.current
}
