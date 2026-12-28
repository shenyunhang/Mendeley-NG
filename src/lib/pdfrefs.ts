import * as pdfjs from 'pdfjs-dist'
import type { Rect } from './pdfgeom'
import { boundedPdfPageRead } from './pdfPageCeiling'
import { raceWithTimeout, unresponsiveIpcError } from './ipcTimeout'
import { pageText, rectsForRange } from './pdffind'
import { consumeOrderedBatches } from './orderedBatchLanes'
import { createRefListDecider, readRefListBatch, refListBatches } from './refListLanes'
import { linesOf, markersIn } from './refly'
import { REF_LIST_WALK_TIMEOUT_MS } from './timing'
import { pdfTextRunsAllowed } from '../../shared/readBudget'
import { FIND_TEXT_CACHE_CHARS, textRunChars } from './pageTextCache'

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
 * is where the list usually is. A batch of pages now has its worker round
 * trips in flight together, and two batches are read ahead of the decision;
 * `consumeOrderedBatches` still hands the batches over in walk order, so
 * `createRefListDecider` replays their lines in the same backwards order,
 * and the accumulated tail and chosen page are exactly what the
 * one-page-at-a-time walk gave. A stalled page goes to the batch rule's
 * empty answer instead of stopping the walk.
 */
export async function findRefList(
  pdf: pdfjs.PDFDocumentProxy,
  numPages: number,
  alive: () => boolean = () => true
): Promise<RefList | null> {
  const decider = createRefListDecider()
  let found: RefList | null = null
  // The chain has its own ceiling as well as the per-page one. A ceiling
  // cannot cancel the reads — `Promise.race` keeps a handler on the late
  // answer — but `alive()` still gates the in-flight batch and the caller
  // turns the rejection into the named ignored line and an empty tail, so a
  // slow worker can no longer hold every citation marker hostage forever.
  await raceWithTimeout(
    consumeOrderedBatches(
      refListBatches(numPages),
      alive,
      (pages) => readRefListBatch(pages, async (n) => {
        const pg = await pdf.getPage(n)
        const tc = await pg.getTextContent()
        if (!pdfTextRunsAllowed(tc.items?.length)) return []
        const items = pageText(tc.items as unknown[])
        // `linesOf` allocates one { run, at } per character. The run ceiling
        // alone still lets one huge run do the same work on the reader's main
        // thread, so the character budget of the find cache bounds it here.
        if (textRunChars(items) > FIND_TEXT_CACHE_CHARS) return []
        return linesOf(items).map((l) => l.text)
      }),
      async (pages, rows) => {
        for (let i = 0; i < pages.length; i++) {
          if (!alive()) return true
          const hit = decider.push(pages[i]!, rows[i] ?? [])
          if (hit) {
            found = hit
            return true
          }
        }
        // One turn per batch rather than per page: the reads of a batch are
        // already off the main thread, so four turns of it are not needed.
        await pause()
        return false
      }
    ),
    REF_LIST_WALK_TIMEOUT_MS,
    () => unresponsiveIpcError(REF_LIST_WALK_TIMEOUT_MS)
  )
  return found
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
  if (!pdfTextRunsAllowed(tc.items?.length)) return []
  const items = pageText(tc.items as unknown[])
  if (textRunChars(items) > FIND_TEXT_CACHE_CHARS) return []
  const out: CiteMark[] = []
  for (const line of linesOf(items)) {
    for (const m of markersIn(line.text)) {
      const rects = rectsForRange(m.at, m.end, line.map, items, vp, s)
      if (rects.length) out.push({ nums: m.nums, rects })
    }
  }
  return out
}
