import type { Doc, Library } from '../../shared/types'
import { localCacheAnswer } from './actionAnswer'
import type { TimeoutClock } from './ipcTimeout'
import { IPC_STATUS_TIMEOUT_MS } from './timing'

/**
 * The one read behind "bring the PDFs down after a sync" that still had no
 * ceiling.
 *
 * Both sync paths hand the rows the main process just wrote to
 * `fetchMissingPdfsAfterSync`, so the whole library is not cloned across the
 * boundary a second time. The fallback `library:load` stays for a pull that
 * reports no rows at all. That fallback was the last bare `await
 * window.api.loadLibrary()` in the renderer: every other local cache read
 * goes through `localCacheAnswer` or `raceWithTimeout` with a named ceiling.
 * A busy main thread, a hung file read behind a permission prompt or a lost
 * channel left it pending forever. `syncAfterAuthorization` and the quiet
 * launch pull both awaited the same function, so the reader saw neither a
 * failure line nor a single downloaded PDF, and had nothing to retry.
 *
 * The answer is split so the shape decision and the ceiling are both pure and
 * testable: `missingPdfNeedsSnapshot` keeps the no-rows-only rule,
 * `missingPdfDocsFromSnapshot` owns the three shapes of `library:load`, and
 * `readMissingPdfLibrary` turns a never-answering channel into a neutral
 * local failure instead of a network one. The quiet launch pull deliberately
 * stays quiet; a pull the reader asked for gets a line they can act on.
 *
 * No React, no Electron, no DOM. The clock is injected so the timeout branch
 * can be tested without waiting eight seconds.
 */

export type MissingPdfSnapshot = Library | { error: string } | null

/** One status-read's worth of room, the same ceiling as the other local reads. */
export const MISSING_PDF_READ_TIMEOUT_MS = IPC_STATUS_TIMEOUT_MS

/** The pull carries the rows unless it reported none; an empty array is an
 *  answer, not a reason to clone the library again. */
export function missingPdfNeedsSnapshot(docs: Doc[] | null | undefined): boolean {
  return docs === null || docs === undefined
}

/** An error answer, a missing answer or a damaged docs field is an empty
 *  plan, never an exception in the download pool. */
export function missingPdfDocsFromSnapshot(snapshot: MissingPdfSnapshot): Doc[] {
  if (snapshot === null || snapshot === undefined) return []
  if ('error' in snapshot) return []
  return Array.isArray(snapshot.docs) ? snapshot.docs : []
}

/** The quiet startup pull must not put a banner over an unattended window. */
export function shouldReportMissingPdfReadFailure(quiet: boolean): boolean {
  return !quiet
}

export interface MissingPdfReadAnswer {
  docs: Doc[]
  /** A neutral local failure, or null when the snapshot arrived. */
  failure: unknown | null
}

/** A bounded fallback read. The invoke cannot be cancelled, but
 *  `raceWithTimeout` keeps a handler on the losing promise, so a late
 *  answer is neither an unhandled rejection nor a second download plan. */
export async function readMissingPdfLibrary(
  work: Promise<MissingPdfSnapshot>,
  ms: number = MISSING_PDF_READ_TIMEOUT_MS,
  clock?: TimeoutClock
): Promise<MissingPdfReadAnswer> {
  try {
    const snapshot = await localCacheAnswer(work, ms, clock)
    return { docs: missingPdfDocsFromSnapshot(snapshot), failure: null }
  } catch (e) {
    return { docs: [], failure: e }
  }
}
