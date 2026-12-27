import { useLayoutEffect, useState, type RefObject } from 'react'
import { sameSpot, spotFor as placeIn, type Spot } from './cardSpot'

export type { Spot } from './cardSpot'

/**
 * Where a card goes, against this window. The rule itself lives in
 * `cardSpot.ts` and takes the viewport as an argument, so the citation card
 * can be re-placed after a resize instead of being measured only once (159).
 * This wrapper keeps the four callers of `usePopSpot` reading the way they
 * always did, with the live window as their viewport.
 */
export function spotFor(anchor: DOMRect, card: DOMRect): Spot {
  return placeIn(anchor, card, {
    width: window.innerWidth,
    height: window.innerHeight
  })
}

/**
 * The spot for a card that is in the DOM, worked out after it has been laid
 * out and before the browser paints — so it is never shown at the place it
 * first landed, which is inside the bar.  Measured again when the window
 * changes size, because a fixed card does not move with its button.
 *
 * `visible` is for a caller that stays mounted but renders its card only
 * while open. Both refs are stable, so without it this effect runs once at
 * mount — when the card is not in the DOM yet — and never again: `place()`
 * has nothing to measure, `spot` stays null, and the card is left at its
 * CSS static position with none of `spotFor`'s window-edge clamping. A
 * caller whose whole component mounts together with its card is already in
 * the DOM on the first effect and need not pass anything (160).
 */
export function usePopSpot(
  anchor: RefObject<HTMLElement>,
  card: RefObject<HTMLElement>,
  visible?: boolean
): Spot | null {
  const [spot, setSpot] = useState<Spot | null>(null)
  useLayoutEffect(() => {
    let frame = 0
    const place = () => {
      const a = anchor.current?.getBoundingClientRect()
      const c = card.current?.getBoundingClientRect()
      // Two forced layouts are enough; a third one for a state update whose
      // value is the same as the last one is not. `spotFor` always returns a
      // new object, so React's Object.is check needs the explicit comparison.
      if (a && c) {
        const next = spotFor(a, c)
        setSpot((prev) => (sameSpot(prev, next) ? prev : next))
      }
    }
    // The first reading still happens in the layout effect, before the card
    // is painted at its CSS static position. Later readings are per frame:
    // a scroll in the results pane or the PDF column fires many events in
    // one frame, and each reading forces a layout of the whole window.
    const schedule = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        place()
      })
    }
    place()
    // `visible` is a dependency, so the effect re-runs and calls `place()`
    // again on the frame the card opens. A closed card has no box to follow:
    // four permanently mounted toolbar menus each used to keep a capture
    // scroll listener, a resize listener and a ResizeObserver alive for the
    // whole session, and every pane scroll forced eight layouts per frame.
    if (visible === false) return
    // A fixed card also stops following its button when layout moves without
    // a window resize: Ctrl+= / Ctrl+- change --ui-fs, a language switch
    // widens a label, and saving a view adds a row to the column card. None
    // of those is a resize or scroll event, yet the button and the card's
    // height both move. `sameSpot` and the frame coalescing above keep an
    // observer callback that changed nothing from causing a render loop.
    const observer = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(schedule)
    if (observer) {
      if (anchor.current) observer.observe(anchor.current)
      if (card.current) observer.observe(card.current)
    }
    // The bar scrolls sideways, and a fixed card does not follow the anchor
    // when a scrolling ancestor moves.  Re-measure on any scroll in the
    // window, not just on resize; capture reaches scrolls from nested panes.
    // Width and height are all `spotFor` reads from the card, so a card that
    // is not in the DOM simply leaves `place()` with nothing to measure.
    window.addEventListener('resize', schedule)
    window.addEventListener('scroll', schedule, true)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      observer?.disconnect()
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', schedule, true)
    }
  }, [anchor, card, visible])
  return spot
}
