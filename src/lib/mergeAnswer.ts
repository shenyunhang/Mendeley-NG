import { patchedRow } from '../../shared/patchedRow'
import type { Doc } from '../../shared/types'

/**
 * The two things a finished duplicate merge is allowed to change.
 *
 * Merging a group runs one cloud PATCH on the keeper and a lane of trash
 * calls on the losers, each with `IPC_CLOUD_ACTION_TIMEOUT_MS` of its own.
 * By the time the last verdict lands, a minute can have gone by. The old
 * ending took the PATCH's whole-row reply — or, when there was no patch at
 * all, the keeper captured when the confirm dialog opened — spread it over
 * the current row and filtered the losers out of `lib.docs`. In the no-patch
 * case that stale snapshot is authoritative: a star, a tag, a folder move
 * or a PDF that finished downloading while the merge ran was rolled back
 * without any cloud answer to justify it.
 *
 * The main process has already folded the PATCH reply into the cached row
 * with `patchedRow`. Using the same rule inside the state updater makes the
 * two sides agree: the answer owns the fields it names, and every field it
 * does not name comes from the current row. `sameJsonValue` also supplies the
 * no-op shortcut, so a merge whose only change is the removal of the losers
 * does not rebuild the keeper row. `answer` is null when the keeper needed
 * no fields, which leaves the current row entirely alone.
 *
 * Row order and every row the merge does not name are kept. When neither
 * the removal nor the merge changes anything, the very same array goes back
 * so `setLib` can skip the whole-window render.
 *
 * Pure: no React, no IPC, no clock.
 */
export function applyMergeDupesAnswer(
  current: Doc[],
  removed: ReadonlySet<string>,
  answer: Doc | null
): Doc[] {
  let changed = false
  const next: Doc[] = []
  for (const row of current) {
    if (removed.has(row.id)) {
      changed = true
      continue
    }
    if (answer && row.id === answer.id) {
      const merged = patchedRow(row, answer)
      if (merged !== row) changed = true
      next.push(merged)
      continue
    }
    next.push(row)
  }
  return changed ? next : current
}
