/**
 * The entry point, and nothing else.
 *
 * What happens when the icon is clicked: one window, whether another copy is
 * already running, and which of the four ways there are to start the app this
 * launch is — the library, the screenshot run, the measurement run, or the
 * real thing.  Everything it decides between lives in its own module, so
 * nothing here is more than a few lines long and none of it is about the
 * details of syncing, indexing or the forty-odd channels the renderer calls.
 */
// 须先于 store 和 fulltext：两者在模块初始化时就会解析磁盘路径。
import { demoMode } from './demoProfile'
import { app, BrowserWindow, ipcMain, nativeTheme, net, protocol, systemPreferences } from 'electron'
import { pathToFileURL } from 'node:url'
import { checkForUpdate, initUpdater, type UpdateState } from './updater'
import { installUpdateSchedule } from './updateScheduleHost'
import { runUpdateScheduleSmoke } from './updateScheduleSmoke'
import { bringUp, wantsSingleInstance } from './instance'
import { createWindow, getWin, setSystemAppearance } from './window'
import { installAppMenu } from './menu'
import { initFt } from './ftops'
import { registerIpc } from './ipc'
import { runDemo } from './demo'
import { runPerf } from './perf'
import { loadConfig, loadLibrarySnapshotAsync } from './store'
import { disposeAnnotationNotify } from './store'
import { canServePdf, pdfPathKey } from '../../shared/pathPolicy'
import { MAX_EXPORT_PATH_LENGTH, isWithinLength } from '../../shared/ipcInputCaps'
import { MAX_EXTERNAL_URL_LENGTH } from '../../shared/ipcInputCaps'
import { MAX_IPC_ERROR_TEXT } from '../../shared/errorAnswer'
import { ignoreFailure, FAILURE } from '../../shared/failures'
import { identityCacheHit, type IdentityCache } from '../../shared/pdfGuardCache'
import { createIdentityAnswerFlights } from '../../shared/pdfGuardFlights'
import { safeSend } from '../../shared/safeSend'
import type { SystemTheme } from '../../shared/types'

/** One local read has no business holding a pdf.js range request forever. */
const PDF_SERVE_TIMEOUT_MS = 30_000
/**
 * The papers whose PDFs live outside `pdfDir` are the only reason the
 * protocol handler ever has to read library.json. pdf.js asks for the same
 * file several times, and a full library is several megabytes. A one-second
 * TTL used to rebuild the normalised Set of thousands of resolved paths once
 * a second on the main process, synchronously, in front of every other IPC.
 * `loadLibrarySnapshotAsync()` is stamp-checked and returns the very same
 * object until the file changes, and every write refills it, so identity is
 * both the cheaper and the fresher rule: a just-attached PDF is served
 * immediately, and the cold read itself no longer stops the main process.
 */
let knownPdfs: IdentityCache<ReadonlySet<string>> | null = null
/** pdf.js wakes several range requests on the same snapshot. The parse is
 *  already coalesced by the store; this coalesces the normalised Set too. */
const knownPdfFlights = createIdentityAnswerFlights<ReadonlySet<string>>()
/** The config read is already stamp-checked, so the root needs no TTL of its
 *  own either; a settings change now takes effect on the next range request. */
function knownPdfRoot(): string {
  const dir = loadConfig().pdfDir
  // `loadConfig` is deliberately tolerant about value shapes; the config
  // write doors and the OS dialogs bound this same key with
  // MAX_EXPORT_PATH_LENGTH. An over-long hand-edited root would otherwise
  // be resolved again on every pdf.js range request before canServePdf
  // could refuse it. Keep the two defaults as the fallback answer.
  return typeof dir === 'string' && isWithinLength(dir, MAX_EXPORT_PATH_LENGTH) ? dir : ''
}

async function knownLocalPdfsAsync(): Promise<ReadonlySet<string>> {
  // pdf.js asks for the same file several times, and a cold cache or a hand
  // edit used to put a synchronous twelve-megabyte read in front of every
  // range request. The handler is already async; one in-flight parse is
  // shared by all of them, and the flight below shares the one rebuild of
  // normalised paths they would otherwise each do. The identity rule above
  // still amortises the quiet case. `canServePdf` and its trust boundary do
  // not change.
  const lib = await loadLibrarySnapshotAsync()
  const hit = identityCacheHit(knownPdfs, lib)
  if (hit) return hit
  return knownPdfFlights.answer(lib, () => {
    const keys = new Set(
      (lib?.docs ?? [])
        .map((d) => d.localPdf)
        // `canServePdf` bounds the roots and knownFiles it is handed, but
        // `knownSet.has(wanted)` has no length check at all: an over-long
        // hand-edited localPdf would be resolved here into a short absolute
        // path and registered as a trusted PDF outside every root. The same
        // path domain the protocol handler and the OS dialogs use owns this
        // last producer of the set.
        .filter((p): p is string => typeof p === 'string' && p.length > 0 &&
          isWithinLength(p, MAX_EXPORT_PATH_LENGTH))
        .map((p) => pdfPathKey(p))
    )
    knownPdfs = { lib, allowed: keys }
    return keys
  })
}

/** The OS light/dark preference and its accent colour, if this platform has
 *  one.  Accent is optional: Linux and older Electron builds keep the
 *  palette's own accent rather than guessing a colour.  Electron reports it
 *  as 6- or 8-digit hex; only the RGB part is handed to CSS, and only when
 *  it is cool -- a warm OS accent would put orange back into a cool UI. */
function systemAppearance(): SystemTheme {
  let accent: string | null = null
  try {
    const raw =
      process.platform === 'win32' || process.platform === 'darwin'
        ? systemPreferences.getAccentColor()
        : ''
    const m = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(raw)
    if (m) {
      const hex = m[1]
      const r = parseInt(hex.slice(0, 2), 16)
      const b = parseInt(hex.slice(4, 6), 16)
      if (r <= b) accent = '#' + hex
    }
  } catch {
    /* no accent preference on this platform */
  }
  return { dark: nativeTheme.shouldUseDarkColors, accent }
}

const alone = !wantsSingleInstance(process.argv) || app.requestSingleInstanceLock()
if (!alone) {
  // quit before anything else happens: a second copy that flashes a window
  // and then disappears is worse than one that never appears
  app.quit()
}

app.on('second-instance', () => {
  const w = getWin()
  if (w) bringUp(w)
})

app.whenReady().then(async () => {
  if (!alone) return
  setSystemAppearance(nativeTheme.shouldUseDarkColors)
  // Alt still reveals the hidden role menu. Its labels follow the interface
  // language from the first frame; `config:set` rebuilds it after a switch.
  installAppMenu(loadConfig().language)
  // Serve local PDFs through our own scheme so webSecurity stays on.  The
  // scheme is not a second file API: only the library's own PDFs may be
  // fetched, so a renderer that somehow learned an arbitrary absolute path
  // cannot read token.json, a browser profile, or anything else on the disk.
  protocol.handle('mendeley', async (req) => {
    // The three pathname bounds below run after the URL is parsed, while
    // `isSafeExternalUrl` bounds a raw URL *before* `new URL`. pdf.js opens
    // this door for every range request, so a single overlong request string
    // used to buy an unbounded main-thread parse before the first refusal.
    if (!isWithinLength(req.url, MAX_EXTERNAL_URL_LENGTH)) return new Response('bad path', { status: 400 })
    const u = new URL(req.url)
    if (u.hostname !== 'pdf') return new Response('not found', { status: 404 })
    // The three IPC callers bound the string before `canServePdf` resolved
    // and normalised it: "the guard resolves and normalises the path before
    // it can refuse it, so bound the string first". This handler is the one
    // door pdf.js opens for every range request, and it was the only caller
    // without that bound. A percent-encoded pathname could otherwise put an
    // unbounded decode, an unbounded resolve and the cold library read in
    // front of a single page render.
    if (!isWithinLength(u.pathname, MAX_EXPORT_PATH_LENGTH)) return new Response('bad path', { status: 400 })
    let p: string
    try {
      p = decodeURIComponent(u.pathname.replace(/^\//, ''))
    } catch {
      return new Response('bad path', { status: 400 })
    }
    // Percent escapes expand and contract differently; bound the decoded
    // candidate too, before the library snapshot and the pathToFileURL copy.
    if (!isWithinLength(p, MAX_EXPORT_PATH_LENGTH)) return new Response('bad path', { status: 400 })
    const allowed = canServePdf({
      candidate: p,
      roots: [knownPdfRoot()],
      knownSet: await knownLocalPdfsAsync()
    })
    if (!allowed) return new Response('forbidden', { status: 403 })
    // pathToFileURL, not a hand-built `file:///`: it quotes spaces, `#` and
    // `%` and handles drive letters, UNC paths and POSIX roots alike. The
    // same helper is what pdf.js already uses for its worker in fulltext.ts.
    // A slow network share, a locked file or a vanished path used to leave the
    // range request pending with neither an answer nor a rejection, so pdf.js
    // sat on "loading" with nothing to render and no way to retry.  A deadline
    // turns that into a status the reader can act on, and a plain Response
    // keeps a Node or filesystem error out of the window. The renderer's own
    // cancellation is the second arm: closing a document or skipping pages
    // drops the range request on the Chromium side, and without it the main
    // process kept a fetch nobody would read until the deadline expired.
    // `AbortSignal.any` kept the timeout signal's own timer alive for the
    // full 30 seconds even after `req.signal` won the race, and renderer
    // cancellation is the *common* path here: turning a page drops several
    // range requests at once. One controller per request has both arms in
    // the same place, so the timer and the forwarding listener are always
    // released in `finally`, however the fetch ends.
    const ctl = new AbortController()
    const cancel = () => ctl.abort()
    req.signal.addEventListener('abort', cancel, { once: true })
    const deadline = setTimeout(cancel, PDF_SERVE_TIMEOUT_MS)
    deadline.unref?.()
    if (req.signal.aborted) cancel()
    // `net.fetch` settles when the headers arrive, not when the body has been
    // read. Clearing the deadline in `finally` as soon as the Response exists
    // left a stalled or vanished network share able to hold pdf.js's body
    // reader forever: the status was 200, no abort had fired, and the timer
    // that would have aborted the request was already gone. The deadline and
    // the forwarding listener now belong to the body stream and are released
    // when it closes or the renderer cancels it. `release` is assigned in the
    // `finally` below, which runs before the Response is handed to Electron.
    let streaming = false
    let release: () => void = () => {}
    let releaseReader: (() => void) | null = null
    try {
      const served = await net.fetch(pathToFileURL(p).href, { signal: ctl.signal })
      if (served.body) {
        streaming = true
        const reader = served.body.getReader()
        // `collectBytes` releases its body reader on every exit path; this
        // streaming wrapper did not, so cancelling a range request (the
        // common path when the reader turns a page) left `served.body`
        // locked. `releaseLock()` can answer TypeError while a `pull` read
        // is still pending; that is not a PDF failure, so name it and keep
        // the deadline/listener cleanup unconditional.
        releaseReader = () => {
          try { reader.releaseLock() } catch (e) {
            ignoreFailure(FAILURE.pdfServeReaderRelease, e)
          }
        }
        return new Response(
          new ReadableStream({
            async pull(controller) {
              try {
                const { done, value } = await reader.read()
                if (done) { controller.close(); release() }
                else controller.enqueue(value)
              } catch (e) {
                controller.error(e)
                release()
              }
            },
            cancel(reason) {
              void reader.cancel(reason).catch(() => undefined)
              release()
            }
          }),
          { status: served.status, statusText: served.statusText.slice(0, MAX_IPC_ERROR_TEXT), headers: served.headers }
        )
      }
      return served
    } catch (e) {
      console.warn('[mendeley-ng] cannot serve library PDF:', String(e))
      return new Response('pdf unavailable', { status: 504 })
    } finally {
      release = () => {
        clearTimeout(deadline)
        req.signal.removeEventListener('abort', cancel)
        releaseReader?.()
        releaseReader = null
      }
      if (!streaming) release()
    }
  })

  if (demoMode) {
    runDemo().catch((e) => {
      console.log('[demo] crashed', String(e))
      app.exit(1)
    })
    return
  }

  if (process.argv.includes('--smoke')) {
    // The smoke suite is twelve thousand lines of assertions.  Loading it
    // only on this branch keeps it out of the production startup path and
    // out of the bundle the reader launches every day.  It is still built as
    // its own chunk, so `--smoke` works against exactly the same source.
    let smoke: typeof import('./smoke')
    try {
      smoke = await import('./smoke')
    } catch (e) {
      console.log('[smoke] could not load', String(e))
      app.exit(1)
      return
    }
    // a run that threw still has to hand the config back: the next run starts
    // from whatever this one left, and one crash would otherwise read as a
    // dozen failures of things that are not broken.  A run that got to its
    // own last line already put it back, and calling this again changes
    // nothing.
    try {
      await smoke.runSmoke()
    } catch (e) {
      console.log('[smoke] crashed', String(e))
      smoke.restoreSmokeConfig()
      app.exit(1)
    }
    return
  }

  if (process.argv.includes('--perf')) {
    runPerf().catch((e) => {
      console.log('[perf] crashed', String(e))
      app.exit(1)
    })
    return
  }

  if (process.argv.includes('--smoke-update-schedule')) {
    await runUpdateScheduleSmoke()
    return
  }

  if (process.argv.includes('--citation-refresh')) {
    // Fills the same local table as a 更多 press, without opening a window.
    // This flag deliberately keeps the single-instance lock: two processes
    // writing citationCounts.json do not share the queued read-modify-write.
    try {
      const { runCitationRefreshCli } = await import('./citationRefreshCli')
      app.exit(await runCitationRefreshCli())
    } catch (e) {
      console.error('[citation-refresh] failed:', e)
      app.exit(1)
    }
    return
  }

  createWindow()
  if (app.isPackaged) {
    // The schedule inspects the callback's return value for a thenable and
    // routes its rejection through `FAILURE.updateCheckOptional`; `void`
    // here made that guard dead code and let an updater-cycle rejection
    // escape as a main-process unhandled rejection.
    installUpdateSchedule(() => checkForUpdate(true))
  }
  app.on('activate', () => {
    // on macOS a click on the dock icon lands here rather than starting a
    // second copy, and it means the same thing: bring the window back
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
    else if (getWin()) bringUp(getWin()!)
  })
}).catch((e) => {
  // A failure here used to leave a live process with no window and no log
  // line: Electron does not print unhandled rejections from whenReady. Say
  // what happened before quitting so the next launch can be diagnosed.
  console.error('[mendeley-ng] start-up failed:', e)
  app.exit(1)
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// The full-text index has to be live before anything can answer a question
// about it, and every channel is registered after that rather than before.
initFt()
registerIpc(demoMode)

// updater events are pushed to the renderer, which draws the status line and,
// once an installer is staged, the foreground restart question
initUpdater(
  (s: UpdateState) => safeSend(() => getWin()?.webContents.send('updater:state', s)),
  demoMode
)

// The OS appearance is a main-process fact.  Hand it over on request and
// whenever the OS flips light/dark; the renderer mirrors it into the palette
// and the title-bar overlay is repainted from the same resolved value.
let lastAppearance: SystemTheme | null = null
function pushSystemAppearance() {
  const s = systemAppearance()
  if (
    lastAppearance &&
    lastAppearance.dark === s.dark &&
    lastAppearance.accent === s.accent
  )
    return
  lastAppearance = s
  setSystemAppearance(s.dark)
  // `nativeTheme.on('updated')` and `browser-window-focus` are app-level
  // events, not window events. `getWin()` keeps the BrowserWindow until
  // `closed`, but Chromium destroys its webContents earlier, so a dark-mode
  // flip during shutdown would otherwise throw out of the main process.
  // The push is a notification: the de-dup answer above never changes.
  safeSend(() => getWin()?.webContents.send('theme:system', s))
}

ipcMain.handle('theme:system', () => systemAppearance())
nativeTheme.on('updated', pushSystemAppearance)
// Windows has no dedicated "accent colour changed" event.  Coming back to
// the app window is the moment a reader expects the new colour to be there.
app.on('browser-window-focus', pushSystemAppearance)
// The two listeners above are app-level, so they outlive the window. Retire
// them on the same `will-quit` door `installUpdateSchedule` uses, or a theme
// flip during shutdown still calls into `setSystemAppearance` and `safeSend`.
app.once('will-quit', () => {
  nativeTheme.off('updated', pushSystemAppearance)
  app.off('browser-window-focus', pushSystemAppearance)
  disposeAnnotationNotify()
  lastAppearance = null
})

