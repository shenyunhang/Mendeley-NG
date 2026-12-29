import type { Rect } from './pdfgeom'

/**
 * Exact boxes for the occurrences of one query in a painted text layer.
 *
 * Whether to call this at all is `findLayerMeasure.ts`'s pure answer: the
 * continuous column mounts several pages, and only the ones with a hit need
 * the character-level measurement below.
 *
 * `pdffind` has to work from `getTextContent()` alone: it divides a text run
 * into equal character slots, and `pdftext` stretches the whole run with one
 * `scaleX` so its total width matches the PDF. Both are approximations of the
 * same run, but their intermediate character positions disagree on any
 * proportional font — a wide `W` and a narrow `i` are equal in one and not in
 * the other. The boxes then land on neighbouring words while the count still
 * says the right number.
 *
 * Once the layer is in the DOM the browser knows where every character
 * actually sits. Measure a Range over the matching characters and convert its
 * client rectangles into the page's own 0..1 space. The caller keeps the page
 * scan for counting and jumping; these boxes are only for drawing.
 */
/** A painted layer is a DOM answer, not a bounded pdf.js answer: `hay`,
 *  `chars`, `low` and the `indexOf` walk are all built on the main thread in
 *  front of one scroll frame. A legal page's text layer is a few thousand
 *  characters; two million leaves two orders of magnitude of headroom while
 *  keeping the scan bounded. Local constant on purpose: this module is
 *  bundled on its own by the browser probe in tests/. [推断] */
const MAX_LAYER_CHARS = 2_000_000
/** The find bar's own ceiling, kept local for the same reason as the one
 *  above: a query is a renderer string, not a bounded pdf.js answer. */
const MAX_LAYER_QUERY = 500
/** One hit can yield several client rectangles (a wrapped phrase), so the
 *  drawn boxes need their own ceiling rather than relying on MAX_LAYER_CHARS.
 *  2_000 matches the cap the page-scan side already publishes. [推断] */
const MAX_LAYER_RECTS = 2_000

export function findLayerRects(layer: HTMLElement | null, query: string): Rect[] {
  if (!layer || !query || query.length > MAX_LAYER_QUERY) return []
  const box = layer.getBoundingClientRect()
  if (!box.width || !box.height) return []
  const chars: { node: Text; at: number }[] = []
  let hay = ''
  for (const span of layer.querySelectorAll<HTMLElement>('.tx')) {
    const node = span.firstChild
    if (!node || node.nodeType !== Node.TEXT_NODE) continue
    const text = node.textContent ?? ''
    for (let i = 0; i < text.length && hay.length < MAX_LAYER_CHARS; i++) {
      hay += text[i]
      chars.push({ node: node as Text, at: i })
    }
    if (hay.length >= MAX_LAYER_CHARS) break
  }
  if (!chars.length) return []

  const needle = query.toLowerCase()
  const low = hay.toLowerCase()
  const out: Rect[] = []
  for (let from = 0; out.length < MAX_LAYER_RECTS; ) {
    const at = low.indexOf(needle, from)
    if (at < 0) break
    const a = chars[at]
    const b = chars[at + needle.length - 1]
    // A hit that spans an inserted boundary has no character on one side;
    // the page-scan boxes stay the honest fallback for those.
    if (a && b) {
      const range = document.createRange()
      range.setStart(a.node, a.at)
      range.setEnd(b.node, b.at + 1)
      for (const r of Array.from(range.getClientRects())) {
        if (out.length >= MAX_LAYER_RECTS) break
        if (r.width <= 0 || r.height <= 0) continue
        out.push({
          x: (r.left - box.left) / box.width,
          y: (r.top - box.top) / box.height,
          w: r.width / box.width,
          h: r.height / box.height
        })
      }
    }
    from = at + Math.max(1, needle.length)
  }
  return out
}
