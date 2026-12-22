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
import { loadLibrarySnapshot } from './store'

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

function documentsWithDoi(): { id: string; doi?: string | null }[] {
  const out: { id: string; doi?: string | null }[] = []
  for (const document of loadLibrarySnapshot()?.docs ?? []) {
    const doi = documentDoi(document)?.id
    if (doi && isCitationLookupDoi(doi)) out.push({ id: document.id, doi })
  }
  return out
}

async function runRefresh(
  active: ActiveCitationRefresh,
  sinks: CitationRefreshSinks
): Promise<CitationRefreshResult> {
  const targets = citationRefreshTargets(documentsWithDoi(), await loadCitationCounts())
  const every = progressEvery(targets.length, BATCH_PROGRESS_STEPS)
  const result: CitationRefreshResult = {
    done: 0, total: targets.length, recorded: 0, failed: 0, stopped: false
  }
  // A sink is a notification. Whether the window still exists, or whether a
  // log callback throws, cannot change `recorded`, `failed` or `done`: one
  // call sits inside the write batch's try and one in the worker's finally.
  const push = (send: () => void) => safeSend(send)
  push(() => sinks.onProgress?.({ done: 0, total: result.total, recorded: 0 }))
  const publish = () => {
    if (shouldPublishProgress(result.done, result.total, every)) {
      push(() => sinks.onProgress?.({
        done: result.done, total: result.total, recorded: result.recorded
      }))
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
      if (sinks.onChanges && changes.length) {
        push(() => sinks.onChanges?.(changes))
      } else {
        for (const { docId, entries } of changes) {
          push(() => sinks.onChange?.(docId, entries))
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
  if (activeRefresh) return activeRefresh.promise
  const active: ActiveCitationRefresh = {
    stopped: false,
    promise: Promise.resolve({ done: 0, total: 0, recorded: 0, failed: 0, stopped: false })
  }
  active.promise = runRefresh(active, sinks).finally(() => {
    if (activeRefresh === active) activeRefresh = null
  })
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
