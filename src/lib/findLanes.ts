/**
 * The page walk behind "find in this paper" runs on a few lanes.
 *
 * A find used to await `pdf.getPage(n)` and `getTextContent()` one page after
 * another: a hundred-page paper paid a hundred worker round trips end to end
 * before the last page could say the scan was done, and the first screenful of
 * blue boxes waited on the first eight of them in sequence. The other two
 * page walks in the reader (links and citation markers) already read a batch
 * on `PAGE_WALK_LANES` lanes; this one had no batch boundary to hang them on,
 * even though `shouldPublishFindHits` already describes exactly such a
 * boundary — every `FIND_PUBLISH_EVERY` pages, never the last page.
 *
 * The batch plan and the ordered read are pure. The hook still owns the scan
 * handle, the text cache, opening the bar on the first hit, and the one
 * `publish` call per boundary; a page that will not give up its text still
 * costs a hit rather than the whole walk. Batches land from the top, results
 * inside a batch are folded in page order, so the caret, the count and the
 * answer a reader sees never depend on which lane answered first.
 */
import { FIND_PUBLISH_EVERY } from './findPublish'
import { PAGE_WALK_LANES } from './pageWalk'
import { boundedPdfPageRead } from './pdfPageCeiling'
import { parallelInOrder } from './parallelInOrder'
import { PDF_PAGE_READ_TIMEOUT_MS } from './timing'
import { realTimeoutClock, type TimeoutClock } from '../../shared/clocks'

/** Shared with the two annotation walks: pdf.js has one worker to answer. */
export const FIND_LANES = PAGE_WALK_LANES

/** A usable publish step. A bad one falls back to the shared constant rather
 *  than producing an empty or infinite plan. */
export function findStep(every: number = FIND_PUBLISH_EVERY): number {
  return Number.isFinite(every) && every > 0 ? Math.max(1, Math.floor(every)) : FIND_PUBLISH_EVERY
}

/**
 * The consecutive `1..last` batches of one find walk. The last batch is short
 * when `last` is not a multiple of the step, and an unusable `last` is an
 * empty plan — the same answer `createPageWalk` gives a zero-page document.
 */
export function findWalkBatches(last: number, every: number = FIND_PUBLISH_EVERY): number[][] {
  if (!Number.isFinite(last) || last < 1) return []
  const step = findStep(every)
  const out: number[][] = []
  for (let first = 1; first <= last; first += step) {
    const batch: number[] = []
    for (let n = first; n <= Math.min(Math.floor(last), first + step - 1); n++) batch.push(n)
    out.push(batch)
  }
  return out
}

/**
 * Read one batch on at most `lanes` lanes and answer in page order. A page
 * that rejects contributes no hits; unlike `parallelInOrder`, a single bad
 * page must not stop the rest of the paper from being searched.
 *
 * A page whose `getPage` / `getTextContent` never settles is the same bad
 * page but worse: `parallelInOrder` waits for the in-flight lane, and the
 * ordered batch consumer waits for this batch, so the find bar stays busy
 * forever with no cancel that can reach the worker. The shared page ceiling
 * turns that into one empty answer after fifteen seconds, exactly like the
 * other three pdf.js page walks. The late answer keeps a handler attached.
 */
export async function readFindBatch<T>(
  pages: readonly number[],
  read: (page: number) => Promise<T[]>,
  lanes: number = FIND_LANES,
  ms: number = PDF_PAGE_READ_TIMEOUT_MS,
  clock: TimeoutClock = realTimeoutClock
): Promise<T[][]> {
  return parallelInOrder(pages, lanes, async (n) => {
    try {
      return await boundedPdfPageRead(() => read(n), ms, clock)
    } catch {
      /* a page that will not give up its text costs a hit, not the scan */
      return []
    }
  })
}
