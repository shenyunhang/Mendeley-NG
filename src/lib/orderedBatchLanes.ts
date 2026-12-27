/**
 * A few read-ahead batches in flight, consumed in the order they were asked for.
 *
 * Three reader walks already read one batch of pages on lanes: the reference
 * list, "find in this paper", and the continuous-page size measurement. The
 * last of those also puts three batches in the air at once (`batchLanes.ts`),
 * because its batches have no order dependency. The first two do: find
 * publishes hits a screenful at a time and the reference-list decider
 * accumulates lines from the pages it has already walked, so a bare
 * `Promise.all` over their batches would scramble the answer. They therefore
 * still awaited one batch before starting the next, and a hundred-page paper
 * paid the sum of every batch's worker round trip.
 *
 * This is the two-sided shape: up to `ORDERED_BATCH_LANES` batches are read
 * ahead on bounded workers, each answer is written into a pre-sized slot, and
 * the consumer walks the slots from zero in order. A batch that lands early
 * waits for its turn rather than being delivered. `keepGoing` is asked before
 * a worker claims a new batch and again before an answer is consumed, so an
 * unmount, a document swap or a replaced find word stops new work; reads
 * already in flight settle and their promises keep a handler attached.
 * `consume` answers true to stop the walk, which is what the reference-list
 * decider needs when it finds the heading.
 *
 * Pure: no React, no pdf.js, no clock, no Electron.
 */
import { workerCount } from './workerCount'

/** A batch already holds four page reads; two batches is eight worker round
 *  trips in the air, the same order of magnitude as the size measurement's
 *  three batches. Firing every batch at once would queue a whole paper's
 *  `getPage` calls behind pdf.js's single worker. */
export const ORDERED_BATCH_LANES = 2

/** The number of workers a plan of `total` batches gets, for tests and for
 *  callers that want to see the bound rather than have it hidden. */
export function orderedBatchWorkers(total: number, lanes: number = ORDERED_BATCH_LANES): number {
  return workerCount(total, lanes)
}

/**
 * Read batches ahead and hand their answers to `consume` in plan order.
 * Returns true when `consume` stopped the walk, false when it ran out of
 * batches, lost the alive flag, or a worker stopped before claiming a slot.
 * A rejected `read` answers with an empty slot, matching the per-page rule
 * in `readFindBatch` and `readRefListBatch`: one bad batch costs its own
 * hits, not the rest of the paper.
 */
export async function consumeOrderedBatches<T, R>(
  batches: readonly T[],
  keepGoing: () => boolean,
  read: (batch: T) => Promise<R[]>,
  consume: (batch: T, rows: R[]) => boolean | Promise<boolean>,
  lanes: number = ORDERED_BATCH_LANES
): Promise<boolean> {
  const slots: Array<R[] | undefined> = new Array(batches.length)
  const wake: Array<() => void> = new Array(batches.length)
  const ready = batches.map((_batch, i) => new Promise<void>((resolve) => { wake[i] = resolve }))
  let next = 0
  let stopped = false
  const worker = async (): Promise<void> => {
    for (;;) {
      if (stopped || !keepGoing()) return
      const i = next++
      if (i >= batches.length) return
      let rows: R[] = []
      try {
        rows = await read(batches[i]!)
      } catch {
        /* a batch that will not give up its text costs a hit, not the walk */
      }
      slots[i] = rows
      wake[i]!()
    }
  }
  const workers = Array.from({ length: orderedBatchWorkers(batches.length, lanes) }, () => worker())
  // Workers never reject, so this is both the "no more slots will be filled"
  // signal and the wait for the reads already in flight.
  const settled = Promise.all(workers).then(() => undefined)
  let hit = false
  try {
    for (let i = 0; i < batches.length; i++) {
      if (stopped || !keepGoing()) break
      await Promise.race([ready[i]!, settled])
      if (slots[i] === undefined || !keepGoing()) break
      if (await consume(batches[i]!, slots[i]!)) {
        hit = true
        stopped = true
        break
      }
    }
  } finally {
    // `consume` is injected and may throw (a malformed reference line, or a
    // publish callback). Leaving `stopped` false in that case let the workers
    // keep claiming and reading batches after the consumer had given up, and
    // `settled` -- the only promise that says every read in flight is done --
    // lost its only waiter. `settled` is derived from workers that never
    // reject, so awaiting it here cannot mask the original failure.
    stopped = true
    await settled
  }
  return hit
}
