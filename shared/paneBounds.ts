/**
 * The remembered pane widths, shared by the layout hook and the config door.
 *
 * The renderer clamps restored widths with these four numbers on every
 * paint; `safeConfigPatch` used to accept any finite number for `paneLeft`
 * and `paneRight`, so a hand-edited config (or a bad IPC patch) could persist
 * `1e9` and then show 520 forever. The write boundary and the display
 * boundary now quote the same range, like `isAllowedColWidth` and
 * `isAllowedFontSize` already do.
 */

/** Narrowest / widest the left pane can be dragged to, in pixels. */
export const LEFT_MIN = 140
export const LEFT_MAX = 520
/** Narrowest / widest the right pane can be, as a percentage of the window. */
export const RIGHT_MIN = 22
export const RIGHT_MAX = 70

/**
 * Whole pixels on the left, tenths of a percent on the right: `clampLeft`
 * and `clampRight` round to exactly those precisions, so accepting a value
 * outside the range would only persist something the next restore changes.
 */
export function isAllowedPaneWidth(value: unknown, side: 'left' | 'right'): boolean {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false
  const [lo, hi] = side === 'left' ? [LEFT_MIN, LEFT_MAX] : [RIGHT_MIN, RIGHT_MAX]
  return value >= lo && value <= hi
}
