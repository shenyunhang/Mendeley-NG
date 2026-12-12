import type { Doc } from './types'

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
  return existing ? { ...existing, ...updated } : { ...updated }
}
