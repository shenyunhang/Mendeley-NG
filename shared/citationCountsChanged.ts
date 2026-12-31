import type {
  CitationCountChange,
  CitationCountsChanged,
  CitationCountsTable
} from './types'
import { mergeCitationCountTable } from './citationCountsTable'

/**
 * The renderer's answer to one `citationCounts:changed` message.
 *
 * A bounded refresh writes up to `CITATION_WRITE_BATCH_SIZE` papers per drain.
 * It used to push one message per paper after that drain: six thousand papers
 * meant six thousand cross-process sends, six thousand `setCitationCounts`
 * updater calls and six thousand spreads of a table that grows as the run
 * goes on, even though the progress bar above it is capped at twenty beats
 * and the disk write is already coalesced. The column and the details pane
 * only need the answers that landed in that one drain, and they landed
 * together, so the drain boundary is the natural push boundary too.
 *
 * `changes` keeps the single-paper shape for `meta:lookup`, whose answer is
 * not part of a batch. Both shapes go through the same per-paper value rule
 * in `mergeCitationCountTable`, so a repeated answer is still not news and a
 * batch with nothing new hands the incoming table back for React's `Object.is`
 * bail-out.
 *
 * Pure: no React, no Electron, no clock. Only the shape of the push changed;
 * the chosen-source rule, the arrival order and the disk answer did not.
 */

/** The main process publishes one message per accepted drain of at most
 *  `MAX_CITATION_COUNTS_BATCH` rows; the renderer cannot import that
 *  main-process constant, so the same ceiling is answered here at the
 *  boundary. Taking a prefix keeps the arrival order that later answers
 *  rely on. [推断] */
const MAX_CITATION_CHANGES_PER_MESSAGE = 1024

/** Normalise either shape to the changes to apply, in arrival order. */
export function citationCountChanges(
  payload: CitationCountsChanged
): readonly CitationCountChange[] {
  // `citationCounts:changed` is a cross-process message typed as a union of
  // objects, but JSON has no types. `'changes' in payload` throws on null,
  // on a scalar and on an array, inside React's state updater where there is
  // no catch and no { error } answer. Refuse that shape at the boundary.
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return []
  if ('changes' in payload) {
    return Array.isArray(payload.changes)
      ? payload.changes.slice(0, MAX_CITATION_CHANGES_PER_MESSAGE)
      : []
  }
  return [payload]
}

/** Apply a whole message as one state update. */
export function applyCitationCountChanges(
  table: CitationCountsTable,
  payload: CitationCountsChanged
): CitationCountsTable {
  let next = table
  for (const row of citationCountChanges(payload)) {
    // An answer from an older or broken sender is not a reason to add a
    // nameless key to the table. The real channel validates its entries in
    // `acceptedRows`, so this is only the last shape check at the boundary.
    if (!row || typeof row.docId !== 'string' || !Array.isArray(row.entries)) continue
    next = mergeCitationCountTable(next, row.docId, row.entries)
  }
  return next
}
