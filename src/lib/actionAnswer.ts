import { IpcTimeoutError, raceWithTimeout, unresponsiveIpcError, type TimeoutClock } from './ipcTimeout'

/**
 * One named ceiling for the two kinds of answer an action waits for.
 *
 * A cloud call that never answers should tell the reader to check the
 * connection, so it gets `IpcTimeoutError` with its ASCII `timeout`
 * marker, which `classifyActionFailure` maps to the network line. A read of
 * the local `library.json` has nothing to do with the network; the same
 * failure would send the reader to fix the wrong thing, so it gets the
 * neutral `unresponsiveIpcError` instead. Both keep the shape of
 * `raceWithTimeout` — the invoke cannot be cancelled, so a late answer is
 * still handled by `Promise.race` and the call site keeps its own guard.
 *
 * These two wrappers exist because the ceiling is otherwise chosen at each
 * call site: three destructive or rollback actions and one whole-library
 * cache read owned a global action guard while waiting on an invoke with no
 * deadline of their own. Naming the two answers makes the choice testable
 * and stops a local read from borrowing the network error.
 *
 * The clock is injected so both branches can be tested without waiting.
 */

/** A cloud action: purge one trashed paper, or restore one back. */
export function cloudActionAnswer<T>(
  work: Promise<T>,
  ms: number,
  clock?: TimeoutClock
): Promise<T> {
  return raceWithTimeout(work, ms, () => new IpcTimeoutError(ms), clock)
}

/** A local cache read that an action guard is waiting on. */
export function localCacheAnswer<T>(
  work: Promise<T>,
  ms: number,
  clock?: TimeoutClock
): Promise<T> {
  return raceWithTimeout(work, ms, () => unresponsiveIpcError(ms), clock)
}
