import { app, ipcMain } from 'electron'
import { autoUpdater, type ProgressInfo, type UpdateInfo } from 'electron-updater'

// One definition, in shared/types, re-exported so callers that imported it
// from here keep working.  Two interfaces with the same name drift: the field
// added to one is silently absent from the other, and a status that carries
// the version being offered but not the version being run is exactly the kind
// of half-answer this module keeps having to explain.
import type { UpdateState } from '../../shared/types'
export type { UpdateState }

/**
 * Auto-update over GitHub Releases.
 *
 * electron-updater reads the manifest electron-builder writes next to the
 * installer -- `latest.yml` on Windows, `latest-mac.yml` on macOS and
 * `latest-linux.yml` on Linux -- and that the release workflow attaches to
 * the same release, so the app never has to scrape the release page itself.
 * Which file is expected is decided by the running platform, which is why
 * each packaging job has to upload its own one.
 *
 * `quitAndInstall` stays the single entry point: on Windows it drives the
 * NSIS installer with a relaunch flag (a silent NSIS run on its own gives no
 * guarantee the app comes back up), on macOS Squirrel.Mac relaunches from
 * the downloaded zip, and on Linux the AppImage updater swaps the image.
 *
 * Updates only make sense for an installed, packaged app.  In dev (or in the
 * unpacked dir) there is nothing to replace, so we say so instead of failing.
 */

let send: (s: UpdateState) => void = () => {}

/**
 * electron-updater only records the update internally when one is actually
 * available, and `downloadUpdate()` throws "Please check update first" if that
 * never happened.  Tracking the outcome here keeps the guard in the main
 * process instead of trusting the renderer to call things in the right order.
 */
let updateAvailable = false
/** quitAndInstall with nothing downloaded exits the app without reinstalling,
 *  so the install channel must not answer ok until update-downloaded fired. */
let downloaded = false

type CheckResult =
  | { unsupported: true }
  | { version: string | null; available: boolean }
  | { error: string }

/**
 * Only one check may be in flight.
 *
 * electron-updater emits its three outcome events globally, with nothing in
 * them that says which `checkForUpdates()` call they belong to. Two checks
 * running together would read the same slot, so a quiet start-up check could
 * be reported as the loud button press (or vice versa), a quiet error could
 * push the UI to the error phase, and one run's not-available could clear
 * another run's updateAvailable. The single in-flight slot carries the
 * quiet flag the event handlers read plus the result a concurrent caller
 * adopts instead of starting a second, un-attributable check.
 */
let activeCheck: {
  token: symbol
  quiet: boolean
  result: Promise<CheckResult>
} | null = null
/**
 * The version on offer, kept because the progress events do not repeat it.
 * A download that says "42%" without saying what is at 42% leaves the reader
 * watching a bar for a version they were told about once, several screens
 * and one restart ago.
 */
let offered = ''

/**
 * The network part of a check. It never rejects: a failure is returned in the
 * same shape the renderer expects, and a concurrent caller awaiting
 * `activeCheck.result` therefore always gets an answer.
 */
async function runCheck(quiet: boolean, idle: () => void): Promise<CheckResult> {
  try {
    updateAvailable = false
    const r = await autoUpdater.checkForUpdates()
    const available = r?.isUpdateAvailable ?? false
    if (quiet && !available) idle()
    return { version: r?.updateInfo?.version ?? null, available }
  } catch (e) {
    if (quiet) idle()
    else send({ phase: 'error', message: String(e) })
    return { error: String(e) }
  }
}

function installHandlers() {
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false

  autoUpdater.on('checking-for-update', () => {
    downloaded = false
    send({ phase: 'checking' })
  })

  autoUpdater.on('update-available', (info: UpdateInfo) => {
    updateAvailable = true
    offered = info.version
    send({ phase: 'available', version: info.version, message: info.releaseNotes as string })
  })

  autoUpdater.on('update-not-available', () => {
    updateAvailable = false
    // "已是最新版本" is a fine answer to a press of the button and noise when
    // nobody asked
    if (activeCheck?.quiet) send({ phase: 'idle' })
    else send({ phase: 'not-available' })
  })

  autoUpdater.on('download-progress', (p: ProgressInfo) => {
    send({ phase: 'downloading', percent: Math.round(p.percent), version: offered || undefined })
  })

  autoUpdater.on('update-downloaded', (info: UpdateInfo) => {
    offered = info.version
    downloaded = true
    send({ phase: 'downloaded', version: info.version })
  })

  autoUpdater.on('error', (e: Error) => {
    if (activeCheck?.quiet) {
      send({ phase: 'idle' })
      return
    }
    send({ phase: 'error', message: e?.message ?? String(e) })
  })
}

export function initUpdater(emit: (s: UpdateState) => void) {
  // Every state carries the version that is running, so the panel can put the
  // two numbers next to each other without the renderer having to ask again.
  // "已是最新版本" on its own is unanswerable: newest compared to what?
  send = (s: UpdateState) => emit({ ...s, current: app.getVersion() })
  installHandlers()

  /**
   * `quiet` is the check the app makes on its own at startup rather than the
   * one the reader asked for.
   *
   * Nothing looked for an update unless the button was pressed, so a build sat
   * at whatever version it was installed at while the releases page filled up
   * behind it: four releases went out unread, and a reader met the old
   * behaviour and reported it as a bug.  A check nobody asked for also has no
   * business failing out loud — starting up offline should not leave
   * "更新失败" sitting in the toolbar all session.
   */
  ipcMain.handle('updater:check', async (_e, quiet?: boolean): Promise<CheckResult> => {
    const idle = () => send({ phase: 'idle' as const })
    // A check already in flight owns the global events. Adopt its answer
    // rather than starting a second, un-attributable checkForUpdates.
    const inFlight = activeCheck
    if (inFlight) return await inFlight.result
    if (!app.isPackaged) {
      if (quiet) {
        idle()
        return { unsupported: true }
      }
      // the version is in the message as well as in `current`, so the one
      // phase that has nothing to offer still answers "what am I running?"
      send({
        phase: 'unsupported',
        message: `当前 ${app.getVersion()}：开发模式不支持更新（需打包安装后的版本）`
      })
      return { unsupported: true }
    }
    const token = Symbol()
    const result = runCheck(!!quiet, idle)
    activeCheck = { token, quiet: !!quiet, result }
    try {
      return await result
    } finally {
      // Clear only if this check is still the active one; a stale finally
      // must never clear a newer run's slot.
      if (activeCheck?.token === token) activeCheck = null
    }
  })

  ipcMain.handle('updater:download', async () => {
    if (!updateAvailable) {
      // no update means there is nothing to download; saying so beats letting
      // electron-updater throw "Please check update first"
      send({ phase: 'not-available' })
      return { noUpdate: true }
    }
    try {
      await autoUpdater.downloadUpdate()
      return { ok: true }
    } catch (e) {
      send({ phase: 'error', message: String(e) })
      return { error: String(e) }
    }
  })

  /** quits and runs the installer, which relaunches the app when it is done */
  ipcMain.handle('updater:install', () => {
    if (!downloaded) return { ok: false }
    autoUpdater.quitAndInstall(false, true)
    return { ok: true }
  })
}
