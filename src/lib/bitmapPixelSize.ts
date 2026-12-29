/**
 * How many backing-store pixels a page canvas needs.
 *
 * pdf.js draws in CSS pixels; a canvas is sized in device pixels. Four places
 * used to write `Math.floor(viewport.width * dpr)` and the matching height by
 * hand -- three in the single-page viewer (two writes and the cache size
 * check) and one in the continuous column. If the check and the writes ever
 * disagree, every prefetched bitmap misses and the reader silently rerenders
 * every page, so the rule has to be one function, not four copies.
 *
 * Nothing here touches the DOM. `devicePixelRatioOrOne` takes the raw value
 * rather than reading `window`, which keeps the `|| 1` fallback testable in
 * the main-process smoke run.
 */

interface CssSize {
  width: number
  height: number
}

interface PixelSize {
  width: number
  height: number
}

/** `window.devicePixelRatio` is 0, NaN or missing often enough to matter. */
export function devicePixelRatioOrOne(raw: number): number {
  return raw || 1
}

/** Truncate down, exactly as the four old expressions did. */
export function bitmapPixelSize(viewport: CssSize, dpr: number): PixelSize {
  return {
    width: Math.floor(viewport.width * dpr),
    height: Math.floor(viewport.height * dpr)
  }
}

/** The size table's own domain is 20,000 PDF points (`continuousPageFacts`);
 *  the reader's scale multiplier is capped at six. A scaled viewport above
 *  120,000 CSS px cannot come from a printable MediaBox, and would otherwise
 *  be written straight into `canvas.width`, inline `px` and `setTransform`
 *  by every chain that calls `getViewport({ scale })` itself. [推断] */
export const MAX_DRAW_VIEWPORT_CSS_PX = 120_000

/** One answer for all five drawing consumers of the pdf.js viewport. The
 *  measured-size rule guards only the `getViewport({ scale: 1 })` table, and
 *  `bitmapPixelSize` deliberately propagates a bad value rather than invent a
 *  size, so the refusal has to sit before any canvas dimension is written. */
export function viewportDrawingAllowed(viewport: CssSize | undefined | null): boolean {
  if (!viewport) return false
  const { width, height } = viewport
  return (
    Number.isFinite(width) && width > 0 && width <= MAX_DRAW_VIEWPORT_CSS_PX &&
    Number.isFinite(height) && height > 0 && height <= MAX_DRAW_VIEWPORT_CSS_PX
  )
}
