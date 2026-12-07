import { STARTUP_UPDATE_CHECK_DELAY_MS } from '../../src/lib/timing'

/** One schedule per app process, not per window. The next deadline is local
 * midnight rather than a 24-hour interval (including on DST transitions). */
export function startUpdateSchedule(check: () => void) {
  const firstDue = Date.now() + STARTUP_UPDATE_CHECK_DELAY_MS
  let lastDay: string | undefined
  let stopped = false
  let timer: ReturnType<typeof setTimeout>

  function tick() {
    if (stopped) return
    clearTimeout(timer)
    const now = new Date()
    if (lastDay === undefined && now.getTime() < firstDue) {
      timer = setTimeout(tick, firstDue - now.getTime())
      return
    }
    const midnight = new Date(now)
    midnight.setHours(24, 0, 0, 0)
    timer = setTimeout(tick, midnight.getTime() - now.getTime())
    // A delayed timer and a resume event may arrive together. Check only
    // today's release, not every date that went by during sleep.
    const day = now.toDateString()
    if (day !== lastDay) {
      lastDay = day
      check()
    }
  }

  tick()
  return {
    resume: tick,
    stop() { stopped = true; clearTimeout(timer) }
  }
}
