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
import { compactForComparison, foldSeparators } from './searchMatch'
import { scopeHay, type SearchScope } from './searchScope'

export interface HayForms {
  hay: string
  folded: string
  compact: string
  /** Words of the folded hay, empty ones removed. Duplicates are harmless:
   *  the consumer accumulates them into a Set. */
  words: string[]
}

export interface HayDerived {
  haystack: Map<string, string>
  foldedHay: Map<string, string>
  compactFoldedHay: Map<string, string>
  corpusWords: Set<string>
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

  const formsFor = (d: Doc, scope: SearchScope, note?: string): HayForms => {
    const hit = cache.get(d)
    if (hit && hit.scope === scope && hit.note === note) return hit.forms
    const hay = scopeHay(d, scope, note)
    const folded = foldSeparators(hay)
    const words: string[] = []
    for (const word of folded.split(' ')) if (word) words.push(word)
    const forms: HayForms = { hay, folded, compact: compactForComparison(folded), words }
    cache.set(d, { scope, note, forms })
    return forms
  }

  return {
    formsFor,
    build(docs, scope, noteFor) {
      const haystack = new Map<string, string>()
      const foldedHay = new Map<string, string>()
      const compactFoldedHay = new Map<string, string>()
      const corpusWords = new Set<string>()
      for (const d of docs) {
        const forms = formsFor(d, scope, noteFor(d.id))
        haystack.set(d.id, forms.hay)
        foldedHay.set(d.id, forms.folded)
        compactFoldedHay.set(d.id, forms.compact)
        for (const word of forms.words) corpusWords.add(word)
      }
      return { haystack, foldedHay, compactFoldedHay, corpusWords }
    }
  }
}
