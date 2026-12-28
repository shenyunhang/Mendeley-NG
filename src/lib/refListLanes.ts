/**
 * The last serial page walk in the reader, split into lanes.
 *
 * Finding the reference list used to walk up to sixty pages backwards, one
 * `getPage` + `getTextContent` pair at a time, with a `setTimeout(0)` after
 * each page. That is 120 worker round trips end to end on a paper whose list
 * sits early in a long appendix, and it is the job that gates every `[n]`
 * marker: until the list answers, `usePdfRefs` keeps `lastPage` at zero and
 * no citation can be offered.
 *
 * The main process's references index already reads its tail pages on lanes
 * (`refsindex.ts`), and the renderer's other page walks use `createPageWalk`
 * and `findLanes`. This is the renderer's turn: a small batch of pages is
 * read in parallel, then the *decision* still walks those pages backwards one
 * at a time, accumulating the lines seen later and stopping at the first
 * heading that yields three consecutive entries. Reading ahead cannot change
 * which list wins, only how soon it wins.
 *
 * Nothing here knows React or pdf.js. The caller owns the document, the alive
 * flag and the bounded read; the module answers which pages to ask for, in
 * which batches, and what a page's lines mean to the walk so far.
 */
import { realTimeoutClock, type TimeoutClock } from '../../shared/clocks'
import { walkPageCount } from '../../shared/readingPage'
import { pageGroupBatches } from './batchLanes'
import { PAGE_WALK_LANES } from './pageWalk'
import { readBoundedPageBatch } from './pdfPageCeiling'
import { isRefHead, parseRefEntries } from './refly'
import { PDF_PAGE_READ_TIMEOUT_MS } from './timing'

/** How far from the end of the paper the list is looked for. */
export const REF_LIST_BACK = 60
/** How many pages of one batch may be in flight at once. */
export const REF_LIST_LANES = PAGE_WALK_LANES

/** The walk order: last page first, never past page one. */
export function refListPages(numPages: number, back: number = REF_LIST_BACK): number[] {
  // The same pdf.js page count that `walkPageCount` already bounds on the
  // find/annotation planners. Here it decides both the loop's start page and
  // the page numbers handed to `pdf.getPage`; `back` is an injected width and
  // takes the same value domain with 1 as its old fallback.
  const last = walkPageCount(numPages)
  if (last < 1) return []
  const span = walkPageCount(back) || 1
  const first = Math.max(1, last - span + 1)
  const out: number[] = []
  for (let n = last; n >= first; n--) out.push(n)
  return out
}

/** Consecutive groups of the walk order, each one a bounded pool of reads. */
export function refListBatches(
  numPages: number,
  lanes: number = REF_LIST_LANES,
  back: number = REF_LIST_BACK
): number[][] {
  return pageGroupBatches(refListPages(numPages, back), lanes)
}

/** The answer `findRefList` hands back, without its pdf.js description. */
export interface RefListDecision {
  entries: Map<number, string>
  /** 1-based */
  page: number
}

export interface RefListDecider {
  /** One page of lines, in backwards walk order. */
  push: (page: number, rows: readonly string[]) => RefListDecision | null
}

/**
 * The incremental decision, kept separate from the reads.
 *
 * `laterPages` holds one line array per page already walked, in backwards
 * walk order. The first `References` heading going backwards is the one the
 * reader means; a heading in an appendix nearer the front is not the paper's
 * list. A heading whose run of entries is too short is not trusted either,
 * so its lines join the tail exactly as any other page's lines do.
 *
 * The old `later` array kept the newest page first and used
 * `unshift(...rows)` on every page, shifting every line already accumulated:
 * sixty pages of a long appendix cost O(pages² × lines) of pure array
 * movement on the job that gates every `[n]` marker. Storing the pages as
 * chunks makes accumulation O(lines on this page); only a real heading
 * pays for one flattened answer, replayed from the last chunk backwards so
 * `parse` sees exactly the same line sequence as before.
 */
export function createRefListDecider(
  parse: (lines: string[]) => Map<number, string> = parseRefEntries,
  isHead: (line: string) => boolean = isRefHead
): RefListDecider {
  const laterPages: string[][] = []
  return {
    push(page, rows) {
      const at = rows.findIndex(isHead)
      if (at >= 0) {
        const lines: string[] = []
        for (let i = at + 1; i < rows.length; i++) lines.push(rows[i]!)
        for (let p = laterPages.length - 1; p >= 0; p--) {
          for (const line of laterPages[p]!) lines.push(line)
        }
        const entries = parse(lines)
        if (entries.size >= 3) return { entries, page }
      }
      const chunk: string[] = []
      for (const line of rows) chunk.push(line)
      laterPages.push(chunk)
      return null
    }
  }
}

/**
 * One batch of page reads, bounded and in walk order.
 *
 * A stalled or unreadable page answers with an empty line list, which is the
 * same answer the old per-page `catch` gave; the other lanes still land and
 * the walk still gets its turn to decide. `Promise.all` here is deliberately
 * over `pages`, which the batch rule already capped at the lane count.
 */
export function readRefListBatch(
  pages: readonly number[],
  read: (page: number) => Promise<string[]>,
  ms: number = PDF_PAGE_READ_TIMEOUT_MS,
  clock: TimeoutClock = realTimeoutClock
): Promise<string[][]> {
  return readBoundedPageBatch<string[]>(pages, read, () => [], ms, clock)
}
