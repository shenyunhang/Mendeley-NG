/**
 * The one answer the background `indexAddedMany` chain owns.
 *
 * Adding freshly imported papers to the full-text index used to call
 * `ftStatus(current)` twice for the same snapshot: once for the status pushed
 * to the renderer and once for the progress sender's new baseline. Each call
 * re-ran `sortedEntries(loadMeta())` and built a fresh `FtStatus`, so the
 * object the sender remembers as "what the window last saw" was never the
 * object the window actually saw. A comment claimed one snapshot for both
 * answers, but only the `Doc[]` was shared; the status answer was not.
 *
 * One imported paper in an otherwise empty index is also the one paper the
 * reader does not need to search for, so the chain starts a background build
 * when the index was empty and the library now has more than one local PDF.
 * That decision belongs with the same answer, not with a third read.
 *
 * Deliberately pure: no Electron, no filesystem, no clock, no sender.
 */

import type { FtStatus } from './types'

/** Below this many local PDFs, a build would only index the imported paper. */
export const FT_ADDED_BUILD_MIN_TOTAL = 2

export interface FtAddedAnswer {
  /** The status to publish and to accept as the sender's baseline: the very
   *  same object, so the two doors cannot disagree about what was sent. */
  publish: FtStatus
  shouldBuild: boolean
}

export function ftAddedAnswer(
  status: FtStatus,
  total: number,
  wasVoid: boolean
): FtAddedAnswer {
  return {
    publish: status,
    shouldBuild: wasVoid && total >= FT_ADDED_BUILD_MIN_TOTAL
  }
}
