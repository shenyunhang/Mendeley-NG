/**
 * One clock for the whole quiet start-up annotation pass.
 *
 * Every individual cloud call already has an `AbortSignal.timeout`, and the
 * three-lane pool bounds concurrency. Neither bounds the *chain*: on a bad
 * link each paper can use its own 30 s and succeed, so two thousand papers
 * with local marks keep a background cascade of requests and full-table
 * writes running for hours after launch, with no way to stop it. A ceiling
 * on the whole pass is the same decision `collectPaged` makes for a paged
 * catalogue walk: a healthy link finishes far below it, and a stalled one
 * cannot quietly own the session.
 *
 * The pass is best-effort, so running out of budget is not a failure the
 * reader has to see. It is reported through the existing `skippedTotal`
 * diagnostic: papers never claimed are counted honestly, one named line
 * in the bounded sample explains why, and the answer shape stays the same.
 */

import { PAGED_COLLECT_TIMEOUT_MS } from './paged'

/** Matches the ceiling of a full manual pull and of one paged cloud walk. */
export const STARTUP_MARKS_DEADLINE_MS = PAGED_COLLECT_TIMEOUT_MS

/** A subject with no colon is its own subject in `summarizeAnnotationSkips`. */
export const STARTUP_MARKS_DEADLINE_SUBJECT = 'startup marks deadline'

/** The pass cannot do anything useful when its own table is unreadable. */
export const STARTUP_MARKS_TABLE_SUBJECT = 'annotations table unreadable'

export interface StartupMarksOptions {
  /** `Infinity` or `0` opts out; the default is STARTUP_MARKS_DEADLINE_MS. */
  timeoutMs?: number
  now?: () => number
}

export interface StartupMarksBudget {
  /** The next index to work on, or `null` when the pass must stop. */
  claim: () => number | null
  claimed: () => number
  expired: () => boolean
  remainingMs: () => number
  /** Give up on the papers not started yet, for a reason other than the
   *  clock. In-flight papers still finish their own request; the caller
   *  counts the rest through `claimed()` as an honest skip. */
  stop: () => void
  stopped: () => boolean
}

export function createStartupMarksBudget(
  total: number,
  options: StartupMarksOptions = {}
): StartupMarksBudget {
  const { timeoutMs = STARTUP_MARKS_DEADLINE_MS, now = Date.now } = options
  const budget = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : Infinity
  const deadline = budget === Infinity ? Infinity : now() + budget
  let next = 0
  let halted = false
  const check = () => budget === Infinity ? false : now() >= deadline
  return {
    claim: () => {
      if (halted || next >= total || check()) return null
      return next++
    },
    claimed: () => next,
    expired: () => check(),
    remainingMs: () => budget === Infinity ? Infinity : Math.max(0, deadline - now()),
    stop: () => { halted = true },
    stopped: () => halted
  }
}
