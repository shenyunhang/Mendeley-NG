/**
 * Which pointer owns a horizontal drag.
 *
 * The splitter and the column grips both declare `touch-action: none` in
 * panes.css, so the stylesheet has been promising a touch drag for a long
 * time. The hook behind them followed mouse events on `window` instead: it
 * relied on Chromium's compatibility mouse events for touch, which are
 * suppressed as soon as a pointerdown is prevented, never describe a second
 * finger, and cannot say which pointer ended the drag. Widening the CSS hit
 * area without an owning pointer would make that worse, not better.
 *
 * These three answers are the whole boundary: one pointer starts the drag,
 * only that pointer steers it, and a blur (which has no pointer id) ends it
 * while a second finger's pointerup does not. The hook still owns the frame
 * coalescing, the capture and the listener cleanup; this module only decides
 * who is allowed to touch the state. No React, no DOM, no clock.
 */

/** A second pointer cannot start a second drag, and a non-primary mouse
 *  button is not a resize. Touch and pen have no button to check. */
export function dragStartAllowed(
  pointerType: string,
  button: number,
  active: number | null
): boolean {
  if (active !== null) return false
  return pointerType !== 'mouse' || button === 0
}

/** Moves, ups and cancels from another finger are invisible to the drag.
 *  `active === null` means there is no drag to steer. */
export function dragPointerOwns(active: number | null, id: number): boolean {
  return active !== null && active === id
}

/** `blur`, a native dialog and `lostpointercapture` carry no usable id, so
 *  they always end the drag. A pointerup from a second finger must not. */
export function dragEndOwns(active: number | null, id: number | undefined): boolean {
  return id === undefined || (active !== null && active === id)
}
