import type { Doc } from '../../shared/types'
import { idIndex } from './refly'

/**
 * The identifier index is an answer cache, not a fresh derivation.
 *
 * `refIx` answers "which paper in the library is this reference" for every
 * hover and every link on a page, so it is built once from the whole library
 * and read in constant time after that. But a star toggle, a download flush
 * or a library write that copied the list gives `docs` a new array identity
 * with exactly the same row objects, and `useMemo` then walked thousands of
 * DOIs and arXiv ids again, followed by the FNV walk in `idIndexVersion`.
 * `documentIndexes.ts` and `libraryOrder.ts` already hold still in that case;
 * this was the last large derived answer that did not.
 *
 * The rule is identity, not equality of fields. A row whose object changed
 * may become the first carrier of an identifier, or may already be the Doc a
 * map points at; handing out an old index there would give the reader a stale
 * Doc for the paper under the cursor. Only when the rebuilt maps agree key by
 * key, in insertion order, with the very same row objects may the *same*
 * index be returned. `idIndex` stays the reference walk, so first-paper-wins,
 * insertion order and empty libraries cannot drift from the old wiring.
 *
 * Pure: no React, no Electron, no clock.
 */

export type RefIndex = ReturnType<typeof idIndex>

function sameRows(a: readonly Doc[], b: readonly Doc[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false
  return true
}

/** Insertion order is part of the answer: `idIndexVersion` hashes the maps
 *  in that order, so a reordered library must not reuse an old index. */
function sameIndexMap(a: Map<string, Doc>, b: Map<string, Doc>): boolean {
  if (a === b) return true
  if (a.size !== b.size) return false
  const keys = b.keys()
  for (const [key, value] of a) {
    if (keys.next().value !== key) return false
    if (!Object.is(b.get(key), value)) return false
  }
  return true
}

/** Two index answers are interchangeable only when both maps agree. */
export function sameRefIndex(a: RefIndex, b: RefIndex): boolean {
  return a === b || (sameIndexMap(a.doi, b.doi) && sameIndexMap(a.arxiv, b.arxiv))
}

export interface RefIndexCache {
  /** The whole library's identifiers, in the current row order. */
  index(docs: Doc[]): RefIndex
}

export function createRefIndexCache(): RefIndexCache {
  const slot: { rows: readonly Doc[] | null; answer: RefIndex | null } = {
    rows: null,
    answer: null
  }
  return {
    index(docs) {
      if (slot.answer && slot.rows && sameRows(slot.rows, docs)) {
        slot.rows = docs
        return slot.answer
      }
      const next = idIndex(docs)
      if (slot.answer && sameRefIndex(slot.answer, next)) {
        slot.rows = docs
        return slot.answer
      }
      slot.rows = docs
      slot.answer = next
      return next
    }
  }
}
