/** One measurement per frame, however many events the frame delivered.
 *
 *  A resize storm fires a `resize` event per pixel of a window drag, and each
 *  reading asks for two `getBoundingClientRect()` calls — a forced layout of
 *  the whole window. Coalescing them is the same rule `usePopSpot` uses for
 *  nested scrolls; keeping it here (with the frame functions injected) means
 *  the coalescing, the cancellation and the "only one pending" answer can be
 *  checked without a browser.
 */
export interface FrameSchedule {
  schedule: () => void
  /** Drop a pending read when its card goes away. */
  dispose: () => void
}

export function createFrameSchedule(
  request: (run: () => void) => number,
  cancel: (id: number) => void,
  run: () => void
): FrameSchedule {
  let frame = 0
  let token = 0
  return {
    schedule: () => {
      if (frame) return
      const mine = ++token
      frame = request(() => {
        // A frame already cancelled by `dispose` must not read a card that is
        // gone, even if the host delivers its callback anyway.
        if (!frame || mine !== token) return
        frame = 0
        run()
      })
    },
    dispose: () => {
      if (!frame) return
      cancel(frame)
      frame = 0
      token++
    }
  }
}
