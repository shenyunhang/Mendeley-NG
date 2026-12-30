import { ipcMain } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { ensureClient } from '../library'
import { pdfNameFor } from '../pdfname'
import { matchPdfFiles, readPdfNamesStrict } from '../pdfindex'
import { ftCancel, ftClear, ftSearchAsync, warmFullTextMeta } from '../fulltext'
import { ftStatusAnswerAsync, indexAdded, indexAddedMany, startBuildAsync } from '../ftops'
import { DEFAULT_PDF_DIR, libraryDocById, loadConfig, loadLibrarySnapshotAsync, queueLibraryWrite } from '../store'
import { parallelInOrder } from '../../../src/lib/parallelInOrder'
import { DOWNLOAD_LANES } from '../../../src/lib/budgets'
import type { Doc } from '../../../shared/types'
import { createDownloadLimiter } from '../../../shared/downloadLanes'
import { claimRenameTargets } from '../../../shared/renameClaims'
import { reattachListingError } from '../../../shared/pdfNameListing'
import { reattachChanges, reattachProjection } from '../../../shared/reattachPlan'
import { reattachAnswerRows, type ReattachAnswerRow } from '../../../shared/reattachAnswerPlan'
import { writeUniquePdfAsync } from '../../../shared/uniquePdfPath'
import {
  CLOUD_INPUT_REFUSED,
  isCloudIdAllowed,
  isWithinLength,
  MAX_PDF_NAME_TEMPLATE,
  MAX_EXPORT_PATH_LENGTH,
  MAX_SEARCH_QUERY
} from '../../../shared/ipcInputCaps'
import { MAX_PDF_LISTING_ENTRIES } from '../../../shared/readBudget'
import { boundedSkipSampleName } from '../../../shared/skipSample'
import { settledWork, takeSettled } from '../../../shared/settledWork'
import {
  RENAME_CHECK_LANES,
  RENAME_YIELD_EVERY,
  renameProgressEvery,
  shouldReportRenameProgress,
  type RenameProgress
} from '../../../shared/renamePlan'
import { getWin } from '../window'
import { safeSend } from '../../../shared/safeSend'
import { createProgressSender, type ProgressSender } from '../../../shared/progressSender'
import { runProgressShouldPublish } from '../../../src/lib/runProgressPush'
import { DEFAULT_WORK_QUEUE_LIMIT, queueAtCeiling } from '../../../shared/workQueueCeiling'
import { ignoreFailure, FAILURE } from '../../../shared/failures'
import { ipcErrorText } from '../../../shared/errorAnswer'

type PdfDownloadResult =
  | { ok: false; error: string }
  | { ok: true; path: string; size: number }

const fsp = fs.promises
const RENAME_APPLY_LANES = 4

/** The rename steps that can be stopped, preview or apply. The two never
 *  overlap in the reader: the confirmation box sits between them. A renderer
 *  timeout cannot cancel an invoke, though, so a second handler really can
 *  start while the first is still in flight. One slot let that second run
 *  replace the first one's cancel target, leaving the old stat/rename pool
 *  with a stop button that could never reach it. A set of identity-owned
 *  runs keeps every in-flight pass stoppable; `phase` comes from the newest
 *  one, which is the bar the reader is looking at. The preview used to own
 *  no stop target at all, which made its library-sized stat pass the one
 *  long action in this window with no way out. */
type RenameRun = { stopped: boolean; phase: RenameProgress['phase'] }
const activeRenameRuns = new Set<RenameRun>()

/** Progress is pushed only on the step boundary the shared rule names, and
 *  the optional chain is the whole contract: a run that outlives the window
 *  has nobody to tell, which is not a failure of the run. The sender is owned
 *  by the run: a renderer timeout cannot cancel an invoke, so a second rename
 *  can begin while the first is still in flight, and one module-level sender
 *  would let the two runs take turns erasing each other's baseline. The
 *  predicate now includes the phase, so the `check` → `rename` switch and a
 *  terminal beat always land and become the new baseline. */
function sendRenameProgress(p: RenameProgress, sender: ProgressSender<RenameProgress>) {
  if (!sender.shouldSend(p)) return
  safeSend(() => getWin()?.webContents.send('rename:progress', p), (e) => {
    // The window closed while files were being checked; the original failure
    // belongs in the console, not in the run's answer.
    console.warn('[mendeley-ng] rename progress had no receiver:', String(e))
  })
}

export function registerFilesIpc() {
  registerFullTextIpc()

  /**
   * Rename every local PDF to the template, or say what it would do.
   * `apply: false` is a preview: renaming files on disk is not something to
   * discover the shape of by doing it.
   */
  ipcMain.handle(
    'pdf:rename',
    async (_e, template: string, apply: boolean) => {
      // `pdfNameFor` runs the template's split and several regex replacements
      // once per local PDF. A template is a handful of placeholders and
      // `pdfNameFor` truncates its output to 150 characters anyway, so an
      // oversized one is pure main-thread cost with the same answer.
      if (!isWithinLength(template, MAX_PDF_NAME_TEMPLATE)) {
        return { total: 0, renamed: 0, skipped: 0, sample: [], error: 'template too long' }
      }
      // `apply: false` is the preview and the only safe default. A renderer
      // timeout cannot cancel an invoke, and a truthy non-boolean at an IPC
      // boundary would otherwise walk straight into claimRenameTargets and
      // fsp.rename on disk; `library:sync` and `updater:check` already use
      // the same `=== true` shape for their optional booleans.
      const shouldApply = apply === true
      const run: RenameRun = {
        stopped: false,
        phase: shouldApply ? 'rename' : 'check'
      }
      // Every in-flight run holds a library-sized stat/rename pool and its
      // own progress sender. The identity set made them all stoppable, but
      // without a ceiling a stuck renderer could keep adding runs (each
      // invoke survives its own timeout) until the main process is saturated.
      if (queueAtCeiling(activeRenameRuns.size, DEFAULT_WORK_QUEUE_LIMIT)) {
        return { total: 0, renamed: 0, skipped: 0, sample: [], error: 'rename runs queue is full' }
      }
      activeRenameRuns.add(run)
      // One sender per run: a new template rename starts with no earlier bar
      // to compare against, and cannot retire the baseline of the run still
      // in flight (the renderer's timeout cannot cancel an invoke).
      const sender = createProgressSender<RenameProgress>(runProgressShouldPublish)
      sender.reset()
      try {
        // A template rename touches every PDF in the library. Stat and rename
        // used to be synchronous in one loop, so the main process could not
        // answer anything else for the length of the whole batch. The rows are
        // read-only here: never mutate what the snapshot returns.
        // Pool lanes bound how many renames happen at once, not how many
        // arrays of library size this run allocates. The read side already
        // names the largest legitimate library; take that same prefix before
        // `candidates`, `checked`, `plan`, `claims` and the touched map are
        // all built from it.
        const rows = ((await loadLibrarySnapshotAsync())?.docs ?? []).slice(0, MAX_PDF_LISTING_ENTRIES)
        const candidates = rows.filter((d) => d.localPdf)
        const checkTotal = candidates.length
        const checkEvery = renameProgressEvery(checkTotal)
        let checkDone = 0
        let checkReported = -1
        /** At most 64 pushes for the whole stat pass, plus a final one with
         *  the real total: one event per file would make the renderer spend
         *  its time on React renders instead of on the answer it is waiting
         *  for. */
        const reportCheck = (at: number) => {
          if (at <= checkReported || !shouldReportRenameProgress(at, checkTotal, checkEvery)) return
          checkReported = at
          sendRenameProgress({ phase: 'check', done: Math.min(at, checkTotal), total: checkTotal }, sender)
        }
        const checked = await parallelInOrder(candidates, RENAME_CHECK_LANES, async (d) => {
          if (run.stopped) return null
          let answer: { doc: Doc; from: string; to: string } | null = null
          const from = d.localPdf as string
          // `localPdf` is an answer from library.json, not a path the reader
          // just typed. `pdf:reveal`, `pdf:openExternal`, `export:pdfPlan`
          // and `dialog:saveText` all ask the same path door before any fs or
          // path call; the rename pass is the sibling that stat'd, joined and
          // normalised an unbounded string first. The attempt still counts in
          // `checkDone`, so the progress bar's real total stays honest.
          if (isWithinLength(from, MAX_EXPORT_PATH_LENGTH)) {
            try {
              await fsp.stat(from)
              const to = path.join(path.dirname(from), pdfNameFor(d, undefined, template))
              if (path.normalize(to) !== path.normalize(from)) answer = { doc: d, from, to }
            } catch {
              /* the file is gone; a plan must not promise to move it */
            }
          }
          checkDone++
          reportCheck(checkDone)
          // Yield on attempts, not on successes: a directory full of stale
          // paths otherwise lets no queued IPC or progress through.
          if (checkDone % RENAME_YIELD_EVERY === 0) await new Promise((r) => setImmediate(r))
          return answer
        })
        reportCheck(checkTotal)
        const plan = checked.filter((p): p is { doc: Doc; from: string; to: string } => !!p)
        // The preview text crosses IPC into the confirmation dialog's body.
        // `pdfNameFor` bounds the right-hand name to 150 characters, but the
        // left-hand basename came straight from library.json. Every other
        // diagnostic sample quotes a name through boundedSkipSampleName.
        const sample = plan.slice(0, 5).map((p) =>
          `${boundedSkipSampleName(path.basename(p.from))}  ->  ${boundedSkipSampleName(path.basename(p.to))}`)
        // A stop during the stat pass leaves no plan, so no confirmation is
        // shown and no file is moved. Both phases answer the same way.
        if (run.stopped) return { total: 0, renamed: 0, skipped: 0, sample: [], stopped: true }
        if (!shouldApply) return { total: plan.length, renamed: 0, skipped: 0, sample }

        // Decide the name claims before any IO. The targets left here are
        // pairwise distinct and are not another paper's current name, so a
        // bounded pool cannot have two workers see the same name as free. The
        // pool keeps the answers in the order they were asked, which makes the
        // counts and the touched map independent of disk timing.
        const { claims, skipped: claimedSkipped } = claimRenameTargets(plan, path.normalize)
        let renamed = 0
        let skipped = claimedSkipped
        /** id -> new path. Rows are replaced inside the queued write, never
         *  edited in place, so the read cache cannot be reached from here. */
        const touched = new Map<string, string>()
        const applyTotal = claims.length
        const applyEvery = renameProgressEvery(applyTotal)
        let applyDone = 0
        let applyReported = -1
        const reportApply = (at: number) => {
          if (at <= applyReported || !shouldReportRenameProgress(at, applyTotal, applyEvery)) return
          applyReported = at
          sendRenameProgress({ phase: 'rename', done: Math.min(at, applyTotal), total: applyTotal }, sender)
        }
        const results = await parallelInOrder(claims, RENAME_APPLY_LANES, async (p) => {
          // a name that appeared since the preview is left alone rather than
          // overwritten: two papers can legitimately want the same file name
          if (run.stopped) return null
          let moved: typeof p | null = null
          try {
            await fsp.stat(p.to)
          } catch {
            /* the name is free */
            try {
              await fsp.rename(p.from, p.to)
              moved = p
            } catch {
              /* the file could not be moved; the plan says so below */
            }
          }
          applyDone++
          reportApply(applyDone)
          return moved
        })
        reportApply(applyTotal)
        for (let i = 0; i < results.length; i++) {
          const p = results[i]
          if (p) {
            touched.set(p.doc.id, p.to)
            renamed++
          } else {
            skipped++
          }
          // Yield on attempts, not on successes: a batch where most names are
          // already taken otherwise lets no queued IPC or progress through.
          if ((i + 1) % RENAME_YIELD_EVERY === 0) {
            await new Promise((r) => setImmediate(r))
          }
        }
        // Decide the answer here, not after the final write: a stop that
        // lands while the rows are being committed stopped nothing that the
        // reader could still see.
        const wasStopped = run.stopped
        // Every result is applied even after a stop: the four workers already
        // in flight really did move those files on disk, and leaving their
        // rows at the old path would make the library disagree with the disk.
        if (renamed) {
          let moved: Doc[] = []
          await queueLibraryWrite((_lib, draft) => {
            // Only the papers that actually moved are touched. The old map +
            // filter walked the entire cached library twice per template rename,
            // once to find the rows and once to collect them for the index.
            moved = []
            for (const [id, to] of touched) {
              const row = draft.replaceDoc(id, (d) => ({ ...d, localPdf: to }))
              if (row) moved.push(row)
            }
            // The papers have moved, so the paths the index recorded for them
            // are now names that do not exist. The text is still the right text
            // — it came from the same file — but the entry is made to say where
            // it is now, or the next thing that compares the two decides a paper
            // changed because it moved, and reads a library's worth of PDFs to
            // find out that it did not.
          })
          void indexAddedMany(moved)
        }
        return { total: plan.length, renamed, skipped, sample, stopped: wasStopped }
      } finally {
        // Delete by identity: a newer run must keep its own cancel target.
        activeRenameRuns.delete(run)
      }
    }
  )

  /** Stop every rename step that is running right now, preview or apply. The
   *  stat and rename pools ask `run.stopped` before each item; the few files
   *  already in flight finish and are written back, so the library stays true
   *  to the disk. `ok: false` means there was nothing to stop rather than a
   *  failure; `phase` lets the caller name the newest step it stopped. */
  ipcMain.handle('pdf:renameCancel', () => {
    if (!activeRenameRuns.size) return { ok: false }
    let phase: RenameProgress['phase'] = 'check'
    for (const run of activeRenameRuns) {
      run.stopped = true
      phase = run.phase
    }
    return { ok: true, phase }
  })

  /** Re-match every local PDF against the current directory. Changing the
   *  directory used to trigger an incremental sync, which skips attachPdfs
   *  entirely when the cloud changed nothing — so the new directory was in
   *  the settings while the list still pointed at the old one. */
  ipcMain.handle('pdf:reattach', async () => {
    const cfg = loadConfig()
    const pdfDir = cfg.pdfDir || DEFAULT_PDF_DIR
    // Read the folder before entering the queue: its mutator is one
    // synchronous block at the queue head, and a readdirSync of thousands of
    // files there would hold every other write and progress event hostage.
    const listing = await readPdfNamesStrict(pdfDir)
    // Clearing every localPdf and rewriting the whole library on an empty
    // answer is only honest when the folder was really read. A permission
    // error, a dropped network share or a transient EACCES used to look like
    // "no PDFs here" and wiped thousands of good attachments on disk. Keep
    // the library untouched and name the problem to the renderer instead.
    const listingError = reattachListingError(listing)
    if (listingError) {
      console.warn('[pdf] reattach: cannot list', pdfDir, 'error' in listing ? listing.error : listingError)
      return { error: listingError }
    }
    const names = listing.names
    let rows: ReattachAnswerRow[] = []
    await queueLibraryWrite((lib, draft) => {
      // The matcher reads only title and year and writes only localPdf, plus
      // the id that names the cell. Projecting those four fields keeps the
      // read cache's rows untouched, and asking the
      // draft to replace just the changed cells lets a re-match that found
      // the same files leave the twelve-megabyte table alone entirely.
      const projection = reattachProjection(lib.docs)
      matchPdfFiles(projection, pdfDir, names)
      const changes = reattachChanges(lib.docs, projection)
      for (const [id, localPdf] of changes) {
        draft.replaceDoc(id, (d) => ({ ...d, localPdf }))
      }
      // The answer is the same change cells, not the whole table. Returning
      // `lib.docs` here structured-cloned twelve megabytes of fields the
      // renderer's narrow merge never reads, inside the invoke the caller
      // gives a timeout to finish. A re-match with no changes now answers
      // with an empty array and no serialization of the library at all.
      rows = reattachAnswerRows(changes)
    })
    return rows
  })

  /** One transfer per document, across every caller. App's batchDownload
   *  owns a gate for its own list, but PdfViewer calls this channel directly;
   *  without a per-doc lock the two can name the same PDF twice and leave the
   *  second copy orphaned while library.json points at whichever write won. */
  const downloadsInFlight = new Map<string, Promise<PdfDownloadResult>>()
  /** The two callers share one ceiling here, where their transfers meet.
   *  `DOWNLOAD_LANES` already names the batch gate's width; reusing it keeps
   *  the reader's direct channel from opening more transfers at once than a
   *  batch the reader started on purpose. */
  const downloadLimiter = createDownloadLimiter<PdfDownloadResult>(DOWNLOAD_LANES)
  const runPdfDownload = async (docId: string): Promise<PdfDownloadResult> => {
    try {
      // Resolve the local row before the network calls. If the library has no
      // document with this id, the bytes would land on disk with no record
      // able to open them — an orphan PDF. Refusing used to happen only after
      // two cloud round trips and a download of the entire file, so a stale
      // tab cost a full PDF transfer before it said "请先同步".
      const doc = libraryDocById(docId)
      if (!doc) return { ok: false, error: '本地库里没有这篇文献，请先同步' }
      const cfg = loadConfig()
      const dir = cfg.pdfDir || DEFAULT_PDF_DIR
      if (!isWithinLength(dir, MAX_EXPORT_PATH_LENGTH)) return { ok: false, error: CLOUD_INPUT_REFUSED }
      // Creating the folder is independent of the two cloud calls. Start it
      // with them, but hold the answer as a value: an early return must not
      // abandon a rejecting promise in the middle of a weak-network walk.
      const dirReady = settledWork(fsp.mkdir(dir, { recursive: true }))
      const c = ensureClient()
      const meta = await c.fileMeta(docId)
      if (!meta) return { ok: false, error: '云端没有这篇的附件' }
      const buf = await c.downloadFile(meta.id)
      // A 200 with an empty body is not a PDF: do not write a zero-byte file
      // or point localPdf at one.  Same guard as doc:importPdf.
      if (!buf.length) return { ok: false, error: '下载内容为空' }
      takeSettled(await dirReady)
      const wanted = pdfNameFor(doc, meta.file_name, cfg.pdfNameTemplate)
      // The write claims the free name atomically; a concurrent download that
      // won the race makes this one fall through to the next candidate.
      const dest = await writeUniquePdfAsync(dir, wanted, buf)
      // Every candidate name is taken: skip rather than overwrite a PDF.
      if (!dest) return { ok: false, error: '没有可用的文件名' }
      // Merge into the queue head, not the row read before the cloud calls:
      // a star, tag or folder edited while the download was in flight lives
      // in that fresh row, and replacing the whole row would drop it.
      let indexed: Doc | null = null
      await queueLibraryWrite((_lib, draft) => {
        // One indexed cell write; the fresh row is the one the index sees.
        indexed = draft.replaceDoc(docId, (d) => ({
          ...d,
          localPdf: dest,
          file_attached: true
        })) ?? null
      })
      // a paper pulled down from the cloud is as new to the index as one that
      // was imported; it has to be searchable for the same reason
      if (indexed) indexAdded(indexed)
      return { ok: true, path: dest, size: buf.length }
    } catch (e) {
      return { ok: false, error: ipcErrorText(e) }
    }
  }
  ipcMain.handle('pdf:download', (_e, docId: string) => {
    // This id is a key in the in-flight map as well as a cloud path segment.
    // An unbounded one would stay in memory until the download answered.
    if (!isCloudIdAllowed(docId)) return { ok: false, error: CLOUD_INPUT_REFUSED }
    const existing = downloadsInFlight.get(docId)
    if (existing) return existing
    const task = downloadLimiter.run(() => runPdfDownload(docId))
    // `runPdfDownload` turns its own failures into { ok: false, error }, but
    // the lane's waiting queue rejects with queueOverflowError before it is
    // ever called. Keep the declared PdfDownloadResult shape so
    // classifyActionFailure can explain the refusal instead of showing a
    // generic download error, and retire the in-flight slot on the answer
    // that is actually stored (the cleanup used to compare against `task`).
    const answer = task
      .catch((e) => ({ ok: false as const, error: ipcErrorText(e) }))
      .finally(() => {
        if (downloadsInFlight.get(docId) === answer) downloadsInFlight.delete(docId)
      })
      .catch((e) => {
        // The cleanup arm is the last link in a derived chain: if it ever
        // throws, that rejection has no owner and would reach the window's
        // global error banner as a second, unrelated line. Name it and keep
        // the declared PdfDownloadResult shape for classifyActionFailure.
        ignoreFailure(FAILURE.settledAnswerTail, e)
        return { ok: false as const, error: ipcErrorText(e) }
      })
    downloadsInFlight.set(docId, answer)
    return answer
  })

  // There is deliberately no channel that reads an arbitrary renderer-supplied
  // path: that would bypass shared/pathPolicy.ts entirely. PDFs are served
  // only through the mendeley:// scheme, which calls canServePdf first.
}

export function registerFullTextIpc() {
  // Full-text search.  Building the index reads every local PDF, which takes
  // minutes on a large library, so it is started on request and reports
  // progress rather than blocking an invoke for the whole run.
  // `ftops` names this channel as one of the callers that wake the identity
  // flight. Calling ftStatusAsync directly rebuilt a status on the same cold
  // tick as ft:cancel / ft:clear / a build's first answer, so four callers
  // sharing one snapshot still warmed the offset table four times.
  ipcMain.handle('ft:status', async () => ftStatusAnswerAsync())
  // All three commands now answer through one async door. Warm the offset
  // table through libuv first, or the first press after a cold start parses a
  // multi-megabyte file on the main thread inside the handler; the library
  // snapshot behind the answer used to be parsed synchronously as well.
  ipcMain.handle('ft:build', async (_e, rebuild?: boolean) => {
    await warmFullTextMeta()
    // `rebuild` is not a detail: it replaces the whole offset table and
    // retires every in-flight index chain. A truthy non-boolean at this IPC
    // boundary must not be able to ask for it.
    return startBuildAsync(rebuild === true)
  })
  // Stopping a build has to be its own call.  The build is answered
  // immediately and runs in the background, so "cancel" cannot arrive on the
  // same channel as the thing being cancelled.
  ipcMain.handle('ft:cancel', async () => {
    await warmFullTextMeta()
    ftCancel()
    return ftStatusAnswerAsync()
  })
  ipcMain.handle('ft:clear', async () => {
    await warmFullTextMeta()
    ftClear()
    return ftStatusAnswerAsync()
  })
  // The scan is driven across event-loop turns, so a slow phrase does not
  // keep config writes, reading positions and progress events waiting.
  ipcMain.handle('ft:search', (_e, q: string) =>
    isWithinLength(q, MAX_SEARCH_QUERY) ? ftSearchAsync(q) : []
  )
}
