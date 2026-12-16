import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createFlashMessage, type FlashMessage } from '../flash'
import { createCardSpotter, spotState, type Spot } from '../cardSpot'
import { createFrameSchedule } from '../frameSchedule'

interface CiteItem {
  n: number
  text: string
  doc: { id: string; title?: string } | null
}

/** One entry under the pointer: its number, its text, and the library's
 *  copy of it if there is one. */
interface CiteCard {
  items: CiteItem[]
  /** The marker itself, not a rectangle copied from it. A resize reflows the
   *  page and moves the marker; a snapshot would put the card back where
   *  the marker used to be. */
  anchor: HTMLElement
}

/** How long the pointer has to get from the marker to the card's "打开"
 *  button.  The card has to be reachable: without the wait, moving towards
 *  the button closes the thing the button is on. */
const REACH_MS = 260

/**
 * The citation card itself: what it shows, where it sits, and when it goes.
 *
 * This is a clean cluster in the reader.  It answers one question — "what
 * does the entry under the pointer look like while it is being read?" — and
 * it does not need to know how the hotspots are built, which page holds
 * them, or how the reference list was parsed.  Those stay in `PdfViewer`,
 * which is the layer that owns pages.
 *
 * The controller is the one-pending-clear scheduler from 151, generalised
 * to an object payload in 156.  Keeping it here means the card is not
 * assembled out of a timer ref and three ad-hoc wrappers in the middle of a
 * fifteen-hundred-line component, and that `clear` also cancels the pending
 * hide: a card dismissed by scrolling or by turning the page no longer gets
 * a second, useless `setCite(null)` 260ms later.
 *
 * `show` deliberately takes resolved items rather than a citation marker.
 * Turning "[3]" into an entry needs the reference list and the library, and
 * neither belongs to a hook whose whole job is to place a box on screen.
 * The caller does that work and calls `keep` *before* deciding whether there
 * is anything to show: a marker whose every number is unreadable must cancel
 * the pending hide without replacing the card, because half a match is how a
 * reader is sent to a paper they did not ask about.
 */
export function useCiteCard(scope: { page: number; docId: string }) {
  const [cite, setCite] = useState<CiteCard | null>(null)
  const [spot, setSpot] = useState<Spot | null>(null)
  const cardRef = useRef<HTMLDivElement>(null)

  const timer = useRef<FlashMessage<CiteCard> | null>(null)
  if (timer.current === null) {
    timer.current = createFlashMessage<CiteCard>(setCite)
  }

  /** The pointer left the marker or the card: arrange a delayed hide. */
  const drop = () => timer.current?.hold(REACH_MS)
  /** The pointer came back onto the card: cancel that hide. */
  const keep = () => timer.current?.keep()
  /** Something moved out from under the card, or the reader opened a paper. */
  const close = () => timer.current?.clear()
  /** Put a resolved entry under the pointer. */
  const show = (items: CiteItem[], anchor: HTMLElement) =>
    timer.current?.show({ items, anchor })

  // Measured after the card is in the document and before it is painted, so
  // it is never shown at the corner it first lands in. A `position: fixed`
  // card does not move with the page: a window resize, a scroll in the PDF
  // column, a font step or a language switch all move what it hangs off, and
  // a card placed from the old boxes can sit outside the window with its
  // "打开" button out of reach. All of them go through one per-frame reading;
  // a marker torn down with its page closes the card instead of leaving it
  // over text it was never about. The controller is rebuilt with the card so
  // its `read` never closes over a previous marker.
  useLayoutEffect(() => {
    if (!cite) {
      setSpot(null)
      return
    }
    const spotter = createCardSpotter(
      () => ({
        anchor: cite.anchor.isConnected
          ? cite.anchor.getBoundingClientRect()
          : null,
        card: cardRef.current?.getBoundingClientRect() ?? null,
        view: { width: window.innerWidth, height: window.innerHeight }
      }),
      // `spotFor` returns a fresh object on every reading. Handing it to the
      // setter as-is re-rendered the whole reader on every resize event even
      // when the window had not moved the card by a single pixel.
      (next) => setSpot((prev) => spotState(prev, next)),
      () => timer.current?.clear()
    )
    // One reading per frame: a window drag or a touch scroll fires many
    // events, each forcing two layouts for the same answer.
    const frames = createFrameSchedule(
      (run) => requestAnimationFrame(run),
      (id) => cancelAnimationFrame(id),
      () => spotter.follow()
    )
    const schedule = () => frames.schedule()
    // A fixed card also stops following its marker when layout moves without
    // a resize or a scroll: Ctrl+= / Ctrl+- change --ui-fs, a language switch
    // widens a label, and the pin's close button changes the card's height.
    // None of those sends a window event, yet both boxes change. `spotState` and
    // the frame coalescing keep an observer callback that changed nothing
    // from causing a render loop.
    const observer = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(schedule)
    if (observer) {
      observer.observe(cite.anchor)
      if (cardRef.current) observer.observe(cardRef.current)
    }
    spotter.measure()
    window.addEventListener('resize', schedule)
    // Capture reaches scrolls from the pane that owns the PDF, not just the
    // window. A finger scrolling the continuous column has no wheel event,
    // so without this a pinned card stayed at the old coordinates while the
    // marker moved out from under it.
    window.addEventListener('scroll', schedule, true)
    return () => {
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', schedule, true)
      observer?.disconnect()
      frames.dispose()
      spotter.dispose()
    }
  }, [cite])

  // A card belongs to the marker it was opened for, and that marker is on a
  // page that has since been left.
  useEffect(() => {
    close()
  }, [scope.page, scope.docId])

  useEffect(() => () => timer.current?.dispose(), [])

  return { cite, spot, cardRef, show, drop, keep, close }
}
