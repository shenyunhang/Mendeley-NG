/**
 * One row per paper for a hit list.
 *
 * The full-text and references panes draw the same catalogue: hits arrive in
 * the order the index happened to store them, but the reader wants one row
 * per document with all of that paper's snippets under it. Both panes had
 * their own copy of the grouping loop, the `docById` lookup and the
 * "paper no longer in the library" fallback; only the sort key differed.
 * Keeping the shared half here means a new field on a group lands in both
 * panels at once, and the two pieces of code that really do differ are the
 * two comparators that stay next to their own sort controls.
 *
 * Pure: no Electron, no filesystem, no clock, no React.
 */

import type { Doc } from '../../shared/types'

export interface HitGroup<H> {
  id: string
  hs: H[]
  d: Doc | undefined
}

export function groupHitsByDocId<H extends { docId: string }>(
  hits: readonly H[],
  docById: ReadonlyMap<string, Doc>
): HitGroup<H>[] {
  const map = new Map<string, H[]>()
  for (const h of hits) {
    const list = map.get(h.docId)
    if (list) list.push(h)
    else map.set(h.docId, [h])
  }
  return [...map.entries()].map(([id, hs]) => ({ id, hs, d: docById.get(id) }))
}
