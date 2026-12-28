/**
 * The sizes of one measurement batch, with a bounded second chance.
 *
 * `boundedPageSize` turns a `getPage` that timed out, or one answered by a
 * document destroyed while the reader switched papers, into `null` rather
 * than a rejection. `sizeOfBatch` used to mark its sixteen pages as asked
 * before the reads and then drop every `null`: one transient answer left a
 * hole in `sizes`, `extendPageTops` stopped at that hole, and the whole
 * continuous column's prefix sum, visibility answer, mounted window and page
 * box froze at the pages before it. Scrolling could not repair it, because
 * `pageBoxesNear` cannot describe a box whose height is unknown, so the
 * visible set never moved again and every page below the hole stayed black.
 *
 * A hole is therefore not a page that "has no size" for the reader's lifetime:
 * it is a read that did not answer yet. This rule asks the missing slots
 * again, a bounded number of times, and still hands back one answer per page
 * in the order asked so `mergeMeasuredSizes` keeps its one-commit shape. The
 * caller owns the clock and the epoch: `stillCurrent` stops a retry that
 * belongs to a document already left, and a page that never answered stays
 * `null` so the caller can release its claim instead of holding it forever.
 *
 * Pure: no React, no pdf.js, no Electron, no clock.
 */

/** One first read and one second chance for a page that did not answer. */
export const SIZE_MEASURE_ATTEMPTS = 2

/** `attempts` is injected and is the loop's only bound: every round asks
 *  pdf.js again for every hole. A finite-but-absurd value would keep a page
 *  that never answered alive for the rest of the session, so the second
 *  chance gets a ceiling of its own, with headroom above the default. [推断] */
export const MAX_SIZE_MEASURE_ATTEMPTS = SIZE_MEASURE_ATTEMPTS * 2

export async function measuredSizeBatch<S>(
  pages: readonly number[],
  measure: (page: number) => Promise<S | null>,
  stillCurrent: () => boolean = () => true,
  attempts: number = SIZE_MEASURE_ATTEMPTS
): Promise<readonly (readonly [number, S | null])[]> {
  const rounds = Number.isFinite(attempts)
    ? Math.min(MAX_SIZE_MEASURE_ATTEMPTS, Math.max(1, Math.floor(attempts)))
    : 1
  const answered = new Map<number, S>()
  let missing = [...pages]
  for (let round = 0; round < rounds && missing.length; round++) {
    if (!stillCurrent()) break
    const got = await Promise.all(
      missing.map(async (n) => {
        try {
          return [n, await measure(n)] as const
        } catch {
          return [n, null] as const
        }
      })
    )
    if (!stillCurrent()) break
    const again: number[] = []
    for (const [n, s] of got) {
      if (s === null || s === undefined) again.push(n)
      else answered.set(n, s)
    }
    missing = again
  }
  return pages.map((n) => [n, answered.get(n) ?? null] as const)
}
