import type { Doc } from './types'

/**
 * The one row a successful cloud folder move leaves in the local library.
 *
 * A cloud call can succeed while the local cache already agrees with it: the
 * reader double-clicks a chip, a batch retries, or an undo interleaves with
 * the forward action. `replaceDoc` counts a write by object identity, so a
 * mutator that always spread the row made a no-op answer stringify and
 * atomically rename the whole twelve-megabyte library, invalidate every
 * stamp, and push a fresh array through the renderer's derived caches.
 *
 * `folder:add` already had its guard inline. This is that rule for both
 * directions: an unchanged row comes back as the very same object, so the
 * draft's existing identity gate decides whether the batch writes at all.
 * The arrays are never mutated in place, because the draft's undo stack
 * holds the row it handed in.
 *
 * Pure: no Electron, no filesystem, no clock.
 */
export function addFolderId(row: Doc, folderId: string): Doc {
  const ids = row.folder_uuids ?? []
  if (ids.includes(folderId)) return row
  return { ...row, folder_uuids: [...ids, folderId] }
}

export function removeFolderId(row: Doc, folderId: string): Doc {
  const ids = row.folder_uuids ?? []
  if (!ids.includes(folderId)) return row
  return { ...row, folder_uuids: ids.filter((id) => id !== folderId) }
}
