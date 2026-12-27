/**
 * One clock for a run that holds something other people need.
 *
 * `raceWithTimeout` bounds one IPC answer. A manual annotation sync and a
 * batch edit are not one answer: they are a pull, a hash, a pool of uploads,
 * or one cloud call per selected row, all sharing a queue or a modal. Giving
 * every step its own fresh ceiling leaves the *run* unbounded — two hundred
 * steps of thirty seconds each still hold the write queue for a hundred
 * minutes, and the reader sees a busy button the whole time.
 *
 * A deadline is created once per run. `check()` is called before and after
 * each step, so a run that used up its budget stops starting new work;
 * `race()` gives every individual await at most the *remaining* budget, so a
 * single stalled channel cannot outlive the run either. The outer caller
 * races the whole run against the same deadline, which is what finally
 * releases the busy flag and shows an actionable failure.
 *
 * The ASCII `timeout` marker is deliberate: `classifyActionFailure` matches
 * English causes, so an exhausted budget reaches "check the connection"
 * rather than the generic "try again later". The clock and timer are injected
 * so a run of hundreds of steps can be tested without waiting.
 */
import { raceWithTimeout, type TimeoutClock } from './ipcTimeout'

export class ActionDeadlineError extends Error {
  constructor(public readonly ms: number) {
    super(`cloud run did not finish in ${ms} ms (timeout)`)
    this.name = 'ActionDeadlineError'
  }
}

export interface ActionDeadlineOptions {
  now?: () => number
  clock?: TimeoutClock
}

export interface ActionDeadline {
  /** Throw once the budget is gone. Call before and after each await. */
  check: () => void
  /** Bound one step by the budget the whole run has left. */
  race: <T>(work: Promise<T>) => Promise<T>
  /** Milliseconds left, never negative. */
  remaining: () => number
  expired: () => boolean
}

export function createActionDeadline(
  ms: number,
  options: ActionDeadlineOptions = {}
): ActionDeadline {
  const now = options.now ?? Date.now
  const started = now()
  const budget = Number.isFinite(ms) && ms > 0 ? ms : Infinity
  const deadline = budget === Infinity ? Infinity : started + budget
  const fail = () => new ActionDeadlineError(budget)
  const remaining = () => Math.max(0, deadline - now())
  return {
    remaining,
    expired: () => remaining() <= 0,
    check() {
      // `Infinity` is the explicit opt-out for a caller that owns its clock.
      if (budget !== Infinity && remaining() <= 0) throw fail()
    },
    race<T>(work: Promise<T>): Promise<T> {
      // `Infinity` is the explicit opt-out for a caller that owns its clock.
      // `check()` already honours it; without the same gate here the real
      // clock's setTimeout(Infinity) is clamped to ~1ms and rejects the step
      // on the next turn of the event loop.
      if (budget === Infinity) return work
      const left = remaining()
      if (left <= 0) return Promise.reject(fail())
      return raceWithTimeout(work, left, fail, options.clock)
    }
  }
}
