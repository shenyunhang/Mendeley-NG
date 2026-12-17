/**
 * A ceiling on one pdf.js page read that has no ceiling of its own.
 *
 * `getPage`, `getTextContent`, `getAnnotations` and `getDestination` are
 * worker round trips. A damaged page, a worker that never came up, or a
 * document destroyed while its text layer was being parsed can leave one of
 * them pending forever. Nothing in pdf.js cancels such a promise.
 *
 * That matters more than a slow page: `createLazyPages` keeps the page in its
 * `busy` set until the read settles, and `createPageWalk` keeps a whole batch
 * claimed in its `finally`. One stalled page therefore removed its links and
 * citation markers for the rest of the session, and in continuous mode held
 * up the walk behind it. There is no retry for a page that is still "busy",
 * so closing and reopening the paper did not help either.
 *
 * A timeout cannot cancel the worker, so the answer still belongs to whoever
 * is waiting: `createLazyPages` renders its empty fallback and frees the busy
 * slot, `createPageWalk` catches a lane into `[]` and releases the claim, and
 * `findRefList` treats the page as one that did not give up its text. The
 * loser of the race keeps a handler attached, so a late answer is not an
 * unhandled rejection. The error is neutral because a local worker stall has
 * nothing to do with the network.
 *
 * Pure: no React, no pdf.js, no Electron. The clock is injected so a stalled
 * lane can be tested without waiting fifteen seconds.
 */
import { realTimeoutClock, type TimeoutClock } from '../../shared/clocks'
import { raceWithTimeout, unresponsiveIpcError } from './ipcTimeout'
import { PDF_PAGE_READ_TIMEOUT_MS } from './timing'

/** One bounded worker round trip, or a bounded chain of them. */
export function boundedPdfPageRead<T>(
  read: () => Promise<T>,
  ms: number = PDF_PAGE_READ_TIMEOUT_MS,
  clock: TimeoutClock = realTimeoutClock
): Promise<T> {
  return raceWithTimeout(read(), ms, () => unresponsiveIpcError(ms), clock)
}

/**
 * The pages of one lane batch, in the order they were asked for.
 *
 * `pages` is already bounded by the caller's lane size, so `Promise.all` is
 * the small pool, not a whole document. A failed or stalled page answers with
 * a fresh `empty` value rather than rejecting: the other lanes must still
 * land, and a page with no text is a normal answer for these walks.
 */
export async function readBoundedPageBatch<T>(
  pages: readonly number[],
  read: (page: number) => Promise<T>,
  empty: () => T,
  ms: number = PDF_PAGE_READ_TIMEOUT_MS,
  clock: TimeoutClock = realTimeoutClock
): Promise<T[]> {
  return Promise.all(
    pages.map(async (n) => {
      try {
        return await boundedPdfPageRead(() => read(n), ms, clock)
      } catch {
        return empty()
      }
    })
  )
}
