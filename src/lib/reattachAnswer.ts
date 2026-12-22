import type { Doc } from '../../shared/types'
import type { ReattachAnswerRow } from '../../shared/reattachAnswerPlan'

/**
 * The one field a `pdf:reattach` answer owns.
 *
 * Choosing a new PDF directory ends with the main process enumerating the
 * folder, clearing `localPdf` on every cached row and matching the titles.
 * The first version answered with that whole table and the renderer replaced
 * `lib.docs` with it; the answer now carries only the changed cells, still
 * `id` and `localPdf`. Even a narrow answer is a snapshot read at the head of
 * the write queue, up to `IPC_LOCAL_WRITE_TIMEOUT_MS` before React commits it,
 * and a star, a tag,
 * a folder move, a restored paper or a finished download in that window was
 * silently erased by a table that never saw it. This is the fourth chain
 * `librarySnapshot.ts` describes; unlike a plain cache read it has no
 * `started` table to reconcile against, so the narrow answer is to let the
 * answer own exactly the field it changed.
 *
 * Only `localPdf` is taken from `proposed`, by id. Row order, row identity
 * and every other field come from `current`, so a row added while the read
 * was in flight is not resurrected or discarded, and an unchanged answer
 * hands back the very same array for the caller to skip its state write.
 *
 * Pure: no React, no IPC, no filesystem, no clock.
 */
export function applyReattachAnswer(
  current: Doc[],
  proposed: readonly ReattachAnswerRow[]
): Doc[] {
  if (!proposed.length) return current
  const answeredPaths = new Map<string, string | undefined>()
  for (const row of proposed) answeredPaths.set(row.id, row.localPdf)
  let changed = false
  const next = current.map((row) => {
    if (!answeredPaths.has(row.id)) return row
    const localPdf = answeredPaths.get(row.id)
    if (row.localPdf === localPdf) return row
    changed = true
    return { ...row, localPdf }
  })
  return changed ? next : current
}
