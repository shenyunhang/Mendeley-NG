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

/** A cited-by count is a whole number of papers. 1e12 is far above any real
 *  corpus, but stops a damaged third-party answer (a fraction, Infinity or a
 *  floating-point blow-up) from being stored, pushed and drawn as a number.
 *  The network side and the disk side read the same rule so an answer cannot
 *  be accepted by one and refused by the other. */
export const MAX_CITATION_COUNT = 1e12

export function isCitationCount(x: unknown): x is number {
  return (
    typeof x === 'number' &&
    Number.isSafeInteger(x) &&
    x >= 0 &&
    x <= MAX_CITATION_COUNT
  )
}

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

/**
 * Mutate the caller's row in place and answer with only the slots that were
 * news, in the arrival order of `accepted`.
 *
 * The write door used to keep a single boolean from this comparison and then
 * hand the whole accepted batch back to its caller. A batch of twenty-four
 * papers whose answers were all already on disk therefore built twenty-four
 * changes, pushed them across the process boundary, merged them again in the
 * renderer and counted them as freshly recorded in the progress line. One
 * per-slot rule now decides the disk answer, the push answer and the honest
 * count.
 *
 * `fetchedAt` stays in the comparison: the details pane shows it as
 * 「读取于 {time}」, so a newer read of the same number is genuinely news.
 */
export function changedCitationSlots(
  row: CitationCountsForDocument,
  accepted: ReadonlyMap<CitationCountSource, CitationCountEntry>
): CitationCountEntry[] {
  const changed: CitationCountEntry[] = []
  for (const [source, entry] of accepted) {
    if (sameCitationCountEntry(row[source], entry)) continue
    row[source] = entry
    changed.push(entry)
  }
  return changed
}

/** The boolean form of the same rule, for callers that only need the write. */
export function mergeCitationCountRow(
  row: CitationCountsForDocument,
  accepted: ReadonlyMap<CitationCountSource, CitationCountEntry>
): boolean {
  return changedCitationSlots(row, accepted).length > 0
}
