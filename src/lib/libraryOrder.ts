import type { Doc } from '../../shared/types'
import { compareSortKeys, sortKeyFor, type SortKey } from './columns'

/**
 * The order of the library, and the order of a subset of it.
 *
 * The list used to be sorted on every keystroke: `search.matched` gets a new
 * identity for every letter, so a `useMemo` over it rebuilt and re-sorted
 * several thousand rows with a collator-backed comparator each time. The
 * comparison depends only on the document, the key and the direction — never
 * on which other documents are present — so the full library can be sorted
 * once per sort change, and a keystroke only has to walk that order and keep
 * the rows that matched. `Array.prototype.sort` is stable, so documents with
 * equal keys keep the same relative order in the subset as they do in the
 * whole library; the answer is identical, not merely similar.
 */
interface SortSpec {
  key: SortKey
  dir: 1 | -1
}

export function sortedLibrary(
  docs: readonly Doc[],
  sort: SortSpec,
  citationCounts?: ReadonlyMap<string, number>
): Doc[] {
  const rows = docs.map((d) => ({ d, k: sortKeyFor(d, sort.key, citationCounts) }))
  rows.sort((a, b) =>
    compareSortKeys(a.k, b.k, sort.dir, a.d.title ?? '', b.d.title ?? '')
  )
  return rows.map((r) => r.d)
}

/** The matched rows, in the order they already have in the whole library. */
export function filterSortedLibrary(
  sorted: readonly Doc[],
  matched: readonly Doc[]
): Doc[] {
  if (matched.length === 0) return []
  const ids = new Set(matched.map((d) => d.id))
  return sorted.filter((d) => ids.has(d.id))
}

/**
 * The two large array answers are a cache, not a fresh derivation.
 *
 * `sortedAll` and `filtered` are handed to `memo(...)` panes and to the two
 * windowed lists. A star toggle, a one-row metadata patch or a search push
 * that answered the same matches gave `docs` a new array identity with every
 * other row object reused, so both `useMemo`s rebuilt: an O(N log N) sort
 * with a collator-backed comparator, then a whole-library filter, then a new
 * array identity for every downstream pane. The id maps in
 * `documentIndexes.ts` already hold still in that case; these two arrays did
 * not.
 *
 * The rule is identity, not equality of fields. A row whose object changed
 * must produce a new answer, otherwise a pane would be handed the stale Doc
 * that the previous render had. Only when every element is the same object
 * in the same place may the *same array* be returned, which is what React's
 * memo compares. `sortedLibrary` and `filterSortedLibrary` above are the
 * reference walks, so order and membership cannot drift from the old wiring.
 *
 * Pure: no React, no Electron, no clock.
 */

export interface LibraryOrderCache {
  /** The whole library in the current sort order. `citationCounts` is an
   *  identity input like `docs`: a newly recorded count changes the order of
   *  the citation-count column even when no document object changed. */
  sorted(
    docs: readonly Doc[],
    sort: SortSpec,
    citationCounts?: ReadonlyMap<string, number>
  ): Doc[]
  /** The matched rows, in the order `sorted` already has. */
  filtered(sorted: readonly Doc[], matched: readonly Doc[]): Doc[]
}

function sameOrder(a: readonly Doc[], b: readonly Doc[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false
  return true
}

function sameSort(a: SortSpec | null, b: SortSpec): boolean {
  return !!a && a.key === b.key && a.dir === b.dir
}

/**
 * `sortedLibrary` reads the counts map only for the citation-count key
 * (`columns.ts:133`); every other comparator sees the same numbers whatever
 * the map holds. A full-library refresh pushes one changed row per paper, so
 * the map gets a new identity thousands of times during a run. Treating that
 * identity as an unconditional cache key re-sorted O(N log N) rows on every
 * push even while the library was sorted by title, year or authors.
 */
export function countsAffectSort(sort: SortSpec): boolean {
  return sort.key === 'citation_count'
}

interface OrderSlot {
  rows: readonly Doc[] | null
  sort: SortSpec | null
  counts: ReadonlyMap<string, number> | undefined
  answer: Doc[] | null
}

interface FilterSlot {
  sorted: readonly Doc[] | null
  matched: readonly Doc[] | null
  answer: Doc[] | null
}

export function createLibraryOrderCache(): LibraryOrderCache {
  const order: OrderSlot = { rows: null, sort: null, counts: undefined, answer: null }
  const matches: FilterSlot = { sorted: null, matched: null, answer: null }
  return {
    sorted(docs, sort, citationCounts) {
      if (
        order.answer && order.rows &&
        sameOrder(order.rows, docs) && sameSort(order.sort, sort) &&
        (!countsAffectSort(sort) || order.counts === citationCounts)
      ) {
        order.rows = docs
        return order.answer
      }
      const next = sortedLibrary(docs, sort, citationCounts)
      if (order.answer && sameOrder(order.answer, next)) {
        order.rows = docs
        order.sort = { key: sort.key, dir: sort.dir }
        order.counts = citationCounts
        return order.answer
      }
      order.rows = docs
      order.sort = { key: sort.key, dir: sort.dir }
      order.counts = citationCounts
      order.answer = next
      return next
    },
    filtered(sorted, matched) {
      if (
        matches.answer && matches.sorted && matches.matched &&
        sameOrder(matches.sorted, sorted) && sameOrder(matches.matched, matched)
      ) return matches.answer
      const next = filterSortedLibrary(sorted, matched)
      if (matches.answer && sameOrder(matches.answer, next)) {
        matches.sorted = sorted
        matches.matched = matched
        return matches.answer
      }
      matches.sorted = sorted
      matches.matched = matched
      matches.answer = next
      return next
    }
  }
}
