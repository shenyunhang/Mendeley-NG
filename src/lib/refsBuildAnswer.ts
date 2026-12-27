import { progressEvery, shouldPublishProgress } from '../../shared/progressSteps'

/**
 * What a references-index run actually answered, without touching React.
 *
 * The main process has its own `building` gate, and the renderer has a
 * heartbeat around the invoke. Those two can disagree: when the heartbeat
 * wins the race the main process is still walking PDFs, keeps pushing
 * `refs:progress` every 200 ms, and answers a second `buildRefsIndex` with
 * `skipped: ['已有一次索引在跑']`. The old renderer treated that answer like
 * any other finished build, read the status, cleared the bar and told the
 * reader the run was over while the first one was still reading. Every late
 * beat also wrote `refsProgress` with no bar on screen, re-rendering the
 * whole window for a run it had already given up on.
 *
 * The two pure answers below are the renderer's half of that boundary: which
 * beats belong to the run that is still waiting, and which answer means the
 * previous run is winding down rather than a completed index.
 */

/** Must match `refsindex.ts`'s gate answer, which the smoke run also asserts. */
export const REFS_BUILD_BUSY = '已有一次索引在跑'

/** The run's plan size has not arrived yet. `progressEvery(0, steps)` is 1,
 *  which would publish every 200 ms beat and re-render the whole window for
 *  a bar that has nothing new to say. The rename and full-text publishers
 *  use the same named fallback step for an unknown total. */
export const REFS_PROGRESS_FALLBACK_STEP = 25

export interface RefsBuildAnswer {
  error?: unknown
  skipped?: unknown
  cancelled?: boolean
}

export type RefsBuildOutcome = 'error' | 'busy' | 'stopped' | 'done'

/** One answer, one classification. A malformed IPC reply is not a busy run:
 *  `skipped` has to be a real array, and `error` wins over every other field. */
export function refsBuildOutcome(answer: RefsBuildAnswer | null | undefined): RefsBuildOutcome {
  if (!answer || typeof answer !== 'object') return 'error'
  if ('error' in answer) return 'error'
  if (Array.isArray(answer.skipped) && answer.skipped.includes(REFS_BUILD_BUSY)) return 'busy'
  if (answer.cancelled) return 'stopped'
  return 'done'
}

/** Progress belongs to the run the renderer is waiting on, in the pane that
 *  owns it. After a stall, a cancelled first run, or leaving the references
 *  scope, late beats must not write state or re-arm the heartbeat. */
export function refsProgressIsCurrent(active: boolean, scope: string): boolean {
  return active && scope === 'references'
}

/** How many bar updates a long run is allowed to cost the window. The main
 *  process throttles its beats to 200 ms, but a build over thousands of PDFs
 *  still emits thousands of objects; `setRefsProgress(p)` with a fresh object
 *  re-renders the whole App on every one of them. Every other long run in the
 *  renderer uses the same step budget, so this one is not a new policy: it is
 *  the missing sixth caller of `shared/progressSteps.ts`. The last beat always
 *  lands, so the bar still reaches its final count, and the stall heartbeat is
 *  deliberately outside this rule -- it must see *every* beat. */
export const REFS_PROGRESS_STEPS = 20

export function refsProgressShouldRender(
  done: number,
  total: number,
  steps: number = REFS_PROGRESS_STEPS
): boolean {
  return shouldPublishProgress(done, total, progressEvery(total, steps))
}

export interface RefsProgress {
  done: number
  total: number
}

export interface RefsProgressPublisher {
  /** Answers once, and only remembers a beat it let through. */
  shouldPublish: (next: RefsProgress) => boolean
  /** A bar written through another door is the new baseline. */
  accept: (next: RefsProgress) => void
  /** A new run starts with nothing to compare against. */
  reset: () => void
}

/**
 * The receiving-end answer `refs:progress` was missing.
 *
 * `refsProgressShouldRender` quantises a single beat against the run's plan,
 * but it has no memory: after a build is given up on and started again, the
 * first `step - 1` beats of the new run do not satisfy its threshold, so the
 * bar keeps showing the previous run's last count (or zero) while the readers
 * are already being walked. A changed total and a restarted count are also
 * whole answers, not numbers to quantise.
 *
 * The publisher remembers only the beats it allowed through, exactly like
 * `createRunProgressPublisher` for the rename and export runs, and reuses the
 * same step budget. The stall heartbeat stays outside this rule: it has to
 * see every beat, including the ones that do not reach React.
 */
export function createRefsProgressPublisher(
  steps: number = REFS_PROGRESS_STEPS
): RefsProgressPublisher {
  let last: RefsProgress | null = null
  const count = (value: number | undefined | null): number =>
    Number.isFinite(value) ? Math.max(0, Math.floor(value as number)) : 0
  return {
    shouldPublish: (next) => {
      if (last === null) { last = next; return true }
      const beforeDone = count(last.done)
      const afterDone = count(next.done)
      const beforeTotal = count(last.total)
      const afterTotal = count(next.total)
      const every = afterTotal > 0
        ? progressEvery(afterTotal, steps)
        : REFS_PROGRESS_FALLBACK_STEP
      const publish =
        afterTotal !== beforeTotal ||
        (afterDone !== beforeDone && (
          (afterTotal > 0 && afterDone >= afterTotal) ||
          beforeDone === 0 || afterDone < beforeDone ||
          Math.floor(afterDone / every) > Math.floor(beforeDone / every)
        ))
      if (!publish) return false
      last = next
      return true
    },
    accept: (next) => { last = next },
    reset: () => { last = null }
  }
}
