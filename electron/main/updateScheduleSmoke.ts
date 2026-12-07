/**
 * `--smoke-update-schedule`: offline acceptance for the packaged app's
 * update schedule, reached before a real window or a real library is opened.
 *
 * It installs the same `installUpdateSchedule` wiring production uses, waits
 * for the 4-second startup check, advances an injected clock across local
 * midnight and emits `powerMonitor`'s resume event, then invokes the
 * `will-quit` handler to check that the resume listener and timers are gone.
 * Nothing here calls the updater's network entry point, and the launcher
 * gives the app a throwaway user-data-dir.
 */
import { app, BrowserWindow, powerMonitor } from 'electron'
import fs from 'node:fs'
import { STARTUP_UPDATE_CHECK_DELAY_MS } from '../../src/lib/timing'
import { installUpdateSchedule } from './updateScheduleHost'

interface Result {
  ok: boolean
  startupDelayMs: number
  startupTriggered: boolean
  resumeTriggered: boolean
  cleanupOnWillQuit: boolean
}

function outPath(): string | undefined {
  const i = process.argv.indexOf('--smoke-update-out')
  return i >= 0 ? process.argv[i + 1] : undefined
}

function writeResult(out: string | undefined, result: Result) {
  if (!out) return
  try {
    fs.writeFileSync(out, JSON.stringify(result))
  } catch (e) {
    console.error('[update-smoke] could not write result', String(e))
  }
}

export async function runUpdateScheduleSmoke(): Promise<void> {
  const out = outPath()
  const result: Result = {
    ok: false,
    startupDelayMs: STARTUP_UPDATE_CHECK_DELAY_MS,
    startupTriggered: false,
    resumeTriggered: false,
    cleanupOnWillQuit: false
  }
  if (!out) {
    console.error('[update-smoke] --smoke-update-out is required')
    app.exit(1)
    return
  }

  // A hidden window keeps the app alive while the 4-second timer runs; it
  // loads no page, no preload and no renderer bundle.
  const keepAlive = new BrowserWindow({ show: false, width: 1, height: 1 })
  let current = new Date()
  const startedAt = Date.now()
  const resumeBaseline = powerMonitor.listenerCount('resume')
  const existingQuitHandlers = new Set(app.listeners('will-quit'))
  let checks = 0

  installUpdateSchedule(() => {
    checks++
    if (!result.startupTriggered) {
      // Assert the real deadline, not just that some timer fired.
      result.startupTriggered =
        Date.now() - startedAt >= STARTUP_UPDATE_CHECK_DELAY_MS - 100
    } else {
      result.resumeTriggered = true
    }
  }, () => current)
  const quitHandler = app.listeners('will-quit').find((h) => !existingQuitHandlers.has(h))

  await new Promise<void>((resolve) => {
    const guard = setTimeout(() => {
      clearInterval(poll)
      resolve()
    }, STARTUP_UPDATE_CHECK_DELAY_MS + 8000)
    const poll = setInterval(() => {
      if (checks > 0) {
        clearTimeout(guard)
        clearInterval(poll)
        resolve()
      }
    }, 50)
  })

  // Cross local midnight without changing the machine's date, then let the
  // real `powerMonitor` listener drive `schedule.resume`.
  current = new Date(current.getTime() + 26 * 60 * 60 * 1000)
  const resumeListeners = powerMonitor.listenerCount('resume')
  powerMonitor.emit('resume')
  const hadCleanup = !!quitHandler
  if (quitHandler) quitHandler({ preventDefault() {} } as never)

  // A stopped schedule must not answer a day that arrives after quit.  Move
  // the injected clock past another midnight, emit the resume event whose
  // listener should be gone, and give any timer left running a chance to
  // fire.  The clock drives the day test; the sleeps are real timers, so a
  // startupTimer or tickTimer that survived `stop` would call back here.
  const checksAtQuit = checks
  current = new Date(current.getTime() + 26 * 60 * 60 * 1000)
  powerMonitor.emit('resume')
  await new Promise((r) => setTimeout(r, 200))
  result.cleanupOnWillQuit =
    hadCleanup &&
    checks === checksAtQuit &&
    resumeListeners === resumeBaseline + 1 &&
    powerMonitor.listenerCount('resume') === resumeBaseline

  result.ok = result.startupTriggered && result.resumeTriggered && result.cleanupOnWillQuit
  writeResult(out, result)
  console.log('[update-smoke] ' + JSON.stringify(result))
  keepAlive.destroy()
  app.exit(result.ok ? 0 : 1)
}
