/**
 * Collect the document ids that really carry a file from `GET /files`.
 *
 * The API pages this endpoint with `marker`, and the marker is the **file's
 * own `id`**, not `document_id`. Passing `document_id` makes the server
 * answer with the first page again: the old loop kept asking for 200 more
 * rows, added the same 200 ids to a set, and eventually gave up — so a
 * library with 5399 attachments looked like it had exactly 200. Every
 * document that was not on page one was then labelled "no PDF in the cloud",
 * which is why syncing never brought their files down.
 *
 * The walk itself is the one in paged.ts: a page whose file ids are all
 * already seen ends it, and so does a marker that does not move forward.
 * This module only says what a page is worth to us: the document ids on it.
 *
 * Nothing here touches the network: the caller injects the page fetcher, so
 * the paging can be checked with fixed pages instead of a live account.
 */
import { isCloudIdAllowed } from './ipcInputCaps'
import {
  collectPaged, PagedCollectOverflowError, PagedCollectShapeError, type PagedOptions
} from './paged'
import { MAX_PAGED_ROWS, pagedPageRowsAllowed } from './readBudget'

export interface FilePageRow {
  id?: string
  document_id?: string
}

export async function collectFileDocumentIds(
  fetchPage: (marker?: string) => Promise<FilePageRow[] | null | undefined>,
  limit = 200,
  maxPages = 200,
  options?: PagedOptions
): Promise<Set<string>> {
  const ids = new Set<string>()
  // collectPaged drops rows whose file id was already seen, but a document id
  // on such a row is still a fact about the library. Observe the page as it
  // arrives rather than reading the collected rows back, so the shared walk
  // owns only the paging rule and this module keeps its old answer exactly.
  const observe: typeof fetchPage = async (marker) => {
    const rows = await fetchPage(marker)
    // This observer is the walk's fetchPage, so it runs *before* the shared
    // shape door too. Naming the same failure here keeps the `for` below and
    // the two cumulative containers from walking an object's own keys.
    if (rows && !Array.isArray(rows)) throw new PagedCollectShapeError()
    // This observer is the walk's fetchPage, so it runs *before*
    // collectPaged asks pagedPageRowsAllowed. `ids` is the third cumulative
    // container of the same walk (besides `out` and `seen`); without the
    // same gate here, one oversized answer fills an unbounded Set on the
    // main process before the named overflow error is raised.
    const count = (rows ?? []).length
    if (!pagedPageRowsAllowed(count, limit)) {
      throw new PagedCollectOverflowError('page', count)
    }
    for (const row of rows ?? []) {
      if (!row.document_id) continue
      // `MAX_PAGED_ROWS` bounds how many ids the Set holds, not how long one
      // id is. These strings come from GET /files and are kept for the whole
      // sync, then compared against every document id in the library; the
      // same cloud-id domain the paging marker now asks is the right shape
      // here. An unusable one is skipped, not used to answer "no PDF".
      if (!isCloudIdAllowed(row.document_id)) continue
      if (ids.size >= MAX_PAGED_ROWS) throw new PagedCollectOverflowError('walk', ids.size)
      ids.add(row.document_id)
    }
    return rows
  }
  // The same whole-walk clock as the four other paged endpoints. A timed-out
  // walk rejects instead of handing back a prefix of the attachment list:
  // in `pull()` that prefix would mark every later paper as having no cloud
  // PDF, which is a silent answer about data the reader does have.
  await collectPaged<FilePageRow>(observe, limit, maxPages, undefined, options)
  return ids
}
