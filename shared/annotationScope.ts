/**
 * Read one paper's marks out of the annotation table without walking it.
 *
 * `annotations.json` is one flat table for the whole library. A start-up sync
 * asks the cloud about one paper at a time, and at the head of the write
 * chain each answer used to run `applyMergedAnnotations` over every row:
 * `current.filter` plus a loop over `current` is O(highlights) even when the
 * paper has three marks and nothing changed. Two thousand annotated papers
 * on a ten-thousand-row table meant twenty million row visits in the quiet
 * window right after the window appeared, all on the main process.
 *
 * The chain head already keeps a private, nanosecond-checked parse. Giving
 * it a docId -> row positions index lets a scoped mutator receive only the
 * paper's own rows, then put its answer back at exactly those positions.
 * Rows the mutator appends go to the end of the table, which is where the
 * full-table rule used to put them, so file order and the reader's mark
 * order do not change.
 *
 * Scoping is conservative. The answer must be an in-order subsequence of
 * the paper's ids plus brand-new appends, so a replace, a removal and an
 * append all take the fast path; a reorder, rename or duplicate falls back
 * to the old full-table call. A surprise is slower, never a lost mark.
 * Pure: no Electron, no filesystem, no clock.
 */
import type { Annotation } from './types'
import { sameJsonValue } from './jsonValue'

/** Depth of a row's known shape: row -> rects/pos array -> box -> number.
 *  The same bound the whole-table write guard uses, so an exotic answer
 *  takes the safe always-write path instead of being called a no-op. */
const MAX_SCOPED_COMPARE_DEPTH = 4

/** docId -> positions in the file-ordered row array. */
export type AnnotationRowIndex = Map<string, number[]>

export function annotationRowIndex(rows: readonly Annotation[]): AnnotationRowIndex {
  const index: AnnotationRowIndex = new Map()
  for (let i = 0; i < rows.length; i++) {
    const a = rows[i]
    if (!a || typeof a !== 'object') continue
    const docId = a.docId
    if (typeof docId !== 'string' || !docId) continue
    const at = index.get(docId)
    if (at) at.push(i)
    else index.set(docId, [i])
  }
  return index
}

/** The index is built from the very same rows it is used with. Keeping the
 *  bounds check here means a stale or mismatched index can never hand the
 *  mutator `undefined` rows or put them back into the file. */
function positionsIn(index: AnnotationRowIndex, docId: string, rows: readonly Annotation[]): number[] {
  const at = index.get(docId)
  if (!at) return []
  return at.every((p) => Number.isInteger(p) && p >= 0 && p < rows.length)
    ? at
    : at.filter((p) => Number.isInteger(p) && p >= 0 && p < rows.length)
}

/** Only this paper's rows, in file order. A fresh small array on purpose:
 *  the mutator may return it unchanged as its "nothing to do" answer. */
export function annotationScopedRows(
  rows: readonly Annotation[],
  index: AnnotationRowIndex,
  docId: string
): Annotation[] {
  const at = positionsIn(index, docId, rows)
  const out: Annotation[] = new Array(at.length)
  for (let i = 0; i < at.length; i++) out[i] = rows[at[i]!]!
  return out
}

/** No new array, no whole-table comparison: the scoped answer is a no-op. */
export function scopedAnswerIsSame(
  before: readonly Annotation[],
  after: readonly Annotation[]
): boolean {
  if (before === after) return true
  if (before.length !== after.length) return false
  for (let i = 0; i < before.length; i++) if (before[i] !== after[i]) return false
  return true
}

/**
 * The contract a scoped mutator must keep to be spliced back in place.
 *
 * The answer's leading entries are an in-order subsequence of `before` by
 * id, so a row may be replaced or removed; entries after that prefix are
 * appends carrying brand-new ids. A mutator that reorders, renames or
 * duplicates rows does not qualify and is answered with the old whole-table
 * call instead. Deleting one highlight is exactly a one-row removal, and
 * sending it through the whole table just because the answer got shorter
 * would walk every mark in the library for one gesture.
 */
export interface ScopedAnswerPlan {
  /** Positions in the scoped `before` (file order) that survived. */
  positions: number[]
  /** Index in `after` where the appended rows begin. */
  appendFrom: number
}

export function scopedAnswerPlan(
  before: readonly Annotation[],
  after: readonly unknown[]
): ScopedAnswerPlan | null {
  const beforeIds = new Set<string>()
  for (const b of before) {
    if (!b || typeof b !== 'object' || typeof b.id !== 'string') return null
    beforeIds.add(b.id)
  }
  // Duplicate ids in the chain head's rows are already a damaged index.
  if (beforeIds.size !== before.length) return null
  const positions: number[] = []
  let cursor = 0
  let appendFrom = after.length
  for (let i = 0; i < after.length; i++) {
    const a = after[i] as Annotation | undefined
    if (!a || typeof a !== 'object' || typeof a.id !== 'string') return null
    let at = cursor
    while (at < before.length && before[at]!.id !== a.id) at++
    if (at === before.length) {
      // Everything left must be an append. An id that already belongs to
      // `before` here means a reorder or a duplicate, not a new row.
      for (let k = i; k < after.length; k++) {
        const x = after[k] as Annotation | undefined
        if (!x || typeof x !== 'object' || beforeIds.has(x.id as string)) return null
      }
      appendFrom = i
      break
    }
    positions.push(at)
    cursor = at + 1
  }
  return { positions, appendFrom }
}

export function scopedAnswerKeepsRows(
  before: readonly Annotation[],
  after: readonly unknown[]
): boolean {
  return scopedAnswerPlan(before, after) !== null
}

/**
 * Did a scoped mutator's answer actually change anything?
 *
 * The chain head used to answer this with `annotationTableChanged(current,
 * next)` even when it already knew exactly which positions the answer could
 * have touched. On a real write that walks every highlight in the library,
 * and on a table of ten thousand rows it does so for every single
 * highlight drawn in the reader. Only the paper's own rows can differ here:
 * a surviving row is compared by value, a missing position is a removal,
 * and anything after the plan's prefix is an append. A plan that does not
 * qualify answers `true` and falls back to the old whole-table comparison.
 *
 * Pure: no Electron, no filesystem, no clock.
 */
export function scopedAnswerChanged(
  before: readonly Annotation[],
  after: readonly unknown[]
): boolean {
  const plan = scopedAnswerPlan(before, after)
  if (!plan) return true
  if (plan.positions.length !== before.length) return true
  if (plan.appendFrom < after.length) return true
  for (let i = 0; i < plan.positions.length; i++) {
    if (!sameJsonValue(before[plan.positions[i]!], after[i], MAX_SCOPED_COMPARE_DEPTH)) {
      return true
    }
  }
  return false
}

/**
 * Did the whole-table fallback actually change anything?
 *
 * A scoped mutator whose answer reorders, renames or duplicates ids is
 * answered by calling the mutator again with the whole table. That answer
 * then went through `annotationTableChanged`, which value-compares every
 * highlight in the library: a second full walk on top of the one the
 * mutator just did, for one paper's surprise.
 *
 * The mutators that reach this door are pure and spread rows they do not
 * intend to change, so rows outside the paper keep their identity. When
 * that holds, only the paper's own positions can differ by value and the
 * answer is the same as the whole-table guard's without visiting the
 * other papers' rects and boxes. A mutator that rebuilt an outside row,
 * or an index that does not describe the paper, answers `null` and the
 * caller takes the old guard — slower, never wrong.
 *
 * Pure: no Electron, no filesystem, no clock.
 */
export function scopedFallbackChanged(
  before: readonly Annotation[],
  after: readonly Annotation[],
  index: AnnotationRowIndex,
  docId: string
): boolean | null {
  if (before === after) return false
  // The whole-table guard answers "changed" on a different length without
  // looking at any row, so this branch is exactly as safe.
  if (before.length !== after.length) return true
  // `annotationRowIndex` collects positions in ascending file order, so one
  // cursor answers "is this paper's row" without a Set per write. A stale
  // index with a position behind the cursor is still safe: the row is simply
  // treated as unowned, and a rebuilt row there declines the fast answer.
  const at = positionsIn(index, docId, before)
  let cursor = 0
  for (let i = 0; i < before.length; i++) {
    while (cursor < at.length && at[cursor]! < i) cursor++
    if (at[cursor] === i) {
      cursor++
      if (!sameJsonValue(before[i], after[i], MAX_SCOPED_COMPARE_DEPTH)) return true
    } else if (before[i] !== after[i]) {
      return null
    }
  }
  return false
}

/** Put a scoped answer back. Surviving rows are replaced at their file
 *  positions, removed ones are skipped, and appended rows go to the table's
 *  end — the same order the old full-table rules produced. */
export function restoreScopedAnswer(
  rows: readonly Annotation[],
  index: AnnotationRowIndex,
  docId: string,
  after: readonly Annotation[]
): Annotation[] {
  const at = positionsIn(index, docId, rows)
  const plan = scopedAnswerPlan(annotationScopedRows(rows, index, docId), after)
  // The caller checks the contract first; answering with an untouched copy
  // keeps this door safe if it is ever reached on its own.
  if (!plan) return rows.slice()
  const replaced = new Map<number, Annotation>()
  for (let i = 0; i < plan.positions.length; i++) {
    replaced.set(at[plan.positions[i]!]!, after[i]!)
  }
  const scopedPositions = new Set(at)
  const out: Annotation[] = []
  for (let i = 0; i < rows.length; i++) {
    if (replaced.has(i)) out.push(replaced.get(i)!)
    else if (!scopedPositions.has(i)) out.push(rows[i]!)
  }
  for (let i = plan.appendFrom; i < after.length; i++) out.push(after[i]!)
  return out
}
