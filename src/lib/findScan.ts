/**
 * One walk of one paper, for one word.
 *
 * A find scan is not a single promise: it publishes the hits it has found so
 * far while the rest of the pages are still being read, and at the end it
 * opens the find bar.  Both of those are writes, and both belong to the word
 * that started the walk.  Keeping the word on every answer means the reader
 * never has to be told "ignore the blue boxes for a moment" — a word that
 * is no longer in the box simply has no answer on screen.
 *
 * Cancelling is only an invalidation.  It does not publish an empty answer or
 * a busy flag, because the answer already carries its word: closing the box
 * clears the word, and `answerHits` then has nothing to return.  Writing here
 * would add a render to every mount and every keystroke for no visible change,
 * which is exactly the mistake 152 had to undo.
 *
 * One more tag is needed for the document. The word can survive a paper
 * change: a term that came from the library search is re-applied to the new
 * paper, so `question` alone cannot tell the previous paper's marks from the
 * new one's. During the 250ms debounce of the fresh scan, the old answer then
 * drew its blue boxes and its hit count over the new PDF. `epoch` is supplied
 * by the caller on every `start` and checked on every read; it is optional so
 * the single-document callers and their tests keep their old shape.
 */
export interface ScanAnswer<Q, H> {
  question: Q
  hits: H[]
  done: boolean
  /** Which open document the walk belongs to. */
  epoch?: number
}

/** A handle on one walk. `alive` is checked between pages; `publish` is the
 *  incremental answer, `finish` is the last one and opens the bar. */
interface Scan<H> {
  alive: () => boolean
  publish: (hits: H[]) => void
  finish: (hits: H[]) => void
}

export interface FindScan<Q, H> {
  start: (question: Q, epoch?: number) => Scan<H>
  cancel: () => void
}

/** One answer belongs to one word in one document. When no epoch is given the
 *  question alone decides, which is what a single-document caller needs. */
export function answerMatches<Q, H>(
  answer: ScanAnswer<Q, H> | null,
  question: Q,
  epoch?: number
): boolean {
  return (
    !!answer &&
    answer.question === question &&
    (epoch === undefined || answer.epoch === epoch)
  )
}

/** The hits for the word now in the box, or `null` when it has not been
 *  answered yet. An empty array is a real answer: "this word is not here". */
export function answerHits<Q, H>(
  answer: ScanAnswer<Q, H> | null,
  question: Q,
  epoch?: number
): H[] | null {
  return answerMatches(answer, question, epoch) ? answer!.hits : null
}

/** Only the word being scanned can keep the spinner turning. A superseded
 *  scan that returned early can therefore never leave the bar busy forever. */
export function answerBusy<Q, H>(
  answer: ScanAnswer<Q, H> | null,
  question: Q,
  epoch?: number
): boolean {
  return !!answer && answerMatches(answer, question, epoch) && !answer.done
}

export function createFindScan<Q, H>(
  render: (answer: ScanAnswer<Q, H>) => void,
  onFinish: (question: Q, hits: H[]) => void
): FindScan<Q, H> {
  let generation = 0
  return {
    start(question, epoch) {
      const mine = ++generation
      render({ question, hits: [], done: false, epoch })
      return {
        alive: () => mine === generation,
        publish(hits) {
          if (mine === generation) render({ question, hits, done: false, epoch })
        },
        finish(hits) {
          if (mine === generation) {
            render({ question, hits, done: true, epoch })
            onFinish(question, hits)
          }
        }
      }
    },
    cancel() {
      ++generation
    }
  }
}
