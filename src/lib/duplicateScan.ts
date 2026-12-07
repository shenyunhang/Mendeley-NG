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
 * is a complete cache key. One answer is kept, matching the lifetime of the
 * library it describes. Nothing here imports React or the window.
 */
let scanned: Doc[] | null = null
let answer: DupeGroup[] = []

export function duplicateGroupsFor(docs: Doc[]): DupeGroup[] {
  if (docs === scanned) return answer
  answer = findDuplicates(docs)
  scanned = docs
  return answer
}

/** For a test, or for a reader who leaves the library entirely. */
export function forgetDuplicateGroups(): void {
  scanned = null
  answer = []
}
