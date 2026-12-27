/**
 * One cloud pull at a time.
 *
 * Two pulls used to read the same watermark, merge into their own private
 * snapshot and then each write the whole cache. Whichever finished last won,
 * so a paper the other request had just brought down disappeared again while
 * `syncedAt` moved past it — the next incremental pull could not bring it
 * back. A queue is enough: every caller still gets its own answer, but the
 * later pull starts from the earlier one's result.
 *
 * The runner is injected so the interleaving can be fixed by resolving
 * promises by hand instead of by racing real network calls.
 *
 * Serialising the pulls did not bound how many can *wait*. The renderer's
 * manual-sync timeout cannot cancel an invoke (see `ipcTimeout.ts`), so
 * repeated presses on a weak network left a long chain of `tail.then`
 * closures, each holding a whole pull's state, with nothing but the eventual
 * drain to retire them. The same ceiling the lane pools use refuses the
 * overflow as a rejected promise; the caller already turns a rejection into
 * a visible, retryable answer, and one pull at a time still owns the cache.
 */
import { DEFAULT_WORK_QUEUE_LIMIT, queueAtCeiling, queueOverflowError } from './workQueueCeiling'

export function createSyncQueue<T>(
  run: (full: boolean) => Promise<T>
): (full: boolean) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve()
  let waiting = 0
  return (full: boolean) => {
    if (queueAtCeiling(waiting, DEFAULT_WORK_QUEUE_LIMIT)) {
      return Promise.reject(queueOverflowError('sync'))
    }
    waiting++
    const next = tail.then(() => run(full))
    // A failed pull must not poison the queue: without this catch every later
    // pull would reject before even starting.
    tail = next.catch(() => undefined)
    // The handle a caller sees settles with the pull's own answer; only the
    // waiting count is retired here, with no second rejection chain left
    // behind for the catch above to swallow.
    void next.then(() => { waiting-- }, () => { waiting-- })
    return next
  }
}
