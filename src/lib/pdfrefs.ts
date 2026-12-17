import * as pdfjs from 'pdfjs-dist'
import type { Rect } from './pdfgeom'
import { boundedPdfPageRead } from './pdfPageCeiling'
import { pageText, rectsForRange } from './pdffind'
import { createRefListDecider, readRefListBatch, refListBatches } from './refListLanes'
import { linesOf, markersIn } from './refly'

/**
 * Where the references of a paper are, and where its citations are.
 *
 * Everything that can be decided without a document is in `refly.ts` or
 * `refListLanes.ts`; this is the half that has to ask pdf.js. It is kept small
 * on purpose, and it is asked for as little as possible: the list is read once
 * when a paper is opened, and a page's markers are read when that page is
 * being looked at.
 *
 * Both reads are bounded by `pdfPageCeiling.ts`. A page whose text layer never
 * answers used to hold its `busy` slot (and, in continuous mode, its whole
 * walk batch) for the rest of the session: no links, no `[n]` markers and no
 * retry, because a page still marked busy is never asked again.
 */
/** A citation marker on a page: the entries it stands for, and where it is. */
export interface CiteMark {
  nums: number[]
  rects: Rect[]
}

/** The reference list of one paper, and the page it opens on. */
export interface RefList {
  entries: Map<number, string>
  /** 1-based */
  page: number
}

/** Hand the main thread back between lane batches. */
const pause = () => new Promise((r) => setTimeout(r, 0))

/**
 * The reference list of this paper, or null when it has none that can be read
 * with confidence.
 *
 * The walk still goes from the end backwards, because the first heading that
 * yields a list going that way is the one the reader means, and because that
 * is where the list usually is. What changed is that a batch of pages now has
 * its worker round trips in flight together; `createRefListDecider` replays
 * their lines in backwards order, so the accumulated tail and the chosen
 * page are exactly what the one-page-at-a-time walk gave. A stalled page goes
 * to the batch rule's empty answer instead of stopping the walk.
 */
export async function findRefList(
  pdf: pdfjs.PDFDocumentProxy,
  numPages: number,
  alive: () => boolean = () => true
): Promise<RefList | null> {
  const decider = createRefListDecider()
  for (const pages of refListBatches(numPages)) {
    if (!alive()) return null
    const rows = await readRefListBatch(pages, async (n) => {
      const pg = await pdf.getPage(n)
      const tc = await pg.getTextContent()
      return linesOf(pageText(tc.items as unknown[])).map((l) => l.text)
    })
    for (let i = 0; i < pages.length; i++) {
      if (!alive()) return null
      const hit = decider.push(pages[i]!, rows[i]!)
      if (hit) return hit
    }
    // One turn per batch rather than per page: the reads of a batch are
    // already off the main thread, so four turns of it are not needed.
    await pause()
  }
  return null
}

/**
 * Every citation marker on page `n`, with the boxes that cover it.
 *
 * Only the body is asked for — a page at or after the one the list opens on
 * is the list itself, and every line of it starts with a number in brackets.
 * The whole bounded chain lives behind one ceiling so a stalled text layer
 * reaches `createLazyPages`' empty fallback.
 */
export function marksOnPage(
  pdf: pdfjs.PDFDocumentProxy,
  n: number
): Promise<CiteMark[]> {
  return boundedPdfPageRead(() => readMarksOnPage(pdf, n))
}

async function readMarksOnPage(
  pdf: pdfjs.PDFDocumentProxy,
  n: number
): Promise<CiteMark[]> {
  const pg = await pdf.getPage(n)
  const vp = pg.getViewport({ scale: 1 })
  const s = { w: vp.width, h: vp.height }
  if (!s.w || !s.h) return []
  const tc = await pg.getTextContent()
  const items = pageText(tc.items as unknown[])
  const out: CiteMark[] = []
  for (const line of linesOf(items)) {
    for (const m of markersIn(line.text)) {
      const rects = rectsForRange(m.at, m.end, line.map, items, vp, s)
      if (rects.length) out.push({ nums: m.nums, rects })
    }
  }
  return out
}
