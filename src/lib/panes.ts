/**
 * Pane widths, and the room every pane is guaranteed.
 *
 * The list keeps at least `MID_MIN`: a table squeezed to a couple of columns
 * is worse than a reader that is a little narrower, and without a floor a
 * drag to the far right would leave the middle pane with nothing.
 *
 * These live outside `App` because two places need them and neither owns the
 * other: the hook that restores the remembered widths, and the drag handlers
 * that work out how far a pane may be pulled before the neighbours are
 * squeezed past their floors.
 */
import { LEFT_MIN, LEFT_MAX, RIGHT_MIN, RIGHT_MAX } from '../../shared/paneBounds'
export { LEFT_MIN, LEFT_MAX, RIGHT_MIN, RIGHT_MAX } from '../../shared/paneBounds'

export const DEFAULT_LEFT_W = 240
export const DEFAULT_RIGHT_PCT = 46
export const MID_MIN = 260

/** Width of one `.splitter` in styles/panes.css. Two of them sit between
 *  three panes, so the remembered numbers have to leave room for them. */
export const PANE_SPLITTER_PX = 7
/** The right pane's CSS `min-width`. Its basis is a percentage, but a narrow
 *  window must not squeeze it below the number the stylesheet protects. */
export const RIGHT_PANE_MIN_PX = 180

/**
 * Whether the reading pane belongs in this window at all.
 *
 * A catalogue with no paper chosen has nothing to put on the right, and the
 * empty pane used to take nearly half the window to say so. The tab bar is
 * the exception: a click on blank space drops the selection but deliberately
 * leaves the open papers alone, and hiding the pane then would hide the only
 * way back to them. So the pane stays while either a paper is selected or a
 * tab is still open, and its remembered width comes back on the next click.
 *
 * Pure: the caller owns the selection and the tab list, this rule only says
 * what those two answers mean for the layout.
 */
export function rightPaneVisible(
  hasSelectedPaper: boolean,
  openPaperCount: number
): boolean {
  return hasSelectedPaper || (Number.isFinite(openPaperCount) && openPaperCount > 0)
}

export const clampNum = (v: number, lo: number, hi: number) =>
  Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo

export const clampLeft = (v: number) => Math.round(clampNum(v, LEFT_MIN, LEFT_MAX))
export const clampRight = (v: number) =>
  Math.round(clampNum(v, RIGHT_MIN, RIGHT_MAX) * 10) / 10

export interface EffectivePanes {
  leftW: number
  rightPct: number
}

/**
 * What the three panes can actually show in this window.
 *
 * The remembered widths are clamped while dragging, but not when the window
 * itself shrinks or when `config.json` is restored. CSS then shrinks the flex
 * panes to protect `MID_MIN`, while the sliders, `aria-valuenow` and the
 * inline `flexBasis` keep reporting the numbers from the wide window: a tree
 * said to be 520px wide measures 140, and nudging it by 8 writes 528 back
 * into the config, so the panes jump as soon as the window is widened again.
 *
 * The answer is the same distribution the stylesheet reaches, expressed as
 * numbers the sliders can show. `MID_MIN` gets its floor first; the remaining
 * shrink is shared by the tree and the reader in proportion to their bases
 * (both have `flex-shrink: 1`), bounded by each pane's CSS `min-width`. When
 * there is room the two inputs come back unchanged, so a normal window sees
 * no difference at all and the remembered values are never rewritten.
 */
export function fitPaneWidths(
  boxWidth: number,
  leftW: number,
  rightPct: number
): EffectivePanes {
  const left = clampLeft(leftW)
  const pct = clampRight(rightPct)
  if (!Number.isFinite(boxWidth) || boxWidth <= 0) return { leftW: left, rightPct: pct }
  const avail = boxWidth - 2 * PANE_SPLITTER_PX
  const wantedPx = Math.min(boxWidth, (pct / 100) * boxWidth)
  const need = left + wantedPx + MID_MIN - avail
  if (need <= 0) return { leftW: left, rightPct: pct }
  const total = left + wantedPx
  const fromRight = total > 0 ? (need * wantedPx) / total : need / 2
  let rightPx = Math.max(RIGHT_PANE_MIN_PX, wantedPx - fromRight)
  let fittedLeft = Math.max(LEFT_MIN, left - (need - fromRight))
  // A pane that reached its floor cannot give up the rest; the other one
  // still has to, or the list loses its guaranteed room.
  const leftover = fittedLeft + rightPx + MID_MIN - avail
  if (leftover > 0) {
    const fromLeft = Math.min(leftover, Math.max(0, fittedLeft - LEFT_MIN))
    fittedLeft -= fromLeft
    rightPx = Math.max(RIGHT_PANE_MIN_PX, rightPx - (leftover - fromLeft))
  }
  const fittedPct = clampRight(Math.round((rightPx / boxWidth) * 1000) / 10)
  // The preference is stored to one decimal place, and `RIGHT_MIN` is a
  // floor of its own. Rounding the answer back up can cost a few pixels at
  // 1920px; take them from the tree so the list still gets its floor.
  let answerLeft = Math.round(fittedLeft)
  const over = answerLeft + (fittedPct / 100) * boxWidth + MID_MIN - avail
  if (over > 0) answerLeft = Math.max(LEFT_MIN, answerLeft - Math.ceil(over))
  return { leftW: answerLeft, rightPct: fittedPct }
}
