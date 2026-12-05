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
 * The reader is asked exactly one question: whether to restart now.  A new
 * version is found and its installer is brought down without a press, here in
 * the main process, so neither the menu nor the settings sheet has to be
 * visited.  `autoDownload` stays off because starting the download from
 * `update-available` is what lets a check the app made on its own stay quiet:
 * electron-updater's own automatic download runs inside `checkForUpdates()`,
 * where this module cannot tell who asked for the check.
 *
 * An installer cannot swap a running executable in place, so there is no
 * honest "install while reading".  What is silent is the download and the
 * staging of the installer; the files are replaced only once the app closes.
 * `autoInstallOnAppQuit` is on, so "稍后" installs at the next quit, while
 * "立刻重启" goes through `quitAndInstall(false, true)`, which relaunches the
 * app.  Whether a quit-time install relaunches is up to the platform: the
 * Windows and Linux installers do not, Squirrel.Mac follows
 * `autoRunAppAfterInstall`.  `quitAndInstall` stays the single entry point: on
 * Windows it drives the NSIS installer with a relaunch flag (a silent NSIS
 * run on its own gives no guarantee the app comes back up), on macOS
 * Squirrel.Mac relaunches from the downloaded zip, and on Linux the AppImage
 * updater swaps the image.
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
 * A whole check-and-download cycle is quiet when the app started it on its
 * own.  A quiet cycle says nothing about looking, finding or downloading --
 * not even in the status row -- until there is a decision to make, which is
 * the foreground "restart now?" prompt on `update-downloaded`.  One flag for
 * the cycle rather than one per event: `activeCheck` is cleared as soon as
 * `checkForUpdates()` resolves, while the download it found carries on, and
 * an error from that later stage still belongs to the quiet check.
 */
let quietCycle = true

/** One transfer per update.  A second `update-available`, or a press of the
 *  retry channel while a transfer is running, adopts the same run. */
let downloadInFlight = false

/**
 * The version on offer, kept because the progress events do not repeat it.
 * A download that says "42%" without saying what is at 42% leaves the reader
 * watching a bar for a version they were told about once, several screens
 * and one restart ago.
 */
let offered = ''

/** The single answer to a failure, whether electron-updater reports it
 *  through its `error` event or through a rejected download promise. */
function reportUpdateError(e: unknown): void {
  if (quietCycle) {
    // A check or a download nobody asked for must not leave "更新失败" on
    // screen for the rest of the session: starting up offline is not a bug
    // report.  The next check, or a press of the button, will say so.
    send({ phase: 'idle' })
    return
  }
  send({ phase: 'error', message: e instanceof Error ? e.message : String(e) })
}

/**
 * Bring the installer down without asking.  Called from `update-available`,
 * after electron-updater has recorded `updateInfoAndProvider`, so
 * `downloadUpdate()` cannot fail with "Please check update first".
 *
 * The promise is deliberately not awaited by the check: a check answers
 * "is there a new version?" and a download is a separate, longer job.  The
 * catch keeps the fire-and-forget promise from rejecting and covers a
 * rejection that arrived without an `error` event; the usual reporter is
 * that event, via `reportUpdateError`.
 */
function startDownload(): void {
  if (downloadInFlight || downloaded) return
  downloadInFlight = true
  void autoUpdater
    .downloadUpdate()
    .catch((e: unknown) => reportUpdateError(e))
    .finally(() => {
      downloadInFlight = false
    })
}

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
  autoUpdater.autoInstallOnAppQuit = true

  autoUpdater.on('checking-for-update', () => {
    downloaded = false
    if (!quietCycle) send({ phase: 'checking' })
  })

  autoUpdater.on('update-available', (info: UpdateInfo) => {
    updateAvailable = true
    offered = info.version
    downloaded = false
    if (!quietCycle) {
      send({ phase: 'available', version: info.version, message: info.releaseNotes as string })
    }
    startDownload()
  })

  autoUpdater.on('update-not-available', () => {
    updateAvailable = false
    // "已是最新版本" is a fine answer to a press of the button and noise when
    // nobody asked
    if (quietCycle || activeCheck?.quiet) send({ phase: 'idle' })
    else send({ phase: 'not-available' })
  })

  autoUpdater.on('download-progress', (p: ProgressInfo) => {
    if (quietCycle) return
    send({ phase: 'downloading', percent: Math.round(p.percent), version: offered || undefined })
  })

  // Always announced: this is the one state that asks the reader something.
  autoUpdater.on('update-downloaded', (info: UpdateInfo) => {
    offered = info.version
    downloaded = true
    send({ phase: 'downloaded', version: info.version })
  })

  autoUpdater.on('error', (e: Error) => reportUpdateError(e))
}

export function initUpdater(emit: (s: UpdateState) => void, demoMode = false) {
  if (demoMode) {
    // 包括渲染器延迟发出的静默检查；不初始化更新器或注册退出安装监听器。
    ipcMain.handle('updater:check', () => ({ unsupported: true }))
    ipcMain.handle('updater:download', () => ({ noUpdate: true }))
    ipcMain.handle('updater:install', () => ({ ok: false }))
    return
  }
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
   * behaviour and reported it as a bug.  The same reasoning now covers the
   * download: a version found on its own is downloaded on its own, and only
   * the finished installer is announced.
   */
  ipcMain.handle('updater:check', async (_e, quiet?: boolean): Promise<CheckResult> => {
    const idle = () => send({ phase: 'idle' as const })
    // A check already in flight owns the global events. Adopt its answer
    // rather than starting a second, un-attributable checkForUpdates.  A
    // loud caller adopting a quiet check does not make that cycle loud: the
    // events still belong to the check that started it.
    const inFlight = activeCheck
    if (inFlight) return await inFlight.result
    quietCycle = !!quiet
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

  /** Manual retry, for the one case the automatic run cannot recover from:
   *  a download that failed.  A press is a loud operation, so its outcome
   *  is reported in the status row instead of disappearing. */
  ipcMain.handle('updater:download', async () => {
    if (downloaded) return { ok: true }
    if (!updateAvailable) {
      // no update means there is nothing to download; saying so beats letting
      // electron-updater throw "Please check update first"
      send({ phase: 'not-available' })
      return { noUpdate: true }
    }
    quietCycle = false
    startDownload()
    return { ok: true }
  })

  /** quits and runs the installer, which relaunches the app when it is done */
  ipcMain.handle('updater:install', () => {
    if (!downloaded) return { ok: false }
    autoUpdater.quitAndInstall(false, true)
    return { ok: true }
  })
}
