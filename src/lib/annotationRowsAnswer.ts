/**
 * The main process already refuses to write `annotations.json` when a merge
 * says what is on disk. The renderer is the other half of that same chain and
 * had no such door: `annotations:load`, a debounced refresh, `openNotes`, the
 * re-read after a delete, `annotations:sync` and `annotations:edit` all cross
 * structured clone, so every row is a fresh object even when the answer says
 * exactly what is on screen.
 *
 * `setAnns` is an App-wide state: the export menu rebuilds its set of
 * annotated document ids and recomputes the export availability from it.
 * `annotationsAnswer` belongs to the reader, whose continuous pages, text
 * layers and highlight rectangles are all memoised on this one value. A
 * value-identical answer used to repaint both, several times per quiet sync.
 *
 * The rule is the main process's `annotationTableChanged`, with its bounded
 * per-row comparison and its conservative answer for an unexpected shape.
 * A functional updater returns the very object React is holding so the render
 * bails out; the epoch / document-scope rules in front of these doors are
 * left alone and still decide *which* answer is allowed to arrive here.
 *
 * Pure: no React, no IPC, no clock.
 */
import { annotationTableChanged } from '../../shared/annotationWriteDraft'
import type { ForDocument } from './documentScope'

/** Keep the array React already holds when the answer is value-identical. */
export function annotationRowsOrCurrent<T>(current: T[], answer: T[]): T[] {
  return annotationTableChanged(current, answer) ? answer : current
}

/** The same question for the reader's one-document-at-a-time answer. */
export function scopedAnnotationRowsOrCurrent<T>(
  current: ForDocument<T[]> | null,
  answer: ForDocument<T[]>
): ForDocument<T[]> {
  return current && current.docId === answer.docId &&
    !annotationTableChanged(current.value, answer.value)
    ? current
    : answer
}
