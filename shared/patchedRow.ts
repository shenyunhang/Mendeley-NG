import { sameJsonValue } from './jsonValue'
import type { Doc } from './types'

/** Depth of a library row's known shape: row -> identifiers/authors -> box. */
const DOC_COMPARE_DEPTH = 8

/**
 * The row a successful cloud PATCH leaves in the local cache.
 *
 * The reply carries the whole document, so an existing row is merged into it
 * rather than overwritten by the handful of fields the caller sent. A PATCH
 * can also succeed before the first sync, or after the cache file was
 * deleted: `queueLibraryWrite` then hands the mutator an empty library, and
 * `replaceDoc` answers `undefined` for a row it cannot find. That used to
 * turn a successful cloud edit into an empty local library. When there is no
 * row, the reply itself is the row.
 *
 * Pure rule: no Electron, no filesystem, no draft. The handler decides
 * whether to replace or append.
 */
export function patchedRow(existing: Doc | undefined, updated: Doc): Doc {
  const next = existing ? { ...existing, ...updated } : { ...updated }
  // The cloud echoes the whole document, and a field edit, a star or a tag
  // change often lands on a row that already holds exactly those values.
  // Spreading it produced a new row object, so `replaceDoc` counted a write,
  // `libraryWriteChanged` saw it and the queue stringified and atomically
  // renamed the entire twelve-megabyte library for an edit that changed
  // nothing. Handing back the same row keeps the answer on disk and in the
  // read cache identical, while the no-op case of the indexed draft stays
  // the single place that decides whether the batch writes at all.
  if (existing && sameJsonValue(existing, next, DOC_COMPARE_DEPTH)) return existing
  return next
}
