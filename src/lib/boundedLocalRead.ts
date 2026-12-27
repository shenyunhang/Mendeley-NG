import { FAILURE, ignoreFailure } from '../../shared/failures'
import { raceWithTimeout, unresponsiveIpcError, type TimeoutClock } from './ipcTimeout'
import { IMPORT_READ_BYTES_TIMEOUT_MS, IPC_STATUS_TIMEOUT_MS } from './timing'

/**
 * Three local waits that used to be the last ones without a clock.
 *
 * `raceWithTimeout` already gives every pressed action, every dialog and
 * every cloud call a named ceiling. What was left over were the small local
 * promises around them: a one-shot status read at startup, the bytes of a
 * dropped PDF before its upload, and the cancel sent after the renderer has
 * already given up on a long run. None of them is a network request, so all
 * three use `unresponsiveIpcError` -- telling the reader to check the
 * connection for a clipboard write or a file read points at the wrong thing.
 *
 * A timeout cannot cancel the underlying work. `Promise.race` keeps a handler
 * on the late answer, so it can never become an unhandled rejection; the
 * caller's generation or `dead` gate still decides whether it may land.
 *
 * Pure: no React, no Electron, no window. The clock is injected so both
 * branches are testable without waiting.
 */

/**
 * A one-shot local read at startup answers with a value or with a fallback.
 *
 * `app:version`, the system appearance and the maximized flag are synchronous
 * handlers in the main process, but an Electron `invoke` has no clock of its
 * own. A lost channel used to leave the version blank, the light theme on a
 * dark system and the wrong window glyph for the whole session, with a
 * `.catch(() => undefined)` that did not even name the failure. The answer
 * can still be ignored by the caller; `onFailure` is where that choice is
 * named and counted.
 */
export function boundedLocalRead<T>(
  work: Promise<T>,
  fallback: T,
  onFailure?: (e: unknown) => void,
  clock?: TimeoutClock
): Promise<T> {
  return raceWithTimeout(
    work,
    IPC_STATUS_TIMEOUT_MS,
    () => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS),
    clock
  ).catch((e: unknown) => {
    // `onFailure` is injected: a reporter, a sink or a `String(error)` in
    // the caller can throw while naming the original timeout. Every one of
    // the eight callers is a bare `void`, so that second throw used to reach
    // the global unhandled-rejection banner as an unrelated "operation
    // failed". The fallback is still the honest answer either way.
    try { onFailure?.(e) } catch (tail) { ignoreFailure(FAILURE.settledAnswerTail, tail) }
    return fallback
  })
}

/**
 * The one unbounded await in the three-lane PDF import worker.
 *
 * `f.arrayBuffer()` on a network share or a file behind a credentials prompt
 * can stay pending forever. `runStoppableBatch` only asks `shouldStop` before
 * a worker takes its next index, so one stalled read kept one of the three
 * lanes, the 「正在导入 PDF」 row and the stop button alive for the session,
 * and `summarizeImportAnswers` never wrote the failure and retry list. The
 * existing worker `catch` turns this rejection into `{ name, error }`, which
 * is exactly what the retry path already understands.
 */
export function readImportBytes(
  readBytes: () => Promise<ArrayBuffer>,
  clock?: TimeoutClock
): Promise<ArrayBuffer> {
  return raceWithTimeout(
    readBytes(),
    IMPORT_READ_BYTES_TIMEOUT_MS,
    () => unresponsiveIpcError(IMPORT_READ_BYTES_TIMEOUT_MS),
    clock
  )
}

/**
 * A cancel sent after the renderer has already stopped following a run.
 *
 * It is deliberately fired only when the main process may still be walking
 * the library: a stalled references build, or a rename pass whose invoke
 * never answered. The renderer has already released its progress bar and busy
 * flags, so this channel has nobody waiting on it -- a lost one leaves the
 * long main-process pass running with no second chance to raise its stop flag
 * and no line anywhere saying why. `onFailure` is the caller's named door.
 */
export function runBoundCancel(
  work: () => Promise<unknown>,
  onFailure: (e: unknown) => void,
  clock?: TimeoutClock
): Promise<void> {
  return raceWithTimeout(
    work(),
    IPC_STATUS_TIMEOUT_MS,
    () => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS),
    clock
  ).then(() => undefined, (e: unknown) => {
    try { onFailure(e) } catch (tail) { ignoreFailure(FAILURE.settledAnswerTail, tail) }
  })
}
