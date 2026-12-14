/**
 * Search hay for the recycle bin, cached per document.
 *
 * The bin can hold years of deletions, and its list is windowed to 40 rows,
 * but the filter used to walk every row on every deferred keystroke,
 * rebuilding the author string, the join and the folded form for each one.
 * A `Doc` keeps its identity across a rename, a restore or a window refresh,
 * so the string belongs with the row, not with the query.
 *
 * Pure: no Electron, no filesystem, no clock.
 */
import type { Doc } from '../../shared/types'
import { normaliseQuery } from './searchScope'
import { queryMatches } from './searchMatch'

/** Byte-for-byte the string the old inline filter built for one row. */
export function trashHayFor(d: Doc): string {
  return normaliseQuery(
    [d.title, d.source, d.citation_key, (d.authors ?? []).map((a) => a.last_name ?? '').join(' ')]
      .join(' ')
  )
}

export interface TrashHayCache {
  /** The folded string for one row, computed at most once per row object. */
  hayFor(d: Doc): string
  /** The same answer the old `docs.filter(queryMatches(trashHayFor(d), s, true))`
   *  produced, including the empty-query fast path. */
  rows(docs: readonly Doc[], query: string): Doc[]
}

export function createTrashHayCache(): TrashHayCache {
  const cache = new WeakMap<Doc, string>()
  const hayFor = (d: Doc): string => {
    const hit = cache.get(d)
    if (hit !== undefined) return hit
    const hay = trashHayFor(d)
    cache.set(d, hay)
    return hay
  }
  return {
    hayFor,
    rows(docs, query) {
      const s = normaliseQuery(query)
      if (!s) return docs as Doc[]
      return docs.filter((d) => queryMatches(hayFor(d), s, true)) as Doc[]
    }
  }
}
