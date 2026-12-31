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
 * The ring holds at most `lanes` batches (default `ORDERED_BATCH_LANES`), including answers
 * waiting for an earlier read or for the consumer. Only consuming the oldest
 * answer frees its slot. A fast lane cannot run ahead through an entire PDF
 * while the first page stalls. `keepGoing` is asked before starting a read
 * and again before an answer is consumed, so an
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
  const width = orderedBatchWorkers(batches.length, lanes)
  const pending: Promise<R[]>[] = []
  const readSlot = async (batch: T): Promise<R[]> => {
    try {
      return await read(batch)
    } catch {
      // One unreadable batch costs only its own hits.
      return []
    }
  }
  try {
    for (let i = 0; i < Math.min(width, batches.length); i++) {
      if (!keepGoing()) return false
      pending.push(readSlot(batches[i]!))
    }
    for (let i = 0; i < batches.length; i++) {
      const slot = i % width
      const rows = await pending[slot]!
      if (!keepGoing()) return false
      if (await consume(batches[i]!, rows)) return true
      const next = i + width
      if (next < batches.length) {
        if (!keepGoing()) return false
        pending[slot] = readSlot(batches[next]!)
      }
    }
    return false
  } finally {
    // Even if consume throws, drain only the bounded reads already started.
    await Promise.all(pending)
  }
}
