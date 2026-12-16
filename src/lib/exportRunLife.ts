/**
 * The lifetime of the one progress subscription a whole-library export owns.
 *
 * `leaveLibrary` is the longest action in the window: a folder picker, a PDF
 * plan, a confirmation, two disk reads and a copy of thousands of files. Its
 * `onLeaveProgress` subscription is installed in the middle of that chain and
 * was retired only in the `finally` of the invoke — so a renderer that went
 * away while the main process was still copying kept a listener that wrote
 * into a dead tree for the rest of the run. Every later state write in the
 * chain (the stop flag, the result flash, the failure banner) had the same
 * problem.
 *
 * The controller keeps the single active unsubscribe in one place. `dispose`
 * calls it once on unmount, `retire` calls it once when the invoke ends, and
 * `install` refuses a subscription that arrives after disposal. `revive`
 * exists for React 18 StrictMode, whose first mount is cleaned up and then
 * mounted again on the same instance.
 *
 * Pure: no React, no IPC, no timers.
 */
export interface ExportRunLife {
  revive: () => void
  /** Returns false when the tree is already gone; the caller must not start
   *  the copy, but the subscription it just created is already removed. */
  install: (off: () => void) => boolean
  retire: (off: () => void) => void
  dispose: () => void
  mayReport: () => boolean
}

export function createExportRunLife(): ExportRunLife {
  let alive = true
  let off: (() => void) | null = null
  return {
    revive() {
      alive = true
    },
    install(next) {
      if (!alive) {
        next()
        return false
      }
      off = next
      return true
    },
    retire(next) {
      // Only the subscription still owned by this controller is removed.
      // One that `dispose` already removed must not be removed a second time
      // when the invoke's `finally` eventually runs on a dead tree.
      if (off !== next) return
      off = null
      next()
    },
    dispose() {
      alive = false
      const pending = off
      off = null
      pending?.()
    },
    mayReport: () => alive
  }
}
