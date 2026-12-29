import * as pdfjs from 'pdfjs-dist'
import type { TextRun } from './pdfgeom'
import { boundedPdfPageRead } from './pdfPageCeiling'
import { pdfTextRunsAllowed } from '../../shared/readBudget'
import { pageTextCharsAllowed } from './pdfTextRuns'

/** A transform, a font height and a wanted width all come out of the PDF
 *  file. `pdfTextRunsAllowed` bounds how many runs there are and
 *  `pageTextCharsAllowed` bounds how much text they carry, but neither says
 *  anything about the numbers themselves: `Util.transform` and
 *  `item.width * viewport.scale` can be NaN, Infinity or an astronomical
 *  coordinate on a damaged page. Those values go straight into inline `px`
 *  styles and `scaleX()`, where `Infinitypx` and `scaleX(Infinity)` leave a
 *  measured span in the accessibility tree with no usable position. One
 *  million CSS px is far above the largest page the reader can show
 *  (20,000 points at the maximum 6x zoom is 120,000 px). [推断] */
const MAX_TEXT_LAYER_PX = 1_000_000

function textRunPlacementAllowed(tx: number[], height: number, wanted: number): boolean {
  if (!Number.isFinite(height) || height <= 0 || Math.abs(height) > MAX_TEXT_LAYER_PX) return false
  if (!Number.isFinite(wanted) || Math.abs(wanted) > MAX_TEXT_LAYER_PX) return false
  for (let i = 2; i <= 5; i++) {
    if (!Number.isFinite(tx[i]) || Math.abs(tx[i]) > MAX_TEXT_LAYER_PX) return false
  }
  return true
}

/**
 * An invisible layer of one span per text run, laid out to match the glyphs.
 * Its only job is to make the page selectable, so that a highlight follows the
 * words instead of a hand-drawn box.  The text is transparent and the
 * browser's own selection colour is what the user sees.
 *
 * It is drawn for the single page and for every page of the continuous column,
 * which is why it is not a method of either.
 */
export async function drawTextLayer(
  pg: pdfjs.PDFPageProxy,
  viewport: pdfjs.PageViewport,
  into?: HTMLElement | null,
  /** Called after every await: the shared layer may have moved on to a new
   *  page while `getTextContent()` was reading the old one. */
  still?: () => boolean
) {
  const layer = into ?? null
  if (!layer || (still && !still())) return
  layer.innerHTML = ''
  // `still()` only checks *after* the await; a worker that never answers
  // leaves the single-page render generation or the continuous page's paint
  // record claimed forever. The shared ceiling turns "never" into an error
  // the existing catch paths already know how to retire and retry.
  const tc = await boundedPdfPageRead(() => pg.getTextContent())
  if (still && !still()) return
  // Both indexers refuse this same answer before their synchronous join loop.
  // Here the loop creates one span per run and then measures every span, so
  // the clock alone cannot bound a dense text layer's forced layouts.
  if (!pdfTextRunsAllowed(tc.items?.length)) return
  // The sixth renderer consumer of the same pdf.js answer. A run count alone
  // does not bound this loop: every `str` becomes a span, and every span is
  // measured with a forced layout. The two main-process indexers and the
  // find/refs/meta consumers charge the same character budget before joining;
  // the text layer needs it before creating DOM nodes instead.
  const items = tc.items as unknown as TextRun[]
  if (!pageTextCharsAllowed(items)) return
  const spans: HTMLElement[] = []
  const wanted: number[] = []
  for (const item of items) {
    if (!item.str) continue
    const tx = pdfjs.Util.transform(viewport.transform, item.transform)
    const fontHeight = Math.hypot(tx[2], tx[3])
    if (!fontHeight) continue
    const wantedWidth = item.width * viewport.scale
    if (!textRunPlacementAllowed(tx, fontHeight, wantedWidth)) continue
    const span = document.createElement('span')
    span.className = 'tx'
    span.textContent = item.str
    span.style.fontSize = `${fontHeight}px`
    // pdf.js positions the baseline at tx[5]; the box top is one ascent up
    span.style.left = `${tx[4]}px`
    span.style.top = `${tx[5] - fontHeight}px`
    layer.appendChild(span)
    spans.push(span)
    wanted.push(wantedWidth)
  }
  // measure every span before writing any scaleX, otherwise each read
  // forces a layout and a dense page becomes noticeably sluggish
  const widths = spans.map((s) => s.getBoundingClientRect().width)
  spans.forEach((s, i) => {
    if (Number.isFinite(widths[i]) && widths[i] > 0.5 && wanted[i] > 0.5) {
      s.style.transform = `scaleX(${wanted[i] / widths[i]})`
    }
  })
}
