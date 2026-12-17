import { IpcTimeoutError, raceWithTimeout, unresponsiveIpcError, type TimeoutClock } from './ipcTimeout'
import {
  UPDATE_CHECK_ANSWER_MS,
  UPDATE_DOWNLOAD_ANSWER_MS,
  UPDATE_INSTALL_ANSWER_MS
} from './timing'

/**
 * One named ceiling for each update invoke the reader can press.
 *
 * The updater in the main process races its own `checkForUpdates()` and
 * `downloadUpdate()` calls, and every handler answers with a verdict object
 * instead of rejecting. That protects the main-process state machine, but an
 * Electron `invoke` has no clock of its own: a lost channel or a busy main
 * thread leaves the renderer's promise pending forever. The settings sheet
 * wraps its press in `actionGuard.attempt`, whose `finally` is the only thing
 * that releases the gate, so a pending promise is not a rejection and there
 * was neither a failure line nor a way to press the button again.
 *
 * The check and the download are genuinely network-shaped, so a timeout gets
 * `IpcTimeoutError` with its ASCII marker and `friendlyError` tells the reader
 * to check the connection. Quitting to run an already downloaded installer is
 * a local channel; saying "check your connection" there sends the reader to
 * fix the wrong thing, so it gets the neutral local error instead. Each
 * ceiling is a little longer than the main process's own so the updater's
 * more specific line wins a real timeout.
 *
 * Nothing here imports `window`: the clock is injected and the Node-only
 * typecheck project can read the rule, which is also where the unit tests
 * compare the three branches with the same fake clock every other bounded
 * answer uses.
 */

/** A pressed check for a new version. */
export function updateCheckAnswer<T>(
  work: Promise<T>,
  clock?: TimeoutClock
): Promise<T> {
  return raceWithTimeout(
    work,
    UPDATE_CHECK_ANSWER_MS,
    () => new IpcTimeoutError(UPDATE_CHECK_ANSWER_MS),
    clock
  )
}

/** A pressed download of a version the updater already found. */
export function updateDownloadAnswer<T>(
  work: Promise<T>,
  clock?: TimeoutClock
): Promise<T> {
  return raceWithTimeout(
    work,
    UPDATE_DOWNLOAD_ANSWER_MS,
    () => new IpcTimeoutError(UPDATE_DOWNLOAD_ANSWER_MS),
    clock
  )
}

/** A pressed restart into the installer that is already on disk. */
export function updateInstallAnswer<T>(
  work: Promise<T>,
  clock?: TimeoutClock
): Promise<T> {
  return raceWithTimeout(
    work,
    UPDATE_INSTALL_ANSWER_MS,
    () => unresponsiveIpcError(UPDATE_INSTALL_ANSWER_MS),
    clock
  )
}
