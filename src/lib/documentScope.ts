/**
 * State that belongs to one document, and a read that may only write it while
 * that document is still the one being read.
 *
 * The bug this exists for: the reader does not remount when the paper changes,
 * so `usePdfAnnotations` used to keep the previous paper's highlights in one
 * bare array. Switching papers left them drawn over the new PDF until the new
 * file came back — the "标注 (N)" button, the sidebar list, the "撤销刚才的
 * 高亮" affordance and every highlight rectangle were all the old paper's —
 * and a slow read for the old paper could land last and overwrite the new
 * answer. Worse, any edit made during that window acted on the wrong paper's
 * annotations. The PDF document, its outline, the continuous pages, the links
 * and the references are each loaded behind a `dead` flag in that same
 * component; annotations were the one keyed read without one.
 *
 * Two rules, the same shape as the full-text search: every value carries the
 * id of the document it belongs to, so a mismatch cannot be drawn; every read
 * carries a generation, so a superseded read cannot write at all. There is
 * deliberately no timer here. A search is debounced because typing starts one
 * per keystroke; a file read starts once and should start at once. The extra
 * method this one needs is a bare `cancel`, so a highlight made by hand can
 * invalidate a read that is already on its way without scheduling anything.
 *
 * Nothing here knows about React, Electron, PDFs or the DOM. The read and the
 * renderer are injected so the ordering can be checked by resolving promises
 * by hand rather than by sleeping.
 */

import { ignoreFailure, FAILURE } from '../../shared/failures'

export interface ForDocument<T> {
  docId: string
  value: T
}

/**
 * `undefined` means "no answer for this document yet". An empty array is an
 * answer — a paper with no highlights — and must not be confused with it, or
 * the reader would wait forever for marks that were already counted.
 */
export function valueForDocument<T>(
  state: ForDocument<T> | null,
  docId: string
): T | undefined {
  return state && state.docId === docId ? state.value : undefined
}

/** The identity rule of a document-scoped scalar state.
 *
 *  The array answers already have one (`scopedAnnotationRowsOrCurrent`): a
 *  read that crossed structured clone says the same thing, so React should
 *  keep the object it already holds. The scalar answers of the same reader —
 *  whether the read failed, which highlight is selected, which one was just
 *  made — were rebuilt on every read, every retry and every repeated press,
 *  so a no-op handed a new `ForDocument` to every memo downstream.
 *
 *  This is only about identity. Generation still belongs to
 *  `createDocumentLoad`: A -> B -> A cannot be told from never having left A
 *  by comparing values, and no caller may use this to decide whether a read
 *  is allowed to write.
 */
export function forDocumentOrCurrent<T>(
  current: ForDocument<T> | null,
  next: ForDocument<T>
): ForDocument<T> {
  return current && current.docId === next.docId && Object.is(current.value, next.value)
    ? current
    : next
}

export interface DocumentLoad {
  /** Read for `docId`, superseding any read still in flight. */
  start: (docId: string) => void
  /** Invalidate an in-flight read without writing: on unmount, on a document
   *  switch, and whenever a local edit should win over a read already out. */
  cancel: () => void
}

export function createDocumentLoad<T>(
  load: (docId: string) => Promise<T>,
  render: (state: ForDocument<T>) => void,
  /** What a failed read answers with. */
  empty: T,
  /** Also tell the caller a read failed, so the empty answer can say so and
   *  offer a retry. Optional: a caller that has no retry affordance keeps
   *  exactly the old behaviour. Only the current generation is reported, so
   *  an old paper's late failure cannot put an error line on the new one. */
  onFailure?: (docId: string) => void
): DocumentLoad {
  let generation = 0
  return {
    start(docId) {
      const mine = ++generation
      // `.then` with both arms handles the *read's* rejection. The promise it
      // returns is a different answer: a throwing `render`/`onFailure` would
      // reject that derived answer with no owner. Name its tail so the
      // generation rule stays in charge of visibility and nothing else.
      void load(docId).then(
        (value) => {
          if (mine === generation) render({ docId, value })
        },
        () => {
          if (mine !== generation) return
          render({ docId, value: empty })
          onFailure?.(docId)
        }
      ).catch((e: unknown) => ignoreFailure(FAILURE.settledAnswerTail, e))
    },
    cancel() {
      ++generation
    }
  }
}

/**
 * The document a panel is showing, readable synchronously by an async action
 * that started under an earlier one.
 *
 * The two rules above are about *a read*: one value carries its docId, one
 * read carries a generation. A details panel also starts work that is not a
 * read of one value — a lookup begun by a click, a note saved by a blur, a
 * patch applied by choosing a candidate row — and every one of those awaits
 * something that can outlive the paper on screen. They all need the same
 * question answered: is the document that started this still the one shown?
 *
 * `switchTo` is meant to be called during render rather than from an effect:
 * a ref updated only in an effect still holds the previous document to every
 * other effect in that same commit, and a promise resolving in that window
 * would walk straight through a stale guard (155).
 */
interface DocumentScope {
  switchTo(docId: string): void
  /** Pass the epoch captured before an await: a value comparison alone
   *  cannot tell A -> B -> A from never having left A. */
  isCurrent(docId: string, epoch?: number): boolean
  current(): string
  epoch(): number
}

export function createDocumentScope(initialDocId: string): DocumentScope {
  let docId = initialDocId
  let epoch = 0
  return {
    switchTo(id: string) {
      // Only a real switch advances the epoch. switchTo runs on every
      // render, so counting re-renders would reject every pending action.
      if (id !== docId) {
        docId = id
        epoch++
      }
    },
    isCurrent(id: string, at: number = epoch) {
      return id === docId && at === epoch
    },
    current() {
      return docId
    },
    epoch() {
      return epoch
    }
  }
}
