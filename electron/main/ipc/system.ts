import { app, clipboard, dialog, ipcMain, shell } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { importTokenFrom } from '../mendeley'
import { authorize } from '../auth'
import { resetClient } from '../library'
import { configFallback, DEFAULT_PDF_DIR, loadConfig, loadLibrarySnapshotAsync, saveConfig } from '../store'
import { restoreConfigAnswer } from '../../../shared/configRead'
import { getWin } from '../window'
import { safeSend } from '../../../shared/safeSend'
import { canServePdf, isSafeExternalUrl, pdfPathKey, resolveInside } from '../../../shared/pathPolicy'
import {
  isPdfImportFileName,
  limitPickedFilePaths,
  MAX_PICKED_TOTAL_BYTES,
  pickedFileByteCap,
  pickedSizeVerdict,
  type PickedImportFile
} from '../../../shared/importFileRules'
import {
  CLOUD_INPUT_REFUSED,
  EXPORT_TEXT_TOO_LARGE,
  isCloudCredentialAllowed,
  isWithinExportPayloadCaps,
  isWithinLength,
  limitExportPlanFiles,
  MAX_CLIPBOARD_TEXT,
  MAX_EXPORT_PATH_LENGTH,
  MAX_EXPORT_TEXT,
  MAX_LEAVE_FAILED_SAMPLE
} from '../../../shared/ipcInputCaps'
import { boundedSkipSampleName, makeSkipSample, recordSkipSample } from '../../../shared/skipSample'
import { pdfGuardCacheHit, type PdfGuardCache } from '../../../shared/pdfGuardCache'
import { createIdentityAnswerFlights } from '../../../shared/pdfGuardFlights'
import { parallelInOrder } from '../../../src/lib/parallelInOrder'
import { runProgressShouldPublish } from '../../../src/lib/runProgressPush'
import { createProgressSender } from '../../../shared/progressSender'
import { DEFAULT_WORK_QUEUE_LIMIT, queueAtCeiling } from '../../../shared/workQueueCeiling'
import { ipcErrorText } from '../../../shared/errorAnswer'
import { LEAVE_COPY_LANES as EXPORT_LEAVE_COPY_LANES } from '../../../src/lib/exportBudget'
import type { DialogFilterLabels, LeaveProgress } from '../../../shared/types'

const fsp = fs.promises

/**
 * Bounded pools for every library-sized batch in this file.
 *
 * `stat`, `readFile` and `copyFile` used to be called synchronously in a
 * `for` loop on the Electron main process: one window's worth of PDFs is
 * thousands of files, so the main thread sat inside that loop for seconds at
 * a time (or minutes for the copies). Nothing else could answer in that time —
 * not the window controls, not another IPC, not even the progress messages
 * the loop was sending. The `setImmediate` turn in the copy loop is the other
 * half: async file IO alone frees the thread pool, but a long chain of
 * resolved promises still starves the event loop's own callback queue.
 */
const PDF_PLAN_LANES = 8
const PICKED_FILE_LANES = 3
const LEAVE_WRITE_LANES = 4
/** Copies in flight at once. One at a time made a whole-library export wait
 *  for the sum of every disk latency; four hides most of it without flooding
 *  the thread pool or filling the destination folder faster than the bar can
 *  describe. The answers are still folded in input order. */
const LEAVE_COPY_LANES = EXPORT_LEAVE_COPY_LANES
/** Yield every this many copies, so a stop press reaches the handler. */
const LEAVE_YIELD_EVERY = 16
/** A destination that keeps colliding must not spin the copy loop forever. */
const MAX_COPY_SUFFIX = 50

/** `fsp.stat` answers a double that goes straight into the confirmation
 *  sentence, the progress line and the returned summary. Finite and
 *  non-negative was enough for one line, but a fractional, > MAX_SAFE_INTEGER
 *  or otherwise unrepresentable answer made every later `bytes += size`
 *  inexact, so the number the reader confirmed stopped being the number the
 *  bar described. Only values a JS number can add exactly are counted. */
function exportStatSizeAllowed(size: unknown): size is number {
  return typeof size === 'number' && Number.isSafeInteger(size) && size >= 0
}

/** Filter names and dialog titles are display strings crossing the IPC
 *  boundary. Cap them so a bad value cannot hand the OS a megabyte-long
 *  label; the Chinese defaults keep self-checks and older callers working. */
const MAX_DIALOG_LABEL = 80
function dialogLabel(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_DIALOG_LABEL
    ? value
    : fallback
}

/** The runs a stop press belongs to. A module-level boolean let a second
 *  export clear the first one's cancel, and one press stopped both; a single
 *  identity-owned slot then let the second export take the first one's stop
 *  away entirely. A renderer timeout cannot cancel an invoke, so both runs
 *  really can be in flight, and the press has to reach every one of them. */
const activeLeaveRuns = new Set<{ stopped: boolean }>()

/** The guard is called once per PDF in a plan and again for reveal / open
 *  external. Rebuilding the normalised Set for each call paid O(library)
 *  `path.resolve` + fold work on the main thread for an answer that only
 *  changes when the library or the PDF directory changes. The snapshot's
 *  identity already carries its nanosecond stamp, so the hit rule needs no
 *  clock: a hand edit, another process's write or a config change all give a
 *  different `lib` or `pdfDir` and force the rebuild. */
let pdfGuardCache: PdfGuardCache<(p: string) => boolean> | null = null
/** `loadLibrarySnapshotAsync()` shares the cold parse, but four export /
 *  reveal / open handlers can wake on that same snapshot in one tick and all
 *  miss the identity cache. Share the one rebuild of the normalised Set while
 *  it is in flight too, under the same identity rule, with no answer TTL.
 *  The key is a stable object for the (snapshot, directory) pair so concurrent
 *  callers actually meet on it; a new pair replaces it. */
const pdfGuardFlights = createIdentityAnswerFlights<(p: string) => boolean>()
let pdfGuardFlightKey: { lib: unknown; pdfDir: string } | null = null
function pdfGuardPair(lib: unknown, pdfDir: string): { lib: unknown; pdfDir: string } {
  const held = pdfGuardFlightKey
  if (held && held.lib === lib && held.pdfDir === pdfDir) return held
  const next = { lib, pdfDir }
  pdfGuardFlightKey = next
  return next
}

/**
 * The PDF sources an export may copy.
 *
 * `c.from` in export:leave and the `files` handed to export:pdfPlan are
 * renderer-supplied absolute paths. Without a check, a crafted caller could
 * name token.json, a browser profile or any other file on the machine and
 * have the copy loop put it into the chosen export folder. A normal export
 * supplies doc.localPdf paths, so a registered attachment (or a file inside
 * pdfDir) is exactly what has to pass. The same canServePdf rule that gates
 * the mendeley:// scheme and pdf:openExternal is reused, so the trust boundary
 * stays in one place.
 */
async function libraryPdfGuard(): Promise<(p: string) => boolean> {
  const cfg = loadConfig()
  // Every caller is an async handler. A cold twelve-megabyte parse here used
  // to block the main process in front of a single "show in folder" press;
  // the async door shares `libCache` with the writes and the pdf.js guard.
  const lib = await loadLibrarySnapshotAsync()
  const hit = pdfGuardCacheHit(pdfGuardCache, lib, cfg.pdfDir)
  if (hit) return hit
  return pdfGuardFlights.answer(pdfGuardPair(lib, cfg.pdfDir), () => {
    const roots = [cfg.pdfDir]
    // A plan names thousands of PDFs. Comparing each one against an array of
    // 5,700 paths made the guard resolve every known path again and again;
    // one normalised Set turns the same check into a constant-time lookup
    // without relaxing the rule or duplicating its case-folding.
    const knownSet = new Set(
      (lib?.docs ?? [])
        .map((d) => d.localPdf)
        // The export plan's guard uses the same `knownSet` as the protocol
        // handler. Both producers must bound `localPdf` with the same path
        // domain before `pdfPathKey` resolves it, or a long hand-edited row
        // resolves to a short trusted path and bypasses the roots check.
        .filter((p): p is string => typeof p === 'string' && p.length > 0 &&
          isWithinLength(p, MAX_EXPORT_PATH_LENGTH))
        .map((p) => pdfPathKey(p))
    )
    const allowed = (p: string) =>
      typeof p === 'string' && canServePdf({ candidate: p, roots, knownSet })
    pdfGuardCache = { lib, pdfDir: cfg.pdfDir, allowed }
    return allowed
  })
}

export function registerSystemIpc(demoMode = false) {
  // The page draws the min/max/close buttons, so it needs a narrow way to
  // drive the native window.  These channels return a boolean rather than
  // handing a BrowserWindow (or any of its methods) across the boundary.
  ipcMain.handle('window:minimize', () => {
    const w = getWin()
    if (!w) return false
    w.minimize()
    return true
  })
  ipcMain.handle('window:toggleMaximize', () => {
    const w = getWin()
    if (!w) return false
    if (w.isMaximized()) w.unmaximize()
    else w.maximize()
    return w.isMaximized()
  })
  ipcMain.handle('window:close', () => {
    const w = getWin()
    if (!w) return false
    w.close()
    return true
  })
  ipcMain.handle('window:maximized', () => getWin()?.isMaximized() ?? false)
  if (demoMode) return // 不向验收窗口开放剪贴板、文件对话框、授权或外部程序。

  // The renderer is a file:// page, where navigator.clipboard is a permission
  // policy away from silently doing nothing.  Going through Electron's own
  // clipboard is deterministic, and it lets the smoke run read back what was
  // copied instead of trusting that a write happened.
  ipcMain.handle('clipboard:write', (_e, text: string) => {
    // A whole-library citation list is the largest legitimate copy. Anything
    // bigger is a runaway string, and `clipboard.writeText` would put it on
    // the OS clipboard synchronously on the main thread. Refuse rather than
    // freezing the window; the callers already treat `false` as a failed copy
    // with a visible line instead of a false "已复制".
    const value = text == null ? '' : text
    if (!isWithinLength(value, MAX_CLIPBOARD_TEXT)) return false
    clipboard.writeText(value)
    return true
  })
  // The write side has a budget; the read side used to have none. Clipboard
  // contents come from outside this process, so `clipboard.readText()` can
  // hand back a whole document another application copied, synchronously on
  // the main thread, and then structured-clone all of it across IPC. Answer
  // an empty string past the same ceiling: every caller treats '' as "nothing
  // to paste", which is the honest answer for a value this app could never
  // have written in the first place.
  ipcMain.handle('clipboard:read', () => {
    const value = clipboard.readText()
    return isWithinLength(value, MAX_CLIPBOARD_TEXT) ? value : ''
  })

  ipcMain.handle('dialog:pickPdfDir', async () => {
    if (!getWin()) return null
    const cfg = loadConfig()
    // The starting point is a config answer too, not just its own result:
    // a hand-edited megabyte-long pdfDir used to be copied into the native
    // dialog before any path rule saw it.
    if (!isWithinLength(cfg.pdfDir, MAX_EXPORT_PATH_LENGTH)) cfg.pdfDir = ''
    const r = await dialog.showOpenDialog(getWin()!, {
      properties: ['openDirectory'],
      defaultPath: cfg.pdfDir || DEFAULT_PDF_DIR
    })
    if (r.canceled || !r.filePaths[0]) return null
    const pdfDir = r.filePaths[0]
    // `config:set` bounds this very field with MAX_EXPORT_PATH_LENGTH; the OS
    // dialog is a second writer of the same key and must answer with the
    // same domain rather than writing a config the reader will later refuse.
    if (!isWithinLength(pdfDir, MAX_EXPORT_PATH_LENGTH)) return null
    // The re-read keeps settings changed while the dialog was open, but it
    // used to spread the tolerant read and re-persist any corrupt key in it.
    // Every config writer now merges onto the same cleaned answer.
    saveConfig({ ...restoreConfigAnswer(loadConfig(), configFallback()), pdfDir })
    return pdfDir
  })

  /**
   * A folder rather than a file, for the one export that writes several of
   * them.  Remembered in the same `exportDir` the single-file exports use, so
   * the next time — of either kind — starts where the last one ended.
   */
  ipcMain.handle('dialog:pickDir', async (_e, title: string) => {
    if (!getWin()) return null
    const cfg = loadConfig()
    // Same path domain as the answer below, applied to the remembered value
    // before it becomes the native dialog's defaultPath.
    if (!isWithinLength(cfg.exportDir, MAX_EXPORT_PATH_LENGTH)) cfg.exportDir = ''
    const r = await dialog.showOpenDialog(getWin()!, {
      // Same display-string bound as `dialog:saveText` and `dialog:openFiles`:
      // a title crosses IPC and goes straight to the OS dialog.
      title: dialogLabel(title, '选择文件夹'),
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: cfg.exportDir || app.getPath('downloads')
    })
    if (r.canceled || !r.filePaths[0]) return null
    const dir = r.filePaths[0]
    if (!isWithinLength(dir, MAX_EXPORT_PATH_LENGTH)) return null
    // Re-read: anything the reader changed while the dialog was open (theme,
    // font, page budget) must not be rolled back by this stale snapshot.
    // The cleaned answer keeps that re-read from re-persisting a corrupt key.
    saveConfig({ ...restoreConfigAnswer(loadConfig(), configFallback()), exportDir: dir })
    return dir
  })

  /**
   * What copying the PDFs would actually cost, before anything is copied.
   *
   * Asking "also copy the PDFs?" without a number is asking the reader to
   * guess whether it is forty megabytes or thirty gigabytes, and the wrong
   * guess either fills a disk or leaves them without the files.  Statting a
   * few thousand files is a second or two; being surprised by the size lasts
   * longer.  Files that are no longer where the library thinks they are drop
   * out here, so the number is what will really be written.
   *
   * The target names are made here too, because two papers can easily own the
   * same filename and the second one must not overwrite the first.
   */
  ipcMain.handle('export:pdfPlan', async (_e, files: string[]) => {
    // Eight lanes bound concurrency, not the payload: an unbounded `files`
    // would still allocate a full `sizes` array, stat every path and build a
    // full `copies` reply on the main thread. Take a bounded prefix in the
    // order the caller supplied and report the rest, so the confirmation
    // dialog never quotes a plan that silently left files out.
    const plan = limitExportPlanFiles(Array.isArray(files) ? files : [])
    const planFiles = plan.files
    const allowed = await libraryPdfGuard()
    // Statting is read-only and can run a few at a time, but the answers are
    // put back in input order: the target names are handed out in that order,
    // and two papers with the same basename must keep their -2/-3 suffixes
    // stable whether the disk happened to answer fast or slowly.
    const sizes = await parallelInOrder(planFiles, PDF_PLAN_LANES, async (f) => {
      // A plan can hold 20,000 entries; `libraryPdfGuard`'s resolve/normalise
      // and `path.basename` are all linear in each path. Drop an oversized
      // member before that work, with the same `null` marker a failed stat
      // or an unregistered PDF already uses.
      if (!isWithinLength(f, MAX_EXPORT_PATH_LENGTH)) return null
      // Only library PDFs may be planned: a source that is not a registered
      // attachment (or inside pdfDir) is dropped rather than copied.
      if (!allowed(f)) return null
      try {
        return (await fsp.stat(f)).size
      } catch {
        return null
      }
    })
    // Claim the *generated* target, not the source basename. A real paper
    // called `a-2.pdf` used to be handed the same name that the first
    // duplicate of `a.pdf` generated, and `COPYFILE_EXCL` then renamed it on
    // disk behind the plan's back. Windows and macOS compare names without
    // case, so claims are folded the way `claimRenameTargets` folds them.
    const nextSuffix = new Map<string, number>()
    const taken = new Set<string>()
    const copies: { from: string; to: string }[] = []
    let bytes = 0
    for (let i = 0; i < planFiles.length; i++) {
      const size = sizes[i]
      // Zero is a valid size for an empty file; only the explicit null
      // marker drops a row. A stat double that answers NaN, Infinity or a
      // value JS cannot add exactly would otherwise poison the byte total
      // shown in the confirmation. Stop the running sum at the last
      // representable total rather than letting one answer take it past it.
      if (!exportStatSizeAllowed(size) || bytes > Number.MAX_SAFE_INTEGER - size) continue
      const f = planFiles[i]!
      const base = path.basename(f)
      const dot = base.lastIndexOf('.')
      const stem = dot > 0 ? base.slice(0, dot) : base
      const ext = dot > 0 ? base.slice(dot) : ''
      const folded = base.toLowerCase()
      const nameFor = (k: number) => (k ? `${stem}-${k + 1}${ext}` : base)
      let n = nextSuffix.get(folded) ?? 0
      let name = nameFor(n)
      // The ladder advances past names already handed out, including ones a
      // real paper supplied. It terminates because `taken` is bounded by the
      // plan itself, and `nextSuffix` keeps each basename from restarting.
      let hops = 0
      while (taken.has(name.toLowerCase()) && hops++ < planFiles.length) name = nameFor(++n)
      // `taken` holds at most one name per plan row, so a legal ladder never
      // needs more hops than the plan itself. A colliding `nameFor` must not
      // turn one row into an unbounded main-process loop. [推断]
      if (taken.has(name.toLowerCase())) continue
      nextSuffix.set(folded, n)
      taken.add(name.toLowerCase())
      copies.push({ from: f, to: `pdf/${name}` })
      bytes += size
    }
    return { copies, bytes, overflow: plan.overflow }
  })

  /** A run of thousands of copies is long enough that stopping it is a real
   *  need. It is a flag, not an AbortController: the loop already gives the
   *  event loop a turn every few copies, which is exactly when this invoke
   *  gets delivered. Everything already copied stays in the folder. */
  ipcMain.handle('export:leaveCancel', () => {
    for (const run of activeLeaveRuns) run.stopped = true
    return { ok: activeLeaveRuns.size > 0 }
  })

  /**
   * The way out: every kind of data in the library, written in one go.
   *
   * It lives in the main process because it is thousands of files, and a
   * renderer that dies halfway through leaves a half-copied folder behind
   * with no record of how far it got.  Each PDF is copied on its own: one
   * unreadable file is a line in the summary, not the end of the run — the
   * reader is leaving, and "three of your five thousand papers failed" is
   * something they can act on where "nothing was exported" is not.
   */
  ipcMain.handle(
    'export:leave',
    async (
      _e,
      dir: string,
      files: { name: string; text: string }[],
      copies: { from: string; to: string }[]
    ) => {
      // The renderer's publisher already quantises this bar to twenty steps.
      // Sending every fiftieth PDF across the process boundary only paid for
      // structured clones that the receiving end threw away. The two halves
      // use the same predicate, so a beat React would have shown is never
      // dropped. `files` and `done` beats own the phase shown on the bar and
      // its retirement, so they always pass and become the new baseline;
      // gating them would leave a cancelled run's bar on screen forever.
      const leaveProgressSender = createProgressSender<LeaveProgress>(runProgressShouldPublish)
      const say = (p: LeaveProgress) => {
        if (p.phase === 'pdf' && !leaveProgressSender.shouldSend(p)) return
        if (p.phase !== 'pdf') leaveProgressSender.accept(p)
        safeSend(() => getWin()?.webContents.send('leave:progress', p), (e) => {
          // The window went away; what is on disk is still the truth.
          console.warn('[mendeley-ng] export progress had no receiver:', String(e))
        })
      }
      // Each in-flight run owns a copy pool and a whole-library plan. An
      // invoke outlives its renderer timeout, so the identity set needs the
      // same waiting ceiling the other bounded queues have; the `done` beat
      // still retires the bar on this refusal path.
      if (queueAtCeiling(activeLeaveRuns.size, DEFAULT_WORK_QUEUE_LIMIT)) {
        say({ phase: 'done', done: 0, total: 0, bytes: 0 })
        return { error: '导出任务过多，请等待当前导出结束后重试。' }
      }
      const run = { stopped: false }
      activeLeaveRuns.add(run)
      // The `done` beat owns the bar's retirement, so it has to be reachable
      // from every exit — a refused payload and a throw between the `files`
      // and `pdf` beats included. Its counters live outside the try for that.
      let bytes = 0
      let done = 0
      let retireTotal = 0
      try {
        // Four lanes bound concurrency, but not how many files, copies or
        // bytes the renderer can hand over. A prefix of somebody's "take
        // everything with me" folder would be worse than a refusal, so an
        // oversized payload gets the same visible `{ error }` verdict as any
        // other failed export.
        if (!isWithinExportPayloadCaps(dir, files, copies)) {
          say({ phase: 'done', done, total: retireTotal, bytes })
          return { error: '导出内容超出上限，请缩小导出范围后重试。' }
        }
        // Every name below is renderer-supplied.  Joining one straight onto
        // the chosen folder lets `../` or an absolute path write outside it,
        // so resolve every destination first and refuse the whole run if any
        // single name is not inside the folder the reader picked.
        const root = path.resolve(dir)
        const safeFiles = files.map((f) => {
          const abs = resolveInside(root, f?.name)
          if (!abs || typeof f?.text !== 'string') throw new Error(`不安全的导出文件名: ${String(f?.name)}`)
          return { name: f.name, text: f.text, abs }
        })
        const allowed = await libraryPdfGuard()
        retireTotal = copies.length
        const safeCopies = copies.map((c) => {
          const abs = resolveInside(root, c?.to)
          if (!abs || typeof c?.from !== 'string') throw new Error(`不安全的 PDF 目标名: ${String(c?.to)}`)
          // The destination is resolved above; the source is checked here.
          // A renderer-supplied `c.from` must be a library PDF, not an
          // arbitrary path the page wants copied into the export folder.
          if (!allowed(c.from)) throw new Error(`不安全的 PDF 源: ${String(c.from)}`)
          return { from: c.from, to: c.to, abs }
        })
        await fsp.mkdir(root, { recursive: true })
        say({ phase: 'files', done: 0, total: safeFiles.length, bytes: 0 })
        await parallelInOrder(safeFiles, LEAVE_WRITE_LANES, (f) =>
          fsp.writeFile(f.abs, f.text, 'utf8')
        )
        say({ phase: 'files', done: safeFiles.length, total: safeFiles.length, bytes: 0 })

        // A bounded diagnostic sample with an honest total: shipping every
        // failure across IPC is wasteful, but quoting the sample's length as
        // the failure count is a lie about how much actually made it out.
        const failedSample = makeSkipSample<{ from: string; error: string }>()

        /** One PDF's whole job: copy without overwriting, then measure it.
         *  A failed file is an answer, not a rejection, so the other lanes
         *  keep going. The suffix loop is safe under concurrency because
         *  COPYFILE_EXCL makes claiming a name atomic. */
        const copyOne = async (c: (typeof safeCopies)[number]) => {
          try {
            const ext = path.extname(c.abs)
            const stem = c.abs.slice(0, c.abs.length - ext.length)
            let to = c.abs
            let suffix = 1
            for (;;) {
              if (suffix > MAX_COPY_SUFFIX) {
                throw new Error(`导出文件名候选过多: ${String(c.to)}`)
              }
              try {
                await fsp.copyFile(c.from, to, fs.constants.COPYFILE_EXCL)
                break
              } catch (err) {
                if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
                suffix++
                to = `${stem}-${suffix}${ext}`
              }
            }
            let size = 0
            try {
              const statSize = (await fsp.stat(to)).size
              // export:pdfPlan refuses a stat double that answers NaN or
              // Infinity; this is the second stat on the same plan, and a
              // single NaN here poisons `bytes` for the whole progress line,
              // the done beat and the returned summary.
              if (exportStatSizeAllowed(statSize)) size = statSize
            } catch {
              /* the size is only for the progress line */
            }
            return { size }
          } catch (e) {
            return { size: 0, error: ipcErrorText(e) }
          }
        }

        if (safeCopies.length) {
          await fsp.mkdir(path.join(root, 'pdf'), { recursive: true })
          // The bar and its stop button must appear for a short run too:
          // forty large PDFs can take longer than five hundred small ones,
          // and the next progress ping is not until the fiftieth copy.
          say({ phase: 'pdf', done: 0, total: safeCopies.length, bytes: 0 })
        }
        // Batches, not one long chain: a serial await for five thousand PDFs
        // pays every disk round trip end to end, while an unbounded
        // Promise.all would hold five thousand copy handles at once. Results
        // are folded back in input order, so `done`, `bytes`, `failed` and
        // the progress line describe the same prefix of the plan.
        for (let i = 0; i < safeCopies.length; i += LEAVE_COPY_LANES) {
          if (run.stopped) break
          const batch = safeCopies.slice(i, i + LEAVE_COPY_LANES)
          const answers = await Promise.all(batch.map(copyOne))
          for (let k = 0; k < answers.length; k++) {
            const c = batch[k]!
            const a = answers[k]!
            // The sum describes the same prefix as `done`, so an
            // unrepresentable size is left out of the number rather than
            // making every later progress beat inexact.
            if (Number.MAX_SAFE_INTEGER - bytes >= a.size) bytes += a.size
            // The name is one of the export plan's `from` paths, allowed up
            // to MAX_EXPORT_PATH_LENGTH at the payload door. Every other
            // diagnostic sample clamps its name to a one-line string before
            // crossing IPC; the renderer only reads `failed.length`, so the
            // extra 3.5 KB per row was pure structured-clone residency.
            if (a.error) recordSkipSample(failedSample, { from: boundedSkipSampleName(c.from), error: a.error }, MAX_LEAVE_FAILED_SAMPLE)
            done++
            // every fiftieth, plus the last: five thousand sends would cost
            // more than the copying, and nothing in between is worth seeing
            if (done % 50 === 0 || done === safeCopies.length) {
              say({ phase: 'pdf', done, total: safeCopies.length, bytes })
            }
          }
          // The event loop's turn is what delivers the presses and the
          // progress above. A chain of resolved copy promises without it
          // still runs to completion before any other callback gets a turn.
          if (done % LEAVE_YIELD_EVERY === 0) {
            await new Promise((r) => setImmediate(r))
          }
        }
        say({ phase: 'done', done, total: safeCopies.length, bytes })
        return {
          dir,
          files: safeFiles.map((f) => f.name),
          copied: done - failedSample.total,
          failed: failedSample.rows,
          failedTotal: failedSample.total,
          bytes,
          cancelled: run.stopped && done < safeCopies.length
        }
      } catch (e) {
        // A write failure in the `files` pool used to reject straight out of
        // the try: no `done` beat, so the bar stayed on screen forever, and
        // no count of what had already landed. The sender lets this beat pass
        // by design; quote the prefix we reached and then report the error.
        say({ phase: 'done', done, total: retireTotal, bytes })
        return { error: ipcErrorText(e) }
      } finally {
        // A run that finished while another one started must not clear the
        // newer run's cancel target. Delete by identity, not by slot.
        activeLeaveRuns.delete(run)
      }
    }
  )

  ipcMain.handle('dialog:importToken', async () => {
    if (!getWin()) return null
    const r = await dialog.showOpenDialog(getWin()!, {
      properties: ['openFile'],
      // The button that opens this dialog says "authorization file" in both
      // languages. Naming the file type after an internal credential file
      // put developer vocabulary into a native dialog and contradicted it.
      // The technical name still belongs in the guide's "technical details"
      // fold, where a reader has explicitly asked to see it.
      filters: [{ name: 'Authorization file (JSON)', extensions: ['json'] }]
    })
    if (r.canceled || !r.filePaths[0]) return null
    const tokenPath = r.filePaths[0]
    // Fourth OS-dialog answer in this file: the two folder pickers, the save
    // dialog and `export:pdfPlan` already bound their paths before the first
    // stat/join. `importTokenFrom` does synchronous statSync + readFileSync
    // on the main process, so the picker's answer needs the same domain.
    if (!isWithinLength(tokenPath, MAX_EXPORT_PATH_LENGTH)) return null
    try {
      const got = importTokenFrom(tokenPath)
      resetClient(got.path, got.tok)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: ipcErrorText(e) }
    }
  })

  /**
   * The other way to end up with a token, and the one the guide now points
   * at: type the two values from the registration in, sign in once in a
   * window the app opens, and the token is written where the app looks for
   * it.  Kept next to `dialog:importToken` because the two are the same
   * question — how does a token get here — answered two ways.
   */
  ipcMain.handle('auth:authorize', async (_e, clientId: string, clientSecret: string) => {
    // The two values are pasted into the first-run form. Refuse a huge paste
    // before an authorization window is opened and a URL is built from it.
    if (!isCloudCredentialAllowed(clientId, clientSecret)) {
      return { ok: false, error: CLOUD_INPUT_REFUSED }
    }
    try {
      return await authorize(clientId, clientSecret)
    } catch (e) {
      return { ok: false, error: ipcErrorText(e) }
    }
  })

  /**
   * Exports are the one place where a file has to land where the reader said,
   * not wherever the browser keeps downloads: the second export used to arrive
   * as "library (1).bib" and nobody had asked for that.  The folder is
   * remembered so the next export starts where the last one ended.
   *
   * Cancelling is a normal outcome, not a failure — it must not raise a banner.
   */
  ipcMain.handle(
    'dialog:saveText',
    async (_e, name: string, text: string, kind: string, ext: string, title?: string) => {
      if (!getWin()) return { canceled: true }
      // Every argument here has a bound now (basename, extension regex,
      // dialog label, filter name). The text is the largest string crossing
      // this channel; `clipboard:write` and `export:leave` already answer
      // with the same MAX_EXPORT_TEXT. Refuse before the dialog opens: asking
      // where to save a file we will not write is a worse answer than a line
      // explaining the limit.
      if (!isWithinLength(text, MAX_EXPORT_TEXT)) return { error: EXPORT_TEXT_TOO_LARGE }
      const cfg = loadConfig()
      // `cfg.exportDir` is a config read answer, not a renderer argument:
      // keep it in the same path domain before path.join copies it into the
      // native dialog's defaultPath. An invalid value falls back to Downloads.
      if (!isWithinLength(cfg.exportDir, MAX_EXPORT_PATH_LENGTH)) cfg.exportDir = ''
      // Both come from the renderer.  Neither is a path the dialog has to
      // honour: keep only a filename for the starting point and an ordinary
      // alphanumeric suffix for the filter.
      // path.basename on POSIX does not treat `\` as a separator, so a
      // Windows-style name would survive whole as the suggested filename.
      // `name` was the one argument here with no bound: String(), a global
      // replace, basename and path.join each made another copy of it before
      // the OS dialog saw the defaultPath. Fall back to the ordinary name
      // rather than refusing the whole export over a suggested filename.
      const nameText = isWithinLength(name, MAX_EXPORT_PATH_LENGTH) ? String(name ?? '') : ''
      const safeName = path.basename(nameText.replace(/\\/g, '/')) || 'export.txt'
      const safeExt = /^[a-z0-9]{1,8}$/i.test(String(ext ?? '')) ? String(ext) : 'txt'
      // `kind` is displayed twice: the title's fallback sentence and the
      // native filter's name. It was the one string here with no bound, so a
      // bad value went straight to the OS dialog.
      const safeKind = dialogLabel(kind, '文件')
      const r = await dialog.showSaveDialog(getWin()!, {
        title: dialogLabel(title, `导出为 ${safeKind}`),
        defaultPath: path.join(cfg.exportDir || app.getPath('downloads'), safeName),
        filters: [{ name: safeKind, extensions: [safeExt] }],
        properties: ['showOverwriteConfirmation']
      })
      if (r.canceled || !r.filePath) return { canceled: true }
      // Same path domain as the three pickers: only the suggested name was
      // bounded here, while the chosen path went straight into writeFile.
      if (!isWithinLength(r.filePath, MAX_EXPORT_PATH_LENGTH)) return { error: CLOUD_INPUT_REFUSED }
      try {
        // A whole-library BibTeX can be several megabytes; a synchronous
        // write here froze the main process right after the dialog closed.
        await fsp.writeFile(r.filePath, text, 'utf8')
        // The third writer of a config path key: the two OS folder dialogs
        // already refuse an answer outside MAX_EXPORT_PATH_LENGTH, because
        // `config:set` bounds the very same field. Skip only the remembered
        // directory here; the file the OS dialog chose has already been
        // written, and refusing to return it would hide a successful export.
        try {
          const exportDirFromDialog = path.dirname(r.filePath)
          if (isWithinLength(exportDirFromDialog, MAX_EXPORT_PATH_LENGTH)) {
            saveConfig({ ...restoreConfigAnswer(loadConfig(), configFallback()), exportDir: exportDirFromDialog })
          }
        } catch (e) {
          // Remembering the folder is a side effect. saveConfig can fail on a
          // full disk or an unreadable config, and the file the dialog chose is
          // already on disk: answering { error } would show a failure banner
          // for a successful export and invite the reader to export again.
          console.warn('[mendeley-ng] could not remember the export folder:', e)
        }
        return { path: r.filePath }
      } catch (e) {
        return { error: ipcErrorText(e) }
      }
    }
  )

  ipcMain.handle('dialog:openFiles', async (_e, labels?: DialogFilterLabels) => {
    const referenceFormats = ['bib', 'bibtex', 'ris', 'xml', 'enw', 'txt']
    const options: Electron.OpenDialogOptions = {
      properties: ['openFile', 'multiSelections'],
      filters: [
        // One dialog for both kinds: a reader often has a .bib and the PDFs
        // it refers to in the same folder. The narrower filters are there so
        // a folder of hundreds of PDFs can still be narrowed to one kind.
        // The OS draws these words, so the renderer sends its own translated
        // ones instead of leaving an English interface with Chinese filters.
        { name: dialogLabel(labels?.all, '参考文献与 PDF'), extensions: [...referenceFormats, 'pdf'] },
        { name: dialogLabel(labels?.pdf, 'PDF'), extensions: ['pdf'] },
        { name: dialogLabel(labels?.references, '参考文献'), extensions: referenceFormats }
      ]
    }
    // The other four OS dialogs pass the main window as their parent. An
    // unparented picker can hide behind the window or outlive it; bind this
    // one too, and keep the no-window shape for launchers that have no win.
    const parent = getWin()
    const r = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    if (r.canceled || !r.filePaths.length) return { files: [], skipped: [], overflow: 0 }
    // A whole folder can be selected at once. The bound is a payload bound as
    // much as a time bound: the bytes of every accepted file cross IPC before
    // the first upload begins, so the answer also says how many are still
    // waiting and asks for them in a second, smaller dialog.
    const { paths, overflow } = limitPickedFilePaths(r.filePaths)
    // A picked folder of PDFs can be tens of megabytes in one dialog. Reading
    // them all with readFileSync froze the main process and the window behind
    // it before the first file even reached the renderer; a bare Promise.all
    // would instead hold every buffer in memory at once. Three lanes keep the
    // reads ordered for the import queue without either failure.
    // The three lanes share one byte budget. The stat happens before the read
    // and the reservation lands in the same microtask, so no two lanes can
    // both pass on the last bytes of the budget. See shared/importFileRules.ts.
    const pickedBudget = { used: 0 }
    const picked = await parallelInOrder(
      paths,
      PICKED_FILE_LANES,
      async (p): Promise<PickedImportFile | { skipped: string }> => {
        const name = path.basename(p)
        // limitPickedFilePaths bounds how many paths, not how long one is.
        // The three lanes stat and readFile each path, and the sibling
        // export plan already refuses an over-long one before path.basename.
        // Name it in `skipped` like any other unreadable picked file.
        if (p.length > MAX_EXPORT_PATH_LENGTH) return { skipped: name }
        try {
          let size: number
          try {
            size = (await fsp.stat(p)).size
          } catch {
            return { skipped: name }
          }
          const verdict = pickedSizeVerdict(size, pickedBudget.used, pickedFileByteCap(name))
          if (verdict === 'too-large' || verdict === 'over-budget') {
            console.warn('[import] picked file exceeds the byte budget:', name, verdict)
            return { skipped: name }
          }
          // A size that could not be believed does not reserve anything.
          // The read still has to be paid for: stat and read are two separate
          // IO calls, and a file that grows between them (or reports size 0
          // while producing bytes) used to cross IPC with no byte bound at
          // all. `reserved` is refunded when the answer is dropped, and only
          // the real delta is charged, so a stat that overestimated gives the
          // budget back to the other lanes. All of this arithmetic is done in
          // one turn after the read, like the reservation before it.
          let reserved = 0
          if (verdict === 'ok') {
            reserved = size
            pickedBudget.used += size
          }
          const cap = pickedFileByteCap(name)
          const chargeActualBytes = (actual: number): boolean => {
            if (actual > cap) return false
            const delta = actual - reserved
            if (pickedBudget.used + delta > MAX_PICKED_TOTAL_BYTES) return false
            pickedBudget.used += delta
            return true
          }
          const skipOversized = (): { skipped: string } => {
            pickedBudget.used -= reserved
            console.warn('[import] picked file exceeds the byte budget after reading:', name)
            return { skipped: name }
          }
          if (isPdfImportFileName(name)) {
            // A PDF's bytes are the upload. Reading it as UTF-8 would replace
            // every binary stream with replacement characters and the server
            // would receive a corrupt file.
            const raw = await fsp.readFile(p)
            if (!chargeActualBytes(raw.byteLength)) return skipOversized()
            const bytes = raw.buffer.slice(
              raw.byteOffset,
              raw.byteOffset + raw.byteLength
            ) as ArrayBuffer
            return { name, bytes }
          }
          const text = await fsp.readFile(p, 'utf-8')
          if (!chargeActualBytes(Buffer.byteLength(text, 'utf8'))) return skipOversized()
          return { name, text }
        } catch {
          // A file that vanished or cannot be read while the dialog was open
          // must not reject the whole handler: the rest of the picked files
          // still import. Its name goes back with the answer so the reader
          // knows which ones to check and pick again instead of assuming
          // everything they selected arrived.
          return { skipped: name }
        }
      }
    )
    const files: PickedImportFile[] = []
    const skipped: string[] = []
    for (const item of picked) {
      // The name in this answer is only a diagnostic: the picker's real file
      // name stays untouched. It crosses IPC into the import pane, so the
      // diagnostic sample applies the same one-line bound as the full-text
      // skips before it is pushed.
      if ('skipped' in item) skipped.push(boundedSkipSampleName(item.skipped))
      else files.push(item)
    }
    return { files, skipped, overflow }
  })

  ipcMain.handle('shell:openExternal', async (_e, url: string) => {
    // Only a web address may reach the OS shell.  A renderer that asked for
    // `file:`, `smb:` or a custom protocol handler must not be able to turn
    // an IPC call into launching something off the local disk.
    if (!isSafeExternalUrl(url)) return { ok: false, error: 'unsupported url scheme' }
    // openExternal is a promise.  Dropping it used to report success even when
    // the OS refused the link, and left the rejection unhandled in the main
    // process; the renderer only ever sees the outcome after it has settled.
    try {
      await shell.openExternal(url)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: ipcErrorText(e) }
    }
  })

  // Sometimes the file itself is the thing to work on: rename it, move it, or
  // read it in an external reader.  Both go through shell rather than child
  // processes, so the file manager and the default PDF handler are the ones the
  // user already chose.
  ipcMain.handle('pdf:reveal', async (_e, p: string) => {
    // The guard resolves and normalises the path before it can refuse it, so
    // bound the string first with the same cap the export doors use.
    if (!p || !isWithinLength(p, MAX_EXPORT_PATH_LENGTH)) return { ok: false, error: 'no path' }
    // The same trust boundary as pdf:openExternal: a renderer-supplied path
    // must not turn "show in folder" into a way to locate an arbitrary file
    // on the machine. Only library PDFs may be revealed.
    const allowed = (await libraryPdfGuard())(p)
    if (!allowed) return { ok: false, error: 'path is not a library PDF' }
    // showItemInFolder answers void on every platform, and on most of them a
    // PDF that was moved or deleted makes it do nothing at all without an
    // exception. The channel used to answer { ok: true } in that case, so the
    // three "显示文件" buttons reported success while nothing happened. The
    // stat goes through libuv, and the OS error string still reaches the
    // shared classifier as a file failure, never the visible line itself.
    try {
      await fsp.access(p)
    } catch (e) {
      return { ok: false, error: ipcErrorText(e) }
    }
    try {
      shell.showItemInFolder(p)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: ipcErrorText(e) }
    }
  })

  ipcMain.handle('pdf:openExternal', async (_e, p: string) => {
    if (!p || !isWithinLength(p, MAX_EXPORT_PATH_LENGTH)) return { ok: false, error: 'no path' }
    // shell.openPath launches the file with the reader's default program, so
    // this channel must not become a way to run an arbitrary path the page
    // supplied.  The same rule as the mendeley:// protocol applies.
    const allowed = (await libraryPdfGuard())(p)
    if (!allowed) return { ok: false, error: 'path is not a library PDF' }
    // shell.openPath resolves to '' on success and to an error string on
    // failure; the renderer contract is {ok, error}, not a bare string.
    const err = await shell.openPath(p)
    // An OS error string is an external answer too: the other handlers in
    // this file already format their { error } through the shared cap, so
    // the shell's own message gets the same 300-character bound.
    return err ? { ok: false, error: ipcErrorText(err) } : { ok: true }
  })
}
