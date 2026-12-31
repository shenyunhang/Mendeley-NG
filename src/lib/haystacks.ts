/**
 * The four derived search tables, built in one walk and cached per document.
 *
 * App used to hold four consecutive `useMemo`s: the haystack, its
 * separator-folded form, the corpus-wide word set, and the space-free
 * comparison form. All four depend on `docs`, so one star toggle, one
 * metadata patch or one flush of imported rows rebuilt every long string
 * for every paper in the library. Those writes are single-row changes: the
 * `Doc` object that changed is replaced, while the other few thousand keep
 * their identity, so recomputing their strings answers a question nobody
 * asked.
 *
 * The cache keys on the `Doc` object itself with a `WeakMap`, plus the two
 * other inputs the hay depends on: the scope and that paper's note. A row
 * whose object is reused but whose note changed is recomputed, and changing
 * the scope recomputes everything, exactly as the four memos did. Nothing
 * holds a `Doc` alive, so a sync that replaces the whole library releases
 * the old forms with it.
 *
 * The answers are byte-for-byte the same: `scopeHay`, `foldSeparators`,
 * `compactForComparison` and the `folded.split(' ')` word walk are the same
 * pure rules the four memos called. Only the traversal is shared.
 */

import type { Doc } from '../../shared/types'
import { sameAnswerMap } from './documentIndexes'
import { compactForComparison, foldSeparators } from './searchMatch'
import { scopeHay, type SearchScope } from './searchScope'

export interface HayForms {
  hay: string
  folded: string
  compact: string
  /** Words of the folded hay, empty ones removed. Duplicates are harmless:
   *  the consumer accumulates them into a Set. */
  words: string[]
  /** Stable for this row's forms. Increments only when they are recomputed,
   *  so a consumer can cache per-row answers without watching `docs` itself. */
  version: number
}

export interface HayDerived {
  haystack: Map<string, string>
  foldedHay: Map<string, string>
  compactFoldedHay: Map<string, string>
  corpusWords: Set<string>
  /** Increments only when the union of words changed from the last build.
   *  A star toggle recomputes one row's identical forms and leaves this
   *  token alone; adding a paper with a new word advances it, because that
   *  changes the corpus-wide near-match gate for every other row. */
  corpusVersion: number
}

/**
 * Whether two builds gave the same answer, value for value.
 *
 * `build` walks the whole library on every call but reuses each row's forms
 * object, so a star toggle, a no-op `setLib` or a flush that copied the rows
 * without replacing one produces four new tables holding exactly the same
 * strings. Those four identities are dependencies of the library search and
 * of the saved-search badges: handing React new Maps there reruns two O(N)
 * derivations and repaints the whole window for a click that changed nothing.
 * Insertion order matters for the id maps because the panes read them in the
 * order the library is in; the word set is only a membership gate.
 *
 * Pure, and exported so the identity rule can be tested against the old
 * "always a fresh answer" model.
 */
export function sameHayDerived(a: HayDerived, b: HayDerived): boolean {
  if (a === b) return true
  if (a.corpusVersion !== b.corpusVersion) return false
  if (!sameAnswerMap(a.haystack, b.haystack)) return false
  if (!sameAnswerMap(a.foldedHay, b.foldedHay)) return false
  if (!sameAnswerMap(a.compactFoldedHay, b.compactFoldedHay)) return false
  if (a.corpusWords.size !== b.corpusWords.size) return false
  for (const word of a.corpusWords) if (!b.corpusWords.has(word)) return false
  return true
}

/**
 * Whether this build's word set differs from the one the last answer owns.
 *
 * `build` runs on every `docs` identity change, so this gate is on the
 * hottest path in the library: a star toggle, a one-row patch or a flush
 * that copied the rows without replacing one all land here. The old shape
 * spread the set into an equally large array just to ask `some`, paying one
 * more allocation and one more full walk over a corpus-wide word set for a
 * question a `for...of` can answer while it stops at the first new word.
 * The size check stays: a word that disappeared must bump the version too,
 * because the near-match gate reads membership of the *current* corpus.
 *
 * Pure, and exported so the version rule can be tested answer for answer
 * against the old spread-and-some model.
 */
export function corpusWordsChanged(
  next: ReadonlySet<string>,
  previous: ReadonlySet<string>
): boolean {
  if (next.size !== previous.size) return true
  for (const word of next) if (!previous.has(word)) return true
  return false
}

/** What one row's last computation depended on. */
interface Cached {
  scope: SearchScope
  note: string | undefined
  forms: HayForms
}

export interface HayCache {
  /** Rebuild the four tables. Unchanged rows reuse their forms object. */
  build(
    docs: readonly Doc[],
    scope: SearchScope,
    noteFor: (id: string) => string | undefined
  ): HayDerived
  /** Exposed for tests and for callers that want to inspect a hit. */
  formsFor(d: Doc, scope: SearchScope, note?: string): HayForms
}

export function createHayCache(): HayCache {
  const cache = new WeakMap<Doc, Cached>()
  let formVersion = 0
  let corpusVersion = 0
  let lastWords = new Set<string>()
  let lastAnswer: HayDerived | null = null
  let previousRowCount = 0

  const formsFor = (d: Doc, scope: SearchScope, note?: string): HayForms => {
    const hit = cache.get(d)
    if (hit && hit.scope === scope && hit.note === note) return hit.forms
    const hay = scopeHay(d, scope, note)
    const folded = foldSeparators(hay)
    const words: string[] = []
    for (const word of folded.split(' ')) if (word) words.push(word)
    const forms: HayForms = {
      hay, folded, compact: compactForComparison(folded), words, version: ++formVersion
    }
    cache.set(d, { scope, note, forms })
    return forms
  }

  return {
    formsFor,
    build(docs, scope, noteFor) {
      // The other three tables are deterministic functions of the ordered
      // hay strings. Check those first: toggling a star need not reinsert
      // every word of every abstract into a new Set. Resolve notes once,
      // including when a late mismatch forces the full build below.
      const formsByRow: HayForms[] = []
      const previous = lastAnswer?.haystack
      // Duplicate ids collapse in a Map but both rows contribute words.
      let keys = previousRowCount === docs.length && previous?.size === docs.length
        ? previous.keys() : undefined
      for (const d of docs) {
        const forms = formsFor(d, scope, noteFor(d.id))
        formsByRow.push(forms)
        if (keys && (keys.next().value !== d.id || previous!.get(d.id) !== forms.hay)) {
          keys = undefined
        }
      }
      if (keys && lastAnswer) return lastAnswer
      previousRowCount = docs.length

      const haystack = new Map<string, string>()
      const foldedHay = new Map<string, string>()
      const compactFoldedHay = new Map<string, string>()
      const corpusWords = new Set<string>()
      for (let i = 0; i < docs.length; i++) {
        const d = docs[i]!
        const forms = formsByRow[i]!
        haystack.set(d.id, forms.hay)
        foldedHay.set(d.id, forms.folded)
        compactFoldedHay.set(d.id, forms.compact)
        for (const word of forms.words) corpusWords.add(word)
      }
      // A reorder or a text edit may still leave the corpus vocabulary intact.
      // Only changes to membership affect the near-match gate in queryMatches.
      if (corpusWordsChanged(corpusWords, lastWords)) corpusVersion++
      const next: HayDerived = {
        haystack, foldedHay, compactFoldedHay, corpusWords, corpusVersion
      }
      // An unchanged answer keeps the identity the panes already memoised.
      // The version gate must then compare against the word set the answer
      // owns, which has exactly the same words as this build's set.
      if (lastAnswer && sameHayDerived(lastAnswer, next)) {
        lastWords = lastAnswer.corpusWords
        return lastAnswer
      }
      lastWords = corpusWords
      lastAnswer = next
      return next
    }
  }
}
