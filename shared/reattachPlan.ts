/**
 * The pure answer behind `pdf:reattach`.
 *
 * Changing the PDF folder used to clone every one of the ~5,700 cached rows
 * with `localPdf: undefined`, hand the clones to the name matcher and replace
 * `lib.docs` with them. Even when the new folder matched exactly the same
 * files, every row had a new identity, so the queued write decided the whole
 * twelve-megabyte table had changed and stringified it again. It also copied
 * the annotations, identifiers and cloud fields of every row just to let the
 * matcher read `title`, `year` and `localPdf`.
 *
 * The matcher never needs those fields. It only walks the rows in order and
 * writes `localPdf` onto the ones it matched, so it can run over a small
 * projection instead. The draft then replaces only the cells whose value
 * really differs; everything else keeps its identity and nothing is written.
 *
 * Deliberately pure: no Electron, no filesystem, no path and no matcher. The
 * queue decides when to persist, the matcher decides which file belongs to
 * which title, and this module only decides what the edit has to touch.
 */

/** Exactly the fields the name matcher reads or writes, plus the row id. */
export interface ReattachMatchRow {
  id: string
  title?: string
  year?: number | null
  localPdf?: string
}

export interface ReattachLikeRow {
  id: string
  title?: string
  year?: number | null
  localPdf?: string
}

/**
 * A cheap, order-preserving stand-in for the cached rows.
 *
 * `localPdf` starts undefined so a folder with no matches clears the old
 * attachments, exactly as the old full-row clone did. The cached rows are
 * never mutated: `matchPdfFiles` writes the matched path onto the projection.
 */
export function reattachProjection<T extends ReattachLikeRow>(
  docs: readonly T[]
): ReattachMatchRow[] {
  return docs.map((d) => ({ id: d.id, title: d.title, year: d.year, localPdf: undefined }))
}

/**
 * The cells a queued reattach actually has to replace.
 *
 * The projection and the cached rows come from the same array in the same
 * turn, so position and id agree. A mismatched id is skipped rather than
 * applied to the wrong paper; the matcher never reorders, but the guard keeps
 * a bad answer from writing an attachment onto an unrelated record.
 */
export function reattachChanges<T extends ReattachLikeRow>(
  docs: readonly T[],
  matched: readonly ReattachMatchRow[]
): Map<string, string | undefined> {
  const changes = new Map<string, string | undefined>()
  const n = Math.min(docs.length, matched.length)
  for (let i = 0; i < n; i++) {
    const row = docs[i]
    const want = matched[i]
    if (!row || !want || row.id !== want.id) continue
    if (row.localPdf !== want.localPdf) changes.set(row.id, want.localPdf)
  }
  return changes
}
