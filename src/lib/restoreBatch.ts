/**
 * Put a batch of restored papers back into the library in one answer.
 *
 * Undoing a batch delete restores one paper per cloud round trip. The old
 * path called `setLib` inside every answer, and each of those calls rebuilt
 * the row array and then re-ran the id index, the search haystack, the sort,
 * the folder counts and the whole window's render over the entire library.
 * Restoring two hundred papers was two hundred full-window commits, and the
 * `some`/`map` pair in each one made it quadratic in the library size.
 *
 * The batch download path already collects its answers in a Map and flushes
 * in handfuls; this rule brings the same shape to restore. `applyRestoredDocs`
 * does one pass over the rows and appends the papers that are genuinely new
 * in the Map's insertion order, which is the order the cloud answered in —
 * exactly the order the one-at-a-time calls used to append them in.
 *
 * Pure: no React, no IPC, no clock.
 */
import type { Doc } from '../../shared/types'

/** How many restored papers one library commit may carry. */
export const RESTORE_FLUSH_EVERY = 8

/** True once a handful of answers is owed to the screen. The caller clears
 *  its collector on each flush, so this is the same rhythm as the download
 *  path's `done % flushEvery === 0` with failures left out of the count. */
export function shouldFlushRestores(pending: number, every = RESTORE_FLUSH_EVERY): boolean {
  return pending >= Math.max(1, Math.floor(every))
}

/** Merge answered rows and append new ones. A row already in the library
 *  keeps its own fields under the answer's fields, matching the old
 *  `{ ...x, ...back }`; a paper that is not there yet is appended whole. */
export function applyRestoredDocs(
  docs: readonly Doc[],
  restored: ReadonlyMap<string, Doc>
): Doc[] {
  if (!restored.size) return docs.slice()
  const out: Doc[] = new Array(docs.length)
  const seen = new Set<string>()
  for (let i = 0; i < docs.length; i++) {
    const d = docs[i]!
    const back = restored.get(d.id)
    if (back) {
      out[i] = { ...d, ...back }
      seen.add(d.id)
    } else out[i] = d
  }
  for (const [id, back] of restored) {
    if (!seen.has(id)) out.push(back)
  }
  return out
}
