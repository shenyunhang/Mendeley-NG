import type {
  CitationCountEntry,
  CitationCountSource,
  CitationCountsForDocument
} from './types'

/**
 * Whether a freshly fetched count says anything the table does not already
 * say.
 *
 * `citationCounts.json` is a read-modify-write destination shared by the
 * refresh job and the details pane's metadata lookup. Both can ask the same
 * DOI twice in one session, and the local table is small but rewritten in
 * full by each queued transform: `JSON.stringify` runs on the main thread,
 * then a temp file and a rename wake every reader of the file. A second
 * answer with the same number, DOI and read time is not news, so it must be
 * able to answer `SKIP_JSON_WRITE` at the queue head instead.
 *
 * Every visible field is compared. `DetailsPanel` shows `fetchedAt` as
 * 「读取于 {time}」, so treating a newer read of the same number as a
 * no-op would silently freeze that sentence. Pure: no clock, no fs, no
 * Electron; the caller still owns the queue and the cache shape.
 */

export function sameCitationCountEntry(
  a: CitationCountEntry | undefined,
  b: CitationCountEntry
): boolean {
  return (
    !!a &&
    a.count === b.count &&
    a.source === b.source &&
    a.doi === b.doi &&
    a.fetchedAt === b.fetchedAt
  )
}

/** Mutate the caller's row in place. Returns true when the row changed. */
export function mergeCitationCountRow(
  row: CitationCountsForDocument,
  accepted: ReadonlyMap<CitationCountSource, CitationCountEntry>
): boolean {
  let changed = false
  for (const [source, entry] of accepted) {
    if (sameCitationCountEntry(row[source], entry)) continue
    row[source] = entry
    changed = true
  }
  return changed
}
