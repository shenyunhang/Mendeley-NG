import { BATCH_LANES, BATCH_PROGRESS_STEPS } from './budgets'
import { progressEvery, shouldPublishProgress } from '../../shared/progressSteps'
import { IpcTimeoutError, raceWithTimeout, type TimeoutClock } from './ipcTimeout'
import { BATCH_ITEM_TIMEOUT_MS } from './timing'
import { parallelInOrder } from './parallelInOrder'

/**
 * Run one cloud call per item and say afterwards what actually happened.
 *
 * A batch that quietly does less than it was asked is worse than one that
 * fails outright: two hundred documents, three of which did not make it,
 * reads as two hundred documents, and the three are discovered later as
 * "this thing does not work".  There is no transaction across PATCHes, so
 * partial success is the ordinary case and not an accident.
 *
 * The calls go through a bounded, order-preserving pool. Awaiting them one
 * at a time made a hundred-item batch a hundred round trips end to end; a
 * bare Promise.all would fire the whole batch at once and race the cloud's
 * rate limit. The pool keeps `failedItems` in the order they were asked for,
 * which is what callers use to retry exactly the rows that did not make it.
 *
 * Progress is reported in at most twenty steps, because setting state once
 * per document re-renders the table once per document. Completions arrive in
 * whatever order the cloud answers, so the counter is completion-driven.
 *
 * Each worker also has a ceiling. The pool waits for every worker to settle,
 * so one cloud call whose `invoke` never answered kept the whole batch, its
 * progress bar, its result line and its undo registration pending forever.
 * A timed-out item takes the same `failedItems` path as a rejected one, so
 * the caller's existing "失败 N 条" message and retry list stay honest.
 *
 * Nothing here touches React or the DOM: the caller owns the progress state.
 * It used to live inside App.tsx, which made it look like part of the
 * component's state machine when it is really a rule about batches.
 */
export async function runBatch<T>(
  items: T[],
  name: (t: T) => string,
  run: (t: T) => Promise<void>,
  onProgress: (done: number, total: number) => void,
  /** Injected so the stall can be tested without waiting a minute. */
  clock?: TimeoutClock
): Promise<{ ok: number; failed: string[]; failedItems: T[] }> {
  if (!items.length) return { ok: 0, failed: [], failedItems: [] }
  const every = progressEvery(items.length, BATCH_PROGRESS_STEPS)
  let done = 0
  const results = await parallelInOrder<T, { item: T; failed: boolean }>(
    items,
    BATCH_LANES,
    async (item) => {
      let failed = false
      try {
        await raceWithTimeout(
          run(item),
          BATCH_ITEM_TIMEOUT_MS,
          () => new IpcTimeoutError(BATCH_ITEM_TIMEOUT_MS),
          clock
        )
      } catch {
        // one failure must not abandon the rest of the batch
        failed = true
      } finally {
        done += 1
        if (shouldPublishProgress(done, items.length, every)) onProgress(done, items.length)
      }
      return { item, failed }
    }
  )
  // Names are for the message shown to the reader. They are not identities:
  // two papers can share a title, so a caller that needs to know exactly
  // which rows succeeded must use the items themselves.
  const failedItems = results.filter((r) => r.failed).map((r) => r.item)
  return {
    ok: items.length - failedItems.length,
    failed: failedItems.map(name),
    failedItems
  }
}
