import { BATCH_PROGRESS_STEPS } from '../../src/lib/budgets'
import { IpcTimeoutError, raceWithTimeout } from '../../src/lib/ipcTimeout'
import { BATCH_ITEM_TIMEOUT_MS } from '../../src/lib/timing'
import { parallelInOrder } from '../../src/lib/parallelInOrder'
import { createCitationCountWriteBatch } from '../../src/lib/citationCountBatch'
import { documentDoi } from '../../src/lib/documentSourceLinks'
import { progressEvery, shouldPublishProgress } from '../../shared/progressSteps'
import { safeSend } from '../../shared/safeSend'
import {
  CITATION_REFRESH_LANES,
  CITATION_REFRESH_MAX_DOCUMENTS,
  citationRefreshTargets,
  type CitationRefreshTarget
} from '../../shared/citationRefreshPlan'
import type {
  CitationCountChange,
  CitationCountEntry,
  CitationRefreshProgress,
  CitationRefreshResult
} from '../../shared/types'
import { recordCitationCountsBatch, loadCitationCounts } from './citationCounts'
import { fetchAnonymousCitationCounts, isCitationLookupDoi } from './citationCountSources'
import { crossrefCitationCount } from './lookup'
import { loadLibrarySnapshotAsync } from './store'
import { DEFAULT_WORK_QUEUE_LIMIT, queueAtCeiling, queueOverflowError } from '../../shared/workQueueCeiling'
import { FAILURE, ignoreFailure } from '../../shared/failures'

/**
 * One bounded refresh of the local citation-count table.
 *
 * A press in 更多 and the command-line pass enter through the same function,
 * so they cannot disagree about which papers are asked about, how many
 * requests are in flight, what is written, or what a stop means. Only the
 * caller's progress and change sinks differ: one goes to the window, the
 * other to the log.
 *
 * Nothing here writes to Mendeley. A source that did not answer leaves its
 * slot missing rather than claiming zero, and the next refresh can ask it
 * again.
 */

export interface CitationRefreshSinks {
  onProgress?: (progress: CitationRefreshProgress) => void
  /** One message per write batch. The reader draws the answer of a whole
   *  drain at once instead of once per paper. */
  onChanges?: (changes: readonly CitationCountChange[]) => void
  /** The single-paper shape, kept for callers that do not batch their push. */
  onChange?: (documentId: string, entries: CitationCountEntry[]) => void
}

interface ActiveCitationRefresh {
  stopped: boolean
  /** One entry per caller that joined the run; the CLI pass and the window
   *  press must both see its progress and its changes. */
  sinks: CitationRefreshSinks[]
  /** The last beat handed to `sinks`. A caller that joins halfway through a
   *  minutes-long run gets this one reading, so its bar does not start from
   *  an imagined zero. */
  lastProgress: CitationRefreshProgress
  promise: Promise<CitationRefreshResult>
}

let activeRefresh: ActiveCitationRefresh | null = null

/** Ask only for the slots the local table has not answered yet. Crossref's
 *  answer arrives with the same single-work route `meta:lookup` uses; the two
 *  anonymous services answer a DOI singleton. */
async function answersFor(
  target: CitationRefreshTarget,
  fetchedAt: string
): Promise<CitationCountEntry[]> {
  const missing = target.missingSources
  const anonymousSources = (['openalex', 'semantic-scholar'] as const)
    .filter((source): source is 'openalex' | 'semantic-scholar' => missing.includes(source))
  const [crossref, anonymous] = await Promise.all([
    missing.includes('crossref') ? crossrefCitationCount(target.doi) : Promise.resolve(undefined),
    anonymousSources.length
      ? fetchAnonymousCitationCounts(target.doi, fetchedAt, anonymousSources)
      : Promise.resolve<CitationCountEntry[]>([])
  ])
  const answers = [...anonymous]
  if (crossref !== undefined) {
    answers.push({ count: crossref, source: 'crossref', doi: target.doi, fetchedAt })
  }
  return answers
}

/** Through the libuv door: this is the first read of a 12 MB table after a
 *  cold start, and the IPC handler used to parse it synchronously before the
 *  awaited count-table read and before the network pool even started. */
async function documentsWithDoi(): Promise<{ id: string; doi?: string | null }[]> {
  const out: { id: string; doi?: string | null }[] = []
  for (const document of (await loadLibrarySnapshotAsync())?.docs ?? []) {
    const doi = documentDoi(document)?.id
    if (doi && isCitationLookupDoi(doi)) out.push({ id: document.id, doi })
    // `citationRefreshTargets` stops at the same ceiling, but it only sees
    // the array after this whole read has materialised it. A hand-edited
    // library used to pay for every extra row twice: once here in the main
    // process and again in the plan that discarded it.
    if (out.length >= CITATION_REFRESH_MAX_DOCUMENTS) break
  }
  return out
}

/** Both reads are independent and both are on the libuv path: the library
 *  snapshot and the count table are asked for together, before any lane
 *  starts, instead of one blocking the other on the main thread. */
function readRefreshInputs() {
  return Promise.all([
    documentsWithDoi(), loadCitationCounts()
  ])
}

async function runRefresh(
  active: ActiveCitationRefresh,
  sinks: readonly CitationRefreshSinks[]
): Promise<CitationRefreshResult> {
  // A corrupt library or count table rejects here, before the first beat was
  // ever constructed. The renderer's timeout is the only thing that would
  // retire its bar, so give every sink the honest zero baseline on the way
  // out, then let the caller see the original error.
  const [docs, counts] = await readRefreshInputs().catch((error: unknown) => {
    for (const sink of sinks) {
      safeSend(() => sink.onProgress?.({ done: 0, total: 0, recorded: 0 }))
    }
    throw error
  })
  const targets = citationRefreshTargets(docs, counts)
  const every = progressEvery(targets.length, BATCH_PROGRESS_STEPS)
  const result: CitationRefreshResult = {
    done: 0, total: targets.length, recorded: 0, failed: 0, stopped: false
  }
  // A sink is a notification. Whether the window still exists, or whether a
  // log callback throws, cannot change `recorded`, `failed` or `done`: one
  // call sits inside the write batch's try and one in the worker's finally.
  const push = (send: () => void) => safeSend(send)
  // One safeSend per sink: a log callback that throws must not stop the
  // window's progress bar, and neither failure may change the answer.
  const each = (send: (sink: CitationRefreshSinks) => void) => {
    for (const sink of sinks) push(() => send(sink))
  }
  const initial: CitationRefreshProgress = { done: 0, total: result.total, recorded: 0 }
  active.lastProgress = initial
  each((s) => s.onProgress?.({ done: 0, total: result.total, recorded: 0 }))
  let publishedAt = -1
  const publish = () => {
    // The worker's finally and the post-drain tail can ask with the same
    // `done`. Remember the last beat so a stopped run does not push it twice
    // to every sink, and does not repaint the whole window for a duplicate.
    if (result.done === publishedAt) return
    if (shouldPublishProgress(result.done, result.total, every)) {
      publishedAt = result.done
      active.lastProgress = {
        done: result.done, total: result.total, recorded: result.recorded
      }
      each((s) => s.onProgress?.(active.lastProgress))
    }
  }
  // Six thousand papers used to mean six thousand whole-table writes and
  // six thousand cross-process pushes. The write and its push now share one
  // drain boundary: the answers of a batch reached the disk together, so the
  // window can draw them together in one state update. A caller that still
  // wants the single-paper shape keeps it; a stop or a short library still
  // gets one last drain before the run answers.
  const writeBatch = createCitationCountWriteBatch(async (rows) => {
    try {
      const accepted = await recordCitationCountsBatch(rows)
      const changes: CitationCountChange[] = []
      for (const [docId, entries] of accepted) {
        result.recorded += entries.length
        changes.push({ docId, entries })
      }
      for (const sink of sinks) {
        if (sink.onChanges && changes.length) {
          push(() => sink.onChanges?.(changes))
        } else {
          for (const { docId, entries } of changes) {
            push(() => sink.onChange?.(docId, entries))
          }
        }
      }
    } catch (error) {
      // One bad batch is a bounded failure, not the end of the run. The
      // drain chain stays resolved so the answers behind it still land.
      result.failed += rows.length
      console.warn('[mendeley-ng] citation count table write failed:', String(error))
    }
  })
  await parallelInOrder(targets, CITATION_REFRESH_LANES, async (target) => {
    if (active.stopped) return
    try {
      const fetchedAt = new Date().toISOString()
      const answers = await raceWithTimeout(
        answersFor(target, fetchedAt),
        BATCH_ITEM_TIMEOUT_MS,
        () => new IpcTimeoutError(BATCH_ITEM_TIMEOUT_MS)
      )
      if (answers.length) await writeBatch.add(target.documentId, answers)
    } catch (error) {
      result.failed += 1
      console.warn('[mendeley-ng] citation count refresh failed:', String(error))
    } finally {
      result.done += 1
      // The last completion is published after the final drain, so the bar
      // retires on a recorded count that is already on disk.
      if (result.done < result.total) publish()
    }
  })
  await writeBatch.flush()
  if (result.done > 0) publish()
  result.stopped = active.stopped
  return result
}

/** One run at a time. A second press receives the answer of the run already
 *  in flight instead of starting duplicate requests over the same table. */
export function refreshCitationCounts(
  sinks: CitationRefreshSinks = {}
): Promise<CitationRefreshResult> {
  if (activeRefresh) {
    const inFlight = activeRefresh
    // Joining a run is not the same as starting one: the second caller still
    // owes its own progress and change sinks to the reader it answers. A run
    // over 6,000 papers can last minutes, and every beat walks the whole
    // array, so repeated presses get the answer of the in-flight run without
    // leaving an unbounded number of live sink closures behind.
    if (!queueAtCeiling(activeRefresh.sinks.length, DEFAULT_WORK_QUEUE_LIMIT)) {
      activeRefresh.sinks.push(sinks)
      // The run captured the sinks array by reference, so later beats reach
      // this caller too. The beats already sent cannot: replay the last one
      // for a caller joining after the run started. A caller that joins
      // before the first beat needs no replay and must not get a duplicate.
      if (inFlight.lastProgress.done > 0 || inFlight.lastProgress.total > 0) {
        safeSend(() => sinks.onProgress?.(inFlight.lastProgress))
      }
    } else {
      // Every other `queueAtCeiling` in the app refuses the new request as a
      // rejected promise. Joining past the ceiling used to answer a *successful*
      // result whose progress and change sinks were silently dropped: the
      // reader's bar jumped to the terminal beat with no failure line to retry.
      const refused = Promise.reject(queueOverflowError('citation-count-refresh'))
      // An unawaited joiner (the CLI owns no window) must not leave the
      // refusal as an unhandled rejection in the main process. Attaching an
      // arm changes nothing for a caller that awaits `refused`: it still sees
      // the original error, exactly like the arm on active.promise below.
      void refused.catch((e) => ignoreFailure(FAILURE.citationRefreshTail, e))
      return refused
    }
    return activeRefresh.promise
  }
  const active: ActiveCitationRefresh = {
    stopped: false,
    sinks: [sinks],
    lastProgress: { done: 0, total: 0, recorded: 0 },
    promise: Promise.resolve({ done: 0, total: 0, recorded: 0, failed: 0, stopped: false })
  }
  active.promise = runRefresh(active, active.sinks).finally(() => {
    if (activeRefresh === active) activeRefresh = null
  })
  // `finally` derives a second promise, and this one is both stored on the
  // active run and handed to every joiner. Give the rejection an owned arm so
  // a fire-and-forget caller cannot leave it unhandled. Attaching an arm does
  // not change the answer: a caller that awaits `active.promise` still sees
  // the original error and reports it in the reader's language.
  void active.promise.catch((e) => ignoreFailure(FAILURE.citationRefreshTail, e))
  activeRefresh = active
  return active.promise
}

/** In-flight requests are allowed to finish; no new paper is claimed after
 *  the press. The answers that already landed stay in the local table. */
export function stopCitationRefresh(): boolean {
  if (!activeRefresh) return false
  activeRefresh.stopped = true
  return true
}
