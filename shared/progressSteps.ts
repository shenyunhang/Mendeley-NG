/**
 * One rule for how often a long batch tells the window it moved on, and one
 * for how often a long run has to re-arm the clock watching it.
 *
 * Six places used to write the same two lines by hand: a step derived from
 * the run's length, then a modulo that also had to let the last push through.
 * They had already drifted apart. The cloud batch, the PDF import and the
 * download pool truncated their step, the annotation sync rounded it up and
 * skipped the final push on purpose, the rename plan hardened broken input,
 * and the BibTeX import wrote a bare `20` where every other caller used the
 * shared constant. One of them published the *index of the item that just
 * finished* instead of a completion count, so a three-lane pool could make
 * 「导入中 8/20」 jump back to 「导入中 5/20」 and finish on a number that
 * was not the number of entries imported.
 *
 * A progress push is a render of the whole window (or of the whole reader),
 * so the point is not a smoother bar: it is a ceiling on renders that the
 * reader cannot act on. Both answers are pure, take completion counts rather
 * than indexes, and are safe for missing or non-finite input. No Electron,
 * no React, no clock.
 */

/** How many completions between pushes. Never zero, even for an empty run. */
export function progressEvery(total: number, steps: number): number {
  const n = Number.isFinite(total) ? Math.max(0, Math.floor(total)) : 0
  const s = Number.isFinite(steps) ? Math.max(1, Math.floor(steps)) : 1
  return Math.max(1, Math.floor(n / s))
}

/** The same ceiling for a run that publishes only intermediate lines and
 *  keeps its result line separate. Rounding up holds it to at most `steps`
 *  pushes, which `progressEvery` cannot promise when the last push is
 *  excluded (eleven highlights over ten steps would otherwise push twice). */
export function progressEveryCeil(total: number, steps: number): number {
  const n = Number.isFinite(total) ? Math.max(0, Math.floor(total)) : 0
  const s = Number.isFinite(steps) ? Math.max(1, Math.floor(steps)) : 1
  return Math.max(1, Math.ceil(n / s))
}

/** The last push always lands, so the bar cannot retire on a stale count.
 *  Nothing is published before the first result. */
export function shouldPublishProgress(done: number, total: number, every: number): boolean {
  const n = Number.isFinite(total) ? Math.max(0, Math.floor(total)) : 0
  const step = Number.isFinite(every) ? Math.max(1, Math.floor(every)) : 1
  return done >= n || (done > 0 && done % step === 0)
}

/** Intermediate-only variant: the result line owns the final answer. */
export function shouldPublishIntermediateProgress(
  done: number,
  total: number,
  every: number
): boolean {
  const n = Number.isFinite(total) ? Math.max(0, Math.floor(total)) : 0
  const step = Number.isFinite(every) ? Math.max(1, Math.floor(every)) : 1
  return done > 0 && done < n && done % step === 0
}

/**
 * One rule for the *time* side of a long run, alongside the count side above.
 *
 * `createProgressWatch` gives a minutes-long job a stall deadline and re-arms
 * it on every progress beat. The main process throttles beats to 200 ms, so a
 * five-minute index build cleared and re-set that timer about 1,500 times for
 * a deadline that never moved by more than 200 ms. A timer is a libuv handle
 * plus a main-thread turn, and none of those 1,500 re-arms can tell the reader
 * anything new.
 *
 * A beat only has to re-arm when the deadline is close enough that ignoring
 * it would be unfair: after half the stall budget has elapsed. If it is
 * skipped, the old deadline still leaves at least `stallMs / 2` after this
 * beat, which is tens of whole-paper timeouts, so a healthy run cannot be
 * mistaken for a stalled one. `now < lastArm` is the clock-rewind branch the
 * index rules use too: NTP corrections and sleep/wake must re-arm at once
 * rather than wait out a half-budget measured on the old clock.
 *
 * Pure: no clock, no timer, no Electron.
 */
export const HEARTBEAT_REARM_DIVISOR = 2

export function heartbeatRearmDue(now: number, lastArm: number, stallMs: number): boolean {
  if (!Number.isFinite(now) || !Number.isFinite(lastArm)) return true
  // A backwards clock is not "no time has passed": re-arm on the new clock.
  if (now < lastArm) return true
  const budget = Number.isFinite(stallMs) && stallMs > 0 ? stallMs : 1
  return now - lastArm >= Math.max(1, budget / HEARTBEAT_REARM_DIVISOR)
}
