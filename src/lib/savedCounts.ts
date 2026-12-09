import type { SavedSearch } from '../../shared/types'
import { normaliseQuery } from './searchScope'
import { allowNearFor } from './searchMatch'
import { savedSearchMatches } from './savedSearch'

/**
 * Sidebar counts for every saved search, from one walk over the library.
 *
 * The old `useMemo` looped over the saved searches and filtered the whole
 * library with `savedSearchMatches` inside, so S saved searches meant S
 * separate walks of the whole library plus S intermediate arrays of up to
 * N papers. It depends on `docs`, `haystack` and `foldedHay`, so one sync,
 * one import or one star toggle rebuilt all of them. The badge in the tree
 * is only a number; paying S full scans for it is not a fair trade.
 *
 * The rules (folder ids, filter tests, near-match gate) are still prepared
 * once per saved search, so the per-paper predicate is unchanged. Only the
 * traversal is inverted: docs outside, saved searches inside, and the count
 * accumulates in place. The answer is the same Map with one entry for every
 * saved search, including the zeros.
 */

type DocLike = { id: string; starred?: boolean; folder_uuids?: string[] | null }

interface CountsInput<T extends DocLike> {
  docs: T[]
  saved: SavedSearch[]
  /** `tree.subtree`: a folder id plus everything nested under it. */
  subtree: Map<string, string[]>
  testFor: (key: string) => ((d: T) => boolean) | undefined
  haystack: Map<string, string>
  foldedHay: Map<string, string>
}

export function countSavedSearches<T extends DocLike>({
  docs,
  saved,
  subtree,
  testFor,
  haystack,
  foldedHay
}: CountsInput<T>): Map<string, number> {
  const counts = new Map<string, number>()
  const rules = saved.map((s) => {
    counts.set(s.id, 0)
    return {
      id: s.id,
      query: s,
      folderIds: s.folderId ? new Set(subtree.get(s.folderId) ?? [s.folderId]) : null,
      // Computed once per saved search, not once per paper.
      options: {
        foldedHay,
        allowNear: allowNearFor(haystack.values(), normaliseQuery(s.query))
      }
    }
  })
  for (const d of docs) {
    for (const r of rules) {
      if (savedSearchMatches(d, r.query, testFor, haystack, r.folderIds, r.options)) {
        counts.set(r.id, (counts.get(r.id) ?? 0) + 1)
      }
    }
  }
  return counts
}
