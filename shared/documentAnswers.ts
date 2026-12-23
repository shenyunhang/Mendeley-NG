import type { Doc, Library } from './types'

/**
 * The renderer's answer to a local edit of one or many document rows.
 *
 * `setLib` is `commitLib`: it bails out only when the updater hands back the
 * very same `Library` it was given. Six places folded a cloud answer into
 * `l.docs` with an unconditional `{ ...l, docs: l.docs.map(...) }`, so even a
 * press whose row was already in the requested state built a fresh array and
 * a fresh library. That invalidates `docsById`, the four search haystacks,
 * `folderCount`, `libraryOrder.sorted` and `refIx`, whose caches are keyed by
 * identity rather than by field equality: a repeated folder chip or a
 * download that lands on the path already recorded cost a whole-library
 * resort and a whole-corpus rescan.
 *
 * These three functions keep the existing `map` order and the existing
 * mutators. They only add the answer the previous inline expressions never
 * had: when no row changed, hand back the same array, and when the array did
 * not change, hand back the same library. The mutator decides what "changed"
 * means, so `addFolderId` and `removeFolderId` can keep their own per-row
 * identity rule.
 *
 * Pure: no React, no IPC, no clock.
 */

/** Patch the row with the given id; return `docs` when it did not change. */
export function mapDocumentAnswer<T extends { id: string }>(
  docs: T[],
  id: string,
  patch: (row: T) => T
): T[] {
  let changed = false
  const next = docs.map((row) => {
    if (row.id !== id) return row
    const answer = patch(row)
    if (answer !== row) changed = true
    return answer
  })
  return changed ? next : docs
}

/** The same rule for a set of ids, as used by folder batches and downloads. */
export function mapDocumentSetAnswer<T extends { id: string }>(
  docs: T[],
  ids: ReadonlySet<string>,
  patch: (row: T) => T
): T[] {
  if (!ids.size) return docs
  let changed = false
  const next = docs.map((row) => {
    if (!ids.has(row.id)) return row
    const answer = patch(row)
    if (answer !== row) changed = true
    return answer
  })
  return changed ? next : docs
}

/** The same identity rule for the two chains that drop rows, not patch them. */
export function filterDocumentAnswer(docs: Doc[], drop: (row: Doc) => boolean): Doc[] {
  const next = docs.filter((row) => !drop(row))
  return next.length === docs.length ? docs : next
}

/** Keep the library itself the same object when `patch` changed no row. */
export function libraryDocsAnswer(
  lib: Library | null,
  patch: (docs: Doc[]) => Doc[]
): Library | null {
  if (!lib) return lib
  const docs = patch(lib.docs)
  return docs === lib.docs ? lib : { ...lib, docs }
}
