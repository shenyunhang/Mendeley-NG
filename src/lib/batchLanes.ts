/**
 * A few measurement batches in flight, still starting from the top.
 *
 * `sizeOfBatch` already reads its sixteen pages with `Promise.all` and writes
 * one state update per batch, but its two callers awaited one batch before
 * starting the next. A long paper therefore paid the sum of every batch's
 * worker round trip even though the batches do not depend on each other:
 * `mergeMeasuredSizes` merges into the previous state inside a functional
 * updater, and `extendPageTops` only consumes the consecutive run of known
 * heights, so a later batch landing first changes no answer — the prefix sum
 * simply grows as far as it can on each commit.
 *
 * The lanes are bounded for the same reason the other three page walks are:
 * pdf.js has one worker, and firing every batch at once would queue thousands
 * of `getPage` calls behind it. Starting order is still ascending, the dead
 * flag still stops new work, and a rejection waits for the calls already in
 * flight before it reaches the caller's warning line.
 *
 * Pure: no React, no pdf.js, no clock.
 */
import { parallelInOrder } from './parallelInOrder'
import { walkPageCount } from '../../shared/readingPage'

/** How many sixteen-page batches may be in flight at once. */
export const SIZE_BATCH_LANES = 3

/** A usable batch size; a bad one falls back to one page per batch. */
export function batchStep(size: number): number {
  return Number.isFinite(size) && size > 0 ? Math.max(1, Math.floor(size)) : 1
}

/** Consecutive pages `1..last`, grouped into batches of `size`. */
export function consecutiveBatches(last: number, size: number): number[][] {
  // pdf.js's `/Pages /Count` is an external number used as this loop's bound.
  // `findWalkBatches` already normalises the same answer; a finite but
  // astronomical count would otherwise allocate the whole plan synchronously
  // on the main thread before any lane or timeout could yield.
  const end = walkPageCount(last)
  if (end < 1) return []
  const step = batchStep(size)
  const out: number[][] = []
  for (let first = 1; first <= end; first += step) {
    const batch: number[] = []
    for (let n = first; n <= Math.min(end, first + step - 1); n++) batch.push(n)
    out.push(batch)
  }
  return out
}

/** A sorted, possibly sparse list of pages grouped in the order given. */
export function pageGroupBatches(pages: readonly number[], size: number): number[][] {
  const step = batchStep(size)
  const out: number[][] = []
  for (let first = 0; first < pages.length; first += step) {
    out.push(pages.slice(first, first + step))
  }
  return out
}

/**
 * Run batches on a few lanes. `isDead` is asked before each start, so an
 * unmount or a document swap cannot begin a new batch; work already inside a
 * lane is left to settle, as it was when the batches ran one at a time.
 */
export async function runBatchLanes<T>(
  batches: readonly T[],
  lanes: number,
  isDead: () => boolean,
  run: (batch: T) => Promise<void>
): Promise<void> {
  await parallelInOrder(batches, lanes, async (batch) => {
    if (isDead()) return
    await run(batch)
  })
}
