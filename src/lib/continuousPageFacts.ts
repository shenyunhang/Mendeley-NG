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

/** One answer for the wrapper's height, the box's height and their widths.
 *  A page whose size has not been measured yet leaves the CSS alone. */
export function continuousPageBox(
  size: { w: number; h: number } | undefined,
  scale: number,
  gap: number
): ContinuousPageBox {
  const h = size ? size.h * scale : 0
  const w = size ? size.w * scale : 0
  return { h, w, height: h ? h + gap : undefined, width: w || undefined }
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
