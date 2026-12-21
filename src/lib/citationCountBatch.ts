import type { CitationCountEntry } from '../../shared/types'

/**
 * Coalesce the writes of one bounded citation-count refresh.
 *
 * A full-library pass can ask about `CITATION_REFRESH_MAX_DOCUMENTS` papers.
 * Each answer used to go through `recordCitationCounts` on its own, and that
 * channel reads, stringifies and atomically renames the whole
 * `citationCounts.json` at the head of its write queue: six thousand reads
 * and six thousand writes of a table that grows with every answer, with the
 * stringify on the main thread. `SKIP_JSON_WRITE` only helps when the same
 * answer arrives twice; it cannot help six thousand distinct papers.
 *
 * The refresh still asks on three lanes and still pushes one change per
 * paper, because the renderer's column and details pane read those pushes.
 * Only the destination write is coalesced: up to `CITATION_WRITE_BATCH_SIZE`
 * answers are merged into one queued read-modify-write, in arrival order,
 * and the caller drains the last partial batch before the run answers.
 * Drains are chained so two lanes reaching the boundary at once cannot
 * interleave two transforms over the same file.
 *
 * Pure: no fs, no clock, no IPC. The caller owns the drain and its failure
 * door, so a failed batch cannot strand the rows collected after it.
 */

/** Eight waves of the three-lane pool, also the size of one progress step. */
export const CITATION_WRITE_BATCH_SIZE = 24

export interface CitationCountWriteRow {
  docId: string
  entries: readonly CitationCountEntry[]
}

export interface CitationCountWriteBatch {
  /** Collect one paper's answers; drains once the batch is full. */
  add: (docId: string, entries: readonly CitationCountEntry[]) => Promise<void>
  /** Write whatever is left. Safe to call with nothing pending. */
  flush: () => Promise<void>
  /** How many transforms the caller was asked to perform. */
  drains: () => number
}

export function createCitationCountWriteBatch(
  drain: (rows: readonly CitationCountWriteRow[]) => Promise<void>,
  size: number = CITATION_WRITE_BATCH_SIZE
): CitationCountWriteBatch {
  const limit = Number.isFinite(size) && size > 0 ? Math.max(1, Math.floor(size)) : CITATION_WRITE_BATCH_SIZE
  let pending: CitationCountWriteRow[] = []
  let chain: Promise<void> = Promise.resolve()
  let count = 0
  const drainNow = (): Promise<void> => {
    if (!pending.length) return chain
    const rows = pending
    pending = []
    count += 1
    // A drain that rejects has already been reported by its caller. Keeping
    // the chain resolved lets the answers collected afterwards still land.
    chain = chain.then(() => drain(rows)).catch(() => undefined)
    return chain
  }
  return {
    add: async (docId, entries) => {
      if (!entries.length) return
      pending.push({ docId, entries: [...entries] })
      if (pending.length >= limit) await drainNow()
    },
    flush: () => drainNow(),
    drains: () => count
  }
}
