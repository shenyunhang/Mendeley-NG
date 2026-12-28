import { app, ipcMain } from 'electron'
import { autoUpdater, type ProgressInfo, type UpdateInfo } from 'electron-updater'
import { IpcTimeoutError, raceWithTimeout } from '../../src/lib/ipcTimeout'
import { updateStateShouldPublish } from '../../src/lib/updateStatePush'
import { settledWork } from '../../shared/settledWork'
import { safeSend } from '../../shared/safeSend'
import { ignoreFailure, FAILURE } from '../../shared/failures'
import { MAX_RELEASE_NOTES_ENTRIES, MAX_RELEASE_NOTES_TEXT } from '../../shared/readBudget'
import { isWithinLength, MAX_CLOUD_ID_LENGTH } from '../../shared/ipcInputCaps'
import { ipcErrorText } from '../../shared/errorAnswer'
import { clampToRange } from '../../shared/clamp'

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

/** The whole state last pushed to a window, replayed on `updater:subscribed`.
 *  `null` until the first push, so a window that opens before anything was
 *  announced is not given an answer nobody gave.  Escape in the renderer only
 *  puts the card away there; main owns the snapshot so a new window gets the
 *  same answer, including `deferred` and `current`. */
let currentState: UpdateState | null = null

let emitState: (s: UpdateState) => void = () => {}

/** The only writer of `currentState`: every push updates the snapshot before
 *  it goes out, so a live push and a replay cannot disagree.  This is also the
 *  safe send around `emit`: many callers are fire-and-forget promise chains
 *  (the `downloadUpdate()` catch, the check path), where a throw from a
 *  destroyed `webContents.send` would otherwise become an unhandled
 *  rejection.  A window that cannot receive a state is not an update failure. */
function send(s: UpdateState): void {
  try {
    const state: UpdateState = { ...s, current: app.getVersion() }
    currentState = state
    emitState(state)
  } catch {
    // Nothing to do: the update cycle goes on with the next event.
  }
}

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

/** Each cycle has a token, and a cycle answers its end only once.  One failure
 *  reaches main through both the `error` event and the rejected
 *  `downloadUpdate()` promise, a rejected `checkForUpdates()` can add a third,
 *  and a quiet `not-available` arrives both as an event and as the check's
 *  answer.  `reportedCycle` is the token of the cycle whose terminal outcome
 *  was already sent; `beginCycle` and a real `checking-for-update` reset it. */
let cycle = 0
let reportedCycle = -1

/** electron-updater emits its events globally, so a `checking-for-update`
 *  that does not belong to a check this module started can still arrive.  Such
 *  an event is a reset, but must not announce "checking" for something nobody
 *  asked for (and leave that progress state to be replayed to a new window). */
let checkStarted = false

function beginCycle(quiet: boolean) {
  cycle++
  quietCycle = quiet
  loudCycle = false
  reportedCycle = -1
}

/** The single terminal answer of a cycle: error, idle or not-available. */
function reportTerminal(s: UpdateState): void {
  if (reportedCycle === cycle) return
  reportedCycle = cycle
  send(s)
}

/** `checking-for-update` is where electron-updater says a real check began.
 *  Everything the previous cycle offered, staged, deferred, answered or
 *  pushed is superseded here; otherwise "稍后" for one version suppresses the
 *  next version's question, or a replay shows an answer from an old cycle. */
function resetCycleState(): void {
  updateAvailable = false
  offered = ''
  stagedVersion = ''
  deferredVersion = ''
  downloaded = false
  currentState = null
  reportedCycle = -1
  checkStarted = false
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
 *  through its `error` event or through a rejected download promise.  The
 *  deduplication is in `reportTerminal`, so the two paths cannot report the
 *  same failure twice with different messages. */
function reportUpdateError(e: unknown): void {
  if (isQuietCycle()) {
    // A check or a download nobody asked for must not leave "更新失败" on
    // screen for the rest of the session: starting up offline is not a bug
    // report.  The next check, or a press of the button, will say so.
    reportTerminal({ phase: 'idle' })
    return
  }
  reportTerminal({ phase: 'error', message: updateErrorText(e) })
}

/**
 * Bring the installer down without asking.  Called from `update-available`,
 * after electron-updater has recorded `updateInfoAndProvider`, so
 * `downloadUpdate()` cannot fail with "Please check update first".
 *
 * The check does not await the download: a check answers "is there a new
 * version?" and a download is a separate, longer job. But the manual retry
 * does own its outcome, so the promise is handed back instead of being
 * swallowed here. Both callers attach a catch — the automatic one to keep
 * the fire-and-forget job quiet, the manual one to return a verdict.
 */
/**
 * A ceiling on the two promises electron-updater does not bound itself.
 * Its HttpExecutor has no deadline of its own: a DNS answer that never
 * arrives, a socket that stalls mid-manifest or a transfer that stops sending
 * bytes leaves `checkForUpdates()` or `downloadUpdate()` pending forever.
 * For a check that also pins `activeCheck`, so every later press adopts the
 * same dead promise and the manual button stops answering at all.  The loser
 * of the race keeps its handler, so the late answer cannot escape as an
 * unhandled rejection; it just belongs to a cycle that already moved on.
 */
export const UPDATE_CHECK_TIMEOUT_MS = 30_000
export const UPDATE_DOWNLOAD_TIMEOUT_MS = 300_000

/**
 * electron-updater deduplicates both operations on an internal promise that
 * is cleared only when the raw work settles. Our own timeout does not cancel
 * that work, so leaving the slot filled makes the next press adopt the stalled
 * promise: no `checking-for-update` event, no cycle reset, and a late result
 * recorded against the wrong cycle. Clear just the slot; the held promise
 * still absorbs the late settlement.
 */
function releaseStalledSlot(kind: 'check' | 'download'): void {
  const slot = autoUpdater as unknown as Record<string, unknown>
  slot[kind === 'check' ? 'checkForUpdatesPromise' : 'downloadPromise'] = null
}

function startDownload(): Promise<void> | null {
  if (downloadInFlight || downloaded) return null
  downloadInFlight = true
  try {
    const transfer = autoUpdater.downloadUpdate()
    // `raceWithTimeout` gives up on a stalled transfer but cannot cancel it:
    // electron-updater's HttpExecutor keeps its socket and its handlers until
    // the real promise settles. Releasing the flag on the race's loser let a
    // timed-out download still in progress overlap with a retry, a quiet
    // scheduled check or a second update-available event -- two transfers
    // writing the same installer. The flag belongs to the raw transfer, and
    // the held answer keeps a late rejection from becoming an unhandled one.
    const held = settledWork(transfer)
    const release = () => { downloadInFlight = false }
    // Two arms, not one: settledWork is meant never to reject, but if its
    // contract changes the flag still has to be released and the failure
    // named rather than left as an unhandled rejection in the main process.
    void held.then(release, (e: unknown) => {
      ignoreFailure(FAILURE.settledAnswerTail, e)
      release()
    })
    return raceWithTimeout(
      transfer,
      UPDATE_DOWNLOAD_TIMEOUT_MS,
      () => new IpcTimeoutError(UPDATE_DOWNLOAD_TIMEOUT_MS)
    ).catch((e: unknown) => {
      if (e instanceof IpcTimeoutError) releaseStalledSlot('download')
      throw e
    }).then(() => undefined)
  } catch (e) {
    // electron-updater throws synchronously ("Please check update first", or
    // an unconfigured provider) before a transfer exists. Without this arm
    // `held` is never installed and `downloadInFlight` stays true forever:
    // every later press and every update-available event answers "started"
    // while nothing is downloading. Return the rejection through the same
    // channel as a failed transfer so the caller's reportUpdateError path
    // still produces the declared { ok: false, error } answer.
    downloadInFlight = false
    return Promise.reject(e)
  }
}

/**
 * The network part of a check. It never rejects: a failure is returned in the
 * same shape the renderer expects, and a concurrent caller awaiting
 * `activeCheck.result` therefore always gets an answer.  Quietness is read
 * when the answer arrives, not captured when the request started, so a press
 * of the button that adopts this check in mid-flight is answered.
 */
async function runCheck(): Promise<CheckResult> {
  try {
    updateAvailable = false
    const r = await raceWithTimeout(
      autoUpdater.checkForUpdates(),
      UPDATE_CHECK_TIMEOUT_MS,
      () => new IpcTimeoutError(UPDATE_CHECK_TIMEOUT_MS)
    ).catch((e: unknown) => {
      if (e instanceof IpcTimeoutError) releaseStalledSlot('check')
      throw e
    })
    const available = r?.isUpdateAvailable ?? false
    if (isQuietCycle() && !available) reportTerminal({ phase: 'idle' })
    // The two event handlers above already refuse a malformed manifest
    // version. `checkForUpdates()` resolves with the very same manifest and
    // is the third entrance: its answer is replayed by `updater:subscribed`,
    // names `offered` / `stagedVersion` and is interpolated into the status
    // row, so it needs the same id domain before it leaves this process.
    const offered = r?.updateInfo?.version
    const version = isAllowedUpdateVersion(offered) ? offered : null
    return { version, available }
  } catch (e) {
    reportUpdateError(e)
    // HttpExecutor errors carry a URL, response fragments and stack text.
    // `reportUpdateError` already bounds `message`; the IPC answer now reads
    // the shared formatter so both use the same 300-character cap. It keeps
    // `String(e)` (and so the "Error: " prefix `friendlyError` expects) while
    // removing the unbounded tail from the error banner.
    return { error: ipcErrorText(e) }
  }
}

/** `UpdateInfo['releaseNotes']` is a string or a list of {version, note}
 *  records (when `updater.fullChangelog` is on), while `message` in the status
 *  row has to be a string.  Flatten the list into one string; an absent,
 *  null or empty value means no message rather than a non-string one. */
function releaseNotesText(notes: UpdateInfo['releaseNotes']): string {
  // `message` crosses IPC on every state push and ends up in a title
  // attribute and a live-region dependency in StatusBar. fullChangelog mode
  // can hand us the entire history of the project, so the flattened string
  // needs the same sort of ceiling the other IPC strings already have.
  if (typeof notes === 'string') return notes.slice(0, MAX_RELEASE_NOTES_TEXT)
  if (Array.isArray(notes)) {
    // fullChangelog hands over every release note ever written. Bounding the
    // number of records still let 64 unbounded notes into one join() before
    // the final slice, so bound each record at the same text ceiling first.
    return notes
      .slice(0, MAX_RELEASE_NOTES_ENTRIES)
      .map((n) => (typeof n?.note === 'string' ? n.note.slice(0, MAX_RELEASE_NOTES_TEXT) : ''))
      .filter((note) => note.length > 0)
      .join('\n')
      .slice(0, MAX_RELEASE_NOTES_TEXT)
  }
  return ''
}

function installHandlers() {
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true

  autoUpdater.on('checking-for-update', () => {
    const realCheck = checkStarted
    const quiet = isQuietCycle()
    resetCycleState()
    if (!realCheck) return
    // A quiet cycle must still retire the previous answer in the renderer.
    // resetCycleState() clears main's snapshot, downloaded and deferredVersion,
    // but a renderer that heard the old "downloaded" keeps the restart card,
    // the status-bar button and an install channel that now answers {ok:false}.
    // `idle` renders no line, so this is a reset rather than an announcement.
    if (quiet) reportTerminal({ phase: 'idle' })
    else send({ phase: 'checking' })
  })

  autoUpdater.on('update-available', (info: UpdateInfo) => {
    if (!isAllowedUpdateVersion(info.version)) return
    updateAvailable = true
    offered = info.version
    downloaded = false
    if (!isQuietCycle()) {
      const state: UpdateState = { phase: 'available', version: info.version }
      const message = releaseNotesText(info.releaseNotes)
      if (message) state.message = message
      send(state)
    }
    void startDownload()?.catch((e: unknown) => reportUpdateError(e))
  })

  autoUpdater.on('update-not-available', () => {
    updateAvailable = false
    // "已是最新版本" is a fine answer to a press of the button and noise when
    // nobody asked
    if (isQuietCycle()) reportTerminal({ phase: 'idle' })
    else reportTerminal({ phase: 'not-available' })
  })

  autoUpdater.on('download-progress', (p: ProgressInfo) => {
    if (isQuietCycle()) return
    // electron-updater sends one event per chunk. The renderer already
    // quantises the number it draws, but every suppressed push had still
    // crossed the process boundary and run its subscription. Ask the same
    // pure rule at the sending end; `currentState` carries the `current`
    // field `send` adds, so the two states are comparable.
    const next: UpdateState = {
      phase: 'downloading',
      // electron-updater divides by `total`, so a zero-byte answer gives
      // NaN. updateStateShouldPublish refuses a non-finite beat only when a
      // previous state exists: the first beat of a cycle would otherwise
      // cross IPC with NaN and the renderer's `?? 0` does not help NaN.
      // Normalise at the sending end to the 0..100 domain the receiver uses.
      percent: Number.isFinite(p.percent)
        ? clampToRange(Math.round(p.percent), 0, 100)
        : 0,
      version: offered || undefined,
      current: app.getVersion()
    }
    if (updateStateShouldPublish(currentState, next)) send(next)
  })

  // Always announced: this is the one state that asks the reader something.
  autoUpdater.on('update-downloaded', (info: UpdateInfo) => {
    if (!isAllowedUpdateVersion(info.version)) return
    offered = info.version
    stagedVersion = info.version
    downloaded = true
    send(downloadedState())
  })

  autoUpdater.on('error', (e: Error) => reportUpdateError(e))
}

/** `UpdateInfo.version` is the one manifest answer that reaches `UpdateState`
 *  across IPC, names `offered` / `stagedVersion` and decides the restart
 *  question, without any shape check. The release notes, the percent and the
 *  quiet flag are all bounded at their entry; the version gets the same 200-
 *  character id domain cloud ids use, which is far above any real version. */
function isAllowedUpdateVersion(version: unknown): version is string {
  return !!version && isWithinLength(version, MAX_CLOUD_ID_LENGTH)
}

/** electron-updater's HttpExecutor errors carry URL, response fragments and
 *  stack text. `message` is replayed into every new window from `currentState`
 *  and `error` is handed back over IPC, so both use the same small text cap
 *  the cloud error paths already use instead of an unbounded status string. */
const MAX_UPDATE_ERROR_TEXT = 300
function updateErrorText(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).slice(0, MAX_UPDATE_ERROR_TEXT)
}

/** Shared by the main-process schedule and the manual IPC button. */
export async function checkForUpdate(quiet = false): Promise<CheckResult> {
  if (activeCheck) {
    if (!quiet && isQuietCycle()) {
      const adopted = activeCheck
      const adoptedCycle = cycle
      loudCycle = true
      // The adopted cycle owes the reader an answer even if a quiet one was
      // already given while the check was in flight.
      reportedCycle = -1
      send({ phase: 'checking' })
      // A quiet `update-not-available` or `error` event may have retired
      // this cycle *before* the press arrived. No later event will come, and
      // `runCheck` only reports a quiet no-update, so the adopted answer was
      // the last event of the cycle: the row sat on "checking" forever. Give
      // the adopted result its own terminal beat, but only while the window
      // is still on the checking state — an `available`, `downloading` or
      // `downloaded` push means the events already described the outcome.
      void adopted.result
        .then((r: CheckResult) => {
          if (cycle !== adoptedCycle || currentState?.phase !== 'checking') return
          if ('error' in r) reportUpdateError(r.error)
          else if ('unsupported' in r) reportTerminal({ phase: 'unsupported' })
          else if (!r.available) reportTerminal({ phase: 'not-available' })
          else send({ phase: 'available', version: r.version ?? undefined })
        })
        .catch((e: unknown) => { ignoreFailure(FAILURE.updateCheckOptional, e) })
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
  if (!app.isPackaged) {
    if (quiet) reportTerminal({ phase: 'idle' })
    else reportTerminal({ phase: 'unsupported', message: `当前 ${app.getVersion()}：开发模式不支持更新（需打包安装后的版本）` })
    return { unsupported: true }
  }
  const token = Symbol()
  checkStarted = true
  const result = runCheck()
  activeCheck = { token, result }
  try {
    return await result
  } finally {
    checkStarted = false
    if (activeCheck?.token === token) activeCheck = null
  }
}

/** A second call would register every IPC handler and every autoUpdater
 *  listener twice, answering one press with two states. */
let initialized = false

export function initUpdater(emit: (s: UpdateState) => void, demoMode = false) {
  if (initialized) return
  initialized = true
  emitState = emit
  if (demoMode) {
    // 不初始化更新器或注册退出安装监听器。
    // A press of 检查更新 in a packaged demo only invokes updater:check;
    // answer once here so the status row says something even before the
    // renderer's onUpdateState subscription has sent updater:subscribed.
    send({ phase: 'unsupported', message: '演示模式不支持更新' })
    ipcMain.handle('updater:check', () => ({ unsupported: true }))
    ipcMain.handle('updater:download', () => ({ noUpdate: true }))
    ipcMain.handle('updater:install', () => ({ ok: false }))
    ipcMain.handle('updater:defer', () => ({ ok: false }))
    // initUpdater runs while the module loads, before any window exists, so
    // the push above has no receiver.  The preload sends updater:subscribed
    // on opening, which is the first moment a demo window can hear it.
    // `on` is optional-called for hosts whose ipcMain stub only provides
    // `handle`.
    ipcMain.on?.('updater:subscribed', (event) => {
      safeSend(() => { if (currentState) event.reply('updater:state', currentState) })
    })
    return
  }
  installHandlers()
  // IPC arguments are only typed at compile time. A truthy non-boolean here
  // would turn a manual press into a silent scheduled cycle, with no
  // "checking" beat and no "not available" answer for the reader to see.
  ipcMain.handle('updater:check', (_event, quiet?: unknown) => checkForUpdate(quiet === true))
  /** Replay the whole snapshot, including `deferred`, rather than rebuilding
   *  only a downloaded answer that might no longer be the state on screen. */
  ipcMain.on('updater:subscribed', (event) => {
    safeSend(() => { if (currentState) event.reply('updater:state', currentState) })
  })

  /** 稍后 only puts the card away.  Recording it here means a macOS dock
   *  click that opens a new window replays the staged installer without
   *  asking the same question again.  Pushing the deferred state keeps the
   *  snapshot in step with what the renderer was just told. */
  ipcMain.handle('updater:defer', () => {
    if (!downloaded) return { ok: false }
    deferredVersion = stagedVersion
    send(downloadedState())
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
      beginCycle(false)
      reportTerminal({ phase: 'not-available' })
      return { noUpdate: true }
    }
    beginCycle(false)
    const work = startDownload()
    if (!work) return { ok: true }
    try {
      await work
      return { ok: true }
    } catch (e) {
      // The declare-a-result channel used to answer { ok: true } before the
      // transfer had even started. A press of 下载更新 can now tell the
      // settings sheet why nothing arrived instead of waiting for an event
      // that a quiet cycle may deliberately swallow.
      reportUpdateError(e)
      return { ok: false, error: updateErrorText(e) }
    }
  })

  /** quits and runs the installer, which relaunches the app when it is done */
  ipcMain.handle('updater:install', () => {
    if (!downloaded) return { ok: false }
    autoUpdater.quitAndInstall(false, true)
    return { ok: true }
  })
}
