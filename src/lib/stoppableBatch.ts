import { workerCount } from './workerCount'

/**
 * A bounded pool with a way out.
 *
 * `parallelInOrder` is the right answer when a batch has to finish: every item
 * is pulled by a worker until the list is empty. A confirmed BibTeX import is
 * different. Thousands of entries mean thousands of `createDoc` calls; on a
 * weak network that is minutes of writes to the cloud, and the reader who
 * changes their mind has no button that means anything. Closing the pane only
 * unmounts it while the pool keeps writing.
 *
 * The stop is cooperative and prefix-shaped: a worker asks `shouldStop` before
 * pulling its next index, so no new call starts after the press, the calls
 * already in flight are allowed to answer, and the indexes that were never
 * tried are reported back as a count. That shape is what lets the caller keep
 * the untouched entries selected as an exact retry, instead of guessing from
 * a sparse array with holes in it.
 *
 * A rejection ends the batch the same way a stop does, for the reason
 * `parallelInOrder` spells out: `Promise.all` rejects immediately while the
 * other workers are still pulling indices, so the caller could release its
 * busy gate and retry on top of calls nobody is waiting for. Workers in
 * flight cannot be cancelled from here, so the batch settles them first.
 *
 * Nothing here imports React, Electron, a clock or a network client.
 */
export interface StoppableAnswer<R> {
  /** Answers for the contiguous prefix that was actually started, in order. */
  answers: R[]
  /** How many items were handed to `work`; the rest were never tried. */
  attempted: number
  /** Whether the stop was raised before the pool ran out of work. */
  stopped: boolean
}

export async function runStoppableBatch<T, R>(
  items: readonly T[],
  concurrency: number,
  work: (item: T, index: number) => Promise<R>,
  shouldStop: () => boolean
): Promise<StoppableAnswer<R>> {
  const out = new Array<R>(items.length)
  if (!items.length) return { answers: out, attempted: 0, stopped: false }
  const limit = workerCount(items.length, concurrency)
  let next = 0
  let stopped = false
  let failed = false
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
        failed = true
        throw error
      }
    }
  }
  const workers = Array.from({ length: limit }, () => worker())
  try {
    await Promise.all(workers)
  } catch (error) {
    // `Promise.all` already attached a handler to every worker, so this is
    // only the wait for the calls that were in flight when the first failed.
    await Promise.allSettled(workers)
    throw error
  }
  // `next` is one past the last pull; a worker that found the list empty may
  // have pushed it beyond the length. Only whole answers are handed back.
  const attempted = Math.min(next, items.length)
  return {
    answers: out.slice(0, attempted),
    attempted,
    stopped: stopped || shouldStop()
  }
}
