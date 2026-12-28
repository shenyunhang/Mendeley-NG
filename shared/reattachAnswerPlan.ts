/**
 * The answer `pdf:reattach` sends back across the process boundary.
 *
 * `reattachPlan.ts` narrowed the write side: the matcher sees a four-field
 * projection and the queue replaces only the cells whose `localPdf` really
 * changed. The read side still answered with `rows = lib.docs`, so choosing
 * a PDF folder still structured-cloned all ~5,700 full rows, twelve megabytes
 * of annotations, identifiers and cloud fields, inside the very invoke the
 * renderer gives `IPC_LOCAL_WRITE_TIMEOUT_MS` to finish. All of it was
 * thrown away on arrival: `applyReattachAnswer` reads nothing but `id` and
 * `localPdf`, by id, and hands back the current rows otherwise.
 *
 * The change cells are already computed at the head of the write queue. This
 * module turns exactly those cells into the answer, so a re-match that found
 * the same files answers with an empty array instead of a whole library, and
 * one that moved a handful answers with a handful. Nothing else about the
 * contract moves: the listing-error answer, the narrow renderer merge and
 * the row order are unchanged.
 *
 * Deliberately pure: no Electron, no filesystem, no matcher, no clock.
 */

import { isDocIdAllowed, isWithinLength, MAX_EXPORT_PATH_LENGTH } from './ipcInputCaps'
import { MAX_PDF_LISTING_ENTRIES } from './readBudget'
import { reattachChanges, type ReattachLikeRow, type ReattachMatchRow } from './reattachPlan'

/** Exactly the fields the renderer's narrow answer owns, by id. */
export interface ReattachAnswerRow {
  id: string
  localPdf?: string
}

/**
 * The answer for a set of changed cells. The Map already preserves the order
 * of the cached rows, and a cleared attachment is a real `undefined` value
 * rather than a missing key, so the renderer can see that a row lost its PDF.
 */
export function reattachAnswerRows(
  changes: ReadonlyMap<string, string | undefined>
): ReattachAnswerRow[] {
  const rows: ReattachAnswerRow[] = []
  for (const [id, localPdf] of changes) {
    // These are the two fields the renderer narrows by, so they are the two
    // fields that must obey the local-id and path domains before crossing
    // IPC. `pdfindex.ts` only bounds `pdfDir`, and `librarySnapshotFromRaw`
    // only checks that `docs` is an array: an oversized or prototype-shaped
    // id cannot match a row on the other side, and an oversized `localPdf`
    // would be cloned back into React state for no reader action at all.
    if (!isDocIdAllowed(id)) continue
    if (localPdf !== undefined && !isWithinLength(localPdf, MAX_EXPORT_PATH_LENGTH)) continue
    // The two field domains are not a whole-answer ceiling. `changes` is one
    // cell per library row, and the narrow renderer merge reads every row of
    // the answer; a hand-edited library.json would otherwise structured-clone
    // an unbounded array through an invoke the renderer gives a fixed timeout.
    // Use the same ceiling the PDF listing and the local row tables read with.
    if (rows.length >= MAX_PDF_LISTING_ENTRIES) break
    rows.push({ id, localPdf })
  }
  return rows
}

/** One expression of the answer for tests and for callers that own both
 *  arrays, without asking the queue for a second pass over the library. */
export function reattachAnswerRowsFor<T extends ReattachLikeRow>(
  docs: readonly T[],
  matched: readonly ReattachMatchRow[]
): ReattachAnswerRow[] {
  return reattachAnswerRows(reattachChanges(docs, matched))
}
