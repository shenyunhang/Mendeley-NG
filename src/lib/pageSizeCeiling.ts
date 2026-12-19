/**
 * A page's size, or nothing, within the shared pdf.js page ceiling.
 *
 * `getPage` is a worker round trip with no cancellation. The continuous
 * column's height table, the annotation write queue's `posFor` and the
 * prefetch / paint paths all await it without a clock of their own. One
 * damaged page that never answers therefore holds a whole batch of sizes,
 * the annotation write queue behind it and, with it, `syncHeld`: the reader
 * then answers every later sync with "上一次同步还在收尾" and every highlight,
 * note and recolor waits on a chain that will never move again.
 *
 * Unlike a text walk, a size already has a meaningful empty answer: `null`
 * is what `mergeMeasuredSizes` and `sizeOf` already treat as "this page did
 * not give up its size". A ceiling therefore returns `null` instead of
 * rejecting, so the existing per-page catch and the batch's identity rules
 * do the rest. The loser of the race keeps a handler attached through
 * `boundedPdfPageRead`, so a late answer is never an unhandled rejection.
 *
 * Pure: no React, no pdf.js, no Electron. The clock is injected so a stalled
 * size read can be tested without waiting fifteen seconds.
 */
import { realTimeoutClock, type TimeoutClock } from '../../shared/clocks'
import { boundedPdfPageRead } from './pdfPageCeiling'
import { PDF_PAGE_READ_TIMEOUT_MS } from './timing'

export async function boundedPageSize<T>(
  measure: () => Promise<T>,
  ms: number = PDF_PAGE_READ_TIMEOUT_MS,
  clock: TimeoutClock = realTimeoutClock
): Promise<T | null> {
  try {
    return await boundedPdfPageRead(measure, ms, clock)
  } catch {
    return null
  }
}
