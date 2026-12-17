import { raceWithTimeout, unresponsiveIpcError, type TimeoutClock } from './ipcTimeout'
import { USER_DIALOG_TIMEOUT_MS } from './timing'

/**
 * One ceiling for every native dialog a reader is *inside*.
 *
 * `dialog.showOpenDialog` / `dialog.showSaveDialog` have no clock of their own
 * and the preload is a bare `invoke`. Choosing a PDF directory holds the
 * shared action gate; choosing an authorization file holds the reader's
 * 导入中… button; asking where to save an export or where to put the whole
 * library holds `saving` / `leaveBusy`; the import dialog can be pressed
 * again and again. A picker pointed at a network share, a credentials prompt
 * that never resolves, or a lost channel left those flags set for the rest
 * of the session with no failure line and no retry, because the busy gates
 * only lower their flags in their `finally`.
 *
 * The ceiling is deliberately far longer than a status read: a human
 * browsing folders is not a stalled request, and calling that a failure
 * after eight seconds would be worse than the hang. It is equally
 * deliberately a *local*, neutral error: there is no network request here,
 * so `classifyActionFailure` must not send the reader to check a connection
 * that is fine. `raceWithTimeout` cannot cancel the invoke, but its losing
 * branch keeps a handler attached, so a late answer cannot become an
 * unhandled rejection or write state behind the action guard's back.
 *
 * The clock is injected so the deadline, the neutral error and the timer
 * cleanup can be checked without waiting ten minutes.
 */
export function userDialogAnswer<T>(
  work: Promise<T>,
  clock?: TimeoutClock
): Promise<T> {
  return raceWithTimeout(
    work,
    USER_DIALOG_TIMEOUT_MS,
    () => unresponsiveIpcError(USER_DIALOG_TIMEOUT_MS),
    clock
  )
}
