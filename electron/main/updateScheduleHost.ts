import { app, powerMonitor } from 'electron'
import { startUpdateSchedule } from './updateSchedule'

/**
 * The one place the schedule is attached to the app.  Keeping the `resume`
 * listener and its `will-quit` cleanup together is what makes the two
 * impossible to drift: a listener left behind after quit would keep calling
 * into a stopped schedule on the next launch's power events.
 *
 * `clock` is only for the packaged acceptance run; production leaves it out.
 */
export function installUpdateSchedule(check: () => void, clock?: () => Date) {
  const schedule = startUpdateSchedule(check, clock)
  powerMonitor.on('resume', schedule.resume)
  app.once('will-quit', () => {
    schedule.stop()
    powerMonitor.off('resume', schedule.resume)
  })
  return schedule
}
