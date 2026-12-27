import type { AppConfig } from '../../shared/types'
import { FAILURE, ignoreFailure } from '../../shared/failures'
import { failureDetail } from './actionFailure'
import { configAnswer } from './configAnswer'
import type { TimeoutClock } from './ipcTimeout'

/**
 * One door for every preference write.
 *
 * `setConfig` used to be called in twenty-odd places with no rejection
 * branch.  The in-memory state had already been updated by the time a failed
 * write came back, so the UI showed a setting that would be gone on the next
 * start with no explanation at all.  The callers still decide *which* keys a
 * change touches -- that part of the design is deliberate -- but the failure
 * is now reported once, from here.
 *
 * The reporter is registered by the app rather than imported from it, so this
 * module stays a plain utility that any hook can call without pulling the
 * component tree into it. It receives the *error*, not a finished sentence:
 * the app owns the language, and a message assembled here would stay Chinese
 * after the reader switched the interface to English. The technical text goes
 * to the console here, once, instead of into the visible line.
 *
 * The write also owns the ceiling, shared as `configAnswer`: every other
 * `window.api.*` door in the renderer has one, but `config:set` did not, even
 * though one of its callers sits inside the global action guard. A lost
 * channel used to hold that guard for the whole session with no failure line,
 * because a pending promise is not a rejection. The timeout takes the same
 * `.catch` below, so the reporter fires and the guard's `finally` is reached.
 *
 * The report itself is a callback from another module, so the returned
 * promise owns its failure too: a fire-and-forget caller has no `.catch`
 * of its own to lean on.
 */
type Reporter = (error: unknown) => void

let reporter: Reporter | null = null

export function setConfigWriteReporter(fn: Reporter | null): void {
  reporter = fn
}

/** Persist a partial config. Returns the config that landed, or null when
 *  the write failed; callers that only fire and forget may ignore both. */
export function writeConfig(
  patch: Partial<AppConfig>,
  clock?: TimeoutClock
): Promise<AppConfig | null> {
  return configAnswer(window.api.setConfig(patch), clock)
    .catch((e: unknown) => {
      console.warn('[mendeley-ng] config write:', failureDetail(e))
      reporter?.(e)
      return null
    })
    // The reporter is injected by the app: it turns this failure into the
    // visible banner. If reporting itself throws, the derived promise above
    // has no owner and every `void writeConfig(...)` caller becomes an
    // unhandled rejection. Keep the same null answer for those callers and
    // name the second door so the choice stays countable.
    .catch((e: unknown) => {
      ignoreFailure(FAILURE.configWriteTail, e)
      return null
    })
}
