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
import { isCloudAnswerAllowed } from './ipcInputCaps'
import { collectPaged, PagedCollectOverflowError, type PagedOptions } from './paged'
import { MAX_PAGED_ROWS } from './readBudget'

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
  const observe: (rows: readonly FilePageRow[]) => void = (rows) => {
    for (const row of rows) {
      // The observer sees the page before the walk applies `rowIdAllowed`
      // and `isCloudAnswerAllowed`, but its ids must describe only rows the
      // walk will actually accept: a rejected row's document_id is not a
      // fact about a PDF on that paper. Duplicate file ids stay observable;
      // only out-of-domain rows are skipped.
      if (!isCloudAnswerAllowed(row)) continue
      if (row.id && !isCloudIdAllowed(row.id)) continue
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
  }
  await collectPaged<FilePageRow>(fetchPage, limit, maxPages, undefined, options, observe)
  return ids
}
