/**
 * One restore answer against the row the window is holding now.
 *
 * `trash:restore` answers with a whole document: main reads a fresh snapshot
 * in its write queue, spreads the cloud's restore verdict over the row it
 * found, matches an offline PDF by title and hands the result back. That row
 * is up to thirty seconds old by the time it reaches the renderer. The bin's
 * own `restoreTrashed` used to spread it over the current row in a `some` /
 * `map` pair, with no surface door on the success branch: an answer from a
 * bin the reader had already left still changed the library and the view
 * that replaced it, and even an answer identical to the current row built a
 * new `docs` array and a new row object, re-running the id index, the search
 * haystack, the sort and the whole window's render over the entire library.
 *
 * `patchedRow` is the rule main already uses for a PATCH reply: the current
 * row's fields stand unless the answer carries a different value, and an
 * unchanged row is handed back by identity. `applyRestoredDocs` is the batch
 * counterpart for undo; a single restore is the same rule with one entry but
 * needs the identity check to skip the commit and one `findIndex` instead of
 * a full-table scan followed by another full-table map. The caller pairs the
 * merge with `trashAnswerScope.mayReport(from)`, the door its failure line
 * already had, so a late answer cannot reach a surface the reader left.
 *
 * Pure: no React, no IPC, no clock.
 */
import { patchedRow } from '../../shared/patchedRow'
import type { Doc } from '../../shared/types'

/** Merge one answered row into the current table, appending it when the
 *  paper is genuinely new. Returns the very same array when nothing moved,
 *  so `setLib` can skip the whole-window commit. */
export function applyRestoreAnswer(docs: Doc[], back: Doc): Doc[] {
  const at = docs.findIndex((d) => d.id === back.id)
  if (at < 0) return [...docs, back]
  const row = patchedRow(docs[at], back)
  if (row === docs[at]) return docs
  const out = docs.slice()
  out[at] = row
  return out
}
