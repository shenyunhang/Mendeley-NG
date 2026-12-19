import type { Doc } from '../../shared/types'
import { documentDoi } from './documentSourceLinks'

export interface DoiLink {
  id: string
  url: string
}

export interface RowMenuFacts {
  /** A batch reads as "on" only when every row is already on. */
  starred: boolean
  unread: boolean
  /** In the same order as `list`, so the copied text and the tooltip match. */
  dois: DoiLink[]
  /** At least one target is actually in the folder being looked at. */
  inFolder: boolean
  /** Only meaningful for a single row; revealing two files is not a thing. */
  localPdf: string | undefined
  /** Every target's path, in list order, skipping papers without a file.
   *  Copying paths is a batch action, so it needs its own answer rather than
   *  the single-row field above. */
  localPdfs: string[]
}

/**
 * Everything the right-click menu needs to describe its targets, from one
 * walk over those targets.
 *
 * The menu is built inside App's render, so until now every render while it
 * was open ran `every` for stars, `some` for read, `map(documentDoi)` +
 * `filter` for identifiers, and `some(folder_uuids)` for the folder action.
 * With Ctrl+A that is six walks of thousands of documents per keystroke or
 * sync-status push, and `documentDoi` builds a whole source-link list per
 * paper. These facts share a single pass and are memoised on the identity of
 * the target list, so an open menu costs nothing on unrelated renders.
 */
export function rowMenuFacts(
  list: Doc[],
  folderId?: string | undefined,
  doiOf: (d: Doc) => DoiLink | null = documentDoi
): RowMenuFacts {
  let starred = list.length > 0
  let unread = false
  let inFolder = false
  const dois: DoiLink[] = []
  const localPdfs: string[] = []
  for (const d of list) {
    if (!d.starred) starred = false
    if (d.read === false) unread = true
    const doi = doiOf(d)
    if (doi) dois.push(doi)
    if (d.localPdf) localPdfs.push(d.localPdf)
    if (folderId && (d.folder_uuids ?? []).includes(folderId)) inFolder = true
  }
  return {
    starred,
    unread,
    dois,
    inFolder,
    localPdf: list.length === 1 ? list[0]?.localPdf : undefined,
    localPdfs
  }
}
