import type { SavedSearch } from '../../shared/types'
import { normaliseQuery } from './searchScope'
import { savedSearchMatches } from './savedSearch'
import { sameAnswerMap } from './documentIndexes'
import { createAllowNearCache, scanPendingQueries } from './allowNearCache'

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
 *
 * `createSavedCountCounter` keeps the same rules but remembers each row's
 * answers. A star toggle replaces exactly one `Doc` object; the other few
 * thousand keep their identity and their derived search strings, so asking
 * every saved-search predicate again for them is the last N×S hot path
 * behind an ordinary click.
 */

type DocLike = { id: string; starred?: boolean; folder_uuids?: string[] | null }

export interface CountsInput<T extends DocLike> {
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

interface Rule<T extends DocLike> {
  id: string
  query: SavedSearch
  q: string
  folderIds: Set<string> | null
  options: {
    foldedHay: Map<string, string>
    corpusWords?: ReadonlySet<string>
    compactFoldedHay?: Map<string, string>
    allowNear: boolean
    q: string
  }
}

/** Shared by the reference walk and the cached counter, so the two cannot
 *  drift on normalisation, folder expansion or the near-match gate. The
 *  optional `pendingFor` is a cache of that one haystack walk; without it
 *  the reference walk is used verbatim. */
function prepareRules<T extends DocLike>(
  input: CountsInput<T>,
  pendingFor: (
    haystack: ReadonlyMap<string, string>,
    queries: readonly string[]
  ) => ReadonlySet<string> = scanPendingQueries
): Rule<T>[] {
  const rules = input.saved.map((s) => {
    // One normalisation per saved search, shared by the haystack gate and
    // the per-paper predicate below. Passing it through `options.q` keeps
    // `savedSearchMatches` identical for callers that do not prepare it.
    const q = normaliseQuery(s.query)
    return {
      id: s.id,
      query: s,
      q,
      folderIds: s.folderId ? new Set(input.subtree.get(s.folderId) ?? [s.folderId]) : null,
      // Prepared once per saved search, not once per paper. `allowNear` is
      // filled in by the single haystack walk below.
      options: {
        foldedHay: input.foldedHay,
        corpusWords: input.corpusWords,
        compactFoldedHay: input.compactFoldedHay,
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
  const pending = pendingFor(input.haystack, rules.map((r) => r.q))
  for (const r of rules) r.options.allowNear = !!r.q && pending.has(r.q)
  return rules
}

function matchesFor<T extends DocLike>(d: T, r: Rule<T>, input: CountsInput<T>): boolean {
  return savedSearchMatches(
    d, r.query, input.testFor, input.haystack, r.folderIds, r.options
  )
}

export function countSavedSearches<T extends DocLike>(
  input: CountsInput<T>
): Map<string, number> {
  const rules = prepareRules(input)
  const counts = new Map<string, number>(rules.map((r) => [r.id, 0]))
  for (const d of input.docs) {
    for (const r of rules) {
      if (matchesFor(d, r, input)) counts.set(r.id, (counts.get(r.id) ?? 0) + 1)
    }
  }
  return counts
}

export interface CachedCountsInput<T extends DocLike> extends CountsInput<T> {
  /** A stable token for one row's derived search forms. `createHayCache`
   *  hands it out: unchanged `Doc` objects keep their token, a patched row
   *  gets a new one. */
  versionFor: (d: T) => number
  /** A token for the corpus-wide word set, which gates near matches for
   *  every row even when that row's own forms did not change. */
  corpusVersion: number
}

interface CachedAnswers {
  /** Epoch of the corpus-wide key, bumped once per changed shape. */
  shapeVersion: number
  /** The row's own derived-form token, as handed out by `createHayCache`. */
  rowVersion: number
  answers: Uint8Array
}

export interface SavedCountCounter {
  counts<T extends DocLike>(input: CachedCountsInput<T>): Map<string, number>
}

/**
 * Remember each row's yes/no answer to every saved search.
 *
 * The cache is a `WeakMap` keyed on the `Doc` object, so a replaced row is
 * a miss and a removed row is collected. The key beside the answers names
 * everything an answer can depend on beyond that row: the shape of every
 * rule, the corpus-wide near-match gate, the corpus word set, the number of
 * rows and this row's own form token. `testFor` is a pure lookup of static
 * predicates over the row's fields, so it needs no key of its own.
 *
 * Nothing here changes the answer; it only decides which rows have to be
 * asked again. `countSavedSearches` stays as the byte-for-byte reference
 * the tests compare against.
 *
 * The corpus key is built once per call, but the row key used to be that
 * whole string (rules, folder ids, corpus tokens, row count) concatenated
 * with each row's form token: N allocations of a string that can run to a
 * few kilobytes with twenty saved searches, on every star toggle, sync and
 * import. A numeric epoch changed only when that shape text changes, plus
 * the row's numeric token, says exactly the same thing with two integers
 * in each cached answer.
 */
export function createSavedCountCounter(): SavedCountCounter {
  const cache = new WeakMap<object, CachedAnswers>()
  const nearGate = createAllowNearCache()
  let lastAnswer: Map<string, number> | null = null
  let lastKey = ''
  let shapeVersion = 0
  return {
    counts<T extends DocLike>(input: CachedCountsInput<T>): Map<string, number> {
      const rules = prepareRules(input, nearGate.pendingFor)
      const shape = rules.map((r) => [
        r.id,
        r.q,
        r.query.starred ? '1' : '0',
        (r.query.filters ?? []).join(','),
        r.query.folderId ?? '',
        r.folderIds ? [...r.folderIds].sort().join(',') : ''
      ].join('\u0000')).join('\u0001')
      const near = rules.map((r) => (r.options.allowNear ? '1' : '0')).join('')
      const key = [shape, near, input.corpusVersion, input.docs.length].join('\u0002')
      if (key !== lastKey) {
        lastKey = key
        shapeVersion++
      }
      const totals = new Array<number>(rules.length).fill(0)
      for (const d of input.docs) {
        // The row's own token is part of the key too: a star toggle leaves
        // the rules alone but replaces the object and its derived forms.
        const rowVersion = input.versionFor(d)
        let hit = cache.get(d)
        if (!hit || hit.shapeVersion !== shapeVersion || hit.rowVersion !== rowVersion) {
          const answers = new Uint8Array(rules.length)
          for (let i = 0; i < rules.length; i++) {
            if (matchesFor(d, rules[i]!, input)) answers[i] = 1
          }
          hit = { shapeVersion, rowVersion, answers }
          cache.set(d, hit)
        }
        for (let i = 0; i < rules.length; i++) {
          if (hit.answers[i]) totals[i] = (totals[i] ?? 0) + 1
        }
      }
      const next = new Map<string, number>(
        rules.map((r, i) => [r.id, totals[i] ?? 0] as [string, number])
      )
      // `savedCounts` is a prop of `memo(FolderTree)`. Even when the walk
      // above had nothing to change, returning a fresh Map with the same
      // numbers repainted the 256-row tree window and re-ran its cache. The
      // counter already answers per row from a WeakMap; hold the last answer
      // and hand back that same Map when every badge is where it was.
      if (lastAnswer && sameAnswerMap(lastAnswer, next)) return lastAnswer
      lastAnswer = next
      return next
    }
  }
}
