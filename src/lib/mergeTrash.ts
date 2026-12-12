/**
 * The trash half of a duplicate merge, once it stops being a serial chain.
 *
 * Merging a group of k duplicates used to await one `trashDoc` after another.
 * Each call carries a cloud timeout, so a slow or lost channel could hold the
 * "merging" button for k ceilings while the papers that had already moved
 * were invisible to the undo entry until the whole loop finished. Running
 * the calls on a few lanes is only safe if the answers are put back in the
 * order the papers were shown: the failure line names one paper, and the
 * rollback restores exactly the rows that actually landed.
 *
 * A lane can finish out of order, and a failure does not cancel the calls
 * already in flight. `mergeTrashOutcome` therefore keeps *every* successful
 * paper, including ones after the first failure, and reports the first
 * failure in the original order. Nothing here imports Electron or a clock.
 */

/** The same bound as the other small cloud batches in the app. */
export const MERGE_TRASH_LANES = 3

/** `ok: false` with no reason is a refused answer; with a reason it is a
 *  rejected or timed-out call, which has its own visible sentence. */
export interface TrashVerdict {
  ok: boolean
  reason?: unknown
}

export interface MergeTrashOutcome<T> {
  /** Successful papers, in the order they were listed, regardless of which
   *  lane answered first. This is the exact set rollback has to restore. */
  trashed: T[]
  failedIndex: number
  failedDoc: T | null
  failedVerdict: TrashVerdict | null
}

export function mergeTrashOutcome<T>(
  docs: readonly T[],
  results: readonly TrashVerdict[]
): MergeTrashOutcome<T> {
  const trashed: T[] = []
  let failedIndex = -1
  let failedVerdict: TrashVerdict | null = null
  const count = Math.min(docs.length, results.length)
  for (let i = 0; i < count; i++) {
    const result = results[i]!
    if (result.ok) {
      trashed.push(docs[i]!)
    } else if (failedVerdict === null) {
      failedIndex = i
      failedVerdict = result
    }
  }
  // A short answer array is a broken pool, not a completed merge. Name the
  // first paper nobody answered for instead of claiming the group was done.
  if (failedVerdict === null && results.length < docs.length) {
    failedIndex = results.length
    failedVerdict = { ok: false }
  }
  return {
    trashed,
    failedIndex,
    failedDoc: failedIndex >= 0 ? docs[failedIndex] ?? null : null,
    failedVerdict
  }
}
