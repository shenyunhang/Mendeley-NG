/**
 * One background walk over the pages of an open PDF, publishing a screenful
 * at a time.
 *
 * Links and citation markers are both read page by page in continuous mode,
 * and both used to carry their own copy of this loop.  The loop is not about
 * links or about citations: it is about not rebuilding the column once per
 * page.  Every publish re-renders a column that holds the anchors of every
 * page it has been given, so a fifty-page paper would otherwise be fifty
 * rebuilds of a few thousand anchors.  Walking in order also means the batch
 * that lands first is the one being read.
 *
 * Nothing here knows about React or pdf.js.  The caller owns the pages it has
 * already claimed, the dead flag from its effect cleanup, and the state write.
 * That is what makes the rule testable with promises resolved by hand, instead
 * of by opening a real PDF and hoping pdf.js is quick enough today.
 *
 * Reads inside one batch run on a few lanes instead of one after another.
 * Each page costs two or three round trips to the pdf.js worker, so a
 * hundred-page paper used to queue several hundred of them end to end before
 * its links and citation markers appeared.  Batches still land in page order,
 * and a batch is still one publish, so the column is rebuilt just as often.
 *
 * The other two page walks -- the reference-list decider and "find in this
 * paper" -- put two batches in the air at once and consume their answers in
 * plan order.  This walk is the third of the same shape: its publish must
 * also stay in page order, so `consumeOrderedBatches` gives it read-ahead
 * without a bare `Promise.all` over the whole paper.  Claims are still taken
 * when a worker actually starts a batch, not when the plan is made, so a
 * nearby `ensure` or another walk can take a page before it is read.
 */
import { consumeOrderedBatches } from './orderedBatchLanes'
import { parallelInOrder } from './parallelInOrder'
import { MAX_READING_PAGE } from '../../shared/readingPage'

/** How many pages of results one column rebuild is allowed to carry. */
export const PAGE_BATCH_SIZE = 8
/** How many pages of one batch may be in flight at once. */
export const PAGE_WALK_LANES = 4

export interface PageWalkHost<T> {
  /** True once the effect that started the walk has been cleaned up. */
  isDead: () => boolean
  /** A page already known, claimed by this walk, or busy in a lazy read. */
  isClaimed: (page: number) => boolean
  claim: (page: number) => void
  release: (page: number) => void
  publish: (batch: Record<number, T[]>) => void
}

/** A claimed page and what its read answered, carried in a pre-sized slot so
 *  an early batch waits for its turn instead of publishing out of order. */
interface ClaimedPage<T> {
  page: number
  rows: T[]
}

interface PageWalk<T> {
  /**
   * Read pages `1..last` in order.  A `last` of 0 does nothing at all, which
   * is what a reference list found on page one asks for.
   */
  walk: (last: number, read: (page: number) => Promise<T[]>) => Promise<void>
}

export function createPageWalk<T>(host: PageWalkHost<T>): PageWalk<T> {
  return {
    async walk(last, read) {
      // The other page-walk rules answer an unusable `last` with an empty
      // plan. `1..last` is a loop bound here, not just a slice length: a
      // non-finite page count from pdf.js would otherwise build `todo` and
      // its batch list forever, and `isDead()` only turns true on cleanup.
      const end = Number.isFinite(last) ? Math.floor(last) : 0
      // `end` refuses a non-finite answer; a finite but astronomical /Pages
      // /Count still widens `todo` and `batches` on the main thread. The find
      // walk and the publish beat clamp their page count to the same ceiling.
      const boundedEnd = Math.min(end, MAX_READING_PAGE)
      const todo: number[] = []
      for (let n = 1; n <= boundedEnd; n++) {
        if (host.isDead()) return
        if (!host.isClaimed(n)) todo.push(n)
      }
      const batches: number[][] = []
      for (let start = 0; start < todo.length; start += PAGE_BATCH_SIZE) {
        if (host.isDead()) return
        batches.push(todo.slice(start, start + PAGE_BATCH_SIZE))
      }
      await consumeOrderedBatches<number[], ClaimedPage<T>>(
        batches,
        () => !host.isDead(),
        async (planned) => {
          if (host.isDead()) return []
          // Another walk or a nearby `ensure` may have claimed pages while a
          // different batch was in flight; asking again is what keeps two
          // walks from reading the same page twice.
          const pages = planned.filter((n) => !host.isClaimed(n))
          if (!pages.length) return []
          for (const n of pages) host.claim(n)
          let readBack: T[][]
          try {
            readBack = await parallelInOrder(pages, PAGE_WALK_LANES, async (n) => {
              try {
                return await read(n)
              } catch {
                // a page that will not give up its annotations simply has none
                return []
              }
            })
          } finally {
            // A dead host or a failed lane must not leave pages claimed
            // forever; the caller would never read them again in this session.
            for (const n of pages) host.release(n)
          }
          return pages.map((n, i) => ({ page: n, rows: readBack[i] ?? [] }))
        },
        (_planned, entries) => {
          if (entries.length && !host.isDead()) {
            const batch: Record<number, T[]> = {}
            for (const entry of entries) batch[entry.page] = entry.rows
            host.publish(batch)
          }
          return false
        }
      )
    }
  }
}
