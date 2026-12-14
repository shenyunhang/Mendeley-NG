import { workerCount } from './workerCount'

/**
 * A bounded pool that keeps the answer in the order it was asked for.
 *
 * `annotations:push` used to await one `createAnnotation` per highlight in a
 * loop: twenty highlights on one page were twenty round trips end to end, and
 * the reader waited for all of them before the next thing could happen. A bare
 * `Promise.all` would be just as wrong — it fires the whole batch at once and
 * hands results back in completion order, so a rate limit and a scrambled
 * id-to-highlight mapping both arrive together.
 *
 * The pool has as many workers as there is room for, each pulling the next
 * index and writing into a pre-sized output slot. Order is preserved, one
 * rejection ends the batch, and no more than `concurrency` calls are in
 * flight. Nothing here imports Electron, a clock or a network client.
 *
 * A rejection also stops *new* work. The first version let the other workers
 * keep claiming indices after `Promise.all` had already rejected: the caller
 * saw a failure and could retry while up to `concurrency - 1` cloud POSTs
 * were still landing, producing duplicate annotations that nobody was
 * waiting for. Workers already inside a call cannot be cancelled from here,
 * so the batch waits for those to settle before rejecting; a retry then
 * starts from a quiet channel rather than on top of the old one.
 */
export async function parallelInOrder<T, R>(
  items: readonly T[],
  concurrency: number,
  work: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const out = new Array<R>(items.length)
  if (!items.length) return out
  const limit = workerCount(items.length, concurrency)
  let next = 0
  let failed = false
  const worker = async (): Promise<void> => {
    for (;;) {
      if (failed) return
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
    // `Promise.all` has already attached a handler to every worker, so these
    // are not unhandled rejections; this is only the wait for the calls that
    // were in flight when the first one failed.
    await Promise.allSettled(workers)
    throw error
  }
  return out
}
