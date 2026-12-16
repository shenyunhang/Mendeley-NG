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
