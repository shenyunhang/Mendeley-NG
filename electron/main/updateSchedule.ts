import { STARTUP_UPDATE_CHECK_DELAY_MS } from '../../src/lib/timing'
import { FAILURE, ignoreFailure } from '../../shared/failures'

/**
 * The longest a single timer is allowed to sleep before the local day is
 * looked at again.  Midnight is a wall-clock deadline: a machine whose clock
 * is corrected by hours, or that wakes from a long suspend, must not leave
 * one `setTimeout` sitting on a delay computed from the old clock.  Waking
 * at least this often and recomputing both the day and the next deadline
 * makes the schedule follow the clock that is actually set.
 */
const MAX_TICK_MS = 60 * 60 * 1000

/**
 * One schedule per app process, not per window.  The next deadline is local
 * midnight rather than a 24-hour interval (including on DST transitions).
 *
 * Only wall-clock *readings* come from `clock`; every sleep is a bounded,
 * relative `setTimeout`.  The 4-second startup delay in particular is a
 * relative timer of its own, so a clock adjustment during those first seconds
 * cannot move it.  `clock` is injectable so the packaged acceptance run can
 * exercise a day change without changing the machine's date.
 */
export function startUpdateSchedule(check: () => void, clock: () => Date = () => new Date()) {
  let lastDay: string | undefined
  let stopped = false
  let startupDone = false
  let tickTimer: ReturnType<typeof setTimeout>
  const startupTimer = setTimeout(start, STARTUP_UPDATE_CHECK_DELAY_MS)
  // `stop()` on will-quit is the real cleanup, but demo/smoke/startup-failure
  // exits use `app.exit()` and never dispatch that event. Neither sleep is a
  // reason to keep the process alive on its own, so both follow the same
  // unref rule as the other main-process timers.
  startupTimer.unref?.()

  function start() {
    if (stopped) return
    startupDone = true
    tick()
  }

  /** The next timer is already installed when the check runs. An exception
   *  here (or a rejected async check, as `installUpdateSchedule` hands one
   *  in) used to escape the timer callback unhandled while the schedule kept
   *  ticking; one bad check must not become a crash or drop the next day. */
  function checkOnce() {
    try {
      // The declared shape is `() => void`, but the installed callback is
      // `() => checkForUpdate(true)` in production and a `vi.fn()`
      // or an array push in tests. Inspect whatever actually came back rather
      // than widening the contract to a promise type the callers do not have.
      const answer = check() as unknown
      if (answer && typeof (answer as Promise<void>).then === 'function') {
        void (answer as Promise<void>).catch((e: unknown) =>
          ignoreFailure(FAILURE.updateCheckOptional, e)
        )
      }
    } catch (e) {
      ignoreFailure(FAILURE.updateCheckOptional, e)
    }
  }

  function tick() {
    if (stopped) return
    clearTimeout(tickTimer)
    const now = clock()
    const midnight = new Date(now)
    midnight.setHours(24, 0, 0, 0)
    const untilMidnight = midnight.getTime() - now.getTime()
    // An absurd or negative deadline means the clock moved under us; keep
    // waking at a bounded rate and recompute rather than sleeping for days.
    const delay = Number.isFinite(untilMidnight) && untilMidnight > 0
      ? Math.min(untilMidnight, MAX_TICK_MS)
      : MAX_TICK_MS
    tickTimer = setTimeout(tick, delay)
    tickTimer.unref?.()
    // A delayed timer and a resume event may arrive together. Check only
    // today's release, not every date that went by during sleep.
    const day = now.toDateString()
    if (day !== lastDay) {
      lastDay = day
      checkOnce()
    }
  }

  return {
    /** Waking from suspend must not bypass the startup delay, and a stopped
     *  schedule must stay stopped. */
    resume() {
      if (stopped || !startupDone) return
      tick()
    },
    stop() {
      stopped = true
      clearTimeout(startupTimer)
      clearTimeout(tickTimer)
    }
  }
}
