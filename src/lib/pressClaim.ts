/**
 * The synchronous claim behind one asynchronous run.
 *
 * A React `busy` state is committed *after* the press, so two presses in the
 * same frame read the same `false` closure before either render lands. For a
 * stop channel that means two invokes and two clocks, the first `finally`
 * unlocking the button while the second is still out, and the late second
 * `finally` wiping the stopping state of the next real press. For a batch
 * start it is worse: a second `createDoc` pass over the same picked rows
 * writes the same papers to the cloud twice.
 *
 * `actionGuard` keeps the same boxed boolean for the window-level commands,
 * `clipboardGate` for the copy entrances, `savingRef` / `leaveBusyRef` /
 * `deletingAnnRef` for their own runs; this is the plain claim those rules
 * share, without a reporter, a name or a clock. `release` is idempotent so
 * `.finally` can be the single exit for success, failure, timeout and a pane
 * that unmounted while the run was still writing.
 *
 * Pure: no React, no IPC, no clock.
 */
export interface PressClaim {
  /** False when another press already owns this run. */
  claim: () => boolean
  /** Always called from `finally`, never from an answer arm. */
  release: () => void
}

export function createPressClaim(): PressClaim {
  let held = false
  return {
    claim: () => {
      if (held) return false
      held = true
      return true
    },
    release: () => {
      held = false
    }
  }
}
