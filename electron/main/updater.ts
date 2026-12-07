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
 * result a concurrent caller adopts instead of starting a second,
 * un-attributable check.
 */
let activeCheck: {
  token: symbol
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
 *
 * `loudCycle` is the exception.  A press of the manual button that arrives
 * while a quiet check is in flight adopts its promise rather than starting a
 * second check, but the reader still asked a question and has to be answered:
 * "checking", then the outcome, even though the network request was started
 * quietly.  It is owned by the cycle, not by the call, so the later
 * `download-progress` and `error` events of the adopted check are reported
 * too.  A new cycle begins loud or quiet from scratch.
 */
let quietCycle = true
let loudCycle = false
const isQuietCycle = () => quietCycle && !loudCycle
function beginCycle(quiet: boolean) {
  quietCycle = quiet
  loudCycle = false
}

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

/** The version whose installer is on disk.  `offered` changes whenever a
 *  check finds something; `stagedVersion` is the one `updater:install` will
 *  actually run, which is what the restart question has to name. */
let stagedVersion = ''
/** The version whose restart question was answered with 稍后.  Keyed by
 *  version in the main process as well as the renderer: on macOS the window
 *  can be closed and reopened while the app and its staged installer stay
 *  alive, and a new window must not ask the same question a second time. */
let deferredVersion = ''

/** The one state that asks a question, built in one place so the live push,
 *  the manual check's answer and a new window's replay cannot disagree. */
function downloadedState(): UpdateState {
  const s: UpdateState = { phase: 'downloaded', version: stagedVersion }
  if (deferredVersion === stagedVersion) s.deferred = true
  return s
}

/** The single answer to a failure, whether electron-updater reports it
 *  through its `error` event or through a rejected download promise. */
function reportUpdateError(e: unknown): void {
  if (isQuietCycle()) {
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
 * `activeCheck.result` therefore always gets an answer.  Quietness is read
 * when the answer arrives, not captured when the request started, so a press
 * of the button that adopts this check in mid-flight is answered.
 */
async function runCheck(idle: () => void): Promise<CheckResult> {
  try {
    updateAvailable = false
    const r = await autoUpdater.checkForUpdates()
    const available = r?.isUpdateAvailable ?? false
    if (isQuietCycle() && !available) idle()
    return { version: r?.updateInfo?.version ?? null, available }
  } catch (e) {
    if (isQuietCycle()) idle()
    else send({ phase: 'error', message: String(e) })
    return { error: String(e) }
  }
}

function installHandlers() {
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true

  autoUpdater.on('checking-for-update', () => {
    downloaded = false
    if (!isQuietCycle()) send({ phase: 'checking' })
  })

  autoUpdater.on('update-available', (info: UpdateInfo) => {
    updateAvailable = true
    offered = info.version
    downloaded = false
    if (!isQuietCycle()) {
      send({ phase: 'available', version: info.version, message: info.releaseNotes as string })
    }
    startDownload()
  })

  autoUpdater.on('update-not-available', () => {
    updateAvailable = false
    // "已是最新版本" is a fine answer to a press of the button and noise when
    // nobody asked
    if (isQuietCycle()) send({ phase: 'idle' })
    else send({ phase: 'not-available' })
  })

  autoUpdater.on('download-progress', (p: ProgressInfo) => {
    if (isQuietCycle()) return
    send({ phase: 'downloading', percent: Math.round(p.percent), version: offered || undefined })
  })

  // Always announced: this is the one state that asks the reader something.
  autoUpdater.on('update-downloaded', (info: UpdateInfo) => {
    offered = info.version
    stagedVersion = info.version
    downloaded = true
    send(downloadedState())
  })

  autoUpdater.on('error', (e: Error) => reportUpdateError(e))
}

/** Shared by the main-process schedule and the manual IPC button. */
export async function checkForUpdate(quiet = false): Promise<CheckResult> {
  if (activeCheck) {
    if (!quiet && isQuietCycle()) {
      loudCycle = true
      send({ phase: 'checking' })
    }
    return activeCheck.result
  }
  // Checking again during a transfer would steal its quiet flag; checking
  // after staging would clear the install guard and lose the restart prompt.
  if (downloadInFlight || downloaded) {
    // A press of the button is answered from what is already on disk or in
    // flight.  It owns a loud cycle from here on; a scheduled quiet check
    // must not silence a transfer the reader is watching.
    if (!quiet) {
      beginCycle(false)
      if (downloaded) send(downloadedState())
      else send({ phase: 'downloading', version: offered || undefined })
    }
    return { available: true, version: offered }
  }
  beginCycle(quiet)
  const idle = () => send({ phase: 'idle' })
  if (!app.isPackaged) {
    if (quiet) idle()
    else send({ phase: 'unsupported', message: `当前 ${app.getVersion()}：开发模式不支持更新（需打包安装后的版本）` })
    return { unsupported: true }
  }
  const token = Symbol()
  const result = runCheck(idle)
  activeCheck = { token, result }
  try {
    return await result
  } finally {
    if (activeCheck?.token === token) activeCheck = null
  }
}

export function initUpdater(emit: (s: UpdateState) => void, demoMode = false) {
  if (demoMode) {
    // 不初始化更新器或注册退出安装监听器。
    ipcMain.handle('updater:check', () => ({ unsupported: true }))
    ipcMain.handle('updater:download', () => ({ noUpdate: true }))
    ipcMain.handle('updater:install', () => ({ ok: false }))
    ipcMain.handle('updater:defer', () => ({ ok: false }))
    return
  }
  send = (s: UpdateState) => emit({ ...s, current: app.getVersion() })
  installHandlers()
  ipcMain.handle('updater:check', (_event, quiet?: boolean) => checkForUpdate(quiet))
  ipcMain.on('updater:subscribed', (event) => {
    if (downloaded) event.reply('updater:state', { ...downloadedState(), current: app.getVersion() })
  })

  /** 稍后 only puts the card away.  Recording it here means a macOS dock
   *  click that opens a new window replays the staged installer without
   *  asking the same question again. */
  ipcMain.handle('updater:defer', () => {
    if (!downloaded) return { ok: false }
    deferredVersion = stagedVersion
    return { ok: true }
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
    beginCycle(false)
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
