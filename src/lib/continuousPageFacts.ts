/**
 * Which wrapper of the continuous column has to be rendered again.
 *
 * The column keeps one `.pg-wrap` and one `.pg-box` per page: their heights
 * are the scroll range and the observer watches them to know where the reader
 * is. Only a window around that place owns a canvas, a text layer and the
 * overlays. The wrappers still number in the hundreds for a long paper, and
 * the parent rebuilt every one of them on each render of the reader -- a
 * scroll page, a keystroke in a note draft, a progress push, a language
 * switch -- even though nothing about an unmounted page had changed.
 *
 * A row boundary answers by geometry and by window membership. The `content`
 * bundle is built fresh by the reader on every render so a mounted row always
 * sees the current answers; an unmounted row has nothing inside it, so a new
 * bundle is no reason to render it. Zoom changes the geometry and therefore
 * still reaches every wrapper, as it must for the scroll range to stay true.
 *
 * Pure: no React, no DOM, no pdf.js.
 */

export interface ContinuousPageBox {
  h: number
  w: number
  height: number | undefined
  width: number | undefined
}

/** A pdf.js viewport is an external pair of numbers that becomes inline
 *  width/height on two wrappers per page, and the height also feeds the
 *  column's prefix sum. `pdfFit.ts` already demands finite, positive width
 *  and height; the size table and the page box rule did not. A letter page is
 *  612 × 792 points, so 20,000 points (about seven metres, and 120,000 CSS
 *  pixels at the reader's maximum scale) is far above any printable page
 *  while keeping the derived CSS out of browser-specific limits. [推断] */
export const MAX_PAGE_VIEWPORT_POINTS = 20_000

/** `w` is optional because `PageHeights` only carries the measured height;
 *  the rule checks it when the full viewport is present. */
export function measuredSizeAllowed(
  size: { w?: number; h: number } | undefined | null
): boolean {
  if (!size || !Number.isFinite(size.h) || size.h <= 0 || size.h > MAX_PAGE_VIEWPORT_POINTS) {
    return false
  }
  const w = size.w
  if (w === undefined) return true
  return Number.isFinite(w) && w > 0 && w <= MAX_PAGE_VIEWPORT_POINTS
}

/** One answer for the wrapper's height, the box's height and their widths.
 *  A page whose size has not been measured yet, or whose measured viewport
 *  is not a usable size, leaves the CSS alone. */
export function continuousPageBox(
  size: { w: number; h: number } | undefined,
  scale: number,
  gap: number
): ContinuousPageBox {
  const ok = measuredSizeAllowed(size)
  const h = size && ok ? size.h * scale : 0
  const w = size && ok ? size.w * scale : 0
  return { h, w, height: h ? h + gap : undefined, width: w || undefined }
}

/** Both the fit effect and the grace timer need only the *number* of pages
 *  already measured. `Object.keys(sizes).length` allocated one string per
 *  page of a long paper on every render of the reader, including renders
 *  where `sizes` had not changed at all. `mergeMeasuredSizes` returns a new
 *  object for every accepted batch and `prev` otherwise, so the table's
 *  identity is the version stamp: one count per identity, weak keys retire
 *  it together with the table. Pure rule aside from the identity cache. */
const measuredCounts = new WeakMap<object, number>()

export function measuredSizeCount(sizes: object): number {
  const hit = measuredCounts.get(sizes)
  if (hit !== undefined) return hit
  const count = Object.keys(sizes).length
  measuredCounts.set(sizes, count)
  return count
}

/** The shape `memo` compares. `content` is opaque to this rule: it is an
 *  object whose identity says the reader rendered again. */
export interface ContinuousPageShape {
  n: number
  h: number
  w: number
  marking: boolean
  mounted: boolean
  content: unknown
}

/** Only a mounted wrapper can have anything to say about `content`. A row
 *  entering or leaving the window differs in `mounted` and renders either
 *  way; a row outside it keeps its empty subtree through every unrelated
 *  render of the reader. */
export function sameContinuousPage(
  prev: ContinuousPageShape,
  next: ContinuousPageShape
): boolean {
  return (
    prev.n === next.n &&
    prev.h === next.h &&
    prev.w === next.w &&
    prev.marking === next.marking &&
    prev.mounted === next.mounted &&
    (next.mounted === false || prev.content === next.content)
  )
}
