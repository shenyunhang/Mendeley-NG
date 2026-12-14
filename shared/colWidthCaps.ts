/**
 * The one range a stored column width may occupy.
 *
 * `config:set` writes synchronously on the main thread, so a finite but
 * absurd width was the last numeric config value that could be persisted
 * without any range check. The renderer already clamps stored widths with
 * these two numbers when building `grid-template-columns`; keeping the range
 * in `shared/` means the write boundary and the display boundary cannot
 * drift apart, and `pathPolicy` can use it without importing browser code.
 */

/** Narrowest a column with no floor of its own can be dragged. */
export const MIN_COL_WIDTH_PX = 48
/** Widest any column can be dragged. Past this a single column is taking the
 *  whole window and the rest of the row is not readable anyway. */
export const MAX_COL_WIDTH_PX = 1000
/** A stored width smaller than the drag floor is harmless: `clampColWidth`
 *  raises it to `MIN_COL_WIDTH_PX` before painting and has always done so.
 *  The write boundary only refuses numbers CSS cannot represent at all. */
export const MIN_STORED_COL_WIDTH_PX = 1

/** A stored width is positive, finite and no larger than the widest column
 *  the renderer can paint. Fractional widths are fine: `clampColWidth` rounds
 *  them at paint time. Keeping the two ranges here means a hand-edited config
 *  can no longer persist `1e300` or a negative width that the window then has
 *  to rescue on every restore. */
export function isAllowedColWidth(value: unknown): boolean {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= MIN_STORED_COL_WIDTH_PX &&
    value <= MAX_COL_WIDTH_PX
  )
}
