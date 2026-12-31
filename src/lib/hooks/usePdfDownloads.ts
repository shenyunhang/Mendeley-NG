import { ignoreFailure, FAILURE } from '../../../shared/failures'
import { useRef, useState } from 'react'
import type { Doc } from '../../../shared/types'
import { createBatchGate } from '../batchGate'
import {
  BATCH_PROGRESS_STEPS, DOWNLOAD_FLUSH_EVERY, DOWNLOAD_LANES, STARTUP_DOWNLOAD_LANES
} from '../budgets'
import { createActionDeadline } from '../actionDeadline'
import { downloadRunBudgetMs } from '../downloadRunBudget'
import {
  ALL_HAVE_PDF_MESSAGE_VISIBLE_MS, BATCH_FAILED_MESSAGE_VISIBLE_MS,
  DOWNLOAD_STOPPED_MESSAGE_VISIBLE_MS, IPC_PDF_DOWNLOAD_TIMEOUT_MS
} from '../timing'
import { describeActionFailure, failureDetail, friendlyError } from '../actionFailure'
import { progressEvery } from '../importPdfBatch'
import { raceWithTimeout } from '../ipcTimeout'
import {
  missingPdfNeedsSnapshot, readMissingPdfLibrary, shouldReportMissingPdfReadFailure
} from '../missingPdfAnswer'
import { libraryDocsAnswer, mapDocumentSetAnswer } from '../../../shared/documentAnswers'
import { shouldPublishProgress } from '../../../shared/progressSteps'
import { LIBRARY } from '../view'
import type { useConfig } from './useConfig'
import type { useWindowSession } from './useWindowSession'
import type { useLibrary } from './useLibrary'
import type { useBatchFeedback } from './useBatchFeedback'

export function usePdfDownloads(
  { syncPdfsOnSync }: ReturnType<typeof useConfig>,
  { translator, setErr, view, setView }: ReturnType<typeof useWindowSession>,
  { setLib, sync: doSync, markToken }: ReturnType<typeof useLibrary>,
  { flashBatch, reportBatch }: ReturnType<typeof useBatchFeedback>
) {
  const needsPdf = (list: Doc[]) => list.filter((d) => d.file_attached && !d.localPdf)

  const dlStop = useRef(false)
  const dlRunning = useRef(createBatchGate())

  const dlPending = useRef(new Map<string, Doc>())

  const [dlRun, setDlRun] = useState<{ done: number; total: number; quiet: boolean } | null>(null)

  const [dlStopping, setDlStopping] = useState(false)
  const batchDownload = async (list: Doc[], quiet = false) => {
    if (!dlRunning.current.tryStart()) {
      if (!quiet) for (const d of list) {
        if (d.file_attached && !d.localPdf) dlPending.current.set(d.id, d)
      }
      return
    }
    try {
      const need = needsPdf(list)
      if (!need.length) {
        if (!quiet) flashBatch(translator('这些本地都已经有 PDF 了'), ALL_HAVE_PDF_MESSAGE_VISIBLE_MS)
        return
      }
      dlStop.current = false
      setDlStopping(false)
      setDlRun({ done: 0, total: need.length, quiet })
      const got = new Map<string, string>()
      const failed: string[] = []
      let done = 0
      const flush = () => {
        if (!got.size) return
        const g = new Map(got)
        got.clear()
        const landed = new Set(g.keys())
        setLib((l) =>
          libraryDocsAnswer(l, (docs) =>
            mapDocumentSetAnswer(docs, landed, (x) => {
              const p = g.get(x.id)!
              return x.localPdf === p ? x : { ...x, localPdf: p }
            })
          )
        )
      }
      const queue = need.slice()
      const lanes = Math.min(quiet ? STARTUP_DOWNLOAD_LANES : DOWNLOAD_LANES, queue.length)
      const deadline = createActionDeadline(
        downloadRunBudgetMs(need.length, lanes, IPC_PDF_DOWNLOAD_TIMEOUT_MS)
      )
      const every = progressEvery(need.length, BATCH_PROGRESS_STEPS)
      const work = async () => {
        for (;;) {
          deadline.check()
          const d = queue.shift()
          if (!d || dlStop.current) return
          try {
            const r = await raceWithTimeout(
              window.api.downloadPdf(d.id),
              IPC_PDF_DOWNLOAD_TIMEOUT_MS
            )
            if (!r.ok || !r.path) throw new Error(r.error ?? '下载失败')
            got.set(d.id, r.path)
          } catch (e) {
            // The banner only names the papers; the reason a particular
            // download failed still has to be recoverable from the console.
            console.warn('[mendeley-ng] downloadPdf:', failureDetail(e))
            failed.push(d.title || translator('(无标题)'))
          }
          if (deadline.expired()) return
          done++
          if (shouldPublishProgress(done, need.length, every)) {
            setDlRun({ done, total: need.length, quiet })
          }
          if (done % DOWNLOAD_FLUSH_EVERY === 0) flush()
        }
      }
      const pool = Promise.all(Array.from({ length: lanes }, work))
      try {
        await deadline.race(pool)
      } catch (e) {
        dlStop.current = true
        console.warn('[mendeley-ng] download run:', failureDetail(e))
        setDlRun(null)
        if (!quiet) flashBatch(describeActionFailure(e, translator), BATCH_FAILED_MESSAGE_VISIBLE_MS)
        return
      }
      flush()
      const stopped = dlStop.current
      setDlRun(null)
      const okN = need.length - failed.length - queue.length
      if (stopped) {
        if (!quiet) flashBatch(translator('已停止，下载了 {n} 篇', { n: okN }), DOWNLOAD_STOPPED_MESSAGE_VISIBLE_MS)
        return
      }
      // A launch nobody was told about does not announce its result. The bar
      // already showed the count and the stop button while it ran.
      if (!quiet) reportBatch('已下载', okN, failed)
    } catch (e) {
      if (!quiet) setErr(friendlyError(e, translator('下载 PDF'), translator))
    } finally {
      dlRunning.current.finish()
      setDlStopping(false)
      if (!dlStop.current && dlPending.current.size) {
        const next = [...dlPending.current.values()]
        dlPending.current.clear()
        queueMicrotask(() => { void batchDownload(next).catch((e) =>
          ignoreFailure(FAILURE.queuedPdfDownload, e)
        ) })
      }
    }
  }
  /**
   * Both a pull the reader asked for and the quiet launch pull bring the
   * library's files down when the switch is on. Metadata alone made
   * "云端有 PDF" look like a promise sync never kept.
   *
   * The list comes from the file the sync just wrote rather than from React
   * state, which has not necessarily committed by the time this runs.
   * `batchDownload` already owns the lanes, the progress bar, the stop button
   * and the failure-is-local policy; `quiet` only narrows the lanes, silences
   * the result banner and the two flashes, and keeps the bar visible so the
   * reader can still stop a download they did not ask for.
   */
  const fetchMissingPdfsAfterSync = async (quiet: boolean, syncedDocs?: Doc[]) => {
    if (!syncPdfsOnSync) return
    let docs: Doc[] = syncedDocs ?? []
    if (missingPdfNeedsSnapshot(syncedDocs)) {
      const answer = await readMissingPdfLibrary(window.api.loadLibrary())
      docs = answer.docs
      if (answer.failure !== null && shouldReportMissingPdfReadFailure(quiet)) {
        setErr(friendlyError(answer.failure, translator('读取本地文献库失败'), translator))
      }
    }
    const need = needsPdf(docs)
    if (need.length) await batchDownload(need, quiet)
  }
  const syncAndFetchPdfs = async (full = false) => {
    const r = await doSync(full)
    if (!r || 'error' in r) return
    await fetchMissingPdfsAfterSync(false, r.docs)
  }
  const syncAfterAuthorization = () => {
    markToken()
    if (view.kind !== 'reauthorize') return doSync()
    setView((current) => current === view ? LIBRARY : current)
    return syncAndFetchPdfs(view.full)
  }

  return {
    dlStop, dlPending, dlRun, dlStopping, setDlStopping, batchDownload,
    fetchMissingPdfsAfterSync, syncAndFetchPdfs, syncAfterAuthorization
  }
}
