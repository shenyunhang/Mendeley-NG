import { patchedRow } from './patchedRow'
import type { Doc } from './types'

/**
 * The row a successful details-pane PATCH leaves in the renderer's library.
 *
 * `doc:patch` answers with the whole cloud record, not the handful of fields
 * the pane sent. The main process merges that answer into the cached row with
 * `patchedRow` before it writes `library.json`. The pane used to hand
 * `onSaved` a merge of the answer with the row it had captured when the press
 * started, and App replaced the current row with it. A cloud answer can take
 * a minute: a star, a tag list, a folder change, a restored row or a
 * downloaded PDF written into that same row during the wait was rolled back
 * by the captured snapshot, and the renderer disagreed with the cache the
 * main process had just written.
 *
 * Passing the answer itself to `onSaved` and folding it into the row that is
 * current in the state updater makes the two sides use one rule. Row order is
 * kept, a row the answer does not name is left alone, and an answer that
 * changes nothing hands back the very same array so `setLib` can skip the
 * whole-window render.
 *
 * Pure: no React, no IPC, no clock.
 */
export function applyDetailsAnswer(docs: Doc[], answer: Doc): Doc[] {
  let changed = false
  const next = docs.map((row) => {
    if (row.id !== answer.id) return row
    const merged = patchedRow(row, answer)
    if (merged !== row) changed = true
    return merged
  })
  return changed ? next : docs
}
