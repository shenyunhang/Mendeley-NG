import { workerCount } from './workerCount'

/**
 * A few catalogue round trips in flight, with the answers still in paste order.
 *
 * "Add by identifier" accepted up to two hundred DOIs in one paste and then
 * awaited `resolveIdentifier` for each of them end to end, followed by another
 * serial `createDoc` loop for every selected candidate. On a normal catalogue
 * latency that is minutes of waiting with three cores' worth of network idle,
 * and the stop button could only take effect between two round trips.
 *
 * The catalogues do rate-limit bursts, so this is deliberately not
 * `Promise.all` over the whole paste: three lanes is the same small pool the
 * PDF page walks use. Answers land in pre-sized slots, so the `qi:ci` pickup
 * keys still name the row that produced them when a later lane finishes first.
 * The stop is cooperative and prefix-shaped like `runStoppableBatch`: workers
 * ask before pulling a new index, calls already in flight settle, and the
 * untouched suffix is reported back as a count so the caller can keep exactly
 * those rows selected as a retry.
 *
 * `work` is expected to settle for each item (both callers catch a failed
 * lookup into a visible error row and a failed create into a retry key). A
 * rejection that escapes anyway stops new work and is rethrown after the
 * calls in flight have settled, the same shape `parallelInOrder` uses; no
 * answer with a hole in it is handed back.
 *
 * `onAnswer` gets a monotone completion count rather than an index, so a
 * three-lane pool cannot make a bar jump backwards.
 *
 * Pure: no React, no IPC, no clock.
 */

/** How many identifier lookups or creates may be in flight at once. */
export const CATALOG_LANES = 3

export interface CatalogLaneRun<R> {
  /** Answers for the whole contiguous prefix that was started, in order. */
  answers: R[]
  /** How many items were handed to `work`; the rest were never tried. */
  attempted: number
  /** Whether the stop was raised before the pool ran out of work. */
  stopped: boolean
}

export async function runCatalogLanes<T, R>(
  items: readonly T[],
  lanes: number,
  work: (item: T, index: number) => Promise<R>,
  shouldStop: () => boolean,
  onAnswer?: (done: number, total: number) => void
): Promise<CatalogLaneRun<R>> {
  const out = new Array<R>(items.length)
  if (!items.length) return { answers: out, attempted: 0, stopped: false }
  const limit = workerCount(items.length, lanes)
  let next = 0
  let done = 0
  let stopped = false
  let failed = false
  let firstError: unknown = null
  const worker = async (): Promise<void> => {
    for (;;) {
      if (failed) return
      if (shouldStop()) {
        stopped = true
        return
      }
      const index = next++
      if (index >= items.length) return
      try {
        out[index] = await work(items[index]!, index)
      } catch (error) {
        // The pool stops here and the prefix is thrown away, but the item was
        // attempted and did settle. Leaving `done` short means the bar never
        // reaches a terminal count for the one failure that escaped the two
        // callers' own error rows.
        failed = true
        firstError = error
        done += 1
        onAnswer?.(done, items.length)
        return
      }
      done += 1
      onAnswer?.(done, items.length)
    }
  }
  await Promise.allSettled(Array.from({ length: limit }, () => worker()))
  const attempted = Math.min(next, items.length)
  if (failed) throw firstError
  return {
    answers: out.slice(0, attempted),
    attempted,
    stopped: stopped || shouldStop()
  }
}
