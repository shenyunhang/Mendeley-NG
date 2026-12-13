/**
 * Which answer to a fire-and-forget command is still current.
 *
 * Build, stop and clear of the full-text index answer with the status the run
 * *starts* with. The progress subscription is the authority from then on and
 * can push dozens of newer statuses before a slow invoke answers. A late
 * `.then` used to overwrite that fresh status with the stale snapshot, and a
 * late stop could even swallow the "build finished" edge that asks the search
 * to run again. `alive` only distinguishes an unmounted pane, not an old
 * answer.
 *
 * Sending a command or observing a progress event both advance the epoch;
 * only the newest command's `then`/`catch` may touch state. This is the same
 * generation rule `createFindScan` and `createViewGeneration` use, reduced to
 * the one counter these three invokes need.
 *
 * Pure: no React, no IPC, no clock.
 */
export interface CommandEpoch {
  send: () => number
  observe: () => void
  isCurrent: (generation: number) => boolean
}

export function createCommandEpoch(): CommandEpoch {
  let epoch = 0
  return {
    send: () => ++epoch,
    observe: () => {
      ++epoch
    },
    isCurrent: (generation) => generation === epoch
  }
}
