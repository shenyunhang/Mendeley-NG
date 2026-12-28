/**
 * The one value bound of the `reading:set` local write door.
 *
 * Document ids were bounded early because they become keys in a `{}` JSON
 * map. The page crossed the same process boundary unchecked, and it becomes
 * a **value** in that map: `Number(Infinity)` survives
 * `Math.floor(Infinity)` and `Math.max(1, Infinity)`, and `JSON.stringify`
 * turns it into `null`. `assertReadingRaw` at the head of the next write
 * reads `Number(null) === 0`, answers 「reading.json 含无效阅读位置」, and
 * rejects. One bad payload therefore did not lose one reading position, it
 * froze the whole table until someone deleted the file by hand; the read
 * side dropped the row too, so the pane could not even show the last good
 * page.
 *
 * A finite but astronomical page is the same shape of bad answer: the PDF
 * opens, the reader clamps what it draws, and the map keeps a number no
 * document could ever reach. One ceiling covers both.
 *
 * Pure: no clock, no fs, no Electron. Non-finite input belongs here rather
 * than in `clampToRange`, which deliberately answers the plain min/max
 * expression for every call site that used to write it out by hand.
 */
import { clampToRange } from './clamp'

/** Far above any PDF the reader can open, far below `Number.MAX_VALUE`. */
export const MAX_READING_PAGE = 100_000

/** A whole page in 1..MAX_READING_PAGE, or the first page when the payload
 *  is not a page at all. The old expression answered exactly this for every
 *  finite, positive, fractional input. */
export function normalizeReadingPage(page: unknown): number {
  const n = Number(page)
  if (!Number.isFinite(n)) return 1
  return clampToRange(Math.floor(n), 1, MAX_READING_PAGE)
}

/** pdf.js's `/Pages /Count` is an external number that several renderers use
 *  as a **loop bound**, not just as a value to draw: the find walker builds a
 *  `number[][]`, the annotation walker builds `todo` and `batches`, and the
 *  publish beat counts `1..lastPage`. `Number.isFinite` refuses NaN/Infinity
 *  but a finite, astronomical count still allocates on the main thread before
 *  any of those walks can yield. One ceiling answers all of them with the
 *  same plan, so a paper cannot make the three planners disagree. [推断] */
export function walkPageCount(raw: number): number {
  if (!Number.isFinite(raw)) return 0
  return clampToRange(Math.floor(raw), 0, MAX_READING_PAGE)
}
