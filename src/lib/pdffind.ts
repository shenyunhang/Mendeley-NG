import * as pdfjs from 'pdfjs-dist'
import type { FindHit, Rect, Size, TextRun } from './pdfgeom'
import { mergeRectsIntoLines } from './rectLines'
import type { PageTextStore } from './pageTextCache'
import { FIND_TEXT_CACHE_CHARS, textRunChars } from './pageTextCache'
import { MAX_FIND_HITS } from './findHitCap'
import { pdfTextRunsAllowed } from '../../shared/readBudget'

/**
 * Finding a word inside a PDF.
 *
 * pdfjs-dist ships no viewer layer, so there is no PDFFindController to lean
 * on: the text runs are pulled per page, matched against the query by hand,
 * and mapped back to the same 0..1 rectangles the annotation overlay already
 * draws.
 */
export const pageText = (items: unknown[]): TextRun[] =>
  (items as TextRun[]).filter((i) => typeof i.str === 'string' && i.str.length > 0)

/** Where one text run sits, in 0..1 with y from the top.  The viewport is
 *  taken at scale 1 so the numbers are PDF points, which is the same space
 *  `posToRect` converts annotation positions from. */
const runRect = (it: TextRun, vp: pdfjs.PageViewport, s: Size): Rect => {
  if (!Number.isFinite(s.w) || !Number.isFinite(s.h) || s.w <= 0 || s.h <= 0) {
    return { x: 0, y: 0, w: 0, h: 0 }
  }
  const tx = pdfjs.Util.transform(vp.transform, it.transform)
  const fh = Math.hypot(tx[2], tx[3]) || Math.abs(it.height) || 10
  const w = Math.abs(it.width) || fh * 0.5
  return { x: tx[4] / s.w, y: (tx[5] - fh) / s.h, w: w / s.w, h: fh / s.h }
}

/**
 * Rects covering `haystack[a..b)`.  A match that straddles two runs yields
 * one slice per run, and slices on the same line are stitched back into a
 * single box, which is what makes a hit look like a word rather than like a
 * row of separate letters.
 */
export const rectsForRange = (
  a: number,
  b: number,
  map: { run: number; at: number }[],
  items: TextRun[],
  vp: pdfjs.PageViewport,
  s: Size
): Rect[] => {
  const per = new Map<number, { lo: number; hi: number }>()
  for (let i = a; i < b; i++) {
    const m = map[i]
    if (m.run < 0) continue
    const cur = per.get(m.run)
    if (cur) {
      cur.lo = Math.min(cur.lo, m.at)
      cur.hi = Math.max(cur.hi, m.at)
    } else per.set(m.run, { lo: m.at, hi: m.at })
  }
  const raw: Rect[] = []
  for (const [idx, r] of per) {
    const it = items[idx]
    const base = runRect(it, vp, s)
    const len = Math.max(1, it.str.length)
    raw.push({
      x: base.x + base.w * (r.lo / len),
      y: base.y,
      w: base.w * ((r.hi - r.lo + 1) / len),
      h: base.h
    })
  }
  raw.sort((p, q) => p.y - q.y || p.x - q.x)
  // 0..1 page coordinates: 0.006 is a fraction of the page height, and the
  // next fragment has to sit next to this line, not merely level with it.
  return mergeRectsIntoLines(
    raw,
    (t, r) => Math.abs(t.y - r.y) < 0.006 && r.x <= t.x + t.w + 0.02
  )
}

interface PageFindText {
  /** One entry per character of `low`; -1 marks an inserted boundary space. */
  map: { run: number; at: number }[]
  low: string
}

/** The bounded LRU already keys its answer by page number, but a second query
 *  on a cached page used to rebuild the whole haystack, one object per
 *  character and a lowercase copy. Key the derived pair by the very array
 *  identity the cache hands back: no new key space, and a WeakMap entry dies
 *  with the runs when the LRU evicts the page. */
const derivedText = new WeakMap<TextRun[], PageFindText>()

function pageFindText(items: TextRun[]): PageFindText {
  const hit = derivedText.get(items)
  if (hit) return hit
  // pdf.js breaks a line into a new run wherever the font, the size or the
  // spacing changes, so "Back" and "propagation" are often two items with
  // nothing between them. A space is inserted at every such boundary and
  // recorded as belonging to no run: a query typed with a space then still
  // matches, while the inserted character never contributes a rectangle.
  let hay = ''
  const map: { run: number; at: number }[] = []
  items.forEach((it, i) => {
    if (i > 0 && !/\s$/.test(items[i - 1].str) && !/^\s/.test(it.str)) {
      hay += ' '
      map.push({ run: -1, at: 0 })
    }
    for (let k = 0; k < it.str.length; k++) {
      hay += it.str[k]
      map.push({ run: i, at: k })
    }
  })
  const built: PageFindText = { map, low: hay.toLowerCase() }
  derivedText.set(items, built)
  return built
}

/**
 * Every occurrence of `needle` on page `n`, in reading order.
 *
 * `cache` is the page's text once it has been pulled, so a second query
 * usually does not ask pdf.js for the same page twice. It is a bounded LRU
 * store in the reader: a bare Map held every page of the book in the
 * renderer for as long as the paper stayed open.
 */
export async function findInPage(
  pdf: pdfjs.PDFDocumentProxy,
  cache: PageTextStore<TextRun[]>,
  n: number,
  needle: string
): Promise<FindHit[]> {
  // `indexOf('', from)` otherwise walks hay.length times on one page.
  if (!needle) return []
  const pg = await pdf.getPage(n)
  const vp = pg.getViewport({ scale: 1 })
  const s = { w: vp.width, h: vp.height }
  if (!s.w || !s.h) return []
  let items = cache.get(n)
  if (!items) {
    const tc = await pg.getTextContent()
    if (!pdfTextRunsAllowed(tc.items?.length)) return []
    items = pageText(tc.items as unknown[])
    cache.set(n, items)
  }
  if (!items.length) return []
  // The cache refuses to keep a page above this budget, but refusing to keep
  // it did not stop `pageFindText` from building one object per character in
  // the same turn -- and the page is re-read on the very next keystroke.
  if (textRunChars(items) > FIND_TEXT_CACHE_CHARS) return []
  const { map, low } = pageFindText(items)
  const out: FindHit[] = []
  let from = 0
  // `appendFindHits` caps the paper-wide answer, but only after this page has
  // paid for every `rectsForRange`. A two-letter word on a dense page can hit
  // thousands of times; the same ceiling here bounds that work at its source.
  for (;;) {
    if (out.length >= MAX_FIND_HITS) break
    const at = low.indexOf(needle, from)
    if (at < 0) break
    const rects = rectsForRange(at, at + needle.length, map, items, vp, s)
    if (rects.length) out.push({ page: n, rects })
    from = at + Math.max(1, needle.length)
  }
  return out
}
