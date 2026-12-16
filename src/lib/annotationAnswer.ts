import { createCommandEpoch } from './commandEpoch'

/**
 * Which read of the annotations table is allowed to write the window's copy.
 *
 * The export menu keeps a shallow `anns` snapshot only so it can say whether
 * there is anything to carry. Four doors start a read: the mount read, the
 * debounced read after a burst of writes, the read that opens the cross-document
 * notes pane, and the re-read after a delete whose write may or may not have
 * landed. `annotations:load` has no cancellation, so their answers can arrive
 * in any order.
 *
 * The old counter was bumped only on mount and unmount. Every in-flight read
 * therefore shared one generation, and a slow answer from a debounced refresh
 * could land after `openNotes`' fresh table and roll the export menu back to a
 * snapshot without the highlight the reader had just drawn. Two reads started
 * by two different doors had no order at all. Claiming a generation when the
 * read *starts* makes the newest read the only one allowed to answer, while
 * `invalidate` on unmount still blocks every pending answer at once.
 *
 * The counter itself is the same `createCommandEpoch` the full-text commands
 * use: one rule for "which fire-and-forget answer is current", not a second
 * counter with a second set of edge cases. Pure: no React, no IPC, no clock.
 */
export interface AnnotationAnswerEpoch {
  /** A read is starting; only the newest claim may write state. */
  claim: () => number
  isCurrent: (generation: number) => boolean
  /** The pane is gone; every in-flight answer belongs to nothing now. */
  invalidate: () => void
}

export function createAnnotationAnswerEpoch(): AnnotationAnswerEpoch {
  const epoch = createCommandEpoch()
  return {
    claim: () => epoch.send(),
    isCurrent: (generation) => epoch.isCurrent(generation),
    invalidate: () => epoch.observe()
  }
}
