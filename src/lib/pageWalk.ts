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
 */
import { parallelInOrder } from './parallelInOrder'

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
      const todo: number[] = []
      for (let n = 1; n <= last; n++) {
        if (host.isDead()) return
        if (!host.isClaimed(n)) todo.push(n)
      }
      for (let start = 0; start < todo.length; start += PAGE_BATCH_SIZE) {
        if (host.isDead()) return
        // Another walk or a nearby `ensure` may have claimed pages while the
        // previous batch was in flight; asking again is what keeps two walks
        // from reading the same page twice.
        const pages = todo.slice(start, start + PAGE_BATCH_SIZE)
          .filter((n) => !host.isClaimed(n))
        if (!pages.length) continue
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
          // A dead host or a failed lane must not leave pages claimed forever;
          // the caller would never read them again in this session.
          for (const n of pages) host.release(n)
        }
        if (host.isDead()) return
        const batch: Record<number, T[]> = {}
        pages.forEach((n, i) => {
          batch[n] = readBack[i] ?? []
        })
        host.publish(batch)
      }
    }
  }
}
