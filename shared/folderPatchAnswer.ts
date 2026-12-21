import { sameJsonValue } from './jsonValue'
import type { Folder, Library } from './types'

/** A folder row is flat; the bound keeps an unexpected shape on the write path. */
const FOLDER_COMPARE_DEPTH = 4

/**
 * The folder row a successful cloud PATCH leaves in the local library.
 *
 * `folder:patch` answers with the whole cloud folder, not just the name or
 * parent the caller sent. Documents already use `patchedRow` and
 * `applyDetailsAnswer` for exactly this: fold the answer into the row that is
 * current inside the state updater, keep a no-op answer the same object, and
 * hand back the same array when nothing changed. Folder rows were still
 * replaced with a captured `f`, which had two costs:
 *
 *  - every rename or move built a new `folders` array, so
 *    `libraryWriteChanged` saw a changed row and the queue stringified and
 *    atomically renamed the whole twelve-megabyte library even when the
 *    cloud echoed the same name. The renderer also rebuilt its tree, counts,
 *    sorted options and search derivation for that no-op.
 *  - a cloud answer can arrive long after the press. A `document_count` or
 *    `parent_id` written in the meantime was rolled back by the captured row.
 *
 * `folder:patch` can succeed before the first sync or after the cache file
 * was deleted, so an id that is not in the local table is appended rather
 * than dropped; the same choice `patchedRow` documents for documents.
 *
 * Pure: no Electron, no filesystem, no React, no clock.
 */
export function patchedFolder(existing: Folder | undefined, answer: Folder): Folder {
  const next = existing ? { ...existing, ...answer } : { ...answer }
  if (existing && sameJsonValue(existing, next, FOLDER_COMPARE_DEPTH)) return existing
  return next
}

export function applyFolderAnswer(folders: Folder[], answer: Folder): Folder[] {
  let changed = false
  let found = false
  const next = folders.map((row) => {
    if (row.id !== answer.id) return row
    found = true
    const merged = patchedFolder(row, answer)
    if (merged !== row) changed = true
    return merged
  })
  if (!found) return [...folders, { ...answer }]
  return changed ? next : folders
}

/** `Library` is a nullable state in the renderer; an unchanged answer must
 *  hand back the same object so the whole-window render can be skipped. */
export function libraryWithFolderAnswer(lib: Library | null, answer: Folder): Library | null {
  if (!lib) return lib
  const folders = applyFolderAnswer(lib.folders, answer)
  return folders === lib.folders ? lib : { ...lib, folders }
}
