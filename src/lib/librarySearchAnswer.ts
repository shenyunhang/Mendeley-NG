import { LIST_FILTERS } from './filters'
import {
  computeLibrarySearch,
  type LibrarySearchInput,
  type LibrarySearchResult
} from './librarySearch'

/**
 * The three answers one keystroke produces are cached by value, not by the
 * identity of the object that happens to carry them.
 *
 * `computeLibrarySearch` walks the library once for the visible list, the
 * counts beside the filter switches and the words a near-match card marks.
 * Everything around it is already an identity answer: `libraryOrder` reuses
 * its sorted and filtered arrays, the folder and document counters hand back
 * the same Map, the hay cache hands back the same four tables. This result
 * was the last large derivation that built three fresh containers on every
 * call, so an input whose identity changed but whose answer did not still
 * handed `memo(Toolbar)` a new `counts` and `memo(SearchResults)` a new
 * `nearTerms`; the latter invalidates the whole `matchAt` card cache.
 *
 * The comparison is by element identity for `matched`, by number for every
 * filter key, and by word value for each `nearTerms` entry — the same purity
 * the neighbouring caches use. `computeLibrarySearch` above stays the single
 * reference walk, so the visible answer cannot drift.
 *
 * Pure: no React, no Electron, no clock.
 */
export interface LibrarySearchAnswerCache {
  compute(input: LibrarySearchInput): LibrarySearchResult
}

function sameOrder(a: readonly { id: string }[], b: readonly { id: string }[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false
  return true
}

function sameCounts(
  a: LibrarySearchResult['counts'],
  b: LibrarySearchResult['counts']
): boolean {
  if (a === b) return true
  for (const key of LIST_FILTERS) if (!Object.is(a[key], b[key])) return false
  return true
}

function sameTerms(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false
  return true
}

function sameNearTerms(
  a: LibrarySearchResult['nearTerms'],
  b: LibrarySearchResult['nearTerms']
): boolean {
  if (a === b) return true
  if (a.size !== b.size) return false
  for (const [id, terms] of a) {
    const other = b.get(id)
    if (!other || !sameTerms(terms, other)) return false
  }
  return true
}

export function createLibrarySearchAnswerCache(): LibrarySearchAnswerCache {
  let answer: LibrarySearchResult | null = null
  return {
    compute(input) {
      const next = computeLibrarySearch(input)
      if (!answer) {
        answer = next
        return next
      }
      const matched = sameOrder(answer.matched, next.matched) ? answer.matched : next.matched
      const counts = sameCounts(answer.counts, next.counts) ? answer.counts : next.counts
      const nearTerms = sameNearTerms(answer.nearTerms, next.nearTerms)
        ? answer.nearTerms
        : next.nearTerms
      if (
        matched === answer.matched &&
        counts === answer.counts &&
        nearTerms === answer.nearTerms
      ) return answer
      const merged = { matched, counts, nearTerms }
      answer = merged
      return merged
    }
  }
}
