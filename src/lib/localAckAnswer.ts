import { raceWithTimeout, unresponsiveIpcError, type TimeoutClock } from './ipcTimeout'
import { IPC_STATUS_TIMEOUT_MS } from './timing'
import {
  runAcknowledgedAction,
  type AcknowledgedResult,
  type ReportOpenFailure
} from './openAction'
import type { Translator } from './i18n'

/**
 * One short ceiling for the local commands that answer with a verdict.
 *
 * `openExternal`, `copyText` and `installUpdate` are handled in the main
 * process, which catches its own failures and answers `{ ok: false }` or
 * `false` instead of rejecting. `runAcknowledgedAction` turns both failure
 * shapes into one actionable line, but it cannot help a channel that never
 * answers at all: an Electron `invoke` has no clock. A hung file-dialog
 * thread or a lost channel left the press without a line, without a retry
 * and — where a caller holds a `copyingRef` — with its busy gate closed for
 * the rest of the session.
 *
 * These channels are local, so the ceiling uses the neutral
 * `unresponsiveIpcError` rather than the network-shaped `IpcTimeoutError`:
 * telling the reader to check the connection for a clipboard write points at
 * the wrong thing. The timeout cannot cancel the invoke; `Promise.race`
 * keeps a handler on the late answer so it cannot become an unhandled
 * rejection. The clock is injected so both branches are testable.
 *
 * Pure: no React, no Electron, no window.
 */

/** A named ceiling for one local verdict-carrying channel. */
export function localAckAnswer<T>(
  work: Promise<T>,
  clock?: TimeoutClock
): Promise<T> {
  return raceWithTimeout(
    work,
    IPC_STATUS_TIMEOUT_MS,
    () => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS),
    clock
  )
}

/** The same failure line as `runAcknowledgedAction` plus the ceiling above.
 *  Resolves to whether the command worked, so a caller can still show a
 *  short success receipt such as 「已复制」. */
export function runBoundAcknowledgedAction(
  work: () => Promise<AcknowledgedResult | boolean>,
  what: string,
  t: Translator,
  report?: ReportOpenFailure,
  log: (name: string, detail: string) => void = console.error
): Promise<boolean> {
  return runAcknowledgedAction(
    () => localAckAnswer(work()),
    what,
    t,
    report,
    log
  )
}
