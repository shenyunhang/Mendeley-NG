/**
 * One scale write per frame for the Ctrl + wheel zoom gesture.
 *
 * Chromium reports a trackpad pinch as a burst of `wheel` events, easily a
 * hundred per second, and the reader's handler answered every one of them
 * with a React state write. Each write re-renders the whole document pane,
 * invalidates the continuous column's painted bitmaps and runs a layout
 * effect that reads `getBoundingClientRect()` to put the anchored point back
 * under the cursor. A single pinch therefore asked for a hundred full-window
 * repaints and a hundred forced layouts, which is exactly the jank a reader
 * notices in the gesture that is supposed to feel continuous.
 *
 * Zoom is exponential, so accumulating the wheel deltas and applying their
 * sum once per frame-sized window is the same answer away from the scale
 * clamps: the product of `Math.exp(-d * rate)` over a frame is
 * `Math.exp(-sum * rate)`. The anchored point is still taken from the newest
 * event, and the existing layout effect still runs once on the one scale
 * change. `createFrameSchedule` is the same shape for reading measurements,
 * but it drops the events rather than their payload, so it cannot be reused
 * here.
 *
 * The host uses a short timer rather than `requestAnimationFrame`: Chromium
 * stops delivering BeginFrames to an occluded or hidden window, and a pending
 * pinch would then sit in the accumulator with no frame to release it. The
 * timer is the same ~one-frame budget and is cancelled on unmount.
 *
 * Pure: no React, no DOM, no clock. The frame functions are injected so the
 * coalescing, the cancellation and the stale-callback case can be checked
 * without a browser.
 */

/** The unchanged rate of the old per-event handler: one notch feels the same
 *  at 50% as at 400%. */
export const ZOOM_WHEEL_RATE = 0.002

/** One frame-sized window of coalescing. A gesture that arrives inside it is
 *  one scale write; the next window can answer the next burst. */
export const ZOOM_WHEEL_FRAME_MS = 16

/** The multiplicative scale step for one frame's accumulated wheel delta. */
export function zoomWheelFactor(sum: number): number {
  return Number.isFinite(sum) ? Math.exp(-sum * ZOOM_WHEEL_RATE) : 1
}

export interface ZoomWheelSchedule {
  /** Add one wheel delta; the first of a frame asks for the frame. */
  push: (delta: number) => void
  /** Drop the pending frame and its accumulated delta on unmount. */
  dispose: () => void
}

export function createZoomWheelSchedule(
  request: (run: () => void) => number,
  cancel: (id: number) => void,
  apply: (sum: number) => void
): ZoomWheelSchedule {
  let frame = 0
  let token = 0
  let sum = 0
  return {
    push: (delta) => {
      if (!Number.isFinite(delta) || !delta) return
      sum += delta
      if (frame) return
      const mine = ++token
      frame = request(() => {
        // A host may still deliver a cancelled callback. That frame belongs
        // to a pane that is gone, and its sum has already been dropped.
        if (!frame || mine !== token) return
        frame = 0
        const total = sum
        sum = 0
        if (total) apply(total)
      })
    },
    dispose: () => {
      if (frame) {
        cancel(frame)
        frame = 0
      }
      token++
      sum = 0
    }
  }
}
