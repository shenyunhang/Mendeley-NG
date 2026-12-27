import type { Doc } from '../../shared/types'
import { findDuplicates, type DupeGroup } from './dupes'

/**
 * The duplicate answer, computed once per version of the library.
 *
 * The toolbar builds its menu on every render, but the scan belongs to the
 * press that asks for 查重. Doing it in a `useMemo` would run the O(pairs)
 * fuzzy pass on every keystroke for a menu nobody opened; doing it in the
 * click handler with no cache would freeze the window again each time the
 * reader closed and reopened the duplicate pane.
 *
 * The library array is replaced as a whole whenever it changes, so identity
 * is a complete cache key. A weak key keeps one answer per library without
 * pinning that library: the reader leaves the duplicate pane, the library is
 * replaced after a sync, and neither the old array nor the DupeGroup objects
 * that reference its rows are held here any longer. A strong `scanned` slot
 * did exactly that, and `forgetDuplicateGroups` -- documented for "a reader
 * who leaves the library entirely" -- has no production caller.
 *
 * Nothing here imports React or the window.
 */
let answers = new WeakMap<Doc[], DupeGroup[]>()

export function duplicateGroupsFor(docs: Doc[]): DupeGroup[] {
  const hit = answers.get(docs)
  if (hit !== undefined) return hit
  const answer = findDuplicates(docs)
  answers.set(docs, answer)
  return answer
}

/** For a test, or for a reader who leaves the library entirely. */
export function forgetDuplicateGroups(): void {
  answers = new WeakMap<Doc[], DupeGroup[]>()
}
