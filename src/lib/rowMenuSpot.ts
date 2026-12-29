/** Where a right-click menu sits, without asking the browser anything.
 *
 * The card used to be positioned at the raw pointer coordinates on its first
 * commit and only pulled back inside the window in a layout effect. That is
 * one frame of a menu drawn half outside the window, and a caller reading its
 * box right after it appeared could see the wrong answer. The same pure rule
 * now computes the first spot from an estimated size and refines it with the
 * measured card, so both commits agree with the window.
 *
 * The window is injected so a narrow or short window can be exercised without
 * moving a real one, and so the estimate and the measurement cannot drift.
 */
import type { Spot, Viewport } from './cardSpot'

export const ROW_MENU_WIDTH = 208
export const ROW_MENU_MARGIN = 8
/** A typical card before layout: a heading, four actions and a separator. */
export const ROW_MENU_ESTIMATED_HEIGHT = 240

/** Coordinates, not object identity. NaN is a reading too: `NaN !== NaN`
 *  would make every layout effect see a moved menu and set state forever. */
export function sameMenuSpot(a: Spot | null, b: Spot): boolean {
  const same = (x: number, y: number) => x === y || (Number.isNaN(x) && Number.isNaN(y))
  return !!a && same(a.top, b.top) && same(a.left, b.left)
}

/**
 * Flip to the other side of the pointer when there is no room, then clamp.
 * Flipping alone is not enough: a scrollable card nearly as tall as the
 * window has no room either above or below the pointer, so the final clamp
 * is what guarantees every corner stays inside.
 */
export function clampMenuSpot(
  x: number,
  y: number,
  w: number = ROW_MENU_WIDTH,
  h: number = ROW_MENU_ESTIMATED_HEIGHT,
  view?: Viewport
): Spot {
  const width = Number.isFinite(w) && w > 0 ? w : ROW_MENU_WIDTH
  const height = Number.isFinite(h) && h > 0 ? h : ROW_MENU_ESTIMATED_HEIGHT
  const vw = view && Number.isFinite(view.width) && view.width > 0
    ? view.width
    : width + 2 * ROW_MENU_MARGIN
  const vh = view && Number.isFinite(view.height) && view.height > 0
    ? view.height
    : height + 2 * ROW_MENU_MARGIN
  // The pointer is the one input the three size/view gates did not cover.
  // Math.min/Math.max/Math.round carry NaN straight into `NaNpx` styles.
  const px = Number.isFinite(x) ? x : ROW_MENU_MARGIN
  const py = Number.isFinite(y) ? y : ROW_MENU_MARGIN
  const flipX = px + width + ROW_MENU_MARGIN > vw ? px - width : px
  const flipY = py + height + ROW_MENU_MARGIN > vh ? py - height : py
  const maxLeft = Math.max(ROW_MENU_MARGIN, vw - width - ROW_MENU_MARGIN)
  const maxTop = Math.max(ROW_MENU_MARGIN, vh - height - ROW_MENU_MARGIN)
  return {
    left: Math.round(Math.max(ROW_MENU_MARGIN, Math.min(flipX, maxLeft))),
    top: Math.round(Math.max(ROW_MENU_MARGIN, Math.min(flipY, maxTop)))
  }
}
