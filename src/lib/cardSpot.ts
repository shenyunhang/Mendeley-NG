/** Where a fixed card sits, without asking the browser anything.
 *
 * `usePopSpot` in `popspot.ts` owned this rule, but read `window` directly.
 * That is fine for a card hanging off a button that never moves, and it is
 * not fine for a card hanging off a marker in a PDF: the reader can resize
 * the window while the card is open, and the marker is redrawn with its
 * page.  Putting the viewport and both boxes in the caller's hands makes
 * the rule possible to ask about a resize that has not happened in a
 * browser yet, which is the only way to test it without moving a real
 * window in the smoke run.
 */

export interface Spot {
  top: number
  left: number
}

export interface Viewport {
  width: number
  height: number
}

/** The part of a DOMRect the placement rule actually reads. */
export interface Box {
  top: number
  bottom: number
  left: number
  width: number
  height: number
}

/** How far below its anchor a card sits, and how far off the window edge. */
export const GAP = 4

/**
 * Cards used to be placed by CSS, `top: calc(100% + 4px)` under a button
 * with `position: relative`.  That stopped working when the bar was allowed
 * to scroll sideways: a box that scrolls on one axis clips on the other, so
 * `overflow-x: auto` turns `overflow-y` into `auto` as well, and a card
 * below the button is cut off at the bar's bottom edge — the menu opens and
 * there is nothing there.  Nothing about the card itself says so.
 *
 * `position: fixed` escapes the clip, being measured against the viewport
 * rather than against a scrolling box.  The price is that the coordinates
 * have to be worked out here, and that a card has to know where it hangs
 * off the bottom of the window.
 */
export function spotFor(anchor: Box, card: Box, view: Viewport): Spot {
  // A measured rect or an injected viewport can carry a non-finite number.
  // Math.min/Math.max/Math.round all preserve NaN, so one bad reading used
  // to become `NaNpx` on a fixed card that is still in the tab order.
  const safe = (v: number) => Number.isFinite(v) ? v : 0
  const aBottom = safe(anchor.bottom)
  const aTop = safe(anchor.top)
  const aLeft = Number.isFinite(anchor.left) ? anchor.left : GAP
  const cardHeight = safe(card.height)
  const cardWidth = safe(card.width)
  const vh = safe(view.height)
  const vw = safe(view.width)
  let top = aBottom + GAP
  // upwards rather than off the bottom, and only when there is no room below
  if (top + cardHeight > vh - GAP) {
    top = Math.max(GAP, aTop - cardHeight - GAP)
  }
  // The anchor can be left of the window when the toolbar has scrolled
  // sideways. Clamping only inside the right-overflow branch left that
  // reading at a negative `left`, cutting off the card's checkboxes and
  // column names with no later reading to pull it back.
  const left = Math.max(GAP, Math.min(aLeft, vw - cardWidth - GAP))
  const placed = (v: number) => Math.round(Number.isFinite(v) ? v : GAP)
  return { top: placed(top), left: placed(left) }
}

/**
 * Whether the marker the card hangs off is still in the window at all.
 *
 * A finger scrolling the continuous column, dragging the scroll bar, or a
 * font step that reflows the page can move the marker out of the viewport
 * without tearing down the page it lives on. `spotFor` only clamps the card
 * to the window edges, so in that case the card stays pinned at an edge —
 * showing an entry for a citation the reader can no longer see, with its
 * "打开" button still tempting a jump to a paper from a passage left behind.
 * An anchor that has fully left the window is the same answer as a torn-down
 * anchor: the card is about something that is no longer on screen.
 *
 * The test is "fully outside", not "partly clipped". A marker half hidden at
 * the edge of a narrow pane is still a marker the reader is looking at, and
 * the card should be placed from it rather than closed under the pointer.
 */
export function anchorInView(anchor: Box, view: Viewport): boolean {
  return (
    anchor.bottom > 0 &&
    anchor.top < view.height &&
    anchor.left + anchor.width > 0 &&
    anchor.left < view.width
  )
}

/** Coordinates, not object identity. `spotFor` allocates a fresh `Spot` for
 *  every reading, so a state setter that takes the object as-is re-renders
 *  the card on every scroll event even while the anchor sits in a fixed bar.
 *  The card only has to move when a coordinate actually moves. */
export function sameSpot(a: Spot | null, b: Spot): boolean {
  const same = (x: number, y: number) => x === y || (Number.isNaN(x) && Number.isNaN(y))
  return !!a && same(a.top, b.top) && same(a.left, b.left)
}

/** What a state setter should answer when a fresh reading arrives. `spotFor`
 *  allocates a new object every time, so returning `next` as-is re-renders the
 *  card on every resize even when the window did not move it by a pixel.
 *  Returning `prev` lets React's Object.is check bail out of the whole render. */
export function spotState(prev: Spot | null, next: Spot | null): Spot | null {
  return next && sameSpot(prev, next) ? prev : next
}

interface SpotReading {
  /** Null when the marker has been torn down with the page it was on. */
  anchor: Box | null
  /** Null while the card has not been laid out yet. */
  card: Box | null
  view: Viewport
}

interface CardSpotter {
  /** Measure once, after the card is in the document, before it is painted. */
  measure: () => void
  /** The window changed size: measure again, or close a card whose marker
   *  has gone.  Both boxes are read afresh, because a resize reflows the
   *  page and moves the marker as well as changing the viewport. */
  resize: () => void
  /** Layout moved without a window resize: a nested pane scrolled, a font
   *  step changed the marker's line box, or a language switch widened the
   *  card. The answer is the same as a resize -- re-place from fresh boxes,
   *  and close a card whose marker left with its page. Keeping the two names
   *  lets the callers say which of them happened without a second rule for
   *  what to do about it. */
  follow: () => void
  /** The card is gone: no later reading may write anything. */
  dispose: () => void
}

/**
 * The one-shot measurement was the bug. A card placed once with
 * `position: fixed` keeps its old coordinates when the window changes, so
 * narrowing the window leaves it outside the new viewport with no way to
 * reach "打开". Re-measuring also has to answer what happens when the
 * marker is no longer there: a card with nothing to hang off is a card
 * about a page the reader has left, so it closes rather than being placed
 * from stale coordinates.
 *
 * `read` is injected so this controller has no DOM and no React in it.
 * `onGone` is separate from `render` because closing a card is the flash
 * controller's business, not the placement rule's.
 */
export function createCardSpotter(
  read: () => SpotReading,
  render: (spot: Spot | null) => void,
  onGone: () => void
): CardSpotter {
  let live = true
  const apply = (fromResize: boolean) => {
    if (!live) return
    const r = read()
    if (!r.anchor) {
      // On the first measure a missing anchor is just layout timing: the
      // card is hidden until it can be placed. On a resize it means the
      // marker left with its page, and the card must not stay behind.
      if (fromResize) onGone()
      else render(null)
      return
    }
    // Only a *movement* reading asks about the viewport. The first measure
    // still places the card from the marker that opened it, even when that
    // marker's rectangle sits outside the window: a card opened by a press
    // or a hover is about a marker the reader just acted on, and hiding it
    // on the same commit would look like the press did nothing. Once the
    // card is up, a scroll or a layout change that takes the marker fully
    // out of the window is the same answer as a torn-down anchor.
    if (fromResize && !anchorInView(r.anchor, r.view)) {
      onGone()
      return
    }
    if (!r.card) {
      render(null)
      return
    }
    render(spotFor(r.anchor, r.card, r.view))
  }
  return {
    measure: () => apply(false),
    resize: () => apply(true),
    follow: () => apply(true),
    dispose: () => {
      live = false
    }
  }
}
