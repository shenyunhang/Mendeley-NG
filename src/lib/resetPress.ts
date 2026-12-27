import { isComposingKey, type CompositionKeyEvent } from './compositionKey'

/**
 * A second way to put a dragged edge back where it started.
 *
 * Both splitters say 「拖动改变宽度，双击复位」 and implement that promise
 * with `onDoubleClick` alone. The handles declare `touch-action: none` so a
 * finger can drag them — that same declaration suppresses the browser's
 * double-tap-to-zoom/click synthesis, so a touch reader can change both
 * pane widths and has no way to restore either. The keyboard side is no
 * better: `role="separator"` offers arrow nudges but no reset, while the
 * column grips in `DocTable` already answer `Home` and `Enter` with one.
 *
 * Mouse still uses the native double click, so this rule deliberately
 * refuses mouse pointers: two quick presses of a drag handle must not turn
 * into a reset on top of the `dblclick` the browser will also send. Only a
 * touch or pen press starts a pair, and a press that was really a drag
 * (moved past the slop, or cancelled) drops the pair instead of leaving a
 * stale first press that the next tap could complete by accident.
 *
 * Pure: no React, no DOM, no clock. The caller passes the timestamp and the
 * coordinates, so a synthetic pointer in a smoke run obeys the same rule.
 */

/** Two presses inside this many milliseconds are one double press. */
export const RESET_PRESS_WINDOW_MS = 320
/** A finger that wandered this far was dragging, not pressing twice. */
export const RESET_PRESS_SLOP_PX = 12

export type ResetKeyAction = 'reset' | 'nudge-left' | 'nudge-right' | null

/** One answer for the separator's keys, shared with the column grips. */
export function resetKeyAction(key: string): ResetKeyAction {
  if (key === 'Home' || key === 'Enter') return 'reset'
  if (key === 'ArrowLeft') return 'nudge-left'
  if (key === 'ArrowRight') return 'nudge-right'
  return null
}

/** The event shape the separator needs. React's synthetic event fits through
 *  `nativeEvent`; a native DOM keydown fits directly. */
export interface ResetKeyEvent extends CompositionKeyEvent {
  repeat?: boolean
}

/** One press, one reset. A held Home/Enter used to re-run `onReset` on every
 *  repeat, and an IME confirmation of Enter closed the dragged edge back to
 *  its default. Arrow repeats deliberately stay live: holding an arrow is how
 *  a keyboard reader moves the edge, so only `reset` is repeat-gated. */
export function resetKeyEventAction(e: ResetKeyEvent): ResetKeyAction {
  if (isComposingKey(e)) return null
  const action = resetKeyAction(e.key)
  if (action === 'reset' && e.repeat) return null
  return action
}

export interface ResetPressPoint {
  pointerType: string
  x: number
  y: number
  now: number
}

export interface DoublePressReset {
  /** True exactly when this press completes a pair. */
  press: (point: ResetPressPoint) => boolean
  /** Called while the pointer is captured; a real drag ends the pair. */
  move: (x: number, y: number) => void
  /** A second finger, a cancelled pointer or a mouse press ends the pair. */
  cancel: () => void
}

interface FirstPress {
  x: number
  y: number
  now: number
}

function withinSlop(
  a: { x: number; y: number },
  b: { x: number; y: number },
  slop: number
): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) <= slop
}

export function createDoublePressReset(options: {
  windowMs?: number
  slopPx?: number
} = {}): DoublePressReset {
  const windowMs = options.windowMs ?? RESET_PRESS_WINDOW_MS
  const slopPx = options.slopPx ?? RESET_PRESS_SLOP_PX
  let first: FirstPress | null = null
  const cancel = () => { first = null }
  return {
    press: ({ pointerType, x, y, now }) => {
      // Native `dblclick` already owns the mouse; do not double-answer it.
      if (pointerType === 'mouse') { cancel(); return false }
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(now)) {
        cancel()
        return false
      }
      const previous = first
      first = { x, y, now }
      if (!previous) return false
      if (now < previous.now || now - previous.now > windowMs) return false
      if (!withinSlop(previous, { x, y }, slopPx)) return false
      cancel()
      return true
    },
    move: (x, y) => {
      if (first && !withinSlop(first, { x, y }, slopPx)) cancel()
    },
    cancel
  }
}
