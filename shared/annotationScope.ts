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
 * Scoping is conservative. A mutator whose answer does not keep the scoped
 * ids in order falls back to the old full-table call: a surprise is slower,
 * never a lost mark. Pure: no Electron, no filesystem, no clock.
 */
import type { Annotation } from './types'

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

/** The contract a scoped mutator must keep to be spliced back in place:
 *  the original ids stay in their original order in the answer's prefix,
 *  and anything after that prefix is an append. A mutator that drops,
 *  reorders or renames rows does not qualify. */
export function scopedAnswerKeepsRows(
  before: readonly Annotation[],
  after: readonly unknown[]
): boolean {
  if (after.length < before.length) return false
  for (let i = 0; i < before.length; i++) {
    const b = after[i] as Annotation | undefined
    if (!b || typeof b !== 'object' || b.id !== before[i]!.id) return false
  }
  return true
}

/** Put a scoped answer back. Existing rows are replaced at their file
 *  positions; appended rows go to the table's end, matching the old rule. */
export function restoreScopedAnswer(
  rows: readonly Annotation[],
  index: AnnotationRowIndex,
  docId: string,
  after: readonly Annotation[]
): Annotation[] {
  const at = positionsIn(index, docId, rows)
  const out: Annotation[] = rows.slice()
  for (let i = 0; i < at.length; i++) out[at[i]!] = after[i]!
  for (let i = at.length; i < after.length; i++) out.push(after[i]!)
  return out
}
