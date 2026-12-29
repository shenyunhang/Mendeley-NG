import type * as pdfjs from 'pdfjs-dist'
import type { CloudAnnotation, PdfPos } from '../../shared/types'
import { isDestinationPageAllowed } from '../../shared/readingPage'
import { clampToRange } from '../../shared/clamp'

/**
 * The geometry a PDF viewer keeps having to convert between.
 *
 * Three spaces are in play and mixing them up is the classic way to put a
 * highlight in the wrong place: PDF user space (points, origin at the bottom
 * left), a page's own 0..1 box (origin at the top, so it survives a zoom),
 * and CSS pixels.  Every conversion the reader needs is here, and nowhere
 * else, so there is one place to look when a mark lands somewhere odd.
 */
export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** A page's size in PDF points. */
export interface Size {
  w: number
  h: number
}

/** The subset of a pdf.js text item the selection layer needs.  pdfjs-dist
 *  does not re-export `TextItem` from its entry point, so it is spelled out
 *  here rather than casting through `any`. */
export interface TextRun {
  str: string
  transform: number[]
  width: number
  height: number
}

/** One occurrence of the find query: the page it is on and the boxes that
 *  cover it, in that page's own 0..1 coordinates. */
export interface FindHit {
  page: number
  rects: Rect[]
}

/** Highlight colours, all on the cool side of the wheel: ice blue, teal,
 *  sky blue and two violets.  Kept as five distinct swatches so a reader can
 *  still tell marks apart without any warm swatch. */
export const PALETTE = ['#8ed6f5', '#5fd6c8', '#74c0fc', '#a99bf5', '#d0bfff']

/** The colour a new mark gets before the reader picks a swatch. It lives in
 *  the annotation record rather than in CSS, so a shared constant is the only
 *  way to keep the drag box, a local highlight, a cloud highlight and the
 *  merge fallback from drifting apart. */
export const DEFAULT_HIGHLIGHT_COLOR = PALETTE[0]

/** `Annotation.color` is an external string from the cloud or a hand-edited
 *  table. Only a plain six-digit hex is safe to hand to CSS, whether it goes
 *  inside `color-mix()` or straight into `background`. The annotation overlay
 *  used this rule through `highlightWash`; the outline's colour dot did not. */
export function annotationDotColor(color: string | undefined): string {
  return typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color)
    ? color
    : DEFAULT_HIGHLIGHT_COLOR
}

/** The wash of a highlight belongs in its background colour, not in the
 *  element's `opacity`. An element-level opacity composites the focus
 *  outline and the selected ring with the page underneath: at 0.32 the
 *  focus indicator measured 1.80:1 on the dark head and 1.64:1 on the
 *  light one, so a control that said `role="button"` had no visible focus.
 *  Cloud annotations can carry any string in `color`; `annotationDotColor`
 *  is the shared door, so anything else falls back to the same default the
 *  drag box and the merge use. */
export function highlightWash(color: string | undefined, alpha = 32): string {
  const c = annotationDotColor(color)
  // `alpha` goes into the same CSS function as the colour, so it needs the
  // same kind of answer: a non-finite or out-of-range percentage makes the
  // whole `color-mix()` invalid and takes the highlight's wash (and the
  // focus ring it carries) away. Small integers are unchanged. [推断]
  const a = Number.isFinite(alpha) ? clampToRange(alpha, 0, 100) : 32
  return `color-mix(in srgb, ${c} ${a}%, transparent)`
}

/**
 * How the zoom is chosen.  `fit-width` and `fit-page` are recomputed from the
 * viewport, so they survive a window resize; any manual zoom step drops back
 * to `manual`, because silently snapping back on the next page turn would
 * fight the user.
 */
export type ZoomMode = 'manual' | 'fit-width' | 'fit-page'

/** Past either end the page is either a few pixels or unusably large.  Named
 *  because there are four places that zoom and they must agree. */
export const MIN_SCALE = 0.2
export const MAX_SCALE = 6
export const clampScale = (s: number) =>
  Math.max(MIN_SCALE, Math.min(MAX_SCALE, Number.isNaN(s) ? MIN_SCALE : s))

/** One node of the PDF outline, as pdf.js hands it back. */
export type OutlineNode = Awaited<ReturnType<pdfjs.PDFDocumentProxy['getOutline']>>[number]

export interface OutlineRow {
  node: OutlineNode
  depth: number
}

/** The outline is an answer out of the PDF file itself. A damaged or
 *  generated bookmark tree used to be walked with recursion and then spread
 *  into `out` as one argument list, so a deep tree could overflow the call
 *  stack (or the argument limit) inside the reader's `setOutline` effect.
 *  The caps keep a bounded depth-first prefix, which is exactly the part the
 *  sidebar paints first; normal outlines never come near either number. `[推断]` */
export const MAX_OUTLINE_ROWS = 4000
export const MAX_OUTLINE_DEPTH = 16
/** One bookmark title is an external string too. The row ceiling bounds how
 *  many are read, but each one still goes into a button's text and `title`
 *  attribute. Section names are short; this only refuses a damaged or
 *  generated outline from putting a whole document in one row. [推断] */
export const MAX_OUTLINE_TITLE = 500

/** Keep the node's identity for ordinary outlines; only an over-ceiling title
 *  gets a shallow copy, so `dest` and `items` still reach the jump and the
 *  frame stack. */
export function boundedOutlineNode(node: OutlineNode): OutlineNode {
  return typeof node?.title === 'string' && node.title.length > MAX_OUTLINE_TITLE
    ? { ...node, title: node.title.slice(0, MAX_OUTLINE_TITLE) }
    : node
}

/** Depth-first walk of the outline tree into a flat, indented list. */
export function flattenOutline(items: OutlineNode[], depth = 0): OutlineRow[] {
  const out: OutlineRow[] = []
  const start = Number.isInteger(depth) && depth >= 0 ? Math.min(depth, MAX_OUTLINE_DEPTH) : 0
  // An explicit frame stack shares one row budget across the whole tree and
  // removes both the recursion and the `push(...subtree)` argument spread.
  const stack: { items: OutlineNode[]; at: number; depth: number }[] = [
    { items: Array.isArray(items) ? items : [], at: 0, depth: start }
  ]
  while (stack.length && out.length < MAX_OUTLINE_ROWS) {
    const frame = stack[stack.length - 1]!
    if (frame.at >= frame.items.length) {
      stack.pop()
      continue
    }
    const node = boundedOutlineNode(frame.items[frame.at++]!)
    out.push({ node, depth: frame.depth })
    if (frame.depth < MAX_OUTLINE_DEPTH && node.items?.length) {
      stack.push({ items: node.items, at: 0, depth: frame.depth + 1 })
    }
  }
  return out
}

/** Room for the scroll container's own padding, plus a vertical scroll bar.
 *  Both are reserved unconditionally: measuring `clientWidth` instead would
 *  make the fitted scale depend on whether a scroll bar happens to be showing,
 *  which is exactly the feedback loop that makes a fitted reader jitter. */
export const FIT_PAD = 24
export const SCROLLBAR = 18

/** Gap between pages in continuous mode, in CSS px. */
export const PGAP = 14

/**
 * Mendeley stores annotation positions in raw PDF points, but with a trap:
 * the field called `top_left` holds the point with the *smaller* y, which is
 * the visually *lower* corner, because PDF user space has its origin at the
 * bottom left.  Verified against three existing cloud highlights by checking
 * which convention lands on real text:
 *
 *   page 1, y 671.3..685.7 on a 612x792 page -> the paper's title, i.e. near
 *   the top, which is only true if y is measured from the bottom.
 *
 * So the visual top of a rectangle is `pageHeight - max(y)`.
 */
export const fromCloudPositions = (c: CloudAnnotation): PdfPos[] => {
  const out: PdfPos[] = []
  for (const p of c.positions || []) {
    const a = p?.top_left
    const b = p?.bottom_right
    if (!a || !b) continue
    const x = Math.min(a.x, b.x)
    const y = Math.min(a.y, b.y)
    const w = Math.abs(b.x - a.x)
    const h = Math.abs(b.y - a.y)
    // These four are derived, not read: both 1e308 and -1e308 are finite
    // corners, but their difference is Infinity, which JSON.stringify
    // turns into null on the way into annotations.json. The scoped sync
    // intent door owns the same check; `annotations:pull` and the quiet
    // start-up merge reach here without passing through that door.
    if (!Number.isFinite(x) || !Number.isFinite(y) ||
        !Number.isFinite(w) || !Number.isFinite(h)) continue
    // `posToRect` and the size table are keyed by whole page numbers, and
    // `isDestinationPageAllowed` is the one value domain the reader's
    // jump and saved-position doors already share.
    if (!Number.isInteger(p.page) || !isDestinationPageAllowed(p.page)) continue
    out.push({ page: p.page, x, y, w, h })
  }
  return out
}

/** PDF points -> normalised rect with y measured from the top of the page. */
export const posToRect = (p: PdfPos, s: Size): Rect => {
  if (!Number.isFinite(s.w) || !Number.isFinite(s.h) || s.w <= 0 || s.h <= 0) {
    return { x: 0, y: 0, w: 0, h: 0 }
  }
  // The size was the only side checked; a local `pos` restored from a
  // hand-edited file carries the same four numbers the cloud answer does.
  // A NaN here becomes a `NaN%` inline style and a rect that `sameRect`
  // can never call equal, so the highlight is repainted on every render.
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y) ||
      !Number.isFinite(p.w) || !Number.isFinite(p.h)) {
    return { x: 0, y: 0, w: 0, h: 0 }
  }
  return {
    x: p.x / s.w,
    y: (s.h - (p.y + p.h)) / s.h,
    w: p.w / s.w,
    h: p.h / s.h
  }
}

/** The inverse of `posToRect`.
 *
 *  This is the write side of the same answer: `posToRect` refuses a bad size
 *  and bad box numbers before it paints, and `fromCloudPositions` refuses
 *  derived differences that overflowed. A hand-drawn rectangle and a
 *  measured viewport reach here from the other direction and are then
 *  serialised into annotations.json and the cloud sync intent, so an
 *  Infinity here becomes a null field on disk. Symmetry with the read side
 *  is the whole rule: refuse and answer a zero box, never invent a
 *  position. [推断] */
export const rectToPos = (r: Rect, page: number, s: Size): PdfPos => {
  const zero = { page, x: 0, y: 0, w: 0, h: 0 }
  if (!Number.isFinite(s.w) || !Number.isFinite(s.h) || s.w <= 0 || s.h <= 0) return zero
  if (!Number.isFinite(r.x) || !Number.isFinite(r.y) ||
      !Number.isFinite(r.w) || !Number.isFinite(r.h)) return zero
  const out = {
    page,
    x: r.x * s.w,
    // y in PDF points is the *bottom* edge, hence the flip
    y: s.h - (r.y + r.h) * s.h,
    w: r.w * s.w,
    h: r.h * s.h
  }
  // All eight inputs can be finite while the products still overflow:
  // 1e308 * 20_000, or a (r.y + r.h) that summed to Infinity. A finite
  // 1e300 * 612 is not an overflow but is just as far outside the page, so
  // the same answer needs a magnitude domain too. One million points is
  // fifty times the largest measured page. [推断]
  if (![out.x, out.y, out.w, out.h].every(
    (v) => Number.isFinite(v) && Math.abs(v) <= 1_000_000
  )) return zero
  return out
}

/** The key a rendered bitmap is filed under: page, scale and pixel ratio.
 *  A bitmap is only reusable at exactly the size it was drawn at. */
export const bitmapKey = (n: number, s: number, dpr: number) => `${n}:${s.toFixed(3)}:${dpr}`
