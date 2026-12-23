import { progressEvery } from '../../shared/progressSteps'

/**
 * One receiving-end ceiling for the two long runs that still wrote every
 * throttled push into state.
 *
 * `rename:progress` sends at most 64 pushes for a template rename and
 * `export:leaveProgress` sends one per fifty copied PDFs. Those are main
 * process ceilings, and they are the right ones for the event loop: the
 * pushes also own the stop target and the event-loop yields. But each push
 * that reaches a listener is a fresh object in `setRenameRun` or
 * `setLeaveRun`, which renders the whole App tree for a number on a bar.
 * `ft:progress`, `sync:status`, `updater:state` and `refs:progress` all got
 * a receiving-end publisher in earlier passes; these two were left behind.
 *
 * The rule is the same as `ftProgressShouldPublish`: a changed total, the
 * first positive count, a restarted run and the last push always land, and
 * ordinary counts are quantised to twenty steps over the run. A run whose
 * total is not known yet gets a fallback step instead of no ceiling.
 * `accept` lets a state written through another door become the new
 * baseline, and `reset` starts the next run without an earlier bar to
 * compare against. The publisher only answers whether to write state; the
 * life gates, stop buttons and final retirement stay with their callers.
 *
 * Pure: no React, no IPC, no clock.
 */

/** Twenty steps over a run, the same budget the index build uses. */
export const RUN_PROGRESS_STEPS = 20

/** A run whose total has not arrived still gets a ceiling. */
export const RUN_PROGRESS_FALLBACK_STEP = 25

export interface RunProgress {
  done: number
  total: number
  /** Optional so an answer that has no phase keeps the original count rule.
   *  Both long bars do have one: `check`/`rename` for the PDF template and
   *  `files`/`pdf`/`done` for the export. A phase change is an answer in its
   *  own right — the sentence above the bar changes — so it must never be
   *  swallowed just because the two counts happen to be equal. */
  phase?: string
}

function count(value: number | undefined | null): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value as number)) : 0
}

/** Whether `next` says something the bar has not already shown. */
export function runProgressShouldPublish(
  previous: RunProgress | null,
  next: RunProgress,
  steps: number = RUN_PROGRESS_STEPS
): boolean {
  if (previous === null) return true
  // A late beat from the previous phase must not put the old sentence back,
  // and the first beat of a new phase must not be quantised away.
  if (previous.phase !== next.phase) return true
  const beforeDone = count(previous.done)
  const afterDone = count(next.done)
  const beforeTotal = count(previous.total)
  const afterTotal = count(next.total)
  // Knowing the plan's size changes the sentence, not just the number.
  if (afterTotal !== beforeTotal) return true
  if (afterDone === beforeDone) return false
  // The last push retires the bar on an honest count.
  if (afterTotal > 0 && afterDone >= afterTotal) return true
  // A new run's first positive count and a restarted count are answers.
  if (beforeDone === 0 || afterDone < beforeDone) return true
  const every = afterTotal > 0
    ? progressEvery(afterTotal, steps)
    : RUN_PROGRESS_FALLBACK_STEP
  return Math.floor(afterDone / every) > Math.floor(beforeDone / every)
}

export interface RunProgressPublisher {
  /** Answers once, and only remembers a progress it allowed through. */
  shouldPublish: (next: RunProgress) => boolean
  /** A bar written through another door is the new baseline. */
  accept: (next: RunProgress) => void
  /** A new run starts with nothing to compare against. */
  reset: () => void
}

export function createRunProgressPublisher(
  steps: number = RUN_PROGRESS_STEPS
): RunProgressPublisher {
  let last: RunProgress | null = null
  return {
    shouldPublish: (next) => {
      if (!runProgressShouldPublish(last, next, steps)) return false
      last = next
      return true
    },
    accept: (next) => { last = next },
    reset: () => { last = null }
  }
}
