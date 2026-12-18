/**
 * The two id answers the panes share are a cache, not a fresh derivation.
 *
 * `docsById` and `filteredIndex` are handed to `memo(...)` panes and rows.
 * Both used to be rebuilt from a new array identity even when the array held
 * exactly the same rows in exactly the same order: a sort whose answer did
 * not move anything, a search push that returned the same matches, or a
 * library write that copied the list without replacing a row. Every one of
 * those handed every pane a new Map with the same entries, so the folder
 * tree's cache was not enough to hold the rest of the window still.
 *
 * Three cheap checks, in order:
 *  - the array object has not changed, so neither has the answer;
 *  - the array changed but every row is the same object in the same place;
 *  - the answer was rebuilt anyway and is equal entry by entry.
 * In all three the *same Map object* is returned, which is what React's
 * memo actually compares. When a row really is replaced, a fresh answer is
 * built and becomes the new baseline; returning an old Map there would hand
 * a pane a stale Doc for the row that just changed.
 *
 * The reference walks are the old `useMemo` bodies verbatim, so a duplicate
 * id, a reordered list or an empty library cannot drift between the cached
 * answer and the one the panes used before.
 *
 * Pure: no React, no Electron, no clock.
 */

interface Identified {
  id: string
}

/** The old `docsById` body, kept as the value the cache must agree with. */
export function docsByIdReference<T extends Identified>(
  docs: readonly T[]
): Map<string, T> {
  return new Map(docs.map((d) => [d.id, d]))
}

/** The old `filteredIndex` body, kept as the value the cache must agree with. */
export function rowNumbersReference<T extends Identified>(
  docs: readonly T[]
): Map<string, number> {
  return new Map(docs.map((d, i) => [d.id, i]))
}

/** Insertion order is part of an index answer: a reordered list is a
 *  different answer even when every id still maps to the same value. */
export function sameAnswerMap<V>(a: Map<string, V>, b: Map<string, V>): boolean {
  if (a === b) return true
  if (a.size !== b.size) return false
  const keys = b.keys()
  for (const [key, value] of a) {
    if (keys.next().value !== key) return false
    if (!Object.is(b.get(key), value)) return false
  }
  return true
}

function sameRows(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false
  return true
}

interface AnswerSlot<V> {
  rows: readonly unknown[] | null
  answer: Map<string, V> | null
}

function answerFor<V, T extends Identified>(
  slot: AnswerSlot<V>,
  rows: readonly T[],
  build: (rows: readonly T[]) => Map<string, V>
): Map<string, V> {
  const { answer, rows: last } = slot
  if (answer && last && sameRows(last, rows)) {
    slot.rows = rows
    return answer
  }
  const next = build(rows)
  if (answer && sameAnswerMap(answer, next)) {
    slot.rows = rows
    return answer
  }
  slot.rows = rows
  slot.answer = next
  return next
}

export interface DocumentIndexCache {
  /** One id → Doc answer for the row menu, the reader and the three panes. */
  docsById<T extends Identified>(docs: readonly T[]): Map<string, T>
  /** One id → row-number answer for the arrow keys and the two lists. */
  rowNumbers<T extends Identified>(docs: readonly T[]): Map<string, number>
}

export function createDocumentIndexCache(): DocumentIndexCache {
  const byId: AnswerSlot<Identified> = { rows: null, answer: null }
  const numbers: AnswerSlot<number> = { rows: null, answer: null }
  return {
    docsById<T extends Identified>(docs: readonly T[]): Map<string, T> {
      return answerFor(byId, docs, docsByIdReference) as Map<string, T>
    },
    rowNumbers<T extends Identified>(docs: readonly T[]): Map<string, number> {
      return answerFor(numbers, docs, rowNumbersReference)
    }
  }
}
