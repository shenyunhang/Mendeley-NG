import { runProgressShouldPublish, type RunProgress } from './runProgressPush'

/**
 * One ceiling for the two phases of the identifier batch.
 *
 * The paste box takes two hundred identifiers and the selection can be two
 * hundred candidates. Even on lanes, every completed round trip wrote a new
 * `{ done, total, phase }` object into state, and that state owns a status
 * line, a stop button and two button labels in the pane head. Two hundred
 * progress ticks were therefore two hundred renders of the whole result pane
 * for a number that changes by one.
 *
 * `runProgressShouldPublish` quantises counts to twenty steps over a run,
 * always lets the last push through, and always publishes a changed total,
 * a first positive count and a restart. The identifier pane reuses it for
 * both phases, with one extra rule: `resolve` and `add` can start at the same
 * `0 / n`, so a phase change is a new answer even when the numbers are not.
 * `accept` is not needed here because the pane writes every bar through this
 * one publisher; `reset` starts each run with nothing to compare against and
 * is also called when the bar retires.
 *
 * Pure: no React, no IPC, no clock.
 */

export type CatalogPhase = 'resolve' | 'add'

export interface CatalogProgress extends RunProgress {
  phase: CatalogPhase
}

/** Whether the next bar says something the pane has not already shown. */
export function catalogProgressShouldPublish(
  previous: CatalogProgress | null,
  next: CatalogProgress
): boolean {
  if (previous === null) return true
  if (previous.phase !== next.phase) return true
  return runProgressShouldPublish(previous, next)
}

export interface CatalogProgressPublisher {
  /** Answers once, and only remembers a bar it allowed through. */
  shouldPublish: (next: CatalogProgress) => boolean
  /** A new run (or a retired bar) starts with no baseline. */
  reset: () => void
}

export function createCatalogProgressPublisher(): CatalogProgressPublisher {
  let last: CatalogProgress | null = null
  return {
    shouldPublish: (next) => {
      if (!catalogProgressShouldPublish(last, next)) return false
      last = next
      return true
    },
    reset: () => { last = null }
  }
}
