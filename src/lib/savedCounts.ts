import type { SavedSearch } from '../../shared/types'
import { normaliseQuery } from './searchScope'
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
  /** Optional accelerators built once per library change. They change no
   *  answer; they only stop a saved query that cannot match anywhere from
   *  splitting every paper into words once per saved search. */
  corpusWords?: ReadonlySet<string>
  compactFoldedHay?: Map<string, string>
}

export function countSavedSearches<T extends DocLike>({
  docs,
  saved,
  subtree,
  testFor,
  haystack,
  foldedHay,
  corpusWords,
  compactFoldedHay
}: CountsInput<T>): Map<string, number> {
  const counts = new Map<string, number>()
  const rules = saved.map((s) => {
    counts.set(s.id, 0)
    // One normalisation per saved search, shared by the haystack gate and
    // the per-paper predicate below. Passing it through `options.q` keeps
    // `savedSearchMatches` identical for callers that do not prepare it.
    const q = normaliseQuery(s.query)
    return {
      id: s.id,
      query: s,
      q,
      folderIds: s.folderId ? new Set(subtree.get(s.folderId) ?? [s.folderId]) : null,
      // Prepared once per saved search, not once per paper. `allowNear` is
      // filled in by the single haystack walk below.
      options: {
        foldedHay,
        corpusWords,
        compactFoldedHay,
        allowNear: false,
        q
      }
    }
  })
  /** `allowNearFor(hays, q)` answers "no hay contains q". Calling it once
   *  per saved search made S walks of the whole haystack, and the worst case
   *  was exactly the case that matters: a saved query matching nothing then
   *  went on to try a near match on every paper. One walk with a shrinking
   *  set of still-possible queries gives the same booleans. */
  const pending = new Set(rules.filter((r) => !!r.q).map((r) => r.q))
  for (const hay of haystack.values()) {
    if (!pending.size) break
    for (const q of pending) if (hay.includes(q)) pending.delete(q)
  }
  for (const r of rules) r.options.allowNear = !!r.q && pending.has(r.q)
  for (const d of docs) {
    for (const r of rules) {
      if (savedSearchMatches(d, r.query, testFor, haystack, r.folderIds, r.options)) {
        counts.set(r.id, (counts.get(r.id) ?? 0) + 1)
      }
    }
  }
  return counts
}
