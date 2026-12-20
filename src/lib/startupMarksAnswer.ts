import { raceWithTimeout, unresponsiveIpcError, type TimeoutClock } from './ipcTimeout'
import { STARTUP_MARKS_ANSWER_MS } from './timing'

/**
 * The one clock on the quiet start-up marks invoke.
 *
 * `annotations:syncAtStart` is fire-and-forget from the reader's point of
 * view, so it is easy to leave unwrapped: the main process bounds the whole
 * pass with `STARTUP_MARKS_DEADLINE_MS`, and a rejection is deliberately
 * swallowed with a named `ignoreFailure`. But an Electron invoke has no clock
 * of its own. A lost channel left the renderer's `.then` pending forever, so
 * `summarizeAnnotationSkips` never saw the honest `skippedTotal` diagnostic
 * and the named console line never appeared -- the pass was neither done nor
 * failed, in a place where nothing on screen could say so.
 *
 * Thirty seconds of margin lets the main process's own deadline answer first
 * and name the cause. The ceiling uses `unresponsiveIpcError`, whose neutral
 * wording has no ASCII `timeout` marker: this is a local channel, so blaming
 * the connection would send the reader to fix the wrong thing. The timeout
 * cannot cancel the invoke; `Promise.race` keeps a handler on the late answer.
 *
 * Pure: no React, no Electron, no window. The clock is injected so both
 * branches can be tested without waiting three and a half minutes.
 */

export interface StartupMarksAnswer {
  docs: number
  pulled: number
  pushed: number
  skipped: string[]
  skippedTotal?: number
}

/** The bounded door to one start-up marks pass. `run` is resolved at call
 *  time so the renderer's one `syncAnnotationsAtStart()` call site stays put. */
export function startupMarksAnswer(
  run: () => Promise<StartupMarksAnswer>,
  ms: number = STARTUP_MARKS_ANSWER_MS,
  clock?: TimeoutClock
): Promise<StartupMarksAnswer> {
  return raceWithTimeout(run(), ms, () => unresponsiveIpcError(ms), clock)
}
