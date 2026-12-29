/**
 * A touch reader's equivalent of the browser's hover tooltip.
 *
 * Almost every dense control in this app explains itself with a native
 * `title`: what a column grip does, where a PDF link goes, what a shortcut
 * copies. Those sentences only exist for a mouse. A finger has no hover
 * state, and Chromium does not synthesise `title` from a tap, so the same
 * controls are unexplained on a touch screen. A long press is the platform's
 * answer for this, but it has to be a rule rather than an inline timer:
 * scroll, a second finger, a move past the slop, a cancelled pointer and the
 * component's unmount all have to reach the same timer.
 *
 * Two clocks per press. The first waits out an ordinary tap (a tap lifts long
 * before 500ms and clears it); the second gives the reader time to lift the
 * finger and read the sentence, so the bubble does not vanish on `pointerup`.
 * Only non-mouse pointers arm anything, which keeps the mouse-driven window
 * and its measured rectangles exactly as they were.
 *
 * Pure: no React, no DOM, no Electron. The clock, the show callback and the
 * hide callback are injected, so the event grid is checked without waiting.
 */
import type { TimeoutClock } from '../../shared/clocks'

export const TOOLTIP_PRESS_MS = 500
export const TOOLTIP_VISIBLE_MS = 4000
/** A fingertip is not a pixel. Below this travel the press is still a press. */
export const TOOLTIP_PRESS_SLOP = 12

export interface TooltipTarget {
  title: string
  x: number
  y: number
}

export interface TooltipPress {
  down: (pointer: { id: number; type: string; title: string; x: number; y: number }) => void
  move: (pointer: { id: number; x: number; y: number }) => void
  up: (id: number) => void
  cancel: (id: number) => void
  /** Scroll, resize, keyboard or a second finger: the anchor has moved. */
  invalidate: () => void
  dispose: () => void
}

export function tooltipPressIsEligible(type: string): boolean {
  return type !== 'mouse' && type !== ''
}

export function tooltipPressWithinSlop(
  from: { x: number; y: number },
  to: { x: number; y: number }
): boolean {
  return Math.abs(to.x - from.x) <= TOOLTIP_PRESS_SLOP &&
    Math.abs(to.y - from.y) <= TOOLTIP_PRESS_SLOP
}

/** Where the shown bubble sits on a window of `w` x `h`. */
export function tooltipBox(
  x: number,
  y: number,
  w: number,
  h: number,
  width = 280,
  height = 64
): { left: number; top: number } {
  // Pointer coordinates and window readings are the six inputs behind a
  // `position: fixed` bubble. Math.min/max propagate NaN from any of them
  // into `NaNpx`, so the bubble stays in the accessibility tree but is
  // nowhere near the control it explains.
  const safe = (v: number, fallback: number) => Number.isFinite(v) ? v : fallback
  const px = safe(x, 0)
  const py = safe(y, 0)
  const vw = safe(w, 296)
  const vh = safe(h, 80)
  const bw = safe(width, 280)
  const bh = safe(height, 64)
  return {
    left: Math.max(8, Math.min(px - bw / 2, vw - bw - 8)),
    top: Math.max(8, Math.min(py + 24, vh - bh - 8))
  }
}

/**
 * The same bubble for a control reached with the keyboard.
 *
 * Chromium only shows a native `title` on hover, so tabbing to an icon-only
 * button announces its accessible name but never the longer sentence the
 * `title` carries. `TouchTooltip` gates the call on `:focus-visible`, which
 * is the browser's own answer for "this focus came from the keyboard", so a
 * mouse press does not get a second tooltip next to the native one. The
 * anchor is the control's bottom centre; `tooltipBox` still clamps it to
 * the window on the way out.
 */
export function tooltipFocusTarget(
  title: string,
  rect: { left: number; top: number; width: number; height: number }
): TooltipTarget | null {
  const trimmed = title.trim()
  if (!trimmed) return null
  return {
    title: trimmed,
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height
  }
}

export function createTooltipPress(
  clock: TimeoutClock,
  show: (target: TooltipTarget) => void,
  hide: () => void
): TooltipPress {
  interface Pending {
    id: number
    target: TooltipTarget
  }
  let pending: Pending | null = null
  let shown = false
  let pressTimer: unknown = null
  let visibleTimer: unknown = null

  const clearPress = () => {
    if (pressTimer !== null) clock.clear(pressTimer)
    pressTimer = null
  }
  const clearVisible = () => {
    if (visibleTimer !== null) clock.clear(visibleTimer)
    visibleTimer = null
  }
  const doHide = () => {
    if (!shown) return
    shown = false
    hide()
  }
  const reset = () => {
    pending = null
    clearPress()
    clearVisible()
    doHide()
  }

  return {
    down({ id, type, title, x, y }) {
      // A second finger turns one press into a gesture. The anchor the first
      // finger measured is no longer what the reader is pointing at, and
      // starting a fresh press under the new id would show a bubble for a
      // pinch or a two-finger scroll.
      if (pending && pending.id !== id) {
        reset()
        return
      }
      if (pending || shown || !tooltipPressIsEligible(type) || !title.trim()) return
      pending = { id, target: { title: title.trim(), x, y } }
      pressTimer = clock.set(() => {
        pressTimer = null
        if (!pending || pending.id !== id) return
        const target = pending.target
        pending = null
        shown = true
        show(target)
        visibleTimer = clock.set(() => {
          visibleTimer = null
          doHide()
        }, TOOLTIP_VISIBLE_MS)
      }, TOOLTIP_PRESS_MS)
    },
    move({ id, x, y }) {
      if (!pending || pending.id !== id) return
      if (tooltipPressWithinSlop(pending.target, { x, y })) return
      pending = null
      clearPress()
    },
    up(id) {
      // A normal tap: lift before the press delay and nothing was shown.
      // Once shown, the bubble stays for its own reading time.
      if (!pending || pending.id !== id) return
      pending = null
      clearPress()
    },
    cancel(id) {
      if ((pending && pending.id === id) || shown) reset()
    },
    invalidate: reset,
    dispose: reset
  }
}
