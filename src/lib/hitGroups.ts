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

/** Whether any hit in this paper came from the near-match fallback. The
 *  answer decides whether the group gets a "相近" badge; asking it in the
 *  JSX body scanned every hit of every visible group on each render. */
export function hasNearHit<H extends { near?: boolean }>(hs: readonly H[]): boolean {
  for (const h of hs) if (h.near) return true
  return false
}

/** Attach that answer once, in the same memo that already builds the groups,
 *  so a paging press or a status message does not re-scan the hits. The old
 *  group shapes stay untouched: the parity tests compare against the exact
 *  `{ id, hs, d }` loop this module replaced. */
export function annotateNearGroups<H extends { docId: string; near?: boolean }>(
  groups: readonly HitGroup<H>[]
): (HitGroup<H> & { near: boolean })[] {
  return groups.map((g) => ({ ...g, near: hasNearHit(g.hs) }))
}

/** How many snippets of one paper a hit list draws.
 *
 *  Both panes folded a long paper to four hits and expanded it to all of
 *  them, each with its own inline ternary. The number belongs with the
 *  grouping rules: a change to the folding limit must reach the full-text
 *  and references catalogues together, or the same paper looks different
 *  depending on which tab the reader came from. */
export const HITS_PER_PAPER = 4

export function shownHitCount(
  openIds: ReadonlySet<string>,
  id: string,
  hits: readonly unknown[]
): number {
  return openIds.has(id) ? hits.length : Math.min(HITS_PER_PAPER, hits.length)
}
