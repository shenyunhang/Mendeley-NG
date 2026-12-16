import { createCommandEpoch } from './commandEpoch'

/**
 * Which answer to a one-off `ftStatus()` read is still allowed to write the
 * status bar.
 *
 * The status bar has several owners: the build loop publishes every 300 ms,
 * three index commands answer with the status the run *starts* with, two
 * startup polls answer on a view change, and four doors start a plain
 * `ftStatus()` read. Those reads have no cancellation and no ordering: the
 * scope selector, the empty-state shortcut, the status retry dialog and the
 * Settings page all start one in the same click that changes what is on
 * screen. `sameFtStatus` stops an identical object from repainting App, but
 * it cannot tell an older answer from a newer one — a slow read started
 * before a build began used to land after the build's progress and put
 * "not indexed" over a running index.
 *
 * Claiming a generation when the read *starts* makes the newest answer the
 * only one that may write. Any real status publication observes the counter,
 * so progress is the authority over every read in flight. This is the same
 * `createCommandEpoch` the three index commands and the annotation reads
 * use: one rule for "which fire-and-forget answer is current".
 *
 * Pure: no React, no IPC, no clock.
 */
export interface FtStatusReadEpoch {
  /** A one-off status read is starting; only the newest claim may publish. */
  claim: () => number
  /** A newer status is on screen; every pending read is old news. */
  observe: () => void
  isCurrent: (generation: number) => boolean
  /** The pane is gone; every pending answer belongs to nothing now. */
  invalidate: () => void
}

export function createFtStatusReadEpoch(): FtStatusReadEpoch {
  const epoch = createCommandEpoch()
  return {
    claim: () => epoch.send(),
    observe: () => epoch.observe(),
    isCurrent: (generation) => epoch.isCurrent(generation),
    invalidate: () => epoch.observe()
  }
}

/**
 * Whether a one-off read may write status. The view gate belongs to the
 * *error banner*, not to the answer: `changeFtPages` saves a new page budget
 * from Settings, voids the index and then asks for status, and that answer is
 * the only way the bar learns the index is gone. Gating the answer on
 * `view === 'fulltext'` used to swallow that refresh entirely, so the reader
 * left Settings with a bar still claiming an index that had just been
 * dropped. Settings explicitly opts out of the gate; the three pane doors
 * do not, so leaving for another view still cannot drag an old status back.
 */
export function ftStatusReadMayPublish(
  current: boolean,
  fulltextOnScreen: boolean,
  outsideView: boolean
): boolean {
  return current && (fulltextOnScreen || outsideView)
}

/** Only the pane that asked owns the global failure banner. A best-effort
 *  refresh from Settings has its own surfaces and must not put a full-window
 *  error line over a page budget that was already saved. */
export function ftStatusReadMayReportFailure(fulltextOnScreen: boolean): boolean {
  return fulltextOnScreen
}
